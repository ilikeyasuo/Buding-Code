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
  | { readonly kind: "create" }
  | { readonly kind: "rename"; readonly folder: SidebarFolder };

export function SidebarFolderDialog(props: {
  readonly request: SidebarFolderDialogRequest;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const folders = useBotsSidebarStore((state) => state.folders);
  const createFolder = useBotsSidebarStore((state) => state.createFolder);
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
  const canSubmit = trimmed.length > 0 && !duplicate;

  const submit = () => {
    if (!canSubmit) return;
    if (props.request.kind === "create") createFolder(trimmed);
    else renameFolder(props.request.folder.id, trimmed);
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
            submit();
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
                maxLength={60}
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
