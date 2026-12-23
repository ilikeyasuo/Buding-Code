// oxlint-disable effecttsgo/global-fetch -- Standalone Chrome MV3 extension uses standard browser fetch and Web Audio APIs.
import { isBoolean, isDynamicRecord, isNumber, isString } from "./protocol.ts";

export const DICTATION_MESSAGE = "openbot:dictation";
export const DICTATION_OFFSCREEN_MESSAGE = "openbot:dictation-offscreen";
export const DICTATION_EVENT_MESSAGE = "openbot:dictation-event";
export const MICROPHONE_GRANTED_MESSAGE = "openbot:microphone-granted";
export const MICROPHONE_PAGE = "microphone.html";
export const OFFSCREEN_PAGE = "offscreen.html";

const DICTATION_SAMPLE_RATE = 16_000;
export const DICTATION_MAX_SECONDS = 300;
export const DICTATION_WAVE_BAR_COUNT = 24;
export const DICTATION_LEVEL_INTERVAL_MS = 70;

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";
export type DictationTarget = "channel" | "bot";
export type DictationAction = "start" | "stop" | "cancel" | "openMicrophonePermission";

export interface DictationRequest {
  readonly kind: typeof DICTATION_MESSAGE | typeof DICTATION_OFFSCREEN_MESSAGE;
  readonly action: DictationAction;
}

export type DictationErrorCode =
  | "permission-denied"
  | "needs-permission-tab"
  | "no-microphone"
  | "empty"
  | "unavailable"
  | "failed";

export interface DictationOffscreenStopResult {
  readonly ok: true;
  readonly pcm16Base64: string;
  readonly durationSeconds: number;
}

export interface DictationErrorResult {
  readonly ok: false;
  readonly code: DictationErrorCode;
  readonly error: string;
}

export type DictationStartResponse = { readonly ok: true } | DictationErrorResult;

export type DictationStopResponse =
  | { readonly ok: true; readonly text: string }
  | DictationErrorResult;

export type DictationOffscreenResponse =
  | { readonly ok: true }
  | DictationOffscreenStopResult
  | DictationErrorResult;

export type DictationEvent =
  | {
      readonly kind: typeof DICTATION_EVENT_MESSAGE;
      readonly event: "level";
      readonly level: number;
      readonly seconds: number;
    }
  | {
      readonly kind: typeof DICTATION_EVENT_MESSAGE;
      readonly event: "max-duration";
    };

export interface SpeechTranscriptionRequestOptions {
  readonly speechLanguage: string;
  readonly speechTranslateToEnglish: boolean;
  readonly speechCustomWords: readonly unknown[];
  readonly speechRemoveFillerWords: boolean;
  readonly speechSilenceFiltering: boolean;
}

export const DEFAULT_DICTATION_TRANSCRIPTION_OPTIONS: SpeechTranscriptionRequestOptions = {
  speechLanguage: "auto",
  speechTranslateToEnglish: false,
  speechCustomWords: [],
  speechRemoveFillerWords: true,
  speechSilenceFiltering: true,
};

export function decodeDictationRequest(
  value: unknown,
  expectedKind: typeof DICTATION_MESSAGE | typeof DICTATION_OFFSCREEN_MESSAGE,
): DictationRequest | null {
  if (!isDynamicRecord(value) || value.kind !== expectedKind || !isString(value.action)) {
    return null;
  }
  if (
    value.action !== "start" &&
    value.action !== "stop" &&
    value.action !== "cancel" &&
    value.action !== "openMicrophonePermission"
  ) {
    return null;
  }
  return { kind: expectedKind, action: value.action };
}

export function decodeDictationEvent(value: unknown): DictationEvent | null {
  if (!isDynamicRecord(value) || value.kind !== DICTATION_EVENT_MESSAGE) return null;
  if (value.event === "max-duration") {
    return { kind: DICTATION_EVENT_MESSAGE, event: "max-duration" };
  }
  if (value.event === "level" && isNumber(value.level) && isNumber(value.seconds)) {
    return {
      kind: DICTATION_EVENT_MESSAGE,
      event: "level",
      level: Math.max(0, Math.min(1, value.level)),
      seconds: Math.max(0, Math.floor(value.seconds)),
    };
  }
  return null;
}

export function isDictationErrorResult(value: unknown): value is DictationErrorResult {
  if (!isDynamicRecord(value) || value.ok !== false) return false;
  return isString(value.code) && isString(value.error);
}

export function isDictationOffscreenStopResult(
  value: unknown,
): value is DictationOffscreenStopResult {
  if (!isDynamicRecord(value) || value.ok !== true) return false;
  return isString(value.pcm16Base64) && isNumber(value.durationSeconds);
}

export function decodeDictationStopResponse(value: unknown): DictationStopResponse | null {
  if (!isDynamicRecord(value) || !isBoolean(value.ok)) return null;
  if (value.ok && isString(value.text)) {
    return { ok: true, text: value.text };
  }
  if (isDictationErrorResult(value)) {
    return value;
  }
  return null;
}

export function formatDictationDuration(seconds: number): string {
  const clamped = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function appendVoiceTranscript(current: string, transcript: string): string {
  const cleaned = transcript.trim();
  if (!cleaned) return current;
  if (!current) return cleaned;
  return /\s$/u.test(current) ? `${current}${cleaned}` : `${current} ${cleaned}`;
}

export function computeAudioLevel(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.abs(samples[i] ?? 0);
    sumSquares += sample * sample;
    if (sample > peak) peak = sample;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return Math.max(0, Math.min(1, Math.max(rms * 2.8, peak * 0.7)));
}

export function resampleMonoTo16kPcm16(
  input: Float32Array,
  sourceSampleRate: number,
): Uint8Array<ArrayBuffer> {
  if (input.length === 0 || !Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    return new Uint8Array(0);
  }
  const ratio = sourceSampleRate / DICTATION_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const samples = new Int16Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const pos = i * ratio;
    const left = Math.min(input.length - 1, Math.floor(pos));
    const right = Math.min(input.length - 1, left + 1);
    const frac = pos - left;
    const interpolated = (input[left] ?? 0) * (1 - frac) + (input[right] ?? 0) * frac;
    const clamped = Math.max(-1, Math.min(1, interpolated));
    samples[i] = Math.round(clamped < 0 ? clamped * 32_768 : clamped * 32_767);
  }
  return new Uint8Array(samples.buffer);
}

export function pcm16ToFloat32Bytes(pcm16: Uint8Array): Uint8Array<ArrayBuffer> {
  const evenLength = pcm16.byteLength - (pcm16.byteLength % 2);
  const sampleCount = evenLength / 2;
  const view = new DataView(pcm16.buffer, pcm16.byteOffset, evenLength);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    float32[i] = view.getInt16(i * 2, true) / 32_768;
  }
  return new Uint8Array(float32.buffer);
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encodes 16 kHz mono Float32 PCM using T3 Code's `/api/voice/transcribe` wire format:
 * 4-byte little-endian metadata byte length + UTF-8 JSON options + raw Float32LE audio bytes.
 */
export function encodeVoiceTranscribeBody(
  float32Bytes: Uint8Array,
  options: SpeechTranscriptionRequestOptions = DEFAULT_DICTATION_TRANSCRIPTION_OPTIONS,
): Uint8Array<ArrayBuffer> {
  const metadata = new TextEncoder().encode(JSON.stringify(options));
  const body = new Uint8Array(4 + metadata.byteLength + float32Bytes.byteLength);
  new DataView(body.buffer).setUint32(0, metadata.byteLength, true);
  body.set(metadata, 4);
  body.set(float32Bytes, 4 + metadata.byteLength);
  return body;
}

export async function transcribePcm16OnServer(input: {
  readonly serverUrl: string;
  readonly authToken: string;
  readonly pcm16: Uint8Array;
  readonly fetchImpl?: typeof fetch;
}): Promise<DictationStopResponse> {
  const baseUrl = input.serverUrl.trim().replace(/\/+$/u, "");
  const token = input.authToken.trim();
  if (!baseUrl || !token) {
    return {
      ok: false,
      code: "unavailable",
      error: "Connect to your Buding-Code server to transcribe speech.",
    };
  }
  if (input.pcm16.byteLength < 2) {
    return {
      ok: false,
      code: "empty",
      error: "No speech was captured.",
    };
  }
  const float32Bytes = pcm16ToFloat32Bytes(input.pcm16);
  const body = encodeVoiceTranscribeBody(float32Bytes);
  const fetcher = input.fetchImpl ?? ((url, init) => fetch(url, init));

  let response: Response;
  try {
    response = await fetcher(`${baseUrl}/api/voice/transcribe`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
      },
      body,
      cache: "no-store",
    });
  } catch (error) {
    return {
      ok: false,
      code: "unavailable",
      error:
        error instanceof Error && error.message
          ? error.message
          : "Could not reach Buding-Code server for transcription.",
    };
  }

  const rawText = await response.text().catch(() => "");
  let parsed: unknown = null;
  if (rawText.length > 0) {
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const codeValue =
      isDynamicRecord(parsed) && isString(parsed.code) ? parsed.code.toLowerCase() : "";
    const message =
      isDynamicRecord(parsed) && isString(parsed.message)
        ? parsed.message
        : isDynamicRecord(parsed) && isString(parsed.error)
          ? parsed.error
          : `Transcription failed (HTTP ${response.status}).`;
    const isUnavailable =
      response.status === 404 ||
      response.status === 501 ||
      response.status === 503 ||
      codeValue === "speech_unavailable" ||
      codeValue === "invalid_command";
    return {
      ok: false,
      code: isUnavailable ? "unavailable" : "failed",
      error: message,
    };
  }

  const transcript = isDynamicRecord(parsed) && isString(parsed.text) ? parsed.text.trim() : "";
  if (!transcript) {
    return {
      ok: false,
      code: "empty",
      error: "No speech was recognized.",
    };
  }
  return { ok: true, text: transcript };
}

export interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getWebSpeechRecognitionCtor(
  globalObj: unknown = globalThis,
): SpeechRecognitionCtor | null {
  if (!isDynamicRecord(globalObj)) return null;
  const candidate = globalObj.SpeechRecognition ?? globalObj.webkitSpeechRecognition;
  return typeof candidate === "function" ? (candidate as SpeechRecognitionCtor) : null;
}

export interface WebSpeechDictationSession {
  readonly stop: () => void;
  readonly cancel: () => void;
}

export function startWebSpeechDictation(options: {
  readonly ctor: SpeechRecognitionCtor;
  readonly lang?: string;
  readonly onTranscript: (text: string) => void;
  readonly onError: (code: DictationErrorCode, message: string) => void;
  readonly onEnd: () => void;
}): WebSpeechDictationSession {
  const recognition = new options.ctor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang =
    options.lang ?? (typeof navigator !== "undefined" ? navigator.language : "en-US");

  const finalChunks: string[] = [];
  let latestInterim = "";
  let cancelled = false;
  let finished = false;
  let failed = false;

  recognition.onresult = (event) => {
    if (cancelled) return;
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const text = result?.[0]?.transcript?.trim() ?? "";
      if (!text) continue;
      if (result?.isFinal) {
        finalChunks.push(text);
      } else {
        interim = interim ? `${interim} ${text}` : text;
      }
    }
    latestInterim = interim;
  };

  recognition.onerror = (event) => {
    if (cancelled || finished) return;
    failed = true;
    finished = true;
    const code: DictationErrorCode =
      event.error === "not-allowed" || event.error === "service-not-allowed"
        ? "permission-denied"
        : event.error === "audio-capture"
          ? "no-microphone"
          : event.error === "no-speech"
            ? "empty"
            : "failed";
    const message =
      code === "permission-denied"
        ? "Microphone access is blocked. Allow microphone permission in Chrome."
        : code === "no-microphone"
          ? "No microphone was found."
          : code === "empty"
            ? "No speech was recognized."
            : `Speech recognition failed (${event.error}).`;
    options.onError(code, message);
    options.onEnd();
  };

  recognition.onend = () => {
    if (cancelled || finished) return;
    finished = true;
    if (!failed) {
      const combined = [...finalChunks, latestInterim].filter(Boolean).join(" ").trim();
      if (combined) {
        options.onTranscript(combined);
      } else {
        options.onError("empty", "No speech was recognized.");
      }
    }
    options.onEnd();
  };

  recognition.start();

  return {
    stop: () => {
      if (cancelled || finished) return;
      try {
        recognition.stop();
      } catch {
        finished = true;
        options.onEnd();
      }
    },
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      finished = true;
      try {
        recognition.abort();
      } catch {}
    },
  };
}
