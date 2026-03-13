/* ═══════════════════════════════════════════════════════════════════════════
   Antigravity Orquestador — Frontend Application
   Real-time agent conversation dashboard with manual status, rename & repo grouping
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
  ws: null,
  reconnectAttempts: 0
};

// ─── DOM References ──────────────────────────────────────────────────────────
const $grid = document.getElementById('conversationGrid');
const $statusBar = document.getElementById('statusBar');
const $searchInput = document.getElementById('searchInput');
const $detailPanel = document.getElementById('detailPanel');
const $detailTitle = document.getElementById('detailTitle');
const $detailMeta = document.getElementById('detailMeta');
const $detailContent = document.getElementById('detailContent');
const $detailClose = document.getElementById('detailClose');
const $connectionDot = document.getElementById('connectionDot');
const $loadingOverlay = document.getElementById('loadingOverlay');
const $viewToggle = document.getElementById('viewToggle');
const $toastContainer = document.getElementById('toastContainer');

// ─── Status Config (auto + manual) ──────────────────────────────────────────
const STATUS_CONFIG = {
  // Manual statuses (user-set — these take priority)
  trabajando: { label: 'Trabajando', color: '#f59e0b', icon: '🔨', order: 0, manual: true },
  pendiente:  { label: 'Pendiente',  color: '#3b82f6', icon: '⏳', order: 1, manual: true },
  concluida:  { label: 'Concluida',  color: '#10b981', icon: '✅', order: 2, manual: true },
  // Auto statuses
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

// ─── WebSocket Connection ────────────────────────────────────────────────────
function connectWebSocket() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${location.host}`;
  state.ws = new WebSocket(wsUrl);

  state.ws.onopen = () => {
    state.reconnectAttempts = 0;
    $connectionDot.className = 'connection-dot connected';
    $connectionDot.title = 'Connected';
  };

  state.ws.onmessage = (event) => {
    const data = JSON.parse(event.data);
    switch (data.type) {
      case 'initial':
      case 'refresh':
        state.conversations = data.conversations;
        state.statusCounts = data.statusCounts;
        if (data.repos) state.repos = data.repos;
        renderStatusBar();
        renderGrid();
        $loadingOverlay.classList.add('hidden');
        break;
      case 'conversation-updated':
        handleConversationUpdate(data.conversation);
        break;
    }
  };

  state.ws.onclose = () => {
    $connectionDot.className = 'connection-dot disconnected';
    $connectionDot.title = 'Disconnected — reconnecting...';
    const delay = Math.min(1000 * Math.pow(2, state.reconnectAttempts), 30000);
    state.reconnectAttempts++;
    setTimeout(connectWebSocket, delay);
  };

  state.ws.onerror = () => { state.ws.close(); };
}

// ─── Handle real-time update ─────────────────────────────────────────────────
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
    showToast(`🆕 New agent: ${truncate(updated.title, 40)}`);
  }

  state.conversations.sort((a, b) => new Date(b.lastActivity) - new Date(a.lastActivity));
  updateStatusCounts();
  renderStatusBar();
  renderGrid();

  setTimeout(() => {
    const card = document.querySelector(`[data-id="${updated.id}"]`);
    if (card) {
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 1000);
    }
  }, 50);

  if (state.selectedId === updated.id) {
    renderDetailPanel(updated);
  }
}

function updateStatusCounts() {
  state.statusCounts = {};
  for (const c of state.conversations) {
    state.statusCounts[c.status] = (state.statusCounts[c.status] || 0) + 1;
  }
  // Update repos
  const repos = new Set();
  for (const c of state.conversations) {
    if (c.repo) repos.add(c.repo);
  }
  state.repos = [...repos].sort();
}

// ─── Render Status Bar ───────────────────────────────────────────────────────
function renderStatusBar() {
  const pills = Object.entries(STATUS_CONFIG)
    .map(([key, cfg]) => {
      const count = state.statusCounts[key] || 0;
      if (count === 0) return '';
      const active = state.activeFilter === key ? 'active' : '';
      return `
        <button class="status-pill ${active}" data-filter="${key}" onclick="toggleFilter('${key}')">
          <span class="dot" style="background:${cfg.color}"></span>
          <span class="count">${count}</span>
          <span>${cfg.label}</span>
        </button>
      `;
    })
    .join('');

  // Repo pills
  const repoPills = state.repos.map(repo => {
    const active = state.activeRepo === repo ? 'active' : '';
    return `
      <button class="status-pill repo-pill ${active}" onclick="toggleRepoFilter('${escapeAttr(repo)}')">
        <span class="dot" style="background: var(--accent)"></span>
        <span>${escapeHtml(repo)}</span>
      </button>
    `;
  }).join('');

  // Group toggle
  const groupToggle = state.repos.length > 0 ? `
    <button class="status-pill ${state.groupByRepo ? 'active' : ''}" onclick="toggleGroupByRepo()" title="Agrupar por repositorio">
      <span>📂 Repo</span>
    </button>
  ` : '';

  $statusBar.innerHTML = pills + (repoPills ? `<span class="pill-divider"></span>` + repoPills : '') + groupToggle;
}

// ─── Render Grid ─────────────────────────────────────────────────────────────
function renderGrid() {
  let filtered = state.conversations;

  // Apply status filter
  if (state.activeFilter) {
    filtered = filtered.filter(c => c.status === state.activeFilter);
  }

  // Apply repo filter
  if (state.activeRepo) {
    filtered = filtered.filter(c => c.repo === state.activeRepo);
  }

  // Apply search
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    filtered = filtered.filter(c =>
      (c.title && c.title.toLowerCase().includes(q)) ||
      (c.summary && c.summary.toLowerCase().includes(q)) ||
      (c.id && c.id.toLowerCase().includes(q)) ||
      (c.repo && c.repo.toLowerCase().includes(q))
    );
  }

  if (filtered.length === 0) {
    $grid.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🔍</div>
        <div class="empty-text">${state.activeFilter || state.searchQuery || state.activeRepo
          ? 'No agents match the current filter'
          : 'No agent conversations found'}</div>
      </div>
    `;
    return;
  }

  // Group by repo
  if (state.groupByRepo) {
    const groups = {};
    const noRepo = [];
    for (const conv of filtered) {
      if (conv.repo) {
        if (!groups[conv.repo]) groups[conv.repo] = [];
        groups[conv.repo].push(conv);
      } else {
        noRepo.push(conv);
      }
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

  const repoTag = conv.repo
    ? `<span class="card-repo-tag">${escapeHtml(conv.repo)}</span>`
    : '';

  const manualBadge = conv.manualStatus
    ? `<span class="card-manual-badge" style="color: ${cfg.color}">manual</span>`
    : '';

  return `
    <div class="conv-card ${isSelected ? 'selected' : ''}"
         data-id="${conv.id}"
         style="--card-accent: ${cfg.color}; --status-color: ${cfg.color}; --status-bg: ${cfg.color}15"
         onclick="selectConversation('${conv.id}')"
         oncontextmenu="showCardMenu(event, '${conv.id}')">
      <div class="card-header">
        <div class="card-status ${conv.status}">
          <span class="status-dot"></span>
          ${cfg.label} ${manualBadge}
        </div>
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

// ─── Context Menu ────────────────────────────────────────────────────────────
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
    <button class="menu-item ${conv.manualStatus === 'trabajando' ? 'active' : ''}" onclick="setManualStatus('${convId}', '${conv.manualStatus === 'trabajando' ? '' : 'trabajando'}')">
      🔨 Trabajando
    </button>
    <button class="menu-item ${conv.manualStatus === 'pendiente' ? 'active' : ''}" onclick="setManualStatus('${convId}', '${conv.manualStatus === 'pendiente' ? '' : 'pendiente'}')">
      ⏳ Pendiente
    </button>
    <button class="menu-item ${conv.manualStatus === 'concluida' ? 'active' : ''}" onclick="setManualStatus('${convId}', '${conv.manualStatus === 'concluida' ? '' : 'concluida'}')">
      ✅ Concluida
    </button>
    ${conv.manualStatus ? `
      <button class="menu-item" onclick="setManualStatus('${convId}', '')">
        ↩️ Auto-detectar
      </button>
    ` : ''}
    <div class="menu-divider"></div>
    <button class="menu-item" onclick="closeMenu(); openGeminiTerminal('${convId}', '${escapeAttr(conv.title)}')">
      📟 Abrir Terminal
    </button>
    <button class="menu-item" onclick="promptRename('${convId}')">
      ✏️ Renombrar
    </button>
    <button class="menu-item" onclick="promptRepo('${convId}')">
      📂 Asignar repositorio
    </button>
    ${conv.repo ? `
    <button class="menu-item" onclick="clearRepo('${convId}')">
      🗑️ Quitar repositorio
    </button>` : ''}
    ${conv.customName ? `
    <button class="menu-item" onclick="clearName('${convId}')">
      ↩️ Restaurar nombre original
    </button>` : ''}
  `;

  // Position
  const x = Math.min(event.clientX, window.innerWidth - 220);
  const y = Math.min(event.clientY, window.innerHeight - 350);
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';

  document.body.appendChild(menu);
  activeMenu = menu;

  // Auto-close on click outside
  setTimeout(() => {
    document.addEventListener('click', closeMenu, { once: true });
  }, 50);
}

function closeMenu() {
  if (activeMenu) {
    activeMenu.remove();
    activeMenu = null;
  }
}

// ─── Actions ─────────────────────────────────────────────────────────────────
async function setManualStatus(convId, status) {
  closeMenu();
  const result = await apiPatch(convId, { manualStatus: status || null });
  if (result.ok) {
    const label = status ? STATUS_CONFIG[status]?.label : 'Auto';
    showToast(`${STATUS_CONFIG[status]?.icon || '↩️'} ${label}`);
  }
}

async function promptRename(convId) {
  closeMenu();
  const conv = state.conversations.find(c => c.id === convId);
  const current = conv?.customName || conv?.title || '';

  showInputModal('Renombrar conversación', current, async (newName) => {
    if (newName !== null) {
      await apiPatch(convId, { customName: newName.trim() || null });
      showToast('✏️ Nombre actualizado');
    }
  });
}

async function promptRepo(convId) {
  closeMenu();
  const conv = state.conversations.find(c => c.id === convId);
  const current = conv?.repo || '';

  showInputModal('Asignar repositorio', current, async (repo) => {
    if (repo !== null) {
      await apiPatch(convId, { repo: repo.trim() || null });
      showToast('📂 Repositorio asignado');
    }
  }, state.repos);
}

async function clearRepo(convId) {
  closeMenu();
  await apiPatch(convId, { repo: null });
  showToast('🗑️ Repositorio removido');
}

async function clearName(convId) {
  closeMenu();
  await apiPatch(convId, { customName: null });
  showToast('↩️ Nombre restaurado');
}

// ─── Input Modal ─────────────────────────────────────────────────────────────
function showInputModal(title, defaultValue, callback, suggestions = []) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';

  const suggestionsHtml = suggestions.length > 0
    ? `<div class="modal-suggestions">${suggestions.map(s =>
        `<button class="modal-suggestion" onclick="document.getElementById('modalInput').value='${escapeAttr(s)}'">${escapeHtml(s)}</button>`
      ).join('')}</div>`
    : '';

  overlay.innerHTML = `
    <div class="modal-box">
      <h3 class="modal-title">${title}</h3>
      <input type="text" id="modalInput" class="modal-input" value="${escapeAttr(defaultValue)}" autofocus>
      ${suggestionsHtml}
      <div class="modal-actions">
        <button class="modal-btn modal-cancel" id="modalCancel">Cancelar</button>
        <button class="modal-btn modal-ok" id="modalOk">Guardar</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const input = document.getElementById('modalInput');
  input.select();

  const cleanup = () => overlay.remove();

  document.getElementById('modalCancel').onclick = () => { callback(null); cleanup(); };
  document.getElementById('modalOk').onclick = () => { callback(input.value); cleanup(); };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { callback(input.value); cleanup(); }
    if (e.key === 'Escape') { callback(null); cleanup(); }
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) { callback(null); cleanup(); }
  });
}

// ─── Filter & Search ─────────────────────────────────────────────────────────
function toggleFilter(status) {
  state.activeFilter = state.activeFilter === status ? null : status;
  renderStatusBar();
  renderGrid();
}

function toggleRepoFilter(repo) {
  state.activeRepo = state.activeRepo === repo ? null : repo;
  renderStatusBar();
  renderGrid();
}

function toggleGroupByRepo() {
  state.groupByRepo = !state.groupByRepo;
  renderStatusBar();
  renderGrid();
}

$searchInput.addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderGrid();
});

// ─── Select & Detail Panel ───────────────────────────────────────────────────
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
  } catch (e) {
    console.error('Failed to fetch conversation:', e);
  }
}

function renderDetailPanel(conv) {
  const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
  $detailTitle.textContent = conv.title;
  $detailMeta.innerHTML = `
    <span class="overview-status-badge" style="background: ${cfg.color}15; color: ${cfg.color}">
      ${cfg.icon} ${cfg.label}
    </span>
    <span>${conv.lastActivityRelative}</span>
    ${conv.repo ? `<span class="detail-repo-tag">${escapeHtml(conv.repo)}</span>` : ''}
  `;
  renderTab(currentTab, conv);
}

function renderTab(tab, conv) {
  currentTab = tab;
  document.querySelectorAll('.tab').forEach(t => {
    t.classList.toggle('active', t.dataset.tab === tab);
  });
  if (!conv) {
    conv = state.conversations.find(c => c.id === state.selectedId);
    if (!conv) return;
  }

  switch (tab) {
    case 'overview': renderOverviewTab(conv); break;
    case 'task': renderTaskTab(conv); break;
    case 'artifacts': renderArtifactsTab(conv); break;
    case 'terminal': renderTerminalTab(conv); break;
  }
}

function renderOverviewTab(conv) {
  const cfg = STATUS_CONFIG[conv.status] || STATUS_CONFIG.stale;
  let html = '';

  // Quick actions
  html += `
    <div class="overview-section">
      <h3>Acciones rápidas</h3>
      <div class="quick-actions">
        <button class="quick-btn ${conv.manualStatus === 'trabajando' ? 'active' : ''}" onclick="setManualStatus('${conv.id}', '${conv.manualStatus === 'trabajando' ? '' : 'trabajando'}')">🔨 Trabajando</button>
        <button class="quick-btn ${conv.manualStatus === 'pendiente' ? 'active' : ''}" onclick="setManualStatus('${conv.id}', '${conv.manualStatus === 'pendiente' ? '' : 'pendiente'}')">⏳ Pendiente</button>
        <button class="quick-btn ${conv.manualStatus === 'concluida' ? 'active' : ''}" onclick="setManualStatus('${conv.id}', '${conv.manualStatus === 'concluida' ? '' : 'concluida'}')">✅ Concluida</button>
        ${conv.manualStatus ? `<button class="quick-btn" onclick="setManualStatus('${conv.id}', '')">↩️ Auto</button>` : ''}
      </div>
    </div>
  `;

  if (conv.summary) {
    html += `<div class="overview-section"><h3>Summary</h3><p class="overview-summary">${escapeHtml(conv.summary)}</p></div>`;
  }

  if (conv.taskProgress && conv.taskProgress.total > 0) {
    const tp = conv.taskProgress;
    html += `
      <div class="overview-section">
        <h3>Task Progress</h3>
        <div class="task-progress-detail">
          <div class="progress-row"><span class="label">Completed</span><span class="value" style="color: var(--status-active)">${tp.completed}</span></div>
          <div class="progress-row"><span class="label">In Progress</span><span class="value" style="color: var(--status-processing)">${tp.inProgress}</span></div>
          <div class="progress-row"><span class="label">Pending</span><span class="value">${tp.pending}</span></div>
          <div class="progress-bar-lg"><div class="fill" style="width: ${tp.percent}%"></div></div>
          <div class="progress-row" style="margin-top: var(--space-2)"><span class="label">Overall</span><span class="value">${tp.percent}%</span></div>
        </div>
      </div>
    `;
  }

  html += `
    <div class="overview-section">
      <h3>Details</h3>
      <div class="task-progress-detail">
        <div class="progress-row"><span class="label">ID</span><span class="value" style="font-size: 0.65rem">${conv.id}</span></div>
        <div class="progress-row"><span class="label">Last Activity</span><span class="value">${new Date(conv.lastActivity).toLocaleString()}</span></div>
        <div class="progress-row"><span class="label">Auto Status</span><span class="value">${conv.autoStatus}</span></div>
        ${conv.manualStatus ? `<div class="progress-row"><span class="label">Manual Status</span><span class="value" style="color: ${cfg.color}">${cfg.label}</span></div>` : ''}
        ${conv.repo ? `<div class="progress-row"><span class="label">Repository</span><span class="value">${conv.repo}</span></div>` : ''}
        ${conv.customName ? `<div class="progress-row"><span class="label">Custom Name</span><span class="value">${conv.customName}</span></div>` : ''}
        <div class="progress-row"><span class="label">Artifacts</span><span class="value">${conv.artifactCount}</span></div>
        <div class="progress-row"><span class="label">Session Size</span><span class="value">${formatBytes(conv.pbSize)}</span></div>
      </div>
    </div>
  `;

  $detailContent.innerHTML = html;
}

async function renderTaskTab(conv) {
  const taskArtifact = conv.artifacts.find(a => a.name === 'task.md');
  if (!taskArtifact) {
    $detailContent.innerHTML = `<div class="empty-state"><div class="empty-icon">📋</div><div class="empty-text">No task.md found</div></div>`;
    return;
  }
  try {
    const res = await fetch(`/api/conversations/${conv.id}/artifacts/task.md`);
    const data = await res.json();
    $detailContent.innerHTML = `<div class="markdown-content">${renderMarkdown(data.content)}</div>`;
  } catch (e) {
    $detailContent.innerHTML = `<div class="empty-state"><div class="empty-text">Error loading task.md</div></div>`;
  }
}

function renderArtifactsTab(conv) {
  if (!conv.artifacts || conv.artifacts.length === 0) {
    $detailContent.innerHTML = `<div class="empty-state"><div class="empty-icon">📁</div><div class="empty-text">No artifacts found</div></div>`;
    return;
  }
  const html = conv.artifacts.map(a => `
    <div class="artifact-item" onclick="loadArtifact('${conv.id}', '${a.name}')">
      <div>
        <div class="artifact-name">${a.name}</div>
        <div class="artifact-size">${formatBytes(a.size)} · ${a.type}</div>
      </div>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
    </div>
  `).join('');
  $detailContent.innerHTML = html;
}

async function loadArtifact(convId, name) {
  try {
    const res = await fetch(`/api/conversations/${convId}/artifacts/${name}`);
    const data = await res.json();
    $detailContent.innerHTML = `
      <div style="margin-bottom: var(--space-4)">
        <button class="tab" onclick="renderTab('artifacts')" style="border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); cursor: pointer;">← Back</button>
      </div>
      <h3 style="font-family: var(--font-mono); font-size: 0.85rem; color: var(--text-accent); margin-bottom: var(--space-4)">${name}</h3>
      <div class="markdown-content">${renderMarkdown(data.content)}</div>
    `;
  } catch (e) {
    showToast('Error loading artifact');
  }
}

// ─── Terminal Tab ────────────────────────────────────────────────────────────
function renderTerminalTab(conv) {
  $detailContent.innerHTML = `
    <div class="overview-section">
      <h3>Terminal Interactivo</h3>
      <p class="overview-summary" style="margin-bottom: var(--space-4)">Abre una terminal para interactuar directamente con este agente. Podrás ver el chat, dar Run, Accept y responder.</p>
      <div class="quick-actions" style="flex-direction: column; gap: var(--space-3)">
        <button class="quick-btn" style="padding: var(--space-3) var(--space-4); font-size: 0.85rem; justify-content: center; display: flex; gap: var(--space-2)" onclick="openGeminiTerminal('${conv.id}', '${escapeAttr(conv.title)}')">
          📟 Abrir Gemini CLI (resume)
        </button>
        <button class="quick-btn" style="padding: var(--space-3) var(--space-4); font-size: 0.85rem; justify-content: center; display: flex; gap: var(--space-2)" onclick="createTerminal({ label: '${escapeAttr(conv.title || conv.id.substring(0,8))}', convId: '${conv.id}' })">
          💻 Shell en este contexto
        </button>
      </div>
    </div>
    <div class="overview-section">
      <h3>Atajos</h3>
      <div class="task-progress-detail">
        <div class="progress-row"><span class="label">Toggle terminal</span><span class="value">Ctrl + \`</span></div>
        <div class="progress-row"><span class="label">Nueva terminal</span><span class="value">+ New (abajo)</span></div>
      </div>
    </div>
  `;
}

// ─── Close Detail Panel ──────────────────────────────────────────────────────
$detailClose.addEventListener('click', () => {
  state.selectedId = null;
  $detailPanel.classList.remove('open');
  renderGrid();
});

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => { renderTab(tab.dataset.tab); });
});

// ─── View Toggle ─────────────────────────────────────────────────────────────
let compactView = false;
$viewToggle.addEventListener('click', () => {
  compactView = !compactView;
  const grid = document.querySelector('.grid');
  grid.style.gridTemplateColumns = compactView ? '1fr' : '';
});

// ─── Simple Markdown Renderer ────────────────────────────────────────────────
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

// ─── Toast Notifications ─────────────────────────────────────────────────────
function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  $toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('exit');
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// ─── Utilities ───────────────────────────────────────────────────────────────
function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeAttr(str) {
  if (!str) return '';
  return str.replace(/'/g, '&#39;').replace(/"/g, '&quot;');
}

function truncate(str, len) {
  if (!str) return '';
  return str.length > len ? str.substring(0, len) + '...' : str;
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

// ─── Keyboard Shortcuts ──────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMenu();
    state.selectedId = null;
    $detailPanel.classList.remove('open');
    renderGrid();
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
    e.preventDefault();
    $searchInput.focus();
  }
});

// ─── Notifications ───────────────────────────────────────────────────────────
if ('Notification' in window && Notification.permission === 'default') {
  Notification.requestPermission();
}

// ─── Initialize ──────────────────────────────────────────────────────────────
connectWebSocket();

setTimeout(async () => {
  if (state.conversations.length === 0) {
    try {
      const res = await fetch('/api/conversations');
      const data = await res.json();
      state.conversations = data.conversations;
      state.statusCounts = data.statusCounts;
      state.repos = data.repos || [];
      renderStatusBar();
      renderGrid();
      $loadingOverlay.classList.add('hidden');
    } catch (e) {
      $loadingOverlay.classList.add('hidden');
      showToast('Failed to connect to server');
    }
  }
}, 3000);
