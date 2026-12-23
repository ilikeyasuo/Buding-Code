// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise temp directories for Linux autostart entries.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Electron from "electron";
import { afterEach, vi } from "vite-plus/test";

import {
  automationScript,
  MAC_AUTOMATION_BUNDLE_IDS,
  requestMacAutomation,
} from "../permissions/MacAutomation.ts";
import {
  broadcastBrowserWindowEvent,
  broadcastScreenAskPayload,
  broadcastSelectionSpeechPayload,
  focusAndRevealMain,
  sendToWindowWhenReady,
} from "../ipc/methods/openbot.ts";
import { buildRemoteControlMenuItems } from "../window/BackgroundTray.ts";
import { scaleInputShapeRectangles } from "../window/BotPanelLevel.ts";
import {
  computeCoveredAreas,
  ComputerUseDisplayAwake,
  parseX11WmctrlWindows,
  withoutOverlapRectangles,
} from "../window/ComputerUseOverlay.ts";
import { clearWindowsNotifications } from "./desktopNotifications.ts";
import {
  decodeMacBrowsers,
  externalLinkAppName,
  isSafeMailtoUrl,
  openExternalWithPreference,
} from "./externalLinkOpener.ts";
import { KeepAwake } from "./keepAwake.ts";
import { createLinuxAutostartLoginItem, isEnabledAutostartEntry } from "./loginItem.ts";
import {
  buildKeyboardLayoutKeyMap,
  macHotkeyHeldByAnotherApp,
  parseAcceleratorForMacProbe,
  releaseMacShortcutLock,
  reserveMacShortcutLock,
  resolveMacVirtualKeyCode,
  US_QWERTY_FALLBACK_KEY_CODES,
} from "./macHotkeyProbe.ts";
import {
  type LinuxX11Api,
  type OsSelectionAnchor,
  parseWindowsAnchorLine,
  readLinuxPrimarySelection,
  watchLinuxSelection,
  watchMacSelection,
  watchSelectedText,
  watchWindowsSelection,
  type WindowsWindowApi,
} from "./selectedTextWatcher.ts";
import {
  clearScreenAskDraft,
  computeFloatingReplyBounds,
  getScreenAskDraft,
  isLinuxWaylandSession,
  matchesLower32BitDisplayId,
  matchScreenDisplaySource,
  rememberScreenAskDraft,
  showScreenAskFloatingReply,
  takeWaylandPortalScreenshotBuffer,
} from "./screenAskWindow.ts";
import {
  applySelectionSpeechShortcut,
  captureClipboardSnapshot,
  computeSelectionPopupPlacement,
  disposeSelectionSpeech,
  redactSelectionSecrets,
  restoreClipboardSnapshot,
} from "./selectionSpeech.ts";
import { countCrashDumps, makeHasCrashDumpSince, StartAttempts } from "./startAttempts.ts";
import {
  createNonGlassWindow,
  followWindowGlass,
  isWindowGlassActive,
  setInitialNativeFrameTheme,
  setWindowAppearanceGlass,
  windowBackgroundColor,
} from "./windowAppearance.ts";
import {
  configureWindowsGpu,
  createIdleRelaunchController,
  readDisableGpuFromSettingsSync,
  resetWindowsGpuRecoveryForTest,
  SOFTWARE_SESSION_ARGUMENT,
  windowsGpuRelaunchArguments,
  type WindowsGpuAppLike,
} from "./windowsGpuRecovery.ts";

describe("OpenBot desktop shell parity", () => {
  afterEach(() => {
    clearScreenAskDraft();
    vi.useRealTimers();
  });

  it.effect("requests macOS Automation targets and maps granted/denied/failed statuses", () =>
    Effect.gen(function* () {
      const seenScripts: string[] = [];
      const results = yield* requestMacAutomation(
        "darwin",
        ["calendar", "mail", "safari"],
        async (script) => {
          seenScripts.push(script);
          if (script.includes(MAC_AUTOMATION_BUNDLE_IDS.calendar)) {
            return { error: null, stderr: "" };
          }
          if (script.includes(MAC_AUTOMATION_BUNDLE_IDS.mail)) {
            return { error: new Error("Not authorized"), stderr: "execution error: (-1743)" };
          }
          return { error: new Error("timeout"), stderr: "other error" };
        },
      );
      assert.deepEqual(results, [
        { target: "calendar", status: "granted" },
        { target: "mail", status: "denied" },
        { target: "safari", status: "failed" },
      ]);
      assert.include(seenScripts[0], automationScript(MAC_AUTOMATION_BUNDLE_IDS.calendar));

      const nonMac = yield* requestMacAutomation("linux", ["notes"]);
      assert.deepEqual(nonMac, [{ target: "notes", status: "failed" }]);
    }),
  );

  it("computes non-overlapping multi-window occlusion areas and turn-scoped display keep-awake", () => {
    const target = {
      windowId: 10,
      bounds: { x: 100, y: 100, width: 400, height: 300 },
      zIndex: 5,
    };
    const visible = [
      { ...target, pid: 1000, appName: "Safari", title: "Docs" },
      // Behind target (lower zIndex): must not occlude.
      {
        windowId: 11,
        pid: 1001,
        appName: "Finder",
        title: "Desktop",
        bounds: { x: 120, y: 120, width: 200, height: 200 },
        zIndex: 2,
      },
      // Two overlapping windows above target: merged without overlap.
      {
        windowId: 12,
        pid: 1002,
        appName: "Terminal",
        title: "zsh",
        bounds: { x: 200, y: 150, width: 150, height: 100 },
        zIndex: 8,
      },
      {
        windowId: 13,
        pid: 1003,
        appName: "Notes",
        title: "Scratch",
        bounds: { x: 250, y: 180, width: 200, height: 100 },
        zIndex: 9,
      },
    ];
    const covered = computeCoveredAreas(target, visible, 9999);
    assert.isAbove(covered.length, 0);
    // Verify no pair of returned covered rectangles overlap.
    for (let i = 0; i < covered.length; i++) {
      for (let j = i + 1; j < covered.length; j++) {
        const a = covered[i]!;
        const b = covered[j]!;
        const overlaps =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        assert.isFalse(overlaps);
      }
    }
    assert.deepEqual(withoutOverlapRectangles([{ x: 0, y: 0, width: 10, height: 10 }]), [
      { x: 0, y: 0, width: 10, height: 10 },
    ]);

    let running = true;
    let holds = 0;
    let releases = 0;
    const awake = new ComputerUseDisplayAwake({
      turnRunning: () => running,
      hold: () => {
        holds += 1;
        return () => {
          releases += 1;
        };
      },
    });
    awake.noteToolCall();
    awake.noteToolCall();
    assert.equal(holds, 1);
    assert.isTrue(awake.active);
    awake.turnEnded();
    assert.equal(releases, 0);
    running = false;
    awake.turnEnded();
    assert.equal(releases, 1);
    assert.isFalse(awake.active);
  });

  it("scales Linux X11 input-shape rectangles by display scale factor", () => {
    assert.deepEqual(
      scaleInputShapeRectangles(
        [
          { x: 10, y: 20, width: 100, height: 50 },
          { x: 0, y: 0, width: 0, height: 10 },
        ],
        1.5,
      ),
      [{ x: 15, y: 30, width: 150, height: 75 }],
    );
  });

  it("builds Remote Desktop tray menu items with Stop All action", () => {
    let stopped = 0;
    const items = buildRemoteControlMenuItems({
      memberNames: ["Alice", "Bob"],
      onStopAll: () => {
        stopped += 1;
      },
    });
    assert.lengthOf(items, 4);
    assert.equal(items[0]?.enabled, false);
    assert.equal(items[2]?.id, "remote-desktop-stop-all");
    items[2]?.click?.({} as never, undefined, {} as never);
    assert.equal(stopped, 1);
    assert.deepEqual(buildRemoteControlMenuItems({ memberNames: [] }), []);
  });

  it.effect("persists Linux XDG autostart login item desktop entries", () =>
    Effect.gen(function* () {
      const configHome = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bud-autostart-")),
      );
      try {
        const item = createLinuxAutostartLoginItem({
          configHome,
          fileName: "bud-code.desktop",
          appName: "Bud Code",
          executablePath: "/opt/Bud Code/bud-code",
        });
        assert.isFalse(yield* item.read());
        yield* item.write(true);
        assert.isTrue(yield* item.read());
        const desktopPath = NodePath.join(configHome, "autostart", "bud-code.desktop");
        const content = yield* Effect.promise(() => NodeFSP.readFile(desktopPath, "utf8"));
        assert.include(content, 'Exec="/opt/Bud Code/bud-code"');
        assert.isTrue(isEnabledAutostartEntry(content));
        assert.isFalse(
          isEnabledAutostartEntry("[Desktop Entry]\nX-GNOME-Autostart-enabled=false\n"),
        );
        yield* item.write(false);
        assert.isFalse(yield* item.read());
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(configHome, { recursive: true, force: true }));
      }
    }),
  );

  it("enforces KeepAwake AC and battery power policy", () => {
    let enabled = false;
    let onBatteryToo = false;
    let onBattery = false;
    let started = 0;
    let stopped = 0;
    const keepAwake = new KeepAwake({
      enabled: () => enabled,
      onBatteryToo: () => onBatteryToo,
      onBattery: () => onBattery,
      start: () => ++started,
      stop: () => {
        stopped += 1;
      },
    });

    enabled = true;
    keepAwake.sync();
    assert.isTrue(keepAwake.active);
    assert.equal(started, 1);

    onBattery = true;
    keepAwake.sync();
    assert.isFalse(keepAwake.active);
    assert.equal(stopped, 1);

    onBatteryToo = true;
    keepAwake.sync();
    assert.isTrue(keepAwake.active);
    assert.equal(started, 2);

    keepAwake.dispose();
    assert.isFalse(keepAwake.active);
    assert.equal(stopped, 2);
  });

  it("decodes macOS browser lists sorted and deduplicated", () => {
    const result = decodeMacBrowsers({
      defaultBrowser: { name: "Safari.app", path: "/Applications/Safari.app" },
      browsers: [
        { name: "Google Chrome.app", path: "/Applications/Google Chrome.app" },
        { name: "Arc.app", path: "/Applications/Arc.app" },
        { name: "Mounted.app", path: "/Volumes/Installer/Mounted.app" },
      ],
    });
    assert.deepEqual(result, {
      defaultBrowser: { name: "Safari", path: "/Applications/Safari.app" },
      browsers: [
        { name: "Arc", path: "/Applications/Arc.app" },
        { name: "Google Chrome", path: "/Applications/Google Chrome.app" },
      ],
    });
  });

  it("persists Screen Ask drafts for 60s and places floating reply panels beside selection", () => {
    vi.useFakeTimers();
    rememberScreenAskDraft({ serverId: "s1", agentId: "a1", text: "Explain this chart" });
    assert.deepEqual(getScreenAskDraft(), {
      serverId: "s1",
      agentId: "a1",
      text: "Explain this chart",
    });
    vi.advanceTimersByTime(60_001);
    assert.isNull(getScreenAskDraft());

    const panel = computeFloatingReplyBounds(
      { x: 0, y: 0, width: 1440, height: 900 },
      { x: 100, y: 120, width: 300, height: 200 },
    );
    assert.equal(panel.x, 414);
    assert.equal(panel.y, 120);
  });

  it("redacts secrets from selected text before speech", () => {
    const raw =
      "Authorization: Bearer abcdef1234567890 and key sk-ant-api03-1234567890abcdef and https://user:supersecret@example.com";
    const redacted = redactSelectionSecrets(raw);
    assert.notInclude(redacted, "abcdef1234567890");
    assert.notInclude(redacted, "sk-ant-api03-1234567890abcdef");
    assert.notInclude(redacted, "supersecret");
    assert.include(redacted, "[redacted]");
  });

  it("styles main windows for glass while excluding transparent overlays and floating panels", () => {
    const makeWindow = (overrides: {
      alwaysOnTop?: boolean;
      fullScreenable?: boolean;
      focusable?: boolean;
      backgroundColor?: string;
    }) => {
      const vibrancyCalls: Array<string | null> = [];
      const backgroundCalls: string[] = [];
      let bg = overrides.backgroundColor ?? "#111415";
      const win = {
        isDestroyed: () => false,
        isAlwaysOnTop: () => overrides.alwaysOnTop ?? false,
        isFullScreenable: () => overrides.fullScreenable ?? true,
        isFocusable: () => overrides.focusable ?? true,
        isMinimizable: () => overrides.fullScreenable ?? true,
        isMaximizable: () => overrides.fullScreenable ?? true,
        getBackgroundColor: () => bg,
        setVibrancy: (value: string | null) => {
          vibrancyCalls.push(value);
        },
        setBackgroundColor: (value: string) => {
          bg = value;
          backgroundCalls.push(value);
        },
        once: () => win,
      };
      return {
        win: win as unknown as Electron.BrowserWindow,
        vibrancyCalls,
        backgroundCalls,
      };
    };

    const mainWin = makeWindow({});
    const overlayWin = makeWindow({
      alwaysOnTop: true,
      fullScreenable: false,
      focusable: false,
      backgroundColor: "#00000000",
    });
    const transparentWin = makeWindow({ backgroundColor: "#00000000" });

    // Tracking while glass is off must not rewrite any window background.
    setWindowAppearanceGlass(false, "darwin", null);
    followWindowGlass(mainWin.win, "darwin");
    followWindowGlass(overlayWin.win, "darwin");
    followWindowGlass(transparentWin.win, "darwin");
    assert.deepEqual(mainWin.vibrancyCalls, []);
    assert.deepEqual(mainWin.backgroundCalls, []);

    // Toggling glass ON styles main window only, never overlays or transparent helpers.
    setWindowAppearanceGlass(true, "darwin", null);
    assert.deepEqual(mainWin.vibrancyCalls, ["under-window"]);
    assert.deepEqual(mainWin.backgroundCalls, ["#00000000"]);
    assert.deepEqual(overlayWin.vibrancyCalls, []);
    assert.deepEqual(overlayWin.backgroundCalls, []);
    assert.deepEqual(transparentWin.vibrancyCalls, []);
    assert.deepEqual(transparentWin.backgroundCalls, []);

    // Toggling glass OFF restores main window without turning overlays opaque.
    setWindowAppearanceGlass(false, "darwin", null);
    assert.deepEqual(mainWin.vibrancyCalls, ["under-window", null]);
    assert.deepEqual(mainWin.backgroundCalls, ["#00000000", "#111415"]);
    assert.deepEqual(overlayWin.vibrancyCalls, []);
    assert.deepEqual(overlayWin.backgroundCalls, []);
    assert.isFalse(isWindowGlassActive(mainWin.win, "darwin"));

    // Detached non-glass windows are excluded, while explicit popouts inheriting #00000000 are tracked.
    setWindowAppearanceGlass(true, "darwin", null);
    assert.isTrue(isWindowGlassActive(mainWin.win, "darwin"));
    const detachedBrowser = createNonGlassWindow(() => makeWindow({}).win);
    followWindowGlass(detachedBrowser, "darwin");
    assert.isFalse(isWindowGlassActive(detachedBrowser, "darwin"));

    const popoutWin = makeWindow({ backgroundColor: "#00000000" });
    followWindowGlass(popoutWin.win, "darwin", { explicit: true });
    assert.isTrue(isWindowGlassActive(popoutWin.win, "darwin"));
    assert.deepEqual(popoutWin.vibrancyCalls, ["under-window"]);

    setWindowAppearanceGlass(false, "darwin", null);
    assert.isFalse(isWindowGlassActive(popoutWin.win, "darwin"));
    assert.deepEqual(popoutWin.vibrancyCalls, ["under-window", null]);
    assert.deepEqual(popoutWin.backgroundCalls, ["#00000000", "#111415"]);
  });

  it.effect("routes non-http(s) external links through openDefaultEffect on all platforms", () =>
    Effect.gen(function* () {
      const seen: string[] = [];
      for (const platform of ["darwin", "win32", "linux"] as const) {
        const result = yield* openExternalWithPreference("file:///etc/passwd", {
          platform,
          preference: { target: { kind: "default" } },
          openDefaultEffect: (url) =>
            Effect.sync(() => {
              seen.push(`${platform}:${url}`);
              return false;
            }),
        });
        assert.isFalse(result);
      }
      assert.deepEqual(seen, [
        "darwin:file:///etc/passwd",
        "win32:file:///etc/passwd",
        "linux:file:///etc/passwd",
      ]);
    }),
  );

  it.effect(
    "allows safe mailto: external links and emits onFallback when custom browser fails",
    () =>
      Effect.gen(function* () {
        assert.isTrue(isSafeMailtoUrl("mailto:team@example.com?subject=Hello"));
        assert.isFalse(isSafeMailtoUrl("mailto:bad\nheader@example.com"));
        assert.equal(externalLinkAppName("/Applications/Google Chrome.app"), "Google Chrome");
        assert.equal(externalLinkAppName("C:\\Program Files\\Brave\\brave.exe"), "brave");

        const openedMailto: string[] = [];
        const mailtoOk = yield* openExternalWithPreference("mailto:team@example.com", {
          platform: "darwin",
          preference: { target: { kind: "default" } },
          openDefault: async (url) => {
            openedMailto.push(url);
          },
        });
        assert.isTrue(mailtoOk);
        assert.deepEqual(openedMailto, ["mailto:team@example.com"]);

        const fallbacks: string[] = [];
        const fallbackOk = yield* openExternalWithPreference("https://example.com", {
          platform: "linux",
          preference: { target: { kind: "app", path: "/nonexistent/custom-browser-bin" } },
          openDefault: async () => undefined,
          onFallback: (fb) => {
            fallbacks.push(fb.name);
          },
        });
        assert.isBoolean(fallbackOk);
        if (fallbackOk) {
          assert.deepEqual(fallbacks, ["custom-browser-bin"]);
        }
      }),
  );

  it("routes broadcasts to live main window and calls revealOrCreateMain when closed", async () => {
    const sent: Array<{ channel: string; payload: unknown }> = [];
    let revealed = 0;
    const makeFakeWin = () =>
      ({
        isDestroyed: () => false,
        isMinimized: () => false,
        restore: () => {},
        show: () => {},
        focus: () => {},
        webContents: {
          isDestroyed: () => false,
          send: (channel: string, payload: unknown) => {
            sent.push({ channel, payload });
          },
        },
      }) as unknown as Electron.BrowserWindow;

    const recreated = makeFakeWin();
    broadcastScreenAskPayload(
      {
        getMain: () => null,
        revealOrCreateMain: async () => {
          revealed += 1;
          return recreated;
        },
      },
      { imageBase64: "abc", mimeType: "image/png", windowTitle: null },
    );
    await Promise.resolve();
    assert.equal(revealed, 1);
    assert.lengthOf(sent, 1);

    // Closed main window must NOT broadcast selection speech or browser events to arbitrary windows.
    broadcastSelectionSpeechPayload(
      { getMain: () => null, revealOrCreateMain: async () => null },
      { text: "hello", fromFocusedApp: false },
    );
    broadcastBrowserWindowEvent(
      { getMain: () => null, revealOrCreateMain: async () => null },
      { type: "closed", source: "pip", tabId: null },
    );
    assert.lengthOf(sent, 1);

    focusAndRevealMain({
      getMain: () => null,
      revealOrCreateMain: async () => {
        revealed += 1;
        return recreated;
      },
    });
    await Promise.resolve();
    assert.equal(revealed, 2);
  });

  it("preserves rich clipboard snapshot formats and computes Selection Speech popup bounds", async () => {
    const fakeImg = { isEmpty: () => false } as Electron.NativeImage;
    const customBuf = Buffer.from([1, 2, 3]);
    const snapshot = await captureClipboardSnapshot({
      readText: () => "plain",
      readHTML: () => "<b>plain</b>",
      readRTF: () => "{\\rtf1 plain}",
      readBookmark: () => ({ title: "Docs", url: "https://example.com" }),
      readImage: () => fakeImg,
      availableFormats: () => ["text/plain", "text/html", "org.custom.mime"],
      readBuffer: (fmt) => (fmt === "org.custom.mime" ? customBuf : Buffer.alloc(0)),
    });
    assert.equal(snapshot.html, "<b>plain</b>");
    assert.equal(snapshot.image, fakeImg);
    assert.lengthOf(snapshot.extraBuffers, 1);

    const written: { data?: unknown; buffers: Array<[string, Buffer]> } = { buffers: [] };
    restoreClipboardSnapshot(snapshot, {
      write: (data) => {
        written.data = data;
      },
      writeBuffer: (fmt, buf) => {
        written.buffers.push([fmt, buf]);
      },
    });
    assert.deepEqual(written.data, {
      text: "plain",
      html: "<b>plain</b>",
      rtf: "{\\rtf1 plain}",
      bookmark: "Docs",
      image: fakeImg,
    });
    assert.equal(written.buffers[0]?.[0], "org.custom.mime");

    const placed = computeSelectionPopupPlacement(
      {
        getDisplayNearestPoint: () =>
          ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }) as Electron.Display,
      },
      {
        anchor: { key: "k1", text: "Hello", bounds: { x: 200, y: 300, width: 120, height: 24 } },
        pointer: { x: 260, y: 310 },
        state: { id: 1, reading: true },
      },
    );
    assert.isAbove(placed.bounds.width, 104);
    assert.isDefined(placed.state.origin);
  });

  it("matches lower-32-bit Linux display IDs, probes macOS hotkeys, and routes Screen Ask to Agent Dock", async () => {
    assert.isTrue(matchesLower32BitDisplayId(4294967296 + 42, "42"));
    assert.isFalse(matchesLower32BitDisplayId(100, "42"));
    const matched = matchScreenDisplaySource([{ display_id: "42", name: "DP-1" }], 4294967296 + 42);
    assert.equal(matched?.name, "DP-1");
    assert.isTrue(isLinuxWaylandSession("linux", { WAYLAND_DISPLAY: "wayland-0" }));
    assert.isFalse(isLinuxWaylandSession("darwin", { WAYLAND_DISPLAY: "wayland-0" }));

    assert.deepEqual(parseAcceleratorForMacProbe("CommandOrControl+Shift+Space"), {
      code: "Space",
      ctrl: false,
      alt: false,
      shift: true,
      meta: true,
    });
    assert.isTrue(
      macHotkeyHeldByAnotherApp("CommandOrControl+Shift+Space", {
        platform: "darwin",
        carbon: {
          register: () => -9878,
          unregister: () => 0,
          applicationTarget: () => null,
        },
      }),
    );

    const lockDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bud-hotkey-lock-"));
    try {
      const first = reserveMacShortcutLock("Command+Shift+K", { platform: "darwin", lockDir });
      assert.isFalse(first.taken);
      if (first.fd !== null) {
        const second = reserveMacShortcutLock("Command+Shift+K", { platform: "darwin", lockDir });
        assert.isTrue(second.taken);
        assert.isNull(second.fd);
        releaseMacShortcutLock(first.fd);
        const third = reserveMacShortcutLock("Command+Shift+K", { platform: "darwin", lockDir });
        assert.isFalse(third.taken);
        releaseMacShortcutLock(third.fd);
      }
    } finally {
      await NodeFSP.rm(lockDir, { recursive: true, force: true });
    }

    let routed = false;
    const openedFloating = await showScreenAskFloatingReply(
      {
        serverId: "s1",
        agentId: "a1",
        messageId: "m1",
        title: "Ask",
        selection: { x: 10, y: 10, width: 100, height: 80 },
      },
      undefined,
      {
        preferAgentDock: true,
        onRouteToAgentDock: () => {
          routed = true;
        },
      },
    );
    assert.isFalse(openedFloating);
    assert.isTrue(routed);
  });

  it("clears Windows notification history, tracks StartAttempts crash loops, and switches Windows GPU to software mode", async () => {
    let clearedAll = 0;
    assert.isTrue(
      clearWindowsNotifications("com.budcode.app", {
        platform: "win32",
        loadNativeNotifier: () => ({
          clearAll: () => {
            clearedAll += 1;
          },
        }),
      }),
    );
    assert.equal(clearedAll, 1);

    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bud-start-attempts-"));
    try {
      const a1 = StartAttempts.begin({ stateDir, appVersion: "1.0.0", now: 1_000 });
      a1.failed("error");
      const a2 = StartAttempts.begin({ stateDir, appVersion: "1.0.0", now: 2_000 });
      a2.failed("error");
      const a3 = StartAttempts.begin({ stateDir, appVersion: "1.0.0", now: 3_000 });
      a3.failed("error");
      assert.isTrue(a3.failureLimitReached);
      const a4 = StartAttempts.begin({ stateDir, appVersion: "1.0.0", now: 4_000 });
      assert.isTrue(a4.loopDetected);
      a4.finished();
      const a5 = StartAttempts.begin({ stateDir, appVersion: "1.0.0", now: 5_000 });
      assert.isFalse(a5.loopDetected);
      assert.equal(a5.summary().lastGoodVersion, "1.0.0");
    } finally {
      await NodeFSP.rm(stateDir, { recursive: true, force: true });
    }

    resetWindowsGpuRecoveryForTest();
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const switches: string[] = [];
    let disabledHw = false;
    let idleRestartRequested = 0;
    const fakeApp: WindowsGpuAppLike = {
      commandLine: { appendSwitch: (name) => switches.push(name) },
      disableHardwareAcceleration: () => {
        disabledHw = true;
      },
      once: (ev, fn) => listeners.set(ev, fn),
      on: (ev, fn) => listeners.set(ev, fn),
      relaunch: () => {},
      quit: () => {},
    };
    const gpu = configureWindowsGpu({
      ownsInstance: true,
      platform: "win32",
      argv: ["app.exe"],
      electronApp: fakeApp,
      now: () => 1_000,
    });
    gpu.onSoftwareRestart({
      whenIdle: () => {
        idleRestartRequested += 1;
      },
      now: () => {},
    });
    assert.include(switches, "disable-gpu-process-crash-limit");
    assert.isFalse(disabledHw);
    for (let i = 0; i < 6; i += 1) {
      listeners.get("child-process-gone")?.({}, { type: "GPU", reason: "crashed" });
    }
    assert.equal(idleRestartRequested, 1);
    assert.deepEqual(windowsGpuRelaunchArguments(), [SOFTWARE_SESSION_ARGUMENT]);

    resetWindowsGpuRecoveryForTest();
    const swArgv = ["app.exe", SOFTWARE_SESSION_ARGUMENT];
    const gpuSw = configureWindowsGpu({
      ownsInstance: true,
      platform: "win32",
      argv: swArgv,
      electronApp: fakeApp,
    });
    assert.isTrue(gpuSw.softwareSession);
    assert.isTrue(disabledHw);
    assert.notInclude(swArgv, SOFTWARE_SESSION_ARGUMENT);
  });

  it("parses X11 wmctrl window bounds and computes light/dark appearance colors", () => {
    const parsed = parseX11WmctrlWindows(
      "0x04000001  0 1234 100 200 800 600 navigator.Firefox host Example Page\n",
    );
    assert.deepEqual(parsed, [
      {
        windowId: 0x04000001,
        pid: 1234,
        appName: "Firefox",
        title: "Example Page",
        zIndex: 1,
        bounds: { x: 100, y: 200, width: 800, height: 600 },
      },
    ]);

    setInitialNativeFrameTheme("light", "win32");
    assert.equal(windowBackgroundColor("#111415"), "#f5f5f6");
    setInitialNativeFrameTheme("dark", "win32");
    assert.equal(windowBackgroundColor("#111415"), "#111415");
    setInitialNativeFrameTheme("system", "darwin");
  });

  it("queues Screen Ask and notification IPC until did-finish-load on freshly created windows", () => {
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const onceListeners = new Map<string, () => void>();
    let loading = true;
    const coldWindow = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        isLoading: () => loading,
        getURL: () => "",
        send: (channel: string, payload: unknown) => {
          sent.push({ channel, payload });
        },
        once: (event: string, listener: () => void) => {
          onceListeners.set(event, listener);
        },
      },
    } as unknown as Electron.BrowserWindow;

    assert.isTrue(sendToWindowWhenReady(coldWindow, "test:screen-ask", { imageBase64: "abc" }));
    assert.isTrue(sendToWindowWhenReady(coldWindow, "test:notification", { id: "n1" }));
    assert.equal(sent.length, 0);

    loading = false;
    onceListeners.get("did-finish-load")?.();
    assert.deepEqual(sent, [
      { channel: "test:screen-ask", payload: { imageBase64: "abc" } },
      { channel: "test:notification", payload: { id: "n1" } },
    ]);
  });

  it("passes Windows notification AppUserModelId via T3_CLEAR_APP_ID environment variable", () => {
    let capturedFile = "";
    let capturedArgs: readonly string[] = [];
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const ok = clearWindowsNotifications("com.budcode.app.desktop", {
      platform: "win32",
      loadNativeNotifier: () => null,
      execFile: (file, args, options) => {
        capturedFile = file;
        capturedArgs = args;
        capturedEnv = options.env;
      },
    });
    assert.isTrue(ok);
    assert.equal(capturedFile, "powershell.exe");
    assert.include(capturedArgs[3] ?? "", "$env:T3_CLEAR_APP_ID");
    assert.notInclude(capturedArgs[3] ?? "", "$args[0]");
    assert.equal(capturedArgs.length, 4);
    assert.equal(capturedEnv?.T3_CLEAR_APP_ID, "com.budcode.app.desktop");
  });

  it("captures Wayland portal screenshot over org.freedesktop.portal.Screenshot D-Bus", async () => {
    let messageHandler: ((message: unknown) => void) | undefined;
    let disconnected = false;
    const fakeBus = {
      on: (event: string, listener: (message: unknown) => void) => {
        if (event === "message") messageHandler = listener;
      },
      removeListener: () => undefined,
      send: () => undefined,
      disconnect: () => {
        disconnected = true;
      },
      call: async (msg: { member?: string; body?: unknown[] }) => {
        if (msg.member === "GetNameOwner") {
          return { destination: ":1.99", body: [":1.10"] };
        }
        if (msg.member === "Screenshot") {
          const handle = "/org/freedesktop/portal/desktop/request/1_99/token1";
          queueMicrotask(() => {
            messageHandler?.({
              type: 4,
              sender: ":1.10",
              interface: "org.freedesktop.portal.Request",
              member: "Response",
              path: handle,
              body: [0, { uri: { value: "file:///tmp/portal-shot.png" } }],
            });
          });
          return { body: [handle] };
        }
        return { body: [] };
      },
    };
    const buf = await takeWaylandPortalScreenshotBuffer("com.budcode.app.desktop", {
      createBus: () => fakeBus as never,
      readUri: async (uri) =>
        uri === "file:///tmp/portal-shot.png" ? Buffer.from("png-bytes") : null,
      responseTimeoutMs: 2_000,
    });
    assert.deepEqual(buf, Buffer.from("png-bytes"));
    assert.isTrue(disconnected);
  });

  it("counts crash dumps, clears osShutdown on cancel, defers Windows GPU whenIdle, and reads disableGpu settings", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "bud-recovery-check-"));
    try {
      const dumpPath = NodePath.join(dir, "crash.dmp");
      await NodeFSP.writeFile(dumpPath, "dump");
      const mtime = (await NodeFSP.stat(dumpPath)).mtimeMs;
      assert.equal(countCrashDumps(dir, mtime - 500, mtime + 500), 1);
      assert.isTrue(makeHasCrashDumpSince(dir)(mtime - 500, mtime + 500));

      const attempt1 = StartAttempts.begin({
        stateDir: dir,
        appVersion: "2.0.0",
        now: mtime - 100,
      });
      attempt1.osShutdown();
      attempt1.clearOsShutdown();
      // With osShutdown cleared and a crash dump present, next startup classifies previous run as crashed.
      const attempt2 = StartAttempts.begin({
        stateDir: dir,
        appVersion: "2.0.0",
        now: mtime + 500,
        bootedAt: 0,
        hasCrashDumpSince: makeHasCrashDumpSince(dir),
      });
      assert.equal(attempt2.summary().previousOutcome, "crashed");
      assert.equal(attempt2.summary().consecutiveFailures, 1);

      await NodeFSP.writeFile(
        NodePath.join(dir, "desktop-settings.json"),
        JSON.stringify({ disableGpu: true }),
      );
      assert.isTrue(readDisableGpuFromSettingsSync(dir, {}));
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }

    vi.useFakeTimers();
    let busy = true;
    const relaunches: string[] = [];
    const idleController = createIdleRelaunchController({
      isIdle: () => !busy,
      relaunch: (reason) => relaunches.push(reason),
      pollMs: 100,
    });
    idleController.requestWhenIdle();
    assert.deepEqual(relaunches, []);
    vi.advanceTimersByTime(150);
    assert.deepEqual(relaunches, []);
    busy = false;
    vi.advanceTimersByTime(150);
    assert.deepEqual(relaunches, ["windows-gpu-software-rendering-when-idle"]);
  });

  it("resolves macOS virtual keycodes dynamically for AZERTY/QWERTZ/Dvorak/Colemak and falls back to US-QWERTY", () => {
    // AZERTY swaps Q/A, W/Z, moves M, and puts digits 0-9 on the shifted layer.
    const azertyTable: Record<number, { unshifted: string; shifted?: string }> = {
      0: { unshifted: "q" },
      12: { unshifted: "a" },
      6: { unshifted: "w" },
      13: { unshifted: "z" },
      41: { unshifted: "m" },
      18: { unshifted: "&", shifted: "1" },
      29: { unshifted: "à", shifted: "0" },
    };
    const azertyTranslator = {
      sourceId: "com.apple.keylayout.French",
      translate: (keyCode: number, shift: boolean) => {
        const entry = azertyTable[keyCode];
        if (!entry) return null;
        return shift ? (entry.shifted ?? entry.unshifted.toUpperCase()) : entry.unshifted;
      },
    };

    const azertyMap = buildKeyboardLayoutKeyMap(azertyTranslator.translate);
    assert.equal(azertyMap.get("A"), 12);
    assert.equal(azertyMap.get("Q"), 0);
    assert.equal(azertyMap.get("Z"), 13);
    assert.equal(azertyMap.get("W"), 6);
    assert.equal(azertyMap.get("M"), 41);
    assert.equal(azertyMap.get("1"), 18);
    assert.equal(azertyMap.get("0"), 29);

    // QWERTZ swaps Y and Z.
    const qwertzTranslator = {
      sourceId: "com.apple.keylayout.German",
      translate: (keyCode: number) => (keyCode === 6 ? "y" : keyCode === 16 ? "z" : null),
    };
    assert.equal(
      resolveMacVirtualKeyCode("Y", { platform: "darwin", layoutTranslator: qwertzTranslator }),
      6,
    );
    assert.equal(
      resolveMacVirtualKeyCode("Z", { platform: "darwin", layoutTranslator: qwertzTranslator }),
      16,
    );

    // Dvorak & Colemak resolve remapped letters dynamically.
    const dvorakTranslator = {
      sourceId: "com.apple.keylayout.DVORAK",
      translate: (keyCode: number) => (keyCode === 1 ? "o" : keyCode === 2 ? "e" : null),
    };
    assert.equal(
      resolveMacVirtualKeyCode("O", { platform: "darwin", layoutTranslator: dvorakTranslator }),
      1,
    );
    assert.equal(
      resolveMacVirtualKeyCode("E", { platform: "darwin", layoutTranslator: dvorakTranslator }),
      2,
    );

    const colemakTranslator = {
      sourceId: "com.apple.keylayout.Colemak",
      translate: (keyCode: number) => (keyCode === 14 ? "f" : keyCode === 15 ? "p" : null),
    };
    assert.equal(
      resolveMacVirtualKeyCode("F", { platform: "darwin", layoutTranslator: colemakTranslator }),
      14,
    );
    assert.equal(
      resolveMacVirtualKeyCode("P", { platform: "darwin", layoutTranslator: colemakTranslator }),
      15,
    );

    // Layout-independent keys bypass layout lookup completely.
    assert.equal(
      resolveMacVirtualKeyCode("Space", { platform: "darwin", layoutTranslator: null }),
      49,
    );
    assert.equal(
      resolveMacVirtualKeyCode("F12", { platform: "darwin", layoutTranslator: null }),
      111,
    );

    // Fallback to US-QWERTY when dynamic layout lookup fails or returns null.
    assert.equal(
      resolveMacVirtualKeyCode("R", { platform: "darwin", layoutTranslator: null }),
      US_QWERTY_FALLBACK_KEY_CODES.get("R"),
    );
    const throwingTranslator = {
      sourceId: "broken",
      translate: () => {
        throw new Error("TIS unavailable");
      },
    };
    assert.equal(
      resolveMacVirtualKeyCode("A", { platform: "darwin", layoutTranslator: throwingTranslator }),
      0,
    );

    // macHotkeyHeldByAnotherApp passes the dynamically resolved AZERTY keycode to RegisterEventHotKey.
    const probedKeyCodes: number[] = [];
    const held = macHotkeyHeldByAnotherApp("CommandOrControl+Shift+A", {
      platform: "darwin",
      layoutTranslator: azertyTranslator,
      carbon: {
        register: (keyCode) => {
          probedKeyCodes.push(keyCode);
          return -9878;
        },
        unregister: () => 0,
        applicationTarget: () => null,
      },
    });
    assert.isTrue(held);
    assert.deepEqual(probedKeyCodes, [12]);

    // Live TIS + UCKeyTranslate lookup on darwin (or US-QWERTY fallback on other hosts) returns a valid virtual keycode.
    const liveA = resolveMacVirtualKeyCode("A", { platform: "darwin" });
    assert.isNumber(liveA);
    assert.isAtLeast(liveA!, 0);
    assert.isBelow(liveA!, 128);
  });

  it("watches OS selected text on macOS, Windows, and Linux and tears down cleanly when disabled", async () => {
    vi.useFakeTimers();

    // 1. macOS watcher: respects Accessibility permission, drag settling, and abort on stop.
    let macAccessibility = false;
    let macDragging = false;
    let macStamp = "100:1:0:0";
    let macAnchorQueries = 0;
    const macAnchors: Array<OsSelectionAnchor | null> = [];
    let currentTime = 1_000;
    const stopMac = watchMacSelection(
      {
        hasAccessibility: () => macAccessibility,
        now: () => currentTime,
        intervalMs: 100,
        reader: {
          activity: () => ({ dragging: macDragging, stamp: macStamp }),
          anchor: async () => {
            macAnchorQueries += 1;
            return { key: "100:5:12", bounds: { x: 40, y: 80, width: 120, height: 18 } };
          },
          text: async () => "selected",
        },
      },
      (anchor) => macAnchors.push(anchor),
    );

    // Not trusted yet -> zero AX queries.
    vi.advanceTimersByTime(500);
    assert.equal(macAnchorQueries, 0);

    // Grant accessibility after 1s -> first tick records stamp, second tick settles and reads anchor.
    macAccessibility = true;
    currentTime = 2_500;
    await vi.advanceTimersByTimeAsync(100);
    assert.equal(macAnchorQueries, 0);
    await vi.advanceTimersByTimeAsync(100);
    assert.equal(macAnchorQueries, 1);
    assert.equal(macAnchors.at(-1)?.key, "100:5:12");

    // Dragging pauses AX queries.
    macDragging = true;
    macStamp = "100:2:0:0";
    await vi.advanceTimersByTimeAsync(300);
    assert.equal(macAnchorQueries, 1);

    // Stop tears down timer cleanly; no further queries occur.
    macDragging = false;
    stopMac();
    await vi.advanceTimersByTimeAsync(1_000);
    assert.equal(macAnchorQueries, 1);

    // 2. Windows watcher: parses UIA anchor lines, maps DIP bounds, and kills PowerShell host on stop.
    const parsedWin = parseWindowsAnchorLine("42.1.7,100,200,300,40", "999", {
      screenToDipRect: (_w, rect) => ({
        x: rect.x / 2,
        y: rect.y / 2,
        width: rect.width / 2,
        height: rect.height / 2,
      }),
    });
    assert.deepEqual(parsedWin, {
      key: "999:42.1.7,100,200,300,40",
      bounds: { x: 50, y: 100, width: 150, height: 20 },
    });
    assert.isNull(
      parseWindowsAnchorLine("invalid", "999", { screenToDipRect: (_w, rect) => rect }),
    );

    const { PassThrough } = await import("node:stream");
    const fakeStdin = new PassThrough();
    const fakeStdout = new PassThrough();
    let winKilled = false;
    let winChecks = 0;
    fakeStdin.on("data", () => {
      winChecks += 1;
      fakeStdout.write("42.1.7,20,30,100,20\n");
    });
    const fakeWinApi: WindowsWindowApi = {
      foreground: () => 555,
      input: (buf) => {
        buf.writeUInt32LE(1234, 4);
        return 1;
      },
      button: () => 0,
    };
    const winAnchors: Array<OsSelectionAnchor | null> = [];
    const stopWin = watchWindowsSelection(
      {
        screen: { screenToDipRect: (_w, rect) => rect },
        loadWindowApi: () => fakeWinApi,
        powershellPath: () => "powershell.exe",
        intervalMs: 100,
        spawnProcess: () => ({
          stdin: fakeStdin,
          stdout: fakeStdout,
          exitCode: null,
          kill: () => {
            winKilled = true;
            return true;
          },
          once: () => ({}) as never,
        }),
      },
      (anchor) => winAnchors.push(anchor),
    );
    await vi.advanceTimersByTimeAsync(150);
    assert.equal(winChecks, 1);
    assert.equal(winAnchors.at(-1)?.key, "555:42.1.7,20,30,100,20");
    stopWin();
    assert.isTrue(winKilled);
    assert.isNull(winAnchors.at(-1));

    // 3. Linux watcher: X11 XFixes selection notify + primary CLI fallback + clean display close.
    let pendingEvents = 1;
    let x11Closed = false;
    const fakeX11: LinuxX11Api = {
      openDisplay: () => ({ id: 1 }),
      closeDisplay: () => {
        x11Closed = true;
        return 0;
      },
      defaultRootWindow: () => 1,
      getSelectionOwner: () => 77,
      getInputFocus: (_d, focusOut) => {
        focusOut[0] = 88;
        return 1;
      },
      queryPointer: (_d, _r, _rr, _cr, _rx, _ry, _wx, _wy, maskOut) => {
        maskOut[0] = 0;
        return 1;
      },
      pending: () => pendingEvents,
      nextEvent: (_d, buf) => {
        pendingEvents = Math.max(0, pendingEvents - 1);
        buf.writeInt32LE(85, 0);
        return 0;
      },
      queryXFixes: (_d, eventBaseOut) => {
        eventBaseOut[0] = 85;
        return 1;
      },
      selectSelectionInput: () => undefined,
      longSize: 8,
    };
    const linuxAnchors: Array<OsSelectionAnchor | null> = [];
    const stopLinux = watchLinuxSelection(
      {
        hasPrimaryText: async () => true,
        loadX11Api: () => fakeX11,
        intervalMs: 100,
      },
      (anchor) => linuxAnchors.push(anchor),
    );
    await vi.advanceTimersByTimeAsync(120);
    assert.equal(linuxAnchors.at(-1)?.key, "x11:1");
    stopLinux();
    assert.isTrue(x11Closed);

    // Linux primary selection CLI fallback order: wl-paste -> xclip -> xsel.
    const seenCmds: string[] = [];
    const primaryText = await readLinuxPrimarySelection(undefined, {
      execFileStdout: async (cmd) => {
        seenCmds.push(cmd);
        return cmd === "xclip" ? "selected via xclip\n" : null;
      },
    });
    assert.equal(primaryText, "selected via xclip");
    assert.deepEqual(seenCmds, ["wl-paste", "xclip"]);

    // Unified watchSelectedText degrades cleanly on unsupported platform.
    const noopStop = watchSelectedText(
      {
        platform: "freebsd",
        hasAccessibility: () => false,
        hasPrimaryText: async () => false,
        screen: { screenToDipRect: (_w, rect) => rect },
      },
      () => undefined,
    );
    noopStop();

    // Opt-in gating in selectionSpeech: disabled config must NEVER start the OS watcher.
    let watcherStarts = 0;
    const disabledState = applySelectionSpeechShortcut(
      { enabled: false, accelerator: "CommandOrControl+Shift+R" },
      "darwin",
      () => undefined,
      {
        watchSelectedText: () => {
          watcherStarts += 1;
          return () => undefined;
        },
      },
    );
    assert.isFalse(disabledState.enabled);
    assert.equal(watcherStarts, 0);
    disposeSelectionSpeech();
  });
});
