/**
 * On-device Chrome Translator API (self.Translator) + sequential FIFO queue
 * and UTF-8 with BOM (.txt) exporter for Live Translate (EN -> zh-Hant).
 *
 * Strictly uses `self.Translator` (never deprecated `window.ai.translator`).
 */

export const TRANSLATE_PAIR = {
  sourceLanguage: 'en',
  targetLanguage: 'zh-Hant'
};

function getTranslatorHost() {
  const scope = typeof self !== 'undefined' ? self : globalThis;
  return 'Translator' in scope ? scope.Translator : null;
}

/**
 * Check availability of Chrome's built-in on-device Translator API.
 * @returns {Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>}
 */
export async function checkOnDeviceTranslatorAvailability() {
  const api = getTranslatorHost();
  if (!api || typeof api.availability !== 'function') {
    return 'unavailable';
  }
  try {
    const status = await api.availability(TRANSLATE_PAIR);
    return status || 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Instantiate the on-device Translator inside an active user gesture (button click)
 * and forward model download progress events.
 */
export async function createOnDeviceTranslator({ onProgress, signal } = {}) {
  const api = getTranslatorHost();
  if (!api || typeof api.create !== 'function') {
    throw new Error('Chrome self.Translator API is unavailable.');
  }

  const createOpts = {
    ...TRANSLATE_PAIR,
    monitor(m) {
      if (!m || typeof m.addEventListener !== 'function') return;
      m.addEventListener('downloadprogress', (e) => {
        if (typeof onProgress === 'function') {
          const loaded = typeof e?.loaded === 'number' ? e.loaded : 0;
          onProgress(loaded);
        }
      });
    }
  };
  if (signal) {
    createOpts.signal = signal;
  }

  return api.create(createOpts);
}

/**
 * Sequential single-flight FIFO translation queue.
 * Ensures committed captions translate one-by-one in order without dropping rapid speech.
 */
export function createSequentialTranslationQueue(translateFn) {
  let chain = Promise.resolve();
  const inFlightIds = new Set();

  return {
    hasPending(id) {
      return inFlightIds.has(id);
    },
    enqueue(id, taskFn) {
      if (id && inFlightIds.has(id)) {
        return chain;
      }
      if (id) inFlightIds.add(id);

      const run = chain.then(async () => {
        try {
          return await taskFn(translateFn);
        } finally {
          if (id) inFlightIds.delete(id);
        }
      });

      chain = run.catch(() => {});
      return run;
    },
    async waitForIdle() {
      await chain;
    }
  };
}

/**
 * Format buffered entries into a UTF-8 with BOM (\uFEFF) .txt transcript
 * supporting Bilingual (EN + 繁體中文) or Traditional Chinese Only modes.
 */
export function formatTranslatedTxt(
  entries,
  { mode = 'bilingual', meetingTitle = '', courseName = '' } = {}
) {
  const safeMode = mode === 'zh-only' ? 'zh-only' : 'bilingual';
  const headerLines = [
    meetingTitle ? `Meeting: ${meetingTitle}` : 'Meeting Live Translation',
    courseName ? `Course: ${courseName}` : '',
    `Exported: ${new Date().toLocaleString()}`,
    `Mode: ${safeMode === 'zh-only' ? 'Traditional Chinese Only (繁體中文)' : 'Bilingual (EN + 繁體中文)'}`,
    '========================================',
    ''
  ].filter((line, idx, arr) => line !== '' || idx === arr.length - 1);

  const bodyBlocks = [];
  for (const entry of entries || []) {
    const ts = entry.timestamp ? `[${entry.timestamp}] ` : '';
    const speaker = entry.speaker ? `${entry.speaker}: ` : '';
    const enText = String(entry.en || '').trim();
    const zhText = String(entry.zhHant || '').trim() || (enText ? '(Pending translation...)' : '');

    if (safeMode === 'zh-only') {
      if (zhText) {
        bodyBlocks.push(`${ts}${speaker}${zhText}`);
      }
    } else {
      const prefixIndent = ' '.repeat((ts + speaker).length);
      const firstLine = `${ts}${speaker}${enText}`;
      const secondLine = `${prefixIndent}${zhText}`;
      bodyBlocks.push(`${firstLine}\n${secondLine}`);
    }
  }

  return `\uFEFF${headerLines.join('\n')}\n${bodyBlocks.join('\n\n')}\n`;
}
