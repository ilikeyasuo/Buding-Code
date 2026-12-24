import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { Image, ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { BotSpreadsheet } from "./BotSpreadsheet.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
    <GroupedSection title={m(msg("Library"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <LibraryContent environmentId={environmentId} />
      </View>
    </GroupedSection>
  );
}

function LibraryContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotLibrary({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotLibraryAction.permissionAtom(environmentId),
  );

  const [selection, setSelection] = useState<FolderSelection>("all");
  const [fileType, setFileType] = useState<FileTypeFilter>("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderName, setRenameFolderName] = useState("");
  const [preview, setPreview] = useState<OpenBotLibraryFilePreview | null>(null);
  const [refreshedStorage, setRefreshedStorage] = useState<OpenBotLibraryStorageBreakdown | null>(
    null,
  );
  const [showStorage, setShowStorage] = useState(false);
  const [showSpreadsheet, setShowSpreadsheet] = useState(false);
  const [spreadsheetFile, setSpreadsheetFile] = useState<OpenBotSpreadsheetFile | null>(null);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Could not load library."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;
  const folders = snapshot.folders;
  const folderTree = buildFolderTree(folders);
  const storage = refreshedStorage ?? snapshot.storage;
  const ownerLabelById = new Map(storage.owners.map((owner) => [owner.ownerId, owner.label]));

  const dispatch = async (title: string, input: OpenBotLibraryAction) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotLibraryAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (result._tag !== "Success") {
      reportOpenBotFailure(title, result, m);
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

  const handleRemoveEntry = async (entry: OpenBotLibraryEntry, deleteFromDisk: boolean) => {
    const confirmed = await confirmAlert({
      title: deleteFromDisk
        ? m(msg("Delete file from disk?"))
        : m(msg("Remove file from library?")),
      message: deleteFromDisk
        ? `${entry.name}: ${m(msg("This permanently deletes the file from disk."))}`
        : `${entry.name}: ${m(msg("Removes this file from the library index."))}`,
      confirmTitle: deleteFromDisk ? m(msg("Delete")) : m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    const res = await dispatch(m(msg("Could not remove file")), {
      _tag: "removeEntry",
      fileId: entry.id,
      deleteFromDisk,
    });
    if (res && preview?.fileId === entry.id) setPreview(null);
  };

  const handleDeleteFolder = async (folder: OpenBotLibraryFolder) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete folder?")),
      message: `${folder.name}: ${m(msg("Files inside will remain in the library."))}`,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const res = await dispatch(m(msg("Could not delete folder")), {
      _tag: "deleteFolder",
      folderId: folder.id,
    });
    if (res && activeFolderId === folder.id) setSelection("all");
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
      run: () => void handleDeleteFolder(folder),
    });
    return actions;
  };

  const spreadsheetFileForEntry = (entry: OpenBotLibraryEntry): OpenBotSpreadsheetFile => {
    const path = entry.relativePath || entry.name;
    if (entry.ownerId === "shared" || entry.ownerId === "code") {
      return { kind: "shared", path };
    }
    return { kind: "workspace", agentId: entry.ownerId, path };
  };

  const entryActions = (entry: OpenBotLibraryEntry) => {
    const isXlsx = entry.name.toLowerCase().endsWith(".xlsx");
    const actions: Array<{
      readonly title: string;
      readonly run: () => void;
      readonly destructive?: boolean;
    }> = [
      {
        title: m(msg("Preview")),
        run: () => void handlePreview(entry),
      },
    ];
    if (isXlsx) {
      actions.push({
        title: m(msg("Edit cells")),
        run: () => {
          setSpreadsheetFile(spreadsheetFileForEntry(entry));
          setShowSpreadsheet(true);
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
        run: () => void handleRemoveEntry(entry, false),
      });
      actions.push({
        title: m(msg("Delete from disk")),
        destructive: true,
        run: () => void handleRemoveEntry(entry, true),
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
    <View layout={{ gap: 10 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: 10,
        }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <Text color={theme.foreground} fontSize={13} fontWeight="medium">
            {`${storage.totalFiles} ${m(msg("files"))} · ${formatBytes(storage.totalBytes)}`}
          </Text>
          <Text color={theme.secondary} fontSize={12}>
            {`${folders.length} ${m(msg("folders"))} · ${snapshot.starredIds.length} ${m(msg("starred"))}`}
          </Text>
        </View>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Button
            compact
            tone={showSpreadsheet ? "primary" : "secondary"}
            label={m(msg("Spreadsheet"))}
            onPress={() => {
              if (showSpreadsheet) {
                setShowSpreadsheet(false);
                setSpreadsheetFile(null);
              } else {
                setShowSpreadsheet(true);
              }
            }}
          />
          <Button
            compact
            tone="secondary"
            label={showStorage ? m(msg("Hide storage")) : m(msg("Storage"))}
            onPress={() => setShowStorage((prev) => !prev)}
          />
          {canManage ? (
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("New folder"))}
              onPress={() => setCreatingFolder((prev) => !prev)}
            />
          ) : null}
        </View>
      </View>

      {showSpreadsheet ? (
        <BotSpreadsheet
          key={
            spreadsheetFile
              ? `${spreadsheetFile.kind}:${spreadsheetFile.kind === "workspace" ? spreadsheetFile.agentId : ""}:${spreadsheetFile.path}`
              : "manual"
          }
          environmentId={environmentId}
          initialFile={spreadsheetFile}
          onClose={() => {
            setShowSpreadsheet(false);
            setSpreadsheetFile(null);
          }}
        />
      ) : null}

      {showStorage ? (
        <View
          layout={{ gap: 6, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <View
            layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
          >
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Storage usage"))}
            </Text>
            <Button
              compact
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
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No storage data yet."))}
            </Text>
          ) : (
            storage.owners.map((owner) => (
              <View
                key={owner.ownerId}
                layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}
              >
                <Text color={theme.foreground} fontSize={12} numberOfLines={1}>
                  {owner.label}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {`${owner.fileCount} · ${formatBytes(owner.totalBytes)}`}
                </Text>
              </View>
            ))
          )}
        </View>
      ) : null}

      {creatingFolder && canManage ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <TextInput
            defaultValue={newFolderName}
            placeholder={
              activeFolderId
                ? `${m(msg("Subfolder in"))} ${folderPathLabel(folders, activeFolderId)}`
                : m(msg("Folder name"))
            }
            onTextChanged={(event) => setNewFolderName(event.text)}
            layout={{ minHeight: 34 }}
          />
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="primary"
              disabled={busy || newFolderName.trim().length === 0}
              label={m(msg("Create"))}
              onPress={() => void handleCreateFolder()}
            />
            <Button
              compact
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
        defaultValue={query}
        placeholder={m(msg("Search files…"))}
        onTextChanged={(event) => setQuery(event.text)}
        layout={{ minHeight: 34 }}
      />

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {fileTypeOptions.map((option) => (
          <Button
            key={option.value}
            compact
            tone={fileType === option.value ? "primary" : "secondary"}
            label={option.label}
            onPress={() => setFileType(option.value)}
          />
        ))}
      </View>

      <View layout={{ gap: 6, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Folders"))}
        </Text>
        {renamingFolderId && canManage ? (
          <View layout={{ gap: 6, paddingVertical: 4 }}>
            <TextInput
              defaultValue={renameFolderName}
              placeholder={m(msg("New folder name"))}
              onTextChanged={(event) => setRenameFolderName(event.text)}
              layout={{ minHeight: 34 }}
            />
            <View layout={{ flexDirection: "row", gap: 6 }}>
              <Button
                compact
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
                compact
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
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Button
            compact
            tone={selection === "all" ? "primary" : "secondary"}
            label={`${m(msg("All files"))} (${snapshot.entries.length})`}
            onPress={() => setSelection("all")}
          />
          <Button
            compact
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
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: depth * 12,
                gap: 6,
              }}
            >
              <Pressable layout={{ flex: 1 }} onPress={() => setSelection({ folderId: folder.id })}>
                <View layout={{ paddingTop: 4, paddingBottom: 4 }}>
                  <Text
                    color={isSelected ? theme.primaryText : theme.foreground}
                    fontSize={13}
                    fontWeight={isSelected ? "semibold" : "regular"}
                    numberOfLines={1}
                  >
                    {`📁 ${folder.name}`}
                  </Text>
                </View>
              </Pressable>
              {actions.length > 0 ? (
                <View
                  layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
                >
                  <Text fontSize={15} color={theme.secondary}>
                    •••
                  </Text>
                  <MenuOverlay
                    accessibilityTitle={folder.name}
                    items={actions.map((action, index) => ({
                      id: String(index),
                      title: action.title,
                      on: false,
                      group: "folder",
                      destructive: !!action.destructive,
                    }))}
                    onSelect={(id) => actions[Number(id)]?.run()}
                  />
                </View>
              ) : null}
            </View>
          );
        })}
      </View>

      {preview ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1, gap: 2 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold" numberOfLines={1}>
                {preview.name}
              </Text>
              <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                {`${preview.mimeType} · ${formatBytes(preview.sizeBytes)}${preview.truncated ? ` (${m(msg("truncated"))})` : ""}`}
              </Text>
            </View>
            <Button
              compact
              tone="secondary"
              label={m(msg("Close"))}
              onPress={() => setPreview(null)}
            />
          </View>
          {preview.encoding === "base64" && preview.mimeType.toLowerCase().startsWith("image/") ? (
            <Image
              image={imageLoaderFor(`data:${preview.mimeType};base64,${preview.content}`)}
              resizeMode="contain"
              layout={{ width: "100%", height: 220 }}
              style={{ cornerRadius: 8 }}
            />
          ) : preview.encoding === "utf8" ? (
            <ScrollView layout={{ flex: undefined, maxHeight: 220 }}>
              <ScrollViewContent>
                <Text color={theme.foreground} fontSize={12}>
                  {preview.content}
                </Text>
              </ScrollViewContent>
            </ScrollView>
          ) : (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("Binary preview is not supported inline."))}
            </Text>
          )}
        </View>
      ) : null}

      <View layout={{ gap: 8 }}>
        {filteredEntries.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No matching files."))}
          </Text>
        ) : (
          filteredEntries.slice(0, 80).map((entry) => {
            const actions = entryActions(entry);
            const ownerLabel = ownerLabelById.get(entry.ownerId) ?? entry.ownerId;
            return (
              <View
                key={entry.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  padding: 10,
                }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <Pressable layout={{ flex: 1 }} onPress={() => void handlePreview(entry)}>
                  <View layout={{ gap: 2 }}>
                    <Text
                      color={theme.foreground}
                      fontSize={13}
                      fontWeight="medium"
                      numberOfLines={1}
                    >
                      {`${entry.starred ? "★ " : ""}${entry.name}`}
                    </Text>
                    <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                      {`${ownerLabel} · ${formatBytes(entry.sizeBytes)}${entry.folderId ? ` · ${folderPathLabel(folders, entry.folderId)}` : ""}`}
                    </Text>
                  </View>
                </Pressable>
                {canManage ? (
                  <Pressable
                    onPress={() => {
                      if (busy) return;
                      void dispatch(m(msg("Could not update star")), {
                        _tag: "toggleStar",
                        fileId: entry.id,
                        starred: !entry.starred,
                      });
                    }}
                  >
                    <View layout={{ padding: 6 }}>
                      <Text color={theme.primaryText} fontSize={15}>
                        {entry.starred ? "★" : "☆"}
                      </Text>
                    </View>
                  </Pressable>
                ) : null}
                <View
                  layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
                >
                  <Text fontSize={15} color={theme.secondary}>
                    •••
                  </Text>
                  <MenuOverlay
                    accessibilityTitle={entry.name}
                    items={actions.map((action, index) => ({
                      id: String(index),
                      title: action.title,
                      on: false,
                      group: "entry",
                      destructive: !!action.destructive,
                    }))}
                    onSelect={(id) => actions[Number(id)]?.run()}
                  />
                </View>
              </View>
            );
          })
        )}
      </View>
    </View>
  );
}
