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
  }
];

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

  const host = (location.hostname || '').toLowerCase();
  const resolvedPlatform =
    platformId ||
    (host.includes('meet.google.com')
      ? 'meet'
      : host.includes('zoom')
        ? 'zoom'
        : host.includes('goto')
          ? 'goto'
          : 'generic');

  const PLATFORM_SELECTORS = {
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
        '[data-testid*="caption" i]'
      ],
      speaker: ['.zs7s8d', '.KcIKyf', '[data-sender-name]', '[class*="speaker" i]', '[data-testid*="speaker" i]'],
      text: ['.iTTPOb', '.CNusmb', '.bh44bd', '.vjs-text-track-cue', '.ytp-caption-segment', '[class*="caption-text" i]']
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
    seq: 0,
    debounceTimer: null,
    observer: null,
    pollTimer: null
  };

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
    const normalizedText = cleanText(text);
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
    }

    state.pendingSpeaker = activeSpeaker;
    state.pendingText = normalizedText;

    emitRuntimeMessage({
      type: 'MEETING_TRANSLATE_INTERIM',
      speaker: state.pendingSpeaker,
      en: state.pendingText
    });

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }

    if (/[.?!。？！]["')\]]*$/.test(normalizedText)) {
      flushPendingUtterance();
    } else {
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

  function collectRoots(selectors) {
    const out = [];
    const seen = new Set();
    for (const sel of selectors) {
      let matches = [];
      try {
        matches = document.querySelectorAll(sel);
      } catch {
        matches = [];
      }
      for (const el of matches) {
        if (el.closest && el.closest('nav, header, aside')) continue;
        if (!seen.has(el)) {
          seen.add(el);
          out.push(el);
        }
      }
    }
    return out;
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
    const config = PLATFORM_SELECTORS[resolvedPlatform] || PLATFORM_SELECTORS.generic;
    const roots = collectRoots(config.container);
    if (!roots.length) return 0;

    const currentVisibleKeys = new Set();
    let scanned = 0;
    for (const root of roots) {
      const blocks = root.children && root.children.length > 0 ? Array.from(root.children) : [root];
      for (const block of blocks) {
        if (block.closest && block.closest('nav, header, aside')) continue;
        const speaker = queryFirstText(block, config.speaker);
        let text = queryFirstText(block, config.text);
        if (!text) {
          text = cleanText(block.innerText || block.textContent);
        }
        if (speaker && text.startsWith(speaker)) {
          text = cleanText(text.slice(speaker.length).replace(/^[:\-\s]+/, ''));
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
    state.prevVisibleKeys = currentVisibleKeys;
    return scanned;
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

  extractFromNodes();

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
