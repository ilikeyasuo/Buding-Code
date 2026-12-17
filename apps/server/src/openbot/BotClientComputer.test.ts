import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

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
});
