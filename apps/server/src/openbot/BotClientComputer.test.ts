import { describe, expect, it } from "@effect/vitest";
import { decodeClientComputerCommand } from "@t3tools/contracts/openbotClientComputer";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  clampRunTimeoutMs,
  hiddenFromApproval,
  makeBotClientComputer,
  resolveClientComputerDevice,
  userComputerTurnNote,
} from "./BotClientComputer.ts";

describe("OpenBot Client Computer", () => {
  it.effect(
    "registers client devices, lists snapshots, dispatches actions, and disconnects sessions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let changeCount = 0;
          const clientComp = yield* makeBotClientComputer(() => {
            changeCount += 1;
          });

          const initial = clientComp.snapshot();
          expect(initial.devices).toHaveLength(0);
          expect(initial.sessions).toHaveLength(0);
          expect(initial.remoteComputerUseAvailable).toBe(false);
          expect(initial.remoteComputerUseActive).toBe(false);

          // Register two devices across two members
          yield* clientComp.setPresence("local", "sess-mac-1", {
            sharing: true,
            computer: {
              id: "comp-mac-1",
              name: "MacBook Pro",
              platform: "darwin",
              home: "/Users/alice",
              shell: "/bin/zsh",
              access: "ask",
              computerUse: true,
            },
          });
          yield* clientComp.setPresence("member-2", "sess-linux-1", {
            sharing: true,
            computer: {
              id: "comp-linux-1",
              name: "Workstation",
              platform: "linux",
              home: "/home/bob",
              shell: "/bin/bash",
              access: "full",
            },
          });

          // Snapshot lists both connected devices
          const allListed = yield* clientComp.action({ _tag: "list" });
          expect(allListed._tag).toBe("snapshot");
          if (allListed._tag === "snapshot") {
            expect(allListed.snapshot.devices).toHaveLength(2);
            const mac = allListed.snapshot.devices.find((d) => d.id === "comp-mac-1");
            expect(mac?.name).toBe("MacBook Pro");
            expect(mac?.platform).toBe("darwin");
            expect(mac?.computerUse).toBe(true);
            expect(mac?.status).toBe("connected");
            expect(mac?.sessionId).toBe("sess-mac-1");
          }

          // Filter by memberId
          const localOnly = yield* clientComp.action({ _tag: "list", memberId: "local" });
          expect(localOnly._tag).toBe("snapshot");
          if (localOnly._tag === "snapshot") {
            expect(localOnly.snapshot.devices).toHaveLength(1);
            expect(localOnly.snapshot.devices[0]?.id).toBe("comp-mac-1");
          }

          // Exposed ClientComputer interface sees the member's devices
          expect(clientComp.clientComputer.computers("local")).toHaveLength(1);
          expect(clientComp.clientComputer.computers("local")[0]?.name).toBe("MacBook Pro");

          // Reconnecting state transitions cleanly
          clientComp.connectionLost("sess-mac-1");
          expect(
            clientComp.snapshot().devices.find((d) => d.sessionId === "sess-mac-1")?.status,
          ).toBe("reconnecting");
          yield* clientComp.connectionBack("local", "sess-mac-1");
          expect(
            clientComp.snapshot().devices.find((d) => d.sessionId === "sess-mac-1")?.status,
          ).toBe("connected");

          // Subscribe a simulated client handler and execute a rename + read_file action
          const unsubscribe = clientComp.subscribe((memberId, sessionId, event) => {
            if ("cancel" in event) return true;
            if (event.command.kind === "rename") {
              clientComp.resolveAnswer(memberId, sessionId, {
                id: event.id,
                ok: true,
                result: { text: `Renamed to ${event.command.name}`, image: null },
              });
              return true;
            }
            if (event.command.kind === "read_file") {
              clientComp.resolveAnswer(memberId, sessionId, {
                id: event.id,
                ok: true,
                result: { text: `Contents of ${event.command.path}`, image: null },
              });
              return true;
            }
            return false;
          });

          const renamed = yield* clientComp.action({
            _tag: "requestAction",
            memberId: "local",
            computerId: "comp-mac-1",
            agentId: "bot-alpha",
            agentName: "Alpha",
            command: { kind: "rename", name: "Studio Mac" },
          });
          expect(renamed._tag).toBe("actionResult");
          if (renamed._tag === "actionResult") {
            expect(renamed.result.text).toBe("Renamed to Studio Mac");
            expect(renamed.snapshot.devices.find((d) => d.id === "comp-mac-1")?.name).toBe(
              "Studio Mac",
            );
          }

          const readRes = yield* clientComp.action({
            _tag: "requestAction",
            memberId: "local",
            computerId: "comp-mac-1",
            agentId: "bot-alpha",
            agentName: "Alpha",
            command: { kind: "read_file", path: "/Users/alice/notes.md" },
          });
          expect(readRes._tag).toBe("actionResult");
          if (readRes._tag === "actionResult") {
            expect(readRes.result.text).toBe("Contents of /Users/alice/notes.md");
          }
          unsubscribe();

          // Disconnect by sessionId removes device from hub and snapshot
          const disconnected = yield* clientComp.action({
            _tag: "disconnectDevice",
            sessionId: "sess-mac-1",
          });
          expect(disconnected._tag).toBe("snapshot");
          if (disconnected._tag === "snapshot") {
            expect(disconnected.snapshot.devices).toHaveLength(1);
            expect(disconnected.snapshot.devices[0]?.id).toBe("comp-linux-1");
          }
          expect(clientComp.hub.shares("sess-mac-1")).toBe(false);
          expect(clientComp.clientComputer.computers("local")).toHaveLength(0);

          // Requesting an action on the disconnected device fails cleanly
          const afterDisconnect = yield* clientComp
            .action({
              _tag: "requestAction",
              memberId: "local",
              computerId: "comp-mac-1",
              agentId: "bot-alpha",
              agentName: "Alpha",
              command: { kind: "screenshot" },
            })
            .pipe(Effect.exit);
          expect(afterDisconnect._tag).toBe("Failure");

          // Disconnect remaining device by computerId
          const disconnectedSecond = yield* clientComp.action({
            _tag: "disconnectDevice",
            computerId: "comp-linux-1",
          });
          expect(disconnectedSecond._tag).toBe("snapshot");
          if (disconnectedSecond._tag === "snapshot") {
            expect(disconnectedSecond.snapshot.devices).toHaveLength(0);
          }

          // stopSession returns stopped: false cleanly when no active remote session exists
          const stoppedNone = yield* clientComp.action({
            _tag: "stopSession",
            serverId: "srv-1",
            agentId: "bot-alpha",
          });
          expect(stoppedNone._tag).toBe("stopped");
          if (stoppedNone._tag === "stopped") {
            expect(stoppedNone.stopped).toBe(false);
          }

          expect(changeCount).toBeGreaterThan(0);
        }),
      ),
  );

  it.effect(
    "bridges companion registerPresence -> pollPendingCommands -> submitCommandResult -> unregisterPresence end-to-end",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const clientComp = yield* makeBotClientComputer(() => {}, {
            commandTimeoutMs: 5_000,
          });

          expect(clientComp.snapshot().remoteComputerUseAvailable).toBe(false);

          // 1. Companion registers presence with displays & computerUseEnabled
          const registered = yield* clientComp.action({
            _tag: "registerPresence",
            clientId: "companion-mac-1",
            deviceName: "Alice's Mac Studio",
            platform: "darwin",
            displays: [{ id: "main", width: 2560, height: 1440, scaleFactor: 2, primary: true }],
            computerUseEnabled: true,
            capabilities: ["screenshot", "computer_use", "run"],
          });
          expect(registered._tag).toBe("snapshot");
          if (registered._tag === "snapshot") {
            expect(registered.snapshot.remoteComputerUseAvailable).toBe(true);
            expect(registered.snapshot.devices).toHaveLength(1);
            const device = registered.snapshot.devices[0]!;
            expect(device.id).toBe("companion-mac-1");
            expect(device.name).toBe("Alice's Mac Studio");
            expect(device.computerUse).toBe(true);
            expect(device.displays).toEqual([
              { id: "main", width: 2560, height: 1440, scaleFactor: 2, primary: true },
            ]);
            expect(device.capabilities).toEqual(["screenshot", "computer_use", "run"]);
          }

          // 2. Dispatch a requestAction in a fiber while companion polls and submits result
          const actionFiber = yield* Effect.forkChild(
            clientComp.action({
              _tag: "requestAction",
              computerId: "companion-mac-1",
              agentId: "bot-alpha",
              agentName: "Alpha",
              command: {
                kind: "computer_use",
                tool: "get_window_state",
                arguments: { max_image_dimension: 1024 },
              },
            }),
          );
          yield* Effect.yieldNow;

          const polled = yield* clientComp.action({
            _tag: "pollPendingCommands",
            clientId: "companion-mac-1",
          });
          expect(polled._tag).toBe("pendingCommands");
          if (polled._tag !== "pendingCommands") return;
          expect(polled.commands).toHaveLength(1);
          const pending = polled.commands[0]!;
          expect(pending.clientId).toBe("companion-mac-1");
          expect(pending.agentId).toBe("bot-alpha");
          expect(pending.command).toEqual({
            kind: "computer_use",
            tool: "get_window_state",
            arguments: { max_image_dimension: 1024 },
          });

          // Subsequent poll does not re-deliver already drained command
          const secondPoll = yield* clientComp.action({
            _tag: "pollPendingCommands",
            clientId: "companion-mac-1",
          });
          expect(secondPoll._tag).toBe("pendingCommands");
          if (secondPoll._tag === "pendingCommands") {
            expect(secondPoll.commands).toHaveLength(0);
          }

          // Submit result from companion
          const submitted = yield* clientComp.action({
            _tag: "submitCommandResult",
            requestId: pending.requestId,
            clientId: "companion-mac-1",
            result: { text: "Window focused: Safari", image: "aW1hZ2U=" },
          });
          expect(submitted._tag).toBe("commandResultAccepted");
          if (submitted._tag === "commandResultAccepted") {
            expect(submitted.accepted).toBe(true);
          }

          const actionRes = yield* Fiber.join(actionFiber);
          expect(actionRes._tag).toBe("actionResult");
          if (actionRes._tag === "actionResult") {
            expect(actionRes.result).toEqual({ text: "Window focused: Safari", image: "aW1hZ2U=" });
          }

          // 3. Hub-backed remoteCall dispatches through the companion bridge too
          const remoteFiber = yield* Effect.forkChild(
            clientComp.remoteCall(
              {
                serverId: "srv-remote",
                serverName: "Office",
                agentId: "bot-alpha",
                agentName: "Alpha",
                agentColor: "#3b82f6",
              },
              "click",
              { x: 100, y: 200 },
              "companion-mac-1",
            ),
          );
          yield* Effect.yieldNow;

          expect(clientComp.snapshot().remoteComputerUseActive).toBe(true);
          const remotePolled = yield* clientComp.action({
            _tag: "pollPendingCommands",
            clientId: "companion-mac-1",
          });
          expect(remotePolled._tag).toBe("pendingCommands");
          if (remotePolled._tag !== "pendingCommands") return;
          expect(remotePolled.commands).toHaveLength(1);
          const remoteCmd = remotePolled.commands[0]!;
          expect(remoteCmd.command).toEqual({
            kind: "computer_use",
            tool: "click",
            arguments: { x: 100, y: 200 },
          });

          yield* clientComp.action({
            _tag: "submitCommandResult",
            requestId: remoteCmd.requestId,
            result: { text: "Clicked (100, 200)", image: null },
          });
          expect(yield* Fiber.join(remoteFiber)).toEqual({
            text: "Clicked (100, 200)",
            image: null,
          });

          // 4. Error result from companion surfaces as failure cleanly
          const errFiber = yield* Effect.forkChild(
            clientComp
              .action({
                _tag: "requestAction",
                computerId: "companion-mac-1",
                agentId: "bot-alpha",
                agentName: "Alpha",
                command: { kind: "screenshot" },
              })
              .pipe(Effect.exit),
          );
          yield* Effect.yieldNow;
          const errPolled = yield* clientComp.action({
            _tag: "pollPendingCommands",
            clientId: "companion-mac-1",
          });
          if (errPolled._tag === "pendingCommands" && errPolled.commands[0]) {
            yield* clientComp.action({
              _tag: "submitCommandResult",
              requestId: errPolled.commands[0].requestId,
              error: "Screen recording permission denied",
              errorCode: "denied",
            });
          }
          const errExit = yield* Fiber.join(errFiber);
          expect(errExit._tag).toBe("Failure");

          // 5. Unregister presence clears device and flips remoteComputerUseAvailable back to false
          const unregistered = yield* clientComp.action({
            _tag: "unregisterPresence",
            clientId: "companion-mac-1",
          });
          expect(unregistered._tag).toBe("snapshot");
          if (unregistered._tag === "snapshot") {
            expect(unregistered.snapshot.devices).toHaveLength(0);
            expect(unregistered.snapshot.remoteComputerUseAvailable).toBe(false);
          }

          // Unknown requestId is rejected cleanly
          const unknownSubmit = yield* clientComp.action({
            _tag: "submitCommandResult",
            requestId: "nonexistent-request",
            result: { text: "ok", image: null },
          });
          expect(unknownSubmit._tag).toBe("commandResultAccepted");
          if (unknownSubmit._tag === "commandResultAccepted") {
            expect(unknownSubmit.accepted).toBe(false);
          }
        }),
      ),
  );

  it.live("times out pending companion commands when no result is submitted", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const clientComp = yield* makeBotClientComputer(() => {}, {
          commandTimeoutMs: 40,
        });

        yield* clientComp.action({
          _tag: "registerPresence",
          clientId: "companion-timeout",
          deviceName: "Slow Laptop",
          platform: "linux",
          computerUseEnabled: true,
        });

        const exit = yield* clientComp
          .action({
            _tag: "requestAction",
            computerId: "companion-timeout",
            agentId: "bot-alpha",
            agentName: "Alpha",
            command: { kind: "screenshot" },
          })
          .pipe(Effect.exit);
        expect(exit._tag).toBe("Failure");
      }),
    ),
  );

  it.effect(
    "defaults computerUseEnabled to false, validates commands, enforces hiddenFromApproval and per-(envId, agentId) always scope, renameCheck, ambiguous names, requester scoping, redaction, and turnNote",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const clientComp = yield* makeBotClientComputer(() => {});

          // 1. computerUseEnabled defaults to false on registerPresence
          const reg = yield* clientComp.action({
            _tag: "registerPresence",
            clientId: "laptop-1",
            deviceName: "Work Laptop",
            platform: "darwin",
            access: "ask",
          });
          expect(reg._tag).toBe("snapshot");
          if (reg._tag === "snapshot") {
            expect(reg.snapshot.devices[0]?.computerUse).toBe(false);
            expect(reg.snapshot.remoteComputerUseAvailable).toBe(false);
          }

          // 2. decodeClientComputerCommand validation & aligned run timeouts
          expect(clampRunTimeoutMs(undefined)).toBe(120_000);
          expect(clampRunTimeoutMs(900_000)).toBe(600_000);
          expect(clampRunTimeoutMs(50)).toBe(1_000);
          expect(() =>
            decodeClientComputerCommand({
              kind: "run",
              command: "echo \u0000",
              cwd: null,
              timeoutMs: 5_000,
            }),
          ).toThrow();
          expect(() =>
            decodeClientComputerCommand({ kind: "open", target: "file:///etc/passwd" }),
          ).toThrow();
          expect(() =>
            decodeClientComputerCommand({ kind: "open", target: "javascript:alert(1)" }),
          ).toThrow();
          expect(
            decodeClientComputerCommand({ kind: "open", target: "https://example.com" }),
          ).toEqual({ kind: "open", target: "https://example.com" });
          expect(() =>
            decodeClientComputerCommand({
              kind: "computer_use",
              tool: "BAD_TOOL!",
              arguments: {},
            }),
          ).toThrow();

          // 3. hiddenFromApproval in ask mode + per-(envId, agentId) always scope
          const longCommand = "a".repeat(1_501);
          expect(
            hiddenFromApproval({ kind: "run", command: longCommand, cwd: null, timeoutMs: 5_000 }),
          ).toBe(true);
          const blockedLong = yield* clientComp
            .action({
              _tag: "requestAction",
              computerId: "laptop-1",
              agentId: "bot-alpha",
              agentName: "Alpha",
              envId: "env-1",
              command: { kind: "run", command: longCommand, cwd: null, timeoutMs: 5_000 },
            })
            .pipe(Effect.exit);
          expect(blockedLong._tag).toBe("Failure");

          // Grant always approval only for (env-1, bot-alpha) — must NOT leak to env-2 or bot-beta
          yield* clientComp.action({
            _tag: "setApprovalScope",
            envId: "env-1",
            agentId: "bot-alpha",
            always: true,
          });
          expect(clientComp.isAlwaysApproved("env-1", "bot-alpha")).toBe(true);
          expect(clientComp.isAlwaysApproved("env-2", "bot-alpha")).toBe(false);
          expect(clientComp.isAlwaysApproved("env-1", "bot-beta")).toBe(false);
          const stillBlockedOtherEnv = yield* clientComp
            .action({
              _tag: "requestAction",
              computerId: "laptop-1",
              agentId: "bot-alpha",
              agentName: "Alpha",
              envId: "env-2",
              command: { kind: "run", command: longCommand, cwd: null, timeoutMs: 5_000 },
            })
            .pipe(Effect.exit);
          expect(stillBlockedOtherEnv._tag).toBe("Failure");

          // 4. renameCheck (noop when same name, conflict when taken by another device) + ambiguous names
          const noopRename = yield* clientComp.action({
            _tag: "requestAction",
            computerId: "laptop-1",
            agentId: "bot-alpha",
            agentName: "Alpha",
            command: { kind: "rename", name: "Work Laptop" },
          });
          expect(noopRename._tag).toBe("actionResult");
          if (noopRename._tag === "actionResult") {
            expect(noopRename.result.text).toContain("already has the name");
          }

          yield* clientComp.action({
            _tag: "registerPresence",
            clientId: "laptop-2",
            deviceName: "Work Laptop",
            platform: "linux",
            computerUseEnabled: true,
          });
          const ambiguous = resolveClientComputerDevice(
            clientComp.clientComputer.computers("local"),
            "work laptop",
          );
          expect(ambiguous.ok).toBe(false);
          if (!ambiguous.ok) {
            expect(ambiguous.message).toContain("laptop-1");
            expect(ambiguous.message).toContain("laptop-2");
          }

          const renameConflict = yield* clientComp
            .action({
              _tag: "requestAction",
              computerId: "laptop-1",
              agentId: "bot-alpha",
              agentName: "Alpha",
              command: { kind: "rename", name: "  work laptop  " },
            })
            .pipe(Effect.exit);
          expect(renameConflict._tag).toBe("Failure");

          // 5. Requester scoping rejects multi-requester group chats
          const multiRequester = yield* clientComp
            .action({
              _tag: "requestAction",
              computerId: "laptop-1",
              agentId: "bot-alpha",
              agentName: "Alpha",
              requesters: ["local", "other-member"],
              command: { kind: "screenshot" },
            })
            .pipe(Effect.exit);
          expect(multiRequester._tag).toBe("Failure");

          // 6. Secret redaction on failure messages
          const secretFiber = yield* Effect.forkChild(
            clientComp
              .action({
                _tag: "requestAction",
                computerId: "laptop-1",
                agentId: "bot-alpha",
                agentName: "Alpha",
                command: { kind: "screenshot" },
              })
              .pipe(Effect.flip),
          );
          yield* Effect.yieldNow;
          const polledSecret = yield* clientComp.action({
            _tag: "pollPendingCommands",
            clientId: "laptop-1",
          });
          if (polledSecret._tag === "pendingCommands" && polledSecret.commands[0]) {
            yield* clientComp.action({
              _tag: "submitCommandResult",
              requestId: polledSecret.commands[0].requestId,
              error: "Authorization: Bearer supersecret_token_1234567890 failed",
              errorCode: "failed",
            });
          }
          const secretErr = yield* Fiber.join(secretFiber);
          expect(secretErr.message).not.toContain("supersecret_token_1234567890");

          // 7. userComputerTurnNote includes both computers and Computer Use note
          const turnNote = userComputerTurnNote(clientComp.clientComputer.computers("local"));
          expect(turnNote).toContain("shares 2 of their own computers");
          expect(turnNote).toContain("computer_tools");
          expect(turnNote).toContain("computer_use");
        }),
      ),
  );

  it.effect(
    "enforces REMOTE_HIDDEN_TOOLS, 1568px sizing, stoppedHubRemoteSessions re-approval, hub idle cleanup, active-command cancel, run timeout partial output, and non-admin viewer isolation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const clientComp = yield* makeBotClientComputer(() => {}, {
            commandTimeoutMs: 5_000,
            remoteSessionIdleMs: 40,
          });

          // Register device for member-a as non-admin viewer
          const memberA = { memberId: "member-a", admin: false } as const;
          const memberB = { memberId: "member-b", admin: false } as const;
          yield* clientComp.action(
            {
              _tag: "registerPresence",
              clientId: "dev-a",
              deviceName: "Alice Mac",
              platform: "darwin",
              computerUseEnabled: true,
            },
            memberA,
          );

          // Non-admin member-b cannot poll, disconnect, or unregister member-a's device
          const crossPoll = yield* clientComp
            .action({ _tag: "pollPendingCommands", clientId: "dev-a" }, memberB)
            .pipe(Effect.exit);
          expect(crossPoll._tag).toBe("Failure");
          const crossDisconnect = yield* clientComp
            .action({ _tag: "disconnectDevice", sessionId: "dev-a" }, memberB)
            .pipe(Effect.exit);
          expect(crossDisconnect._tag).toBe("Failure");

          const agent = {
            serverId: "srv-1",
            serverName: "Office",
            agentId: "bot-1",
            agentName: "Bot One",
            agentColor: "#22c55e",
          };

          // REMOTE_HIDDEN_TOOLS blocked
          const hiddenCall = yield* clientComp
            .remoteCall(agent, "set_config", {}, "dev-a")
            .pipe(Effect.exit);
          expect(hiddenCall._tag).toBe("Failure");

          // get_window_state automatically gets max_image_dimension: 1568
          const shotFiber = yield* Effect.forkChild(
            clientComp.remoteCall(agent, "get_window_state", {}, "dev-a"),
          );
          yield* Effect.yieldNow;
          const polled = yield* clientComp.action(
            { _tag: "pollPendingCommands", clientId: "dev-a" },
            memberA,
          );
          expect(polled._tag).toBe("pendingCommands");
          if (polled._tag !== "pendingCommands") return;
          expect(polled.commands[0]?.command).toEqual({
            kind: "computer_use",
            tool: "get_window_state",
            arguments: { max_image_dimension: 1568 },
          });
          yield* clientComp.action(
            {
              _tag: "submitCommandResult",
              requestId: polled.commands[0]!.requestId,
              result: { text: "ok", image: null },
            },
            memberA,
          );
          yield* Fiber.join(shotFiber);

          // Idle cleanup removes hub remote session after remoteSessionIdleMs
          expect(clientComp.snapshot().remoteComputerUseActive).toBe(true);
          yield* TestClock.adjust("80 millis");
          expect(clientComp.snapshot().remoteComputerUseActive).toBe(false);

          // Active-command cancellation pushes cancelledRequestIds to companion on next poll
          const runFiber = yield* Effect.forkChild(
            clientComp
              .action(
                {
                  _tag: "requestAction",
                  computerId: "dev-a",
                  agentId: "bot-1",
                  agentName: "Bot One",
                  command: { kind: "run", command: "sleep 60", cwd: null, timeoutMs: 120_000 },
                },
                memberA,
              )
              .pipe(Effect.exit),
          );
          yield* Effect.yieldNow;
          const polledRun = yield* clientComp.action(
            { _tag: "pollPendingCommands", clientId: "dev-a" },
            memberA,
          );
          expect(polledRun._tag).toBe("pendingCommands");
          if (polledRun._tag !== "pendingCommands") return;
          const runningReqId = polledRun.commands[0]!.requestId;

          yield* clientComp.action({ _tag: "cancelCommand", requestId: runningReqId }, memberA);
          const cancelPoll = yield* clientComp.action(
            { _tag: "pollPendingCommands", clientId: "dev-a" },
            memberA,
          );
          expect(cancelPoll._tag).toBe("pendingCommands");
          if (cancelPoll._tag === "pendingCommands") {
            expect(cancelPoll.cancelledRequestIds).toEqual([runningReqId]);
          }
          expect((yield* Fiber.join(runFiber))._tag).toBe("Failure");

          // Run timeout with partial output resolves ok: true with formatted timeout message
          const partialFiber = yield* Effect.forkChild(
            clientComp.action(
              {
                _tag: "requestAction",
                computerId: "dev-a",
                agentId: "bot-1",
                agentName: "Bot One",
                command: { kind: "run", command: "slow-job", cwd: null, timeoutMs: 120_000 },
              },
              memberA,
            ),
          );
          yield* Effect.yieldNow;
          const polledPartial = yield* clientComp.action(
            { _tag: "pollPendingCommands", clientId: "dev-a" },
            memberA,
          );
          if (polledPartial._tag === "pendingCommands" && polledPartial.commands[0]) {
            yield* clientComp.action(
              {
                _tag: "submitCommandResult",
                requestId: polledPartial.commands[0].requestId,
                timedOut: true,
                result: { text: "step 1 done", image: null },
              },
              memberA,
            );
          }
          const partialRes = yield* Fiber.join(partialFiber);
          expect(partialRes._tag).toBe("actionResult");
          if (partialRes._tag === "actionResult") {
            expect(partialRes.result.text).toContain("did not finish in 120 seconds");
            expect(partialRes.result.text).toContain("step 1 done");
          }

          // Stopping a hub remote session requires explicit re-approval before next remoteCall
          const activeFiber = yield* Effect.forkChild(
            clientComp.remoteCall(agent, "click", { x: 1, y: 2 }, "dev-a").pipe(Effect.exit),
          );
          yield* Effect.yieldNow;
          const stopped = yield* clientComp.stopSession({ serverId: "srv-1", agentId: "bot-1" });
          expect(stopped).toBe(true);
          expect((yield* Fiber.join(activeFiber))._tag).toBe("Failure");

          const blockedAfterStop = yield* clientComp
            .remoteCall(agent, "click", { x: 1, y: 2 }, "dev-a")
            .pipe(Effect.exit);
          expect(blockedAfterStop._tag).toBe("Failure");

          yield* clientComp.action(
            { _tag: "reapproveSession", serverId: "srv-1", agentId: "bot-1" },
            memberA,
          );
          const resumedFiber = yield* Effect.forkChild(
            clientComp.remoteCall(agent, "click", { x: 1, y: 2 }, "dev-a"),
          );
          yield* Effect.yieldNow;
          const resumedPoll = yield* clientComp.action(
            { _tag: "pollPendingCommands", clientId: "dev-a" },
            memberA,
          );
          if (resumedPoll._tag === "pendingCommands" && resumedPoll.commands[0]) {
            yield* clientComp.action(
              {
                _tag: "submitCommandResult",
                requestId: resumedPoll.commands[0].requestId,
                result: { text: "resumed ok", image: null },
              },
              memberA,
            );
          }
          expect(yield* Fiber.join(resumedFiber)).toEqual({ text: "resumed ok", image: null });

          // Resumed session is visible to memberA and admin, but NOT leaked to memberB
          const memberASnap = yield* clientComp.action({ _tag: "list" }, memberA);
          const memberBSnap = yield* clientComp.action({ _tag: "list" }, memberB);
          expect(memberASnap._tag).toBe("snapshot");
          expect(memberBSnap._tag).toBe("snapshot");
          if (memberASnap._tag === "snapshot" && memberBSnap._tag === "snapshot") {
            expect(memberASnap.snapshot.sessions.length).toBeGreaterThan(0);
            expect(memberBSnap.snapshot.sessions).toEqual([]);
          }

          // Tool outputs redact registered secrets
          const { registerSecretValue } = yield* Effect.promise(
            () => import("@t3tools/openbot-vendor/mcp-access"),
          );
          registerSecretValue("sk-client-computer-secret-9999");
          const secretFiber = yield* Effect.forkChild(
            clientComp.remoteCall(agent, "click", { x: 2, y: 3 }, "dev-a"),
          );
          yield* Effect.yieldNow;
          const secretPoll = yield* clientComp.action(
            { _tag: "pollPendingCommands", clientId: "dev-a" },
            memberA,
          );
          if (secretPoll._tag === "pendingCommands" && secretPoll.commands[0]) {
            yield* clientComp.action(
              {
                _tag: "submitCommandResult",
                requestId: secretPoll.commands[0].requestId,
                result: { text: "token=sk-client-computer-secret-9999 ok", image: null },
              },
              memberA,
            );
          }
          const secretResult = yield* Fiber.join(secretFiber);
          expect(secretResult.text).not.toContain("sk-client-computer-secret-9999");
          expect(secretResult.text).toContain("[redacted]");

          // Fail-closed non-admin RBAC: memberB cannot stop or reapprove another member's
          // (serverId, agentId) even when no entry exists in remoteSessions
          const absentStopByOther = yield* clientComp
            .action({ _tag: "stopSession", serverId: "member-a", agentId: "bot-ghost" }, memberB)
            .pipe(Effect.exit);
          expect(absentStopByOther._tag).toBe("Failure");
          const absentStopByTapId = yield* clientComp
            .action({ _tag: "stopSession", tapId: "unknown-tap-id" }, memberB)
            .pipe(Effect.exit);
          expect(absentStopByTapId._tag).toBe("Failure");
          const absentReapproveByOther = yield* clientComp
            .action(
              { _tag: "reapproveSession", serverId: "member-a", agentId: "bot-ghost" },
              memberB,
            )
            .pipe(Effect.exit);
          expect(absentReapproveByOther._tag).toBe("Failure");
        }),
      ),
  );
});
