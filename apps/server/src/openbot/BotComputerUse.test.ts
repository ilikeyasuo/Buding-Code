import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { MAC_AUTOMATION_TARGETS } from "@t3tools/openbot-vendor/mac-automation";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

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

          // Reload from disk and verify target lock + browserProfileAccess + macOS automation rules persisted
          const path = yield* Path.Path;
          const cuaProfilePrefPath = path.join(
            baseDir,
            "cua-driver",
            "openbot-browser-profile-access.json",
          );
          expect(computerUse.snapshot().browserProfileAccess).toBe(true);
          const bpDisabled = yield* computerUse.action({
            _tag: "setBrowserProfileAccess",
            enabled: false,
          });
          expect(bpDisabled._tag).toBe("snapshot");
          if (bpDisabled._tag === "snapshot") {
            expect(bpDisabled.snapshot.browserProfileAccess).toBe(false);
          }
          expect(JSON.parse(yield* fs.readFileString(cuaProfilePrefPath))).toEqual({
            version: 1,
            enabled: false,
          });

          // Simulate preference file drift before reload; makeBotComputerUse re-syncs cuaRuntime on load.
          yield* fs.writeFileString(
            cuaProfilePrefPath,
            JSON.stringify({ version: 1, enabled: true }),
          );
          const reloaded = yield* makeBotComputerUse(baseDir, () => {});
          const snap = reloaded.snapshot();
          expect(snap.browserProfileAccess).toBe(false);
          expect(JSON.parse(yield* fs.readFileString(cuaProfilePrefPath))).toEqual({
            version: 1,
            enabled: false,
          });

          // setSettings also syncs browserProfileAccess into cuaRuntime.
          yield* reloaded.action({
            _tag: "setSettings",
            enabled: true,
            browserProfileAccess: true,
          });
          expect(JSON.parse(yield* fs.readFileString(cuaProfilePrefPath))).toEqual({
            version: 1,
            enabled: true,
          });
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

  it.effect("discovers cua-driver from OPENBOT_CUA_DRIVER_PATH and stateDir bin fallback", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-disc-" });

        // 1. Discovers executable in stateDir/bin/cua-driver
        const binDir = path.join(baseDir, "bin");
        yield* fs.makeDirectory(binDir, { recursive: true });
        const stateBin = path.join(binDir, "cua-driver");
        yield* fs.writeFileString(stateBin, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(stateBin, 0o755);

        const fromStateDir = yield* makeBotComputerUse(baseDir, () => {}).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: "" }),
        );
        expect(fromStateDir.snapshot().cuaDriverAvailable).toBe(true);
        expect(fromStateDir.snapshot().cuaDriverPath).toBe(stateBin);

        // 2. OPENBOT_CUA_DRIVER_PATH takes precedence
        const customBin = path.join(baseDir, "custom-cua-driver");
        yield* fs.writeFileString(customBin, "#!/bin/sh\nexit 0\n");
        yield* fs.chmod(customBin, 0o755);

        const fromEnv = yield* makeBotComputerUse(baseDir, () => {}).pipe(
          Effect.provideService(HostProcess.Environment, {
            PATH: "",
            OPENBOT_CUA_DRIVER_PATH: customBin,
          }),
        );
        expect(fromEnv.snapshot().cuaDriverAvailable).toBe(true);
        expect(fromEnv.snapshot().cuaDriverPath).toBe(customBin);
      }),
    ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "executes Windows and Linux native desktop fallbacks when cua-driver is not installed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-xplat-" });

          // ── Windows fallback ──
          const winCalls: Array<{
            readonly file: string;
            readonly args: readonly string[];
            readonly env?: Readonly<Record<string, string>>;
          }> = [];
          let winHoldStopped = false;
          const winCua = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "win32",
            cuaDriverPath: null,
            execCommand: (file, args, opts) =>
              Effect.gen(function* () {
                winCalls.push({ file, args, ...(opts?.env ? { env: opts.env } : {}) });
                if (opts?.env?.OPENBOT_CUA_OUT) {
                  yield* fs
                    .writeFile(opts.env.OPENBOT_CUA_OUT, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
                    .pipe(Effect.orDie);
                  return "";
                }
                if (args.some((a) => a.includes("GetForegroundWindow"))) {
                  return JSON.stringify({ apps: ["Code", "Notepad"], frontmost: "Code" });
                }
                if (args.some((a) => a.includes("GetLastInputInfo"))) {
                  return "42";
                }
                return "ok";
              }),
            spawnKeepAwake: (_cmd, _args, _onExit) => ({
              stop: () => {
                winHoldStopped = true;
              },
            }),
          });
          expect(winCua.snapshot().supported).toBe(true);
          yield* winCua.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });
          const winShot = yield* winCua.captureScreen();
          expect(winShot.mimeType).toBe("image/png");
          expect(winShot.dataBase64.length).toBeGreaterThan(0);

          const winList = yield* winCua.listWindows();
          expect(winList).toEqual({ apps: ["Code", "Notepad"], frontmost: "Code" });

          yield* winCua.activateApp("Notepad");
          yield* winCua.typeText("Hello+World(1)");
          yield* winCua.keyPress("c", ["ctrl"]);
          yield* winCua.mouseClick({ x: 120, y: 240, button: "right", clicks: 2 });
          yield* winCua.mouseMove({ x: 10, y: 20 });
          yield* winCua.mouseDrag({ fromX: 1, fromY: 2, toX: 30, toY: 40 });
          yield* winCua.mouseScroll({ x: 50, y: 60, deltaX: 0, deltaY: -120 });
          const winIdle = yield* winCua.getIdleTime();
          expect(winIdle.idleSeconds).toBe(42);
          yield* winCua.setKeepAwake(true);
          expect(winCua.snapshot().keepAwake).toBe(true);
          yield* winCua.setKeepAwake(false);
          expect(winHoldStopped).toBe(true);

          const typeCall = winCalls.find((c) => c.env?.OPENBOT_CUA_KEYS?.includes("Hello"));
          expect(typeCall?.env?.OPENBOT_CUA_KEYS).toBe("Hello{+}World{(}1{)}");
          const keyCall = winCalls.find((c) => c.env?.OPENBOT_CUA_KEYS === "^c");
          expect(keyCall).toBeDefined();

          // ── Linux fallback ──
          const linuxCalls: Array<{ readonly file: string; readonly args: readonly string[] }> = [];
          let linuxHoldStopped = false;
          const linuxDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-lin-" });
          const linuxCua = yield* makeBotComputerUse(linuxDir, () => {}, {
            platform: "linux",
            cuaDriverPath: null,
            findExecutable: (candidates) => {
              const available = new Set([
                "grim",
                "wmctrl",
                "xprop",
                "xdotool",
                "xprintidle",
                "systemd-inhibit",
              ]);
              const hit = candidates.find((c) => available.has(c));
              return Effect.succeed(hit ? `/usr/bin/${hit}` : null);
            },
            execCommand: (file, args) =>
              Effect.gen(function* () {
                linuxCalls.push({ file, args });
                if (file.endsWith("grim") && args[0]) {
                  yield* fs
                    .writeFile(args[0], new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
                    .pipe(Effect.orDie);
                  return "";
                }
                if (file.endsWith("wmctrl") && args[0] === "-lx") {
                  return "0x01200003  0 code.Code host Editor\n0x01400004  0 firefox.Firefox host Browser\n";
                }
                if (file.endsWith("xprop") && args.includes("_NET_ACTIVE_WINDOW")) {
                  return "_NET_ACTIVE_WINDOW(WINDOW): window id # 0x1200003\n";
                }
                if (file.endsWith("xprop") && args.includes("WM_CLASS")) {
                  return 'WM_CLASS(STRING) = "code", "Code"\n';
                }
                if (file.endsWith("xprintidle")) {
                  return "15000\n";
                }
                return "";
              }),
            spawnKeepAwake: (_cmd, _args, _onExit) => ({
              stop: () => {
                linuxHoldStopped = true;
              },
            }),
          });
          expect(linuxCua.snapshot().supported).toBe(true);
          yield* linuxCua.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });
          const linuxShot = yield* linuxCua.captureScreen();
          expect(linuxShot.mimeType).toBe("image/png");
          const linuxWin = yield* linuxCua.listWindows();
          expect(linuxWin).toEqual({ apps: ["Code", "Firefox"], frontmost: "Code" });
          yield* linuxCua.activateApp("Firefox");
          yield* linuxCua.typeText("hello linux");
          yield* linuxCua.keyPress("enter", ["ctrl"]);
          yield* linuxCua.mouseClick({ x: 50, y: 60, button: "left", clicks: 1 });
          yield* linuxCua.mouseMove({ x: 70, y: 80 });
          yield* linuxCua.mouseDrag({ fromX: 10, fromY: 10, toX: 90, toY: 90 });
          yield* linuxCua.mouseScroll({ x: 20, y: 20, deltaX: 0, deltaY: 40 });
          expect((yield* linuxCua.getIdleTime()).idleSeconds).toBe(15);
          yield* linuxCua.setKeepAwake(true);
          expect(linuxCua.snapshot().keepAwake).toBe(true);
          yield* linuxCua.setKeepAwake(false);
          expect(linuxHoldStopped).toBe(true);
          expect(
            linuxCalls.some((c) => c.file.endsWith("xdotool") && c.args.includes("ctrl+Return")),
          ).toBe(true);
        }),
      ).pipe(Effect.provide(testLayer)),
  );
});
