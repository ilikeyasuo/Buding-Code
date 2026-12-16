// oxlint-disable effecttsgo/node-builtin-import -- Host desktop capture and macOS AppleScript automation require node:child_process.
import * as NodeChildProcess from "node:child_process";
import {
  OpenBotChannelError,
  type OpenBotComputerUseAction,
  type OpenBotComputerUseResult,
  type OpenBotComputerUseSnapshot,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface StoredComputerUseSettings {
  readonly enabled: boolean;
  readonly allowScreenCapture: boolean;
  readonly allowInputControl: boolean;
}

export type DesktopControlCommand =
  | { readonly kind: "activateApp"; readonly app: string }
  | { readonly kind: "typeText"; readonly text: string }
  | { readonly kind: "keystroke"; readonly key: string; readonly modifiers?: readonly string[] };

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const execFileAsync = (
  file: string,
  args: readonly string[],
  timeoutMs = 10_000,
): Effect.Effect<string, OpenBotChannelError> =>
  Effect.callback<string, OpenBotChannelError>((resume) => {
    const child = NodeChildProcess.execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          resume(
            Effect.fail(refused(stderr?.trim() || error.message || `Command ${file} failed.`)),
          );
          return;
        }
        resume(Effect.succeed(stdout ?? ""));
      },
    );
    return Effect.sync(() => {
      child.kill();
    });
  });

const escapeAppleScriptString = (value: string) =>
  value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"').replace(/\r|\n/gu, " ");

const MODIFIER_MAP: Readonly<Record<string, string>> = {
  command: "command down",
  cmd: "command down",
  shift: "shift down",
  option: "option down",
  alt: "option down",
  control: "control down",
  ctrl: "control down",
};

export const makeBotComputerUse = Effect.fn("OpenBot.computerUse")(function* (
  stateDir: string,
  changed: () => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const filePath = path.join(stateDir, "openbot-computer-use.json");
  const capturesDir = path.join(stateDir, "openbot-captures");
  const lock = Semaphore.makeUnsafe(1);

  const platform = yield* HostProcess.Platform;
  const supported = platform === "darwin" || platform === "linux";

  let settings: StoredComputerUseSettings = {
    enabled: false,
    allowScreenCapture: false,
    allowInputControl: false,
  };

  if (yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => parseJsonUnknown(raw) as Partial<StoredComputerUseSettings>,
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (parsed) {
        settings = {
          enabled: parsed.enabled === true,
          allowScreenCapture: parsed.allowScreenCapture === true,
          allowInputControl: parsed.allowInputControl === true,
        };
      }
    }
  }

  const persist = Effect.fn("OpenBot.computerUsePersist")(function* (
    next: StoredComputerUseSettings,
  ) {
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, encodeJsonUnknown(next));
    settings = next;
  });

  const snapshot = (): OpenBotComputerUseSnapshot => ({
    enabled: settings.enabled,
    platform,
    supported,
    allowScreenCapture: settings.allowScreenCapture,
    allowInputControl: settings.allowInputControl,
  });

  const captureScreen = Effect.fn("OpenBot.computerUseCapture")(function* () {
    if (!settings.enabled || !settings.allowScreenCapture) {
      return yield* refused(
        "Screen capture is disabled. Enable Computer Use & Screen Capture in Settings → Bots.",
      );
    }
    if (!supported) {
      return yield* refused(`Screen capture is not supported on ${platform}.`);
    }
    yield* fs
      .makeDirectory(capturesDir, { recursive: true })
      .pipe(Effect.mapError(() => refused("Could not create screenshot directory.")));
    const fileName = `capture-${(yield* random.uuidV4()).slice(0, 12)}.png`;
    const outPath = path.join(capturesDir, fileName);
    if (platform === "darwin") {
      yield* execFileAsync("/usr/sbin/screencapture", ["-x", outPath]);
    } else {
      yield* execFileAsync("gnome-screenshot", ["-f", outPath]);
    }
    const bytes = yield* fs
      .readFile(outPath)
      .pipe(Effect.mapError(() => refused("Could not read captured screenshot.")));
    return {
      mimeType: "image/png",
      dataBase64: Buffer.from(bytes).toString("base64"),
      path: outPath,
    };
  });

  const listWindows = Effect.fn("OpenBot.computerUseWindows")(function* () {
    if (!settings.enabled) {
      return yield* refused("Computer Use is disabled. Enable it in Settings → Bots.");
    }
    if (platform !== "darwin") {
      return { apps: [] as string[], frontmost: null as string | null };
    }
    const appsRaw = yield* execFileAsync("/usr/bin/osascript", [
      "-e",
      'tell application "System Events" to get name of every application process whose background only is false',
    ]);
    const frontRaw = yield* execFileAsync("/usr/bin/osascript", [
      "-e",
      'tell application "System Events" to get name of first application process whose frontmost is true',
    ]).pipe(Effect.orElseSucceed(() => ""));
    const apps = appsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const frontmost = frontRaw.trim() || null;
    return { apps, frontmost };
  });

  const control = Effect.fn("OpenBot.computerUseControl")(function* (cmd: DesktopControlCommand) {
    if (!settings.enabled || !settings.allowInputControl) {
      return yield* refused("Desktop input control is disabled. Enable it in Settings → Bots.");
    }
    if (platform !== "darwin") {
      return yield* refused(
        `Desktop input control is only supported on macOS (current: ${platform}).`,
      );
    }
    switch (cmd.kind) {
      case "activateApp": {
        const appName = cmd.app.trim();
        if (!appName) return yield* refused("Application name is required.");
        yield* execFileAsync("/usr/bin/open", ["-a", appName]);
        return { ok: true as const };
      }
      case "typeText": {
        const escaped = escapeAppleScriptString(cmd.text.slice(0, 1000));
        yield* execFileAsync("/usr/bin/osascript", [
          "-e",
          `tell application "System Events" to keystroke "${escaped}"`,
        ]);
        return { ok: true as const };
      }
      case "keystroke": {
        const escaped = escapeAppleScriptString(cmd.key.slice(0, 32));
        const mods = (cmd.modifiers ?? [])
          .map((m) => MODIFIER_MAP[m.toLowerCase()])
          .filter((v): v is string => v !== undefined);
        const usingClause = mods.length > 0 ? ` using {${mods.join(", ")}}` : "";
        yield* execFileAsync("/usr/bin/osascript", [
          "-e",
          `tell application "System Events" to keystroke "${escaped}"${usingClause}`,
        ]);
        return { ok: true as const };
      }
    }
  });

  const action = Effect.fn("OpenBot.computerUseAction")(function* (
    input: OpenBotComputerUseAction,
  ): Effect.fn.Return<OpenBotComputerUseResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "setSettings": {
            const next: StoredComputerUseSettings = {
              enabled: input.enabled,
              allowScreenCapture:
                input.allowScreenCapture ?? (input.enabled ? settings.allowScreenCapture : false),
              allowInputControl:
                input.allowInputControl ?? (input.enabled ? settings.allowInputControl : false),
            };
            yield* persist(next).pipe(
              Effect.mapError(() => refused("Could not save Computer Use settings.")),
            );
            changed();
            return { _tag: "snapshot" as const, snapshot: snapshot() };
          }
          case "captureScreen": {
            const captured = yield* captureScreen();
            return { _tag: "screenshot" as const, ...captured };
          }
          case "listWindows": {
            const listed = yield* listWindows();
            return { _tag: "windows" as const, ...listed };
          }
        }
      }),
    );
  });

  return {
    snapshot,
    action,
    captureScreen,
    listWindows,
    control,
  };
});
