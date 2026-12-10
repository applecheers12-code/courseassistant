/**
 * Typed chrome.storage.sync, chrome.storage.local, and chrome.storage.session helpers.
 * - courses[] lives in chrome.storage.sync for automatic cross-device sync (Mac & Windows).
 * - geminiApiKey and caches live strictly in chrome.storage.local.
 * - tabCapture locks, manual tab overrides, and alert banners live in chrome.storage.session.
 */

const SYNC_KEYS = {
  COURSES: 'courses'
};

const LOCAL_KEYS = {
  SETTINGS: 'localSettings',
  OAUTH_PROFILE: 'oauthProfile',
  NOTES_CACHE: 'courseNotesCache',
  LECTURE_STATE: 'courseLectureState',
  RECENT_DOWNLOADS: 'recentDownloads',
  ACTIVITY_LOG: 'activityLog',
  LIVE_TRANSLATE_BUFFER: 'liveTranslateBuffer',
  TEST_MODE: 'testMode'
};

const SESSION_KEYS = {
  RECORDING: 'recordingSession',
  MEETING_CC: 'meetingCcSession',
  TIER1B_CAPTIONS: 'tier1bCaptionSession',
  SCREEN_RECORDING: 'screenRecordingSession',
  LIVE_TRANSLATE_SESSION: 'liveTranslateSession',
  TAB_OVERRIDES: 'tabOverrides',
  BANNERS: 'uiBanners',
  PENDING_FORCE_TRANSCRIPT: 'pendingForceTranscriptKey'
};

export const DEFAULT_LOCAL_SETTINGS = {
  geminiApiKey: '',
  forceDriveOcrMode: false,
  captureQueueMode: 'capture-only', // 'capture-only' | 'auto-process'
  captureAutoFallbackAfter24h: true,
  autoRouteDownloads: false,
  activeCourseId: null,
  liveTranslateOverlayEnabled: true,
  liveTranslateOverlayPrefs: {},
  localWhisperUrl: 'http://127.0.0.1:8765',
  meetingAudioTextSummary: false
};

export const DEFAULT_OAUTH_PROFILE = {
  connected: false,
  email: null,
  displayName: null,
  mode: 'local',
  apiStatus: {
    drive: 'unconfigured',
    docs: 'unconfigured',
    notebook: 'unconfigured'
  }
};

export const DEFAULT_RECORDING_SESSION = {
  state: 'idle', // 'idle' | 'starting' | 'recording' | 'stopping'
  mode: 'lecture', // 'lecture' | 'meeting'
  tabId: null,
  courseId: null,
  startedAt: null,
  meetingTitle: null,
  platform: null
};

export const DEFAULT_MEETING_CC_SESSION = {
  state: 'idle', // 'idle' | 'watching' | 'stopping'
  tabId: null,
  courseId: null,
  startedAt: null,
  meetingTitle: null,
  platform: null
};

export const DEFAULT_TIER1B_CAPTION_SESSION = {
  state: 'idle', // 'idle' | 'watching' | 'stopping'
  sessionId: null,
  tabId: null,
  courseId: null,
  startedAt: null,
  lectureKey: null,
  lectureTitle: null,
  pageUrl: null,
  pageTitle: null,
  selector: null,
  lineCount: 0,
  lines: []
};

export const DEFAULT_SCREEN_RECORDING_SESSION = {
  state: 'idle', // 'idle' | 'picking' | 'recording' | 'stopping'
  captureMode: 'video-audio', // 'video-audio' | 'audio-only'
  includeMic: false,
  generateAiSummary: false,
  courseId: null,
  startedAt: null,
  meetingTitle: null,
  platform: null,
  hasSystemAudio: false,
  hasMic: false,
  mimeType: null
};

export const DEFAULT_LIVE_TRANSLATE_SESSION = {
  state: 'idle', // 'idle' | 'running' | 'stopping'
  tabId: null,
  courseId: null,
  startedAt: null,
  meetingTitle: null,
  platform: null,
  engine: 'on-device', // 'on-device' | 'gemini-batch'
  exportMode: 'bilingual', // 'bilingual' | 'zh-only'
  audioFallbackEnabled: true,
  lastCaptionAt: null,
  ccStatus: null, // 'already-on' | 'auto-enabled' | 'unavailable' | null
  sourceMode: 'idle', // 'idle' | 'cc-probing' | 'cc-active' | 'audio-fallback' | 'audio-paused-conflict' | 'audio-needs-invocation' | 'cc-no-api-key'
  silentChunksSkipped: 0,
  audioChunksSent: 0,
  fallbackNotice: null,
  injectedAllFrames: false,
  overlayVisible: false,
  overlayTabId: null
};

export const DEFAULT_BANNERS = {
  captionFallback: null,
  rateLimitFallback: null,
  tabInvocationNeeded: null,
  downloadUploadPrompt: null
};

export const DEFAULT_TEST_MODE = {
  enabled: false,
  simulateGemini429: false,
  simulateGemini200: false,
  mockGoogleWorkspace: false,
  mockAuditLog: []
};

function sanitizeCourseRecord(course) {
  return {
    id: String(course.id || ''),
    name: String(course.name || 'Untitled Course').trim(),
    urlPattern: String(course.urlPattern || '').trim(),
    driveFolderId: course.driveFolderId || null,
    docId: course.docId || null,
    notebookId: course.notebookId || null,
    notebookUrl: course.notebookUrl || null,
    consolidatedSourceName: course.consolidatedSourceName || null,
    createdAt: course.createdAt || new Date().toISOString()
  };
}

/**
 * Retrieve all courses from chrome.storage.sync (auto-syncs across signed-in devices).
 */
export async function getCourses() {
  const data = await chrome.storage.sync.get({ [SYNC_KEYS.COURSES]: [] });
  return Array.isArray(data[SYNC_KEYS.COURSES]) ? data[SYNC_KEYS.COURSES] : [];
}

/**
 * Persist the full courses array to chrome.storage.sync.
 */
export async function saveCourses(courses) {
  const normalized = (courses || []).map(sanitizeCourseRecord);
  await chrome.storage.sync.set({ [SYNC_KEYS.COURSES]: normalized });
  return normalized;
}

/**
 * Insert or replace a course record in chrome.storage.sync.
 */
export async function upsertCourse(course) {
  const courses = await getCourses();
  const clean = sanitizeCourseRecord(course);
  const idx = courses.findIndex((item) => item.id === clean.id);
  if (idx >= 0) {
    courses[idx] = clean;
  } else {
    courses.push(clean);
  }
  await saveCourses(courses);
  return clean;
}

/**
 * Partially update a course record in chrome.storage.sync.
 */
export async function updateCourse(courseId, patch) {
  const courses = await getCourses();
  const idx = courses.findIndex((item) => item.id === courseId);
  if (idx < 0) return null;
  const updated = sanitizeCourseRecord({ ...courses[idx], ...patch, id: courseId });
  courses[idx] = updated;
  await saveCourses(courses);
  return updated;
}

/**
 * Delete a course record from chrome.storage.sync.
 */
export async function deleteCourse(courseId) {
  const courses = await getCourses();
  const filtered = courses.filter((item) => item.id !== courseId);
  await saveCourses(filtered);
  return filtered;
}

/**
 * Local settings (API key NEVER goes to chrome.storage.sync).
 */
export async function getLocalSettings() {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.SETTINGS]: DEFAULT_LOCAL_SETTINGS });
  const stored = data[LOCAL_KEYS.SETTINGS] || {};
  return {
    ...DEFAULT_LOCAL_SETTINGS,
    ...stored,
    liveTranslateOverlayPrefs:
      stored.liveTranslateOverlayPrefs && typeof stored.liveTranslateOverlayPrefs === 'object'
        ? stored.liveTranslateOverlayPrefs
        : {}
  };
}

export async function saveLocalSettings(patch) {
  const current = await getLocalSettings();
  const mergedPrefs =
    patch?.liveTranslateOverlayPrefs && typeof patch.liveTranslateOverlayPrefs === 'object'
      ? { ...current.liveTranslateOverlayPrefs, ...patch.liveTranslateOverlayPrefs }
      : current.liveTranslateOverlayPrefs;
  const next = {
    ...current,
    ...(patch || {}),
    liveTranslateOverlayPrefs: mergedPrefs
  };
  await chrome.storage.local.set({ [LOCAL_KEYS.SETTINGS]: next });
  return next;
}

export async function saveLiveTranslateOverlayPrefs(platformKey, patch) {
  const key = String(platformKey || 'generic').trim() || 'generic';
  const current = await getLocalSettings();
  const prevForPlatform =
    current.liveTranslateOverlayPrefs?.[key] && typeof current.liveTranslateOverlayPrefs[key] === 'object'
      ? current.liveTranslateOverlayPrefs[key]
      : {};
  const nextPrefs = {
    ...current.liveTranslateOverlayPrefs,
    [key]: { ...prevForPlatform, ...(patch || {}) }
  };
  return saveLocalSettings({ liveTranslateOverlayPrefs: nextPrefs });
}

/**
 * Google OAuth profile & API connectivity badges.
 */
export async function getOAuthProfile() {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.OAUTH_PROFILE]: DEFAULT_OAUTH_PROFILE });
  const stored = data[LOCAL_KEYS.OAUTH_PROFILE] || {};
  return {
    ...DEFAULT_OAUTH_PROFILE,
    ...stored,
    apiStatus: { ...DEFAULT_OAUTH_PROFILE.apiStatus, ...(stored.apiStatus || {}) }
  };
}

export async function saveOAuthProfile(patch) {
  const current = await getOAuthProfile();
  const next = {
    ...current,
    ...(patch || {}),
    apiStatus: { ...current.apiStatus, ...(patch?.apiStatus || {}) }
  };
  await chrome.storage.local.set({ [LOCAL_KEYS.OAUTH_PROFILE]: next });
  return next;
}

/**
 * Local consolidated Markdown mirror per course (used as backup & for consolidated NotebookLM sync).
 */
export async function getCourseMarkdownCache(courseId) {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.NOTES_CACHE]: {} });
  const map = data[LOCAL_KEYS.NOTES_CACHE] || {};
  return String(map[courseId] || '');
}

export async function appendCourseMarkdownCache(
  courseId,
  courseName,
  sectionHeading,
  markdownBody,
  { lectureTitle = null, isNewLecture = false } = {}
) {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.NOTES_CACHE]: {} });
  const map = { ...(data[LOCAL_KEYS.NOTES_CACHE] || {}) };
  const existing = map[courseId] || `# ${courseName} - Study Notes\n`;
  const lectureHeader = isNewLecture && lectureTitle ? `\n---\n\n# ${lectureTitle}\n` : '';
  const block = `${lectureHeader}\n## ${sectionHeading}\n_Captured: ${new Date().toISOString()}_\n\n${String(markdownBody || '').trim()}\n`;
  const updated = existing + block;
  map[courseId] = updated;
  await chrome.storage.local.set({ [LOCAL_KEYS.NOTES_CACHE]: map });
  return updated;
}

/**
 * Per-course lecture grouping & duplicate-transcript tracking.
 */
export async function getCourseLectureState(courseId) {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.LECTURE_STATE]: {} });
  const map = data[LOCAL_KEYS.LECTURE_STATE] || {};
  const entry = map[courseId] || {};
  return {
    lastLectureKey: entry.lastLectureKey || null,
    lastLectureTitle: entry.lastLectureTitle || null,
    capturedTranscriptKeys: Array.isArray(entry.capturedTranscriptKeys) ? entry.capturedTranscriptKeys : [],
    screenCaptureCounts: entry.screenCaptureCounts && typeof entry.screenCaptureCounts === 'object'
      ? entry.screenCaptureCounts
      : {},
    meetingSegmentCounts: entry.meetingSegmentCounts && typeof entry.meetingSegmentCounts === 'object'
      ? entry.meetingSegmentCounts
      : {}
  };
}

export async function updateCourseLectureState(courseId, patch) {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.LECTURE_STATE]: {} });
  const map = { ...(data[LOCAL_KEYS.LECTURE_STATE] || {}) };
  const current = await getCourseLectureState(courseId);
  const next = {
    ...current,
    ...(patch || {}),
    capturedTranscriptKeys: Array.isArray(patch?.capturedTranscriptKeys)
      ? patch.capturedTranscriptKeys
      : current.capturedTranscriptKeys,
    screenCaptureCounts: patch?.screenCaptureCounts
      ? { ...current.screenCaptureCounts, ...patch.screenCaptureCounts }
      : current.screenCaptureCounts,
    meetingSegmentCounts: patch?.meetingSegmentCounts
      ? { ...current.meetingSegmentCounts, ...patch.meetingSegmentCounts }
      : current.meetingSegmentCounts
  };
  map[courseId] = next;
  await chrome.storage.local.set({ [LOCAL_KEYS.LECTURE_STATE]: map });
  return next;
}

/**
 * Recent routed downloads (bounded to 20 entries).
 */
export async function getRecentDownloads() {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.RECENT_DOWNLOADS]: [] });
  return Array.isArray(data[LOCAL_KEYS.RECENT_DOWNLOADS]) ? data[LOCAL_KEYS.RECENT_DOWNLOADS] : [];
}

export async function addRecentDownload(entry) {
  const list = await getRecentDownloads();
  const filtered = list.filter((item) => item.downloadId !== entry.downloadId);
  const next = [entry, ...filtered].slice(0, 20);
  await chrome.storage.local.set({ [LOCAL_KEYS.RECENT_DOWNLOADS]: next });
  return next;
}

export async function updateRecentDownload(downloadId, patch) {
  const list = await getRecentDownloads();
  const next = list.map((item) =>
    item.downloadId === downloadId ? { ...item, ...patch } : item
  );
  await chrome.storage.local.set({ [LOCAL_KEYS.RECENT_DOWNLOADS]: next });
  return next;
}

/**
 * Bounded 50-item activity log for the Side Panel status view.
 */
export async function getActivityLog() {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.ACTIVITY_LOG]: [] });
  return Array.isArray(data[LOCAL_KEYS.ACTIVITY_LOG]) ? data[LOCAL_KEYS.ACTIVITY_LOG] : [];
}

export async function appendActivityLog(level, message, courseName = '') {
  const list = await getActivityLog();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    level: level || 'info',
    courseName: courseName || '',
    message: String(message || '')
  };
  const next = [entry, ...list].slice(0, 200);
  await chrome.storage.local.set({ [LOCAL_KEYS.ACTIVITY_LOG]: next });
  return next;
}

/**
 * Test mode controls & mock Workspace audit log (for Gate 2 E2E automation).
 */
export async function getTestMode() {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.TEST_MODE]: DEFAULT_TEST_MODE });
  return { ...DEFAULT_TEST_MODE, ...(data[LOCAL_KEYS.TEST_MODE] || {}) };
}

export async function setTestMode(patch) {
  const current = await getTestMode();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.local.set({ [LOCAL_KEYS.TEST_MODE]: next });
  return next;
}

export async function recordMockAudit(event) {
  const current = await getTestMode();
  const entry = { timestamp: new Date().toISOString(), ...event };
  const log = [...(current.mockAuditLog || []), entry].slice(-100);
  await chrome.storage.local.set({
    [LOCAL_KEYS.TEST_MODE]: { ...current, mockAuditLog: log }
  });
  return entry;
}

/**
 * Session-scoped recording lock for tabCapture + offscreen lifecycle.
 */
export async function getRecordingSession() {
  const data = await chrome.storage.session.get({ [SESSION_KEYS.RECORDING]: DEFAULT_RECORDING_SESSION });
  return { ...DEFAULT_RECORDING_SESSION, ...(data[SESSION_KEYS.RECORDING] || {}) };
}

export async function setRecordingSession(patch) {
  const current = await getRecordingSession();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.session.set({ [SESSION_KEYS.RECORDING]: next });
  return next;
}

/**
 * Session-scoped state for $0 live meeting DOM caption watching (Zoom/Meet/GoTo).
 */
export async function getMeetingCcSession() {
  const data = await chrome.storage.session.get({ [SESSION_KEYS.MEETING_CC]: DEFAULT_MEETING_CC_SESSION });
  return { ...DEFAULT_MEETING_CC_SESSION, ...(data[SESSION_KEYS.MEETING_CC] || {}) };
}

export async function setMeetingCcSession(patch) {
  const current = await getMeetingCcSession();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.session.set({ [SESSION_KEYS.MEETING_CC]: next });
  return next;
}

/**
 * Session-scoped state for Tier 1B Live DOM Caption Observer (Zoom/Meet/Teams/aria-live).
 */
export async function getTier1bCaptionSession() {
  const data = await chrome.storage.session.get({
    [SESSION_KEYS.TIER1B_CAPTIONS]: DEFAULT_TIER1B_CAPTION_SESSION
  });
  return { ...DEFAULT_TIER1B_CAPTION_SESSION, ...(data[SESSION_KEYS.TIER1B_CAPTIONS] || {}) };
}

export async function setTier1bCaptionSession(patch) {
  const current = await getTier1bCaptionSession();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.session.set({ [SESSION_KEYS.TIER1B_CAPTIONS]: next });
  return next;
}

export async function resetTier1bCaptionSession() {
  await chrome.storage.session.set({
    [SESSION_KEYS.TIER1B_CAPTIONS]: { ...DEFAULT_TIER1B_CAPTION_SESSION }
  });
  return { ...DEFAULT_TIER1B_CAPTION_SESSION };
}

/**
 * Session-scoped state for local OPFS Screen Video / Audio recording via desktopCapture + offscreen.
 */
export async function getScreenRecordingSession() {
  const data = await chrome.storage.session.get({
    [SESSION_KEYS.SCREEN_RECORDING]: DEFAULT_SCREEN_RECORDING_SESSION
  });
  return { ...DEFAULT_SCREEN_RECORDING_SESSION, ...(data[SESSION_KEYS.SCREEN_RECORDING] || {}) };
}

export async function setScreenRecordingSession(patch) {
  const current = await getScreenRecordingSession();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.session.set({ [SESSION_KEYS.SCREEN_RECORDING]: next });
  return next;
}

/**
 * Crash-safe persistent buffer for Live Translate (survives SW restart & Side Panel close).
 */
export async function getLiveTranslateBuffer() {
  const data = await chrome.storage.local.get({ [LOCAL_KEYS.LIVE_TRANSLATE_BUFFER]: [] });
  return Array.isArray(data[LOCAL_KEYS.LIVE_TRANSLATE_BUFFER])
    ? data[LOCAL_KEYS.LIVE_TRANSLATE_BUFFER]
    : [];
}

export async function appendLiveTranslateEntry(entry) {
  const list = await getLiveTranslateBuffer();
  const cleanEn = String(entry?.en || '').trim();
  if (!cleanEn) return list;

  // Dedupe exact consecutive ID or identical speaker+text
  const existingIdx = entry?.id ? list.findIndex((item) => item.id === entry.id) : -1;
  if (existingIdx !== -1) {
    return list;
  }
  const last = list[list.length - 1];
  if (last && last.en === cleanEn && (last.speaker || '') === (entry?.speaker || '')) {
    return list;
  }

  const nextEntry = {
    id: entry?.id || `lt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: entry?.timestamp || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    speaker: String(entry?.speaker || '').trim(),
    en: cleanEn,
    zhHant: String(entry?.zhHant || '').trim()
  };

  const next = [...list, nextEntry].slice(-2000);
  await chrome.storage.local.set({ [LOCAL_KEYS.LIVE_TRANSLATE_BUFFER]: next });
  return next;
}

export async function updateLiveTranslateEntries(zhMap) {
  if (!zhMap || typeof zhMap !== 'object') return getLiveTranslateBuffer();
  const list = await getLiveTranslateBuffer();
  let changed = false;
  const next = list.map((item) => {
    const val = zhMap[item.id];
    if (typeof val === 'string' && val.trim() && val.trim() !== item.zhHant) {
      changed = true;
      return { ...item, zhHant: val.trim() };
    }
    return item;
  });
  if (changed) {
    await chrome.storage.local.set({ [LOCAL_KEYS.LIVE_TRANSLATE_BUFFER]: next });
  }
  return next;
}

export async function clearLiveTranslateBuffer() {
  await chrome.storage.local.set({ [LOCAL_KEYS.LIVE_TRANSLATE_BUFFER]: [] });
  return [];
}

export async function getLiveTranslateSession() {
  const data = await chrome.storage.session.get({
    [SESSION_KEYS.LIVE_TRANSLATE_SESSION]: DEFAULT_LIVE_TRANSLATE_SESSION
  });
  return { ...DEFAULT_LIVE_TRANSLATE_SESSION, ...(data[SESSION_KEYS.LIVE_TRANSLATE_SESSION] || {}) };
}

export async function setLiveTranslateSession(patch) {
  const current = await getLiveTranslateSession();
  const next = { ...current, ...(patch || {}) };
  await chrome.storage.session.set({ [SESSION_KEYS.LIVE_TRANSLATE_SESSION]: next });
  return next;
}

/**
 * Per-tab manual course override map.
 */
export async function getTabOverrides() {
  const data = await chrome.storage.session.get({ [SESSION_KEYS.TAB_OVERRIDES]: {} });
  return data[SESSION_KEYS.TAB_OVERRIDES] || {};
}

export async function setTabOverride(tabId, scopeKey, courseId) {
  const map = await getTabOverrides();
  map[String(tabId)] = { scopeKey, courseId };
  await chrome.storage.session.set({ [SESSION_KEYS.TAB_OVERRIDES]: map });
  return map;
}

export async function clearTabOverride(tabId) {
  const map = await getTabOverrides();
  delete map[String(tabId)];
  await chrome.storage.session.set({ [SESSION_KEYS.TAB_OVERRIDES]: map });
  return map;
}

/**
 * Session-scoped alert banners (caption fallback, 429 fallback, tab invocation prompt, upload prompt).
 */
export async function getBanners() {
  const data = await chrome.storage.session.get({ [SESSION_KEYS.BANNERS]: DEFAULT_BANNERS });
  return { ...DEFAULT_BANNERS, ...(data[SESSION_KEYS.BANNERS] || {}) };
}

export async function setBanner(key, value) {
  const current = await getBanners();
  const next = { ...current, [key]: value };
  await chrome.storage.session.set({ [SESSION_KEYS.BANNERS]: next });
  return next;
}

/**
 * Ephemeral confirmation state for duplicate-transcript override.
 */
export async function getPendingForceTranscriptKey() {
  const data = await chrome.storage.session.get({ [SESSION_KEYS.PENDING_FORCE_TRANSCRIPT]: null });
  return data[SESSION_KEYS.PENDING_FORCE_TRANSCRIPT] || null;
}

export async function setPendingForceTranscriptKey(value) {
  await chrome.storage.session.set({ [SESSION_KEYS.PENDING_FORCE_TRANSCRIPT]: value || null });
  return value || null;
}
