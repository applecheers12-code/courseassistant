/**
 * Zero-Cost Gemini REST API client using gemini-3.8-flash with thinkingLevel: "low".
 * Strictly reads the user's Free Tier API key from chrome.storage.local.
 */

import { getLocalSettings, getTestMode } from './storage.js';

export const GEMINI_MODEL_ID = 'gemini-3.8-flash';
export const GEMINI_TIMEOUT_MS = 90000;
export const GEMINI_ENDPOINT =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL_ID}:generateContent`;

export class GeminiFallbackError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'GeminiFallbackError';
    this.code = code; // 'FORCE_DRIVE_OCR' | 'NO_API_KEY' | 'HTTP_429' | 'HTTP_500' | 'HTTP_502' | 'HTTP_503' | 'HTTP_504' | 'TIMEOUT'
  }
}

async function callGeminiFlash(
  parts,
  { kind, courseName, pageTitle, responseMimeType = null, timeoutMs = GEMINI_TIMEOUT_MS, maxAttempts = 2 }
) {
  const settings = await getLocalSettings();
  const testMode = await getTestMode();

  if (settings.forceDriveOcrMode) {
    throw new GeminiFallbackError('Force $0 Drive OCR Mode is enabled.', 'FORCE_DRIVE_OCR');
  }

  if (testMode.enabled && testMode.simulateGemini429) {
    throw new GeminiFallbackError('Gemini Free Tier HTTP 429 simulated for E2E verification.', 'HTTP_429');
  }

  if (testMode.enabled && testMode.simulateGemini200) {
    if (kind === 'translate-batch') {
      return JSON.stringify([
        { id: '__mock__', zhHant: '這是模擬的繁體中文即時翻譯。' }
      ]);
    }

    if (kind === 'translate-audio-chunk') {
      return JSON.stringify([
        {
          speaker: 'Speaker',
          en: 'Welcome everyone, let us review the rollout plan.',
          zhHant: '歡迎大家，我們來檢視這次的推行計畫。'
        }
      ]);
    }

    if (kind === 'meeting') {
      return [
        `### Meeting Summary & Transcript (${courseName})`,
        `Meeting: ${pageTitle || 'Recorded Web Meeting'}`,
        '',
        '#### Executive Summary',
        '- Reviewed Q4 rollout milestones, API quota isolation, and documentation sync workflow.',
        '',
        '#### Key Decisions',
        '- Agreed to keep per-user API keys in `chrome.storage.local` and chunk recordings under 15 minutes.',
        '',
        '#### Action Items & Owners',
        '- **Team:** Test Live CC capture on Zoom Web, Google Meet, and GoToMeeting.',
        '',
        '#### Clean Transcript',
        '- [00:00] Let us verify the meeting tab audio and live caption workflows.'
      ].join('\n');
    }

    if (kind === 'audio') {
      return [
        `### Lecture Audio Study Notes (${courseName})`,
        `Source: ${pageTitle || 'Recorded Tab Audio'}`,
        '',
        '#### (a) Clean Transcript',
        '- [00:00] Welcome to this lecture segment captured via noise-proof tab audio.',
        '- [00:05] Key concept: isolating internal browser audio preserves clarity without microphone noise.',
        '',
        '#### (b) Key Revision Bullets & Code Explanations',
        '- MV3 `chrome.tabCapture.getMediaStreamId()` passes a stream token to an offscreen document.',
        '- Routing `createMediaStreamSource(stream).connect(audioCtx.destination)` keeps playback unmuted.',
        '',
        '#### (c) 3 Self-Test Questions',
        '1. Why does MV3 require an Offscreen Document for `MediaRecorder`?',
        '2. How do you prevent tab audio from muting when capturing `chromeMediaSource: "tab"`?',
        '3. Which storage area keeps recording state safe across service worker restarts?'
      ].join('\n');
    }

    return [
      `### Visual Slide & Diagram Notes (${courseName})`,
      `Source: ${pageTitle || 'Captured Screen'}`,
      '',
      '#### Extracted Slide Text & Diagram Explanation',
      '- Diagram outlines a cloud-native architecture with API Gateway, Auth Service, and Event Queue.',
      '- Zero-trust validation occurs before queuing asynchronous worker tasks.',
      '',
      '#### Key Takeaways',
      '- Decoupled queues absorb burst load without dropping requests.',
      '- Structured Markdown notes synced cleanly to Google Docs and NotebookLM.'
    ].join('\n');
  }

  const apiKey = String(settings.geminiApiKey || '').trim();
  if (!apiKey) {
    throw new GeminiFallbackError('No Gemini Free Tier API key configured in local storage.', 'NO_API_KEY');
  }

  const generationConfig = {
    thinkingConfig: {
      thinkingLevel: 'low'
    }
  };
  if (responseMimeType) {
    generationConfig.responseMimeType = responseMimeType;
  }

  const body = {
    contents: [{ parts }],
    generationConfig
  };

  const effectiveTimeoutMs = Math.max(1000, Number(timeoutMs) || GEMINI_TIMEOUT_MS);
  const effectiveMaxAttempts = Math.max(1, Number(maxAttempts) || 2);

  let response;
  for (let attempt = 0; attempt < effectiveMaxAttempts; attempt += 1) {
    try {
      response = await fetch(GEMINI_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(effectiveTimeoutMs)
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new GeminiFallbackError(
          `Gemini API request timed out after ${Math.round(effectiveTimeoutMs / 1000)}s.`,
          'TIMEOUT'
        );
      }
      throw new GeminiFallbackError(err?.message || 'Network request failed.', 'NETWORK');
    }

    if (
      (response.status === 503 || response.status === 502 || response.status === 504) &&
      attempt + 1 < effectiveMaxAttempts
    ) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    break;
  }

  if (response.status === 429) {
    throw new GeminiFallbackError('Gemini Free Tier rate limit (HTTP 429) reached.', 'HTTP_429');
  }

  if (
    response.status === 500 ||
    response.status === 502 ||
    response.status === 503 ||
    response.status === 504
  ) {
    throw new GeminiFallbackError(
      `Gemini API temporarily unavailable (HTTP ${response.status}).`,
      `HTTP_${response.status}`
    );
  }

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API error (${response.status}): ${errText.slice(0, 220)}`);
  }

  const payload = await response.json();
  const text = (payload?.candidates?.[0]?.content?.parts || [])
    .map((p) => p?.text || '')
    .join('\n')
    .trim();

  if (!text) {
    throw new Error('Gemini returned an empty response.');
  }

  return text;
}

/**
 * Optional text-only meeting summary from an already-transcribed plain-text transcript
 * (never uploads raw audio).
 */
export async function summarizeMeetingTranscriptText(
  transcriptText,
  { courseName, meetingTitle, platform } = {}
) {
  const cleanTranscript = String(transcriptText || '').trim();
  if (!cleanTranscript) {
    throw new Error('Empty transcript text for summary.');
  }
  const platformLabel = platform || 'Web Meeting';
  const resolvedTitle = meetingTitle || 'Untitled Meeting';
  const prompt = [
    `You are an executive meeting scribe and study assistant filing notes into "${courseName || 'Course'}".`,
    `Summarize this ${platformLabel} transcript from "${resolvedTitle}" and output concise Markdown with these exact sections:`,
    `#### Executive Summary`,
    `(2-4 crisp bullet points)`,
    `#### Key Decisions`,
    `(bullet list; write "None noted." if none)`,
    `#### Action Items & Owners`,
    `(bullet list formatted as "- **Owner:** Task"; write "None noted." if none)`,
    '',
    'Transcript:',
    cleanTranscript
  ].join('\n');

  return callGeminiFlash([{ text: prompt }], {
    kind: 'meeting',
    courseName: courseName || 'Course',
    pageTitle: `${platformLabel} — ${resolvedTitle}`
  });
}

/**
 * Transcribe & summarize a web meeting audio clip (Zoom, Meet, GoToMeeting)
 * using gemini-3.8-flash (thinkingLevel: low).
 */
export async function analyzeMeetingAudio(
  base64Audio,
  mimeType,
  { courseName, meetingTitle, platform }
) {
  const platformLabel = platform || 'Web Meeting';
  const resolvedTitle = meetingTitle || 'Untitled Meeting';
  const prompt = [
    `You are an executive meeting scribe and study assistant filing notes into "${courseName}".`,
    `Analyze this ${platformLabel} audio clip from "${resolvedTitle}" and output concise Markdown with these exact sections:`,
    `#### Executive Summary`,
    `(2-4 crisp bullet points)`,
    `#### Key Decisions`,
    `(bullet list; write "None noted." if none)`,
    `#### Action Items & Owners`,
    `(bullet list formatted as "- **Owner:** Task"; write "None noted." if none)`,
    `#### Clean Transcript`,
    `(concise timestamped speaker/topic paragraphs)`
  ].join('\n');

  return callGeminiFlash(
    [
      { text: prompt },
      {
        inlineData: {
          mimeType: mimeType || 'audio/webm',
          data: base64Audio
        }
      }
    ],
    { kind: 'meeting', courseName, pageTitle: `${platformLabel} — ${resolvedTitle}` }
  );
}

/**
 * Transcribe & structure a recorded WebM tab audio clip using gemini-3.8-flash (thinkingLevel: low).
 */
export async function analyzeRecordedAudio(base64Audio, mimeType, { courseName, pageTitle }) {
  const prompt = [
    `You are a concise academic CPD study assistant for the course "${courseName}".`,
    `Analyze this lecture audio clip from "${pageTitle || 'course video'}" and output structured Markdown with:`,
    `1. **Clean Transcript** (with approximate timestamps if discernible)`,
    `2. **Key Revision Bullets & Code Explanations**`,
    `3. **3 Self-Test Questions** (with brief answers hidden or underneath)`
  ].join('\n');

  return callGeminiFlash(
    [
      { text: prompt },
      {
        inlineData: {
          mimeType: mimeType || 'audio/webm',
          data: base64Audio
        }
      }
    ],
    { kind: 'audio', courseName, pageTitle }
  );
}

/**
 * Transcribe slide text/code and explain diagrams/graphs from a PNG screen capture.
 */
export async function analyzeScreenCapture(
  base64Png,
  { courseName, pageTitle, timeoutMs = GEMINI_TIMEOUT_MS, maxAttempts = 2 }
) {
  const prompt = [
    `You are a concise academic CPD study assistant for the course "${courseName}".`,
    `Inspect this lecture slide or diagram captured from "${pageTitle || 'active tab'}" and output structured Markdown:`,
    `- Transcribe all visible slide text, equations, and code blocks accurately.`,
    `- Explain any charts, architectures, or diagrams concisely.`,
    `- Summarize 2-4 crisp revision bullets.`
  ].join('\n');

  return callGeminiFlash(
    [
      { text: prompt },
      {
        inlineData: {
          mimeType: 'image/png',
          data: base64Png
        }
      }
    ],
    { kind: 'screen', courseName, pageTitle, timeoutMs, maxAttempts }
  );
}

function parseJsonArrayFromGemini(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

/**
 * Fallback batched EN -> Traditional Chinese (zh-Hant) translator.
 * Called ONLY when Chrome's on-device self.Translator API is unavailable.
 *
 * @param {Array<{ id: string, en: string }>} items
 * @returns {Promise<Record<string, string>>}
 */
export async function translateMeetingBatch(items) {
  const cleanItems = (items || []).filter((it) => it?.id && it?.en);
  if (cleanItems.length === 0) return {};

  const testMode = await getTestMode();
  if (testMode.enabled && testMode.simulateGemini200) {
    const out = {};
    for (const item of cleanItems) {
      out[item.id] = `【繁中測試翻譯】${item.en}`;
    }
    return out;
  }

  const prompt = [
    'Translate each English meeting caption below into natural, idiomatic Traditional Chinese (繁體中文, zh-Hant).',
    'Return ONLY a valid JSON array matching the input IDs with exact format:',
    '[{"id":"...","zhHant":"..."}]',
    '',
    JSON.stringify(cleanItems.map(({ id, en }) => ({ id, en })))
  ].join('\n');

  const raw = await callGeminiFlash([{ text: prompt }], {
    kind: 'translate-batch',
    courseName: 'Live Translate',
    pageTitle: 'Meeting Batch Translation'
  });

  const parsed = parseJsonArrayFromGemini(raw);
  const result = {};
  if (Array.isArray(parsed)) {
    for (const row of parsed) {
      if (row?.id && typeof row?.zhHant === 'string') {
        result[row.id] = row.zhHant.trim();
      }
    }
  }
  return result;
}

/**
 * Audio-chunk fallback (18s): transcribes English audio (and optionally translates to zh-Hant)
 * with strict JSON output and minimal stateless prompt.
 */
export async function transcribeAndTranslateAudioChunk(
  base64Audio,
  mimeType,
  { courseName, meetingTitle, transcribeOnly = false } = {}
) {
  const prompt = transcribeOnly
    ? 'Transcribe spoken English as JSON array [{"en":"..."}], or [] if no speech.'
    : [
        'Transcribe spoken English and translate to Traditional Chinese (zh-Hant).',
        'Return ONLY JSON array [{"en":"...","zhHant":"..."}], or [] if no speech.'
      ].join('\n');

  const raw = await callGeminiFlash(
    [
      { text: prompt },
      {
        inlineData: {
          mimeType: mimeType || 'audio/webm',
          data: base64Audio
        }
      }
    ],
    {
      kind: 'translate-audio-chunk',
      courseName: courseName || 'Meeting',
      pageTitle: meetingTitle || '18s Audio Chunk',
      responseMimeType: 'application/json'
    }
  );

  const parsed = parseJsonArrayFromGemini(raw);
  return Array.isArray(parsed)
    ? parsed
        .filter((r) => typeof r?.en === 'string' && r.en.trim())
        .map((r) => ({
          speaker: String(r.speaker || '').trim(),
          en: r.en.trim(),
          zhHant: transcribeOnly ? '' : String(r.zhHant || '').trim()
        }))
    : [];
}
