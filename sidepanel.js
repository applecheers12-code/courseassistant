/**
 * Shared UI Controller for both sidepanel.html (desktop) and popup.html (Android Chromium fallback).
 * Strictly uses addEventListener (zero inline scripts or handlers).
 */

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

  bannerCaptionFallback: document.getElementById('banner-caption-fallback'),
  bannerCaptionReason: document.getElementById('banner-caption-reason'),
  switchTabAudioBtn: document.getElementById('switch-tab-audio-btn'),
  dismissCaptionBannerBtn: document.getElementById('dismiss-caption-banner-btn'),

  bannerTabInvocation: document.getElementById('banner-tab-invocation'),
  bannerTabInvocationTitle: document.getElementById('banner-tab-invocation-title'),
  bannerTabInvocationMsg: document.getElementById('banner-tab-invocation-msg'),
  dismissInvocationBannerBtn: document.getElementById('dismiss-invocation-banner-btn'),

  bannerRateLimit: document.getElementById('banner-rate-limit'),
  bannerRateLimitMsg: document.getElementById('banner-rate-limit-msg'),
  dismissRateLimitBannerBtn: document.getElementById('dismiss-ratelimit-banner-btn'),

  recordingStatusBox: document.getElementById('recording-status-box'),
  recordingTimerText: document.getElementById('recording-timer-text'),
  recordTranscriptBtn: document.getElementById('record-transcript-btn'),
  stopAudioBtn: document.getElementById('stop-audio-btn'),

  tablist: document.querySelector('.tablist'),
  tabCourse: document.getElementById('tab-course'),
  tabMeeting: document.getElementById('tab-meeting'),
  panelCourse: document.getElementById('panel-course'),
  panelMeeting: document.getElementById('panel-meeting'),

  meetingPlatformBadge: document.getElementById('meeting-platform-badge'),
  meetingTitleInput: document.getElementById('meeting-title-input'),
  meetingAudioStatusBox: document.getElementById('meeting-audio-status-box'),
  meetingAudioTimerText: document.getElementById('meeting-audio-timer-text'),
  meetingAudioFeedback: document.getElementById('meeting-audio-feedback'),
  meetingStartAudioBtn: document.getElementById('meeting-start-audio-btn'),
  meetingStopAudioBtn: document.getElementById('meeting-stop-audio-btn'),
  meetingCcStatusBox: document.getElementById('meeting-cc-status-box'),
  meetingCcTimerText: document.getElementById('meeting-cc-timer-text'),
  meetingCcFeedback: document.getElementById('meeting-cc-feedback'),
  meetingStartCcBtn: document.getElementById('meeting-start-cc-btn'),
  meetingStopCcBtn: document.getElementById('meeting-stop-cc-btn'),

  screenCaptureMode: document.getElementById('screen-capture-mode'),
  screenIncludeMicToggle: document.getElementById('screen-include-mic-toggle'),
  screenAiSummaryToggle: document.getElementById('screen-ai-summary-toggle'),
  screenRecStatusBox: document.getElementById('screen-rec-status-box'),
  screenRecTimerText: document.getElementById('screen-rec-timer-text'),
  meetingScreenFeedback: document.getElementById('meeting-screen-feedback'),
  meetingStartScreenBtn: document.getElementById('meeting-start-screen-btn'),
  meetingStopScreenBtn: document.getElementById('meeting-stop-screen-btn'),

  captureScreenBtn: document.getElementById('capture-screen-btn'),
  forceOcrPill: document.getElementById('force-ocr-pill'),

  autoFolderToggle: document.getElementById('auto-folder-toggle'),
  downloadPromptBanner: document.getElementById('download-prompt-banner'),
  downloadPromptText: document.getElementById('download-prompt-text'),
  downloadsList: document.getElementById('downloads-list'),
  materialsDropzone: document.getElementById('materials-dropzone'),
  materialsFileInput: document.getElementById('materials-file-input'),
  chooseMaterialFileBtn: document.getElementById('choose-material-file-btn'),

  manualNotebookCard: document.getElementById('manual-notebook-card'),
  manualNotebookUrlInput: document.getElementById('manual-notebook-url-input'),
  saveManualNotebookBtn: document.getElementById('save-manual-notebook-btn'),

  latestNotesDetails: document.getElementById('latest-notes-details'),
  notesPreviewCode: document.getElementById('notes-preview-code'),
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
  oauthEmailDisplay: document.getElementById('oauth-email-display'),
  statusDrive: document.getElementById('status-drive'),
  statusDocs: document.getElementById('status-docs'),
  statusNotebook: document.getElementById('status-notebook'),
  googleSigninBtn: document.getElementById('google-signin-btn'),
  googleSignoutBtn: document.getElementById('google-signout-btn')
};

let latestState = null;
let recordingTimerInterval = null;
let meetingCcTimerInterval = null;
let screenRecTimerInterval = null;
let didAutoSwitchTab = false;
let selectTabFn = null;

async function sendBg(type, payload = {}) {
  return chrome.runtime.sendMessage({ type, ...payload });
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

function setInlineFeedback(el, message, level = 'info') {
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.className = 'inline-feedback hidden';
    return;
  }
  el.textContent = message;
  el.className = `inline-feedback feedback-${level}`;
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
  if (!latestState?.recordingSession || latestState.recordingSession.state !== 'recording') {
    if (recordingTimerInterval) {
      clearInterval(recordingTimerInterval);
      recordingTimerInterval = null;
    }
    return;
  }
  const elapsedSec = getElapsedSeconds(latestState.recordingSession.startedAt);
  const elapsed = formatDuration(latestState.recordingSession.startedAt);
  if (latestState.recordingSession.mode === 'meeting') {
    const chunkHint = elapsedSec >= 840 ? ' (14m+ — Stop soon to chunk cleanly)' : '';
    els.meetingAudioTimerText.textContent = `Recording Meeting Audio (No Mic) — ${elapsed}${chunkHint}`;
  } else {
    els.recordingTimerText.textContent = `Recording Tab Audio (Unmuted) — ${elapsed}`;
  }
}

function updateMeetingCcTimerDisplay() {
  if (!latestState?.meetingCcSession || latestState.meetingCcSession.state !== 'watching') {
    if (meetingCcTimerInterval) {
      clearInterval(meetingCcTimerInterval);
      meetingCcTimerInterval = null;
    }
    return;
  }
  const elapsed = formatDuration(latestState.meetingCcSession.startedAt);
  const label = latestState.meetingCcSession.platform?.label || 'Meeting';
  els.meetingCcTimerText.textContent = `Watching ${label} Live CC ($0) — ${elapsed}`;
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
  const costTag = s.generateAiSummary ? 'AI Summary' : '$0';
  els.screenRecTimerText.textContent = `Recording ${modeTag} (${costTag}) — ${elapsed}`;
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
  els.routingBadge.textContent =
    state.routingStatus === 'auto'
      ? 'Auto-matched'
      : state.routingStatus === 'manual'
        ? 'Manual override'
        : 'Default';

  // Manual NotebookLM URL fallback card when course has no OAuth notebookId
  if (activeCourse?.docId) {
    els.openDocBtn.textContent = 'Open Study Doc';
    els.openDocBtn.title = `Open "${activeCourse.name} - Study Notes" in Google Docs`;
  } else {
    els.openDocBtn.textContent = 'Open Drive';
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

  // Banners
  const banners = state.banners || {};
  if (banners.captionFallback?.visible) {
    els.bannerCaptionReason.textContent =
      banners.captionFallback.reason || 'No caption tracks found on this video.';
    els.bannerCaptionFallback.classList.remove('hidden');
  } else {
    els.bannerCaptionFallback.classList.add('hidden');
  }

  if (banners.tabInvocationNeeded?.visible) {
    els.bannerTabInvocationTitle.textContent =
      banners.tabInvocationNeeded.title || 'One-Time Tab Activation Needed';
    els.bannerTabInvocationMsg.textContent = banners.tabInvocationNeeded.message || '';
    els.bannerTabInvocation.classList.remove('hidden');
  } else {
    els.bannerTabInvocation.classList.add('hidden');
  }

  if (banners.rateLimitFallback?.visible) {
    els.bannerRateLimitMsg.textContent =
      banners.rateLimitFallback.message ||
      'Gemini Free Tier limit reached — switched automatically to $0 Google Drive OCR + Direct Image Save.';
    els.bannerRateLimit.classList.remove('hidden');
  } else {
    els.bannerRateLimit.classList.add('hidden');
  }

  if (banners.downloadUploadPrompt?.visible) {
    els.downloadPromptText.textContent = banners.downloadUploadPrompt.message || '';
    els.downloadPromptBanner.classList.remove('hidden');
  } else {
    els.downloadPromptBanner.classList.add('hidden');
  }

  // Recording state (shared tabCapture lock for Lecture Audio vs Meeting Audio)
  const recState = state.recordingSession?.state || 'idle';
  const recMode = state.recordingSession?.mode || 'lecture';
  const isLectureRec = recState === 'recording' && recMode !== 'meeting';
  const isMeetingRec = recState === 'recording' && recMode === 'meeting';
  const isRecBusy = recState === 'starting' || recState === 'stopping' || recState === 'recording';

  els.recordingStatusBox.classList.toggle('hidden', !isLectureRec);
  els.stopAudioBtn.classList.toggle('hidden', !isLectureRec);
  els.recordTranscriptBtn.classList.toggle('hidden', isLectureRec);
  els.recordTranscriptBtn.disabled = isRecBusy;

  els.meetingAudioStatusBox.classList.toggle('hidden', !isMeetingRec);
  els.meetingStopAudioBtn.classList.toggle('hidden', !isMeetingRec);
  els.meetingStartAudioBtn.classList.toggle('hidden', isMeetingRec);
  els.meetingStartAudioBtn.disabled = isRecBusy;

  if (recState === 'recording') {
    updateRecordingTimerDisplay();
    if (!recordingTimerInterval) {
      recordingTimerInterval = setInterval(updateRecordingTimerDisplay, 1000);
    }
  } else if (recordingTimerInterval) {
    clearInterval(recordingTimerInterval);
    recordingTimerInterval = null;
  }

  // Meeting platform badge & Live CC ($0 DOM watcher) state
  const detectedPlatform = state.activeTab?.meetingPlatform || null;
  if (detectedPlatform) {
    els.meetingPlatformBadge.textContent = `${detectedPlatform.label} Detected`;
    els.meetingPlatformBadge.className = 'badge badge-success';
  } else {
    els.meetingPlatformBadge.textContent = 'Zoom / Meet / GoTo Ready';
    els.meetingPlatformBadge.className = 'badge badge-neutral';
  }

  if (document.activeElement !== els.meetingTitleInput && state.activeTab?.title) {
    els.meetingTitleInput.placeholder = state.activeTab.title;
  }

  const ccState = state.meetingCcSession?.state || 'idle';
  const isWatchingCc = ccState === 'watching';
  els.meetingCcStatusBox.classList.toggle('hidden', !isWatchingCc);
  els.meetingStopCcBtn.classList.toggle('hidden', !isWatchingCc);
  els.meetingStartCcBtn.classList.toggle('hidden', isWatchingCc);
  els.meetingStartCcBtn.disabled = ccState === 'stopping';

  if (isWatchingCc) {
    updateMeetingCcTimerDisplay();
    if (!meetingCcTimerInterval) {
      meetingCcTimerInterval = setInterval(updateMeetingCcTimerDisplay, 1000);
    }
  } else if (meetingCcTimerInterval) {
    clearInterval(meetingCcTimerInterval);
    meetingCcTimerInterval = null;
  }

  // Local Screen Recording (desktopCapture + OPFS offscreen) state
  const screenState = state.screenRecordingSession?.state || 'idle';
  const isScreenRec = screenState === 'recording';
  const isScreenBusy = screenState === 'picking' || screenState === 'stopping';
  els.screenRecStatusBox.classList.toggle('hidden', !isScreenRec);
  els.meetingStopScreenBtn.classList.toggle('hidden', !isScreenRec);
  els.meetingStartScreenBtn.classList.toggle('hidden', isScreenRec);
  els.meetingStartScreenBtn.disabled = isScreenBusy;
  els.screenCaptureMode.disabled = isScreenRec || isScreenBusy;
  els.screenIncludeMicToggle.disabled = isScreenRec || isScreenBusy;
  els.screenAiSummaryToggle.disabled = isScreenRec || isScreenBusy;

  if (isScreenRec) {
    updateScreenRecTimerDisplay();
    if (!screenRecTimerInterval) {
      screenRecTimerInterval = setInterval(updateScreenRecTimerDisplay, 1000);
    }
  } else if (screenRecTimerInterval) {
    clearInterval(screenRecTimerInterval);
    screenRecTimerInterval = null;
  }

  // If panel opens during an active meeting session (audio, Live CC, or screen recording), focus Record Meeting tab once
  if (!didAutoSwitchTab) {
    didAutoSwitchTab = true;
    if ((isMeetingRec || isWatchingCc || isScreenRec) && typeof selectTabFn === 'function') {
      selectTabFn(els.tabMeeting, { focus: false });
    }
  }

  // Settings & toggles
  els.autoFolderToggle.checked = Boolean(state.settings?.autoRouteDownloads);
  els.forceDriveOcrToggle.checked = Boolean(state.settings?.forceDriveOcrMode);
  els.forceOcrPill.classList.toggle('hidden', !state.settings?.forceDriveOcrMode);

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

  // Recent downloads
  const downloads = state.recentDownloads || [];
  els.downloadsList.replaceChildren();
  if (downloads.length === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.className = 'empty-hint';
    emptyLi.textContent = 'No routed downloads yet for this session.';
    els.downloadsList.appendChild(emptyLi);
  } else {
    for (const item of downloads.slice(0, 6)) {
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
        uploadBtn.textContent = item.syncedToDrive ? 'Synced ✓' : 'Upload to Drive & NotebookLM';
        uploadBtn.disabled = Boolean(item.syncedToDrive && item.syncedToNotebook);
        uploadBtn.addEventListener('click', async () => {
          uploadBtn.disabled = true;
          uploadBtn.textContent = 'Uploading...';
          const resp = await sendBg('SYNC_DOWNLOAD_MATERIAL', { downloadId: item.downloadId });
          if (resp?.state) renderState(resp.state);
        });
        actionsWrap.appendChild(uploadBtn);
      }

      li.append(meta, actionsWrap);
      els.downloadsList.appendChild(li);
    }
  }

  // Notes preview & log
  els.notesPreviewCode.textContent =
    state.activeNotesPreview || 'No notes captured for the active course yet.';

  const logEntries = state.activityLog || [];
  els.activityLogList.replaceChildren();
  if (logEntries.length === 0) {
    const emptyLog = document.createElement('li');
    emptyLog.className = 'empty-hint';
    emptyLog.textContent = 'Ready. Create or select a course to start.';
    els.activityLogList.appendChild(emptyLog);
  } else {
    for (const entry of logEntries.slice(0, 12)) {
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
      : 'Local / $0 OCR Mode';
  els.footerCourseSummary.textContent = activeCourse ? activeCourse.name : 'No active course';
}

async function refreshState() {
  const resp = await sendBg('GET_UI_STATE');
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

    const resp = await sendBg('CREATE_COURSE', {
      payload: { name, urlPattern, manualNotebookUrl }
    });
    if (resp?.state) renderState(resp.state);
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

  els.openDocBtn.addEventListener('click', async () => {
    await sendBg('OPEN_STUDY_DOC');
  });

  els.openNotebookBtn.addEventListener('click', async () => {
    await sendBg('OPEN_NOTEBOOK_LM');
  });

  els.copyNotesBtn.addEventListener('click', async () => {
    const notes = latestState?.activeNotesPreview || '';
    const prev = els.copyNotesBtn.textContent;
    if (!notes) {
      els.copyNotesBtn.textContent = 'No notes yet';
      setTimeout(() => {
        els.copyNotesBtn.textContent = prev;
      }, 1500);
      return;
    }
    await navigator.clipboard.writeText(notes);
    els.copyNotesBtn.textContent = 'Copied ✓';
    setTimeout(() => {
      els.copyNotesBtn.textContent = prev;
    }, 1500);
  });

  els.downloadNotesBtn.addEventListener('click', () => {
    const notes = latestState?.activeNotesPreview || '';
    const prev = els.downloadNotesBtn.textContent;
    if (!notes) {
      els.downloadNotesBtn.textContent = 'No notes yet';
      setTimeout(() => {
        els.downloadNotesBtn.textContent = prev;
      }, 1500);
      return;
    }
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

  els.recordTranscriptBtn.addEventListener('click', async () => {
    els.recordTranscriptBtn.disabled = true;
    const resp = await sendBg('SCRAPE_CAPTIONS');
    els.recordTranscriptBtn.disabled = false;
    if (resp?.ok) els.latestNotesDetails.open = true;
    if (resp?.state) renderState(resp.state);
  });

  els.switchTabAudioBtn.addEventListener('click', async () => {
    els.switchTabAudioBtn.disabled = true;
    const resp = await sendBg('START_TAB_AUDIO', {
      targetTabId: latestState?.banners?.captionFallback?.tabId || latestState?.activeTab?.id || null
    });
    els.switchTabAudioBtn.disabled = false;
    if (resp?.state) renderState(resp.state);
  });

  els.stopAudioBtn.addEventListener('click', async () => {
    els.stopAudioBtn.disabled = true;
    const resp = await sendBg('STOP_TAB_AUDIO');
    els.stopAudioBtn.disabled = false;
    if (resp?.ok) els.latestNotesDetails.open = true;
    if (resp?.state) renderState(resp.state);
  });

  els.captureScreenBtn.addEventListener('click', async () => {
    els.captureScreenBtn.disabled = true;
    const resp = await sendBg('CAPTURE_SCREEN');
    els.captureScreenBtn.disabled = false;
    if (resp?.ok) els.latestNotesDetails.open = true;
    if (resp?.state) renderState(resp.state);
  });

  els.autoFolderToggle.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      autoRouteDownloads: els.autoFolderToggle.checked
    });
    if (resp?.state) renderState(resp.state);
  });

  els.saveManualNotebookBtn.addEventListener('click', async () => {
    const activeId = latestState?.settings?.activeCourseId;
    if (!activeId) return;
    const resp = await sendBg('UPDATE_MANUAL_NOTEBOOK_URL', {
      courseId: activeId,
      notebookUrl: els.manualNotebookUrlInput.value.trim()
    });
    if (resp?.state) renderState(resp.state);
  });

  els.dismissCaptionBannerBtn.addEventListener('click', async () => {
    const resp = await sendBg('DISMISS_BANNER', { bannerKey: 'captionFallback' });
    if (resp?.state) renderState(resp.state);
  });

  els.dismissInvocationBannerBtn.addEventListener('click', async () => {
    const resp = await sendBg('DISMISS_BANNER', { bannerKey: 'tabInvocationNeeded' });
    if (resp?.state) renderState(resp.state);
  });

  els.dismissRateLimitBannerBtn.addEventListener('click', async () => {
    const resp = await sendBg('DISMISS_BANNER', { bannerKey: 'rateLimitFallback' });
    if (resp?.state) renderState(resp.state);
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
    }
  });

  els.materialsFileInput.addEventListener('change', async () => {
    if (els.materialsFileInput.files?.length) {
      await handleMaterialFileList(els.materialsFileInput.files);
      els.materialsFileInput.value = '';
    }
  });

  // Settings Drawer controls
  els.saveGeminiKeyBtn.addEventListener('click', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      geminiApiKey: els.geminiKeyInput.value.trim()
    });
    els.geminiKeyInput.value = '';
    if (resp?.state) renderState(resp.state);
  });

  els.clearGeminiKeyBtn.addEventListener('click', async () => {
    const resp = await sendBg('SAVE_SETTINGS', { geminiApiKey: '' });
    els.geminiKeyInput.value = '';
    if (resp?.state) renderState(resp.state);
  });

  els.forceDriveOcrToggle.addEventListener('change', async () => {
    const resp = await sendBg('SAVE_SETTINGS', {
      forceDriveOcrMode: els.forceDriveOcrToggle.checked
    });
    if (resp?.state) renderState(resp.state);
  });

  els.googleSigninBtn.addEventListener('click', async () => {
    els.googleSigninBtn.disabled = true;
    const resp = await sendBg('SIGN_IN_GOOGLE');
    els.googleSigninBtn.disabled = false;
    if (resp?.state) renderState(resp.state);
  });

  els.googleSignoutBtn.addEventListener('click', async () => {
    const resp = await sendBg('SIGN_OUT_GOOGLE');
    if (resp?.state) renderState(resp.state);
  });

  els.meetingStartAudioBtn.addEventListener('click', async () => {
    const prevLabel = els.meetingStartAudioBtn.textContent;
    els.meetingStartAudioBtn.disabled = true;
    els.meetingStartAudioBtn.textContent = 'Starting...';
    setInlineFeedback(els.meetingAudioFeedback, '');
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
          els.meetingAudioFeedback,
          resp?.error || 'Could not start meeting tab audio.',
          resp?.code === 'TAB_NOT_INVOKED' ? 'warning' : 'error'
        );
      }
    } catch (err) {
      setInlineFeedback(els.meetingAudioFeedback, formatBridgeError(err), 'error');
    } finally {
      els.meetingStartAudioBtn.textContent = prevLabel;
      if (latestState?.recordingSession?.state === 'idle' || !latestState) {
        els.meetingStartAudioBtn.disabled = false;
      }
    }
  });

  els.meetingStopAudioBtn.addEventListener('click', async () => {
    const prevLabel = els.meetingStopAudioBtn.textContent;
    els.meetingStopAudioBtn.disabled = true;
    els.meetingStopAudioBtn.textContent = 'Summarizing...';
    setInlineFeedback(els.meetingAudioFeedback, '');
    try {
      const resp = await sendBg('STOP_TAB_AUDIO');
      if (resp?.state) renderState(resp.state);
      if (resp?.ok) {
        els.latestNotesDetails.open = true;
        setInlineFeedback(els.meetingAudioFeedback, 'Meeting summary saved to Study Notes.', 'success');
      } else {
        setInlineFeedback(els.meetingAudioFeedback, resp?.error || 'Failed stopping meeting audio.', 'error');
      }
    } catch (err) {
      setInlineFeedback(els.meetingAudioFeedback, formatBridgeError(err), 'error');
    } finally {
      els.meetingStopAudioBtn.textContent = prevLabel;
      els.meetingStopAudioBtn.disabled = false;
    }
  });

  els.meetingStartCcBtn.addEventListener('click', async () => {
    const prevLabel = els.meetingStartCcBtn.textContent;
    els.meetingStartCcBtn.disabled = true;
    els.meetingStartCcBtn.textContent = 'Starting...';
    setInlineFeedback(els.meetingCcFeedback, '');
    try {
      const activeTab = await getPanelActiveTab();
      const resp = await sendBg('START_MEETING_CC', {
        targetTabId: activeTab?.id || null,
        meetingTitle: els.meetingTitleInput.value.trim()
      });
      if (resp?.state) renderState(resp.state);
      if (!resp?.ok) {
        setInlineFeedback(
          els.meetingCcFeedback,
          resp?.error || 'Could not start Live Captions watcher.',
          'warning'
        );
      }
    } catch (err) {
      setInlineFeedback(els.meetingCcFeedback, formatBridgeError(err), 'error');
    } finally {
      els.meetingStartCcBtn.textContent = prevLabel;
      if (latestState?.meetingCcSession?.state !== 'watching') {
        els.meetingStartCcBtn.disabled = false;
      }
    }
  });

  els.meetingStopCcBtn.addEventListener('click', async () => {
    const prevLabel = els.meetingStopCcBtn.textContent;
    els.meetingStopCcBtn.disabled = true;
    els.meetingStopCcBtn.textContent = 'Saving...';
    setInlineFeedback(els.meetingCcFeedback, '');
    try {
      const resp = await sendBg('STOP_MEETING_CC');
      if (resp?.state) renderState(resp.state);
      if (resp?.ok) {
        els.latestNotesDetails.open = true;
        setInlineFeedback(
          els.meetingCcFeedback,
          `Saved ${resp.entryCount} live caption line${resp.entryCount === 1 ? '' : 's'} ($0 cost).`,
          'success'
        );
      } else {
        setInlineFeedback(
          els.meetingCcFeedback,
          resp?.error || 'No live captions were captured.',
          resp?.noCaptionsFound ? 'warning' : 'error'
        );
      }
    } catch (err) {
      setInlineFeedback(els.meetingCcFeedback, formatBridgeError(err), 'error');
    } finally {
      els.meetingStopCcBtn.textContent = prevLabel;
      els.meetingStopCcBtn.disabled = false;
    }
  });

  els.meetingStartScreenBtn.addEventListener('click', async () => {
    const prevLabel = els.meetingStartScreenBtn.textContent;
    els.meetingStartScreenBtn.disabled = true;
    els.meetingStartScreenBtn.textContent = 'Opening picker...';
    setInlineFeedback(els.meetingScreenFeedback, '');
    try {
      let includeMic = Boolean(els.screenIncludeMicToggle.checked);

      // Pre-request microphone permission from this visible extension page so offscreen.html
      // (same chrome-extension:// origin) can capture mic audio even after Side Panel closes.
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
          els.meetingScreenFeedback,
          resp?.error || 'Could not start local screen recording.',
          'error'
        );
      }
    } catch (err) {
      setInlineFeedback(els.meetingScreenFeedback, formatBridgeError(err), 'error');
    } finally {
      els.meetingStartScreenBtn.textContent = prevLabel;
      if (latestState?.screenRecordingSession?.state !== 'recording') {
        els.meetingStartScreenBtn.disabled = false;
      }
    }
  });

  els.meetingStopScreenBtn.addEventListener('click', async () => {
    const prevLabel = els.meetingStopScreenBtn.textContent;
    els.meetingStopScreenBtn.disabled = true;
    els.meetingStopScreenBtn.textContent = 'Saving...';
    setInlineFeedback(els.meetingScreenFeedback, '');
    try {
      const resp = await sendBg('STOP_SCREEN_RECORDING');
      if (resp?.state) renderState(resp.state);
      if (resp?.ok) {
        els.latestNotesDetails.open = true;
        setInlineFeedback(
          els.meetingScreenFeedback,
          `Saved locally to Downloads/${resp.relativePath}`,
          'success'
        );
      } else {
        setInlineFeedback(els.meetingScreenFeedback, resp?.error || 'Failed saving recording.', 'error');
      }
    } catch (err) {
      setInlineFeedback(els.meetingScreenFeedback, formatBridgeError(err), 'error');
    } finally {
      els.meetingStopScreenBtn.textContent = prevLabel;
      els.meetingStopScreenBtn.disabled = false;
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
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
setupSettingsDrawer();
wireEventListeners();
refreshState().catch((err) => {
  console.error('Failed initializing Side Panel UI:', err);
});
