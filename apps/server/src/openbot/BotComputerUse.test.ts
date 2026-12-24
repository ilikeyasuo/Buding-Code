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
    "delegates requestMacAutomationPermissions to vendored mac-automation even while emergency stopped",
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

          // Emergency stop must NOT block macOS TCC permission probing
          yield* macComputerUse.action({ _tag: "emergencyStop", stopped: true });
          const allowedWhileStopped = yield* macComputerUse.action({
            _tag: "requestMacAutomationPermissions",
            targets: ["calendar"],
          });
          expect(allowedWhileStopped._tag).toBe("macAutomationPermissions");
          if (allowedWhileStopped._tag === "macAutomationPermissions") {
            expect(allowedWhileStopped.results).toEqual([
              { target: "calendar", status: "granted" },
            ]);
          }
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

  it.live(
    "routes CUA calls through CuaDriverRuntime/tap without falling back to OS scripts on refusal or timeout, detects AXError -25211, and isolates per-agent stop",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const nodeNet = yield* Effect.promise(() => import("node:net"));
          const nodeEvents = yield* Effect.promise(() => import("node:events"));
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-mock-" });

          const fallbackCalls: string[] = [];
          let mockMode: "ok" | "refused" | "timeout" | "ax-disabled" = "ok";
          let server: import("node:net").Server | null = null;
          const openSockets = new Set<import("node:net").Socket>();

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              for (const sock of openSockets) sock.destroy();
              server?.close();
            }),
          );

          const startMockDaemon = (socketPath: string) =>
            new Promise<void>((resolve, reject) => {
              const s = nodeNet.createServer((socket) => {
                openSockets.add(socket);
                socket.on("close", () => openSockets.delete(socket));
                socket.setEncoding("utf8");
                let buf = "";
                socket.on("data", (chunk: string) => {
                  buf += chunk;
                  let nl = buf.indexOf("\n");
                  while (nl >= 0) {
                    const line = buf.slice(0, nl);
                    buf = buf.slice(nl + 1);
                    const req = JSON.parse(line) as { method?: string; name?: string };
                    if (req.method === "session_end" || req.method === "shutdown") {
                      socket.write(`${JSON.stringify({ ok: true, result: {} })}\n`);
                    } else if (mockMode === "timeout") {
                      // Intentionally do not answer to trigger timeout
                    } else if (mockMode === "refused") {
                      socket.write(
                        `${JSON.stringify({
                          ok: true,
                          result: {
                            isError: true,
                            content: [{ type: "text", text: "Target refused foreground delivery" }],
                          },
                        })}\n`,
                      );
                    } else if (mockMode === "ax-disabled") {
                      socket.write(
                        `${JSON.stringify({
                          ok: false,
                          error: "kAXErrorAPIDisabled (AXError -25211)",
                        })}\n`,
                      );
                    } else {
                      socket.write(
                        `${JSON.stringify({
                          ok: true,
                          result: {
                            content: [{ type: "text", text: `ok:${req.name ?? "unknown"}` }],
                          },
                        })}\n`,
                      );
                    }
                    nl = buf.indexOf("\n");
                  }
                });
              });
              server = s;
              s.once("error", reject);
              s.listen(socketPath, () => resolve());
            });

          let socketReady: Promise<void> = Promise.resolve();
          const computerUse = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "darwin",
            cuaDriverPath: "/usr/local/bin/mock-cua-driver",
            cuaCallTimeoutMs: 120,
            spawnProcess: (_cmd, args) => {
              const idx = args.indexOf("--socket");
              const sockPath = idx >= 0 ? args[idx + 1]! : "";
              const fakeChild =
                new nodeEvents.EventEmitter() as unknown as import("node:child_process").ChildProcess;
              Object.assign(fakeChild, {
                exitCode: null,
                signalCode: null,
                stdout: null,
                stderr: null,
                stdin: null,
                kill: () => {
                  Object.assign(fakeChild, { exitCode: 0 });
                  fakeChild.emit("exit", 0, null);
                  return true;
                },
              });
              socketReady = startMockDaemon(sockPath);
              return fakeChild;
            },
            waitForSocket: async () => {
              await socketReady;
            },
            readPermissions: async () => [
              { id: "screen-recording", granted: true },
              { id: "accessibility", granted: true },
            ],
            execCommand: (file) => {
              fallbackCalls.push(file);
              return Effect.succeed("fallback-ran");
            },
          });

          yield* computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });
          const refreshed = yield* computerUse.action({ _tag: "refreshState" });
          expect(refreshed._tag).toBe("snapshot");
          if (refreshed._tag === "snapshot") {
            expect(refreshed.snapshot.status).toBe("ready");
            expect(refreshed.snapshot.permissions).toEqual([
              { id: "screen-recording", granted: true },
              { id: "accessibility", granted: true },
            ]);
          }
          expect(computerUse.mcpServerForProviders("bot-1")).not.toBeNull();
          expect(computerUse.contextForAgent("bot-1")).toMatchObject({
            enabled: true,
            ready: true,
            agentCursorDrawn: true,
            onWayland: false,
            inputRefused: false,
            serverHost: false,
          });

          // [BE-45] activateApp / typeText / keyPress actions go through CUA driver without OS fallback
          const actRes = yield* computerUse.action({ _tag: "activateApp", app: "Safari" });
          expect(actRes).toEqual({ _tag: "actionOk", ok: true });
          const typeRes = yield* computerUse.action({ _tag: "typeText", text: "hello" });
          expect(typeRes).toEqual({ _tag: "actionOk", ok: true });
          const keyRes = yield* computerUse.action({
            _tag: "keyPress",
            key: "enter",
            modifiers: ["cmd"],
          });
          expect(keyRes).toEqual({ _tag: "actionOk", ok: true });
          expect(fallbackCalls).toHaveLength(0);

          // [BE-43] Explicit cua-driver refusal MUST fail and NEVER fall back to osascript
          mockMode = "refused";
          const refusedClick = yield* computerUse.mouseClick({ x: 10, y: 20 }).pipe(Effect.exit);
          expect(refusedClick._tag).toBe("Failure");
          expect(fallbackCalls).toHaveLength(0);

          // [BE-43] cua-driver timeout MUST fail and NEVER fall back to osascript
          mockMode = "timeout";
          const timedOutType = yield* computerUse.typeText("slow").pipe(Effect.exit);
          expect(timedOutType._tag).toBe("Failure");
          expect(fallbackCalls).toHaveLength(0);

          // Per-agent stop isolates bot-1 without triggering global host emergencyStop or stopping bot-2
          mockMode = "ok";
          computerUse.agentTurnStarted("bot-1", "turn-1");
          computerUse.agentTurnStarted("bot-2", "turn-2");
          yield* computerUse.action({ _tag: "stopAgent", agentId: "bot-1" });
          expect(computerUse.snapshot().emergencyStopped).toBe(false);
          const blockedBot1 = yield* computerUse
            .typeText("blocked", { agentId: "bot-1" })
            .pipe(Effect.exit);
          expect(blockedBot1._tag).toBe("Failure");
          const allowedBot2 = yield* computerUse.typeText("ok", { agentId: "bot-2" });
          expect(allowedBot2.ok).toBe(true);
          computerUse.agentTurnEnded("bot-1", "turn-1");
          computerUse.agentTurnEnded("bot-2", "turn-2");
          const resumedBot1 = yield* computerUse.typeText("resumed", { agentId: "bot-1" });
          expect(resumedBot1.ok).toBe(true);

          // Detecting kAXErrorAPIDisabled / AXError -25211 transitions status to restart-required
          mockMode = "ax-disabled";
          const axFailed = yield* computerUse.mouseClick({ x: 5, y: 5 }).pipe(Effect.exit);
          expect(axFailed._tag).toBe("Failure");
          expect(computerUse.snapshot().status).toBe("restart-required");
          expect(computerUse.snapshot().restartRequired).toBe(true);
          expect(fallbackCalls).toHaveLength(0);
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "honors captureScreen target/displayId/windowId/region, compresses PNG->JPEG with dimensions, prunes old captures, and records client activity + persistent keepAwake",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const nodeModule = yield* Effect.promise(() => import("node:module"));
          const sharp = nodeModule.createRequire(import.meta.url)(
            "sharp",
          ) as typeof import("sharp").default;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-cap-" });

          // Generate a noisy 160x100 PNG via deterministic PRNG so JPEG compression is smaller than PNG
          const rawPixels = Buffer.alloc(160 * 100 * 3);
          let seed = 0x12345678;
          for (let i = 0; i < rawPixels.length; i += 1) {
            seed ^= seed << 13;
            seed ^= seed >>> 17;
            seed ^= seed << 5;
            rawPixels[i] = seed & 0xff;
          }
          const realPng = yield* Effect.promise(() =>
            sharp(rawPixels, { raw: { width: 160, height: 100, channels: 3 } })
              .png()
              .toBuffer(),
          );

          const captureInvocations: Array<readonly string[]> = [];
          let keepAwakeCommand = "";
          let keepAwakeStopped = false;
          const activityReports: Array<{
            sessionId: string;
            memberId: string;
            idleSeconds: number;
          }> = [];

          const computerUse = yield* makeBotComputerUse(baseDir, () => {}, {
            platform: "darwin",
            cuaDriverPath: null,
            maxCaptureFiles: 2,
            execCommand: (file, args) =>
              Effect.gen(function* () {
                if (file === "/usr/sbin/screencapture") {
                  captureInvocations.push(args);
                  const outPath = args.at(-1)!;
                  yield* fs.writeFile(outPath, realPng).pipe(Effect.orDie);
                  return "";
                }
                return "";
              }),
            spawnKeepAwake: (cmd, args) => {
              keepAwakeCommand = `${cmd} ${args.join(" ")}`;
              return {
                stop: () => {
                  keepAwakeStopped = true;
                },
              };
            },
            onClientActivity: (entry) => {
              activityReports.push(entry);
              return true;
            },
          });

          yield* computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: true,
          });

          // Window capture without windowId is rejected
          const missingWin = yield* computerUse
            .captureScreen({ target: "window" })
            .pipe(Effect.exit);
          expect(missingWin._tag).toBe("Failure");

          // Region capture passes -R, compresses PNG->JPEG, and returns width/height
          const regionShot = yield* computerUse.captureScreen({
            target: "region",
            region: { x: 10, y: 20, width: 160, height: 100 },
          });
          expect(regionShot.mimeType).toBe("image/jpeg");
          expect(regionShot.path.endsWith(".jpg")).toBe(true);
          expect(regionShot.width).toBe(160);
          expect(regionShot.height).toBe(100);
          expect(captureInvocations[0]).toContain("-R");
          expect(captureInvocations[0]).toContain("10,20,160,100");

          // Window capture with numeric windowId passes -l
          yield* computerUse.captureScreen({ target: "window", windowId: "42" });
          expect(captureInvocations[1]).toContain("-l");
          expect(captureInvocations[1]).toContain("42");

          // Screen capture with displayId passes -D and prunes captures to maxCaptureFiles (2)
          yield* computerUse.captureScreen({ target: "screen", displayId: "2" });
          expect(captureInvocations[2]).toContain("-D");
          expect(captureInvocations[2]).toContain("2");
          const remainingFiles = yield* fs.readDirectory(path.join(baseDir, "openbot-captures"));
          expect(remainingFiles.filter((name) => name.startsWith("capture-"))).toHaveLength(2);

          // Persistent explicit keepAwake on darwin survives agentTurnEnded until explicitly disabled
          yield* computerUse.action({ _tag: "setKeepAwake", enabled: true });
          expect(keepAwakeCommand).toContain("/usr/bin/caffeinate -d -w");
          expect(computerUse.snapshot().keepAwake).toBe(true);
          computerUse.agentTurnStarted("bot-1", "t1");
          computerUse.agentTurnEnded("bot-1", "t1");
          expect(computerUse.snapshot().keepAwake).toBe(true);
          expect(keepAwakeStopped).toBe(false);
          yield* computerUse.action({ _tag: "setKeepAwake", enabled: false });
          expect(keepAwakeStopped).toBe(true);

          // recordClientActivity / lastClientActivity for POST /v1/client/activity
          const activityRes = yield* computerUse.action({
            _tag: "recordClientActivity",
            memberId: "member-1",
            sessionId: "sess-1",
            idleSeconds: 18,
          });
          expect(activityRes._tag).toBe("clientActivity");
          if (activityRes._tag === "clientActivity") {
            expect(activityRes.phones).toBe(true);
            expect(activityRes.idleSeconds).toBe(18);
          }
          expect(activityReports).toEqual([
            { sessionId: "sess-1", memberId: "member-1", idleSeconds: 18 },
          ]);
          expect(computerUse.lastClientActivity("sess-1")?.idleSeconds).toBe(18);
          expect(computerUse.snapshot().lastClientActivity?.memberId).toBe("member-1");
        }),
      ).pipe(Effect.provide(testLayer)),
  );

  it.effect("BotRegistry wires real computerUse availability via policy resolver", () =>
    Effect.gen(function* () {
      const nodeSqlite = yield* Effect.promise(() => import("node:sqlite"));
      const { BotRegistry } = yield* Effect.promise(() => import("./BotRegistry.ts"));
      const { DEFAULT_SERVER_SETTINGS } = yield* Effect.promise(
        () => import("@t3tools/contracts/settings"),
      );
      const db = new nodeSqlite.DatabaseSync(":memory:");
      let enabledForAlpha = true;
      const registry = new BotRegistry(
        db,
        () => DEFAULT_SERVER_SETTINGS,
        () => [],
        () => 10,
        (botId) => (botId === "alpha" ? enabledForAlpha : false),
      );
      registry.upsert({
        id: "alpha",
        name: "Alpha",
        title: "Ops",
        avatarUrl: null,
        avatarHue: null,
        projectId: "proj-1",
        workspacePath: "/tmp/alpha",
      });
      registry.upsert({
        id: "beta",
        name: "Beta",
        title: "Docs",
        avatarUrl: null,
        avatarHue: null,
        projectId: "proj-2",
        workspacePath: "/tmp/beta",
      });

      const first = registry.list();
      expect(first.find((b) => b.id === "alpha")?.computerUse).toBe(true);
      expect(first.find((b) => b.id === "beta")?.computerUse).toBe(false);
      expect(registry.computerUseAvailable("alpha")).toBe(true);

      enabledForAlpha = false;
      expect(registry.list().find((b) => b.id === "alpha")?.computerUse).toBe(false);

      registry.setComputerUseResolver((botId) => botId === "beta");
      const afterSwap = registry.list();
      expect(afterSwap.find((b) => b.id === "alpha")?.computerUse).toBe(false);
      expect(afterSwap.find((b) => b.id === "beta")?.computerUse).toBe(true);
      db.close();
    }),
  );
});
