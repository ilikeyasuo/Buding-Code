// oxlint-disable effecttsgo/node-builtin-import -- The OpenBot SQLite supervisor owns a separate stdio process.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";
import {
  AgentDatabaseSupervisor,
  type AgentDatabaseHostMessage,
  type AgentDatabaseHostProcess,
  AgentTables,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

const decodeMessage = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("ready") }),
      Schema.Struct({
        id: Schema.Int,
        ok: Schema.Literal(true),
        result: Schema.Struct({
          columns: Schema.mutable(Schema.Array(Schema.String)),
          rows: Schema.mutable(
            Schema.Array(
              Schema.mutable(
                Schema.Array(
                  Schema.Union([
                    Schema.Null,
                    Schema.String,
                    Schema.Number,
                    Schema.Struct({ blobBytes: Schema.Int }),
                  ]),
                ),
              ),
            ),
          ),
          truncated: Schema.Boolean,
          changes: Schema.Number,
          lastInsertRowid: Schema.NullOr(Schema.Number),
        }),
      }),
      Schema.Struct({
        id: Schema.Int,
        ok: Schema.Literal(false),
        failure: Schema.Struct({
          kind: Schema.Literals([
            "sqlite",
            "not-authorized",
            "size-limit",
            "busy",
            "missing",
            "newer-schema",
            "internal",
          ]),
          message: Schema.String,
          sqliteCode: Schema.optional(Schema.Number),
        }),
      }),
    ]),
  ),
);

export const makeBotTables = Effect.fn("OpenBot.tables")(function* (sharedRoot: string) {
  const executable = yield* HostProcess.ExecutablePath;
  const standalone = yield* HostProcess.IsExecutable;
  const environment = yield* HostProcess.Environment;
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../bin.ts" : "./bin.mjs", import.meta.url),
  );
  const spawnHost = (): AgentDatabaseHostProcess => {
    const child = NodeChildProcess.spawn(
      executable,
      [...(standalone ? [] : [entry]), "__openbot-database"],
      {
        windowsHide: true,
        stdio: "pipe",
        env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    let output = "";
    const record = (chunk: string) => {
      output = (output + chunk).slice(-1900);
    };
    child.stderr.setEncoding("utf8").on("data", record);
    child.once("error", (error) => record(error.message));
    child.stdin.on("error", (error) => record(error.message));
    return {
      send: (request) => {
        child.stdin.write(JSON.stringify(request) + "\n");
      },
      onMessage(listener) {
        NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
          const decoded: Option.Option<AgentDatabaseHostMessage> = decodeMessage(line);
          if (Option.isSome(decoded)) listener(decoded.value);
          else child.kill();
        });
      },
      onExit(listener) {
        child.once("close", listener);
      },
      recentOutput: () => output.trim(),
      kill() {
        child.kill();
      },
    };
  };
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const tables = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new AgentTables({
          sharedRoot,
          supervisor: new AgentDatabaseSupervisor({
            spawnHost,
            onHostStartFailed: (failure) => {
              runSync(
                Effect.logWarning("OpenBot SQLite database host failed to start.", {
                  reason: failure.reason,
                  output: failure.output,
                  consecutiveFailures: failure.consecutiveFailures,
                  retryAfterMs: failure.retryAfterMs,
                }),
              );
            },
          }),
        }),
    ),
    (tables) => Effect.sync(() => tables.dispose()),
  );
  yield* tables.prewarm();
  return tables;
});
