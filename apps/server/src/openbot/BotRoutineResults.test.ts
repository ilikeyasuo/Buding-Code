import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { OpenBotDatabase, type MessagingPostFailure } from "@t3tools/openbot-vendor";
import { WhatsAppPostNeedsConfirmation } from "@t3tools/openbot-vendor/whatsapp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  formatRoutineResultText,
  isRoutineResultNoUpdate,
  makeBotRoutineResults,
  type RoutineResultConnectionInfo,
} from "./BotRoutineResults.ts";

const seedRoutineAndRun = (
  database: OpenBotDatabase,
  input: {
    readonly routineId: string;
    readonly agentId: string;
    readonly routineName: string;
    readonly runIds?: readonly string[];
  },
) => {
  const db = database.connection;
  const now = "2026-12-17T10:00:00.000Z";
  db.prepare(
    `INSERT OR IGNORE INTO projection_agent_routines
       (routine_id, agent_id, name, instruction, active, timezone, created_at, updated_at, last_event_sequence)
     VALUES (?, ?, ?, ?, 1, 'UTC', ?, ?, 1)`,
  ).run(input.routineId, input.agentId, input.routineName, "Check status", now, now);

  for (const runId of input.runIds ?? []) {
    db.prepare(
      `INSERT OR IGNORE INTO projection_routine_runs
         (run_id, routine_id, agent_id, trigger_id, run_kind, scheduled_for, routine_name, instruction,
          delivery_id, status, error, created_at, updated_at, last_event_sequence)
       VALUES (?, ?, ?, NULL, 'manual', ?, ?, 'Check status', NULL, 'succeeded', NULL, ?, ?, 2)`,
    ).run(runId, input.routineId, input.agentId, now, input.routineName, now, now);
  }
};

describe("BotRoutineResults", () => {
  it.effect(
    "lists messaging destination options, binds destinations, and auto-forwards finished routine runs",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-routine-results-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          seedRoutineAndRun(database, {
            routineId: "routine-daily",
            agentId: "bot-ops",
            routineName: "Daily Digest",
            runIds: ["run-1", "run-quiet", "run-2"],
          });

          const connections: RoutineResultConnectionInfo[] = [
            {
              id: "conn-slack",
              platform: "slack",
              name: "Acme Slack",
              enabled: true,
            },
            {
              id: "conn-tg",
              platform: "telegram",
              name: "Ops Telegram",
              enabled: true,
              defaultChatId: "-10042",
            },
            {
              id: "conn-disabled",
              platform: "discord",
              name: "Disabled Discord",
              enabled: false,
            },
          ];

          const posted: Array<{ connectionId: string; placeId: string; markdown: string }> = [];
          const changedAgents: string[][] = [];
          let currentTime = Date.parse("2026-12-17T12:00:00.000Z");

          const results = yield* makeBotRoutineResults(database, {
            listConnections: () => connections,
            listPlaces: (connectionId) => {
              if (connectionId === "conn-slack") {
                return Effect.succeed([
                  { id: "C123", name: "#ops-alerts" },
                  { id: "C456", name: "#general" },
                ]);
              }
              return Effect.succeed([]);
            },
            post: (connectionId, placeId, markdown) =>
              Effect.sync(() => {
                posted.push({ connectionId, placeId, markdown });
                return { posted: true as const };
              }),
            changed: (agentIds) => {
              changedAgents.push([...agentIds]);
            },
            now: () => currentTime,
          });

          try {
            const optionList = yield* results.action({ _tag: "options" });
            expect(optionList._tag).toBe("options");
            if (optionList._tag === "options") {
              expect(optionList.connections).toHaveLength(2);
              expect(optionList.connections[0]).toEqual({
                connectionId: "conn-slack",
                platform: "slack",
                connectionName: "Acme Slack",
                places: [
                  { id: "C123", name: "#ops-alerts" },
                  { id: "C456", name: "#general" },
                ],
                placesFailed: false,
              });
              expect(optionList.connections[1]?.places).toEqual([{ id: "-10042", name: "-10042" }]);
            }

            // Initially no destination bound.
            const initialDest = yield* results.destination({
              agentId: "bot-ops",
              routineId: "routine-daily",
            });
            expect(initialDest).toBeNull();

            // Disabled connection is refused.
            const disabledAttempt = yield* results
              .setDestination({
                agentId: "bot-ops",
                routineId: "routine-daily",
                destination: {
                  connectionId: "conn-disabled",
                  placeId: "chan-1",
                  placeName: "#alerts",
                },
              })
              .pipe(Effect.flip);
            expect(disabledAttempt.reason).toBe("refused");

            // Bind routine to Slack #ops-alerts.
            const bound = yield* results.action({
              _tag: "setDestination",
              agentId: "bot-ops",
              routineId: "routine-daily",
              destination: {
                connectionId: "conn-slack",
                placeId: "C123",
                placeName: "#ops-alerts",
              },
            });
            expect(bound._tag).toBe("destination");
            if (bound._tag === "destination") {
              expect(bound.destination).toEqual({
                connectionId: "conn-slack",
                platform: "slack",
                connectionName: "Acme Slack",
                placeId: "C123",
                placeName: "#ops-alerts",
              });
            }

            // Auto-forward a normal finished run.
            currentTime += 5_000;
            const forwarded = yield* results.onRoutineFinished({
              runId: "run-1",
              routineId: "routine-daily",
              agentId: "bot-ops",
              routineName: "Daily Digest",
              answer: "All 12 services healthy.",
            });
            expect(forwarded).not.toBeNull();
            expect(forwarded?.status).toBe("sent");
            expect(forwarded?.attempts).toBe(1);
            expect(forwarded?.sentAt).not.toBeNull();
            expect(posted).toEqual([
              {
                connectionId: "conn-slack",
                placeId: "C123",
                markdown: formatRoutineResultText("Daily Digest", "All 12 services healthy."),
              },
            ]);

            // Quiet run ([[no-update]]) does not post and does not appear in deliveries list.
            expect(isRoutineResultNoUpdate("[[no-update]]")).toBe(true);
            expect(isRoutineResultNoUpdate("[silent]")).toBe(true);
            const quietOutcome = yield* results.onRoutineFinished({
              runId: "run-quiet",
              routineId: "routine-daily",
              agentId: "bot-ops",
              routineName: "Daily Digest",
              answer: "[[no-update]]",
            });
            expect(quietOutcome).toBeNull();
            expect(posted).toHaveLength(1);

            const history = yield* results.action({
              _tag: "deliveries",
              agentId: "bot-ops",
              routineId: "routine-daily",
            });
            expect(history._tag).toBe("deliveries");
            if (history._tag === "deliveries") {
              expect(history.deliveries).toHaveLength(1);
              expect(history.deliveries[0]?.runId).toBe("run-1");
            }

            // Clearing destination removes it cleanly.
            const cleared = yield* results.setDestination({
              agentId: "bot-ops",
              routineId: "routine-daily",
              destination: null,
            });
            expect(cleared).toBeNull();

            // Subsequent run with no destination is ignored.
            const unforwarded = yield* results.onRoutineFinished({
              runId: "run-2",
              routineId: "routine-daily",
              agentId: "bot-ops",
              routineName: "Daily Digest",
              answer: "Should not post.",
            });
            expect(unforwarded).toBeNull();
            expect(posted).toHaveLength(1);
            expect(changedAgents.length).toBeGreaterThan(0);
          } finally {
            yield* results.close();
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "handles send failures, manual resend, restart recovery, and routine ownership checks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-routine-results-retry-",
          });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          seedRoutineAndRun(database, {
            routineId: "routine-alerts",
            agentId: "bot-ops",
            routineName: "Error Watch",
            runIds: ["run-fail", "run-not-running", "run-restart"],
          });

          let nextOutcome: { readonly posted: true } | { readonly failure: MessagingPostFailure } =
            { failure: "refused" };
          const postCount = { count: 0 };
          const fixedEpochMs = Date.parse("2026-12-17T12:00:00.000Z");

          const results = yield* makeBotRoutineResults(database, {
            listConnections: () => [
              { id: "conn-1", platform: "telegram", name: "Ops Bot", enabled: true },
            ],
            listPlaces: () =>
              Effect.fail(
                new OpenBotChannelError({ reason: "failed", message: "network offline" }),
              ),
            post: () =>
              Effect.sync(() => {
                postCount.count += 1;
                return nextOutcome;
              }),
            now: () => fixedEpochMs,
          });

          try {
            // placesFailed is surfaced when listPlaces fails.
            const opts = yield* results.options();
            expect(opts[0]?.placesFailed).toBe(true);
            expect(opts[0]?.places).toEqual([]);

            // Wrong owner is rejected.
            const wrongOwner = yield* results
              .destination({ agentId: "bot-other", routineId: "routine-alerts" })
              .pipe(Effect.flip);
            expect(wrongOwner.reason).toBe("not-found");

            yield* results.setDestination({
              agentId: "bot-ops",
              routineId: "routine-alerts",
              destination: { connectionId: "conn-1", placeId: "chat-1", placeName: "Alerts" },
            });

            // Refused failure marks delivery failed with reason 'refused'.
            const failedDelivery = yield* results.onRoutineFinished({
              runId: "run-fail",
              routineId: "routine-alerts",
              agentId: "bot-ops",
              routineName: "Error Watch",
              answer: "Spike in 5xx errors.",
            });
            expect(failedDelivery?.status).toBe("failed");
            expect(failedDelivery?.reason).toBe("refused");

            // Resending once connection succeeds marks delivery sent.
            nextOutcome = { posted: true };
            const resent = yield* results.action({
              _tag: "resend",
              agentId: "bot-ops",
              runId: "run-fail",
            });
            expect(resent).toEqual({ _tag: "resent", runId: "run-fail", accepted: true });

            const afterResend = yield* results.deliveries({
              agentId: "bot-ops",
              routineId: "routine-alerts",
            });
            expect(afterResend[0]?.status).toBe("sent");
            expect(afterResend[0]?.reason).toBeNull();
            expect(postCount.count).toBe(2);

            // Simulate a row stuck in 'sending' across a server restart -> recover() marks uncertain/restart.
            const nowIso = "2026-12-17T12:00:00.000Z";
            database.connection
              .prepare(
                `INSERT INTO routine_result_deliveries
                   (run_id, routine_id, agent_id, connection_id, platform, connection_name, place_id, place_name,
                    text, status, attempts, created_at, updated_at)
                 VALUES ('run-restart', 'routine-alerts', 'bot-ops', 'conn-1', 'telegram', 'Ops Bot', 'chat-1', 'Alerts',
                         '**Error Watch**\n\nInterrupted', 'sending', 1, ?, ?)`,
              )
              .run(nowIso, nowIso);

            yield* results.recover();

            const afterRecover = yield* results.deliveries({
              agentId: "bot-ops",
              routineId: "routine-alerts",
            });
            const recoveredRow = afterRecover.find((item) => item.runId === "run-restart");
            expect(recoveredRow?.status).toBe("uncertain");
            expect(recoveredRow?.reason).toBe("restart");

            // not-running failure schedules a pending retry instead of failing immediately.
            nextOutcome = { failure: "not-running" };
            const retrying = yield* results.onRoutineFinished({
              runId: "run-not-running",
              routineId: "routine-alerts",
              agentId: "bot-ops",
              routineName: "Error Watch",
              answer: "Transient offline.",
            });
            expect(retrying?.status).toBe("pending");
            expect(retrying?.attempts).toBe(1);
          } finally {
            yield* results.close();
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "persists routine answer summaries across restarts and suppresses quiet runs even with accompanying text",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-routine-results-persist-",
          });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(stateDir)),
            (opened) => Effect.sync(() => opened.close()),
          );
          yield* database.initialize();

          seedRoutineAndRun(database, {
            routineId: "routine-persist",
            agentId: "bot-ops",
            routineName: "Health Digest",
            runIds: ["run-persisted", "run-quiet-text"],
          });
          database.connection
            .prepare("UPDATE projection_routine_runs SET delivery_id = ? WHERE run_id = ?")
            .run("del-persisted", "run-persisted");
          database.connection
            .prepare("UPDATE projection_routine_runs SET delivery_id = ? WHERE run_id = ?")
            .run("del-quiet-text", "run-quiet-text");
          const turnIdByDelivery = new Map([
            ["del-persisted", "turn-persisted"],
            ["del-quiet-text", "turn-quiet-text"],
          ]);

          const posted: Array<{ connectionId: string; placeId: string; markdown: string }> = [];

          // Instance 1 binds destination (earlier than the 10:00Z runs) and persists finished answers before restart.
          const first = yield* makeBotRoutineResults(database, {
            listConnections: () => [
              { id: "conn-slack", platform: "slack", name: "Ops Slack", enabled: true },
            ],
            listPlaces: () =>
              Effect.succeed([
                {
                  id: "C-OPS",
                  name: "#ops",
                  kind: "channel",
                  connectionId: "conn-slack",
                  platform: "slack",
                },
              ]),
            post: (connectionId, placeId, markdown) =>
              Effect.sync(() => {
                posted.push({ connectionId, placeId, markdown });
                return { posted: true as const };
              }),
            now: () => Date.parse("2026-12-17T09:00:00.000Z"),
          });
          try {
            yield* first.setDestination({
              agentId: "bot-ops",
              routineId: "routine-persist",
              destination: { connectionId: "conn-slack", placeId: "C-OPS", placeName: "#ops" },
            });
            yield* first.recordAnswer({
              runId: "run-persisted",
              routineId: "routine-persist",
              agentId: "bot-ops",
              routineName: "Health Digest",
              turnId: "turn-persisted",
              answer: "CPU and memory nominal after deploy.",
              quiet: false,
              status: "completed",
            });
            yield* first.recordAnswer({
              runId: "run-quiet-text",
              routineId: "routine-persist",
              agentId: "bot-ops",
              routineName: "Health Digest",
              turnId: "turn-quiet-text",
              answer: "Internal reasoning that must never leak.",
              quiet: true,
              status: "completed",
            });
          } finally {
            yield* first.close();
          }

          // Instance 2 simulates a server restart with empty in-memory turnAnswer cache.
          const restarted = yield* makeBotRoutineResults(database, {
            listConnections: () => [
              { id: "conn-slack", platform: "slack", name: "Ops Slack", enabled: true },
            ],
            listPlaces: () =>
              Effect.succeed([
                {
                  id: "C-OPS",
                  name: "#ops",
                  kind: "channel",
                  connectionId: "conn-slack",
                  platform: "slack",
                },
              ]),
            post: (connectionId, placeId, markdown) =>
              Effect.sync(() => {
                posted.push({ connectionId, placeId, markdown });
                return { posted: true as const };
              }),
            turnAnswer: () => null,
            runTurns: (deliveryId) => {
              const turnId = turnIdByDelivery.get(deliveryId);
              return turnId ? { turnIds: [turnId], waiting: false } : null;
            },
            now: () => Date.parse("2026-12-17T10:05:00.000Z"),
          });
          try {
            yield* restarted.sweep();

            expect(posted).toEqual([
              {
                connectionId: "conn-slack",
                placeId: "C-OPS",
                markdown: formatRoutineResultText(
                  "Health Digest",
                  "CPU and memory nominal after deploy.",
                ),
              },
            ]);
            const deliveries = yield* restarted.deliveries({
              agentId: "bot-ops",
              routineId: "routine-persist",
            });
            expect(deliveries.map((d) => d.runId)).toEqual(["run-persisted"]);
            expect(deliveries[0]?.status).toBe("sent");
          } finally {
            yield* restarted.close();
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "defers premature delivery rows when flow links or teammate turns are active and provides WhatsAppPostNeedsConfirmation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-routine-results-flow-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(dir)),
            (db) => Effect.sync(() => db.close()),
          );
          yield* database.initialize();

          seedRoutineAndRun(database, {
            routineId: "routine-flow",
            agentId: "bot-ops",
            routineName: "Flow Digest",
            runIds: ["run-flow-1"],
          });
          database.connection
            .prepare(
              `UPDATE projection_routine_runs
                  SET delivery_id = 'del-flow-1', updated_at = '2026-12-17T10:02:00.000Z'
                WHERE run_id = 'run-flow-1'`,
            )
            .run();
          database.connection
            .prepare(
              `INSERT INTO routine_flow_links (link_id, routine_id, from_agent_id, to_agent_id, instruction, created_at)
               VALUES ('link-1', 'routine-flow', 'bot-ops', 'bot-review', 'Review draft', '2026-12-17T10:00:00.000Z')`,
            )
            .run();

          let waiting = true;
          let seenConfirmFlag: boolean | null = null;
          const posted: Array<string> = [];
          const results = yield* makeBotRoutineResults(database, {
            listConnections: () => [
              { id: "conn-wa", platform: "whatsapp", name: "Ops WA", enabled: true },
            ],
            post: (_conn, _place, markdown) =>
              Effect.gen(function* () {
                seenConfirmFlag = yield* WhatsAppPostNeedsConfirmation;
                posted.push(markdown);
                return { posted: true as const };
              }),
            runTurns: (deliveryId) =>
              deliveryId === "del-flow-1"
                ? { turnIds: ["turn-root", "turn-step-2"], waiting }
                : null,
            now: () => Date.parse("2026-12-17T10:01:00.000Z"),
          });

          try {
            yield* results.setDestination({
              agentId: "bot-ops",
              routineId: "routine-flow",
              destination: {
                connectionId: "conn-wa",
                placeId: "123@g.us",
                placeName: "Ops Group",
              },
            });

            // Root routine turn finishes while flow is active -> MUST NOT create delivery row yet.
            const premature = yield* results.onRoutineFinished({
              runId: "run-flow-1",
              routineId: "routine-flow",
              agentId: "bot-ops",
              routineName: "Flow Digest",
              deliveryId: "del-flow-1",
              turnId: "turn-root",
              answer: "Initial draft before flow review.",
              status: "completed",
            });
            expect(premature).toBeNull();
            expect(
              yield* results.deliveries({ agentId: "bot-ops", routineId: "routine-flow" }),
            ).toEqual([]);
            expect(posted).toEqual([]);

            // While waiting=true, sweep still defers delivery.
            yield* results.sweep();
            expect(posted).toEqual([]);

            // Once waiting=false, sweep delivers and sets WhatsAppPostNeedsConfirmation = true.
            waiting = false;
            yield* results.sweep();
            expect(seenConfirmFlag).toBe(true);
            expect(posted).toEqual([
              formatRoutineResultText("Flow Digest", "Initial draft before flow review."),
            ]);
          } finally {
            yield* results.close();
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "prefers newest turnAnswer (teammate follow-up) over persisted earlier start turn in recordPendingAnswers",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-routine-results-teammate-" });
          const database = yield* Effect.acquireRelease(
            Effect.sync(() => new OpenBotDatabase(dir)),
            (db) => Effect.sync(() => db.close()),
          );
          yield* database.initialize();

          seedRoutineAndRun(database, {
            routineId: "routine-team",
            agentId: "bot-ops",
            routineName: "Team Digest",
            runIds: ["run-team-quiet", "run-team-prelim"],
          });
          database.connection
            .prepare(
              `UPDATE projection_routine_runs
                  SET delivery_id = 'del-team-quiet', updated_at = '2026-12-17T10:02:00.000Z'
                WHERE run_id = 'run-team-quiet'`,
            )
            .run();
          database.connection
            .prepare(
              `UPDATE projection_routine_runs
                  SET delivery_id = 'del-team-prelim', updated_at = '2026-12-17T10:02:30.000Z'
                WHERE run_id = 'run-team-prelim'`,
            )
            .run();

          let waiting = true;
          const posted: Array<string> = [];
          const results = yield* makeBotRoutineResults(database, {
            listConnections: () => [
              { id: "conn-slack", platform: "slack", name: "Acme", enabled: true },
            ],
            post: (_conn, _place, markdown) =>
              Effect.sync(() => {
                posted.push(markdown);
                return { posted: true as const };
              }),
            runTurns: (deliveryId) => {
              if (deliveryId === "del-team-quiet") {
                return { turnIds: ["turn-teammate-1", "turn-start-quiet"], waiting };
              }
              if (deliveryId === "del-team-prelim") {
                return { turnIds: ["turn-teammate-2", "turn-start-prelim"], waiting };
              }
              return null;
            },
            turnAnswer: (_agentId, turnId) => {
              if (turnId === "turn-teammate-1") return "Final synthesis after quiet start.";
              if (turnId === "turn-teammate-2") return "Final synthesis after prelim start.";
              return null;
            },
            now: () => Date.parse("2026-12-17T10:01:00.000Z"),
          });

          try {
            yield* results.setDestination({
              agentId: "bot-ops",
              routineId: "routine-team",
              destination: {
                connectionId: "conn-slack",
                placeId: "C-TEAM",
                placeName: "#team",
              },
            });

            // Persist the earlier start turns (one quiet, one preliminary) while waiting=true.
            yield* results.onRoutineFinished({
              runId: "run-team-quiet",
              routineId: "routine-team",
              agentId: "bot-ops",
              routineName: "Team Digest",
              deliveryId: "del-team-quiet",
              turnId: "turn-start-quiet",
              answer: "[[no-update]]",
              status: "completed",
            });
            yield* results.onRoutineFinished({
              runId: "run-team-prelim",
              routineId: "routine-team",
              agentId: "bot-ops",
              routineName: "Team Digest",
              deliveryId: "del-team-prelim",
              turnId: "turn-start-prelim",
              answer: "Asking teammate...",
              status: "completed",
            });
            expect(posted).toEqual([]);

            // Once teammate turns complete, newest turnId from options.turnAnswer wins over persisted startTurnId.
            waiting = false;
            yield* results.sweep();
            expect(posted).toEqual([
              formatRoutineResultText("Team Digest", "Final synthesis after prelim start."),
              formatRoutineResultText("Team Digest", "Final synthesis after quiet start."),
            ]);
          } finally {
            yield* results.close();
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
