import {
  T3ImportError,
  type T3ImportInput,
  type T3ImportResult,
  type T3ImportStatus,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const DismissedMarkerJson = Schema.fromJsonString(Schema.Struct({ dismissedAt: Schema.String }));
const ImportedMarkerJson = Schema.fromJsonString(
  Schema.Struct({
    importedAt: Schema.String,
    sourceDir: Schema.String,
    importedItems: Schema.Array(Schema.String),
  }),
);
const encodeDismissedMarker = Schema.encodeEffect(DismissedMarkerJson);
const encodeImportedMarker = Schema.encodeEffect(ImportedMarkerJson);
const isT3ImportError = Schema.is(T3ImportError);

const IMPORTED_MARKER = ".imported-from-t3";
const DISMISSED_MARKER = ".dismissed-t3-import";

const SETTINGS_ENTRIES = [
  "settings.json",
  "keybindings.json",
  "keybindings-migrations",
  "client-settings.json",
  "desktop-settings.json",
  "saved-environments.json",
  "themes",
  "secrets",
  "device-management-v1.json",
  "native-remote-desktop-v1.json",
] as const;

const HISTORY_SQLITE_BASES = ["statev2.sqlite"] as const;
const HISTORY_EXTRA_ENTRIES = ["attachments"] as const;

const BOTS_SQLITE_BASES = ["openbot.db"] as const;
const BOTS_EXTRA_ENTRIES = [
  "bots",
  "openbot-email",
  "openbot-extensions",
  "openbot-channel-images",
  "openbot-local-skills",
  "openbot-sidebar-layout.json",
  "openbot-sidebar-pins.json",
  "openbot-dashboard.json",
] as const;

export interface T3ImportPaths {
  readonly sourceDir: string;
  readonly targetDir: string;
}

export const resolveDefaultT3SourceDir = Effect.fn("T3Import.resolveDefaultSourceDir")(
  function* () {
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    return path.join(home, ".t3", "userdata");
  },
);

const existsQuietly = (filePath: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.exists(filePath).pipe(Effect.orElseSucceed(() => false)),
  );

const countExisting = Effect.fn("T3Import.countExisting")(function* (
  dir: string,
  entries: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  let count = 0;
  for (const name of entries) {
    if (yield* existsQuietly(path.join(dir, name))) {
      count += 1;
    }
  }
  return count;
});

export const getT3ImportStatus = Effect.fn("T3Import.getStatus")(function* (
  paths: T3ImportPaths,
): Effect.fn.Return<T3ImportStatus, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const resolvedSource = path.resolve(paths.sourceDir);
  const resolvedTarget = path.resolve(paths.targetDir);

  const alreadyImported = yield* existsQuietly(path.join(resolvedTarget, IMPORTED_MARKER));
  const dismissed = yield* existsQuietly(path.join(resolvedTarget, DISMISSED_MARKER));

  const targetHasSettings = yield* existsQuietly(path.join(resolvedTarget, "settings.json"));
  const targetHasOpenBot = yield* existsQuietly(path.join(resolvedTarget, "openbot.db"));
  const targetHasBots = yield* existsQuietly(path.join(resolvedTarget, "bots"));
  const targetIsFresh = !targetHasSettings && !targetHasOpenBot && !targetHasBots;

  const emptyCategories = {
    settings: { available: false, itemCount: 0 },
    history: { available: false, itemCount: 0 },
    bots: { available: false, itemCount: 0 },
  };

  // Never allow importing a directory onto itself.
  if (resolvedSource === resolvedTarget || !(yield* existsQuietly(resolvedSource))) {
    return {
      available: false,
      sourceDir: resolvedSource,
      targetDir: resolvedTarget,
      alreadyImported,
      dismissed,
      targetIsFresh,
      categories: emptyCategories,
    };
  }

  const settingsCount = yield* countExisting(resolvedSource, SETTINGS_ENTRIES);
  const historyCount = yield* countExisting(resolvedSource, [
    ...HISTORY_SQLITE_BASES,
    ...HISTORY_EXTRA_ENTRIES,
  ]);
  const botsCount = yield* countExisting(resolvedSource, [
    ...BOTS_SQLITE_BASES,
    ...BOTS_EXTRA_ENTRIES,
  ]);
  const available = settingsCount + historyCount + botsCount > 0;

  return {
    available,
    sourceDir: resolvedSource,
    targetDir: resolvedTarget,
    alreadyImported,
    dismissed,
    targetIsFresh,
    categories: {
      settings: { available: settingsCount > 0, itemCount: settingsCount },
      history: { available: historyCount > 0, itemCount: historyCount },
      bots: { available: botsCount > 0, itemCount: botsCount },
    },
  };
});

export const dismissT3Import = Effect.fn("T3Import.dismiss")(function* (
  targetDir: string,
): Effect.fn.Return<void, T3ImportError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = yield* DateTime.now;
  yield* fs.makeDirectory(targetDir, { recursive: true }).pipe(
    Effect.andThen(encodeDismissedMarker({ dismissedAt: DateTime.formatIso(now) })),
    Effect.andThen((encoded) =>
      fs.writeFileString(path.join(targetDir, DISMISSED_MARKER), encoded),
    ),
    Effect.mapError(
      (cause) =>
        new T3ImportError({
          message: cause instanceof Error ? cause.message : "Failed to save dismissal marker.",
        }),
    ),
  );
});

export const importFromT3Code = Effect.fn("T3Import.import")(function* (
  paths: T3ImportPaths,
  input: T3ImportInput,
): Effect.fn.Return<T3ImportResult, T3ImportError, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolvedSource = path.resolve(paths.sourceDir);
  const resolvedTarget = path.resolve(paths.targetDir);

  if (resolvedSource === resolvedTarget) {
    return yield* new T3ImportError({
      message: "Source and target directories are identical.",
    });
  }
  if (!(yield* existsQuietly(resolvedSource))) {
    return yield* new T3ImportError({
      message: `T3 Code data directory not found at ${resolvedSource}.`,
    });
  }
  if (!input.includeSettings && !input.includeHistory && !input.includeBots) {
    return yield* new T3ImportError({
      message: "Select at least one category to import.",
    });
  }

  const now = yield* DateTime.now;
  const isoNow = DateTime.formatIso(now);
  const stamp = isoNow.replace(/[:.]/g, "-");
  const candidateBackupDir = path.join(resolvedTarget, `pre-t3-import-backup-${stamp}`);
  let backupCreated = false;

  const ensureBackupDir = Effect.fn("T3Import.ensureBackupDir")(function* () {
    if (!backupCreated) {
      yield* fs.makeDirectory(candidateBackupDir, { recursive: true });
      backupCreated = true;
    }
  });

  const backupAndReplace = Effect.fn("T3Import.backupAndReplace")(function* (entryName: string) {
    const src = path.join(resolvedSource, entryName);
    if (!(yield* existsQuietly(src))) return false;
    const dst = path.join(resolvedTarget, entryName);
    if (yield* existsQuietly(dst)) {
      yield* ensureBackupDir();
      const backupDst = path.join(candidateBackupDir, entryName);
      yield* fs.copy(dst, backupDst, { overwrite: true });
      yield* fs.remove(dst, { recursive: true, force: true });
    }
    yield* fs.copy(src, dst, { overwrite: true });
    return true;
  });

  const copySqliteGroup = Effect.fn("T3Import.copySqliteGroup")(function* (dbFileName: string) {
    const copiedBase = yield* backupAndReplace(dbFileName);
    if (!copiedBase) return false;
    // Keep WAL/SHM sidecars consistent with the copied database file.
    for (const suffix of ["-wal", "-shm"] as const) {
      const sidecar = `${dbFileName}${suffix}`;
      const srcSidecar = path.join(resolvedSource, sidecar);
      const dstSidecar = path.join(resolvedTarget, sidecar);
      if (yield* existsQuietly(srcSidecar)) {
        yield* fs.copy(srcSidecar, dstSidecar, { overwrite: true });
      } else if (yield* existsQuietly(dstSidecar)) {
        yield* fs.remove(dstSidecar, { force: true });
      }
    }
    return true;
  });

  return yield* Effect.gen(function* () {
    yield* fs.makeDirectory(resolvedTarget, { recursive: true });
    const importedItems: string[] = [];

    if (input.includeSettings) {
      for (const entry of SETTINGS_ENTRIES) {
        if (yield* backupAndReplace(entry)) {
          importedItems.push(entry);
        }
      }
    }

    let copiedDb = false;
    if (input.includeHistory) {
      for (const db of HISTORY_SQLITE_BASES) {
        if (yield* copySqliteGroup(db)) {
          importedItems.push(db);
          copiedDb = true;
        }
      }
      for (const entry of HISTORY_EXTRA_ENTRIES) {
        if (yield* backupAndReplace(entry)) {
          importedItems.push(entry);
        }
      }
    }

    if (input.includeBots) {
      for (const db of BOTS_SQLITE_BASES) {
        if (yield* copySqliteGroup(db)) {
          importedItems.push(db);
          copiedDb = true;
        }
      }
      for (const entry of BOTS_EXTRA_ENTRIES) {
        if (yield* backupAndReplace(entry)) {
          importedItems.push(entry);
        }
      }
    }

    const markerJson = yield* encodeImportedMarker({
      importedAt: isoNow,
      sourceDir: resolvedSource,
      importedItems,
    });
    yield* fs.writeFileString(path.join(resolvedTarget, IMPORTED_MARKER), markerJson);

    return {
      importedItems,
      backupDir: backupCreated ? candidateBackupDir : null,
      requiresRestart: copiedDb || input.includeSettings,
    } satisfies T3ImportResult;
  }).pipe(
    Effect.mapError((cause) =>
      isT3ImportError(cause)
        ? cause
        : new T3ImportError({
            message: cause instanceof Error ? cause.message : "Failed to import data from T3 Code.",
          }),
    ),
  );
});
