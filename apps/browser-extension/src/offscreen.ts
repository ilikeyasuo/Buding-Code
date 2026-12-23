// oxlint-disable effecttsgo/global-date -- Chrome MV3 offscreen document runs outside the Effect runtime.
import {
  DICTATION_EVENT_MESSAGE,
  DICTATION_LEVEL_INTERVAL_MS,
  DICTATION_MAX_SECONDS,
  DICTATION_OFFSCREEN_MESSAGE,
  type DictationErrorResult,
  type DictationOffscreenResponse,
  computeAudioLevel,
  decodeDictationRequest,
  encodeBytesToBase64,
  resampleMonoTo16kPcm16,
} from "./dictation.ts";

interface ActiveRecording {
  readonly stream: MediaStream;
  readonly recorder: MediaRecorder;
  readonly chunks: Blob[];
  readonly startedAt: number;
  readonly audioContext: AudioContext | null;
  readonly levelTimer: number;
  readonly limitTimer: number;
  stopped: boolean;
}

let active: ActiveRecording | null = null;
let pendingStop: Promise<DictationOffscreenResponse> | null = null;

function stopTracks(stream: MediaStream | null | undefined): void {
  for (const track of stream?.getTracks() ?? []) {
    try {
      track.stop();
    } catch {}
  }
}

function releaseActiveResources(recording: ActiveRecording): void {
  window.clearInterval(recording.levelTimer);
  window.clearTimeout(recording.limitTimer);
  stopTracks(recording.stream);
  if (recording.audioContext) {
    void recording.audioContext.close().catch(() => undefined);
  }
}

async function classifyMicrophoneError(cause: unknown): Promise<DictationErrorResult> {
  const name = cause instanceof DOMException ? cause.name : "";
  if (name === "NotFoundError") {
    return {
      ok: false,
      code: "no-microphone",
      error: "No microphone was found.",
    };
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    const state = await navigator.permissions
      .query({ name: "microphone" as PermissionName })
      .then((status) => status.state)
      .catch(() => "prompt");
    if (state === "denied") {
      return {
        ok: false,
        code: "permission-denied",
        error: "Microphone access is blocked. Allow microphone permission in Chrome site settings.",
      };
    }
    return {
      ok: false,
      code: "needs-permission-tab",
      error: "Allow microphone access in the opened tab, then click the microphone button again.",
    };
  }
  return {
    ok: false,
    code: "failed",
    error:
      cause instanceof Error && cause.message
        ? cause.message
        : "Could not start microphone recording.",
  };
}

function mixAudioBufferToMono(buffer: AudioBuffer): Float32Array {
  const channelCount = buffer.numberOfChannels;
  const length = buffer.length;
  if (channelCount <= 1) {
    return buffer.getChannelData(0);
  }
  const mono = new Float32Array(length);
  for (let ch = 0; ch < channelCount; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      mono[i] = (mono[i] ?? 0) + (data[i] ?? 0) / channelCount;
    }
  }
  return mono;
}

async function decodeRecordingTo16kPcm16(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  if (blob.size === 0) return new Uint8Array(0);
  const rawBuffer = await blob.arrayBuffer();
  const decodeContext = new AudioContext();
  try {
    const audioBuffer = await decodeContext.decodeAudioData(rawBuffer.slice(0));
    const mono = mixAudioBufferToMono(audioBuffer);
    return resampleMonoTo16kPcm16(mono, audioBuffer.sampleRate);
  } finally {
    await decodeContext.close().catch(() => undefined);
  }
}

async function startRecording(): Promise<DictationOffscreenResponse> {
  if (active) {
    return { ok: true };
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (cause) {
    return classifyMicrophoneError(cause);
  }

  let recorder: MediaRecorder;
  try {
    const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : undefined;
    recorder = preferredMime
      ? new MediaRecorder(stream, { mimeType: preferredMime })
      : new MediaRecorder(stream);
  } catch (cause) {
    stopTracks(stream);
    return {
      ok: false,
      code: "failed",
      error: cause instanceof Error && cause.message ? cause.message : "MediaRecorder unavailable.",
    };
  }

  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });

  let audioContext: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let sampleBuffer: Float32Array<ArrayBuffer> | null = null;
  try {
    audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    sampleBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
  } catch {
    if (audioContext) {
      void audioContext.close().catch(() => undefined);
      audioContext = null;
    }
    analyser = null;
    sampleBuffer = null;
  }

  const startedAt = Date.now();
  const levelTimer = window.setInterval(() => {
    let level = 0;
    if (analyser && sampleBuffer) {
      analyser.getFloatTimeDomainData(sampleBuffer);
      level = computeAudioLevel(sampleBuffer);
    }
    const seconds = Math.floor((Date.now() - startedAt) / 1_000);
    void chrome.runtime
      .sendMessage({
        kind: DICTATION_EVENT_MESSAGE,
        event: "level",
        level,
        seconds,
      })
      .catch(() => undefined);
  }, DICTATION_LEVEL_INTERVAL_MS);

  const limitTimer = window.setTimeout(() => {
    void chrome.runtime
      .sendMessage({
        kind: DICTATION_EVENT_MESSAGE,
        event: "max-duration",
      })
      .catch(() => undefined);
  }, DICTATION_MAX_SECONDS * 1_000);

  active = {
    stream,
    recorder,
    chunks,
    startedAt,
    audioContext,
    levelTimer,
    limitTimer,
    stopped: false,
  };

  recorder.start(250);
  return { ok: true };
}

function stopRecording(): Promise<DictationOffscreenResponse> {
  if (pendingStop) return pendingStop;
  const current = active;
  if (!current) {
    return Promise.resolve({
      ok: false,
      code: "empty",
      error: "No active recording.",
    });
  }
  active = null;
  current.stopped = true;
  const durationSeconds = Math.max(1, Math.round((Date.now() - current.startedAt) / 1_000));

  pendingStop = new Promise<DictationOffscreenResponse>((resolve) => {
    const finish = () => {
      releaseActiveResources(current);
      const blob = new Blob(current.chunks, {
        type: current.recorder.mimeType || "audio/webm",
      });
      void decodeRecordingTo16kPcm16(blob).then(
        (pcm16) => {
          if (pcm16.byteLength < 2) {
            resolve({
              ok: false,
              code: "empty",
              error: "No audio was captured.",
            });
            return;
          }
          resolve({
            ok: true,
            pcm16Base64: encodeBytesToBase64(pcm16),
            durationSeconds,
          });
        },
        (cause: unknown) => {
          resolve({
            ok: false,
            code: "failed",
            error:
              cause instanceof Error && cause.message
                ? cause.message
                : "Failed to decode recorded audio.",
          });
        },
      );
    };

    if (current.recorder.state === "inactive") {
      finish();
      return;
    }
    current.recorder.addEventListener("stop", finish, { once: true });
    try {
      current.recorder.stop();
    } catch {
      finish();
    }
  }).finally(() => {
    pendingStop = null;
  });

  return pendingStop;
}

function cancelRecording(): DictationOffscreenResponse {
  const current = active;
  active = null;
  if (!current) return { ok: true };
  current.stopped = true;
  if (current.recorder.state !== "inactive") {
    try {
      current.recorder.stop();
    } catch {}
  }
  releaseActiveResources(current);
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.tab) return undefined;
  const request = decodeDictationRequest(message, DICTATION_OFFSCREEN_MESSAGE);
  if (!request) return undefined;

  if (request.action === "start") {
    void startRecording().then(sendResponse, () =>
      sendResponse({
        ok: false,
        code: "failed",
        error: "Failed to start microphone capture.",
      }),
    );
    return true;
  }
  if (request.action === "stop") {
    void stopRecording().then(sendResponse, () =>
      sendResponse({
        ok: false,
        code: "failed",
        error: "Failed to finalize microphone capture.",
      }),
    );
    return true;
  }
  if (request.action === "cancel") {
    sendResponse(cancelRecording());
    return undefined;
  }
  return undefined;
});

const cleanupOnUnload = () => {
  cancelRecording();
};
window.addEventListener("pagehide", cleanupOnUnload);
window.addEventListener("beforeunload", cleanupOnUnload);
