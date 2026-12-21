import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const SERVER_SAFE_MODE_MARKER = "server-safe-mode";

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

export class ServerSafeModeRefused extends Schema.TaggedError<ServerSafeModeRefused>()(
  "ServerSafeModeRefused",
  {
    reason: Schema.String,
    operation: Schema.Literals(["read", "chat", "manage"]),
  },
) {
  override get message(): string {
    return `Server is in safe mode (${this.reason}); ${this.operation} operations are disabled until safe mode is exited.`;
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

  const guardOperation = (
    kind: "read" | "chat" | "manage",
  ): Effect.Effect<void, ServerSafeModeRefused> =>
    isOperationAllowed(kind)
      ? Effect.void
      : Effect.fail(
          new ServerSafeModeRefused({
            reason: reason?.reason ?? "safe_mode",
            operation: kind,
          }),
        );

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
    guardOperation,
    subscribe,
  };
});

export type ServerSafeModeHandle = Effect.Success<ReturnType<typeof makeServerSafeMode>>;
