import { useAtomValue } from "@effect/atom-react";
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
} from "@t3tools/client-runtime/state/filesystem";
import { appendBrowsePathSegment } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  openBotFolderOwner,
  type OpenBotFolderOwner,
  type OpenBotChannelFolderChange,
  type OpenBotChannelFolderList,
  type OpenBotChannelFolderInput,
} from "@t3tools/contracts/openbotChannels";
import { T, useGT, Var } from "gt-react";
import { ChevronRightIcon, FolderIcon, FolderOpenIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";

import { useEnvironments } from "../../state/environments";
import { filesystemEnvironment, useFilesystemReadAccess } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { getEnvironmentBrowsePlatform } from "../CommandPalette.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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
import { Label } from "../ui/label";
import { toastManager } from "../ui/toast";
import { reportChannelFailure } from "./ChannelDialog";

const BROWSE_SUGGESTION_LIMIT = 80;

function folderName(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/, "");
  if (trimmed.length === 0) return folderPath;
  const parts = trimmed.split(/[\\/]/);
  return parts.at(-1) || folderPath;
}

function AddChannelFolderDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly platform: string;
  readonly canBrowse: boolean;
  readonly canPickNative: boolean;
  readonly personal: boolean;
  readonly exclusions: boolean;
  readonly replace?: string | undefined;
  readonly busy: boolean;
  readonly onAdd: (folderPath: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const [query, setQuery] = useState(() => {
    if (props.replace !== undefined) {
      const end = Math.max(props.replace.lastIndexOf("/"), props.replace.lastIndexOf("\\"));
      return props.replace.slice(0, end + 1);
    }
    return props.platform === "win32" ? "" : "~/";
  });
  const browsePath = getFilesystemBrowsePath(query, props.platform, props.canBrowse);
  const browseQuery = useEnvironmentQuery(
    browsePath.isBrowsing && browsePath.directoryPath.length > 0
      ? filesystemEnvironment.browse({
          environmentId: props.environmentId,
          input: { partialPath: browsePath.directoryPath },
        })
      : null,
  );
  const { visibleEntries, exactEntry } = filterFilesystemBrowseEntries(
    browseQuery.data?.entries ?? [],
    browsePath.filterQuery,
  );
  const candidate = (exactEntry?.fullPath ?? query).trim();
  const parentPath = browsePath.canBrowseUp ? browsePath.parentPath : null;
  const hiddenCount = Math.max(0, visibleEntries.length - BROWSE_SUGGESTION_LIMIT);
  const rowClassName =
    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

  const pickNative = async () => {
    const pickFolder = window.desktopBridge?.pickFolder;
    if (!pickFolder) return;
    const picked = await pickFolder();
    if (!picked) return;
    if (await props.onAdd(picked)) props.onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={async (event) => {
            event.preventDefault();
            // The dialog renders through a portal, so its submit still bubbles into the outer form.
            event.stopPropagation();
            if (candidate.length === 0 || props.busy) return;
            if (await props.onAdd(candidate)) props.onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {props.exclusions ? (
                <T>Exclude folder</T>
              ) : props.replace === undefined ? (
                <T>Add folder</T>
              ) : (
                <T>Locate folder</T>
              )}
            </DialogTitle>
            <DialogDescription>
              {props.exclusions ? (
                gt`Choose a subfolder of the workspace, the shared folder or an added folder.`
              ) : props.personal ? (
                <T>Choose a folder on this machine for this bot.</T>
              ) : (
                <T>Choose a folder on this machine to share with every member of the channel.</T>
              )}
            </DialogDescription>
            <div className="flex flex-col gap-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={inputId}>
                  <T>Folder path</T>
                </Label>
                {props.canPickNative ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={props.busy}
                    onClick={() => void pickNative()}
                  >
                    <FolderOpenIcon aria-hidden />
                    <T>Choose…</T>
                  </Button>
                ) : null}
              </div>
              <Input
                id={inputId}
                font="mono"
                autoComplete="off"
                spellCheck={false}
                placeholder="/path/to/folder"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </div>
          </DialogHeader>
          <DialogPanel>
            <div className="-mx-2 flex min-h-40 flex-col">
              {parentPath !== null ? (
                <button type="button" className={rowClassName} onClick={() => setQuery(parentPath)}>
                  <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  ..
                </button>
              ) : null}
              {visibleEntries.slice(0, BROWSE_SUGGESTION_LIMIT).map((entry) => (
                <button
                  key={entry.fullPath}
                  type="button"
                  className={rowClassName}
                  onClick={() =>
                    setQuery(appendBrowsePathSegment(browsePath.directoryPath, entry.name))
                  }
                >
                  <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 truncate">{entry.name}</span>
                </button>
              ))}
              {browseQuery.error ? (
                <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
                  {browseQuery.error}
                </p>
              ) : browseQuery.isPending && browseQuery.data === null ? (
                <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground">
                  <T>Loading folders…</T>
                </p>
              ) : hiddenCount > 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">
                  <T>
                    <Var>{hiddenCount}</Var> more. Keep typing to narrow the list.
                  </T>
                </p>
              ) : !props.canBrowse ? (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">
                  <T>This connection cannot browse folders. Enter an absolute path.</T>
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={candidate.length === 0 || props.busy}>
              {props.exclusions ? (
                <T>Exclude folder</T>
              ) : props.replace === undefined ? (
                <T>Add folder</T>
              ) : (
                <T>Locate folder</T>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ChannelFolders(
  props: OpenBotFolderOwner & { readonly environmentId: EnvironmentId },
) {
  const { environmentId } = props;
  const {
    target,
    name,
    personal,
    exclusions,
    limit,
    folders: initialFolders,
  } = openBotFolderOwner(props);
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotChannelFolder.permissionAtom(environmentId),
  );
  const gt = useGT();
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === props.environmentId);
  const access = useFilesystemReadAccess(props.environmentId);
  const platform = getEnvironmentBrowsePlatform(environment?.serverConfig?.environment.platform.os);
  const canPickNative =
    window.desktopBridge?.pickFolder !== undefined &&
    environment !== undefined &&
    isDesktopLocalConnectionTarget(environment.entry.target);

  const foldersQuery = useEnvironmentQuery(
    serverEnvironment.openbotChannelFolders({
      environmentId: props.environmentId,
      input: target,
    }),
  );
  const changeFolder = useAtomCommand(serverEnvironment.changeOpenBotChannelFolder, {
    reportFailure: false,
  });

  const [open, setOpen] = useState(false);
  const [picker, setPicker] = useState<{ replace?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [latestList, setLatestList] = useState<OpenBotChannelFolderList | null>(null);

  const fallbackFolders = initialFolders.map((folderPath) => ({
    path: folderPath,
    found: true,
  }));
  const folders = latestList?.folders ?? foldersQuery.data?.folders ?? fallbackFolders;
  const missingCount = folders.filter((folder) => !folder.found).length;

  const mutate = async (
    change: OpenBotChannelFolderInput["change"],
  ): Promise<OpenBotChannelFolderChange | null> => {
    setSaving(true);
    const result = await changeFolder({
      environmentId: props.environmentId,
      input: { ...target, change },
    }).finally(() => setSaving(false));
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not change the folders.`, result);
      return null;
    }
    setLatestList(result.value.list);
    foldersQuery.refresh();
    return result.value;
  };

  const report = (change: OpenBotChannelFolderChange) => {
    const folder = folderName(change.path);
    switch (change._tag) {
      case "replaced":
        toastManager.add({
          type: "success",
          title: exclusions
            ? gt`Excluded ${{ folder }}`
            : gt`Added ${{ folder }} to ${{ bot: name }}`,
        });
        return;
      case "added": {
        const { replaced } = change;
        const id = toastManager.add({
          type: "success",
          title: personal
            ? exclusions
              ? gt`Excluded ${{ folder }}`
              : gt`Added ${{ folder }} to ${{ bot: name }}`
            : gt`Members of ${{ channel: name }} can now change files in ${{ folder }}`,
          actionProps: {
            children: gt`Undo`,
            onClick: () => {
              toastManager.close(id);
              void (async () => {
                await mutate({ _tag: "remove", path: change.path });
                for (const previous of replaced) {
                  await mutate({ _tag: "add", path: previous });
                }
              })();
            },
          },
        });
        return;
      }
      case "removed": {
        const id = toastManager.add({
          type: "info",
          title: personal
            ? exclusions
              ? gt`Included ${{ folder }}`
              : gt`Removed ${{ folder }} from ${{ bot: name }}`
            : gt`Members of ${{ channel: name }} can no longer change files in ${{ folder }}`,
          actionProps: {
            children: gt`Undo`,
            onClick: () => {
              toastManager.close(id);
              void mutate({ _tag: "add", path: change.path });
            },
          },
        });
        return;
      }
      case "covered":
        toastManager.add({
          type: "info",
          title:
            change.folder === change.path
              ? gt`${{ folder }} is already added`
              : gt`${{ folder }} is in ${{ parent: folderName(change.folder) }}, which is already added`,
        });
        return;
      case "refused":
        toastManager.add({
          type: "error",
          title:
            change.refusal == "outside" || change.refusal == "root"
              ? gt`Choose a subfolder of the workspace, the shared folder or an added folder.`
              : change.refusal === "limit"
                ? gt`You can add at most ${{ count: limit }} folders`
                : change.refusal === "protected"
                  ? gt`You cannot add ${{ folder }}: it holds app data or member workspaces`
                  : gt`${{ folder }} is not a folder on this computer`,
        });
        return;
    }
  };

  const add = async (folderPath: string): Promise<boolean> => {
    const outcome = await mutate({ _tag: "add", path: folderPath, ...picker });
    if (outcome === null) return false;
    report(outcome);
    return outcome._tag === "added" || outcome._tag === "replaced";
  };

  const remove = async (folderPath: string) => {
    const outcome = await mutate({ _tag: "remove", path: folderPath });
    if (outcome !== null) report(outcome);
  };

  return (
    <>
      <button
        type="button"
        className="-mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        onClick={() => {
          setLatestList(null);
          foldersQuery.refresh();
          setOpen(true);
        }}
      >
        <span className="grid gap-0.5">
          <span className="text-sm font-medium">
            {exclusions ? <T>Excluded folders</T> : <T>Folders</T>}
          </span>
          <span className="text-xs text-muted-foreground">
            {exclusions ? (
              gt`This bot can read these folders but cannot write to them.`
            ) : personal ? (
              <T>
                <Var>{name}</Var> can change files and run commands in these folders.
              </T>
            ) : (
              <T>Folders every member can change files and run commands in.</T>
            )}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          {missingCount > 0 ? (
            <T>
              <Var>{missingCount}</Var> not found
            </T>
          ) : folders.length > 0 ? (
            <T>
              <Var>{folders.length}</Var> added
            </T>
          ) : (
            <T>None added</T>
          )}
          <ChevronRightIcon aria-hidden className="size-4" />
        </span>
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setPicker(null);
        }}
      >
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{exclusions ? <T>Excluded folders</T> : <T>Folders</T>}</DialogTitle>
            <DialogDescription>
              {exclusions ? (
                gt`This bot can read these folders but cannot write to them.`
              ) : personal ? (
                <T>
                  <Var>{name}</Var> can change files and run commands in these folders.
                </T>
              ) : (
                <T>
                  All members of <Var>{name}</Var> can change files and run commands in these
                  folders.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              {folders.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>No folders added yet.</T>
                </p>
              ) : (
                <ul className="divide-y">
                  {folders.map((folder) => {
                    const label = folderName(folder.path);
                    return (
                      <li key={folder.path} className="flex items-start gap-2 py-2.5">
                        <FolderIcon
                          aria-hidden
                          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-medium">{label}</span>
                            {folder.found ? null : (
                              <Badge size="sm" variant="warning">
                                <T>Not found</T>
                              </Badge>
                            )}
                          </div>
                          <code className="block truncate font-mono text-xs text-muted-foreground">
                            {folder.path}
                          </code>
                        </div>
                        {personal && !exclusions && !folder.found ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={!canEdit || saving}
                            onClick={() => setPicker({ replace: folder.path })}
                          >
                            <T>Locate folder</T>
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={!canEdit || saving}
                          aria-label={gt`Remove ${{ folder: label }}`}
                          onClick={() => void remove(folder.path)}
                        >
                          <Trash2Icon aria-hidden />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canEdit || saving || folders.length >= limit}
                  onClick={() => setPicker({})}
                >
                  <PlusIcon aria-hidden />
                  {exclusions ? <T>Exclude folder</T> : <T>Add folder…</T>}
                </Button>
              </div>
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      {picker ? (
        <AddChannelFolderDialog
          environmentId={props.environmentId}
          platform={platform}
          canBrowse={access.canReadFiles}
          canPickNative={canPickNative}
          personal={personal}
          exclusions={exclusions}
          replace={picker.replace}
          busy={saving}
          onAdd={add}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </>
  );
}
