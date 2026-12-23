import { describe, expect, it, vi } from "vite-plus/test";

import {
  chooseAppTargetWindow,
  chooseTarget,
  chooseTargets,
  liveSession,
  type DriverWindow,
} from "./ComputerUseTargetWindow.ts";
import { hyprlandDirectory, HyprlandWorkAreas, reservedWorkArea } from "./LinuxHyprlandOverlay.ts";
import { encodeIco } from "./WindowsTaskbarIcon.ts";
import {
  belowShownNormalWindow,
  WindowsTopmostKeeper,
  type TopmostTrackedWindow,
  type ZOrderApi,
} from "./WindowsTopmostKeeper.ts";
import { clearWindowsNotifications } from "./WindowsNotificationHistory.ts";
import {
  browserSignInCookieFitsHost,
  signInCookie,
  signInStorage,
} from "../preview/LocalSignInWindow.ts";

describe("Desktop overlay parity helpers", () => {
  it("tracks a target window across moves, covered areas, and focus switches", () => {
    const initialWindows: DriverWindow[] = [
      {
        windowId: 10,
        pid: 200,
        appName: "Safari",
        title: "Docs",
        bounds: { x: 100, y: 100, width: 800, height: 600 },
        zIndex: 2,
        onScreen: true,
        onCurrentSpace: true,
      },
      {
        windowId: 11,
        pid: 300,
        appName: "Notes",
        title: "Scratch",
        bounds: { x: 700, y: 150, width: 400, height: 300 },
        zIndex: 5,
        onScreen: true,
        onCurrentSpace: true,
      },
    ];

    const first = chooseAppTargetWindow({
      windows: initialWindows,
      targetApp: "Safari",
      ownPid: 1,
      previous: null,
    });
    expect(first).toEqual({
      windowId: 10,
      title: "Docs",
      bounds: { x: 100, y: 100, width: 800, height: 600 },
      covered: [{ x: 700, y: 150, width: 200, height: 300 }],
    });

    // Moving the locked window while still covered by Notes follows windowId 10's new bounds.
    const movedWindows: DriverWindow[] = [
      {
        ...initialWindows[0]!,
        bounds: { x: 140, y: 120, width: 820, height: 610 },
      },
      {
        windowId: 12,
        pid: 200,
        appName: "Safari",
        title: "Second Window",
        bounds: { x: 20, y: 20, width: 400, height: 300 },
        zIndex: 3,
        onScreen: true,
        onCurrentSpace: true,
      },
      initialWindows[1]!,
    ];

    const followed = chooseAppTargetWindow({
      windows: movedWindows,
      targetApp: "Safari",
      ownPid: 1,
      previous: first,
    });
    expect(followed?.windowId).toBe(10);
    expect(followed?.bounds).toEqual({ x: 140, y: 120, width: 820, height: 610 });

    // Once Safari's second window becomes frontmost overall, focus-follow switches to it.
    const focusedSecond: DriverWindow[] = [
      movedWindows[0]!,
      { ...movedWindows[1]!, zIndex: 10 },
      initialWindows[1]!,
    ];
    const switched = chooseAppTargetWindow({
      windows: focusedSecond,
      targetApp: "Safari",
      ownPid: 1,
      previous: followed,
    });
    expect(switched?.windowId).toBe(12);
    expect(switched?.covered).toEqual([]);
  });

  it("selects multi-agent highlight targets and live sessions from driver payloads", () => {
    expect(
      liveSession({
        sessions: [
          { client_kind: "cli", state: "active", idle_seconds: 1 },
          { client_kind: "agent", state: "active", idle_seconds: 8 },
          { client_kind: "agent", state: "active", idle_seconds: 2 },
        ],
      }),
    ).toEqual({ idleSeconds: 2 });

    const payload = {
      windows: [
        {
          window_id: 42,
          pid: 500,
          app_name: "Figma",
          title: "Design",
          bounds: { x: 0, y: 0, width: 1000, height: 800 },
          z_index: 4,
          is_on_screen: true,
          on_current_space: true,
        },
      ],
    };

    const single = chooseTarget({
      windows: payload,
      session: { idleSeconds: 1 },
      action: { tool: "click", pid: 500, windowId: 42, at: 1_000 },
      ownPid: 1,
      previous: null,
    });
    expect(single?.windowId).toBe(42);

    const multi = chooseTargets({
      windows: payload,
      sessions: [
        {
          agentId: "bot-1",
          lastCallAt: 10_000,
          action: { tool: "click", pid: 500, windowId: 42, at: 10_000 },
          pointer: { tool: "click", x: 100, y: 50, windowId: 42, screenshotWidth: 500, at: 10_000 },
        },
      ],
      ownPid: 1,
      previous: new Map(),
      now: 12_000,
    });
    expect(multi).toHaveLength(1);
    expect(multi[0]?.pointer).toEqual({ x: 200, y: 100, pressedAt: 10_000 });
  });

  it("computes Hyprland socket path and rotated monitor reserved work areas", () => {
    expect(
      hyprlandDirectory({
        HYPRLAND_INSTANCE_SIGNATURE: "sig-1",
        XDG_RUNTIME_DIR: "/run/user/1000",
      }),
    ).toBe("/run/user/1000/hypr/sig-1");
    expect(
      hyprlandDirectory({
        HYPRLAND_INSTANCE_SIGNATURE: "../bad",
        XDG_RUNTIME_DIR: "/run/user/1000",
      }),
    ).toBeNull();

    const area = reservedWorkArea(
      { bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { x: 0, y: 0, width: 3840, height: 2160, scale: 2, transform: 0, reserved: [0, 32, 0, 16] },
    );
    expect(area).toEqual({ x: 0, y: 32, width: 1920, height: 1032 });

    const workAreas = new HyprlandWorkAreas("/tmp/fake-hypr");
    const onChange = vi.fn();
    workAreas.onChange(onChange);
    workAreas.applyMonitors([
      { x: 0, y: 0, width: 1920, height: 1080, scale: 1, transform: 0, reserved: [10, 30, 0, 0] },
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("detects windows above topmost overlays, encodes ICO headers, and filters local sign-in data", () => {
    const setPosition = vi.fn(() => 1);
    const api: ZOrderApi = {
      windowAbove: (handle) => (handle === 1 ? 2 : 0),
      extendedStyle: () => 0,
      isVisible: () => 1,
      readAttribute: (_h, _a, value) => {
        value[0] = 0;
        return 0;
      },
      setPosition,
    };
    expect(belowShownNormalWindow(api, 1)).toBe(true);

    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const fakeWindow: TopmostTrackedWindow = {
      getNativeWindowHandle: () => {
        const buf = Buffer.alloc(4);
        buf.writeInt32LE(1, 0);
        return buf;
      },
      isDestroyed: () => false,
      isVisible: () => true,
      isAlwaysOnTop: () => true,
      setAlwaysOnTop: vi.fn(),
      on: ((event: string, listener: () => void) => {
        listeners.set(event, listener);
        return fakeWindow;
      }) as TopmostTrackedWindow["on"],
      once: ((event: string, listener: () => void) => {
        listeners.set(event, listener);
        return fakeWindow;
      }) as TopmostTrackedWindow["once"],
    };
    const keeper = new WindowsTopmostKeeper({ zOrderApi: () => api, intervalMs: 100 });
    keeper.keep(fakeWindow);
    vi.advanceTimersByTime(150);
    expect(setPosition).toHaveBeenCalledTimes(1);
    keeper.dispose();
    vi.useRealTimers();

    const ico = encodeIco([{ size: 16, png: Buffer.from([1, 2, 3, 4]) }]);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(1);
    expect(ico.readUInt32LE(6 + 8)).toBe(4);

    const clearAll = vi.fn();
    expect(
      clearWindowsNotifications("com.t3.code", {
        platform: "win32",
        loadNativeNotifier: () => ({ clearAll }),
      }),
    ).toBe(true);
    expect(clearAll).toHaveBeenCalledTimes(1);
    expect(clearWindowsNotifications("com.t3.code", { platform: "darwin" })).toBe(false);

    expect(browserSignInCookieFitsHost(".example.com", "app.example.com")).toBe(true);
    expect(browserSignInCookieFitsHost(".other.com", "app.example.com")).toBe(false);
    expect(
      signInCookie({
        name: "__cf_bm",
        value: "skip",
        domain: ".example.com",
        path: "/",
        sameSite: "lax",
      }),
    ).toBeNull();
    expect(
      signInCookie({
        name: "sid",
        value: "abc",
        domain: ".example.com",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
      }),
    ).toMatchObject({ name: "sid", domain: ".example.com", secure: true, httpOnly: true });
    expect(
      signInStorage({
        origin: "https://example.com",
        entries: [{ name: "token", value: "xyz" }],
      }),
    ).toEqual({
      origin: "https://example.com",
      entries: [{ name: "token", value: "xyz" }],
    });
  });
});
