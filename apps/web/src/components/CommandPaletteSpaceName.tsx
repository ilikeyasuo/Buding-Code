import {
  PROJECT_SPACE_NAME_MAX_LENGTH,
  type ProjectSpaceId,
} from "@t3tools/contracts/projectSpaces";
import {
  assignProjectsToSpace,
  createProjectSpace,
  isProjectSpaceNameTaken,
  renameProjectSpace,
} from "@t3tools/client-runtime/state/project-spaces";
import { useGT } from "gt-react";
import { FoldersIcon } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";

import { useProjectSpaces } from "../hooks/useProjectSpaces";
import { randomUUID } from "../lib/utils";
import { ITEM_ICON_CLASS, type ProjectSpaceNameTarget } from "./CommandPalette.logic";
import { CommandPaletteSubmitButton } from "./CommandPaletteAddProject";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { PickerRowContent } from "./ui/picker-row-content";

/** Names a new project space or renames one, in the same shape as naming a new project. */
export function CommandPaletteSpaceName(props: {
  readonly target: ProjectSpaceNameTarget;
  readonly setOpen: (open: boolean) => void;
}) {
  const gt = useGT();
  const { target } = props;
  const { settings, write } = useProjectSpaces();
  const initialName = target.kind === "rename" ? target.name : "";
  const [name, setName] = useState(initialName);
  const submitButtonId = useId();
  const trimmed = name.trim();
  const taken = isProjectSpaceNameTaken(
    settings,
    trimmed,
    target.kind === "rename" ? target.id : undefined,
  );
  const canSubmit = trimmed.length > 0 && !taken && trimmed !== initialName;
  const actionLabel = target.kind === "create" ? gt`Create` : gt`Rename`;

  const submit = () => {
    if (!canSubmit) return;
    const now = new Date().toISOString();
    if (target.kind === "rename") {
      write(renameProjectSpace(settings, { id: target.id, name: trimmed, now }));
    } else {
      const id = randomUUID() as ProjectSpaceId;
      const created = createProjectSpace(settings, { id, name: trimmed, now });
      write(
        target.assignTo
          ? assignProjectsToSpace(created, { memberRefs: target.assignTo, spaceId: id, now })
          : created,
      );
    }
    props.setOpen(false);
  };

  return (
    <CommandPaletteContent
      aria-label={target.kind === "create" ? gt`New space` : gt`Rename space`}
      autoHighlight={false}
      footerActionLabel={actionLabel}
      inputAccessory={
        <CommandPaletteSubmitButton
          id={submitButtonId}
          label={actionLabel}
          shortcutLabel="Enter"
          ariaLabel={gt`${{ action: actionLabel }} (Enter)`}
          tooltip={gt`${{ action: actionLabel }} (Enter)`}
          disabled={!canSubmit}
          onSubmit={submit}
        />
      }
      inputProps={{
        className: "*:data-[slot=autocomplete-input]:pe-32!",
        placeholder: gt`Space name`,
        maxLength: PROJECT_SPACE_NAME_MAX_LENGTH,
        "aria-describedby": submitButtonId,
        startAddon: <FoldersIcon />,
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key !== "Enter") return;
          // Base UI would otherwise act on Enter too; IME confirmation is part of typing.
          (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          submit();
        },
      }}
      mode="none"
      items={[]}
      value={name}
      onValueChange={(next: string) => setName(next)}
    >
      <div className="p-2">
        <div className="flex min-h-8 items-center rounded-sm px-2 py-1.5">
          <PickerRowContent
            variant="palette"
            icon={<FoldersIcon className={ITEM_ICON_CLASS} />}
            title={
              <span className="truncate">
                {trimmed.length > 0
                  ? trimmed
                  : target.kind === "rename"
                    ? target.name
                    : gt`New space`}
              </span>
            }
            description={
              <span className="truncate text-muted-foreground/85 text-xs">
                {taken
                  ? gt`A space with this name already exists.`
                  : target.kind === "rename"
                    ? gt`Renames ${{ space: target.name }}`
                    : target.assignTo
                      ? gt`Creates the space and moves the project into it`
                      : gt`Groups projects in the project picker`}
              </span>
            }
          />
        </div>
      </div>
    </CommandPaletteContent>
  );
}
