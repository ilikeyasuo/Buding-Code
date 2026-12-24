// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect FileSystem does not expose statfs for disk capacity queries.
import * as NodeFSP from "node:fs/promises";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import {
  OPENBOT_LIBRARY_LIMITS,
  OpenBotLibraryFileSource,
  OpenBotLibraryFolder,
  type OpenBotLibraryAction,
  type OpenBotLibraryEntry,
  type OpenBotLibraryFilePreview,
  type OpenBotLibraryOwnerStorage,
  type OpenBotLibraryResult,
  type OpenBotLibrarySearchResult,
  type OpenBotLibrarySnapshot,
  type OpenBotLibraryStorageBreakdown,
  type OpenBotStorageCategory,
  type OpenBotStorageOverview,
} from "@t3tools/contracts/openbotLibrary";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

export const BOT_LIBRARY_FILE = "openbot-library-v1.json";

const MAX_SCAN_DEPTH = 8;
const MAX_SCAN_FILES = 10_000;
const SKIPPED_DIRECTORY_NAMES = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  ".cache",
  "dist",
  ".DS_Store",
  "secrets",
]);
const SAFE_STATE_SUBDIRECTORIES = new Set(["attachments", "openbot-shared", "bots"]);
const SENSITIVE_FILE_PATTERNS = [
  /^(?:statev?\d*|openbot)\.(?:sqlite|db)(?:-(?:wal|shm|journal))?$/iu,
  /^openbot-vault/iu,
  /-secrets\.json$/iu,
];

const isSensitiveFileName = (name: string): boolean =>
  SENSITIVE_FILE_PATTERNS.some((pattern) => pattern.test(name));

export interface BotLibraryRoot {
  readonly ownerId: string;
  readonly label?: string;
  readonly path: string;
  readonly source?: OpenBotLibraryFileSource;
  readonly excludedFolders?: readonly string[] | undefined;
}

export interface BotLibraryOptions {
  readonly stateDir: string;
  readonly roots: readonly BotLibraryRoot[] | (() => readonly BotLibraryRoot[]);
  readonly cacheDirs?: readonly string[];
  readonly logDirs?: readonly string[];
  readonly changed?: () => void;
  readonly now?: () => number;
}

export interface RegisterLibraryEntryInput {
  readonly id?: string;
  readonly ownerId: string;
  readonly name?: string;
  readonly absolutePath: string;
  readonly source: OpenBotLibraryFileSource;
  readonly mimeType?: string;
  readonly folderId?: string | null;
}

const PersistedRegisteredEntry = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  ownerId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  name: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  relativePath: Schema.String.check(Schema.isMaxLength(2048)),
  absolutePath: Schema.String.check(Schema.isMaxLength(4096)),
  source: OpenBotLibraryFileSource,
  mimeType: Schema.String.check(Schema.isMaxLength(256)),
});
type PersistedRegisteredEntry = typeof PersistedRegisteredEntry.Type;

const PersistedLibraryState = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Int,
  folders: Schema.Array(OpenBotLibraryFolder),
  placement: Schema.Record(Schema.String, Schema.String),
  starredIds: Schema.Array(Schema.String),
  registeredEntries: Schema.Array(PersistedRegisteredEntry),
  hiddenIds: Schema.Array(Schema.String),
});
type PersistedLibraryState = typeof PersistedLibraryState.Type;

const PersistedLibraryJson = Schema.fromJsonString(PersistedLibraryState);
const decodePersistedLibrary = Schema.decodeUnknownEffect(PersistedLibraryJson);
const encodePersistedLibrary = Schema.encodeEffect(PersistedLibraryJson);

const EMPTY_STATE: PersistedLibraryState = {
  version: 1,
  revision: 0,
  folders: [],
  placement: {},
  starredIds: [],
  registeredEntries: [],
  hiddenIds: [],
};

const isOpenBotChannelError = Schema.is(OpenBotChannelError);

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });

const failed = (error: unknown, fallback: string) =>
  isOpenBotChannelError(error)
    ? error
    : new OpenBotChannelError({
        reason: "failed",
        message: error instanceof Error && error.message.length > 0 ? error.message : fallback,
      });

const isPathWithin = (pathApi: Path.Path, root: string, target: string): boolean => {
  const rel = pathApi.relative(root, target);
  if (rel === "") return true;
  if (
    rel === ".." ||
    rel.startsWith(`..${pathApi.sep}`) ||
    rel.startsWith("../") ||
    rel.startsWith("..\\")
  ) {
    return false;
  }
  return !pathApi.isAbsolute(rel);
};

const toPosixRelative = (pathApi: Path.Path, rel: string): string =>
  pathApi.sep === "/" ? rel : rel.split(pathApi.sep).join("/");

const inferMimeType = (fileName: string): string => {
  const dot = fileName.lastIndexOf(".");
  const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "md":
    case "markdown":
      return "text/markdown";
    case "txt":
    case "log":
      return "text/plain";
    case "json":
    case "jsonl":
      return "application/json";
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return "text/typescript";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return "text/javascript";
    case "html":
    case "htm":
      return "text/html";
    case "css":
      return "text/css";
    case "csv":
      return "text/csv";
    case "xml":
    case "svg":
      return ext === "svg" ? "image/svg+xml" : "application/xml";
    case "yaml":
    case "yml":
      return "text/yaml";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "pdf":
      return "application/pdf";
    case "zip":
      return "application/zip";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "mp4":
      return "video/mp4";
    default:
      return "application/octet-stream";
  }
};

const isLikelyTextContent = (mimeType: string, bytes: Uint8Array): boolean => {
  const textMime =
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType === "image/svg+xml";
  const sampleLen = Math.min(bytes.byteLength, 8192);
  let hasNullByte = false;
  for (let i = 0; i < sampleLen; i += 1) {
    if (bytes[i] === 0) {
      hasNullByte = true;
      break;
    }
  }
  if (hasNullByte) return false;
  if (textMime) return true;
  if (mimeType === "application/octet-stream") {
    let suspicious = 0;
    for (let i = 0; i < sampleLen; i += 1) {
      const byte = bytes[i] ?? 0;
      if (byte < 9 || (byte > 13 && byte < 32)) suspicious += 1;
    }
    return sampleLen === 0 || suspicious / sampleLen < 0.05;
  }
  return false;
};

const validateFolderName = (raw: string): Effect.Effect<string, OpenBotChannelError> => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > OPENBOT_LIBRARY_LIMITS.folderName) {
    return Effect.fail(
      refused(`Folder name must be between 1 and ${OPENBOT_LIBRARY_LIMITS.folderName} characters.`),
    );
  }
  if (trimmed.includes("/")) {
    return Effect.fail(refused("Folder name cannot contain '/'."));
  }
  return Effect.succeed(trimmed);
};

const folderBranch = (folders: readonly OpenBotLibraryFolder[], folderId: string): Set<string> => {
  const ids = new Set<string>([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId !== undefined && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return ids;
};

const folderPath = (
  folders: readonly OpenBotLibraryFolder[],
  folderId: string | undefined,
): OpenBotLibraryFolder[] => {
  if (folderId === undefined) return [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chain: OpenBotLibraryFolder[] = [];
  let cursor = byId.get(folderId);
  while (cursor) {
    if (chain.includes(cursor)) break;
    chain.unshift(cursor);
    cursor = cursor.parentId === undefined ? undefined : byId.get(cursor.parentId);
  }
  return chain;
};

const folderHeight = (
  folders: readonly OpenBotLibraryFolder[],
  folderId: string,
  seen = new Set<string>(),
): number => {
  if (seen.has(folderId)) return 0;
  seen.add(folderId);
  let height = 0;
  for (const folder of folders) {
    if (folder.parentId === folderId) {
      height = Math.max(height, 1 + folderHeight(folders, folder.id, seen));
    }
  }
  return height;
};

interface ResolvedRoot {
  readonly ownerId: string;
  readonly label: string;
  readonly source: OpenBotLibraryFileSource;
  readonly configuredPath: string;
  readonly realPath: string;
  readonly excludedRealPaths: readonly string[];
}

const SCAN_CACHE_TTL_MS = 60_000;
const SHARED_OWNER_IDS = new Set(["attachments", "shared"]);

export const makeBotLibrary = Effect.fn("OpenBot.library")(function* (options: BotLibraryOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  const statePath = path.join(options.stateDir, BOT_LIBRARY_FILE);
  const nowMs = () => (options.now ?? (() => DateTime.toEpochMillis(DateTime.nowUnsafe())))();
  const nowIso = () => isoFromMs(nowMs());

  let state: PersistedLibraryState = EMPTY_STATE;
  const deletedBranches = new Map<
    string,
    {
      readonly folders: readonly OpenBotLibraryFolder[];
      readonly placement: Readonly<Record<string, string>>;
    }
  >();
  let scanCache: {
    readonly atMs: number;
    readonly revision: number;
    readonly rootsKey: string;
    readonly allowedRoots: readonly ResolvedRoot[];
    readonly entries: OpenBotLibraryEntry[];
    readonly entriesById: Map<string, OpenBotLibraryEntry>;
  } | null = null;
  const invalidateScanCache = () => {
    scanCache = null;
  };

  if (yield* fs.exists(statePath).pipe(Effect.orElseSucceed(() => false))) {
    const raw = yield* fs.readFileString(statePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw.trim().length > 0) {
      const decoded = yield* decodePersistedLibrary(raw).pipe(
        Effect.orElseSucceed(() => EMPTY_STATE),
      );
      state = decoded;
    }
  }

  const persistState = Effect.fn("OpenBot.libraryPersist")(function* (next: PersistedLibraryState) {
    const encoded = yield* encodePersistedLibrary(next).pipe(
      Effect.mapError((error) => failed(error, "Could not serialize library state.")),
    );
    yield* fs
      .makeDirectory(path.dirname(statePath), { recursive: true })
      .pipe(Effect.mapError((error) => failed(error, "Could not create library directory.")));
    const tmpSuffix = yield* random.uuidV4();
    const tmpPath = `${statePath}.${tmpSuffix}.tmp`;
    yield* fs
      .writeFileString(tmpPath, `${encoded}\n`)
      .pipe(Effect.mapError((error) => failed(error, "Could not write library state.")));
    yield* fs.rename(tmpPath, statePath).pipe(
      Effect.tapError(() => fs.remove(tmpPath).pipe(Effect.ignore)),
      Effect.mapError((error) => failed(error, "Could not commit library state.")),
    );
    state = next;
    invalidateScanCache();
    options.changed?.();
  });

  const currentRoots = (): readonly BotLibraryRoot[] =>
    typeof options.roots === "function" ? options.roots() : options.roots;

  const resolveAllowedRoots = Effect.fn("OpenBot.libraryResolveRoots")(function* () {
    const resolved: ResolvedRoot[] = [];
    for (const root of currentRoots()) {
      const configuredPath = path.resolve(root.path);
      const exists = yield* fs.exists(configuredPath).pipe(Effect.orElseSucceed(() => false));
      if (!exists) continue;
      const real = yield* fs
        .realPath(configuredPath)
        .pipe(Effect.orElseSucceed(() => null as string | null));
      if (!real) continue;
      const excludedRealPaths: string[] = [];
      for (const excluded of root.excludedFolders ?? []) {
        const trimmed = excluded.trim();
        if (!trimmed) continue;
        const candidateExcluded = path.isAbsolute(trimmed)
          ? path.resolve(trimmed)
          : path.resolve(configuredPath, trimmed);
        const resolvedExcluded = yield* fs
          .realPath(candidateExcluded)
          .pipe(Effect.orElseSucceed(() => candidateExcluded));
        excludedRealPaths.push(resolvedExcluded);
        if (!path.isAbsolute(trimmed) && real !== configuredPath) {
          const fromReal = path.resolve(real, trimmed);
          const resolvedFromReal = yield* fs
            .realPath(fromReal)
            .pipe(Effect.orElseSucceed(() => fromReal));
          if (!excludedRealPaths.includes(resolvedFromReal)) {
            excludedRealPaths.push(resolvedFromReal);
          }
        }
      }
      resolved.push({
        ownerId: root.ownerId,
        label: root.label ?? (root.ownerId === "code" ? "Code" : root.ownerId),
        source: root.source ?? "workspace",
        configuredPath,
        realPath: real,
        excludedRealPaths,
      });
    }
    return resolved;
  });

  const stateRealDir = yield* fs
    .realPath(options.stateDir)
    .pipe(Effect.orElseSucceed(() => path.resolve(options.stateDir)));

  const isRestrictedInternalPath = (realTarget: string): boolean => {
    const base = path.basename(realTarget);
    if (isSensitiveFileName(base)) return true;
    const segments = toPosixRelative(path, realTarget).split("/");
    if (segments.includes("secrets")) return true;
    if (isPathWithin(path, stateRealDir, realTarget)) {
      const rel = toPosixRelative(path, path.relative(stateRealDir, realTarget));
      if (!rel) return true;
      const topSegment = rel.split("/")[0] ?? "";
      if (!SAFE_STATE_SUBDIRECTORIES.has(topSegment)) return true;
    }
    return false;
  };

  const isExcluded = (root: ResolvedRoot, realTarget: string): boolean =>
    root.excludedRealPaths.some((excluded) => isPathWithin(path, excluded, realTarget));

  const resolveWithinAllowedRoots = Effect.fn("OpenBot.libraryResolveWithinRoots")(function* (
    candidatePath: string,
    allowedRoots: readonly ResolvedRoot[],
  ): Effect.fn.Return<{ readonly root: ResolvedRoot; readonly realTarget: string } | null> {
    const lexicalTarget = path.resolve(candidatePath);
    const matchingLexical = allowedRoots.filter(
      (root) =>
        isPathWithin(path, root.configuredPath, lexicalTarget) ||
        isPathWithin(path, root.realPath, lexicalTarget),
    );
    if (matchingLexical.length === 0) return null;

    const realTarget = yield* fs
      .realPath(lexicalTarget)
      .pipe(Effect.orElseSucceed(() => null as string | null));
    if (!realTarget) return null;
    if (isRestrictedInternalPath(realTarget)) return null;

    for (const root of matchingLexical) {
      if (isPathWithin(path, root.realPath, realTarget) && !isExcluded(root, realTarget)) {
        return { root, realTarget };
      }
    }
    return null;
  });

  const scanEntries = Effect.fn("OpenBot.libraryScanEntries")(function* (forceRefresh = false) {
    const rootsSignature = currentRoots()
      .map(
        (root) =>
          `${root.ownerId}|${root.path}|${root.source ?? "workspace"}|${(root.excludedFolders ?? []).join(",")}`,
      )
      .join(";");
    const currentMs = nowMs();
    if (
      !forceRefresh &&
      scanCache !== null &&
      scanCache.revision === state.revision &&
      scanCache.rootsKey === rootsSignature &&
      currentMs - scanCache.atMs < SCAN_CACHE_TTL_MS
    ) {
      return {
        allowedRoots: scanCache.allowedRoots,
        entries: scanCache.entries,
        entriesById: scanCache.entriesById,
      };
    }
    const allowedRoots = yield* resolveAllowedRoots();
    const starredSet = new Set(state.starredIds);
    const hiddenSet = new Set(state.hiddenIds);
    const validFolderIds = new Set(state.folders.map((folder) => folder.id));
    const entriesById = new Map<string, OpenBotLibraryEntry>();

    const walk: (
      root: ResolvedRoot,
      dirPath: string,
      depth: number,
      budget: { count: number },
    ) => Effect.Effect<void> = Effect.fn("OpenBot.libraryWalk")(function* (
      root: ResolvedRoot,
      dirPath: string,
      depth: number,
      budget: { count: number },
    ) {
      if (depth > MAX_SCAN_DEPTH || budget.count >= MAX_SCAN_FILES) return;
      const names = yield* fs
        .readDirectory(dirPath)
        .pipe(Effect.orElseSucceed(() => [] as string[]));
      for (const name of names) {
        if (budget.count >= MAX_SCAN_FILES) return;
        if (SKIPPED_DIRECTORY_NAMES.has(name)) continue;
        const full = path.join(dirPath, name);
        if (!isPathWithin(path, root.realPath, full)) continue;
        const real = yield* fs
          .realPath(full)
          .pipe(Effect.orElseSucceed(() => null as string | null));
        if (!real || !isPathWithin(path, root.realPath, real)) continue;
        if (isExcluded(root, real)) continue;
        const info = yield* fs.stat(real).pipe(Effect.orElseSucceed(() => null));
        if (!info) continue;
        if (info.type === "Directory") {
          if (isPathWithin(path, stateRealDir, real)) {
            const rel = toPosixRelative(path, path.relative(stateRealDir, real));
            const topSegment = rel.split("/")[0] ?? "";
            if (rel && !SAFE_STATE_SUBDIRECTORIES.has(topSegment)) continue;
          }
          yield* walk(root, real, depth + 1, budget);
          continue;
        }
        if (info.type !== "File") continue;
        if (isRestrictedInternalPath(real)) continue;
        const relPosix = toPosixRelative(path, path.relative(root.realPath, real));
        if (!relPosix || relPosix.startsWith("..")) continue;
        const fileId = `${root.ownerId}:${root.source}:${relPosix}`;
        if (hiddenSet.has(fileId)) continue;
        budget.count += 1;
        const rawFolderId = state.placement[fileId] ?? null;
        const folderId = rawFolderId && validFolderIds.has(rawFolderId) ? rawFolderId : null;
        const updatedAt = info.mtime._tag === "Some" ? info.mtime.value.toISOString() : nowIso();
        entriesById.set(fileId, {
          id: fileId,
          ownerId: root.ownerId,
          name,
          relativePath: relPosix,
          absolutePath: real,
          source: root.source,
          mimeType: inferMimeType(name),
          sizeBytes: Number(info.size),
          updatedAt,
          folderId,
          starred: starredSet.has(fileId),
        });
      }
    });

    for (const root of allowedRoots) {
      yield* walk(root, root.realPath, 0, { count: 0 });
    }

    for (const registered of state.registeredEntries) {
      if (hiddenSet.has(registered.id)) continue;
      const resolved = yield* resolveWithinAllowedRoots(registered.absolutePath, allowedRoots);
      if (!resolved) continue;
      if (isExcluded(resolved.root, resolved.realTarget)) continue;
      const info = yield* fs.stat(resolved.realTarget).pipe(Effect.orElseSucceed(() => null));
      if (!info || info.type !== "File") continue;
      const rawFolderId = state.placement[registered.id] ?? null;
      const folderId = rawFolderId && validFolderIds.has(rawFolderId) ? rawFolderId : null;
      const updatedAt = info.mtime._tag === "Some" ? info.mtime.value.toISOString() : nowIso();
      entriesById.set(registered.id, {
        id: registered.id,
        ownerId: registered.ownerId,
        name: registered.name,
        relativePath: registered.relativePath,
        absolutePath: resolved.realTarget,
        source: registered.source,
        mimeType: registered.mimeType,
        sizeBytes: Number(info.size),
        updatedAt,
        folderId,
        starred: starredSet.has(registered.id),
      });
    }

    const entries = [...entriesById.values()].sort((left, right) => {
      if (left.ownerId !== right.ownerId) {
        if (left.ownerId === "code") return -1;
        if (right.ownerId === "code") return 1;
        return left.ownerId.localeCompare(right.ownerId);
      }
      return left.relativePath.localeCompare(right.relativePath);
    });

    scanCache = {
      atMs: currentMs,
      revision: state.revision,
      rootsKey: rootsSignature,
      allowedRoots,
      entries,
      entriesById,
    };

    return { allowedRoots, entries, entriesById };
  });

  const buildStorageBreakdown = (
    entries: readonly OpenBotLibraryEntry[],
  ): OpenBotLibraryStorageBreakdown => {
    const byOwner = new Map<string, { label: string; fileCount: number; totalBytes: number }>();
    for (const root of currentRoots()) {
      if (!byOwner.has(root.ownerId)) {
        byOwner.set(root.ownerId, {
          label: root.label ?? (root.ownerId === "code" ? "Code" : root.ownerId),
          fileCount: 0,
          totalBytes: 0,
        });
      }
    }
    if (!byOwner.has("code")) {
      byOwner.set("code", { label: "Code", fileCount: 0, totalBytes: 0 });
    }
    let totalFiles = 0;
    let totalBytes = 0;
    for (const entry of entries) {
      totalFiles += 1;
      totalBytes += entry.sizeBytes;
      const bucket = byOwner.get(entry.ownerId) ?? {
        label: entry.ownerId === "code" ? "Code" : entry.ownerId,
        fileCount: 0,
        totalBytes: 0,
      };
      bucket.fileCount += 1;
      bucket.totalBytes += entry.sizeBytes;
      byOwner.set(entry.ownerId, bucket);
    }
    const owners: OpenBotLibraryOwnerStorage[] = [...byOwner.entries()]
      .sort(([leftId], [rightId]) => {
        if (leftId === "code" && rightId !== "code") return -1;
        if (rightId === "code" && leftId !== "code") return 1;
        return leftId.localeCompare(rightId);
      })
      .map(([ownerId, bucket]) => ({
        ownerId,
        label: bucket.label,
        fileCount: bucket.fileCount,
        totalBytes: bucket.totalBytes,
      }));
    return {
      scannedAt: nowIso(),
      totalFiles,
      totalBytes,
      owners,
    };
  };

  const buildSnapshot = Effect.fn("OpenBot.librarySnapshot")(
    function* (): Effect.fn.Return<OpenBotLibrarySnapshot> {
      const { entries } = yield* scanEntries();
      return {
        revision: state.revision,
        folders: state.folders.map((folder) => ({ ...folder })),
        placement: { ...state.placement },
        starredIds: [...state.starredIds],
        entries,
        storage: buildStorageBreakdown(entries),
      };
    },
  );

  const checkDuplicateSibling = (
    folders: readonly OpenBotLibraryFolder[],
    ownerId: string,
    parentId: string | undefined,
    name: string,
    excludeFolderId?: string,
  ): OpenBotChannelError | null => {
    const wanted = name.toLowerCase();
    const conflict = folders.find(
      (folder) =>
        folder.id !== excludeFolderId &&
        folder.ownerId === ownerId &&
        (folder.parentId ?? undefined) === parentId &&
        folder.name.toLowerCase() === wanted,
    );
    return conflict
      ? refused(`A library folder named "${conflict.name}" already exists here.`)
      : null;
  };

  const canPlaceEntryInFolder = (
    entry: OpenBotLibraryEntry,
    targetOwnerId: string,
    folders: readonly OpenBotLibraryFolder[],
    placement: Readonly<Record<string, string>>,
  ): boolean => {
    if (entry.ownerId === targetOwnerId) return true;
    if (SHARED_OWNER_IDS.has(entry.ownerId)) {
      const currentFolderId = placement[entry.id];
      if (!currentFolderId) return true;
      const currentFolder = folders.find((f) => f.id === currentFolderId);
      return !currentFolder || currentFolder.ownerId === targetOwnerId;
    }
    return false;
  };

  const createFolder = Effect.fn("OpenBot.libraryCreateFolder")(function* (input: {
    readonly ownerId: string;
    readonly name: string;
    readonly parentId?: string;
    readonly folderId?: string;
    readonly fileIds?: readonly string[];
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (state.folders.length >= OPENBOT_LIBRARY_LIMITS.folders) {
          return yield* refused("Library folder limit reached.");
        }
        const name = yield* validateFolderName(input.name);
        const id = input.folderId ?? (yield* random.uuidV4());
        if (state.folders.some((folder) => folder.id === id)) {
          return yield* refused(`Folder id "${id}" already exists.`);
        }
        if (input.parentId !== undefined) {
          const parent = state.folders.find((folder) => folder.id === input.parentId);
          if (!parent) {
            return yield* notFound(`Parent folder "${input.parentId}" not found.`);
          }
          if (parent.ownerId !== input.ownerId) {
            return yield* refused("Cannot nest a folder under another owner's folder.");
          }
          if (folderPath(state.folders, parent.id).length >= OPENBOT_LIBRARY_LIMITS.levels) {
            return yield* refused(
              `Library folders can be nested at most ${OPENBOT_LIBRARY_LIMITS.levels} levels deep.`,
            );
          }
        }
        const dup = checkDuplicateSibling(state.folders, input.ownerId, input.parentId, name);
        if (dup) return yield* dup;
        const folder: OpenBotLibraryFolder =
          input.parentId === undefined
            ? { id, ownerId: input.ownerId, name }
            : { id, ownerId: input.ownerId, name, parentId: input.parentId };

        const nextPlacement: Record<string, string> = { ...state.placement };
        if (input.fileIds && input.fileIds.length > 0) {
          const uniqueFileIds = [...new Set(input.fileIds)];
          let { entriesById } = yield* scanEntries();
          if (uniqueFileIds.some((fileId) => !entriesById.has(fileId))) {
            ({ entriesById } = yield* scanEntries(true));
          }
          for (const fileId of uniqueFileIds) {
            const entry = entriesById.get(fileId);
            if (!entry) return yield* notFound(`File "${fileId}" not found.`);
            if (!canPlaceEntryInFolder(entry, input.ownerId, state.folders, state.placement)) {
              return yield* refused("Cannot place a file into another owner's folder.");
            }
            nextPlacement[fileId] = id;
          }
          if (Object.keys(nextPlacement).length > OPENBOT_LIBRARY_LIMITS.placements) {
            return yield* refused("Library placement limit reached.");
          }
        }

        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders: [...state.folders, folder],
          placement: nextPlacement,
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const renameFolder = Effect.fn("OpenBot.libraryRenameFolder")(function* (input: {
    readonly folderId: string;
    readonly name: string;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const existing = state.folders.find((folder) => folder.id === input.folderId);
        if (!existing) {
          return yield* notFound(`Folder "${input.folderId}" not found.`);
        }
        const name = yield* validateFolderName(input.name);
        if (name === existing.name) {
          return yield* buildSnapshot();
        }
        const dup = checkDuplicateSibling(
          state.folders,
          existing.ownerId,
          existing.parentId,
          name,
          existing.id,
        );
        if (dup) return yield* dup;
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders: state.folders.map((folder) =>
            folder.id === existing.id ? { ...folder, name } : folder,
          ),
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const moveFolder = Effect.fn("OpenBot.libraryMoveFolder")(function* (input: {
    readonly folderId: string;
    readonly parentId: string | null;
    readonly beforeFolderId?: string | null;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const moved = state.folders.find((folder) => folder.id === input.folderId);
        if (!moved) {
          return yield* notFound(`Folder "${input.folderId}" not found.`);
        }
        const branch = folderBranch(state.folders, moved.id);
        if (input.parentId !== null) {
          if (branch.has(input.parentId)) {
            return yield* refused("Cannot move a folder into itself or one of its descendants.");
          }
          const parent = state.folders.find((folder) => folder.id === input.parentId);
          if (!parent) {
            return yield* notFound(`Parent folder "${input.parentId}" not found.`);
          }
          if (parent.ownerId !== moved.ownerId) {
            return yield* refused("Cannot move a folder under another owner's folder.");
          }
          const resultingDepth =
            folderPath(state.folders, parent.id).length + 1 + folderHeight(state.folders, moved.id);
          if (resultingDepth > OPENBOT_LIBRARY_LIMITS.levels) {
            return yield* refused(
              `Moving folder would exceed the maximum depth of ${OPENBOT_LIBRARY_LIMITS.levels}.`,
            );
          }
        }
        const dup = checkDuplicateSibling(
          state.folders,
          moved.ownerId,
          input.parentId ?? undefined,
          moved.name,
          moved.id,
        );
        if (dup) return yield* dup;
        const beforeId = input.beforeFolderId ?? null;
        if (beforeId !== null && beforeId !== moved.id) {
          const before = state.folders.find((folder) => folder.id === beforeId);
          if (
            !before ||
            before.ownerId !== moved.ownerId ||
            (before.parentId ?? null) !== input.parentId
          ) {
            return yield* notFound("Target sibling folder not found.");
          }
        }

        const updated: OpenBotLibraryFolder =
          input.parentId === null
            ? { id: moved.id, ownerId: moved.ownerId, name: moved.name }
            : { id: moved.id, ownerId: moved.ownerId, name: moved.name, parentId: input.parentId };
        const rest = state.folders.filter((folder) => folder.id !== moved.id);
        const insertAt =
          beforeId === null ? -1 : rest.findIndex((folder) => folder.id === beforeId);
        const folders =
          insertAt < 0
            ? [...rest, updated]
            : [...rest.slice(0, insertAt), updated, ...rest.slice(insertAt)];

        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders,
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const deleteFolder = Effect.fn("OpenBot.libraryDeleteFolder")(function* (input: {
    readonly folderId: string;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (!state.folders.some((folder) => folder.id === input.folderId)) {
          return yield* notFound(`Folder "${input.folderId}" not found.`);
        }
        const gone = folderBranch(state.folders, input.folderId);
        const deletedFolders = state.folders.filter((folder) => gone.has(folder.id));
        const deletedPlacement = Object.fromEntries(
          Object.entries(state.placement).filter(([, folderId]) => gone.has(folderId)),
        );
        deletedBranches.set(input.folderId, {
          folders: deletedFolders,
          placement: deletedPlacement,
        });
        if (deletedBranches.size > 50) {
          const oldestKey = deletedBranches.keys().next().value;
          if (oldestKey !== undefined) deletedBranches.delete(oldestKey);
        }
        const folders = state.folders.filter((folder) => !gone.has(folder.id));
        const placement = Object.fromEntries(
          Object.entries(state.placement).filter(([, folderId]) => !gone.has(folderId)),
        );
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders,
          placement,
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const restoreFolder = Effect.fn("OpenBot.libraryRestoreFolder")(function* (input: {
    readonly folderId: string;
    readonly folders?: readonly OpenBotLibraryFolder[];
    readonly placement?: Readonly<Record<string, string>>;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const externalPayload = input.folders !== undefined;
        const saved = externalPayload
          ? { folders: input.folders, placement: input.placement ?? {} }
          : deletedBranches.get(input.folderId);
        if (!saved || saved.folders.length === 0) {
          return yield* notFound(`Deleted folder "${input.folderId}" cannot be restored.`);
        }
        const existingIds = new Set(state.folders.map((f) => f.id));
        const seenNewIds = new Set<string>();
        const toAdd: OpenBotLibraryFolder[] = [];
        for (const folder of saved.folders) {
          if (existingIds.has(folder.id)) continue;
          if (seenNewIds.has(folder.id)) {
            return yield* refused(`Duplicate folder id "${folder.id}" in restore request.`);
          }
          const validName = yield* validateFolderName(folder.name);
          seenNewIds.add(folder.id);
          toAdd.push(
            folder.parentId === undefined
              ? { id: folder.id, ownerId: folder.ownerId, name: validName }
              : {
                  id: folder.id,
                  ownerId: folder.ownerId,
                  name: validName,
                  parentId: folder.parentId,
                },
          );
        }
        if (state.folders.length + toAdd.length > OPENBOT_LIBRARY_LIMITS.folders) {
          return yield* refused("Library folder limit reached.");
        }
        const nextFolders = [...state.folders, ...toAdd];
        const byId = new Map(nextFolders.map((f) => [f.id, f] as const));
        for (const folder of toAdd) {
          if (folder.parentId !== undefined) {
            const parent = byId.get(folder.parentId);
            if (!parent) {
              return yield* notFound(`Parent folder "${folder.parentId}" not found.`);
            }
            if (parent.ownerId !== folder.ownerId) {
              return yield* refused("Cannot nest a folder under another owner's folder.");
            }
          }
          const visited = new Set<string>();
          let cursor: OpenBotLibraryFolder | undefined = folder;
          let depth = 0;
          while (cursor) {
            if (visited.has(cursor.id)) {
              return yield* refused("Folder hierarchy cannot contain a cycle.");
            }
            visited.add(cursor.id);
            depth += 1;
            if (depth > OPENBOT_LIBRARY_LIMITS.levels) {
              return yield* refused(
                `Library folders can be nested at most ${OPENBOT_LIBRARY_LIMITS.levels} levels deep.`,
              );
            }
            cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
          }
          const dup = checkDuplicateSibling(
            nextFolders,
            folder.ownerId,
            folder.parentId,
            folder.name,
            folder.id,
          );
          if (dup) return yield* dup;
        }
        const validIds = new Set(nextFolders.map((f) => f.id));
        const nextPlacement: Record<string, string> = { ...state.placement };
        const entriesById =
          externalPayload && Object.keys(saved.placement).length > 0
            ? (yield* scanEntries()).entriesById
            : null;
        for (const [fileId, folderId] of Object.entries(saved.placement)) {
          if (!validIds.has(folderId) || fileId in nextPlacement) continue;
          if (entriesById) {
            const targetFolder = byId.get(folderId);
            const entry = entriesById.get(fileId);
            if (
              targetFolder &&
              entry &&
              !canPlaceEntryInFolder(entry, targetFolder.ownerId, nextFolders, nextPlacement)
            ) {
              return yield* refused("Cannot place a file into another owner's folder.");
            }
          }
          nextPlacement[fileId] = folderId;
        }
        if (Object.keys(nextPlacement).length > OPENBOT_LIBRARY_LIMITS.placements) {
          return yield* refused("Library placement limit reached.");
        }
        deletedBranches.delete(input.folderId);
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders: nextFolders,
          placement: nextPlacement,
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const placeFile = Effect.fn("OpenBot.libraryPlaceFile")(function* (input: {
    readonly fileId?: string;
    readonly fileIds?: readonly string[];
    readonly folderId: string | null;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const ids = [
          ...new Set([
            ...(input.fileId !== undefined ? [input.fileId] : []),
            ...(input.fileIds ?? []),
          ]),
        ];
        if (ids.length === 0) {
          return yield* refused("At least one fileId is required.");
        }
        if (ids.length > OPENBOT_LIBRARY_LIMITS.filesPerAction) {
          return yield* refused("Too many files in one placement action.");
        }
        const nextPlacement: Record<string, string> = { ...state.placement };
        if (input.folderId === null) {
          for (const id of ids) {
            delete nextPlacement[id];
          }
        } else {
          const targetFolder = state.folders.find((folder) => folder.id === input.folderId);
          if (!targetFolder) {
            return yield* notFound(`Folder "${input.folderId}" not found.`);
          }
          let { entriesById } = yield* scanEntries();
          if (ids.some((id) => !entriesById.has(id))) {
            ({ entriesById } = yield* scanEntries(true));
          }
          for (const id of ids) {
            const entry = entriesById.get(id);
            if (!entry) return yield* notFound(`File "${id}" not found.`);
            if (
              !canPlaceEntryInFolder(entry, targetFolder.ownerId, state.folders, state.placement)
            ) {
              return yield* refused("Cannot place a file into another owner's folder.");
            }
            nextPlacement[id] = targetFolder.id;
          }
          if (Object.keys(nextPlacement).length > OPENBOT_LIBRARY_LIMITS.placements) {
            return yield* refused("Library placement limit reached.");
          }
        }
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          placement: nextPlacement,
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const placeInPath = Effect.fn("OpenBot.libraryPlaceInPath")(function* (
    ownerId: string,
    folderPathInput: string | readonly string[],
    fileIds: readonly string[],
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const rawSegments =
          typeof folderPathInput === "string" ? folderPathInput.split("/") : [...folderPathInput];
        const segments: string[] = [];
        for (const raw of rawSegments) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          const valid = yield* validateFolderName(trimmed);
          segments.push(valid);
        }
        if (segments.length === 0) {
          return yield* refused("Folder path cannot be empty.");
        }
        if (segments.length > OPENBOT_LIBRARY_LIMITS.levels) {
          return yield* refused(
            `Library folders can be nested at most ${OPENBOT_LIBRARY_LIMITS.levels} levels deep.`,
          );
        }
        const nextFolders = [...state.folders];
        let parentId: string | undefined = undefined;
        const createdNames: string[] = [];
        const resolvedNames: string[] = [];
        for (const segment of segments) {
          const existing = nextFolders.find(
            (folder) =>
              folder.ownerId === ownerId &&
              (folder.parentId ?? undefined) === parentId &&
              folder.name.toLowerCase() === segment.toLowerCase(),
          );
          if (existing) {
            parentId = existing.id;
            resolvedNames.push(existing.name);
            continue;
          }
          if (nextFolders.length >= OPENBOT_LIBRARY_LIMITS.folders) {
            return yield* refused("Library folder limit reached.");
          }
          const id = yield* random.uuidV4();
          const folder: OpenBotLibraryFolder =
            parentId === undefined
              ? { id, ownerId, name: segment }
              : { id, ownerId, name: segment, parentId };
          nextFolders.push(folder);
          parentId = id;
          createdNames.push(segment);
          resolvedNames.push(segment);
        }
        const leafFolderId = parentId!;
        const nextPlacement: Record<string, string> = { ...state.placement };
        const uniqueFileIds = [...new Set(fileIds)];
        if (uniqueFileIds.length > 0) {
          const { entriesById } = yield* scanEntries(true);
          for (const fileId of uniqueFileIds) {
            const entry = entriesById.get(fileId);
            if (!entry) return yield* notFound(`File "${fileId}" not found.`);
            if (!canPlaceEntryInFolder(entry, ownerId, nextFolders, state.placement)) {
              return yield* refused("Cannot place a file into another owner's folder.");
            }
            nextPlacement[fileId] = leafFolderId;
          }
          if (Object.keys(nextPlacement).length > OPENBOT_LIBRARY_LIMITS.placements) {
            return yield* refused("Library placement limit reached.");
          }
        }
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders: nextFolders,
          placement: nextPlacement,
        });
        return {
          folderId: leafFolderId,
          path: resolvedNames.join("/"),
          created: createdNames,
          snapshot: yield* buildSnapshot(),
        };
      }),
    );
  });

  const unhideEntry = Effect.fn("OpenBot.libraryUnhideEntry")(function* (input: {
    readonly fileId: string;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        if (!state.hiddenIds.includes(input.fileId)) {
          return yield* buildSnapshot();
        }
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          hiddenIds: state.hiddenIds.filter((id) => id !== input.fileId),
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const removeAgent = Effect.fn("OpenBot.libraryRemoveAgent")(function* (agentId: string) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const removedFolderIds = new Set(
          state.folders.filter((folder) => folder.ownerId === agentId).map((folder) => folder.id),
        );
        const folders = state.folders.filter((folder) => folder.ownerId !== agentId);
        const registeredEntries = state.registeredEntries.filter(
          (entry) => entry.ownerId !== agentId,
        );
        const removedEntryIds = new Set(
          state.registeredEntries
            .filter((entry) => entry.ownerId === agentId)
            .map((entry) => entry.id),
        );
        const prefix = `${agentId}:`;
        const isOwnedFile = (fileId: string) =>
          removedEntryIds.has(fileId) || fileId.startsWith(prefix);
        const placement = Object.fromEntries(
          Object.entries(state.placement).filter(
            ([fileId, folderId]) => !removedFolderIds.has(folderId) && !isOwnedFile(fileId),
          ),
        );
        const starredIds = state.starredIds.filter((fileId) => !isOwnedFile(fileId));
        const hiddenIds = state.hiddenIds.filter((fileId) => !isOwnedFile(fileId));
        if (
          folders.length === state.folders.length &&
          registeredEntries.length === state.registeredEntries.length &&
          Object.keys(placement).length === Object.keys(state.placement).length &&
          starredIds.length === state.starredIds.length &&
          hiddenIds.length === state.hiddenIds.length
        ) {
          return;
        }
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders,
          placement,
          starredIds,
          registeredEntries,
          hiddenIds,
        });
      }),
    );
  });

  const reconcileAgents = Effect.fn("OpenBot.libraryReconcileAgents")(function* (
    validAgentIds: Pick<ReadonlySet<string>, "has">,
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const folders = state.folders.filter((folder) => validAgentIds.has(folder.ownerId));
        const validFolderIds = new Set(folders.map((folder) => folder.id));
        const placement = Object.fromEntries(
          Object.entries(state.placement).filter(([, folderId]) => validFolderIds.has(folderId)),
        );
        const registeredEntries = state.registeredEntries.filter((entry) =>
          validAgentIds.has(entry.ownerId),
        );
        if (
          folders.length === state.folders.length &&
          Object.keys(placement).length === Object.keys(state.placement).length &&
          registeredEntries.length === state.registeredEntries.length
        ) {
          return;
        }
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          folders,
          placement,
          registeredEntries,
        });
      }),
    );
  });

  const removeFiles = Effect.fn("OpenBot.libraryRemoveFiles")(function* (
    fileIds: readonly string[],
  ) {
    if (fileIds.length === 0) return;
    const gone = new Set(fileIds);
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const placement = Object.fromEntries(
          Object.entries(state.placement).filter(([fileId]) => !gone.has(fileId)),
        );
        const starredIds = state.starredIds.filter((id) => !gone.has(id));
        const registeredEntries = state.registeredEntries.filter((entry) => !gone.has(entry.id));
        const hiddenIds = state.hiddenIds.filter((id) => !gone.has(id));
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          placement,
          starredIds,
          registeredEntries,
          hiddenIds,
        });
      }),
    );
  });

  const toggleStar = Effect.fn("OpenBot.libraryToggleStar")(function* (input: {
    readonly fileId: string;
    readonly starred?: boolean;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const { entriesById } = yield* scanEntries();
        if (!entriesById.has(input.fileId)) {
          return yield* notFound(`File "${input.fileId}" not found.`);
        }
        const starred = new Set(state.starredIds);
        const nextValue = input.starred !== undefined ? input.starred : !starred.has(input.fileId);
        if (nextValue) starred.add(input.fileId);
        else starred.delete(input.fileId);
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          starredIds: [...starred],
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const removeEntry = Effect.fn("OpenBot.libraryRemoveEntry")(function* (input: {
    readonly fileId: string;
    readonly deleteFromDisk?: boolean;
  }) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const { allowedRoots, entriesById } = yield* scanEntries();
        const entry = entriesById.get(input.fileId);
        if (!entry) {
          return yield* notFound(`File "${input.fileId}" not found.`);
        }
        if (input.deleteFromDisk === true) {
          const verified = yield* resolveWithinAllowedRoots(entry.absolutePath, allowedRoots);
          if (!verified) {
            return yield* refused("File path is outside allowed library roots.");
          }
          yield* fs
            .remove(verified.realTarget)
            .pipe(Effect.mapError((error) => failed(error, "Could not delete file from disk.")));
        }
        const nextPlacement = { ...state.placement };
        delete nextPlacement[input.fileId];
        const nextStarred = state.starredIds.filter((id) => id !== input.fileId);
        const nextRegistered = state.registeredEntries.filter((item) => item.id !== input.fileId);
        const nextHidden =
          input.deleteFromDisk === true
            ? state.hiddenIds.filter((id) => id !== input.fileId)
            : [...new Set([...state.hiddenIds, input.fileId])];

        yield* persistState({
          ...state,
          revision: state.revision + 1,
          placement: nextPlacement,
          starredIds: nextStarred,
          registeredEntries: nextRegistered,
          hiddenIds: nextHidden,
        });
        return yield* buildSnapshot();
      }),
    );
  });

  const registerEntry = Effect.fn("OpenBot.libraryRegisterEntry")(function* (
    input: RegisterLibraryEntryInput,
  ) {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const allowedRoots = yield* resolveAllowedRoots();
        const verified = yield* resolveWithinAllowedRoots(input.absolutePath, allowedRoots);
        if (!verified) {
          return yield* refused("File path is outside allowed library roots.");
        }
        const info = yield* fs
          .stat(verified.realTarget)
          .pipe(Effect.mapError((error) => failed(error, "Could not stat registered file.")));
        if (info.type !== "File") {
          return yield* refused("Only regular files can be registered in the library.");
        }
        const relativePath = toPosixRelative(
          path,
          path.relative(verified.root.realPath, verified.realTarget),
        );
        const name = input.name ?? path.basename(verified.realTarget);
        const id = input.id ?? `${input.ownerId}:${input.source}:${relativePath}`;
        const mimeType = input.mimeType ?? inferMimeType(name);
        const nextRegistered: PersistedRegisteredEntry[] = [
          ...state.registeredEntries.filter((item) => item.id !== id),
          {
            id,
            ownerId: input.ownerId,
            name,
            relativePath,
            absolutePath: verified.realTarget,
            source: input.source,
            mimeType,
          },
        ];
        const nextPlacement = { ...state.placement };
        if (input.folderId) {
          const folder = state.folders.find((candidate) => candidate.id === input.folderId);
          if (!folder) return yield* notFound(`Folder "${input.folderId}" not found.`);
          if (folder.ownerId !== input.ownerId) {
            return yield* refused("Cannot place a file into another owner's folder.");
          }
          nextPlacement[id] = folder.id;
        }
        yield* persistState({
          ...state,
          revision: state.revision + 1,
          registeredEntries: nextRegistered,
          placement: nextPlacement,
          hiddenIds: state.hiddenIds.filter((hiddenId) => hiddenId !== id),
        });
        return id;
      }),
    );
  });

  const search = Effect.fn("OpenBot.librarySearch")(function* (input: {
    readonly query?: string;
    readonly ownerId?: string;
    readonly folderId?: string | null;
    readonly starredOnly?: boolean;
    readonly limit?: number;
  }): Effect.fn.Return<OpenBotLibrarySearchResult> {
    const { entries } = yield* scanEntries();
    const queryLower = input.query?.trim().toLowerCase() ?? "";
    const limit = Math.max(1, Math.min(2000, input.limit ?? 200));

    const folderPathTextById = new Map<string, string>();
    for (const folder of state.folders) {
      folderPathTextById.set(
        folder.id,
        folderPath(state.folders, folder.id)
          .map((item) => item.name)
          .join("/")
          .toLowerCase(),
      );
    }

    const matched = entries.filter((entry) => {
      if (input.ownerId !== undefined && entry.ownerId !== input.ownerId) return false;
      if (input.folderId !== undefined && entry.folderId !== input.folderId) return false;
      if (input.starredOnly === true && !entry.starred) return false;
      if (queryLower.length === 0) return true;
      const folderText = entry.folderId ? (folderPathTextById.get(entry.folderId) ?? "") : "";
      return (
        entry.name.toLowerCase().includes(queryLower) ||
        entry.relativePath.toLowerCase().includes(queryLower) ||
        entry.ownerId.toLowerCase().includes(queryLower) ||
        folderText.includes(queryLower)
      );
    });

    const sliced = matched.slice(0, limit);
    return {
      entries: sliced,
      total: matched.length,
      truncated: sliced.length < matched.length,
    };
  });

  const storageBreakdown = Effect.fn("OpenBot.libraryStorageBreakdown")(function* () {
    const { entries } = yield* scanEntries();
    return buildStorageBreakdown(entries);
  });

  const configuredCacheDirs = (): readonly string[] =>
    options.cacheDirs ?? [path.join(options.stateDir, "caches")];

  const configuredLogDirs = (): readonly string[] =>
    options.logDirs ?? [path.join(options.stateDir, "logs")];

  const measureDirectoryFiles = Effect.fn("OpenBot.libraryMeasureDir")(function* (
    dirs: readonly string[],
    recursive: boolean,
  ): Effect.fn.Return<{
    readonly bytes: number;
    readonly fileCount: number;
    readonly path: string | null;
  }> {
    let bytes = 0;
    let fileCount = 0;
    let firstRealPath: string | null = null;

    const visit: (rootReal: string, dir: string, depth: number) => Effect.Effect<void> = Effect.fn(
      "OpenBot.libraryMeasureDirVisit",
    )(function* (rootReal: string, dir: string, depth: number) {
      if (depth > MAX_SCAN_DEPTH) return;
      const names = yield* fs
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
      for (const name of names) {
        const candidate = path.join(dir, name);
        const real = yield* fs
          .realPath(candidate)
          .pipe(Effect.orElseSucceed(() => null as string | null));
        if (!real || !isPathWithin(path, rootReal, real)) continue;
        const info = yield* fs.stat(real).pipe(Effect.orElseSucceed(() => null));
        if (!info) continue;
        if (info.type === "File") {
          bytes += Number(info.size);
          fileCount += 1;
        } else if (recursive && info.type === "Directory") {
          yield* visit(rootReal, real, depth + 1);
        }
      }
    });

    for (const dir of dirs) {
      const real = yield* fs
        .realPath(path.resolve(dir))
        .pipe(Effect.orElseSucceed(() => null as string | null));
      if (!real) continue;
      if (firstRealPath === null) firstRealPath = real;
      yield* visit(real, real, 0);
    }

    return { bytes, fileCount, path: firstRealPath };
  });

  const storageOverview = Effect.fn("OpenBot.libraryStorageOverview")(function* (input?: {
    readonly scope?: string | undefined;
    readonly refresh?: boolean | undefined;
  }): Effect.fn.Return<OpenBotStorageOverview> {
    const scope = input?.scope?.trim() || "host";
    const { allowedRoots, entries } = yield* scanEntries(input?.refresh === true);
    const filtered =
      scope === "host" ? entries : entries.filter((entry) => entry.ownerId === scope);
    const rootByOwner = new Map<string, ResolvedRoot>();
    for (const root of allowedRoots) {
      if (!rootByOwner.has(root.ownerId)) rootByOwner.set(root.ownerId, root);
    }
    const categoryBuckets = new Map<
      string,
      { label: string; bytes: number; fileCount: number; clearable: boolean; path: string | null }
    >();
    for (const entry of filtered) {
      const categoryId =
        entry.ownerId === "attachments"
          ? "attachments"
          : entry.ownerId === "shared"
            ? "shared"
            : `agent:${entry.ownerId}`;
      const existing = categoryBuckets.get(categoryId) ?? {
        label:
          entry.ownerId === "attachments"
            ? "Attachments & Generated Media"
            : entry.ownerId === "shared"
              ? "Shared Files"
              : (rootByOwner.get(entry.ownerId)?.label ?? entry.ownerId),
        bytes: 0,
        fileCount: 0,
        clearable: false,
        path: rootByOwner.get(entry.ownerId)?.realPath ?? null,
      };
      existing.bytes += entry.sizeBytes;
      existing.fileCount += 1;
      categoryBuckets.set(categoryId, existing);
    }
    let extraBytes = 0;
    let extraFiles = 0;
    if (scope === "host") {
      const cachesStats = yield* measureDirectoryFiles(configuredCacheDirs(), true);
      if (cachesStats.path !== null || cachesStats.fileCount > 0) {
        categoryBuckets.set("caches", {
          label: "Caches",
          bytes: cachesStats.bytes,
          fileCount: cachesStats.fileCount,
          clearable: true,
          path: cachesStats.path,
        });
        extraBytes += cachesStats.bytes;
        extraFiles += cachesStats.fileCount;
      }
      const logsStats = yield* measureDirectoryFiles(configuredLogDirs(), false);
      if (logsStats.path !== null || logsStats.fileCount > 0) {
        categoryBuckets.set("logs", {
          label: "Logs",
          bytes: logsStats.bytes,
          fileCount: logsStats.fileCount,
          clearable: true,
          path: logsStats.path,
        });
        extraBytes += logsStats.bytes;
        extraFiles += logsStats.fileCount;
      }
    }
    const categories: OpenBotStorageCategory[] = [...categoryBuckets.entries()].map(
      ([id, bucket]) => ({
        id,
        label: bucket.label,
        bytes: bucket.bytes,
        fileCount: bucket.fileCount,
        clearable: bucket.clearable,
        path: bucket.path,
      }),
    );
    const disk = yield* Effect.tryPromise({
      try: () => NodeFSP.statfs(options.stateDir),
      catch: (cause) => failed(cause, "Could not inspect disk space."),
    }).pipe(
      Effect.map((stats) => ({
        totalBytes: Math.trunc(Number(stats.bsize) * Number(stats.blocks)),
        freeBytes: Math.trunc(Number(stats.bsize) * Number(stats.bfree)),
        availableBytes: Math.trunc(Number(stats.bsize) * Number(stats.bavail)),
      })),
      Effect.orElseSucceed(() => null),
    );
    return {
      scannedAt: nowIso(),
      scope,
      totalBytes: filtered.reduce((sum, entry) => sum + entry.sizeBytes, 0) + extraBytes,
      totalFiles: filtered.length + extraFiles,
      categories,
      disk,
    };
  });

  const storageClear = Effect.fn("OpenBot.libraryStorageClear")(function* (input: {
    readonly categoryId: string;
    readonly scope?: string | undefined;
  }) {
    if (input.categoryId !== "caches" && input.categoryId !== "logs") {
      return yield* refused(
        `Storage category "${input.categoryId}" cannot be cleared automatically.`,
      );
    }
    return yield* lock.withPermit(
      Effect.gen(function* () {
        let removedFiles = 0;
        let freedBytes = 0;
        if (input.categoryId === "logs") {
          for (const dir of configuredLogDirs()) {
            const realDir = yield* fs
              .realPath(path.resolve(dir))
              .pipe(Effect.orElseSucceed(() => null as string | null));
            if (!realDir) continue;
            const names = yield* fs
              .readDirectory(realDir)
              .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
            for (const name of names) {
              const candidate = path.join(realDir, name);
              const lstat = yield* fs.lstat(candidate).pipe(Effect.orElseSucceed(() => null));
              if (!lstat || lstat.type !== "File") continue;
              const realTarget = yield* fs
                .realPath(candidate)
                .pipe(Effect.orElseSucceed(() => null as string | null));
              if (!realTarget || !isPathWithin(path, realDir, realTarget)) continue;
              const removed = yield* fs.remove(realTarget, { force: true }).pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
              if (removed) {
                removedFiles += 1;
                freedBytes += Number(lstat.size);
              }
            }
          }
        } else {
          for (const dir of configuredCacheDirs()) {
            const realDir = yield* fs
              .realPath(path.resolve(dir))
              .pipe(Effect.orElseSucceed(() => null as string | null));
            if (!realDir) continue;
            const names = yield* fs
              .readDirectory(realDir)
              .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
            for (const name of names) {
              const candidate = path.join(realDir, name);
              const lstat = yield* fs.lstat(candidate).pipe(Effect.orElseSucceed(() => null));
              if (!lstat || lstat.type === "SymbolicLink") continue;
              const realTarget = yield* fs
                .realPath(candidate)
                .pipe(Effect.orElseSucceed(() => null as string | null));
              if (!realTarget || !isPathWithin(path, realDir, realTarget)) continue;
              const stats =
                lstat.type === "Directory"
                  ? yield* measureDirectoryFiles([realTarget], true)
                  : { bytes: Number(lstat.size), fileCount: 1 };
              const removed = yield* fs.remove(realTarget, { recursive: true, force: true }).pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
              if (removed) {
                removedFiles += Math.max(1, stats.fileCount);
                freedBytes += stats.bytes;
              }
            }
          }
        }
        invalidateScanCache();
        return { categoryId: input.categoryId, removedFiles, freedBytes };
      }),
    );
  });

  const storageOpenLocation = Effect.fn("OpenBot.libraryStorageOpenLocation")(function* (input: {
    readonly categoryId: string;
    readonly scope?: string | undefined;
  }) {
    if (input.categoryId === "caches" || input.categoryId === "logs") {
      const dirs = input.categoryId === "caches" ? configuredCacheDirs() : configuredLogDirs();
      for (const dir of dirs) {
        const real = yield* fs
          .realPath(path.resolve(dir))
          .pipe(Effect.orElseSucceed(() => null as string | null));
        if (real) return { path: real };
      }
      return yield* notFound(`Storage location "${input.categoryId}" is not available.`);
    }
    const allowedRoots = yield* resolveAllowedRoots();
    const targetOwner = input.categoryId.startsWith("agent:")
      ? input.categoryId.slice("agent:".length)
      : input.categoryId;
    const match = allowedRoots.find((root) => root.ownerId === targetOwner);
    if (!match) {
      return yield* notFound(`Storage location "${input.categoryId}" is not available.`);
    }
    return { path: match.realPath };
  });

  const previewFile = Effect.fn("OpenBot.libraryPreviewFile")(function* (input: {
    readonly fileId?: string;
    readonly path?: string;
    readonly maxBytes?: number;
  }): Effect.fn.Return<OpenBotLibraryFilePreview, OpenBotChannelError> {
    if (!input.fileId && !input.path) {
      return yield* refused("Either fileId or path is required to preview a file.");
    }
    let allowedRoots: readonly ResolvedRoot[];
    let candidatePath: string;
    let fileId: string | null = null;
    let ownerIdOverride: string | null = null;

    if (input.fileId) {
      const scanned = yield* scanEntries();
      allowedRoots = scanned.allowedRoots;
      const entry = scanned.entriesById.get(input.fileId);
      if (!entry) return yield* notFound(`File "${input.fileId}" not found.`);
      candidatePath = entry.absolutePath;
      fileId = entry.id;
      ownerIdOverride = entry.ownerId;
    } else {
      allowedRoots = yield* resolveAllowedRoots();
      candidatePath = input.path ?? "";
    }

    const verified = yield* resolveWithinAllowedRoots(candidatePath, allowedRoots);
    if (!verified) {
      return yield* refused("Access denied: path is outside allowed library roots.");
    }

    const info = yield* fs
      .stat(verified.realTarget)
      .pipe(Effect.mapError((error) => failed(error, "Could not read file metadata.")));
    if (info.type !== "File") {
      return yield* refused("Only regular files can be previewed.");
    }

    const maxBytes = Math.max(
      1,
      Math.min(
        OPENBOT_LIBRARY_LIMITS.maxPreviewBytes,
        input.maxBytes ?? OPENBOT_LIBRARY_LIMITS.defaultPreviewBytes,
      ),
    );
    const sizeBytes = Number(info.size);
    const bytesToRead = Math.min(sizeBytes, maxBytes + 1);
    const slice = yield* Effect.scoped(
      Effect.gen(function* () {
        if (bytesToRead <= 0) return new Uint8Array(0);
        const handle = yield* fs
          .open(verified.realTarget, { flag: "r" })
          .pipe(Effect.mapError((error) => failed(error, "Could not open file for preview.")));
        const buffer = new Uint8Array(bytesToRead);
        let offset = 0;
        while (offset < bytesToRead) {
          const read = yield* handle
            .read(buffer.subarray(offset))
            .pipe(Effect.mapError((error) => failed(error, "Could not read file contents.")));
          const count = Number(read);
          if (count <= 0) break;
          offset += count;
        }
        return offset < buffer.byteLength ? buffer.subarray(0, offset) : buffer;
      }),
    );
    const truncated = sizeBytes > maxBytes || slice.byteLength > maxBytes;
    const boundedSlice = slice.byteLength > maxBytes ? slice.subarray(0, maxBytes) : slice;
    const name = path.basename(verified.realTarget);
    const relativePath = toPosixRelative(
      path,
      path.relative(verified.root.realPath, verified.realTarget),
    );
    const mimeType = inferMimeType(name);
    const isText = isLikelyTextContent(mimeType, boundedSlice);

    return {
      fileId,
      ownerId: ownerIdOverride ?? verified.root.ownerId,
      name,
      relativePath,
      mimeType,
      sizeBytes,
      encoding: isText ? "utf8" : "base64",
      content: isText
        ? Buffer.from(boundedSlice).toString("utf8")
        : Buffer.from(boundedSlice).toString("base64"),
      truncated,
    };
  });

  const action = Effect.fn("OpenBot.libraryAction")(function* (
    input: OpenBotLibraryAction,
  ): Effect.fn.Return<OpenBotLibraryResult, OpenBotChannelError> {
    switch (input._tag) {
      case "snapshot":
        return { _tag: "snapshot", snapshot: yield* buildSnapshot() };
      case "createFolder":
        return { _tag: "snapshot", snapshot: yield* createFolder(input) };
      case "renameFolder":
        return { _tag: "snapshot", snapshot: yield* renameFolder(input) };
      case "moveFolder":
        return { _tag: "snapshot", snapshot: yield* moveFolder(input) };
      case "deleteFolder":
        return { _tag: "snapshot", snapshot: yield* deleteFolder(input) };
      case "restoreFolder":
        return { _tag: "snapshot", snapshot: yield* restoreFolder(input) };
      case "placeFile":
        return { _tag: "snapshot", snapshot: yield* placeFile(input) };
      case "toggleStar":
        return { _tag: "snapshot", snapshot: yield* toggleStar(input) };
      case "removeEntry":
        return { _tag: "snapshot", snapshot: yield* removeEntry(input) };
      case "unhideEntry":
        return { _tag: "snapshot", snapshot: yield* unhideEntry(input) };
      case "search":
        return { _tag: "search", result: yield* search(input) };
      case "storage":
        return { _tag: "storage", storage: yield* storageBreakdown() };
      case "storageOverview":
        return { _tag: "storageOverview", overview: yield* storageOverview(input) };
      case "storageClear":
        return { _tag: "storageCleared", ...(yield* storageClear(input)) };
      case "storageOpenLocation":
        return { _tag: "storageLocation", ...(yield* storageOpenLocation(input)) };
      case "preview":
        return { _tag: "preview", preview: yield* previewFile(input) };
    }
  });

  return {
    snapshot: buildSnapshot,
    folderState: () => ({
      revision: state.revision,
      folders: state.folders.map((folder) => ({ ...folder })),
      placement: { ...state.placement },
    }),
    createFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    restoreFolder,
    placeFile,
    placeInPath,
    toggleStar,
    removeEntry,
    unhideEntry,
    registerEntry,
    removeAgent,
    reconcileAgents,
    removeFiles,
    invalidateCache: invalidateScanCache,
    search,
    storageBreakdown,
    storageOverview,
    storageClear,
    storageOpenLocation,
    previewFile,
    action,
  };
});
