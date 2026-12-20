import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  OpenBotChannelError,
  type OpenBotMeetAction,
  type OpenBotMeetCall,
  type OpenBotMeetModelSettings,
  type OpenBotMeetResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const OPENBOT_MEET_DEFAULT_MODELS = [
  "whisper-tiny",
  "whisper-base",
  "whisper-small",
  "whisper-large-v3-turbo",
  "server-default",
] as const;

const DEFAULT_MEET_MODEL_ID = "whisper-base";
const MAX_TRANSCRIPT_ENTRIES = 1_000;
const MAX_STORED_CALLS = 100;

const MEET_CODE_PATTERN = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/u;
const MEET_URL_PATTERN =
  /^https?:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#].*)?$/iu;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function extractGoogleMeetCode(codeOrUrl: string): string | null {
  const trimmed = codeOrUrl.trim().toLowerCase();
  if (MEET_CODE_PATTERN.test(trimmed)) return trimmed;
  const match = MEET_URL_PATTERN.exec(codeOrUrl.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

interface StoredMeetState {
  version: 1;
  defaultModelId: string;
  serverModelName: string | null;
  availableModels: string[];
  calls: OpenBotMeetCall[];
}

export interface BotMeetOptions {
  readonly availableModels?: () => readonly string[];
  readonly serverModelName?: () => string | null;
  readonly now?: () => number;
}

const defaultState = (): StoredMeetState => ({
  version: 1,
  defaultModelId: DEFAULT_MEET_MODEL_ID,
  serverModelName: null,
  availableModels: [...OPENBOT_MEET_DEFAULT_MODELS],
  calls: [],
});

const parseState = (raw: string): StoredMeetState => {
  const fallback = defaultState();
  try {
    const parsed = decodeUnknownJson(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return fallback;
    return {
      version: 1,
      defaultModelId:
        typeof parsed.defaultModelId === "string" && parsed.defaultModelId.trim().length > 0
          ? parsed.defaultModelId.trim()
          : fallback.defaultModelId,
      serverModelName: typeof parsed.serverModelName === "string" ? parsed.serverModelName : null,
      availableModels: Array.isArray(parsed.availableModels)
        ? parsed.availableModels.filter((m): m is string => typeof m === "string" && m.length > 0)
        : fallback.availableModels,
      calls: Array.isArray(parsed.calls)
        ? (parsed.calls as unknown as OpenBotMeetCall[]).slice(0, MAX_STORED_CALLS)
        : [],
    };
  } catch {
    return fallback;
  }
};

export const makeBotMeet = Effect.fn("OpenBot.meet")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotMeetOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const lock = Semaphore.makeUnsafe(1);
  const filePath = path.join(stateDir, "openbot-meet.json");

  const nowMs = (): Effect.Effect<number> =>
    options?.now ? Effect.sync(options.now) : Clock.currentTimeMillis;

  let state: StoredMeetState = defaultState();
  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) state = parseState(raw);
  }

  const persist = Effect.fn("OpenBot.meetPersist")(function* () {
    yield* fs
      .makeDirectory(path.dirname(filePath), { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not create Google Meet state directory.")));
    yield* writeFileStringAtomically({
      filePath,
      contents: encodeUnknownJson(state),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(() => failed("Could not save Google Meet state.")),
    );
  });

  const availableModels = (): string[] => {
    const dynamic = options?.availableModels?.();
    const list = dynamic && dynamic.length > 0 ? [...dynamic] : state.availableModels;
    return list.length > 0 ? list : [...OPENBOT_MEET_DEFAULT_MODELS];
  };

  const modelSettingsFor = (
    callId: string | null,
  ): Effect.Effect<OpenBotMeetModelSettings, OpenBotChannelError> => {
    const available = availableModels();
    const serverModelName = options?.serverModelName?.() ?? state.serverModelName;
    if (callId === null) {
      return Effect.succeed({
        modelId: state.defaultModelId,
        defaultModelId: state.defaultModelId,
        available,
        serverModelName,
      });
    }
    const call = state.calls.find((entry) => entry.id === callId);
    if (!call) {
      return Effect.fail(notFound(`Google Meet call ${callId} not found.`));
    }
    return Effect.succeed({
      modelId: call.modelId,
      defaultModelId: state.defaultModelId,
      available,
      serverModelName,
    });
  };

  const action = Effect.fn("OpenBot.meetAction")(function* (
    input: OpenBotMeetAction,
  ): Effect.fn.Return<OpenBotMeetResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const nowIso = isoFromMs(yield* nowMs());

        switch (input._tag) {
          case "getModelSettings": {
            const settings = yield* modelSettingsFor(input.callId);
            return { _tag: "modelSettings" as const, settings };
          }
          case "setModelSettings": {
            const available = availableModels();
            if (!available.includes(input.modelId)) {
              return yield* refused(`Transcription model "${input.modelId}" is not available.`);
            }
            if (input.callId === null) {
              state.defaultModelId = input.modelId;
            } else {
              const index = state.calls.findIndex((entry) => entry.id === input.callId);
              if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
              state.calls[index] = { ...state.calls[index]!, modelId: input.modelId };
            }
            yield* persist();
            changed();
            const settings = yield* modelSettingsFor(input.callId);
            return { _tag: "modelSettings" as const, settings };
          }
          case "listCalls": {
            const includeEnded = input.includeEnded ?? true;
            const calls = state.calls.filter((call) => {
              if (input.agentId && call.agentId !== input.agentId) return false;
              if (
                !includeEnded &&
                (call.status === "ended" || call.status === "declined" || call.status === "failed")
              ) {
                return false;
              }
              return true;
            });
            const settings = yield* modelSettingsFor(null);
            return { _tag: "calls" as const, calls, modelSettings: settings };
          }
          case "getCall": {
            const call = state.calls.find((entry) => entry.id === input.callId);
            if (!call) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            return { _tag: "call" as const, call };
          }
          case "join": {
            const code = extractGoogleMeetCode(input.codeOrUrl);
            if (!code) {
              return yield* refused(
                "Invalid Google Meet code or URL. Expected format: abc-defg-hij or https://meet.google.com/abc-defg-hij.",
              );
            }
            const activeForAgent = state.calls.find(
              (call) =>
                call.agentId === input.agentId &&
                (call.status === "joining" ||
                  call.status === "waiting-admit" ||
                  call.status === "joined"),
            );
            if (activeForAgent) {
              return yield* refused(
                `Agent ${input.agentId} is already in an active Google Meet call (${activeForAgent.code}).`,
              );
            }
            const available = availableModels();
            const modelId = input.modelId ?? state.defaultModelId;
            if (!available.includes(modelId)) {
              return yield* refused(`Transcription model "${modelId}" is not available.`);
            }
            const call: OpenBotMeetCall = {
              id: yield* random.uuidV4(),
              agentId: input.agentId,
              threadId: input.threadId ?? null,
              code,
              url: `https://meet.google.com/${code}`,
              guestName: input.guestName ?? "OpenBot Guest",
              status: "joining",
              modelId,
              transcript: [],
              joinedAt: nowIso,
              endedAt: null,
              error: null,
            };
            state.calls = [call, ...state.calls].slice(0, MAX_STORED_CALLS);
            yield* persist();
            changed();
            return { _tag: "call" as const, call };
          }
          case "leave": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const current = state.calls[index]!;
            const updated: OpenBotMeetCall = {
              ...current,
              status: "ended",
              endedAt: current.endedAt ?? nowIso,
              error: input.reason ?? current.error,
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            return { _tag: "call" as const, call: updated };
          }
          case "appendTranscript": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const current = state.calls[index]!;
            const entry = {
              id: yield* random.uuidV4(),
              speaker: input.speaker,
              text: input.text,
              at: nowIso,
              isAgent: input.isAgent ?? false,
            };
            const updated: OpenBotMeetCall = {
              ...current,
              status: current.status === "joining" ? "joined" : current.status,
              transcript: [...current.transcript, entry].slice(-MAX_TRANSCRIPT_ENTRIES),
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            return { _tag: "call" as const, call: updated };
          }
          case "updateStatus": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const current = state.calls[index]!;
            const isTerminal =
              input.status === "ended" || input.status === "declined" || input.status === "failed";
            const updated: OpenBotMeetCall = {
              ...current,
              status: input.status,
              endedAt: isTerminal ? (current.endedAt ?? nowIso) : null,
              error: input.error !== undefined ? input.error : current.error,
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            return { _tag: "call" as const, call: updated };
          }
        }
      }),
    );
  });

  return { action };
});

export type BotMeet = Effect.Success<ReturnType<typeof makeBotMeet>>;
