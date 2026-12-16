import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MAC_AUTOMATION_TARGETS } from "@t3tools/openbot-vendor/mac-automation";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { makeBotComputerUse } from "./BotComputerUse.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("OpenBot Host Computer Use", () => {
  it.effect(
    "defaults to disabled with all macOS automation rules denied, persists toggles, and refuses capture/control when off",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-" });

          const computerUse = yield* makeBotComputerUse(baseDir, () => {});
          const initial = computerUse.snapshot();
          expect(initial.enabled).toBe(false);
          expect(initial.allowScreenCapture).toBe(false);
          expect(initial.allowInputControl).toBe(false);
          expect(initial.keepAwake).toBe(false);
          expect(initial.emergencyStopped).toBe(false);
          expect(initial.targetApp).toBeNull();
          expect(initial.idleSeconds).toBe(0);
          expect(initial.macAutomationRules).toHaveLength(5);
          expect(initial.macAutomationRules.every((rule) => rule.allowed === false)).toBe(true);

          // Must refuse capture, control, mouse, and automation while disabled
          const blockedCapture = yield* computerUse.captureScreen().pipe(Effect.exit);
          expect(blockedCapture._tag).toBe("Failure");
          const blockedControl = yield* computerUse
            .control({ kind: "typeText", text: "hello" })
            .pipe(Effect.exit);
          expect(blockedControl._tag).toBe("Failure");
          const blockedMouse = yield* computerUse.mouseClick({ x: 10, y: 10 }).pipe(Effect.exit);
          expect(blockedMouse._tag).toBe("Failure");
          const blockedMac = yield* computerUse
            .runMacAutomation({ app: "notes", operation: "list" })
            .pipe(Effect.exit);
          expect(blockedMac._tag).toBe("Failure");

          // Enable settings and verify persistence on reload
          const updated = yield* computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: false,
          });
          expect(updated._tag).toBe("snapshot");
          if (updated._tag === "snapshot") {
            expect(updated.snapshot.enabled).toBe(true);
            expect(updated.snapshot.allowScreenCapture).toBe(true);
            expect(updated.snapshot.allowInputControl).toBe(false);
          }

          const reloaded = yield* makeBotComputerUse(baseDir, () => {});
          expect(reloaded.snapshot().enabled).toBe(true);
          expect(reloaded.snapshot().allowScreenCapture).toBe(true);
          expect(reloaded.snapshot().allowInputControl).toBe(false);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "emergency stop clears target lock, stops keep-awake, blocks all control and automation until resumed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-estop-" });

          const computerUse = yield* makeBotComputerUse(baseDir, () => {});
          yield* computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });
          yield* computerUse.action({ _tag: "setTargetApp", app: "Finder" });
          yield* computerUse.action({
            _tag: "setMacAutomationRule",
            app: "notes",
            allowed: true,
          });
          expect(computerUse.snapshot().targetApp).toBe("Finder");

          // Trigger emergency stop
          const stopped = yield* computerUse.action({ _tag: "emergencyStop", stopped: true });
          expect(stopped._tag).toBe("snapshot");
          if (stopped._tag === "snapshot") {
            expect(stopped.snapshot.emergencyStopped).toBe(true);
            expect(stopped.snapshot.targetApp).toBeNull();
            expect(stopped.snapshot.keepAwake).toBe(false);
          }

          // All actions must be blocked while emergency stopped
          const blockedClick = yield* computerUse
            .action({ _tag: "mouseClick", x: 100, y: 100 })
            .pipe(Effect.exit);
          expect(blockedClick._tag).toBe("Failure");

          const blockedMove = yield* computerUse
            .action({ _tag: "mouseMove", x: 50, y: 50 })
            .pipe(Effect.exit);
          expect(blockedMove._tag).toBe("Failure");

          const blockedDrag = yield* computerUse
            .action({ _tag: "mouseDrag", fromX: 0, fromY: 0, toX: 10, toY: 10 })
            .pipe(Effect.exit);
          expect(blockedDrag._tag).toBe("Failure");

          const blockedScroll = yield* computerUse
            .action({ _tag: "mouseScroll", x: 10, y: 10, deltaX: 0, deltaY: -20 })
            .pipe(Effect.exit);
          expect(blockedScroll._tag).toBe("Failure");

          const blockedType = yield* computerUse.typeText("hello").pipe(Effect.exit);
          expect(blockedType._tag).toBe("Failure");

          const blockedKey = yield* computerUse.keyPress("a", ["cmd"]).pipe(Effect.exit);
          expect(blockedKey._tag).toBe("Failure");

          const blockedCapture = yield* computerUse.captureScreen().pipe(Effect.exit);
          expect(blockedCapture._tag).toBe("Failure");

          const blockedAwake = yield* computerUse
            .action({ _tag: "setKeepAwake", enabled: true })
            .pipe(Effect.exit);
          expect(blockedAwake._tag).toBe("Failure");

          const blockedLock = yield* computerUse
            .action({ _tag: "setTargetApp", app: "Safari" })
            .pipe(Effect.exit);
          expect(blockedLock._tag).toBe("Failure");

          const blockedAutomation = yield* computerUse
            .action({ _tag: "runMacAutomation", app: "notes", operation: "list" })
            .pipe(Effect.exit);
          expect(blockedAutomation._tag).toBe("Failure");

          // Resume clears emergencyStopped and allows target lock again
          const resumed = yield* computerUse.action({ _tag: "emergencyStop", stopped: false });
          expect(resumed._tag).toBe("snapshot");
          if (resumed._tag === "snapshot") {
            expect(resumed.snapshot.emergencyStopped).toBe(false);
          }

          const relocked = yield* computerUse.setTargetApp("Notes");
          expect(relocked.targetApp).toBe("Notes");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "persists target app lock and macOS automation permission rules across restarts and enforces validation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-rules-" });

          const computerUse = yield* makeBotComputerUse(baseDir, () => {});
          yield* computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });

          // Target app lock updates snapshot & blocks activating a different app
          const locked = yield* computerUse.action({ _tag: "setTargetApp", app: "TextEdit" });
          expect(locked._tag).toBe("snapshot");
          if (locked._tag === "snapshot") {
            expect(locked.snapshot.targetApp).toBe("TextEdit");
          }

          const wrongApp = yield* computerUse.activateApp("Safari").pipe(Effect.exit);
          expect(wrongApp._tag).toBe("Failure");

          // Non-finite mouse coordinates are rejected before invoking host input
          const badCoord = yield* computerUse
            .mouseClick({ x: Number.NaN, y: 10 })
            .pipe(Effect.exit);
          expect(badCoord._tag).toBe("Failure");

          // macOS automation defaults to denied even when Computer Use is enabled
          const deniedReminders = yield* computerUse
            .runMacAutomation({ app: "reminders", operation: "list" })
            .pipe(Effect.exit);
          expect(deniedReminders._tag).toBe("Failure");

          // Toggle rules and verify persistence across restart
          const allowedRes = yield* computerUse.action({
            _tag: "setMacAutomationRule",
            app: "calendar",
            allowed: true,
          });
          expect(allowedRes._tag).toBe("snapshot");
          if (allowedRes._tag === "snapshot") {
            const calRule = allowedRes.snapshot.macAutomationRules.find(
              (r) => r.app === "calendar",
            );
            expect(calRule?.allowed).toBe(true);
            expect(calRule?.updatedAt).not.toBe("");
          }

          // Validation rejects missing title/query without hitting macOS apps
          const missingTitle = yield* computerUse
            .runMacAutomation({ app: "calendar", operation: "create", title: "   " })
            .pipe(Effect.exit);
          expect(missingTitle._tag).toBe("Failure");
          const missingQuery = yield* computerUse
            .runMacAutomation({ app: "calendar", operation: "search" })
            .pipe(Effect.exit);
          expect(missingQuery._tag).toBe("Failure");

          // Idle time action returns a non-negative number
          const idleRes = yield* computerUse.action({ _tag: "getIdleTime" });
          expect(idleRes._tag).toBe("idle");
          if (idleRes._tag === "idle") {
            expect(idleRes.idleSeconds).toBeGreaterThanOrEqual(0);
          }

          // Reload from disk and verify target lock + macOS automation rules persisted
          const reloaded = yield* makeBotComputerUse(baseDir, () => {});
          const snap = reloaded.snapshot();
          expect(snap.targetApp).toBe("TextEdit");
          expect(snap.macAutomationRules.find((r) => r.app === "calendar")?.allowed).toBe(true);
          expect(snap.macAutomationRules.find((r) => r.app === "reminders")?.allowed).toBe(false);
          expect(snap.macAutomationRules.find((r) => r.app === "mail")?.allowed).toBe(false);

          // Unlock target app
          const unlocked = yield* reloaded.setTargetApp(null);
          expect(unlocked.targetApp).toBeNull();
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "reports cuaDriverAvailable and cuaDriverPath accurately and falls back cleanly on structured tree reads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-driver-" });

          const autoDetected = yield* makeBotComputerUse(baseDir, () => {});
          const autoSnap = autoDetected.snapshot();
          expect(typeof autoSnap.cuaDriverAvailable).toBe("boolean");
          expect(
            autoSnap.cuaDriverAvailable
              ? typeof autoSnap.cuaDriverPath === "string" && autoSnap.cuaDriverPath.length > 0
              : autoSnap.cuaDriverPath === null,
          ).toBe(true);

          const withoutDriver = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "linux",
            cuaDriverPath: null,
          });
          expect(withoutDriver.snapshot().cuaDriverAvailable).toBe(false);
          expect(withoutDriver.snapshot().cuaDriverPath).toBeNull();

          yield* withoutDriver.action({ _tag: "setSettings", enabled: true });
          const treeRes = yield* withoutDriver.action({ _tag: "readStructuredTree" });
          expect(treeRes._tag).toBe("structuredTree");
          if (treeRes._tag === "structuredTree") {
            expect(treeRes.source).toBe("fallback");
            expect(treeRes.text.length).toBeGreaterThan(0);
          }

          const withDriverPath = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "darwin",
            cuaDriverPath: "/usr/local/bin/cua-driver",
          });
          expect(withDriverPath.snapshot().cuaDriverAvailable).toBe(true);
          expect(withDriverPath.snapshot().cuaDriverPath).toBe("/usr/local/bin/cua-driver");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "delegates requestMacAutomationPermissions to vendored mac-automation and blocks while emergency stopped",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-tcc-" });

          // Non-macOS exercises the real vendored requestMacAutomation without triggering macOS TCC dialogs
          const linuxComputerUse = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "linux",
            cuaDriverPath: null,
          });
          const linuxResult = yield* linuxComputerUse.action({
            _tag: "requestMacAutomationPermissions",
          });
          expect(linuxResult._tag).toBe("macAutomationPermissions");
          if (linuxResult._tag === "macAutomationPermissions") {
            expect(linuxResult.results).toHaveLength(MAC_AUTOMATION_TARGETS.length);
            expect(linuxResult.results.map((r) => r.target)).toEqual([...MAC_AUTOMATION_TARGETS]);
            expect(linuxResult.results.every((r) => r.status === "failed")).toBe(true);
          }

          // Custom target probe returns per-target granted/denied/failed status
          const macComputerUse = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "darwin",
            cuaDriverPath: null,
            requestMacAutomation: (_platform, targets) =>
              Effect.succeed(
                targets.map((target) => ({
                  target,
                  status:
                    target === "calendar"
                      ? ("granted" as const)
                      : target === "mail"
                        ? ("denied" as const)
                        : ("failed" as const),
                })),
              ),
          });
          const macResult = yield* macComputerUse.action({
            _tag: "requestMacAutomationPermissions",
            targets: ["calendar", "mail", "safari"],
          });
          expect(macResult._tag).toBe("macAutomationPermissions");
          if (macResult._tag === "macAutomationPermissions") {
            expect(macResult.results).toEqual([
              { target: "calendar", status: "granted" },
              { target: "mail", status: "denied" },
              { target: "safari", status: "failed" },
            ]);
          }

          // Emergency stop blocks permission probing until resumed
          yield* macComputerUse.action({ _tag: "emergencyStop", stopped: true });
          const blocked = yield* macComputerUse
            .action({ _tag: "requestMacAutomationPermissions" })
            .pipe(Effect.exit);
          expect(blocked._tag).toBe("Failure");
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
