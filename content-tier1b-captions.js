/**
 * Tier 1B Live DOM Caption Observer content script (injected across all_frames).
 * Remains dormant until explicitly started by the background service worker.
 * Captures rolling on-screen DOM captions (Zoom Web, Google Meet, MS Teams,
 * and caption-sized aria-live regions) when HTML5/YouTube tracks are unavailable.
 */
(() => {
  if (window.__cpdTier1bCaptions) return;

  const DEBOUNCE_MS = 650;
  const MAX_WAIT_MS = 2200;

  const ZOOM_SELECTORS = [
    '.live-transcription-subtitle__box',
    '[class*="live-transcription"]',
    '[id*="live-transcription"]',
    '.live-transcription-subtitle__item'
  ];

  const MEETING_CAPTION_SELECTORS = [
    '[role="region"][aria-label*="Caption" i]',
    '[role="region"][aria-label*="Subtitle" i]',
    '[data-tid="closed-caption-v2-window-wrapper"]',
    '[data-tid*="closed-caption"]',
    '[data-tid*="caption"]',
    '.a4cQT',
    '[jsname="tgaKEf"]',
    '[class*="caption"]',
    '[class*="subtitle"]'
  ];

  const ARIA_LIVE_SELECTORS = [
    '[aria-live="polite"]',
    '[aria-live="assertive"]'
  ];

  const state = {
    active: false,
    sessionId: null,
    selector: null,
    container: null,
    observer: null,
    rebindObserver: null,
    debounceTimer: null,
    maxWaitTimer: null,
    lastRawSnapshot: '',
    committedHistory: '',
    lineCount: 0
  };

  function normalizeText(value) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Trims overlapping tail/prefix words between committed history and newly
   * captured rolling caption text so streaming updates don't repeat phrases.
   */
  function trimRollingOverlap(previousText, currentText) {
    const prevClean = normalizeText(previousText);
    const currClean = normalizeText(currentText);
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

    const prevTokens = tokenize(prevClean).slice(-80);
    const currTokens = tokenize(currClean);
    if (currTokens.length === 0 || prevTokens.length === 0) return currClean;

    // Exact or contained recent sequence
    const searchWindow = prevTokens.slice(-50);
    if (currTokens.length <= searchWindow.length) {
      const singleLongWord = currTokens.length === 1 && currTokens[0].norm.length >= 4;
      if (currTokens.length >= 2 || singleLongWord) {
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

    // Suffix of previousText matches prefix of currentText
    const maxK = Math.min(prevTokens.length, currTokens.length);
    for (let k = maxK; k >= 1; k -= 1) {
      if (k === 1 && currTokens[0].norm.length < 4 && currTokens.length > 1) continue;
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

    // Sliding window overlap when 1-2 oldest words dropped off top line
    if (currTokens.length >= 3) {
      const tailWindow = prevTokens.slice(-30);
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

  function isOwnOverlayOrUiChrome(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.id === 'cpd-live-translate-host' || el.closest('#cpd-live-translate-host')) {
      return true;
    }
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (
      tag === 'script' ||
      tag === 'style' ||
      tag === 'noscript' ||
      tag === 'button' ||
      tag === 'input' ||
      tag === 'textarea' ||
      tag === 'select' ||
      tag === 'option' ||
      tag === 'label' ||
      tag === 'a' ||
      tag === 'figcaption' ||
      tag === 'h1' ||
      tag === 'h2' ||
      tag === 'h3' ||
      tag === 'h4' ||
      tag === 'h5' ||
      tag === 'h6' ||
      tag === 'nav' ||
      tag === 'header' ||
      tag === 'footer'
    ) {
      return true;
    }
    if (el.closest('nav, header, footer, [role="navigation"], [role="banner"], [role="menubar"], [role="toolbar"]')) {
      return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'button' || role === 'menuitem' || role === 'switch' || role === 'tab') {
      return true;
    }
    if (el.closest('[aria-hidden="true"]')) {
      return true;
    }
    return false;
  }

  function isCaptionCandidateVisible(el, tier) {
    if (!el || !el.isConnected) return false;
    if (isOwnOverlayOrUiChrome(el)) return false;

    const win = el.ownerDocument?.defaultView || window;
    let style;
    try {
      style = win.getComputedStyle(el);
    } catch {
      return false;
    }
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }

    const rect = el.getBoundingClientRect();
    const vw = win.innerWidth || 1280;
    const vh = win.innerHeight || 720;

    // Exclude full-page wrappers
    if (rect.height > Math.max(460, vh * 0.72)) {
      return false;
    }

    if (tier === 'zoom') {
      // High-confidence Zoom selectors may initially mount with minimal height
      if (rect.width === 0 && rect.height === 0 && !normalizeText(el.innerText || el.textContent)) {
        return el.offsetParent !== null || style.position === 'fixed' || style.position === 'absolute';
      }
      return rect.width >= 80 && rect.height >= 12;
    }

    if (tier === 'meeting') {
      if (rect.width < 120 || rect.height < 16) return false;
      const ariaLabel = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-tid') || ''}`.toLowerCase();
      const strongMeetingAttr =
        el.matches('[role="region"][aria-label*="Caption" i], [role="region"][aria-label*="Subtitle" i], [jsname="tgaKEf"], .a4cQT, [data-tid*="closed-caption"], [data-tid*="caption"]');
      if (strongMeetingAttr || ariaLabel.includes('caption') || ariaLabel.includes('subtitle')) {
        return true;
      }
      // Generic [class*="caption"] / [class*="subtitle"] should look like an overlay or contain text
      const isOverlayPos = style.position === 'fixed' || style.position === 'absolute' || style.position === 'sticky';
      const hasText = normalizeText(el.innerText || el.textContent).length > 0;
      const inLowerZone = rect.bottom >= vh * 0.35;
      return isOverlayPos || (hasText && inLowerZone);
    }

    // Tier 'aria-live': strictly filtered to visible caption-sized overlays
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'alert') return false;
    if (el.closest('aside')) return false;
    if (rect.width < 140 || rect.height < 18 || rect.height > 420) return false;
    if (rect.width > vw * 0.98 && rect.height > vh * 0.45) return false;

    const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase();
    const className = typeof el.className === 'string' ? el.className.toLowerCase() : '';
    const isOverlayPos = style.position === 'fixed' || style.position === 'absolute';
    const hasCaptionHint =
      ariaLabel.includes('caption') ||
      ariaLabel.includes('subtitle') ||
      ariaLabel.includes('transcript') ||
      className.includes('caption') ||
      className.includes('subtitle') ||
      className.includes('transcript');

    // Avoid tiny toast pills / status badges unrelated to captions
    if (!hasCaptionHint && !isOverlayPos && rect.width < 220) {
      return false;
    }
    const text = normalizeText(el.innerText || el.textContent);
    if (!hasCaptionHint && !text && !isOverlayPos) {
      return false;
    }
    return isOverlayPos || hasCaptionHint || rect.bottom >= vh * 0.4;
  }

  function readContainerText(el) {
    if (!el || !el.isConnected) return '';
    // Prefer innerText so visually hidden elements are skipped cleanly
    const raw = typeof el.innerText === 'string' && el.innerText.trim()
      ? el.innerText
      : el.textContent;
    return normalizeText(raw);
  }

  function detectLiveCaptionContainer(doc = document) {
    if (!doc || !doc.body) return null;

    const buckets = [
      { tier: 'zoom', selectors: ZOOM_SELECTORS },
      { tier: 'meeting', selectors: MEETING_CAPTION_SELECTORS },
      { tier: 'aria-live', selectors: ARIA_LIVE_SELECTORS }
    ];

    for (const bucket of buckets) {
      for (const selector of bucket.selectors) {
        let nodes = [];
        try {
          nodes = Array.from(doc.querySelectorAll(selector));
        } catch {
          nodes = [];
        }
        // Prefer candidates that already hold text, then first visible container
        const visible = nodes.filter((el) => isCaptionCandidateVisible(el, bucket.tier));
        if (visible.length === 0) continue;
        const withText = visible.find((el) => readContainerText(el).length > 0);
        return {
          element: withText || visible[0],
          selector,
          tier: bucket.tier
        };
      }
    }

    return null;
  }

  function clearTimers() {
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    if (state.maxWaitTimer) {
      clearTimeout(state.maxWaitTimer);
      state.maxWaitTimer = null;
    }
  }

  function flushPendingCaption({ silentIfEmpty = true } = {}) {
    clearTimers();
    if (!state.active || !state.container) return '';

    const rawText = readContainerText(state.container);
    if (!rawText || rawText === state.lastRawSnapshot) {
      return '';
    }

    const delta = trimRollingOverlap(state.committedHistory, rawText);
    state.lastRawSnapshot = rawText;
    if (!delta) {
      return '';
    }

    state.committedHistory = state.committedHistory
      ? `${state.committedHistory} ${delta}`.slice(-1200)
      : delta;
    state.lineCount += 1;

    const payload = {
      type: 'TIER1B_CAPTION_LINE',
      sessionId: state.sessionId,
      text: delta,
      rawText,
      timestamp: new Date().toISOString(),
      selector: state.selector,
      frameUrl: location.href
    };

    try {
      chrome.runtime.sendMessage(payload).catch(() => {});
    } catch {
      // Ignore if extension context invalidated
    }
    return delta;
  }

  function scheduleFlush() {
    if (!state.active) return;
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
    }
    state.debounceTimer = setTimeout(() => {
      flushPendingCaption();
    }, DEBOUNCE_MS);

    if (!state.maxWaitTimer) {
      state.maxWaitTimer = setTimeout(() => {
        flushPendingCaption();
      }, MAX_WAIT_MS);
    }
  }

  function attachObserverToContainer(container) {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    state.container = container;
    if (!container) return;

    state.observer = new MutationObserver(() => {
      if (!state.active) return;
      scheduleFlush();
    });
    state.observer.observe(container, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }

  function attachRebindWatcher() {
    if (state.rebindObserver) {
      state.rebindObserver.disconnect();
      state.rebindObserver = null;
    }
    if (!document.body) return;
    state.rebindObserver = new MutationObserver(() => {
      if (!state.active) return;
      if (state.container && state.container.isConnected) return;
      const reFound = detectLiveCaptionContainer(document);
      if (reFound?.element) {
        state.selector = reFound.selector;
        attachObserverToContainer(reFound.element);
        scheduleFlush();
      }
    });
    state.rebindObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  function probeAndStart(sessionId) {
    // Clean up any previous observer instance first
    if (state.active) {
      stop({ flush: false });
    }

    const match = detectLiveCaptionContainer(document);
    if (!match?.element) {
      return { found: false, frameUrl: location.href };
    }

    state.active = true;
    state.sessionId = sessionId || `t1b-${Date.now()}`;
    state.selector = match.selector;
    state.lastRawSnapshot = '';
    state.committedHistory = '';
    state.lineCount = 0;

    attachObserverToContainer(match.element);
    attachRebindWatcher();

    // If caption container already holds visible text, queue it via debounce
    const initialText = readContainerText(match.element);
    if (initialText) {
      scheduleFlush();
    }

    return {
      found: true,
      selector: match.selector,
      tier: match.tier,
      frameUrl: location.href,
      initialText
    };
  }

  function stop({ flush = true } = {}) {
    if (!state.active && !state.observer && !state.rebindObserver) {
      return { stopped: true, flushedText: '', lineCount: state.lineCount };
    }

    let flushedText = '';
    if (flush && state.active) {
      flushedText = flushPendingCaption() || '';
    }

    clearTimers();
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.rebindObserver) {
      state.rebindObserver.disconnect();
      state.rebindObserver = null;
    }

    const finalLineCount = state.lineCount;
    state.active = false;
    state.sessionId = null;
    state.selector = null;
    state.container = null;
    state.lastRawSnapshot = '';
    state.committedHistory = '';
    state.lineCount = 0;

    return {
      stopped: true,
      flushedText,
      lineCount: finalLineCount
    };
  }

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'TIER1B_PROBE_AND_START') {
        const res = probeAndStart(message.sessionId);
        sendResponse(res);
        return false;
      }
      if (message?.type === 'TIER1B_STOP') {
        const res = stop({ flush: message.flush !== false });
        sendResponse(res);
        return false;
      }
      return undefined;
    });
  } catch {
    // Ignore when running outside full extension messaging environment
  }

  window.addEventListener('pagehide', () => {
    if (state.active) {
      stop({ flush: false });
    }
  });

  window.__cpdTier1bCaptions = {
    probeAndStart,
    stop,
    getState: () => ({
      active: state.active,
      sessionId: state.sessionId,
      selector: state.selector,
      lineCount: state.lineCount
    }),
    _helpers: {
      normalizeText,
      trimRollingOverlap,
      detectLiveCaptionContainer
    }
  };
})();
