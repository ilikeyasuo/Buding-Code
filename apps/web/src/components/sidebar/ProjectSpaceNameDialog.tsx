import { PROJECT_SPACE_NAME_MAX_LENGTH, type ProjectSpaceSettings } from "@t3tools/contracts";
import { isProjectSpaceNameTaken } from "@t3tools/client-runtime/state/project-spaces";
import type { ProjectSpaceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export type ProjectSpaceNameDialogTarget =
  | { readonly kind: "create" }
  | { readonly kind: "rename"; readonly id: ProjectSpaceId; readonly name: string };

// The popup unmounts when closed, so each open starts from the target's name.
function ProjectSpaceNameForm(props: {
  readonly target: ProjectSpaceNameDialogTarget;
  readonly settings: ProjectSpaceSettings;
  readonly onSubmit: (name: string) => void;
}) {
  const gt = useGT();
  const initialName = props.target.kind === "rename" ? props.target.name : "";
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  const taken = isProjectSpaceNameTaken(
    props.settings,
    trimmed,
    props.target.kind === "rename" ? props.target.id : undefined,
  );
  const canSave =
    trimmed.length > 0 &&
    trimmed.length <= PROJECT_SPACE_NAME_MAX_LENGTH &&
    trimmed !== initialName &&
    !taken;

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) props.onSubmit(trimmed);
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {props.target.kind === "create" ? <T>New space</T> : <T>Rename space</T>}
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor="project-space-name">
            <T>Name</T>
          </Label>
          <Input
            id="project-space-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={gt({ context: "example project space name" })`Work`}
            maxLength={PROJECT_SPACE_NAME_MAX_LENGTH}
            autoFocus
          />
          {taken ? (
            <p className="text-sm text-muted-foreground">
              <T>A space with this name already exists.</T>
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          <T>Save</T>
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Names a new space or renames one; the caller writes the result. */
export function ProjectSpaceNameDialog(props: {
  readonly target: ProjectSpaceNameDialogTarget | null;
  readonly settings: ProjectSpaceSettings;
  readonly onClose: () => void;
  readonly onSubmit: (target: ProjectSpaceNameDialogTarget, name: string) => void;
}) {
  const { target } = props;
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        {target !== null ? (
          <ProjectSpaceNameForm
            target={target}
            settings={props.settings}
            onSubmit={(name) => {
              props.onSubmit(target, name);
              props.onClose();
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
