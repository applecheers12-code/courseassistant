/**
 * Cross-platform folder sanitization & course URL auto-routing helpers.
 */

const IGNORED_SCHEMES = ['chrome:', 'chrome-extension:', 'about:', 'edge:', 'devtools:', 'view-source:'];

/**
 * Sanitize a course name so it is safe inside `Courses/<Course Name>/<filename>`
 * on both macOS and Windows.
 */
export function sanitizeFolderName(name) {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return cleaned || 'Untitled Course';
}

/**
 * Sanitize an arbitrary download filename (basename only, no traversal).
 */
export function sanitizeDownloadBasename(filename) {
  const base = String(filename || 'material')
    .split(/[/\\]/)
    .pop()
    ?.replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/^\.+/, '')
    .trim();
  return base || 'material';
}

/**
 * Check if a URL belongs to a browsable web or local fixture page.
 */
export function isRoutableTabUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  if (IGNORED_SCHEMES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('file://');
}

/**
 * Extract safe hostname (or 'file' for file:// URLs) for manual override scoping.
 */
export function getTabScopeKey(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'file:' ? `file:${parsed.pathname}` : parsed.hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Convert a glob pattern (with `*`) or plain domain/path substring to a case-insensitive RegExp.
 */
export function patternToRegExp(pattern) {
  const raw = String(pattern || '').trim();
  if (!raw) return null;

  const escaped = raw
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');

  if (raw.includes('*')) {
    return new RegExp(`^${escaped}$`, 'i');
  }
  return new RegExp(escaped, 'i');
}

/**
 * Return the most specific matching course for a given URL, or null if none match.
 */
export function matchCourseForUrl(url, courses = []) {
  if (!isRoutableTabUrl(url) || !Array.isArray(courses) || courses.length === 0) {
    return null;
  }

  let bestCourse = null;
  let bestSpecificity = -1;

  for (const course of courses) {
    const pattern = String(course?.urlPattern || '').trim();
    if (!pattern) continue;

    const regex = patternToRegExp(pattern);
    if (!regex) continue;

    if (regex.test(url)) {
      const specificity = pattern.replace(/\*/g, '').length;
      if (specificity > bestSpecificity) {
        bestSpecificity = specificity;
        bestCourse = course;
      }
    }
  }

  return bestCourse;
}

/**
 * Derive a sensible default URL pattern from an active tab URL for "+ New Course".
 */
export function deriveDefaultUrlPattern(url) {
  if (!isRoutableTabUrl(url)) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') {
      return `file://*${parsed.pathname}*`;
    }
    const host = parsed.hostname.toLowerCase();
    if (host.includes('youtube.com') || host.includes('youtu.be')) {
      const listId = parsed.searchParams.get('list');
      if (listId) {
        return `*://*.youtube.com/*list=${listId}*`;
      }
      const videoId = parsed.searchParams.get('v');
      if (videoId) {
        return `*://*.youtube.com/*v=${videoId}*`;
      }
    }
    const segments = parsed.pathname.split('/').filter(Boolean).slice(0, 2);
    const basePath = segments.length ? `/${segments.join('/')}` : '';
    return `${parsed.origin}${basePath}*`;
  } catch {
    return '';
  }
}
