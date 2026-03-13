const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const fs = require('fs');
const chokidar = require('chokidar');
const pty = require('node-pty');

// ─── Configuration ───────────────────────────────────────────────────────────
const PORT = 4747;
const GEMINI_DIR = path.join(process.env.USERPROFILE || process.env.HOME, '.gemini', 'antigravity');
const BRAIN_DIR = path.join(GEMINI_DIR, 'brain');
const CONVERSATIONS_DIR = path.join(GEMINI_DIR, 'conversations');
const META_FILE = path.join(__dirname, 'orquestador_meta.json');

// Status thresholds (milliseconds)
const ACTIVE_THRESHOLD   = 5  * 60 * 1000; // 5 min  → Active
const RECENT_THRESHOLD   = 30 * 60 * 1000; // 30 min → Recent
const TODAY_THRESHOLD     = 24 * 60 * 60 * 1000; // 24h → Today

// ─── User Metadata Store ─────────────────────────────────────────────────────
// Persists custom names, manual statuses, and repo grouping to a JSON file.
class UserMetadataStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = { conversations: {} };
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        this.data = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      }
    } catch (e) {
      console.error('[Meta] Failed to load:', e.message);
      this.data = { conversations: {} };
    }
  }

  save() {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (e) {
      console.error('[Meta] Failed to save:', e.message);
    }
  }

  get(convId) {
    return this.data.conversations[convId] || {};
  }

  set(convId, fields) {
    if (!this.data.conversations[convId]) {
      this.data.conversations[convId] = {};
    }
    Object.assign(this.data.conversations[convId], fields);
    // Remove empty/null fields
    for (const key of Object.keys(this.data.conversations[convId])) {
      if (this.data.conversations[convId][key] === null || this.data.conversations[convId][key] === '') {
        delete this.data.conversations[convId][key];
      }
    }
    // Remove entry if empty
    if (Object.keys(this.data.conversations[convId]).length === 0) {
      delete this.data.conversations[convId];
    }
    this.save();
  }

  getAll() {
    return this.data.conversations;
  }

  getRepos() {
    const repos = new Set();
    for (const meta of Object.values(this.data.conversations)) {
      if (meta.repo) repos.add(meta.repo);
    }
    return [...repos].sort();
  }
}

// ─── Conversation Scanner ────────────────────────────────────────────────────
class ConversationScanner {
  constructor(metaStore) {
    this.cache = new Map();
    this.meta = metaStore;
  }

  async scanAll() {
    const conversations = [];

    // Get all brain directories (each is a conversation ID)
    let brainDirs = [];
    try {
      brainDirs = fs.readdirSync(BRAIN_DIR, { withFileTypes: true })
        .filter(d => d.isDirectory() && d.name !== 'tempmediaStorage' && !d.name.startsWith('.'))
        .map(d => d.name);
    } catch (e) {
      console.error('Error reading brain dir:', e.message);
    }

    // Also check conversation .pb files for conversations without brain artifacts
    let pbFiles = [];
    try {
      pbFiles = fs.readdirSync(CONVERSATIONS_DIR)
        .filter(f => f.endsWith('.pb'))
        .map(f => f.replace('.pb', ''));
    } catch (e) {
      console.error('Error reading conversations dir:', e.message);
    }

    // Merge both sets
    const allIds = new Set([...brainDirs, ...pbFiles]);

    for (const id of allIds) {
      try {
        const conv = await this.scanConversation(id);
        if (conv) conversations.push(conv);
      } catch (e) {
        // Skip corrupt conversations silently
      }
    }

    // Sort by most recently updated first
    conversations.sort((a, b) => new Date(b.lastActivity) - new Date(a.lastActivity));
    return conversations;
  }

  async scanConversation(id) {
    const brainPath = path.join(BRAIN_DIR, id);
    const pbPath = path.join(CONVERSATIONS_DIR, `${id}.pb`);

    const hasBrain = fs.existsSync(brainPath);
    const hasPb = fs.existsSync(pbPath);

    if (!hasBrain && !hasPb) return null;

    let lastActivity = new Date(0);
    let title = null;
    let summary = null;
    let taskSummary = null;
    let taskStatus = null;
    let taskProgress = null;
    let artifactType = null;
    let artifacts = [];

    // Get .pb file mod time
    if (hasPb) {
      try {
        const pbStat = fs.statSync(pbPath);
        if (pbStat.mtime > lastActivity) lastActivity = pbStat.mtime;
      } catch (e) {}
    }

    // Scan brain artifacts
    if (hasBrain) {
      try {
        const entries = fs.readdirSync(brainPath);

        for (const entry of entries) {
          if (entry.startsWith('.')) continue; // skip hidden dirs
          const entryPath = path.join(brainPath, entry);

          // Skip resolved/backup files
          if (entry.includes('.resolved')) continue;

          let stat;
          try { stat = fs.statSync(entryPath); } catch(e) { continue; }
          if (!stat.isFile()) continue;

          if (stat.mtime > lastActivity) lastActivity = stat.mtime;

          // Read metadata files
          if (entry.endsWith('.metadata.json')) {
            try {
              const meta = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
              if (meta.summary) {
                if (!summary) summary = meta.summary;
                if (meta.artifactType === 'ARTIFACT_TYPE_TASK') {
                  taskSummary = meta.summary;
                  artifactType = 'task';
                }
              }
              if (meta.updatedAt) {
                const updatedDate = new Date(meta.updatedAt);
                if (updatedDate > lastActivity) lastActivity = updatedDate;
              }
            } catch (e) {}
          }

          // Read task.md for progress
          if (entry === 'task.md') {
            try {
              const content = fs.readFileSync(entryPath, 'utf8');
              taskProgress = this.parseTaskProgress(content);
              if (!title) {
                const titleMatch = content.match(/^#\s+(.+)/m);
                if (titleMatch) title = titleMatch[1];
              }
            } catch (e) {}
          }

          // Track artifacts (exclude metadata and resolved)
          if (!entry.endsWith('.metadata.json') && !entry.includes('.resolved')) {
            artifacts.push({
              name: entry,
              size: stat.size,
              modified: stat.mtime.toISOString(),
              type: this.getArtifactType(entry)
            });
          }
        }
      } catch (e) {}
    }

    // Compute auto status
    const autoStatus = this.computeStatus(lastActivity, taskProgress);

    // Generate title from available data
    if (!title && taskSummary) {
      title = taskSummary.substring(0, 80);
    }
    if (!title && summary) {
      title = summary.substring(0, 80);
    }
    if (!title) {
      title = `Conversation ${id.substring(0, 8)}...`;
    }

    // ── Merge user metadata ──────────────────────────────────────────────
    const userMeta = this.meta.get(id);
    const customName = userMeta.customName || null;
    const manualStatus = userMeta.manualStatus || null; // 'trabajando' | 'pendiente' | 'concluida' | null
    const repo = userMeta.repo || null;

    // Manual status overrides auto if set
    let finalStatus, finalColor, finalIcon;
    if (manualStatus) {
      const ms = MANUAL_STATUS_CONFIG[manualStatus];
      finalStatus = manualStatus;
      finalColor = ms ? ms.color : autoStatus.color;
      finalIcon = ms ? ms.icon : autoStatus.icon;
    } else {
      finalStatus = autoStatus.label;
      finalColor = autoStatus.color;
      finalIcon = autoStatus.icon;
    }

    const conv = {
      id,
      title: customName || title,
      originalTitle: title,
      customName,
      summary: summary || taskSummary || null,
      taskSummary,
      taskProgress,
      status: finalStatus,
      autoStatus: autoStatus.label,
      manualStatus,
      statusColor: finalColor,
      statusIcon: finalIcon,
      lastActivity: lastActivity.toISOString(),
      lastActivityRelative: this.relativeTime(lastActivity),
      artifactCount: artifacts.length,
      artifacts,
      hasBrain,
      hasPb,
      pbSize: hasPb ? fs.statSync(pbPath).size : 0,
      repo: repo
    };

    this.cache.set(id, conv);
    return conv;
  }

  parseTaskProgress(content) {
    const total = (content.match(/- \[[ x\/]\]/g) || []).length;
    const completed = (content.match(/- \[x\]/g) || []).length;
    const inProgress = (content.match(/- \[\/\]/g) || []).length;
    const pending = total - completed - inProgress;

    return {
      total,
      completed,
      inProgress,
      pending,
      percent: total > 0 ? Math.round((completed / total) * 100) : 0
    };
  }

  computeStatus(lastActivity, taskProgress) {
    const age = Date.now() - lastActivity.getTime();

    if (taskProgress && taskProgress.inProgress > 0 && age < RECENT_THRESHOLD) {
      return { label: 'processing', color: '#f59e0b', icon: '⚙️' };
    }
    if (age < ACTIVE_THRESHOLD) {
      return { label: 'active', color: '#22c55e', icon: '🟢' };
    }
    if (taskProgress && taskProgress.pending > 0 && taskProgress.inProgress === 0 && age < TODAY_THRESHOLD) {
      return { label: 'waiting', color: '#3b82f6', icon: '💬' };
    }
    if (age < RECENT_THRESHOLD) {
      return { label: 'recent', color: '#8b5cf6', icon: '🔵' };
    }
    if (age < TODAY_THRESHOLD) {
      return { label: 'today', color: '#6b7280', icon: '📋' };
    }
    return { label: 'stale', color: '#374151', icon: '⚪' };
  }

  relativeTime(date) {
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
  }

  getArtifactType(filename) {
    if (filename === 'task.md') return 'task';
    if (filename === 'walkthrough.md') return 'walkthrough';
    if (filename === 'implementation_plan.md') return 'plan';
    return 'artifact';
  }

  getConversation(id) {
    return this.cache.get(id) || null;
  }
}

// ─── Manual Status Config ────────────────────────────────────────────────────
const MANUAL_STATUS_CONFIG = {
  trabajando: { label: 'Trabajando', color: '#f59e0b', icon: '🔨' },
  pendiente:  { label: 'Pendiente',  color: '#3b82f6', icon: '⏳' },
  concluida:  { label: 'Concluida',  color: '#10b981', icon: '✅' },
};

// ─── Express App ─────────────────────────────────────────────────────────────
const app = express();
const server = http.createServer(app);
const metaStore = new UserMetadataStore(META_FILE);
const scanner = new ConversationScanner(metaStore);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper: compute status counts
function computeStatusCounts(conversations) {
  const counts = {};
  for (const c of conversations) {
    counts[c.status] = (counts[c.status] || 0) + 1;
  }
  return counts;
}

// API: List all conversations
app.get('/api/conversations', async (req, res) => {
  try {
    const conversations = await scanner.scanAll();
    const { status, search, limit, repo } = req.query;

    let filtered = conversations;
    if (status) {
      const statuses = status.split(',');
      filtered = filtered.filter(c => statuses.includes(c.status));
    }
    if (repo) {
      filtered = filtered.filter(c => c.repo === repo);
    }
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(c =>
        (c.title && c.title.toLowerCase().includes(q)) ||
        (c.summary && c.summary.toLowerCase().includes(q)) ||
        (c.repo && c.repo.toLowerCase().includes(q))
      );
    }
    if (limit) {
      filtered = filtered.slice(0, parseInt(limit));
    }

    res.json({
      total: conversations.length,
      filtered: filtered.length,
      statusCounts: computeStatusCounts(conversations),
      repos: metaStore.getRepos(),
      conversations: filtered
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// API: Get single conversation
app.get('/api/conversations/:id', async (req, res) => {
  try {
    const conv = await scanner.scanConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Not found' });
    res.json(conv);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// API: Update conversation metadata (rename, status, repo)
app.patch('/api/conversations/:id', async (req, res) => {
  const { customName, manualStatus, repo } = req.body;
  const id = req.params.id;

  const update = {};
  if (customName !== undefined) update.customName = customName || null;
  if (manualStatus !== undefined) update.manualStatus = manualStatus || null;
  if (repo !== undefined) update.repo = repo || null;

  metaStore.set(id, update);

  // Re-scan and broadcast
  const conv = await scanner.scanConversation(id);
  if (conv) {
    broadcast({ type: 'conversation-updated', conversation: conv });
  }

  res.json({ ok: true, conversation: conv });
});

// API: Get all repos
app.get('/api/repos', (req, res) => {
  res.json({ repos: metaStore.getRepos() });
});

// API: Read artifact content
app.get('/api/conversations/:id/artifacts/:name', (req, res) => {
  const filePath = path.join(BRAIN_DIR, req.params.id, req.params.name);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Artifact not found' });

  try {
    const content = fs.readFileSync(filePath, 'utf8');
    res.json({ name: req.params.name, content, size: content.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── WebSocket Server ────────────────────────────────────────────────────────
const wss = new WebSocketServer({ noServer: true });
const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  console.log(`[WS] Client connected (${clients.size} total)`);

  ws.on('close', () => {
    clients.delete(ws);
    console.log(`[WS] Client disconnected (${clients.size} total)`);
  });

  scanner.scanAll().then(conversations => {
    ws.send(JSON.stringify({
      type: 'initial',
      conversations,
      statusCounts: computeStatusCounts(conversations),
      repos: metaStore.getRepos()
    }));
  });
});

function broadcast(data) {
  const message = JSON.stringify(data);
  for (const client of clients) {
    if (client.readyState === 1) client.send(message);
  }
}

// ─── File Watcher ────────────────────────────────────────────────────────────
let debounceTimer = null;
const pendingUpdates = new Set();

function handleFileChange(filePath) {
  const relative = path.relative(BRAIN_DIR, filePath);
  const convId = relative.split(path.sep)[0];
  if (!convId || convId.length < 10) return;

  pendingUpdates.add(convId);
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    const ids = [...pendingUpdates];
    pendingUpdates.clear();
    for (const id of ids) {
      const conv = await scanner.scanConversation(id);
      if (conv) broadcast({ type: 'conversation-updated', conversation: conv });
    }
  }, 1500);
}

const watcher = chokidar.watch(BRAIN_DIR, {
  ignoreInitial: true,
  persistent: true,
  awaitWriteFinish: { stabilityThreshold: 500 },
  ignored: [/\.resolved/, /tempmediaStorage/, /\.system_generated/]
});
watcher.on('add', handleFileChange).on('change', handleFileChange).on('unlink', handleFileChange);

const convWatcher = chokidar.watch(path.join(CONVERSATIONS_DIR, '*.pb'), {
  ignoreInitial: true, persistent: true,
  awaitWriteFinish: { stabilityThreshold: 1000 }
});
convWatcher.on('change', (filePath) => {
  const convId = path.basename(filePath, '.pb');
  pendingUpdates.add(convId);
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    const ids = [...pendingUpdates];
    pendingUpdates.clear();
    for (const id of ids) {
      const conv = await scanner.scanConversation(id);
      if (conv) broadcast({ type: 'conversation-updated', conversation: conv });
    }
  }, 1500);
});

// Periodic refresh every 60s
setInterval(async () => {
  const conversations = await scanner.scanAll();
  broadcast({
    type: 'refresh',
    conversations,
    statusCounts: computeStatusCounts(conversations),
    repos: metaStore.getRepos()
  });
}, 60000);

// ─── Terminal Manager ────────────────────────────────────────────────────────
class TerminalManager {
  constructor() {
    this.terminals = new Map(); // termId → { pty, ws, label, cwd, convId, created }
    this.nextId = 1;
  }

  create({ label, cwd, convId, cols, rows, command }) {
    const termId = `term_${this.nextId++}`;
    const shell = process.platform === 'win32' ? 'powershell.exe' : 'bash';
    const shellArgs = process.platform === 'win32' ? ['-NoLogo'] : [];

    const ptyProcess = pty.spawn(shell, shellArgs, {
      name: 'xterm-color',
      cols: cols || 120,
      rows: rows || 30,
      cwd: cwd || process.env.USERPROFILE || process.env.HOME,
      env: { ...process.env, TERM: 'xterm-256color' }
    });

    const info = {
      id: termId,
      pty: ptyProcess,
      ws: null,
      label: label || `Terminal ${this.nextId - 1}`,
      cwd: cwd || process.env.USERPROFILE,
      convId: convId || null,
      created: new Date().toISOString(),
      command: command || null,
      pid: ptyProcess.pid
    };

    this.terminals.set(termId, info);

    console.log(`[Terminal] Created ${termId} (PID: ${ptyProcess.pid}) — ${label || 'shell'}`);

    // If a command was specified, send it after a short delay
    if (command) {
      setTimeout(() => {
        ptyProcess.write(command + '\r');
      }, 500);
    }

    return { id: termId, label: info.label, pid: info.pid, convId: info.convId, created: info.created };
  }

  attach(termId, ws) {
    const info = this.terminals.get(termId);
    if (!info) return false;

    info.ws = ws;

    // Forward PTY output → WebSocket
    const dataHandler = info.pty.onData((data) => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'output', data }));
      }
    });

    // Forward WebSocket input → PTY
    ws.on('message', (msg) => {
      try {
        const parsed = JSON.parse(msg);
        if (parsed.type === 'input') {
          info.pty.write(parsed.data);
        } else if (parsed.type === 'resize') {
          info.pty.resize(parsed.cols, parsed.rows);
        }
      } catch (e) {
        // Raw text fallback
        info.pty.write(msg.toString());
      }
    });

    // Handle PTY exit
    info.pty.onExit(({ exitCode }) => {
      console.log(`[Terminal] ${termId} exited (code: ${exitCode})`);
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'exit', exitCode }));
      }
      this.terminals.delete(termId);
    });

    // Handle WebSocket close
    ws.on('close', () => {
      info.ws = null;
      console.log(`[Terminal] ${termId} WebSocket detached`);
    });

    return true;
  }

  kill(termId) {
    const info = this.terminals.get(termId);
    if (!info) return false;
    info.pty.kill();
    this.terminals.delete(termId);
    console.log(`[Terminal] ${termId} killed`);
    return true;
  }

  list() {
    return [...this.terminals.entries()].map(([id, info]) => ({
      id,
      label: info.label,
      pid: info.pid,
      convId: info.convId,
      created: info.created,
      hasWs: !!info.ws
    }));
  }

  resize(termId, cols, rows) {
    const info = this.terminals.get(termId);
    if (info) info.pty.resize(cols, rows);
  }
}

const termManager = new TerminalManager();

// ─── Terminal REST API ───────────────────────────────────────────────────────

app.post('/api/terminals', (req, res) => {
  const { label, cwd, convId, cols, rows, command } = req.body;
  const term = termManager.create({ label, cwd, convId, cols, rows, command });
  res.json(term);
});

app.get('/api/terminals', (req, res) => {
  res.json({ terminals: termManager.list() });
});

app.delete('/api/terminals/:id', (req, res) => {
  const ok = termManager.kill(req.params.id);
  res.json({ ok });
});

// ─── Terminal WebSocket Server ───────────────────────────────────────────────
const termWss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (url.pathname.startsWith('/ws/terminal/')) {
    const termId = url.pathname.split('/').pop();
    termWss.handleUpgrade(request, socket, head, (ws) => {
      const attached = termManager.attach(termId, ws);
      if (!attached) {
        ws.send(JSON.stringify({ type: 'error', message: `Terminal ${termId} not found` }));
        ws.close();
      }
    });
  } else {
    // Default to main dashboard WebSocket
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  }
});

// ─── Serve xterm.js from node_modules ────────────────────────────────────────
app.use('/xterm', express.static(path.join(__dirname, 'node_modules', '@xterm', 'xterm')));
app.use('/xterm-fit', express.static(path.join(__dirname, 'node_modules', '@xterm', 'addon-fit')));
app.use('/xterm-web-links', express.static(path.join(__dirname, 'node_modules', '@xterm', 'addon-web-links')));

// ─── Cleanup on exit ─────────────────────────────────────────────────────────
process.on('SIGINT', () => {
  console.log('\n[Orquestador] Shutting down, killing terminals...');
  for (const [id] of termManager.terminals) {
    termManager.kill(id);
  }
  process.exit(0);
});

// ─── Start ───────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  🚀 Antigravity Orquestador');
  console.log(`  ─────────────────────────────────`);
  console.log(`  Local:   http://localhost:${PORT}`);
  console.log(`  Network: http://0.0.0.0:${PORT}`);
  console.log(`  Gemini:  ${GEMINI_DIR}`);
  console.log(`  Meta:    ${META_FILE}`);
  console.log(`  Terminals: Enabled (node-pty)`);
  console.log('');
  console.log('  Watching for agent activity...');
  console.log('');
});

