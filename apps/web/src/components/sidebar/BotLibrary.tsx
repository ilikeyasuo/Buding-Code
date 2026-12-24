import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deletePendingAttachmentUpload,
  runAttachmentUploadCycle,
} from "@t3tools/client-runtime/state/attachments";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { AttachmentCreateUploadUrlInput } from "@t3tools/contracts/assets";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { MessageId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "@t3tools/contracts/chatAttachment";
import {
  OPENBOT_LIBRARY_LIMITS,
  type OpenBotLibraryFilePreview,
  type OpenBotLibraryFileSource,
  type OpenBotLibrarySnapshot,
  type OpenBotLibraryStorageBreakdown,
} from "@t3tools/contracts/openbotLibrary";
import type { OpenBotSpreadsheetFile } from "@t3tools/contracts/openbotSpreadsheet";
import {
  filePreviewKind,
  officePreviewKind,
  type OfficePreviewKind,
} from "@t3tools/shared/filePreview";
import { useNavigate } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { Plural, T, Var, part, plural, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FilmIcon,
  FolderIcon,
  FolderInputIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  HardDriveIcon,
  InboxIcon,
  LayersIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  ListIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  SearchIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
  UserIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import { lazy, Suspense, useContext, useEffect, useRef, useState, type MouseEvent } from "react";

import { resolveAssetUrl } from "../../assets/assetUrls";
import { useOpenBotMessage } from "../chat/citationProcedure";
import { requestConfirmDialog } from "../../confirmDialog";
import { getFormattingLocale } from "../../i18n/runtime";
import { formatBytes } from "../../lib/formatBytes";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { useRemoteOpenResolution } from "../../remoteOpen";
import { assetEnvironment } from "../../state/assets";
import { attachmentEnvironment } from "../../state/attachments";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { environmentProjects, projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { readPreparedConnection, useEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { AudioPreview } from "../files/AudioPreview";
import { FileMarkdownPreview } from "../files/FileMarkdownPreview";
import { FileSurfaceLoading } from "../files/fileSurfaceChrome";
import { downloadMedia } from "../media/mediaContent";
import {
  revealInFileExplorerLabelForKind,
  revealInFileExplorerLabelForOs,
} from "../preview/fileExplorerLabel";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { toastManager } from "../ui/toast";
import { useBotDirectMessages } from "./botDirectMessages";
import { BotSpreadsheetEditorPanel } from "./BotSpreadsheetEditor";
import { LibraryMachineResources } from "./LibraryMachineResources";
import { LibraryStorageOverview } from "./LibraryStorageOverview";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

const PdfViewer = lazy(() => import("../files/PdfViewer"));
const OfficeViewer = lazy(() => import("../files/OfficeViewer"));

export interface BotLibraryItem {
  readonly id: string;
  readonly name: string;
  readonly path?: string | null;
  readonly absolutePath?: string | null;
  readonly source?: OpenBotLibraryFileSource;
  readonly mimeType?: string | null;
  readonly sizeBytes: number;
  readonly ownerId: string | null;
  readonly ownerName?: string | null;
  readonly folderId?: string | null;
  readonly starred?: boolean;
  readonly updatedAt?: string | null;
  readonly previewUrl?: string | null;
  readonly messageId?: string | null;
  readonly conversationId?: string | null;
  readonly conversationTitle?: string | null;
}

export interface BotLibraryFolder {
  readonly id: string;
  readonly name: string;
  readonly parentId?: string | null;
  readonly ownerId?: string | null;
}

export interface BotLibraryStorageOwner {
  readonly ownerId: string | null;
  readonly ownerName: string;
  readonly bytes: number;
  readonly fileCount?: number;
}

export interface BotLibraryUploadContext {
  readonly ownerId: string | null;
  readonly folderId: string | null;
}

export interface BotLibraryPanelProps {
  readonly environmentId?: EnvironmentId;
  readonly label?: string | null;
  readonly activeItemId?: string | null;
  readonly items?: readonly BotLibraryItem[];
  readonly folders?: readonly BotLibraryFolder[];
  readonly storageByOwner?: readonly BotLibraryStorageOwner[];
  readonly storageScannedAt?: string | null;
  readonly storageTotalFiles?: number | null;
  readonly snapshotRevision?: number;
  readonly busy?: boolean;
  readonly canManage?: boolean;
  readonly canUpload?: boolean;
  readonly canOpenExternal?: boolean;
  readonly revealLabel?: string;
  readonly resolveThumbnailUrl?: (item: BotLibraryItem) => Promise<string | null>;
  readonly getThumbnailUrl?: (item: BotLibraryItem) => string | null;
  readonly onCreateFolder?: (input: {
    readonly name: string;
    readonly parentId?: string | null;
    readonly ownerId?: string | null;
  }) => void | Promise<void>;
  readonly onRenameFolder?: (folderId: string, name: string) => void | Promise<void>;
  readonly onMoveFolder?: (folderId: string, parentId: string | null) => void | Promise<void>;
  readonly onDeleteFolder?: (folderId: string) => void | Promise<void>;
  readonly onPlaceFile?: (itemId: string, folderId: string | null) => void | Promise<void>;
  readonly onDeleteFile?: (item: BotLibraryItem, deleteFromDisk: boolean) => void | Promise<void>;
  readonly onDownloadFile?: (item: BotLibraryItem) => void | Promise<void>;
  readonly onUploadFiles?: (
    files: readonly File[],
    context: BotLibraryUploadContext,
  ) => void | Promise<void>;
  readonly onOpenInSystem?: (item: BotLibraryItem) => void | Promise<void>;
  readonly onRevealInFileManager?: (item: BotLibraryItem) => void | Promise<void>;
  readonly onJumpToChat?: (item: BotLibraryItem) => void | Promise<void>;
  readonly canJumpToChat?: (item: BotLibraryItem) => boolean;
  readonly onRefreshStorage?: () => void | Promise<void>;
  readonly onStorageCleared?: () => void;
  readonly onToggleStar?: (itemId: string, nextStarred: boolean) => void | Promise<void>;
  readonly onSearch?: (query: string) => void | Promise<void>;
  readonly onOpenFile?: (item: BotLibraryItem) => void | Promise<void>;
}

type LibraryScope =
  | { readonly kind: "all" }
  | { readonly kind: "recent" }
  | { readonly kind: "starred" }
  | { readonly kind: "unsorted" }
  | { readonly kind: "source"; readonly source: OpenBotLibraryFileSource }
  | { readonly kind: "owner"; readonly ownerId: string | null }
  | { readonly kind: "folder"; readonly folderId: string };

type LibrarySectionTab = "files" | "storage";
type ViewMode = "mosaic" | "grid" | "list";
type FileTypeFilter = "all" | "image" | "document" | "code" | "spreadsheet" | "media" | "other";
type FileSortMode = "newest" | "largest" | "name";

type LibraryBatchKind = "download" | "move" | "remove" | "delete";

type SelectionPillStep =
  | { readonly kind: "actions" }
  | { readonly kind: "confirm"; readonly deleteFromDisk: boolean }
  | {
      readonly kind: "working";
      readonly action: LibraryBatchKind;
      readonly done: number;
      readonly total: number;
    };

const ALL_SCOPE: LibraryScope = { kind: "all" };
const RECENT_SCOPE: LibraryScope = { kind: "recent" };
const STARRED_SCOPE: LibraryScope = { kind: "starred" };
const UNSORTED_SCOPE: LibraryScope = { kind: "unsorted" };

const CODE_OWNER_SENTINEL = "__code__";
const RECENT_WINDOW_MS = 7 * 86_400_000;
const MOSAIC_MAX_COLUMNS = 4;
const MOSAIC_MIN_TILE_WIDTH = 200;
const MOSAIC_GAP_PX = 12;

const EMPTY_ITEMS: readonly BotLibraryItem[] = [];
const EMPTY_FOLDERS: readonly BotLibraryFolder[] = [];

const STORAGE_BAR_TONES = [
  "bg-primary",
  "bg-info",
  "bg-success",
  "bg-warning",
  "bg-muted-foreground",
] as const;

const DEPTH_PADDING = ["ps-2", "ps-5", "ps-8", "ps-11", "ps-14"] as const;

const FILE_SOURCES: readonly OpenBotLibraryFileSource[] = ["workspace", "attachment", "generated"];

function isRecentTimestamp(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed < RECENT_WINDOW_MS;
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function formatDayGroupLabel(
  iso: string | null | undefined,
  now: Date,
  todayLabel: string,
  yesterdayLabel: string,
  earlierLabel: string,
): string {
  if (!iso) return earlierLabel;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return earlierLabel;
  const date = new Date(parsed);
  const days = Math.round((startOfLocalDay(now) - startOfLocalDay(date)) / 86_400_000);
  if (days === 0) return todayLabel;
  if (days === 1) return yesterdayLabel;
  return new Intl.DateTimeFormat(getFormattingLocale(), {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

function formatTimeOfDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  return new Intl.DateTimeFormat(getFormattingLocale(), {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(parsed));
}

function isSelectModifierClick(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey;
}

function buildFolderTree(
  folders: readonly BotLibraryFolder[],
  parentId: string | null = null,
  depth = 0,
  visited = new Set<string>(),
): ReadonlyArray<{ readonly folder: BotLibraryFolder; readonly depth: number }> {
  if (depth >= 5) return [];
  const rows: Array<{ readonly folder: BotLibraryFolder; readonly depth: number }> = [];
  for (const folder of folders) {
    const normalizedParent = folder.parentId ?? null;
    if (normalizedParent !== parentId || visited.has(folder.id)) continue;
    visited.add(folder.id);
    rows.push({ folder, depth });
    rows.push(...buildFolderTree(folders, folder.id, depth + 1, visited));
  }
  return rows;
}

function collectFolderBranch(
  folders: readonly BotLibraryFolder[],
  rootId: string,
): ReadonlySet<string> {
  const ids = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        grew = true;
      }
    }
  }
  return ids;
}

function folderChainOf(
  folders: readonly BotLibraryFolder[],
  folderId: string,
): readonly BotLibraryFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chain: BotLibraryFolder[] = [];
  const visited = new Set<string>();
  let current: string | null | undefined = folderId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const folder = byId.get(current);
    if (!folder) break;
    chain.unshift(folder);
    current = folder.parentId;
  }
  return chain;
}

function deriveStorageByOwner(
  items: readonly BotLibraryItem[],
  codeOwnerLabel: string,
): readonly BotLibraryStorageOwner[] {
  const byOwner = new Map<
    string,
    { ownerId: string | null; ownerName: string; bytes: number; fileCount: number }
  >();
  for (const item of items) {
    const key = item.ownerId ?? CODE_OWNER_SENTINEL;
    const existing = byOwner.get(key);
    if (existing) {
      existing.bytes += item.sizeBytes;
      existing.fileCount += 1;
    } else {
      byOwner.set(key, {
        ownerId: item.ownerId,
        ownerName: item.ownerName?.trim() || (item.ownerId ? item.ownerId : codeOwnerLabel),
        bytes: item.sizeBytes,
        fileCount: 1,
      });
    }
  }
  return [...byOwner.values()].sort((left, right) => right.bytes - left.bytes);
}

function folderDepthOf(folders: readonly BotLibraryFolder[], folderId: string): number {
  return folderChainOf(folders, folderId).length;
}

function folderPathLabel(folders: readonly BotLibraryFolder[], folderId: string): string {
  return folderChainOf(folders, folderId)
    .map((folder) => folder.name)
    .join(" / ");
}

function folderSubtreeHeight(folders: readonly BotLibraryFolder[], folderId: string): number {
  let maxChild = 0;
  for (const folder of folders) {
    if ((folder.parentId ?? null) === folderId) {
      maxChild = Math.max(maxChild, folderSubtreeHeight(folders, folder.id));
    }
  }
  return 1 + maxChild;
}

function classifyFileType(item: BotLibraryItem): Exclude<FileTypeFilter, "all"> {
  const mime = (item.mimeType ?? "").toLowerCase();
  const lower = item.name.toLowerCase();
  if (
    mime.startsWith("image/") ||
    /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif|heic|heif)$/u.test(lower)
  ) {
    return "image";
  }
  if (
    mime.includes("spreadsheet") ||
    mime === "text/csv" ||
    /\.(?:xlsx|xls|csv|tsv|ods|numbers)$/u.test(lower)
  ) {
    return "spreadsheet";
  }
  if (
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    /\.(?:mp3|wav|m4a|ogg|flac|aac|mp4|mov|webm|mkv|avi)$/u.test(lower)
  ) {
    return "media";
  }
  if (
    mime.includes("json") ||
    mime.includes("javascript") ||
    mime.includes("typescript") ||
    /\.(?:ts|tsx|js|jsx|mjs|cjs|json|py|rs|go|sh|bash|zsh|css|scss|html|xml|yml|yaml|toml|sql|rb|java|kt|swift|c|cpp|h|hpp)$/u.test(
      lower,
    )
  ) {
    return "code";
  }
  if (
    mime.startsWith("text/") ||
    mime === "application/pdf" ||
    /\.(?:md|mdx|txt|pdf|doc|docx|rtf|ppt|pptx|epub)$/u.test(lower)
  ) {
    return "document";
  }
  return "other";
}

function parentDirectoryOf(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (slash < 0) return ".";
  if (slash === 0) return "/";
  return filePath.slice(0, slash);
}

function rootDirectoryForRelativePath(absolutePath: string, relativePath: string): string {
  const normalizedAbs = absolutePath.replace(/\\/gu, "/");
  const normalizedRel = relativePath.replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (normalizedRel.length > 0 && normalizedAbs.endsWith(`/${normalizedRel}`)) {
    const rootLength = absolutePath.length - normalizedRel.length - 1;
    return rootLength > 0 ? absolutePath.slice(0, rootLength) : "/";
  }
  return parentDirectoryOf(absolutePath);
}

function base64ToBlobUrl(content: string, mimeType: string): string {
  const binary = window.atob(content);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const blob = new Blob([bytes], { type: mimeType || "application/octet-stream" });
  return URL.createObjectURL(blob);
}

async function tryDownloadMediaUrl(url: string, fileName: string): Promise<boolean> {
  try {
    await downloadMedia(url, fileName);
    return true;
  } catch {
    return false;
  }
}

function canCopyImagesToClipboard(): boolean {
  return (
    typeof ClipboardItem !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  );
}

async function copyImageUrlToClipboard(src: string): Promise<boolean> {
  if (!canCopyImagesToClipboard()) return false;
  try {
    const response = await fetch(src);
    if (!response.ok) return false;
    const blob = await response.blob();
    if (blob.type === "image/png") {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    }
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx?.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((next) => resolve(next), "image/png"),
    );
    if (!pngBlob) return false;
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    return true;
  } catch {
    return false;
  }
}

interface RichLibraryPreviewState {
  readonly item: BotLibraryItem;
  readonly kind: "pdf" | "audio" | "office";
  readonly officeKind?: OfficePreviewKind;
  readonly src: string;
  readonly isBlobUrl: boolean;
}

const MAX_WORKSPACE_TEXT_UPLOAD_BYTES = 4 * 1024 * 1024;

function normalizeLibraryLookupPath(value: string): string {
  return value
    .trim()
    .replace(/\\/gu, "/")
    .replace(/^\.\/+/u, "")
    .replace(/^\/+/u, "");
}

function findLibraryItemByActiveId(
  items: readonly BotLibraryItem[],
  activeItemId: string | null | undefined,
): BotLibraryItem | null {
  const trimmed = activeItemId?.trim() ?? "";
  if (!trimmed) return null;
  const exactId = items.find((item) => item.id === trimmed);
  if (exactId) return exactId;
  const exactAbsolute = items.find((item) => item.absolutePath === trimmed);
  if (exactAbsolute) return exactAbsolute;
  const normalized = normalizeLibraryLookupPath(trimmed);
  const exactPath = items.find(
    (item) =>
      item.path !== null &&
      item.path !== undefined &&
      normalizeLibraryLookupPath(item.path) === normalized,
  );
  if (exactPath) return exactPath;
  const suffix = `/${normalized}`;
  const suffixMatch = items.find((item) => {
    const abs = item.absolutePath?.replace(/\\/gu, "/");
    const rel = item.path?.replace(/\\/gu, "/");
    return (abs && abs.endsWith(suffix)) || (rel && rel.endsWith(suffix));
  });
  if (suffixMatch) return suffixMatch;
  return items.find((item) => item.name === trimmed) ?? null;
}

function sanitizeUploadFileName(rawName: string): string {
  const base = rawName.split(/[\\/]/u).at(-1) ?? rawName;
  const cleaned = base.replace(/\0/gu, "").trim();
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "uploaded-file";
}

async function decodeUtf8TextUpload(file: File): Promise<string | null> {
  if (file.size > MAX_WORKSPACE_TEXT_UPLOAD_BYTES) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sampleLen = Math.min(bytes.byteLength, 8192);
  for (let index = 0; index < sampleLen; index += 1) {
    if (bytes[index] === 0) return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

class LibraryUploadTransportError extends Schema.TaggedError<LibraryUploadTransportError>()(
  "LibraryUploadTransportError",
  {
    message: Schema.String,
  },
) {}

async function postLibraryUploadBytes(
  url: string,
  mimeType: string,
  file: File,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": mimeType },
    body: file,
    signal,
  });
  if (!response.ok) {
    throw new Error(`Upload failed (${response.status})`);
  }
}

async function uploadAttachmentToLibrary(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentId: EnvironmentId;
  readonly file: File;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> {
  const { registry, environmentId, file } = input;
  const rawMime = file.type.trim().toLowerCase() || "application/octet-stream";
  const imageMime = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find(
    (supported) => supported === rawMime,
  );
  const upload: AttachmentCreateUploadUrlInput =
    imageMime && file.size > 0 && file.size <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      ? {
          type: "image",
          name: sanitizeUploadFileName(file.name),
          mimeType: imageMime,
          sizeBytes: file.size,
        }
      : {
          type: "file",
          name: sanitizeUploadFileName(file.name),
          mimeType: rawMime,
          sizeBytes: Math.max(1, file.size),
        };
  const outcome = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId,
      upload,
      resolveUploadUrl: (relativeUrl) => {
        const connection = readPreparedConnection(environmentId);
        return connection ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl) : null;
      },
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) => postLibraryUploadBytes(url, upload.mimeType, file, signal),
          catch: (cause) =>
            new LibraryUploadTransportError({
              message: cause instanceof Error ? cause.message : "Upload failed",
            }),
        }),
    }),
  );
  if (outcome.status === "uploaded") {
    return { ok: true };
  }
  if (outcome.attachmentId) {
    deletePendingAttachmentUpload({
      registry,
      remove: attachmentEnvironment.remove,
      environmentId,
      attachmentId: outcome.attachmentId,
    });
  }
  return { ok: false, error: outcome.error };
}

function triggerFileDownload(preview: OpenBotLibraryFilePreview) {
  let blob: Blob;
  if (preview.encoding === "base64") {
    const binary = window.atob(preview.content);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    blob = new Blob([bytes], { type: preview.mimeType || "application/octet-stream" });
  } else {
    blob = new Blob([preview.content], { type: preview.mimeType || "text/plain;charset=utf-8" });
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = preview.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FileTypeIcon({ item }: { readonly item: BotLibraryItem }) {
  const kind = classifyFileType(item);
  if (kind === "image") {
    return <FileImageIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (kind === "spreadsheet") {
    return <FileSpreadsheetIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (kind === "media") {
    return <FilmIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (kind === "code") {
    return <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (kind === "document") {
    return <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  return <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

function canPlaceItemInFolder(
  item: BotLibraryItem,
  targetOwnerId: string | null,
  folderById: ReadonlyMap<string, BotLibraryFolder>,
): boolean {
  if ((item.ownerId ?? null) === targetOwnerId) return true;
  if (
    item.ownerId === null ||
    item.ownerId === "attachments" ||
    item.ownerId === "shared" ||
    item.source === "attachment" ||
    item.source === "generated"
  ) {
    if (!item.folderId) return true;
    const currentFolder = folderById.get(item.folderId);
    return !currentFolder || (currentFolder.ownerId ?? null) === targetOwnerId;
  }
  return false;
}

function LibraryImageThumbnail({
  item,
  cachedUrl,
  resolveThumbnailUrl,
  variant,
}: {
  readonly item: BotLibraryItem;
  readonly cachedUrl: string | null;
  readonly resolveThumbnailUrl?: ((item: BotLibraryItem) => Promise<string | null>) | undefined;
  readonly variant: "list" | "grid" | "mosaic" | "strip";
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = cachedUrl ?? item.previewUrl ?? null;
  const failed = url !== null && failedUrl === url;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lazily mint signed asset URL for visible image thumbnails.
  useEffect(() => {
    if (url || !resolveThumbnailUrl) return;
    void resolveThumbnailUrl(item);
  }, [item, resolveThumbnailUrl, url]);

  if (!url || failed) {
    if (variant === "list") {
      return <FileTypeIcon item={item} />;
    }
    if (variant === "strip") {
      return (
        <span className="flex size-full items-center justify-center bg-muted">
          <FileImageIcon className="size-4 text-muted-foreground" aria-hidden />
        </span>
      );
    }
    return (
      <div className="flex h-28 w-full items-center justify-center rounded-md bg-muted/40">
        <FileImageIcon className="size-6 text-muted-foreground/70" aria-hidden />
      </div>
    );
  }

  if (variant === "list") {
    return (
      <span className="size-8 shrink-0 overflow-hidden rounded-md border bg-muted/40">
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedUrl(url)}
          className="size-full object-cover"
        />
      </span>
    );
  }

  if (variant === "strip") {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setFailedUrl(url)}
        className="size-full object-cover"
      />
    );
  }

  if (variant === "grid") {
    return (
      <div className="h-28 w-full overflow-hidden rounded-md bg-muted/30">
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailedUrl(url)}
          className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={item.name}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailedUrl(url)}
      className="block max-h-80 w-full object-cover"
    />
  );
}

function LibraryImageLightbox({
  images,
  initialIndex,
  getThumbnailUrl,
  resolveThumbnailUrl,
  onDownload,
  onOpenInSystem,
  onRevealInFileManager,
  revealLabel,
  onClose,
}: {
  readonly images: readonly BotLibraryItem[];
  readonly initialIndex: number;
  readonly getThumbnailUrl?: ((item: BotLibraryItem) => string | null) | undefined;
  readonly resolveThumbnailUrl?: ((item: BotLibraryItem) => Promise<string | null>) | undefined;
  readonly onDownload?: ((item: BotLibraryItem) => void | Promise<void>) | undefined;
  readonly onOpenInSystem?: ((item: BotLibraryItem) => void | Promise<void>) | undefined;
  readonly onRevealInFileManager?: ((item: BotLibraryItem) => void | Promise<void>) | undefined;
  readonly revealLabel?: string | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const [index, setIndex] = useState(Math.max(0, Math.min(initialIndex, images.length - 1)));
  const [scale, setScale] = useState(1);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const current = images[index] ?? images[0];
  const currentUrl = current ? (getThumbnailUrl?.(current) ?? current.previewUrl ?? null) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Request image URL for the active lightbox image if not yet cached.
  useEffect(() => {
    if (!current || currentUrl || !resolveThumbnailUrl) return;
    void resolveThumbnailUrl(current);
  }, [current, currentUrl, resolveThumbnailUrl]);

  const stepImage = (delta: number) => {
    if (images.length < 2) return;
    setScale(1);
    setIndex((prev) => (prev + delta + images.length) % images.length);
  };

  const adjustZoom = (factor: number) => {
    setScale((prev) => Math.max(1, Math.min(6, Math.round(prev * factor * 100) / 100)));
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keyboard navigation and zoom shortcuts while the image lightbox is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepImage(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepImage(1);
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        adjustZoom(1.25);
      } else if (event.key === "-") {
        event.preventDefault();
        adjustZoom(0.8);
      } else if (event.key === "0") {
        event.preventDefault();
        setScale(1);
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown);
  }, [adjustZoom, ownerWindow, stepImage]);

  if (!current) return null;

  const isFailed = failedId === current.id;
  const isLoaded = loadedId === current.id;
  const canCopy = canCopyImagesToClipboard() && Boolean(currentUrl) && !isFailed;

  const handleCopy = async () => {
    if (!currentUrl) return;
    const ok = await copyImageUrlToClipboard(currentUrl);
    if (ok) {
      setCopiedId(current.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === current.id ? null : prev)), 1500);
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not copy image`,
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div className="min-w-0">
              <DialogTitle>{current.name}</DialogTitle>
              <DialogDescription>
                {[
                  current.path ?? current.name,
                  formatBytes(current.sizeBytes),
                  images.length > 1 ? `${index + 1} / ${images.length}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </DialogDescription>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon-xs"
                variant="outline"
                disabled={scale <= 1}
                aria-label={gt`Zoom out`}
                onClick={() => adjustZoom(0.8)}
              >
                <ZoomOutIcon className="size-3.5" aria-hidden />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                aria-label={gt`Reset zoom`}
                onClick={() => setScale(1)}
              >
                {Math.round(scale * 100)}%
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="outline"
                disabled={scale >= 6}
                aria-label={gt`Zoom in`}
                onClick={() => adjustZoom(1.25)}
              >
                <ZoomInIcon className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div
              className="scrollbar-gutter-both relative flex h-[60vh] items-center justify-center overflow-auto rounded-lg border bg-muted/30 p-3"
              onWheel={(event) => {
                if (!event.ctrlKey && !event.metaKey) return;
                event.preventDefault();
                adjustZoom(event.deltaY < 0 ? 1.15 : 0.87);
              }}
            >
              {images.length > 1 ? (
                <div className="absolute left-2 top-1/2 z-10 -translate-y-1/2">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="secondary"
                    aria-label={gt`Previous image`}
                    onClick={() => stepImage(-1)}
                  >
                    <ChevronLeftIcon className="size-4" aria-hidden />
                  </Button>
                </div>
              ) : null}

              {isFailed ? (
                <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
                  <FileImageIcon className="size-8 opacity-60" aria-hidden />
                  <p>
                    <T>Image preview unavailable.</T>
                  </p>
                </div>
              ) : currentUrl ? (
                <>
                  {!isLoaded ? (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                      <Spinner className="size-5" />
                    </div>
                  ) : null}
                  <img
                    key={current.id}
                    src={currentUrl}
                    alt={current.name}
                    onLoad={() => setLoadedId(current.id)}
                    onError={() => setFailedId(current.id)}
                    onDoubleClick={() => setScale((prev) => (prev > 1 ? 1 : 2))}
                    style={scale > 1 ? { transform: `scale(${scale})` } : undefined}
                    className={cn(
                      "max-h-full max-w-full rounded object-contain transition-transform duration-150",
                      scale > 1 ? "cursor-zoom-out" : "cursor-zoom-in",
                    )}
                  />
                </>
              ) : (
                <Spinner className="size-5" />
              )}

              {images.length > 1 ? (
                <div className="absolute right-2 top-1/2 z-10 -translate-y-1/2">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="secondary"
                    aria-label={gt`Next image`}
                    onClick={() => stepImage(1)}
                  >
                    <ChevronRightIcon className="size-4" aria-hidden />
                  </Button>
                </div>
              ) : null}
            </div>

            {images.length > 1 ? (
              <div
                className="flex items-center gap-1.5 overflow-x-auto pb-1"
                role="listbox"
                aria-label={gt`Library images`}
              >
                {images.map((image, idx) => {
                  const active = idx === index;
                  return (
                    <button
                      key={image.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      aria-label={image.name}
                      onClick={() => {
                        setScale(1);
                        setIndex(idx);
                      }}
                      className={cn(
                        "size-12 shrink-0 overflow-hidden rounded-md border-2 transition-all",
                        active
                          ? "border-primary ring-2 ring-primary/30"
                          : "border-transparent opacity-65 hover:opacity-100",
                      )}
                    >
                      <LibraryImageThumbnail
                        item={image}
                        cachedUrl={getThumbnailUrl?.(image) ?? null}
                        resolveThumbnailUrl={resolveThumbnailUrl}
                        variant="strip"
                      />
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          {canCopy ? (
            <Button type="button" variant="outline" onClick={() => void handleCopy()}>
              {copiedId === current.id ? (
                <CheckIcon className="size-3.5" aria-hidden />
              ) : (
                <CopyIcon className="size-3.5" aria-hidden />
              )}
              {copiedId === current.id ? <T>Copied</T> : <T>Copy image</T>}
            </Button>
          ) : null}
          {onOpenInSystem && current.absolutePath ? (
            <Button type="button" variant="outline" onClick={() => void onOpenInSystem(current)}>
              <ExternalLinkIcon className="size-3.5" aria-hidden />
              <T context="verb, opens a file">Open</T>
            </Button>
          ) : null}
          {onRevealInFileManager && current.absolutePath && revealLabel ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void onRevealInFileManager(current)}
            >
              <FolderOpenIcon className="size-3.5" aria-hidden />
              {revealLabel}
            </Button>
          ) : null}
          {onDownload ? (
            <Button type="button" variant="outline" onClick={() => void onDownload(current)}>
              <DownloadIcon className="size-3.5" aria-hidden />
              <T>Download</T>
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={onClose}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function LibraryMosaicGrid({
  items,
  selecting,
  canManage,
  selectedFileSet,
  focusedItemId,
  folderById,
  selectedFolderId,
  getThumbnailUrl,
  resolveThumbnailUrl,
  ownerDisplayName,
  onActivateItem,
  onToggleSelect,
  onToggleStar,
  renderActionsMenu,
  busy,
}: {
  readonly items: readonly BotLibraryItem[];
  readonly selecting: boolean;
  readonly canManage: boolean;
  readonly selectedFileSet: ReadonlySet<string>;
  readonly focusedItemId: string | null;
  readonly folderById: ReadonlyMap<string, BotLibraryFolder>;
  readonly selectedFolderId: string | null;
  readonly getThumbnailUrl?: ((item: BotLibraryItem) => string | null) | undefined;
  readonly resolveThumbnailUrl?: ((item: BotLibraryItem) => Promise<string | null>) | undefined;
  readonly ownerDisplayName: (item: BotLibraryItem) => string;
  readonly onActivateItem: (item: BotLibraryItem, event: MouseEvent) => void;
  readonly onToggleSelect: (item: BotLibraryItem, event?: MouseEvent) => void;
  readonly onToggleStar?:
    | ((itemId: string, nextStarred: boolean) => void | Promise<void>)
    | undefined;
  readonly renderActionsMenu: (item: BotLibraryItem) => React.ReactNode;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [columnCount, setColumnCount] = useState(3);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track container width to compute responsive masonry column count.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = (width: number) => {
      const cols = Math.min(
        MOSAIC_MAX_COLUMNS,
        Math.max(1, Math.floor((width + MOSAIC_GAP_PX) / (MOSAIC_MIN_TILE_WIDTH + MOSAIC_GAP_PX))),
      );
      setColumnCount(cols);
    };
    update(el.clientWidth);
    return observeResize(el, (entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      update(width);
    });
  }, []);

  const columns: Array<{ readonly id: string; readonly items: BotLibraryItem[] }> = [];
  const columnHeights: number[] = [];
  for (let c = 0; c < columnCount; c += 1) {
    columns.push({ id: `col-${c}`, items: [] });
    columnHeights.push(0);
  }
  for (const item of items) {
    let shortest = 0;
    for (let c = 1; c < columnCount; c += 1) {
      if ((columnHeights[c] ?? 0) < (columnHeights[shortest] ?? 0)) {
        shortest = c;
      }
    }
    columns[shortest]?.items.push(item);
    const weight = classifyFileType(item) === "image" ? 2.2 : 1;
    columnHeights[shortest] = (columnHeights[shortest] ?? 0) + weight;
  }

  return (
    <div
      ref={containerRef}
      className="grid max-h-[28rem] gap-3 overflow-y-auto pr-0.5"
      style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
    >
      {columns.map((column) => (
        <div key={column.id} className="flex min-w-0 flex-col gap-3">
          {column.items.map((item) => {
            const isImage = classifyFileType(item) === "image";
            const isSelected = selectedFileSet.has(item.id);
            const isFocused = focusedItemId === item.id;
            const owner = ownerDisplayName(item);
            const folder = item.folderId ? folderById.get(item.folderId) : undefined;
            const subtitle =
              folder && selectedFolderId === null
                ? `${folder.name} · ${owner}`
                : (item.conversationTitle ?? owner);

            if (isImage) {
              return (
                <div
                  key={item.id}
                  data-library-item-id={item.id}
                  data-active={isFocused ? "true" : undefined}
                  className={cn(
                    "group relative overflow-hidden rounded-lg border bg-muted/20 transition-colors",
                    isSelected || isFocused
                      ? "border-primary ring-2 ring-primary/35"
                      : "hover:border-primary/40",
                  )}
                >
                  <button
                    type="button"
                    aria-label={item.name}
                    aria-pressed={selecting ? isSelected : undefined}
                    onClick={(event) => onActivateItem(item, event)}
                    className="block w-full cursor-pointer text-left"
                  >
                    <LibraryImageThumbnail
                      item={item}
                      cachedUrl={getThumbnailUrl?.(item) ?? null}
                      resolveThumbnailUrl={resolveThumbnailUrl}
                      variant="mosaic"
                    />
                    <div className="flex items-center justify-between gap-2 bg-card/95 px-2.5 py-1.5 text-2xs">
                      <span className="truncate font-medium text-foreground">{item.name}</span>
                      <span className="shrink-0 text-muted-foreground tabular-nums">
                        {formatBytes(item.sizeBytes)}
                      </span>
                    </div>
                  </button>
                  {canManage && (selecting || isSelected) ? (
                    <div
                      className="absolute left-2 top-2 rounded bg-background/85 p-0.5 shadow-sm backdrop-blur-xs"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Checkbox
                        checked={isSelected}
                        disabled={busy}
                        aria-label={gt`Select ${{ name: item.name }}`}
                        onCheckedChange={() => onToggleSelect(item)}
                      />
                    </div>
                  ) : null}
                  {!selecting ? (
                    <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md bg-background/85 p-0.5 opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      {onToggleStar ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={item.starred ? gt`Unstar file` : gt`Star file`}
                          onClick={() => void onToggleStar(item.id, !item.starred)}
                        >
                          <StarIcon
                            className={`size-3.5 ${
                              item.starred ? "fill-current text-warning" : "text-muted-foreground"
                            }`}
                            aria-hidden
                          />
                        </Button>
                      ) : null}
                      {renderActionsMenu(item)}
                    </div>
                  ) : null}
                </div>
              );
            }

            return (
              <div
                key={item.id}
                data-library-item-id={item.id}
                data-active={isFocused ? "true" : undefined}
                className={cn(
                  "group relative flex flex-col gap-1.5 rounded-lg border bg-card p-2.5 transition-colors",
                  isSelected || isFocused
                    ? "border-primary bg-primary/5 ring-2 ring-primary/35"
                    : "hover:bg-accent/25",
                )}
              >
                <div className="flex items-start gap-2">
                  {canManage && (selecting || isSelected) ? (
                    <div onClick={(event) => event.stopPropagation()}>
                      <Checkbox
                        checked={isSelected}
                        disabled={busy}
                        aria-label={gt`Select ${{ name: item.name }}`}
                        onCheckedChange={() => onToggleSelect(item)}
                      />
                    </div>
                  ) : null}
                  <button
                    type="button"
                    aria-pressed={selecting ? isSelected : undefined}
                    onClick={(event) => onActivateItem(item, event)}
                    className="flex min-w-0 flex-1 items-start gap-2 text-left"
                  >
                    <FileTypeIcon item={item} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {item.name}
                      </div>
                      <div className="truncate text-2xs text-muted-foreground">{subtitle}</div>
                    </div>
                  </button>
                  {!selecting ? (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      {onToggleStar ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={busy}
                          aria-label={item.starred ? gt`Unstar file` : gt`Star file`}
                          onClick={() => void onToggleStar(item.id, !item.starred)}
                        >
                          <StarIcon
                            className={`size-3.5 ${
                              item.starred ? "fill-current text-warning" : "text-muted-foreground"
                            }`}
                            aria-hidden
                          />
                        </Button>
                      ) : null}
                      {renderActionsMenu(item)}
                    </div>
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
                  <Badge variant={item.ownerId ? "secondary" : "outline"} size="sm">
                    {owner}
                  </Badge>
                  <span>{formatBytes(item.sizeBytes)}</span>
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function LibrarySelectionPill({
  count,
  step,
  canMove,
  canDelete,
  canDownload,
  folders,
  folderTree,
  onDownload,
  onMove,
  onAskRemove,
  onAskDelete,
  onCancelConfirm,
  onConfirmRemoveOrDelete,
  onClear,
}: {
  readonly count: number;
  readonly step: SelectionPillStep;
  readonly canMove: boolean;
  readonly canDelete: boolean;
  readonly canDownload: boolean;
  readonly folders: readonly BotLibraryFolder[];
  readonly folderTree: ReadonlyArray<{ readonly folder: BotLibraryFolder; readonly depth: number }>;
  readonly onDownload: () => void;
  readonly onMove: (folderId: string | null) => void;
  readonly onAskRemove: () => void;
  readonly onAskDelete: () => void;
  readonly onCancelConfirm: () => void;
  readonly onConfirmRemoveOrDelete: (deleteFromDisk: boolean) => void;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const open = count > 0 || step.kind !== "actions";
  if (!open) return null;

  const progress =
    step.kind === "working" && step.total > 0 ? Math.min(1, step.done / step.total) : null;

  return (
    <div
      className="sticky bottom-2 z-20 flex justify-center pt-1"
      aria-label={gt`Selected files actions`}
    >
      <div
        className={cn(
          "relative flex flex-wrap items-center gap-1.5 overflow-hidden rounded-full border px-3 py-1.5 text-xs shadow-lg backdrop-blur-md",
          step.kind === "confirm"
            ? "border-destructive/40 bg-destructive/10 text-foreground"
            : "border-border bg-popover/95 text-popover-foreground",
        )}
      >
        {progress !== null ? (
          <span
            className="pointer-events-none absolute inset-y-0 left-0 bg-primary/15 transition-[width]"
            style={{ width: `${progress * 100}%` }}
            aria-hidden
          />
        ) : null}

        {step.kind === "actions" ? (
          <>
            <output className="relative px-1 font-medium tabular-nums">
              <T>
                <Var>{count}</Var> selected
              </T>
            </output>
            <span className="h-3.5 w-px bg-border" aria-hidden />
            {canDownload ? (
              <Button type="button" size="xs" variant="ghost" onClick={onDownload}>
                <DownloadIcon className="size-3.5" aria-hidden />
                <T>Download</T>
              </Button>
            ) : null}
            {canMove ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button type="button" size="xs" variant="ghost">
                      <FolderInputIcon className="size-3.5" aria-hidden />
                      <T>Move</T>
                    </Button>
                  }
                />
                <MenuPopup align="center">
                  <MenuItem onClick={() => onMove(null)}>
                    <T>Remove from folder</T>
                  </MenuItem>
                  {folderTree.length > 0 ? <MenuSeparator /> : null}
                  {folderTree.map(({ folder }) => (
                    <MenuItem key={folder.id} onClick={() => onMove(folder.id)}>
                      <FolderIcon className="size-3.5" aria-hidden />
                      <span>{folderPathLabel(folders, folder.id)}</span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            ) : null}
            {canDelete ? (
              <>
                <Button type="button" size="xs" variant="ghost" onClick={onAskRemove}>
                  <Trash2Icon className="size-3.5" aria-hidden />
                  <T>Remove</T>
                </Button>
                <Button type="button" size="xs" variant="ghost-destructive" onClick={onAskDelete}>
                  <Trash2Icon className="size-3.5" aria-hidden />
                  <T>Delete</T>
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Clear selection`}
              onClick={onClear}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </>
        ) : step.kind === "confirm" ? (
          <>
            <span className="relative px-1 font-medium">
              {step.deleteFromDisk ? (
                <T>
                  Permanently delete{" "}
                  <Plural
                    n={count}
                    one={
                      <>
                        <Var>{count}</Var> file
                      </>
                    }
                  >
                    <Var>{count}</Var> files
                  </Plural>{" "}
                  from disk?
                </T>
              ) : (
                <T>
                  Remove{" "}
                  <Plural
                    n={count}
                    one={
                      <>
                        <Var>{count}</Var> file
                      </>
                    }
                  >
                    <Var>{count}</Var> files
                  </Plural>{" "}
                  from library?
                </T>
              )}
            </span>
            <Button type="button" size="xs" variant="ghost" onClick={onCancelConfirm}>
              <T>Cancel</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="destructive"
              onClick={() => onConfirmRemoveOrDelete(step.deleteFromDisk)}
            >
              {step.deleteFromDisk ? <T>Delete</T> : <T>Remove</T>}
            </Button>
          </>
        ) : (
          <output className="relative px-2 font-medium tabular-nums">
            {step.action === "download" ? (
              <T>
                Downloading <Var>{Math.min(step.done + 1, step.total)}</Var> of{" "}
                <Var>{step.total}</Var>…
              </T>
            ) : step.action === "move" ? (
              <T>
                Moving <Var>{Math.min(step.done + 1, step.total)}</Var> of <Var>{step.total}</Var>…
              </T>
            ) : step.action === "remove" ? (
              <T>
                Removing <Var>{Math.min(step.done + 1, step.total)}</Var> of <Var>{step.total}</Var>
                …
              </T>
            ) : (
              <T>
                Deleting <Var>{Math.min(step.done + 1, step.total)}</Var> of <Var>{step.total}</Var>
                …
              </T>
            )}
          </output>
        )}
      </div>
    </div>
  );
}

function mapStorageBreakdown(
  storage: OpenBotLibraryStorageBreakdown,
): readonly BotLibraryStorageOwner[] {
  return storage.owners.map((owner) => ({
    ownerId: owner.ownerId === "code" ? null : owner.ownerId,
    ownerName: owner.label,
    bytes: owner.totalBytes,
    fileCount: owner.fileCount,
  }));
}

function mapSnapshotToPanelData(snapshot: OpenBotLibrarySnapshot): {
  readonly items: readonly BotLibraryItem[];
  readonly folders: readonly BotLibraryFolder[];
  readonly storageByOwner: readonly BotLibraryStorageOwner[];
} {
  const ownerLabelById = new Map(
    snapshot.storage.owners.map((owner) => [owner.ownerId, owner.label]),
  );
  const items: BotLibraryItem[] = snapshot.entries.map((entry) => ({
    id: entry.id,
    name: entry.name,
    path: entry.relativePath,
    absolutePath: entry.absolutePath,
    source: entry.source,
    mimeType: entry.mimeType,
    sizeBytes: entry.sizeBytes,
    ownerId: entry.ownerId === "code" ? null : entry.ownerId,
    ownerName:
      ownerLabelById.get(entry.ownerId) ?? (entry.ownerId === "code" ? null : entry.ownerId),
    folderId: entry.folderId,
    starred: entry.starred,
    updatedAt: entry.updatedAt,
  }));
  const folders: BotLibraryFolder[] = snapshot.folders.map((folder) => ({
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId ?? null,
    ownerId: folder.ownerId === "code" ? null : folder.ownerId,
  }));
  const storageByOwner = mapStorageBreakdown(snapshot.storage);
  return { items, folders, storageByOwner };
}

function ConnectedBotLibraryPanel({
  environmentId,
  label = null,
  onClose,
  ...overrides
}: Omit<BotLibraryPanelProps, "environmentId" | "label"> & {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
  readonly onClose?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const threads = useQuietThreadShells();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManagePermission = useAtomValue(
    serverEnvironment.openbotLibraryAction.permissionAtom(environmentId),
  );
  const canWriteWorkspaceFile = useAtomValue(
    projectEnvironment.writeFile.permissionAtom(environmentId),
  );
  const canUploadAttachment = useAtomValue(
    attachmentEnvironment.createUploadUrl.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotLibraryAction);
  const writeProjectFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const configAtom = serverEnvironment.configValueAtom(environmentId);
  const serverCwd = useAtomValue(configAtom, (config) => config?.cwd ?? null);
  const envProjects = useAtomValue(environmentProjects.projectsAtom, (projects) =>
    projects.filter((project) => project.environmentId === environmentId),
  );
  const isLocalExec =
    remoteOpen.isResolved && remoteOpen.state.mode === "local-exec" && canOperateHost;
  const canOpenDefault = useAtomValue(
    configAtom,
    (config) => isLocalExec && config?.availableEditors.includes("file-manager") === true,
  );
  const revealLabel = useAtomValue(configAtom, (config) =>
    isLocalExec &&
    config?.shellRevealInFileManager === true &&
    config.availableEditors.includes("file-manager")
      ? config.shellRevealInFileManagerKind === undefined
        ? revealInFileExplorerLabelForOs(config.environment.platform.os, messages)
        : revealInFileExplorerLabelForKind(config.shellRevealInFileManagerKind, messages)
      : undefined,
  );
  const { open: openBotDm } = useBotDirectMessages();
  const [actionBusy, setActionBusy] = useState(false);
  const [thumbnailUrls, setThumbnailUrls] = useState<Readonly<Record<string, string>>>({});
  const pendingThumbnailsRef = useRef(new Set<string>());
  const [preview, setPreview] = useState<{
    readonly item: BotLibraryItem;
    readonly data: OpenBotLibraryFilePreview;
  } | null>(null);
  const [richPreview, setRichPreview] = useState<RichLibraryPreviewState | null>(null);
  const [allowLargeOfficePreview, setAllowLargeOfficePreview] = useState(false);
  const [editingSpreadsheet, setEditingSpreadsheet] = useState<{
    readonly name: string;
    readonly file: OpenBotSpreadsheetFile;
  } | null>(null);
  const [refreshedStorage, setRefreshedStorage] = useState<OpenBotLibraryStorageBreakdown | null>(
    null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Revoke temporary blob URLs created for library binary previews when replaced or unmounted.
  useEffect(() => {
    const blobUrl = richPreview?.isBlobUrl ? richPreview.src : null;
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [richPreview]);

  const mintLibraryFileUrl = async (
    item: BotLibraryItem,
    disposition?: "attachment",
  ): Promise<string | null> => {
    if (!item.absolutePath) return null;
    const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
    if (!httpBaseUrl) return null;
    const urlResult = await createAssetUrl({
      environmentId,
      input: {
        resource: {
          _tag: "draft-workspace-file",
          cwd: parentDirectoryOf(item.absolutePath),
          path: item.absolutePath,
          ...(disposition ? { disposition } : {}),
        },
      },
    });
    if (urlResult._tag !== "Success") return null;
    return resolveAssetUrl(httpBaseUrl, urlResult.value.relativeUrl);
  };

  const resolveThumbnailUrl = async (item: BotLibraryItem): Promise<string | null> => {
    const existing = thumbnailUrls[item.id];
    if (existing) return existing;
    if (pendingThumbnailsRef.current.has(item.id)) return null;
    pendingThumbnailsRef.current.add(item.id);
    const url = await mintLibraryFileUrl(item);
    pendingThumbnailsRef.current.delete(item.id);
    if (url) {
      setThumbnailUrls((current) =>
        current[item.id] === url ? current : { ...current, [item.id]: url },
      );
    }
    return url;
  };

  const getThumbnailUrl = (item: BotLibraryItem): string | null =>
    thumbnailUrls[item.id] ?? item.previewUrl ?? null;

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
  const threadIdsOnEnv = new Set(
    threads
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => thread.id as string),
  );
  const mapped = snapshot ? mapSnapshotToPanelData(snapshot) : null;
  const activeStorage = refreshedStorage ?? snapshot?.storage ?? null;

  const showFailureToast = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  const handleCreateFolder = async (input: {
    readonly name: string;
    readonly parentId?: string | null;
    readonly ownerId?: string | null;
  }) => {
    const parent =
      input.parentId && snapshot
        ? snapshot.folders.find((folder) => folder.id === input.parentId)
        : undefined;
    const ownerId = parent?.ownerId ?? input.ownerId ?? "code";
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "createFolder",
        ownerId,
        name: input.name,
        ...(input.parentId ? { parentId: input.parentId } : {}),
      },
    });
    setActionBusy(false);
    showFailureToast(gt`Could not create folder`, result);
  };

  const handleRenameFolder = async (folderId: string, name: string) => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "renameFolder", folderId, name },
    });
    setActionBusy(false);
    showFailureToast(gt`Could not rename folder`, result);
  };

  const handleMoveFolder = async (folderId: string, parentId: string | null) => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "moveFolder", folderId, parentId },
    });
    setActionBusy(false);
    showFailureToast(gt`Could not move folder`, result);
  };

  const handleDeleteFolder = async (folderId: string) => {
    const folderName = snapshot?.folders.find((folder) => folder.id === folderId)?.name;
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "deleteFolder", folderId },
    });
    setActionBusy(false);
    if (result._tag === "Success") {
      const toastId = toastManager.add({
        type: "success",
        title: folderName ? gt`Deleted folder "${{ name: folderName }}"` : gt`Folder deleted`,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            void runAction({
              environmentId,
              input: { _tag: "restoreFolder", folderId },
            }).then((restoreResult) => {
              showFailureToast(gt`Could not restore folder`, restoreResult);
            });
          },
        },
      });
      return;
    }
    showFailureToast(gt`Could not delete folder`, result);
  };

  const handlePlaceFile = async (itemId: string, folderId: string | null) => {
    const previousFolderId =
      snapshot?.entries.find((entry) => entry.id === itemId)?.folderId ?? null;
    const targetFolderName =
      folderId !== null
        ? (snapshot?.folders.find((folder) => folder.id === folderId)?.name ?? null)
        : null;
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "placeFile", fileId: itemId, folderId },
    });
    setActionBusy(false);
    if (result._tag === "Success") {
      const toastId = toastManager.add({
        type: "success",
        title: targetFolderName
          ? gt`Moved file to "${{ name: targetFolderName }}"`
          : gt`Removed file from folder`,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            void runAction({
              environmentId,
              input: { _tag: "placeFile", fileId: itemId, folderId: previousFolderId },
            }).then((undoResult) => {
              showFailureToast(gt`Could not restore file location`, undoResult);
            });
          },
        },
      });
      return;
    }
    showFailureToast(gt`Could not move file`, result);
  };

  const handleDeleteFile = async (item: BotLibraryItem, deleteFromDisk: boolean) => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "removeEntry", fileId: item.id, deleteFromDisk },
    });
    setActionBusy(false);
    if (result._tag === "Success") {
      if (deleteFromDisk) {
        toastManager.add({
          type: "success",
          title: gt`Deleted ${{ name: item.name }}`,
        });
        return;
      }
      const toastId = toastManager.add({
        type: "success",
        title: gt`Removed ${{ name: item.name }} from library`,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            void runAction({
              environmentId,
              input: { _tag: "unhideEntry", fileId: item.id },
            }).then((undoResult) => {
              showFailureToast(gt`Could not restore file`, undoResult);
            });
          },
        },
      });
      return;
    }
    showFailureToast(gt`Could not remove file`, result);
  };

  const handleDownloadFile = async (item: BotLibraryItem) => {
    setActionBusy(true);
    const fullUrl = await mintLibraryFileUrl(item, "attachment");
    if (fullUrl) {
      const downloaded = await tryDownloadMediaUrl(fullUrl, item.name);
      if (downloaded) {
        setActionBusy(false);
        return;
      }
    }
    const result = await runAction({
      environmentId,
      input: {
        _tag: "preview",
        fileId: item.id,
        maxBytes: OPENBOT_LIBRARY_LIMITS.maxPreviewBytes,
      },
    });
    setActionBusy(false);
    if (result._tag === "Success" && result.value._tag === "preview") {
      triggerFileDownload(result.value.preview);
      if (result.value.preview.truncated) {
        toastManager.add({
          type: "info",
          title: gt`Downloaded first 1 MB of ${{ name: item.name }}`,
        });
      }
      return;
    }
    showFailureToast(gt`Could not download file`, result);
  };

  const handleOpenInSystem = async (item: BotLibraryItem) => {
    if (!item.absolutePath) return;
    if (canOpenDefault) {
      const result = await openInEditor({
        environmentId,
        input: { cwd: item.absolutePath, editor: "file-manager", position: {} },
      });
      if (result._tag !== "Failure") return;
      toastManager.add({
        type: "error",
        title: gt`Could not open file`,
        description: item.absolutePath,
      });
      return;
    }
    if (window.desktopBridge?.openExternal && item.absolutePath.startsWith("http")) {
      await window.desktopBridge.openExternal(item.absolutePath);
    }
  };

  const handleRevealInFileManager = async (item: BotLibraryItem) => {
    if (!item.absolutePath || !revealLabel) return;
    const result = await openInEditor({
      environmentId,
      input: { cwd: item.absolutePath, editor: "file-manager", position: {}, reveal: true },
    });
    if (result._tag !== "Failure") return;
    toastManager.add({
      type: "error",
      title: gt`Unable to reveal file`,
      description: item.absolutePath,
    });
  };

  const canJumpItemToChat = (item: BotLibraryItem): boolean => {
    if (item.conversationId && threadIdsOnEnv.has(item.conversationId)) return true;
    return item.ownerId !== null && botById.has(item.ownerId);
  };

  const jumpDmMessage = useOpenBotMessage();
  const handleJumpToChat = async (item: BotLibraryItem) => {
    if (item.conversationId && threadIdsOnEnv.has(item.conversationId)) {
      if (item.messageId) {
        jumpDmMessage({
          environmentId,
          threadId: item.conversationId as ThreadId,
          messageId: MessageId.make(item.messageId),
        });
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: item.conversationId as ThreadId },
      });
      onClose?.();
      return;
    }
    if (!item.ownerId) return;
    const bot = botById.get(item.ownerId);
    if (!bot) return;
    await openBotDm(environmentId, bot);
    onClose?.();
  };

  const handleRefreshStorage = async () => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "storage" },
    });
    setActionBusy(false);
    if (result._tag === "Success" && result.value._tag === "storage") {
      setRefreshedStorage(result.value.storage);
      return;
    }
    showFailureToast(gt`Could not refresh storage usage`, result);
  };

  const handleStorageCleared = () => {
    setRefreshedStorage(null);
    registry.refresh(serverEnvironment.openbotLibrary({ environmentId, input: {} }));
  };

  const handleToggleStar = async (itemId: string, nextStarred: boolean) => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "toggleStar", fileId: itemId, starred: nextStarred },
    });
    setActionBusy(false);
    showFailureToast(gt`Could not update starred status`, result);
  };

  const codeRootWritable =
    serverCwd !== null && envProjects.some((project) => project.workspaceRoot === serverCwd);
  const defaultBotRoot = bots.find((bot) => bot.workspacePath.trim().length > 0) ?? null;
  const canUploadFiles = Boolean(
    (canWriteWorkspaceFile && (defaultBotRoot !== null || codeRootWritable)) || canUploadAttachment,
  );

  const resolveWritableTarget = (
    ownerId: string | null,
  ): { readonly ownerId: string; readonly cwd: string } | null => {
    if (!canWriteWorkspaceFile) return null;
    if (ownerId !== null) {
      const bot = botById.get(ownerId);
      if (bot && bot.workspacePath.trim().length > 0) {
        return { ownerId: bot.id, cwd: bot.workspacePath };
      }
    }
    if (ownerId === null && codeRootWritable && serverCwd !== null) {
      return { ownerId: "code", cwd: serverCwd };
    }
    if (defaultBotRoot !== null) {
      return { ownerId: defaultBotRoot.id, cwd: defaultBotRoot.workspacePath };
    }
    if (codeRootWritable && serverCwd !== null) {
      return { ownerId: "code", cwd: serverCwd };
    }
    return null;
  };

  const handleUploadFiles = async (files: readonly File[], context: BotLibraryUploadContext) => {
    if (files.length === 0 || !canUploadFiles) return;
    setActionBusy(true);
    let uploadedCount = 0;
    let firstError: string | null = null;
    const workspaceTarget = resolveWritableTarget(context.ownerId);

    for (const file of files) {
      const safeName = sanitizeUploadFileName(file.name);
      const textContent = workspaceTarget ? await decodeUtf8TextUpload(file) : null;
      if (workspaceTarget && textContent !== null) {
        const writeOutcome = await writeProjectFile({
          environmentId,
          input: {
            cwd: workspaceTarget.cwd,
            relativePath: safeName,
            contents: textContent,
          },
        });
        if (writeOutcome._tag === "Success") {
          uploadedCount += 1;
          if (context.folderId && canManagePermission) {
            await runAction({
              environmentId,
              input: {
                _tag: "placeFile",
                fileId: `${workspaceTarget.ownerId}:workspace:${writeOutcome.value.relativePath}`,
                folderId: context.folderId,
              },
            });
          }
          continue;
        }
        if (!canUploadAttachment) {
          if (!isAtomCommandInterrupted(writeOutcome) && firstError === null) {
            firstError =
              thrownErrorMessage(squashAtomCommandFailure(writeOutcome), messages) ??
              gt`Could not upload ${{ name: safeName }}`;
          }
          continue;
        }
      }

      if (canUploadAttachment) {
        if (file.size === 0) {
          if (firstError === null) {
            firstError = gt`${{ name: safeName }} is empty and cannot be uploaded as a binary attachment.`;
          }
          continue;
        }
        const uploadOutcome = await uploadAttachmentToLibrary({
          registry,
          environmentId,
          file,
        });
        if (uploadOutcome.ok) {
          uploadedCount += 1;
        } else if (firstError === null) {
          firstError =
            thrownErrorMessage(uploadOutcome.error, messages) ??
            gt`Could not upload ${{ name: safeName }}`;
        }
      } else if (firstError === null) {
        firstError = gt`Binary file uploads require attachment upload permission.`;
      }
    }

    if (uploadedCount > 0) {
      const storageOutcome = await runAction({
        environmentId,
        input: { _tag: "storage" },
      });
      if (storageOutcome._tag === "Success" && storageOutcome.value._tag === "storage") {
        setRefreshedStorage(storageOutcome.value.storage);
      }
      registry.refresh(serverEnvironment.openbotLibrary({ environmentId, input: {} }));
      toastManager.add({
        type: "success",
        title: gt`Uploaded ${plural(
          { count: uploadedCount },
          {
            one: part`${{ count: uploadedCount }} file`,
            other: part`${{ count: uploadedCount }} files`,
          },
        )}`,
      });
    }
    if (firstError !== null) {
      toastManager.add({
        type: "error",
        title: gt`Upload failed`,
        description: firstError,
      });
    }
    setActionBusy(false);
  };

  const handleOpenFile = async (item: BotLibraryItem) => {
    if (item.name.toLowerCase().endsWith(".xlsx") && item.path) {
      if (item.ownerId === "shared") {
        setEditingSpreadsheet({
          name: item.name,
          file: { kind: "shared", path: item.path },
        });
        return;
      }
      if (item.ownerId !== null && botById.has(item.ownerId)) {
        setEditingSpreadsheet({
          name: item.name,
          file: { kind: "workspace", agentId: item.ownerId, path: item.path },
        });
        return;
      }
    }

    const previewKind = filePreviewKind({
      name: item.name,
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
    });
    const officeKind = officePreviewKind({
      name: item.name,
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
    });
    if (previewKind === "pdf" || previewKind === "audio" || officeKind !== null) {
      setActionBusy(true);
      const assetUrl = await mintLibraryFileUrl(item);
      if (assetUrl) {
        setActionBusy(false);
        setAllowLargeOfficePreview(false);
        setRichPreview({
          item,
          kind: officeKind !== null ? "office" : previewKind === "pdf" ? "pdf" : "audio",
          ...(officeKind !== null ? { officeKind } : {}),
          src: assetUrl,
          isBlobUrl: false,
        });
        return;
      }
      const fallbackResult = await runAction({
        environmentId,
        input: {
          _tag: "preview",
          fileId: item.id,
          maxBytes: OPENBOT_LIBRARY_LIMITS.maxPreviewBytes,
        },
      });
      setActionBusy(false);
      if (fallbackResult._tag === "Success" && fallbackResult.value._tag === "preview") {
        const previewData = fallbackResult.value.preview;
        if (previewData.encoding === "base64" && !previewData.truncated) {
          setAllowLargeOfficePreview(false);
          setRichPreview({
            item,
            kind: officeKind !== null ? "office" : previewKind === "pdf" ? "pdf" : "audio",
            ...(officeKind !== null ? { officeKind } : {}),
            src: base64ToBlobUrl(previewData.content, previewData.mimeType),
            isBlobUrl: true,
          });
          return;
        }
        setPreview({ item, data: previewData });
        return;
      }
      showFailureToast(gt`Could not preview file`, fallbackResult);
      return;
    }

    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "preview", fileId: item.id },
    });
    setActionBusy(false);
    if (result._tag === "Success" && result.value._tag === "preview") {
      setPreview({ item, data: result.value.preview });
      return;
    }
    showFailureToast(gt`Could not preview file`, result);
  };

  return (
    <div className="space-y-3">
      {AsyncResult.isFailure(snapshotResult) ? (
        <WorkspaceQueryFailure
          cause={snapshotResult.cause}
          fallback={gt`Could not load library files.`}
        />
      ) : null}
      <BotLibraryPanel
        environmentId={environmentId}
        label={label}
        activeItemId={overrides.activeItemId ?? null}
        items={overrides.items ?? mapped?.items ?? EMPTY_ITEMS}
        folders={overrides.folders ?? mapped?.folders ?? EMPTY_FOLDERS}
        {...(overrides.storageByOwner !== undefined
          ? { storageByOwner: overrides.storageByOwner }
          : activeStorage
            ? { storageByOwner: mapStorageBreakdown(activeStorage) }
            : {})}
        storageScannedAt={overrides.storageScannedAt ?? activeStorage?.scannedAt ?? null}
        storageTotalFiles={overrides.storageTotalFiles ?? activeStorage?.totalFiles ?? null}
        snapshotRevision={overrides.snapshotRevision ?? snapshot?.revision ?? 0}
        busy={overrides.busy ?? (actionBusy || AsyncResult.isInitial(snapshotResult))}
        canManage={overrides.canManage ?? canManagePermission}
        canUpload={overrides.canUpload ?? canUploadFiles}
        canOpenExternal={overrides.canOpenExternal ?? canOpenDefault}
        {...(overrides.revealLabel !== undefined
          ? { revealLabel: overrides.revealLabel }
          : revealLabel !== undefined
            ? { revealLabel }
            : {})}
        resolveThumbnailUrl={overrides.resolveThumbnailUrl ?? resolveThumbnailUrl}
        getThumbnailUrl={overrides.getThumbnailUrl ?? getThumbnailUrl}
        onCreateFolder={overrides.onCreateFolder ?? handleCreateFolder}
        onRenameFolder={overrides.onRenameFolder ?? handleRenameFolder}
        onMoveFolder={overrides.onMoveFolder ?? handleMoveFolder}
        onDeleteFolder={overrides.onDeleteFolder ?? handleDeleteFolder}
        onPlaceFile={overrides.onPlaceFile ?? handlePlaceFile}
        onDeleteFile={overrides.onDeleteFile ?? handleDeleteFile}
        onDownloadFile={overrides.onDownloadFile ?? handleDownloadFile}
        onUploadFiles={overrides.onUploadFiles ?? handleUploadFiles}
        onOpenInSystem={overrides.onOpenInSystem ?? handleOpenInSystem}
        onRevealInFileManager={overrides.onRevealInFileManager ?? handleRevealInFileManager}
        onJumpToChat={overrides.onJumpToChat ?? handleJumpToChat}
        canJumpToChat={overrides.canJumpToChat ?? canJumpItemToChat}
        onRefreshStorage={overrides.onRefreshStorage ?? handleRefreshStorage}
        onStorageCleared={overrides.onStorageCleared ?? handleStorageCleared}
        onToggleStar={overrides.onToggleStar ?? handleToggleStar}
        onOpenFile={overrides.onOpenFile ?? handleOpenFile}
        {...(overrides.onSearch !== undefined ? { onSearch: overrides.onSearch } : {})}
      />
      {richPreview ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setRichPreview(null);
          }}
        >
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{richPreview.item.name}</DialogTitle>
              <DialogDescription>
                {richPreview.item.path ?? richPreview.item.name} ·{" "}
                {formatBytes(richPreview.item.sizeBytes)}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex min-h-[24rem] max-h-[70vh] flex-col overflow-hidden rounded-lg border bg-background">
                {richPreview.kind === "pdf" ? (
                  <Suspense fallback={<FileSurfaceLoading />}>
                    <PdfViewer src={richPreview.src} title={richPreview.item.name} isLocalFile />
                  </Suspense>
                ) : richPreview.kind === "office" && richPreview.officeKind ? (
                  <Suspense fallback={<FileSurfaceLoading />}>
                    <OfficeViewer
                      kind={richPreview.officeKind}
                      src={richPreview.src}
                      name={richPreview.item.name}
                      sizeBytes={richPreview.item.sizeBytes}
                      allowLargeFile={allowLargeOfficePreview}
                      onLoadAnyway={() => setAllowLargeOfficePreview(true)}
                    />
                  </Suspense>
                ) : (
                  <AudioPreview src={richPreview.src} name={richPreview.item.name} />
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              {canOpenDefault && richPreview.item.absolutePath ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleOpenInSystem(richPreview.item)}
                >
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <T context="verb, opens a file">Open</T>
                </Button>
              ) : null}
              {revealLabel && richPreview.item.absolutePath ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleRevealInFileManager(richPreview.item)}
                >
                  <FolderOpenIcon className="size-3.5" aria-hidden />
                  {revealLabel}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleDownloadFile(richPreview.item)}
              >
                <DownloadIcon className="size-3.5" aria-hidden />
                <T>Download</T>
              </Button>
              <Button variant="outline" onClick={() => setRichPreview(null)}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
      {preview ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreview(null);
          }}
        >
          <DialogPopup className="sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>{preview.data.name}</DialogTitle>
              <DialogDescription>
                {preview.data.relativePath} · {formatBytes(preview.data.sizeBytes)}
                {preview.data.truncated ? ` (${gt`truncated`})` : ""}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {preview.data.encoding === "base64" && preview.data.mimeType.startsWith("image/") ? (
                <div className="flex justify-center rounded-lg border bg-muted/30 p-4">
                  <img
                    src={`data:${preview.data.mimeType};base64,${preview.data.content}`}
                    alt={preview.data.name}
                    className="max-h-[28rem] max-w-full rounded object-contain"
                  />
                </div>
              ) : preview.data.encoding === "utf8" &&
                filePreviewKind({
                  name: preview.data.name,
                  mimeType: preview.data.mimeType,
                }) === "markdown" ? (
                <div className="max-h-[28rem] overflow-auto rounded-lg border bg-background">
                  <FileMarkdownPreview
                    cwd={
                      preview.item.absolutePath
                        ? rootDirectoryForRelativePath(
                            preview.item.absolutePath,
                            preview.data.relativePath,
                          )
                        : "."
                    }
                    relativePath={preview.data.relativePath}
                    text={preview.data.content}
                    environmentId={environmentId}
                    className="px-5 py-4"
                  />
                </div>
              ) : preview.data.encoding === "utf8" ? (
                <pre className="max-h-[28rem] overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap break-words">
                  {preview.data.content}
                </pre>
              ) : (
                <p className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                  <T>Binary preview is not supported for this file type.</T>
                </p>
              )}
            </DialogPanel>
            <DialogFooter>
              {canOpenDefault && preview.item.absolutePath ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleOpenInSystem(preview.item)}
                >
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <T context="verb, opens a file">Open</T>
                </Button>
              ) : null}
              {revealLabel && preview.item.absolutePath ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleRevealInFileManager(preview.item)}
                >
                  <FolderOpenIcon className="size-3.5" aria-hidden />
                  {revealLabel}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                onClick={() => void handleDownloadFile(preview.item)}
              >
                <DownloadIcon className="size-3.5" aria-hidden />
                <T>Download</T>
              </Button>
              <Button variant="outline" onClick={() => setPreview(null)}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
      {editingSpreadsheet ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditingSpreadsheet(null);
          }}
        >
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{editingSpreadsheet.name}</DialogTitle>
              <DialogDescription>
                <T>Interactive spreadsheet viewer and cell editor.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <BotSpreadsheetEditorPanel
                environmentId={environmentId}
                initialFile={editingSpreadsheet.file}
              />
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingSpreadsheet(null)}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}

export default function BotLibrary({
  environments,
  close,
  ...panelProps
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
} & Omit<BotLibraryPanelProps, "environmentId" | "label">) {
  const isControlled = panelProps.items !== undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>Library</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Browse workspace and bot files, organize folders, inspect storage usage, and monitor
              machine resources.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) =>
              isControlled ? (
                <BotLibraryPanel
                  key={environment.environmentId}
                  environmentId={environment.environmentId}
                  label={environments.length > 1 ? environment.label : null}
                  {...panelProps}
                />
              ) : (
                <ConnectedBotLibraryPanel
                  key={environment.environmentId}
                  environmentId={environment.environmentId}
                  label={environments.length > 1 ? environment.label : null}
                  onClose={close}
                  {...panelProps}
                />
              ),
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BotLibraryPanel({
  environmentId,
  label = null,
  activeItemId = null,
  items = EMPTY_ITEMS,
  folders = EMPTY_FOLDERS,
  storageByOwner,
  storageScannedAt = null,
  storageTotalFiles = null,
  snapshotRevision = 0,
  busy = false,
  canManage = true,
  canUpload = false,
  canOpenExternal = false,
  revealLabel,
  resolveThumbnailUrl,
  getThumbnailUrl,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onPlaceFile,
  onDeleteFile,
  onDownloadFile,
  onUploadFiles,
  onOpenInSystem,
  onRevealInFileManager,
  onJumpToChat,
  canJumpToChat,
  onRefreshStorage,
  onStorageCleared,
  onToggleStar,
  onSearch,
  onOpenFile,
}: BotLibraryPanelProps) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const codeLabel = gt`Code`;
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const lastScrolledActiveRef = useRef<string | null>(null);

  const [sectionTab, setSectionTab] = useState<LibrarySectionTab>("files");
  const [scope, setScope] = useState<LibraryScope>(ALL_SCOPE);
  const [searchQuery, setSearchQuery] = useState("");
  const [fileTypeFilter, setFileTypeFilter] = useState<FileTypeFilter>("all");
  const [sortMode, setSortMode] = useState<FileSortMode>("newest");
  const [viewMode, setViewMode] = useState<ViewMode>("mosaic");
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const [seenActiveMatchKey, setSeenActiveMatchKey] = useState<string | null>(null);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderOwnerId, setNewFolderOwnerId] = useState<string>(CODE_OWNER_SENTINEL);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState("");
  const [selectionActive, setSelectionActive] = useState(false);
  const [selectedFileIds, setSelectedFileIds] = useState<readonly string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [pillStep, setPillStep] = useState<SelectionPillStep>({ kind: "actions" });
  const [lightboxState, setLightboxState] = useState<{
    readonly images: readonly BotLibraryItem[];
    readonly index: number;
  } | null>(null);

  const [nowMs] = useState(() => Date.now());
  const now = new Date(nowMs);

  const matchedActiveItem = findLibraryItemByActiveId(items, activeItemId);
  const activeMatchKey = matchedActiveItem ? `${activeItemId ?? ""}:${matchedActiveItem.id}` : null;
  if (activeMatchKey !== null && seenActiveMatchKey !== activeMatchKey && matchedActiveItem) {
    setSeenActiveMatchKey(activeMatchKey);
    setFocusedItemId(matchedActiveItem.id);
    if (sectionTab !== "files") setSectionTab("files");
    if (scope.kind !== "all") setScope(ALL_SCOPE);
    if (searchQuery !== "") setSearchQuery("");
    if (fileTypeFilter !== "all") setFileTypeFilter("all");
  }

  const hasFocusedItem = focusedItemId !== null && items.some((item) => item.id === focusedItemId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll a deep-linked library file into view once its element mounts.
  useEffect(() => {
    if (!focusedItemId || !activeMatchKey || !hasFocusedItem || sectionTab !== "files") return;
    if (lastScrolledActiveRef.current === `${activeMatchKey}:${viewMode}`) return;
    const root = panelRootRef.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>("[data-library-item-id]");
    for (const node of nodes) {
      if (node.dataset.libraryItemId === focusedItemId) {
        lastScrolledActiveRef.current = `${activeMatchKey}:${viewMode}`;
        node.scrollIntoView?.({ block: "center", behavior: "smooth" });
        return;
      }
    }
  }, [activeMatchKey, focusedItemId, hasFocusedItem, sectionTab, viewMode]);

  const itemIdSet = new Set(items.map((item) => item.id));
  const activeSelectedFileIds = selectedFileIds.filter((id) => itemIdSet.has(id));
  const selectedFileSet = new Set(activeSelectedFileIds);
  const selectedFiles = items.filter((item) => selectedFileSet.has(item.id));
  const batchWorking = pillStep.kind === "working";
  const selecting = selectionActive || selectedFiles.length > 0;

  const folderTree = buildFolderTree(folders);
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const selectedFolderId = scope.kind === "folder" ? scope.folderId : null;
  const activeBranch =
    selectedFolderId !== null ? collectFolderBranch(folders, selectedFolderId) : null;

  const ownerUsage =
    storageByOwner && storageByOwner.length > 0
      ? storageByOwner
      : deriveStorageByOwner(items, codeLabel);
  const totalBytes = ownerUsage.reduce((sum, entry) => sum + entry.bytes, 0);
  const totalFiles = storageTotalFiles ?? items.length;
  const availableOwners =
    ownerUsage.length > 0 ? ownerUsage : [{ ownerId: null, ownerName: codeLabel, bytes: 0 }];

  const ownerNameByKey = new Map<string, string>(
    ownerUsage.map((entry) => [entry.ownerId ?? CODE_OWNER_SENTINEL, entry.ownerName]),
  );

  const ownerDisplayName = (item: BotLibraryItem) =>
    item.ownerName?.trim() ||
    ownerNameByKey.get(item.ownerId ?? CODE_OWNER_SENTINEL) ||
    (item.ownerId ? item.ownerId : codeLabel);

  const sourceLabel = (source: OpenBotLibraryFileSource): string => {
    if (source === "workspace") return gt`Workspace`;
    if (source === "attachment") return gt`Attachments`;
    return gt`Generated`;
  };

  const recentCount = items.filter((item) => isRecentTimestamp(item.updatedAt, nowMs)).length;
  const starredCount = items.filter((item) => item.starred).length;
  const unsortedCount = items.filter((item) => !item.folderId).length;
  const sourceCounts = {
    workspace: items.filter((item) => item.source === "workspace").length,
    attachment: items.filter((item) => item.source === "attachment").length,
    generated: items.filter((item) => item.source === "generated").length,
  };
  const activeSources = FILE_SOURCES.filter((src) => sourceCounts[src] > 0);
  const ownerCounts = new Map<string, number>();
  for (const item of items) {
    const key = item.ownerId ?? CODE_OWNER_SENTINEL;
    ownerCounts.set(key, (ownerCounts.get(key) ?? 0) + 1);
  }

  const needle = searchQuery.trim().toLowerCase();

  const scopeFilteredItems = items.filter((item) => {
    if (scope.kind === "recent" && !isRecentTimestamp(item.updatedAt, nowMs)) return false;
    if (scope.kind === "starred" && !item.starred) return false;
    if (scope.kind === "unsorted" && item.folderId) return false;
    if (scope.kind === "source" && item.source !== scope.source) return false;
    if (scope.kind === "owner" && (item.ownerId ?? null) !== scope.ownerId) return false;
    if (activeBranch !== null && (!item.folderId || !activeBranch.has(item.folderId))) {
      return false;
    }
    if (needle.length === 0) return true;
    const ownerText = ownerDisplayName(item);
    const folderText = item.folderId ? (folderById.get(item.folderId)?.name ?? "") : "";
    return `${item.name} ${item.path ?? ""} ${ownerText} ${folderText}`
      .toLowerCase()
      .includes(needle);
  });

  const typeCounts: Record<FileTypeFilter, number> = {
    all: scopeFilteredItems.length,
    image: 0,
    document: 0,
    code: 0,
    spreadsheet: 0,
    media: 0,
    other: 0,
  };
  for (const item of scopeFilteredItems) {
    const kind = classifyFileType(item);
    typeCounts[kind] += 1;
  }

  const typedItems =
    fileTypeFilter === "all"
      ? scopeFilteredItems
      : scopeFilteredItems.filter((item) => classifyFileType(item) === fileTypeFilter);

  const visibleItems = [...typedItems].sort((left, right) => {
    if (sortMode === "largest") {
      return right.sizeBytes - left.sizeBytes || left.name.localeCompare(right.name);
    }
    if (sortMode === "name") {
      return left.name.localeCompare(right.name);
    }
    const leftMs = left.updatedAt ? Date.parse(left.updatedAt) : 0;
    const rightMs = right.updatedAt ? Date.parse(right.updatedAt) : 0;
    return (
      (Number.isFinite(rightMs) ? rightMs : 0) - (Number.isFinite(leftMs) ? leftMs : 0) ||
      left.name.localeCompare(right.name)
    );
  });

  const clearSelection = () => {
    if (batchWorking) return;
    setSelectionActive(false);
    setSelectedFileIds([]);
    setSelectionAnchorId(null);
    setPillStep({ kind: "actions" });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape key exits selection mode or leaves confirm step.
  useEffect(() => {
    if (!selecting || lightboxState !== null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (pillStep.kind === "confirm") {
        event.preventDefault();
        setPillStep({ kind: "actions" });
      } else if (!batchWorking) {
        event.preventDefault();
        clearSelection();
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown);
  }, [batchWorking, clearSelection, lightboxState, ownerWindow, pillStep.kind, selecting]);

  const toggleFileSelected = (item: BotLibraryItem, event?: MouseEvent) => {
    if (batchWorking) return;
    if (pillStep.kind === "confirm") setPillStep({ kind: "actions" });
    const shiftPressed = event?.shiftKey === true;
    if (shiftPressed && selectionAnchorId !== null) {
      const fromIndex = visibleItems.findIndex((candidate) => candidate.id === selectionAnchorId);
      const toIndex = visibleItems.findIndex((candidate) => candidate.id === item.id);
      if (fromIndex >= 0 && toIndex >= 0) {
        const start = Math.min(fromIndex, toIndex);
        const end = Math.max(fromIndex, toIndex);
        const rangeIds = visibleItems.slice(start, end + 1).map((candidate) => candidate.id);
        setSelectionActive(true);
        setSelectedFileIds((current) => [...new Set([...current, ...rangeIds])]);
        return;
      }
    }
    setSelectionActive(true);
    setSelectionAnchorId(item.id);
    setSelectedFileIds((current) =>
      current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id],
    );
  };

  const canSelectAny = Boolean(canManage || onDownloadFile);

  const openItemPreview = (item: BotLibraryItem) => {
    if (classifyFileType(item) === "image") {
      const visibleImages = visibleItems.filter(
        (candidate) => classifyFileType(candidate) === "image",
      );
      const index = Math.max(
        0,
        visibleImages.findIndex((candidate) => candidate.id === item.id),
      );
      setLightboxState({ images: visibleImages, index });
      return;
    }
    void onOpenFile?.(item);
  };

  const handleActivateItem = (item: BotLibraryItem, event: MouseEvent) => {
    setFocusedItemId(item.id);
    if (canSelectAny && (selecting || isSelectModifierClick(event))) {
      event.preventDefault();
      toggleFileSelected(item, event);
      return;
    }
    openItemPreview(item);
  };

  const handleUploadPick = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !onUploadFiles || !canUpload) return;
    const picked = Array.from(fileList);
    const ownerId =
      scope.kind === "owner"
        ? scope.ownerId
        : selectedFolderId !== null
          ? (folderById.get(selectedFolderId)?.ownerId ?? null)
          : null;
    setUploadingFiles(true);
    await onUploadFiles(picked, { ownerId, folderId: selectedFolderId });
    setUploadingFiles(false);
  };

  const handleBatchDownload = async () => {
    if (!onDownloadFile || selectedFiles.length === 0 || batchWorking) return;
    const targets = [...selectedFiles];
    setPillStep({ kind: "working", action: "download", done: 0, total: targets.length });
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      if (!target) continue;
      setPillStep({ kind: "working", action: "download", done: idx, total: targets.length });
      await onDownloadFile(target);
    }
    setPillStep({ kind: "actions" });
    toastManager.add({
      type: "success",
      title: gt`Downloaded ${plural(
        { count: targets.length },
        {
          one: part`${{ count: targets.length }} file`,
          other: part`${{ count: targets.length }} files`,
        },
      )}`,
    });
  };

  const handleBatchMove = async (targetFolderId: string | null) => {
    if (!onPlaceFile || selectedFiles.length === 0 || batchWorking) return;
    const targets = [...selectedFiles];
    setPillStep({ kind: "working", action: "move", done: 0, total: targets.length });
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      if (!target) continue;
      setPillStep({ kind: "working", action: "move", done: idx, total: targets.length });
      await onPlaceFile(target.id, targetFolderId);
    }
    setPillStep({ kind: "actions" });
    setSelectedFileIds([]);
    setSelectionAnchorId(null);
    setSelectionActive(false);
  };

  const handleBatchRemoveOrDelete = async (deleteFromDisk: boolean) => {
    if (!onDeleteFile || selectedFiles.length === 0 || batchWorking) return;
    const targets = [...selectedFiles];
    setPillStep({
      kind: "working",
      action: deleteFromDisk ? "delete" : "remove",
      done: 0,
      total: targets.length,
    });
    for (let idx = 0; idx < targets.length; idx += 1) {
      const target = targets[idx];
      if (!target) continue;
      setPillStep({
        kind: "working",
        action: deleteFromDisk ? "delete" : "remove",
        done: idx,
        total: targets.length,
      });
      await onDeleteFile(target, deleteFromDisk);
    }
    setPillStep({ kind: "actions" });
    setSelectedFileIds([]);
    setSelectionAnchorId(null);
    setSelectionActive(false);
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    void onSearch?.(value);
  };

  const handleCreateFolderSubmit = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed || !onCreateFolder) return;
    const ownerFromScope =
      scope.kind === "owner"
        ? scope.ownerId
        : selectedFolderId !== null
          ? (folderById.get(selectedFolderId)?.ownerId ?? null)
          : newFolderOwnerId === CODE_OWNER_SENTINEL
            ? null
            : newFolderOwnerId;
    await onCreateFolder({
      name: trimmed,
      parentId: selectedFolderId,
      ownerId: ownerFromScope,
    });
    setNewFolderName("");
    setCreatingFolder(false);
  };

  const handleRenameFolderSubmit = async (folderId: string) => {
    const trimmed = renameFolderValue.trim();
    if (!trimmed || !onRenameFolder) {
      setRenamingFolderId(null);
      return;
    }
    await onRenameFolder(folderId, trimmed);
    setRenamingFolderId(null);
    setRenameFolderValue("");
  };

  const handleDeleteFolder = async (folder: BotLibraryFolder) => {
    if (!onDeleteFolder) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Delete folder "${{ name: folder.name }}"? Files inside remain in the library.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    await onDeleteFolder(folder.id);
    if (selectedFolderId === folder.id) {
      setScope(ALL_SCOPE);
    }
  };

  const handleRemoveFile = async (item: BotLibraryItem, deleteFromDisk: boolean) => {
    if (!onDeleteFile) return;
    const message = deleteFromDisk
      ? gt`Permanently delete "${{ name: item.name }}" from disk? This cannot be undone.`
      : gt`Remove "${{ name: item.name }}" from the library? The file will remain on disk.`;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(message, { variant: "destructive" }),
    );
    if (!confirmed) return;
    await onDeleteFile(item, deleteFromDisk);
  };

  const validMoveParentsForFolder = (folder: BotLibraryFolder) => {
    const branch = collectFolderBranch(folders, folder.id);
    const subtreeHeight = folderSubtreeHeight(folders, folder.id);
    return folderTree.filter(({ folder: candidate }) => {
      if (branch.has(candidate.id)) return false;
      if ((candidate.ownerId ?? null) !== (folder.ownerId ?? null)) return false;
      if (candidate.id === (folder.parentId ?? null)) return false;
      return folderDepthOf(folders, candidate.id) + subtreeHeight <= OPENBOT_LIBRARY_LIMITS.levels;
    });
  };

  const renderFileActionsMenu = (item: BotLibraryItem) => {
    const sameOwnerFolders = folderTree.filter(({ folder }) =>
      canPlaceItemInFolder(item, folder.ownerId ?? null, folderById),
    );
    const canMoveFile = Boolean(
      canManage && onPlaceFile && (sameOwnerFolders.length > 0 || item.folderId),
    );
    const showJumpToChat = Boolean(
      onJumpToChat &&
      (canJumpToChat ? canJumpToChat(item) : Boolean(item.messageId || item.ownerId !== null)),
    );
    const showOpenExternal = Boolean(canOpenExternal && onOpenInSystem && item.absolutePath);
    const showReveal = Boolean(revealLabel && onRevealInFileManager && item.absolutePath);
    const hasActions = Boolean(
      showOpenExternal ||
      showReveal ||
      onDownloadFile ||
      showJumpToChat ||
      canMoveFile ||
      (canManage && onDeleteFile),
    );
    if (!hasActions) return null;

    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={gt`Actions for ${{ name: item.name }}`}
            >
              <MoreHorizontalIcon className="size-3.5" aria-hidden />
            </Button>
          }
        />
        <MenuPopup align="end">
          {showOpenExternal && onOpenInSystem ? (
            <MenuItem onClick={() => void onOpenInSystem(item)}>
              <ExternalLinkIcon className="size-3.5" aria-hidden />
              <T context="verb, opens a file">Open</T>
            </MenuItem>
          ) : null}
          {showReveal && onRevealInFileManager && revealLabel ? (
            <MenuItem onClick={() => void onRevealInFileManager(item)}>
              <FolderOpenIcon className="size-3.5" aria-hidden />
              {revealLabel}
            </MenuItem>
          ) : null}
          {onDownloadFile ? (
            <MenuItem onClick={() => void onDownloadFile(item)}>
              <DownloadIcon className="size-3.5" aria-hidden />
              <T>Download</T>
            </MenuItem>
          ) : null}
          {showJumpToChat && onJumpToChat ? (
            <MenuItem onClick={() => void onJumpToChat(item)}>
              <MessageSquareIcon className="size-3.5" aria-hidden />
              {item.messageId ? <T>Show in chat</T> : <T>Open source chat</T>}
            </MenuItem>
          ) : null}
          {canMoveFile && onPlaceFile ? (
            <MenuSub>
              <MenuSubTrigger>
                <FolderInputIcon className="size-3.5" aria-hidden />
                <T>Move to folder</T>
              </MenuSubTrigger>
              <MenuSubPopup>
                {item.folderId ? (
                  <>
                    <MenuItem onClick={() => void onPlaceFile(item.id, null)}>
                      <T>Remove from folder</T>
                    </MenuItem>
                    {sameOwnerFolders.length > 0 ? <MenuSeparator /> : null}
                  </>
                ) : null}
                {sameOwnerFolders.map(({ folder }) => (
                  <MenuItem
                    key={folder.id}
                    disabled={item.folderId === folder.id}
                    onClick={() => void onPlaceFile(item.id, folder.id)}
                  >
                    <FolderIcon className="size-3.5" aria-hidden />
                    <span>{folderPathLabel(folders, folder.id)}</span>
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : null}
          {canManage && onDeleteFile ? (
            <>
              {showOpenExternal || showReveal || onDownloadFile || showJumpToChat || canMoveFile ? (
                <MenuSeparator />
              ) : null}
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Remove</T>
                </MenuGroupLabel>
                <MenuItem onClick={() => void handleRemoveFile(item, false)}>
                  <Trash2Icon className="size-3.5" aria-hidden />
                  <T>Remove from library</T>
                </MenuItem>
                <MenuItem variant="destructive" onClick={() => void handleRemoveFile(item, true)}>
                  <Trash2Icon className="size-3.5" aria-hidden />
                  <T>Delete from disk</T>
                </MenuItem>
              </MenuGroup>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    );
  };

  // Breadcrumb chain for LibraryPathHead
  const activeFolderChain =
    selectedFolderId !== null ? folderChainOf(folders, selectedFolderId) : [];
  const activeFolderOwnerId =
    activeFolderChain.length > 0 ? (activeFolderChain[0]?.ownerId ?? null) : null;
  const activeFolderOwnerName =
    activeFolderChain.length > 0
      ? (ownerNameByKey.get(activeFolderOwnerId ?? CODE_OWNER_SENTINEL) ??
        activeFolderOwnerId ??
        codeLabel)
      : null;

  const scopeTitle = (): string => {
    if (scope.kind === "all") return gt`All files`;
    if (scope.kind === "recent") return gt`Recent`;
    if (scope.kind === "starred") return gt`Starred`;
    if (scope.kind === "unsorted") return gt`Unsorted`;
    if (scope.kind === "source") return sourceLabel(scope.source);
    if (scope.kind === "owner") {
      return ownerNameByKey.get(scope.ownerId ?? CODE_OWNER_SENTINEL) ?? scope.ownerId ?? codeLabel;
    }
    return folderById.get(scope.folderId)?.name ?? gt`Folder`;
  };

  const allVisibleSelected =
    visibleItems.length > 0 && visibleItems.every((item) => selectedFileSet.has(item.id));

  const filterDefinitions: ReadonlyArray<readonly [FileTypeFilter, string]> = [
    ["all", gt`All`],
    ["image", gt`Images`],
    ["document", gt`Documents`],
    ["code", gt`Code`],
    ["spreadsheet", gt`Spreadsheets`],
    ["media", gt`Media`],
    ["other", gt`Other`],
  ];

  const visibleFilters = filterDefinitions.filter(
    ([value]) => value === "all" || value === fileTypeFilter || typeCounts[value] > 0,
  );

  const todayLabel = gt`Today`;
  const yesterdayLabel = gt`Yesterday`;
  const earlierLabel = gt`Earlier`;

  const dayGroups: Array<{
    readonly key: string;
    readonly label: string;
    readonly items: BotLibraryItem[];
  }> = [];
  if (viewMode === "list" && sortMode === "newest") {
    for (const item of visibleItems) {
      const dayLabel = formatDayGroupLabel(
        item.updatedAt,
        now,
        todayLabel,
        yesterdayLabel,
        earlierLabel,
      );
      const last = dayGroups.at(-1);
      if (last && last.label === dayLabel) {
        last.items.push(item);
      } else {
        dayGroups.push({ key: `${dayLabel}-${dayGroups.length}`, label: dayLabel, items: [item] });
      }
    }
  } else {
    dayGroups.push({ key: "all", label: "", items: visibleItems });
  }

  const visibleChildFolders =
    viewMode === "grid" &&
    (scope.kind === "all" || scope.kind === "folder" || scope.kind === "owner") &&
    !searchQuery.trim() &&
    fileTypeFilter === "all"
      ? folders.filter((folder) => {
          if (scope.kind === "folder") return (folder.parentId ?? null) === scope.folderId;
          if (scope.kind === "owner") {
            return (folder.parentId ?? null) === null && (folder.ownerId ?? null) === scope.ownerId;
          }
          return (folder.parentId ?? null) === null;
        })
      : [];

  return (
    <div ref={panelRootRef} className="space-y-4">
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        className="hidden"
        aria-label={gt`Upload files to library`}
        onChange={(event) => {
          const files = event.currentTarget.files;
          void handleUploadPick(files);
          event.currentTarget.value = "";
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
        <div className="flex items-center gap-2">
          {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}
          <div className="flex items-center gap-1" role="tablist" aria-label={gt`Library sections`}>
            <Button
              type="button"
              role="tab"
              aria-selected={sectionTab === "files"}
              size="xs"
              variant={sectionTab === "files" ? "secondary" : "ghost"}
              onClick={() => setSectionTab("files")}
            >
              <FolderIcon className="size-3.5" aria-hidden />
              <T>Files</T>
              <span className="text-2xs text-muted-foreground tabular-nums">{items.length}</span>
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={sectionTab === "storage"}
              size="xs"
              variant={sectionTab === "storage" ? "secondary" : "ghost"}
              onClick={() => setSectionTab("storage")}
            >
              <HardDriveIcon className="size-3.5" aria-hidden />
              <T>Storage &amp; resources</T>
            </Button>
          </div>
        </div>
        <div className="text-2xs text-muted-foreground tabular-nums">
          <T>
            <Var>{formatBytes(totalBytes)}</Var> ·{" "}
            <Plural
              n={totalFiles}
              one={
                <>
                  <Var>{totalFiles}</Var> file
                </>
              }
            >
              <Var>{totalFiles}</Var> files
            </Plural>
          </T>
        </div>
      </div>

      {sectionTab === "storage" ? (
        <LibraryStorageOverview
          {...(environmentId !== undefined ? { environmentId } : {})}
          hostName={label}
          items={items}
          storageByOwner={ownerUsage}
          storageScannedAt={storageScannedAt}
          snapshotRevision={snapshotRevision}
          canManage={canManage}
          machine={
            <LibraryMachineResources {...(environmentId !== undefined ? { environmentId } : {})} />
          }
          onSelectOwner={(ownerId) => {
            setScope({ kind: "owner", ownerId });
            setSectionTab("files");
          }}
          onOpenFile={(itemId) => {
            const match = items.find((item) => item.id === itemId);
            if (!match) return;
            openItemPreview(match);
          }}
          {...(onStorageCleared ? { onCleared: onStorageCleared } : {})}
          {...(onRefreshStorage ? { onRescanFallback: onRefreshStorage } : {})}
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-[224px_minmax(0,1fr)]">
          {/* Smart scopes & folder tree sidebar */}
          <aside className="flex flex-col justify-between gap-3 rounded-lg border p-2">
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setScope(ALL_SCOPE)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors",
                  scope.kind === "all"
                    ? "bg-secondary text-secondary-foreground"
                    : "hover:bg-accent/50",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">
                    <T>All files</T>
                  </span>
                </span>
                <span className="text-2xs text-muted-foreground tabular-nums">{items.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setScope(RECENT_SCOPE)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors",
                  scope.kind === "recent"
                    ? "bg-secondary text-secondary-foreground"
                    : "hover:bg-accent/50",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">
                    <T>Recent</T>
                  </span>
                </span>
                <span className="text-2xs text-muted-foreground tabular-nums">{recentCount}</span>
              </button>

              <button
                type="button"
                onClick={() => setScope(STARRED_SCOPE)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors",
                  scope.kind === "starred"
                    ? "bg-secondary text-secondary-foreground"
                    : "hover:bg-accent/50",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <StarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">
                    <T>Starred</T>
                  </span>
                </span>
                <span className="text-2xs text-muted-foreground tabular-nums">{starredCount}</span>
              </button>

              <button
                type="button"
                onClick={() => setScope(UNSORTED_SCOPE)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors",
                  scope.kind === "unsorted"
                    ? "bg-secondary text-secondary-foreground"
                    : "hover:bg-accent/50",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <InboxIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">
                    <T>Unsorted</T>
                  </span>
                </span>
                <span className="text-2xs text-muted-foreground tabular-nums">{unsortedCount}</span>
              </button>

              {activeSources.length > 1 ? (
                <div className="space-y-0.5 border-t pt-2">
                  <div className="px-2 pb-0.5 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <T>Sources</T>
                  </div>
                  {activeSources.map((src) => {
                    const active = scope.kind === "source" && scope.source === src;
                    return (
                      <button
                        key={src}
                        type="button"
                        onClick={() => setScope({ kind: "source", source: src })}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
                          active
                            ? "bg-secondary font-medium text-secondary-foreground"
                            : "hover:bg-accent/50",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <LayersIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate">{sourceLabel(src)}</span>
                        </span>
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {sourceCounts[src]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {ownerUsage.length > 1 ? (
                <div className="space-y-0.5 border-t pt-2">
                  <div className="px-2 pb-0.5 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <T>Owners</T>
                  </div>
                  {ownerUsage.map((owner) => {
                    const key = owner.ownerId ?? CODE_OWNER_SENTINEL;
                    const active = scope.kind === "owner" && scope.ownerId === owner.ownerId;
                    const count = ownerCounts.get(key) ?? owner.fileCount ?? 0;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setScope({ kind: "owner", ownerId: owner.ownerId })}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
                          active
                            ? "bg-secondary font-medium text-secondary-foreground"
                            : "hover:bg-accent/50",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <UserIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate">{owner.ownerName}</span>
                        </span>
                        <span className="text-2xs text-muted-foreground tabular-nums">{count}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {folderTree.length > 0 ? (
                <div className="space-y-0.5 border-t pt-2">
                  <div className="px-2 pb-0.5 text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
                    <T>Folders</T>
                  </div>
                  {folderTree.map(({ folder, depth }) => {
                    const branch = collectFolderBranch(folders, folder.id);
                    const count = items.filter(
                      (item) =>
                        item.folderId !== null &&
                        item.folderId !== undefined &&
                        branch.has(item.folderId),
                    ).length;
                    const isActive = selectedFolderId === folder.id;
                    const padClass = DEPTH_PADDING[Math.min(depth, DEPTH_PADDING.length - 1)];

                    if (renamingFolderId === folder.id) {
                      return (
                        <div key={folder.id} className="flex items-center gap-1 py-0.5">
                          <div className="min-w-0 flex-1">
                            <Input
                              size="sm"
                              value={renameFolderValue}
                              onChange={(event) => setRenameFolderValue(event.target.value)}
                              placeholder={gt`Folder name`}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  void handleRenameFolderSubmit(folder.id);
                                } else if (event.key === "Escape") {
                                  setRenamingFolderId(null);
                                }
                              }}
                            />
                          </div>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Save folder name`}
                            disabled={busy || !renameFolderValue.trim()}
                            onClick={() => void handleRenameFolderSubmit(folder.id)}
                          >
                            <CheckIcon className="size-3" aria-hidden />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Cancel rename`}
                            onClick={() => setRenamingFolderId(null)}
                          >
                            <XIcon className="size-3" aria-hidden />
                          </Button>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={folder.id}
                        className={cn(
                          "group flex items-center gap-0.5 rounded-md pr-1 transition-colors",
                          isActive
                            ? "bg-secondary text-secondary-foreground"
                            : "hover:bg-accent/50",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => setScope({ kind: "folder", folderId: folder.id })}
                          className={`flex min-w-0 flex-1 items-center justify-between gap-1.5 py-1.5 text-left text-xs ${padClass}`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <FolderIcon
                              className="size-3.5 shrink-0 text-muted-foreground"
                              aria-hidden
                            />
                            <span className="truncate">{folder.name}</span>
                          </span>
                          <span className="text-2xs text-muted-foreground tabular-nums">
                            {count}
                          </span>
                        </button>
                        {canManage && (onRenameFolder || onMoveFolder || onDeleteFolder) ? (
                          <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                            {onRenameFolder ? (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Rename folder`}
                                onClick={() => {
                                  setRenamingFolderId(folder.id);
                                  setRenameFolderValue(folder.name);
                                }}
                              >
                                <PencilIcon className="size-3" aria-hidden />
                              </Button>
                            ) : null}
                            {onMoveFolder
                              ? (() => {
                                  const targets = validMoveParentsForFolder(folder);
                                  const canMoveToRoot = Boolean(folder.parentId);
                                  if (!canMoveToRoot && targets.length === 0) return null;
                                  return (
                                    <Menu>
                                      <MenuTrigger
                                        render={
                                          <Button
                                            size="icon-xs"
                                            variant="ghost"
                                            disabled={busy}
                                            aria-label={gt`Move folder`}
                                          >
                                            <FolderInputIcon className="size-3" aria-hidden />
                                          </Button>
                                        }
                                      />
                                      <MenuPopup align="end">
                                        <MenuGroup>
                                          <MenuGroupLabel>
                                            <T>Move folder to</T>
                                          </MenuGroupLabel>
                                          {canMoveToRoot ? (
                                            <MenuItem
                                              onClick={() => void onMoveFolder(folder.id, null)}
                                            >
                                              <T>Top level</T>
                                            </MenuItem>
                                          ) : null}
                                          {canMoveToRoot && targets.length > 0 ? (
                                            <MenuSeparator />
                                          ) : null}
                                          {targets.map(({ folder: target }) => (
                                            <MenuItem
                                              key={target.id}
                                              onClick={() =>
                                                void onMoveFolder(folder.id, target.id)
                                              }
                                            >
                                              <FolderIcon className="size-3.5" aria-hidden />
                                              <span>{folderPathLabel(folders, target.id)}</span>
                                            </MenuItem>
                                          ))}
                                        </MenuGroup>
                                      </MenuPopup>
                                    </Menu>
                                  );
                                })()
                              : null}
                            {onDeleteFolder ? (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Delete folder`}
                                onClick={() => void handleDeleteFolder(folder)}
                              >
                                <Trash2Icon className="size-3" aria-hidden />
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {canManage && onCreateFolder ? (
              <div className="border-t pt-2">
                {creatingFolder ? (
                  <div className="space-y-1.5">
                    <Input
                      size="sm"
                      value={newFolderName}
                      onChange={(event) => setNewFolderName(event.target.value)}
                      placeholder={gt`New folder name`}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          void handleCreateFolderSubmit();
                        } else if (event.key === "Escape") {
                          setCreatingFolder(false);
                          setNewFolderName("");
                        }
                      }}
                    />
                    {selectedFolderId === null &&
                    scope.kind !== "owner" &&
                    availableOwners.length > 1 ? (
                      <Select
                        value={newFolderOwnerId}
                        onValueChange={(value) => {
                          if (typeof value === "string") setNewFolderOwnerId(value);
                        }}
                      >
                        <SelectTrigger size="xs" aria-label={gt`Folder owner`}>
                          <SelectValue>
                            {availableOwners.find(
                              (entry) =>
                                (entry.ownerId ?? CODE_OWNER_SENTINEL) === newFolderOwnerId,
                            )?.ownerName ?? codeLabel}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start">
                          {availableOwners.map((entry) => {
                            const value = entry.ownerId ?? CODE_OWNER_SENTINEL;
                            return (
                              <SelectItem key={value} value={value}>
                                {entry.ownerName}
                              </SelectItem>
                            );
                          })}
                        </SelectPopup>
                      </Select>
                    ) : null}
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          setCreatingFolder(false);
                          setNewFolderName("");
                        }}
                      >
                        <T>Cancel</T>
                      </Button>
                      <Button
                        size="xs"
                        disabled={busy || !newFolderName.trim()}
                        onClick={() => void handleCreateFolderSubmit()}
                      >
                        <T>Create</T>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setCreatingFolder(true)}
                  >
                    <FolderPlusIcon className="size-3.5" aria-hidden />
                    <T>New folder</T>
                  </Button>
                )}
              </div>
            ) : null}
          </aside>

          {/* Main file browser */}
          <div className="min-w-0 space-y-3">
            {/* Breadcrumb path header (LibraryPathHead) */}
            <header className="flex flex-wrap items-center justify-between gap-2">
              <nav
                aria-label={gt`Library location`}
                className="flex min-w-0 flex-wrap items-center gap-1 text-xs"
              >
                {scope.kind !== "all" ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setScope(ALL_SCOPE)}
                    >
                      <T>All files</T>
                    </Button>
                    <ChevronRightIcon
                      className="size-3 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </>
                ) : null}

                {scope.kind === "folder" && activeFolderOwnerName ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setScope({ kind: "owner", ownerId: activeFolderOwnerId })}
                    >
                      {activeFolderOwnerName}
                    </Button>
                    <ChevronRightIcon
                      className="size-3 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  </>
                ) : null}

                {scope.kind === "folder" && activeFolderChain.length > 1
                  ? activeFolderChain.slice(0, -1).map((ancestor) => (
                      <span key={ancestor.id} className="inline-flex items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setScope({ kind: "folder", folderId: ancestor.id })}
                        >
                          {ancestor.name}
                        </Button>
                        <ChevronRightIcon
                          className="size-3 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      </span>
                    ))
                  : null}

                <span className="inline-flex min-w-0 items-center gap-1.5 px-1 font-semibold text-foreground">
                  {scope.kind === "folder" ? (
                    <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : scope.kind === "recent" ? (
                    <ClockIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : scope.kind === "starred" ? (
                    <StarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : scope.kind === "unsorted" ? (
                    <InboxIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : scope.kind === "source" ? (
                    <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : scope.kind === "owner" ? (
                    <UserIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  ) : null}
                  <span className="truncate">{scopeTitle()}</span>
                </span>
              </nav>

              <div className="flex shrink-0 items-center gap-1">
                {canUpload && onUploadFiles && !selecting ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy || uploadingFiles}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    <UploadIcon className="size-3.5" aria-hidden />
                    {uploadingFiles ? <T>Uploading…</T> : <T>Upload</T>}
                  </Button>
                ) : null}
                {!selecting ? (
                  <div
                    className="flex items-center gap-0.5"
                    role="group"
                    aria-label={gt`Library view`}
                  >
                    <Button
                      size="icon-xs"
                      variant={viewMode === "mosaic" ? "secondary" : "ghost"}
                      aria-label={gt`Mosaic view`}
                      aria-pressed={viewMode === "mosaic"}
                      onClick={() => setViewMode("mosaic")}
                    >
                      <LayoutDashboardIcon className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant={viewMode === "grid" ? "secondary" : "ghost"}
                      aria-label={gt`Grid view`}
                      aria-pressed={viewMode === "grid"}
                      onClick={() => setViewMode("grid")}
                    >
                      <LayoutGridIcon className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant={viewMode === "list" ? "secondary" : "ghost"}
                      aria-label={gt`List view`}
                      aria-pressed={viewMode === "list"}
                      onClick={() => setViewMode("list")}
                    >
                      <ListIcon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                ) : null}

                {canSelectAny && visibleItems.length > 0 ? (
                  selecting ? (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busy || batchWorking}
                        onClick={() => {
                          if (allVisibleSelected) {
                            setSelectedFileIds([]);
                            setSelectionAnchorId(null);
                          } else {
                            setSelectedFileIds(visibleItems.map((item) => item.id));
                          }
                        }}
                      >
                        {allVisibleSelected ? <T>Deselect all</T> : <T>Select all</T>}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={batchWorking}
                        onClick={clearSelection}
                      >
                        <T>Done</T>
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setSelectionActive(true)}
                    >
                      <T>Select</T>
                    </Button>
                  )
                ) : null}
              </div>
            </header>

            {/* Search & sort toolbar */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                  </InputGroupAddon>
                  <InputGroupInput
                    size="sm"
                    value={searchQuery}
                    onChange={(event) => handleSearchChange(event.target.value)}
                    placeholder={gt`Search files by name, path, owner, or folder…`}
                  />
                  {searchQuery.length > 0 ? (
                    <InputGroupAddon align="inline-end">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Clear search`}
                        onClick={() => handleSearchChange("")}
                      >
                        <XIcon className="size-3" aria-hidden />
                      </Button>
                    </InputGroupAddon>
                  ) : null}
                </InputGroup>
              </div>
              <div className="w-32 shrink-0">
                <Select
                  value={sortMode}
                  onValueChange={(value) => {
                    if (value === "newest" || value === "largest" || value === "name") {
                      setSortMode(value);
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Sort files`}>
                    <SelectValue>
                      {sortMode === "newest"
                        ? gt`Newest`
                        : sortMode === "largest"
                          ? gt`Largest`
                          : gt`Name`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end">
                    <SelectItem value="newest">
                      <T>Newest</T>
                    </SelectItem>
                    <SelectItem value="largest">
                      <T>Largest</T>
                    </SelectItem>
                    <SelectItem value="name">
                      <T>Name</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            {/* File type filter pills with counts */}
            <div
              className="flex flex-wrap items-center gap-1"
              role="group"
              aria-label={gt`File type`}
            >
              {visibleFilters.map(([value, title]) => (
                <Button
                  key={value}
                  type="button"
                  size="xs"
                  variant={fileTypeFilter === value ? "secondary" : "ghost"}
                  aria-pressed={fileTypeFilter === value}
                  onClick={() => setFileTypeFilter(value)}
                >
                  <span>{title}</span>
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {typeCounts[value]}
                  </span>
                </Button>
              ))}
            </div>

            {/* File mosaic / grid / list */}
            {busy && items.length === 0 ? (
              <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                <T>Loading files…</T>
              </div>
            ) : visibleItems.length === 0 && visibleChildFolders.length === 0 ? (
              <div className="space-y-2 rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                <p>
                  {searchQuery.trim() || fileTypeFilter !== "all" ? (
                    <T>No files match your filters.</T>
                  ) : scope.kind === "starred" ? (
                    <T>No starred files yet.</T>
                  ) : scope.kind === "recent" ? (
                    <T>No files updated in the last 7 days.</T>
                  ) : scope.kind === "unsorted" ? (
                    <T>All files are organized into folders.</T>
                  ) : (
                    <T>No files in this folder yet.</T>
                  )}
                </p>
                {searchQuery.trim() || fileTypeFilter !== "all" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      handleSearchChange("");
                      setFileTypeFilter("all");
                    }}
                  >
                    <T>Clear filters</T>
                  </Button>
                ) : canUpload && onUploadFiles ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy || uploadingFiles}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    <UploadIcon className="size-3.5" aria-hidden />
                    {uploadingFiles ? <T>Uploading…</T> : <T>Upload files</T>}
                  </Button>
                ) : null}
              </div>
            ) : viewMode === "mosaic" ? (
              <LibraryMosaicGrid
                items={visibleItems}
                selecting={selecting}
                canManage={canSelectAny}
                selectedFileSet={selectedFileSet}
                focusedItemId={focusedItemId}
                folderById={folderById}
                selectedFolderId={selectedFolderId}
                getThumbnailUrl={getThumbnailUrl}
                resolveThumbnailUrl={resolveThumbnailUrl}
                ownerDisplayName={ownerDisplayName}
                onActivateItem={handleActivateItem}
                onToggleSelect={toggleFileSelected}
                onToggleStar={onToggleStar}
                renderActionsMenu={renderFileActionsMenu}
                busy={busy || batchWorking}
              />
            ) : viewMode === "grid" ? (
              <div className="grid max-h-[28rem] gap-3 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {visibleChildFolders.map((folder) => {
                  const branch = collectFolderBranch(folders, folder.id);
                  const folderItems = items.filter(
                    (item) =>
                      item.folderId !== null &&
                      item.folderId !== undefined &&
                      branch.has(item.folderId),
                  );
                  const previewSheets = folderItems.slice(0, 3);
                  return (
                    <button
                      key={`folder-card:${folder.id}`}
                      type="button"
                      onClick={() => setScope({ kind: "folder", folderId: folder.id })}
                      className="library-folder-card group relative flex h-36 flex-col justify-end overflow-hidden rounded-xl border border-border/80 bg-muted/35 text-left transition-colors hover:border-primary/45 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
                    >
                      <div className="pointer-events-none absolute inset-x-0 top-0 bottom-8">
                        {previewSheets.length > 0 ? (
                          previewSheets.map((previewItem) => (
                            <div
                              key={previewItem.id}
                              className="library-folder-card-sheet flex flex-col items-center justify-center gap-1 rounded-lg border border-border/80 bg-card/95 p-2 shadow-sm"
                            >
                              <FileTypeIcon item={previewItem} />
                              <span className="max-w-full truncate text-3xs text-muted-foreground">
                                {previewItem.name}
                              </span>
                            </div>
                          ))
                        ) : (
                          <div className="library-folder-card-sheet flex items-center justify-center rounded-lg border border-dashed border-border/70 bg-card/70">
                            <FolderIcon className="size-4 text-muted-foreground/60" aria-hidden />
                          </div>
                        )}
                      </div>
                      <div className="library-folder-card-front flex h-16 items-center gap-2.5 rounded-b-xl px-3">
                        <FolderIcon className="size-4 shrink-0 text-primary" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-foreground">
                            {folder.name}
                          </div>
                          <div className="text-2xs text-muted-foreground tabular-nums">
                            <T>
                              <Plural
                                n={folderItems.length}
                                one={
                                  <>
                                    <Var>{folderItems.length}</Var> file
                                  </>
                                }
                              >
                                <Var>{folderItems.length}</Var> files
                              </Plural>
                            </T>
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
                {visibleItems.map((item) => {
                  const owner = ownerDisplayName(item);
                  const folder = item.folderId ? folderById.get(item.folderId) : undefined;
                  const isImage = classifyFileType(item) === "image";
                  const isSelected = selectedFileSet.has(item.id);
                  const isFocused = focusedItemId === item.id;
                  return (
                    <div
                      key={item.id}
                      data-library-item-id={item.id}
                      data-active={isFocused ? "true" : undefined}
                      className={cn(
                        "group flex flex-col justify-between gap-2 rounded-lg border p-2.5 transition-colors",
                        isSelected || isFocused
                          ? "border-primary bg-primary/5 ring-2 ring-primary/35"
                          : "hover:bg-accent/25",
                      )}
                    >
                      {isImage ? (
                        <button
                          type="button"
                          aria-label={item.name}
                          onClick={(event) => handleActivateItem(item, event)}
                          className="block w-full cursor-pointer text-left"
                        >
                          <LibraryImageThumbnail
                            item={item}
                            cachedUrl={getThumbnailUrl?.(item) ?? null}
                            resolveThumbnailUrl={resolveThumbnailUrl}
                            variant="grid"
                          />
                        </button>
                      ) : null}
                      <div className="flex items-start justify-between gap-1.5">
                        {canSelectAny ? (
                          <div onClick={(event) => event.stopPropagation()}>
                            <Checkbox
                              checked={isSelected}
                              disabled={busy || batchWorking}
                              aria-label={gt`Select ${{ name: item.name }}`}
                              onCheckedChange={() => toggleFileSelected(item)}
                            />
                          </div>
                        ) : null}
                        <button
                          type="button"
                          onClick={(event) => handleActivateItem(item, event)}
                          className="flex min-w-0 flex-1 items-start gap-2 text-left"
                        >
                          {!isImage ? <FileTypeIcon item={item} /> : null}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-medium">{item.name}</div>
                            {item.path ? (
                              <div className="truncate text-2xs text-muted-foreground">
                                {item.path}
                              </div>
                            ) : null}
                          </div>
                        </button>
                        {!selecting ? (
                          <div className="flex shrink-0 items-center gap-0.5">
                            {onToggleStar ? (
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                disabled={busy}
                                aria-label={item.starred ? gt`Unstar file` : gt`Star file`}
                                onClick={() => void onToggleStar(item.id, !item.starred)}
                              >
                                <StarIcon
                                  className={`size-3.5 ${
                                    item.starred
                                      ? "fill-current text-warning"
                                      : "text-muted-foreground"
                                  }`}
                                  aria-hidden
                                />
                              </Button>
                            ) : null}
                            {renderFileActionsMenu(item)}
                          </div>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-2xs text-muted-foreground">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge variant={item.ownerId ? "secondary" : "outline"} size="sm">
                            {owner}
                          </Badge>
                          {folder && selectedFolderId === null ? (
                            <Badge variant="outline" size="sm">
                              {folder.name}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="tabular-nums">{formatBytes(item.sizeBytes)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="max-h-[28rem] space-y-3 overflow-y-auto pr-0.5">
                {dayGroups.map((group) => (
                  <div key={group.key} className="space-y-1">
                    {group.label ? (
                      <h4 className="px-1 text-2xs font-semibold text-muted-foreground">
                        {group.label}
                      </h4>
                    ) : null}
                    <div className="divide-y rounded-lg border">
                      {group.items.map((item) => {
                        const owner = ownerDisplayName(item);
                        const folder = item.folderId ? folderById.get(item.folderId) : undefined;
                        const isImage = classifyFileType(item) === "image";
                        const isSelected = selectedFileSet.has(item.id);
                        const isFocused = focusedItemId === item.id;
                        const dateDisplay = group.label
                          ? formatTimeOfDay(item.updatedAt)
                          : formatDayGroupLabel(
                              item.updatedAt,
                              now,
                              todayLabel,
                              yesterdayLabel,
                              earlierLabel,
                            );

                        return (
                          <div
                            key={item.id}
                            data-library-item-id={item.id}
                            data-active={isFocused ? "true" : undefined}
                            className={cn(
                              "flex items-center gap-1 pr-2 transition-colors",
                              isSelected || isFocused
                                ? "bg-primary/5 ring-2 ring-inset ring-primary/35"
                                : "hover:bg-accent/25",
                            )}
                          >
                            {canSelectAny ? (
                              <div className="pl-2.5" onClick={(event) => event.stopPropagation()}>
                                <Checkbox
                                  checked={isSelected}
                                  disabled={busy || batchWorking}
                                  aria-label={gt`Select ${{ name: item.name }}`}
                                  onCheckedChange={() => toggleFileSelected(item)}
                                />
                              </div>
                            ) : null}
                            <button
                              type="button"
                              aria-pressed={selecting ? isSelected : undefined}
                              onClick={(event) => handleActivateItem(item, event)}
                              className="flex min-w-0 flex-1 items-center gap-2.5 p-2.5 text-left"
                            >
                              {isImage ? (
                                <LibraryImageThumbnail
                                  item={item}
                                  cachedUrl={getThumbnailUrl?.(item) ?? null}
                                  resolveThumbnailUrl={resolveThumbnailUrl}
                                  variant="list"
                                />
                              ) : (
                                <FileTypeIcon item={item} />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-xs font-medium">{item.name}</span>
                                  <Badge variant={item.ownerId ? "secondary" : "outline"} size="sm">
                                    {owner}
                                  </Badge>
                                  {folder && selectedFolderId === null ? (
                                    <Badge variant="outline" size="sm">
                                      {folder.name}
                                    </Badge>
                                  ) : null}
                                </div>
                                {item.path ? (
                                  <p className="truncate text-2xs text-muted-foreground">
                                    {item.path}
                                  </p>
                                ) : null}
                              </div>
                              <div className="shrink-0 text-right text-2xs text-muted-foreground tabular-nums">
                                <div className="font-medium text-foreground">
                                  {formatBytes(item.sizeBytes)}
                                </div>
                                {dateDisplay ? <div>{dateDisplay}</div> : null}
                              </div>
                            </button>
                            {!selecting ? (
                              <>
                                {onToggleStar ? (
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={item.starred ? gt`Unstar file` : gt`Star file`}
                                    onClick={() => void onToggleStar(item.id, !item.starred)}
                                  >
                                    <StarIcon
                                      className={`size-3.5 ${
                                        item.starred
                                          ? "fill-current text-warning"
                                          : "text-muted-foreground"
                                      }`}
                                      aria-hidden
                                    />
                                  </Button>
                                ) : null}
                                {renderFileActionsMenu(item)}
                              </>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Floating selection pill */}
            <LibrarySelectionPill
              count={selectedFiles.length}
              step={pillStep}
              canMove={Boolean(canManage && onPlaceFile)}
              canDelete={Boolean(canManage && onDeleteFile)}
              canDownload={Boolean(onDownloadFile)}
              folders={folders}
              folderTree={folderTree.filter(({ folder }) =>
                selectedFiles.every((file) =>
                  canPlaceItemInFolder(file, folder.ownerId ?? null, folderById),
                ),
              )}
              onDownload={() => void handleBatchDownload()}
              onMove={(folderId) => void handleBatchMove(folderId)}
              onAskRemove={() => setPillStep({ kind: "confirm", deleteFromDisk: false })}
              onAskDelete={() => setPillStep({ kind: "confirm", deleteFromDisk: true })}
              onCancelConfirm={() => setPillStep({ kind: "actions" })}
              onConfirmRemoveOrDelete={(deleteFromDisk) =>
                void handleBatchRemoveOrDelete(deleteFromDisk)
              }
              onClear={clearSelection}
            />

            {/* Compact storage footer with link to Storage & Resources */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 font-medium">
                  <HardDriveIcon className="size-3.5 text-muted-foreground" aria-hidden />
                  <T>Storage usage by owner</T>
                </div>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span className="tabular-nums">
                    <T>
                      <Var>{formatBytes(totalBytes)}</Var> ·{" "}
                      <Plural
                        n={totalFiles}
                        one={
                          <>
                            <Var>{totalFiles}</Var> file
                          </>
                        }
                      >
                        <Var>{totalFiles}</Var> files
                      </Plural>
                    </T>
                  </span>
                  {onRefreshStorage ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={gt`Refresh storage usage`}
                      onClick={() => void onRefreshStorage()}
                    >
                      <RefreshCwIcon className="size-3" aria-hidden />
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setSectionTab("storage")}
                  >
                    <T>Details</T>
                    <ChevronRightIcon className="size-3" aria-hidden />
                  </Button>
                </div>
              </div>

              {ownerUsage.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No stored files yet.</T>
                </p>
              ) : (
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                  {ownerUsage.map((entry, index) => {
                    const percent = totalBytes > 0 ? (entry.bytes / totalBytes) * 100 : 0;
                    if (percent <= 0) return null;
                    const tone = STORAGE_BAR_TONES[index % STORAGE_BAR_TONES.length];
                    return (
                      <div
                        key={entry.ownerId ?? CODE_OWNER_SENTINEL}
                        className={`h-full ${tone}`}
                        style={{ width: `${Math.max(percent, 2)}%` }}
                        aria-label={`${entry.ownerName}: ${formatBytes(entry.bytes)}`}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {lightboxState ? (
        <LibraryImageLightbox
          images={lightboxState.images}
          initialIndex={lightboxState.index}
          getThumbnailUrl={getThumbnailUrl}
          resolveThumbnailUrl={resolveThumbnailUrl}
          onDownload={onDownloadFile}
          onOpenInSystem={canOpenExternal ? onOpenInSystem : undefined}
          onRevealInFileManager={revealLabel ? onRevealInFileManager : undefined}
          revealLabel={revealLabel}
          onClose={() => setLightboxState(null)}
        />
      ) : null}
    </div>
  );
}
