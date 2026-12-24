import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_BOT_FOLDER_LIMIT,
  type OpenBotChannelFolderChange,
} from "@t3tools/contracts/openbotChannels";
import { T, useGT, Var } from "gt-react";
import { FolderInputIcon, PaperclipIcon } from "lucide-react";
import { useContext, useState, type DragEvent } from "react";

import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { cn } from "~/lib/utils";
import { useProjectBot } from "../../state/botProjects";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { reportChannelFailure } from "../channels/ChannelDialog";
import { toastManager } from "../ui/toast";
import { resolveLocalFilePath } from "./folderDrop";
import { WorkspaceFileDropOverlay } from "./TimelineOverlays";
import { splitTransferredFiles } from "./workspaceFileDrop";

function folderBasename(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/, "");
  if (trimmed.length === 0) return folderPath;
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || folderPath;
}

export function BotFolderDropOverlay(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly onDropHandled: () => void;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const bot = useProjectBot(props.environmentId, props.projectId);
  const canEditFolders = useAtomValue(
    serverEnvironment.changeOpenBotChannelFolder.permissionAtom(props.environmentId),
  );
  const { environments } = useEnvironments();
  const [overFolderZone, setOverFolderZone] = useState(false);

  const environment = environments.find((entry) => entry.environmentId === props.environmentId);
  const getPathForFile = window.desktopBridge?.getPathForFile;
  const canDropLocalFolder =
    getPathForFile !== undefined &&
    environment !== undefined &&
    isDesktopLocalConnectionTarget(environment.entry.target);

  if (!bot || !canEditFolders || !canDropLocalFolder) {
    return <WorkspaceFileDropOverlay />;
  }

  const botId = bot.id;
  const botName = bot.name;
  const environmentId = props.environmentId;

  const mutateFolder = (
    change:
      | { readonly _tag: "add"; readonly path: string }
      | { readonly _tag: "remove"; readonly path: string },
  ) =>
    runAtomCommand(
      registry,
      serverEnvironment.changeOpenBotChannelFolder,
      {
        environmentId,
        input: { botId, change },
      },
      { reportFailure: false },
    );

  const reportOutcome = (change: OpenBotChannelFolderChange) => {
    const folder = folderBasename(change.path);
    switch (change._tag) {
      case "replaced":
        toastManager.add({
          type: "success",
          title: gt`Added ${{ folder }} to ${{ bot: botName }}`,
        });
        return;
      case "added": {
        const { replaced } = change;
        const id = toastManager.add({
          type: "success",
          title: gt`Added ${{ folder }} to ${{ bot: botName }}`,
          actionProps: {
            children: gt`Undo`,
            onClick: () => {
              toastManager.close(id);
              void (async () => {
                await mutateFolder({ _tag: "remove", path: change.path });
                for (const previous of replaced) {
                  await mutateFolder({ _tag: "add", path: previous });
                }
              })();
            },
          },
        });
        return;
      }
      case "removed":
        toastManager.add({
          type: "info",
          title: gt`Removed ${{ folder }} from ${{ bot: botName }}`,
        });
        return;
      case "covered":
        toastManager.add({
          type: "info",
          title:
            change.folder === change.path
              ? gt`${{ folder }} is already added`
              : gt`${{ folder }} is in ${{ parent: folderBasename(change.folder) }}, which is already added`,
        });
        return;
      case "refused":
        toastManager.add({
          type: "error",
          title:
            change.refusal === "outside" || change.refusal === "root"
              ? gt`Choose a subfolder of the workspace, the shared folder or an added folder.`
              : change.refusal === "limit"
                ? gt`You can add at most ${{ count: OPENBOT_BOT_FOLDER_LIMIT }} folders`
                : change.refusal === "protected"
                  ? gt`You cannot add ${{ folder }}: it holds app data or member workspaces`
                  : gt`${{ folder }} is not a folder on this computer`,
        });
        return;
    }
  };

  const grantFolders = async (folders: ReadonlyArray<File>) => {
    for (const folder of folders) {
      const folderPath = resolveLocalFilePath(folder, getPathForFile);
      if (folderPath === null) {
        toastManager.add({
          type: "error",
          title: gt`Could not read the folder path.`,
        });
        continue;
      }
      const result = await mutateFolder({ _tag: "add", path: folderPath });
      if (result._tag !== "Success") {
        reportChannelFailure(gt`Could not change the folders.`, result);
        continue;
      }
      reportOutcome(result.value);
    }
  };

  const handleFolderZoneDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setOverFolderZone(true);
  };

  const handleFolderZoneDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setOverFolderZone(true);
  };

  const handleFolderZoneDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setOverFolderZone(false);
  };

  const handleFolderZoneDrop = (event: DragEvent<HTMLDivElement>) => {
    setOverFolderZone(false);
    if (!event.dataTransfer.types.includes("Files")) return;
    const { folders } = splitTransferredFiles(event.dataTransfer);
    // Non-folder drops bubble to the workspace drop handler so file attachments still work.
    if (folders.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    props.onDropHandled();
    void grantFolders(folders);
  };

  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 grid grid-cols-1 gap-2 sm:grid-cols-2"
      data-chat-workspace-drop-overlay="true"
    >
      <div className="flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035] p-4">
        <div
          role="status"
          className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
        >
          <PaperclipIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <T>Drop files to attach</T>
        </div>
      </div>
      <div
        data-bot-folder-drop-zone="true"
        data-dragging={overFolderZone ? "" : undefined}
        onDragEnter={handleFolderZoneDragEnter}
        onDragOver={handleFolderZoneDragOver}
        onDragLeave={handleFolderZoneDragLeave}
        onDrop={handleFolderZoneDrop}
        className={cn(
          "pointer-events-auto flex items-center justify-center rounded-2xl border-2 border-dashed p-4 transition-colors",
          overFolderZone
            ? "border-primary bg-primary/[0.1]"
            : "border-primary/45 bg-background/75 backdrop-blur-xs",
        )}
      >
        <div
          role="status"
          className="pointer-events-none flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
        >
          <FolderInputIcon className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <T>
            Drop folder to grant <Var>{botName}</Var> access
          </T>
        </div>
      </div>
    </div>
  );
}
