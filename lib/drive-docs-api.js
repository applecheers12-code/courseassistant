/**
 * Google Drive v3 & Google Docs v1 REST helpers.
 * Supports creating Courses/<Course Name>, <Course Name> - Study Notes Docs,
 * appending formatted Markdown/text sections, exporting consolidated text,
 * uploading binary materials/PNGs, and running Drive Built-in OCR with guaranteed cleanup.
 */

import { authorizedGoogleFetch } from './auth.js';
import { getTestMode, recordMockAudit } from './storage.js';
import { sanitizeFolderName } from './url-matcher.js';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const DOCS_API = 'https://docs.googleapis.com/v1/documents';

const mockDocStore = new Map();

function escapeDriveQueryValue(val) {
  return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Build a multipart/related HTTP payload for Drive v3 metadata + binary media upload.
 */
function buildDriveMultipartBody(metadata, mimeType, arrayBuffer) {
  const boundary = `cpdnlm_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const encoder = new TextEncoder();

  const metaHeader =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`;
  const closing = `\r\n--${boundary}--`;

  const headBytes = encoder.encode(metaHeader);
  const mediaBytes = new Uint8Array(arrayBuffer);
  const tailBytes = encoder.encode(closing);

  const combined = new Uint8Array(headBytes.length + mediaBytes.length + tailBytes.length);
  combined.set(headBytes, 0);
  combined.set(mediaBytes, headBytes.length);
  combined.set(tailBytes, headBytes.length + mediaBytes.length);

  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: combined
  };
}

async function findFolderByName(name, parentId = null) {
  const clauses = [
    `name = '${escapeDriveQueryValue(name)}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    `trashed = false`
  ];
  if (parentId) {
    clauses.push(`'${escapeDriveQueryValue(parentId)}' in parents`);
  }
  const url = `${DRIVE_FILES_API}?q=${encodeURIComponent(clauses.join(' and '))}&fields=files(id,name)&pageSize=5`;
  const resp = await authorizedGoogleFetch(url);
  if (!resp.ok) {
    throw new Error(`Drive folder query failed (${resp.status}): ${await resp.text()}`);
  }
  const data = await resp.json();
  return data?.files?.[0] || null;
}

async function createFolder(name, parentId = null) {
  const payload = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
    ...(parentId ? { parents: [parentId] } : {})
  };
  const resp = await authorizedGoogleFetch(`${DRIVE_FILES_API}?fields=id,name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    throw new Error(`Drive folder creation failed (${resp.status}): ${await resp.text()}`);
  }
  return resp.json();
}

/**
 * Create `Courses/<Course Name>` folder and `<Course Name> - Study Notes` Google Doc.
 */
export async function ensureCourseDriveWorkspace(courseName) {
  const safeName = sanitizeFolderName(courseName);
  const testMode = await getTestMode();

  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const driveFolderId = `mock-folder-${safeName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const docId = `mock-doc-${Date.now()}`;
    mockDocStore.set(docId, `# ${courseName} - Study Notes\n`);
    await recordMockAudit({
      action: 'ensureCourseDriveWorkspace',
      folderPath: `Courses/${safeName}`,
      docTitle: `${courseName} - Study Notes`,
      driveFolderId,
      docId
    });
    return { driveFolderId, docId };
  }

  let rootFolder = await findFolderByName('Courses');
  if (!rootFolder) {
    rootFolder = await createFolder('Courses');
  }

  let courseFolder = await findFolderByName(safeName, rootFolder.id);
  if (!courseFolder) {
    courseFolder = await createFolder(safeName, rootFolder.id);
  }

  const docResp = await authorizedGoogleFetch(`${DRIVE_FILES_API}?fields=id,name,webViewLink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `${courseName} - Study Notes`,
      mimeType: 'application/vnd.google-apps.document',
      parents: [courseFolder.id]
    })
  });
  if (!docResp.ok) {
    throw new Error(`Google Doc creation failed (${docResp.status}): ${await docResp.text()}`);
  }
  const docFile = await docResp.json();

  const titleLine = `${courseName} - Study Notes\n`;
  const subLine = 'Created by Course Companion for NotebookLM\n';
  const fullHeader = `${titleLine}${subLine}`;

  await authorizedGoogleFetch(`${DOCS_API}/${docFile.id}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [
        {
          insertText: {
            location: { index: 1 },
            text: fullHeader
          }
        },
        {
          updateParagraphStyle: {
            range: { startIndex: 1, endIndex: 1 + titleLine.length },
            paragraphStyle: { namedStyleType: 'TITLE' },
            fields: 'namedStyleType'
          }
        },
        {
          updateParagraphStyle: {
            range: { startIndex: 1 + titleLine.length, endIndex: 1 + fullHeader.length },
            paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
            fields: 'namedStyleType'
          }
        }
      ]
    })
  });

  return {
    driveFolderId: courseFolder.id,
    docId: docFile.id
  };
}

/**
 * Normalize text before calculating Google Docs UTF-16 indices.
 * Google Docs strips `\r` (turning `\r\n` into `\n`) and certain control chars during insertText;
 * normalizing beforehand prevents `updateParagraphStyle` index-out-of-bounds 400 errors.
 */
function normalizeDocsText(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000\u000b\u000c]/g, '');
}

/**
 * Append a structured section to the active course's Google Doc using native
 * HEADING_1 (Lecture) and HEADING_2 (Transcript / Screen Capture) styles + page breaks.
 */
export async function appendNotesToCourseDoc(
  docId,
  sectionTitle,
  markdownBody,
  { lectureTitle = null, isNewLecture = false, pageUrl = '' } = {}
) {
  if (!docId) return { ok: false, skipped: true };

  const safeLectureTitle = lectureTitle ? normalizeDocsText(lectureTitle).replace(/\n+/g, ' ').trim() : null;
  const safeSectionTitle = normalizeDocsText(sectionTitle).replace(/\n+/g, ' ').trim() || 'Notes';
  const cleanBody = normalizeDocsText(markdownBody).trim();
  const capturedAt = new Date().toLocaleString();
  const metaLine = normalizeDocsText(`Captured: ${capturedAt}${pageUrl ? ` | ${pageUrl}` : ''}`).replace(/\n+/g, ' ');

  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const prev = mockDocStore.get(docId) || '';
    const h1Prefix = isNewLecture && safeLectureTitle ? `\n# ${safeLectureTitle}\n` : '';
    const mockSection = `${h1Prefix}\n## ${safeSectionTitle}\n${metaLine}\n\n${cleanBody}\n`;
    mockDocStore.set(docId, prev + mockSection);
    const appliedHeadings = [
      ...(isNewLecture && safeLectureTitle ? [{ type: 'HEADING_1', text: safeLectureTitle }] : []),
      { type: 'HEADING_2', text: safeSectionTitle }
    ];
    await recordMockAudit({
      action: 'appendNotesToCourseDoc',
      docId,
      lectureTitle: safeLectureTitle,
      isNewLecture,
      sectionTitle: safeSectionTitle,
      appliedHeadings,
      appendedChars: mockSection.length
    });
    return { ok: true, docId, appliedHeadings };
  }

  let insertStart = null;
  let lastParaNonEmpty = false;
  try {
    const docMetaResp = await authorizedGoogleFetch(
      `${DOCS_API}/${encodeURIComponent(docId)}?fields=body.content(startIndex,endIndex)`
    );
    if (docMetaResp.ok) {
      const docMeta = await docMetaResp.json();
      const content = docMeta?.body?.content || [];
      const lastEl = content[content.length - 1];
      if (lastEl && typeof lastEl.endIndex === 'number') {
        insertStart = Math.max(1, lastEl.endIndex - 1);
        lastParaNonEmpty = typeof lastEl.startIndex === 'number' && (lastEl.endIndex - lastEl.startIndex) > 1;
      }
    }
  } catch {
    // Fall back to endOfSegmentLocation below if metadata read fails
  }

  if (insertStart !== null) {
    let cursor = insertStart;
    let combined = '';
    const styleRequests = [];

    if (lastParaNonEmpty) {
      combined += '\n';
      cursor += 1;
    }

    const pageBreakIndex = cursor;

    if (isNewLecture && safeLectureTitle) {
      const h1Text = `${safeLectureTitle}\n`;
      const h1Start = cursor;
      const h1End = cursor + h1Text.length;
      combined += h1Text;
      cursor = h1End;
      styleRequests.push({
        updateParagraphStyle: {
          range: { startIndex: h1Start, endIndex: Math.max(h1Start + 1, h1End - 1) },
          paragraphStyle: { namedStyleType: 'HEADING_1' },
          fields: 'namedStyleType'
        }
      });
    }

    const h2Text = `${safeSectionTitle}\n`;
    const h2Start = cursor;
    const h2End = cursor + h2Text.length;
    combined += h2Text;
    cursor = h2End;
    styleRequests.push({
      updateParagraphStyle: {
        range: { startIndex: h2Start, endIndex: Math.max(h2Start + 1, h2End - 1) },
        paragraphStyle: { namedStyleType: 'HEADING_2' },
        fields: 'namedStyleType'
      }
    });

    const bodyText = `${metaLine}\n\n${cleanBody}\n\n`;
    combined += bodyText;
    cursor += bodyText.length;

    const normalEndIndex = Math.max(insertStart + 1, cursor - 1);
    const requests = [
      {
        insertText: {
          location: { index: insertStart },
          text: combined
        }
      },
      {
        updateParagraphStyle: {
          range: { startIndex: insertStart, endIndex: normalEndIndex },
          paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
          fields: 'namedStyleType'
        }
      },
      ...styleRequests
    ];

    if (isNewLecture && insertStart > 1) {
      requests.push({
        insertPageBreak: {
          location: { index: pageBreakIndex }
        }
      });
    }

    const resp = await authorizedGoogleFetch(`${DOCS_API}/${docId}:batchUpdate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests })
    });

    if (resp.ok) {
      return { ok: true, docId };
    }
    if (resp.status !== 400) {
      throw new Error(`Google Docs append failed (${resp.status}): ${await resp.text()}`);
    }
    // On HTTP 400 (e.g. concurrent doc edit shifting indices), fall through to safe endOfSegmentLocation append
  }

  // Fallback plain append if endIndex lookup failed or styled indices drifted
  const fallbackText =
    `${isNewLecture && safeLectureTitle ? `\n\n# ${safeLectureTitle}\n` : '\n\n'}` +
    `## ${safeSectionTitle}\n${metaLine}\n\n${cleanBody}\n`;

  const resp = await authorizedGoogleFetch(`${DOCS_API}/${docId}:batchUpdate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [
        {
          insertText: {
            endOfSegmentLocation: { segmentId: '' },
            text: fallbackText
          }
        }
      ]
    })
  });

  if (!resp.ok) {
    throw new Error(`Google Docs append failed (${resp.status}): ${await resp.text()}`);
  }
  return { ok: true, docId };
}

/**
 * Export the full Google Doc as plain text / Markdown for consolidated NotebookLM syncing.
 */
export async function exportCourseDocPlainText(docId) {
  if (!docId) return '';

  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const text = mockDocStore.get(docId) || '';
    await recordMockAudit({ action: 'exportCourseDocPlainText', docId, length: text.length });
    return text;
  }

  const resp = await authorizedGoogleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(docId)}/export?mimeType=text/plain`
  );
  if (!resp.ok) {
    throw new Error(`Google Doc export failed (${resp.status}): ${await resp.text()}`);
  }
  return resp.text();
}

/**
 * Upload raw PNG diagrams or PDFs/slides into the course's Google Drive folder.
 */
export async function uploadFileToCourseFolder(driveFolderId, filename, mimeType, arrayBuffer) {
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const fileId = `mock-file-${Date.now()}`;
    await recordMockAudit({
      action: 'uploadFileToCourseFolder',
      driveFolderId,
      filename,
      mimeType,
      byteLength: arrayBuffer?.byteLength || 0,
      fileId
    });
    return {
      id: fileId,
      name: filename,
      webViewLink: `https://drive.google.com/file/d/${fileId}/view`
    };
  }

  const metadata = {
    name: filename,
    ...(driveFolderId ? { parents: [driveFolderId] } : {})
  };
  const { contentType, body } = buildDriveMultipartBody(metadata, mimeType, arrayBuffer);

  const resp = await authorizedGoogleFetch(
    `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name,webViewLink`,
    {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body
    }
  );
  if (!resp.ok) {
    throw new Error(`Drive binary upload failed (${resp.status}): ${await resp.text()}`);
  }
  return resp.json();
}

/**
 * Run $0 Google Drive Built-in OCR by uploading a temporary Google Doc conversion,
 * exporting the extracted text, and ALWAYS deleting the temporary OCR doc in finally.
 */
export async function runDriveBuiltInOcr(pngArrayBuffer, driveFolderId = null) {
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const tempDocId = `mock-temp-ocr-${Date.now()}`;
    const ocrText =
      'Extracted via $0 Google Drive Built-in OCR:\n' +
      '- Architecture layers: Browser Tab -> MV3 Side Panel -> Drive OCR -> NotebookLM\n' +
      '- Diagram labels and slide headings preserved automatically.';
    await recordMockAudit({
      action: 'runDriveBuiltInOcr',
      driveFolderId,
      tempDocCreated: tempDocId,
      tempDocDeleted: true,
      extractedChars: ocrText.length,
      byteLength: pngArrayBuffer?.byteLength || 0
    });
    return ocrText;
  }

  const metadata = {
    name: `temp-ocr-${Date.now()}.png`,
    mimeType: 'application/vnd.google-apps.document',
    ...(driveFolderId ? { parents: [driveFolderId] } : {})
  };
  const { contentType, body } = buildDriveMultipartBody(metadata, 'image/png', pngArrayBuffer);

  const uploadResp = await authorizedGoogleFetch(`${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body
  });
  if (!uploadResp.ok) {
    throw new Error(`Drive OCR temp upload failed (${uploadResp.status}): ${await uploadResp.text()}`);
  }
  const created = await uploadResp.json();
  const tempDocId = created?.id;
  if (!tempDocId) {
    throw new Error('Drive OCR did not return a temporary document ID.');
  }

  try {
    const exportResp = await authorizedGoogleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(tempDocId)}/export?mimeType=text/plain`
    );
    if (!exportResp.ok) {
      throw new Error(`Drive OCR export failed (${exportResp.status}): ${await exportResp.text()}`);
    }
    const text = await exportResp.text();
    return text.trim() || '(No text detected by Google Drive OCR; raw diagram image saved to Drive.)';
  } finally {
    try {
      await authorizedGoogleFetch(`${DRIVE_FILES_API}/${encodeURIComponent(tempDocId)}`, {
        method: 'DELETE'
      });
    } catch {
      // Do not mask primary OCR output if temp cleanup hits a transient network error
    }
  }
}

/**
 * Run $0 Google Drive Built-in OCR directly on an already-uploaded Drive image file ID
 * (copies it into a temporary Google Doc, exports plain text, and ALWAYS deletes the temp doc).
 * Never uploads a duplicate PNG.
 */
export async function runDriveBuiltInOcrForFileId(driveFileId, driveFolderId = null) {
  if (!driveFileId) {
    throw new Error('Missing Google Drive file ID for Drive OCR.');
  }

  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const tempDocId = `mock-temp-ocr-${Date.now()}`;
    const ocrText =
      'Extracted via $0 Google Drive Built-in OCR (existing Drive PNG):\n' +
      '- Architecture layers: Browser Tab -> MV3 Side Panel -> Drive OCR -> NotebookLM\n' +
      '- Diagram labels and slide headings preserved automatically.';
    await recordMockAudit({
      action: 'runDriveBuiltInOcrForFileId',
      sourceDriveFileId: driveFileId,
      driveFolderId,
      tempDocCreated: tempDocId,
      tempDocDeleted: true,
      extractedChars: ocrText.length
    });
    return ocrText;
  }

  const copyBody = {
    name: `temp-ocr-${Date.now()}`,
    mimeType: 'application/vnd.google-apps.document',
    ...(driveFolderId ? { parents: [driveFolderId] } : {})
  };

  const copyResp = await authorizedGoogleFetch(
    `${DRIVE_FILES_API}/${encodeURIComponent(driveFileId)}/copy?fields=id`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(copyBody)
    }
  );
  if (!copyResp.ok) {
    throw new Error(`Drive OCR copy failed (${copyResp.status}): ${await copyResp.text()}`);
  }
  const created = await copyResp.json();
  const tempDocId = created?.id;
  if (!tempDocId) {
    throw new Error('Drive OCR did not return a temporary document ID.');
  }

  try {
    const exportResp = await authorizedGoogleFetch(
      `${DRIVE_FILES_API}/${encodeURIComponent(tempDocId)}/export?mimeType=text/plain`
    );
    if (!exportResp.ok) {
      throw new Error(`Drive OCR export failed (${exportResp.status}): ${await exportResp.text()}`);
    }
    const text = await exportResp.text();
    return text.trim() || '(No text detected by Google Drive OCR; raw diagram image saved to Drive.)';
  } finally {
    try {
      await authorizedGoogleFetch(`${DRIVE_FILES_API}/${encodeURIComponent(tempDocId)}`, {
        method: 'DELETE'
      });
    } catch {
      // Do not mask primary OCR output if temp cleanup hits a transient network error
    }
  }
}
