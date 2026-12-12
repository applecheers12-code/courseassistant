/**
 * MV3 Offscreen Document for Tier 2 Noise-Proof Tab Audio Capture.
 * Strictly restricted to chrome.runtime messaging, Web Audio / MediaRecorder APIs,
 * and background on-device translation when the Side Panel is closed.
 * Always routes the tab audio stream through AudioContext.destination so playback is never muted.
 */

import {
  checkOnDeviceTranslatorAvailability,
  createOnDeviceTranslator
} from './lib/translator.js';

let mediaStream = null;
let audioContext = null;
let sourceNode = null;
let mediaRecorder = null;
let recordedChunks = [];
let recordedMimeType = 'audio/webm';
let destinationConnected = false;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function cleanupAudioResources() {
  try {
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
  } catch {
    // ignore disconnect errors
  }
  destinationConnected = false;

  try {
    if (audioContext && audioContext.state !== 'closed') {
      await audioContext.close();
    }
  } catch {
    // ignore close errors
  }
  audioContext = null;

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore stop errors
      }
    }
    mediaStream = null;
  }

  mediaRecorder = null;
}

async function startCapture(streamId) {
  if (!streamId) {
    throw new Error('Missing tabCapture streamId.');
  }
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    throw new Error('Offscreen recorder is already active.');
  }

  recordedChunks = [];

  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });

  // Route internal tab audio directly back to speakers so video playback is never muted
  audioContext = new AudioContext();
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }
  sourceNode = audioContext.createMediaStreamSource(mediaStream);
  sourceNode.connect(audioContext.destination);
  destinationConnected = true;

  const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm';
  recordedMimeType = preferredMime;

  mediaRecorder = new MediaRecorder(mediaStream, {
    mimeType: preferredMime,
    audioBitsPerSecond: 32000
  });
  mediaRecorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      recordedChunks.push(event.data);
    }
  };
  mediaRecorder.start(1000);

  return {
    ok: true,
    audioContextState: audioContext.state,
    destinationConnected,
    audioTracks: mediaStream.getAudioTracks().length,
    mimeType: recordedMimeType
  };
}

async function stopCapture() {
  if (!mediaRecorder) {
    await cleanupAudioResources();
    throw new Error('No active offscreen MediaRecorder session.');
  }

  const recorderRef = mediaRecorder;
  const blob = await new Promise((resolve, reject) => {
    recorderRef.onerror = (ev) => {
      reject(new Error(ev?.error?.message || 'MediaRecorder error while stopping.'));
    };
    recorderRef.onstop = () => {
      resolve(new Blob(recordedChunks, { type: recordedMimeType || 'audio/webm' }));
    };

    if (recorderRef.state === 'inactive') {
      resolve(new Blob(recordedChunks, { type: recordedMimeType || 'audio/webm' }));
    } else {
      recorderRef.stop();
    }
  });

  const buffer = await blob.arrayBuffer();
  const base64Audio = arrayBufferToBase64(buffer);
  const byteLength = blob.size;
  const mimeType = recordedMimeType || 'audio/webm';

  recordedChunks = [];
  await cleanupAudioResources();

  return {
    ok: true,
    base64Audio,
    mimeType,
    byteLength
  };
}

// ============================================================================
// Isolated Live Translate Audio Fallback Recorder + Local RMS Silence Gate
// Completely separate from Section 2 tabCapture & Section 3 screenRec globals.
// ============================================================================

const LT_RMS_SAMPLE_INTERVAL_MS = 200;
const LT_SPEECH_FRAME_RMS_THRESHOLD = 0.008; // ~ -42 dBFS
const LT_MIN_ACTIVE_SPEECH_FRAMES = 2; // >= 0.4s audible speech in 18s chunk
const LT_OVERALL_RMS_THRESHOLD = 0.003; // ~ -50 dBFS

const ltAudio = {
  active: false,
  mediaStream: null,
  audioContext: null,
  sourceNode: null,
  analyser: null,
  sampleBuffer: null,
  rmsTimer: null,
  recorder: null,
  chunks: [],
  mimeType: 'audio/webm',
  sumSq: 0,
  sampleCount: 0,
  maxFrameRms: 0,
  activeSpeechFrames: 0
};

function resetLtRmsStats() {
  ltAudio.sumSq = 0;
  ltAudio.sampleCount = 0;
  ltAudio.maxFrameRms = 0;
  ltAudio.activeSpeechFrames = 0;
}

function sampleLtRms() {
  if (!ltAudio.analyser || !ltAudio.sampleBuffer) return;
  ltAudio.analyser.getFloatTimeDomainData(ltAudio.sampleBuffer);
  const buf = ltAudio.sampleBuffer;
  let frameSumSq = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const v = buf[i];
    frameSumSq += v * v;
  }
  const frameRms = Math.sqrt(frameSumSq / buf.length);
  ltAudio.sumSq += frameSumSq;
  ltAudio.sampleCount += buf.length;
  if (frameRms > ltAudio.maxFrameRms) {
    ltAudio.maxFrameRms = frameRms;
  }
  if (frameRms >= LT_SPEECH_FRAME_RMS_THRESHOLD) {
    ltAudio.activeSpeechFrames += 1;
  }
}

async function cleanupLtAudioResources() {
  ltAudio.active = false;
  if (ltAudio.rmsTimer !== null) {
    clearInterval(ltAudio.rmsTimer);
    ltAudio.rmsTimer = null;
  }

  try {
    if (ltAudio.recorder && ltAudio.recorder.state !== 'inactive') {
      ltAudio.recorder.stop();
    }
  } catch {
    // ignore recorder stop errors
  }
  ltAudio.recorder = null;
  ltAudio.chunks = [];

  try {
    if (ltAudio.sourceNode) {
      ltAudio.sourceNode.disconnect();
      ltAudio.sourceNode = null;
    }
  } catch {
    // ignore disconnect errors
  }

  try {
    if (ltAudio.analyser) {
      ltAudio.analyser.disconnect();
      ltAudio.analyser = null;
    }
  } catch {
    // ignore disconnect errors
  }

  try {
    if (ltAudio.audioContext && ltAudio.audioContext.state !== 'closed') {
      await ltAudio.audioContext.close();
    }
  } catch {
    // ignore close errors
  }
  ltAudio.audioContext = null;

  if (ltAudio.mediaStream) {
    for (const track of ltAudio.mediaStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore stop errors
      }
    }
    ltAudio.mediaStream = null;
  }

  ltAudio.sampleBuffer = null;
  resetLtRmsStats();
}

function startLtMediaRecorder() {
  const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm';
  ltAudio.mimeType = preferredMime;
  ltAudio.chunks = [];

  const rec = new MediaRecorder(ltAudio.mediaStream, {
    mimeType: preferredMime,
    audioBitsPerSecond: 24000
  });
  rec.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      ltAudio.chunks.push(event.data);
    }
  };
  rec.start(1000);
  ltAudio.recorder = rec;
}

async function startLtAudioCapture(streamId) {
  if (!streamId) {
    throw new Error('Missing tabCapture streamId for Live Translate.');
  }
  await cleanupLtAudioResources();

  const mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });
  ltAudio.mediaStream = mediaStream;

  const ctx = new AudioContext();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  ltAudio.audioContext = ctx;

  const sourceNode = ctx.createMediaStreamSource(mediaStream);
  sourceNode.connect(ctx.destination); // keep tab playback unmuted
  ltAudio.sourceNode = sourceNode;

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  sourceNode.connect(analyser);
  ltAudio.analyser = analyser;
  ltAudio.sampleBuffer = new Float32Array(analyser.fftSize);

  const audioTrack = mediaStream.getAudioTracks()[0];
  if (audioTrack) {
    audioTrack.addEventListener('ended', () => {
      if (ltAudio.active) {
        chrome.runtime.sendMessage({ type: 'OFFSCREEN_LT_AUDIO_TRACK_ENDED' }).catch(() => {});
      }
    });
  }

  resetLtRmsStats();
  ltAudio.rmsTimer = setInterval(sampleLtRms, LT_RMS_SAMPLE_INTERVAL_MS);
  ltAudio.active = true;
  startLtMediaRecorder();

  return {
    ok: true,
    mimeType: ltAudio.mimeType,
    audioTracks: mediaStream.getAudioTracks().length
  };
}

async function flushLtAudioChunk({ restart = true } = {}) {
  if (!ltAudio.active || !ltAudio.recorder) {
    throw new Error('Live Translate audio capture is not active.');
  }

  const recRef = ltAudio.recorder;
  const mimeType = ltAudio.mimeType || 'audio/webm';
  const blob = await new Promise((resolve, reject) => {
    recRef.onerror = (ev) => {
      reject(new Error(ev?.error?.message || 'Live Translate MediaRecorder flush error.'));
    };
    recRef.onstop = () => {
      resolve(new Blob(ltAudio.chunks, { type: mimeType }));
    };

    if (recRef.state === 'inactive') {
      resolve(new Blob(ltAudio.chunks, { type: mimeType }));
    } else {
      recRef.stop();
    }
  });

  const sumSq = ltAudio.sumSq;
  const sampleCount = ltAudio.sampleCount;
  const maxFrameRms = ltAudio.maxFrameRms;
  const activeSpeechFrames = ltAudio.activeSpeechFrames;
  const overallRms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;
  resetLtRmsStats();

  const hasLiveTrack = Boolean(
    ltAudio.mediaStream?.getAudioTracks().some((track) => track.readyState === 'live')
  );
  if (restart && ltAudio.active && hasLiveTrack) {
    startLtMediaRecorder();
  }

  if (
    activeSpeechFrames < LT_MIN_ACTIVE_SPEECH_FRAMES ||
    overallRms < LT_OVERALL_RMS_THRESHOLD ||
    blob.size < 1000
  ) {
    return {
      ok: true,
      skippedSilence: true,
      overallRms,
      maxFrameRms,
      activeSpeechFrames,
      byteLength: blob.size
    };
  }

  const buffer = await blob.arrayBuffer();
  const base64Audio = arrayBufferToBase64(buffer);
  return {
    ok: true,
    skippedSilence: false,
    base64Audio,
    mimeType,
    byteLength: blob.size,
    overallRms,
    maxFrameRms,
    activeSpeechFrames
  };
}

async function stopLtAudioCapture() {
  await cleanupLtAudioResources();
  return { ok: true };
}

// ============================================================================
// Local OPFS Screen Video + Audio / Audio-Only Recorder (desktopCapture / getDisplayMedia)
// Independent from tabCapture so closing the Side Panel never interrupts recording.
// ============================================================================

const SCREEN_OPFS_PREFIX = 'meeting-screen-active';
const MAX_AI_AUDIO_BYTES = 18 * 1024 * 1024; // stay safely under Gemini 20 MB inline cap

const screenRec = {
  active: false,
  captureMode: 'video-audio',
  includeMic: false,
  generateAiSummary: false,
  displayStream: null,
  micStream: null,
  audioContext: null,
  mixDestination: null,
  mainRecorder: null,
  aiAudioRecorder: null,
  aiAudioChunks: [],
  aiAudioBytes: 0,
  aiAudioMimeType: 'audio/webm',
  opfsFileName: null,
  opfsFileHandle: null,
  opfsWritable: null,
  opfsWriteQueue: Promise.resolve(),
  fallbackChunks: [],
  mimeType: 'video/webm',
  fileExt: 'webm',
  hasSystemAudio: false,
  hasMic: false,
  totalBytes: 0,
  activeBlobUrl: null,
  activeOpfsToDelete: null
};

function pickPreferredRecordingFormat(captureMode) {
  if (captureMode === 'audio-only') {
    const audioCandidates = [
      { mimeType: 'audio/webm;codecs=opus', fileExt: 'webm' },
      { mimeType: 'audio/webm', fileExt: 'webm' }
    ];
    for (const c of audioCandidates) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
        return c;
      }
    }
    return { mimeType: 'audio/webm', fileExt: 'webm' };
  }

  // Prefer avc3 over avc1 so window resizes / fullscreen toggles mid-recording do not trigger MP4 codec errors
  const videoCandidates = [
    { mimeType: 'video/mp4;codecs=avc3.42E01E,mp4a.40.2', fileExt: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc3,mp4a.40.2', fileExt: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc3', fileExt: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', fileExt: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', fileExt: 'mp4' },
    { mimeType: 'video/mp4', fileExt: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', fileExt: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', fileExt: 'webm' },
    { mimeType: 'video/webm', fileExt: 'webm' }
  ];
  for (const c of videoCandidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: 'video/webm', fileExt: 'webm' };
}

async function openOpfsRecordingSink(fileExt) {
  if (!navigator.storage?.getDirectory) return false;
  try {
    const root = await navigator.storage.getDirectory();
    const fileName = `${SCREEN_OPFS_PREFIX}-${Date.now()}.${fileExt}`;
    const handle = await root.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    screenRec.opfsFileName = fileName;
    screenRec.opfsFileHandle = handle;
    screenRec.opfsWritable = writable;
    screenRec.opfsWriteQueue = Promise.resolve();
    return true;
  } catch {
    screenRec.opfsFileName = null;
    screenRec.opfsFileHandle = null;
    screenRec.opfsWritable = null;
    return false;
  }
}

async function deleteOpfsFileByName(fileName) {
  if (!fileName || !navigator.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(fileName);
  } catch {
    // ignore missing OPFS file
  }
}

async function cleanupScreenCaptureStreams() {
  if (screenRec.displayStream) {
    for (const track of screenRec.displayStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    screenRec.displayStream = null;
  }
  if (screenRec.micStream) {
    for (const track of screenRec.micStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    screenRec.micStream = null;
  }
  if (screenRec.audioContext) {
    try {
      if (screenRec.audioContext.state !== 'closed') {
        await screenRec.audioContext.close();
      }
    } catch {
      // ignore
    }
    screenRec.audioContext = null;
  }
  screenRec.mixDestination = null;
  screenRec.mainRecorder = null;
  screenRec.aiAudioRecorder = null;
  screenRec.active = false;
}

async function acquireTabCaptureScreenStream(streamId, captureMode) {
  const audioConstraint = {
    mandatory: {
      chromeMediaSource: 'tab',
      chromeMediaSourceId: streamId
    }
  };
  const videoConstraint =
    captureMode === 'audio-only'
      ? false
      : {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
            maxWidth: 1280,
            maxHeight: 720,
            maxFrameRate: 24
          }
        };

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: audioConstraint,
    video: videoConstraint
  });
  return { stream, systemAudioFallback: false };
}

async function acquireDesktopDisplayStream(streamId, canRequestAudioTrack) {
  const videoMandatory = {
    chromeMediaSource: 'desktop',
    chromeMediaSourceId: streamId,
    maxWidth: 1280,
    maxHeight: 720,
    maxFrameRate: 24
  };
  let systemAudioFallback = false;

  if (streamId) {
    try {
      const constraints = {
        video: { mandatory: videoMandatory },
        audio: canRequestAudioTrack
          ? {
              mandatory: {
                chromeMediaSource: 'desktop',
                chromeMediaSourceId: streamId
              }
            }
          : false
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      return { stream, systemAudioFallback: false };
    } catch (firstErr) {
      // If system audio permission failed on macOS, retry desktop stream without audio
      if (canRequestAudioTrack) {
        try {
          const videoOnlyStream = await navigator.mediaDevices.getUserMedia({
            video: { mandatory: videoMandatory },
            audio: false
          });
          return { stream: videoOnlyStream, systemAudioFallback: true };
        } catch {
          // Fall through to getDisplayMedia fallback if streamId origin binding rejected
        }
      }

      // Fallback when Chromium rejects cross-origin desktopCapture streamId inside offscreen.html
      if (navigator.mediaDevices?.getDisplayMedia) {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: 1280, max: 1280 },
            height: { ideal: 720, max: 720 },
            frameRate: { ideal: 24, max: 24 }
          },
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false
          },
          systemAudio: 'include'
        });
        return { stream: displayStream, systemAudioFallback };
      }
      throw firstErr;
    }
  }

  // Direct getDisplayMedia path when no streamId was supplied
  const displayStream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { ideal: 1280, max: 1280 },
      height: { ideal: 720, max: 720 },
      frameRate: { ideal: 24, max: 24 }
    },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    },
    systemAudio: 'include'
  });
  return { stream: displayStream, systemAudioFallback: false };
}

async function startScreenRecording({
  streamId = null,
  captureSource = 'desktop',
  canRequestAudioTrack = true,
  captureMode = 'video-audio',
  includeMic = false,
  generateAiSummary = false
} = {}) {
  if (screenRec.active || screenRec.mainRecorder?.state === 'recording') {
    throw new Error('Screen recording is already active.');
  }

  // Clean up any prior revoked blob / OPFS artifact
  if (screenRec.activeBlobUrl) {
    URL.revokeObjectURL(screenRec.activeBlobUrl);
    screenRec.activeBlobUrl = null;
  }
  if (screenRec.activeOpfsToDelete) {
    await deleteOpfsFileByName(screenRec.activeOpfsToDelete);
    screenRec.activeOpfsToDelete = null;
  }

  const resolvedMode = captureMode === 'audio-only' ? 'audio-only' : 'video-audio';
  const { stream: displayStream, systemAudioFallback } =
    captureSource === 'tab' && streamId
      ? await acquireTabCaptureScreenStream(streamId, resolvedMode)
      : await acquireDesktopDisplayStream(streamId, canRequestAudioTrack);

  screenRec.displayStream = displayStream;
  screenRec.captureMode = resolvedMode;
  screenRec.includeMic = Boolean(includeMic);
  screenRec.generateAiSummary = Boolean(generateAiSummary);
  screenRec.fallbackChunks = [];
  screenRec.aiAudioChunks = [];
  screenRec.aiAudioBytes = 0;
  screenRec.totalBytes = 0;

  const displayAudioTracks = displayStream.getAudioTracks();
  const displayVideoTracks = displayStream.getVideoTracks();
  screenRec.hasSystemAudio = displayAudioTracks.length > 0;

  let micWarning = '';
  let micAudioTracks = [];
  if (includeMic) {
    try {
      screenRec.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
      micAudioTracks = screenRec.micStream.getAudioTracks();
    } catch (micErr) {
      micWarning = micErr?.message || 'Microphone permission unavailable';
      screenRec.micStream = null;
    }
  }
  screenRec.hasMic = micAudioTracks.length > 0;

  // Mix system/tab audio + optional microphone via Web Audio API (never connect to speakers to avoid echo)
  let mixedAudioTracks = [];
  if (displayAudioTracks.length > 0 || micAudioTracks.length > 0) {
    screenRec.audioContext = new AudioContext();
    if (screenRec.audioContext.state === 'suspended') {
      await screenRec.audioContext.resume();
    }
    screenRec.mixDestination = screenRec.audioContext.createMediaStreamDestination();

    if (displayAudioTracks.length > 0) {
      const sysSrc = screenRec.audioContext.createMediaStreamSource(
        new MediaStream(displayAudioTracks)
      );
      sysSrc.connect(screenRec.mixDestination);
      // Keep tab audio audible to speakers when capturing via chrome.tabCapture
      if (captureSource === 'tab') {
        sysSrc.connect(screenRec.audioContext.destination);
      }
    }
    if (micAudioTracks.length > 0) {
      const micSrc = screenRec.audioContext.createMediaStreamSource(
        new MediaStream(micAudioTracks)
      );
      micSrc.connect(screenRec.mixDestination);
    }
    mixedAudioTracks = screenRec.mixDestination.stream.getAudioTracks();
  }

  if (resolvedMode === 'audio-only' && mixedAudioTracks.length === 0) {
    await cleanupScreenCaptureStreams();
    throw new Error(
      'No audio track was captured. Tick "Share audio" in the picker (on macOS, allow Chrome under System Settings > Privacy & Security > System Audio Recording) or enable "Include my microphone".'
    );
  }

  const format = pickPreferredRecordingFormat(resolvedMode);
  screenRec.mimeType = format.mimeType;
  screenRec.fileExt = format.fileExt;

  const usingOpfs = await openOpfsRecordingSink(format.fileExt);

  const recordStream =
    resolvedMode === 'audio-only'
      ? new MediaStream(mixedAudioTracks)
      : new MediaStream([...displayVideoTracks, ...mixedAudioTracks]);

  const recorderOpts = { mimeType: format.mimeType };
  if (resolvedMode === 'audio-only') {
    recorderOpts.audioBitsPerSecond = 32000;
  } else {
    recorderOpts.videoBitsPerSecond = 1500000;
    if (mixedAudioTracks.length > 0) {
      recorderOpts.audioBitsPerSecond = 96000;
    }
  }

  const mainRecorder = new MediaRecorder(recordStream, recorderOpts);
  mainRecorder.ondataavailable = (event) => {
    if (!event.data || event.data.size === 0) return;
    screenRec.totalBytes += event.data.size;
    if (screenRec.opfsWritable) {
      const chunk = event.data;
      screenRec.opfsWriteQueue = screenRec.opfsWriteQueue
        .then(() => screenRec.opfsWritable?.write(chunk))
        .catch(() => {
          screenRec.fallbackChunks.push(chunk);
        });
    } else {
      screenRec.fallbackChunks.push(event.data);
    }
  };

  screenRec.mainRecorder = mainRecorder;
  mainRecorder.start(2000);

  // Optional parallel low-bitrate audio-only track for Gemini AI Summary (off by default -> 0 tokens)
  if (generateAiSummary && mixedAudioTracks.length > 0) {
    const aiMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    screenRec.aiAudioMimeType = aiMime;
    const aiRec = new MediaRecorder(new MediaStream(mixedAudioTracks), {
      mimeType: aiMime,
      audioBitsPerSecond: 32000
    });
    aiRec.ondataavailable = (event) => {
      if (event.data && event.data.size > 0 && screenRec.aiAudioBytes + event.data.size <= MAX_AI_AUDIO_BYTES) {
        screenRec.aiAudioChunks.push(event.data);
        screenRec.aiAudioBytes += event.data.size;
      }
    };
    screenRec.aiAudioRecorder = aiRec;
    aiRec.start(2000);
  }

  // If user clicks Chrome's floating "Stop sharing" button while Side Panel is closed, finalize cleanly
  if (displayVideoTracks[0]) {
    displayVideoTracks[0].addEventListener('ended', () => {
      if (screenRec.active) {
        chrome.runtime.sendMessage({ type: 'OFFSCREEN_SCREEN_TRACK_ENDED' }).catch(() => {});
      }
    });
  }

  screenRec.active = true;
  return {
    ok: true,
    captureMode: resolvedMode,
    mimeType: format.mimeType,
    fileExt: format.fileExt,
    usingOpfs,
    hasSystemAudio: screenRec.hasSystemAudio,
    hasMic: screenRec.hasMic,
    systemAudioFallback,
    micWarning
  };
}

async function stopScreenRecording() {
  if (!screenRec.mainRecorder) {
    await cleanupScreenCaptureStreams();
    throw new Error('No active screen recording to stop.');
  }

  const mainRecRef = screenRec.mainRecorder;
  const aiRecRef = screenRec.aiAudioRecorder;
  screenRec.active = false;

  await new Promise((resolve, reject) => {
    if (mainRecRef.state === 'inactive') {
      resolve();
      return;
    }
    mainRecRef.onerror = (ev) => reject(new Error(ev?.error?.message || 'Screen recorder stop error.'));
    mainRecRef.onstop = () => resolve();
    mainRecRef.stop();
  });

  if (aiRecRef) {
    await new Promise((resolve) => {
      if (aiRecRef.state === 'inactive') {
        resolve();
        return;
      }
      aiRecRef.onerror = () => resolve();
      aiRecRef.onstop = () => resolve();
      aiRecRef.stop();
    });
  }

  // Flush and close OPFS disk stream
  let finalBlob = null;
  if (screenRec.opfsWritable) {
    await screenRec.opfsWriteQueue;
    await screenRec.opfsWritable.close();
    screenRec.opfsWritable = null;
    if (screenRec.opfsFileHandle) {
      finalBlob = await screenRec.opfsFileHandle.getFile();
      screenRec.activeOpfsToDelete = screenRec.opfsFileName;
    }
  }
  if (!finalBlob || finalBlob.size === 0) {
    finalBlob = new Blob(screenRec.fallbackChunks, { type: screenRec.mimeType || 'video/webm' });
  }

  const downloadUrl = URL.createObjectURL(finalBlob);
  screenRec.activeBlobUrl = downloadUrl;

  let aiAudioBase64 = null;
  if (screenRec.generateAiSummary && screenRec.aiAudioChunks.length > 0) {
    const aiBlob = new Blob(screenRec.aiAudioChunks, { type: screenRec.aiAudioMimeType });
    const aiBuf = await aiBlob.arrayBuffer();
    aiAudioBase64 = arrayBufferToBase64(aiBuf);
  }

  const result = {
    ok: true,
    downloadUrl,
    mimeType: screenRec.mimeType,
    fileExt: screenRec.fileExt,
    byteLength: finalBlob.size,
    captureMode: screenRec.captureMode,
    hasSystemAudio: screenRec.hasSystemAudio,
    hasMic: screenRec.hasMic,
    aiAudioBase64,
    aiAudioMimeType: screenRec.aiAudioMimeType
  };

  screenRec.fallbackChunks = [];
  screenRec.aiAudioChunks = [];
  screenRec.aiAudioBytes = 0;
  screenRec.opfsFileHandle = null;
  screenRec.opfsFileName = null;
  await cleanupScreenCaptureStreams();

  return result;
}

async function revokeScreenRecordingBlob() {
  if (screenRec.activeBlobUrl) {
    URL.revokeObjectURL(screenRec.activeBlobUrl);
    screenRec.activeBlobUrl = null;
  }
  if (screenRec.activeOpfsToDelete) {
    await deleteOpfsFileByName(screenRec.activeOpfsToDelete);
    screenRec.activeOpfsToDelete = null;
  }
  return { ok: true };
}

// ============================================================================
// Offscreen On-Device Translator (used only when Side Panel is closed)
// ============================================================================

let offscreenTranslator = null;
let offscreenTranslatorPromise = null;

async function acquireOffscreenTranslator() {
  if (offscreenTranslator) return offscreenTranslator;
  if (offscreenTranslatorPromise) return offscreenTranslatorPromise;

  offscreenTranslatorPromise = (async () => {
    const availability = await checkOnDeviceTranslatorAvailability();
    if (availability !== 'available') {
      return null;
    }
    offscreenTranslator = await createOnDeviceTranslator();
    return offscreenTranslator;
  })().finally(() => {
    offscreenTranslatorPromise = null;
  });

  return offscreenTranslatorPromise;
}

function destroyOffscreenTranslator() {
  try {
    offscreenTranslator?.destroy?.();
  } catch {
    // ignore cleanup error
  }
  offscreenTranslator = null;
  offscreenTranslatorPromise = null;
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return undefined;

  (async () => {
    try {
      if (message.type === 'OFFSCREEN_START_CAPTURE') {
        const res = await startCapture(message.streamId);
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_STOP_CAPTURE') {
        const res = await stopCapture();
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_START_SCREEN_RECORD') {
        const res = await startScreenRecording(message);
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_STOP_SCREEN_RECORD') {
        const res = await stopScreenRecording();
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_REVOKE_SCREEN_BLOB') {
        const res = await revokeScreenRecordingBlob();
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_START_LT_AUDIO') {
        const res = await startLtAudioCapture(message.streamId);
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_FLUSH_LT_AUDIO_CHUNK') {
        const res = await flushLtAudioChunk({ restart: message.restart !== false });
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_STOP_LT_AUDIO') {
        const res = await stopLtAudioCapture();
        sendResponse(res);
      } else if (message.type === 'OFFSCREEN_TRANSLATE_CHECK') {
        const availability = await checkOnDeviceTranslatorAvailability();
        sendResponse({ ok: true, availability, hasTranslator: Boolean(offscreenTranslator) });
      } else if (message.type === 'OFFSCREEN_TRANSLATE_TEXT') {
        const translator = await acquireOffscreenTranslator();
        if (!translator) {
          const availability = await checkOnDeviceTranslatorAvailability();
          sendResponse({
            ok: false,
            unavailable: true,
            availability,
            error: `Offscreen Translator unavailable (${availability}).`
          });
          return;
        }
        const out = await translator.translate(String(message.text || ''));
        sendResponse({ ok: true, zhHant: String(out || '').trim() });
      } else if (message.type === 'OFFSCREEN_DESTROY_TRANSLATOR') {
        sendResponse(destroyOffscreenTranslator());
      } else if (message.type === 'OFFSCREEN_STATUS') {
        sendResponse({
          ok: true,
          isRecording: mediaRecorder?.state === 'recording',
          isScreenRecording: screenRec.active,
          isLtAudioActive: ltAudio.active,
          hasTranslator: Boolean(offscreenTranslator),
          audioContextState: audioContext?.state || 'closed',
          destinationConnected,
          chunksCount: recordedChunks.length
        });
      } else {
        sendResponse({ ok: false, error: `Unknown offscreen command: ${message.type}` });
      }
    } catch (err) {
      if (message.type === 'OFFSCREEN_START_SCREEN_RECORD' || message.type === 'OFFSCREEN_STOP_SCREEN_RECORD') {
        await cleanupScreenCaptureStreams();
      } else if (String(message.type || '').includes('LT_AUDIO')) {
        await cleanupLtAudioResources();
      } else if (String(message.type || '').includes('TRANSLAT')) {
        destroyOffscreenTranslator();
      } else {
        await cleanupAudioResources();
      }
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true;
});
