// oxlint-disable effecttsgo/node-builtin-import -- Windows taskbar ICO generation and shortcut updates use fs/crypto directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type BrowserWindow, type NativeImage, shell } from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("windows-taskbar-icon");

const ICON_FOLDER = "taskbar-icons";
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;
const ICO_HEADER_BYTES = 6;
const ICO_ENTRY_BYTES = 16;

export interface WindowsTaskbarIconOptions {
  readonly icon: NativeImage | null;
  readonly appId: string;
  readonly executablePath: string;
  readonly userDataPath: string;
  readonly appDataPath: string;
  readonly desktopPath: string;
  readonly shortcutTokens?: readonly string[];
}

export interface WindowsTaskbarIdentity {
  readonly appId: string;
  readonly executablePath: string;
  readonly iconPath: string;
  readonly relaunchDisplayName?: string;
}

class WindowsTaskbarIconFailure extends Schema.TaggedError<WindowsTaskbarIconFailure>()(
  "WindowsTaskbarIconFailure",
  { cause: Schema.Defect() },
) {}

const taskbarIconIO = <A>(tryFn: () => Promise<A>) =>
  Effect.tryPromise({
    try: tryFn,
    catch: (cause) => new WindowsTaskbarIconFailure({ cause }),
  });

const taskbarIconSync = <A>(tryFn: () => A) =>
  Effect.try({
    try: tryFn,
    catch: (cause) => new WindowsTaskbarIconFailure({ cause }),
  });

export function encodeIco(
  frames: readonly { readonly size: number; readonly png: Buffer }[],
): Buffer {
  const directory = Buffer.alloc(ICO_HEADER_BYTES + ICO_ENTRY_BYTES * frames.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  frames.forEach(({ size, png }, index) => {
    const entry = ICO_HEADER_BYTES + index * ICO_ENTRY_BYTES;
    directory.writeUInt8(size % 256, entry);
    directory.writeUInt8(size % 256, entry + 1);
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([directory, ...frames.map((frame) => frame.png)]);
}

function icoFromImage(image: NativeImage): Buffer {
  return encodeIco(
    ICON_SIZES.map((size) => ({
      size,
      png: image.resize({ width: size, height: size, quality: "best" }).toPNG(),
    })),
  );
}

const writeIconFile = Effect.fn("WindowsTaskbarIcon.writeIconFile")(function* (
  folder: string,
  icon: NativeImage,
) {
  const bytes = yield* taskbarIconSync(() => icoFromImage(icon));
  const path = NodePath.join(
    folder,
    `${NodeCrypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.ico`,
  );
  if (yield* fileExists(path)) return path;
  const temporaryPath = `${path}.${process.pid}.tmp`;
  yield* taskbarIconIO(() => NodeFSP.mkdir(folder, { recursive: true }));
  yield* taskbarIconIO(() => NodeFSP.writeFile(temporaryPath, bytes));
  yield* taskbarIconIO(() => NodeFSP.rename(temporaryPath, path));
  return path;
});

function fileExists(path: string): Effect.Effect<boolean> {
  return taskbarIconIO(() => NodeFSP.access(path)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
}

function samePath(left: string, right: string): boolean {
  return NodePath.resolve(left).toLowerCase() === NodePath.resolve(right).toLowerCase();
}

function isInFolder(path: string | undefined, folder: string): boolean {
  if (!path) return false;
  const normalizedPath = NodePath.resolve(path).toLowerCase();
  const normalizedFolder = NodePath.resolve(folder).toLowerCase();
  return (
    normalizedPath.startsWith(`${normalizedFolder}\\`) ||
    normalizedPath.startsWith(`${normalizedFolder}/`)
  );
}

const DEFAULT_SHORTCUT_TOKENS = ["t3", "bud", "openbot"] as const;

function isMatchingShortcutName(
  name: string,
  tokens: readonly string[] = DEFAULT_SHORTCUT_TOKENS,
): boolean {
  const lowerName = name.toLowerCase();
  return lowerName.endsWith(".lnk") && tokens.some((token) => lowerName.includes(token));
}

function shortcutFolders(options: WindowsTaskbarIconOptions): string[] {
  return [
    NodePath.join(options.appDataPath, "Microsoft", "Windows", "Start Menu", "Programs"),
    options.desktopPath,
    NodePath.join(
      options.appDataPath,
      "Microsoft",
      "Internet Explorer",
      "Quick Launch",
      "User Pinned",
      "TaskBar",
    ),
  ];
}

const updateShortcutsIn = Effect.fn("WindowsTaskbarIcon.updateShortcutsIn")(function* (
  folder: string,
  options: WindowsTaskbarIconOptions,
  iconFolder: string,
  iconPath: string,
) {
  const names = yield* taskbarIconIO(() => NodeFSP.readdir(folder)).pipe(
    Effect.orElseSucceed((): string[] => []),
  );
  let failed = false;
  for (const name of names.filter((entry) =>
    isMatchingShortcutName(entry, options.shortcutTokens),
  )) {
    const path = NodePath.join(folder, name);
    const details = yield* taskbarIconSync(() => shell.readShortcutLink(path)).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (
      !details ||
      details.appUserModelId !== options.appId ||
      !samePath(details.target, options.executablePath)
    ) {
      continue;
    }
    if (options.icon === null && !isInFolder(details.icon, iconFolder)) continue;
    if (
      details.icon !== undefined &&
      samePath(details.icon, iconPath) &&
      (details.iconIndex ?? 0) === 0
    ) {
      continue;
    }
    const written = yield* taskbarIconSync(() =>
      shell.writeShortcutLink(path, "update", {
        target: details.target,
        icon: iconPath,
        iconIndex: 0,
      }),
    ).pipe(Effect.orElseSucceed(() => false));
    if (written) {
      yield* logInfo("Updated Windows shortcut icon", { path, iconPath });
    } else {
      failed = true;
      yield* logWarning("Unable to set Windows shortcut icon", { path });
    }
  }
  return failed;
});

function iconFileNames(folder: string): Effect.Effect<string[]> {
  return taskbarIconIO(() => NodeFSP.readdir(folder)).pipe(
    Effect.orElseSucceed((): string[] => []),
  );
}

const removeUnusedIconFiles = Effect.fn("WindowsTaskbarIcon.removeUnusedIconFiles")(function* (
  folder: string,
  keptPath: string | null,
) {
  for (const name of yield* iconFileNames(folder)) {
    const path = NodePath.join(folder, name);
    if (keptPath !== null && samePath(path, keptPath)) continue;
    yield* taskbarIconIO(() => NodeFSP.rm(path, { force: true })).pipe(Effect.ignore);
  }
});

export const applyWindowsTaskbarIcon = Effect.fn("WindowsTaskbarIcon.apply")(function* (
  options: WindowsTaskbarIconOptions,
) {
  const iconFolder = NodePath.join(options.userDataPath, ICON_FOLDER);
  const result = yield* Effect.result(
    Effect.gen(function* () {
      const iconPath =
        options.icon === null
          ? options.executablePath
          : yield* writeIconFile(iconFolder, options.icon);
      let failed = false;
      for (const folder of shortcutFolders(options)) {
        if (yield* updateShortcutsIn(folder, options, iconFolder, iconPath)) failed = true;
      }
      if (!failed) {
        yield* removeUnusedIconFiles(iconFolder, options.icon === null ? null : iconPath);
      }
      return iconPath;
    }),
  );
  if (result._tag === "Success") return result.success;
  yield* logWarning("Unable to set the Windows taskbar icon", {
    cause: String(result.failure.cause),
  });
  return null;
});

export function setWindowTaskbarIdentity(
  window: BrowserWindow,
  identity: WindowsTaskbarIdentity,
): void {
  if (window.isDestroyed()) return;
  try {
    window.setAppDetails({
      appIconPath: identity.iconPath,
      appIconIndex: 0,
      relaunchCommand: `"${identity.executablePath}"`,
      relaunchDisplayName: identity.relaunchDisplayName ?? "T3 Code",
    });
    window.setAppDetails({ appId: identity.appId });
  } catch (error) {
    Effect.runFork(
      logWarning("Unable to set window taskbar identity", {
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}
