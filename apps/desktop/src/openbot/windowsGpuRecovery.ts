// oxlint-disable effecttsgo/node-builtin-import -- Pre-ready GPU settings check reads JSON synchronously before app.whenReady.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";

export const SOFTWARE_SESSION_ARGUMENT = "--openbot-software-rendering-session";
const RESTART_LOOP_LIMIT = 10;
const RESTART_LOOP_WINDOW_MS = 60_000;
const REPEATED_FAILURE_LIMIT = 6;
const REPEATED_FAILURE_WINDOW_MS = 30 * 60_000;
const IDLE_RESTART_POLL_MS = 5_000;

export function readDisableGpuFromSettingsSync(
  stateDir: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (env.T3CODE_DISABLE_GPU === "1" || env.OPENBOT_DISABLE_GPU === "1") {
    return true;
  }
  if (!stateDir) return false;
  for (const filename of ["desktop-settings.json", "app-behavior-v1.json"]) {
    try {
      const raw = NodeFS.readFileSync(NodePath.join(stateDir, filename), "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (
        parsed.disableGpu === true ||
        parsed.hardwareAcceleration === false ||
        parsed.useGpu === false
      ) {
        return true;
      }
    } catch {
      // Missing or malformed file; check next candidate.
    }
  }
  return false;
}

export interface IdleRelaunchController {
  readonly requestWhenIdle: () => void;
  readonly restartNow: () => void;
  readonly cancel: () => void;
}

export function createIdleRelaunchController(options: {
  readonly isIdle: () => boolean;
  readonly relaunch: (reason: string) => void;
  readonly pollMs?: number;
}): IdleRelaunchController {
  const pollMs = options.pollMs ?? IDLE_RESTART_POLL_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let triggered = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const attempt = () => {
    clearTimer();
    if (triggered) return;
    if (options.isIdle()) {
      triggered = true;
      options.relaunch("windows-gpu-software-rendering-when-idle");
      return;
    }
    // oxlint-disable-next-line effecttsgo/global-timers -- Poll until active turns complete before GPU software relaunch.
    timer = setTimeout(attempt, pollMs);
    timer.unref?.();
  };

  return {
    requestWhenIdle: () => {
      if (triggered || timer !== null) return;
      attempt();
    },
    restartNow: () => {
      clearTimer();
      if (triggered) return;
      triggered = true;
      options.relaunch("windows-gpu-software-rendering-now");
    },
    cancel: () => {
      clearTimer();
    },
  };
}

export interface WindowsGpuAppLike {
  readonly commandLine: {
    readonly appendSwitch: (switchName: string, value?: string) => void;
  };
  readonly disableHardwareAcceleration: () => void;
  readonly once: (event: string, listener: (...args: unknown[]) => void) => void;
  readonly on: (event: string, listener: (...args: unknown[]) => void) => void;
  readonly relaunch: (options?: { readonly args?: string[] }) => void;
  readonly quit: () => void;
}

export interface ConfigureWindowsGpuOptions {
  readonly ownsInstance: boolean;
  readonly platform: NodeJS.Platform;
  readonly argv?: string[];
  readonly disableGpuInSettings?: boolean;
  readonly electronApp?: WindowsGpuAppLike;
  readonly now?: () => number;
}

export interface WindowsGpuSoftwareRestart {
  readonly whenIdle: () => void;
  readonly now: () => void;
}

export interface WindowsGpuRecovery {
  readonly softwareSession: boolean;
  readonly onSoftwareRestart: (restart: WindowsGpuSoftwareRestart) => void;
  readonly setSessionEnding: (ending: boolean) => void;
}

let softwareRestartWanted = false;
let activeRecovery: WindowsGpuRecovery | null = null;

export function getActiveWindowsGpuRecovery(): WindowsGpuRecovery | null {
  return activeRecovery;
}

export function windowsGpuRelaunchArguments(): string[] {
  return softwareRestartWanted ? [SOFTWARE_SESSION_ARGUMENT] : [];
}

export function resetWindowsGpuRecoveryForTest(): void {
  softwareRestartWanted = false;
  activeRecovery = null;
}

function exitWindow(windowMs: number): (now: number) => number {
  const exits: number[] = [];
  return (now) => {
    while (exits.length > 0 && now - (exits[0] ?? now) >= windowMs) exits.shift();
    exits.push(now);
    return exits.length;
  };
}

export function configureWindowsGpu(options: ConfigureWindowsGpuOptions): WindowsGpuRecovery {
  const argv = options.argv ?? process.argv;
  const markerIndex = argv.indexOf(SOFTWARE_SESSION_ARGUMENT);
  if (markerIndex > 0) argv.splice(markerIndex, 1);
  const softwareSession = markerIndex > 0;
  let restart: WindowsGpuSoftwareRestart | null = null;
  let quitting = false;
  let sessionEnding = false;

  const recovery: WindowsGpuRecovery = {
    softwareSession,
    onSoftwareRestart(handlers) {
      restart = handlers;
      if (softwareRestartWanted) handlers.whenIdle();
    },
    setSessionEnding(ending) {
      sessionEnding = ending;
    },
  };
  activeRecovery = recovery;

  if (options.platform !== "win32") return recovery;

  const electronApp: WindowsGpuAppLike | null =
    options.electronApp ??
    (typeof Electron.app?.on === "function"
      ? (Electron.app as unknown as WindowsGpuAppLike)
      : null);
  if (!electronApp) return recovery;

  electronApp.commandLine.appendSwitch("disable-gpu-process-crash-limit");
  const onCpu = softwareSession || options.disableGpuInSettings === true;
  if (onCpu) {
    electronApp.disableHardwareAcceleration();
    electronApp.commandLine.appendSwitch("enable-unsafe-swiftshader");
  }
  if (!options.ownsInstance) return recovery;

  electronApp.once("before-quit", () => {
    quitting = true;
  });

  const nowFn = options.now ?? (() => performance.now());
  let recentExits = exitWindow(RESTART_LOOP_WINDOW_MS);
  const repeatedExits = exitWindow(REPEATED_FAILURE_WINDOW_MS);

  electronApp.on("child-process-gone", (_event, rawDetails) => {
    const details = rawDetails as { type?: unknown; reason?: unknown } | undefined;
    if (quitting || sessionEnding || details?.type !== "GPU" || details.reason === "clean-exit") {
      return;
    }
    const now = nowFn();
    const restartLoop = recentExits(now) >= RESTART_LOOP_LIMIT;
    const repeatedFailure = repeatedExits(now) >= REPEATED_FAILURE_LIMIT;

    if (onCpu && restartLoop) {
      quitting = true;
      electronApp.quit();
      return;
    }
    if (softwareRestartWanted && restartLoop && !onCpu) {
      quitting = true;
      if (restart) {
        restart.now();
        return;
      }
      electronApp.relaunch({ args: [...argv.slice(1), SOFTWARE_SESSION_ARGUMENT] });
      electronApp.quit();
      return;
    }
    if (onCpu || softwareRestartWanted || !(restartLoop || repeatedFailure)) {
      return;
    }
    softwareRestartWanted = true;
    recentExits = exitWindow(RESTART_LOOP_WINDOW_MS);
    restart?.whenIdle();
  });

  return recovery;
}
