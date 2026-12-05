/**
 * Tier 1 Zero-AI-Cost Caption Scraper + WebVTT/SRT & HLS Subtitle Playlist Parsers.
 * IMPORTANT: `scrapeCaptionsFromPage` MUST remain completely self-contained (zero external references)
 * so chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: scrapeCaptionsFromPage })
 * serializes it cleanly into any frame.
 */

function formatTimestamp(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
}

function parseTimestampToSeconds(raw) {
  const clean = String(raw || '').trim().replace(',', '.');
  const parts = clean.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/**
 * Parse WebVTT or SRT text into `{ start, text }[]`, ignoring NOTE/STYLE/REGION/X-TIMESTAMP-MAP blocks.
 */
export function parseVttOrSrtText(rawText) {
  const lines = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  let currentTime = null;
  let buffer = [];
  let skipBlock = false;

  const flush = () => {
    if (currentTime !== null && buffer.length > 0) {
      const cleaned = decodeHtmlEntities(
        buffer
          .join(' ')
          .replace(/<[^>]+>/g, '')
          .replace(/\s+/g, ' ')
          .trim()
      );
      if (cleaned) {
        cues.push({ start: currentTime, text: cleaned });
      }
    }
    currentTime = null;
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed) {
      flush();
      skipBlock = false;
      continue;
    }

    if (skipBlock) continue;

    if (
      trimmed.startsWith('WEBVTT') ||
      trimmed.startsWith('X-TIMESTAMP-MAP') ||
      trimmed.startsWith('Kind:') ||
      trimmed.startsWith('Language:')
    ) {
      continue;
    }

    if (
      trimmed === 'NOTE' ||
      trimmed.startsWith('NOTE ') ||
      trimmed === 'STYLE' ||
      trimmed.startsWith('STYLE ') ||
      trimmed === 'REGION' ||
      trimmed.startsWith('REGION ')
    ) {
      flush();
      skipBlock = true;
      continue;
    }

    if (trimmed.includes('-->')) {
      flush();
      const startPart = trimmed.split('-->')[0].trim().split(/\s+/)[0];
      currentTime = parseTimestampToSeconds(startPart);
      continue;
    }

    if (currentTime === null && /^\d+$/.test(trimmed)) {
      continue;
    }

    if (currentTime !== null) {
      buffer.push(trimmed);
    }
  }

  flush();
  return cues;
}

/**
 * Sort cues chronologically, deduplicate consecutive or overlapping HLS boundary cues,
 * and format as `[MM:SS] text` lines.
 */
export function formatAndDedupeCues(cues) {
  const sorted = [...(cues || [])].sort((a, b) => (a.start || 0) - (b.start || 0));
  const out = [];
  let lastText = '';

  for (const cue of sorted) {
    const clean = String(cue.text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean === lastText) continue;
    lastText = clean;
    out.push(`[${formatTimestamp(cue.start)}] ${clean}`);
  }

  return out;
}

/**
 * Group chronologically sorted, deduplicated cues into compact 60-second paragraphs
 * (`[MM:SS] sentence 1 sentence 2 ...`) separated by blank lines.
 */
export function formatCuesIntoMinuteParagraphs(cues, bucketSeconds = 60) {
  const sorted = [...(cues || [])].sort((a, b) => (a.start || 0) - (b.start || 0));
  const buckets = new Map();
  let lastText = '';
  let cueCount = 0;

  for (const cue of sorted) {
    const clean = String(cue.text || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean === lastText) continue;
    lastText = clean;
    cueCount += 1;

    const startSec = Math.max(0, Number(cue.start) || 0);
    const bucketIdx = Math.floor(startSec / bucketSeconds);
    if (!buckets.has(bucketIdx)) {
      buckets.set(bucketIdx, { firstStart: startSec, parts: [] });
    }
    buckets.get(bucketIdx).parts.push(clean);
  }

  const paragraphs = Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, group]) => `[${formatTimestamp(group.firstStart)}] ${group.parts.join(' ')}`);

  return {
    paragraphs,
    cueCount,
    paragraphCount: paragraphs.length,
    transcript: paragraphs.join('\n\n')
  };
}

export function isStoryboardOrThumbnailUrl(url) {
  return /(storyboard|thumbnails?|thumbs?|sprite|preview|\.bif\b)/i.test(String(url || ''));
}

/**
 * Extract `#EXT-X-MEDIA:TYPE=SUBTITLES,...URI="..."` playlist URLs from a master M3U8,
 * sorted so English / DEFAULT=YES tracks are tried first.
 */
export function extractSubtitlePlaylistUrlsFromM3u8(m3u8Text, baseUrl) {
  const lines = String(m3u8Text || '').replace(/\r\n?/g, '\n').split('\n');
  const candidates = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#EXT-X-MEDIA:') || !/TYPE=SUBTITLES/i.test(trimmed)) {
      continue;
    }
    const uriMatch = trimmed.match(/URI="([^"]+)"/i);
    if (!uriMatch) continue;

    let resolved;
    try {
      resolved = new URL(uriMatch[1], baseUrl).toString();
    } catch {
      continue;
    }

    const langMatch = trimmed.match(/LANGUAGE="([^"]+)"/i);
    const nameMatch = trimmed.match(/NAME="([^"]+)"/i);
    const isDefault = /DEFAULT=YES/i.test(trimmed);
    const lang = (langMatch?.[1] || '').toLowerCase();
    const label = (nameMatch?.[1] || '').toLowerCase();

    let score = 0;
    if (lang.startsWith('en') || /\benglish\b/.test(label)) score += 10;
    if (isDefault) score += 3;
    if (/forced/i.test(trimmed)) score -= 5;

    candidates.push({ url: resolved, score });
  }

  candidates.sort((a, b) => b.score - a.score);
  return [...new Set(candidates.map((c) => c.url))];
}

/**
 * Extract segment URLs (.vtt / subtitle chunks) from an HLS subtitle media playlist.
 */
export function extractVttSegmentUrlsFromM3u8(m3u8Text, baseUrl) {
  const lines = String(m3u8Text || '').replace(/\r\n?/g, '\n').split('\n');
  const urls = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    try {
      const resolved = new URL(trimmed, baseUrl).toString();
      if (!/\.(ts|m4s|mp4|m4a|aac|key)(\?|$)/i.test(resolved)) {
        urls.push(resolved);
      }
    } catch {
      // ignore invalid URL line
    }
  }

  return [...new Set(urls)];
}

/**
 * Self-contained page/frame scraper injected via chrome.scripting.executeScript({ allFrames: true }).
 * Collects inline YouTube/HTML5 cues AND discovers candidate VTT/SRT/M3U8 URLs across Shadow DOM,
 * performance resource entries, and Next.js / inline script payloads for CORS-free SW resolution.
 */
export async function scrapeCaptionsFromPage() {
  const formatTs = (totalSeconds) => {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
  };

  const parseTs = (raw) => {
    const clean = String(raw || '').trim().replace(',', '.');
    const parts = clean.split(':').map((p) => parseFloat(p));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  };

  const decodeEntities = (str) =>
    String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ');

  const parseVttOrSrt = (rawText) => {
    const lines = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const cues = [];
    let currentTime = null;
    let buffer = [];
    let skipBlock = false;

    const flush = () => {
      if (currentTime !== null && buffer.length > 0) {
        const cleaned = decodeEntities(
          buffer
            .join(' ')
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
        );
        if (cleaned) cues.push({ start: currentTime, text: cleaned });
      }
      currentTime = null;
      buffer = [];
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flush();
        skipBlock = false;
        continue;
      }
      if (skipBlock) continue;
      if (
        trimmed.startsWith('WEBVTT') ||
        trimmed.startsWith('X-TIMESTAMP-MAP') ||
        trimmed.startsWith('Kind:') ||
        trimmed.startsWith('Language:')
      ) {
        continue;
      }
      if (
        trimmed === 'NOTE' ||
        trimmed.startsWith('NOTE ') ||
        trimmed === 'STYLE' ||
        trimmed.startsWith('STYLE ') ||
        trimmed === 'REGION' ||
        trimmed.startsWith('REGION ')
      ) {
        flush();
        skipBlock = true;
        continue;
      }
      if (trimmed.includes('-->')) {
        flush();
        const startPart = trimmed.split('-->')[0].trim().split(/\s+/)[0];
        currentTime = parseTs(startPart);
        continue;
      }
      if (currentTime === null && /^\d+$/.test(trimmed)) continue;
      if (currentTime !== null) buffer.push(trimmed);
    }
    flush();
    return cues;
  };

  const groupCuesIntoMinutes = (cues, bucketSeconds = 60) => {
    const sorted = [...(cues || [])].sort((a, b) => (a.start || 0) - (b.start || 0));
    const buckets = new Map();
    let lastText = '';
    let cueCount = 0;

    for (const cue of sorted) {
      const clean = String(cue.text || '').replace(/\s+/g, ' ').trim();
      if (!clean || clean === lastText) continue;
      lastText = clean;
      cueCount += 1;
      const startSec = Math.max(0, Number(cue.start) || 0);
      const bucketIdx = Math.floor(startSec / bucketSeconds);
      if (!buckets.has(bucketIdx)) {
        buckets.set(bucketIdx, { firstStart: startSec, parts: [] });
      }
      buckets.get(bucketIdx).parts.push(clean);
    }

    const paragraphs = Array.from(buckets.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, group]) => `[${formatTs(group.firstStart)}] ${group.parts.join(' ')}`);

    return {
      cueCount,
      paragraphCount: paragraphs.length,
      transcript: paragraphs.join('\n\n')
    };
  };

  const queryAllDeep = (root, selector) => {
    const results = [];
    const seen = new Set();
    const walk = (node) => {
      if (!node || typeof node.querySelectorAll !== 'function') return;
      for (const el of node.querySelectorAll(selector)) {
        if (!seen.has(el)) {
          seen.add(el);
          results.push(el);
        }
      }
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root);
    return results;
  };

  const trackUrlSet = new Set();
  const manifestUrlSet = new Set();

  const addCandidateUrl = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    const unescaped = rawUrl
      .replace(/\\u0026/gi, '&')
      .replace(/\\\//g, '/')
      .trim();
    if (!unescaped) return;
    let abs;
    try {
      abs = new URL(unescaped, window.location.href).toString();
    } catch {
      return;
    }
    if (/(storyboard|thumbnails?|thumbs?|sprite|preview|\.bif\b)/i.test(abs)) return;
    if (/\.(m3u8)(\?|$)/i.test(abs)) {
      manifestUrlSet.add(abs);
    } else if (/\.(vtt|srt|ttml)(\?|$)/i.test(abs) || /(timedtext|captions?|subtitles?)/i.test(abs)) {
      if (!/\.(js|css|png|jpe?g|webp|svg|woff2?|ts|m4s|mp4|m4a|aac)(\?|$)/i.test(abs)) {
        trackUrlSet.add(abs);
      }
    }
  };

  // Discover candidate track/manifest URLs from <track>, performance entries, and Next.js / script JSON
  for (const trackEl of queryAllDeep(document, 'track')) {
    if (trackEl.src) addCandidateUrl(trackEl.src);
    else if (trackEl.getAttribute('src')) addCandidateUrl(trackEl.getAttribute('src'));
  }

  try {
    for (const entry of performance.getEntriesByType('resource') || []) {
      addCandidateUrl(entry.name);
    }
  } catch {
    // ignore performance API restrictions
  }

  try {
    const urlPattern = /https?:\/\/[^"'\s<>\\]+\.(?:vtt|srt|m3u8)(?:\?[^"'\s<>\\]*)?/gi;
    const nextData = document.getElementById('__NEXT_DATA__');
    if (nextData?.textContent) {
      for (const match of nextData.textContent.match(urlPattern) || []) {
        addCandidateUrl(match);
      }
    }
    for (const script of document.querySelectorAll('script:not([src])')) {
      const txt = script.textContent || '';
      if (!txt || txt.length > 800000) continue;
      if (txt.includes('.vtt') || txt.includes('.srt') || txt.includes('.m3u8')) {
        for (const match of txt.match(urlPattern) || []) {
          addCandidateUrl(match);
        }
      }
    }
  } catch {
    // ignore script scan failures
  }

  const host = (window.location.hostname || '').toLowerCase();

  // 1. YouTube Transcript DOM or Player Caption Tracks
  if (host.includes('youtube.com') || host.includes('youtu.be')) {
    const domSegments = Array.from(document.querySelectorAll('ytd-transcript-segment-renderer'));
    if (domSegments.length > 0) {
      const rawCues = [];
      for (const seg of domSegments) {
        const ts = seg.querySelector('.segment-timestamp')?.textContent?.trim() || '00:00';
        const txt = seg.querySelector('.segment-text')?.textContent?.replace(/\s+/g, ' ').trim();
        if (txt) rawCues.push({ start: parseTs(ts), text: txt });
      }
      const grouped = groupCuesIntoMinutes(rawCues);
      if (grouped.cueCount > 0) {
        return {
          ok: true,
          source: 'youtube-transcript-panel',
          cueCount: grouped.cueCount,
          paragraphCount: grouped.paragraphCount,
          pageTitle: document.title,
          pageUrl: window.location.href,
          transcript: grouped.transcript,
          candidateTrackUrls: Array.from(trackUrlSet),
          candidateManifestUrls: Array.from(manifestUrlSet)
        };
      }
    }

    let tracks =
      window.ytInitialPlayerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks || null;

    if (!tracks) {
      for (const script of document.querySelectorAll('script')) {
        const text = script.textContent || '';
        const marker = '"captionTracks":';
        const idx = text.indexOf(marker);
        if (idx >= 0) {
          const rest = text.slice(idx + marker.length);
          const match = rest.match(/^\s*(\[[\s\S]*?\])/);
          if (match) {
            try {
              tracks = JSON.parse(match[1]);
              break;
            } catch {
              // continue scanning
            }
          }
        }
      }
    }

    if (Array.isArray(tracks) && tracks.length > 0) {
      const preferred =
        tracks.find((t) => (t.languageCode || '').startsWith('en') && t.kind !== 'asr') ||
        tracks.find((t) => (t.languageCode || '').startsWith('en')) ||
        tracks[0];
      if (preferred?.baseUrl) {
        try {
          const url = new URL(preferred.baseUrl);
          url.searchParams.set('fmt', 'json3');
          const resp = await fetch(url.toString());
          if (resp.ok) {
            const data = await resp.json();
            const cues = (data?.events || [])
              .filter((ev) => Array.isArray(ev.segs))
              .map((ev) => ({
                start: (ev.tStartMs || 0) / 1000,
                text: ev.segs.map((s) => s.utf8 || '').join('')
              }));
            const grouped = groupCuesIntoMinutes(cues);
            if (grouped.cueCount > 0) {
              return {
                ok: true,
                source: 'youtube-timedtext-api',
                cueCount: grouped.cueCount,
                paragraphCount: grouped.paragraphCount,
                pageTitle: document.title,
                pageUrl: window.location.href,
                transcript: grouped.transcript,
                candidateTrackUrls: Array.from(trackUrlSet),
                candidateManifestUrls: Array.from(manifestUrlSet)
              };
            }
          }
        } catch {
          // Fall through to HTML5 track check
        }
      }
    }
  }

  // 2. HTML5 <video> textTracks & <track> elements (including open Shadow DOM)
  const videos = queryAllDeep(document, 'video');
  let bestInlineResult = null;

  for (const video of videos) {
    const tracks = Array.from(video.textTracks || []).filter(
      (t) => t.kind === 'captions' || t.kind === 'subtitles' || !t.kind
    );

    // Prefer currently showing / English tracks first
    tracks.sort((a, b) => {
      const score = (t) =>
        (t.mode === 'showing' ? 4 : 0) +
        ((t.language || '').toLowerCase().startsWith('en') ? 2 : 0);
      return score(b) - score(a);
    });

    for (const track of tracks) {
      const prevMode = track.mode;
      if (track.mode === 'disabled') {
        track.mode = 'hidden';
      }
      if (!track.cues || track.cues.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
      if (track.cues && track.cues.length > 0) {
        const cues = Array.from(track.cues).map((c) => ({
          start: c.startTime || 0,
          text: decodeEntities(String(c.text || '').replace(/<[^>]+>/g, ''))
        }));
        if (prevMode === 'disabled') {
          track.mode = 'disabled';
        }
        const grouped = groupCuesIntoMinutes(cues);
        if (grouped.cueCount > 0 && (!bestInlineResult || grouped.cueCount > bestInlineResult.cueCount)) {
          bestInlineResult = {
            ok: true,
            source: 'html5-textTracks',
            cueCount: grouped.cueCount,
            paragraphCount: grouped.paragraphCount,
            pageTitle: document.title,
            pageUrl: window.location.href,
            transcript: grouped.transcript
          };
        }
      } else if (prevMode === 'disabled') {
        track.mode = 'disabled';
      }
    }

    // Fallback: directly fetch <track src="..."> (handles data:, blob:, same-origin)
    const trackElements = queryAllDeep(video, 'track[kind="captions"], track[kind="subtitles"], track');
    for (const el of trackElements) {
      if (!el.src) continue;
      addCandidateUrl(el.src);
      try {
        const resp = await fetch(el.src);
        if (!resp.ok) continue;
        const vttText = await resp.text();
        const cues = parseVttOrSrt(vttText);
        const grouped = groupCuesIntoMinutes(cues);
        if (grouped.cueCount > 0 && (!bestInlineResult || grouped.cueCount > bestInlineResult.cueCount)) {
          bestInlineResult = {
            ok: true,
            source: 'html5-track-fetch',
            cueCount: grouped.cueCount,
            paragraphCount: grouped.paragraphCount,
            pageTitle: document.title,
            pageUrl: window.location.href,
            transcript: grouped.transcript
          };
        }
      } catch {
        // Cross-origin CDN tracks may fail CORS in page context; service worker fetches them via candidateTrackUrls
      }
    }
  }

  if (bestInlineResult) {
    return {
      ...bestInlineResult,
      candidateTrackUrls: Array.from(trackUrlSet),
      candidateManifestUrls: Array.from(manifestUrlSet)
    };
  }

  return {
    ok: false,
    videoFound: videos.length > 0,
    reason: videos.length === 0
      ? 'No HTML5 video or YouTube captions found on this page.'
      : 'Video detected, but no captions or subtitle tracks are available.',
    pageTitle: document.title,
    pageUrl: window.location.href,
    candidateTrackUrls: Array.from(trackUrlSet),
    candidateManifestUrls: Array.from(manifestUrlSet)
  };
}

/**
 * Self-contained MAIN-world extractor for YouTube tabs (`chrome.scripting.executeScript({ world: 'MAIN' })`).
 * Reads live `movie_player.getPlayerResponse().captions` (including across SPA navigations),
 * supports json3/vtt/XML timedtext, and falls back to auto-opening YouTube's built-in "Show transcript" panel.
 */
export async function extractYouTubeTranscriptInMainWorld() {
  const formatTs = (totalSeconds) => {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
  };

  const parseTs = (raw) => {
    const clean = String(raw || '').trim().replace(',', '.');
    const parts = clean.split(':').map((p) => parseFloat(p));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  };

  const decodeEntities = (str) =>
    String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&nbsp;/g, ' ');

  const groupCuesIntoMinutes = (cues) => {
    const deduped = [];
    let prevText = '';
    for (const cue of cues || []) {
      const clean = decodeEntities(String(cue?.text || '').replace(/<[^>]+>/g, ''))
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean || clean === prevText) continue;
      prevText = clean;
      deduped.push({ start: Number(cue?.start) || 0, text: clean });
    }
    if (!deduped.length) return { cueCount: 0, paragraphCount: 0, transcript: '' };

    const buckets = new Map();
    for (const item of deduped) {
      const bucketIdx = Math.floor(Math.max(0, item.start) / 60);
      if (!buckets.has(bucketIdx)) {
        buckets.set(bucketIdx, { firstStart: item.start, parts: [] });
      }
      buckets.get(bucketIdx).parts.push(item.text);
    }

    const paragraphs = Array.from(buckets.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, group]) => `[${formatTs(group.firstStart)}] ${group.parts.join(' ')}`);

    return {
      cueCount: deduped.length,
      paragraphCount: paragraphs.length,
      transcript: paragraphs.join('\n\n')
    };
  };

  const parseVtt = (rawText) => {
    const lines = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const cues = [];
    let currentTime = null;
    let buf = [];
    let skip = false;

    const flush = () => {
      if (currentTime !== null && buf.length > 0) {
        cues.push({ start: currentTime, text: buf.join(' ') });
      }
      currentTime = null;
      buf = [];
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flush();
        skip = false;
        continue;
      }
      if (skip) continue;
      if (/^(WEBVTT|X-TIMESTAMP-MAP|Kind:|Language:)/.test(trimmed)) continue;
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(trimmed)) {
        flush();
        skip = true;
        continue;
      }
      if (trimmed.includes('-->')) {
        flush();
        currentTime = parseTs(trimmed.split('-->')[0].trim().split(' ')[0]);
        continue;
      }
      if (/^\d+$/.test(trimmed) && currentTime === null) continue;
      if (currentTime !== null) buf.push(trimmed);
    }
    flush();
    return cues;
  };

  const parseXmlTimedText = (xmlText) => {
    const cues = [];
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    const textNodes = doc.querySelectorAll('text, p');
    for (const node of textNodes) {
      const startAttr = node.getAttribute('start');
      const tAttr = node.getAttribute('t');
      const startSec = startAttr !== null ? parseFloat(startAttr) : tAttr !== null ? parseFloat(tAttr) / 1000 : 0;
      const content = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (content) {
        cues.push({ start: Number.isNaN(startSec) ? 0 : startSec, text: content });
      }
    }
    return cues;
  };

  const readDomTranscriptSegments = () => {
    const segments = Array.from(
      document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model')
    );
    if (!segments.length) return [];
    const cues = [];
    for (const seg of segments) {
      const ts =
        seg.querySelector('.segment-timestamp, [class*="timestamp"]')?.textContent?.trim() || '00:00';
      const txt =
        seg.querySelector('.segment-text, yt-formatted-string, [class*="segment-text"], [class*="text"]')?.textContent ||
        seg.textContent ||
        '';
      const cleaned = txt.replace(ts, '').replace(/\s+/g, ' ').trim();
      if (cleaned) cues.push({ start: parseTs(ts), text: cleaned });
    }
    return cues;
  };

  const makeResult = (source, grouped) => ({
    ok: true,
    source,
    cueCount: grouped.cueCount,
    paragraphCount: grouped.paragraphCount,
    pageTitle: document.title,
    pageUrl: window.location.href,
    transcript: grouped.transcript
  });

  // Stage A: Already-open YouTube Transcript DOM
  const existingGrouped = groupCuesIntoMinutes(readDomTranscriptSegments());
  if (existingGrouped.cueCount > 0) {
    return makeResult('youtube-transcript-panel', existingGrouped);
  }

  // Stage B: Live Player captionTracks in MAIN world (handles SPA navigation cleanly)
  const player = document.getElementById('movie_player');
  const livePlayerResp =
    typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
  const currentVideoId = new URLSearchParams(window.location.search).get('v');
  const initialMatches =
    !currentVideoId ||
    window.ytInitialPlayerResponse?.videoDetails?.videoId === currentVideoId;

  const tracks =
    livePlayerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks ||
    (initialMatches
      ? window.ytInitialPlayerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks
      : null) ||
    null;

  if (Array.isArray(tracks) && tracks.length > 0) {
    const preferred =
      tracks.find((t) => (t.languageCode || '').startsWith('en') && t.kind !== 'asr') ||
      tracks.find((t) => (t.languageCode || '').startsWith('en')) ||
      tracks[0];

    if (preferred?.baseUrl) {
      // 1) Try json3
      try {
        const uJson = new URL(preferred.baseUrl);
        uJson.searchParams.set('fmt', 'json3');
        const resp = await fetch(uJson.toString(), { credentials: 'include' });
        if (resp.ok) {
          const textBody = await resp.text();
          if (textBody.trim()) {
            const data = JSON.parse(textBody);
            const cues = (data?.events || [])
              .filter((ev) => Array.isArray(ev.segs))
              .map((ev) => ({
                start: (ev.tStartMs || 0) / 1000,
                text: ev.segs.map((s) => s.utf8 || '').join('')
              }));
            const grouped = groupCuesIntoMinutes(cues);
            if (grouped.cueCount > 0) return makeResult('youtube-timedtext-json3', grouped);
          }
        }
      } catch {
        // try vtt next
      }

      // 2) Try vtt
      try {
        const uVtt = new URL(preferred.baseUrl);
        uVtt.searchParams.set('fmt', 'vtt');
        const resp = await fetch(uVtt.toString(), { credentials: 'include' });
        if (resp.ok) {
          const vttBody = await resp.text();
          const grouped = groupCuesIntoMinutes(parseVtt(vttBody));
          if (grouped.cueCount > 0) return makeResult('youtube-timedtext-vtt', grouped);
        }
      } catch {
        // try raw XML next
      }

      // 3) Try raw XML baseUrl
      try {
        const resp = await fetch(preferred.baseUrl, { credentials: 'include' });
        if (resp.ok) {
          const xmlBody = await resp.text();
          const grouped = groupCuesIntoMinutes(parseXmlTimedText(xmlBody));
          if (grouped.cueCount > 0) return makeResult('youtube-timedtext-xml', grouped);
        }
      } catch {
        // fall through to Stage C
      }
    }
  }

  // Stage C: Auto-open YouTube's built-in "Show transcript" panel (handles POT-protected videos)
  const findShowTranscriptBtn = () => {
    const direct = document.querySelector(
      'ytd-video-description-transcript-section-renderer button, button[aria-label*="Show transcript" i]'
    );
    if (direct) return direct;
    const buttons = Array.from(document.querySelectorAll('button, yt-button-shape button'));
    return (
      buttons.find((b) => /show transcript/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || ''))) ||
      null
    );
  };

  let transcriptBtn = findShowTranscriptBtn();
  if (!transcriptBtn) {
    const expandBtn = document.querySelector(
      '#description-inline-expander tp-yt-paper-button#expand, ytd-text-inline-expander #expand'
    );
    if (expandBtn && expandBtn.offsetParent !== null) {
      expandBtn.click();
      await new Promise((r) => setTimeout(r, 350));
      transcriptBtn = findShowTranscriptBtn();
    }
  }

  if (transcriptBtn) {
    transcriptBtn.click();
    const deadline = Date.now() + 2800;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      const grouped = groupCuesIntoMinutes(readDomTranscriptSegments());
      if (grouped.cueCount > 0) {
        return makeResult('youtube-auto-transcript-panel', grouped);
      }
    }
  }

  return { ok: false, source: 'youtube-main-world', reason: 'No YouTube captions available.' };
}
