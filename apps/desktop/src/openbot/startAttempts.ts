// oxlint-disable effecttsgo/node-builtin-import -- Startup crash-loop tracking writes synchronously so crashes before async flush are never lost.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { compareSemverVersions } from "@t3tools/shared/semver";

export const START_ATTEMPTS_FILE = "openbot-start-attempts-v1.json";
export const START_FAILURE_LIMIT = 3;
const CRASH_DUMP_DEPTH = 3;

export function countCrashDumps(directory: string, from: number, to: number, depth = 0): number {
  if (depth >= CRASH_DUMP_DEPTH || !directory) return 0;
  const entries = Effect.runSync(
    Effect.try({
      try: () => NodeFS.readdirSync(directory, { withFileTypes: true }),
      catch: (cause) => new StartAttemptsFailure({ cause }),
    }).pipe(Effect.orElseSucceed((): NodeFS.Dirent[] => [])),
  );
  let count = 0;
  for (const entry of entries) {
    const entryPath = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) {
      count += countCrashDumps(entryPath, from, to, depth + 1);
    } else if (entry.isFile() && entry.name.endsWith(".dmp")) {
      const modifiedAt = Effect.runSync(
        Effect.try({
          try: () => NodeFS.statSync(entryPath).mtimeMs,
          catch: (cause) => new StartAttemptsFailure({ cause }),
        }).pipe(Effect.orElseSucceed(() => Number.NaN)),
      );
      if (modifiedAt >= from && modifiedAt < to) {
        count += 1;
      }
    }
  }
  return count;
}

export function makeHasCrashDumpSince(
  crashDumpsPath: string,
): (startedAt: number, now: number) => boolean {
  return (startedAt, now) => countCrashDumps(crashDumpsPath, startedAt, now) > 0;
}

const StartFailure = Schema.Literals(["error", "exception", "crash"]);
export type StartFailure = typeof StartFailure.Type;

const StartAttemptsRecord = Schema.Struct({
  version: Schema.Literal(1),
  appVersion: Schema.String,
  consecutiveFailures: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  lastFailure: Schema.NullOr(StartFailure),
  lastGoodVersion: Schema.NullOr(Schema.String),
  loopVersion: Schema.optionalKey(Schema.NullOr(Schema.String)),
  damagedDatabase: Schema.optionalKey(Schema.Boolean),
  attempt: Schema.NullOr(
    Schema.Struct({
      startedAt: Schema.Finite,
      state: Schema.Literals(["starting", "failed", "quitting"]),
      failure: Schema.NullOr(StartFailure),
      osShutdown: Schema.Boolean,
    }),
  ),
});
type StartAttemptsRecord = typeof StartAttemptsRecord.Type;
const decodeStartAttemptsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(StartAttemptsRecord),
);

export type PreviousStartOutcome =
  | "none"
  | "finished"
  | "failed"
  | "crashed"
  | "quit"
  | "os_restart"
  | "stopped"
  | "other_version";

export interface StartAttemptsOptions {
  readonly stateDir: string;
  readonly appVersion: string;
  readonly now?: number;
  readonly bootedAt?: number;
  readonly hasCrashDumpSince?: (startedAt: number, now: number) => boolean;
}

export interface StartAttemptsSummary {
  readonly appVersion: string;
  readonly consecutiveFailures: number;
  readonly lastFailure: StartFailure | null;
  readonly lastGoodVersion: string | null;
  readonly loopVersion: string | null;
  readonly damagedDatabase: boolean;
  readonly previousOutcome: PreviousStartOutcome;
}

class StartAttemptsFailure extends Schema.TaggedError<StartAttemptsFailure>()(
  "StartAttemptsFailure",
  { cause: Schema.Defect() },
) {}

let activeStartAttempts: StartAttempts | null = null;

export function getActiveStartAttempts(): StartAttempts | null {
  return activeStartAttempts;
}

export function setActiveStartAttempts(instance: StartAttempts | null): void {
  activeStartAttempts = instance;
}

function classify(
  record: StartAttemptsRecord,
  options: {
    readonly now: number;
    readonly bootedAt: number;
    readonly hasCrashDumpSince?: (startedAt: number, now: number) => boolean;
  },
): Exclude<PreviousStartOutcome, "none"> {
  const attempt = record.attempt;
  if (!attempt) return "finished";
  if (attempt.state === "failed") return "failed";
  if (attempt.state === "quitting") return "quit";
  if (options.hasCrashDumpSince?.(attempt.startedAt, options.now)) return "crashed";
  if (attempt.osShutdown || options.bootedAt > attempt.startedAt) return "os_restart";
  return "stopped";
}

export class StartAttempts {
  readonly #path: string;
  readonly #previousOutcome: PreviousStartOutcome;
  #record: StartAttemptsRecord;

  private constructor(
    filePath: string,
    record: StartAttemptsRecord,
    previousOutcome: PreviousStartOutcome,
  ) {
    this.#path = filePath;
    this.#record = record;
    this.#previousOutcome = previousOutcome;
  }

  static begin(options: StartAttemptsOptions): StartAttempts {
    // oxlint-disable-next-line effecttsgo/global-date -- Synchronous crash-loop checkpoint runs outside Effect Clock when now is omitted.
    const now = options.now ?? Date.now();
    const bootedAt = options.bootedAt ?? 0;
    const filePath = NodePath.join(options.stateDir, START_ATTEMPTS_FILE);
    const read = Effect.runSync(
      Effect.try({
        try: () => decodeStartAttemptsJson(NodeFS.readFileSync(filePath, "utf8")),
        catch: (cause) => new StartAttemptsFailure({ cause }),
      }).pipe(Effect.orElseSucceed(() => Option.none<StartAttemptsRecord>())),
    );
    const previous = Option.getOrNull(read);
    const previousOutcome = previous
      ? classify(previous, {
          now,
          bootedAt,
          ...(options.hasCrashDumpSince ? { hasCrashDumpSince: options.hasCrashDumpSince } : {}),
        })
      : "none";
    const counts = previousOutcome === "failed" || previousOutcome === "crashed";
    const sameVersion = previous?.appVersion === options.appVersion;
    const previousFailure =
      previous?.attempt?.failure ?? (previousOutcome === "crashed" ? "crash" : null);
    const previousFailures = previous ? previous.consecutiveFailures + (counts ? 1 : 0) : 0;
    const attempts = new StartAttempts(
      filePath,
      {
        version: 1,
        appVersion: options.appVersion,
        consecutiveFailures: sameVersion ? previousFailures : 0,
        lastFailure:
          sameVersion && counts
            ? previousFailure
            : sameVersion
              ? (previous?.lastFailure ?? null)
              : null,
        lastGoodVersion: previous?.lastGoodVersion ?? null,
        loopVersion:
          previous && previousFailures >= START_FAILURE_LIMIT
            ? previous.appVersion
            : (previous?.loopVersion ?? null),
        damagedDatabase:
          sameVersion && previousOutcome !== "crashed" && previous?.damagedDatabase === true,
        attempt: { startedAt: now, state: "starting", failure: null, osShutdown: false },
      },
      sameVersion || !previous ? previousOutcome : "other_version",
    );
    attempts.#write();
    return attempts;
  }

  get loopDetected(): boolean {
    return this.#record.consecutiveFailures >= START_FAILURE_LIMIT;
  }

  get failureLimitReached(): boolean {
    return (
      this.#record.attempt?.state === "failed" &&
      this.#record.consecutiveFailures + 1 >= START_FAILURE_LIMIT
    );
  }

  summary(): StartAttemptsSummary {
    return {
      appVersion: this.#record.appVersion,
      consecutiveFailures: this.#record.consecutiveFailures,
      lastFailure: this.#record.lastFailure,
      lastGoodVersion: this.#record.lastGoodVersion,
      loopVersion: this.#record.loopVersion ?? null,
      damagedDatabase: this.#record.damagedDatabase ?? false,
      previousOutcome: this.#previousOutcome,
    };
  }

  failed(failure: Exclude<StartFailure, "crash">, damagedDatabase = false): void {
    const attempt = this.#record.attempt;
    if (attempt?.state !== "starting") return;
    this.#update({ attempt: { ...attempt, state: "failed", failure }, damagedDatabase });
  }

  quitting(): void {
    const attempt = this.#record.attempt;
    if (attempt?.state !== "starting") return;
    this.#update({ attempt: { ...attempt, state: "quitting" } });
  }

  osShutdown(): void {
    const attempt = this.#record.attempt;
    if (!attempt) return;
    this.#update({ attempt: { ...attempt, osShutdown: true } });
  }

  clearOsShutdown(): void {
    const attempt = this.#record.attempt;
    if (!attempt || !attempt.osShutdown) return;
    this.#update({ attempt: { ...attempt, osShutdown: false } });
  }

  finished(): void {
    if (!this.#record.attempt) return;
    const loopVersion = this.#record.loopVersion ?? null;
    const clearLoop =
      loopVersion !== null && compareSemverVersions(loopVersion, this.#record.appVersion) <= 0;
    this.#update({
      consecutiveFailures: 0,
      lastFailure: null,
      lastGoodVersion: this.#record.appVersion,
      loopVersion: clearLoop ? null : loopVersion,
      damagedDatabase: false,
      attempt: null,
    });
  }

  #update(change: Partial<StartAttemptsRecord>): void {
    this.#record = { ...this.#record, ...change };
    this.#write();
  }

  #write(): void {
    const content = `${JSON.stringify(this.#record)}\n`;
    const temporaryPath = `${this.#path}.tmp`;
    Effect.runSync(
      Effect.try({
        try: () => {
          NodeFS.mkdirSync(NodePath.dirname(this.#path), { recursive: true });
          NodeFS.writeFileSync(temporaryPath, content, { mode: 0o600 });
          NodeFS.renameSync(temporaryPath, this.#path);
        },
        catch: (cause) => new StartAttemptsFailure({ cause }),
      }).pipe(Effect.ignore),
    );
  }
}
