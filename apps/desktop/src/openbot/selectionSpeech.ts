// oxlint-disable effecttsgo/node-builtin-import -- Desktop main-process selection reader invokes OS accessibility/selection helpers directly.

import * as NodeChildProcess from "node:child_process";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const SELECTION_SPEECH_STATE_FILE = "selection-speech.json";
const MAX_SELECTION_CHARS = 12_000;
const EXEC_TIMEOUT_MS = 2_000;
let sentinelSequence = 0;

const DEFAULT_SELECTION_SPEECH_ACCELERATOR = "CommandOrControl+Shift+R";

const SECRET_LABEL =
  "[A-Za-z0-9_.-]{0,64}(?:password|passwd|passphrase|secret|token|credential|authorization|cookie|api[_-]?key|private[_-]?key|signing[_-]?key)[A-Za-z0-9_.-]{0,64}";
const BEARER_SECRET = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const AUTH_HEADER_SECRET =
  /(authorization["']?\s*[=:]+\s*)[A-Za-z][A-Za-z0-9_-]{0,31}\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(["']?(?:${SECRET_LABEL})["']?\s*[=:]+\s*)(\[redacted\]|"[^"]*"|'[^']*'|[^\s,;)}\]]+)`,
  "giu",
);
const KNOWN_SECRET_PREFIXES =
  /(^|[^A-Za-z0-9_-])(?:(?:sk-ant|sk-|sk_|xai-|ghp_|gho_|ghu_|ghr_|ghs_|github_pat_|AKIA|xox[abeoprs]-|xapp-|glpat-|rk_live_|rk_test_)[A-Za-z0-9._-]{8,}|whsec_[A-Za-z0-9+/=._-]{8,}|AIza[A-Za-z0-9_-]{30,}|(?:npm|hf|gsk)_[A-Za-z0-9]{30,}|ASIA[A-Z0-9]{16}(?![A-Za-z0-9])|ya29\.[A-Za-z0-9_-]{20,}|oba1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|1\/\/0[A-Za-z0-9_-]{20,}|GOCSPX-[A-Za-z0-9_-]{20,}|(?:bot)?\d{6,12}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-]))/g;
const WEBHOOK_URL_SECRET =
  /(https:\/\/(?:hooks\.slack\.com\/(?:services|workflows|triggers)\/|(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/))(?!\[redacted\])[^\s"'<>?#)\]]+/giu;
const JSON_WEB_TOKEN =
  /(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const PEM_PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|(?:\\[rn]|\s)*[A-Za-z0-9+/=]{16,}[\s\S]*$)/gu;
const URL_PASSWORD =
  /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/?#@[\]"'<>]{0,256}:)[^\s/?#@"'<>]{1,256}(?=@)/giu;
const QUERY_SECRET =
  /([?&](?:key|code|ticket|sig|token)=)(?!\[redacted\])(?=[^&#\s"'<>)\]]{0,256}\d)[^&#\s"'<>)\]]{8,}/giu;

export function redactSelectionSecrets(value: string): string {
  return value
    .replace(PEM_PRIVATE_KEY, "[redacted]")
    .replace(WEBHOOK_URL_SECRET, "$1[redacted]")
    .replace(URL_PASSWORD, "$1[redacted]")
    .replace(QUERY_SECRET, "$1[redacted]")
    .replace(AUTH_HEADER_SECRET, "$1[redacted]")
    .replace(BEARER_SECRET, "Bearer [redacted]")
    .replace(CREDENTIAL_ASSIGNMENT, "$1[redacted]")
    .replace(KNOWN_SECRET_PREFIXES, "$1[redacted]")
    .replace(JSON_WEB_TOKEN, "$1[redacted]");
}

export interface SelectionSpeechConfig {
  readonly enabled: boolean;
  readonly accelerator: string | null;
}

export interface SelectionSpeechState extends SelectionSpeechConfig {
  readonly registered: boolean;
}

export interface SelectionSpeechTriggerPayload {
  readonly text: string;
  readonly fromFocusedApp: boolean;
}

const SelectionSpeechConfigSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    accelerator: Schema.NullOr(Schema.String),
  }),
);
const decodeConfig = Schema.decodeEffect(SelectionSpeechConfigSchema);
const encodeConfig = Schema.encodeEffect(SelectionSpeechConfigSchema);

const { logWarning: logSelectionSpeechWarning } = makeComponentLogger("desktop-selection-speech");

let currentConfig: SelectionSpeechConfig = {
  enabled: false,
  accelerator: DEFAULT_SELECTION_SPEECH_ACCELERATOR,
};
let registeredAccelerator: string | null = null;
let triggerCallback: ((payload: SelectionSpeechTriggerPayload) => void) | null = null;
let activeReadAbort: AbortController | null = null;
const suspendedReasons = new Set<"lock" | "sleep">();
let powerListenersDetach: (() => void) | null = null;

function execFileStdout(
  command: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = NodeChildProcess.execFile(
      command,
      [...args],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 512 * 1024, signal },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
    const onAbort = () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
      resolve(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("exit", () => {
      signal?.removeEventListener("abort", onAbort);
    });
  });
}

function normalizeSelectedText(raw: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  const redacted = redactSelectionSecrets(trimmed);
  return redacted.length > MAX_SELECTION_CHARS ? redacted.slice(0, MAX_SELECTION_CHARS) : redacted;
}

async function isMacFocusedElementSecure(signal?: AbortSignal): Promise<boolean> {
  const script = [
    'tell application "System Events"',
    "  set frontProc to first application process whose frontmost is true",
    "  try",
    '    set focusedEl to value of attribute "AXFocusedUIElement" of frontProc',
    '    set subroleVal to value of attribute "AXSubrole" of focusedEl',
    '    if subroleVal is "AXSecureTextField" then return "SECURE"',
    "  end try",
    "end tell",
    'return ""',
  ].join("\n");
  const result = await execFileStdout("osascript", ["-e", script], signal);
  return result?.trim() === "SECURE";
}

async function readMacSelectedText(signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return "";
  try {
    if (
      typeof Electron.systemPreferences?.isTrustedAccessibilityClient === "function" &&
      !Electron.systemPreferences.isTrustedAccessibilityClient(false)
    ) {
      return "";
    }
  } catch {
    // Continue if Accessibility check is unavailable in mocked environments.
  }
  if (await isMacFocusedElementSecure(signal)) return "";
  if (signal?.aborted) return "";

  const axScript = [
    'tell application "System Events"',
    "  set frontProc to first application process whose frontmost is true",
    "  try",
    '    set focusedEl to value of attribute "AXFocusedUIElement" of frontProc',
    "    try",
    '      if (value of attribute "AXSubrole" of focusedEl) is "AXSecureTextField" then return ""',
    "    end try",
    '    set selText to value of attribute "AXSelectedText" of focusedEl',
    "    if selText is not missing value then return selText as text",
    "  end try",
    "end tell",
    'return ""',
  ].join("\n");
  const axResult = normalizeSelectedText(
    await execFileStdout("osascript", ["-e", axScript], signal),
  );
  if (axResult.length > 0 || signal?.aborted) return axResult;

  // Non-destructive clipboard copy fallback when Accessibility AXSelectedText is unavailable.
  const previousText = await Promise.resolve(Electron.clipboard.readText());
  sentinelSequence += 1;
  const sentinel = `__bud_sel_${sentinelSequence}__`;
  try {
    Electron.clipboard.writeText(sentinel);
    await execFileStdout(
      "osascript",
      ["-e", 'tell application "System Events" to keystroke "c" using {command down}'],
      signal,
    );
    if (signal?.aborted) return "";
    await Effect.runPromise(Effect.sleep("90 millis"), { signal }).catch(() => undefined);
    if (signal?.aborted) return "";
    const copied = await Promise.resolve(Electron.clipboard.readText());
    if (copied && copied !== sentinel) {
      return normalizeSelectedText(copied);
    }
    return "";
  } catch {
    return "";
  } finally {
    try {
      const latest = await Promise.resolve(Electron.clipboard.readText());
      if (latest !== previousText) {
        Electron.clipboard.writeText(previousText);
      }
    } catch {
      // Ignore clipboard restore failures.
    }
  }
}

async function readLinuxSelectedText(signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return "";
  const wl = normalizeSelectedText(
    await execFileStdout("wl-paste", ["--primary", "--no-newline"], signal),
  );
  if (wl.length > 0 || signal?.aborted) return wl;
  const xclip = normalizeSelectedText(
    await execFileStdout("xclip", ["-o", "-selection", "primary"], signal),
  );
  if (xclip.length > 0 || signal?.aborted) return xclip;
  return normalizeSelectedText(await execFileStdout("xsel", ["-o", "-p"], signal));
}

async function readWindowsSelectedText(signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return "";
  const script = [
    "Add-Type -AssemblyName UIAutomationClient",
    "$el = [System.Windows.Automation.AutomationElement]::FocusedElement",
    "if ($el -ne $null -and -not $el.Current.IsPassword) {",
    "  $pat = $null",
    "  if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pat)) {",
    "    $sel = $pat.GetSelection()",
    "    if ($sel.Length -gt 0) { Write-Output ($sel[0].GetText(12000)); exit 0 }",
    "  }",
    "}",
  ].join("\n");
  return normalizeSelectedText(
    await execFileStdout(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      signal,
    ),
  );
}

async function readSelectedTextForPlatform(
  platform: NodeJS.Platform,
  signal?: AbortSignal,
): Promise<string> {
  if (platform === "darwin") return readMacSelectedText(signal);
  if (platform === "linux") return readLinuxSelectedText(signal);
  if (platform === "win32") return readWindowsSelectedText(signal);
  return "";
}

function cancelActiveSelectionRead(): boolean {
  const controller = activeReadAbort;
  activeReadAbort = null;
  if (!controller) return false;
  controller.abort();
  return true;
}

function attachPowerLifecycleListeners(): void {
  if (powerListenersDetach || typeof Electron.powerMonitor?.on !== "function") return;
  const onLock = () => {
    suspendedReasons.add("lock");
    cancelActiveSelectionRead();
  };
  const onUnlock = () => {
    suspendedReasons.delete("lock");
  };
  const onSuspend = () => {
    suspendedReasons.add("sleep");
    cancelActiveSelectionRead();
  };
  const onResume = () => {
    suspendedReasons.delete("sleep");
  };
  Electron.powerMonitor.on("lock-screen", onLock);
  Electron.powerMonitor.on("unlock-screen", onUnlock);
  Electron.powerMonitor.on("suspend", onSuspend);
  Electron.powerMonitor.on("resume", onResume);
  powerListenersDetach = () => {
    Electron.powerMonitor.removeListener("lock-screen", onLock);
    Electron.powerMonitor.removeListener("unlock-screen", onUnlock);
    Electron.powerMonitor.removeListener("suspend", onSuspend);
    Electron.powerMonitor.removeListener("resume", onResume);
    powerListenersDetach = null;
  };
}

function unregisterSelectionSpeechShortcut(): void {
  if (!registeredAccelerator) return;
  try {
    if (typeof Electron.globalShortcut?.unregister === "function") {
      Electron.globalShortcut.unregister(registeredAccelerator);
    }
  } catch {
    // Ignore globalShortcut cleanup errors during shutdown or tests.
  }
  registeredAccelerator = null;
}

export function getSelectionSpeechState(): SelectionSpeechState {
  return {
    enabled: currentConfig.enabled,
    accelerator: currentConfig.accelerator,
    registered: registeredAccelerator !== null,
  };
}

export function applySelectionSpeechShortcut(
  config: SelectionSpeechConfig,
  platform: NodeJS.Platform,
  onTrigger: (payload: SelectionSpeechTriggerPayload) => void,
): SelectionSpeechState {
  cancelActiveSelectionRead();
  unregisterSelectionSpeechShortcut();
  triggerCallback = onTrigger;

  const trimmed = config.accelerator?.trim() ?? "";
  const normalizedAccelerator = trimmed.length > 0 ? trimmed : null;
  currentConfig = {
    enabled: config.enabled,
    accelerator: normalizedAccelerator,
  };

  if (!currentConfig.enabled || !normalizedAccelerator) {
    return getSelectionSpeechState();
  }

  if (typeof Electron.globalShortcut?.register !== "function") {
    return getSelectionSpeechState();
  }

  attachPowerLifecycleListeners();

  try {
    const ok = Electron.globalShortcut.register(normalizedAccelerator, () => {
      if (suspendedReasons.size > 0) return;
      // Pressing the shortcut while an OS selection read is already in flight cancels it cleanly.
      if (cancelActiveSelectionRead()) return;
      const focusedWindow = Electron.BrowserWindow.getFocusedWindow();
      if (focusedWindow && !focusedWindow.isDestroyed()) {
        triggerCallback?.({ text: "", fromFocusedApp: true });
        return;
      }
      const controller = new AbortController();
      activeReadAbort = controller;
      void readSelectedTextForPlatform(platform, controller.signal)
        .then((text) => {
          if (activeReadAbort === controller) {
            activeReadAbort = null;
          }
          if (controller.signal.aborted) return;
          triggerCallback?.({ text, fromFocusedApp: false });
        })
        .catch(() => {
          if (activeReadAbort === controller) {
            activeReadAbort = null;
          }
        });
    });
    if (ok) {
      registeredAccelerator = normalizedAccelerator;
    }
  } catch {
    registeredAccelerator = null;
  }

  return getSelectionSpeechState();
}

export function disposeSelectionSpeech(): void {
  cancelActiveSelectionRead();
  unregisterSelectionSpeechShortcut();
  powerListenersDetach?.();
  suspendedReasons.clear();
  triggerCallback = null;
}

export const readSelectionSpeechConfig = Effect.fn("desktop.selectionSpeech.readConfig")(function* (
  stateDir: string,
): Effect.fn.Return<SelectionSpeechConfig, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = path.join(stateDir, SELECTION_SPEECH_STATE_FILE);
  return yield* fileSystem.readFileString(configPath).pipe(
    Effect.flatMap((raw) => decodeConfig(raw)),
    Effect.orElseSucceed(() => ({
      enabled: false,
      accelerator: DEFAULT_SELECTION_SPEECH_ACCELERATOR,
    })),
  );
});

export const writeSelectionSpeechConfig = Effect.fn("desktop.selectionSpeech.writeConfig")(
  function* (
    stateDir: string,
    config: SelectionSpeechConfig,
  ): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configPath = path.join(stateDir, SELECTION_SPEECH_STATE_FILE);
    yield* Effect.gen(function* () {
      const encoded = yield* encodeConfig(config);
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(configPath, `${encoded}\n`);
    }).pipe(
      Effect.catch((error) =>
        logSelectionSpeechWarning("failed to persist selection speech config", {
          configPath,
          error: String(error),
        }),
      ),
    );
  },
);
