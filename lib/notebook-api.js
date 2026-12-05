/**
 * Gemini Notebook API (https://notebook.googleapis.com/v1) client.
 * Keeps NotebookLM clean by maintaining ONE consolidated Markdown source per course
 * (replacing the previous consolidated source on sync) and uploading only raw PNG diagrams
 * and course PDFs/slides via sources:upload.
 */

import { authorizedGoogleFetch } from './auth.js';
import { getTestMode, recordMockAudit, updateCourse } from './storage.js';

const NOTEBOOK_API_BASE = 'https://notebook.googleapis.com/v1';
const NOTEBOOK_UPLOAD_BASE = 'https://notebook.googleapis.com/upload/v1';

/**
 * Create a NotebookLM project for a course via POST /v1/notebooks.
 */
export async function createNotebook(courseName) {
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const notebookId = `mock-nb-${Date.now()}`;
    const notebookUrl = `https://notebooklm.google.com/notebook/${notebookId}`;
    await recordMockAudit({
      action: 'createNotebook',
      courseName,
      notebookId,
      notebookUrl
    });
    return { notebookId, notebookUrl };
  }

  const resp = await authorizedGoogleFetch(`${NOTEBOOK_API_BASE}/notebooks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ display_name: courseName })
  });

  if (!resp.ok) {
    throw new Error(`NotebookLM creation failed (${resp.status}): ${await resp.text()}`);
  }

  const data = await resp.json();
  const resourceName = data?.name || '';
  const notebookId = resourceName.replace(/^notebooks\//, '') || data?.notebookId || '';
  const notebookUrl =
    data?.notebook_uri ||
    data?.uri ||
    (notebookId ? `https://notebooklm.google.com/notebook/${notebookId}` : 'https://notebooklm.google.com/');

  return { notebookId, notebookUrl };
}

/**
 * Maintain ONE consolidated Markdown source per course in NotebookLM:
 * creates the updated consolidated source and deletes the previous consolidated source.
 */
export async function syncConsolidatedMarkdownSource(course, fullMarkdownContent) {
  if (!course?.notebookId) {
    return { ok: false, skipped: true, reason: 'No NotebookLM notebookId on course.' };
  }

  const displayName = `${course.name} - Consolidated Study Notes`;
  const content = String(fullMarkdownContent || '').trim();
  if (!content) {
    return { ok: false, skipped: true, reason: 'No Markdown content to sync.' };
  }

  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const previousSourceName = course.consolidatedSourceName || null;
    const newSourceName = `notebooks/${course.notebookId}/sources/consolidated-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await updateCourse(course.id, { consolidatedSourceName: newSourceName });
    await recordMockAudit({
      action: 'syncConsolidatedMarkdownSource',
      notebookId: course.notebookId,
      displayName,
      createdSourceName: newSourceName,
      deletedPreviousSourceName: previousSourceName,
      contentLength: content.length
    });
    return {
      ok: true,
      consolidatedSourceName: newSourceName,
      replacedSourceName: previousSourceName
    };
  }

  const createResp = await authorizedGoogleFetch(
    `${NOTEBOOK_API_BASE}/notebooks/${encodeURIComponent(course.notebookId)}/sources`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        display_name: displayName,
        mime_type: 'text/markdown',
        text_content: { content }
      })
    }
  );

  if (!createResp.ok) {
    throw new Error(`NotebookLM consolidated sync failed (${createResp.status}): ${await createResp.text()}`);
  }

  const created = await createResp.json();
  const newSourceName = created?.name || null;
  const previousSourceName = course.consolidatedSourceName;

  if (previousSourceName && previousSourceName !== newSourceName) {
    try {
      const delResp = await authorizedGoogleFetch(
        `${NOTEBOOK_API_BASE}/${previousSourceName.replace(/^\/+/, '')}`,
        { method: 'DELETE' }
      );
      if (!delResp.ok && delResp.status !== 404) {
        console.warn('Previous consolidated source delete returned', delResp.status);
      }
    } catch (delErr) {
      console.warn('Previous consolidated source cleanup error:', delErr?.message || delErr);
    }
  }

  if (newSourceName) {
    await updateCourse(course.id, { consolidatedSourceName: newSourceName });
  }

  return {
    ok: true,
    consolidatedSourceName: newSourceName,
    replacedSourceName: previousSourceName || null
  };
}

/**
 * Upload raw PNG diagrams or PDF/slide materials as standalone binary sources via sources:upload.
 */
export async function uploadBinarySourceToNotebook(notebookId, filename, mimeType, arrayBuffer) {
  if (!notebookId) {
    return { ok: false, skipped: true, reason: 'No NotebookLM notebookId on course.' };
  }

  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const sourceName = `notebooks/${notebookId}/sources/bin-${Date.now()}`;
    await recordMockAudit({
      action: 'uploadBinarySourceToNotebook',
      notebookId,
      filename,
      mimeType,
      byteLength: arrayBuffer?.byteLength || 0,
      sourceName
    });
    return { ok: true, name: sourceName };
  }

  const resp = await authorizedGoogleFetch(
    `${NOTEBOOK_UPLOAD_BASE}/notebooks/${encodeURIComponent(notebookId)}/sources:upload`,
    {
      method: 'POST',
      headers: {
        'Content-Type': mimeType || 'application/octet-stream',
        'X-Goog-Upload-Protocol': 'raw',
        'X-Goog-Upload-File-Name': encodeURIComponent(filename)
      },
      body: arrayBuffer
    }
  );

  if (!resp.ok) {
    throw new Error(`NotebookLM binary upload failed (${resp.status}): ${await resp.text()}`);
  }

  const data = await resp.json();
  return { ok: true, ...data };
}
