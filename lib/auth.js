/**
 * Google OAuth 2.0 helper via chrome.identity.
 * Uses Drive's about.get?fields=user endpoint under drive.file scope so no extra profile scopes are needed.
 */

import { getOAuthProfile, getTestMode, saveOAuthProfile } from './storage.js';

/**
 * Return true if manifest.json contains a real Google Cloud OAuth Client ID.
 */
export function isOAuthClientConfigured() {
  const clientId = chrome.runtime.getManifest()?.oauth2?.client_id || '';
  return Boolean(clientId) && !clientId.startsWith('YOUR_') && clientId.includes('.apps.googleusercontent.com');
}

function extractTokenString(result) {
  if (!result) return null;
  if (typeof result === 'string') return result;
  if (typeof result === 'object' && typeof result.token === 'string') return result.token;
  return null;
}

/**
 * Obtain a Google OAuth token without crashing if OAuth is unconfigured.
 */
export async function getAccessToken({ interactive = false } = {}) {
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    return { token: 'mock-oauth-token', unconfigured: false, isMock: true };
  }

  if (!isOAuthClientConfigured()) {
    return { token: null, unconfigured: true, isMock: false };
  }

  try {
    const result = await chrome.identity.getAuthToken({ interactive });
    return { token: extractTokenString(result), unconfigured: false, isMock: false };
  } catch (err) {
    if (!interactive) {
      return { token: null, unconfigured: false, isMock: false, error: err?.message || String(err) };
    }
    throw err;
  }
}

/**
 * Perform an authorized fetch against a Google REST API, refreshing an expired token once on 401.
 */
export async function authorizedGoogleFetch(url, init = {}, { interactive = false } = {}) {
  const authResult = await getAccessToken({ interactive });
  if (!authResult.token) {
    const reason = authResult.unconfigured
      ? 'Google OAuth Client ID is not configured yet.'
      : authResult.error || 'Not signed in to Google.';
    const error = new Error(reason);
    error.code = authResult.unconfigured ? 'OAUTH_UNCONFIGURED' : 'OAUTH_NOT_SIGNED_IN';
    throw error;
  }

  const doFetch = (bearerToken) => {
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${bearerToken}`);
    return fetch(url, { ...init, headers });
  };

  let response = await doFetch(authResult.token);

  if (response.status === 401 && !authResult.isMock) {
    await chrome.identity.removeCachedAuthToken({ token: authResult.token });
    const refreshed = await getAccessToken({ interactive });
    if (refreshed.token) {
      response = await doFetch(refreshed.token);
    }
  }

  return response;
}

/**
 * Interactive sign-in and Drive profile + connectivity check.
 */
export async function signInWithGoogle() {
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    const profile = await saveOAuthProfile({
      connected: true,
      email: 'cpd.learner@example.com',
      displayName: 'CPD Test Learner',
      mode: 'oauth',
      apiStatus: { drive: 'connected', docs: 'connected', notebook: 'connected' }
    });
    return { ok: true, profile };
  }

  if (!isOAuthClientConfigured()) {
    const profile = await saveOAuthProfile({
      connected: false,
      email: null,
      displayName: null,
      mode: 'local',
      apiStatus: { drive: 'unconfigured', docs: 'unconfigured', notebook: 'unconfigured' }
    });
    return {
      ok: false,
      unconfigured: true,
      profile,
      message: 'OAuth Client ID placeholder detected in manifest.json. Local Mode remains active; follow the Gate 4 Setup Checklist to connect Google Workspace.'
    };
  }

  try {
    const { token } = await getAccessToken({ interactive: true });
    if (!token) {
      throw new Error('Google sign-in did not return an access token.');
    }

    const aboutResp = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)',
      { headers: { Authorization: `Bearer ${token}` } }
    );

    if (!aboutResp.ok) {
      const body = await aboutResp.text();
      throw new Error(`Google Drive profile check failed (${aboutResp.status}): ${body.slice(0, 180)}`);
    }

    const aboutData = await aboutResp.json();
    const user = aboutData?.user || {};

    // Probe Notebook API access gently with list notebooks (GET) to populate indicator
    let notebookStatus = 'connected';
    try {
      const nbResp = await fetch('https://notebook.googleapis.com/v1/notebooks?pageSize=1', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (nbResp.status === 403 || nbResp.status === 404) {
        notebookStatus = 'check-api';
      } else if (!nbResp.ok) {
        notebookStatus = 'warning';
      }
    } catch {
      notebookStatus = 'warning';
    }

    const profile = await saveOAuthProfile({
      connected: true,
      email: user.emailAddress || 'Signed-in Google User',
      displayName: user.displayName || '',
      mode: 'oauth',
      apiStatus: {
        drive: 'connected',
        docs: 'connected',
        notebook: notebookStatus
      }
    });

    return { ok: true, profile };
  } catch (err) {
    const message = err?.message || String(err);
    await saveOAuthProfile({
      connected: false,
      mode: 'local',
      apiStatus: { drive: 'error', docs: 'error', notebook: 'error' }
    });
    return { ok: false, unconfigured: false, message };
  }
}

/**
 * Revoke & remove cached Google OAuth token and clear local OAuth profile.
 */
export async function signOutGoogle() {
  const testMode = await getTestMode();
  if (!(testMode.enabled && testMode.mockGoogleWorkspace) && isOAuthClientConfigured()) {
    try {
      const current = await getAccessToken({ interactive: false });
      if (current.token) {
        await chrome.identity.removeCachedAuthToken({ token: current.token });
        try {
          await fetch(`https://accounts.google.com/o/oauth2/revoke?token=${encodeURIComponent(current.token)}`);
        } catch {
          // Best-effort server revoke
        }
      }
    } catch {
      // Ignore if already signed out
    }
  }

  const configured = isOAuthClientConfigured();
  const profile = await saveOAuthProfile({
    connected: false,
    email: null,
    displayName: null,
    mode: configured ? 'oauth' : 'local',
    apiStatus: {
      drive: configured ? 'signed-out' : 'unconfigured',
      docs: configured ? 'signed-out' : 'unconfigured',
      notebook: configured ? 'signed-out' : 'unconfigured'
    }
  });
  return { ok: true, profile };
}

/**
 * Refresh stored profile indicators without triggering interactive sign-in prompts.
 */
export async function refreshConnectionStatus() {
  const current = await getOAuthProfile();
  const testMode = await getTestMode();
  if (testMode.enabled && testMode.mockGoogleWorkspace) {
    return current;
  }

  if (!isOAuthClientConfigured()) {
    return saveOAuthProfile({
      connected: false,
      mode: 'local',
      apiStatus: { drive: 'unconfigured', docs: 'unconfigured', notebook: 'unconfigured' }
    });
  }

  const silent = await getAccessToken({ interactive: false });
  if (!silent.token) {
    return saveOAuthProfile({
      connected: false,
      mode: 'oauth',
      apiStatus: { drive: 'signed-out', docs: 'signed-out', notebook: 'signed-out' }
    });
  }

  return current;
}
