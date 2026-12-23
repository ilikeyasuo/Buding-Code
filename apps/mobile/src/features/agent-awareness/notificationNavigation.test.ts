import type { Notification, NotificationResponse } from "expo-notifications";
import * as Notifications from "expo-notifications";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { consumeAndroidLaunchIntent } from "../../native/androidLaunchIntent";
import {
  isBotMarkedOtherMember,
  setBotMarkedOtherMember,
  setKnownHiddenOpenBotAgent,
  setOnlyMyAgents,
} from "../openbot/openbotNotificationFilter";
import { foregroundNotificationBehavior } from "./foregroundNotificationBehavior";
import { installAgentNotificationNavigation } from "./notificationNavigation";
import { consumeLastAgentNotificationResponse } from "./notificationResponseConsumer";

import {
  extractAgentNotificationDeepLink,
  routeAgentNotificationResponseOnce,
} from "./notificationPayload";

const readyQueue = vi.hoisted(() => [] as Array<() => void>);

vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  getLastNotificationResponseAsync: vi.fn(),
  clearLastNotificationResponseAsync: vi.fn(),
}));
vi.mock("../../lib/rootNavigation", () => ({
  whenRootNavigationReady: (callback: () => void) => {
    readyQueue.push(callback);
  },
}));
vi.mock("../../native/androidLaunchIntent", () => ({
  consumeAndroidLaunchIntent: vi.fn(),
}));
vi.mock("./androidNotifications", () => ({ setAndroidThreadOnScreen: vi.fn() }));

function responseWithData(data: Record<string, unknown>, identifier = "notification-1") {
  return {
    notification: {
      request: {
        identifier,
        content: {
          data,
        },
      },
    },
  };
}

afterEach(() => {
  readyQueue.length = 0;
  vi.restoreAllMocks();
});

describe("extractAgentNotificationDeepLink", () => {
  it("uses explicit deep links from APNs payload data", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({
          deepLink: "/threads/env/thread",
          environmentId: "ignored",
          threadId: "ignored",
        }),
      ),
    ).toBe("/threads/env/thread");
  });

  it("falls back to the thread route from environment and thread ids", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({
          environmentId: "env 1",
          threadId: "thread/2",
        }),
      ),
    ).toBe("/threads/env%201/thread%2F2");
  });

  it("routes OpenBot channel, bot, task, and section notifications", () => {
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ deepLink: "/settings/bots/channel/env-1/ch-9" }),
      ),
    ).toBe("/settings/bots/channel/env-1/ch-9");
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ deepLink: "openbot://channels/env-1/ch-9" }),
      ),
    ).toBe("/settings/bots/channel/env-1/ch-9");
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ deepLink: "openbot://bots/env-1/bot-4" }),
      ),
    ).toBe("/settings/bots/bot/env-1/bot-4");
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ environmentId: "env-1", channelId: "ch-2" }),
      ),
    ).toBe("/settings/bots/channel/env-1/ch-2");
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ environmentId: "env-1", botId: "bot-7" }),
      ),
    ).toBe("/settings/bots/bot/env-1/bot-7");
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ environmentId: "env-1", kind: "openbot-task", taskId: "task-3" }),
      ),
    ).toBe("/settings/bots/section/env-1/tasks?focusTaskId=task-3");
    expect(
      extractAgentNotificationDeepLink(
        responseWithData({ environmentId: "env-1", kind: "vault-approval" }),
      ),
    ).toBe("/settings/bots/section/env-1/vault");
  });

  it("ignores malformed or external links", () => {
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "https://example.com" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/settings" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "//example.com" })),
    ).toBeNull();
    expect(
      extractAgentNotificationDeepLink(responseWithData({ deepLink: "/threads/env/thread?x=1" })),
    ).toBeNull();
    expect(extractAgentNotificationDeepLink({})).toBeNull();
  });
});

describe("routeAgentNotificationResponseOnce", () => {
  it("retries a failed initial response and deduplicates it after navigation succeeds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = responseWithData({ deepLink: "/threads/env/thread" }) as NotificationResponse;
    const handledResponseIds = new Set<string>();
    const navigate = vi.fn().mockImplementationOnce(() => {
      throw new Error("navigation not ready");
    });
    const clearLastResponse = vi.fn(() => Promise.resolve());
    const consume = () =>
      consumeLastAgentNotificationResponse({
        getLastResponse: () => Promise.resolve(response),
        clearLastResponse,
        handleResponse: (response) =>
          routeAgentNotificationResponseOnce({ handledResponseIds, response, navigate }),
      });

    await consume();
    expect(handledResponseIds.size).toBe(0);
    expect(clearLastResponse).not.toHaveBeenCalled();

    await consume();
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/threads/env/thread");
    expect(clearLastResponse).toHaveBeenCalledOnce();

    routeAgentNotificationResponseOnce({ handledResponseIds, response, navigate });
    expect(navigate).toHaveBeenCalledTimes(2);
  });
});

describe("installAgentNotificationNavigation", () => {
  const flushReady = () => {
    for (const callback of readyQueue.splice(0)) callback();
  };

  it.each([false, true])(
    "waits for root navigation readiness to consume the cold-start notification intent and keeps routing when cleanup rejects: %s",
    async (cleanupRejects) => {
      const response = responseWithData({ deepLink: "/threads/env/cold" }) as NotificationResponse;
      const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
      const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
      const consumeLaunchIntent = vi.mocked(consumeAndroidLaunchIntent);
      getLastResponse.mockReset().mockResolvedValue(response);
      clearLastResponse.mockReset().mockResolvedValue();
      consumeLaunchIntent.mockReset().mockImplementation(async () => {
        if (cleanupRejects) throw new Error("native bridge failed");
        return true;
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const navigate = vi.fn();
      const dispose = installAgentNotificationNavigation(navigate);

      try {
        await getLastResponse.mock.results[0]!.value;
        expect(navigate).toHaveBeenCalledExactlyOnceWith("/threads/env/cold");
        expect(clearLastResponse).toHaveBeenCalledOnce();
        expect(consumeLaunchIntent).not.toHaveBeenCalled();

        await clearLastResponse.mock.results[0]!.value;
        await Promise.resolve();
        expect(consumeLaunchIntent).not.toHaveBeenCalled();

        flushReady();
        expect(consumeLaunchIntent).toHaveBeenCalledExactlyOnceWith("notification");
        await consumeLaunchIntent.mock.results[0]!.value.catch(() => {});
        expect(warn).toHaveBeenCalledTimes(cleanupRejects ? 1 : 0);

        const handleResponse = vi
          .mocked(Notifications.addNotificationResponseReceivedListener)
          .mock.calls.at(-1)![0];
        handleResponse(response);
        expect(navigate).toHaveBeenCalledTimes(1);
        handleResponse(
          responseWithData(
            { deepLink: "/threads/env/warm" },
            "notification-2",
          ) as NotificationResponse,
        );
        expect(navigate).toHaveBeenCalledTimes(2);
        expect(navigate).toHaveBeenLastCalledWith("/threads/env/warm");
      } finally {
        dispose();
      }
    },
  );

  it("skips consuming the cold-start notification intent if disposed before root navigation is ready", async () => {
    const response = responseWithData({
      deepLink: "/threads/env/disposed",
    }) as NotificationResponse;
    const getLastResponse = vi.mocked(Notifications.getLastNotificationResponseAsync);
    const clearLastResponse = vi.mocked(Notifications.clearLastNotificationResponseAsync);
    const consumeLaunchIntent = vi.mocked(consumeAndroidLaunchIntent);
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockResolvedValue();
    consumeLaunchIntent.mockReset().mockResolvedValue(true);

    const navigate = vi.fn();
    const disposeAfterClear = installAgentNotificationNavigation(navigate);
    await getLastResponse.mock.results[0]!.value;
    await clearLastResponse.mock.results[0]!.value;
    await Promise.resolve();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();

    disposeAfterClear();
    flushReady();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();

    let resolveClear!: () => void;
    getLastResponse.mockReset().mockResolvedValue(response);
    clearLastResponse.mockReset().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );
    consumeLaunchIntent.mockReset().mockResolvedValue(true);

    const disposeDuringClear = installAgentNotificationNavigation(navigate);
    await getLastResponse.mock.results[0]!.value;
    disposeDuringClear();
    resolveClear();
    await clearLastResponse.mock.results[0]!.value;
    await Promise.resolve();
    expect(readyQueue).toHaveLength(0);
    flushReady();
    expect(consumeLaunchIntent).not.toHaveBeenCalled();
  });
});

describe("foregroundNotificationBehavior with Only my agents filter", () => {
  afterEach(() => {
    setOnlyMyAgents(false);
    setBotMarkedOtherMember("env-1", "bot-other", false);
    setBotMarkedOtherMember("env-1", "bot-hidden", false);
    setKnownHiddenOpenBotAgent("env-1", "bot-hidden-known", false);
  });

  it("suppresses foreground alerts from bots marked as other members or hidden and lets hidden bots be overridden back to mine", () => {
    const otherNotification = responseWithData({
      environmentId: "env-1",
      botId: "bot-other",
    }).notification as unknown as Notification;
    const payloadHiddenNotification = responseWithData({
      environmentId: "env-1",
      botId: "bot-hidden-payload",
      hidden: true,
    }).notification as unknown as Notification;
    const knownHiddenNotification = responseWithData({
      environmentId: "env-1",
      botId: "bot-hidden-known",
    }).notification as unknown as Notification;

    setOnlyMyAgents(true);
    setBotMarkedOtherMember("env-1", "bot-other", true);
    expect(foregroundNotificationBehavior(otherNotification, null).shouldShowBanner).toBe(false);

    // Hidden bots (either via payload flag or known hidden roster) are suppressed under Only my agents.
    expect(foregroundNotificationBehavior(payloadHiddenNotification, null).shouldShowBanner).toBe(
      false,
    );
    setKnownHiddenOpenBotAgent("env-1", "bot-hidden-known", true);
    expect(foregroundNotificationBehavior(knownHiddenNotification, null).shouldShowBanner).toBe(
      false,
    );

    setBotMarkedOtherMember("env-1", "bot-other", false);
    expect(foregroundNotificationBehavior(otherNotification, null).shouldShowBanner).toBe(true);

    // Hidden bots default to silenced, but toggling them back to "My agent" persists an explicit override.
    expect(isBotMarkedOtherMember("env-1", "bot-hidden-default", true)).toBe(true);
    setBotMarkedOtherMember("env-1", "bot-hidden", false);
    expect(isBotMarkedOtherMember("env-1", "bot-hidden", true)).toBe(false);
  });
});
