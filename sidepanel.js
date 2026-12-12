/**
 * Shared UI Controller for both sidepanel.html (desktop) and popup.html (Android Chromium fallback).
 * Strictly uses addEventListener (zero inline scripts or handlers).
 */

import {
  checkOnDeviceTranslatorAvailability,
  createOnDeviceTranslator,
  createSequentialTranslationQueue
} from './lib/translator.js';

const els = {
  dockSidePanelBtn: document.getElementById('dock-sidepanel-btn'),
  courseSelect: document.getElementById('course-select'),
  routingBadge: document.getElementById('routing-badge'),
  newCourseBtn: document.getElementById('new-course-btn'),
  openDocBtn: document.getElementById('open-doc-btn'),
  openNotebookBtn: document.getElementById('open-notebook-btn'),
  settingsOpenBtn: document.getElementById('settings-open'),
  settingsDrawer: document.getElementById('settings-drawer'),
  settingsCloseBtn: document.getElementById('settings-close'),

  noticeDialog: document.getElementById('notice-dialog'),
  noticeDialogCard: document.getElementById('notice-dialog-card'),
  noticeDialogTitle: document.getElementById('notice-dialog-title'),
  noticeDialogMessage: document.getElementById('notice-dialog-message'),
  noticeDialogXBtn: document.getElementById('notice-dialog-x-btn'),
  noticeDialogCloseBtn: document.getElementById('notice-dialog-close-btn'),
  noticeDialogActionBtn: document.getElementById('notice-dialog-action-btn'),

  recordingStatusBox: document.getElementById('recording-status-box'),
  recordingTimerText: document.getElementById('recording-timer-text'),
  recordTranscriptBtn: document.getElementById('record-transcript-btn'),
  stopAudioBtn: document.getElementById('stop-audio-btn'),
  stopTier1bBtn: document.getElementById('stop-tier1b-btn'),

  tablist: document.querySelector('.tablist'),
  tabCourse: document.getElementById('tab-course'),
  tabMeeting: document.getElementById('tab-meeting'),
  panelCourse: document.getElementById('panel-course'),
  panelMeeting: document.getElementById('panel-meeting'),

  meetingPlatformBadge: document.getElementById('meeting-platform-badge'),
  meetingTitleInput: document.getElementById('meeting-title-input'),
  whisperStatusBadge: document.getElementById('whisper-status-badge'),
  meetingAudioStatusBox: document.getElementById('meeting-audio-status-box'),
  meetingAudioTimerText: document.getElementById('meeting-audio-timer-text'),
  meetingStartAudioBtn: document.getElementById('meeting-start-audio-btn'),
  meetingStopAudioBtn: document.getElementById('meeting-stop-audio-btn'),
  meetingAudioQueueList: document.getElementById('meeting-audio-queue-list'),

  screenCaptureMode: document.getElementById('screen-capture-mode'),
  screenIncludeMicToggle: document.getElementById('screen-include-mic-toggle'),
  screenAiSummaryToggle: document.getElementById('screen-ai-summary-toggle'),
  screenRecStatusBox: document.getElementById('screen-rec-status-box'),
  screenRecTimerText: document.getElementById('screen-rec-timer-text'),
  meetingStartScreenBtn: document.getElementById('meeting-start-screen-btn'),
  meetingStopScreenBtn: document.getElementById('meeting-stop-screen-btn'),

  translateEngineBadge: document.getElementById('translate-engine-badge'),
  translateProgressWrap: document.getElementById('translate-progress-wrap'),
  translateProgressBar: document.getElementById('translate-progress-bar'),
  translateProgressText: document.getElementById('translate-progress-text'),
  translateStatusBar: document.getElementById('translate-status-bar'),
  translateStatusText: document.getElementById('translate-status-text'),
  translateFeed: document.getElementById('translate-feed'),
  translateOverlayActiveBanner: document.getElementById('translate-overlay-active-banner'),
  translateShowInlineBtn: document.getElementById('translate-show-inline-btn'),
  translateCommittedList: document.getElementById('translate-committed-list'),
  translateInterimBox: document.getElementById('translate-interim-box'),
  translateExportMode: document.getElementById('translate-export-mode'),
  translateOverlayToggle: document.getElementById('translate-overlay-toggle'),
  translateAudioFallbackToggle: document.getElementById('translate-audio-fallback-toggle'),
  meetingStartTranslateBtn: document.getElementById('meeting-start-translate-btn'),
  meetingStopTranslateBtn: document.getElementById('meeting-stop-translate-btn'),
  meetingExportTranslateBtn: document.getElementById('meeting-export-translate-btn'),
  meetingClearTranslateBtn: document.getElementById('meeting-clear-translate-btn'),

  captureScreenBtn: document.getElementById('capture-screen-btn'),
  forceOcrPill: document.getElementById('force-ocr-pill'),
  captureToast: document.getElementById('capture-toast'),
  captureQueueBar: document.getElementById('capture-queue-bar'),
  captureQueuePill: document.getElementById('capture-queue-pill'),
  runBatchOcrBtn: document.getElementById('run-batch-ocr-btn'),
  processCaptureQueueBtn: document.getElementById('process-capture-queue-btn'),

  captureQueueSection: document.getElementById('capture-queue-section'),
  captureQueueList: document.getElementById('capture-queue-list'),

  autoFolderToggle: document.getElementById('auto-folder-toggle'),
  downloadsList: document.getElementById('downloads-list'),
  materialsDropzone: document.getElementById('materials-dropzone'),
  materialsFileInput: document.getElementById('materials-file-input'),
  chooseMaterialFileBtn: document.getElementById('choose-material-file-btn'),
  dropTextInput: document.getElementById('drop-text-input'),
  saveDropTextBtn: document.getElementById('save-drop-text-btn'),

  manualNotebookCard: document.getElementById('manual-notebook-card'),
  manualNotebookUrlInput: document.getElementById('manual-notebook-url-input'),
  saveManualNotebookBtn: document.getElementById('save-manual-notebook-btn'),

  latestNotesDetails: document.getElementById('latest-notes-details'),
  notesPreviewCode: document.getElementById('notes-preview-code'),
  exportEvalLogBtn: document.getElementById('export-eval-log-btn'),
  copyNotesBtn: document.getElementById('copy-notes-btn'),
  downloadNotesBtn: document.getElementById('download-notes-btn'),
  activityLogList: document.getElementById('activity-log-list'),
  footerAuthSummary: document.getElementById('footer-auth-summary'),
  footerCourseSummary: document.getElementById('footer-course-summary'),

  newCourseDialog: document.getElementById('new-course-dialog'),
  newCourseForm: document.getElementById('new-course-form'),
  newCourseNameInput: document.getElementById('new-course-name'),
  newCoursePatternInput: document.getElementById('new-course-pattern'),
  newCourseManualUrlInput: document.getElementById('new-course-manual-url'),

  geminiKeyInput: document.getElementById('gemini-key-input'),
  saveGeminiKeyBtn: document.getElementById('save-gemini-key-btn'),
  clearGeminiKeyBtn: document.getElementById('clear-gemini-key-btn'),
  forceDriveOcrToggle: document.getElementById('force-drive-ocr-toggle'),
  captureQueueModeSelect: document.getElementById('capture-queue-mode-select'),
  capture24hFallbackToggle: document.getElementById('capture-24h-fallback-toggle'),
  localWhisperUrlInput: document.getElementById('local-whisper-url-input'),
  saveWhisperUrlBtn: document.getElementById('save-whisper-url-btn'),
  meetingTextSummaryToggle: document.getElementById('meeting-text-summary-toggle'),
  oauthEmailDisplay: document.getElementById('oauth-email-display'),
  statusDrive: document.getElementById('status-drive'),
  statusDocs: document.getElementById('status-docs'),
  statusNotebook: document.getElementById('status-notebook'),
  googleSigninBtn: document.getElementById('google-signin-btn'),
  googleSignoutBtn: document.getElementById('google-signout-btn')
};

let latestState = null;
let recordingTimerInterval = null;
let screenRecTimerInterval = null;
let didAutoSwitchTab = false;
let selectTabFn = null;
let onDeviceTranslator = null;
let onDeviceTranslatorPromise = null;
let geminiBatchInterval = null;
let translatorFallbackMode = null; // 'on-device' | 'gemini-batch' | null
const queuedTranslationIds = new Set();
const seenBannerSignatures = new Map();
const noticeQueue = [];
let activeNotice = null;
let suppressDismissOnClose = false;
let lastShownFallbackNotice = '';
let captureToastTimer = null;
let captureRetryRefreshInterval = null;

/**
 * Reuse one on-device Chrome Translator per panel lifetime so concurrent renders
 * never exceed Chrome's translation service count limit.
 */
async function acquireOnDeviceTranslator({
  onProgress,
  onAvailability,
  allowDownload = false,
  availableTimeoutMs = 8000
} = {}) {
  if (onDeviceTranslator) return onDeviceTranslator;
  if (onDeviceTranslatorPromise) return onDeviceTranslatorPromise;

  onDeviceTranslatorPromise = (async () => {
    const avail = await checkOnDeviceTranslatorAvailability();
    if (typeof onAvailability === 'function') {
      onAvailability(avail);
    }
    const canCreate = allowDownload
      ? (avail === 'available' || avail === 'downloadable' || avail === 'downloading')
      : avail === 'available';
    if (!canCreate) return null;

    const shouldTimeout = avail === 'available' && availableTimeoutMs > 0;
    const controller = shouldTimeout && typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    const createPromise = createOnDeviceTranslator({
      onProgress,
      signal: controller?.signal
    });

    if (shouldTimeout) {
      createPromise.then(
        (lateInstance) => {
          if (timedOut) {
            try {
              lateInstance?.destroy?.();
            } catch {
              // ignore late cleanup errors
            }
          }
        },
        () => {
          // handled by race or safely ignored after timeout
        }
      );
    }

    let timerId = null;
    let instance = null;
    try {
      if (shouldTimeout) {
        instance = await Promise.race([
          createPromise,
          new Promise((_, reject) => {
            timerId = setTimeout(() => {
              timedOut = true;
              try {
                controller?.abort();
              } catch {
                // ignore abort errors
              }
              reject(
                new Error(
                  `On-device Translator initialization timed out after ${Math.round(availableTimeoutMs / 1000)}s.`
                )
              );
            }, availableTimeoutMs);
          })
        ]);
      } else {
        instance = await createPromise;
      }
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }

    if (timedOut) {
      try {
        instance?.destroy?.();
      } catch {
        // ignore cleanup errors
      }
      return null;
    }

    onDeviceTranslator = instance;
    return onDeviceTranslator;
  })().finally(() => {
    onDeviceTranslatorPromise = null;
  });

  return onDeviceTranslatorPromise;
}

function setButtonDisabledRespectingProcessing(button, disabled) {
  if (!button) return;
  button.disabled = button.classList.contains('is-processing') ? true : Boolean(disabled);
}

function syncStatefulButtonsDisabled(state) {
  if (!state) return;
  const recState = state.recordingSession?.state || 'idle';
  const recMode = state.recordingSession?.mode || 'lecture';
  const isLectureRec = recState === 'recording' && recMode !== 'meeting';
  const isMeetingRec = recState === 'recording' && recMode === 'meeting';
  const isRecBusy = recState === 'starting' || recState === 'stopping' || recState === 'recording';

  const tier1bState = state.tier1bCaptionSession?.state || 'idle';
  const isTier1bWatching = tier1bState === 'watching';
  const isTier1bBusy = tier1bState === 'watching' || tier1bState === 'stopping';

  setButtonDisabledRespectingProcessing(els.recordTranscriptBtn, isRecBusy || isTier1bBusy);
  setButtonDisabledRespectingProcessing(els.stopAudioBtn, !isLectureRec || recState === 'stopping');
  setButtonDisabledRespectingProcessing(els.stopTier1bBtn, !isTier1bWatching || tier1bState === 'stopping');
  setButtonDisabledRespectingProcessing(els.meetingStartAudioBtn, isRecBusy);
  setButtonDisabledRespectingProcessing(els.meetingStopAudioBtn, !isMeetingRec || recState === 'stopping');

  const screenState = state.screenRecordingSession?.state || 'idle';
  const isScreenRec = screenState === 'recording';
  const isScreenBusy = screenState === 'picking' || screenState === 'stopping';

  setButtonDisabledRespectingProcessing(els.meetingStartScreenBtn, isScreenBusy);
  setButtonDisabledRespectingProcessing(els.meetingStopScreenBtn, !isScreenRec || screenState === 'stopping');

  const ltState = state.liveTranslateSession?.state || 'idle';
  const isLtRunning = ltState === 'running';
  const isLtStopping = ltState === 'stopping';
  const ltBuffer = Array.isArray(state.liveTranslateBuffer) ? state.liveTranslateBuffer : [];

  setButtonDisabledRespectingProcessing(els.meetingStartTranslateBtn, isLtStopping);
  setButtonDisabledRespectingProcessing(els.meetingStopTranslateBtn, !isLtRunning || isLtStopping);
  setButtonDisabledRespectingProcessing(els.meetingExportTranslateBtn, ltBuffer.length === 0);
  setButtonDisabledRespectingProcessing(els.meetingClearTranslateBtn, ltBuffer.length === 0 || isLtRunning);
}

async function withProcessing(button, asyncFn, { label = 'Processing...' } = {}) {
  if (!button) return asyncFn({ setLabel() {} });
  const prevLabel = button.textContent;
  const prevDisabled = button.disabled;
  button.classList.add('is-processing');
  button.disabled = true;
  button.textContent = label;
  const setLabel = (nextLabel) => {
    if (button.classList.contains('is-processing') && typeof nextLabel === 'string') {
      button.textContent = nextLabel;
    }
  };
  try {
    return await asyncFn({ setLabel });
  } finally {
    button.classList.remove('is-processing');
    button.textContent = prevLabel;
    button.disabled = prevDisabled;
    if (latestState) {
      syncStatefulButtonsDisabled(latestState);
    }
  }
}

async function runOnDeviceTranslateText(text) {
  const translator = await acquireOnDeviceTranslator({ allowDownload: false });
  if (!translator) return null;
  const out = await translator.translate(text);
  return String(out || '').trim();
}

const sequentialTranslatorQueue = createSequentialTranslationQueue(runOnDeviceTranslateText);

async function drainUntranslatedBacklog(buffer, { forceGeminiIfNoTranslator = false } = {}) {
  const pending = (buffer || []).filter((item) => item?.id && item?.en && !item.zhHant);
  if (pending.length === 0) return;

  let translator = onDeviceTranslator;
  if (!translator) {
    try {
      translator = await acquireOnDeviceTranslator({ allowDownload: false });
      if (translator) translatorFallbackMode = 'on-device';
    } catch {
      translator = null;
    }
  }

  if (translator) {
    for (const item of pending) {
      if (queuedTranslationIds.has(item.id)) continue;
      queuedTranslationIds.add(item.id);
      sequentialTranslatorQueue.enqueue(item.id, async (translateFn) => {
        try {
          const zh = await translateFn(item.en);
          if (zh) {
            await sendBg('SAVE_LIVE_TRANSLATIONS', {
              translations: { [item.id]: zh }
            });
          }
        } catch {
          // leave untranslated so Gemini batch fallback or retry can pick up cleanly
        } finally {
          queuedTranslationIds.delete(item.id);
        }
      });
    }
    return;
  }

  const sessionEngine = latestState?.liveTranslateSession?.engine || translatorFallbackMode;
  if (sessionEngine === 'gemini-batch' || forceGeminiIfNoTranslator) {
    const batch = pending.slice(0, 12).map(({ id, en }) => ({ id, en }));
    if (batch.length > 0) {
      await sendBg('TRANSLATE_BATCH_GEMINI', { items: batch }).catch(() => {});
    }
  }
}

function renderLiveTranslateUi(state) {
  const session = state.liveTranslateSession || {};
  const buffer = Array.isArray(state.liveTranslateBuffer) ? state.liveTranslateBuffer : [];
  const isRunning = session.state === 'running';
  const isStopping = session.state === 'stopping';
  const sourceMode = session.sourceMode || 'idle';
  const isAudioFallback = isRunning && sourceMode === 'audio-fallback';

  if (isAudioFallback) {
    els.translateEngineBadge.textContent = 'Audio Fallback (API)';
    els.translateEngineBadge.className = 'badge badge-warning';
  } else if (isRunning && sourceMode === 'audio-paused-conflict') {
    els.translateEngineBadge.textContent = 'Audio Paused';
    els.translateEngineBadge.className = 'badge badge-neutral';
  } else if (isRunning && sourceMode === 'audio-needs-invocation') {
    els.translateEngineBadge.textContent = 'Tab Click Needed';
    els.translateEngineBadge.className = 'badge badge-warning';
  } else if (session.engine === 'gemini-batch' || translatorFallbackMode === 'gemini-batch') {
    els.translateEngineBadge.textContent = 'Gemini Batch (15s)';
    els.translateEngineBadge.className = 'badge badge-accent';
  } else {
    els.translateEngineBadge.className = 'badge badge-accent hidden';
  }

  els.translateStatusBar.classList.toggle('hidden', !isRunning);
  els.translateStatusBar.classList.toggle('is-api-fallback', isAudioFallback);

  const linesSuffix = `${buffer.length} line${buffer.length === 1 ? '' : 's'}`;
  let statusText = `Live Translating CC (Local · 0 API) — ${linesSuffix}`;
  if (sourceMode === 'audio-fallback') {
    const skippedCount = Number(session.silentChunksSkipped) || 0;
    const skipSuffix = skippedCount > 0 ? `, ${skippedCount} silent skipped` : '';
    statusText = `Audio Fallback (API · 18s) — ${linesSuffix}${skipSuffix}`;
  } else if (sourceMode === 'cc-probing') {
    statusText = `Checking CC (Local · 0 API) — ${linesSuffix}`;
  } else if (sourceMode === 'audio-paused-conflict') {
    statusText = `CC Watching (Audio Fallback paused for recording) — ${linesSuffix}`;
  } else if (sourceMode === 'audio-needs-invocation') {
    statusText = `CC Watching (Click toolbar icon for Audio Fallback) — ${linesSuffix}`;
  } else if (sourceMode === 'cc-no-api-key') {
    statusText = `CC Watching (Local only — no Gemini API key) — ${linesSuffix}`;
  } else if (session.engine === 'gemini-batch') {
    statusText = `Live Translating CC (Gemini Batch) — ${linesSuffix}`;
  }
  els.translateStatusText.textContent = statusText;

  if (isRunning && session.fallbackNotice) {
    if (session.fallbackNotice !== lastShownFallbackNotice) {
      lastShownFallbackNotice = session.fallbackNotice;
      const isWarn =
        sourceMode === 'audio-needs-invocation' ||
        sourceMode === 'audio-paused-conflict' ||
        sourceMode === 'cc-no-api-key' ||
        /rate limit/i.test(session.fallbackNotice);
      setInlineFeedback(
        'Live Translate',
        session.fallbackNotice,
        isWarn ? 'warning' : 'info'
      );
    }
  } else {
    lastShownFallbackNotice = '';
  }

  els.meetingStartTranslateBtn.classList.toggle('hidden', isRunning);
  els.meetingStopTranslateBtn.classList.toggle('hidden', !isRunning);
  if (els.translateAudioFallbackToggle) {
    els.translateAudioFallbackToggle.checked = session.audioFallbackEnabled !== false;
    els.translateAudioFallbackToggle.disabled = isRunning || isStopping;
  }
  const hasOverlaySession = Boolean(isRunning || (buffer.length > 0 && session.overlayTabId));
  const overlayDesired = hasOverlaySession
    ? Boolean(session.overlayVisible)
    : state.settings?.liveTranslateOverlayEnabled !== false;
  if (els.translateOverlayToggle) {
    els.translateOverlayToggle.checked = overlayDesired;
  }
  const collapseSidePanelFeed = Boolean(session.overlayVisible && hasOverlaySession);
  els.translateFeed.classList.toggle('hidden', collapseSidePanelFeed);
  els.translateOverlayActiveBanner?.classList.toggle('hidden', !collapseSidePanelFeed);

  if (els.translateExportMode && session.exportMode && els.translateExportMode.value !== session.exportMode) {
    els.translateExportMode.value = session.exportMode;
  }

  syncStatefulButtonsDisabled(state);

  // Render committed lines safely with lang="zh-Hant" on every translated output element
  const mode = els.translateExportMode?.value || 'bilingual';
  els.translateCommittedList.replaceChildren();
  if (buffer.length === 0) {
    const emptyP = document.createElement('p');
    emptyP.className = 'empty-hint';
    emptyP.textContent = 'Turn CC ON in your video or meeting tab and click Start Live Translate.';
    els.translateCommittedList.appendChild(emptyP);
    els.translateInterimBox.classList.add('hidden');
  } else {
    for (const entry of buffer) {
      const row = document.createElement('div');
      row.className = 'translate-row';

      const meta = document.createElement('div');
      meta.className = 'translate-meta';
      meta.textContent = `${entry.timestamp || ''}${entry.speaker ? ` · ${entry.speaker}` : ''}`;
      row.appendChild(meta);

      if (mode !== 'zh-only') {
        const enP = document.createElement('p');
        enP.className = 'translate-en';
        enP.textContent = entry.en;
        row.appendChild(enP);
      }

      const zhP = document.createElement('p');
      zhP.className = 'translate-zh';
      zhP.setAttribute('lang', 'zh-Hant');
      if (entry.zhHant) {
        zhP.textContent = entry.zhHant;
      } else {
        zhP.classList.add('translate-zh-pending');
        zhP.textContent = 'Translating to 繁體中文...';
      }
      row.appendChild(zhP);

      els.translateCommittedList.appendChild(row);
    }
    els.translateFeed.scrollTop = els.translateFeed.scrollHeight;
  }

  // Guardrail 1: Whenever Side Panel opens/updates with untranslated backlog, translate it automatically
  if (buffer.some((item) => item?.en && !item.zhHant)) {
    drainUntranslatedBacklog(buffer).catch(() => {});
  }
}

async function sendBg(type, payload = {}, { timeoutMs = 120000 } = {}) {
  const sendPromise = chrome.runtime.sendMessage({ type, ...payload });
  if (!(timeoutMs > 0)) {
    return sendPromise;
  }

  let timerId = null;
  try {
    return await Promise.race([
      sendPromise,
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          reject(
            new Error(
              `Request "${type}" timed out after ${Math.round(timeoutMs / 1000)}s. Reload the extension or refresh the tab and try again.`
            )
          );
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

async function getPanelActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) return tab;
  } catch {
    // ignore query error
  }
  return latestState?.activeTab || null;
}

const NOTICE_LEVELS = new Set(['info', 'warning', 'error', 'success', 'accent']);

function processNextNotice() {
  const dialog = els.noticeDialog;
  if (!dialog || dialog.open || noticeQueue.length === 0) return;

  activeNotice = noticeQueue.shift();
  const safeLevel = NOTICE_LEVELS.has(activeNotice.level) ? activeNotice.level : 'info';

  els.noticeDialogTitle.textContent = activeNotice.title || 'Notice';
  els.noticeDialogMessage.textContent = activeNotice.message || '';
  els.noticeDialogCard.className = `notice-dialog-card notice-${safeLevel}`;

  if (activeNotice.actionLabel && typeof activeNotice.onAction === 'function') {
    els.noticeDialogActionBtn.textContent = activeNotice.actionLabel;
    els.noticeDialogActionBtn.classList.remove('hidden');
  } else {
    els.noticeDialogActionBtn.textContent = '';
    els.noticeDialogActionBtn.classList.add('hidden');
  }

  dialog.showModal();
}

function showNoticePopup({
  title = 'Notice',
  message = '',
  level = 'info',
  bannerKey = null,
  actionLabel = '',
  onAction = null
} = {}) {
  const text = String(message || '').trim();
  if (!text) return;

  if (
    activeNotice &&
    activeNotice.title === title &&
    activeNotice.message === text &&
    activeNotice.bannerKey === bannerKey
  ) {
    return;
  }

  const alreadyQueued = noticeQueue.some(
    (item) => item.title === title && item.message === text && item.bannerKey === bannerKey
  );
  if (alreadyQueued) return;

  noticeQueue.push({ title, message: text, level, bannerKey, actionLabel, onAction });
  processNextNotice();
}

function setInlineFeedback(context, message, level = 'info') {
  if (!message) return;
  showNoticePopup({
    title: typeof context === 'string' && context.trim() ? context.trim() : 'Notice',
    message,
    level
  });
}

function formatBridgeError(err) {
  const msg = err?.message || String(err || 'Unexpected error.');
  if (/context invalidated|receiving end does not exist/i.test(msg)) {
    return 'Extension was reloaded — close and reopen this Side Panel to reconnect.';
  }
  return msg;
}

function getElapsedSeconds(startedAtIso) {
  if (!startedAtIso) return 0;
  return Math.max(0, Math.floor((Date.now() - Date.parse(startedAtIso)) / 1000));
}

function formatDuration(startedAtIso) {
  const elapsedSec = getElapsedSeconds(startedAtIso);
  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
  const secs = String(elapsedSec % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function updateRecordingTimerDisplay() {
  const recActive = latestState?.recordingSession?.state === 'recording';
  const tier1bActive = latestState?.tier1bCaptionSession?.state === 'watching';
  if (!recActive && !tier1bActive) {
    if (recordingTimerInterval) {
      clearInterval(recordingTimerInterval);
      recordingTimerInterval = null;
    }
    return;
  }
  if (recActive) {
    const elapsed = formatDuration(latestState.recordingSession.startedAt);
    if (latestState.recordingSession.mode === 'meeting') {
      els.meetingAudioTimerText.textContent = `Recording Meeting Audio (No Mic) — ${elapsed}`;
    } else {
      els.recordingTimerText.textContent = `Recording Tab Audio (Unmuted) — ${elapsed}`;
    }
  } else if (tier1bActive) {
    const s = latestState.tier1bCaptionSession;
    const elapsed = formatDuration(s.startedAt);
    const count = s.lineCount || (Array.isArray(s.lines) ? s.lines.length : 0);
    els.recordingTimerText.textContent = `Capturing Live DOM Captions — ${count} line${count === 1 ? '' : 's'} (${elapsed})`;
  }
}

function updateScreenRecTimerDisplay() {
  const s = latestState?.screenRecordingSession;
  if (!s || s.state !== 'recording') {
    if (screenRecTimerInterval) {
      clearInterval(screenRecTimerInterval);
      screenRecTimerInterval = null;
    }
    return;
  }
  const elapsed = formatDuration(s.startedAt);
  const modeTag = s.captureMode === 'audio-only' ? 'System Audio' : 'Screen Video';
  const suffix = s.generateAiSummary ? ' (AI Summary)' : '';
  els.screenRecTimerText.textContent = `Recording ${modeTag}${suffix} — ${elapsed}`;
}

function setStatusBadge(el, statusText) {
  const normalized = String(statusText || 'unconfigured');
  el.textContent = normalized;
  el.className = 'badge';
  if (normalized === 'connected') {
    el.classList.add('badge-success');
  } else if (normalized === 'unconfigured' || normalized === 'signed-out') {
    el.classList.add('badge-neutral');
  } else {
    el.classList.add('badge-accent');
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function showCaptureToast(text = 'Screenshot saved to AI queue') {
  if (!els.captureToast) return;
  els.captureToast.textContent = text;
  els.captureToast.classList.remove('hidden');
  if (captureToastTimer) clearTimeout(captureToastTimer);
  captureToastTimer = setTimeout(() => {
    els.captureToast?.classList.add('hidden');
    captureToastTimer = null;
  }, 2400);
}

function formatRetryEta(nextRetryAtIso) {
  if (!nextRetryAtIso) return '';
  const diffMs = Date.parse(nextRetryAtIso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'due now';
  const mins = Math.max(1, Math.ceil(diffMs / 60000));
  return `${mins}m`;
}

function renderMeetingAudioQueueUi(state) {
  const listEl = els.meetingAudioQueueList;
  if (!listEl) return;
  const items = Array.isArray(state.meetingAudioQueue) ? state.meetingAudioQueue : [];
  listEl.classList.toggle('hidden', items.length === 0);
  listEl.replaceChildren();

  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'capture-queue-item';

    const topRow = document.createElement('div');
    topRow.className = 'capture-queue-top';

    const metaDiv = document.createElement('div');
    metaDiv.className = 'capture-queue-meta';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'capture-queue-title';
    titleSpan.textContent = item.meetingTitle || item.filename || 'Meeting Audio';

    const sizeMb = item.blobBytes ? `${(item.blobBytes / (1024 * 1024)).toFixed(1)} MB` : '';
    const subSpan = document.createElement('span');
    subSpan.className = 'capture-queue-sub';
    subSpan.textContent = [item.courseName || 'Course', sizeMb, item.lastError || ''].filter(Boolean).join(' · ');
    metaDiv.append(titleSpan, subSpan);

    const badgeSpan = document.createElement('span');
    if (item.status === 'transcribing') {
      const pct = Math.round((Number(item.progress) || 0) * 100);
      badgeSpan.className = 'badge badge-accent';
      badgeSpan.textContent = pct > 0 ? `Transcribing (${pct}%)` : 'Transcribing...';
    } else if (item.status === 'error') {
      badgeSpan.className = 'badge badge-danger';
      badgeSpan.textContent = 'Error';
    } else {
      badgeSpan.className = 'badge badge-warning';
      badgeSpan.textContent = item.driveFileId
        ? 'Saved to Drive · Waiting for Local Whisper'
        : 'Saved Locally · Waiting for Local Whisper';
    }

    topRow.append(metaDiv, badgeSpan);

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'capture-queue-actions';

    if (item.status !== 'transcribing' && item.hasAudioBlob) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-primary btn-sm';
      retryBtn.textContent = 'Transcribe Now';
      retryBtn.addEventListener('click', () => {
        withProcessing(retryBtn, async () => {
          const resp = await sendBg('TRANSCRIBE_MEETING_AUDIO_NOW', { audioId: item.id }, { timeoutMs: 35000 });
          if (resp?.state) renderState(resp.state);
          if (!resp?.ok && resp?.error) {
            setInlineFeedback('Local Whisper', resp.error, resp.offline ? 'warning' : 'error');
          }
        });
      });
      actionsDiv.appendChild(retryBtn);
    }

    if (item.driveWebViewLink) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-ghost btn-sm';
      openBtn.textContent = 'Open Audio';
      openBtn.addEventListener('click', () => {
        window.open(item.driveWebViewLink, '_blank', 'noopener');
      });
      actionsDiv.appendChild(openBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost btn-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      withProcessing(delBtn, async () => {
        const resp = await sendBg('DELETE_MEETING_AUDIO_ITEM', { audioId: item.id });
        if (resp?.state) renderState(resp.state);
      });
    });
    actionsDiv.appendChild(delBtn);

    li.append(topRow, actionsDiv);
    listEl.appendChild(li);
  }
}

async function refreshWhisperHealth(urlOverride = null) {
  if (!els.whisperStatusBadge) return;
  try {
    const resp = await sendBg('CHECK_LOCAL_WHISPER_HEALTH', { url: urlOverride }, { timeoutMs: 4000 });
    const h = resp?.health;
    if (h?.online) {
      els.whisperStatusBadge.textContent = 'Local Whisper · Online';
      els.whisperStatusBadge.className = 'badge badge-success';
      els.whisperStatusBadge.title = `${h.backend} (${h.model})`;
    } else {
      els.whisperStatusBadge.textContent = 'Local Whisper · Offline';
      els.whisperStatusBadge.className = 'badge badge-neutral';
      els.whisperStatusBadge.title = h?.error || 'Run local-whisper-server/start.sh';
    }
  } catch {
    els.whisperStatusBadge.textContent = 'Local Whisper · Offline';
    els.whisperStatusBadge.className = 'badge badge-neutral';
  }
}

function getCaptureStatusDisplay(item) {
  if (item.status === 'saved_to_drive') {
    return { label: 'Saved to Drive · OCR Pending', badgeClass: 'badge badge-success' };
  }
  if (item.status === 'processing') {
    return { label: 'Processing...', badgeClass: 'badge badge-accent' };
  }
  if (item.status === 'failed') {
    return { label: 'Failed', badgeClass: 'badge badge-danger' };
  }
  if ((item.retryCount || 0) > 0) {
    const codeMatch = String(item.lastErrorCode || '').match(/(\d{3})/);
    const suffix = codeMatch ? ` (${codeMatch[1]})` : item.lastErrorCode ? ` (${item.lastErrorCode})` : '';
    return { label: `Retrying${suffix}`, badgeClass: 'badge badge-warning' };
  }
  return { label: 'Queued', badgeClass: 'badge badge-neutral' };
}

function renderCaptureQueueUi(state) {
  const queue = Array.isArray(state.captureQueue) ? state.captureQueue : [];
  const activeItems = queue.filter((it) => it && it.status !== 'completed');
  const queueMode = state.settings?.captureQueueMode === 'auto-process' ? 'auto-process' : 'capture-only';

  const processingCount = activeItems.filter((it) => it.status === 'processing').length;
  const savedToDriveCount = activeItems.filter((it) => it.status === 'saved_to_drive').length;
  const waitingCount = activeItems.filter((it) => it.status === 'queued').length;
  const queuedLocalCount = activeItems.filter(
    (it) => it.status !== 'saved_to_drive' && it.status !== 'processing' && it.hasImageBlob
  ).length;
  const nextRetryMs = activeItems
    .filter((it) => it.status === 'queued' && it.nextRetryAt)
    .map((it) => Date.parse(it.nextRetryAt))
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b)[0];

  if (captureRetryRefreshInterval) {
    clearInterval(captureRetryRefreshInterval);
    captureRetryRefreshInterval = null;
  }
  if (nextRetryMs && nextRetryMs > Date.now()) {
    captureRetryRefreshInterval = setInterval(() => {
      if (latestState) renderCaptureQueueUi(latestState);
    }, 15000);
  }

  // Card 2 compact queue bar
  if (els.captureQueueBar) {
    els.captureQueueBar.classList.toggle('hidden', activeItems.length === 0);
    if (activeItems.length > 0) {
      let pillText = `${activeItems.length} queued`;
      let pillClass = 'badge badge-neutral';
      if (processingCount > 0) {
        const remainingCount = activeItems.length - processingCount;
        pillText = remainingCount > 0 ? `Processing · ${remainingCount} waiting` : 'Processing 1 slide...';
        pillClass = 'badge badge-accent';
      } else if (savedToDriveCount > 0 && queuedLocalCount === 0) {
        pillText = `${savedToDriveCount} saved to Drive · OCR pending`;
        pillClass = 'badge badge-success';
      } else if (savedToDriveCount > 0) {
        pillText = `${savedToDriveCount} on Drive · ${queuedLocalCount} local`;
        pillClass = 'badge badge-accent';
      } else if (queueMode === 'auto-process' && nextRetryMs) {
        const eta = formatRetryEta(new Date(nextRetryMs).toISOString());
        pillText = `${waitingCount} queued · Next retry in ${eta}`;
        pillClass = 'badge badge-warning';
      } else {
        pillText = `${activeItems.length} queued`;
      }
      els.captureQueuePill.textContent = pillText;
      els.captureQueuePill.className = pillClass;

      if (els.runBatchOcrBtn) {
        els.runBatchOcrBtn.classList.toggle('hidden', savedToDriveCount === 0 && queuedLocalCount === 0);
        if (!els.runBatchOcrBtn.classList.contains('is-processing')) {
          els.runBatchOcrBtn.disabled = activeItems.every((it) => it.status === 'processing');
        }
      }
      if (els.processCaptureQueueBtn) {
        els.processCaptureQueueBtn.classList.toggle('hidden', queuedLocalCount === 0);
        if (!els.processCaptureQueueBtn.classList.contains('is-processing')) {
          els.processCaptureQueueBtn.disabled = queuedLocalCount === 0;
        }
      }
    }
  }

  // Card 3 queued slide list (top of Card 3 — cap to latest 3 items)
  if (els.captureQueueSection && els.captureQueueList) {
    els.captureQueueSection.classList.toggle('hidden', activeItems.length === 0);
    els.captureQueueList.replaceChildren();
    for (const item of activeItems.slice(-3)) {
      const li = document.createElement('li');
      li.className = 'capture-queue-item';

      const topRow = document.createElement('div');
      topRow.className = 'capture-queue-top';

      const metaDiv = document.createElement('div');
      metaDiv.className = 'capture-queue-meta';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'capture-queue-title';
      titleSpan.textContent = item.pageTitle || 'Course Screen';

      const timeStr = item.capturedAt
        ? new Date(item.capturedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '';
      const etaText =
        item.status === 'queued' && item.nextRetryAt
          ? ` · Next retry in ${formatRetryEta(item.nextRetryAt)}`
          : '';
      const fileHint =
        item.status === 'saved_to_drive' && item.driveFilename
          ? ` · ${item.driveFilename}`
          : '';
      const subSpan = document.createElement('span');
      subSpan.className = 'capture-queue-sub';
      subSpan.textContent = `${item.courseName || 'Course'} · ${timeStr}${fileHint}${etaText}`;
      metaDiv.append(titleSpan, subSpan);

      const statusInfo = getCaptureStatusDisplay(item);
      const badgeSpan = document.createElement('span');
      badgeSpan.className = statusInfo.badgeClass;
      badgeSpan.textContent = statusInfo.label;

      topRow.append(metaDiv, badgeSpan);

      const actionsDiv = document.createElement('div');
      actionsDiv.className = 'capture-queue-actions';

      const ocrBtn = document.createElement('button');
      ocrBtn.type = 'button';
      ocrBtn.className = item.status === 'saved_to_drive' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
      ocrBtn.textContent = 'Run Drive OCR';
      ocrBtn.disabled = item.status === 'processing';
      ocrBtn.addEventListener('click', () => {
        withProcessing(ocrBtn, async () => {
          const resp = await sendBg('RUN_CAPTURE_DRIVE_OCR', { captureId: item.id });
          if (resp?.state) renderState(resp.state);
          if (resp?.ok) {
            els.latestNotesDetails.open = true;
          } else if (resp?.error) {
            setInlineFeedback('Run Drive OCR', resp.error, 'error');
          }
        });
      });
      actionsDiv.appendChild(ocrBtn);

      if (item.driveWebViewLink) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-ghost btn-sm';
        openBtn.textContent = 'Open PNG';
        openBtn.addEventListener('click', () => {
          window.open(item.driveWebViewLink, '_blank', 'noopener');
        });
        actionsDiv.appendChild(openBtn);
      }

      if (item.status !== 'saved_to_drive' && item.hasImageBlob) {
        const geminiBtn = document.createElement('button');
        geminiBtn.type = 'button';
        geminiBtn.className = 'btn btn-ghost btn-sm';
        geminiBtn.textContent = 'Gemini Notes';
        geminiBtn.disabled = item.status === 'processing';
        geminiBtn.addEventListener('click', async () => {
          try {
            const resp = await sendBg(
              'PROCESS_CAPTURE_QUEUE',
              { captureId: item.id },
              { timeoutMs: 10000 }
            );
            if (resp?.state) renderState(resp.state);
          } catch (err) {
            setInlineFeedback('Gemini Notes', formatBridgeError(err), 'error');
          }
        });
        actionsDiv.appendChild(geminiBtn);
      }

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-ghost btn-sm';
      deleteBtn.textContent = 'Delete';
      deleteBtn.disabled = item.status === 'processing';
      deleteBtn.addEventListener('click', () => {
        withProcessing(deleteBtn, async () => {
          const resp = await sendBg('DELETE_CAPTURE_QUEUE_ITEM', { captureId: item.id });
          if (resp?.state) renderState(resp.state);
        });
      });

      actionsDiv.appendChild(deleteBtn);
      li.append(topRow, actionsDiv);
      els.captureQueueList.appendChild(li);
    }
  }
}

function renderState(state) {
  if (!state) return;
  latestState = state;

  // Course selector
  const courses = state.courses || [];
  const activeId = state.settings?.activeCourseId || '';
  els.courseSelect.replaceChildren();
  if (courses.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No courses yet — click + New Course';
    els.courseSelect.appendChild(opt);
  } else {
    for (const c of courses) {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      if (c.id === activeId) opt.selected = true;
      els.courseSelect.appendChild(opt);
    }
  }

  const activeCourse = courses.find((c) => c.id === activeId) || null;
  if (els.routingBadge) {
    els.routingBadge.textContent =
      state.routingStatus === 'auto'
        ? 'Auto-matched'
        : state.routingStatus === 'manual'
          ? 'Manual override'
          : 'Default';
  }

  // Keep button label crisp as "Doc" with descriptive tooltip
  els.openDocBtn.textContent = 'Doc';
  if (activeCourse?.docId) {
    els.openDocBtn.title = `Open "${activeCourse.name} - Study Notes" in Google Docs`;
  } else {
    els.openDocBtn.title = 'Open Google Drive (or sign in to auto-link Study Notes Doc)';
  }

  if (activeCourse && !activeCourse.notebookId) {
    els.manualNotebookCard.classList.remove('hidden');
    if (document.activeElement !== els.manualNotebookUrlInput) {
      els.manualNotebookUrlInput.value = activeCourse.notebookUrl || '';
    }
  } else {
    els.manualNotebookCard.classList.add('hidden');
  }

  // Banners -> route into unified dismissible popup modal without re-triggering on state refreshes
  const banners = state.banners || {};
  const bannerSpecs = [
    {
      key: 'captionFallback',
      data: banners.captionFallback,
      title: 'Captions Unavailable — Tier 2 Ready',
      message: banners.captionFallback?.reason || 'No caption tracks found on this video.',
      level: 'warning',
      actionLabel: 'Switch to Noise-Proof Tab Audio Capture',
      onAction: () =>
        sendBg('START_TAB_AUDIO', {
          targetTabId: banners.captionFallback?.tabId || latestState?.activeTab?.id || null
        }).then((resp) => {
          if (resp?.state) renderState(resp.state);
        })
    },
    {
      key: 'tabInvocationNeeded',
      data: banners.tabInvocationNeeded,
      title: banners.tabInvocationNeeded?.title || 'One-Time Tab Activation Needed',
      message: banners.tabInvocationNeeded?.message || '',
      level: 'info'
    },
    {
      key: 'rateLimitFallback',
      data: banners.rateLimitFallback,
      title: 'Google Drive OCR Fallback Active',
      message:
        banners.rateLimitFallback?.message ||
        'Gemini Free Tier limit reached — switched automatically to Google Drive OCR + Direct Image Save.',
      level: 'accent'
    },
    {
      key: 'downloadUploadPrompt',
      data: banners.downloadUploadPrompt,
      title: 'Course Material Routed',
      message: banners.downloadUploadPrompt?.message || '',
      level: 'info'
    }
  ];

  for (const spec of bannerSpecs) {
    if (!spec.data?.visible) {
      seenBannerSignatures.delete(spec.key);
      continue;
    }
    const sig = `${spec.title}|${spec.message}`;
    if (seenBannerSignatures.get(spec.key) === sig) continue;
    seenBannerSignatures.set(spec.key, sig);
    showNoticePopup({
      title: spec.title,
      message: spec.message,
      level: spec.level,
      bannerKey: spec.key,
      actionLabel: spec.actionLabel,
      onAction: spec.onAction
    });
  }

  // Recording state (shared tabCapture lock for Lecture Audio vs Meeting Audio) + Tier 1B DOM captions
  const recState = state.recordingSession?.state || 'idle';
  const recMode = state.recordingSession?.mode || 'lecture';
  const isLectureRec = recState === 'recording' && recMode !== 'meeting';
  const isMeetingRec = recState === 'recording' && recMode === 'meeting';
  const isRecBusy = recState === 'starting' || recState === 'stopping' || recState === 'recording';

  const tier1bState = state.tier1bCaptionSession?.state || 'idle';
  const isTier1bWatching = tier1bState === 'watching';

  els.recordingStatusBox.classList.toggle('hidden', !isLectureRec && !isTier1bWatching);
  els.stopAudioBtn.classList.toggle('hidden', !isLectureRec);
  els.stopTier1bBtn?.classList.toggle('hidden', !isTier1bWatching);
  els.recordTranscriptBtn.classList.toggle('hidden', isLectureRec || isTier1bWatching);

  els.meetingAudioStatusBox.classList.toggle('hidden', !isMeetingRec);
  els.meetingStopAudioBtn.classList.toggle('hidden', !isMeetingRec);
  els.meetingStartAudioBtn.classList.toggle('hidden', isMeetingRec);

  if (recState === 'recording' || isTier1bWatching) {
    updateRecordingTimerDisplay();
    if (!recordingTimerInterval) {
      recordingTimerInterval = setInterval(updateRecordingTimerDisplay, 1000);
    }
  } else if (recordingTimerInterval) {
    clearInterval(recordingTimerInterval);
    recordingTimerInterval = null;
  }

  // Meeting platform badge (optional if removed from UI)
  if (els.meetingPlatformBadge) {
    const detectedPlatform = state.activeTab?.meetingPlatform || null;
    if (detectedPlatform) {
      els.meetingPlatformBadge.textContent = `${detectedPlatform.label} Detected`;
      els.meetingPlatformBadge.className = 'badge badge-success';
    } else {
      els.meetingPlatformBadge.textContent = 'Zoom / Meet / GoTo Ready';
      els.meetingPlatformBadge.className = 'badge badge-neutral';
    }
  }

  if (document.activeElement !== els.meetingTitleInput && state.activeTab?.title) {
    els.meetingTitleInput.placeholder = state.activeTab.title;
  }

  // Local Screen Recording (desktopCapture + OPFS offscreen) state
  const screenState = state.screenRecordingSession?.state || 'idle';
  const isScreenRec = screenState === 'recording';
  const isScreenBusy = screenState === 'picking' || screenState === 'stopping';
  els.screenRecStatusBox.classList.toggle('hidden', !isScreenRec);
  els.meetingStopScreenBtn.classList.toggle('hidden', !isScreenRec);
  els.meetingStartScreenBtn.classList.toggle('hidden', isScreenRec);
  els.screenCaptureMode.disabled = isScreenRec || isScreenBusy;
  els.screenIncludeMicToggle.disabled = isScreenRec || isScreenBusy;
  els.screenAiSummaryToggle.disabled = isScreenRec || isScreenBusy;
  syncStatefulButtonsDisabled(state);

  if (isScreenRec) {
    updateScreenRecTimerDisplay();
    if (!screenRecTimerInterval) {
      screenRecTimerInterval = setInterval(updateScreenRecTimerDisplay, 1000);
    }
  } else if (screenRecTimerInterval) {
    clearInterval(screenRecTimerInterval);
    screenRecTimerInterval = null;
  }

  // Live Translate (EN -> zh-Hant) UI + backlog drain on panel reopen
  renderLiveTranslateUi(state);
  const isLiveTranslating = state.liveTranslateSession?.state === 'running';

  // If panel opens during an active meeting session (audio, screen recording, or live translate), focus Record Meeting tab once
  if (!didAutoSwitchTab) {
    didAutoSwitchTab = true;
    if ((isMeetingRec || isScreenRec || isLiveTranslating) && typeof selectTabFn === 'function') {
      selectTabFn(els.tabMeeting, { focus: false });
    }
  }

  // Settings & toggles
  els.autoFolderToggle.checked = Boolean(state.settings?.autoRouteDownloads);
  els.forceDriveOcrToggle.checked = Boolean(state.settings?.forceDriveOcrMode);
  els.forceOcrPill.classList.toggle('hidden', !state.settings?.forceDriveOcrMode);
  if (els.captureQueueModeSelect) {
    els.captureQueueModeSelect.value =
      state.settings?.captureQueueMode === 'auto-process' ? 'auto-process' : 'capture-only';
  }
  if (els.capture24hFallbackToggle) {
    els.capture24hFallbackToggle.checked = state.settings?.captureAutoFallbackAfter24h !== false;
  }

  renderCaptureQueueUi(state);
  renderMeetingAudioQueueUi(state);

  if (els.localWhisperUrlInput && document.activeElement !== els.localWhisperUrlInput) {
    els.localWhisperUrlInput.value = state.settings?.localWhisperUrl || 'http://127.0.0.1:8765';
  }
  if (els.meetingTextSummaryToggle) {
    els.meetingTextSummaryToggle.checked = Boolean(state.settings?.meetingAudioTextSummary);
  }

  if (document.activeElement !== els.geminiKeyInput) {
    els.geminiKeyInput.placeholder = state.settings?.hasGeminiApiKey
      ? `Saved (${state.settings.maskedGeminiKey})`
      : 'AIza...';
  }

  const profile = state.oauthProfile || {};
  els.oauthEmailDisplay.textContent = profile.connected
    ? profile.email || 'Signed-in Google User'
    : state.oauthClientConfigured
      ? 'Not signed in'
      : 'Not signed in (Local Mode)';
  setStatusBadge(els.statusDrive, profile.apiStatus?.drive);
  setStatusBadge(els.statusDocs, profile.apiStatus?.docs);
  setStatusBadge(els.statusNotebook, profile.apiStatus?.notebook);

  els.googleSigninBtn.classList.toggle('hidden', Boolean(profile.connected));
  els.googleSignoutBtn.classList.toggle('hidden', !profile.connected);

  // Recent downloads (cap to latest 3 materials)
  const downloads = state.recentDownloads || [];
  els.downloadsList.replaceChildren();
  if (downloads.length === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.className = 'empty-hint';
    emptyLi.textContent = 'No routed downloads yet for this session.';
    els.downloadsList.appendChild(emptyLi);
  } else {
    for (const item of downloads.slice(0, 3)) {
      const li = document.createElement('li');
      li.className = 'download-item';

      const meta = document.createElement('div');
      meta.className = 'download-meta';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'download-name';
      nameSpan.textContent = item.filename;
      const pathSpan = document.createElement('span');
      pathSpan.className = 'download-path';
      pathSpan.textContent = item.syncMessage || item.relativePath;
      meta.append(nameSpan, pathSpan);

      const actionsWrap = document.createElement('div');
      actionsWrap.className = 'download-actions';

      if (typeof item.downloadId === 'number') {
        const showBtn = document.createElement('button');
        showBtn.type = 'button';
        showBtn.className = 'btn btn-ghost btn-sm';
        showBtn.textContent = 'Show';
        showBtn.title = 'Reveal file in folder';
        showBtn.addEventListener('click', async () => {
          await sendBg('SHOW_DOWNLOAD_FILE', { downloadId: item.downloadId });
        });
        actionsWrap.appendChild(showBtn);
      }

      if (item.syncStatus === 'local-only') {
        const localBadge = document.createElement('span');
        localBadge.className = 'badge badge-neutral';
        localBadge.textContent = 'Local Only';
        actionsWrap.appendChild(localBadge);
      } else {
        const uploadBtn = document.createElement('button');
        uploadBtn.type = 'button';
        uploadBtn.className = 'btn btn-secondary btn-sm';
        uploadBtn.textContent = item.syncedToDrive ? 'Synced ✓' : 'Sync';
        uploadBtn.disabled = Boolean(item.syncedToDrive && item.syncedToNotebook);
        uploadBtn.addEventListener('click', () => {
          withProcessing(uploadBtn, async () => {
            const resp = await sendBg('SYNC_DOWNLOAD_MATERIAL', { downloadId: item.downloadId });
            if (resp?.state) renderState(resp.state);
          });
        });
        actionsWrap.appendChild(uploadBtn);
      }

      li.append(meta, actionsWrap);
      els.downloadsList.appendChild(li);
    }
  }

  // Notes preview & log (append live streaming Tier 1B DOM caption lines while active)
  const baseNotes = state.activeNotesPreview || '';
  const tier1bLines = Array.isArray(state.tier1bCaptionSession?.lines)
    ? state.tier1bCaptionSession.lines
    : [];
  if (state.tier1bCaptionSession?.state === 'watching') {
    const liveBlockHeader = `## Live DOM Captions (Capturing: ${state.tier1bCaptionSession.selector || 'DOM'} — ${tier1bLines.length} lines)`;
    const liveBody = tier1bLines.length > 0
      ? tier1bLines
          .map((item) => {
            const t = item.timestamp
              ? new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
              : '';
            return t ? `- **${t}** ${item.text}` : `- ${item.text}`;
          })
          .join('\n')
      : '_Waiting for on-screen captions to appear..._';
    els.notesPreviewCode.textContent = baseNotes
      ? `${baseNotes.trimEnd()}\n\n${liveBlockHeader}\n${liveBody}`
      : `${liveBlockHeader}\n${liveBody}`;
  } else {
    els.notesPreviewCode.textContent =
      baseNotes || 'No notes captured for the active course yet.';
  }

  const logEntries = state.activityLog || [];
  els.activityLogList.replaceChildren();
  if (logEntries.length === 0) {
    const emptyLog = document.createElement('li');
    emptyLog.className = 'empty-hint';
    emptyLog.textContent = 'Ready. Create or select a course to start.';
    els.activityLogList.appendChild(emptyLog);
  } else {
    for (const entry of logEntries.slice(0, 5)) {
      const li = document.createElement('li');
      li.className = `log-item log-${entry.level || 'info'}`;
      const timeSpan = document.createElement('span');
      timeSpan.className = 'log-time';
      timeSpan.textContent = new Date(entry.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
      const msgSpan = document.createElement('span');
      msgSpan.textContent = entry.courseName
        ? `[${entry.courseName}] ${entry.message}`
        : entry.message;
      li.append(timeSpan, msgSpan);
      els.activityLogList.appendChild(li);
    }
  }

  els.footerAuthSummary.textContent = profile.connected
    ? `Google: ${profile.email}`
    : state.settings?.hasGeminiApiKey
      ? 'Gemini Free Tier Ready'
      : 'Local / OCR Mode';
  els.footerCourseSummary.textContent = activeCourse ? activeCourse.name : 'No active course';
}

async function refreshState() {
  const resp = await sendBg('GET_UI_STATE', {}, { timeoutMs: 10000 });
  if (resp?.ok) renderState(resp.state);
}

/**
 * Setup <dialog id="new-course-dialog"> per modern-web-guidance dialog guide.
 */
function setupNewCourseDialog() {
  const dialog = els.newCourseDialog;

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }

  els.newCourseBtn.addEventListener('click', () => {
    els.newCourseNameInput.value = '';
    els.newCoursePatternInput.value = latestState?.activeTab?.suggestedUrlPattern || '';
    els.newCourseManualUrlInput.value = '';
    dialog.showModal();
  });

  dialog.addEventListener('close', async () => {
    const action = dialog.returnValue;
    dialog.returnValue = '';
    if (action !== 'create') return;

    const name = els.newCourseNameInput.value.trim();
    if (!name) return;
    const urlPattern = els.newCoursePatternInput.value.trim();
    const manualNotebookUrl = els.newCourseManualUrlInput.value.trim();

    const resp = await withProcessing(els.newCourseBtn, () =>
      sendBg('CREATE_COURSE', {
        payload: { name, urlPattern, manualNotebookUrl }
      })
    );
    if (resp?.state) renderState(resp.state);
  });
}

function setupNoticeDialog() {
  const dialog = els.noticeDialog;
  if (!dialog) return;

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) dialog.close('dismiss');
    });
  }

  els.noticeDialogXBtn?.addEventListener('click', () => {
    dialog.close('dismiss');
  });

  els.noticeDialogCloseBtn?.addEventListener('click', () => {
    dialog.close('dismiss');
  });

  els.noticeDialogActionBtn?.addEventListener('click', async () => {
    const notice = activeNotice;
    suppressDismissOnClose = true;
    dialog.close('action');
    if (typeof notice?.onAction === 'function') {
      try {
        await notice.onAction();
      } catch (err) {
        showNoticePopup({
          title: notice.title || 'Notice',
          message: formatBridgeError(err),
          level: 'error'
        });
      }
    }
  });

  dialog.addEventListener('close', () => {
    const finished = activeNotice;
    const shouldDismiss = !suppressDismissOnClose && Boolean(finished?.bannerKey);
    activeNotice = null;
    suppressDismissOnClose = false;

    if (shouldDismiss) {
      sendBg('DISMISS_BANNER', { bannerKey: finished.bannerKey }).catch(() => {});
    }
    processNextNotice();
  });
}

/**
 * Setup <dialog class="Drawer" id="settings-drawer"> per modern-web-guidance navigation-drawer guide.
 */
function setupSettingsDrawer() {
  const drawer = els.settingsDrawer;
  const openBtn = els.settingsOpenBtn;
  const scroller = drawer.querySelector('.Drawer-scroller');
  const sheet = drawer.querySelector('.Drawer-sheet');
  const closeBtn = els.settingsCloseBtn;

  async function openDrawer() {
    drawer.showModal();
    if (!CSS.supports('scroll-initial-target', 'nearest')) {
      scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'instant' });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    scroller.scrollTo({ left: 0, behavior: 'auto' });
  }

  function closeDrawer() {
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: 'auto' });
  }

  function onDrawerOpened() {
    openBtn.setAttribute('aria-expanded', 'true');
  }

  function onDrawerClosed() {
    if (drawer.open) drawer.close();
    openBtn.setAttribute('aria-expanded', 'false');
  }

  const visibleThreshold = 1 / Math.max(window.innerWidth, 320);
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1);
      if (!entry) return;
      if (entry.intersectionRatio < visibleThreshold) onDrawerClosed();
      if (entry.intersectionRatio === 1) onDrawerOpened();
    },
    { root: drawer, threshold: [visibleThreshold, 1] }
  );
  observer.observe(sheet);

  if (!CSS.supports('animation-timeline: scroll()')) {
    scroller.addEventListener('scroll', () => {
      const width = sheet.offsetWidth || 1;
      const ratio = 1 - scroller.scrollLeft / width;
      drawer.style.setProperty('--drawer-backdrop', String(Math.max(0, Math.min(1, ratio))));
    });
  }

  openBtn.addEventListener('click', openDrawer);
  closeBtn.addEventListener('click', closeDrawer);

  drawer.addEventListener('click', (event) => {
    if (!sheet.contains(event.target)) closeDrawer();
  });

  drawer.addEventListener('cancel', (event) => {
    if (event.cancelable) {
      event.preventDefault();
      closeDrawer();
    }
  });
}

async function handleMaterialFileList(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  await withProcessing(els.chooseMaterialFileBtn, async () => {
    for (const file of files) {
      const buffer = await file.arrayBuffer();
      const base64Data = arrayBufferToBase64(buffer);
      const resp = await sendBg('UPLOAD_BINARY_MATERIAL', {
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Data
      });
      if (resp?.state) renderState(resp.state);
    }
  });
}

function wireEventListeners() {
  if (document.body.dataset.surface === 'popup' && chrome.sidePanel?.open) {
    els.dockSidePanelBtn.classList.remove('hidden');
    els.dockSidePanelBtn.addEventListener('click', async () => {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
      window.close();
    });
  }

  els.courseSelect.addEventListener('change', async () => {
    if (!els.courseSelect.value) return;
    const resp = await sendBg('SELECT_COURSE', { courseId: els.courseSelect.value });
    if (resp?.state) renderState(resp.state);
  });

  els.openDocBtn.addEventListener('click', () => {
    withProcessing(els.openDocBtn, () => sendBg('OPEN_STUDY_DOC'));
  });

  els.openNotebookBtn.addEventListener('click', () => {
    withProcessing(els.openNotebookBtn, () => sendBg('OPEN_NOTEBOOK_LM'));
  });

  els.exportEvalLogBtn?.addEventListener('click', () => {
    withProcessing(els.exportEvalLogBtn, async () => {
      try {
        const resp = await sendBg('EXPORT_EVAL_LOGS', {}, { timeoutMs: 10000 });
        if (resp?.ok) {
          setInlineFeedback('EVAL Logs', `Saved ${resp.count} log(s) to Downloads/${resp.relativePath}`, 'success');
        } else {
          setInlineFeedback('EVAL Logs', resp?.error || 'No logs to export.', 'warning');
        }
      } catch (err) {
        setInlineFeedback('EVAL Logs', formatBridgeError(err), 'error');
      }
    });
  });

  els.copyNotesBtn.addEventListener('click', () => {
    const notes = latestState?.activeNotesPreview || '';
    const origLabel = els.copyNotesBtn.textContent;
    withProcessing(els.copyNotesBtn, async () => {
      if (!notes) {
        return;
      }
      await navigator.clipboard.writeText(notes);
    }).then(() => {
      els.copyNotesBtn.textContent = notes ? 'Copied ✓' : 'No notes yet';
      setTimeout(() => {
        els.copyNotesBtn.textContent = origLabel;
      }, 1500);
    });
  });

  els.downloadNotesBtn.addEventListener('click', () => {
    const notes = latestState?.activeNotesPreview || '';
    const origLabel = els.downloadNotesBtn.textContent;
    if (!notes) {
      els.downloadNotesBtn.textContent = 'No notes yet';
      setTimeout(() => {
        els.downloadNotesBtn.textContent = origLabel;
      }, 1500);
      return;
    }
    withProcessing(els.downloadNotesBtn, async () => {
      const activeCourse = (latestState?.courses || []).find(
        (c) => c.id === latestState?.settings?.activeCourseId
      );
      const safeCourse = (activeCourse?.name || 'Course').replace(/[<>:"/\\|?*\x00-\x1F]/g, '-').trim() || 'Course';
      const blob = new Blob([notes], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeCourse} - Study Notes.md`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  });

  els.recordTranscriptBtn.addEventListener('click', () => {
    withProcessing(els.recordTranscriptBtn, async () => {
      const resp = await sendBg('SCRAPE_CAPTIONS');
      if (resp?.ok) els.latestNotesDetails.open = true;
      else if (resp?.error) setInlineFeedback('Video Transcript', resp.error, 'error');
      if (resp?.state) renderState(resp.state);
    });
  });

  els.stopAudioBtn.addEventListener('click', () => {
    withProcessing(els.stopAudioBtn, async () => {
      const resp = await sendBg('STOP_TAB_AUDIO');
      if (resp?.ok) els.latestNotesDetails.open = true;
      if (resp?.state) renderState(resp.state);
    });
  });

  els.stopTier1bBtn?.addEventListener('click', () => {
    withProcessing(els.stopTier1bBtn, async () => {
      const resp = await sendBg('STOP_TIER1B_CAPTIONS');
      if (resp?.ok && resp?.saved) els.latestNotesDetails.open = true;
      else if (resp?.error) setInlineFeedback('Live DOM Captions', resp.error, 'error');
      if (resp?.state) renderState(resp.state);
    });
  });

  els.captureScreenBtn.addEventListener('click', () => {
    // Non-blocking: NEVER turn Capture Screen grey/"Processing..." so rapid clicks queue immediately
    sendBg('CAPTURE_SCREEN')
      .then((resp) => {
        if (resp?.state) renderState(resp.state);
        if (resp?.ok) {
          showCaptureToast('Screenshot captured — saving PNG to Drive...');
        } else if (resp?.error) {
          setInlineFeedback('Slide Capture', resp.error, 'error');
        }
      })
      .catch((err) => {
        setInlineFeedback('Slide Capture', formatBridgeError(err), 'error');
      });
  });

  els.runBatchOcrBtn?.addEventListener('click', async () => {
    try {
      const resp = await sendBg('RUN_BATCH_DRIVE_OCR', {}, { timeoutMs: 10000 });
      if (resp?.state) renderState(resp.state);
      if (resp?.ok) {
        showCaptureToast('Running Drive OCR on saved slides...');
      } else if (resp?.error) {
        setInlineFeedback('Run Drive OCR', resp.error, 'error');
      }
    } catch (err) {
      setInlineFeedback('Run Drive OCR', formatBridgeError(err), 'error');
    }
  });

  els.processCaptureQueueBtn?.addEventListener('click', async () => {
    try {
      const resp = await sendBg('PROCESS_CAPTURE_QUEUE', {}, { timeoutMs: 10000 });
      if (resp?.state) renderState(resp.state);
      if (resp?.ok) {
        showCaptureToast('Processing queued slides with Gemini...');
      } else if (resp?.error) {
        setInlineFeedback('Process with Gemini', resp.error, 'error');
      }
    } catch (err) {
      setInlineFeedback('Process with Gemini', formatBridgeError(err), 'error');
    }
  });

  els.autoFolderToggle.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      autoRouteDownloads: els.autoFolderToggle.checked
    });
    if (resp?.state) renderState(resp.state);
  });

  els.saveManualNotebookBtn.addEventListener('click', () => {
    const activeId = latestState?.settings?.activeCourseId;
    if (!activeId) return;
    withProcessing(els.saveManualNotebookBtn, async () => {
      const resp = await sendBg('UPDATE_MANUAL_NOTEBOOK_URL', {
        courseId: activeId,
        notebookUrl: els.manualNotebookUrlInput.value.trim()
      });
      if (resp?.state) renderState(resp.state);
    });
  });

  // Drag and drop / file picker fallback for course materials
  els.chooseMaterialFileBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    els.materialsFileInput.click();
  });

  els.materialsDropzone.addEventListener('click', () => {
    els.materialsFileInput.click();
  });

  els.materialsDropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.materialsFileInput.click();
    }
  });

  els.materialsDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.materialsDropzone.classList.add('drag-over');
  });

  els.materialsDropzone.addEventListener('dragleave', () => {
    els.materialsDropzone.classList.remove('drag-over');
  });

  els.materialsDropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    els.materialsDropzone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      await handleMaterialFileList(e.dataTransfer.files);
      return;
    }
    const droppedText = e.dataTransfer?.getData('text/plain');
    if (droppedText && els.dropTextInput) {
      els.dropTextInput.value = els.dropTextInput.value
        ? `${els.dropTextInput.value}\n${droppedText}`
        : droppedText;
      els.dropTextInput.focus();
    }
  });

  els.saveDropTextBtn?.addEventListener('click', () => {
    const text = els.dropTextInput?.value?.trim() || '';
    if (!text) {
      els.dropTextInput?.focus();
      return;
    }
    withProcessing(els.saveDropTextBtn, async () => {
      const resp = await sendBg('SAVE_DROPPED_TEXT', { text });
      if (resp?.ok && els.dropTextInput) {
        els.dropTextInput.value = '';
      }
      if (resp?.state) renderState(resp.state);
    });
  });

  els.materialsFileInput.addEventListener('change', async () => {
    if (els.materialsFileInput.files?.length) {
      await handleMaterialFileList(els.materialsFileInput.files);
      els.materialsFileInput.value = '';
    }
  });

  // Settings Drawer controls
  els.saveGeminiKeyBtn.addEventListener('click', () => {
    withProcessing(els.saveGeminiKeyBtn, async () => {
      const resp = await sendBg('SAVE_SETTINGS', {
        geminiApiKey: els.geminiKeyInput.value.trim()
      });
      els.geminiKeyInput.value = '';
      if (resp?.state) renderState(resp.state);
    });
  });

  els.clearGeminiKeyBtn.addEventListener('click', () => {
    withProcessing(els.clearGeminiKeyBtn, async () => {
      const resp = await sendBg('SAVE_SETTINGS', { geminiApiKey: '' });
      els.geminiKeyInput.value = '';
      if (resp?.state) renderState(resp.state);
    });
  });

  els.forceDriveOcrToggle.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      forceDriveOcrMode: els.forceDriveOcrToggle.checked
    });
    if (resp?.state) renderState(resp.state);
  });

  els.captureQueueModeSelect?.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      captureQueueMode: els.captureQueueModeSelect.value
    });
    if (resp?.state) renderState(resp.state);
  });

  els.capture24hFallbackToggle?.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      captureAutoFallbackAfter24h: els.capture24hFallbackToggle.checked
    });
    if (resp?.state) renderState(resp.state);
  });

  els.saveWhisperUrlBtn?.addEventListener('click', () => {
    withProcessing(els.saveWhisperUrlBtn, async () => {
      const urlVal = els.localWhisperUrlInput?.value?.trim() || 'http://127.0.0.1:8765';
      const resp = await sendBg('SAVE_SETTINGS', { localWhisperUrl: urlVal });
      if (resp?.state) renderState(resp.state);
      await refreshWhisperHealth(urlVal);
    });
  });

  els.meetingTextSummaryToggle?.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      meetingAudioTextSummary: els.meetingTextSummaryToggle.checked
    });
    if (resp?.state) renderState(resp.state);
  });

  els.googleSigninBtn.addEventListener('click', () => {
    withProcessing(els.googleSigninBtn, async () => {
      const resp = await sendBg('SIGN_IN_GOOGLE');
      if (resp?.state) renderState(resp.state);
    });
  });

  els.googleSignoutBtn.addEventListener('click', () => {
    withProcessing(els.googleSignoutBtn, async () => {
      const resp = await sendBg('SIGN_OUT_GOOGLE');
      if (resp?.state) renderState(resp.state);
    });
  });

  els.meetingStartAudioBtn.addEventListener('click', () => {
    withProcessing(els.meetingStartAudioBtn, async () => {
      try {
        const activeTab = await getPanelActiveTab();
        const resp = await sendBg('START_MEETING_AUDIO', {
          targetTabId: activeTab?.id || null,
          meetingTitle: els.meetingTitleInput.value.trim(),
          platform: latestState?.activeTab?.meetingPlatform || null
        });
        if (resp?.state) renderState(resp.state);
        if (!resp?.ok) {
          setInlineFeedback(
            'Meeting Audio',
            resp?.error || 'Could not start meeting tab audio.',
            resp?.code === 'TAB_NOT_INVOKED' ? 'warning' : 'error'
          );
        }
      } catch (err) {
        setInlineFeedback('Meeting Audio', formatBridgeError(err), 'error');
      }
    });
  });

  els.meetingStopAudioBtn.addEventListener('click', () => {
    withProcessing(els.meetingStopAudioBtn, async () => {
      try {
        const resp = await sendBg('STOP_TAB_AUDIO');
        if (resp?.state) renderState(resp.state);
        if (resp?.ok) {
          setInlineFeedback(
            'Meeting Audio',
            'Saved meeting audio and queued for Local Whisper transcription.',
            'success'
          );
          refreshWhisperHealth().catch(() => {});
        } else {
          setInlineFeedback('Meeting Audio', resp?.error || 'Failed stopping meeting audio.', 'error');
        }
      } catch (err) {
        setInlineFeedback('Meeting Audio', formatBridgeError(err), 'error');
      }
    });
  });

  els.meetingStartScreenBtn.addEventListener('click', () => {
    withProcessing(els.meetingStartScreenBtn, async () => {
      try {
        let includeMic = Boolean(els.screenIncludeMicToggle.checked);
        if (includeMic && navigator.mediaDevices?.getUserMedia) {
          try {
            const probeStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            for (const t of probeStream.getTracks()) t.stop();
          } catch {
            includeMic = false;
          }
        }

        const activeTab = await getPanelActiveTab();
        const resp = await sendBg('START_SCREEN_RECORDING', {
          targetTabId: activeTab?.id || null,
          captureMode: els.screenCaptureMode.value || 'video-audio',
          includeMic,
          generateAiSummary: Boolean(els.screenAiSummaryToggle.checked),
          meetingTitle: els.meetingTitleInput.value.trim(),
          platform: latestState?.activeTab?.meetingPlatform || null
        });
        if (resp?.state) renderState(resp.state);
        if (!resp?.ok && !resp?.cancelled) {
          setInlineFeedback(
            'Local Screen Recording',
            resp?.error || 'Could not start local screen recording.',
            'error'
          );
        }
      } catch (err) {
        setInlineFeedback('Local Screen Recording', formatBridgeError(err), 'error');
      }
    });
  });

  els.meetingStopScreenBtn.addEventListener('click', () => {
    withProcessing(els.meetingStopScreenBtn, async () => {
      try {
        const resp = await sendBg('STOP_SCREEN_RECORDING');
        if (resp?.state) renderState(resp.state);
        if (resp?.ok) {
          els.latestNotesDetails.open = true;
          setInlineFeedback(
            'Local Screen Recording',
            `Saved locally to Downloads/${resp.relativePath}`,
            'success'
          );
        } else {
          setInlineFeedback('Local Screen Recording', resp?.error || 'Failed saving recording.', 'error');
        }
      } catch (err) {
        setInlineFeedback('Local Screen Recording', formatBridgeError(err), 'error');
      }
    });
  });

  // Card 1: Live Translate (EN -> zh-Hant)
  els.meetingStartTranslateBtn.addEventListener('click', () => {
    withProcessing(
      els.meetingStartTranslateBtn,
      async ({ setLabel }) => {
        try {
          // Trigger Translator.create() directly inside the user's button click gesture!
          let engine = 'on-device';
          let translatorTimedOut = false;
          if (!onDeviceTranslator) {
            try {
              const instance = await acquireOnDeviceTranslator({
                allowDownload: true,
                availableTimeoutMs: 8000,
                onAvailability(avail) {
                  if (avail === 'downloadable' || avail === 'downloading') {
                    els.translateProgressWrap.classList.remove('hidden');
                    els.translateProgressBar.value = 0;
                    els.translateProgressText.textContent = 'Downloading on-device EN → 繁體中文 model (0%)...';
                    setLabel('Downloading model...');
                  }
                },
                onProgress(loaded) {
                  const pct = Math.min(100, Math.round((loaded || 0) * 100));
                  els.translateProgressWrap.classList.remove('hidden');
                  els.translateProgressBar.value = loaded || 0;
                  els.translateProgressText.textContent = `Downloading on-device EN → 繁體中文 model (${pct}%)...`;
                }
              });
              els.translateProgressWrap.classList.add('hidden');
              engine = instance ? 'on-device' : 'gemini-batch';
            } catch (err) {
              els.translateProgressWrap.classList.add('hidden');
              onDeviceTranslator = null;
              engine = 'gemini-batch';
              translatorTimedOut = /timed out/i.test(err?.message || '');
            }
          }
          translatorFallbackMode = engine;

          if (geminiBatchInterval) {
            clearInterval(geminiBatchInterval);
            geminiBatchInterval = null;
          }
          if (engine === 'gemini-batch') {
            geminiBatchInterval = setInterval(() => {
              if (latestState?.liveTranslateBuffer) {
                drainUntranslatedBacklog(latestState.liveTranslateBuffer, { forceGeminiIfNoTranslator: true }).catch(() => {});
              }
            }, 16000);
          }

          setLabel('Connecting to tab...');
          const activeTab = await getPanelActiveTab();
          const resp = await sendBg(
            'START_LIVE_TRANSLATE',
            {
              targetTabId: activeTab?.id || null,
              meetingTitle: els.meetingTitleInput.value.trim(),
              platform: latestState?.activeTab?.meetingPlatform || null,
              engine,
              exportMode: els.translateExportMode?.value || 'bilingual',
              audioFallbackEnabled: els.translateAudioFallbackToggle ? Boolean(els.translateAudioFallbackToggle.checked) : true,
              showOverlay: els.translateOverlayToggle ? Boolean(els.translateOverlayToggle.checked) : true,
              clearPrevious: true
            },
            { timeoutMs: 15000 }
          );
          if (resp?.state) renderState(resp.state);
          if (!resp?.ok) {
            setInlineFeedback(
              'Live Translate',
              resp?.error || 'Could not start Live Translate.',
              'warning'
            );
          } else if (engine === 'gemini-batch') {
            setInlineFeedback(
              'Live Translate',
              translatorTimedOut
                ? 'On-device Translator timed out after 8s — switched to Gemini Batch fallback every ~16s.'
                : 'On-device Translator unavailable in this browser — using Gemini Batch fallback every ~16s.',
              'info'
            );
          }
        } catch (err) {
          setInlineFeedback('Live Translate', formatBridgeError(err), 'error');
        }
      },
      { label: 'Loading translator...' }
    );
  });

  els.meetingStopTranslateBtn.addEventListener('click', () => {
    if (geminiBatchInterval) {
      clearInterval(geminiBatchInterval);
      geminiBatchInterval = null;
    }
    els.translateInterimBox.classList.add('hidden');
    withProcessing(els.meetingStopTranslateBtn, async () => {
      try {
        const resp = await sendBg('STOP_LIVE_TRANSLATE', {}, { timeoutMs: 15000 });
        if (resp?.state) renderState(resp.state);
        if (latestState?.liveTranslateBuffer?.some((it) => it?.en && !it.zhHant)) {
          await drainUntranslatedBacklog(latestState.liveTranslateBuffer, {
            forceGeminiIfNoTranslator: true
          });
          await sequentialTranslatorQueue.waitForIdle();
          await refreshState();
        }
        setInlineFeedback(
          'Live Translate',
          `Stopped Live Translate — ${(latestState?.liveTranslateBuffer || []).length} line(s) kept ready for .txt export.`,
          'success'
        );
      } catch (err) {
        setInlineFeedback('Live Translate', formatBridgeError(err), 'error');
      }
    });
  });

  els.translateExportMode?.addEventListener('change', async () => {
    const resp = await sendBg(
      'SET_LIVE_TRANSLATE_MODE',
      {
        exportMode: els.translateExportMode?.value || 'bilingual'
      },
      { timeoutMs: 10000 }
    );
    if (resp?.state) renderState(resp.state);
  });

  els.translateOverlayToggle?.addEventListener('change', async () => {
    const visible = Boolean(els.translateOverlayToggle.checked);
    const session = latestState?.liveTranslateSession || {};
    const hasActiveOrMounted = Boolean(
      session.state === 'running' || (latestState?.liveTranslateBuffer?.length > 0 && session.overlayTabId)
    );
    const resp = hasActiveOrMounted
      ? await sendBg(
          'SET_LIVE_TRANSLATE_OVERLAY_VISIBLE',
          { visible, persistSetting: true },
          { timeoutMs: 10000 }
        ).catch(() => null)
      : await sendBg(
          'SAVE_SETTINGS',
          { liveTranslateOverlayEnabled: visible },
          { timeoutMs: 10000 }
        ).catch(() => null);
    if (resp?.state) renderState(resp.state);
  });

  els.translateShowInlineBtn?.addEventListener('click', async () => {
    const resp = await sendBg(
      'SET_LIVE_TRANSLATE_OVERLAY_VISIBLE',
      { visible: false },
      { timeoutMs: 10000 }
    ).catch(() => null);
    if (resp?.state) renderState(resp.state);
  });

  els.translateAudioFallbackToggle?.addEventListener('change', async () => {
    const resp = await sendBg(
      'SET_LIVE_TRANSLATE_AUDIO_FALLBACK',
      {
        audioFallbackEnabled: Boolean(els.translateAudioFallbackToggle?.checked)
      },
      { timeoutMs: 10000 }
    ).catch(() => null);
    if (resp?.state) renderState(resp.state);
  });

  els.meetingExportTranslateBtn.addEventListener('click', () => {
    withProcessing(els.meetingExportTranslateBtn, async () => {
      try {
        // Guardrail 1: Backfill any untranslated lines before writing UTF-8 BOM .txt
        if (latestState?.liveTranslateBuffer?.some((it) => it?.en && !it.zhHant)) {
          await drainUntranslatedBacklog(latestState.liveTranslateBuffer, {
            forceGeminiIfNoTranslator: true
          });
          await sequentialTranslatorQueue.waitForIdle();
        }
        const resp = await sendBg(
          'EXPORT_LIVE_TRANSLATE_TXT',
          {
            exportMode: els.translateExportMode?.value || 'bilingual'
          },
          { timeoutMs: 20000 }
        );
        if (resp?.state) renderState(resp.state);
        if (resp?.ok) {
          setInlineFeedback(
            'Live Translate',
            `Exported ${resp.lineCount} line(s) to Downloads/${resp.relativePath}`,
            'success'
          );
        } else {
          setInlineFeedback('Live Translate', resp?.error || 'Export failed.', 'error');
        }
      } catch (err) {
        setInlineFeedback('Live Translate', formatBridgeError(err), 'error');
      }
    });
  });

  els.meetingClearTranslateBtn.addEventListener('click', () => {
    withProcessing(els.meetingClearTranslateBtn, async () => {
      const resp = await sendBg('CLEAR_LIVE_TRANSLATE_BUFFER', {}, { timeoutMs: 10000 });
      if (resp?.state) renderState(resp.state);
      setInlineFeedback('Live Translate', 'Translation buffer cleared.', 'info');
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'MEETING_TRANSLATE_INTERIM') {
      // Guardrail 2: Render interim captions in English only, skipping any text just committed above
      const text = String(message.en || '').replace(/\s+/g, ' ').trim();
      const buf = latestState?.liveTranslateBuffer || [];
      const lastCommitted = String(buf[buf.length - 1]?.en || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (!text || (lastCommitted && (lastCommitted === text.toLowerCase() || lastCommitted.includes(text.toLowerCase())))) {
        els.translateInterimBox.classList.add('hidden');
        return;
      }
      const prefix = message.speaker ? `${message.speaker}: ` : '';
      els.translateInterimBox.textContent = `${prefix}${text}`;
      els.translateInterimBox.classList.remove('hidden');
      els.translateFeed.scrollTop = els.translateFeed.scrollHeight;
      return;
    }
    if (message?.type === 'MEETING_TRANSLATE_COMMIT') {
      els.translateInterimBox.classList.add('hidden');
      refreshState().catch(() => {});
      return;
    }
    if (message?.type === 'CAPTURE_QUEUE_UPDATED') {
      refreshState().catch(() => {});
      return;
    }
    if (message?.type === 'UI_STATE_UPDATED') {
      refreshState().catch(() => {});
    }
  });
}

function setupTabs() {
  const tabs = [els.tabCourse, els.tabMeeting];
  const panelByTab = new Map([
    [els.tabCourse, els.panelCourse],
    [els.tabMeeting, els.panelMeeting]
  ]);
  const tabByPanel = new Map([
    [els.panelCourse, els.tabCourse],
    [els.panelMeeting, els.tabMeeting]
  ]);

  const supportsFocusgroup = Object.hasOwn(HTMLElement.prototype, 'focusGroup');
  if (!supportsFocusgroup) {
    els.tablist.setAttribute('role', 'tablist');
  }

  function applySelection(selectedTab, { focus = false } = {}) {
    for (const tab of tabs) {
      const isSelected = tab === selectedTab;
      tab.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      if (isSelected) {
        tab.setAttribute('focusgroupstart', '');
      } else {
        tab.removeAttribute('focusgroupstart');
      }

      if (!supportsFocusgroup) {
        tab.setAttribute('role', 'tab');
        tab.tabIndex = isSelected ? 0 : -1;
      }

      const panel = panelByTab.get(tab);
      if (panel) {
        if (isSelected) {
          panel.removeAttribute('hidden');
        } else {
          panel.setAttribute('hidden', 'until-found');
        }
      }
    }

    if (focus) {
      selectedTab.focus();
    }
  }

  selectTabFn = applySelection;

  for (const tab of tabs) {
    if (!supportsFocusgroup) {
      tab.setAttribute('role', 'tab');
      tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
    }

    tab.addEventListener('click', () => {
      applySelection(tab, { focus: false });
    });

    if (!supportsFocusgroup) {
      tab.addEventListener('keydown', (event) => {
        const index = tabs.indexOf(tab);
        let nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = tabs.length - 1;

        if (nextIndex !== null) {
          event.preventDefault();
          applySelection(tabs[nextIndex], { focus: true });
        }
      });
    }
  }

  for (const panel of [els.panelCourse, els.panelMeeting]) {
    panel.addEventListener('beforematch', () => {
      const ownerTab = tabByPanel.get(panel);
      if (ownerTab) {
        applySelection(ownerTab, { focus: false });
      }
    });
  }
}

setupTabs();
setupNewCourseDialog();
setupNoticeDialog();
setupSettingsDrawer();
wireEventListeners();

try {
  chrome.runtime.connect({ name: 'cpd-sidepanel' });
} catch {
  // ignore port connect errors in non-extension contexts
}

window.addEventListener('pagehide', () => {
  try {
    onDeviceTranslator?.destroy?.();
  } catch {
    // ignore cleanup errors on unload
  }
  onDeviceTranslator = null;
  onDeviceTranslatorPromise = null;
});

refreshState()
  .then(() => refreshWhisperHealth())
  .catch((err) => {
    console.error('Failed initializing Side Panel UI:', err);
  });
