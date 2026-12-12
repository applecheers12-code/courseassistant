/**
 * MV3 Background Service Worker for Course Companion for NotebookLM.
 * Stateless by design: persists course registry in chrome.storage.sync,
 * API keys/caches in chrome.storage.local, and locks/banners in chrome.storage.session.
 */

import {
  isOAuthClientConfigured,
  refreshConnectionStatus,
  signInWithGoogle,
  signOutGoogle
} from './lib/auth.js';
import {
  extractSubtitlePlaylistUrlsFromM3u8,
  extractVttSegmentUrlsFromM3u8,
  extractYouTubeTranscriptInMainWorld,
  formatCuesIntoMinuteParagraphs,
  isStoryboardOrThumbnailUrl,
  parseVttOrSrtText,
  scrapeCaptionsFromPage
} from './lib/caption-scraper.js';
import {
  appendNotesToCourseDoc,
  ensureCourseDriveWorkspace,
  exportCourseDocPlainText,
  runDriveBuiltInOcr,
  runDriveBuiltInOcrForFileId,
  uploadFileToCourseFolder
} from './lib/drive-docs-api.js';
import {
  analyzeRecordedAudio,
  analyzeScreenCapture,
  GeminiFallbackError,
  summarizeMeetingTranscriptText,
  transcribeAndTranslateAudioChunk,
  translateMeetingBatch
} from './lib/gemini-api.js';
import {
  completeMeetingAudioAndPurgeBlob,
  deleteMeetingAudio,
  enqueueMeetingAudio,
  getMeetingAudioById,
  listMeetingAudioMetadata,
  updateMeetingAudio
} from './lib/audio-queue.js';
import {
  createSequentialTranslationQueue,
  formatTranslatedTxt
} from './lib/translator.js';
import {
  clearAllCaptures,
  completeCaptureAndPurgeBlob,
  computeBackoffDelayMs,
  deleteCapture,
  enqueueCapture,
  getCaptureById,
  listCaptureMetadata,
  recoverStuckProcessingCaptures,
  updateCapture
} from './lib/capture-queue.js';
import {
  mountLiveTranslateOverlay,
  resolveOverlayPlatform
} from './lib/live-translate-overlay.js';
import {
  detectMeetingPlatform,
  startMeetingCaptionWatcher,
  stopAndCollectMeetingCaptions
} from './lib/meeting-caption-watcher.js';
import {
  createNotebook,
  syncConsolidatedMarkdownSource,
  uploadBinarySourceToNotebook
} from './lib/notebook-api.js';
import {
  addRecentDownload,
  appendActivityLog,
  appendCourseMarkdownCache,
  appendLiveTranslateEntry,
  clearLiveTranslateBuffer,
  clearTabOverride,
  deleteCourse,
  getActivityLog,
  getBanners,
  getCourseLectureState,
  getCourseMarkdownCache,
  getCourses,
  getLiveTranslateBuffer,
  getLiveTranslateSession,
  getLocalSettings,
  getMeetingCcSession,
  getOAuthProfile,
  getPendingForceTranscriptKey,
  getRecentDownloads,
  getRecordingSession,
  getScreenRecordingSession,
  getTabOverrides,
  getTestMode,
  getTier1bCaptionSession,
  resetTier1bCaptionSession,
  saveLiveTranslateOverlayPrefs,
  saveLocalSettings,
  setBanner,
  setLiveTranslateSession,
  setMeetingCcSession,
  setPendingForceTranscriptKey,
  setRecordingSession,
  setScreenRecordingSession,
  setTabOverride,
  setTestMode,
  setTier1bCaptionSession,
  updateCourse,
  updateCourseLectureState,
  updateLiveTranslateEntries,
  updateRecentDownload,
  upsertCourse
} from './lib/storage.js';
import {
  deriveDefaultUrlPattern,
  getTabScopeKey,
  isRoutableTabUrl,
  matchCourseForUrl,
  sanitizeDownloadBasename,
  sanitizeFolderName
} from './lib/url-matcher.js';

const OFFSCREEN_PATH = 'offscreen.html';
const RATE_LIMIT_BANNER_TEXT =
  'Gemini Free Tier limit reached — switched automatically to Google Drive OCR + Direct Image Save.';

function getFallbackBannerMessage(reasonCode) {
  const code = String(reasonCode || '');
  if (/^HTTP_5\d\d$/.test(code)) {
    const status = code.replace('HTTP_', '');
    return `Gemini temporarily overloaded (${status}) — switched automatically to Google Drive OCR + Direct Image Save.`;
  }
  if (code === 'TIMEOUT') {
    return 'Gemini timed out after 90s — switched automatically to fallback and preserved your recording/image.';
  }
  if (code === 'NO_API_KEY') {
    return 'No Gemini API key configured — using Google Drive OCR / Direct Save.';
  }
  if (code === 'FORCE_DRIVE_OCR') {
    return 'Force Drive OCR Mode is active — skipped Gemini API call.';
  }
  return RATE_LIMIT_BANNER_TEXT;
}

let offscreenCreatingPromise = null;

function notifyUiStateChanged() {
  chrome.runtime.sendMessage({ type: 'UI_STATE_UPDATED' }).catch(() => {
    // UI panel may be closed; ignore cleanly
  });
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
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

async function configureEntryPoint() {
  try {
    if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    } else if (chrome.action && typeof chrome.action.setPopup === 'function') {
      await chrome.action.setPopup({ popup: 'popup.html' });
    }
  } catch (err) {
    console.warn('Entry point setup notice:', err?.message || err);
  }
}

async function getCurrentActiveTab() {
  const normalFocused = await chrome.tabs
    .query({ active: true, lastFocusedWindow: true, windowType: 'normal' })
    .catch(() => []);
  if (normalFocused[0]) return normalFocused[0];

  const allNormalActive = await chrome.tabs
    .query({ active: true, windowType: 'normal' })
    .catch(() => []);
  const httpTab = allNormalActive.find((t) => /^https?:/i.test(t.url || ''));
  if (httpTab) return httpTab;
  if (allNormalActive[0]) return allNormalActive[0];

  const [lastFocused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  if (lastFocused) return lastFocused;
  const [fallbackTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  return fallbackTab || null;
}

async function resolveActiveCourse() {
  const courses = await getCourses();
  const settings = await getLocalSettings();
  if (settings.activeCourseId) {
    const found = courses.find((c) => c.id === settings.activeCourseId);
    if (found) return found;
  }
  return courses[0] || null;
}

/**
 * Automatically route activeCourseId based on tab URL unless user set a manual override for that tab host.
 */
async function syncCourseForTab(tab) {
  if (!tab?.id || !isRoutableTabUrl(tab.url)) {
    return { autoMatched: false, courseId: (await getLocalSettings()).activeCourseId };
  }

  const courses = await getCourses();
  if (courses.length === 0) return { autoMatched: false, courseId: null };

  const scopeKey = getTabScopeKey(tab.url);
  const overrides = await getTabOverrides();
  const override = overrides[String(tab.id)];

  if (override) {
    if (override.scopeKey === scopeKey && courses.some((c) => c.id === override.courseId)) {
      await saveLocalSettings({ activeCourseId: override.courseId });
      notifyUiStateChanged();
      return { autoMatched: false, manualOverride: true, courseId: override.courseId };
    }
    await clearTabOverride(tab.id);
  }

  const matched = matchCourseForUrl(tab.url, courses);
  if (matched) {
    const settings = await getLocalSettings();
    if (settings.activeCourseId !== matched.id) {
      await saveLocalSettings({ activeCourseId: matched.id });
      await appendActivityLog('info', `Auto-routed to "${matched.name}" from URL.`, matched.name);
    }
    notifyUiStateChanged();
    return { autoMatched: true, manualOverride: false, courseId: matched.id };
  }

  return { autoMatched: false, manualOverride: false, courseId: (await getLocalSettings()).activeCourseId };
}

/**
 * Determine whether Google Workspace API calls can run right now (OAuth signed in or mock test mode).
 */
async function canCallGoogleWorkspace() {
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) return true;
  if (!isOAuthClientConfigured()) return false;
  const profile = await getOAuthProfile();
  return Boolean(profile.connected);
}

/**
 * Normalize a stable per-lecture key & readable Heading 1 title for grouping transcripts and slides.
 */
function deriveLectureContext(tabUrl, pageTitle, courseName) {
  let lectureKey = '';
  if (tabUrl) {
    try {
      const parsed = new URL(tabUrl);
      const keepParams = new URLSearchParams();
      for (const paramName of ['v', 'lesson', 'lecture', 'module', 'item', 'id']) {
        const val = parsed.searchParams.get(paramName);
        if (val) keepParams.set(paramName, val);
      }
      const query = keepParams.toString();
      lectureKey = `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}`;
    } catch {
      lectureKey = String(tabUrl);
    }
  }

  let cleanTitle = String(pageTitle || '')
    .replace(/\s*[-|•]\s*(DeepLearning\.AI|YouTube|Coursera|Udemy|edX)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (courseName && cleanTitle.toLowerCase().startsWith(courseName.toLowerCase())) {
    const stripped = cleanTitle.slice(courseName.length).replace(/^[\s\-:|•]+/, '').trim();
    if (stripped.length >= 3) {
      cleanTitle = stripped;
    }
  }

  const lectureTitle = cleanTitle || 'Lecture Notes';
  if (!lectureKey) lectureKey = lectureTitle;
  return { lectureKey, lectureTitle };
}

/**
 * Normalize a stable meeting Heading 1 key & title for Zoom Web, Google Meet, or GoToMeeting.
 */
function deriveMeetingContext(tabUrl, pageTitle, customTitle, platform) {
  const platformLabel = platform?.label || detectMeetingPlatform(tabUrl)?.label || 'Web Meeting';
  let resolvedTitle = String(customTitle || '').replace(/\s+/g, ' ').trim();
  if (!resolvedTitle) {
    resolvedTitle = String(pageTitle || '')
      .replace(/^(Meet|Zoom|GoToMeeting)\s*[-–|:]\s*/i, '')
      .replace(/\s*[-–|•]\s*(Google Meet|Zoom|GoToMeeting)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!resolvedTitle) {
    const today = new Date().toISOString().slice(0, 10);
    resolvedTitle = `${platformLabel} (${today})`;
  }

  let urlKey = '';
  if (tabUrl) {
    try {
      const parsed = new URL(tabUrl);
      urlKey = `${parsed.origin}${parsed.pathname}`;
    } catch {
      urlKey = String(tabUrl);
    }
  }
  const meetingKey = `meeting:${platform?.id || 'web'}:${urlKey || resolvedTitle.toLowerCase()}`;
  return {
    meetingKey,
    meetingTitle: resolvedTitle,
    lectureTitle: `Meeting: ${resolvedTitle}`,
    platformLabel
  };
}

/**
 * Append Markdown to local course cache, append to course Google Doc with native Headings,
 * and replace the SINGLE consolidated Markdown source in NotebookLM.
 */
async function appendAndSyncCourseMarkdown(
  course,
  sectionTitle,
  markdownBody,
  { lectureKey = null, lectureTitle = null, pageUrl = '' } = {}
) {
  const lectureState = await getCourseLectureState(course.id);
  const isNewLecture = Boolean(
    lectureTitle && (!lectureKey || lectureState.lastLectureKey !== lectureKey)
  );

  const localMarkdown = await appendCourseMarkdownCache(
    course.id,
    course.name,
    sectionTitle,
    markdownBody,
    { lectureTitle, isNewLecture }
  );

  if (lectureKey || lectureTitle) {
    await updateCourseLectureState(course.id, {
      lastLectureKey: lectureKey || lectureState.lastLectureKey,
      lastLectureTitle: lectureTitle || lectureState.lastLectureTitle
    });
  }

  const cloudReady = await canCallGoogleWorkspace();
  let docSynced = false;
  let notebookSynced = false;

  if (cloudReady && course.docId) {
    await appendNotesToCourseDoc(course.docId, sectionTitle, markdownBody, {
      lectureTitle,
      isNewLecture,
      pageUrl
    });
    docSynced = true;
  }

  if (cloudReady && course.notebookId) {
    let consolidatedText = localMarkdown;
    if (course.docId) {
      try {
        const exported = await exportCourseDocPlainText(course.docId);
        if (exported && exported.trim().length > 0) {
          consolidatedText = exported;
        }
      } catch {
        // Fallback to localMarkdown if Doc export transiently fails
      }
    }
    const syncResult = await syncConsolidatedMarkdownSource(course, consolidatedText);
    notebookSynced = Boolean(syncResult?.ok);
  }

  return { docSynced, notebookSynced, localMarkdown, isNewLecture };
}

async function handleCreateCourse({ name, urlPattern, manualNotebookUrl }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    return { ok: false, error: 'Course name is required.' };
  }

  const courseId = `course-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let driveFolderId = null;
  let docId = null;
  let notebookId = null;
  let notebookUrl = String(manualNotebookUrl || '').trim() || null;
  const warnings = [];

  const cloudReady = await canCallGoogleWorkspace();
  if (cloudReady) {
    try {
      const workspace = await ensureCourseDriveWorkspace(cleanName);
      driveFolderId = workspace.driveFolderId;
      docId = workspace.docId;
    } catch (err) {
      warnings.push(`Drive/Docs setup skipped: ${err?.message || err}`);
    }

    try {
      const nb = await createNotebook(cleanName);
      notebookId = nb.notebookId;
      notebookUrl = nb.notebookUrl || notebookUrl;
    } catch (err) {
      warnings.push(`NotebookLM API creation failed (manual URL still works): ${err?.message || err}`);
    }
  }

  const course = await upsertCourse({
    id: courseId,
    name: cleanName,
    urlPattern: String(urlPattern || '').trim(),
    driveFolderId,
    docId,
    notebookId,
    notebookUrl,
    consolidatedSourceName: null,
    createdAt: new Date().toISOString()
  });

  await saveLocalSettings({ activeCourseId: course.id });

  const activeTab = await getCurrentActiveTab();
  if (activeTab?.id && isRoutableTabUrl(activeTab.url)) {
    const matched = matchCourseForUrl(activeTab.url, [course]);
    if (!matched) {
      await setTabOverride(activeTab.id, getTabScopeKey(activeTab.url), course.id);
    }
  }

  const modeMsg = cloudReady
    ? `Created course "${cleanName}" with Drive folder, Study Notes Doc, and NotebookLM project.`
    : `Created local course "${cleanName}" (Local Mode — add manual NotebookLM URL or sign in via Settings).`;
  await appendActivityLog(warnings.length ? 'warning' : 'success', modeMsg, cleanName);
  notifyUiStateChanged();

  return { ok: true, course, warnings };
}

/**
 * Ensure the single MV3 offscreen document is open without race conditions.
 */
let activeScreenDownloadId = null;
let activeScreenDownloadTimer = null;
const pendingExtensionDownloadPaths = new Map();
const pendingExtensionDownloadQueue = [];

async function downloadToCourseSubfolder({ url, relativePath, conflictAction = 'uniquify' }) {
  const plan = { relativePath, conflictAction };
  pendingExtensionDownloadPaths.set(url, plan);
  const entry = { url, relativePath, conflictAction, createdAt: Date.now() };
  pendingExtensionDownloadQueue.push(entry);
  try {
    return await chrome.downloads.download({
      url,
      filename: relativePath,
      conflictAction
    });
  } catch (err) {
    pendingExtensionDownloadPaths.delete(url);
    const idx = pendingExtensionDownloadQueue.indexOf(entry);
    if (idx !== -1) pendingExtensionDownloadQueue.splice(idx, 1);
    throw err;
  }
}

function consumePlannedExtensionDownloadPath(downloadItem) {
  const byUrl =
    pendingExtensionDownloadPaths.get(downloadItem.url) ||
    pendingExtensionDownloadPaths.get(downloadItem.finalUrl);
  if (byUrl) {
    pendingExtensionDownloadPaths.delete(downloadItem.url);
    pendingExtensionDownloadPaths.delete(downloadItem.finalUrl);
    const idx = pendingExtensionDownloadQueue.findIndex(
      (e) => e.url === downloadItem.url || e.url === downloadItem.finalUrl
    );
    if (idx !== -1) pendingExtensionDownloadQueue.splice(idx, 1);
    return byUrl;
  }

  // Fallback for large data: URLs that Chrome may truncate in downloadItem.url
  const now = Date.now();
  while (pendingExtensionDownloadQueue.length > 0 && now - pendingExtensionDownloadQueue[0].createdAt > 15000) {
    const expired = pendingExtensionDownloadQueue.shift();
    pendingExtensionDownloadPaths.delete(expired.url);
  }
  if (pendingExtensionDownloadQueue.length > 0) {
    const next = pendingExtensionDownloadQueue.shift();
    pendingExtensionDownloadPaths.delete(next.url);
    return { relativePath: next.relativePath, conflictAction: next.conflictAction || 'uniquify' };
  }
  return null;
}

let lastEvalFlushedErrorId = null;
let lastEvalFlushedCount = 0;

async function exportEvalLogsToDisk(entries, { includeVisible = false } = {}) {
  const list = Array.isArray(entries) ? entries : await getActivityLog();
  const targetEntries = includeVisible ? list : list.slice(5);
  if (targetEntries.length === 0) {
    return { ok: false, empty: true, error: 'No archived logs to export yet.' };
  }

  const lines = targetEntries.map((entry) => {
    const ts = entry.timestamp || new Date().toISOString();
    const lvl = String(entry.level || 'info').toUpperCase();
    const course = entry.courseName ? ` [${entry.courseName}]` : '';
    return `[${ts}] [${lvl}]${course} ${entry.message || ''}`;
  });
  const textContent = `${lines.join('\n')}\n`;
  const utf8Bytes = new TextEncoder().encode(textContent);
  const base64Log = arrayBufferToBase64(utf8Bytes.buffer);
  const dataUrl = `data:text/plain;charset=utf-8;base64,${base64Log}`;
  const today = new Date().toISOString().slice(0, 10);
  const relativePath = `EVAL/activity-log-${today}.log`;

  const downloadId = await downloadToCourseSubfolder({
    url: dataUrl,
    relativePath,
    conflictAction: 'overwrite'
  });

  return { ok: true, downloadId, relativePath, count: targetEntries.length };
}

async function ensureOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  if (existingContexts.length > 0) return;

  if (offscreenCreatingPromise) {
    await offscreenCreatingPromise;
    return;
  }

  offscreenCreatingPromise = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['USER_MEDIA', 'DISPLAY_MEDIA'],
    justification:
      'Capture internal tab audio or local desktop screen recordings via MediaRecorder while keeping playback unmuted and surviving Side Panel close.'
  });

  try {
    await offscreenCreatingPromise;
  } finally {
    offscreenCreatingPromise = null;
  }
}

async function closeOffscreenIfOpen({ force = false } = {}) {
  if (!force) {
    const [recSession, screenSession, ltSession] = await Promise.all([
      getRecordingSession(),
      getScreenRecordingSession(),
      getLiveTranslateSession()
    ]);
    if (
      recSession.state === 'starting' ||
      recSession.state === 'recording' ||
      recSession.state === 'stopping' ||
      screenSession.state === 'picking' ||
      screenSession.state === 'recording' ||
      screenSession.state === 'stopping' ||
      activeScreenDownloadId !== null ||
      liveTranslateAudioStreamActive ||
      (offscreenTranslatorActive &&
        ltSession.state === 'running' &&
        ltSession.overlayVisible &&
        activeSidePanelPorts.size === 0) ||
      (ltSession.state === 'running' && ltSession.sourceMode === 'audio-fallback')
    ) {
      return;
    }
  }

  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  if (existing.length > 0) {
    await chrome.offscreen.closeDocument();
  }
}

async function refreshExtensionBadge() {
  const [recSession, screenSession, ccSession, translateSession, tier1bSession] = await Promise.all([
    getRecordingSession(),
    getScreenRecordingSession(),
    getMeetingCcSession(),
    getLiveTranslateSession(),
    getTier1bCaptionSession()
  ]);

  if (recSession.state === 'recording' || screenSession.state === 'recording') {
    await chrome.action.setBadgeText({ text: 'REC' }).catch(() => {});
    await chrome.action.setBadgeBackgroundColor({ color: '#DC2626' }).catch(() => {});
  } else if (translateSession.state === 'running') {
    await chrome.action.setBadgeText({ text: 'TR' }).catch(() => {});
    await chrome.action.setBadgeBackgroundColor({ color: '#2563EB' }).catch(() => {});
  } else if (ccSession.state === 'watching' || tier1bSession.state === 'watching') {
    await chrome.action.setBadgeText({ text: 'CC' }).catch(() => {});
    await chrome.action.setBadgeBackgroundColor({ color: '#059669' }).catch(() => {});
  } else {
    await chrome.action.setBadgeText({ text: '' }).catch(() => {});
  }
}

async function fetchTextCorsFree(url) {
  for (const credentials of ['include', 'omit']) {
    try {
      const resp = await fetch(url, { credentials, signal: AbortSignal.timeout(10000) });
      if (resp.ok) {
        return await resp.text();
      }
    } catch {
      // retry with fallback credentials mode
    }
  }
  return null;
}

function prioritizeEnglishUrls(urls) {
  return [...new Set(urls || [])]
    .filter((u) => !isStoryboardOrThumbnailUrl(u))
    .sort((a, b) => {
      const score = (u) => (/(\b|[_/-])(en|eng|english)(\b|[_.-])/i.test(u) ? 2 : 0) + (/\.vtt(\?|$)/i.test(u) ? 1 : 0);
      return score(b) - score(a);
    });
}

async function fetchAndParseHlsSubtitlePlaylist(playlistUrl) {
  const m3u8Text = await fetchTextCorsFree(playlistUrl);
  if (!m3u8Text) return null;

  // If this is a master playlist containing #EXT-X-MEDIA:TYPE=SUBTITLES, resolve its subtitle playlist first
  const subPlaylistUrls = extractSubtitlePlaylistUrlsFromM3u8(m3u8Text, playlistUrl);
  if (subPlaylistUrls.length > 0) {
    for (const subUrl of subPlaylistUrls) {
      const resolved = await fetchAndParseHlsSubtitlePlaylist(subUrl);
      if (resolved?.cueCount > 0) return resolved;
    }
    return null;
  }

  // Otherwise parse VTT/subtitle segments directly from this media playlist
  const segmentUrls = extractVttSegmentUrlsFromM3u8(m3u8Text, playlistUrl);
  if (segmentUrls.length === 0) return null;

  const allCues = [];
  const BATCH_SIZE = 6;
  for (let i = 0; i < segmentUrls.length; i += BATCH_SIZE) {
    const batch = segmentUrls.slice(i, i + BATCH_SIZE);
    const texts = await Promise.all(batch.map((segUrl) => fetchTextCorsFree(segUrl)));
    for (const raw of texts) {
      if (raw) {
        allCues.push(...parseVttOrSrtText(raw));
      }
    }
  }

  const grouped = formatCuesIntoMinuteParagraphs(allCues);
  if (grouped.cueCount === 0) return null;
  return {
    source: 'hls-subtitle-playlist',
    cueCount: grouped.cueCount,
    paragraphCount: grouped.paragraphCount,
    transcript: grouped.transcript
  };
}

async function resolveFullTranscriptFromUrls(trackUrls, manifestUrls, pageTitle, pageUrl) {
  const sortedTracks = prioritizeEnglishUrls(trackUrls);
  for (const trackUrl of sortedTracks) {
    const raw = await fetchTextCorsFree(trackUrl);
    if (!raw) continue;
    if (raw.trimStart().startsWith('#EXTM3U')) {
      const hlsRes = await fetchAndParseHlsSubtitlePlaylist(trackUrl);
      if (hlsRes) {
        return { ok: true, ...hlsRes, pageTitle, pageUrl };
      }
      continue;
    }
    const cues = parseVttOrSrtText(raw);
    const grouped = formatCuesIntoMinuteParagraphs(cues);
    if (grouped.cueCount > 0) {
      return {
        ok: true,
        source: 'sw-vtt-fetch',
        cueCount: grouped.cueCount,
        paragraphCount: grouped.paragraphCount,
        pageTitle,
        pageUrl,
        transcript: grouped.transcript
      };
    }
  }

  for (const manifestUrl of [...new Set(manifestUrls || [])]) {
    const hlsRes = await fetchAndParseHlsSubtitlePlaylist(manifestUrl);
    if (hlsRes) {
      return { ok: true, ...hlsRes, pageTitle, pageUrl };
    }
  }

  return null;
}

/**
 * Tier 1: Scrape captions from active tab (all frames + Shadow DOM + CORS-free VTT/HLS fetch);
 * on failure show prominent Tier 2 fallback banner.
 */
async function handleScrapeCaptions(targetTab = null) {
  const course = await resolveActiveCourse();
  if (!course) {
    return { ok: false, error: 'Create or select a course before recording transcripts.' };
  }

  const tab = targetTab || (await getCurrentActiveTab());
  if (!tab?.id || !isRoutableTabUrl(tab.url)) {
    return { ok: false, error: 'Switch to a course video tab (http/https/file) before extracting captions.' };
  }

  const existingTier1b = await getTier1bCaptionSession();
  if (existingTier1b.state === 'watching') {
    if (existingTier1b.tabId === tab.id) {
      return handleStopTier1bCaptions({ reason: 'toggle' });
    }
    return {
      ok: false,
      error: 'Live DOM Caption observer is already active on another tab. Stop it before starting a new capture.'
    };
  }

  const { lectureKey, lectureTitle } = deriveLectureContext(tab.url, tab.title, course.name);
  const lectureState = await getCourseLectureState(course.id);
  const forcePairKey = `${course.id}:${lectureKey}`;
  if (lectureState.capturedTranscriptKeys.includes(lectureKey)) {
    const pendingKey = await getPendingForceTranscriptKey();
    if (pendingKey !== forcePairKey) {
      await setPendingForceTranscriptKey(forcePairKey);
      const dupMsg =
        `Transcript for "${lectureTitle}" is already saved in your Study Notes Doc. ` +
        `Click Open Study Doc to view, or click Record Video Transcript once more to re-capture anyway.`;
      await setBanner('tabInvocationNeeded', {
        visible: true,
        tabId: tab.id,
        title: 'Transcript Already Saved',
        message: dupMsg
      });
      await appendActivityLog('info', dupMsg, course.name);
      notifyUiStateChanged();
      return { ok: false, duplicateSkipped: true, message: dupMsg };
    }
    await setPendingForceTranscriptKey(null);
  }

  try {
    let bestResult = null;
    const isYouTubeTab = (() => {
      try {
        const host = new URL(tab.url).hostname.toLowerCase();
        return host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
      } catch {
        return false;
      }
    })();

    if (isYouTubeTab) {
      try {
        const ytMainInjections = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          func: extractYouTubeTranscriptInMainWorld
        });
        const ytResult = ytMainInjections?.[0]?.result || null;
        if (ytResult?.ok && ytResult.transcript) {
          bestResult = ytResult;
        }
      } catch {
        // Fall through to standard allFrames caption scraper
      }
    }

    let frameResults = [];
    const allTrackUrls = [];
    const allManifestUrls = [];
    let anyVideoFound = Boolean(bestResult?.ok);

    if (!bestResult) {
      const injections = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: scrapeCaptionsFromPage
      });

      frameResults = (injections || []).map((entry) => entry?.result).filter(Boolean);
      for (const res of frameResults) {
        if (res.videoFound || res.ok) anyVideoFound = true;
        if (Array.isArray(res.candidateTrackUrls)) allTrackUrls.push(...res.candidateTrackUrls);
        if (Array.isArray(res.candidateManifestUrls)) allManifestUrls.push(...res.candidateManifestUrls);
        if (res.ok && res.transcript) {
          if (!bestResult || (res.cueCount || 0) > (bestResult.cueCount || 0)) {
            bestResult = res;
          }
        }
      }

      // If inline cues are missing or only a partial HLS playback window (< 10 cues), resolve full VTT/HLS CORS-free
      if ((!bestResult || (bestResult.cueCount || 0) < 10) && (allTrackUrls.length > 0 || allManifestUrls.length > 0)) {
        const resolved = await resolveFullTranscriptFromUrls(
          allTrackUrls,
          allManifestUrls,
          bestResult?.pageTitle || tab.title || 'Lecture',
          bestResult?.pageUrl || tab.url
        );
        if (resolved && (!bestResult || resolved.cueCount > (bestResult.cueCount || 0))) {
          bestResult = resolved;
        }
      }
    }

    const scraped = bestResult || frameResults[0] || null;

    if (scraped?.ok && scraped.transcript) {
      await setBanner('captionFallback', null);
      await setBanner('tabInvocationNeeded', null);
      await setPendingForceTranscriptKey(null);

      const paragraphLabel = scraped.paragraphCount
        ? `${scraped.paragraphCount} min paragraphs`
        : `${scraped.cueCount} cues`;
      const sectionTitle = `Video Transcript (${paragraphLabel})`;
      const syncResult = await appendAndSyncCourseMarkdown(
        course,
        sectionTitle,
        scraped.transcript,
        {
          lectureKey,
          lectureTitle,
          pageUrl: scraped.pageUrl || tab.url
        }
      );

      const updatedKeys = lectureState.capturedTranscriptKeys.includes(lectureKey)
        ? lectureState.capturedTranscriptKeys
        : [...lectureState.capturedTranscriptKeys, lectureKey];
      await updateCourseLectureState(course.id, { capturedTranscriptKeys: updatedKeys });

      await appendActivityLog(
        'success',
        `Extracted ${scraped.cueCount} cues -> ${paragraphLabel}${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
        course.name
      );
      notifyUiStateChanged();
      return { ok: true, tier: 1, scraped, syncResult };
    }

    // Tier 1B: Check for live on-screen DOM caption overlays (Zoom, Meet, Teams, aria-live)
    const tier1bRes = await startTier1bDomCaptions(tab, course, { lectureKey, lectureTitle });
    if (tier1bRes?.ok) {
      return tier1bRes;
    }

    const reason =
      scraped?.reason ||
      (anyVideoFound
        ? 'Video detected, but no captions or subtitle tracks are available.'
        : 'No HTML5 video or YouTube captions found on this page.');
    await setBanner('captionFallback', {
      visible: true,
      tabId: tab.id,
      pageTitle: tab.title || 'Active Tab',
      reason,
      timestamp: new Date().toISOString()
    });
    await appendActivityLog(
      'warning',
      `Tier 1 captions unavailable (${reason}). Prompting Noise-Proof Tab Audio Capture.`,
      course.name
    );
    notifyUiStateChanged();
    return { ok: false, tier: 1, captionsUnavailable: true, reason };
  } catch (err) {
    const reason = err?.message || String(err);
    await setBanner('captionFallback', {
      visible: true,
      tabId: tab.id,
      pageTitle: tab.title || 'Active Tab',
      reason: `Caption extraction could not access page tracks (${reason}).`,
      timestamp: new Date().toISOString()
    });
    await appendActivityLog('warning', `Caption scrape fallback triggered: ${reason}`, course.name);
    notifyUiStateChanged();
    return { ok: false, tier: 1, captionsUnavailable: true, reason };
  }
}

function appendTier1bUniqueLine(lines, rawText, timestamp) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { lines, added: false };
  const last = lines[lines.length - 1];
  if (last && last.text.toLowerCase() === clean.toLowerCase()) {
    return { lines, added: false };
  }
  const next = [
    ...lines,
    {
      timestamp: timestamp || new Date().toISOString(),
      text: clean
    }
  ].slice(-5000);
  return { lines: next, added: true };
}

function formatTier1bTranscriptMarkdown(lines) {
  return (lines || [])
    .map((entry) => {
      const t = entry?.timestamp
        ? new Date(entry.timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          })
        : '';
      return t ? `- **${t}** ${entry.text}` : `- ${entry.text}`;
    })
    .join('\n');
}

/**
 * Tier 1B Start: Attach live DOM MutationObserver across all frames on Zoom/Meet/Teams/aria-live overlays.
 */
async function startTier1bDomCaptions(tab, course, { lectureKey, lectureTitle }) {
  const sessionId = `t1b-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ['content-tier1b-captions.js']
    }).catch(() => {});

    const injections = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: (sid) => window.__cpdTier1bCaptions?.probeAndStart?.(sid) || { found: false },
      args: [sessionId]
    });

    const matches = (injections || [])
      .filter((entry) => entry?.result?.found)
      .map((entry) => ({
        frameId: entry.frameId,
        ...entry.result
      }));

    if (matches.length === 0) {
      return { ok: false, found: false };
    }

    const tierWeight = { zoom: 3, meeting: 2, 'aria-live': 1 };
    matches.sort((a, b) => {
      const wDiff = (tierWeight[b.tier] || 0) - (tierWeight[a.tier] || 0);
      if (wDiff !== 0) return wDiff;
      return (b.initialText ? 1 : 0) - (a.initialText ? 1 : 0);
    });
    const winner = matches[0];

    const extraFrameIds = matches
      .slice(1)
      .map((m) => m.frameId)
      .filter((fid) => typeof fid === 'number' && fid !== winner.frameId);
    if (extraFrameIds.length > 0) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: extraFrameIds },
        func: () => window.__cpdTier1bCaptions?.stop?.({ flush: false }) || null
      }).catch(() => {});
    }

    await setBanner('captionFallback', null);
    await setBanner('tabInvocationNeeded', null);
    await setPendingForceTranscriptKey(null);

    await setTier1bCaptionSession({
      state: 'watching',
      sessionId,
      tabId: tab.id,
      courseId: course.id,
      startedAt: new Date().toISOString(),
      lectureKey,
      lectureTitle,
      pageUrl: tab.url || '',
      pageTitle: tab.title || 'Active Tab',
      selector: winner.selector || 'live-caption-dom',
      lineCount: 0,
      lines: []
    });

    await refreshExtensionBadge();
    await appendActivityLog(
      'success',
      `Tier 1B Live DOM Captions active (${winner.selector}). Streaming on-screen captions into "${course.name}"...`,
      course.name
    );
    notifyUiStateChanged();
    return {
      ok: true,
      tier: '1b',
      watching: true,
      sessionId,
      selector: winner.selector
    };
  } catch (err) {
    console.warn('[CPD Tier 1B] startTier1bDomCaptions error:', err);
    return { ok: false, found: false, error: err?.message || String(err) };
  }
}

async function handleTier1bCaptionLine(message) {
  const session = await getTier1bCaptionSession();
  if (session.state !== 'watching' || !message?.sessionId || session.sessionId !== message.sessionId) {
    return { ok: false, ignored: true };
  }

  const { lines, added } = appendTier1bUniqueLine(
    Array.isArray(session.lines) ? session.lines : [],
    message.text,
    message.timestamp
  );
  if (!added) {
    return { ok: true, duplicate: true, lineCount: lines.length };
  }

  await setTier1bCaptionSession({
    lines,
    lineCount: lines.length
  });
  notifyUiStateChanged();
  return { ok: true, lineCount: lines.length };
}

async function handleStopTier1bCaptions({ reason = 'user-stop' } = {}) {
  const session = await getTier1bCaptionSession();
  if (session.state !== 'watching') {
    return { ok: true, alreadyStopped: true };
  }

  await setTier1bCaptionSession({ state: 'stopping' });

  let lines = Array.isArray(session.lines) ? [...session.lines] : [];
  if (session.tabId) {
    try {
      const stopResults = await chrome.scripting.executeScript({
        target: { tabId: session.tabId, allFrames: true },
        func: () => window.__cpdTier1bCaptions?.stop?.({ flush: true }) || null
      });
      for (const entry of stopResults || []) {
        const flushed = entry?.result?.flushedText;
        if (flushed) {
          lines = appendTier1bUniqueLine(lines, flushed, new Date().toISOString()).lines;
        }
      }
    } catch {
      // Tab may already be closed
    }
  }

  await resetTier1bCaptionSession();
  await refreshExtensionBadge();

  const courses = await getCourses();
  const course = courses.find((c) => c.id === session.courseId) || (await resolveActiveCourse());

  if (course && lines.length > 0) {
    const markdownBody = formatTier1bTranscriptMarkdown(lines);
    const syncResult = await appendAndSyncCourseMarkdown(
      course,
      `Video Transcript (Live DOM Captions · ${lines.length} lines)`,
      markdownBody,
      {
        lectureKey: session.lectureKey,
        lectureTitle: session.lectureTitle,
        pageUrl: session.pageUrl || ''
      }
    );

    if (session.lectureKey) {
      const lectureState = await getCourseLectureState(course.id);
      const updatedKeys = lectureState.capturedTranscriptKeys.includes(session.lectureKey)
        ? lectureState.capturedTranscriptKeys
        : [...lectureState.capturedTranscriptKeys, session.lectureKey];
      await updateCourseLectureState(course.id, { capturedTranscriptKeys: updatedKeys });
    }

    await appendActivityLog(
      'success',
      `Saved ${lines.length} live DOM caption lines (${reason})${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
      course.name
    );
    notifyUiStateChanged();
    return { ok: true, tier: '1b', saved: true, lineCount: lines.length, syncResult };
  }

  if (course) {
    await appendActivityLog(
      'info',
      `Stopped Live DOM Captions (${reason}) with 0 caption lines captured.`,
      course.name
    );
  }
  notifyUiStateChanged();
  return { ok: true, tier: '1b', saved: false, lineCount: 0 };
}

/**
 * Tier 2 Start: Noise-Proof Tab Audio Capture via chrome.tabCapture + Offscreen Document.
 * Handles MV3 Edge Case 4A ("Extension has not been invoked") cleanly.
 */
async function handleStartTabAudio({
  targetTabId = null,
  streamIdFromUi = null,
  mode = 'lecture',
  meetingTitle = '',
  platform = null
} = {}) {
  const session = await getRecordingSession();
  if (session.state === 'starting' || session.state === 'stopping') {
    return { ok: false, error: `Audio capture transition already in progress (${session.state}).` };
  }
  if (session.state === 'recording') {
    return { ok: false, error: 'Tab audio recording is already running.' };
  }

  const course = await resolveActiveCourse();
  if (!course) {
    return { ok: false, error: 'Select or create a course before starting audio capture.' };
  }

  const tab = targetTabId
    ? await chrome.tabs.get(targetTabId).catch(() => null)
    : await getCurrentActiveTab();

  if (!tab?.id) {
    return { ok: false, error: 'No active tab available for audio capture.' };
  }

  const resolvedMode = mode === 'meeting' ? 'meeting' : 'lecture';
  const detectedPlatform =
    resolvedMode === 'meeting' ? platform || detectMeetingPlatform(tab.url) : null;
  const cleanMeetingTitle =
    resolvedMode === 'meeting' ? String(meetingTitle || '').trim() || null : null;

  await pauseLiveTranslateAudioForRecording();

  await setRecordingSession({
    state: 'starting',
    mode: resolvedMode,
    tabId: tab.id,
    courseId: course.id,
    startedAt: new Date().toISOString(),
    meetingTitle: cleanMeetingTitle,
    platform: detectedPlatform
  });
  notifyUiStateChanged();

  try {
    let streamId = streamIdFromUi;
    if (!streamId) {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    }
    if (!streamId) {
      throw new Error('tabCapture did not return a media stream ID.');
    }

    await ensureOffscreenDocument();
    const startResp = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_START_CAPTURE',
      streamId
    });

    if (!startResp?.ok) {
      throw new Error(startResp?.error || 'Offscreen audio recorder failed to start.');
    }

    await setBanner('captionFallback', null);
    await setBanner('tabInvocationNeeded', null);
    await setRecordingSession({
      state: 'recording',
      mode: resolvedMode,
      tabId: tab.id,
      courseId: course.id,
      startedAt: new Date().toISOString(),
      meetingTitle: cleanMeetingTitle,
      platform: detectedPlatform
    });
    await chrome.action.setBadgeText({ text: 'REC' });
    await chrome.action.setBadgeBackgroundColor({ color: '#DC2626' });

    await appendActivityLog(
      'info',
      resolvedMode === 'meeting'
        ? `Recording ${detectedPlatform?.label || 'web meeting'} tab audio (internal audio, no mic) for "${cleanMeetingTitle || tab.title || 'meeting'}".`
        : `Recording internal tab audio (unmuted AudioContext passthrough) for "${tab.title || 'tab'}".`,
      course.name
    );
    notifyUiStateChanged();

    return { ok: true, mode: resolvedMode, offscreen: startResp };
  } catch (err) {
    const message = err?.message || String(err);
    await closeOffscreenIfOpen().catch(() => {});
    await setRecordingSession({
      state: 'idle',
      mode: 'lecture',
      tabId: null,
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null
    });
    await chrome.action.setBadgeText({ text: '' }).catch(() => {});

    const isNotInvoked = /extension has not been invoked|activetab|cannot capture a tab/i.test(message);
    if (isNotInvoked) {
      const guidance =
        resolvedMode === 'meeting'
          ? 'Chrome requires one click on the Course Companion toolbar icon on this tab (or press Alt+Shift+T) before capturing tab audio. Click the icon once, then click Start Meeting Audio again — or use 3. Local Screen Recording below (no activation step needed).'
          : 'Chrome blocked tab audio capture after switching tabs ("Extension has not been invoked"). Click the Course Companion toolbar icon once on that tab (or press Alt+Shift+T), then click Switch to Noise-Proof Tab Audio Capture again.';
      await setBanner('tabInvocationNeeded', {
        visible: true,
        tabId: tab.id,
        message: guidance,
        rawError: message
      });
      await appendActivityLog('warning', guidance, course.name);
      notifyUiStateChanged();
      return { ok: false, code: 'TAB_NOT_INVOKED', error: guidance };
    }

    await appendActivityLog('error', `Tab audio capture failed: ${message}`, course.name);
    notifyUiStateChanged();
    return { ok: false, error: message };
  }
}

const WHISPER_POLL_ALARM_NAME = 'cpd-whisper-poll';
const WHISPER_POLL_INTERVAL_MS = 4000;
let whisperPollBusy = false;

function normalizeWhisperBaseUrl(rawUrl) {
  const cleaned = String(rawUrl || 'http://127.0.0.1:8765').trim().replace(/\/+$/, '');
  return cleaned || 'http://127.0.0.1:8765';
}

function formatWhisperTimestamp(secRaw) {
  const sec = Math.max(0, Math.floor(Number(secRaw) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
}

function formatWhisperTranscript(segments, fallbackTranscript) {
  if (Array.isArray(segments) && segments.length > 0) {
    const lines = segments
      .map((seg) => {
        const text = String(seg?.text || '').trim();
        if (!text) return '';
        return `[${formatWhisperTimestamp(seg.start)}] ${text}`;
      })
      .filter(Boolean);
    if (lines.length > 0) {
      return lines.join('\n\n');
    }
  }
  return String(fallbackTranscript || '').trim() || '(No speech detected by Local Whisper.)';
}

async function checkLocalWhisperHealth(baseUrlOverride = null) {
  const settings = await getLocalSettings();
  const baseUrl = normalizeWhisperBaseUrl(baseUrlOverride || settings.localWhisperUrl);
  try {
    const resp = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(2500)
    });
    if (!resp.ok) {
      return { online: false, url: baseUrl, error: `HTTP ${resp.status}` };
    }
    const data = await resp.json();
    return {
      online: data?.status === 'ok',
      url: baseUrl,
      backend: data?.backend || 'whisper',
      model: data?.model || 'large-v3-turbo',
      ffmpeg: Boolean(data?.ffmpeg)
    };
  } catch (err) {
    return {
      online: false,
      url: baseUrl,
      error: err?.message || 'Local Whisper server unreachable.'
    };
  }
}

async function syncWhisperPollAlarm() {
  if (!chrome.alarms?.create) return;
  try {
    const pending = await listMeetingAudioMetadata({ includeCompleted: false });
    const hasActive = pending.some((it) => it.status === 'transcribing' && it.jobId);
    if (hasActive) {
      await chrome.alarms.create(WHISPER_POLL_ALARM_NAME, {
        when: Date.now() + WHISPER_POLL_INTERVAL_MS
      });
    } else {
      await chrome.alarms.clear(WHISPER_POLL_ALARM_NAME).catch(() => {});
    }
  } catch {
    // ignore alarm scheduling errors
  }
}

async function submitMeetingAudioToWhisper(audioId) {
  const item = await getMeetingAudioById(audioId);
  if (!item) {
    return { ok: false, error: 'Meeting audio item not found.' };
  }
  if (!item.audioBlob) {
    return { ok: false, error: 'Local audio blob is missing or already purged.' };
  }

  const health = await checkLocalWhisperHealth();
  if (!health.online) {
    await updateMeetingAudio(audioId, {
      status: 'waiting_for_whisper',
      lastError: null
    });
    notifyUiStateChanged();
    return { ok: false, offline: true, error: 'Local Whisper server is offline.' };
  }

  try {
    const formData = new FormData();
    formData.append('file', item.audioBlob, item.filename || 'meeting-audio.webm');

    const resp = await fetch(`${health.url}/transcribe`, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(30000)
    });
    if (!resp.ok) {
      throw new Error(`Whisper upload failed (${resp.status}): ${await resp.text()}`);
    }
    const data = await resp.json();
    const jobId = data?.job_id;
    if (!jobId) {
      throw new Error('Local Whisper server did not return a job_id.');
    }

    await updateMeetingAudio(audioId, {
      status: 'transcribing',
      jobId,
      progress: 0.05,
      lastError: null
    });
    await appendActivityLog(
      'info',
      `Submitted "${item.meetingTitle}" to Local Whisper (${health.backend || 'whisper'}) — job ${jobId.slice(0, 8)}...`,
      item.courseName
    );
    await syncWhisperPollAlarm();
    notifyUiStateChanged();
    return { ok: true, jobId };
  } catch (err) {
    const msg = err?.message || String(err);
    await updateMeetingAudio(audioId, {
      status: 'waiting_for_whisper',
      lastError: msg
    });
    await appendActivityLog('warning', `Local Whisper upload failed: ${msg}`, item.courseName);
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

async function pollWhisperJobs() {
  if (whisperPollBusy) return;
  whisperPollBusy = true;

  try {
    const [pending, settings, courses] = await Promise.all([
      listMeetingAudioMetadata({ includeCompleted: false }),
      getLocalSettings(),
      getCourses()
    ]);
    const activeJobs = pending.filter((it) => it.status === 'transcribing' && it.jobId);
    if (activeJobs.length === 0) {
      await syncWhisperPollAlarm();
      return;
    }

    const baseUrl = normalizeWhisperBaseUrl(settings.localWhisperUrl);
    for (const item of activeJobs) {
      try {
        const resp = await fetch(`${baseUrl}/jobs/${encodeURIComponent(item.jobId)}`, {
          method: 'GET',
          signal: AbortSignal.timeout(5000)
        });
        if (resp.status === 404) {
          await updateMeetingAudio(item.id, {
            status: 'waiting_for_whisper',
            jobId: null,
            lastError: 'Server restarted before job completed — click Transcribe Now to retry.'
          });
          continue;
        }
        if (!resp.ok) continue;

        const job = await resp.json();
        if (job.status === 'done') {
          const course = courses.find((c) => c.id === item.courseId) || (await resolveActiveCourse());
          if (!course) {
            await updateMeetingAudio(item.id, {
              status: 'error',
              lastError: 'Active course no longer exists.'
            });
            continue;
          }

          const formattedTranscript = formatWhisperTranscript(job.segments, job.transcript);
          const audioRefLine = item.driveWebViewLink
            ? `- **Saved Audio in Drive:** [${item.filename}](${item.driveWebViewLink})`
            : item.localRelativePath
              ? `- **Saved Audio Locally:** \`Downloads/${item.localRelativePath}\``
              : `- **Audio File:** \`${item.filename}\``;

          let summarySection = '';
          if (settings.meetingAudioTextSummary && formattedTranscript) {
            try {
              summarySection = await summarizeMeetingTranscriptText(formattedTranscript, {
                courseName: course.name,
                meetingTitle: item.meetingTitle,
                platform: item.platformLabel
              });
            } catch (sumErr) {
              summarySection = `_Optional text summary skipped (${sumErr?.message || sumErr})._`;
            }
          }

          const markdownBody = [
            audioRefLine,
            summarySection ? `\n${summarySection}` : '',
            '',
            '#### Clean Transcript',
            formattedTranscript
          ]
            .filter(Boolean)
            .join('\n');

          const lectureState = await getCourseLectureState(course.id);
          const nextPart = (lectureState.meetingSegmentCounts[item.meetingKey] || 0) + 1;
          await updateCourseLectureState(course.id, {
            meetingSegmentCounts: { [item.meetingKey]: nextPart }
          });

          const sectionTitle = `Meeting Audio (${item.platformLabel}) — Part #${nextPart}`;
          const syncResult = await appendAndSyncCourseMarkdown(course, sectionTitle, markdownBody, {
            lectureKey: item.meetingKey,
            lectureTitle: item.lectureTitle,
            pageUrl: item.pageUrl || ''
          });

          await completeMeetingAudioAndPurgeBlob(item.id);
          await appendActivityLog(
            'success',
            `Transcribed ${item.platformLabel} meeting audio Part #${nextPart} locally via Whisper${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
            course.name
          );
        } else if (job.status === 'error') {
          await updateMeetingAudio(item.id, {
            status: 'error',
            lastError: job.error || 'Local Whisper transcription failed.'
          });
          await appendActivityLog(
            'error',
            `Local Whisper error (${item.meetingTitle}): ${job.error || 'Unknown error'}`,
            item.courseName
          );
        } else {
          await updateMeetingAudio(item.id, {
            progress: Number(job.progress) || 0.1
          });
        }
      } catch {
        // Keep status as transcribing and retry on next alarm tick
      }
    }

    await syncWhisperPollAlarm();
    notifyUiStateChanged();
  } finally {
    whisperPollBusy = false;
  }
}

/**
 * Tier 2 Stop: Stop Offscreen MediaRecorder, close offscreen doc cleanly.
 * - Meeting mode: Save-first backup to Drive/Downloads + IndexedDB, then submit to Local Whisper.
 * - Lecture mode: Existing lecture tab audio notes flow.
 */
async function handleStopTabAudio() {
  const session = await getRecordingSession();
  if (session.state !== 'recording') {
    return { ok: false, error: 'No active tab audio recording to stop.' };
  }

  const isMeetingMode = session.mode === 'meeting';
  const sessionMeetingTitle = session.meetingTitle || '';
  const sessionPlatform = session.platform || null;

  await setRecordingSession({ state: 'stopping' });
  notifyUiStateChanged();

  const courses = await getCourses();
  const course = courses.find((c) => c.id === session.courseId) || (await resolveActiveCourse());
  const tab = session.tabId ? await chrome.tabs.get(session.tabId).catch(() => null) : null;

  try {
    const stopResp = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_STOP_CAPTURE'
    });
    await closeOffscreenIfOpen();
    await chrome.action.setBadgeText({ text: '' }).catch(() => {});
    await setRecordingSession({
      state: 'idle',
      mode: 'lecture',
      tabId: null,
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null
    });

    if (!stopResp?.ok || !stopResp.base64Audio) {
      throw new Error(stopResp?.error || 'Recorded audio payload was empty.');
    }

    if (!course) {
      notifyUiStateChanged();
      return { ok: false, error: 'Active course no longer exists.' };
    }

    const pageTitle = tab?.title || (isMeetingMode ? 'Web Meeting' : 'Course Lecture Video');
    if (isMeetingMode) {
      const meetingCtx = deriveMeetingContext(tab?.url || '', pageTitle, sessionMeetingTitle, sessionPlatform);
      const audioBuffer = base64ToArrayBuffer(stopResp.base64Audio);
      const mimeType = stopResp.mimeType || 'audio/webm';
      const audioBlob = new Blob([audioBuffer], { type: mimeType });
      const audioFilename = `meeting-audio-${Date.now()}.webm`;
      const audioId = `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const cloudReady = await canCallGoogleWorkspace();
      let driveFileId = null;
      let driveWebViewLink = null;
      let localRelativePath = null;

      if (cloudReady) {
        try {
          const driveCourse = await ensureCourseDriveFolderReady(course);
          if (driveCourse?.driveFolderId) {
            const uploaded = await uploadFileToCourseFolder(
              driveCourse.driveFolderId,
              audioFilename,
              mimeType,
              audioBuffer
            );
            driveFileId = uploaded?.id || null;
            driveWebViewLink = uploaded?.webViewLink || null;
          }
        } catch (driveErr) {
          await appendActivityLog(
            'warning',
            `Drive backup failed (${driveErr?.message || driveErr}); saving audio locally instead.`,
            course.name
          );
        }
      }

      if (!driveFileId) {
        const safeCourse = sanitizeFolderName(course.name);
        localRelativePath = `Courses/${safeCourse}/${audioFilename}`;
        const audioDataUrl = `data:${mimeType};base64,${stopResp.base64Audio}`;
        const downloadId = await downloadToCourseSubfolder({
          url: audioDataUrl,
          relativePath: localRelativePath
        });
        await addRecentDownload({
          downloadId,
          courseId: course.id,
          courseName: course.name,
          filename: audioFilename,
          relativePath: localRelativePath,
          url: '',
          finalUrl: '',
          mime: mimeType,
          timestamp: new Date().toISOString(),
          syncedToDrive: false,
          syncedToNotebook: false,
          syncStatus: 'local-only',
          syncMessage: `Saved to Downloads/${localRelativePath}`
        });
      }

      await enqueueMeetingAudio({
        id: audioId,
        audioBlob,
        mimeType,
        byteLength: stopResp.byteLength,
        filename: audioFilename,
        courseId: course.id,
        courseName: course.name,
        meetingKey: meetingCtx.meetingKey,
        meetingTitle: meetingCtx.meetingTitle,
        lectureTitle: meetingCtx.lectureTitle,
        platformLabel: meetingCtx.platformLabel,
        pageUrl: tab?.url || '',
        driveFileId,
        driveWebViewLink,
        localRelativePath,
        status: 'waiting_for_whisper'
      });

      await appendActivityLog(
        'success',
        `Saved meeting audio (${audioFilename}) to ${driveFileId ? 'Google Drive' : `Downloads/${localRelativePath}`} — submitting to Local Whisper...`,
        course.name
      );
      notifyUiStateChanged();
      submitMeetingAudioToWhisper(audioId).catch(() => {});
      await maybeResumeLiveTranslateAudioAfterRecording().catch(() => {});
      return {
        ok: true,
        mode: 'meeting',
        queued: true,
        audioId,
        byteLength: stopResp.byteLength,
        driveWebViewLink,
        localRelativePath
      };
    }

    let markdownOutput = '';
    try {
      markdownOutput = await analyzeRecordedAudio(stopResp.base64Audio, stopResp.mimeType, {
        courseName: course.name,
        pageTitle
      });
      await setBanner('rateLimitFallback', null);
    } catch (err) {
      if (err instanceof GeminiFallbackError) {
        const bannerMsg = getFallbackBannerMessage(err.code);
        await setBanner('rateLimitFallback', {
          visible: true,
          message: bannerMsg,
          reasonCode: err.code,
          timestamp: new Date().toISOString()
        });
        const audioFilename = `lecture-audio-${Date.now()}.webm`;
        const audioBuffer = base64ToArrayBuffer(stopResp.base64Audio);
        const cloudReady = await canCallGoogleWorkspace();
        let savedPath = audioFilename;
        if (cloudReady && course.driveFolderId) {
          await uploadFileToCourseFolder(
            course.driveFolderId,
            audioFilename,
            stopResp.mimeType || 'audio/webm',
            audioBuffer
          );
        } else {
          const safeCourse = sanitizeFolderName(course.name);
          const relativePath = `Courses/${safeCourse}/${audioFilename}`;
          const audioDataUrl = `data:${stopResp.mimeType || 'audio/webm'};base64,${stopResp.base64Audio}`;
          const downloadId = await downloadToCourseSubfolder({
            url: audioDataUrl,
            relativePath
          });
          savedPath = `Downloads/${relativePath}`;
          await addRecentDownload({
            downloadId,
            courseId: course.id,
            courseName: course.name,
            filename: audioFilename,
            relativePath,
            url: audioDataUrl,
            finalUrl: audioDataUrl,
            mime: stopResp.mimeType || 'audio/webm',
            timestamp: new Date().toISOString(),
            syncedToDrive: false,
            syncedToNotebook: false,
            syncStatus: 'ready',
            syncMessage: `Saved to ${savedPath}`
          });
        }
        markdownOutput = [
          `### Tab Audio Recording Saved (${err.code})`,
          `- Source: ${pageTitle}`,
          `- File: \`${savedPath}\` (${stopResp.byteLength} bytes)`,
          `- Gemini transcription skipped (${err.message}); audio preserved.`
        ].join('\n');
      } else {
        throw err;
      }
    }

    const { lectureKey, lectureTitle } = deriveLectureContext(tab?.url || '', pageTitle, course.name);
    const syncResult = await appendAndSyncCourseMarkdown(
      course,
      'Lecture Audio Notes (Tab Audio)',
      markdownOutput,
      {
        lectureKey,
        lectureTitle,
        pageUrl: tab?.url || ''
      }
    );
    await appendActivityLog(
      'success',
      `Stopped tab audio (${stopResp.byteLength} bytes) and generated study notes${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
      course.name
    );
    notifyUiStateChanged();
    await maybeResumeLiveTranslateAudioAfterRecording().catch(() => {});
    return { ok: true, mode: 'lecture', markdownOutput, byteLength: stopResp.byteLength, syncResult };
  } catch (err) {
    await closeOffscreenIfOpen().catch(() => {});
    await chrome.action.setBadgeText({ text: '' }).catch(() => {});
    await setRecordingSession({
      state: 'idle',
      mode: 'lecture',
      tabId: null,
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null
    });
    const msg = err?.message || String(err);
    await appendActivityLog('error', `Failed finishing tab audio capture: ${msg}`, course?.name || '');
    notifyUiStateChanged();
    await maybeResumeLiveTranslateAudioAfterRecording().catch(() => {});
    return { ok: false, error: msg };
  }
}

/**
 * $0 Meeting Live Captions Start: injects MutationObserver into Zoom Web, Google Meet,
 * or GoToMeeting to collect live CC lines without calling any Gemini tokens.
 */
async function handleStartMeetingCc({ targetTabId = null, meetingTitle = '' } = {}) {
  const ccSession = await getMeetingCcSession();
  if (ccSession.state === 'watching' || ccSession.state === 'stopping') {
    return { ok: false, error: `Live meeting captions watcher is already ${ccSession.state}.` };
  }

  const course = await resolveActiveCourse();
  if (!course) {
    return { ok: false, error: 'Select or create a course before starting meeting caption capture.' };
  }

  const tab = targetTabId
    ? (await chrome.tabs.get(targetTabId).catch(() => null)) || (await getCurrentActiveTab())
    : await getCurrentActiveTab();
  if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
    const errMsg = 'Switch to an active web meeting or video tab (https://...) before starting Live Captions.';
    await appendActivityLog('warning', errMsg, course.name);
    notifyUiStateChanged();
    return { ok: false, error: errMsg };
  }

  const platform = detectMeetingPlatform(tab.url);
  const meetingCtx = deriveMeetingContext(tab.url, tab.title || '', meetingTitle, platform);

  try {
    const injections = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: startMeetingCaptionWatcher,
      args: [platform?.id || null]
    });
    const frameResults = (injections || []).map((entry) => entry?.result).filter(Boolean);
    const started = frameResults.find((r) => r.ok) || frameResults[0];
    if (!started?.ok) {
      throw new Error(started?.error || 'Could not initialize live caption observer on this tab.');
    }
    const initialLines = frameResults.reduce((sum, r) => sum + (r.initialLines || 0), 0);

    await setMeetingCcSession({
      state: 'watching',
      tabId: tab.id,
      courseId: course.id,
      startedAt: new Date().toISOString(),
      meetingTitle: meetingCtx.meetingTitle,
      platform: platform || { id: started.platformId || 'generic', label: meetingCtx.platformLabel }
    });

    await refreshExtensionBadge();

    await appendActivityLog(
      'info',
      `Watching live captions on ${meetingCtx.platformLabel} for "${meetingCtx.meetingTitle}" (${initialLines} initial lines detected). Ensure CC is enabled in the player/meeting UI.`,
      course.name
    );
    notifyUiStateChanged();
    return { ok: true, initialLines, platform: meetingCtx.platformLabel };
  } catch (err) {
    const msg = err?.message || String(err);
    await appendActivityLog('error', `Failed starting Live CC watcher: ${msg}`, course.name);
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

/**
 * $0 Meeting Live Captions Stop: collects captured timestamped CC lines and syncs to
 * Google Doc + Consolidated NotebookLM under Heading 1 "Meeting: <title>".
 */
async function handleStopMeetingCc() {
  const ccSession = await getMeetingCcSession();
  if (ccSession.state !== 'watching') {
    return { ok: false, error: 'No active Live CC session to stop.' };
  }

  await setMeetingCcSession({ state: 'stopping' });
  notifyUiStateChanged();

  const courses = await getCourses();
  const course = courses.find((c) => c.id === ccSession.courseId) || (await resolveActiveCourse());
  const tab = ccSession.tabId ? await chrome.tabs.get(ccSession.tabId).catch(() => null) : null;

  try {
    const injections = await chrome.scripting.executeScript({
      target: { tabId: ccSession.tabId, allFrames: true },
      func: stopAndCollectMeetingCaptions
    });
    const frameResults = (injections || []).map((entry) => entry?.result).filter((r) => r?.ok);
    const mergedTranscriptParts = [];
    let totalEntries = 0;
    for (const res of frameResults) {
      if (res.entryCount > 0 && res.transcript) {
        mergedTranscriptParts.push(res.transcript);
        totalEntries += res.entryCount;
      }
    }
    const collected = {
      ok: frameResults.length > 0,
      entryCount: totalEntries,
      transcript: mergedTranscriptParts.join('\n\n')
    };

    await setMeetingCcSession({
      state: 'idle',
      tabId: null,
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null
    });

    await refreshExtensionBadge();

    if (!course) {
      notifyUiStateChanged();
      return { ok: false, error: 'Active course no longer exists.' };
    }

    if (!collected?.ok || !collected.transcript || collected.entryCount === 0) {
      const noCcMsg =
        'No live captions were captured. Turn ON Captions (CC) inside the Zoom/Meet/GoToMeeting window, or use Record Meeting Audio instead.';
      await appendActivityLog('warning', noCcMsg, course.name);
      notifyUiStateChanged();
      return { ok: false, noCaptionsFound: true, error: noCcMsg };
    }

    const meetingCtx = deriveMeetingContext(
      tab?.url || '',
      tab?.title || '',
      ccSession.meetingTitle || '',
      ccSession.platform
    );
    const lectureState = await getCourseLectureState(course.id);
    const nextPart = (lectureState.meetingSegmentCounts[meetingCtx.meetingKey] || 0) + 1;
    await updateCourseLectureState(course.id, {
      meetingSegmentCounts: { [meetingCtx.meetingKey]: nextPart }
    });

    const sectionTitle = `Meeting Live Captions (${meetingCtx.platformLabel}) — Part #${nextPart} (${collected.entryCount} lines)`;
    const syncResult = await appendAndSyncCourseMarkdown(course, sectionTitle, collected.transcript, {
      lectureKey: meetingCtx.meetingKey,
      lectureTitle: meetingCtx.lectureTitle,
      pageUrl: tab?.url || ''
    });

    await appendActivityLog(
      'success',
      `Saved ${collected.entryCount} live caption lines from ${meetingCtx.platformLabel} (${meetingCtx.meetingTitle})${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
      course.name
    );
    notifyUiStateChanged();
    return { ok: true, entryCount: collected.entryCount, transcript: collected.transcript, syncResult };
  } catch (err) {
    await setMeetingCcSession({
      state: 'idle',
      tabId: null,
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null
    });
    const recSession = await getRecordingSession();
    if (recSession.state !== 'recording') {
      await chrome.action.setBadgeText({ text: '' }).catch(() => {});
    }
    const msg = err?.message || String(err);
    await appendActivityLog('error', `Failed stopping Live CC watcher: ${msg}`, course?.name || '');
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

/**
 * Local Screen Video + Audio (or System Audio Only) recording via desktopCapture + offscreen.js.
 * Streams chunks to OPFS in offscreen.html so recording survives if the Side Panel closes
 * and saves locally to Downloads/Courses/<Course Name>/ at $0 AI tokens by default.
 */
async function handleStartScreenRecording({
  targetTabId = null,
  captureMode = 'video-audio',
  includeMic = false,
  generateAiSummary = false,
  meetingTitle = '',
  platform = null
} = {}) {
  const current = await getScreenRecordingSession();
  if (current.state !== 'idle') {
    return { ok: false, error: `Screen recording is already ${current.state}.` };
  }

  const course = await resolveActiveCourse();
  if (!course) {
    return { ok: false, error: 'Select or create a course before starting screen recording.' };
  }

  // Auto-record the active tab directly via tabCapture (no picker dialog)
  let targetTab = targetTabId
    ? (await chrome.tabs.get(targetTabId).catch(() => null)) || (await getCurrentActiveTab())
    : await getCurrentActiveTab();
  if (!targetTab?.id) {
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true }).catch(() => []);
    targetTab = tabs.find((t) => t.id && /^https?:/i.test(t.url || '')) || tabs[0] || null;
  }
  if (!targetTab?.id) {
    return { ok: false, error: 'No active browser tab available to record.' };
  }

  const resolvedMode = captureMode === 'audio-only' ? 'audio-only' : 'video-audio';
  const detectedPlatform = platform || detectMeetingPlatform(targetTab?.url || '');
  const cleanTitle = String(meetingTitle || '').trim() || null;

  await pauseLiveTranslateAudioForRecording();

  await setScreenRecordingSession({
    state: 'picking',
    captureMode: resolvedMode,
    includeMic: Boolean(includeMic),
    generateAiSummary: Boolean(generateAiSummary),
    courseId: course.id,
    startedAt: null,
    meetingTitle: cleanTitle,
    platform: detectedPlatform,
    hasSystemAudio: false,
    hasMic: false,
    mimeType: null
  });
  notifyUiStateChanged();

  try {
    await ensureOffscreenDocument();

    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: targetTab.id });
    if (!streamId) {
      throw new Error('tabCapture did not return a media stream ID for the active tab.');
    }

    const startResp = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_START_SCREEN_RECORD',
      streamId,
      captureSource: 'tab',
      canRequestAudioTrack: true,
      captureMode: resolvedMode,
      includeMic: Boolean(includeMic),
      generateAiSummary: Boolean(generateAiSummary)
    });

    if (!startResp?.ok) {
      throw new Error(startResp?.error || 'Offscreen screen recorder failed to start.');
    }

    await setScreenRecordingSession({
      state: 'recording',
      captureMode: resolvedMode,
      includeMic: Boolean(includeMic),
      generateAiSummary: Boolean(generateAiSummary),
      courseId: course.id,
      startedAt: new Date().toISOString(),
      meetingTitle: cleanTitle,
      platform: detectedPlatform,
      hasSystemAudio: Boolean(startResp.hasSystemAudio),
      hasMic: Boolean(startResp.hasMic),
      mimeType: startResp.mimeType || null
    });
    await refreshExtensionBadge();

    const modeLabel = resolvedMode === 'audio-only' ? 'System Audio Only' : 'Screen Video + Audio';
    const audioDetails = [
      startResp.hasSystemAudio ? 'System/Tab Audio' : 'No System Audio',
      startResp.hasMic ? '+ Mic' : ''
    ]
      .filter(Boolean)
      .join(' ');
    const modeNote = generateAiSummary ? 'with optional audio-only AI summary' : 'local recording only';
    await appendActivityLog(
      'info',
      `Started local ${modeLabel} (${audioDetails}, ${modeNote}) — safe to close Side Panel while recording.`,
      course.name
    );

    if (startResp.systemAudioFallback) {
      await appendActivityLog(
        'warning',
        'System audio was unavailable (video-only fallback). On macOS, grant Chrome access in System Settings > Privacy & Security > System Audio Recording.',
        course.name
      );
    }
    if (startResp.micWarning) {
      await appendActivityLog(
        'warning',
        `Microphone could not be mixed (${startResp.micWarning}); continuing without mic.`,
        course.name
      );
    }

    notifyUiStateChanged();
    return { ok: true, offscreen: startResp };
  } catch (err) {
    const msg = err?.message || String(err);
    await setScreenRecordingSession({
      state: 'idle',
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null,
      hasSystemAudio: false,
      hasMic: false,
      mimeType: null
    });
    await closeOffscreenIfOpen().catch(() => {});
    await refreshExtensionBadge();
    await appendActivityLog('error', `Screen recording failed to start: ${msg}`, course.name);
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

async function releaseScreenRecordingDownloadBlob() {
  activeScreenDownloadId = null;
  if (activeScreenDownloadTimer !== null) {
    clearTimeout(activeScreenDownloadTimer);
    activeScreenDownloadTimer = null;
  }
  await chrome.runtime
    .sendMessage({ target: 'offscreen', type: 'OFFSCREEN_REVOKE_SCREEN_BLOB' })
    .catch(() => {});
  await closeOffscreenIfOpen().catch(() => {});
}

async function handleStopScreenRecording() {
  const session = await getScreenRecordingSession();
  if (session.state !== 'recording') {
    return { ok: false, error: 'No active screen recording to stop.' };
  }

  await setScreenRecordingSession({ state: 'stopping' });
  notifyUiStateChanged();

  const courses = await getCourses();
  const course = courses.find((c) => c.id === session.courseId) || (await resolveActiveCourse());
  const activeTab = await getCurrentActiveTab();

  try {
    const stopResp = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_STOP_SCREEN_RECORD'
    });

    await setScreenRecordingSession({
      state: 'idle',
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null,
      hasSystemAudio: false,
      hasMic: false,
      mimeType: null
    });
    await refreshExtensionBadge();

    if (!stopResp?.ok || !stopResp.downloadUrl) {
      await releaseScreenRecordingDownloadBlob();
      throw new Error(stopResp?.error || 'Recorded screen file was empty.');
    }

    if (!course) {
      await releaseScreenRecordingDownloadBlob();
      notifyUiStateChanged();
      return { ok: false, error: 'Active course no longer exists.' };
    }

    const meetingCtx = deriveMeetingContext(
      activeTab?.url || '',
      activeTab?.title || '',
      session.meetingTitle || '',
      session.platform
    );

    const safeCourse = sanitizeFolderName(course.name);
    const safeTitle = sanitizeFolderName(meetingCtx.meetingTitle).slice(0, 60) || 'Meeting';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
    const ext = stopResp.fileExt || (session.captureMode === 'audio-only' ? 'webm' : 'mp4');
    const prefix = session.captureMode === 'audio-only' ? 'audio' : 'screen';
    const filename = `${safeTitle}-${prefix}-${stamp}.${ext}`;
    const relativePath = `Courses/${safeCourse}/${filename}`;

    const downloadId = await downloadToCourseSubfolder({
      url: stopResp.downloadUrl,
      relativePath
    });
    activeScreenDownloadId = downloadId;

    // Safety timeout in case onChanged already fired or download metadata stalls
    if (activeScreenDownloadTimer !== null) {
      clearTimeout(activeScreenDownloadTimer);
    }
    activeScreenDownloadTimer = setTimeout(() => {
      if (activeScreenDownloadId === downloadId) {
        releaseScreenRecordingDownloadBlob().catch(() => {});
      }
    }, 15000);

    const sizeMb = (stopResp.byteLength / (1024 * 1024)).toFixed(2);
    const durationSec = session.startedAt
      ? Math.max(1, Math.round((Date.now() - Date.parse(session.startedAt)) / 1000))
      : 0;
    const durationStr = `${Math.floor(durationSec / 60)}m ${String(durationSec % 60).padStart(2, '0')}s`;
    const audioTrackDesc = [
      stopResp.hasSystemAudio ? 'System/Tab Audio' : null,
      stopResp.hasMic ? 'Microphone' : null
    ]
      .filter(Boolean)
      .join(' + ') || 'Video only (no audio)';

    await addRecentDownload({
      downloadId,
      courseId: course.id,
      courseName: course.name,
      filename,
      relativePath,
      url: '',
      finalUrl: '',
      mime: stopResp.mimeType || 'video/mp4',
      timestamp: new Date().toISOString(),
      syncedToDrive: false,
      syncedToNotebook: false,
      syncStatus: 'local-only',
      syncMessage: `Local only (${sizeMb} MB, ${durationStr}) — Downloads/${relativePath}`
    });

    const lectureState = await getCourseLectureState(course.id);
    const nextPart = (lectureState.meetingSegmentCounts[meetingCtx.meetingKey] || 0) + 1;
    await updateCourseLectureState(course.id, {
      meetingSegmentCounts: { [meetingCtx.meetingKey]: nextPart }
    });

    const modeLabel = session.captureMode === 'audio-only' ? 'Local Meeting Audio' : 'Local Screen Recording';
    let sectionTitle = `${modeLabel} — Part #${nextPart}`;
    let markdownBody = [
      `- **Saved Locally:** \`Downloads/${relativePath}\` (${sizeMb} MB, ${durationStr})`,
      `- **Audio Tracks:** ${audioTrackDesc}`
    ].join('\n');

    if (session.generateAiSummary && stopResp.aiAudioBase64) {
      try {
        const aiSummary = await analyzeMeetingAudio(
          stopResp.aiAudioBase64,
          stopResp.aiAudioMimeType || 'audio/webm',
          {
            courseName: course.name,
            meetingTitle: meetingCtx.meetingTitle,
            platform: meetingCtx.platformLabel
          }
        );
        await setBanner('rateLimitFallback', null);
        sectionTitle = `${modeLabel} + AI Summary — Part #${nextPart}`;
        markdownBody = [
          `- **Saved Locally:** \`Downloads/${relativePath}\` (${sizeMb} MB, ${durationStr})`,
          `- **Audio Tracks:** ${audioTrackDesc}`,
          '',
          aiSummary
        ].join('\n');
      } catch (aiErr) {
        if (aiErr instanceof GeminiFallbackError) {
          await setBanner('rateLimitFallback', {
            visible: true,
            message: getFallbackBannerMessage(aiErr.code),
            reasonCode: aiErr.code,
            timestamp: new Date().toISOString()
          });
          markdownBody += `\n- **AI Summary skipped (${aiErr.code}):** Local recording preserved safely.`;
        } else {
          markdownBody += `\n- **AI Summary failed:** ${aiErr?.message || String(aiErr)}`;
        }
      }
    }

    const syncResult = await appendAndSyncCourseMarkdown(course, sectionTitle, markdownBody, {
      lectureKey: meetingCtx.meetingKey,
      lectureTitle: meetingCtx.lectureTitle,
      pageUrl: activeTab?.url || ''
    });

    await appendActivityLog(
      'success',
      `Saved ${modeLabel} (${sizeMb} MB, ${durationStr}) locally to Downloads/${relativePath}${session.generateAiSummary ? ' + AI Summary' : ''}.`,
      course.name
    );
    notifyUiStateChanged();
    return {
      ok: true,
      downloadId,
      filename,
      relativePath,
      byteLength: stopResp.byteLength,
      syncResult
    };
  } catch (err) {
    await setScreenRecordingSession({
      state: 'idle',
      courseId: null,
      startedAt: null,
      meetingTitle: null,
      platform: null,
      hasSystemAudio: false,
      hasMic: false,
      mimeType: null
    });
    await releaseScreenRecordingDownloadBlob().catch(() => {});
    await refreshExtensionBadge();
    const msg = err?.message || String(err);
    await appendActivityLog('error', `Failed saving screen recording: ${msg}`, course?.name || '');
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

// ============================================================================
// Live Translate (EN -> zh-Hant): Panel-close-safe buffering + .txt BOM export
// ============================================================================

let liveTranslateAudioFallbackTimer = null;
let liveTranslateAudioChunkBusy = false;
let liveTranslateProbeTimer = null;
let liveTranslateAudioStreamActive = false;
let liveTranslateRateLimitUntil = 0;
let lastInterimSessionWriteAt = 0;
let offscreenTranslatorActive = false;
let offscreenTranslatorBlocked = false;
let topFrameTranslatorBlocked = false;
const bgQueuedIds = new Set();
const activeSidePanelPorts = new Set();

const CC_PROBE_UNAVAILABLE_MS = 5000;
const CC_PROBE_GRACE_MS = 15000;
const LIVE_TRANSLATE_AUDIO_CHUNK_MS = 18000;
const LIVE_TRANSLATE_RATE_LIMIT_COOLDOWN_MS = 60000;
const SUBFRAME_MEETING_PLATFORMS = new Set(['zoom', 'meet', 'goto']);

function isKnownMeetingPlatformId(platformId) {
  return typeof platformId === 'string' && SUBFRAME_MEETING_PLATFORMS.has(platformId);
}

async function withTimeout(promise, ms, errorMessage) {
  if (!(ms > 0)) return promise;
  let timerId = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          reject(new Error(errorMessage || `Operation timed out after ${Math.round(ms / 1000)}s.`));
        }, ms);
      })
    ]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

async function executeCaptionScriptOnTab(
  tabId,
  { func, args = [], preferAllFrames = false, timeoutMs = 8000 } = {}
) {
  const buildTarget = (allFrames) => ({ tabId, allFrames });
  const run = (allFrames, ms) => {
    const scriptOpts = {
      target: buildTarget(allFrames),
      func
    };
    if (args.length > 0) {
      scriptOpts.args = args;
    }
    return withTimeout(
      chrome.scripting.executeScript(scriptOpts),
      ms,
      `Tab script injection timed out after ${Math.round(ms / 1000)}s.`
    );
  };

  if (preferAllFrames) {
    try {
      const injections = await run(true, Math.min(timeoutMs, 5000));
      return { injections, usedAllFrames: true };
    } catch {
      const injections = await run(false, timeoutMs);
      return { injections, usedAllFrames: false };
    }
  }

  const injections = await run(false, timeoutMs);
  return { injections, usedAllFrames: false };
}

async function ensureOverlayMountedOnTab(tabId, { visible = true } = {}) {
  if (!tabId || !chrome.scripting?.executeScript) return false;
  try {
    const [tab, session, buffer, settings] = await Promise.all([
      chrome.tabs.get(tabId).catch(() => null),
      getLiveTranslateSession(),
      getLiveTranslateBuffer(),
      getLocalSettings()
    ]);
    if (!tab?.url || !/^https?:/i.test(tab.url)) return false;

    const platformKey = resolveOverlayPlatform(tab.url);
    const prefs = settings.liveTranslateOverlayPrefs?.[platformKey] || {};
    await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        func: mountLiveTranslateOverlay,
        args: [{ platformKey, visible, session, buffer, prefs }]
      }),
      5000,
      'Overlay injection timed out.'
    );
    return true;
  } catch {
    return false;
  }
}

async function pushOverlayStateToTab(explicitTabId = null) {
  if (typeof chrome?.tabs?.sendMessage !== 'function') return;
  try {
    const [session, buffer] = await Promise.all([
      getLiveTranslateSession(),
      getLiveTranslateBuffer()
    ]);
    const targetTabId = explicitTabId || session.overlayTabId || session.tabId;
    if (!targetTabId) return;
    await chrome.tabs
      .sendMessage(targetTabId, {
        type: 'LIVE_TRANSLATE_OVERLAY_STATE',
        session,
        buffer,
        visible: Boolean(session.overlayVisible)
      })
      .catch(() => {});
  } catch {
    // ignore overlay message errors
  }
}

async function pushOverlayInterimToTab({ speaker = '', en = '' } = {}) {
  if (typeof chrome?.tabs?.sendMessage !== 'function') return;
  try {
    const session = await getLiveTranslateSession();
    const targetTabId = session.overlayTabId || session.tabId;
    if (!session.overlayVisible || !targetTabId) return;
    await chrome.tabs
      .sendMessage(targetTabId, {
        type: 'LIVE_TRANSLATE_OVERLAY_INTERIM',
        speaker,
        en
      })
      .catch(() => {});
  } catch {
    // ignore interim overlay push errors
  }
}

async function translateSingleLineInBackground(text) {
  const ltSession = await getLiveTranslateSession();

  // Tier A: Offscreen on-device Translator (only when already 'available')
  if (!offscreenTranslatorBlocked) {
    try {
      await ensureOffscreenDocument();
      const resp = await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'OFFSCREEN_TRANSLATE_TEXT',
        text
      });
      if (resp?.ok && resp.zhHant) {
        offscreenTranslatorActive = true;
        return resp.zhHant;
      }
      if (resp?.unavailable || /gesture|notallowed|unavailable/i.test(resp?.error || '')) {
        offscreenTranslatorBlocked = true;
      }
    } catch (err) {
      if (/gesture|notallowed|unavailable/i.test(err?.message || '')) {
        offscreenTranslatorBlocked = true;
      }
    }
  }

  // Tier B: Top-frame tab self.Translator fallback
  const targetTabId = ltSession.overlayTabId || ltSession.tabId;
  if (!topFrameTranslatorBlocked && targetTabId && typeof chrome?.tabs?.sendMessage === 'function') {
    try {
      const tabResp = await chrome.tabs.sendMessage(targetTabId, {
        type: 'LIVE_TRANSLATE_OVERLAY_TRANSLATE',
        text
      });
      if (tabResp?.ok && tabResp.zhHant) {
        return tabResp.zhHant;
      }
      if (tabResp?.unavailable || /gesture|notallowed|unavailable/i.test(tabResp?.error || '')) {
        topFrameTranslatorBlocked = true;
      }
    } catch {
      // Tab frame unavailable or doesn't expose Translator; continue to Gemini Batch
    }
  }

  return null;
}

const backgroundTranslatorQueue = createSequentialTranslationQueue(translateSingleLineInBackground);

async function drainBackgroundLiveTranslateQueue({ forceBatchEvenIfPanelOpen = false } = {}) {
  if (!forceBatchEvenIfPanelOpen && activeSidePanelPorts.size > 0) return;

  const buffer = await getLiveTranslateBuffer();
  const pending = buffer.filter((item) => item?.id && item?.en && !item.zhHant);
  if (pending.length === 0) return;

  const fallbackBatch = [];
  for (const item of pending) {
    if (bgQueuedIds.has(item.id)) continue;
    bgQueuedIds.add(item.id);
    backgroundTranslatorQueue.enqueue(item.id, async (translateFn) => {
      try {
        const zh = await translateFn(item.en);
        if (zh) {
          await updateLiveTranslateEntries({ [item.id]: zh });
          await pushOverlayStateToTab();
          notifyUiStateChanged();
          return;
        }
        fallbackBatch.push({ id: item.id, en: item.en });
      } catch {
        fallbackBatch.push({ id: item.id, en: item.en });
      } finally {
        bgQueuedIds.delete(item.id);
      }
    });
  }

  await backgroundTranslatorQueue.waitForIdle();

  if (fallbackBatch.length > 0) {
    try {
      for (let i = 0; i < fallbackBatch.length; i += 12) {
        const slice = fallbackBatch.slice(i, i + 12);
        const map = await translateMeetingBatch(slice);
        if (map && Object.keys(map).length > 0) {
          await updateLiveTranslateEntries(map);
        }
      }
      await pushOverlayStateToTab();
      notifyUiStateChanged();
    } catch {
      // Leave remaining lines untranslated cleanly if offline or unkeyed
    }
  }
}

function stopLiveTranslateAudioFallbackLoop() {
  if (liveTranslateAudioFallbackTimer !== null) {
    clearInterval(liveTranslateAudioFallbackTimer);
    liveTranslateAudioFallbackTimer = null;
  }
}

function clearLiveTranslateProbeTimer() {
  if (liveTranslateProbeTimer !== null) {
    clearTimeout(liveTranslateProbeTimer);
    liveTranslateProbeTimer = null;
  }
}

async function stopLiveTranslateAudioStream({ closeOffscreen = true } = {}) {
  stopLiveTranslateAudioFallbackLoop();
  liveTranslateAudioStreamActive = false;
  await chrome.runtime
    .sendMessage({ target: 'offscreen', type: 'OFFSCREEN_STOP_LT_AUDIO' })
    .catch(() => {});
  if (closeOffscreen) {
    await closeOffscreenIfOpen().catch(() => {});
  }
}

async function startLiveTranslateAudioStream(session) {
  if (!session || session.state !== 'running' || !session.audioFallbackEnabled || !session.tabId) {
    return { ok: false, error: 'Live Translate session is not eligible for audio fallback.' };
  }

  const recSession = await getRecordingSession();
  if (recSession.state !== 'idle') {
    await setLiveTranslateSession({
      sourceMode: 'audio-paused-conflict',
      fallbackNotice:
        'Audio fallback paused while Meeting/Tab Audio Recording is active (CC still watching).'
    });
    notifyUiStateChanged();
    return { ok: false, error: 'Recording session active.' };
  }

  const courses = await getCourses();
  const course = courses.find((c) => c.id === session.courseId) || (await resolveActiveCourse());

  try {
    await stopLiveTranslateAudioStream({ closeOffscreen: false });
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: session.tabId });
    if (!streamId) {
      throw new Error('tabCapture did not return a media stream ID.');
    }

    await ensureOffscreenDocument();
    const startResp = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'OFFSCREEN_START_LT_AUDIO',
      streamId
    });
    if (!startResp?.ok) {
      throw new Error(startResp?.error || 'Offscreen Live Translate audio capture failed to start.');
    }

    liveTranslateAudioStreamActive = true;
    await setLiveTranslateSession({
      sourceMode: 'audio-fallback',
      fallbackNotice: null
    });
    await refreshExtensionBadge();

    stopLiveTranslateAudioFallbackLoop();
    liveTranslateAudioFallbackTimer = setInterval(() => {
      runSingleLiveTranslateAudioChunk().catch(() => {});
    }, LIVE_TRANSLATE_AUDIO_CHUNK_MS);

    await appendActivityLog(
      'info',
      `No captions detected — switched Live Translate to 18s Audio Fallback (API, silent chunks skipped locally) for "${session.meetingTitle || 'tab'}".`,
      course?.name || ''
    );
    await pushOverlayStateToTab();
    notifyUiStateChanged();
    return { ok: true };
  } catch (err) {
    const message = err?.message || String(err);
    liveTranslateAudioStreamActive = false;
    stopLiveTranslateAudioFallbackLoop();
    await closeOffscreenIfOpen().catch(() => {});

    const isNotInvoked = /extension has not been invoked|activetab|cannot capture a tab/i.test(message);
    if (isNotInvoked) {
      const notice =
        'No CC detected. Click the Course Companion toolbar icon once on this tab (or press Alt+Shift+T), then restart Live Translate for Audio Fallback.';
      await setLiveTranslateSession({
        sourceMode: 'audio-needs-invocation',
        fallbackNotice: notice
      });
      await appendActivityLog('warning', notice, course?.name || '');
      await pushOverlayStateToTab();
      notifyUiStateChanged();
      return { ok: false, code: 'TAB_NOT_INVOKED', error: notice };
    }

    await setLiveTranslateSession({
      sourceMode: 'cc-active',
      fallbackNotice: `Audio fallback unavailable: ${message}`
    });
    await appendActivityLog('warning', `Live Translate audio fallback error: ${message}`, course?.name || '');
    await pushOverlayStateToTab();
    notifyUiStateChanged();
    return { ok: false, error: message };
  }
}

async function maybeActivateLiveTranslateAudioFallback() {
  clearLiveTranslateProbeTimer();
  const session = await getLiveTranslateSession();
  if (session.state !== 'running' || !session.audioFallbackEnabled || session.lastCaptionAt) {
    return;
  }

  const recSession = await getRecordingSession();
  if (recSession.state !== 'idle') {
    await setLiveTranslateSession({
      sourceMode: 'audio-paused-conflict',
      fallbackNotice:
        'Audio fallback paused while Meeting/Tab Audio Recording is active (CC still watching).'
    });
    notifyUiStateChanged();
    return;
  }

  const [settings, testMode] = await Promise.all([getLocalSettings(), getTestMode()]);
  const hasApiKey = Boolean(String(settings.geminiApiKey || '').trim());
  const mockGeminiReady = Boolean(testMode.enabled && testMode.simulateGemini200);

  if (settings.forceDriveOcrMode) {
    await setLiveTranslateSession({
      sourceMode: 'cc-no-api-key',
      fallbackNotice:
        'No captions detected and Force Drive OCR Mode is active — audio fallback disabled ($0 mode).'
    });
    notifyUiStateChanged();
    return;
  }

  if (!hasApiKey && !mockGeminiReady) {
    await setLiveTranslateSession({
      sourceMode: 'cc-no-api-key',
      fallbackNotice:
        'No captions detected. Add a Gemini API key in Settings to enable 18s Audio Fallback.'
    });
    notifyUiStateChanged();
    return;
  }

  await startLiveTranslateAudioStream(session);
}

async function pauseLiveTranslateAudioForRecording() {
  const ltSession = await getLiveTranslateSession();
  if (
    ltSession.state === 'running' &&
    (liveTranslateAudioStreamActive ||
      ltSession.sourceMode === 'audio-fallback' ||
      ltSession.sourceMode === 'cc-probing')
  ) {
    clearLiveTranslateProbeTimer();
    await stopLiveTranslateAudioStream({ closeOffscreen: false });
    await setLiveTranslateSession({
      sourceMode: 'audio-paused-conflict',
      fallbackNotice:
        'Audio fallback paused while Meeting/Tab Audio Recording is active (CC still watching).'
    });
    notifyUiStateChanged();
  }
}

async function maybeResumeLiveTranslateAudioAfterRecording() {
  const ltSession = await getLiveTranslateSession();
  if (
    ltSession.state === 'running' &&
    ltSession.sourceMode === 'audio-paused-conflict' &&
    ltSession.audioFallbackEnabled &&
    activeSidePanelPorts.size > 0
  ) {
    clearLiveTranslateProbeTimer();
    await setLiveTranslateSession({
      sourceMode: 'cc-probing',
      fallbackNotice: null
    });
    notifyUiStateChanged();
    liveTranslateProbeTimer = setTimeout(() => {
      maybeActivateLiveTranslateAudioFallback().catch(() => {});
    }, CC_PROBE_UNAVAILABLE_MS);
  }
}

async function markLiveTranslateCaptionsDetected({ forceWrite = false } = {}) {
  clearLiveTranslateProbeTimer();
  const session = await getLiveTranslateSession();
  if (session.state !== 'running') return;

  const wasFallback =
    liveTranslateAudioStreamActive ||
    session.sourceMode === 'audio-fallback' ||
    session.sourceMode === 'cc-probing' ||
    session.sourceMode === 'audio-needs-invocation' ||
    session.sourceMode === 'cc-no-api-key';

  if (liveTranslateAudioStreamActive || session.sourceMode === 'audio-fallback') {
    await stopLiveTranslateAudioStream({ closeOffscreen: true });
  }

  const nowMs = Date.now();
  if (!forceWrite && !wasFallback && nowMs - lastInterimSessionWriteAt < 3000) {
    return;
  }
  lastInterimSessionWriteAt = nowMs;

  await setLiveTranslateSession({
    lastCaptionAt: new Date().toISOString(),
    sourceMode: 'cc-active',
    fallbackNotice: null
  });

  if (wasFallback) {
    await refreshExtensionBadge();
    notifyUiStateChanged();
  }
}

async function runSingleLiveTranslateAudioChunk() {
  if (liveTranslateAudioChunkBusy || !liveTranslateAudioStreamActive) return;
  const session = await getLiveTranslateSession();
  if (
    session.state !== 'running' ||
    session.sourceMode !== 'audio-fallback' ||
    !session.audioFallbackEnabled ||
    !session.tabId
  ) {
    return;
  }

  const recSession = await getRecordingSession();
  if (recSession.state !== 'idle') return;

  liveTranslateAudioChunkBusy = true;
  try {
    const inRateLimitCooldown = Date.now() < liveTranslateRateLimitUntil;
    const flushResp = await chrome.runtime
      .sendMessage({
        target: 'offscreen',
        type: 'OFFSCREEN_FLUSH_LT_AUDIO_CHUNK',
        restart: true
      })
      .catch(() => null);

    if (!flushResp?.ok) return;

    if (inRateLimitCooldown) {
      return;
    }

    if (flushResp.skippedSilence) {
      const latest = await getLiveTranslateSession();
      if (latest.state === 'running' && latest.sourceMode === 'audio-fallback') {
        await setLiveTranslateSession({
          silentChunksSkipped: (latest.silentChunksSkipped || 0) + 1
        });
        notifyUiStateChanged();
      }
      return;
    }

    if (!flushResp.base64Audio) return;

    const courses = await getCourses();
    const course = courses.find((c) => c.id === session.courseId) || (await resolveActiveCourse());

    const lines = await transcribeAndTranslateAudioChunk(flushResp.base64Audio, flushResp.mimeType, {
      courseName: course?.name || 'Meeting',
      meetingTitle: session.meetingTitle || 'Meeting',
      transcribeOnly: session.engine === 'on-device'
    });

    const latestSession = await getLiveTranslateSession();
    if (latestSession.state !== 'running') return;

    await setLiveTranslateSession({
      audioChunksSent: (latestSession.audioChunksSent || 0) + 1,
      fallbackNotice: null
    });

    for (const line of lines) {
      await appendLiveTranslateEntry({
        id: `lt-aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        }),
        speaker: line.speaker,
        en: line.en,
        zhHant: line.zhHant
      });
    }
    await pushOverlayStateToTab();
    notifyUiStateChanged();
    if (activeSidePanelPorts.size === 0) {
      drainBackgroundLiveTranslateQueue().catch(() => {});
    }
  } catch (err) {
    if (err instanceof GeminiFallbackError) {
      if (err.code === 'HTTP_429') {
        liveTranslateRateLimitUntil = Date.now() + LIVE_TRANSLATE_RATE_LIMIT_COOLDOWN_MS;
        await setLiveTranslateSession({
          fallbackNotice: 'Gemini rate limit reached — pausing audio fallback requests for 60s.'
        });
        await appendActivityLog('warning', 'Live Translate audio fallback paused for 60s (HTTP 429).');
        await pushOverlayStateToTab();
        notifyUiStateChanged();
      } else if (err.code === 'NO_API_KEY' || err.code === 'FORCE_DRIVE_OCR') {
        await stopLiveTranslateAudioStream({ closeOffscreen: true });
        await setLiveTranslateSession({
          sourceMode: 'cc-no-api-key',
          fallbackNotice: err.message
        });
        await pushOverlayStateToTab();
        notifyUiStateChanged();
      } else {
        const busyNotice = `Gemini audio fallback temporarily unavailable (${err.code}) — retrying next 18s chunk.`;
        await setLiveTranslateSession({ fallbackNotice: busyNotice });
        await appendActivityLog('warning', busyNotice);
        await pushOverlayStateToTab();
        notifyUiStateChanged();
      }
    } else {
      const errMsg = `Audio fallback chunk failed: ${err?.message || String(err)}`;
      await setLiveTranslateSession({ fallbackNotice: errMsg });
      await appendActivityLog('warning', errMsg);
      await pushOverlayStateToTab();
      notifyUiStateChanged();
    }
  } finally {
    liveTranslateAudioChunkBusy = false;
  }
}

async function handleStartLiveTranslate({
  targetTabId = null,
  meetingTitle = '',
  platform = null,
  engine = 'on-device',
  exportMode = 'bilingual',
  audioFallbackEnabled = true,
  clearPrevious = true,
  showOverlay = undefined
} = {}) {
  const current = await getLiveTranslateSession();
  if (current.state === 'running' || current.state === 'stopping') {
    return { ok: false, error: `Live Translate is already ${current.state}.` };
  }

  const [course, localSettings] = await Promise.all([
    resolveActiveCourse(),
    getLocalSettings()
  ]);
  if (!course) {
    return { ok: false, error: 'Select or create a course before starting Live Translate.' };
  }

  const shouldShowOverlay =
    typeof showOverlay === 'boolean'
      ? showOverlay
      : localSettings.liveTranslateOverlayEnabled !== false;

  const tab = targetTabId
    ? (await chrome.tabs.get(targetTabId).catch(() => null)) || (await getCurrentActiveTab())
    : await getCurrentActiveTab();

  if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) {
    const errMsg = 'Switch to your YouTube, Zoom Web, Google Meet, or GoToMeeting tab before starting Live Translate.';
    await appendActivityLog('warning', errMsg, course.name);
    notifyUiStateChanged();
    return { ok: false, error: errMsg };
  }

  const detectedPlatform = platform || detectMeetingPlatform(tab.url);
  const meetingCtx = deriveMeetingContext(tab.url, tab.title || '', meetingTitle, detectedPlatform);
  // Inject caption watcher across all same-tab iframes on LMS/meeting pages (YouTube stays top-frame)
  const preferAllFrames = detectedPlatform?.id !== 'youtube';

  if (clearPrevious !== false) {
    await clearLiveTranslateBuffer();
  }

  try {
    const { injections, usedAllFrames } = await executeCaptionScriptOnTab(tab.id, {
      func: startMeetingCaptionWatcher,
      args: [detectedPlatform?.id || null, { liveTranslate: true }],
      preferAllFrames,
      timeoutMs: 8000
    });
    const frameResults = (injections || []).map((entry) => entry?.result).filter(Boolean);
    const started = frameResults.find((r) => r.ok) || frameResults[0];
    if (!started?.ok) {
      throw new Error(started?.error || 'Could not initialize Live Translate caption observer.');
    }

    const ccStatuses = frameResults.map((r) => r.ccStatus).filter(Boolean);
    const ccStatus = ccStatuses.includes('already-on')
      ? 'already-on'
      : ccStatuses.includes('auto-enabled')
        ? 'auto-enabled'
        : 'unavailable';
    const hasInitialLines = frameResults.some((r) => (r.initialLines || 0) > 0);
    const initialSourceMode = hasInitialLines
      ? 'cc-active'
      : audioFallbackEnabled
        ? 'cc-probing'
        : 'cc-active';

    clearLiveTranslateProbeTimer();
    offscreenTranslatorBlocked = false;
    topFrameTranslatorBlocked = false;
    await stopLiveTranslateAudioStream({ closeOffscreen: true });
    liveTranslateRateLimitUntil = 0;

    await setLiveTranslateSession({
      state: 'running',
      tabId: tab.id,
      courseId: course.id,
      startedAt: new Date().toISOString(),
      meetingTitle: meetingCtx.meetingTitle,
      platform: detectedPlatform || { id: started.platformId || 'generic', label: meetingCtx.platformLabel },
      engine: engine === 'gemini-batch' ? 'gemini-batch' : 'on-device',
      exportMode: exportMode === 'zh-only' ? 'zh-only' : 'bilingual',
      audioFallbackEnabled: Boolean(audioFallbackEnabled),
      lastCaptionAt: hasInitialLines ? new Date().toISOString() : null,
      ccStatus,
      sourceMode: initialSourceMode,
      silentChunksSkipped: 0,
      audioChunksSent: 0,
      fallbackNotice: null,
      injectedAllFrames: usedAllFrames,
      overlayVisible: Boolean(shouldShowOverlay),
      overlayTabId: shouldShowOverlay ? tab.id : null
    });

    if (shouldShowOverlay) {
      await ensureOverlayMountedOnTab(tab.id, { visible: true });
    }

    await refreshExtensionBadge();

    if (initialSourceMode === 'cc-probing') {
      const probeMs = ccStatus === 'unavailable' ? CC_PROBE_UNAVAILABLE_MS : CC_PROBE_GRACE_MS;
      liveTranslateProbeTimer = setTimeout(() => {
        maybeActivateLiveTranslateAudioFallback().catch(() => {});
      }, probeMs);
    }

    await appendActivityLog(
      'info',
      `Started Live Translate (EN -> 繁體中文, ${engine === 'gemini-batch' ? 'Gemini batch fallback' : 'on-device'}, CC: ${ccStatus}) for "${meetingCtx.meetingTitle}".`,
      course.name
    );
    notifyUiStateChanged();
    return {
      ok: true,
      ccStatus,
      sourceMode: initialSourceMode,
      platform: meetingCtx.platformLabel,
      meetingTitle: meetingCtx.meetingTitle
    };
  } catch (err) {
    const msg = err?.message || String(err);
    await appendActivityLog('error', `Failed starting Live Translate: ${msg}`, course.name);
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

async function handleStopLiveTranslate({ reason = 'user' } = {}) {
  const session = await getLiveTranslateSession();
  clearLiveTranslateProbeTimer();
  offscreenTranslatorActive = false;
  await chrome.runtime
    .sendMessage({ target: 'offscreen', type: 'OFFSCREEN_DESTROY_TRANSLATOR' })
    .catch(() => {});
  await stopLiveTranslateAudioStream({ closeOffscreen: true });

  const preservedOverlayTabId = session.overlayVisible ? (session.overlayTabId || session.tabId || null) : null;

  if (session.state !== 'running') {
    await setLiveTranslateSession({
      state: 'idle',
      tabId: null,
      startedAt: null,
      sourceMode: 'idle',
      ccStatus: null,
      fallbackNotice: null,
      injectedAllFrames: false,
      overlayVisible: Boolean(session.overlayVisible && preservedOverlayTabId),
      overlayTabId: preservedOverlayTabId
    });
    await pushOverlayStateToTab(preservedOverlayTabId);
    await refreshExtensionBadge();
    return { ok: true, bufferCount: (await getLiveTranslateBuffer()).length };
  }

  await setLiveTranslateSession({ state: 'stopping' });
  await pushOverlayStateToTab(preservedOverlayTabId);
  notifyUiStateChanged();

  if (session.tabId) {
    try {
      const preferAllFrames =
        typeof session.injectedAllFrames === 'boolean'
          ? session.injectedAllFrames
          : isKnownMeetingPlatformId(session.platform?.id);
      const { injections } = await executeCaptionScriptOnTab(session.tabId, {
        func: stopAndCollectMeetingCaptions,
        preferAllFrames,
        timeoutMs: 5000
      });
      // Capture any remaining uncommitted text if caption watcher held entries that were not committed yet
      for (const inj of injections || []) {
        const res = inj?.result;
        if (res?.ok && Array.isArray(res.entries) && res.entries.length > 0) {
          const currentBuf = await getLiveTranslateBuffer();
          if (currentBuf.length === 0) {
            for (const entry of res.entries) {
              await appendLiveTranslateEntry({
                timestamp: entry.timestamp,
                speaker: entry.speaker,
                en: entry.text,
                zhHant: ''
              });
            }
          }
        }
      }
    } catch {
      // Tab may have closed mid-meeting — buffer already persisted safely in storage.local!
    }
  }

  // IMPORTANT: Intentionally preserve liveTranslateBuffer so user can inspect, switch modes, and export .txt!
  await setLiveTranslateSession({
    state: 'idle',
    tabId: null,
    startedAt: null,
    sourceMode: 'idle',
    ccStatus: null,
    fallbackNotice: null,
    injectedAllFrames: false,
    overlayVisible: Boolean(session.overlayVisible && preservedOverlayTabId),
    overlayTabId: preservedOverlayTabId
  });
  await pushOverlayStateToTab(preservedOverlayTabId);
  await refreshExtensionBadge();

  const buffer = await getLiveTranslateBuffer();
  const courses = await getCourses();
  const course = courses.find((c) => c.id === session.courseId) || (await resolveActiveCourse());
  const reasonSuffix = reason && reason !== 'user' ? ` (${reason})` : '';
  await appendActivityLog(
    'info',
    `Stopped Live Translate${reasonSuffix} — ${buffer.length} line(s) retained safely in buffer for .txt export.`,
    course?.name || ''
  );
  notifyUiStateChanged();
  return { ok: true, bufferCount: buffer.length };
}

async function handleExportLiveTranslateTxt({ mode = null } = {}) {
  const initialBuffer = await getLiveTranslateBuffer();
  if (initialBuffer.some((it) => it?.en && !it.zhHant) && activeSidePanelPorts.size === 0) {
    await drainBackgroundLiveTranslateQueue({ forceBatchEvenIfPanelOpen: true });
  }

  const [buffer, session, course] = await Promise.all([
    getLiveTranslateBuffer(),
    getLiveTranslateSession(),
    resolveActiveCourse()
  ]);

  if (!buffer.length) {
    return { ok: false, error: 'Translation buffer is empty. Start Live Translate on a meeting first.' };
  }

  const effectiveCourse = course || { id: 'default', name: 'General' };
  const resolvedMode = mode === 'zh-only' || mode === 'bilingual' ? mode : session.exportMode || 'bilingual';
  const resolvedTitle = session.meetingTitle || 'Meeting Live Translate';

  const txtContent = formatTranslatedTxt(buffer, {
    mode: resolvedMode,
    meetingTitle: resolvedTitle,
    courseName: effectiveCourse.name
  });

  const safeCourse = sanitizeFolderName(effectiveCourse.name);
  const safeTitle = sanitizeFolderName(resolvedTitle).slice(0, 60) || 'Meeting';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const suffix = resolvedMode === 'zh-only' ? 'zh-Hant' : 'bilingual';
  const filename = `${safeTitle}-${suffix}-${stamp}.txt`;
  const relativePath = `Courses/${safeCourse}/${filename}`;

  const utf8Bytes = new TextEncoder().encode(txtContent);
  const base64Txt = arrayBufferToBase64(utf8Bytes.buffer);
  const dataUrl = `data:text/plain;charset=utf-8;base64,${base64Txt}`;

  const downloadId = await downloadToCourseSubfolder({
    url: dataUrl,
    relativePath
  });

  await addRecentDownload({
    downloadId,
    courseId: effectiveCourse.id,
    courseName: effectiveCourse.name,
    filename,
    relativePath,
    url: '',
    finalUrl: '',
    mime: 'text/plain',
    timestamp: new Date().toISOString(),
    syncedToDrive: false,
    syncedToNotebook: false,
    syncStatus: 'local-only',
    syncMessage: `Live Translate (${buffer.length} lines) — Downloads/${relativePath}`
  });

  await appendActivityLog(
    'success',
    `Exported ${buffer.length} translated line(s) (UTF-8 BOM .txt) to Downloads/${relativePath}.`,
    effectiveCourse.name
  );
  notifyUiStateChanged();
  return {
    ok: true,
    downloadId,
    filename,
    relativePath,
    lineCount: buffer.length
  };
}

const CAPTURE_RETRY_ALARM_NAME = 'cpd-capture-queue-retry';
const CAPTURE_MIN_GAP_MS = 550;
const CAPTURE_24H_FALLBACK_MS = 24 * 60 * 60 * 1000;
const SW_KEEPALIVE_INTERVAL_MS = 20000;

let captureSeq = 0;
let lastCaptureCompletedAt = 0;
let captureSerializerChain = Promise.resolve();
let captureQueueBusy = false;
let activeCaptureQueuePromise = null;
let captureQueuePendingRescan = { active: false, manual: false };
const activeDriveOcrIds = new Set();
const activeDriveUploadIds = new Set();
let batchDriveOcrBusy = false;

function getActiveCaptureIds() {
  return [...activeDriveOcrIds, ...activeDriveUploadIds];
}

async function ensureCourseDriveFolderReady(course) {
  if (!course || course.driveFolderId) return course;
  try {
    const workspace = await ensureCourseDriveWorkspace(course.name);
    const updated = await updateCourse(course.id, {
      driveFolderId: workspace.driveFolderId || course.driveFolderId || null,
      docId: workspace.docId || course.docId || null
    });
    return updated || { ...course, ...workspace };
  } catch {
    return course;
  }
}

function notifyCaptureQueueUpdated() {
  try {
    Promise.resolve(chrome.runtime.sendMessage({ type: 'CAPTURE_QUEUE_UPDATED' })).catch(() => {});
  } catch {
    // ignore when no UI surface is open
  }
  notifyUiStateChanged();
}

async function withServiceWorkerKeepalive(asyncFn) {
  const timerId = setInterval(() => {
    chrome.storage?.local?.get?.('localSettings').catch(() => {});
  }, SW_KEEPALIVE_INTERVAL_MS);
  try {
    return await asyncFn();
  } finally {
    clearInterval(timerId);
  }
}

async function captureTabPngSerialized(windowId) {
  const run = async () => {
    const testMode = await getTestMode().catch(() => ({ enabled: false }));
    const minGapMs = testMode?.enabled && !testMode?.enforceCapturePace ? 0 : CAPTURE_MIN_GAP_MS;
    const elapsed = Date.now() - lastCaptureCompletedAt;
    if (minGapMs > 0 && elapsed < minGapMs) {
      await new Promise((r) => setTimeout(r, minGapMs - elapsed));
    }

    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      lastCaptureCompletedAt = Date.now();
      return dataUrl;
    } catch (err) {
      if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(err?.message || '')) {
        const retryWaitMs = testMode?.enabled && !testMode?.enforceCapturePace ? 25 : 600;
        await new Promise((r) => setTimeout(r, retryWaitMs));
        const retryUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
        lastCaptureCompletedAt = Date.now();
        return retryUrl;
      }
      throw err;
    }
  };

  const next = captureSerializerChain.then(run, run);
  captureSerializerChain = next.catch(() => {});
  return next;
}

async function syncCaptureQueueAlarm() {
  if (!chrome.alarms?.create) return;
  try {
    const [settings, items] = await Promise.all([
      getLocalSettings(),
      listCaptureMetadata({ includeCompleted: false })
    ]);
    if (settings.captureQueueMode !== 'auto-process') {
      await chrome.alarms.clear(CAPTURE_RETRY_ALARM_NAME).catch(() => {});
      return;
    }
    const retryTimes = items
      .filter((it) => it.status === 'queued' && it.nextRetryAt)
      .map((it) => Date.parse(it.nextRetryAt))
      .filter((ms) => Number.isFinite(ms));

    if (retryTimes.length === 0) {
      await chrome.alarms.clear(CAPTURE_RETRY_ALARM_NAME).catch(() => {});
      return;
    }

    const earliest = Math.min(...retryTimes);
    await chrome.alarms.create(CAPTURE_RETRY_ALARM_NAME, {
      when: Math.max(Date.now() + 1000, earliest)
    });
  } catch {
    // ignore alarm scheduling errors
  }
}

async function runDriveOcrForCaptureItem(item, base64Png, course, reasonCode = 'MANUAL_DRIVE_OCR') {
  const pngBuffer = base64ToArrayBuffer(base64Png);
  const pngFilename = `slide-capture-${Date.now()}.png`;
  const dataUrl = `data:image/png;base64,${base64Png}`;
  const cloudReady = await canCallGoogleWorkspace();

  let ocrText = '';
  let driveFile = null;
  let notebookPngUploaded = false;
  let localRelativePath = null;

  if (cloudReady) {
    if (course.driveFolderId) {
      driveFile = await uploadFileToCourseFolder(
        course.driveFolderId,
        pngFilename,
        'image/png',
        pngBuffer
      );
    }
    if (course.notebookId) {
      const nbUpload = await uploadBinarySourceToNotebook(
        course.notebookId,
        pngFilename,
        'image/png',
        pngBuffer
      );
      notebookPngUploaded = Boolean(nbUpload?.ok);
    }
    ocrText = await runDriveBuiltInOcr(pngBuffer, course.driveFolderId);
  } else {
    const safeCourse = sanitizeFolderName(course.name);
    localRelativePath = `Courses/${safeCourse}/${pngFilename}`;
    const downloadId = await downloadToCourseSubfolder({
      url: dataUrl,
      relativePath: localRelativePath
    });
    await addRecentDownload({
      downloadId,
      courseId: course.id,
      courseName: course.name,
      filename: pngFilename,
      relativePath: localRelativePath,
      url: dataUrl,
      finalUrl: dataUrl,
      mime: 'image/png',
      timestamp: new Date().toISOString(),
      syncedToDrive: false,
      syncedToNotebook: false,
      syncStatus: 'ready',
      syncMessage: `Saved to Downloads/${localRelativePath}`
    });
    ocrText =
      `Local Mode: Saved raw screenshot to Downloads/${localRelativePath}. ` +
      `Sign in with Google to run Drive Built-in OCR automatically.`;
  }

  const pageTitle = item.pageTitle || 'Course Screen';
  const pageUrl = item.pageUrl || '';
  const { lectureKey: derivedKey, lectureTitle: derivedTitle } = deriveLectureContext(
    pageUrl,
    pageTitle,
    course.name
  );
  const lectureKey = item.lectureKey || derivedKey;
  const lectureTitle = item.lectureTitle || derivedTitle;
  const lectureState = await getCourseLectureState(course.id);
  const nextCaptureNum = (lectureState.screenCaptureCounts[lectureKey] || 0) + 1;

  const fallbackMarkdown = [
    `### Google Drive OCR Capture (${reasonCode})`,
    `- Source Page: ${pageTitle} (${pageUrl})`,
    driveFile?.webViewLink
      ? `- Saved Raw PNG in Drive: [${pngFilename}](${driveFile.webViewLink})`
      : `- Image File: \`${localRelativePath ? `Downloads/${localRelativePath}` : pngFilename}\``,
    notebookPngUploaded ? `- Added raw PNG diagram directly to NotebookLM sources.` : '',
    '',
    '#### Extracted OCR Text',
    ocrText
  ]
    .filter(Boolean)
    .join('\n');

  await updateCourseLectureState(course.id, {
    screenCaptureCounts: { [lectureKey]: nextCaptureNum }
  });

  const syncResult = await appendAndSyncCourseMarkdown(
    course,
    `Screen Capture #${nextCaptureNum} (Drive OCR Fallback)`,
    fallbackMarkdown,
    {
      lectureKey,
      lectureTitle,
      pageUrl
    }
  );

  if (reasonCode !== 'MANUAL_DRIVE_OCR') {
    const bannerMsg = getFallbackBannerMessage(reasonCode);
    await setBanner('rateLimitFallback', {
      visible: true,
      message: bannerMsg,
      reasonCode,
      timestamp: new Date().toISOString()
    });
    await appendActivityLog(
      'warning',
      `${bannerMsg}${localRelativePath ? ` Saved to Downloads/${localRelativePath}.` : ''} (Reason: ${reasonCode})`,
      course.name
    );
  } else {
    await appendActivityLog(
      'info',
      `Processed slide via Google Drive OCR${localRelativePath ? ` -> Downloads/${localRelativePath}` : ''}.`,
      course.name
    );
  }

  await completeCaptureAndPurgeBlob(item.id, { processedMode: 'drive-ocr' });
  notifyCaptureQueueUpdated();

  return {
    ok: true,
    mode: 'drive-ocr-fallback',
    reasonCode,
    pngFilename,
    driveFile,
    notebookPngUploaded,
    ocrText,
    markdown: fallbackMarkdown,
    syncResult
  };
}

/**
 * Stage 1 (Drive-first): Upload captured PNG immediately to the active course's Google Drive folder
 * (or save locally to Downloads if signed out), store driveFileId/driveWebViewLink, mark saved_to_drive,
 * and purge the heavy local PNG blob once confirmed. Does NOT call Gemini or Drive OCR automatically.
 */
async function saveCapturePngToDrive(captureId) {
  if (!captureId || activeDriveUploadIds.has(captureId)) {
    return { ok: true, busy: true };
  }
  activeDriveUploadIds.add(captureId);

  try {
    const fullItem = await getCaptureById(captureId);
    if (!fullItem) {
      return { ok: false, error: 'Capture queue item not found.' };
    }
    if (fullItem.driveFileId) {
      return {
        ok: true,
        alreadySaved: true,
        driveFileId: fullItem.driveFileId,
        driveWebViewLink: fullItem.driveWebViewLink || null
      };
    }
    if (!fullItem.imageBlob) {
      return { ok: false, error: 'Captured PNG blob missing from local queue.' };
    }

    const courses = await getCourses();
    let course = courses.find((c) => c.id === fullItem.courseId) || (await resolveActiveCourse());
    if (!course) {
      await updateCapture(fullItem.id, {
        status: 'queued',
        preProcessingStatus: null,
        lastError: 'Create or select a course before saving capture.'
      });
      notifyCaptureQueueUpdated();
      return { ok: false, error: 'Create or select a course before saving capture.' };
    }

    const cloudReady = await canCallGoogleWorkspace();
    try {
      if (cloudReady) {
        course = await ensureCourseDriveFolderReady(course);
      }

      const arrayBuffer = await fullItem.imageBlob.arrayBuffer();
      const pngFilename = fullItem.driveFilename || `slide-capture-${Date.now()}.png`;

      if (cloudReady && course.driveFolderId) {
        await updateCapture(fullItem.id, {
          status: 'processing',
          preProcessingStatus: fullItem.status || 'queued',
          nextRetryAt: null
        });
        notifyCaptureQueueUpdated();

        const driveFile = await withServiceWorkerKeepalive(() =>
          uploadFileToCourseFolder(course.driveFolderId, pngFilename, 'image/png', arrayBuffer)
        );
        if (!driveFile?.id) {
          throw new Error('Google Drive upload did not return a file ID.');
        }

        await updateCapture(fullItem.id, {
          status: 'saved_to_drive',
          driveFileId: driveFile.id,
          driveWebViewLink: driveFile.webViewLink || null,
          driveFilename: pngFilename,
          imageBlob: null,
          nextRetryAt: null,
          lastError: null,
          lastErrorCode: null,
          preProcessingStatus: null
        });
        await appendActivityLog(
          'success',
          `Saved screenshot PNG to Google Drive (${pngFilename}) — OCR pending.`,
          course.name
        );
        notifyCaptureQueueUpdated();
        return { ok: true, mode: 'saved_to_drive', driveFile };
      }

      // Signed out fallback: save PNG locally to Downloads/Courses/<Course>/
      const base64Png = arrayBufferToBase64(arrayBuffer);
      const safeCourse = sanitizeFolderName(course.name);
      const localRelativePath = `Courses/${safeCourse}/${pngFilename}`;
      const dataUrl = `data:image/png;base64,${base64Png}`;
      const downloadId = await downloadToCourseSubfolder({
        url: dataUrl,
        relativePath: localRelativePath
      });
      await addRecentDownload({
        downloadId,
        courseId: course.id,
        courseName: course.name,
        filename: pngFilename,
        relativePath: localRelativePath,
        url: dataUrl,
        finalUrl: dataUrl,
        mime: 'image/png',
        timestamp: new Date().toISOString(),
        syncedToDrive: false,
        syncedToNotebook: false,
        syncStatus: 'ready',
        syncMessage: `Saved to Downloads/${localRelativePath}`
      });
      await updateCapture(fullItem.id, { localRelativePath });
      await completeCaptureAndPurgeBlob(fullItem.id, { processedMode: 'local-download' });
      await appendActivityLog(
        'info',
        `Saved screenshot PNG locally to Downloads/${localRelativePath} (sign in to Google to upload to Drive & run Drive OCR).`,
        course.name
      );
      notifyCaptureQueueUpdated();
      return { ok: true, mode: 'local-download', localRelativePath, downloadId };
    } catch (err) {
      const msg = err?.message || String(err);
      await updateCapture(fullItem.id, {
        status: 'queued',
        preProcessingStatus: null,
        lastError: msg,
        lastErrorCode: 'DRIVE_UPLOAD_ERROR'
      });
      await appendActivityLog(
        'warning',
        `Failed saving PNG to Drive (${fullItem.pageTitle}): ${msg}`,
        course.name
      );
      notifyCaptureQueueUpdated();
      return { ok: false, error: msg };
    }
  } finally {
    activeDriveUploadIds.delete(captureId);
  }
}

/**
 * Instant Zero-Latency Capture (Stage 1): saves visible tab PNG Blob to IndexedDB immediately,
 * then uploads the raw PNG to Google Drive in the background (no Gemini or OCR on capture).
 */
async function handleCaptureScreen(targetTab = null) {
  const course = await resolveActiveCourse();
  if (!course) {
    return { ok: false, error: 'Create or select a course before capturing a screen.' };
  }

  const tab = targetTab || (await getCurrentActiveTab());
  if (!tab?.windowId) {
    return { ok: false, error: 'No active browser window available to capture.' };
  }

  try {
    const dataUrl = await captureTabPngSerialized(tab.windowId);
    const base64Png = String(dataUrl || '').split(',')[1];
    if (!base64Png) {
      throw new Error('captureVisibleTab returned empty PNG data.');
    }

    const pngBuffer = base64ToArrayBuffer(base64Png);
    const imageBlob = new Blob([pngBuffer], { type: 'image/png' });
    const pageTitle = tab.title || 'Course Screen';
    const pageUrl = tab.url || '';
    const { lectureKey, lectureTitle } = deriveLectureContext(pageUrl, pageTitle, course.name);

    captureSeq += 1;
    const captureId = `cap-${Date.now()}-${captureSeq}`;
    const pngFilename = `slide-capture-${Date.now()}-${captureSeq}.png`;

    const meta = await enqueueCapture({
      id: captureId,
      imageBlob,
      courseId: course.id,
      courseName: course.name,
      lectureKey,
      lectureTitle,
      pageTitle,
      pageUrl,
      driveFilename: pngFilename,
      capturedAt: new Date().toISOString(),
      status: 'queued',
      retryCount: 0,
      nextRetryAt: null
    });

    await appendActivityLog(
      'info',
      `Screenshot captured (${pageTitle}) — saving PNG to Google Drive...`,
      course.name
    );
    notifyCaptureQueueUpdated();

    // Stage 1: upload raw PNG to Drive immediately without calling Gemini or OCR
    saveCapturePngToDrive(captureId).catch(() => {});

    return {
      ok: true,
      queued: true,
      captureId,
      item: meta
    };
  } catch (err) {
    const msg = err?.message || String(err);
    await appendActivityLog('error', `Screen capture failed: ${msg}`, course.name);
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

async function processCaptureQueue({ manual = false, singleItemId = null } = {}) {
  if (captureQueueBusy) {
    captureQueuePendingRescan.active = true;
    if (manual) {
      captureQueuePendingRescan.manual = true;
      if (activeCaptureQueuePromise) {
        return activeCaptureQueuePromise;
      }
    }
    return { ok: true, busy: true };
  }

  // Set synchronously before any await so concurrent snapshot/UI polls never misread busy state
  captureQueueBusy = true;
  const runPromise = (async () => {
    const results = [];

    try {
      await recoverStuckProcessingCaptures({ staleMs: 0, excludeIds: getActiveCaptureIds() });
      const settings = await getLocalSettings();
      if (!manual && !singleItemId && settings.captureQueueMode !== 'auto-process') {
        await syncCaptureQueueAlarm();
        return { ok: true, skipped: true, results };
      }

      const allPending = await listCaptureMetadata({ includeCompleted: false });
      const now = Date.now();
      const eligible = allPending.filter((item) => {
        if (singleItemId) {
          return item.id === singleItemId && item.status !== 'completed' && item.hasImageBlob;
        }
        if (item.status === 'saved_to_drive') return false;
        if (manual) return (item.status === 'queued' || item.status === 'failed') && item.hasImageBlob;
        return (
          item.status === 'queued' &&
          item.hasImageBlob &&
          (!item.nextRetryAt || Date.parse(item.nextRetryAt) <= now)
        );
      });

      const courses = await getCourses();

      for (let idx = 0; idx < eligible.length; idx += 1) {
        const stub = eligible[idx];
        const prevStatus = stub.status || 'queued';
        let fullItem = null;
        let course = null;

        try {
          await updateCapture(stub.id, {
            status: 'processing',
            preProcessingStatus: prevStatus,
            nextRetryAt: null
          });
          notifyCaptureQueueUpdated();

          fullItem = await getCaptureById(stub.id);
          if (!fullItem || !fullItem.imageBlob) {
            await updateCapture(stub.id, {
              status: 'failed',
              preProcessingStatus: null,
              lastError: 'Captured PNG blob missing from local queue.',
              lastErrorCode: 'MISSING_BLOB'
            });
            notifyCaptureQueueUpdated();
            continue;
          }

          course = courses.find((c) => c.id === fullItem.courseId) || (await resolveActiveCourse());
          if (!course) {
            await updateCapture(stub.id, {
              status: prevStatus,
              preProcessingStatus: null,
              lastError: 'Create or select a course before processing capture.',
              lastErrorCode: 'NO_COURSE'
            });
            notifyCaptureQueueUpdated();
            continue;
          }

          const arrayBuffer = await fullItem.imageBlob.arrayBuffer();
          const base64Png = arrayBufferToBase64(arrayBuffer);

          const latestSettings = await getLocalSettings();
          if (latestSettings.forceDriveOcrMode) {
            const ocrRes = await withServiceWorkerKeepalive(() =>
              runDriveOcrForCaptureItem(fullItem, base64Png, course, 'FORCE_DRIVE_OCR')
            );
            results.push({ id: fullItem.id, ok: true, mode: 'drive-ocr', ...ocrRes });
            continue;
          }

          const markdown = await withServiceWorkerKeepalive(() =>
            analyzeScreenCapture(base64Png, {
              courseName: course.name,
              pageTitle: fullItem.pageTitle,
              timeoutMs: 45000,
              maxAttempts: 1
            })
          );

          await setBanner('rateLimitFallback', null);
          const { lectureKey: derivedKey, lectureTitle: derivedTitle } = deriveLectureContext(
            fullItem.pageUrl || '',
            fullItem.pageTitle || 'Course Screen',
            course.name
          );
          const lectureKey = fullItem.lectureKey || derivedKey;
          const lectureTitle = fullItem.lectureTitle || derivedTitle;
          const lectureState = await getCourseLectureState(course.id);
          const nextCaptureNum = (lectureState.screenCaptureCounts[lectureKey] || 0) + 1;

          await updateCourseLectureState(course.id, {
            screenCaptureCounts: { [lectureKey]: nextCaptureNum }
          });

          const syncResult = await appendAndSyncCourseMarkdown(
            course,
            `Screen Capture #${nextCaptureNum} (Gemini 3.8 Flash)`,
            markdown,
            {
              lectureKey,
              lectureTitle,
              pageUrl: fullItem.pageUrl || ''
            }
          );

          await completeCaptureAndPurgeBlob(fullItem.id, { processedMode: 'gemini' });
          await appendActivityLog(
            'success',
            `Processed queued slide via Gemini 3.8 Flash${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
            course.name
          );
          notifyCaptureQueueUpdated();
          results.push({ id: fullItem.id, ok: true, mode: 'gemini', markdown, syncResult });
        } catch (err) {
          const itemId = fullItem?.id || stub.id;
          const itemTitle = fullItem?.pageTitle || stub.pageTitle || 'Course Screen';
          const courseName = course?.name || stub.courseName || '';

          if (err instanceof GeminiFallbackError) {
            const isMissingKey = err.code === 'NO_API_KEY';
            const isTransient =
              err.code === 'HTTP_503' ||
              err.code === 'HTTP_429' ||
              err.code === 'HTTP_500' ||
              err.code === 'HTTP_502' ||
              err.code === 'HTTP_504' ||
              err.code === 'TIMEOUT' ||
              err.code === 'NETWORK';

            if (isTransient) {
              const ageMs = Date.now() - (Date.parse(fullItem?.capturedAt || stub.capturedAt || 0) || Date.now());
              const latestSettings = await getLocalSettings();
              if (
                fullItem &&
                course &&
                latestSettings.captureAutoFallbackAfter24h !== false &&
                ageMs >= CAPTURE_24H_FALLBACK_MS
              ) {
                try {
                  const arrBuf = await fullItem.imageBlob.arrayBuffer();
                  const b64 = arrayBufferToBase64(arrBuf);
                  const ocrRes = await withServiceWorkerKeepalive(() =>
                    runDriveOcrForCaptureItem(fullItem, b64, course, err.code)
                  );
                  results.push({ id: fullItem.id, ok: true, mode: 'drive-ocr-24h', ...ocrRes });
                  continue;
                } catch {
                  // fall through to retry/circuit-breaker
                }
              }

              const nextRetryCount = ((fullItem?.retryCount ?? stub.retryCount) || 0) + 1;
              const delayMs = computeBackoffDelayMs(nextRetryCount);
              const nextRetryAt = new Date(Date.now() + delayMs).toISOString();
              await updateCapture(itemId, {
                status: 'queued',
                preProcessingStatus: null,
                retryCount: nextRetryCount,
                nextRetryAt,
                lastError: err.message,
                lastErrorCode: err.code
              });

              // Batch circuit-breaker: reschedule remaining queued slides without incrementing their retryCount
              const remaining = eligible.slice(idx + 1);
              for (const rem of remaining) {
                if (rem.status === 'queued') {
                  await updateCapture(rem.id, {
                    nextRetryAt,
                    lastErrorCode: err.code
                  });
                }
              }

              await appendActivityLog(
                'warning',
                `Gemini unavailable (${err.code}) on "${itemTitle}" — paused batch and scheduled retry in ${Math.round(delayMs / 60000)}m${remaining.length > 0 ? ` (${remaining.length} remaining item(s) held)` : ''}.`,
                courseName
              );
              notifyCaptureQueueUpdated();
              results.push({ id: itemId, ok: false, queuedRetry: true, reasonCode: err.code, retryCount: nextRetryCount, nextRetryAt });
              break;
            }

            if (isMissingKey) {
              await updateCapture(itemId, {
                status: prevStatus === 'processing' ? 'queued' : prevStatus,
                preProcessingStatus: null,
                nextRetryAt: null,
                lastError: err.message,
                lastErrorCode: 'NO_API_KEY'
              });
              await appendActivityLog(
                'warning',
                `Slide "${itemTitle}" waiting in queue: add a Gemini API key or click Run Drive OCR.`,
                courseName
              );
              notifyCaptureQueueUpdated();
              results.push({ id: itemId, ok: false, queuedRetry: false, reasonCode: 'NO_API_KEY' });
              continue;
            }
          }

          const errMsg = err?.message || String(err);
          await updateCapture(itemId, {
            status: 'failed',
            preProcessingStatus: null,
            lastError: errMsg,
            lastErrorCode: 'FATAL'
          });
          await appendActivityLog('error', `Queued slide failed (${itemTitle}): ${errMsg}`, courseName);
          notifyCaptureQueueUpdated();
          results.push({ id: itemId, ok: false, error: errMsg });
        }
      }

      await syncCaptureQueueAlarm();
      return { ok: true, processedCount: results.length, results };
    } finally {
      captureQueueBusy = false;
      activeCaptureQueuePromise = null;
      if (captureQueuePendingRescan.active) {
        const followUpManual = captureQueuePendingRescan.manual;
        captureQueuePendingRescan = { active: false, manual: false };
        if (followUpManual) {
          await processCaptureQueue({ manual: true }).catch(() => {});
        } else {
          processCaptureQueue({ manual: false }).catch(() => {});
        }
      }
    }
  })();
  activeCaptureQueuePromise = runPromise;
  return runPromise;
}

/**
 * Stage 2 (On-Demand): Run Google Drive OCR on an existing Drive PNG (never re-uploads PNG)
 * or upload + OCR if the item only exists locally in IndexedDB.
 */
async function handleRunCaptureDriveOcr(captureId) {
  if (!captureId || activeDriveOcrIds.has(captureId)) {
    return { ok: true, busy: true };
  }
  activeDriveOcrIds.add(captureId);

  try {
    const fullItem = await getCaptureById(captureId);
    if (!fullItem) {
      return { ok: false, error: 'Capture queue item not found.' };
    }
    if (!fullItem.driveFileId && !fullItem.imageBlob) {
      return { ok: false, error: 'Capture image already processed or purged.' };
    }

    const courses = await getCourses();
    let course = courses.find((c) => c.id === fullItem.courseId) || (await resolveActiveCourse());
    if (!course) {
      return { ok: false, error: 'Create or select a course before running Drive OCR.' };
    }

    const prevStatus = fullItem.driveFileId
      ? 'saved_to_drive'
      : fullItem.status === 'processing'
        ? fullItem.preProcessingStatus || 'queued'
        : fullItem.status || 'queued';

    await updateCapture(fullItem.id, {
      status: 'processing',
      preProcessingStatus: prevStatus,
      nextRetryAt: null
    });
    notifyCaptureQueueUpdated();

    try {
      if (fullItem.driveFileId) {
        const cloudReady = await canCallGoogleWorkspace();
        if (!cloudReady) {
          throw new Error('Sign in with Google to run Drive OCR on this saved Drive PNG.');
        }

        const ocrText = await withServiceWorkerKeepalive(() =>
          runDriveBuiltInOcrForFileId(fullItem.driveFileId, course.driveFolderId)
        );

        const pageTitle = fullItem.pageTitle || 'Course Screen';
        const pageUrl = fullItem.pageUrl || '';
        const { lectureKey: derivedKey, lectureTitle: derivedTitle } = deriveLectureContext(
          pageUrl,
          pageTitle,
          course.name
        );
        const lectureKey = fullItem.lectureKey || derivedKey;
        const lectureTitle = fullItem.lectureTitle || derivedTitle;
        const lectureState = await getCourseLectureState(course.id);
        const nextCaptureNum = (lectureState.screenCaptureCounts[lectureKey] || 0) + 1;
        const pngFilename = fullItem.driveFilename || `slide-capture-${Date.now()}.png`;
        const driveLink =
          fullItem.driveWebViewLink ||
          `https://drive.google.com/file/d/${encodeURIComponent(fullItem.driveFileId)}/view`;

        const ocrMarkdown = [
          `### Google Drive OCR Capture (Drive PNG)`,
          `- Source Page: ${pageTitle} (${pageUrl})`,
          `- Saved Raw PNG in Drive: [${pngFilename}](${driveLink})`,
          '',
          '#### Extracted OCR Text',
          ocrText
        ]
          .filter(Boolean)
          .join('\n');

        await updateCourseLectureState(course.id, {
          screenCaptureCounts: { [lectureKey]: nextCaptureNum }
        });

        const syncResult = await appendAndSyncCourseMarkdown(
          course,
          `Screen Capture #${nextCaptureNum} (Drive OCR)`,
          ocrMarkdown,
          {
            lectureKey,
            lectureTitle,
            pageUrl
          }
        );

        await completeCaptureAndPurgeBlob(fullItem.id, { processedMode: 'drive-ocr' });
        await appendActivityLog(
          'success',
          `Ran Drive OCR on "${pngFilename}"${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
          course.name
        );
        notifyCaptureQueueUpdated();
        await syncCaptureQueueAlarm();

        return {
          ok: true,
          mode: 'drive-ocr',
          ocrText,
          markdown: ocrMarkdown,
          syncResult
        };
      }

      const arrayBuffer = await fullItem.imageBlob.arrayBuffer();
      const base64Png = arrayBufferToBase64(arrayBuffer);
      const res = await withServiceWorkerKeepalive(() =>
        runDriveOcrForCaptureItem(fullItem, base64Png, course, 'MANUAL_DRIVE_OCR')
      );
      await syncCaptureQueueAlarm();
      return res;
    } catch (err) {
      const msg = err?.message || String(err);
      await updateCapture(fullItem.id, {
        status: prevStatus,
        preProcessingStatus: null,
        lastError: msg,
        lastErrorCode: 'DRIVE_OCR_ERROR'
      });
      await appendActivityLog('warning', `Drive OCR failed (${fullItem.pageTitle}): ${msg}`, course.name);
      notifyCaptureQueueUpdated();
      return { ok: false, error: msg };
    }
  } finally {
    activeDriveOcrIds.delete(captureId);
  }
}

/**
 * Stage 2 Batch: Run Drive OCR sequentially across all saved_to_drive (or pending local) slides.
 */
async function runBatchDriveOcr() {
  if (batchDriveOcrBusy) {
    return { ok: true, busy: true };
  }
  batchDriveOcrBusy = true;

  const results = [];
  try {
    await recoverStuckProcessingCaptures({ staleMs: 0, excludeIds: getActiveCaptureIds() });
    const [allPending, cloudReady] = await Promise.all([
      listCaptureMetadata({ includeCompleted: false }),
      canCallGoogleWorkspace()
    ]);

    const targets = allPending.filter(
      (it) =>
        it.status === 'saved_to_drive' ||
        (cloudReady && it.status === 'queued' && it.hasImageBlob)
    );

    for (const stub of targets) {
      const res = await handleRunCaptureDriveOcr(stub.id);
      results.push({ id: stub.id, ...res });
      if (!res?.ok && /\b(429|500|502|503|504)\b|network|fetch|timed out|sign in/i.test(res?.error || '')) {
        await appendActivityLog('warning', `Paused batch Drive OCR: ${res.error}`);
        break;
      }
    }
    return { ok: true, processedCount: results.length, results };
  } finally {
    batchDriveOcrBusy = false;
  }
}

/**
 * Verify and upload raw bytes for a material file (from URL fetch, file:// fetch, or drag-and-drop).
 */
async function verifyBytesAndUpload({ course, filename, mimeType, arrayBuffer, downloadId = null }) {
  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    throw new Error('Material file is empty (0 bytes).');
  }

  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.pdf')) {
    const header = new Uint8Array(arrayBuffer.slice(0, 4));
    const magic = String.fromCharCode(...header);
    if (magic !== '%PDF') {
      throw new Error(`Invalid PDF header ("${magic}"); likely blocked by an LMS login redirect.`);
    }
  }

  const cloudReady = await canCallGoogleWorkspace();
  if (!cloudReady) {
    throw new Error('Sign in with Google (or enable Mock Workspace in test mode) to upload materials to Drive & NotebookLM.');
  }

  let driveResult = null;
  let notebookResult = null;

  if (course.driveFolderId) {
    driveResult = await uploadFileToCourseFolder(course.driveFolderId, filename, mimeType, arrayBuffer);
  }
  if (course.notebookId) {
    notebookResult = await uploadBinarySourceToNotebook(course.notebookId, filename, mimeType, arrayBuffer);
  }

  if (downloadId !== null) {
    await updateRecentDownload(downloadId, {
      syncedToDrive: Boolean(driveResult),
      syncedToNotebook: Boolean(notebookResult?.ok),
      syncStatus: 'synced',
      syncMessage: `Uploaded (${arrayBuffer.byteLength} bytes)`
    });
  }

  await setBanner('downloadUploadPrompt', null);
  await appendActivityLog(
    'success',
    `Uploaded "${filename}" (${arrayBuffer.byteLength} bytes) to Drive & NotebookLM.`,
    course.name
  );
  notifyUiStateChanged();

  return { ok: true, filename, byteLength: arrayBuffer.byteLength, driveResult, notebookResult };
}

/**
 * Edge Case 4B: Read bytes safely for a downloaded course file without uploading HTML login walls.
 */
async function handleSyncDownloadedMaterial(downloadId) {
  const course = await resolveActiveCourse();
  if (!course) {
    return { ok: false, error: 'Select a course first.' };
  }

  const recent = await getRecentDownloads();
  const tracked = recent.find((d) => d.downloadId === downloadId);
  const [downloadItem] = await chrome.downloads.search({ id: downloadId });

  const filename = sanitizeDownloadBasename(
    tracked?.filename || downloadItem?.filename || `material-${downloadId}`
  );
  const mimeType = tracked?.mime || downloadItem?.mime || 'application/octet-stream';
  const candidateUrl = tracked?.finalUrl || downloadItem?.finalUrl || tracked?.url || downloadItem?.url || '';

  let verifiedBuffer = null;
  let failureReason = '';

  // Step A: Authenticated cookie-preserving fetch when HTTP(S)/data URL is usable
  if (candidateUrl && (candidateUrl.startsWith('http://') || candidateUrl.startsWith('https://') || candidateUrl.startsWith('data:'))) {
    try {
      const resp = await fetch(candidateUrl, { credentials: 'include' });
      if (!resp.ok) {
        failureReason = `HTTP ${resp.status} while reading download URL`;
      } else {
        const respCt = (resp.headers.get('content-type') || '').toLowerCase();
        const expectsBinary = /\.(pdf|pptx?|docx?|xlsx?|zip|png|jpe?g|webm)$/i.test(filename);
        if (expectsBinary && respCt.includes('text/html')) {
          failureReason = 'LMS returned an HTML login page instead of the file.';
        } else {
          const buf = await resp.arrayBuffer();
          if (filename.toLowerCase().endsWith('.pdf')) {
            const sig = String.fromCharCode(...new Uint8Array(buf.slice(0, 4)));
            if (sig === '%PDF') {
              verifiedBuffer = buf;
            } else {
              failureReason = 'Downloaded URL did not return valid PDF bytes.';
            }
          } else if (buf.byteLength > 0) {
            verifiedBuffer = buf;
          }
        }
      }
    } catch (err) {
      failureReason = err?.message || String(err);
    }
  }

  // Step B: Local file:// fallback if user granted "Allow access to file URLs"
  if (!verifiedBuffer && downloadItem?.filename) {
    try {
      const allowedFileAccess = await chrome.extension.isAllowedFileSchemeAccess();
      if (allowedFileAccess) {
        const normalized = downloadItem.filename.replace(/\\/g, '/');
        const fileUrl = normalized.startsWith('/') ? `file://${encodeURI(normalized)}` : `file:///${encodeURI(normalized)}`;
        const resp = await fetch(fileUrl);
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          if (buf.byteLength > 0) {
            verifiedBuffer = buf;
          }
        }
      }
    } catch {
      // Fall through to drag-and-drop prompt
    }
  }

  if (!verifiedBuffer) {
    const promptMsg =
      `Cannot read bytes automatically for "${filename}" (${failureReason || 'authenticated LMS download'}). Drag & drop "${filename}" into the Side Panel drop zone below to upload safely.`;
    await updateRecentDownload(downloadId, {
      syncStatus: 'needs-drop',
      syncMessage: promptMsg
    });
    await setBanner('downloadUploadPrompt', {
      visible: true,
      downloadId,
      filename,
      message: promptMsg
    });
    await appendActivityLog('warning', promptMsg, course.name);
    notifyUiStateChanged();
    return { ok: false, needsManualFileDrop: true, filename, error: promptMsg };
  }

  try {
    return await verifyBytesAndUpload({
      course,
      filename,
      mimeType,
      arrayBuffer: verifiedBuffer,
      downloadId
    });
  } catch (err) {
    const msg = err?.message || String(err);
    await updateRecentDownload(downloadId, { syncStatus: 'error', syncMessage: msg });
    await appendActivityLog('error', `Upload failed for "${filename}": ${msg}`, course.name);
    notifyUiStateChanged();
    return { ok: false, error: msg };
  }
}

async function buildUiStateSnapshot() {
  if (!captureQueueBusy) {
    await recoverStuckProcessingCaptures({ staleMs: 0, excludeIds: getActiveCaptureIds() }).catch(() => {});
  }

  const [
    courses,
    settings,
    oauthProfile,
    recordingSession,
    meetingCcSession,
    tier1bCaptionSession,
    screenRecordingSession,
    liveTranslateSession,
    liveTranslateBuffer,
    banners,
    recentDownloads,
    activityLog,
    captureQueue,
    meetingAudioQueue,
    testMode,
    activeTab
  ] = await Promise.all([
    getCourses(),
    getLocalSettings(),
    getOAuthProfile(),
    getRecordingSession(),
    getMeetingCcSession(),
    getTier1bCaptionSession(),
    getScreenRecordingSession(),
    getLiveTranslateSession(),
    getLiveTranslateBuffer(),
    getBanners(),
    getRecentDownloads(),
    getActivityLog(),
    listCaptureMetadata({ includeCompleted: false }),
    listMeetingAudioMetadata({ includeCompleted: false }),
    getTestMode(),
    getCurrentActiveTab()
  ]);

  const activeCourse =
    courses.find((c) => c.id === settings.activeCourseId) || courses[0] || null;
  const activeNotesPreview = activeCourse
    ? await getCourseMarkdownCache(activeCourse.id)
    : '';
  const overrides = await getTabOverrides();
  const hasManualOverride = Boolean(activeTab?.id && overrides[String(activeTab.id)]);
  const autoMatched = Boolean(
    activeTab?.url && activeCourse && matchCourseForUrl(activeTab.url, [activeCourse])
  );

  // Auto-flush overflow (>5) or error logs to Downloads/EVAL/activity-log-YYYY-MM-DD.log
  const latestErr = activityLog.find((it) => it?.level === 'error');
  const hasNewError = Boolean(latestErr && latestErr.id !== lastEvalFlushedErrorId);
  const hasOverflowBatch = activityLog.length > 5 && activityLog.length - lastEvalFlushedCount >= 10;
  if (hasNewError || hasOverflowBatch) {
    if (latestErr) lastEvalFlushedErrorId = latestErr.id;
    lastEvalFlushedCount = activityLog.length;
    exportEvalLogsToDisk(activityLog, { includeVisible: hasNewError }).catch(() => {});
  }

  return {
    courses,
    settings: {
      hasGeminiApiKey: Boolean(settings.geminiApiKey?.trim()),
      maskedGeminiKey: settings.geminiApiKey
        ? `${settings.geminiApiKey.slice(0, 4)}...${settings.geminiApiKey.slice(-4)}`
        : '',
      forceDriveOcrMode: settings.forceDriveOcrMode,
      captureQueueMode: settings.captureQueueMode === 'auto-process' ? 'auto-process' : 'capture-only',
      captureAutoFallbackAfter24h: settings.captureAutoFallbackAfter24h !== false,
      autoRouteDownloads: settings.autoRouteDownloads,
      activeCourseId: activeCourse?.id || null,
      liveTranslateOverlayEnabled: settings.liveTranslateOverlayEnabled !== false,
      localWhisperUrl: normalizeWhisperBaseUrl(settings.localWhisperUrl),
      meetingAudioTextSummary: Boolean(settings.meetingAudioTextSummary)
    },
    oauthProfile,
    oauthClientConfigured: isOAuthClientConfigured(),
    recordingSession,
    meetingCcSession,
    tier1bCaptionSession,
    screenRecordingSession,
    liveTranslateSession,
    liveTranslateBuffer,
    captureQueue,
    meetingAudioQueue,
    banners,
    recentDownloads,
    activityLog,
    activeNotesPreview,
    activeTab: activeTab
      ? {
          id: activeTab.id,
          url: activeTab.url || '',
          title: activeTab.title || '',
          suggestedUrlPattern: deriveDefaultUrlPattern(activeTab.url || ''),
          meetingPlatform: detectMeetingPlatform(activeTab.url || '')
        }
      : null,
    routingStatus: hasManualOverride
      ? 'manual'
      : autoMatched
        ? 'auto'
        : 'default',
    testMode: {
      enabled: testMode.enabled,
      simulateGemini429: testMode.simulateGemini429,
      simulateGemini200: testMode.simulateGemini200,
      mockGoogleWorkspace: testMode.mockGoogleWorkspace,
      mockAuditLogCount: (testMode.mockAuditLog || []).length
    }
  };
}

// ============================================================================
// Top-level synchronous MV3 event registrations
// ============================================================================

configureEntryPoint();

chrome.action.onClicked.addListener((tab) => {
  if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function' && tab?.windowId) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(() => {
  configureEntryPoint();
  refreshConnectionStatus().catch(() => {});
  recoverStuckProcessingCaptures({ staleMs: 0, excludeIds: getActiveCaptureIds() })
    .then(() => syncCaptureQueueAlarm())
    .catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  configureEntryPoint();
  refreshConnectionStatus().catch(() => {});
  recoverStuckProcessingCaptures({ staleMs: 0, excludeIds: getActiveCaptureIds() })
    .then(() => processCaptureQueue({ manual: false }))
    .catch(() => {});
  syncWhisperPollAlarm().catch(() => {});
});

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === CAPTURE_RETRY_ALARM_NAME) {
      processCaptureQueue({ manual: false }).catch(() => {});
    } else if (alarm?.name === WHISPER_POLL_ALARM_NAME) {
      pollWhisperJobs().catch(() => {});
    }
  });
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('online', () => {
    processCaptureQueue({ manual: false }).catch(() => {});
  });
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    await syncCourseForTab(tab);
    notifyUiStateChanged();
  } catch {
    // Tab may have closed before get()
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    if (tab?.active) {
      await syncCourseForTab(tab);
      notifyUiStateChanged();
    }
    if (changeInfo.status === 'complete' && tabId) {
      try {
        const ltSession = await getLiveTranslateSession();
        if (ltSession.state === 'running' && ltSession.tabId === tabId && ltSession.overlayVisible) {
          await ensureOverlayMountedOnTab(tabId, { visible: true });
        }
      } catch {
        // ignore overlay remount error
      }
    }
  }
});

chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  try {
    const tier1bSession = await getTier1bCaptionSession();
    if (tier1bSession.state === 'watching' && tier1bSession.tabId === closedTabId) {
      await handleStopTier1bCaptions({ reason: 'tab-closed' });
    }
    const ltSession = await getLiveTranslateSession();
    if (ltSession.state === 'running' && ltSession.tabId === closedTabId) {
      await handleStopLiveTranslate({ reason: 'tab-closed' });
    } else if (ltSession.overlayTabId === closedTabId) {
      await setLiveTranslateSession({ overlayVisible: false, overlayTabId: null });
      notifyUiStateChanged();
    }
  } catch {
    // ignore tab close cleanup errors
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port?.name !== 'cpd-sidepanel') return;
  activeSidePanelPorts.add(port);
  port.onDisconnect.addListener(() => {
    activeSidePanelPorts.delete(port);
    if (activeSidePanelPorts.size === 0) {
      (async () => {
        const tier1bSession = await getTier1bCaptionSession();
        if (tier1bSession.state === 'watching') {
          await handleStopTier1bCaptions({ reason: 'sidepanel-closed' });
        }
        const ltSession = await getLiveTranslateSession();
        if (ltSession.state === 'running' || liveTranslateAudioStreamActive) {
          if (ltSession.overlayVisible) {
            // Keep running seamlessly behind the closed Side Panel and drain in background
            await drainBackgroundLiveTranslateQueue();
          } else {
            await handleStopLiveTranslate({ reason: 'sidepanel-closed' });
          }
        }
      })().catch(() => {});
    }
  });
});

chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  // Synchronous fast-path: preserve exact Courses/<Course>/<file> path for extension-initiated
  // blob:/data: downloads (bare suggest() causes Chrome to discard filename and save as UUID in Downloads root)
  if (downloadItem.byExtensionId === chrome.runtime.id) {
    const planned = consumePlannedExtensionDownloadPath(downloadItem);
    if (planned?.relativePath) {
      suggest({
        filename: planned.relativePath,
        conflictAction: planned.conflictAction || 'uniquify'
      });
    } else {
      suggest();
    }
    return false;
  }

  (async () => {
    try {
      const settings = await getLocalSettings();
      if (!settings.autoRouteDownloads) {
        suggest();
        return;
      }

      const course = await resolveActiveCourse();
      if (!course) {
        suggest();
        return;
      }

      const safeCourse = sanitizeFolderName(course.name);
      const baseName = sanitizeDownloadBasename(downloadItem.filename || 'material');
      const relativePath = `Courses/${safeCourse}/${baseName}`;

      await addRecentDownload({
        downloadId: downloadItem.id,
        courseId: course.id,
        courseName: course.name,
        filename: baseName,
        relativePath,
        url: downloadItem.url || '',
        finalUrl: downloadItem.finalUrl || downloadItem.url || '',
        mime: downloadItem.mime || 'application/octet-stream',
        timestamp: new Date().toISOString(),
        syncedToDrive: false,
        syncedToNotebook: false,
        syncStatus: 'ready',
        syncMessage: `Saved to ${relativePath}`
      });

      await appendActivityLog('info', `Routed download to ${relativePath}`, course.name);
      suggest({ filename: relativePath, conflictAction: 'uniquify' });
      notifyUiStateChanged();
    } catch {
      suggest();
    }
  })();

  return true;
});

if (chrome.downloads?.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (
      activeScreenDownloadId !== null &&
      delta.id === activeScreenDownloadId &&
      (delta.state?.current === 'complete' || delta.state?.current === 'interrupted')
    ) {
      releaseScreenRecordingDownloadBlob().catch(() => {});
    }
  });
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  const targetTab = tab || (await getCurrentActiveTab());

  if (command === 'capture-screen') {
    await handleCaptureScreen(targetTab);
    return;
  }

  if (command === 'toggle-transcript') {
    const tier1bSession = await getTier1bCaptionSession();
    if (tier1bSession.state === 'watching') {
      await handleStopTier1bCaptions({ reason: 'shortcut-toggle' });
      return;
    }

    const session = await getRecordingSession();
    if (session.state === 'recording') {
      await handleStopTabAudio();
      return;
    }

    const banners = await getBanners();
    if (banners.captionFallback?.visible && targetTab?.id && banners.captionFallback.tabId === targetTab.id) {
      await handleStartTabAudio({ targetTabId: targetTab.id });
      return;
    }

    const res = await handleScrapeCaptions(targetTab);
    if (res.captionsUnavailable && targetTab?.windowId && chrome.sidePanel?.open) {
      chrome.sidePanel.open({ windowId: targetTab.windowId }).catch(() => {});
    }
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target === 'offscreen') return undefined;

  (async () => {
    try {
      switch (message?.type) {
        case 'GET_UI_STATE': {
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SELECT_COURSE': {
          const courses = await getCourses();
          const course = courses.find((c) => c.id === message.courseId);
          if (!course) {
            sendResponse({ ok: false, error: 'Course not found.' });
            break;
          }
          await saveLocalSettings({ activeCourseId: course.id });
          const activeTab = await getCurrentActiveTab();
          if (activeTab?.id && isRoutableTabUrl(activeTab.url)) {
            await setTabOverride(activeTab.id, getTabScopeKey(activeTab.url), course.id);
          }
          await appendActivityLog('info', `Switched active course to "${course.name}".`, course.name);
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'CREATE_COURSE': {
          const result = await handleCreateCourse(message.payload || {});
          sendResponse({ ...result, state: await buildUiStateSnapshot() });
          break;
        }
        case 'UPDATE_MANUAL_NOTEBOOK_URL': {
          const updated = await updateCourse(message.courseId, {
            notebookUrl: String(message.notebookUrl || '').trim() || null
          });
          notifyUiStateChanged();
          sendResponse({ ok: Boolean(updated), course: updated, state: await buildUiStateSnapshot() });
          break;
        }
        case 'DELETE_COURSE': {
          await deleteCourse(message.courseId);
          const remaining = await getCourses();
          await saveLocalSettings({ activeCourseId: remaining[0]?.id || null });
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SAVE_SETTINGS': {
          const patch = {};
          if (typeof message.geminiApiKey === 'string') {
            patch.geminiApiKey = message.geminiApiKey.trim();
          }
          if (typeof message.forceDriveOcrMode === 'boolean') {
            patch.forceDriveOcrMode = message.forceDriveOcrMode;
          }
          if (typeof message.autoRouteDownloads === 'boolean') {
            patch.autoRouteDownloads = message.autoRouteDownloads;
          }
          if (typeof message.liveTranslateOverlayEnabled === 'boolean') {
            patch.liveTranslateOverlayEnabled = message.liveTranslateOverlayEnabled;
          }
          if (message.captureQueueMode === 'capture-only' || message.captureQueueMode === 'auto-process') {
            patch.captureQueueMode = message.captureQueueMode;
          }
          if (typeof message.captureAutoFallbackAfter24h === 'boolean') {
            patch.captureAutoFallbackAfter24h = message.captureAutoFallbackAfter24h;
          }
          if (typeof message.localWhisperUrl === 'string') {
            patch.localWhisperUrl = normalizeWhisperBaseUrl(message.localWhisperUrl);
          }
          if (typeof message.meetingAudioTextSummary === 'boolean') {
            patch.meetingAudioTextSummary = message.meetingAudioTextSummary;
          }
          await saveLocalSettings(patch);
          await syncCaptureQueueAlarm();
          if (patch.captureQueueMode === 'auto-process') {
            processCaptureQueue({ manual: false }).catch(() => {});
          }
          await appendActivityLog('info', 'Updated extension settings.');
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SIGN_IN_GOOGLE': {
          const res = await signInWithGoogle();
          await appendActivityLog(
            res.ok ? 'success' : 'warning',
            res.ok ? `Signed in as ${res.profile.email}.` : res.message
          );
          notifyUiStateChanged();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SIGN_OUT_GOOGLE': {
          const res = await signOutGoogle();
          await appendActivityLog('info', 'Signed out of Google Workspace.');
          notifyUiStateChanged();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SCRAPE_CAPTIONS': {
          const res = await handleScrapeCaptions();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'TIER1B_CAPTION_LINE': {
          const res = await handleTier1bCaptionLine(message);
          sendResponse(res);
          break;
        }
        case 'STOP_TIER1B_CAPTIONS': {
          const res = await handleStopTier1bCaptions({ reason: 'user-stop' });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'START_TAB_AUDIO': {
          const res = await handleStartTabAudio({
            targetTabId: message.targetTabId || null,
            streamIdFromUi: message.streamIdFromUi || null,
            mode: 'lecture'
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'START_MEETING_AUDIO': {
          const res = await handleStartTabAudio({
            targetTabId: message.targetTabId || null,
            streamIdFromUi: message.streamIdFromUi || null,
            mode: 'meeting',
            meetingTitle: message.meetingTitle || '',
            platform: message.platform || null
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'STOP_TAB_AUDIO': {
          const res = await handleStopTabAudio();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'CHECK_LOCAL_WHISPER_HEALTH': {
          const res = await checkLocalWhisperHealth(message.url || null);
          sendResponse({ ok: true, health: res });
          break;
        }
        case 'TRANSCRIBE_MEETING_AUDIO_NOW': {
          const res = await submitMeetingAudioToWhisper(message.audioId);
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'DELETE_MEETING_AUDIO_ITEM': {
          await deleteMeetingAudio(message.audioId);
          await syncWhisperPollAlarm();
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'START_MEETING_CC': {
          const res = await handleStartMeetingCc({
            targetTabId: message.targetTabId || null,
            meetingTitle: message.meetingTitle || ''
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'STOP_MEETING_CC': {
          const res = await handleStopMeetingCc();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'START_SCREEN_RECORDING': {
          const res = await handleStartScreenRecording({
            targetTabId: message.targetTabId || null,
            captureMode: message.captureMode || 'video-audio',
            includeMic: Boolean(message.includeMic),
            generateAiSummary: Boolean(message.generateAiSummary),
            meetingTitle: message.meetingTitle || '',
            platform: message.platform || null
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'STOP_SCREEN_RECORDING':
        case 'OFFSCREEN_SCREEN_TRACK_ENDED': {
          const res = await handleStopScreenRecording();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'START_LIVE_TRANSLATE': {
          const res = await handleStartLiveTranslate({
            targetTabId: message.targetTabId || null,
            meetingTitle: message.meetingTitle || '',
            platform: message.platform || null,
            engine: message.engine || 'on-device',
            exportMode: message.exportMode || 'bilingual',
            audioFallbackEnabled: message.audioFallbackEnabled !== false,
            clearPrevious: message.clearPrevious !== false,
            showOverlay: typeof message.showOverlay === 'boolean' ? message.showOverlay : undefined
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'STOP_LIVE_TRANSLATE': {
          const res = await handleStopLiveTranslate({ reason: 'user' });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SET_LIVE_TRANSLATE_AUDIO_FALLBACK': {
          const enabled = Boolean(message.audioFallbackEnabled);
          await setLiveTranslateSession({ audioFallbackEnabled: enabled });
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'OFFSCREEN_LT_AUDIO_TRACK_ENDED': {
          await stopLiveTranslateAudioStream({ closeOffscreen: true });
          const ltSession = await getLiveTranslateSession();
          if (ltSession.state === 'running') {
            await setLiveTranslateSession({
              sourceMode: 'cc-active',
              fallbackNotice: 'Tab audio stream ended — still watching for captions.'
            });
            await refreshExtensionBadge();
            await pushOverlayStateToTab();
            notifyUiStateChanged();
          }
          sendResponse({ ok: true });
          break;
        }
        case 'MEETING_TRANSLATE_INTERIM': {
          await markLiveTranslateCaptionsDetected({ forceWrite: false });
          await pushOverlayInterimToTab({
            speaker: message.speaker || '',
            en: message.en || ''
          });
          sendResponse({ ok: true });
          break;
        }
        case 'MEETING_TRANSLATE_COMMIT': {
          // Guardrail 1: Persist finalized English utterance immediately in service-worker storage,
          // even when Side Panel is closed (zhHant: '' backfilled on reopen or before export).
          const entry = message.entry || {};
          const nextBuffer = await appendLiveTranslateEntry({
            id: entry.id,
            timestamp: entry.timestamp,
            speaker: entry.speaker,
            en: entry.en,
            zhHant: entry.zhHant || ''
          });
          await markLiveTranslateCaptionsDetected({ forceWrite: true });
          await pushOverlayStateToTab();
          notifyUiStateChanged();
          if (!entry.zhHant && activeSidePanelPorts.size === 0) {
            drainBackgroundLiveTranslateQueue().catch(() => {});
          }
          sendResponse({ ok: true, count: nextBuffer.length });
          break;
        }
        case 'SAVE_LIVE_TRANSLATIONS': {
          const nextBuffer = await updateLiveTranslateEntries(message.translations || {});
          await pushOverlayStateToTab();
          notifyUiStateChanged();
          sendResponse({ ok: true, bufferCount: nextBuffer.length, state: await buildUiStateSnapshot() });
          break;
        }
        case 'TRANSLATE_BATCH_GEMINI': {
          const translations = await translateMeetingBatch(message.items || []);
          const nextBuffer = await updateLiveTranslateEntries(translations);
          await pushOverlayStateToTab();
          notifyUiStateChanged();
          sendResponse({
            ok: true,
            translations,
            bufferCount: nextBuffer.length,
            state: await buildUiStateSnapshot()
          });
          break;
        }
        case 'SET_LIVE_TRANSLATE_MODE': {
          const mode = message.exportMode === 'zh-only' ? 'zh-only' : 'bilingual';
          await setLiveTranslateSession({ exportMode: mode });
          await pushOverlayStateToTab();
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SET_LIVE_TRANSLATE_OVERLAY_VISIBLE': {
          const visible = Boolean(message.visible);
          const session = await getLiveTranslateSession();
          let targetTabId = session.overlayTabId || session.tabId || null;
          if (!targetTabId && visible) {
            const activeTab = await getCurrentActiveTab();
            targetTabId = activeTab?.id || null;
          }
          await setLiveTranslateSession({
            overlayVisible: visible,
            overlayTabId: targetTabId
          });
          if (message.persistSetting) {
            await saveLocalSettings({ liveTranslateOverlayEnabled: visible });
          }
          if (targetTabId) {
            if (visible) {
              const mounted = await ensureOverlayMountedOnTab(targetTabId, { visible: true });
              if (!mounted) {
                await setLiveTranslateSession({ overlayVisible: false });
              }
            } else if (typeof chrome?.tabs?.sendMessage === 'function') {
              await chrome.tabs
                .sendMessage(targetTabId, {
                  type: 'LIVE_TRANSLATE_OVERLAY_SET_VISIBLE',
                  visible: false
                })
                .catch(() => {});
            }
          }
          await pushOverlayStateToTab(targetTabId);
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SAVE_OVERLAY_PREFS': {
          await saveLiveTranslateOverlayPrefs(message.platformKey || 'generic', message.patch || {});
          sendResponse({ ok: true });
          break;
        }
        case 'CLEAR_LIVE_TRANSLATE_BUFFER': {
          await clearLiveTranslateBuffer();
          await pushOverlayStateToTab();
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'EXPORT_LIVE_TRANSLATE_TXT': {
          const res = await handleExportLiveTranslateTxt({
            mode: message.exportMode || null
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'CAPTURE_SCREEN': {
          const res = await handleCaptureScreen();
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'PROCESS_CAPTURE_QUEUE': {
          processCaptureQueue({
            manual: true,
            singleItemId: message.captureId || null
          }).catch(() => {});
          sendResponse({ ok: true, started: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'RUN_CAPTURE_DRIVE_OCR': {
          const res = await handleRunCaptureDriveOcr(message.captureId);
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'RUN_BATCH_DRIVE_OCR': {
          runBatchDriveOcr().catch(() => {});
          sendResponse({ ok: true, started: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'RETRY_CAPTURE_DRIVE_UPLOAD': {
          saveCapturePngToDrive(message.captureId).catch(() => {});
          sendResponse({ ok: true, started: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'DELETE_CAPTURE_QUEUE_ITEM': {
          await deleteCapture(message.captureId);
          await syncCaptureQueueAlarm();
          notifyCaptureQueueUpdated();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'CLEAR_CAPTURE_QUEUE_FOR_TESTS': {
          await clearAllCaptures();
          await syncCaptureQueueAlarm();
          notifyCaptureQueueUpdated();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SYNC_DOWNLOAD_MATERIAL': {
          const res = await handleSyncDownloadedMaterial(message.downloadId);
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SHOW_DOWNLOAD_FILE': {
          if (typeof message.downloadId === 'number') {
            chrome.downloads.show(message.downloadId);
            sendResponse({ ok: true });
          } else {
            sendResponse({ ok: false, error: 'Missing downloadId.' });
          }
          break;
        }
        case 'UPLOAD_BINARY_MATERIAL': {
          const course = await resolveActiveCourse();
          if (!course) {
            sendResponse({ ok: false, error: 'Select or create a course first.' });
            break;
          }
          const arrayBuffer = base64ToArrayBuffer(message.base64Data);
          const res = await verifyBytesAndUpload({
            course,
            filename: sanitizeDownloadBasename(message.filename || 'material.bin'),
            mimeType: message.mimeType || 'application/octet-stream',
            arrayBuffer,
            downloadId: message.downloadId ?? null
          });
          sendResponse({ ...res, state: await buildUiStateSnapshot() });
          break;
        }
        case 'SAVE_DROPPED_TEXT': {
          const course = await resolveActiveCourse();
          if (!course) {
            sendResponse({ ok: false, error: 'Select or create a course first.' });
            break;
          }
          const text = String(message.text || '').trim();
          if (!text) {
            sendResponse({ ok: false, error: 'Paste or drop some text first.' });
            break;
          }
          const tab = await getCurrentActiveTab().catch(() => null);
          const pageTitle = tab?.title || 'Dropped Text';
          const pageUrl = tab?.url || '';
          const { lectureKey, lectureTitle } = deriveLectureContext(pageUrl, pageTitle, course.name);
          const syncResult = await appendAndSyncCourseMarkdown(
            course,
            'Pasted / Dropped Text',
            text,
            { lectureKey, lectureTitle, pageUrl }
          );
          await appendActivityLog(
            'success',
            `Saved dropped text (${text.length} chars)${syncResult.docSynced ? ' -> Google Doc' : ''}${syncResult.notebookSynced ? ' & Consolidated NotebookLM' : ''}.`,
            course.name
          );
          notifyUiStateChanged();
          sendResponse({ ok: true, syncResult, state: await buildUiStateSnapshot() });
          break;
        }
        case 'DISMISS_BANNER': {
          await setBanner(message.bannerKey, null);
          notifyUiStateChanged();
          sendResponse({ ok: true, state: await buildUiStateSnapshot() });
          break;
        }
        case 'OPEN_NOTEBOOK_LM': {
          const course = await resolveActiveCourse();
          const targetUrl = course?.notebookUrl || 'https://notebooklm.google.com/';
          await chrome.tabs.create({ url: targetUrl });
          sendResponse({ ok: true, url: targetUrl });
          break;
        }
        case 'OPEN_STUDY_DOC': {
          const course = await resolveActiveCourse();
          const targetUrl = course?.docId
            ? `https://docs.google.com/document/d/${encodeURIComponent(course.docId)}/edit`
            : course?.driveFolderId
              ? `https://drive.google.com/drive/folders/${encodeURIComponent(course.driveFolderId)}`
              : 'https://drive.google.com/drive/my-drive';
          await chrome.tabs.create({ url: targetUrl });
          sendResponse({ ok: true, url: targetUrl });
          break;
        }
        case 'SET_TEST_MODE': {
          const next = await setTestMode(message.patch || {});
          notifyUiStateChanged();
          sendResponse({ ok: true, testMode: next, state: await buildUiStateSnapshot() });
          break;
        }
        case 'GET_TEST_AUDIT': {
          const tm = await getTestMode();
          sendResponse({ ok: true, testMode: tm, offscreenContexts: await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }) });
          break;
        }
        case 'EXPORT_EVAL_LOGS': {
          const entries = await getActivityLog();
          const res = await exportEvalLogsToDisk(entries, { includeVisible: true });
          sendResponse(res);
          break;
        }
        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true;
});
