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

function execFileStdout(command: string, args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { timeout: EXEC_TIMEOUT_MS, maxBuffer: 512 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function normalizeSelectedText(raw: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  return trimmed.length > MAX_SELECTION_CHARS ? trimmed.slice(0, MAX_SELECTION_CHARS) : trimmed;
}

async function readMacSelectedText(): Promise<string> {
  const axScript = [
    'tell application "System Events"',
    "  set frontProc to first application process whose frontmost is true",
    "  try",
    '    set focusedEl to value of attribute "AXFocusedUIElement" of frontProc',
    '    set selText to value of attribute "AXSelectedText" of focusedEl',
    "    if selText is not missing value then return selText as text",
    "  end try",
    "end tell",
    'return ""',
  ].join("\n");
  const axResult = normalizeSelectedText(await execFileStdout("osascript", ["-e", axScript]));
  if (axResult.length > 0) return axResult;

  // Non-destructive clipboard copy fallback when Accessibility AXSelectedText is unavailable.
  const previousText = await Promise.resolve(Electron.clipboard.readText());
  sentinelSequence += 1;
  const sentinel = `__bud_sel_${sentinelSequence}__`;
  try {
    Electron.clipboard.writeText(sentinel);
    await execFileStdout("osascript", [
      "-e",
      'tell application "System Events" to keystroke "c" using {command down}',
    ]);
    await Effect.runPromise(Effect.sleep("90 millis"));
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

async function readLinuxSelectedText(): Promise<string> {
  const wl = normalizeSelectedText(await execFileStdout("wl-paste", ["--primary", "--no-newline"]));
  if (wl.length > 0) return wl;
  const xclip = normalizeSelectedText(
    await execFileStdout("xclip", ["-o", "-selection", "primary"]),
  );
  if (xclip.length > 0) return xclip;
  const xsel = normalizeSelectedText(await execFileStdout("xsel", ["-o", "-p"]));
  return xsel;
}

async function readWindowsSelectedText(): Promise<string> {
  const script = [
    "Add-Type -AssemblyName UIAutomationClient",
    "$el = [System.Windows.Automation.AutomationElement]::FocusedElement",
    "if ($el -ne $null) {",
    "  $pat = $null",
    "  if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pat)) {",
    "    $sel = $pat.GetSelection()",
    "    if ($sel.Length -gt 0) { Write-Output ($sel[0].GetText(12000)); exit 0 }",
    "  }",
    "}",
  ].join("\n");
  return normalizeSelectedText(
    await execFileStdout("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]),
  );
}

async function readSelectedTextForPlatform(platform: NodeJS.Platform): Promise<string> {
  if (platform === "darwin") return readMacSelectedText();
  if (platform === "linux") return readLinuxSelectedText();
  if (platform === "win32") return readWindowsSelectedText();
  return "";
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

  try {
    const ok = Electron.globalShortcut.register(normalizedAccelerator, () => {
      const focusedWindow = Electron.BrowserWindow.getFocusedWindow();
      if (focusedWindow && !focusedWindow.isDestroyed()) {
        triggerCallback?.({ text: "", fromFocusedApp: true });
        return;
      }
      void readSelectedTextForPlatform(platform).then((text) => {
        triggerCallback?.({ text, fromFocusedApp: false });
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
  unregisterSelectionSpeechShortcut();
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
