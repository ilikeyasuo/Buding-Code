import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_LIBRARY_LIMITS,
  type OpenBotLibraryAction,
  type OpenBotLibraryEntry,
  type OpenBotLibraryFilePreview,
  type OpenBotLibraryFolder,
  type OpenBotLibraryStorageBreakdown,
} from "@t3tools/contracts/openbotLibrary";
import type { OpenBotSpreadsheetFile } from "@t3tools/contracts/openbotSpreadsheet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Image, Pressable, ScrollView, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { BotSpreadsheetEditor } from "./BotSpreadsheet";
import { reportOpenBotFailure } from "./openbotHelpers";

type FolderSelection = "all" | "starred" | { readonly folderId: string };
type FileTypeFilter = "all" | "image" | "document" | "code" | "other";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function classifyFileType(entry: OpenBotLibraryEntry): Exclude<FileTypeFilter, "all"> {
  const mime = entry.mimeType.toLowerCase();
  const lower = entry.name.toLowerCase();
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

function buildFolderTree(
  folders: readonly OpenBotLibraryFolder[],
  parentId: string | null = null,
  depth = 0,
  visited = new Set<string>(),
): ReadonlyArray<{ readonly folder: OpenBotLibraryFolder; readonly depth: number }> {
  if (depth >= OPENBOT_LIBRARY_LIMITS.levels) return [];
  const rows: Array<{ readonly folder: OpenBotLibraryFolder; readonly depth: number }> = [];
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
  folders: readonly OpenBotLibraryFolder[],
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

function folderDepthOf(folders: readonly OpenBotLibraryFolder[], folderId: string): number {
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

function folderSubtreeHeight(folders: readonly OpenBotLibraryFolder[], folderId: string): number {
  let maxChild = 0;
  for (const folder of folders) {
    if ((folder.parentId ?? null) === folderId) {
      maxChild = Math.max(maxChild, folderSubtreeHeight(folders, folder.id));
    }
  }
  return 1 + maxChild;
}

function folderPathLabel(folders: readonly OpenBotLibraryFolder[], folderId: string): string {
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

export function BotLibrary({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Library"))}>
      <View className="gap-3 px-4 py-3">
        <LibraryContent environmentId={environmentId} />
      </View>
    </SettingsSection>
  );
}

function LibraryContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotLibraryAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotLibraryAction, {
    reportFailure: false,
  });

  const [selection, setSelection] = useState<FolderSelection>("all");
  const [fileType, setFileType] = useState<FileTypeFilter>("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderName, setRenameFolderName] = useState("");
  const [preview, setPreview] = useState<OpenBotLibraryFilePreview | null>(null);
  const [spreadsheetOpen, setSpreadsheetOpen] = useState(false);
  const [spreadsheetFile, setSpreadsheetFile] = useState<OpenBotSpreadsheetFile | null>(null);
  const [refreshedStorage, setRefreshedStorage] = useState<OpenBotLibraryStorageBreakdown | null>(
    null,
  );
  const [showStorage, setShowStorage] = useState(false);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text className="text-xs text-foreground-muted">{m(msg("Could not load library."))}</Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;
  const folders = snapshot.folders;
  const folderTree = buildFolderTree(folders);
  const storage = refreshedStorage ?? snapshot.storage;
  const ownerLabelById = new Map(storage.owners.map((owner) => [owner.ownerId, owner.label]));

  const dispatch = async (title: string, input: OpenBotLibraryAction) => {
    setBusy(true);
    const result = await runAction({ environmentId, input });
    setBusy(false);
    if (result._tag !== "Success") {
      reportOpenBotFailure(title, result);
      return null;
    }
    return result.value;
  };

  const activeFolderId = typeof selection === "object" ? selection.folderId : null;
  const activeBranch =
    activeFolderId !== null ? collectFolderBranch(folders, activeFolderId) : null;
  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = snapshot.entries.filter((entry) => {
    if (selection === "starred" && !entry.starred) return false;
    if (activeBranch !== null && (!entry.folderId || !activeBranch.has(entry.folderId))) {
      return false;
    }
    if (fileType !== "all" && classifyFileType(entry) !== fileType) return false;
    if (normalizedQuery.length > 0) {
      const ownerLabel = ownerLabelById.get(entry.ownerId) ?? entry.ownerId;
      const haystack = `${entry.name} ${entry.relativePath} ${ownerLabel}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  const handleCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const parent =
      activeFolderId !== null ? folders.find((f) => f.id === activeFolderId) : undefined;
    const canNest =
      activeFolderId !== null &&
      folderDepthOf(folders, activeFolderId) < OPENBOT_LIBRARY_LIMITS.levels;
    const ownerId = (canNest ? parent?.ownerId : undefined) ?? "code";
    const result = await dispatch(m(msg("Could not create folder")), {
      _tag: "createFolder",
      ownerId,
      name: trimmed,
      ...(canNest && activeFolderId ? { parentId: activeFolderId } : {}),
    });
    if (result) {
      setNewFolderName("");
      setCreatingFolder(false);
    }
  };

  const handlePreview = async (entry: OpenBotLibraryEntry) => {
    const result = await dispatch(m(msg("Could not open preview")), {
      _tag: "preview",
      fileId: entry.id,
      maxBytes: OPENBOT_LIBRARY_LIMITS.defaultPreviewBytes,
    });
    if (result?._tag === "preview") {
      setPreview(result.preview);
    }
  };

  const handleRemoveEntry = (entry: OpenBotLibraryEntry, deleteFromDisk: boolean) => {
    Dialog.confirm({
      title: deleteFromDisk
        ? m(msg("Delete file from disk?"))
        : m(msg("Remove file from library?")),
      message: deleteFromDisk
        ? `${entry.name}: ${m(msg("This permanently deletes the file from disk."))}`
        : `${entry.name}: ${m(msg("Removes this file from the library index."))}`,
      confirmText: deleteFromDisk ? m(msg("Delete")) : m(msg("Remove")),
      destructive: true,
      onConfirm: () => {
        void dispatch(m(msg("Could not remove file")), {
          _tag: "removeEntry",
          fileId: entry.id,
          deleteFromDisk,
        }).then((res) => {
          if (res && preview?.fileId === entry.id) setPreview(null);
        });
      },
    });
  };

  const handleDeleteFolder = (folder: OpenBotLibraryFolder) => {
    Dialog.confirm({
      title: m(msg("Delete folder?")),
      message: `${folder.name}: ${m(msg("Files inside will remain in the library."))}`,
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void dispatch(m(msg("Could not delete folder")), {
          _tag: "deleteFolder",
          folderId: folder.id,
        }).then((res) => {
          if (res && activeFolderId === folder.id) setSelection("all");
        });
      },
    });
  };

  const folderActions = (folder: OpenBotLibraryFolder) => {
    const actions: Array<{
      readonly title: string;
      readonly run: () => void;
      readonly destructive?: boolean;
    }> = [];
    actions.push({
      title: m(msg("Rename folder")),
      run: () => {
        setRenamingFolderId(folder.id);
        setRenameFolderName(folder.name);
      },
    });
    const branch = collectFolderBranch(folders, folder.id);
    const height = folderSubtreeHeight(folders, folder.id);
    if (folder.parentId) {
      actions.push({
        title: m(msg("Move to top level")),
        run: () => {
          void dispatch(m(msg("Could not move folder")), {
            _tag: "moveFolder",
            folderId: folder.id,
            parentId: null,
          });
        },
      });
    }
    for (const candidate of folders) {
      if (branch.has(candidate.id) || candidate.id === folder.parentId) continue;
      if (folderDepthOf(folders, candidate.id) + height > OPENBOT_LIBRARY_LIMITS.levels) continue;
      actions.push({
        title: `${m(msg("Move into"))} ${folderPathLabel(folders, candidate.id)}`,
        run: () => {
          void dispatch(m(msg("Could not move folder")), {
            _tag: "moveFolder",
            folderId: folder.id,
            parentId: candidate.id,
          });
        },
      });
    }
    actions.push({
      title: m(msg("Delete folder")),
      destructive: true,
      run: () => handleDeleteFolder(folder),
    });
    return actions;
  };

  const entryActions = (entry: OpenBotLibraryEntry) => {
    const actions: Array<{
      readonly title: string;
      readonly run: () => void;
      readonly destructive?: boolean;
    }> = [
      {
        title: m(msg("Preview")),
        run: () => {
          void handlePreview(entry);
        },
      },
    ];
    if (entry.name.toLowerCase().endsWith(".xlsx")) {
      actions.push({
        title: m(msg("Edit spreadsheet cells")),
        run: () => {
          setSpreadsheetFile(
            entry.ownerId === "shared"
              ? { kind: "shared", path: entry.relativePath }
              : { kind: "workspace", agentId: entry.ownerId, path: entry.relativePath },
          );
          setSpreadsheetOpen(true);
        },
      });
    }
    if (canManage) {
      actions.push({
        title: entry.starred ? m(msg("Unstar")) : m(msg("Star")),
        run: () => {
          void dispatch(m(msg("Could not update star")), {
            _tag: "toggleStar",
            fileId: entry.id,
            starred: !entry.starred,
          });
        },
      });
      if (entry.folderId !== null) {
        actions.push({
          title: m(msg("Move to root")),
          run: () => {
            void dispatch(m(msg("Could not move file")), {
              _tag: "placeFile",
              fileId: entry.id,
              folderId: null,
            });
          },
        });
      }
      for (const folder of folders) {
        if (folder.id === entry.folderId) continue;
        actions.push({
          title: `${m(msg("Move to"))} ${folderPathLabel(folders, folder.id)}`,
          run: () => {
            void dispatch(m(msg("Could not move file")), {
              _tag: "placeFile",
              fileId: entry.id,
              folderId: folder.id,
            });
          },
        });
      }
      actions.push({
        title: m(msg("Remove from library")),
        destructive: true,
        run: () => handleRemoveEntry(entry, false),
      });
      actions.push({
        title: m(msg("Delete from disk")),
        destructive: true,
        run: () => handleRemoveEntry(entry, true),
      });
    }
    return actions;
  };

  const fileTypeOptions: ReadonlyArray<{ readonly value: FileTypeFilter; readonly label: string }> =
    [
      { value: "all", label: m(msg("All")) },
      { value: "image", label: m(msg("Images")) },
      { value: "document", label: m(msg("Documents")) },
      { value: "code", label: m(msg("Code")) },
      { value: "other", label: m(msg("Other")) },
    ];

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 p-2.5">
        <View className="min-w-0 flex-1">
          <Text className="text-xs font-medium text-foreground">
            {`${storage.totalFiles} ${m(msg("files"))} · ${formatBytes(storage.totalBytes)}`}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {`${folders.length} ${m(msg("folders"))} · ${snapshot.starredIds.length} ${m(msg("starred"))}`}
          </Text>
        </View>
        <View className="flex-row flex-wrap gap-1.5">
          <Button
            size="compact"
            tone={spreadsheetOpen ? "primary" : "secondary"}
            label={m(msg("Spreadsheet"))}
            onPress={() => {
              setSpreadsheetFile(null);
              setSpreadsheetOpen((prev) => !prev);
            }}
          />
          <Button
            size="compact"
            tone="secondary"
            label={showStorage ? m(msg("Hide storage")) : m(msg("Storage"))}
            onPress={() => setShowStorage((prev) => !prev)}
          />
          {canManage ? (
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("New folder"))}
              onPress={() => setCreatingFolder((prev) => !prev)}
            />
          ) : null}
        </View>
      </View>

      {spreadsheetOpen ? (
        <BotSpreadsheetEditor
          key={spreadsheetFile ? `${spreadsheetFile.kind}:${spreadsheetFile.path}` : "manual"}
          environmentId={environmentId}
          initialFile={spreadsheetFile}
          onClose={() => setSpreadsheetOpen(false)}
        />
      ) : null}

      {showStorage ? (
        <View className="gap-2 rounded-lg border border-border/60 p-2.5">
          <View className="flex-row items-center justify-between">
            <Text className="text-xs font-semibold text-foreground">{m(msg("Storage usage"))}</Text>
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("Refresh"))}
              onPress={() => {
                void dispatch(m(msg("Could not refresh storage")), { _tag: "storage" }).then(
                  (res) => {
                    if (res?._tag === "storage") setRefreshedStorage(res.storage);
                  },
                );
              }}
            />
          </View>
          {storage.owners.length === 0 ? (
            <Text className="text-xs text-foreground-muted">{m(msg("No storage data yet."))}</Text>
          ) : (
            storage.owners.map((owner) => (
              <View key={owner.ownerId} className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                  {owner.label}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${owner.fileCount} · ${formatBytes(owner.totalBytes)}`}
                </Text>
              </View>
            ))
          )}
        </View>
      ) : null}

      {creatingFolder && canManage ? (
        <View className="gap-2 rounded-lg border border-border/60 p-2.5">
          <TextInput
            value={newFolderName}
            onChangeText={setNewFolderName}
            placeholder={
              activeFolderId
                ? `${m(msg("Subfolder in"))} ${folderPathLabel(folders, activeFolderId)}`
                : m(msg("Folder name"))
            }
            maxLength={OPENBOT_LIBRARY_LIMITS.folderName}
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          />
          <View className="flex-row gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={busy || newFolderName.trim().length === 0}
              label={m(msg("Create"))}
              onPress={() => void handleCreateFolder()}
            />
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Cancel"))}
              onPress={() => {
                setCreatingFolder(false);
                setNewFolderName("");
              }}
            />
          </View>
        </View>
      ) : null}

      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder={m(msg("Search files…"))}
        autoCapitalize="none"
        autoCorrect={false}
        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
      />

      <View className="flex-row flex-wrap gap-1.5">
        {fileTypeOptions.map((option) => (
          <Button
            key={option.value}
            size="compact"
            tone={fileType === option.value ? "primary" : "secondary"}
            label={option.label}
            onPress={() => setFileType(option.value)}
          />
        ))}
      </View>

      <View className="gap-1.5 rounded-lg border border-border/60 p-2.5">
        <Text className="text-xs font-semibold text-foreground">{m(msg("Folders"))}</Text>
        {renamingFolderId && canManage ? (
          <View className="gap-2 rounded-lg border border-border/60 p-2">
            <TextInput
              value={renameFolderName}
              onChangeText={setRenameFolderName}
              placeholder={m(msg("New folder name"))}
              className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
            />
            <View className="flex-row gap-1.5">
              <Button
                size="compact"
                disabled={busy || !renameFolderName.trim()}
                label={m(msg("Save"))}
                onPress={() => {
                  const trimmed = renameFolderName.trim();
                  if (!trimmed) return;
                  void dispatch(m(msg("Could not rename folder")), {
                    _tag: "renameFolder",
                    folderId: renamingFolderId,
                    name: trimmed,
                  }).then((res) => {
                    if (res) {
                      setRenamingFolderId(null);
                      setRenameFolderName("");
                    }
                  });
                }}
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Cancel"))}
                onPress={() => {
                  setRenamingFolderId(null);
                  setRenameFolderName("");
                }}
              />
            </View>
          </View>
        ) : null}
        <View className="flex-row flex-wrap gap-1.5">
          <Button
            size="compact"
            tone={selection === "all" ? "primary" : "secondary"}
            label={`${m(msg("All files"))} (${snapshot.entries.length})`}
            onPress={() => setSelection("all")}
          />
          <Button
            size="compact"
            tone={selection === "starred" ? "primary" : "secondary"}
            label={`${m(msg("Starred"))} (${snapshot.starredIds.length})`}
            onPress={() => setSelection("starred")}
          />
        </View>
        {folderTree.map(({ folder, depth }) => {
          const isSelected = activeFolderId === folder.id;
          const actions = canManage ? folderActions(folder) : [];
          return (
            <View
              key={folder.id}
              className="flex-row items-center justify-between gap-2"
              style={{ paddingLeft: depth * 12 }}
            >
              <Pressable
                accessibilityRole="button"
                className="min-w-0 flex-1 rounded-md px-2 py-1.5 active:bg-subtle"
                onPress={() => setSelection({ folderId: folder.id })}
              >
                <Text
                  className={
                    isSelected
                      ? "text-xs font-semibold text-primary-text"
                      : "text-xs text-foreground"
                  }
                  numberOfLines={1}
                >
                  {`📁 ${folder.name}`}
                </Text>
              </Pressable>
              {actions.length > 0 ? (
                <Menu
                  accessibilityLabel={folder.name}
                  accessibilityRole="button"
                  actions={actions.map((action, index) => ({
                    id: String(index),
                    title: action.title,
                    attributes: { destructive: !!action.destructive },
                  }))}
                  onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
                >
                  <View className="px-2 py-1">
                    <Text className="text-sm text-foreground-muted">•••</Text>
                  </View>
                </Menu>
              ) : null}
            </View>
          );
        })}
      </View>

      {preview ? (
        <View className="gap-2 rounded-lg border border-primary/50 bg-subtle p-3">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1">
              <Text className="text-xs font-semibold text-foreground" numberOfLines={1}>
                {preview.name}
              </Text>
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {`${preview.mimeType} · ${formatBytes(preview.sizeBytes)}${preview.truncated ? ` (${m(msg("truncated"))})` : ""}`}
              </Text>
            </View>
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Close"))}
              onPress={() => setPreview(null)}
            />
          </View>
          {preview.encoding === "base64" && preview.mimeType.toLowerCase().startsWith("image/") ? (
            <Image
              source={{ uri: `data:${preview.mimeType};base64,${preview.content}` }}
              className="h-56 w-full rounded-md bg-background"
              resizeMode="contain"
            />
          ) : preview.encoding === "utf8" ? (
            <ScrollView className="max-h-56 rounded-md border border-border/50 bg-background p-2">
              <Text className="font-mono text-xs text-foreground">{preview.content}</Text>
            </ScrollView>
          ) : (
            <Text className="text-xs text-foreground-muted">
              {m(msg("Binary preview is not supported inline."))}
            </Text>
          )}
        </View>
      ) : null}

      <View className="gap-2">
        {filteredEntries.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{m(msg("No matching files."))}</Text>
        ) : (
          filteredEntries.slice(0, 80).map((entry) => {
            const actions = entryActions(entry);
            const ownerLabel = ownerLabelById.get(entry.ownerId) ?? entry.ownerId;
            return (
              <View
                key={entry.id}
                className="flex-row items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2"
              >
                <Pressable
                  accessibilityRole="button"
                  className="min-w-0 flex-1 gap-0.5"
                  onPress={() => void handlePreview(entry)}
                >
                  <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                    {`${entry.starred ? "★ " : ""}${entry.name}`}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {`${ownerLabel} · ${formatBytes(entry.sizeBytes)}${entry.folderId ? ` · ${folderPathLabel(folders, entry.folderId)}` : ""}`}
                  </Text>
                </Pressable>
                {canManage ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={entry.starred ? m(msg("Unstar")) : m(msg("Star"))}
                    disabled={busy}
                    onPress={() => {
                      void dispatch(m(msg("Could not update star")), {
                        _tag: "toggleStar",
                        fileId: entry.id,
                        starred: !entry.starred,
                      });
                    }}
                    className="px-1.5 py-1"
                  >
                    <Text className="text-sm text-primary-text">{entry.starred ? "★" : "☆"}</Text>
                  </Pressable>
                ) : null}
                <Menu
                  accessibilityLabel={entry.name}
                  accessibilityRole="button"
                  actions={actions.map((action, index) => ({
                    id: String(index),
                    title: action.title,
                    attributes: { destructive: !!action.destructive },
                  }))}
                  onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
                >
                  <View className="px-1.5 py-1">
                    <Text className="text-sm text-foreground-muted">•••</Text>
                  </View>
                </Menu>
              </View>
            );
          })
        )}
      </View>
    </View>
  );
}
