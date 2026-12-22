import type * as Electron from "electron";
import { describe, expect, it } from "vite-plus/test";

import {
  BROWSER_PIP_MIN_HEIGHT,
  BROWSER_PIP_MIN_WIDTH,
  DETACHED_BROWSER_MIN_HEIGHT,
  DETACHED_BROWSER_MIN_WIDTH,
  canCheckOpenBotBrowserPermission,
  canRequestOpenBotBrowserPermission,
  constrainBrowserPictureInPictureBounds,
  decodePersistedBrowserWindowBounds,
  detachedBrowserWindowBounds,
  getOpenBotBrowserWindowController,
  installOpenBotBrowserSessionPermissions,
  isOpenBotDedicatedBrowserPartition,
  normalizeBrowserNavigationUrl,
  partitionForBrowserProfile,
} from "./browserWindowController.ts";

describe("browserWindowController helpers", () => {
  const primaryDisplay = { x: 0, y: 0, width: 1440, height: 900 };
  const secondaryDisplay = { x: 1440, y: 0, width: 1920, height: 1080 };
  const mainBounds = { x: 100, y: 80, width: 1200, height: 760 };

  it("places PiP in the bottom-right corner of the main display by default", () => {
    const bounds = constrainBrowserPictureInPictureBounds(undefined, mainBounds, [primaryDisplay]);
    expect(bounds.width).toBeGreaterThanOrEqual(BROWSER_PIP_MIN_WIDTH);
    expect(bounds.height).toBeGreaterThanOrEqual(BROWSER_PIP_MIN_HEIGHT);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(primaryDisplay.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(primaryDisplay.height);
  });

  it("clamps oversized or off-screen saved PiP bounds onto the visible display", () => {
    const bounds = constrainBrowserPictureInPictureBounds(
      { x: 9999, y: -500, width: 100, height: 80 },
      mainBounds,
      [primaryDisplay],
    );
    expect(bounds.width).toBe(BROWSER_PIP_MIN_WIDTH);
    expect(bounds.height).toBe(BROWSER_PIP_MIN_HEIGHT);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
  });

  it("opens independent detached browser window on a secondary display when available", () => {
    const bounds = detachedBrowserWindowBounds(undefined, mainBounds, [
      primaryDisplay,
      secondaryDisplay,
    ]);
    expect(bounds).toEqual(secondaryDisplay);
  });

  it("clamps saved detached browser window bounds to minimum dimensions within work area", () => {
    const bounds = detachedBrowserWindowBounds(
      { x: 20, y: 20, width: 200, height: 120 },
      mainBounds,
      [primaryDisplay],
    );
    expect(bounds.width).toBe(DETACHED_BROWSER_MIN_WIDTH);
    expect(bounds.height).toBe(DETACHED_BROWSER_MIN_HEIGHT);
  });

  it("maps browser profiles to isolated Electron partitions", () => {
    expect(partitionForBrowserProfile(null)).toBe("persist:openbot-browser-shared");
    expect(partitionForBrowserProfile("shared")).toBe("persist:openbot-browser-shared");
    expect(partitionForBrowserProfile("incognito")).toBe("openbot-browser-incognito");
    expect(partitionForBrowserProfile("work-profile")).toBe(
      "persist:openbot-browser-profile-work-profile",
    );
  });

  it("normalizes safe HTTP/HTTPS navigation URLs and rejects unsafe schemes", () => {
    expect(normalizeBrowserNavigationUrl("https://example.com/docs")).toBe(
      "https://example.com/docs",
    );
    expect(normalizeBrowserNavigationUrl("example.com/path")).toBe("https://example.com/path");
    expect(normalizeBrowserNavigationUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeBrowserNavigationUrl("file:///etc/passwd")).toBeNull();
  });

  it("skips emitting duplicate state updates when updateSessionState receives identical fields", () => {
    const controller = getOpenBotBrowserWindowController();
    let emitCount = 0;
    controller.attachMainWindow(null, "darwin", (event) => {
      if (event.type === "state") emitCount += 1;
    });
    const descriptor = {
      tabId: "tab-1",
      botId: "bot-1",
      botName: "Researcher",
      url: "https://example.com/page",
      title: "Example Page",
      controller: "agent" as const,
      takeoverActive: false,
    };
    const first = controller.updateSessionState(descriptor);
    const second = controller.updateSessionState({ ...descriptor });
    expect(emitCount).toBe(1);
    expect(second).toBe(first);

    controller.updateSessionState({ ...descriptor, title: "Updated Title" });
    expect(emitCount).toBe(2);
  });

  it("decodes persisted PiP and detached window bounds while ignoring invalid entries", () => {
    expect(
      decodePersistedBrowserWindowBounds(
        JSON.stringify({
          version: 1,
          pipBounds: { x: 100, y: 200, width: 420, height: 300 },
          windowBounds: { x: 50, y: 60, width: 1200, height: 800 },
        }),
      ),
    ).toEqual({
      pipBounds: { x: 100, y: 200, width: 420, height: 300 },
      windowBounds: { x: 50, y: 60, width: 1200, height: 800 },
    });

    expect(
      decodePersistedBrowserWindowBounds(
        JSON.stringify({
          version: 1,
          pipBounds: { x: 0, y: 0, width: -10, height: 100 },
          windowBounds: "bad",
        }),
      ),
    ).toEqual({
      pipBounds: null,
      windowBounds: null,
    });

    expect(decodePersistedBrowserWindowBounds("not-json")).toEqual({
      pipBounds: null,
      windowBounds: null,
    });
  });

  it("enforces strict permission request and check handlers on OpenBot browser partitions", () => {
    expect(canCheckOpenBotBrowserPermission("clipboard-sanitized-write")).toBe(true);
    expect(canCheckOpenBotBrowserPermission("fullscreen")).toBe(true);
    expect(canCheckOpenBotBrowserPermission("media")).toBe(false);
    expect(canCheckOpenBotBrowserPermission("geolocation")).toBe(false);
    expect(canCheckOpenBotBrowserPermission("notifications")).toBe(false);
    expect(canCheckOpenBotBrowserPermission("openExternal")).toBe(false);

    expect(
      canRequestOpenBotBrowserPermission("clipboard-sanitized-write", { isMainFrame: true }),
    ).toBe(true);
    expect(
      canRequestOpenBotBrowserPermission("clipboard-sanitized-write", { isMainFrame: false }),
    ).toBe(false);
    expect(canRequestOpenBotBrowserPermission("openExternal", { isMainFrame: true })).toBe(false);

    const captured: {
      reqHandler:
        | ((
            wc: unknown,
            permission: string,
            cb: (granted: boolean) => void,
            details?: { isMainFrame?: boolean },
          ) => void)
        | null;
      checkHandler: ((wc: unknown, permission: string) => boolean) | null;
    } = { reqHandler: null, checkHandler: null };
    let installCount = 0;

    const fakeSession = {
      setPermissionRequestHandler: (fn: NonNullable<typeof captured.reqHandler>) => {
        installCount += 1;
        captured.reqHandler = fn;
      },
      setPermissionCheckHandler: (fn: NonNullable<typeof captured.checkHandler>) => {
        captured.checkHandler = fn;
      },
    } as unknown as Electron.Session;

    installOpenBotBrowserSessionPermissions(fakeSession);
    installOpenBotBrowserSessionPermissions(fakeSession);
    expect(installCount).toBe(1);

    const results: boolean[] = [];
    captured.reqHandler?.({}, "media", (granted) => results.push(granted), { isMainFrame: true });
    captured.reqHandler?.({}, "openExternal", (granted) => results.push(granted), {
      isMainFrame: true,
    });
    captured.reqHandler?.({}, "clipboard-sanitized-write", (granted) => results.push(granted), {
      isMainFrame: true,
    });
    expect(results).toEqual([false, false, true]);
    expect(captured.checkHandler?.({}, "geolocation")).toBe(false);
    expect(captured.checkHandler?.({}, "clipboard-sanitized-write")).toBe(true);
  });

  it("distinguishes dedicated OpenBot browser partitions from BrowserSession-managed Preview partitions", () => {
    expect(isOpenBotDedicatedBrowserPartition("persist:openbot-browser-shared")).toBe(true);
    expect(isOpenBotDedicatedBrowserPartition("persist:openbot-browser-profile-work")).toBe(true);
    expect(isOpenBotDedicatedBrowserPartition("openbot-browser-incognito")).toBe(true);
    expect(isOpenBotDedicatedBrowserPartition("persist:t3code-preview-abc123")).toBe(false);
    expect(isOpenBotDedicatedBrowserPartition("t3code-preview-ephemeral-profile-abc123")).toBe(
      false,
    );
  });

  it("tracks environmentId in session state and forwards it to the preview partition resolver", () => {
    const controller = getOpenBotBrowserWindowController();
    const seen: Array<{ profileId: string | null; environmentId: string | null | undefined }> = [];
    controller.configurePreviewPartitionResolver((profileId, environmentId) => {
      seen.push({ profileId, environmentId });
      return `persist:t3code-preview-${environmentId ?? "default"}-${profileId ?? "shared"}`;
    });
    const next = controller.updateSessionState({
      environmentId: "env-remote-42",
      profileId: "work",
    });
    expect(next.environmentId).toBe("env-remote-42");
    expect(next.profileId).toBe("work");
    expect(seen.at(-1)).toEqual({ profileId: "work", environmentId: "env-remote-42" });
    controller.configurePreviewPartitionResolver(null);
  });
});
