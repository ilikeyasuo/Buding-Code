import type {
  DesktopNotificationClickEvent,
  DesktopNotificationSendInput,
} from "@t3tools/contracts";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

export const RETAINED_NOTIFICATION_LIMIT = 50;

const NOTIFICATION_SETTINGS_URLS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  win32: "ms-settings:notifications",
};

const retained = new Set<Electron.Notification>();

export function notificationSettingsUrl(platform: NodeJS.Platform): string | null {
  return NOTIFICATION_SETTINGS_URLS[platform] ?? null;
}

export function releaseWhenNotificationGone(
  notification: Electron.Notification,
  release: () => void,
): void {
  notification.on("click", release);
  notification.on("failed", release);
  notification.on("close", (details) => {
    const reason =
      typeof details === "object" && details !== null && "reason" in details
        ? (details as { reason?: unknown }).reason
        : undefined;
    const movedToNotificationCenter = reason === "timedOut";
    if (!movedToNotificationCenter) release();
  });
}

export function showRetainedNotification(notification: Electron.Notification): void {
  releaseWhenNotificationGone(notification, () => retained.delete(notification));
  retained.add(notification);
  for (const oldest of retained) {
    if (retained.size <= RETAINED_NOTIFICATION_LIMIT) break;
    retained.delete(oldest);
  }
  notification.show();
}

export function forgetRetainedNotifications(): boolean {
  const anyRetained = retained.size > 0;
  for (const notification of retained) {
    try {
      notification.close();
    } catch {}
  }
  retained.clear();
  return anyRetained;
}

export function retainedNotificationCount(): number {
  return retained.size;
}

export function isDesktopNotificationSupported(): boolean {
  try {
    return (
      typeof Electron.Notification === "function" &&
      (typeof Electron.Notification.isSupported !== "function" ||
        Electron.Notification.isSupported())
    );
  } catch {
    return false;
  }
}

export function sendDesktopNotification(
  input: DesktopNotificationSendInput,
  options: {
    readonly onClick?: (event: DesktopNotificationClickEvent) => void;
    readonly focusWindow?: () => void;
  } = {},
): boolean {
  if (!isDesktopNotificationSupported()) return false;
  const notification = new Electron.Notification({
    title: input.title,
    body: input.body,
    ...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
    ...(input.silent !== undefined ? { silent: input.silent } : {}),
  });
  notification.on("click", () => {
    options.focusWindow?.();
    options.onClick?.({
      title: input.title,
      tag: input.tag ?? null,
      data: input.data ? { ...input.data } : {},
    });
  });
  showRetainedNotification(notification);
  return true;
}

export function sendTestDesktopNotification(
  appName: string,
  options: {
    readonly onClick?: (event: DesktopNotificationClickEvent) => void;
    readonly focusWindow?: () => void;
  } = {},
): boolean {
  return sendDesktopNotification(
    {
      title: appName,
      body: m(msg("Notifications are working.")),
      tag: "test-notification",
    },
    options,
  );
}

export async function openNotificationSettings(platform: NodeJS.Platform): Promise<boolean> {
  const url = notificationSettingsUrl(platform);
  if (!url) return false;
  try {
    await Electron.shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
}
