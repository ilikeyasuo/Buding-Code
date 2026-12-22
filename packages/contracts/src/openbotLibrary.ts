import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const FolderName = Schema.NonEmptyString.check(Schema.isMaxLength(80));

export const OPENBOT_LIBRARY_LIMITS = {
  folders: 500,
  folderName: 80,
  levels: 5,
  placements: 20_000,
  filesPerAction: 2_000,
  defaultPreviewBytes: 128 * 1024,
  maxPreviewBytes: 1024 * 1024,
} as const;

const OPENBOT_LIBRARY_FILE_SOURCES = ["workspace", "attachment", "generated"] as const;
export const OpenBotLibraryFileSource = Schema.Literals(OPENBOT_LIBRARY_FILE_SOURCES);
export type OpenBotLibraryFileSource = typeof OpenBotLibraryFileSource.Type;

export const OpenBotLibraryFolder = Schema.Struct({
  id: Id,
  ownerId: Id,
  name: FolderName,
  parentId: Schema.optionalKey(Id),
});
export type OpenBotLibraryFolder = typeof OpenBotLibraryFolder.Type;

export const OpenBotLibraryEntry = Schema.Struct({
  id: Id,
  ownerId: Id,
  name: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  relativePath: Schema.String.check(Schema.isMaxLength(2048)),
  absolutePath: Schema.String.check(Schema.isMaxLength(4096)),
  source: OpenBotLibraryFileSource,
  mimeType: Schema.String.check(Schema.isMaxLength(256)),
  sizeBytes: Schema.Int,
  updatedAt: Schema.String,
  folderId: Schema.NullOr(Id),
  starred: Schema.Boolean,
});
export type OpenBotLibraryEntry = typeof OpenBotLibraryEntry.Type;

export const OpenBotLibraryOwnerStorage = Schema.Struct({
  ownerId: Id,
  label: Schema.String.check(Schema.isMaxLength(256)),
  fileCount: Schema.Int,
  totalBytes: Schema.Int,
});
export type OpenBotLibraryOwnerStorage = typeof OpenBotLibraryOwnerStorage.Type;

export const OpenBotLibraryStorageBreakdown = Schema.Struct({
  scannedAt: Schema.String,
  totalFiles: Schema.Int,
  totalBytes: Schema.Int,
  owners: Schema.Array(OpenBotLibraryOwnerStorage),
});
export type OpenBotLibraryStorageBreakdown = typeof OpenBotLibraryStorageBreakdown.Type;

export const OpenBotLibrarySnapshot = Schema.Struct({
  revision: Schema.Int,
  folders: Schema.Array(OpenBotLibraryFolder),
  placement: Schema.Record(Schema.String, Id),
  starredIds: Schema.Array(Id),
  entries: Schema.Array(OpenBotLibraryEntry),
  storage: OpenBotLibraryStorageBreakdown,
});
export type OpenBotLibrarySnapshot = typeof OpenBotLibrarySnapshot.Type;

export const OpenBotLibraryFilePreview = Schema.Struct({
  fileId: Schema.NullOr(Id),
  ownerId: Id,
  name: Schema.String.check(Schema.isMaxLength(512)),
  relativePath: Schema.String.check(Schema.isMaxLength(2048)),
  mimeType: Schema.String.check(Schema.isMaxLength(256)),
  sizeBytes: Schema.Int,
  encoding: Schema.Literals(["utf8", "base64"]),
  content: Schema.String,
  truncated: Schema.Boolean,
});
export type OpenBotLibraryFilePreview = typeof OpenBotLibraryFilePreview.Type;

export const OpenBotLibrarySearchResult = Schema.Struct({
  entries: Schema.Array(OpenBotLibraryEntry),
  total: Schema.Int,
  truncated: Schema.Boolean,
});
export type OpenBotLibrarySearchResult = typeof OpenBotLibrarySearchResult.Type;

export const OpenBotStorageCategory = Schema.Struct({
  id: Id,
  label: Schema.String.check(Schema.isMaxLength(256)),
  bytes: Schema.Int,
  fileCount: Schema.Int,
  clearable: Schema.Boolean,
  path: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096)))),
});
export type OpenBotStorageCategory = typeof OpenBotStorageCategory.Type;

export const OpenBotStorageOverview = Schema.Struct({
  scannedAt: Schema.String,
  scope: Schema.String,
  totalBytes: Schema.Int,
  totalFiles: Schema.Int,
  categories: Schema.Array(OpenBotStorageCategory),
  disk: Schema.NullOr(
    Schema.Struct({
      totalBytes: Schema.Int,
      freeBytes: Schema.Int,
      availableBytes: Schema.Int,
    }),
  ),
});
export type OpenBotStorageOverview = typeof OpenBotStorageOverview.Type;

export const OpenBotLibraryAction = Schema.Union([
  Schema.TaggedStruct("snapshot", {}),
  Schema.TaggedStruct("createFolder", {
    ownerId: Id,
    name: FolderName,
    parentId: Schema.optionalKey(Id),
    folderId: Schema.optionalKey(Id),
    fileIds: Schema.optionalKey(Schema.Array(Id)),
  }),
  Schema.TaggedStruct("renameFolder", {
    folderId: Id,
    name: FolderName,
  }),
  Schema.TaggedStruct("moveFolder", {
    folderId: Id,
    parentId: Schema.NullOr(Id),
    beforeFolderId: Schema.optionalKey(Schema.NullOr(Id)),
  }),
  Schema.TaggedStruct("deleteFolder", {
    folderId: Id,
  }),
  Schema.TaggedStruct("restoreFolder", {
    folderId: Id,
  }),
  Schema.TaggedStruct("placeFile", {
    fileId: Schema.optionalKey(Id),
    fileIds: Schema.optionalKey(Schema.Array(Id)),
    folderId: Schema.NullOr(Id),
  }),
  Schema.TaggedStruct("toggleStar", {
    fileId: Id,
    starred: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("removeEntry", {
    fileId: Id,
    deleteFromDisk: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("unhideEntry", {
    fileId: Id,
  }),
  Schema.TaggedStruct("search", {
    query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
    ownerId: Schema.optionalKey(Id),
    folderId: Schema.optionalKey(Schema.NullOr(Id)),
    starredOnly: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("storage", {}),
  Schema.TaggedStruct("storageOverview", {
    scope: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("storageClear", {
    categoryId: Id,
    scope: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("storageOpenLocation", {
    categoryId: Id,
    scope: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
  Schema.TaggedStruct("preview", {
    fileId: Schema.optionalKey(Id),
    path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
    maxBytes: Schema.optionalKey(Schema.Int),
  }),
]);
export type OpenBotLibraryAction = typeof OpenBotLibraryAction.Type;

export const OpenBotLibraryResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotLibrarySnapshot,
  }),
  Schema.TaggedStruct("search", {
    result: OpenBotLibrarySearchResult,
  }),
  Schema.TaggedStruct("storage", {
    storage: OpenBotLibraryStorageBreakdown,
  }),
  Schema.TaggedStruct("storageOverview", {
    overview: OpenBotStorageOverview,
  }),
  Schema.TaggedStruct("storageCleared", {
    categoryId: Id,
    removedFiles: Schema.Int,
    freedBytes: Schema.Int,
  }),
  Schema.TaggedStruct("storageLocation", {
    path: Schema.String,
  }),
  Schema.TaggedStruct("preview", {
    preview: OpenBotLibraryFilePreview,
  }),
]);
export type OpenBotLibraryResult = typeof OpenBotLibraryResult.Type;
