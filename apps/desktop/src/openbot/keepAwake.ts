import type { DesktopKeepAwakeChange, DesktopKeepAwakeState } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { makeComponentLogger } from "../app/DesktopObservability.ts";

const KEEP_AWAKE_STATE_FILE = "openbot-keep-awake.json";
const { logInfo, logWarning } = makeComponentLogger("desktop-keep-awake");

const KeepAwakePreferenceSchema = Schema.fromJsonString(
  Schema.Struct({
    enabled: Schema.Boolean,
    onBatteryToo: Schema.Boolean,
  }),
);
const decodePreference = Schema.decodeEffect(KeepAwakePreferenceSchema);
const encodePreference = Schema.encodeEffect(KeepAwakePreferenceSchema);

export interface KeepAwakePreference {
  readonly enabled: boolean;
  readonly onBatteryToo: boolean;
}

export interface KeepAwakeOptions {
  readonly enabled: () => boolean;
  readonly onBatteryToo: () => boolean;
  readonly onBattery: () => boolean;
  readonly start: () => number;
  readonly stop: (id: number) => void;
  readonly log?: (message: string) => void;
}

export class KeepAwake {
  readonly #options: KeepAwakeOptions;
  #blocker: number | null = null;

  constructor(options: KeepAwakeOptions) {
    this.#options = options;
  }

  get active(): boolean {
    return this.#blocker !== null;
  }

  sync(): void {
    const hold =
      this.#options.enabled() && (this.#options.onBatteryToo() || !this.#options.onBattery());
    if (hold && this.#blocker === null) {
      this.#blocker = this.#options.start();
      this.#options.log?.("Keeping this computer awake.");
    } else if (!hold && this.#blocker !== null) {
      this.dispose();
      this.#options.log?.("Letting this computer sleep.");
    }
  }

  dispose(): void {
    if (this.#blocker !== null) {
      this.#options.stop(this.#blocker);
    }
    this.#blocker = null;
  }
}

export const readKeepAwakePreference = Effect.fn("desktop.keepAwake.readPreference")(function* (
  stateDir: string,
): Effect.fn.Return<KeepAwakePreference, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preferencePath = path.join(stateDir, KEEP_AWAKE_STATE_FILE);
  return yield* fileSystem.readFileString(preferencePath).pipe(
    Effect.flatMap((raw) => decodePreference(raw)),
    Effect.orElseSucceed(() => ({ enabled: false, onBatteryToo: false })),
  );
});

export const writeKeepAwakePreference = Effect.fn("desktop.keepAwake.writePreference")(function* (
  stateDir: string,
  preference: KeepAwakePreference,
): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const preferencePath = path.join(stateDir, KEEP_AWAKE_STATE_FILE);
  yield* Effect.gen(function* () {
    const encoded = yield* encodePreference(preference);
    yield* fileSystem.makeDirectory(stateDir, { recursive: true });
    yield* fileSystem.writeFileString(preferencePath, `${encoded}\n`);
  }).pipe(
    Effect.catch((error) =>
      logWarning("failed to persist keep-awake preference", {
        preferencePath,
        error: String(error),
      }),
    ),
  );
});

let currentPreference: KeepAwakePreference = { enabled: false, onBatteryToo: false };
let activeKeepAwake: KeepAwake | null = null;
let powerListenersAttached = false;

function readOnBattery(): boolean {
  try {
    if (typeof Electron.powerMonitor?.isOnBatteryPower === "function") {
      return Electron.powerMonitor.isOnBatteryPower();
    }
  } catch {}
  return false;
}

function ensureKeepAwakeInstance(): KeepAwake {
  if (!activeKeepAwake) {
    activeKeepAwake = new KeepAwake({
      enabled: () => currentPreference.enabled,
      onBatteryToo: () => currentPreference.onBatteryToo,
      onBattery: readOnBattery,
      start: () => Electron.powerSaveBlocker.start("prevent-app-suspension"),
      stop: (id) => {
        try {
          if (Electron.powerSaveBlocker.isStarted(id)) {
            Electron.powerSaveBlocker.stop(id);
          }
        } catch {}
      },
      log: (message) => {
        Effect.runFork(logInfo(message));
      },
    });
  }
  if (!powerListenersAttached && typeof Electron.powerMonitor?.on === "function") {
    powerListenersAttached = true;
    const onPowerChange = () => activeKeepAwake?.sync();
    Electron.powerMonitor.on("on-ac", onPowerChange);
    Electron.powerMonitor.on("on-battery", onPowerChange);
  }
  return activeKeepAwake;
}

export function getKeepAwakeState(): DesktopKeepAwakeState {
  return {
    enabled: currentPreference.enabled,
    onBatteryToo: currentPreference.onBatteryToo,
    active: activeKeepAwake?.active ?? false,
    onBattery: readOnBattery(),
  };
}

export function applyKeepAwakePreference(change: DesktopKeepAwakeChange): DesktopKeepAwakeState {
  currentPreference = {
    enabled: change.enabled ?? currentPreference.enabled,
    onBatteryToo: change.onBatteryToo ?? currentPreference.onBatteryToo,
  };
  const instance = ensureKeepAwakeInstance();
  instance.sync();
  return getKeepAwakeState();
}

export function disposeKeepAwake(): void {
  activeKeepAwake?.dispose();
  activeKeepAwake = null;
}
