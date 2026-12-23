// oxlint-disable effecttsgo/node-builtin-import -- Optional Windows Action Center clearing uses native module/PowerShell bridge.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logWarning } = makeComponentLogger("windows-notification-history");
const requireModule = NodeModule.createRequire(import.meta.url);
const WINDOWS_HISTORY_CLEAR_TIMEOUT_MS = 5_000;

export interface WindowsNotificationHistoryOptions {
  readonly platform?: NodeJS.Platform;
  readonly loadNativeNotifier?: () => { readonly clearAll: () => void } | null;
  readonly runPowerShell?: (appUserModelId: string) => void;
  readonly execFile?: (
    file: string,
    args: readonly string[],
    execOptions: NodeChildProcess.ExecFileOptions,
  ) => void;
}

export function clearWindowsNotifications(
  appUserModelId: string,
  options: WindowsNotificationHistoryOptions = {},
): boolean {
  const platform = options.platform ?? HostProcess.Platform.defaultValue();
  if (platform !== "win32" || !appUserModelId.trim()) return false;
  try {
    if (options.loadNativeNotifier) {
      const notifier = options.loadNativeNotifier();
      if (notifier) {
        notifier.clearAll();
        return true;
      }
    } else {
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
  } catch (error) {
    Effect.runFork(
      logWarning("Unable to clear Windows notifications", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}
