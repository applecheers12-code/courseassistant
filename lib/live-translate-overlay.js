/**
 * Isolated Shadow DOM On-Screen Live Translate Popup for YouTube, Google Meet,
 * Zoom Web, GoToMeeting Web, and generic video tabs.
 *
 * IMPORTANT: `mountLiveTranslateOverlay` and `unmountLiveTranslateOverlay` are
 * injected via `chrome.scripting.executeScript({ func, allFrames: false })` and
 * MUST remain 100% self-contained with zero outer module references.
 */

/**
 * Resolve normalized overlay platform key from a tab URL.
 *
 * @param {string} rawUrl
 * @returns {'youtube' | 'meet' | 'zoom' | 'goto' | 'generic'}
 */
export function resolveOverlayPlatform(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return 'generic';
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return 'generic';
  }
  if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
    return 'youtube';
  }
  if (host === 'meet.google.com') {
    return 'meet';
  }
  if (host === 'zoom.us' || host.endsWith('.zoom.us') || host === 'zoomgov.com' || host.endsWith('.zoomgov.com')) {
    return 'zoom';
  }
  if (
    host === 'app.goto.com' ||
    host === 'gotomeet.me' ||
    host.endsWith('.gotomeet.me') ||
    host === 'gotomeeting.com' ||
    host.endsWith('.gotomeeting.com')
  ) {
    return 'goto';
  }
  return 'generic';
}

/**
 * Self-contained top-frame Shadow DOM overlay mount/update routine.
 * Must NEVER be called with `allFrames: true`.
 */
export function mountLiveTranslateOverlay(initialPayload = {}) {
  const HOST_ID = 'cpd-live-translate-host';
  const STATE_KEY = '__cpdLiveTranslateOverlay';

  const hostName = (location.hostname || '').toLowerCase();
  const detectedPlatform =
    hostName === 'youtube.com' || hostName.endsWith('.youtube.com') || hostName === 'youtu.be'
      ? 'youtube'
      : hostName === 'meet.google.com'
        ? 'meet'
        : hostName === 'zoom.us' || hostName.endsWith('.zoom.us') || hostName.endsWith('.zoomgov.com')
          ? 'zoom'
          : hostName === 'app.goto.com' || hostName.endsWith('.gotomeet.me') || hostName.endsWith('.gotomeeting.com')
            ? 'goto'
            : 'generic';

  if (window[STATE_KEY] && document.getElementById(HOST_ID)) {
    window[STATE_KEY].applyPayload(initialPayload);
    return { ok: true, alreadyMounted: true, platformKey: window[STATE_KEY].platformKey };
  }

  // Clean up any stale orphaned host before mounting fresh
  const existingHost = document.getElementById(HOST_ID);
  if (existingHost) {
    existingHost.remove();
  }

  const platformKey = initialPayload.platformKey || detectedPlatform;
  const savedPrefs = initialPayload.prefs && typeof initialPayload.prefs === 'object' ? initialPayload.prefs : {};
  const defaultDockMode = platformKey === 'youtube' ? 'docked' : 'floating';

  const ui = {
    platformKey,
    visible: initialPayload.visible !== false,
    session: initialPayload.session || {},
    buffer: Array.isArray(initialPayload.buffer) ? initialPayload.buffer : [],
    interim: null,
    dockMode: savedPrefs.dockMode || defaultDockMode,
    minimized: Boolean(savedPrefs.minimized),
    fontSize: clampNumber(savedPrefs.fontSize, 12, 22, 14),
    width: clampNumber(savedPrefs.width, 320, 1300, platformKey === 'youtube' ? 816 : 792),
    height: clampNumber(savedPrefs.height, 84, 420, 126),
    left: typeof savedPrefs.left === 'number' ? savedPrefs.left : null,
    top: typeof savedPrefs.top === 'number' ? savedPrefs.top : null,
    topFrameTranslator: null,
    topFrameTranslatorPromise: null,
    ytRetryTimer: null,
    statusNoteTimer: null,
    destroyed: false
  };

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function sendRuntime(payload) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        return Promise.resolve(chrome.runtime.sendMessage(payload)).catch(() => null);
      }
    } catch {
      // ignore invalidated context
    }
    return Promise.resolve(null);
  }

  function persistPrefs(patch) {
    sendRuntime({
      type: 'SAVE_OVERLAY_PREFS',
      platformKey: ui.platformKey,
      patch
    });
  }

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-cpd-platform', platformKey);
  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host {
      all: initial;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color-scheme: light dark;
      box-sizing: border-box;
      z-index: 2147483647;
    }
    :host([hidden]) {
      display: none !important;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    .lt-card {
      --lt-bg: rgba(255, 255, 255, 0.96);
      --lt-surface: #f8fafc;
      --lt-border: #cbd5e1;
      --lt-text: #0f172a;
      --lt-muted: #475569;
      --lt-zh: #1d4ed8;
      --lt-brand: #2563eb;
      --lt-danger: #dc2626;
      --lt-btn-bg: #eef2f9;
      --lt-btn-hover: #e2e8f0;
      --lt-shadow: 0 12px 32px rgba(15, 23, 42, 0.22);
      display: flex;
      flex-direction: column;
      background: var(--lt-bg);
      color: var(--lt-text);
      border: 1px solid var(--lt-border);
      border-radius: 12px;
      box-shadow: var(--lt-shadow);
      backdrop-filter: blur(10px);
      overflow: hidden;
      width: 100%;
    }
    .lt-card.is-dark {
      --lt-bg: rgba(15, 23, 42, 0.94);
      --lt-surface: #1e293b;
      --lt-border: #334155;
      --lt-text: #f8fafc;
      --lt-muted: #cbd5e1;
      --lt-zh: #93c5fd;
      --lt-brand: #3b82f6;
      --lt-btn-bg: #263449;
      --lt-btn-hover: #334155;
      --lt-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
    }
    .lt-card.is-docked {
      margin: 10px 0 12px 0;
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.1);
    }
    .lt-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      background: var(--lt-surface);
      border-bottom: 1px solid var(--lt-border);
      user-select: none;
    }
    .lt-card.is-floating .lt-header {
      cursor: move;
    }
    .lt-status-group {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .lt-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #22c55e;
      flex-shrink: 0;
      box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.25);
    }
    .lt-dot.is-idle {
      background: #64748b;
      box-shadow: none;
    }
    .lt-title {
      font-size: 12px;
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .lt-controls {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .lt-btn {
      appearance: none;
      border: 1px solid var(--lt-border);
      background: var(--lt-btn-bg);
      color: var(--lt-text);
      border-radius: 6px;
      padding: 3px 7px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1.3;
      cursor: pointer;
    }
    .lt-btn:hover:not(:disabled) {
      background: var(--lt-btn-hover);
    }
    .lt-btn:disabled,
    .lt-btn.is-processing {
      opacity: 0.65;
      cursor: wait;
    }
    .lt-btn-primary {
      background: var(--lt-brand);
      border-color: var(--lt-brand);
      color: #ffffff;
    }
    .lt-btn-primary:hover:not(:disabled) {
      filter: brightness(1.08);
      background: var(--lt-brand);
    }
    .lt-btn-danger {
      background: var(--lt-danger);
      border-color: var(--lt-danger);
      color: #ffffff;
    }
    .lt-btn-danger:hover:not(:disabled) {
      filter: brightness(1.08);
      background: var(--lt-danger);
    }
    .lt-note {
      font-size: 11px;
      padding: 4px 10px;
      background: rgba(59, 130, 246, 0.12);
      color: var(--lt-text);
      border-bottom: 1px solid var(--lt-border);
    }
    .lt-body {
      position: relative;
      display: flex;
      flex-direction: column;
    }
    .lt-card.is-minimized .lt-body,
    .lt-card.is-minimized .lt-resize-bar {
      display: none;
    }
    .lt-feed {
      overflow-y: auto;
      padding: 8px 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: var(--lt-font-size, 14px);
    }
    .lt-empty {
      margin: 8px 0;
      font-size: 12px;
      color: var(--lt-muted);
    }
    .lt-row {
      padding: 5px 8px;
      border-radius: 8px;
      background: var(--lt-surface);
      border: 1px solid var(--lt-border);
    }
    .lt-meta {
      font-size: 10px;
      color: var(--lt-muted);
      margin-bottom: 2px;
    }
    .lt-en {
      margin: 0;
      font-size: 0.9em;
      color: var(--lt-text);
      line-height: 1.35;
    }
    .lt-zh {
      margin: 2px 0 0 0;
      font-size: 1.05em;
      font-weight: 700;
      color: var(--lt-zh);
      line-height: 1.4;
    }
    .lt-zh.is-pending {
      font-weight: 500;
      font-style: italic;
      color: var(--lt-muted);
    }
    .lt-interim {
      margin: 4px 12px 8px 12px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px dashed var(--lt-border);
      font-size: 12px;
      color: var(--lt-muted);
      background: var(--lt-surface);
    }
    .lt-resize-bar {
      height: 7px;
      cursor: ns-resize;
      background: transparent;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .lt-resize-bar::after {
      content: '';
      width: 36px;
      height: 3px;
      border-radius: 2px;
      background: var(--lt-border);
    }
    .hidden {
      display: none !important;
    }
  `;

  const card = document.createElement('section');
  card.className = 'lt-card';
  card.setAttribute('role', 'region');
  card.setAttribute('aria-label', 'Live Translate EN to Traditional Chinese');

  const header = document.createElement('div');
  header.className = 'lt-header';

  const statusGroup = document.createElement('div');
  statusGroup.className = 'lt-status-group';
  const dot = document.createElement('span');
  dot.className = 'lt-dot';
  const titleSpan = document.createElement('span');
  titleSpan.className = 'lt-title';
  titleSpan.textContent = 'Live Translate (EN → 繁體中文)';
  statusGroup.append(dot, titleSpan);

  const controls = document.createElement('div');
  controls.className = 'lt-controls';

  const dockToggleBtn = document.createElement('button');
  dockToggleBtn.type = 'button';
  dockToggleBtn.className = 'lt-btn';
  dockToggleBtn.title = 'Pin under video or float';

  const modeBtn = document.createElement('button');
  modeBtn.type = 'button';
  modeBtn.className = 'lt-btn';
  modeBtn.title = 'Switch display & .txt export mode';

  const fontDownBtn = document.createElement('button');
  fontDownBtn.type = 'button';
  fontDownBtn.className = 'lt-btn';
  fontDownBtn.textContent = 'A-';
  fontDownBtn.title = 'Decrease font size';

  const fontUpBtn = document.createElement('button');
  fontUpBtn.type = 'button';
  fontUpBtn.className = 'lt-btn';
  fontUpBtn.textContent = 'A+';
  fontUpBtn.title = 'Increase font size';

  const minBtn = document.createElement('button');
  minBtn.type = 'button';
  minBtn.className = 'lt-btn';
  minBtn.title = 'Minimize / Expand';

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'lt-btn lt-btn-primary';
  exportBtn.textContent = 'Export .txt';

  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'lt-btn lt-btn-danger';
  stopBtn.textContent = 'Stop';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'lt-btn';
  closeBtn.textContent = '✕';
  closeBtn.title = 'Hide popup (keeps buffer)';

  controls.append(dockToggleBtn, modeBtn, fontDownBtn, fontUpBtn, minBtn, exportBtn, stopBtn, closeBtn);
  header.append(statusGroup, controls);

  const noteBar = document.createElement('div');
  noteBar.className = 'lt-note hidden';

  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'lt-body';

  const feedEl = document.createElement('div');
  feedEl.className = 'lt-feed';

  const interimEl = document.createElement('div');
  interimEl.className = 'lt-interim hidden';

  bodyWrap.append(feedEl, interimEl);

  const resizeBar = document.createElement('div');
  resizeBar.className = 'lt-resize-bar';
  resizeBar.title = 'Drag to resize height';

  card.append(header, noteBar, bodyWrap, resizeBar);
  shadow.append(styleEl, card);

  function showBriefNote(text) {
    if (!text) {
      noteBar.textContent = '';
      noteBar.classList.add('hidden');
      return;
    }
    noteBar.textContent = text;
    noteBar.classList.remove('hidden');
    if (ui.statusNoteTimer) clearTimeout(ui.statusNoteTimer);
    ui.statusNoteTimer = setTimeout(() => {
      noteBar.classList.add('hidden');
    }, 3500);
  }

  function updateTheme() {
    const isYtDark = document.documentElement.hasAttribute('dark');
    const prefersDark =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const forceDarkSurface = ui.platformKey === 'meet' || ui.platformKey === 'zoom' || ui.platformKey === 'goto';
    card.classList.toggle('is-dark', Boolean(isYtDark || prefersDark || forceDarkSurface));
  }

  function getFullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function canDockInlineOnYouTube() {
    if (ui.platformKey !== 'youtube') return false;
    if (!/^\/watch/i.test(location.pathname || '')) return false;
    return Boolean(document.querySelector('#below'));
  }

  function clampFloatingBounds() {
    const margin = 12;
    const maxW = Math.max(300, window.innerWidth - margin * 2);
    const w = Math.min(ui.width, maxW);
    const h = ui.height;

    if (ui.left === null || ui.top === null) {
      ui.left = Math.max(margin, Math.round((window.innerWidth - w) / 2));
      ui.top = Math.max(margin, window.innerHeight - h - 88);
    }

    const maxLeft = Math.max(margin, window.innerWidth - w - margin);
    const maxTop = Math.max(margin, window.innerHeight - 96);
    ui.left = Math.min(maxLeft, Math.max(margin, ui.left));
    ui.top = Math.min(maxTop, Math.max(margin, ui.top));
    return { w, left: ui.left, top: ui.top };
  }

  function applyPlacement() {
    if (ui.destroyed) return;
    host.hidden = !ui.visible;

    const fsEl = getFullscreenElement();
    if (fsEl) {
      if (host.parentElement !== fsEl) {
        fsEl.appendChild(host);
      }
      card.classList.remove('is-docked');
      card.classList.add('is-floating');
      host.style.position = 'fixed';
      host.style.left = '50%';
      host.style.transform = 'translateX(-50%)';
      host.style.bottom = '74px';
      host.style.top = 'auto';
      host.style.width = 'min(864px, calc(100vw - 32px))';
      host.style.maxWidth = 'none';
      feedEl.style.height = `${ui.height}px`;
      dockToggleBtn.classList.add('hidden');
      return;
    }

    const useDocked = ui.dockMode === 'docked' && canDockInlineOnYouTube();
    if (useDocked) {
      const belowEl = document.querySelector('#below');
      if (belowEl && (host.parentElement !== belowEl || belowEl.firstElementChild !== host)) {
        belowEl.insertBefore(host, belowEl.firstChild);
      }
      card.classList.add('is-docked');
      card.classList.remove('is-floating');
      host.style.position = 'static';
      host.style.left = '';
      host.style.top = '';
      host.style.bottom = '';
      host.style.transform = '';
      host.style.width = '100%';
      host.style.maxWidth = '100%';
    } else {
      const rootEl = document.documentElement || document.body;
      if (rootEl && host.parentElement !== rootEl) {
        rootEl.appendChild(host);
      }
      card.classList.remove('is-docked');
      card.classList.add('is-floating');
      const bounds = clampFloatingBounds();
      host.style.position = 'fixed';
      host.style.transform = '';
      host.style.bottom = 'auto';
      host.style.left = `${bounds.left}px`;
      host.style.top = `${bounds.top}px`;
      host.style.width = `${bounds.w}px`;
      host.style.maxWidth = 'calc(100vw - 24px)';
    }

    feedEl.style.height = `${ui.height}px`;
    if (ui.platformKey === 'youtube') {
      dockToggleBtn.classList.remove('hidden');
      dockToggleBtn.textContent = ui.dockMode === 'docked' ? 'Float' : 'Pin';
    } else {
      dockToggleBtn.classList.add('hidden');
    }
  }

  function scheduleYouTubeDockRetry() {
    if (ui.platformKey !== 'youtube' || ui.dockMode !== 'docked' || getFullscreenElement()) return;
    if (canDockInlineOnYouTube()) {
      applyPlacement();
      return;
    }
    let attempts = 0;
    if (ui.ytRetryTimer) clearInterval(ui.ytRetryTimer);
    ui.ytRetryTimer = setInterval(() => {
      attempts += 1;
      if (ui.destroyed || ui.dockMode !== 'docked') {
        clearInterval(ui.ytRetryTimer);
        ui.ytRetryTimer = null;
        return;
      }
      if (canDockInlineOnYouTube() || attempts >= 20) {
        clearInterval(ui.ytRetryTimer);
        ui.ytRetryTimer = null;
        applyPlacement();
      }
    }, 300);
  }

  function render() {
    updateTheme();
    applyPlacement();

    const isRunning = ui.session?.state === 'running';
    const isStopping = ui.session?.state === 'stopping';
    const mode = ui.session?.exportMode === 'zh-only' ? 'zh-only' : 'bilingual';
    const sourceMode = ui.session?.sourceMode || 'idle';
    const count = ui.buffer.length;
    const countLabel = `${count} line${count === 1 ? '' : 's'}`;

    dot.classList.toggle('is-idle', !isRunning);
    if (!isRunning) {
      titleSpan.textContent = `Live Translate Stopped · ${countLabel} ready to export`;
    } else if (sourceMode === 'audio-fallback') {
      titleSpan.textContent = `Audio Fallback (18s) · ${countLabel}`;
    } else if (sourceMode === 'cc-probing') {
      titleSpan.textContent = `Checking CC · ${countLabel}`;
    } else {
      titleSpan.textContent = `Live Translate (EN → 繁體中文) · ${countLabel}`;
    }

    if (isRunning && ui.session?.fallbackNotice) {
      if (ui.statusNoteTimer) {
        clearTimeout(ui.statusNoteTimer);
        ui.statusNoteTimer = null;
      }
      noteBar.textContent = ui.session.fallbackNotice;
      noteBar.classList.remove('hidden');
    } else if (!ui.statusNoteTimer) {
      noteBar.classList.add('hidden');
      noteBar.textContent = '';
    }

    modeBtn.textContent = mode === 'zh-only' ? '繁中 Only' : 'EN + 繁中';
    minBtn.textContent = ui.minimized ? '+' : '–';
    card.classList.toggle('is-minimized', ui.minimized);
    card.style.setProperty('--lt-font-size', `${ui.fontSize}px`);

    stopBtn.classList.toggle('hidden', !isRunning && !isStopping);
    stopBtn.disabled = isStopping;
    exportBtn.disabled = count === 0;

    const wasNearBottom = feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 52;
    feedEl.replaceChildren();
    if (count === 0) {
      const empty = document.createElement('p');
      empty.className = 'lt-empty';
      empty.textContent = isRunning
        ? 'Watching captions — turn CC ON in the video/meeting player if not already active.'
        : 'Buffer is empty.';
      feedEl.appendChild(empty);
    } else {
      for (const entry of ui.buffer) {
        const row = document.createElement('div');
        row.className = 'lt-row';

        if (entry.timestamp || entry.speaker) {
          const meta = document.createElement('div');
          meta.className = 'lt-meta';
          meta.textContent = `${entry.timestamp || ''}${entry.speaker ? ` · ${entry.speaker}` : ''}`;
          row.appendChild(meta);
        }

        if (mode !== 'zh-only') {
          const enP = document.createElement('p');
          enP.className = 'lt-en';
          enP.textContent = entry.en || '';
          row.appendChild(enP);
        }

        const zhP = document.createElement('p');
        zhP.className = 'lt-zh';
        zhP.setAttribute('lang', 'zh-Hant');
        if (entry.zhHant) {
          zhP.textContent = entry.zhHant;
        } else {
          zhP.classList.add('is-pending');
          zhP.textContent = 'Translating to 繁體中文...';
        }
        row.appendChild(zhP);
        feedEl.appendChild(row);
      }
    }

    if (ui.interim && ui.interim.en && isRunning && !isDuplicateOfLastCommitted(ui.interim.en)) {
      const prefix = ui.interim.speaker ? `${ui.interim.speaker}: ` : '';
      interimEl.textContent = `${prefix}${ui.interim.en}`;
      interimEl.classList.remove('hidden');
    } else {
      interimEl.classList.add('hidden');
      interimEl.textContent = '';
    }

    if (wasNearBottom || count <= 2) {
      feedEl.scrollTop = feedEl.scrollHeight;
    }
  }

  // Header controls
  dockToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.dockMode = ui.dockMode === 'docked' ? 'floating' : 'docked';
    applyPlacement();
    persistPrefs({ dockMode: ui.dockMode });
  });

  modeBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const nextMode = ui.session?.exportMode === 'zh-only' ? 'bilingual' : 'zh-only';
    ui.session = { ...ui.session, exportMode: nextMode };
    render();
    await sendRuntime({ type: 'SET_LIVE_TRANSLATE_MODE', exportMode: nextMode });
  });

  fontDownBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.fontSize = Math.max(12, ui.fontSize - 1);
    render();
    persistPrefs({ fontSize: ui.fontSize });
  });

  fontUpBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.fontSize = Math.min(22, ui.fontSize + 1);
    render();
    persistPrefs({ fontSize: ui.fontSize });
  });

  minBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.minimized = !ui.minimized;
    render();
    persistPrefs({ minimized: ui.minimized });
  });

  exportBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const orig = exportBtn.textContent;
    exportBtn.classList.add('is-processing');
    exportBtn.disabled = true;
    exportBtn.textContent = 'Exporting...';
    try {
      const resp = await sendRuntime({
        type: 'EXPORT_LIVE_TRANSLATE_TXT',
        exportMode: ui.session?.exportMode === 'zh-only' ? 'zh-only' : 'bilingual'
      });
      if (resp?.ok) {
        showBriefNote(`Saved ${resp.lineCount} line(s) to Downloads/${resp.relativePath}`);
      } else {
        showBriefNote(resp?.error || 'Export failed.');
      }
    } finally {
      exportBtn.classList.remove('is-processing');
      exportBtn.textContent = orig;
      render();
    }
  });

  stopBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    stopBtn.classList.add('is-processing');
    stopBtn.disabled = true;
    stopBtn.textContent = 'Stopping...';
    try {
      const resp = await sendRuntime({ type: 'STOP_LIVE_TRANSLATE' });
      if (resp?.state) {
        ui.session = resp.state.liveTranslateSession || ui.session;
        ui.buffer = Array.isArray(resp.state.liveTranslateBuffer) ? resp.state.liveTranslateBuffer : ui.buffer;
      }
      ui.interim = null;
      showBriefNote(`Stopped — ${ui.buffer.length} line(s) kept ready to Export .txt.`);
    } finally {
      stopBtn.classList.remove('is-processing');
      stopBtn.textContent = 'Stop';
      render();
    }
  });

  closeBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    ui.visible = false;
    host.hidden = true;
    await sendRuntime({ type: 'SET_LIVE_TRANSLATE_OVERLAY_VISIBLE', visible: false });
  });

  // Dragging (floating mode only)
  let dragState = null;
  header.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest('button')) return;
    if (!card.classList.contains('is-floating') || getFullscreenElement()) return;
    const rect = host.getBoundingClientRect();
    dragState = {
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top
    };
    header.setPointerCapture?.(e.pointerId);
  });

  const onWindowPointerMove = (e) => {
    if (dragState) {
      ui.left = Math.round(dragState.origLeft + (e.clientX - dragState.startX));
      ui.top = Math.round(dragState.origTop + (e.clientY - dragState.startY));
      applyPlacement();
    } else if (resizeState) {
      ui.height = clampNumber(resizeState.origHeight + (e.clientY - resizeState.startY), 84, 420, 126);
      feedEl.style.height = `${ui.height}px`;
    }
  };

  const onWindowPointerUp = () => {
    if (dragState) {
      dragState = null;
      persistPrefs({ left: ui.left, top: ui.top });
    }
    if (resizeState) {
      resizeState = null;
      persistPrefs({ height: ui.height });
    }
  };

  let resizeState = null;
  resizeBar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    resizeState = {
      startY: e.clientY,
      origHeight: ui.height
    };
    resizeBar.setPointerCapture?.(e.pointerId);
  });

  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);

  const onFullscreenChange = () => {
    applyPlacement();
  };
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  const onWindowResize = () => {
    applyPlacement();
  };
  window.addEventListener('resize', onWindowResize);

  const onYtNavigate = () => {
    scheduleYouTubeDockRetry();
    updateTheme();
  };
  window.addEventListener('yt-navigate-finish', onYtNavigate);

  const themeObserver = new MutationObserver(() => updateTheme());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['dark'] });

  async function translateTopFrameText(text) {
    const scope = typeof self !== 'undefined' ? self : window;
    const api = 'Translator' in scope ? scope.Translator : null;
    if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
      return { ok: false, unavailable: true, error: 'Top-frame Translator API unavailable.' };
    }
    if (!ui.topFrameTranslator) {
      if (!ui.topFrameTranslatorPromise) {
        ui.topFrameTranslatorPromise = (async () => {
          const avail = await api.availability({ sourceLanguage: 'en', targetLanguage: 'zh-Hant' });
          if (avail !== 'available') {
            return null;
          }
          ui.topFrameTranslator = await api.create({ sourceLanguage: 'en', targetLanguage: 'zh-Hant' });
          return ui.topFrameTranslator;
        })().finally(() => {
          ui.topFrameTranslatorPromise = null;
        });
      }
      const instance = await ui.topFrameTranslatorPromise;
      if (!instance) {
        return { ok: false, unavailable: true, error: 'On-device Translator model not ready in top frame.' };
      }
    }
    const out = await ui.topFrameTranslator.translate(text);
    return { ok: true, zhHant: String(out || '').trim() };
  }

  function normalizeLineForCompare(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function isDuplicateOfLastCommitted(enText) {
    const cleanEn = normalizeLineForCompare(enText);
    if (!cleanEn || ui.buffer.length === 0) return false;
    const lastEntry = ui.buffer[ui.buffer.length - 1];
    const lastEn = normalizeLineForCompare(lastEntry?.en);
    if (!lastEn) return false;
    return lastEn === cleanEn || lastEn.includes(cleanEn);
  }

  const onRuntimeMessage = (message, _sender, sendResponse) => {
    if (!message || ui.destroyed) return undefined;
    if (message.type === 'LIVE_TRANSLATE_OVERLAY_STATE') {
      const prevLen = ui.buffer.length;
      if (message.session) ui.session = message.session;
      if (Array.isArray(message.buffer)) ui.buffer = message.buffer;
      if (typeof message.visible === 'boolean') ui.visible = message.visible;
      if (
        ui.session?.state !== 'running' ||
        ui.buffer.length > prevLen ||
        (ui.interim?.en && isDuplicateOfLastCommitted(ui.interim.en))
      ) {
        ui.interim = null;
      }
      render();
      return undefined;
    }
    if (message.type === 'LIVE_TRANSLATE_OVERLAY_INTERIM') {
      const cleanEn = String(message.en || '').replace(/\s+/g, ' ').trim();
      if (!cleanEn || isDuplicateOfLastCommitted(cleanEn)) {
        ui.interim = null;
        interimEl.classList.add('hidden');
        interimEl.textContent = '';
        return undefined;
      }
      ui.interim = { speaker: message.speaker || '', en: cleanEn };
      if (ui.session?.state === 'running') {
        const prefix = ui.interim.speaker ? `${ui.interim.speaker}: ` : '';
        interimEl.textContent = `${prefix}${ui.interim.en}`;
        interimEl.classList.remove('hidden');
        if (feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 64) {
          feedEl.scrollTop = feedEl.scrollHeight;
        }
      }
      return undefined;
    }
    if (message.type === 'LIVE_TRANSLATE_OVERLAY_SET_VISIBLE') {
      ui.visible = Boolean(message.visible);
      applyPlacement();
      return undefined;
    }
    if (message.type === 'LIVE_TRANSLATE_OVERLAY_TRANSLATE') {
      translateTopFrameText(message.text || '')
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    return undefined;
  };

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  }

  function destroy() {
    if (ui.destroyed) return;
    ui.destroyed = true;
    if (ui.ytRetryTimer) clearInterval(ui.ytRetryTimer);
    if (ui.statusNoteTimer) clearTimeout(ui.statusNoteTimer);
    window.removeEventListener('pointermove', onWindowPointerMove);
    window.removeEventListener('pointerup', onWindowPointerUp);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('yt-navigate-finish', onYtNavigate);
    window.removeEventListener('pagehide', destroy);
    themeObserver.disconnect();
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    }
    try {
      ui.topFrameTranslator?.destroy?.();
    } catch {
      // ignore translator cleanup error
    }
    ui.topFrameTranslator = null;
    ui.topFrameTranslatorPromise = null;
    host.remove();
    delete window[STATE_KEY];
  }

  window.addEventListener('pagehide', destroy);

  window[STATE_KEY] = {
    platformKey,
    destroy,
    applyPayload(nextPayload = {}) {
      if (nextPayload.session) ui.session = nextPayload.session;
      if (Array.isArray(nextPayload.buffer)) ui.buffer = nextPayload.buffer;
      if (typeof nextPayload.visible === 'boolean') ui.visible = nextPayload.visible;
      render();
      scheduleYouTubeDockRetry();
    }
  };

  render();
  scheduleYouTubeDockRetry();

  return { ok: true, mounted: true, platformKey };
}

/**
 * Self-contained overlay cleanup injected on full reset if needed.
 */
export function unmountLiveTranslateOverlay() {
  const STATE_KEY = '__cpdLiveTranslateOverlay';
  if (window[STATE_KEY] && typeof window[STATE_KEY].destroy === 'function') {
    window[STATE_KEY].destroy();
    return { ok: true, destroyed: true };
  }
  const host = document.getElementById('cpd-live-translate-host');
  if (host) host.remove();
  return { ok: true, destroyed: false };
}
