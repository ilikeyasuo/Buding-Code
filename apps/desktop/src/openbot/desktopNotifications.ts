// oxlint-disable effecttsgo/node-builtin-import -- Optional Windows Action Center clearing uses native module/PowerShell bridge.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import type {
  DesktopNotificationClickEvent,
  DesktopNotificationSendInput,
} from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import { m } from "../i18n/messages.ts";

const RETAINED_NOTIFICATION_LIMIT = 50;
const NOTIFICATION_PERMISSION_STATE_FILE = "openbot-notification-permission.json";
const WINDOWS_HISTORY_CLEAR_TIMEOUT_MS = 5_000;

const { logWarning } = makeComponentLogger("desktop-notifications");

const NotificationPermissionStateSchema = Schema.fromJsonString(
  Schema.Struct({
    permissionRequested: Schema.Boolean,
  }),
);
const decodePermissionState = Schema.decodeEffect(NotificationPermissionStateSchema);
const encodePermissionState = Schema.encodeEffect(NotificationPermissionStateSchema);

const NOTIFICATION_SETTINGS_URLS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  win32: "ms-settings:notifications",
};

const retained = new Set<Electron.Notification>();

function notificationSettingsUrl(platform: NodeJS.Platform): string | null {
  return NOTIFICATION_SETTINGS_URLS[platform] ?? null;
}

function releaseWhenNotificationGone(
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

function showRetainedNotification(notification: Electron.Notification): void {
  releaseWhenNotificationGone(notification, () => retained.delete(notification));
  retained.add(notification);
  for (const oldest of retained) {
    if (retained.size <= RETAINED_NOTIFICATION_LIMIT) break;
    retained.delete(oldest);
  }
  notification.show();
}

export function clearWindowsNotifications(
  appUserModelId: string,
  options: {
    readonly platform: NodeJS.Platform;
    readonly loadNativeNotifier?: () => { clearAll: () => void } | null;
    readonly runPowerShell?: (appId: string) => void;
    readonly execFile?: (
      file: string,
      args: readonly string[],
      execOptions: NodeChildProcess.ExecFileOptions,
    ) => void;
  },
): boolean {
  if (options.platform !== "win32" || !appUserModelId.trim()) return false;
  try {
    if (options.loadNativeNotifier) {
      const notifier = options.loadNativeNotifier();
      if (notifier) {
        notifier.clearAll();
        return true;
      }
    } else {
      const requireModule = NodeModule.createRequire(import.meta.url);
      const nativeMod = requireModule("@indutny/simple-windows-notifications") as {
        Notifier?: new (appId: string) => { clearAll: () => void };
      };
      if (typeof nativeMod?.Notifier === "function") {
        new nativeMod.Notifier(appUserModelId).clearAll();
        return true;
      }
    }
  } catch {
    // Fall back to WinRT ToastNotificationManager PowerShell invocation when native addon is absent.
  }
  try {
    if (options.runPowerShell) {
      options.runPowerShell(appUserModelId);
      return true;
    }
    const script =
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; [Windows.UI.Notifications.ToastNotificationManager]::History.Clear($env:T3_CLEAR_APP_ID)";
    const args = ["-NoProfile", "-NonInteractive", "-Command", script];
    const execOptions: NodeChildProcess.ExecFileOptions = {
      env: { ...process.env, T3_CLEAR_APP_ID: appUserModelId },
      timeout: WINDOWS_HISTORY_CLEAR_TIMEOUT_MS,
      windowsHide: true,
    };
    if (options.execFile) {
      options.execFile("powershell.exe", args, execOptions);
    } else {
      NodeChildProcess.execFile("powershell.exe", args, execOptions, () => undefined);
    }
    return true;
  } catch {
    return false;
  }
}

export function forgetRetainedNotifications(options?: {
  readonly platform?: NodeJS.Platform;
  readonly appUserModelId?: string;
}): boolean {
  const anyRetained = retained.size > 0;
  for (const notification of retained) {
    try {
      notification.close();
    } catch {}
  }
  retained.clear();
  const clearedWindows =
    options?.platform === "win32" && options.appUserModelId
      ? clearWindowsNotifications(options.appUserModelId, { platform: "win32" })
      : false;
  return anyRetained || clearedWindows;
}

export const requestNotificationPermission = Effect.fn("desktop.notifications.requestPermission")(
  function* (options: {
    readonly platform: NodeJS.Platform;
    readonly stateDir: string;
    readonly appName: string;
    readonly focusWindow?: () => void;
    readonly showWelcome?: () => boolean;
  }): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path> {
    if (options.platform !== "darwin") return false;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const statePath = path.join(options.stateDir, NOTIFICATION_PERMISSION_STATE_FILE);
    const existing = yield* fileSystem.readFileString(statePath).pipe(
      Effect.flatMap((raw) => decodePermissionState(raw)),
      Effect.orElseSucceed(() => ({ permissionRequested: false })),
    );
    if (existing.permissionRequested) return false;

    yield* Effect.gen(function* () {
      const encoded = yield* encodePermissionState({ permissionRequested: true });
      yield* fileSystem.makeDirectory(options.stateDir, { recursive: true });
      yield* fileSystem.writeFileString(statePath, `${encoded}\n`);
    }).pipe(
      Effect.catch((error) =>
        logWarning("failed to persist macOS notification permission state", {
          statePath,
          error: String(error),
        }),
      ),
    );

    if (options.showWelcome) {
      return options.showWelcome();
    }
    return sendDesktopNotification(
      {
        title: options.appName,
        body: m(msg("Desktop notifications are enabled.")),
        tag: "notification-permission-welcome",
        silent: true,
      },
      options.focusWindow ? { focusWindow: options.focusWindow } : {},
    );
  },
);

function isDesktopNotificationSupported(): boolean {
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
