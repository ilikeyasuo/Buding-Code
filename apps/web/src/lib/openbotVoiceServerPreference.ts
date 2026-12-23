import { msg, type Msg } from "gt-react";
import { useSyncExternalStore } from "react";

export const VOICE_SERVER_LIMITS = {
  address: 2_048,
  apiKey: 4_096,
  name: 256,
  entries: 500,
  message: 2_000,
} as const;

export const OPENAI_VOICES = [
  "alloy",
  "ash",
  "coral",
  "echo",
  "fable",
  "nova",
  "onyx",
  "sage",
  "shimmer",
] as const;

export const VOICE_SERVER_VOICE_PATHS = ["audio/voices", "audio/speech/voices"] as const;

export interface VoiceServerRoutes {
  readonly dictation: boolean;
  readonly speech: boolean;
  readonly transcriptionModel: string | null;
  readonly speechModel: string | null;
  readonly voice: string | null;
}

export interface VoiceServerSettings {
  readonly address: string;
  readonly hasApiKey: boolean;
  readonly routes: VoiceServerRoutes;
}

export interface VoiceServerConnection {
  readonly address: string;
  readonly apiKey: string | null;
}

export interface VoiceServerInput extends VoiceServerConnection {
  readonly routes: VoiceServerRoutes;
}

export interface VoiceServerModels {
  readonly transcription: readonly string[];
  readonly speech: readonly string[];
  readonly voices: readonly string[];
}

export type VoiceServerProbeField = "address" | "apiKey";

export type VoiceServerProbe =
  | { readonly ok: true; readonly models: VoiceServerModels }
  | { readonly ok: false; readonly field: VoiceServerProbeField; readonly message: string | Msg };

const TRANSCRIPTION_MODEL =
  /whisper|transcri|stt|asr|parakeet|scribe|canary|sensevoice|speech-to-text/i;
const SPEECH_MODEL =
  /tts|kokoro|piper|orpheus|xtts|kitten|chatterbox|melo|zonos|supertonic|text-to-speech/i;
const REALTIME_ONLY_MODEL = /(?:^|\/)gpt-(?:[^/]*[-_.])?(?:realtime|live)(?:[-_.]|$)/i;

const STORAGE_KEY = "t3code:openbot-voice-server:v1";
const API_KEY_STORAGE_KEY = "t3code:openbot-voice-server-key:v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function sameCustomProviderOrigin(a: string, b: string): boolean {
  const first = parseHttpUrl(a);
  const second = parseHttpUrl(b);
  return first !== null && second !== null && first.origin === second.origin;
}

export function validateVoiceServerApiKey(apiKey: string): "tooLong" | "invalidCharacters" | null {
  if (apiKey.length > VOICE_SERVER_LIMITS.apiKey) return "tooLong";
  if (apiKey && !/^[\x21-\x7e]+$/u.test(apiKey)) return "invalidCharacters";
  return null;
}

export function voiceServerModelLists(
  body: unknown,
): { readonly transcription: string[]; readonly speech: string[] } | null {
  if (!isRecord(body) || !Array.isArray(body.data)) return null;
  const transcription: string[] = [];
  const speech: string[] = [];
  for (const entry of body.data) {
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    const id = entry.id.trim();
    if (!id || id.length > VOICE_SERVER_LIMITS.name) continue;
    const task = typeof entry.task === "string" ? entry.task : "";
    const route =
      task === "automatic-speech-recognition"
        ? transcription
        : task === "text-to-speech"
          ? speech
          : REALTIME_ONLY_MODEL.test(id)
            ? null
            : TRANSCRIPTION_MODEL.test(id)
              ? transcription
              : SPEECH_MODEL.test(id)
                ? speech
                : null;
    if (route && !route.includes(id) && route.length < VOICE_SERVER_LIMITS.entries) route.push(id);
  }
  return { transcription, speech };
}

export function voiceServerVoiceNames(body: unknown): string[] {
  const list = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.voices)
      ? body.voices
      : isRecord(body) && Array.isArray(body.data)
        ? body.data
        : [];
  const names: string[] = [];
  for (const entry of list) {
    const name =
      typeof entry === "string"
        ? entry
        : isRecord(entry)
          ? [entry.voice_id, entry.id, entry.name].find(
              (item): item is string => typeof item === "string",
            )
          : undefined;
    const trimmed = name?.trim();
    if (!trimmed || trimmed.length > VOICE_SERVER_LIMITS.name || names.includes(trimmed)) continue;
    names.push(trimmed);
    if (names.length >= VOICE_SERVER_LIMITS.entries) break;
  }
  return names;
}

export function fitVoiceServerRoutes(
  routes: VoiceServerRoutes,
  models: VoiceServerModels,
): VoiceServerRoutes {
  const known = (list: readonly string[], value: string | null) =>
    value && list.includes(value) ? value : null;
  const transcriptionModel =
    known(models.transcription, routes.transcriptionModel) ?? models.transcription[0] ?? null;
  const speechModel = known(models.speech, routes.speechModel) ?? models.speech[0] ?? null;
  const voice = known(models.voices, routes.voice) ?? models.voices[0] ?? null;
  const dictation =
    (routes.dictation || (!routes.transcriptionModel && models.transcription.length > 0)) &&
    Boolean(transcriptionModel);
  const speech =
    (routes.speech || (!routes.speechModel && models.speech.length > 0)) &&
    Boolean(speechModel) &&
    Boolean(voice);
  return { dictation, speech, transcriptionModel, speechModel, voice };
}

export function shortVoiceServerModel(model: string | null): string {
  if (!model) return "";
  return model.split("/").pop() || model;
}

export function voiceServerHost(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return "?";
  }
}

function isOptionalName(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && value.length > 0 && value.length <= VOICE_SERVER_LIMITS.name)
  );
}

function parseStoredSettings(raw: string | null): VoiceServerSettings | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (
      typeof parsed.address !== "string" ||
      parsed.address.length === 0 ||
      parsed.address.length > VOICE_SERVER_LIMITS.address ||
      typeof parsed.hasApiKey !== "boolean" ||
      !isRecord(parsed.routes)
    ) {
      return null;
    }
    const r = parsed.routes;
    if (
      typeof r.dictation !== "boolean" ||
      typeof r.speech !== "boolean" ||
      !isOptionalName(r.transcriptionModel) ||
      !isOptionalName(r.speechModel) ||
      !isOptionalName(r.voice)
    ) {
      return null;
    }
    return {
      address: parsed.address,
      hasApiKey: parsed.hasApiKey,
      routes: {
        dictation: r.dictation && r.transcriptionModel !== null,
        speech: r.speech && r.speechModel !== null && r.voice !== null,
        transcriptionModel: r.transcriptionModel,
        speechModel: r.speechModel,
        voice: r.voice,
      },
    };
  } catch {
    return null;
  }
}

function readStored(): VoiceServerSettings | null {
  if (typeof window === "undefined") return null;
  try {
    return parseStoredSettings(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function readStoredApiKey(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.localStorage.getItem(API_KEY_STORAGE_KEY);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

let current = readStored();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    current = readStored();
    emit();
  };
  window.addEventListener("storage", onStorage);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", onStorage);
  });
}

export function getOpenBotVoiceServer(): VoiceServerSettings | null {
  return current;
}

export function saveOpenBotVoiceServer(input: VoiceServerInput | null): boolean {
  if (input === null) {
    current = null;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    } catch {
      return false;
    }
    emit();
    return true;
  }
  const address = input.address.trim();
  const parsedUrl = parseHttpUrl(address);
  if (!parsedUrl || address.length > VOICE_SERVER_LIMITS.address) return false;
  const previous = current;
  const keepSavedKey =
    input.apiKey === null &&
    previous?.hasApiKey === true &&
    sameCustomProviderOrigin(previous.address, address);
  const nextApiKey = input.apiKey?.trim() || (keepSavedKey ? readStoredApiKey() : null);
  const next: VoiceServerSettings = {
    address,
    hasApiKey: nextApiKey !== null,
    routes: {
      dictation: input.routes.dictation && input.routes.transcriptionModel !== null,
      speech:
        input.routes.speech && input.routes.speechModel !== null && input.routes.voice !== null,
      transcriptionModel: input.routes.transcriptionModel,
      speechModel: input.routes.speechModel,
      voice: input.routes.voice,
    },
  };
  current = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    if (nextApiKey !== null) {
      window.localStorage.setItem(API_KEY_STORAGE_KEY, nextApiKey);
    } else {
      window.localStorage.removeItem(API_KEY_STORAGE_KEY);
    }
  } catch {
    return false;
  }
  emit();
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenBotVoiceServer(): VoiceServerSettings | null {
  return useSyncExternalStore(subscribe, getOpenBotVoiceServer, () => null);
}

export async function probeVoiceServer(
  connection: VoiceServerConnection,
): Promise<VoiceServerProbe> {
  const address = connection.address.trim();
  const url = parseHttpUrl(address);
  if (!url) {
    return {
      ok: false,
      field: "address",
      message: msg("Enter an http:// or https:// address."),
    };
  }
  const saved = current;
  const effectiveKey =
    connection.apiKey?.trim() ||
    (saved?.hasApiKey && sameCustomProviderOrigin(saved.address, address)
      ? readStoredApiKey()
      : null);
  const base = address.replace(/\/+$/, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (effectiveKey) {
    headers.Authorization = `Bearer ${effectiveKey}`;
  }
  const signal = AbortSignal.timeout(10_000);

  let modelsResponse: Response;
  try {
    modelsResponse = await fetch(`${base}/models`, { headers, signal });
  } catch (error) {
    return {
      ok: false,
      field: "address",
      message:
        error instanceof Error && error.message
          ? error.message
          : msg("Could not connect to the voice server."),
    };
  }

  if (modelsResponse.status === 401 || modelsResponse.status === 403) {
    return {
      ok: false,
      field: "apiKey",
      message: msg("The server rejected the API key."),
    };
  }
  if (!modelsResponse.ok) {
    return {
      ok: false,
      field: "address",
      message: msg`Server returned HTTP ${{ status: modelsResponse.status }}.`,
    };
  }

  let modelsBody: unknown;
  try {
    modelsBody = await modelsResponse.json();
  } catch {
    return {
      ok: false,
      field: "address",
      message: msg("The server did not return a valid OpenAI /models response."),
    };
  }

  const lists = voiceServerModelLists(modelsBody);
  if (!lists) {
    return {
      ok: false,
      field: "address",
      message: msg("The server did not return an OpenAI-compatible model list."),
    };
  }

  let voices: string[] = [];
  if (lists.speech.length > 0) {
    for (const path of VOICE_SERVER_VOICE_PATHS) {
      try {
        const res = await fetch(`${base}/${path}`, { headers, signal });
        if (!res.ok) continue;
        const parsed = voiceServerVoiceNames(await res.json());
        if (parsed.length > 0) {
          voices = parsed;
          break;
        }
      } catch {
        // Try the next voice listing endpoint or fall back to OpenAI voices.
      }
    }
    if (voices.length === 0) {
      voices = [...OPENAI_VOICES];
    }
  }

  return {
    ok: true,
    models: {
      transcription: lists.transcription,
      speech: lists.speech,
      voices,
    },
  };
}
