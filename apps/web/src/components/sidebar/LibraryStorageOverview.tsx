import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotStorageCategory,
  OpenBotStorageOverview,
} from "@t3tools/contracts/openbotLibrary";
import { Plural, T, Var, part, plural, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  FileIcon,
  FolderOpenIcon,
  HardDriveIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { useRemoteOpenResolution } from "../../remoteOpen";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";

export interface LibraryStorageOverviewItem {
  readonly id: string;
  readonly name: string;
  readonly path?: string | null;
  readonly absolutePath?: string | null;
  readonly ownerId: string | null;
  readonly ownerName?: string | null;
  readonly sizeBytes: number;
  readonly updatedAt?: string | null;
}

export interface LibraryStorageOverviewOwner {
  readonly ownerId: string | null;
  readonly ownerName: string;
  readonly bytes: number;
  readonly fileCount?: number;
}

export interface LibraryStorageOverviewProps {
  readonly environmentId?: EnvironmentId;
  readonly hostName?: string | null;
  readonly items: readonly LibraryStorageOverviewItem[];
  readonly storageByOwner?: readonly LibraryStorageOverviewOwner[];
  readonly storageScannedAt?: string | null;
  readonly snapshotRevision?: number;
  readonly canManage?: boolean;
  readonly machine?: ReactNode;
  readonly onSelectOwner?: (ownerId: string | null) => void;
  readonly onOpenFile?: (itemId: string) => void;
  readonly onCleared?: () => void;
  readonly onRescanFallback?: () => void | Promise<void>;
}

const SEGMENT_TONES = [
  "bg-primary",
  "bg-info",
  "bg-success",
  "bg-warning",
  "bg-muted-foreground",
] as const;

const LARGEST_FILES_LIMIT = 5;

function sharePercent(bytes: number, total: number): number {
  if (total <= 0 || bytes <= 0) return 0;
  const percent = (bytes / total) * 100;
  return percent < 1 ? Math.max(0.1, Math.round(percent * 10) / 10) : Math.round(percent);
}

function formatSharePercent(percent: number): string {
  if (percent > 0 && percent < 1) return "<1%";
  return `${Math.round(percent)}%`;
}

function ownerIdForCategory(categoryId: string): string | null | undefined {
  if (categoryId === "attachments") return "attachments";
  if (categoryId === "shared") return "shared";
  if (categoryId === "agent:code") return null;
  if (categoryId.startsWith("agent:")) return categoryId.slice("agent:".length);
  return undefined;
}

function copyTextFallback(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return Promise.resolve(false);
  }
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
}

function StorageUsageBar({
  categories,
  totalBytes,
  label,
}: {
  readonly categories: readonly OpenBotStorageCategory[];
  readonly totalBytes: number;
  readonly label: string;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const nonEmpty = categories.filter((entry) => entry.bytes > 0);
  if (nonEmpty.length === 0) return null;

  const summary = `${label}: ${nonEmpty.map((entry) => `${entry.label} ${formatBytes(entry.bytes)}`).join(", ")}`;

  return (
    <div className="space-y-2.5">
      <div
        className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={summary}
      >
        {nonEmpty.map((entry, index) => {
          const tone = SEGMENT_TONES[index % SEGMENT_TONES.length];
          const dimmed = activeId !== null && activeId !== entry.id;
          return (
            <span
              key={entry.id}
              className={cn(
                "h-full min-w-[3px] transition-opacity",
                tone,
                dimmed ? "opacity-35" : "opacity-100",
              )}
              style={{ flexGrow: entry.bytes }}
              onPointerEnter={() => setActiveId(entry.id)}
              onPointerLeave={() => setActiveId(null)}
            />
          );
        })}
      </div>
      <ul className="grid gap-1.5 text-xs sm:grid-cols-2" aria-label={label}>
        {nonEmpty.map((entry, index) => {
          const tone = SEGMENT_TONES[index % SEGMENT_TONES.length];
          const percent = sharePercent(entry.bytes, totalBytes);
          const highlighted = activeId === entry.id;
          const dimmed = activeId !== null && !highlighted;
          return (
            <li
              key={entry.id}
              className={cn(
                "flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors",
                highlighted ? "bg-accent/60" : "",
                dimmed ? "opacity-55" : "opacity-100",
              )}
              onPointerEnter={() => setActiveId(entry.id)}
              onPointerLeave={() => setActiveId(null)}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={cn("inline-block size-2 shrink-0 rounded-full", tone)}
                  aria-hidden
                />
                <span className="truncate font-medium text-foreground">{entry.label}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums">
                <span className="text-foreground">{formatBytes(entry.bytes)}</span>
                <span className="text-2xs">{formatSharePercent(percent)}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function LibraryStorageOverview({
  environmentId,
  hostName = null,
  items,
  storageByOwner,
  storageScannedAt = null,
  snapshotRevision = 0,
  canManage = false,
  machine,
  onSelectOwner,
  onOpenFile,
  onCleared,
  onRescanFallback,
}: LibraryStorageOverviewProps) {
  const gt = useGT();
  const messages = useMessages();
  const runLibraryAction = useAtomCommand(serverEnvironment.openbotLibraryAction, {
    reportFailure: false,
  });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const remoteOpen = useRemoteOpenResolution(environmentId ?? null);
  const canOperateHost = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  const configAtom = serverEnvironment.configValueAtom(environmentId ?? null);
  const canRevealLocalPath = useAtomValue(
    configAtom,
    (config) =>
      remoteOpen.isResolved &&
      remoteOpen.state.mode === "local-exec" &&
      canOperateHost &&
      config?.availableEditors.includes("file-manager") === true,
  );

  const [overview, setOverview] = useState<OpenBotStorageOverview | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [manualScanning, setManualScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clearingCategoryId, setClearingCategoryId] = useState<string | null>(null);
  const [openingCategoryId, setOpeningCategoryId] = useState<string | null>(null);

  const requestKey = environmentId !== undefined ? `${environmentId}:${snapshotRevision}` : null;
  const isScanning =
    manualScanning || (requestKey !== null && loadedKey !== requestKey && scanError === null);
  const scanState: "scanning" | "ready" | "error" = isScanning
    ? "scanning"
    : scanError !== null
      ? "error"
      : "ready";

  const fetchOverview = async (refresh: boolean) => {
    if (!environmentId) {
      if (onRescanFallback) {
        setManualScanning(true);
        await onRescanFallback();
        setNowMs(Date.now());
        setManualScanning(false);
      }
      return;
    }
    setManualScanning(true);
    setScanError(null);
    const result = await runLibraryAction({
      environmentId,
      input: { _tag: "storageOverview", refresh },
    });
    setNowMs(Date.now());
    setManualScanning(false);
    if (result._tag === "Success" && result.value._tag === "storageOverview") {
      setOverview(result.value.overview);
      setLoadedKey(requestKey);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setScanError(thrownErrorMessage(cause, messages) ?? gt`Could not measure storage usage.`);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch storage overview from server when environment or library snapshot revision changes.
  useEffect(() => {
    if (!environmentId || requestKey === null) return;
    let active = true;
    void runLibraryAction({
      environmentId,
      input: { _tag: "storageOverview", refresh: false },
    }).then((result) => {
      if (!active) return;
      setNowMs(Date.now());
      if (result._tag === "Success" && result.value._tag === "storageOverview") {
        setOverview(result.value.overview);
        setScanError(null);
        setLoadedKey(requestKey);
        return;
      }
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        setScanError(thrownErrorMessage(cause, messages) ?? gt`Could not measure storage usage.`);
      }
    });
    return () => {
      active = false;
    };
  }, [environmentId, gt, messages, requestKey, runLibraryAction]);

  const fallbackCategories: readonly OpenBotStorageCategory[] = (storageByOwner ?? []).map(
    (owner) => ({
      id: owner.ownerId === null ? "agent:code" : `agent:${owner.ownerId}`,
      label: owner.ownerName,
      bytes: owner.bytes,
      fileCount: owner.fileCount ?? 0,
      clearable: false,
      path: null,
    }),
  );

  const categories = overview ? overview.categories : fallbackCategories;
  const sortedCategories = [...categories].sort((left, right) => right.bytes - left.bytes);
  const totalBytes = overview
    ? overview.totalBytes
    : sortedCategories.reduce((sum, entry) => sum + entry.bytes, 0);
  const totalFiles = overview ? overview.totalFiles : items.length;
  const scannedAt = overview?.scannedAt ?? storageScannedAt;
  const disk = overview?.disk ?? null;
  const largestCategoryBytes = sortedCategories[0]?.bytes ?? 0;

  const clearableCategories = sortedCategories.filter(
    (entry) => entry.clearable && entry.bytes > 0,
  );
  const clearableBytes = clearableCategories.reduce((sum, entry) => sum + entry.bytes, 0);

  const largestFiles = [...items]
    .sort((left, right) => right.sizeBytes - left.sizeBytes)
    .slice(0, LARGEST_FILES_LIMIT);

  const formatScannedRelative = (iso: string): string => {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return iso.slice(0, 10);
    const minutes = Math.round((nowMs - parsed) / 60_000);
    if (minutes < 1) return gt`Measured just now`;
    if (minutes < 60) {
      return gt`Measured ${plural(
        { minutes },
        {
          one: part`${{ minutes }} minute ago`,
          other: part`${{ minutes }} minutes ago`,
        },
      )}`;
    }
    const hours = Math.round(minutes / 60);
    if (hours < 24) {
      return gt`Measured ${plural(
        { hours },
        {
          one: part`${{ hours }} hour ago`,
          other: part`${{ hours }} hours ago`,
        },
      )}`;
    }
    return gt`Measured ${{ date: iso.slice(0, 10) }}`;
  };

  const handleOpenLocation = async (category: OpenBotStorageCategory) => {
    if (!environmentId) return;
    setOpeningCategoryId(category.id);
    const result = await runLibraryAction({
      environmentId,
      input: { _tag: "storageOpenLocation", categoryId: category.id },
    });
    setOpeningCategoryId(null);
    if (result._tag !== "Success" || result.value._tag !== "storageLocation") {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not open storage location`,
          description: thrownErrorMessage(cause, messages) ?? gt`Please try again.`,
        });
      }
      return;
    }
    const resolvedPath = result.value.path;
    if (canRevealLocalPath) {
      const openResult = await openInEditor({
        environmentId,
        input: { cwd: resolvedPath, editor: "file-manager", position: {}, reveal: true },
      });
      if (openResult._tag === "Success") return;
    }
    const copied = await copyTextFallback(resolvedPath);
    toastManager.add({
      type: "info",
      title: copied ? gt`Storage path copied` : gt`Storage location`,
      description: resolvedPath,
    });
  };

  const handleClearCategory = async (category: OpenBotStorageCategory) => {
    if (!environmentId || !canManage) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Clear "${{ label: category.label }}"? This will permanently remove ${{ size: formatBytes(category.bytes) }} of cached files from disk.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setClearingCategoryId(category.id);
    const result = await runLibraryAction({
      environmentId,
      input: { _tag: "storageClear", categoryId: category.id },
    });
    setClearingCategoryId(null);
    if (result._tag === "Success" && result.value._tag === "storageCleared") {
      toastManager.add({
        type: "success",
        title: gt`Cleared ${{ label: category.label }}`,
        description: gt`Freed ${{ size: formatBytes(result.value.freedBytes) }} (${plural(
          { count: result.value.removedFiles },
          {
            one: part`${{ count: result.value.removedFiles }} file`,
            other: part`${{ count: result.value.removedFiles }} files`,
          },
        )})`,
      });
      onCleared?.();
      await fetchOverview(true);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not clear ${{ label: category.label }}`,
        description: thrownErrorMessage(cause, messages) ?? gt`Please try again.`,
      });
    }
  };

  const captionParts: string[] = [];
  if (scanState === "scanning") {
    captionParts.push(gt`Measuring storage…`);
  } else if (scannedAt) {
    captionParts.push(formatScannedRelative(scannedAt));
  }
  captionParts.push(
    gt`${plural(
      { count: totalFiles },
      {
        one: part`${{ count: totalFiles }} file`,
        other: part`${{ count: totalFiles }} files`,
      },
    )}`,
  );
  if (disk !== null) {
    captionParts.push(
      gt`${{ free: formatBytes(disk.availableBytes) }} free of ${{ total: formatBytes(disk.totalBytes) }}`,
    );
  }

  return (
    <div className="space-y-4" aria-busy={scanState === "scanning" ? true : undefined}>
      {machine}

      {/* Storage summary card */}
      <section className="space-y-3 rounded-lg border p-3.5" aria-label={gt`Storage summary`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="text-xs font-semibold text-foreground">
              {hostName ? (
                <T>
                  Storage on <Var>{hostName}</Var>
                </T>
              ) : (
                <T>Storage overview</T>
              )}
            </h3>
            {scanState === "scanning" && totalBytes === 0 && overview === null ? (
              <Skeleton className="mt-1 h-7 w-28" />
            ) : (
              <p className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                {formatBytes(totalBytes)}
              </p>
            )}
            <p className="text-2xs text-muted-foreground">{captionParts.join(" · ")}</p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={scanState === "scanning"}
            onClick={() => void fetchOverview(true)}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            {scanState === "scanning" ? <T>Measuring…</T> : <T>Measure again</T>}
          </Button>
        </div>

        {scanState === "error" && scanError ? (
          <div
            className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-xs text-destructive"
            role="alert"
          >
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="space-y-0.5">
              <p className="font-medium">
                <T>Could not measure storage</T>
              </p>
              <p className="text-2xs">{scanError}</p>
            </div>
          </div>
        ) : null}

        {sortedCategories.some((entry) => entry.bytes > 0) ? (
          <StorageUsageBar
            categories={sortedCategories}
            totalBytes={totalBytes}
            label={gt`Storage by category`}
          />
        ) : scanState === "ready" ? (
          <div className="flex items-center gap-2.5 rounded-md border border-dashed p-3 text-xs text-muted-foreground">
            <HardDriveIcon className="size-4 shrink-0" aria-hidden />
            <div>
              <p className="font-medium text-foreground">
                <T>No stored files yet</T>
              </p>
              <p className="text-2xs">
                <T>Workspace files, attachments, and generated media will appear here.</T>
              </p>
            </div>
          </div>
        ) : null}
      </section>

      {/* Owners & categories breakdown */}
      {sortedCategories.length > 0 ? (
        <section
          className="space-y-2 rounded-lg border p-3.5"
          aria-label={gt`Owners and locations`}
        >
          <h3 className="text-xs font-semibold text-foreground">
            <T>Breakdown by owner</T>
          </h3>
          <ul className="divide-y">
            {sortedCategories.map((category) => {
              const targetOwner = ownerIdForCategory(category.id);
              const relativeWidth =
                largestCategoryBytes > 0 ? (category.bytes / largestCategoryBytes) * 100 : 0;
              const pct = sharePercent(category.bytes, totalBytes);
              const canFilterOwner = Boolean(onSelectOwner && targetOwner !== undefined);
              return (
                <li key={category.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                  <button
                    type="button"
                    disabled={!canFilterOwner}
                    onClick={() => {
                      if (canFilterOwner && targetOwner !== undefined) {
                        onSelectOwner?.(targetOwner);
                      }
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-md py-0.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-accent/40 disabled:cursor-default"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {category.label}
                      </div>
                      <div className="text-2xs text-muted-foreground tabular-nums">
                        <T>
                          <Plural
                            n={category.fileCount}
                            one={
                              <>
                                <Var>{category.fileCount}</Var> file
                              </>
                            }
                          >
                            <Var>{category.fileCount}</Var> files
                          </Plural>
                        </T>
                      </div>
                    </div>
                    <div className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block">
                      <div
                        className="h-full rounded-full bg-primary/70"
                        style={{ width: `${Math.max(relativeWidth, category.bytes > 0 ? 3 : 0)}%` }}
                      />
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <div className="text-xs font-medium text-foreground">
                        {formatBytes(category.bytes)}
                      </div>
                      <div className="text-2xs text-muted-foreground">
                        {formatSharePercent(pct)}
                      </div>
                    </div>
                    {canFilterOwner ? (
                      <ChevronRightIcon
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    ) : null}
                  </button>
                  {environmentId !== undefined && category.path ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={openingCategoryId === category.id}
                      aria-label={gt`Open location for ${{ label: category.label }}`}
                      onClick={() => void handleOpenLocation(category)}
                    >
                      <FolderOpenIcon className="size-3.5" aria-hidden />
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {/* Largest files */}
      {largestFiles.length > 0 ? (
        <section className="space-y-2 rounded-lg border p-3.5" aria-label={gt`Largest files`}>
          <h3 className="text-xs font-semibold text-foreground">
            <T>Largest files</T>
          </h3>
          <ul className="divide-y">
            {largestFiles.map((item) => (
              <li key={item.id} className="py-1.5 first:pt-0 last:pb-0">
                <button
                  type="button"
                  disabled={!onOpenFile}
                  onClick={() => onOpenFile?.(item.id)}
                  className="flex w-full items-center gap-2.5 rounded-md py-0.5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-accent/40 disabled:cursor-default"
                >
                  <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-foreground">{item.name}</div>
                    <div className="truncate text-2xs text-muted-foreground">
                      {[item.ownerName ?? item.ownerId, item.path].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <span className="shrink-0 text-xs font-medium text-foreground tabular-nums">
                    {formatBytes(item.sizeBytes)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Cleanup section */}
      {canManage && clearableCategories.length > 0 ? (
        <section className="space-y-2.5 rounded-lg border p-3.5" aria-label={gt`Cleanup`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-foreground">
              <T>Cleanup</T>
            </h3>
            <span className="text-2xs text-muted-foreground tabular-nums">
              <T>
                <Var>{formatBytes(clearableBytes)}</Var> can be cleared
              </T>
            </span>
          </div>
          <ul className="divide-y">
            {clearableCategories.map((category) => (
              <li
                key={category.id}
                className="flex flex-wrap items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-foreground">{category.label}</div>
                  <div className="text-2xs text-muted-foreground">
                    <T>Cached attachments and generated media. Removing frees disk space.</T>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="text-xs font-medium text-foreground tabular-nums">
                    {formatBytes(category.bytes)}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={scanState === "scanning" || clearingCategoryId !== null}
                    aria-label={gt`Clear ${{ category: category.label }}`}
                    onClick={() => void handleClearCategory(category)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                    {clearingCategoryId === category.id ? <T>Clearing…</T> : <T>Clear</T>}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
