import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { OpenBotDatabase } from "@t3tools/openbot-vendor";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { makeBotArchivedThreads } from "./BotArchivedThreads.ts";
import { makeBotDashboard } from "./BotDashboard.ts";
import { makeBotMemoryReviews } from "./BotMemoryReviews.ts";
import { BotRegistry } from "./BotRegistry.ts";
import {
  classifyStartupFailureReason,
  HOSTED_RUNTIME_DIRECTORY,
  makeServerSafeMode,
  safeModeMarkerDirectory,
} from "./ServerSafeMode.ts";

class NewerDatabaseError extends Schema.TaggedError<NewerDatabaseError>()(
  "NewerDatabaseError",
  {},
) {
  override get message(): string {
    return "Database schema is newer than this version supports.";
  }
}

describe("ServerSafeMode & background safe-mode gating", () => {
  it.effect(
    "discovers hosted safe-mode marker directory on Linux when XDG_RUNTIME_DIR and update trigger match",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-safe-mode-hosted-" });
          const triggerPath = path.join(baseDir, "openbot-update-request.path");

          // Missing trigger file -> null
          const beforeTrigger = yield* safeModeMarkerDirectory({
            environment: { XDG_RUNTIME_DIR: HOSTED_RUNTIME_DIRECTORY },
            platform: "linux",
            triggerPath,
          });
          expect(beforeTrigger).toBeNull();

          yield* fs.writeFileString(triggerPath, "[Path]\n");

          // Non-Linux -> null
          const macResult = yield* safeModeMarkerDirectory({
            environment: { XDG_RUNTIME_DIR: HOSTED_RUNTIME_DIRECTORY },
            platform: "darwin",
            triggerPath,
          });
          expect(macResult).toBeNull();

          // Wrong XDG_RUNTIME_DIR -> null
          const wrongDir = yield* safeModeMarkerDirectory({
            environment: { XDG_RUNTIME_DIR: "/run/user/1000" },
            platform: "linux",
            triggerPath,
          });
          expect(wrongDir).toBeNull();

          // Matching Linux + XDG_RUNTIME_DIR + trigger -> /run/openbot
          const hostedDir = yield* safeModeMarkerDirectory({
            environment: { XDG_RUNTIME_DIR: HOSTED_RUNTIME_DIRECTORY },
            platform: "linux",
            triggerPath,
          });
          expect(hostedDir).toBe(HOSTED_RUNTIME_DIRECTORY);

          // makeServerSafeMode picks up hosted marker directory automatically when markerDirectory is omitted
          const safeMode = yield* makeServerSafeMode({
            stateDir: baseDir,
            environment: { XDG_RUNTIME_DIR: HOSTED_RUNTIME_DIRECTORY },
            platform: "linux",
            hostedUpdateTriggerPath: triggerPath,
          });
          expect(safeMode.status().markerPath).toBe(
            path.join(HOSTED_RUNTIME_DIRECTORY, "server-safe-mode"),
          );
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "classifies startup/migration failures and enters safe mode automatically via guardStartup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-safe-mode-auto-" });

          expect(classifyStartupFailureReason(new NewerDatabaseError())).toBe("newer_database");
          expect(
            classifyStartupFailureReason(new Error("wrap", { cause: new NewerDatabaseError() })),
          ).toBe("newer_database");
          expect(classifyStartupFailureReason(new Error("sqlite corrupt"))).toBe("start_failed");

          const safeMode = yield* makeServerSafeMode({
            stateDir: baseDir,
            environment: {},
            platform: "darwin",
            appVersion: "1.2.3",
          });
          expect(safeMode.isActive()).toBe(false);

          // Successful startup step passes through its value without entering safe mode.
          const okValue = yield* safeMode.guardStartup(Effect.succeed("ready"), {
            stage: "migrations",
          });
          expect(okValue).toBe("ready");
          expect(safeMode.isActive()).toBe(false);

          // Failing migration with NewerDatabaseError automatically enters safe mode with newer_database.
          const failedValue = yield* safeMode.guardStartup(Effect.fail(new NewerDatabaseError()), {
            stage: "migrations",
          });
          expect(failedValue).toBeUndefined();
          expect(safeMode.isActive()).toBe(true);
          expect(safeMode.status().reason?.reason).toBe("newer_database");
          expect(safeMode.status().reason?.appVersion).toBe("1.2.3");

          // Reloading from disk restores the persisted automatic safe mode marker.
          const reloaded = yield* makeServerSafeMode({
            stateDir: baseDir,
            environment: {},
            platform: "darwin",
          });
          yield* reloaded.load();
          expect(reloaded.isActive()).toBe(true);
          expect(reloaded.status().reason?.reason).toBe("newer_database");

          // enterAutomatically still activates in-memory safe mode even if marker path is unwritable.
          const blockingFile = `${baseDir}/not-a-dir`;
          yield* fs.writeFileString(blockingFile, "x");
          const unwritable = yield* makeServerSafeMode({
            stateDir: baseDir,
            markerDirectory: `${blockingFile}/nested`,
            environment: {},
            platform: "darwin",
          });
          const status = yield* unwritable.enterAutomatically({
            error: new Error("migration failed"),
          });
          expect(status.active).toBe(true);
          expect(status.reason?.reason).toBe("start_failed");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "skips archived-thread sweep, dashboard refresh, and memory reviews while safe mode is active",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-safe-mode-bg-" });
          const database = new OpenBotDatabase(baseDir);
          yield* database.initialize();
          yield* Effect.addFinalizer(() => Effect.sync(() => database.close()));

          // 1. BotArchivedThreads skips sweep & capacity enforcement when safeModeActive() is true.
          database.connection.exec(`
            CREATE TABLE IF NOT EXISTS t3_openbot_agent_tasks (
              id TEXT PRIMARY KEY,
              agent_id TEXT NOT NULL,
              thread_id TEXT NOT NULL,
              title TEXT NOT NULL,
              origin TEXT NOT NULL,
              state TEXT NOT NULL,
              outcome TEXT,
              active_turn_id TEXT,
              progress TEXT,
              queued_count INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              closed_at TEXT
            );
          `);
          const oldIso = "2020-01-01T00:00:00.000Z";
          database.connection
            .prepare(
              `INSERT INTO t3_openbot_agent_tasks
               (id, agent_id, thread_id, title, origin, state, created_at, updated_at)
               VALUES ('task-old', 'bot-1', 'thread-old', 'Old', 'user', 'idle', ?, ?)`,
            )
            .run(oldIso, oldIso);

          let safeMode = true;
          const archived = yield* makeBotArchivedThreads(database, {
            changed: () => {},
            disableBackgroundSweep: true,
            safeModeActive: () => safeMode,
          });
          const skipped = yield* archived.runSweep("2026-12-01T00:00:00.000Z");
          expect(skipped).toEqual([]);
          expect(archived.snapshot().lastSweepAt).toBeNull();

          safeMode = false;
          const swept = yield* archived.runSweep("2026-12-01T00:00:00.000Z");
          expect(swept).toEqual(["task-old"]);

          // 2. BotDashboard disables card refresh while safeModeActive() is true.
          safeMode = true;
          const bots = new BotRegistry(
            database.connection,
            () => DEFAULT_SERVER_SETTINGS,
            () => [],
          );
          const dashboard = yield* makeBotDashboard(
            path.join(baseDir, "dashboard.json"),
            bots,
            () => true,
            () => {},
            baseDir,
            { safeModeActive: () => safeMode },
          );
          expect(dashboard.canRefresh("code")).toBe(false);
          safeMode = false;
          dashboard.permissionsChanged();
          expect(dashboard.canRefresh("code")).toBe(true);

          // 3. BotMemoryReviews skips turnEnded, chatCleared, and browsing step recording while safe mode is active.
          safeMode = true;
          let generateCalls = 0;
          const stubChannels = {
            bots,
            database,
            reviewInterval: () => 3,
            agentMemoryChoice: () => "openbot",
            adminPolicies: { policies: () => ({ browsingMemoryEnabled: true }) },
            service: {
              hooks: {
                agents: () => [{ id: "bot-1", name: "Bot 1" }],
                spareGeneration: () => true,
                generate: () =>
                  Effect.sync(() => {
                    generateCalls += 1;
                    return "{}";
                  }),
              },
            },
            botMemories: {
              actions: {
                finishTurn: () => new Map(),
              },
            },
            skills: {
              enabled: () => false,
            },
          } as unknown as Parameters<typeof makeBotMemoryReviews>[0];
          const stubThreads = {
            botChatProject: () => Effect.succeed("proj-1"),
            reviewChat: () => Effect.succeed([]),
          } as unknown as Parameters<typeof makeBotMemoryReviews>[1];

          const reviews = yield* makeBotMemoryReviews(stubChannels, stubThreads, {
            safeModeActive: () => safeMode,
          });
          reviews.recordBrowsingStep("bot-1", {
            at: 1,
            kind: "page",
            host: "example.com",
            path: "/docs",
          });
          expect(reviews.recentBrowsingSteps("bot-1")).toHaveLength(0);
          yield* reviews.turnEnded({
            threadId: ThreadId.make("thread-review-1"),
            id: "run-1",
            status: "completed",
          });
          yield* reviews.chatCleared("bot-1", ThreadId.make("thread-review-1"));
          expect(generateCalls).toBe(0);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
