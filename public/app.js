/* ═══════════════════════════════════════════════════════════════════════════
   Antigravity Orquestador — Frontend Application
   Dual-view: Grid + Chat sidebar layout with inline terminal
   ═══════════════════════════════════════════════════════════════════════════ */

// ─── State ───────────────────────────────────────────────────────────────────
const state = {
  conversations: [],
  statusCounts: {},
  repos: [],
  selectedId: null,
  activeFilter: null,
  activeRepo: null,
  searchQuery: '',
  groupByRepo: false,
  sortBy: localStorage.getItem('orq_sort') || 'recent',
  viewMode: localStorage.getItem('orq_view') || 'chat',  // 'grid' | 'chat'
  ws: null,
  reconnectAttempts: 0,
  chatTerminalId: null  // terminal ID for the chat view's inline terminal
};

// ─── DOM References ──────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const $grid = $('conversationGrid');
const $statusBar = $('statusBar');
const $searchInput = $('searchInput');
const $detailPanel = $('detailPanel');
const $detailTitle = $('detailTitle');
const $detailMeta = $('detailMeta');
const $detailContent = $('detailContent');
const $detailClose = $('detailClose');
const $connectionDot = $('connectionDot');
const $loadingOverlay = $('loadingOverlay');
const $viewToggle = $('viewToggle');
const $toastContainer = $('toastContainer');
const $mainGrid = $('mainGrid');
const $mainChat = $('mainChat');
const $chatList = $('chatList');
const $chatMain = $('chatMain');
const $chatMainEmpty = $('chatMainEmpty');
const $chatMainActive = $('chatMainActive');
const $chatMainHeader = $('chatMainHeader');
const $chatMainBody = $('chatMainBody');
const $sortToggle = $('sortToggle');
const $sortDropdown = $('sortDropdown');
const $sortSelect = $('sortSelect');

// ─── Status Config ──────────────────────────────────────────────────────────
const STATUS_CONFIG = {
  trabajando: { label: 'Trabajando', color: '#f59e0b', icon: '🔨', order: 0, manual: true },
  pendiente:  { label: 'Pendiente',  color: '#3b82f6', icon: '⏳', order: 1, manual: true },
  concluida:  { label: 'Concluida',  color: '#10b981', icon: '✅', order: 2, manual: true },
  active:     { label: 'Active',     color: '#22c55e', icon: '🟢', order: 3 },
  processing: { label: 'Processing', color: '#f59e0b', icon: '⚙️',  order: 4 },
  waiting:    { label: 'Waiting',    color: '#3b82f6', icon: '💬', order: 5 },
  recent:     { label: 'Recent',     color: '#8b5cf6', icon: '🔵', order: 6 },
  today:      { label: 'Today',      color: '#6b7280', icon: '📋', order: 7 },
  stale:      { label: 'Stale',      color: '#374151', icon: '⚪', order: 8 },
};

// ─── API Helpers ─────────────────────────────────────────────────────────────
async function apiPatch(convId, data) {
  const res = await fetch(`/api/conversations/${convId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  return await res.json();
}

// ─── View Mode ───────────────────────────────────────────────────────────────
function setViewMode(mode) {
  state.viewMode = mode;
  localStorage.setItem('orq_view', mode);
  $mainGrid.style.display = mode === 'grid' ? '' : 'none';
  $mainChat.style.display = mode === 'chat' ? '' : 'none';
  $('viewIconGrid').style.display = mode === 'chat' ? '' : 'none';
  $('viewIconChat').style.display = mode === 'grid' ? '' : 'none';
  renderAll();
}

$viewToggle.addEventListener('click', () => {
  setViewMode(state.viewMode === 'grid' ? 'chat' : 'grid');
});

// ─── Sort ────────────────────────────────────────────────────────────────────
function setSortBy(sort) {
  state.sortBy = sort;
  localStorage.setItem('orq_sort', sort);
  // Update dropdown
  document.querySelectorAll('.sort-option').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sort === sort);
  });
  if ($sortSelect) $sortSelect.value = sort;
  renderAll();
}

$sortToggle.addEventListener('click', (e) => {
  e.stopPropagation();
  const dd = $sortDropdown;
  const show = dd.style.display === 'none';
  dd.style.display = show ? '' : 'none';
  if (show) {
    const rect = $sortToggle.getBoundingClientRect();
    dd.style.top = (rect.bottom + 4) + 'px';
    dd.style.right = (window.innerWidth - rect.right) + 'px';
    setTimeout(() => document.addEventListener('click', () => { dd.style.display = 'none'; }, { once: true }), 10);
  }
});

document.querySelectorAll('.sort-option').forEach(btn => {
  btn.addEventListener('click', () => setSortBy(btn.dataset.sort));
});

if ($sortSelect) {
  $sortSelect.value = state.sortBy;
  $sortSelect.addEventListener('change', (e) => setSortBy(e.target.value));
}

function sortConversations(convs) {
  const sorted = [...convs];
  switch (state.sortBy) {
    case 'recent':
      sorted.sort((a, b) => new Date(b.lastActivity) - new Date(a.lastActivity));
      break;
    case 'status':
      sorted.sort((a, b) => {
        const oa = STATUS_CONFIG[a.status]?.order ?? 99;
        const ob = STATUS_CONFIG[b.status]?.order ?? 99;
        return oa !== ob ? oa - ob : new Date(b.lastActivity) - new Date(a.lastActivity);
      });
      break;
    case 'name':
      sorted.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      break;
    case 'repo':
      sorted.sort((a, b) => {
        const ra = a.repo || 'zzz';
        const rb = b.repo || 'zzz';
        return ra !== rb ? ra.localeCompare(rb) : new Date(b.lastActivity) - new Date(a.lastActivity);
      });
      break;
  }
  return sorted;
}

// ─── WebSocket Connection ────────────────────────────────────────────────────
function connectWebSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  state.ws = new WebSocket(`${protocol}//${location.host}`);

  state.ws.onopen = () => {
    state.reconnectAttempts = 0;
    $connectionDot.className = 'connection-dot connected';
  };

  state.ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    switch (data.type) {
      case 'initial':
      case 'refresh':
        state.conversations = data.conversations;
        state.statusCounts = data.statusCounts;
        if (data.repos) state.repos = data.repos;
        renderAll();
        $loadingOverlay.classList.add('hidden');
        break;
      case 'conversation-updated':
        handleConversationUpdate(data.conversation);
        break;
    }
  };

  state.ws.onclose = () => {
    $connectionDot.className = 'connection-dot disconnected';
    const delay = Math.min(1000 * Math.pow(2, state.reconnectAttempts), 30000);
    state.reconnectAttempts++;
    setTimeout(connectWebSocket, delay);
  };

  state.ws.onerror = () => { state.ws.close(); };
}

function handleConversationUpdate(updated) {
  const index = state.conversations.findIndex(c => c.id === updated.id);
  if (index >= 0) {
    const old = state.conversations[index];
    state.conversations[index] = updated;
    if (old.status !== updated.status) {
      showToast(`${STATUS_CONFIG[updated.status]?.icon || '📋'} ${truncate(updated.title, 40)} → ${STATUS_CONFIG[updated.status]?.label || updated.status}`);
    }
  } else {
    state.conversations.unshift(updated);
    showToast(`🆕 New: ${truncate(updated.title, 40)}`);
  }
  updateStatusCounts();
  renderAll();

  // Flash in grid
  setTimeout(() => {
    const card = document.querySelector(`[data-id="${updated.id}"]`);
    if (card) { card.classList.add('flash'); setTimeout(() => card.classList.remove('flash'), 1000); }
  }, 50);

  if (state.selectedId === updated.id) {
    if (state.viewMode === 'grid') renderDetailPanel(updated);
    if (state.viewMode === 'chat') renderChatHeader(updated);
  }
}

function updateStatusCounts() {
  state.statusCounts = {};
  for (const c of state.conversations) {
    state.statusCounts[c.status] = (state.statusCounts[c.status] || 0) + 1;
  }
  const repos = new Set();
  for (const c of state.conversations) { if (c.repo) repos.add(c.repo); }
  state.repos = [...repos].sort();
}

// ─── Filter & Sort ───────────────────────────────────────────────────────────
function getFiltered() {
  let filtered = state.conversations;
  if (state.activeFilter) filtered = filtered.filter(c => c.status === state.activeFilter);
  if (state.activeRepo) filtered = filtered.filter(c => c.repo === state.activeRepo);
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    filtered = filtered.filter(c =>
      (c.title && c.title.toLowerCase().includes(q)) ||
      (c.summary && c.summary.toLowerCase().includes(q)) ||
      (c.id && c.id.toLowerCase().includes(q)) ||
      (c.repo && c.repo.toLowerCase().includes(q))
    );
  }
  return sortConversations(filtered);
}

function toggleFilter(status) {
  state.activeFilter = state.activeFilter === status ? null : status;
  renderAll();
}

function toggleRepoFilter(repo) {
  state.activeRepo = state.activeRepo === repo ? null : repo;
  renderAll();
}

function toggleGroupByRepo() {
  state.groupByRepo = !state.groupByRepo;
  renderAll();
}

$searchInput.addEventListener('input', (e) => { state.searchQuery = e.target.value; renderAll(); });

// ─── Render All ──────────────────────────────────────────────────────────────
function renderAll() {
  renderStatusBar();
  if (state.viewMode === 'grid') renderGrid();
  if (state.viewMode === 'chat') renderChatList();
}

// ─── Status Bar ──────────────────────────────────────────────────────────────
function renderStatusBar() {
  const pills = Object.entries(STATUS_CONFIG)
    .map(([key, cfg]) => {
      const count = state.statusCounts[key] || 0;
      if (count === 0) return '';
      const active = state.activeFilter === key ? 'active' : '';
      return `<button class="status-pill ${active}" onclick="toggleFilter('${key}')">
        <span class="dot" style="background:${cfg.color}"></span>
        <span class="count">${count}</span><span>${cfg.label}</span>
      </button>`;
    }).join('');

  const repoPills = state.repos.map(repo => {
    const active = state.activeRepo === repo ? 'active' : '';
    return `<button class="status-pill repo-pill ${active}" onclick="toggleRepoFilter('${escapeAttr(repo)}')">
      <span class="dot" style="background: var(--accent)"></span><span>${escapeHtml(repo)}</span>
    </button>`;
  }).join('');

  const groupToggle = state.repos.length > 0 && state.viewMode === 'grid' ? `
    <button class="status-pill ${state.groupByRepo ? 'active' : ''}" onclick="toggleGroupByRepo()">📂 Repo</button>
  ` : '';

  $statusBar.innerHTML = pills + (repoPills ? `<span class="pill-divider"></span>` + repoPills : '') + groupToggle;
}

// ═══════════════════════════════════════════════════════════════════════════
// GRID VIEW
// ═══════════════════════════════════════════════════════════════════════════

function renderGrid() {
  const filtered = getFiltered();

  if (filtered.length === 0) {
    $grid.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div>
      <div class="empty-text">${state.activeFilter || state.searchQuery || state.activeRepo ? 'No agents match the filter' : 'No conversations found'}</div></div>`;
    return;
  }

  if (state.groupByRepo) {
    const groups = {};
    const noRepo = [];
    for (const conv of filtered) {
      if (conv.repo) { (groups[conv.repo] = groups[conv.repo] || []).push(conv); }
      else { noRepo.push(conv); }
    }
    let html = '';
    for (const [repo, convs] of Object.entries(groups).sort()) {
      html += `<div class="repo-group-header"><span class="repo-group-icon">📂</span> ${escapeHtml(repo)} <span class="repo-group-count">${convs.length}</span></div>`;
      html += convs.map(c => renderCard(c)).join('');
    }
    if (noRepo.length > 0) {
      html += `<div class="repo-group-header"><span class="repo-group-icon">📁</span> Sin repositorio <span class="repo-group-count">${noRepo.length}</span></div>`;
      html += noRepo.map(c => renderCard(c)).join('');
    }
    $grid.innerHTML = html;
  } else {
    $grid.innerHTML = filtered.map(conv => renderCard(conv)).join('');
  }
}

function renderCard(conv) {
  const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
  const isSelected = conv.id === state.selectedId;
  let progressHtml = '';
  if (conv.taskProgress && conv.taskProgress.total > 0) {
    progressHtml = `<div class="card-progress"><div class="card-progress-fill" style="width: ${conv.taskProgress.percent}%"></div></div>`;
  }
  const repoTag = conv.repo ? `<span class="card-repo-tag">${escapeHtml(conv.repo)}</span>` : '';
  const manualBadge = conv.manualStatus ? `<span class="card-manual-badge" style="color: ${cfg.color}">manual</span>` : '';

  return `
    <div class="conv-card ${isSelected ? 'selected' : ''}" data-id="${conv.id}"
         style="--card-accent: ${cfg.color}; --status-color: ${cfg.color}; --status-bg: ${cfg.color}15"
         onclick="selectConversation('${conv.id}')"
         oncontextmenu="showCardMenu(event, '${conv.id}')">
      <div class="card-header">
        <div class="card-status ${conv.status}"><span class="status-dot"></span> ${cfg.label} ${manualBadge}</div>
        <span class="card-time">${conv.lastActivityRelative}</span>
      </div>
      <div class="card-title">${escapeHtml(conv.title)}</div>
      ${conv.summary ? `<div class="card-summary">${escapeHtml(conv.summary)}</div>` : ''}
      <div class="card-footer">
        <span class="card-id">${conv.id.substring(0, 8)}</span>
        ${repoTag}
        ${conv.artifactCount > 0 ? `<span class="card-artifacts">📄 ${conv.artifactCount}</span>` : ''}
        ${conv.taskProgress ? `<span class="card-artifacts">${conv.taskProgress.completed}/${conv.taskProgress.total}</span>` : ''}
      </div>
      ${progressHtml}
    </div>
  `;
}

// ═══════════════════════════════════════════════════════════════════════════
// CHAT VIEW — Left sidebar list
// ═══════════════════════════════════════════════════════════════════════════

function renderChatList() {
  const filtered = getFiltered();

  if (filtered.length === 0) {
    $chatList.innerHTML = `<div class="chat-list-empty">No hay conversaciones</div>`;
    return;
  }

  $chatList.innerHTML = filtered.map(conv => {
    const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
    const isSelected = conv.id === state.selectedId;
    const title = conv.title || `Conversation ${conv.id.substring(0, 8)}`;
    const progress = conv.taskProgress && conv.taskProgress.total > 0
      ? `<span class="chat-row-progress">${conv.taskProgress.completed}/${conv.taskProgress.total}</span>`
      : '';
    const repoTag = conv.repo
      ? `<span class="chat-row-repo">${escapeHtml(conv.repo)}</span>`
      : '';

    return `
      <div class="chat-row ${isSelected ? 'selected' : ''}" data-id="${conv.id}"
           onclick="selectChatConversation('${conv.id}')"
           oncontextmenu="showCardMenu(event, '${conv.id}')">
        <div class="chat-row-dot" style="background: ${cfg.color}" title="${cfg.label}"></div>
        <div class="chat-row-content">
          <div class="chat-row-title">${escapeHtml(truncate(title, 50))}</div>
          <div class="chat-row-meta">
            <span class="chat-row-time">${conv.lastActivityRelative}</span>
            ${progress}
            ${repoTag}
          </div>
        </div>
        ${conv.manualStatus ? `<span class="chat-row-badge" style="color: ${cfg.color}">${cfg.icon}</span>` : ''}
      </div>
    `;
  }).join('');
}

// ─── Select in Chat View ─────────────────────────────────────────────────────
async function selectChatConversation(id) {
  // If same conversation, do nothing
  if (state.selectedId === id) return;

  state.selectedId = id;
  renderChatList();

  const conv = state.conversations.find(c => c.id === id);
  if (!conv) return;

  // Fetch full details
  try {
    const res = await fetch(`/api/conversations/${id}`);
    const fullConv = await res.json();

    // Show active panel
    $chatMainEmpty.style.display = 'none';
    $chatMainActive.style.display = '';

    renderChatHeader(fullConv);
    renderChatBody(fullConv);
  } catch (e) {
    console.error('Failed to fetch conversation:', e);
  }
}

function renderChatHeader(conv) {
  const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
  $chatMainHeader.innerHTML = `
    <div class="chat-header-left">
      <span class="chat-header-dot" style="background: ${cfg.color}"></span>
      <span class="chat-header-title">${escapeHtml(conv.title)}</span>
      <span class="chat-header-status" style="color: ${cfg.color}">${cfg.label}</span>
      ${conv.repo ? `<span class="chat-header-repo">${escapeHtml(conv.repo)}</span>` : ''}
    </div>
    <div class="chat-header-actions">
      <button class="chat-header-btn antigravity-btn" onclick="openAntigravityConv('${conv.id}')" title="Abrir en Antigravity Desktop">🚀 Abrir</button>
      <button class="chat-header-btn" onclick="showChatInfo('${conv.id}')" title="Ver artefactos e info">📄 Info</button>
      <button class="chat-header-btn" onclick="openInlineChatTerminal('${conv.id}', '${escapeAttr(conv.title)}')" title="Abrir terminal">📟 Terminal</button>
    </div>
  `;
}

async function renderChatBody(conv) {
  // Show artifacts content (task.md, walkthrough, plan) as readable chat log
  let artifactsHtml = '';
  const priorityArtifacts = ['task.md', 'implementation_plan.md', 'walkthrough.md'];
  const existingArtifacts = conv.artifacts ? conv.artifacts.filter(a => priorityArtifacts.includes(a.name)) : [];
  const otherArtifacts = conv.artifacts ? conv.artifacts.filter(a => !priorityArtifacts.includes(a.name) && !a.name.endsWith('.metadata.json')) : [];

  // Load artifact contents
  for (const artifact of existingArtifacts) {
    try {
      const res = await fetch(`/api/conversations/${conv.id}/artifacts/${artifact.name}`);
      const data = await res.json();
      const icon = artifact.name === 'task.md' ? '📋' : artifact.name === 'walkthrough.md' ? '📝' : '📐';
      const label = artifact.name === 'task.md' ? 'Task Progress' : artifact.name === 'walkthrough.md' ? 'Walkthrough' : 'Implementation Plan';
      artifactsHtml += `
        <div class="chat-artifact-section">
          <div class="chat-artifact-header" onclick="this.parentElement.classList.toggle('collapsed')">
            <span>${icon} ${label}</span>
            <span class="chat-artifact-toggle">▼</span>
          </div>
          <div class="chat-artifact-body">
            <div class="markdown-content">${renderMarkdown(data.content)}</div>
          </div>
        </div>
      `;
    } catch (e) { /* skip */ }
  }

  // Summary and details
  $chatMainBody.innerHTML = `
    <div class="chat-body-welcome">
      <div class="chat-body-summary">${conv.summary ? escapeHtml(conv.summary) : 'Sin resumen disponible'}</div>
      ${conv.taskProgress && conv.taskProgress.total > 0 ? `
        <div class="chat-body-progress">
          <div class="progress-bar-lg"><div class="fill" style="width: ${conv.taskProgress.percent}%"></div></div>
          <span class="chat-body-progress-text">${conv.taskProgress.completed}/${conv.taskProgress.total} tareas (${conv.taskProgress.percent}%)</span>
        </div>
      ` : ''}
      <div class="chat-body-actions">
        <button class="chat-action-btn primary" onclick="openAntigravityConv('${conv.id}')">
          🚀 Abrir en Antigravity
        </button>
        <button class="chat-action-btn" onclick="openInlineChatTerminal('${conv.id}', '${escapeAttr(conv.title)}')">
          📟 Terminal
        </button>
      </div>
      <div class="chat-body-details">
        <div class="detail-row"><span>ID</span><span style="font-family: var(--font-mono); font-size: 0.7rem">${conv.id}</span></div>
        <div class="detail-row"><span>Última actividad</span><span>${new Date(conv.lastActivity).toLocaleString()}</span></div>
        <div class="detail-row"><span>Artefactos</span><span>${conv.artifactCount}</span></div>
        <div class="detail-row"><span>Tamaño sesión</span><span>${formatBytes(conv.pbSize)}</span></div>
      </div>
      ${artifactsHtml}
      ${otherArtifacts.length > 0 ? `
        <div class="chat-artifact-section">
          <div class="chat-artifact-header" onclick="this.parentElement.classList.toggle('collapsed')">
            <span>📁 Otros artefactos (${otherArtifacts.length})</span>
            <span class="chat-artifact-toggle">▼</span>
          </div>
          <div class="chat-artifact-body">
            ${otherArtifacts.map(a => `
              <div class="artifact-item" onclick="loadChatArtifact('${conv.id}', '${a.name}')">
                <span class="artifact-name">${a.name}</span>
                <span class="artifact-size">${formatBytes(a.size)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function openAntigravityConv(convId) {
  // Open the conversation in Antigravity desktop app via protocol handler
  window.open(`antigravity://conversation/${convId}`, '_blank');
  showToast('🚀 Abriendo en Antigravity...');
}

async function loadChatArtifact(convId, name) {
  try {
    const res = await fetch(`/api/conversations/${convId}/artifacts/${name}`);
    const data = await res.json();
    $chatMainBody.innerHTML = `
      <div class="chat-body-welcome">
        <button class="chat-action-btn" onclick="showChatInfo('${convId}')" style="margin-bottom: var(--space-4)">← Volver</button>
        <h3 style="font-family: var(--font-mono); font-size: 0.85rem; color: var(--accent); margin-bottom: var(--space-4)">${name}</h3>
        <div class="markdown-content">${renderMarkdown(data.content)}</div>
      </div>
    `;
  } catch(e) { showToast('Error loading artifact'); }
}

// Open inline terminal IN the chat body area
async function openInlineChatTerminal(convId, title) {
  // Close previous inline terminal if exists
  if (state.chatTerminalId) {
    try {
      const t = termState.terminals.get(state.chatTerminalId);
      if (t) { await closeTerminal(state.chatTerminalId); }
    } catch (e) {}
    state.chatTerminalId = null;
  }

  // Create terminal on backend (clean shell — no gemini --resume)
  const res = await fetch('/api/terminals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: title, convId, cols: 120, rows: 30 })
  });
  const termInfo = await res.json();
  state.chatTerminalId = termInfo.id;

  // Create xterm instance
  const xterm = new Terminal({
    fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', monospace",
    fontSize: 13,
    lineHeight: 1.3,
    allowTransparency: true,
    cursorBlink: true,
    cursorStyle: 'bar',
    theme: typeof XTERM_THEME !== 'undefined' ? XTERM_THEME : { background: '#0d1117', foreground: '#e6edf3' },
    scrollback: 10000,
    convertEol: true
  });

  const fitAddon = new FitAddon.FitAddon();
  xterm.loadAddon(fitAddon);
  try { xterm.loadAddon(new WebLinksAddon.WebLinksAddon()); } catch(e) {}

  // Replace body content with terminal
  $chatMainBody.innerHTML = `<div class="chat-inline-terminal" id="chatInlineTerminal"></div>`;
  const container = $('chatInlineTerminal');
  xterm.open(container);

  // Connect WS
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal/${termInfo.id}`);

  ws.onopen = () => {
    setTimeout(() => {
      fitAddon.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: xterm.cols, rows: xterm.rows }));
    }, 100);
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'output') xterm.write(data.data);
      else if (data.type === 'exit') xterm.write(`\r\n\x1b[33m[Terminal exited]\x1b[0m\r\n`);
      else if (data.type === 'error') xterm.write(`\r\n\x1b[31m[Error: ${data.message}]\x1b[0m\r\n`);
    } catch (e) { xterm.write(event.data); }
  };

  ws.onclose = () => xterm.write('\r\n\x1b[90m[Connection closed]\x1b[0m\r\n');

  xterm.onData((data) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'input', data })); });
  xterm.onResize(({ cols, rows }) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols, rows })); });

  // Store reference for cleanup
  state._inlineXterm = xterm;
  state._inlineWs = ws;
  state._inlineFit = fitAddon;

  // Observe resize
  const resizeObs = new ResizeObserver(() => { try { fitAddon.fit(); } catch(e) {} });
  resizeObs.observe(container);

  xterm.focus();
}

async function openShellForConv(convId, title) {
  await createTerminal({ label: title || convId.substring(0, 8), convId });
}

async function showChatInfo(convId) {
  try {
    const res = await fetch(`/api/conversations/${convId}`);
    const conv = await res.json();
    renderChatBody(conv);
  } catch (e) {
    showToast('Error loading conversation');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// GRID VIEW - Detail Panel
// ═══════════════════════════════════════════════════════════════════════════

let currentTab = 'overview';

async function selectConversation(id) {
  if (state.selectedId === id) {
    state.selectedId = null;
    $detailPanel.classList.remove('open');
    renderGrid();
    return;
  }
  state.selectedId = id;
  renderGrid();
  try {
    const res = await fetch(`/api/conversations/${id}`);
    const conv = await res.json();
    renderDetailPanel(conv);
    $detailPanel.classList.add('open');
  } catch (e) { console.error(e); }
}

function renderDetailPanel(conv) {
  const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
  $detailTitle.textContent = conv.title;
  $detailMeta.innerHTML = `
    <span class="overview-status-badge" style="background: ${cfg.color}15; color: ${cfg.color}">${cfg.icon} ${cfg.label}</span>
    <span>${conv.lastActivityRelative}</span>
    ${conv.repo ? `<span class="detail-repo-tag">${escapeHtml(conv.repo)}</span>` : ''}
  `;
  renderTab(currentTab, conv);
}

function renderTab(tab, conv) {
  currentTab = tab;
  document.querySelectorAll('#detailPanel .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  if (!conv) conv = state.conversations.find(c => c.id === state.selectedId);
  if (!conv) return;
  switch (tab) {
    case 'overview': renderOverviewTab(conv); break;
    case 'task': renderTaskTab(conv); break;
    case 'artifacts': renderArtifactsTab(conv); break;
    case 'terminal': renderTerminalTab(conv); break;
  }
}

function renderOverviewTab(conv) {
  const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
  let html = `<div class="overview-section"><h3>Acciones rápidas</h3><div class="quick-actions">
    <button class="quick-btn ${conv.manualStatus === 'trabajando' ? 'active' : ''}" onclick="setManualStatus('${conv.id}', '${conv.manualStatus === 'trabajando' ? '' : 'trabajando'}')">🔨 Trabajando</button>
    <button class="quick-btn ${conv.manualStatus === 'pendiente' ? 'active' : ''}" onclick="setManualStatus('${conv.id}', '${conv.manualStatus === 'pendiente' ? '' : 'pendiente'}')">⏳ Pendiente</button>
    <button class="quick-btn ${conv.manualStatus === 'concluida' ? 'active' : ''}" onclick="setManualStatus('${conv.id}', '${conv.manualStatus === 'concluida' ? '' : 'concluida'}')">✅ Concluida</button>
    ${conv.manualStatus ? `<button class="quick-btn" onclick="setManualStatus('${conv.id}', '')">↩️ Auto</button>` : ''}
  </div></div>`;

  if (conv.summary) html += `<div class="overview-section"><h3>Summary</h3><p class="overview-summary">${escapeHtml(conv.summary)}</p></div>`;

  if (conv.taskProgress && conv.taskProgress.total > 0) {
    const tp = conv.taskProgress;
    html += `<div class="overview-section"><h3>Task Progress</h3><div class="task-progress-detail">
      <div class="progress-row"><span class="label">Completed</span><span class="value" style="color: var(--status-active)">${tp.completed}</span></div>
      <div class="progress-row"><span class="label">In Progress</span><span class="value" style="color: var(--status-processing)">${tp.inProgress}</span></div>
      <div class="progress-row"><span class="label">Pending</span><span class="value">${tp.pending}</span></div>
      <div class="progress-bar-lg"><div class="fill" style="width: ${tp.percent}%"></div></div>
      <div class="progress-row" style="margin-top: var(--space-2)"><span class="label">Overall</span><span class="value">${tp.percent}%</span></div>
    </div></div>`;
  }

  html += `<div class="overview-section"><h3>Details</h3><div class="task-progress-detail">
    <div class="progress-row"><span class="label">ID</span><span class="value" style="font-size: 0.65rem">${conv.id}</span></div>
    <div class="progress-row"><span class="label">Last Activity</span><span class="value">${new Date(conv.lastActivity).toLocaleString()}</span></div>
    <div class="progress-row"><span class="label">Artifacts</span><span class="value">${conv.artifactCount}</span></div>
    <div class="progress-row"><span class="label">Session Size</span><span class="value">${formatBytes(conv.pbSize)}</span></div>
  </div></div>`;

  $detailContent.innerHTML = html;
}

async function renderTaskTab(conv) {
  const taskArtifact = conv.artifacts.find(a => a.name === 'task.md');
  if (!taskArtifact) { $detailContent.innerHTML = `<div class="empty-state"><div class="empty-icon">📋</div><div class="empty-text">No task.md</div></div>`; return; }
  try {
    const res = await fetch(`/api/conversations/${conv.id}/artifacts/task.md`);
    const data = await res.json();
    $detailContent.innerHTML = `<div class="markdown-content">${renderMarkdown(data.content)}</div>`;
  } catch (e) { $detailContent.innerHTML = `<div class="empty-state"><div class="empty-text">Error loading task.md</div></div>`; }
}

function renderArtifactsTab(conv) {
  if (!conv.artifacts || conv.artifacts.length === 0) {
    $detailContent.innerHTML = `<div class="empty-state"><div class="empty-icon">📁</div><div class="empty-text">No artifacts</div></div>`;
    return;
  }
  $detailContent.innerHTML = conv.artifacts.map(a => `
    <div class="artifact-item" onclick="loadArtifact('${conv.id}', '${a.name}')">
      <div><div class="artifact-name">${a.name}</div><div class="artifact-size">${formatBytes(a.size)} · ${a.type}</div></div>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
    </div>
  `).join('');
}

function renderTerminalTab(conv) {
  $detailContent.innerHTML = `<div class="overview-section">
    <h3>Terminal Interactivo</h3>
    <p class="overview-summary" style="margin-bottom: var(--space-4)">Abre una terminal para interactuar con este agente.</p>
    <div class="quick-actions" style="flex-direction: column; gap: var(--space-3)">
      <button class="quick-btn" style="padding: var(--space-3) var(--space-4); font-size: 0.85rem; justify-content: center" onclick="openGeminiTerminal('${conv.id}', '${escapeAttr(conv.title)}')">📟 Abrir Gemini CLI (resume)</button>
      <button class="quick-btn" style="padding: var(--space-3) var(--space-4); font-size: 0.85rem; justify-content: center" onclick="createTerminal({ label: '${escapeAttr(conv.title || conv.id.substring(0,8))}', convId: '${conv.id}' })">💻 Shell</button>
    </div>
  </div>`;
}

async function loadArtifact(convId, name) {
  try {
    const res = await fetch(`/api/conversations/${convId}/artifacts/${name}`);
    const data = await res.json();
    $detailContent.innerHTML = `
      <div style="margin-bottom: var(--space-4)"><button class="tab" onclick="renderTab('artifacts')" style="border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); cursor: pointer;">← Back</button></div>
      <h3 style="font-family: var(--font-mono); font-size: 0.85rem; color: var(--text-accent); margin-bottom: var(--space-4)">${name}</h3>
      <div class="markdown-content">${renderMarkdown(data.content)}</div>`;
  } catch (e) { showToast('Error loading artifact'); }
}

$detailClose.addEventListener('click', () => { state.selectedId = null; $detailPanel.classList.remove('open'); renderGrid(); });
document.querySelectorAll('#detailPanel .tab').forEach(tab => { tab.addEventListener('click', () => renderTab(tab.dataset.tab)); });

// ═══════════════════════════════════════════════════════════════════════════
// CONTEXT MENU
// ═══════════════════════════════════════════════════════════════════════════

let activeMenu = null;

function showCardMenu(event, convId) {
  event.preventDefault();
  event.stopPropagation();
  closeMenu();
  const conv = state.conversations.find(c => c.id === convId);
  if (!conv) return;

  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.innerHTML = `
    <div class="menu-section-title">Estado manual</div>
    <button class="menu-item ${conv.manualStatus === 'trabajando' ? 'active' : ''}" onclick="setManualStatus('${convId}', '${conv.manualStatus === 'trabajando' ? '' : 'trabajando'}')">🔨 Trabajando</button>
    <button class="menu-item ${conv.manualStatus === 'pendiente' ? 'active' : ''}" onclick="setManualStatus('${convId}', '${conv.manualStatus === 'pendiente' ? '' : 'pendiente'}')">⏳ Pendiente</button>
    <button class="menu-item ${conv.manualStatus === 'concluida' ? 'active' : ''}" onclick="setManualStatus('${convId}', '${conv.manualStatus === 'concluida' ? '' : 'concluida'}')">✅ Concluida</button>
    ${conv.manualStatus ? `<button class="menu-item" onclick="setManualStatus('${convId}', '')">↩️ Auto-detectar</button>` : ''}
    <div class="menu-divider"></div>
    <button class="menu-item antigravity-menu-item" onclick="closeMenu(); openAntigravityConv('${convId}')">🚀 Abrir en Antigravity</button>
    <button class="menu-item" onclick="closeMenu(); openGeminiTerminal('${convId}', '${escapeAttr(conv.title)}')">📟 Abrir Terminal</button>
    <button class="menu-item" onclick="promptRename('${convId}')">✏️ Renombrar</button>
    <button class="menu-item" onclick="promptRepo('${convId}')">📂 Asignar repositorio</button>
    ${conv.repo ? `<button class="menu-item" onclick="clearRepo('${convId}')">🗑️ Quitar repositorio</button>` : ''}
    ${conv.customName ? `<button class="menu-item" onclick="clearName('${convId}')">↩️ Restaurar nombre</button>` : ''}
  `;
  const x = Math.min(event.clientX, window.innerWidth - 220);
  const y = Math.min(event.clientY, window.innerHeight - 350);
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  document.body.appendChild(menu);
  activeMenu = menu;
  setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 50);
}

function closeMenu() { if (activeMenu) { activeMenu.remove(); activeMenu = null; } }

// ─── Actions ─────────────────────────────────────────────────────────────────
async function setManualStatus(convId, status) {
  closeMenu();
  const result = await apiPatch(convId, { manualStatus: status || null });
  if (result.ok) showToast(`${STATUS_CONFIG[status]?.icon || '↩️'} ${STATUS_CONFIG[status]?.label || 'Auto'}`);
}

async function promptRename(convId) {
  closeMenu();
  const conv = state.conversations.find(c => c.id === convId);
  showInputModal('Renombrar conversación', conv?.customName || conv?.title || '', async (newName) => {
    if (newName !== null) { await apiPatch(convId, { customName: newName.trim() || null }); showToast('✏️ Nombre actualizado'); }
  });
}

async function promptRepo(convId) {
  closeMenu();
  const conv = state.conversations.find(c => c.id === convId);
  showInputModal('Asignar repositorio', conv?.repo || '', async (repo) => {
    if (repo !== null) { await apiPatch(convId, { repo: repo.trim() || null }); showToast('📂 Repositorio asignado'); }
  }, state.repos);
}

async function clearRepo(convId) { closeMenu(); await apiPatch(convId, { repo: null }); showToast('🗑️ Repositorio removido'); }
async function clearName(convId) { closeMenu(); await apiPatch(convId, { customName: null }); showToast('↩️ Nombre restaurado'); }

// ─── Input Modal ─────────────────────────────────────────────────────────────
function showInputModal(title, defaultValue, callback, suggestions = []) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  const suggestionsHtml = suggestions.length > 0
    ? `<div class="modal-suggestions">${suggestions.map(s => `<button class="modal-suggestion" onclick="document.getElementById('modalInput').value='${escapeAttr(s)}'">${escapeHtml(s)}</button>`).join('')}</div>` : '';
  overlay.innerHTML = `<div class="modal-box"><h3 class="modal-title">${title}</h3>
    <input type="text" id="modalInput" class="modal-input" value="${escapeAttr(defaultValue)}" autofocus>
    ${suggestionsHtml}
    <div class="modal-actions"><button class="modal-btn modal-cancel" id="modalCancel">Cancelar</button><button class="modal-btn modal-ok" id="modalOk">Guardar</button></div></div>`;
  document.body.appendChild(overlay);
  const input = $('modalInput'); input.select();
  const cleanup = () => overlay.remove();
  $('modalCancel').onclick = () => { callback(null); cleanup(); };
  $('modalOk').onclick = () => { callback(input.value); cleanup(); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { callback(input.value); cleanup(); } if (e.key === 'Escape') { callback(null); cleanup(); } });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) { callback(null); cleanup(); } });
}

// ─── Simple Markdown ─────────────────────────────────────────────────────────
function renderMarkdown(text) {
  if (!text) return '';
  let html = escapeHtml(text);
  html = html.replace(/^- \[x\] (.+)$/gm, '<div class="task-check completed"><span class="check-icon">✓</span><span>$1</span></div>');
  html = html.replace(/^- \[\/\] (.+)$/gm, '<div class="task-check in-progress"><span class="check-icon">◐</span><span>$1</span></div>');
  html = html.replace(/^- \[ \] (.+)$/gm, '<div class="task-check pending"><span class="check-icon"> </span><span>$1</span></div>');
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre><code>$2</code></pre>');
  html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
  html = html.replace(/\n\n/g, '</p><p>');
  html = html.replace(/\n/g, '<br>');
  return `<p>${html}</p>`;
}

// ─── Toast ───────────────────────────────────────────────────────────────────
function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  $toastContainer.appendChild(toast);
  setTimeout(() => { toast.classList.add('exit'); setTimeout(() => toast.remove(), 300); }, 3000);
}

// ─── Utilities ───────────────────────────────────────────────────────────────
function escapeHtml(str) { if (!str) return ''; const div = document.createElement('div'); div.textContent = str; return div.innerHTML; }
function escapeAttr(str) { if (!str) return ''; return str.replace(/'/g, '&#39;').replace(/"/g, '&quot;'); }
function truncate(str, len) { if (!str) return ''; return str.length > len ? str.substring(0, len) + '…' : str; }
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

// ─── Chat Sidebar Resize ─────────────────────────────────────────────────────
const $chatResizeHandle = $('chatResizeHandle');
if ($chatResizeHandle) {
  let dragging = false;
  $chatResizeHandle.addEventListener('mousedown', (e) => {
    dragging = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const sidebar = $('chatSidebar');
    const newWidth = Math.max(200, Math.min(e.clientX, window.innerWidth - 300));
    sidebar.style.width = newWidth + 'px';
    // refit inline terminal if exists
    if (state._inlineFit) try { state._inlineFit.fit(); } catch(e) {}
  });
  window.addEventListener('mouseup', () => { if (dragging) { dragging = false; document.body.style.cursor = ''; document.body.style.userSelect = ''; } });
}

// ─── Keyboard Shortcuts ──────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMenu();
    if (state.viewMode === 'grid') { state.selectedId = null; $detailPanel.classList.remove('open'); renderGrid(); }
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); $searchInput.focus(); }
});

// ─── Notifications ───────────────────────────────────────────────────────────
if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();

// ─── Initialize ──────────────────────────────────────────────────────────────
setViewMode(state.viewMode);
connectWebSocket();

setTimeout(async () => {
  if (state.conversations.length === 0) {
    try {
      const res = await fetch('/api/conversations');
      const data = await res.json();
      state.conversations = data.conversations;
      state.statusCounts = data.statusCounts;
      state.repos = data.repos || [];
      renderAll();
      $loadingOverlay.classList.add('hidden');
    } catch (e) { $loadingOverlay.classList.add('hidden'); showToast('Failed to connect'); }
  }
}, 3000);
