import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const SERVER_SAFE_MODE_MARKER = "server-safe-mode";
const MAX_CAUSE_DEPTH = 8;

export const HOSTED_RUNTIME_DIRECTORY = "/run/openbot";
export const HOSTED_UPDATE_TRIGGER = "/etc/systemd/system/openbot-update-request.path";
export const SERVER_SAFE_MODE_REASONS = ["newer_database", "start_failed"] as const;
export type AutomaticSafeModeReason = (typeof SERVER_SAFE_MODE_REASONS)[number];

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

export function classifyStartupFailureReason(error: unknown): AutomaticSafeModeReason {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && current !== null && current !== undefined;
    depth += 1
  ) {
    if (
      current instanceof Error &&
      (current.name === "NewerDatabaseError" || current.constructor?.name === "NewerDatabaseError")
    ) {
      return "newer_database";
    }
    if (typeof current === "object") {
      const record = current as { readonly _tag?: unknown; readonly cause?: unknown };
      if (record._tag === "NewerDatabaseError") return "newer_database";
      if (record.cause !== undefined && record.cause !== current) {
        current = record.cause;
        continue;
      }
    }
    break;
  }
  return "start_failed";
}

export const safeModeMarkerDirectory = Effect.fn("ServerSafeMode.markerDirectory")(
  function* (options?: {
    readonly environment?: NodeJS.ProcessEnv;
    readonly platform?: NodeJS.Platform;
    readonly triggerPath?: string;
  }): Effect.fn.Return<string | null, never, FileSystem.FileSystem> {
    const env = options?.environment ?? process.env;
    const platform = options?.platform ?? (yield* HostProcess.Platform);
    if (platform !== "linux" || env.XDG_RUNTIME_DIR?.trim() !== HOSTED_RUNTIME_DIRECTORY) {
      return null;
    }
    const fs = yield* FileSystem.FileSystem;
    const triggerPath = options?.triggerPath ?? HOSTED_UPDATE_TRIGGER;
    const exists = yield* fs.exists(triggerPath).pipe(Effect.orElseSucceed(() => false));
    return exists ? HOSTED_RUNTIME_DIRECTORY : null;
  },
);

export interface ServerSafeModeOptions {
  readonly stateDir: string;
  readonly markerDirectory?: string | null;
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly hostedUpdateTriggerPath?: string;
  readonly appVersion?: string;
}

export interface ServerSafeModeAutoEnterInput {
  readonly reason?: AutomaticSafeModeReason | string;
  readonly detail?: string;
  readonly appVersion?: string;
  readonly error?: unknown;
}

export const makeServerSafeMode = Effect.fn("OpenBot.makeServerSafeMode")(function* (
  options: ServerSafeModeOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = options.environment ?? process.env;
  const hostedMarkerDir =
    options.markerDirectory !== undefined
      ? null
      : yield* safeModeMarkerDirectory({
          environment: env,
          ...(options.platform !== undefined ? { platform: options.platform } : {}),
          ...(options.hostedUpdateTriggerPath !== undefined
            ? { triggerPath: options.hostedUpdateTriggerPath }
            : {}),
        });
  const markerDir =
    options.markerDirectory !== undefined
      ? options.markerDirectory
      : (hostedMarkerDir ?? options.stateDir);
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
        ...(options.appVersion ? { appVersion: options.appVersion } : {}),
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
      ...(options.appVersion ? { appVersion: options.appVersion } : {}),
      enteredAt: DateTime.formatIso(yield* DateTime.now),
    };
    return status();
  });

  const enter = Effect.fn("ServerSafeMode.enter")(function* (input: {
    readonly reason: string;
    readonly detail?: string;
    readonly appVersion?: string;
  }): Effect.fn.Return<ServerSafeModeStatus, ServerSafeModeUnavailable> {
    const appVersion = input.appVersion ?? options.appVersion;
    const nextReason: ServerSafeModeReason = {
      reason: input.reason.trim() || "safe_mode",
      ...(input.detail ? { detail: input.detail } : {}),
      ...(appVersion ? { appVersion } : {}),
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

  const enterAutomatically = Effect.fn("ServerSafeMode.enterAutomatically")(function* (
    input: AutomaticSafeModeReason | ServerSafeModeAutoEnterInput,
  ): Effect.fn.Return<ServerSafeModeStatus> {
    const normalized =
      typeof input === "string"
        ? { reason: input }
        : {
            reason:
              input.reason ??
              (input.error !== undefined
                ? classifyStartupFailureReason(input.error)
                : "start_failed"),
            ...(input.detail !== undefined ? { detail: input.detail } : {}),
            ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
          };
    const appVersion = normalized.appVersion ?? options.appVersion;
    const trimmedReason = normalized.reason.trim() || "start_failed";
    const boundedDetail = normalized.detail?.trim()
      ? normalized.detail.trim().slice(0, 500)
      : undefined;
    return yield* enter({
      reason: trimmedReason,
      ...(boundedDetail !== undefined ? { detail: boundedDetail } : {}),
      ...(appVersion !== undefined ? { appVersion } : {}),
    }).pipe(
      Effect.catch((markerError) =>
        Effect.gen(function* () {
          const fallbackReason: ServerSafeModeReason = {
            reason: trimmedReason,
            ...(boundedDetail !== undefined ? { detail: boundedDetail } : {}),
            ...(appVersion !== undefined ? { appVersion } : {}),
            enteredAt: DateTime.formatIso(yield* DateTime.now),
          };
          active = true;
          reason = fallbackReason;
          yield* Effect.logWarning(
            "OpenBot server safe mode enabled automatically without marker file.",
            { reason: fallbackReason.reason, markerPath, cause: markerError },
          );
          notify();
          return status();
        }),
      ),
    );
  });

  const guardStartup = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    guardOptions?: {
      readonly stage?: string;
      readonly appVersion?: string;
    },
  ): Effect.Effect<A | undefined, never, R> =>
    effect.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        const failure = Cause.squash(cause);
        const classified = classifyStartupFailureReason(failure);
        const detail = guardOptions?.stage
          ? `Startup failure during ${guardOptions.stage}.`
          : undefined;
        return Effect.logError("OpenBot startup step failed; entering server safe mode.", {
          stage: guardOptions?.stage,
          reason: classified,
          cause,
        }).pipe(
          Effect.andThen(
            enterAutomatically({
              reason: classified,
              ...(detail !== undefined ? { detail } : {}),
              ...(guardOptions?.appVersion !== undefined
                ? { appVersion: guardOptions.appVersion }
                : {}),
              error: failure,
            }),
          ),
          Effect.as(undefined),
        );
      }),
    );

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
            reason: reason?.reason ?? "",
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
    enterAutomatically,
    guardStartup,
    exit,
    status,
    isActive: () => active,
    isOperationAllowed,
    guardOperation,
    subscribe,
  };
});

export type ServerSafeModeHandle = Effect.Success<ReturnType<typeof makeServerSafeMode>>;
