/* ═══════════════════════════════════════════════════════════════════════════
   Antigravity Orquestador — Terminal Manager (Frontend)
   xterm.js-based interactive terminal sessions for agent interaction
   ═══════════════════════════════════════════════════════════════════════════ */

// ─── Terminal State ──────────────────────────────────────────────────────────
const termState = {
  terminals: new Map(),  // termId → { xterm, ws, fitAddon, tab }
  activeTermId: null,
  drawerOpen: false,
  drawerHeight: 350
};

const $drawer = document.getElementById('terminalDrawer');
const $termBody = document.getElementById('terminalBody');
const $termTabs = document.getElementById('terminalTabs');
const $termNewBtn = document.getElementById('termNewBtn');
const $termToggleBtn = document.getElementById('termToggleBtn');
const $termCloseBtn = document.getElementById('termCloseBtn');
const $drawerHeader = document.getElementById('terminalDrawerHeader');

// ─── xterm.js Theme ──────────────────────────────────────────────────────────
const XTERM_THEME = {
  background: '#0d1117',
  foreground: '#e6edf3',
  cursor: '#e6edf3',
  cursorAccent: '#0d1117',
  selectionBackground: '#3b82f640',
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39d2c0',
  white: '#e6edf3',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc'
};

// ─── Create Terminal ─────────────────────────────────────────────────────────
async function createTerminal(options = {}) {
  const { label, cwd, convId, command } = options;

  // Create PTY on backend
  const res = await fetch('/api/terminals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, cwd, convId, command, cols: 120, rows: 25 })
  });
  const termInfo = await res.json();
  const termId = termInfo.id;

  // Create xterm.js instance
  const xterm = new Terminal({
    fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', monospace",
    fontSize: 13,
    lineHeight: 1.3,
    allowTransparency: true,
    cursorBlink: true,
    cursorStyle: 'bar',
    theme: XTERM_THEME,
    scrollback: 5000,
    convertEol: true
  });

  const fitAddon = new FitAddon.FitAddon();
  xterm.loadAddon(fitAddon);

  try {
    const webLinksAddon = new WebLinksAddon.WebLinksAddon();
    xterm.loadAddon(webLinksAddon);
  } catch (e) {}

  // Create container element
  const container = document.createElement('div');
  container.className = 'terminal-container';
  container.id = `term-container-${termId}`;
  $termBody.appendChild(container);

  // Open xterm in container
  xterm.open(container);

  // Connect WebSocket
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${protocol}//${location.host}/ws/terminal/${termId}`);

  ws.onopen = () => {
    // Fit after a small delay to let the container render
    setTimeout(() => {
      fitAddon.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: xterm.cols, rows: xterm.rows }));
    }, 100);
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'output') {
        xterm.write(data.data);
      } else if (data.type === 'exit') {
        xterm.write(`\r\n\x1b[33m[Terminal exited with code ${data.exitCode}]\x1b[0m\r\n`);
      } else if (data.type === 'error') {
        xterm.write(`\r\n\x1b[31m[Error: ${data.message}]\x1b[0m\r\n`);
      }
    } catch (e) {
      xterm.write(event.data);
    }
  };

  ws.onclose = () => {
    xterm.write('\r\n\x1b[90m[Connection closed]\x1b[0m\r\n');
  };

  // Forward user input → WebSocket
  xterm.onData((data) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'input', data }));
    }
  });

  // Handle resize
  xterm.onResize(({ cols, rows }) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    }
  });

  // Store
  termState.terminals.set(termId, {
    xterm, ws, fitAddon, container,
    label: label || termInfo.label,
    convId
  });

  // Open drawer if not open
  if (!termState.drawerOpen) {
    toggleDrawer(true);
  }

  // Switch to this terminal
  switchTerminal(termId);
  renderTerminalTabs();

  return termId;
}

// ─── Switch Terminal ─────────────────────────────────────────────────────────
function switchTerminal(termId) {
  // Hide all containers
  for (const [id, t] of termState.terminals) {
    t.container.classList.toggle('active', id === termId);
  }

  termState.activeTermId = termId;
  renderTerminalTabs();

  // Fit the active terminal
  const t = termState.terminals.get(termId);
  if (t) {
    setTimeout(() => {
      t.fitAddon.fit();
      t.xterm.focus();
    }, 50);
  }
}

// ─── Close Terminal ──────────────────────────────────────────────────────────
async function closeTerminal(termId) {
  const t = termState.terminals.get(termId);
  if (!t) return;

  // Kill on backend
  try {
    await fetch(`/api/terminals/${termId}`, { method: 'DELETE' });
  } catch (e) {}

  // Close WebSocket
  if (t.ws) t.ws.close();

  // Dispose xterm
  t.xterm.dispose();
  t.container.remove();

  termState.terminals.delete(termId);

  // Switch to another terminal or close drawer
  if (termState.terminals.size > 0) {
    const next = termState.terminals.keys().next().value;
    switchTerminal(next);
  } else {
    termState.activeTermId = null;
    toggleDrawer(false);
  }
  renderTerminalTabs();
}

// ─── Toggle Drawer ───────────────────────────────────────────────────────────
function toggleDrawer(open) {
  termState.drawerOpen = open !== undefined ? open : !termState.drawerOpen;
  $drawer.classList.toggle('open', termState.drawerOpen);

  // Update main content height
  const main = document.getElementById('main');
  if (termState.drawerOpen) {
    main.style.height = `calc(100vh - 56px - ${termState.drawerHeight}px)`;
    // Fit all terminals
    setTimeout(() => {
      for (const t of termState.terminals.values()) {
        t.fitAddon.fit();
      }
    }, 300);
  } else {
    main.style.height = '';
  }
}

// ─── Render Tabs ─────────────────────────────────────────────────────────────
function renderTerminalTabs() {
  let html = '';
  for (const [id, t] of termState.terminals) {
    const active = id === termState.activeTermId ? 'active' : '';
    const labelText = t.label || id;
    html += `
      <div class="terminal-tab ${active}" onclick="switchTerminal('${id}')" title="${labelText}">
        <span class="terminal-tab-icon">📟</span>
        <span class="terminal-tab-label">${escapeHtml(labelText.length > 20 ? labelText.substring(0, 20) + '…' : labelText)}</span>
        <button class="terminal-tab-close" onclick="event.stopPropagation(); closeTerminal('${id}')" title="Close">×</button>
      </div>
    `;
  }
  $termTabs.innerHTML = html;
}

// ─── Open Gemini CLI for a conversation ──────────────────────────────────────
async function openGeminiTerminal(convId, title) {
  // Check if there's already a terminal for this conversation
  for (const [id, t] of termState.terminals) {
    if (t.convId === convId) {
      switchTerminal(id);
      if (!termState.drawerOpen) toggleDrawer(true);
      return;
    }
  }

  // Open a new terminal with Gemini CLI
  await createTerminal({
    label: title || `Agent ${convId.substring(0, 8)}`,
    convId,
    command: `gemini --resume ${convId}`
  });
}

// ─── Event Listeners ─────────────────────────────────────────────────────────
$termNewBtn.addEventListener('click', () => {
  createTerminal({ label: 'Shell' });
});

$termToggleBtn.addEventListener('click', () => {
  toggleDrawer();
});

$termCloseBtn.addEventListener('click', () => {
  if (termState.activeTermId) {
    closeTerminal(termState.activeTermId);
  }
});

// Resize handler to refit terminals
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    for (const t of termState.terminals.values()) {
      t.fitAddon.fit();
    }
  }, 200);
});

// ─── Drawer resize (drag) ────────────────────────────────────────────────────
let isDragging = false;

$drawerHeader.addEventListener('mousedown', (e) => {
  if (e.target.closest('.terminal-action-btn') || e.target.closest('.terminal-tab')) return;
  isDragging = true;
  document.body.style.cursor = 'row-resize';
  document.body.style.userSelect = 'none';
});

window.addEventListener('mousemove', (e) => {
  if (!isDragging) return;
  const newHeight = window.innerHeight - e.clientY;
  termState.drawerHeight = Math.max(150, Math.min(newHeight, window.innerHeight - 100));
  $drawer.style.height = `${termState.drawerHeight}px`;
  document.getElementById('main').style.height = `calc(100vh - 56px - ${termState.drawerHeight}px)`;

  for (const t of termState.terminals.values()) {
    t.fitAddon.fit();
  }
});

window.addEventListener('mouseup', () => {
  if (isDragging) {
    isDragging = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
});

// ─── Keyboard shortcut ──────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  // Ctrl+` to toggle terminal
  if (e.ctrlKey && e.key === '`') {
    e.preventDefault();
    if (termState.terminals.size === 0) {
      createTerminal({ label: 'Shell' });
    } else {
      toggleDrawer();
    }
  }
});

console.log('[Orquestador] Terminal module loaded. Press Ctrl+` to open terminal.');
