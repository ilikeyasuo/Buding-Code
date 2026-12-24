import { OPENBOT_FOLDER_NAME_MAX_LENGTH } from "@t3tools/contracts/openbotChannels";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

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
import { type SidebarFolder, useBotsSidebarStore } from "./botsSidebarStore";

export type SidebarFolderDialogRequest =
  | {
      readonly kind: "create";
      readonly environment: OpenBotEnvironment;
      readonly parentId?: string;
    }
  | {
      readonly kind: "rename";
      readonly folder: Pick<SidebarFolder, "id" | "name">;
      readonly environment?: OpenBotEnvironment;
    };

export function SidebarFolderDialog(props: {
  readonly request: SidebarFolderDialogRequest;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const local = useBotsSidebarStore((state) => state.folders);
  const folders = props.request.environment
    ? (props.request.environment.layout?.sections ?? [])
    : local;
  const change = useAtomCommand(serverEnvironment.changeOpenBotSidebar);
  const [busy, setBusy] = useState(false);
  const renameFolder = useBotsSidebarStore((state) => state.renameFolder);

  const initialName = props.request.kind === "rename" ? props.request.folder.name : "";
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  const excludeId = props.request.kind === "rename" ? props.request.folder.id : null;
  const duplicate =
    trimmed.length > 0 &&
    folders.some(
      (folder) =>
        folder.id !== excludeId && folder.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
    );
  const canSubmit = trimmed.length > 0 && !duplicate && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    const request = props.request;
    if (request.environment) {
      setBusy(true);
      const result = await change({
        environmentId: request.environment.environmentId,
        input:
          request.kind == "create"
            ? {
                type: "create",
                name: trimmed,
                ...(request.parentId ? { parentId: request.parentId } : {}),
              }
            : { type: "rename", sectionId: request.folder.id, name: trimmed },
      });
      setBusy(false);
      if (result._tag != "Success") return;
    } else if (request.kind == "rename") renameFolder(request.folder.id, trimmed);
    props.onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {props.request.kind === "create" ? <T>New folder</T> : <T>Rename folder</T>}
            </DialogTitle>
            <DialogDescription>
              <T>Group bots and channels together in the sidebar.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-1.5">
              <Label htmlFor={inputId}>
                <T>Folder name</T>
              </Label>
              <Input
                id={inputId}
                autoFocus
                maxLength={props.request.environment ? OPENBOT_FOLDER_NAME_MAX_LENGTH : 60}
                placeholder={gt`Such as Engineering`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              {duplicate ? (
                <p className="text-xs text-destructive" role="alert">
                  <T>Folder names must be unique.</T>
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {props.request.kind === "create" ? <T>Create</T> : <T>Save</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
