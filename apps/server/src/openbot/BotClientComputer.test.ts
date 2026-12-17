import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeBotClientComputer } from "./BotClientComputer.ts";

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
});
