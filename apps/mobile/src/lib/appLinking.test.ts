import * as NodeModule from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";

import type { NavigationState } from "@react-navigation/native";
import { openBotMarketLink, openBotPluginLink } from "@t3tools/shared/openbotLinks";
import {
  consumeInitialAppURL,
  openBotSettingsPath,
  FILE_PATH_LINK_PARAM,
  findLinkedRoute,
  findStackRoute,
  restoreDraftLinkState,
  shouldHandleAppLink,
  takeCachedAndroidNotificationPath,
  updateLinkedRoute,
} from "./appLinking";

describe("shouldHandleAppLink", () => {
  it("keeps unrelated OpenBot callbacks out of navigation and routes previews into Settings", () => {
    expect(shouldHandleAppLink("openbot://mcp-auth?code=test", true)).toBe(false);
    expect(shouldHandleAppLink("openbot://marketplace/skills/translate", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://channels/env-1/ch-9", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://bots/env-1/bot-4", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://sections/tasks", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://join/invite-123", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://invite/tok-123", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://invite?token=tok-123", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://invite", false)).toBe(false);
    expect(shouldHandleAppLink("openbot://near-signature?nonce=n1&data=sig1", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://near-signature?nonce=n1", false)).toBe(false);
    expect(shouldHandleAppLink("openbot://connect/pair-123", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://plugins/acme/weather", false)).toBe(true);
    expect(shouldHandleAppLink("openbot://templates/research-bot", false)).toBe(true);
    const target =
      "settings/bots?openbot=" +
      encodeURIComponent("https://openbot.run/marketplace/skills/translate");
    expect(openBotSettingsPath("marketplace/skills/translate")).toEqual(target);
    expect(openBotSettingsPath("/app?marketplaceSkill=translate")).toEqual(target);
    expect(openBotSettingsPath("channels/env-1/ch-9")).toEqual("settings/bots/channel/env-1/ch-9");
    expect(openBotSettingsPath("bots/env-1/bot-4")).toEqual("settings/bots/bot/env-1/bot-4");
    expect(openBotSettingsPath("sections/tasks?focusTaskId=t-1")).toEqual(
      "settings/bots/section/default/tasks?focusTaskId=t-1",
    );
    expect(openBotSettingsPath("sections/env-1/vault")).toEqual(
      "settings/bots/section/env-1/vault",
    );
    expect(openBotSettingsPath("plugins/weather")).toEqual(
      `settings/bots/section/default/extensions?openbot=${encodeURIComponent("https://openbot.run/plugins/weather")}`,
    );
    expect(openBotPluginLink("https://openbot.run/plugins/weather")).not.toBeNull();
    const templateIdPath = openBotSettingsPath("templates/abcdefghijklmnopqrstuv");
    expect(templateIdPath).toEqual(
      `settings/bots/section/default/marketplace?openbot=${encodeURIComponent("https://openbot.run/agents/abcdefghijklmnopqrstuv")}`,
    );
    expect(
      openBotMarketLink(decodeURIComponent(templateIdPath.split("?openbot=")[1] ?? "")),
    ).not.toBeNull();
    const templateSlugPath = openBotSettingsPath("templates/research-bot");
    expect(templateSlugPath).toEqual(
      `settings/bots/section/default/marketplace?openbot=${encodeURIComponent("https://openbot.run/marketplace/agents/research-bot")}`,
    );
    expect(
      openBotMarketLink(decodeURIComponent(templateSlugPath.split("?openbot=")[1] ?? "")),
    ).not.toBeNull();
    expect(openBotSettingsPath("invite/tok-123")).toEqual(
      `settings/bots?openbot=${encodeURIComponent("openbot://invite/tok-123")}`,
    );
    expect(openBotSettingsPath("invite?token=tok-456")).toEqual(
      `settings/bots?openbot=${encodeURIComponent("openbot://invite?token=tok-456")}`,
    );
    expect(openBotSettingsPath("near-signature?nonce=n1&data=sig1")).toEqual(
      `settings/bots/section/default/extensions?openbot=${encodeURIComponent("openbot://near-signature?nonce=n1&data=sig1")}`,
    );
    expect(openBotSettingsPath("threads/env/task")).toEqual("threads/env/task");
  });
  it.each(["t3code://", "budcode://"])("ignores scheme-only URL %s", (url) => {
    expect(shouldHandleAppLink(url, true)).toBe(false);
  });

  it.each(["t3code://threads/env-1/thread-1", "t3code://pair?pairingUrl=x"])(
    "handles path-bearing URL %s",
    (url) => {
      expect(shouldHandleAppLink(url, true)).toBe(true);
    },
  );

  it.each(["t3code://expo-sharing/anything", "t3code://oauth/callback?code=x&state=y"])(
    "ignores lifecycle URL %s",
    (url) => {
      expect(shouldHandleAppLink(url, true)).toBe(false);
    },
  );
});

describe("consumeInitialAppURL", () => {
  it("clears a handled Android launch URL once consumed so a later reload does not reopen it", async () => {
    let activityUrl: string | null = "t3code://threads/env-1/settled-thread";
    const clearInitialURL = vi.fn();
    const consumeNativeLaunchIntent = vi.fn(async () => {
      if (activityUrl === null) return false;
      activityUrl = null;
      return true;
    });
    const read = () =>
      consumeInitialAppURL({
        getInitialURL: async () => activityUrl,
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: true,
      });

    await expect(read()).resolves.toBe("t3code://threads/env-1/settled-thread");
    expect(clearInitialURL).toHaveBeenCalledTimes(1);
    expect(consumeNativeLaunchIntent).toHaveBeenCalledTimes(1);

    await expect(read()).resolves.toBeNull();
    expect(clearInitialURL).toHaveBeenCalledTimes(1);
    expect(consumeNativeLaunchIntent).toHaveBeenCalledTimes(1);
  });

  it("leaves non-Android, dev-client, and expo-sharing launch URLs untouched", async () => {
    const clearInitialURL = vi.fn();
    const consumeNativeLaunchIntent = vi.fn(async () => true);

    await expect(
      consumeInitialAppURL({
        getInitialURL: async () =>
          "t3code-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1",
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: true,
      }),
    ).resolves.toBe("t3code-dev://expo-development-client/?url=http%3A%2F%2F127.0.0.1");

    await expect(
      consumeInitialAppURL({
        getInitialURL: async () => "t3code://expo-sharing/anything",
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: true,
      }),
    ).resolves.toBe("t3code://expo-sharing/anything");

    await expect(
      consumeInitialAppURL({
        getInitialURL: async () => "t3code://threads/env-1/thread-1",
        clearInitialURL,
        consumeNativeLaunchIntent,
        cloudConfigured: true,
        isAndroid: false,
      }),
    ).resolves.toBe("t3code://threads/env-1/thread-1");

    expect(clearInitialURL).not.toHaveBeenCalled();
    expect(consumeNativeLaunchIntent).not.toHaveBeenCalled();
  });

  it("still returns a valid cold-start link when cleanup hooks throw", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const clearInitialURL = vi.fn(() => {
      throw new Error("clear failed");
    });
    const consumeNativeLaunchIntent = vi.fn(async () => {
      throw new Error("native consume failed");
    });

    try {
      await expect(
        consumeInitialAppURL({
          getInitialURL: async () => "t3code://threads/env-1/thread-1",
          clearInitialURL,
          consumeNativeLaunchIntent,
          cloudConfigured: true,
          isAndroid: true,
        }),
      ).resolves.toBe("t3code://threads/env-1/thread-1");

      expect(clearInitialURL).toHaveBeenCalledTimes(1);
      expect(consumeNativeLaunchIntent).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("takeCachedAndroidNotificationPath", () => {
  function cachedLinking(url: string | null) {
    const linking = {
      url,
      getLinkingURL: () => linking.url,
      clearInitialURL: vi.fn(() => {
        linking.url = null;
      }),
    };
    return linking;
  }

  it("opens a notification tap that arrived before navigation was ready, once", () => {
    const linking = cachedLinking("t3code-preview://threads/env-1/thread-1");

    expect(takeCachedAndroidNotificationPath(linking)).toBe("/threads/env-1/thread-1");
    expect(takeCachedAndroidNotificationPath(linking)).toBeUndefined();
    expect(linking.clearInitialURL).toHaveBeenCalledTimes(1);

    const taskLinking = cachedLinking(
      "t3code://settings/bots/section/env-1/tasks?focusTaskId=task-42",
    );
    expect(takeCachedAndroidNotificationPath(taskLinking)).toBe(
      "/settings/bots/section/env-1/tasks?focusTaskId=task-42",
    );
    expect(taskLinking.clearInitialURL).toHaveBeenCalledTimes(1);
  });

  it("leaves other cached links and a newer cached tap alone", () => {
    const other = cachedLinking("t3code://pair?pairingUrl=x");
    expect(takeCachedAndroidNotificationPath(other)).toBeUndefined();

    const newer = cachedLinking("t3code://threads/env-1/thread-2");
    expect(
      takeCachedAndroidNotificationPath(newer, "t3code://threads/env-1/thread-1"),
    ).toBeUndefined();
    expect(other.clearInitialURL).not.toHaveBeenCalled();
    expect(newer.clearInitialURL).not.toHaveBeenCalled();
  });
});

describe("file deep links", () => {
  const { getStateFromPath } = NodeModule.createRequire(
    NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
  )("@react-navigation/core") as {
    readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
  };
  const screens = {
    ThreadFiles: "threads/:environmentId/:threadId/files",
    ThreadFile: `threads/:environmentId/:threadId/files/${FILE_PATH_LINK_PARAM}`,
    NotFound: "*",
  };

  it.each(["packages/expo-development-client.ts"])("opens the file %s", (path) => {
    expect(getStateFromPath(`threads/env-1/thread-1/files/${path}`, { screens })?.routes).toEqual([
      expect.objectContaining({
        name: "ThreadFile",
        params: {
          environmentId: "env-1",
          threadId: "thread-1",
          path: decodeURIComponent(path),
        },
      }),
    ]);
  });
});

describe("cloud-only deep links", () => {
  it.each(["t3code://connect-onboarding"])("ignores %s without cloud config", (url) => {
    expect(shouldHandleAppLink(url, false)).toBe(false);
    expect(shouldHandleAppLink(url, true)).toBe(true);
  });

  it.each(["t3code://settings"])("still handles %s without cloud config", (url) => {
    expect(shouldHandleAppLink(url, false)).toBe(true);
  });
});

describe("draft deep links", () => {
  it("opens the old draft URL on the thread screen with its draft identity", () => {
    const draft = { projectId: "project-1", environmentId: "env-1", draftId: "draft-1" };
    expect(
      restoreDraftLinkState(
        { routes: [{ name: "Home" }, { name: "Thread", params: draft }] },
        "/new/draft?draftId=draft-1",
      ),
    ).toEqual({
      index: 1,
      routes: [{ name: "Home" }, { name: "Thread", params: { draft } }],
    });
  });

  it.each([["environment", "NewTaskEnvironment"]])(
    "restores a draft beneath its %s screen",
    (path, name) => {
      const params = { environmentId: "env-1", projectId: "project-1" };
      const target = { name, params };
      expect(
        restoreDraftLinkState({ routes: [{ name: "Home" }, target] }, `/new/draft/${path}`),
      ).toEqual({
        index: 2,
        routes: [{ name: "Home" }, { name: "Thread", params: { draft: params } }, target],
      });
    },
  );

  it.each(["/new/draft"])("drops the checkout a %s link names", (path) => {
    const project = { environmentId: "env-1", projectId: "project-1" };
    const linked = { ...project, branch: "other", worktreePath: "/elsewhere" };
    const name = path === "/new/draft" ? "Thread" : "NewTaskBranch";
    expect(restoreDraftLinkState({ routes: [{ name, params: linked }] }, path)?.routes[0]).toEqual({
      name: "Thread",
      params: { draft: project },
    });
  });

  it("leaves live-thread and project-selection links unchanged", () => {
    const state = { routes: [{ name: "Thread", params: { threadId: "thread-1" } }] };
    expect(restoreDraftLinkState(state, "/threads/env-1/thread-1")).toBe(state);
    expect(restoreDraftLinkState(state, "/new")).toBe(state);
    expect(restoreDraftLinkState(undefined, "/new/draft")).toBeUndefined();
  });
});

describe("nested link routes", () => {
  const settingsLink = {
    routes: [
      { name: "Home" },
      {
        name: "SettingsSheet",
        state: {
          routes: [
            { name: "Settings" },
            { name: "SettingsEnvironmentNew", params: { pairingUrl: "x", autoConnect: "1" } },
          ],
        },
      },
    ],
  };

  it("rewrites a nested route without touching the rest of the state", () => {
    const next = updateLinkedRoute(settingsLink, ["SettingsEnvironmentNew"], (route) => ({
      ...route,
      params: { pairingUrl: "x" },
    }));
    expect(findLinkedRoute(next, ["SettingsEnvironmentNew"])?.params).toEqual({ pairingUrl: "x" });
    expect(next?.routes[0]).toBe(settingsLink.routes[0]);
    expect(updateLinkedRoute(settingsLink, ["ConnectionsNew"], (route) => route)).toBe(
      settingsLink,
    );
  });
});

describe("findStackRoute", () => {
  const stack = (key: string, routes: NavigationState["routes"]) =>
    ({
      key,
      index: routes.length - 1,
      routeNames: routes.map((route) => route.name),
      routes,
      stale: false,
      type: "stack",
    }) as NavigationState;

  it("finds a nested screen with the navigator that holds it", () => {
    const root = stack("root", [
      { key: "home", name: "Home" },
      {
        key: "settings",
        name: "Settings",
        state: stack("settings-stack", [{ key: "new-task", name: "NewTaskProject" }]),
      },
    ]);
    expect(findStackRoute(root, "NewTaskProject")).toEqual({
      navigatorKey: "settings-stack",
      routeKey: "new-task",
      focused: true,
    });
  });
});
