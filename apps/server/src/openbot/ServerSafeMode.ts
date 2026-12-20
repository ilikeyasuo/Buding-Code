import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const SERVER_SAFE_MODE_MARKER = "server-safe-mode";
const HOSTED_RUNTIME_DIRECTORY = "/run/openbot";
const HOSTED_UPDATE_TRIGGER = "/run/openbot/update-trigger";

export class ServerSafeModeUnavailable extends Schema.TaggedError<ServerSafeModeUnavailable>()(
  "ServerSafeModeUnavailable",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Server safe mode marker could not be updated.";
  }
}

export const ServerSafeModeReason = Schema.Struct({
  reason: Schema.String,
  detail: Schema.optionalKey(Schema.String),
  enteredAt: Schema.String,
  appVersion: Schema.optionalKey(Schema.String),
});
export type ServerSafeModeReason = typeof ServerSafeModeReason.Type;

export interface ServerSafeModeStatus {
  readonly active: boolean;
  readonly reason: ServerSafeModeReason | null;
  readonly markerPath: string | null;
}

const decodeReason = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSafeModeReason));
const encodeReason = Schema.encodeEffect(Schema.fromJsonString(ServerSafeModeReason));

export function safeModeMarkerDirectory(
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  exists: (candidate: string) => boolean = () => false,
): string | null {
  const override = environment.OPENBOT_SAFE_MODE_DIR?.trim();
  if (override) return override;
  if (platform !== "linux" || environment.XDG_RUNTIME_DIR?.trim() !== HOSTED_RUNTIME_DIRECTORY) {
    return null;
  }
  return exists(HOSTED_UPDATE_TRIGGER) ? HOSTED_RUNTIME_DIRECTORY : null;
}

export interface ServerSafeModeOptions {
  readonly stateDir: string;
  readonly markerDirectory?: string | null;
  readonly environment?: NodeJS.ProcessEnv;
}

export const makeServerSafeMode = Effect.fn("OpenBot.makeServerSafeMode")(function* (
  options: ServerSafeModeOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = options.environment ?? process.env;
  const markerDir = options.markerDirectory ?? options.stateDir;
  const markerPath = markerDir ? path.join(markerDir, SERVER_SAFE_MODE_MARKER) : null;

  let active = false;
  let reason: ServerSafeModeReason | null = null;
  const listeners = new Set<(status: ServerSafeModeStatus) => void>();

  const status = (): ServerSafeModeStatus => ({
    active,
    reason,
    markerPath,
  });

  const notify = () => {
    const current = status();
    for (const listener of listeners) listener(current);
  };

  const load = Effect.fn("ServerSafeMode.load")(function* () {
    const envFlag = env.OPENBOT_SAFE_MODE?.trim().toLowerCase();
    if (envFlag === "1" || envFlag === "true") {
      active = true;
      reason = {
        reason: env.OPENBOT_SAFE_MODE_REASON?.trim() || "env_safe_mode",
        enteredAt: DateTime.formatIso(yield* DateTime.now),
      };
      return status();
    }
    if (markerPath === null) return status();
    const exists = yield* fs.exists(markerPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return status();
    const raw = yield* fs.readFileString(markerPath).pipe(Effect.orElseSucceed(() => ""));
    const parsed = raw.trim()
      ? yield* decodeReason(raw).pipe(Effect.orElseSucceed(() => null))
      : null;
    active = true;
    reason = parsed ?? {
      reason: "marker_file",
      enteredAt: DateTime.formatIso(yield* DateTime.now),
    };
    return status();
  });

  const enter = Effect.fn("ServerSafeMode.enter")(function* (input: {
    readonly reason: string;
    readonly detail?: string;
    readonly appVersion?: string;
  }): Effect.fn.Return<ServerSafeModeStatus, ServerSafeModeUnavailable> {
    const nextReason: ServerSafeModeReason = {
      reason: input.reason.trim() || "safe_mode",
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.appVersion ? { appVersion: input.appVersion } : {}),
      enteredAt: DateTime.formatIso(yield* DateTime.now),
    };
    if (markerPath !== null) {
      const serialized = yield* encodeReason(nextReason).pipe(
        Effect.mapError((cause) => new ServerSafeModeUnavailable({ cause })),
      );
      yield* fs
        .makeDirectory(path.dirname(markerPath), { recursive: true })
        .pipe(Effect.mapError((cause) => new ServerSafeModeUnavailable({ cause })));
      yield* fs
        .writeFileString(markerPath, `${serialized}\n`, { mode: 0o600 })
        .pipe(Effect.mapError((cause) => new ServerSafeModeUnavailable({ cause })));
      yield* fs.chmod(markerPath, 0o600).pipe(Effect.ignore);
    }
    active = true;
    reason = nextReason;
    yield* Effect.logWarning("OpenBot server safe mode enabled.", {
      reason: nextReason.reason,
      markerPath,
    });
    notify();
    return status();
  });

  const exit = Effect.fn("ServerSafeMode.exit")(function* (): Effect.fn.Return<
    ServerSafeModeStatus,
    ServerSafeModeUnavailable
  > {
    if (markerPath !== null) {
      yield* fs
        .remove(markerPath, { force: true })
        .pipe(Effect.mapError((cause) => new ServerSafeModeUnavailable({ cause })));
    }
    active = false;
    reason = null;
    yield* Effect.logInfo("OpenBot server safe mode disabled.", { markerPath });
    notify();
    return status();
  });

  const isOperationAllowed = (kind: "read" | "chat" | "manage"): boolean =>
    !active || kind === "read";

  const subscribe = (listener: (current: ServerSafeModeStatus) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    load,
    enter,
    exit,
    status,
    isActive: () => active,
    isOperationAllowed,
    subscribe,
  };
});

export type ServerSafeModeHandle = Effect.Success<ReturnType<typeof makeServerSafeMode>>;
