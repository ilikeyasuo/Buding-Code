// oxlint-disable effecttsgo/node-builtin-import -- Linux XDG autostart manages ~/.config/autostart desktop entries directly.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

export class LoginItemFailure extends Schema.TaggedError<LoginItemFailure>()("LoginItemFailure", {
  cause: Schema.Defect(),
}) {}

export interface LoginItem {
  readonly read: () => Effect.Effect<boolean, LoginItemFailure>;
  readonly write: (enabled: boolean) => Effect.Effect<void, LoginItemFailure>;
  readonly refresh: () => Effect.Effect<void, LoginItemFailure>;
}

export interface CreateLoginItemOptions {
  readonly platform: NodeJS.Platform;
  readonly isPackaged: boolean;
  readonly isDevelopment: boolean;
  readonly appName: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly execPath?: string;
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

export function isEnabledAutostartEntry(contents: string): boolean {
  let group = "";
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) group = trimmed;
    else if (group === "[Desktop Entry]") {
      const [key, value] = trimmed.split("=", 2).map((part) => part.trim());
      if (
        (key === "Hidden" && value === "true") ||
        (key === "X-GNOME-Autostart-enabled" && value === "false")
      ) {
        return false;
      }
    }
  }
  return true;
}

export function desktopEntryExec(executablePath: string): string {
  if (/[\n\r]/.test(executablePath)) {
    throw new Error("The executable path contains a line break.");
  }
  const quoted = `"${executablePath.replace(/["`$\\]/g, (character) => `\\${character}`)}"`;
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

export function renderAutostartEntry(appName: string, executablePath: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${appName}`,
    `Exec=${desktopEntryExec(executablePath)}`,
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

function electronLoginItem(platform: NodeJS.Platform): LoginItem {
  return {
    read: () =>
      Effect.try({
        try: () => {
          const settings = Electron.app.getLoginItemSettings();
          return platform === "win32" ? settings.executableWillLaunchAtLogin : settings.openAtLogin;
        },
        catch: (cause) => new LoginItemFailure({ cause }),
      }),
    write: (enabled) =>
      Effect.try({
        try: () => Electron.app.setLoginItemSettings({ openAtLogin: enabled }),
        catch: (cause) => new LoginItemFailure({ cause }),
      }),
    refresh: () => Effect.void,
  };
}

export function createLinuxAutostartLoginItem(options: {
  readonly configHome: string;
  readonly fileName: string;
  readonly appName: string;
  readonly executablePath: string;
}): LoginItem {
  const targetPath = NodePath.join(options.configHome, "autostart", options.fileName);
  const read = () =>
    Effect.tryPromise({
      try: () =>
        NodeFSP.readFile(targetPath, "utf8").then(isEnabledAutostartEntry, (error: unknown) => {
          if (isMissingFileError(error)) return false;
          throw error;
        }),
      catch: (cause) => new LoginItemFailure({ cause }),
    });
  const create = () =>
    Effect.try({
      try: () => renderAutostartEntry(options.appName, options.executablePath),
      catch: (cause) => new LoginItemFailure({ cause }),
    }).pipe(
      Effect.flatMap((entry) =>
        Effect.tryPromise({
          try: async () => {
            await NodeFSP.mkdir(NodePath.dirname(targetPath), { recursive: true });
            const staging = `${targetPath}.${process.pid}.tmp`;
            await NodeFSP.writeFile(staging, entry, "utf8");
            await NodeFSP.rename(staging, targetPath);
          },
          catch: (cause) => new LoginItemFailure({ cause }),
        }),
      ),
    );
  const remove = () =>
    Effect.tryPromise({
      try: () => NodeFSP.rm(targetPath, { force: true }),
      catch: (cause) => new LoginItemFailure({ cause }),
    });
  return {
    read,
    write: (enabled) => (enabled ? create() : remove()),
    refresh: () => Effect.flatMap(read(), (enabled) => (enabled ? create() : Effect.void)),
  };
}

export function createLoginItem(options: CreateLoginItemOptions): LoginItem | null {
  if (!options.isPackaged) return null;
  if (options.platform !== "linux") return electronLoginItem(options.platform);
  const env = options.env ?? process.env;
  const configHome = env.XDG_CONFIG_HOME;
  return createLinuxAutostartLoginItem({
    configHome:
      configHome && NodePath.isAbsolute(configHome)
        ? configHome
        : NodePath.join(NodeOS.homedir(), ".config"),
    fileName: options.isDevelopment ? "bud-code-dev.desktop" : "bud-code.desktop",
    appName: options.appName,
    executablePath: env.APPIMAGE || options.execPath || process.execPath,
  });
}
