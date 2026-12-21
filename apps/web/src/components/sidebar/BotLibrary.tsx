import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_LIBRARY_LIMITS,
  type EnvironmentId,
  type OpenBotLibraryFilePreview,
  type OpenBotLibraryFileSource,
  type OpenBotLibrarySnapshot,
  type OpenBotLibraryStorageBreakdown,
  type OpenBotSpreadsheetFile,
} from "@t3tools/contracts";
import {
  filePreviewKind,
  officePreviewKind,
  type OfficePreviewKind,
} from "@t3tools/shared/filePreview";
import { AsyncResult } from "effect/reactivity";
import { Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  DownloadIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileTextIcon,
  FolderIcon,
  FolderInputIcon,
  FolderPlusIcon,
  HardDriveIcon,
  LayoutGridIcon,
  ListIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  SearchIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";

import { resolveAssetUrl } from "../../assets/assetUrls";
import { requestConfirmDialog } from "../../confirmDialog";
import { assetEnvironment } from "../../state/assets";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { readPreparedConnection } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AudioPreview } from "../files/AudioPreview";
import { FileMarkdownPreview } from "../files/FileMarkdownPreview";
import { FileSurfaceLoading } from "../files/fileSurfaceChrome";
import { downloadMedia } from "../media/mediaContent";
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
import { toastManager } from "../ui/toast";
import { useBotDirectMessages } from "./botDirectMessages";
import { BotSpreadsheetEditorPanel } from "./BotSpreadsheetEditor";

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

export interface BotLibraryPanelProps {
  readonly environmentId?: EnvironmentId;
  readonly label?: string | null;
  readonly items?: readonly BotLibraryItem[];
  readonly folders?: readonly BotLibraryFolder[];
  readonly storageByOwner?: readonly BotLibraryStorageOwner[];
  readonly storageScannedAt?: string | null;
  readonly storageTotalFiles?: number | null;
  readonly busy?: boolean;
  readonly canManage?: boolean;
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
  readonly onJumpToChat?: (item: BotLibraryItem) => void | Promise<void>;
  readonly canJumpToChat?: (item: BotLibraryItem) => boolean;
  readonly onRefreshStorage?: () => void | Promise<void>;
  readonly onToggleStar?: (itemId: string, nextStarred: boolean) => void | Promise<void>;
  readonly onSearch?: (query: string) => void | Promise<void>;
  readonly onOpenFile?: (item: BotLibraryItem) => void | Promise<void>;
}

type FolderSelection = "all" | "starred" | { readonly folderId: string };
type ViewMode = "list" | "grid";
type FileTypeFilter = "all" | "image" | "document" | "code" | "other";

const CODE_OWNER_SENTINEL = "__code__";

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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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

function deriveStorageByOwner(
  items: readonly BotLibraryItem[],
  codeOwnerLabel: string,
): readonly BotLibraryStorageOwner[] {
  const byOwner = new Map<
    string,
    { ownerId: string | null; ownerName: string; bytes: number; fileCount: number }
  >();
  for (const item of items) {
    const key = item.ownerId ?? "__code__";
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
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set<string>();
  let depth = 0;
  let current: string | null | undefined = folderId;
  while (current && !visited.has(current)) {
    visited.add(current);
    depth += 1;
    current = byId.get(current)?.parentId;
  }
  return depth;
}

function folderPathLabel(folders: readonly BotLibraryFolder[], folderId: string): string {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const parts: string[] = [];
  const visited = new Set<string>();
  let current: string | null | undefined = folderId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const folder = byId.get(current);
    if (!folder) break;
    parts.unshift(folder.name);
    current = folder.parentId;
  }
  return parts.join(" / ");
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
  if (mime.startsWith("image/") || /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/u.test(lower)) {
    return "image";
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
    /\.(?:md|mdx|txt|csv|tsv|pdf|doc|docx|rtf|xls|xlsx|ppt|pptx|epub)$/u.test(lower)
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

interface RichLibraryPreviewState {
  readonly item: BotLibraryItem;
  readonly kind: "pdf" | "audio" | "office";
  readonly officeKind?: OfficePreviewKind;
  readonly src: string;
  readonly isBlobUrl: boolean;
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
  if (kind === "code") {
    return <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  if (kind === "document") {
    return <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
  }
  return <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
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
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManagePermission = useAtomValue(
    serverEnvironment.openbotLibraryAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotLibraryAction);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const { open: openBotDm } = useBotDirectMessages();
  const [actionBusy, setActionBusy] = useState(false);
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

  const snapshot = AsyncResult.getOrElse(snapshotResult, () => null);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botById = new Map(bots.map((bot) => [bot.id, bot]));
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
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "deleteFolder", folderId },
    });
    setActionBusy(false);
    showFailureToast(gt`Could not delete folder`, result);
  };

  const handlePlaceFile = async (itemId: string, folderId: string | null) => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "placeFile", fileId: itemId, folderId },
    });
    setActionBusy(false);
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
      toastManager.add({
        type: "success",
        title: deleteFromDisk
          ? gt`Deleted ${{ name: item.name }}`
          : gt`Removed ${{ name: item.name }} from library`,
      });
      return;
    }
    showFailureToast(gt`Could not remove file`, result);
  };

  const handleDownloadFile = async (item: BotLibraryItem) => {
    setActionBusy(true);
    const fullUrl = await mintLibraryFileUrl(item, "attachment");
    if (fullUrl) {
      let downloaded = false;
      try {
        await downloadMedia(fullUrl, item.name);
        downloaded = true;
      } catch {
        downloaded = false;
      }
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

  const handleJumpToChat = async (item: BotLibraryItem) => {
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

  const handleToggleStar = async (itemId: string, nextStarred: boolean) => {
    setActionBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "toggleStar", fileId: itemId, starred: nextStarred },
    });
    setActionBusy(false);
    showFailureToast(gt`Could not update starred status`, result);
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
        items={overrides.items ?? mapped?.items ?? EMPTY_ITEMS}
        folders={overrides.folders ?? mapped?.folders ?? EMPTY_FOLDERS}
        {...(overrides.storageByOwner !== undefined
          ? { storageByOwner: overrides.storageByOwner }
          : activeStorage
            ? { storageByOwner: mapStorageBreakdown(activeStorage) }
            : {})}
        storageScannedAt={overrides.storageScannedAt ?? activeStorage?.scannedAt ?? null}
        storageTotalFiles={overrides.storageTotalFiles ?? activeStorage?.totalFiles ?? null}
        busy={overrides.busy ?? (actionBusy || AsyncResult.isInitial(snapshotResult))}
        canManage={overrides.canManage ?? canManagePermission}
        onCreateFolder={overrides.onCreateFolder ?? handleCreateFolder}
        onRenameFolder={overrides.onRenameFolder ?? handleRenameFolder}
        onMoveFolder={overrides.onMoveFolder ?? handleMoveFolder}
        onDeleteFolder={overrides.onDeleteFolder ?? handleDeleteFolder}
        onPlaceFile={overrides.onPlaceFile ?? handlePlaceFile}
        onDeleteFile={overrides.onDeleteFile ?? handleDeleteFile}
        onDownloadFile={overrides.onDownloadFile ?? handleDownloadFile}
        onJumpToChat={overrides.onJumpToChat ?? handleJumpToChat}
        canJumpToChat={
          overrides.canJumpToChat ?? ((item) => item.ownerId !== null && botById.has(item.ownerId))
        }
        onRefreshStorage={overrides.onRefreshStorage ?? handleRefreshStorage}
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
              Browse workspace and bot files, organize them into folders, star favorites, and track
              storage usage per owner.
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
  label = null,
  items = EMPTY_ITEMS,
  folders = EMPTY_FOLDERS,
  storageByOwner,
  storageScannedAt = null,
  storageTotalFiles = null,
  busy = false,
  canManage = true,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onPlaceFile,
  onDeleteFile,
  onDownloadFile,
  onJumpToChat,
  canJumpToChat,
  onRefreshStorage,
  onToggleStar,
  onSearch,
  onOpenFile,
}: BotLibraryPanelProps) {
  const gt = useGT();
  const codeLabel = gt`Code`;

  const [selection, setSelection] = useState<FolderSelection>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [fileTypeFilter, setFileTypeFilter] = useState<FileTypeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderOwnerId, setNewFolderOwnerId] = useState<string>(CODE_OWNER_SENTINEL);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState("");
  const [selectedFileIds, setSelectedFileIds] = useState<readonly string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);

  const itemIdSet = new Set(items.map((item) => item.id));
  const activeSelectedFileIds = selectedFileIds.filter((id) => itemIdSet.has(id));
  const selectedFileSet = new Set(activeSelectedFileIds);
  const selectedFiles = items.filter((item) => selectedFileSet.has(item.id));

  const toggleFileSelected = (fileId: string) => {
    setSelectedFileIds((current) =>
      current.includes(fileId) ? current.filter((id) => id !== fileId) : [...current, fileId],
    );
  };

  const clearSelectedFiles = () => {
    setSelectedFileIds([]);
  };

  const handleBatchMove = async (targetFolderId: string | null) => {
    if (!onPlaceFile || selectedFiles.length === 0 || batchBusy) return;
    setBatchBusy(true);
    await (async () => {
      for (const item of selectedFiles) {
        await onPlaceFile(item.id, targetFolderId);
      }
      clearSelectedFiles();
    })().finally(() => {
      setBatchBusy(false);
    });
  };

  const handleBatchDelete = async (deleteFromDisk: boolean) => {
    if (!onDeleteFile || selectedFiles.length === 0 || batchBusy) return;
    const count = selectedFiles.length;
    const message = deleteFromDisk
      ? gt`Permanently delete ${{ count }} selected files from disk? This cannot be undone.`
      : gt`Remove ${{ count }} selected files from the library? Files will remain on disk.`;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(message, { variant: "destructive" }),
    );
    if (!confirmed) return;
    setBatchBusy(true);
    await (async () => {
      for (const item of selectedFiles) {
        await onDeleteFile(item, deleteFromDisk);
      }
      clearSelectedFiles();
    })().finally(() => {
      setBatchBusy(false);
    });
  };

  const folderTree = buildFolderTree(folders);
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const selectedFolderId = typeof selection === "object" ? selection.folderId : null;
  const activeBranch =
    selectedFolderId !== null ? collectFolderBranch(folders, selectedFolderId) : null;

  const starredCount = items.filter((item) => item.starred).length;
  const needle = searchQuery.trim().toLowerCase();

  const scopeFilteredItems = items.filter((item) => {
    if (selection === "starred" && !item.starred) return false;
    if (activeBranch !== null && (!item.folderId || !activeBranch.has(item.folderId))) {
      return false;
    }
    if (needle.length === 0) return true;
    const ownerText = item.ownerName ?? item.ownerId ?? codeLabel;
    const folderText = item.folderId ? (folderById.get(item.folderId)?.name ?? "") : "";
    return `${item.name} ${item.path ?? ""} ${ownerText} ${folderText}`
      .toLowerCase()
      .includes(needle);
  });

  const visibleItems =
    fileTypeFilter === "all"
      ? scopeFilteredItems
      : scopeFilteredItems.filter((item) => classifyFileType(item) === fileTypeFilter);

  const ownerUsage =
    storageByOwner && storageByOwner.length > 0
      ? storageByOwner
      : deriveStorageByOwner(items, codeLabel);
  const totalBytes = ownerUsage.reduce((sum, entry) => sum + entry.bytes, 0);
  const totalFiles = storageTotalFiles ?? items.length;

  const availableOwners =
    ownerUsage.length > 0 ? ownerUsage : [{ ownerId: null, ownerName: codeLabel, bytes: 0 }];

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    void onSearch?.(value);
  };

  const handleCreateFolderSubmit = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed || !onCreateFolder) return;
    await onCreateFolder({
      name: trimmed,
      parentId: selectedFolderId,
      ownerId:
        selectedFolderId !== null
          ? (folderById.get(selectedFolderId)?.ownerId ?? null)
          : newFolderOwnerId === CODE_OWNER_SENTINEL
            ? null
            : newFolderOwnerId,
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
      setSelection("all");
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
    const sameOwnerFolders = folderTree.filter(
      ({ folder }) => (folder.ownerId ?? null) === (item.ownerId ?? null),
    );
    const canMoveFile = Boolean(
      canManage && onPlaceFile && (sameOwnerFolders.length > 0 || item.folderId),
    );
    const showJumpToChat = Boolean(
      onJumpToChat && (canJumpToChat ? canJumpToChat(item) : item.ownerId !== null),
    );
    const hasActions = Boolean(
      onDownloadFile || showJumpToChat || canMoveFile || (canManage && onDeleteFile),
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
          {onDownloadFile ? (
            <MenuItem onClick={() => void onDownloadFile(item)}>
              <DownloadIcon className="size-3.5" aria-hidden />
              <T>Download</T>
            </MenuItem>
          ) : null}
          {showJumpToChat && onJumpToChat ? (
            <MenuItem onClick={() => void onJumpToChat(item)}>
              <MessageSquareIcon className="size-3.5" aria-hidden />
              <T>Open source chat</T>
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
              {onDownloadFile || showJumpToChat || canMoveFile ? <MenuSeparator /> : null}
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

  const ownerDisplayName = (item: BotLibraryItem) =>
    item.ownerName?.trim() || (item.ownerId ? item.ownerId : codeLabel);

  return (
    <div className="space-y-4">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="grid gap-3 md:grid-cols-[220px_minmax(0,1fr)]">
        {/* Folder tree sidebar */}
        <aside className="flex flex-col justify-between gap-3 rounded-lg border p-2">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setSelection("all")}
              className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors ${
                selection === "all"
                  ? "bg-secondary text-secondary-foreground"
                  : "hover:bg-accent/50"
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">
                  <T>All files</T>
                </span>
              </span>
              <span className="text-2xs text-muted-foreground">{items.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setSelection("starred")}
              className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors ${
                selection === "starred"
                  ? "bg-secondary text-secondary-foreground"
                  : "hover:bg-accent/50"
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <StarIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">
                  <T>Starred</T>
                </span>
              </span>
              <span className="text-2xs text-muted-foreground">{starredCount}</span>
            </button>

            {folderTree.length > 0 ? (
              <div className="space-y-0.5 border-t pt-2">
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
                      className={`group flex items-center gap-0.5 rounded-md pr-1 transition-colors ${
                        isActive ? "bg-secondary text-secondary-foreground" : "hover:bg-accent/50"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelection({ folderId: folder.id })}
                        className={`flex min-w-0 flex-1 items-center justify-between gap-1.5 py-1.5 text-left text-xs ${padClass}`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <FolderIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span className="truncate">{folder.name}</span>
                        </span>
                        <span className="text-2xs text-muted-foreground">{count}</span>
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
                                            onClick={() => void onMoveFolder(folder.id, target.id)}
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
                  {selectedFolderId === null && availableOwners.length > 1 ? (
                    <Select
                      value={newFolderOwnerId}
                      onValueChange={(value) => {
                        if (typeof value === "string") setNewFolderOwnerId(value);
                      }}
                    >
                      <SelectTrigger size="xs" aria-label={gt`Folder owner`}>
                        <SelectValue>
                          {availableOwners.find(
                            (entry) => (entry.ownerId ?? CODE_OWNER_SENTINEL) === newFolderOwnerId,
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

        {/* File browser & storage usage */}
        <div className="min-w-0 space-y-3">
          {/* Search & view toggle bar */}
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
              </InputGroup>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="icon-xs"
                variant={viewMode === "list" ? "secondary" : "ghost"}
                aria-label={gt`List view`}
                aria-pressed={viewMode === "list"}
                onClick={() => setViewMode("list")}
              >
                <ListIcon className="size-3.5" aria-hidden />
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
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ["all", gt`All`],
                ["image", gt`Images`],
                ["document", gt`Documents`],
                ["code", gt`Code`],
                ["other", gt`Other`],
              ] as const
            ).map(([value, title]) => (
              <Button
                key={value}
                type="button"
                size="xs"
                variant={fileTypeFilter === value ? "secondary" : "ghost"}
                onClick={() => setFileTypeFilter(value)}
              >
                {title}
              </Button>
            ))}
            {canManage && visibleItems.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="ml-auto"
                disabled={busy || batchBusy}
                onClick={() => {
                  const allVisibleSelected = visibleItems.every((item) =>
                    selectedFileSet.has(item.id),
                  );
                  if (allVisibleSelected) {
                    clearSelectedFiles();
                  } else {
                    setSelectedFileIds(visibleItems.map((item) => item.id));
                  }
                }}
              >
                {visibleItems.every((item) => selectedFileSet.has(item.id)) ? (
                  <T>Deselect all</T>
                ) : (
                  <T>Select all</T>
                )}
              </Button>
            ) : null}
          </div>

          {canManage && selectedFiles.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
              <span className="font-medium text-foreground tabular-nums">
                <T>
                  <Var>{selectedFiles.length}</Var> selected
                </T>
              </span>
              {onPlaceFile ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busy || batchBusy}
                      >
                        <FolderInputIcon className="size-3.5" aria-hidden />
                        <T>Move selected</T>
                      </Button>
                    }
                  />
                  <MenuPopup align="start">
                    <MenuItem onClick={() => void handleBatchMove(null)}>
                      <T>Remove from folder</T>
                    </MenuItem>
                    {folderTree.length > 0 ? <MenuSeparator /> : null}
                    {folderTree.map(({ folder }) => (
                      <MenuItem key={folder.id} onClick={() => void handleBatchMove(folder.id)}>
                        <FolderIcon className="size-3.5" aria-hidden />
                        <span>{folderPathLabel(folders, folder.id)}</span>
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              ) : null}
              {onDeleteFile ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy || batchBusy}
                    onClick={() => void handleBatchDelete(false)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    <T>Remove from library</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive-outline"
                    disabled={busy || batchBusy}
                    onClick={() => void handleBatchDelete(true)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    <T>Delete from disk</T>
                  </Button>
                </>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="ml-auto"
                disabled={batchBusy}
                onClick={clearSelectedFiles}
              >
                <T>Clear selection</T>
              </Button>
            </div>
          ) : null}

          {/* File list / grid */}
          {(() => {
            const visibleChildFolders =
              viewMode === "grid" &&
              selection !== "starred" &&
              !searchQuery.trim() &&
              fileTypeFilter === "all"
                ? folders.filter((folder) => (folder.parentId ?? null) === selectedFolderId)
                : [];
            if (busy && items.length === 0) {
              return (
                <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                  <T>Loading files…</T>
                </div>
              );
            }
            if (visibleItems.length === 0 && visibleChildFolders.length === 0) {
              return (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {searchQuery.trim() || fileTypeFilter !== "all" ? (
                    <T>No files match your filters.</T>
                  ) : selection === "starred" ? (
                    <T>No starred files yet.</T>
                  ) : (
                    <T>No files in this folder yet.</T>
                  )}
                </div>
              );
            }
            if (viewMode === "grid") {
              return (
                <div className="grid max-h-[26rem] gap-3 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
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
                        onClick={() => setSelection({ folderId: folder.id })}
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
                    return (
                      <div
                        key={item.id}
                        className="flex flex-col justify-between gap-2 rounded-lg border p-2.5 transition-colors hover:bg-accent/25"
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          {canManage ? (
                            <Checkbox
                              checked={selectedFileSet.has(item.id)}
                              disabled={busy || batchBusy}
                              aria-label={gt`Select ${{ name: item.name }}`}
                              onCheckedChange={() => toggleFileSelected(item.id)}
                            />
                          ) : null}
                          <button
                            type="button"
                            disabled={!onOpenFile}
                            onClick={() => void onOpenFile?.(item)}
                            className="flex min-w-0 flex-1 items-start gap-2 text-left disabled:cursor-default"
                          >
                            <FileTypeIcon item={item} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-medium">{item.name}</div>
                              {item.path ? (
                                <div className="truncate text-2xs text-muted-foreground">
                                  {item.path}
                                </div>
                              ) : null}
                            </div>
                          </button>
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
                          <span>{formatBytes(item.sizeBytes)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            }
            return (
              <div className="max-h-[26rem] divide-y overflow-y-auto rounded-lg border">
                {visibleItems.map((item) => {
                  const owner = ownerDisplayName(item);
                  const folder = item.folderId ? folderById.get(item.folderId) : undefined;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center gap-1 pr-2 transition-colors hover:bg-accent/25"
                    >
                      {canManage ? (
                        <div className="pl-2.5">
                          <Checkbox
                            checked={selectedFileSet.has(item.id)}
                            disabled={busy || batchBusy}
                            aria-label={gt`Select ${{ name: item.name }}`}
                            onCheckedChange={() => toggleFileSelected(item.id)}
                          />
                        </div>
                      ) : null}
                      <button
                        type="button"
                        disabled={!onOpenFile}
                        onClick={() => void onOpenFile?.(item)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 p-2.5 text-left disabled:cursor-default"
                      >
                        <FileTypeIcon item={item} />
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
                            <p className="truncate text-2xs text-muted-foreground">{item.path}</p>
                          ) : null}
                        </div>
                        <div className="shrink-0 text-right text-2xs text-muted-foreground">
                          <div className="font-medium text-foreground">
                            {formatBytes(item.sizeBytes)}
                          </div>
                          {item.updatedAt ? <div>{item.updatedAt.slice(0, 10)}</div> : null}
                        </div>
                      </button>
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
                      {renderFileActionsMenu(item)}
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {/* Storage usage summary bar per owner */}
          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-medium">
                <HardDriveIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <T>Storage usage by owner</T>
              </div>
              <div className="flex items-center gap-2 text-muted-foreground">
                <span>
                  <T>
                    <Var>{formatBytes(totalBytes)}</Var> · <Var>{totalFiles}</Var> files
                  </T>
                </span>
                {storageScannedAt ? (
                  <span className="text-2xs">({storageScannedAt.slice(0, 10)})</span>
                ) : null}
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
              </div>
            </div>

            {ownerUsage.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No stored files yet.</T>
              </p>
            ) : (
              <>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                  {ownerUsage.map((entry, index) => {
                    const percent = totalBytes > 0 ? (entry.bytes / totalBytes) * 100 : 0;
                    if (percent <= 0) return null;
                    const tone = STORAGE_BAR_TONES[index % STORAGE_BAR_TONES.length];
                    return (
                      <div
                        key={entry.ownerId ?? "__code__"}
                        className={`h-full ${tone}`}
                        style={{ width: `${Math.max(percent, 2)}%` }}
                        aria-label={`${entry.ownerName}: ${formatBytes(entry.bytes)}`}
                      />
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                  {ownerUsage.map((entry, index) => {
                    const percent =
                      totalBytes > 0 ? Math.round((entry.bytes / totalBytes) * 100) : 0;
                    const tone = STORAGE_BAR_TONES[index % STORAGE_BAR_TONES.length];
                    return (
                      <div
                        key={entry.ownerId ?? "__code__"}
                        className="flex items-center gap-1.5 text-muted-foreground"
                      >
                        <span className={`inline-block size-2 rounded-full ${tone}`} aria-hidden />
                        <span className="font-medium text-foreground">{entry.ownerName}</span>
                        <span>
                          {formatBytes(entry.bytes)} ({percent}%)
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
