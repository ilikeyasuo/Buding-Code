// oxlint-disable effecttsgo/node-builtin-import -- External browser discovery and launching invokes OS commands directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type {
  DesktopExternalLinkBrowser,
  DesktopExternalLinkBrowsers,
  DesktopExternalLinkPreference,
} from "@t3tools/contracts/ipc";
import { DesktopExternalLinkPreferenceSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { makeComponentLogger } from "../app/DesktopObservability.ts";
import { m } from "../i18n/messages.ts";

const EXTERNAL_LINK_STATE_FILE = "openbot-external-link.json";
const { logWarning } = makeComponentLogger("desktop-external-links");

const ExternalLinkPreferenceJson = Schema.fromJsonString(DesktopExternalLinkPreferenceSchema);
const decodePreference = Schema.decodeEffect(ExternalLinkPreferenceJson);
const encodePreference = Schema.encodeEffect(ExternalLinkPreferenceJson);

const DEFAULT_EXTERNAL_LINK_PREFERENCE: DesktopExternalLinkPreference = {
  target: { kind: "default" },
};

class ExternalLinkFailure extends Schema.TaggedError<ExternalLinkFailure>()("ExternalLinkFailure", {
  cause: Schema.Defect(),
}) {}

const MAC_CHROME_APP = "Google Chrome";
const LINUX_CHROME_PROGRAMS = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
];
const WINDOWS_CHROME_APP_PATH_KEYS = ["HKCU", "HKLM"].map(
  (hive) => `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe`,
);
const REGISTRY_QUERY_TIMEOUT_MS = 5_000;
const LINUX_START_FAILURE_WAIT_MS = 3_000;
const XDG_OPEN_ENV = { MM_NOTTTY: "1" };

const MAC_BROWSERS_SCRIPT = `
ObjC.import("AppKit");
const workspace = $.NSWorkspace.sharedWorkspace;
const page = $.NSURL.URLWithString("https://example.com");
const files = $.NSFileManager.defaultManager;
const browser = (url) => ({ name: files.displayNameAtPath(url.path).js, path: url.path.js });
const found = workspace.URLsForApplicationsToOpenURL(page);
const browsers = [];
for (let index = 0; index < found.count; index += 1) browsers.push(browser(found.objectAtIndex(index)));
const current = workspace.URLForApplicationToOpenURL(page);
JSON.stringify({ defaultBrowser: current.isNil() ? null : browser(current), browsers });
`;

function webPage(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
}

export function isSafeMailtoUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  if (parsed.protocol !== "mailto:") return false;
  // Reject control characters or line breaks in mailto targets.
  return !/[\u0000-\u001f\u007f]/u.test(url);
}

function commandWords(command: string): string[] {
  if (NodeFS.existsSync(command)) return [command];
  return Array.from(command.matchAll(/"([^"]*)"|[^\s"]+/g), (match) => match[1] ?? match[0]);
}

function programOf(command: string): string {
  return commandWords(command)[0] ?? command;
}

export function externalLinkAppName(targetPath: string): string {
  const trimmed = targetPath.trim().replace(/[\\/]+$/u, "");
  const base = NodePath.basename(trimmed.replaceAll("\\", "/"));
  return base.replace(/\.(?:app|exe|cmd|bat)$/iu, "") || trimmed;
}

export interface DesktopExternalLinkFallback {
  readonly name: string;
}

export async function chooseExternalLinkApp(options: {
  readonly platform: NodeJS.Platform;
  readonly parentWindow?: Electron.BrowserWindow | null;
}): Promise<DesktopExternalLinkBrowser | null> {
  if (typeof Electron.dialog?.showOpenDialog !== "function") {
    return null;
  }
  const dialogOptions: Electron.OpenDialogOptions = {
    title: m(msg("Choose browser or application")),
    properties: ["openFile"],
    ...(options.platform === "darwin"
      ? {
          defaultPath: "/Applications",
          filters: [{ name: m(msg("Applications")), extensions: ["app"] }],
        }
      : options.platform === "win32"
        ? {
            filters: [{ name: m(msg("Applications")), extensions: ["exe", "cmd", "bat"] }],
          }
        : {}),
  };
  const parent =
    options.parentWindow && !options.parentWindow.isDestroyed() ? options.parentWindow : null;
  const result = parent
    ? await Electron.dialog.showOpenDialog(parent, dialogOptions)
    : await Electron.dialog.showOpenDialog(dialogOptions);
  const selectedPath = result.canceled ? undefined : result.filePaths[0];
  return selectedPath ? { name: externalLinkAppName(selectedPath), path: selectedPath } : null;
}

function windowsSystemTool(tool: string): string {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return NodePath.win32.join(root, "System32", tool);
}

function findLinuxProgram(names: readonly string[]): string | null {
  const folders = (process.env.PATH ?? "").split(NodePath.delimiter).filter(Boolean);
  for (const name of names) {
    for (const folder of folders) {
      const candidate = NodePath.join(folder, name);
      if (NodeFS.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function readRegistryDefaultValue(key: string): Effect.Effect<string | null, ExternalLinkFailure> {
  return Effect.tryPromise({
    try: () =>
      new Promise<string | null>((resolve, reject) => {
        NodeChildProcess.execFile(
          windowsSystemTool("reg.exe"),
          ["query", key, "/ve"],
          { timeout: REGISTRY_QUERY_TIMEOUT_MS, windowsHide: true },
          (error, stdout) => {
            if (error) return reject(error);
            const value = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(stdout)?.[1];
            resolve(value ? value.replace(/^"(.*)"$/, "$1") : null);
          },
        );
      }),
    catch: (cause) => new ExternalLinkFailure({ cause }),
  });
}

function findChrome(platform: NodeJS.Platform): Effect.Effect<string | null> {
  if (platform === "darwin") return Effect.succeed(MAC_CHROME_APP);
  if (platform === "linux") return Effect.sync(() => findLinuxProgram(LINUX_CHROME_PROGRAMS));
  if (platform !== "win32") return Effect.succeed(null);
  return Effect.gen(function* () {
    for (const key of WINDOWS_CHROME_APP_PATH_KEYS) {
      const found = yield* Effect.result(readRegistryDefaultValue(key));
      if (Result.isSuccess(found) && found.success && NodeFS.existsSync(found.success)) {
        return found.success;
      }
    }
    return null;
  });
}

function startProgram(
  program: string,
  args: readonly string[],
  watchExit: boolean,
  env: Record<string, string> = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn(program, [...args], {
      shell: false,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, ...env },
    });
    child.once("error", reject);
    child.once("spawn", () => {
      if (!watchExit) {
        child.unref();
        resolve();
        return;
      }
      const stopped = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(running);
        if (code === 0) resolve();
        else reject(new Error(`${program} stopped with ${signal ?? `exit code ${code}`}.`));
      };
      // oxlint-disable-next-line effecttsgo/global-timers -- Brief startup verification window matching OpenBot.
      const running = setTimeout(() => {
        child.removeListener("exit", stopped);
        child.unref();
        resolve();
      }, LINUX_START_FAILURE_WAIT_MS);
      child.once("exit", stopped);
    });
  });
}

function openWithXdg(target: string): Promise<void> {
  return startProgram("xdg-open", [target], true, XDG_OPEN_ENV);
}

function launchApp(
  platform: NodeJS.Platform,
  appPath: string,
  page: string,
): Effect.Effect<void, ExternalLinkFailure> {
  return Effect.tryPromise({
    try: () => {
      if (platform === "darwin") {
        return new Promise<void>((resolve, reject) => {
          NodeChildProcess.execFile("open", ["-a", appPath, page], (error) =>
            error ? reject(error) : resolve(),
          );
        });
      }
      const [program = appPath, ...options] = commandWords(appPath);
      return startProgram(program, [...options, page], platform === "linux");
    },
    catch: (cause) => new ExternalLinkFailure({ cause }),
  });
}

export function decodeMacBrowsers(value: unknown): DesktopExternalLinkBrowsers {
  if (typeof value !== "object" || value === null || !("browsers" in value)) {
    throw new Error("Invalid browser list.");
  }
  const record = value as { browsers?: unknown; defaultBrowser?: unknown };
  if (!Array.isArray(record.browsers)) throw new Error("Invalid browser list.");
  const decode = (item: unknown): DesktopExternalLinkBrowser | null => {
    if (typeof item !== "object" || item === null) return null;
    const entry = item as { name?: unknown; path?: unknown };
    return typeof entry.name === "string" && typeof entry.path === "string"
      ? { name: entry.name.replace(/\.app$/, ""), path: entry.path }
      : null;
  };
  const bundleEnd = process.execPath.indexOf(".app/");
  const ownBundle = bundleEnd === -1 ? null : process.execPath.slice(0, bundleEnd + 4);
  const installed = (appPath: string) =>
    !appPath.startsWith("/Volumes/") && !appPath.includes("/.") && appPath !== ownBundle;
  const byName = new Map<string, DesktopExternalLinkBrowser>();
  for (const item of record.browsers) {
    const browser = decode(item);
    if (browser && installed(browser.path) && !byName.has(browser.name)) {
      byName.set(browser.name, browser);
    }
  }
  const browsers = [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
  return { defaultBrowser: decode(record.defaultBrowser), browsers };
}

export const listMacBrowsers = Effect.fn("desktop.externalLinks.listMacBrowsers")(function* (
  platform: NodeJS.Platform,
): Effect.fn.Return<DesktopExternalLinkBrowsers> {
  if (platform !== "darwin") {
    return { defaultBrowser: null, browsers: [] };
  }
  const listed = yield* Effect.result(
    Effect.tryPromise({
      try: () =>
        new Promise<DesktopExternalLinkBrowsers>((resolve, reject) => {
          NodeChildProcess.execFile(
            "osascript",
            ["-l", "JavaScript", "-e", MAC_BROWSERS_SCRIPT],
            { timeout: 10_000 },
            (error, stdout) => {
              if (error) return reject(error);
              try {
                resolve(decodeMacBrowsers(JSON.parse(stdout)));
              } catch (cause) {
                reject(cause);
              }
            },
          );
        }),
      catch: (cause) => new ExternalLinkFailure({ cause }),
    }),
  );
  if (Result.isSuccess(listed)) return listed.success;
  yield* logWarning("The list of browsers did not load.", {
    cause: String(listed.failure.cause),
  });
  return { defaultBrowser: null, browsers: [] };
});

export const readExternalLinkPreference = Effect.fn("desktop.externalLinks.readPreference")(
  function* (
    stateDir: string,
  ): Effect.fn.Return<DesktopExternalLinkPreference, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const preferencePath = path.join(stateDir, EXTERNAL_LINK_STATE_FILE);
    return yield* fileSystem.readFileString(preferencePath).pipe(
      Effect.flatMap((raw) => decodePreference(raw)),
      Effect.orElseSucceed(() => DEFAULT_EXTERNAL_LINK_PREFERENCE),
    );
  },
);

export const writeExternalLinkPreference = Effect.fn("desktop.externalLinks.writePreference")(
  function* (
    stateDir: string,
    preference: DesktopExternalLinkPreference,
  ): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const preferencePath = path.join(stateDir, EXTERNAL_LINK_STATE_FILE);
    yield* Effect.gen(function* () {
      const encoded = yield* encodePreference(preference);
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      yield* fileSystem.writeFileString(preferencePath, `${encoded}\n`);
    }).pipe(
      Effect.catch((error) =>
        logWarning("failed to persist external link preference", {
          preferencePath,
          error: String(error),
        }),
      ),
    );
  },
);

let cachedPreference: DesktopExternalLinkPreference = DEFAULT_EXTERNAL_LINK_PREFERENCE;

export function getExternalLinkPreferenceCache(): DesktopExternalLinkPreference {
  return cachedPreference;
}

export function setExternalLinkPreferenceCache(preference: DesktopExternalLinkPreference): void {
  cachedPreference = preference;
}

export const openExternalWithPreference = Effect.fn("desktop.externalLinks.open")(function* (
  url: string,
  options: {
    readonly platform: NodeJS.Platform;
    readonly preference?: DesktopExternalLinkPreference;
    readonly openDefault?: (targetUrl: string) => Promise<void>;
    readonly openDefaultEffect?: (targetUrl: string) => Effect.Effect<boolean>;
    readonly preferChrome?: boolean;
    readonly onFallback?: (fallback: DesktopExternalLinkFallback) => void;
  },
): Effect.fn.Return<boolean> {
  const preference = options.preference ?? cachedPreference;
  const page = webPage(url);
  const mailto = !page && isSafeMailtoUrl(url);
  let fallbackAppName: string | null = null;

  if (preference.target.kind === "app" && page) {
    const launched = yield* Effect.result(
      launchApp(options.platform, preference.target.path, page),
    );
    if (Result.isSuccess(launched)) return true;
    yield* logWarning("Chosen browser failed to launch; falling back to system default.", {
      path: preference.target.path,
      cause: String(launched.failure.cause),
    });
    fallbackAppName = externalLinkAppName(
      options.platform === "darwin" ? preference.target.path : programOf(preference.target.path),
    );
  } else if (options.preferChrome && page) {
    const chrome = yield* findChrome(options.platform);
    if (chrome) {
      const launched = yield* Effect.result(launchApp(options.platform, chrome, page));
      if (Result.isSuccess(launched)) return true;
    }
  }

  if (mailto) {
    const openedMailto = yield* Effect.result(
      Effect.tryPromise({
        try: () =>
          (options.openDefault ?? ((targetUrl) => Electron.shell.openExternal(targetUrl)))(url),
        catch: (cause) => new ExternalLinkFailure({ cause }),
      }),
    );
    return Result.isSuccess(openedMailto);
  }

  if ((options.platform !== "linux" || !page) && options.openDefaultEffect) {
    const ok = yield* options.openDefaultEffect(url);
    if (ok && fallbackAppName) {
      options.onFallback?.({ name: fallbackAppName });
    }
    return ok;
  }

  const openDefault = () =>
    options.platform === "linux" && page
      ? openWithXdg(page)
      : (options.openDefault ?? ((targetUrl) => Electron.shell.openExternal(targetUrl)))(url);

  const fallback = yield* Effect.result(
    Effect.tryPromise({
      try: openDefault,
      catch: (cause) => new ExternalLinkFailure({ cause }),
    }),
  );
  if (Result.isSuccess(fallback) && fallbackAppName) {
    options.onFallback?.({ name: fallbackAppName });
  }
  return Result.isSuccess(fallback);
});
