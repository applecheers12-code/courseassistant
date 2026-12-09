/**
 * Live DOM caption watcher and platform detector for Zoom Web, Google Meet,
 * and GoToMeeting browser tabs.
 *
 * IMPORTANT: `startMeetingCaptionWatcher` and `stopAndCollectMeetingCaptions`
 * are injected via `chrome.scripting.executeScript({ func })` and therefore
 * MUST remain 100% self-contained with zero references to module-level helpers.
 */

const PLATFORM_DEFINITIONS = [
  {
    id: 'zoom',
    label: 'Zoom Web',
    matches(parsed) {
      const host = parsed.hostname.toLowerCase();
      return (
        host === 'zoom.us' ||
        host.endsWith('.zoom.us') ||
        host === 'zoomgov.com' ||
        host.endsWith('.zoomgov.com')
      );
    }
  },
  {
    id: 'meet',
    label: 'Google Meet',
    matches(parsed) {
      const host = parsed.hostname.toLowerCase();
      return host === 'meet.google.com';
    }
  },
  {
    id: 'goto',
    label: 'GoToMeeting',
    matches(parsed) {
      const host = parsed.hostname.toLowerCase();
      return (
        host === 'app.goto.com' ||
        host === 'gotomeet.me' ||
        host.endsWith('.gotomeet.me') ||
        host === 'gotomeeting.com' ||
        host.endsWith('.gotomeeting.com')
      );
    }
  },
  {
    id: 'youtube',
    label: 'YouTube',
    matches(parsed) {
      const host = parsed.hostname.toLowerCase();
      return (
        host === 'youtube.com' ||
        host.endsWith('.youtube.com') ||
        host === 'youtu.be'
      );
    }
  }
];

/**
 * Pure helper to trim rolling 2-line caption overlap (e.g. YouTube `.ytp-caption-segment`)
 * so shifted lines from `previousText` are not translated or written to .txt twice.
 *
 * @param {string} previousText
 * @param {string} currentText
 * @returns {string}
 */
export function trimRollingCaptionOverlap(previousText, currentText) {
  const prevClean = String(previousText || '').replace(/\s+/g, ' ').trim();
  const currClean = String(currentText || '').replace(/\s+/g, ' ').trim();
  if (!currClean) return '';
  if (!prevClean) return currClean;

  const tokenize = (str) =>
    str
      .split(/\s+/)
      .filter(Boolean)
      .map((raw) => ({
        raw,
        norm: raw.toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '')
      }))
      .filter((tok) => tok.norm.length > 0);

  const prevTokens = tokenize(prevClean).slice(-60);
  const currTokens = tokenize(currClean);
  if (currTokens.length === 0 || prevTokens.length === 0) return currClean;

  // Case A: All words in current caption are already contiguously contained in recent tail
  const searchWindow = prevTokens.slice(-45);
  if (currTokens.length <= searchWindow.length) {
    const singleLongWordOnly = currTokens.length === 1 && currTokens[0].norm.length >= 5;
    if (currTokens.length >= 2 || singleLongWordOnly) {
      for (let start = 0; start <= searchWindow.length - currTokens.length; start += 1) {
        let allMatch = true;
        for (let j = 0; j < currTokens.length; j += 1) {
          if (searchWindow[start + j].norm !== currTokens[j].norm) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          return '';
        }
      }
    }
  }

  // Case B: Suffix of previousText equals prefix of currentText
  const maxK = Math.min(prevTokens.length, currTokens.length);
  for (let k = maxK; k >= 1; k -= 1) {
    if (k === 1 && currTokens[0].norm.length < 5) continue;
    let suffixMatches = true;
    for (let j = 0; j < k; j += 1) {
      if (prevTokens[prevTokens.length - k + j].norm !== currTokens[j].norm) {
        suffixMatches = false;
        break;
      }
    }
    if (suffixMatches) {
      return currTokens
        .slice(k)
        .map((t) => t.raw)
        .join(' ');
    }
  }

  // Case C: Leading >= 3 words of currentText appeared near the end of previousText (e.g. 1-3 words dropped on scroll)
  if (currTokens.length >= 3) {
    const tailWindow = prevTokens.slice(-25);
    for (let m = Math.min(8, currTokens.length); m >= 3; m -= 1) {
      for (let start = tailWindow.length - m; start >= 0; start -= 1) {
        let match = true;
        for (let j = 0; j < m; j += 1) {
          if (tailWindow[start + j].norm !== currTokens[j].norm) {
            match = false;
            break;
          }
        }
        if (match && tailWindow.length - (start + m) <= 3) {
          return currTokens
            .slice(m)
            .map((t) => t.raw)
            .join(' ');
        }
      }
    }
  }

  return currClean;
}

/**
 * Detects whether a URL belongs to a supported web meeting platform.
 *
 * @param {string} rawUrl
 * @returns {{ id: 'zoom' | 'meet' | 'goto', label: string } | null}
 */
export function detectMeetingPlatform(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!/^https?:$/i.test(parsed.protocol)) return null;

  for (const def of PLATFORM_DEFINITIONS) {
    if (def.matches(parsed)) {
      return { id: def.id, label: def.label };
    }
  }
  return null;
}

/**
 * Injected into the active meeting tab to observe live caption mutations at $0 cost.
 * Self-contained for `chrome.scripting.executeScript`.
 *
 * @param {'zoom' | 'meet' | 'goto' | null} platformId
 * @param {{ liveTranslate?: boolean }} [options]
 */
export function startMeetingCaptionWatcher(platformId, options = {}) {
  const STATE_KEY = '__cpdMeetingCcState';
  const prev = window[STATE_KEY];
  if (prev && typeof prev.flushPending === 'function') {
    try {
      prev.flushPending();
    } catch {
      // ignore flush error
    }
  }
  if (prev && prev.observer) {
    try {
      prev.observer.disconnect();
    } catch {
      // ignore cleanup error
    }
  }
  if (prev && prev.pollTimer) {
    clearInterval(prev.pollTimer);
  }
  if (prev && prev.debounceTimer) {
    clearTimeout(prev.debounceTimer);
  }
  if (prev && Array.isArray(prev.textTrackCleanups)) {
    for (const cleanup of prev.textTrackCleanups) {
      try {
        cleanup();
      } catch {
        // ignore track listener cleanup error
      }
    }
  }

  const host = (location.hostname || '').toLowerCase();
  const resolvedPlatform =
    platformId ||
    (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be'
      ? 'youtube'
      : host.includes('meet.google.com')
        ? 'meet'
        : host.includes('zoom')
          ? 'zoom'
          : host.includes('goto')
            ? 'goto'
            : 'generic');

  const PLATFORM_SELECTORS = {
    youtube: {
      container: ['.ytp-caption-window-container'],
      speaker: [],
      text: ['.ytp-caption-segment']
    },
    meet: {
      container: [
        '[role="region"][aria-label*="Caption" i]',
        '[jsname="tgaKEf"]',
        '.a4cQT',
        '.iOzk7'
      ],
      speaker: ['.zs7s8d', '.KcIKyf', '[data-sender-name]'],
      text: ['.iTTPOb', '.CNusmb', '.bh44bd']
    },
    zoom: {
      container: [
        '#live-transcription-subtitle',
        '.live-transcription-subtitle__box',
        '[class*="closed-caption"]',
        '[class*="live-transcript"]',
        '[aria-label*="Closed Caption" i]',
        '[aria-label*="Live Transcript" i]'
      ],
      speaker: [
        '[class*="speaker-name"]',
        '[class*="transcript-speaker"]',
        '.live-transcription-subtitle__speaker'
      ],
      text: [
        '[class*="caption-text"]',
        '[class*="subtitle__text"]',
        '[class*="transcript-text"]'
      ]
    },
    goto: {
      container: [
        '[data-testid*="caption" i]',
        '[data-testid*="transcript" i]',
        '[class*="Caption" i]',
        '[class*="captions" i]',
        '[aria-label*="Caption" i]'
      ],
      speaker: ['[class*="speaker" i]', '[data-testid*="speaker" i]'],
      text: ['[class*="caption-text" i]', '[class*="cue" i]']
    },
    generic: {
      container: [
        '[role="region"][aria-label*="Caption" i]',
        '[aria-live][aria-label*="Caption" i]',
        '.vjs-text-track-display',
        '.ytp-caption-window-container',
        '.vds-captions',
        '[data-part="captions"]',
        '.plyr__captions',
        '.vp-captions',
        '.jw-captions',
        '[data-testid*="caption" i]',
        '[data-testid*="subtitle" i]',
        '[class*="caption-container" i]',
        '[class*="captions-display" i]',
        '[class*="subtitle-container" i]',
        '[class*="closed-caption" i]',
        '[class*="cue-display" i]'
      ],
      speaker: ['.zs7s8d', '.KcIKyf', '[data-sender-name]', '[class*="speaker" i]', '[data-testid*="speaker" i]'],
      text: [
        '.iTTPOb',
        '.CNusmb',
        '.bh44bd',
        '.vjs-text-track-cue',
        '.ytp-caption-segment',
        '[data-part="cue"]',
        '.vds-cue',
        '.plyr__caption',
        '.vp-captions-line',
        '.jw-captions-text',
        '[class*="caption-text" i]',
        '[class*="caption-line" i]',
        '[class*="subtitle-text" i]',
        '[class*="cue" i]'
      ]
    }
  };

  const liveTranslate = Boolean(options?.liveTranslate);

  const state = {
    active: true,
    platformId: resolvedPlatform,
    liveTranslate,
    startedAt: new Date().toISOString(),
    entries: [],
    prevVisibleKeys: new Set(),
    lastSnapshotText: '',
    pendingSpeaker: '',
    pendingText: '',
    lastCommittedKey: '',
    recentCommittedTail: '',
    lastRawYoutubeText: '',
    lastTrackCueText: '',
    seq: 0,
    debounceTimer: null,
    observer: null,
    pollTimer: null,
    textTrackCleanups: []
  };

  function trimRollingOverlapLocal(previousText, currentText) {
    const prevClean = cleanText(previousText);
    const currClean = cleanText(currentText);
    if (!currClean) return '';
    if (!prevClean) return currClean;

    const tokenize = (str) =>
      str
        .split(/\s+/)
        .filter(Boolean)
        .map((raw) => ({
          raw,
          norm: raw.toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '')
        }))
        .filter((tok) => tok.norm.length > 0);

    const prevTokens = tokenize(prevClean).slice(-60);
    const currTokens = tokenize(currClean);
    if (currTokens.length === 0 || prevTokens.length === 0) return currClean;

    const searchWindow = prevTokens.slice(-45);
    if (currTokens.length <= searchWindow.length) {
      const singleLongWordOnly = currTokens.length === 1 && currTokens[0].norm.length >= 5;
      if (currTokens.length >= 2 || singleLongWordOnly) {
        for (let start = 0; start <= searchWindow.length - currTokens.length; start += 1) {
          let allMatch = true;
          for (let j = 0; j < currTokens.length; j += 1) {
            if (searchWindow[start + j].norm !== currTokens[j].norm) {
              allMatch = false;
              break;
            }
          }
          if (allMatch) return '';
        }
      }
    }

    const maxK = Math.min(prevTokens.length, currTokens.length);
    for (let k = maxK; k >= 1; k -= 1) {
      if (k === 1 && currTokens[0].norm.length < 5) continue;
      let suffixMatches = true;
      for (let j = 0; j < k; j += 1) {
        if (prevTokens[prevTokens.length - k + j].norm !== currTokens[j].norm) {
          suffixMatches = false;
          break;
        }
      }
      if (suffixMatches) {
        return currTokens
          .slice(k)
          .map((t) => t.raw)
          .join(' ');
      }
    }

    if (currTokens.length >= 3) {
      const tailWindow = prevTokens.slice(-25);
      for (let m = Math.min(8, currTokens.length); m >= 3; m -= 1) {
        for (let start = tailWindow.length - m; start >= 0; start -= 1) {
          let match = true;
          for (let j = 0; j < m; j += 1) {
            if (tailWindow[start + j].norm !== currTokens[j].norm) {
              match = false;
              break;
            }
          }
          if (match && tailWindow.length - (start + m) <= 3) {
            return currTokens
              .slice(m)
              .map((t) => t.raw)
              .join(' ');
          }
        }
      }
    }

    return currClean;
  }

  function emitRuntimeMessage(payload) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        Promise.resolve(chrome.runtime.sendMessage(payload)).catch(() => {});
      }
    } catch {
      // ignore closed panel / context error
    }
  }

  function flushPendingUtterance() {
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    const text = cleanText(state.pendingText);
    const speaker = cleanText(state.pendingSpeaker);
    state.pendingText = '';
    if (!text || text.length < 2) return;

    const dedupeKey = `${speaker.toLowerCase()}|${text.toLowerCase()}`;
    if (dedupeKey === state.lastCommittedKey) return;
    state.lastCommittedKey = dedupeKey;

    state.recentCommittedTail = `${state.recentCommittedTail} ${text}`.trim().split(/\s+/).slice(-60).join(' ');

    state.seq += 1;
    const entry = {
      id: `lt-${Date.now()}-${state.seq}`,
      timestamp: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      }),
      speaker,
      en: text
    };

    if (liveTranslate) {
      emitRuntimeMessage({
        type: 'MEETING_TRANSLATE_COMMIT',
        entry
      });
    }
  }

  function feedLiveTranslateUtterance(speaker, text) {
    if (!liveTranslate) return;
    let normalizedText = cleanText(text);
    const normalizedSpeaker = cleanText(speaker);
    if (!normalizedText || normalizedText.length < 2) return;

    // Speaker change flushes previous speaker's utterance immediately
    if (
      state.pendingText &&
      normalizedSpeaker &&
      state.pendingSpeaker &&
      normalizedSpeaker !== state.pendingSpeaker
    ) {
      flushPendingUtterance();
    }

    const activeSpeaker = normalizedSpeaker || state.pendingSpeaker;
    const prevPending = state.pendingText;

    // If a genuinely new non-prefix utterance arrived without punctuation, flush prior pending line
    if (
      prevPending &&
      prevPending !== normalizedText &&
      !normalizedText.startsWith(prevPending) &&
      !prevPending.startsWith(normalizedText) &&
      !(prevPending.length >= 12 && normalizedText.includes(prevPending))
    ) {
      flushPendingUtterance();
      if (resolvedPlatform === 'youtube') {
        normalizedText = trimRollingOverlapLocal(state.recentCommittedTail, normalizedText);
        if (!normalizedText || normalizedText.length < 2) return;
      }
    }

    state.pendingSpeaker = activeSpeaker;
    state.pendingText = normalizedText;

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }

    if (/[.?!。？！]["')\]]*$/.test(normalizedText)) {
      flushPendingUtterance();
    } else {
      emitRuntimeMessage({
        type: 'MEETING_TRANSLATE_INTERIM',
        speaker: state.pendingSpeaker,
        en: state.pendingText
      });
      state.debounceTimer = setTimeout(flushPendingUtterance, 1000);
    }
  }

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function queryFirstText(root, selectors) {
    for (const sel of selectors) {
      try {
        const el = root.querySelector(sel);
        if (el) {
          const txt = cleanText(el.innerText || el.textContent);
          if (txt) return txt;
        }
      } catch {
        // ignore invalid selector
      }
    }
    return '';
  }

  function queryJoinedText(root, selectors) {
    for (const sel of selectors) {
      try {
        const matches = root.querySelectorAll(sel);
        if (matches && matches.length > 0) {
          const joined = cleanText(
            Array.from(matches)
              .map((el) => cleanText(el.innerText || el.textContent))
              .filter(Boolean)
              .join(' ')
          );
          if (joined) return joined;
        }
      } catch {
        // ignore invalid selector
      }
    }
    return '';
  }

  function isSkippedUiNode(el) {
    if (!el) return true;
    if (el.id === 'cpd-live-translate-host') return true;
    if (el.closest && el.closest('#cpd-live-translate-host')) return true;
    const rootNode = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
    if (rootNode && rootNode.host && isSkippedUiNode(rootNode.host)) return true;
    return false;
  }

  function queryAllDeep(root, selector, depth = 0) {
    const results = [];
    if (!root || depth > 6) return results;
    try {
      const direct = root.querySelectorAll(selector);
      for (const node of direct) {
        if (!isSkippedUiNode(node)) results.push(node);
      }
      const all = root.querySelectorAll('*');
      for (const el of all) {
        if (el.shadowRoot && !isSkippedUiNode(el)) {
          const nested = queryAllDeep(el.shadowRoot, selector, depth + 1);
          for (const item of nested) results.push(item);
        }
      }
    } catch {
      // ignore selector errors on custom elements
    }
    return results;
  }

  function isVisibleEl(el) {
    if (!el || !el.isConnected || isSkippedUiNode(el)) return false;
    try {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return false;
    }
  }

  function extractActiveCueText(track) {
    if (!track || !track.activeCues || track.activeCues.length === 0) return '';
    return cleanText(
      Array.from(track.activeCues)
        .map((c) => String(c?.text || '').replace(/<[^>]+>/g, ' '))
        .join(' ')
    );
  }

  function pickPreferredCaptionTrack(video) {
    if (!video || !video.textTracks) return null;
    const tracks = Array.from(video.textTracks).filter(
      (t) => t && (t.kind === 'captions' || t.kind === 'subtitles' || !t.kind)
    );
    if (tracks.length === 0) return null;

    const showing = tracks.filter((t) => t.mode === 'showing');
    if (showing.length > 0) {
      return (
        showing.find((t) => /^en\b/i.test(t.language || '') && t.activeCues?.length > 0) ||
        showing.find((t) => t.activeCues?.length > 0) ||
        showing.find((t) => /^en\b/i.test(t.language || '')) ||
        showing[0]
      );
    }

    const hiddenActive = tracks.filter((t) => t.mode === 'hidden' && t.activeCues?.length > 0);
    if (hiddenActive.length > 0) {
      return hiddenActive.find((t) => /^en\b/i.test(t.language || '')) || hiddenActive[0];
    }

    const hidden = tracks.filter((t) => t.mode === 'hidden');
    if (hidden.length > 0) {
      return hidden.find((t) => /^en\b/i.test(t.language || '')) || hidden[0];
    }

    return null;
  }

  const seenVideoTracks = new WeakSet();
  const seenTrackLists = new WeakSet();

  function attachTrackCueListener(video, track) {
    if (!track || seenVideoTracks.has(track) || typeof track.addEventListener !== 'function') return;
    seenVideoTracks.add(track);
    const onCueChange = () => {
      if (!state.active) return;
      if (track.mode !== 'showing' && track.mode !== 'hidden') return;
      const preferred = pickPreferredCaptionTrack(video);
      if (preferred && preferred !== track) return;
      const txt = extractActiveCueText(track);
      if (txt && txt !== state.lastTrackCueText) {
        state.lastTrackCueText = txt;
        pushCaptionLine('', txt);
        feedLiveTranslateUtterance('', txt);
      }
    };
    track.addEventListener('cuechange', onCueChange);
    state.textTrackCleanups.push(() => {
      try {
        track.removeEventListener('cuechange', onCueChange);
      } catch {
        // ignore
      }
    });
  }

  function bindAllVideoTracks() {
    const videos = queryAllDeep(document, 'video');
    for (const video of videos) {
      const list = video.textTracks;
      if (!list) continue;
      if (!seenTrackLists.has(list) && typeof list.addEventListener === 'function') {
        seenTrackLists.add(list);
        const onAddTrack = () => {
          if (!state.active) return;
          bindAllVideoTracks();
          scheduleScan();
        };
        list.addEventListener('addtrack', onAddTrack);
        state.textTrackCleanups.push(() => {
          try {
            list.removeEventListener('addtrack', onAddTrack);
          } catch {
            // ignore
          }
        });
      }
      for (const track of Array.from(list)) {
        if (track && (track.kind === 'captions' || track.kind === 'subtitles' || !track.kind)) {
          attachTrackCueListener(video, track);
        }
      }
    }
    return videos;
  }

  function readVideoTextTracks() {
    const videos = bindAllVideoTracks();
    let count = 0;
    for (const video of videos) {
      const preferred = pickPreferredCaptionTrack(video);
      if (!preferred) continue;
      const txt = extractActiveCueText(preferred);
      if (txt && txt !== state.lastTrackCueText) {
        state.lastTrackCueText = txt;
        pushCaptionLine('', txt);
        feedLiveTranslateUtterance('', txt);
        count += 1;
      }
    }
    return count;
  }

  function tryAutoEnableCaptions(platform) {
    // 1. YouTube
    if (host.includes('youtube.com') || document.querySelector('button.ytp-subtitles-button')) {
      const btn = document.querySelector('button.ytp-subtitles-button');
      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
        return 'unavailable';
      }
      try {
        const style = getComputedStyle(btn);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return 'unavailable';
        }
      } catch {
        // ignore computed style check errors
      }
      const label = `${btn.title || ''} ${btn.getAttribute('aria-label') || ''}`;
      if (/unavailable/i.test(label)) {
        return 'unavailable';
      }
      const pressed = btn.getAttribute('aria-pressed');
      if (pressed === 'true') {
        return 'already-on';
      }
      if (pressed === 'false') {
        btn.click();
        return 'auto-enabled';
      }
      return 'unavailable';
    }

    // 2. Google Meet
    if (platform === 'meet') {
      if (collectRoots(PLATFORM_SELECTORS.meet.container).some(isVisibleEl)) {
        return 'already-on';
      }
      const buttons = Array.from(document.querySelectorAll('button[aria-label]'));
      for (const btn of buttons) {
        const label = btn.getAttribute('aria-label') || '';
        if (/turn off captions/i.test(label) || (/captions/i.test(label) && btn.getAttribute('aria-pressed') === 'true')) {
          return 'already-on';
        }
      }
      for (const btn of buttons) {
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
        const label = btn.getAttribute('aria-label') || '';
        const pressed = btn.getAttribute('aria-pressed');
        if (
          (/turn on captions/i.test(label) && !/turn off/i.test(label)) ||
          (/captions/i.test(label) && pressed === 'false' && !/turn off|settings|language/i.test(label))
        ) {
          btn.click();
          return 'auto-enabled';
        }
      }
      return 'unavailable';
    }

    // 3. Zoom Web
    if (platform === 'zoom') {
      if (collectRoots(PLATFORM_SELECTORS.zoom.container).some(isVisibleEl)) {
        return 'already-on';
      }
      const buttons = Array.from(document.querySelectorAll('button[aria-label], [role="button"][aria-label]'));
      for (const btn of buttons) {
        const label = btn.getAttribute('aria-label') || '';
        if (/hide captions|disable captions/i.test(label) || (/caption/i.test(label) && btn.getAttribute('aria-pressed') === 'true')) {
          return 'already-on';
        }
      }
      for (const btn of buttons) {
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
        const label = btn.getAttribute('aria-label') || '';
        const pressed = btn.getAttribute('aria-pressed');
        if (
          /show captions|enable captions|turn on captions/i.test(label) ||
          (/(closed caption|live transcript)/i.test(label) && pressed === 'false' && !/hide|disable|stop|settings/i.test(label))
        ) {
          btn.click();
          return 'auto-enabled';
        }
      }
      return 'unavailable';
    }

    // 4. GoToMeeting
    if (platform === 'goto') {
      if (collectRoots(PLATFORM_SELECTORS.goto.container).some(isVisibleEl)) {
        return 'already-on';
      }
      const buttons = Array.from(
        document.querySelectorAll('button[aria-label], [role="button"][aria-label], [data-testid*="caption" i]')
      );
      for (const btn of buttons) {
        const label = btn.getAttribute('aria-label') || '';
        if (/turn off captions|hide captions/i.test(label) || (/caption/i.test(label) && btn.getAttribute('aria-pressed') === 'true')) {
          return 'already-on';
        }
      }
      for (const btn of buttons) {
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
        const label = btn.getAttribute('aria-label') || '';
        const pressed = btn.getAttribute('aria-pressed');
        const isTestIdCaption = typeof btn.matches === 'function' && btn.matches('[data-testid*="caption" i]');
        if (
          /turn on captions|show captions/i.test(label) ||
          (isTestIdCaption && pressed === 'false' && !/turn off|hide/i.test(label))
        ) {
          btn.click();
          return 'auto-enabled';
        }
      }
      return 'unavailable';
    }

    // 5. Generic HTML5 <video> players (supports Shadow DOM + 'showing' and 'hidden' TextTracks)
    const videos = bindAllVideoTracks();
    const captionTracks = [];
    for (const video of videos) {
      const tracks = Array.from(video.textTracks || []).filter(
        (t) => t.kind === 'captions' || t.kind === 'subtitles' || !t.kind
      );
      for (const track of tracks) {
        captionTracks.push(track);
      }
    }
    if (captionTracks.some((t) => t.mode === 'showing' || (t.mode === 'hidden' && t.activeCues?.length > 0))) {
      return 'already-on';
    }
    if (captionTracks.length > 0) {
      const preferred =
        captionTracks.find((t) => /^en\b/i.test(t.language || '')) || captionTracks[0];
      if (preferred.mode === 'disabled') {
        preferred.mode = 'showing';
        return 'auto-enabled';
      }
      return 'already-on';
    }
    if (collectRoots(PLATFORM_SELECTORS.generic.container).some(isVisibleEl)) {
      return 'already-on';
    }
    if (extractVideoOverlayCaptionFallback({ scanOnly: true }).length > 0) {
      return 'already-on';
    }
    return 'unavailable';
  }

  function collectRoots(selectors) {
    const out = [];
    const seen = new Set();
    for (const sel of selectors) {
      const matches = queryAllDeep(document, sel);
      for (const el of matches) {
        if (isSkippedUiNode(el)) continue;
        if (el.closest && el.closest('nav, header, aside')) continue;
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    }
    return out;
  }

  function isLikelyPlayerUiChrome(text) {
    if (!text || text.length < 2 || text.length > 260) return true;
    if (/^[\d:\s/.\-%+x]+$/i.test(text)) return true;
    if (/^(cc|hd|sd|4k|1080p|720p|480p|360p|auto|play|pause|replay|mute|unmute|fullscreen|exit fullscreen|settings|captions?|subtitles?|transcript|english|off|on|\d+(\.\d+)?x)$/i.test(text)) {
      return true;
    }
    return false;
  }

  function extractVideoOverlayCaptionFallback({ scanOnly = false } = {}) {
    const foundLines = [];
    const videos = queryAllDeep(document, 'video').filter(isVisibleEl);
    for (const video of videos) {
      const vRect = video.getBoundingClientRect();
      if (vRect.width < 180 || vRect.height < 100) continue;

      let container = video.parentElement;
      for (let up = 0; up < 3 && container?.parentElement && !isSkippedUiNode(container.parentElement); up += 1) {
        if (container.parentElement === document.body || container.parentElement === document.documentElement) break;
        const pRect = container.parentElement.getBoundingClientRect();
        if (pRect.width > vRect.width * 1.45 || pRect.height > vRect.height * 1.45) break;
        container = container.parentElement;
      }
      if (!container) continue;

      const candidates = queryAllDeep(container, 'div, span, p');
      const matchedTexts = [];
      for (const el of candidates) {
        if (!isVisibleEl(el)) continue;
        if (el.closest && el.closest('button, [role="button"], [role="menu"], [role="slider"], nav, header')) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (
          rect.height < 14 ||
          rect.height > vRect.height * 0.42 ||
          rect.width > vRect.width * 0.96 ||
          rect.top < vRect.top + vRect.height * 0.45 ||
          rect.bottom > vRect.bottom + 24 ||
          rect.right < vRect.left ||
          rect.left > vRect.right
        ) {
          continue;
        }
        const text = cleanText(el.innerText || el.textContent);
        if (isLikelyPlayerUiChrome(text)) continue;

        // Prefer deepest container holding the subtitle text to avoid outer+inner duplication
        const childWithSameText = Array.from(el.children || []).some(
          (child) => cleanText(child.innerText || child.textContent) === text
        );
        if (childWithSameText) continue;

        if (!matchedTexts.includes(text)) {
          matchedTexts.push(text);
        }
      }

      if (matchedTexts.length > 0) {
        const joined = cleanText(matchedTexts.join(' '));
        if (joined && !foundLines.includes(joined)) {
          foundLines.push(joined);
        }
      }
    }

    if (scanOnly) return foundLines;

    let emitted = 0;
    const currentKeys = new Set();
    for (const line of foundLines) {
      if (state.lastTrackCueText && line === state.lastTrackCueText) continue;
      const lineKey = `|${line.toLowerCase()}`;
      currentKeys.add(lineKey);
      if (!state.prevVisibleKeys.has(lineKey)) {
        pushCaptionLine('', line);
        feedLiveTranslateUtterance('', line);
        emitted += 1;
      }
    }
    if (currentKeys.size > 0) {
      state.prevVisibleKeys = currentKeys;
    }
    return foundLines;
  }

  function pushCaptionLine(speaker, text) {
    const normalizedText = cleanText(text);
    const normalizedSpeaker = cleanText(speaker);
    if (!normalizedText || normalizedText.length < 2) return;

    const entries = state.entries;
    const timestamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });

    if (entries.length > 0) {
      // Never re-append an identical line that already appeared in the recent window
      const recentWindow = entries.slice(-10);
      if (
        recentWindow.some(
          (item) =>
            item.text === normalizedText &&
            (!normalizedSpeaker || !item.speaker || item.speaker === normalizedSpeaker)
        )
      ) {
        return;
      }

      const last = entries[entries.length - 1];
      const sameSpeaker =
        !normalizedSpeaker || !last.speaker || last.speaker === normalizedSpeaker;

      // Live captions stream incrementally by extending or slightly correcting
      // the active sentence; update the trailing entry instead of duplicating.
      if (
        sameSpeaker &&
        (normalizedText.startsWith(last.text) ||
          last.text.startsWith(normalizedText) ||
          (last.text.length >= 12 && normalizedText.includes(last.text)))
      ) {
        if (normalizedText.length >= last.text.length) {
          last.text = normalizedText;
          if (normalizedSpeaker) last.speaker = normalizedSpeaker;
        }
        return;
      }
    }

    entries.push({
      timestamp,
      speaker: normalizedSpeaker || '',
      text: normalizedText
    });

    if (entries.length > 2000) {
      entries.shift();
    }
  }

  function extractFromNodes() {
    const trackScanned = readVideoTextTracks();
    const config = PLATFORM_SELECTORS[resolvedPlatform] || PLATFORM_SELECTORS.generic;
    const roots = collectRoots(config.container);
    if (!roots.length) {
      if (resolvedPlatform === 'generic') {
        const fallbackLines = extractVideoOverlayCaptionFallback({ scanOnly: false });
        return trackScanned + fallbackLines.length;
      }
      return trackScanned;
    }

    if (resolvedPlatform === 'youtube') {
      const combinedParts = [];
      for (const root of roots) {
        const segText = queryJoinedText(root, config.text) || cleanText(root.innerText || root.textContent);
        if (segText) combinedParts.push(segText);
      }
      const rawCombined = cleanText(combinedParts.join(' '));
      if (!rawCombined || rawCombined === state.lastRawYoutubeText) {
        return 0;
      }
      state.lastRawYoutubeText = rawCombined;
      const trimmed = trimRollingOverlapLocal(state.recentCommittedTail, rawCombined);
      if (trimmed) {
        pushCaptionLine('', trimmed);
        feedLiveTranslateUtterance('', trimmed);
        return 1;
      }
      return 0;
    }

    const currentVisibleKeys = new Set();
    let scanned = 0;
    for (const root of roots) {
      const blocks = root.children && root.children.length > 0 ? Array.from(root.children) : [root];
      for (const block of blocks) {
        if (block.closest && block.closest('nav, header, aside')) continue;
        const speaker = queryFirstText(block, config.speaker);
        let text = queryJoinedText(block, config.text);
        if (!text) {
          text = cleanText(block.innerText || block.textContent);
        }
        if (speaker && text.startsWith(speaker)) {
          text = cleanText(text.slice(speaker.length).replace(/^[:\-\s]+/, ''));
        }
        if (text && state.lastTrackCueText && text === state.lastTrackCueText) {
          continue;
        }
        if (text) {
          const lineKey = `${speaker.toLowerCase()}|${text.toLowerCase()}`;
          currentVisibleKeys.add(lineKey);
          if (!state.prevVisibleKeys.has(lineKey)) {
            pushCaptionLine(speaker, text);
            feedLiveTranslateUtterance(speaker, text);
            scanned += 1;
          }
        }
      }
    }
    if (currentVisibleKeys.size === 0 && trackScanned === 0 && resolvedPlatform === 'generic') {
      const fallbackLines = extractVideoOverlayCaptionFallback({ scanOnly: false });
      return fallbackLines.length;
    }
    state.prevVisibleKeys = currentVisibleKeys;
    return scanned + trackScanned;
  }

  let scheduled = false;
  function scheduleScan() {
    if (scheduled || !state.active) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      if (state.active) extractFromNodes();
    }, 200);
  }

  const ccStatus = liveTranslate ? tryAutoEnableCaptions(resolvedPlatform) : 'unavailable';

  extractFromNodes();

  if (ccStatus === 'auto-enabled') {
    setTimeout(() => {
      if (state.active) extractFromNodes();
    }, 600);
  }

  const targetRoot = document.body || document.documentElement;
  if (targetRoot && typeof MutationObserver === 'function') {
    state.observer = new MutationObserver(() => {
      scheduleScan();
    });
    state.observer.observe(targetRoot, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  state.pollTimer = setInterval(() => {
    if (state.active) extractFromNodes();
  }, 1500);

  state.extractNow = extractFromNodes;
  state.flushPending = flushPendingUtterance;
  window[STATE_KEY] = state;

  return {
    ok: true,
    platformId: resolvedPlatform,
    ccStatus,
    initialLines: state.entries.length,
    startedAt: state.startedAt
  };
}

/**
 * Injected into the active meeting tab to stop watching live captions and
 * return all captured lines formatted as a timestamped Markdown/text transcript.
 * Self-contained for `chrome.scripting.executeScript`.
 */
export function stopAndCollectMeetingCaptions() {
  const STATE_KEY = '__cpdMeetingCcState';
  const state = window[STATE_KEY];
  if (!state) {
    return {
      ok: false,
      error: 'No active Live CC watcher found on this tab.',
      entries: [],
      entryCount: 0,
      transcript: ''
    };
  }

  if (typeof state.extractNow === 'function') {
    try {
      state.extractNow();
    } catch {
      // ignore final scan failure
    }
  }
  if (typeof state.flushPending === 'function') {
    try {
      state.flushPending();
    } catch {
      // ignore final flush error
    }
  }

  state.active = false;
  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
  }
  if (state.observer) {
    try {
      state.observer.disconnect();
    } catch {
      // ignore
    }
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
  }
  if (Array.isArray(state.textTrackCleanups)) {
    for (const cleanup of state.textTrackCleanups) {
      try {
        cleanup();
      } catch {
        // ignore track listener cleanup error
      }
    }
    state.textTrackCleanups = [];
  }

  const entries = Array.isArray(state.entries) ? state.entries.slice() : [];
  const transcript = entries
    .map((entry) => {
      const prefix = entry.timestamp ? `[${entry.timestamp}] ` : '';
      const speaker = entry.speaker ? `**${entry.speaker}:** ` : '';
      return `${prefix}${speaker}${entry.text}`;
    })
    .join('\n\n');

  const result = {
    ok: true,
    platformId: state.platformId || 'generic',
    startedAt: state.startedAt || '',
    entries,
    entryCount: entries.length,
    transcript
  };

  delete window[STATE_KEY];
  return result;
}
