import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FolderInputIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import { type MouseEvent, type ReactNode, useRef, useState } from "react";

import { ProjectRowActions } from "../ProjectComboboxRow";
import { Button } from "../ui/button";
import { ComboboxItem } from "../ui/combobox";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
} from "../ui/menu";

// Base UI items commit on mouseup once the popup has been open briefly, so row buttons
// keep their pointer events and focus away from the item and the picker's input.
const rowButtonGuards = {
  onPointerDown: (event: MouseEvent) => event.stopPropagation(),
  onPointerUp: (event: MouseEvent) => event.stopPropagation(),
  onMouseDown: (event: MouseEvent) => event.preventDefault(),
  onMouseUp: (event: MouseEvent) => event.stopPropagation(),
};

/** Menus close back into the picker's search field so arrow keys keep working there. */
function pickerSearchInput(anchor: HTMLElement | null): HTMLElement | boolean {
  return (
    anchor?.closest('[data-slot="combobox-popup"]')?.querySelector<HTMLElement>("input") ?? true
  );
}

/** A row button that opens an in-app menu below itself. */
function RowMenuButton(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={anchorRef}
        size="icon-xs"
        variant="ghost-muted"
        tabIndex={-1}
        title={props.label}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={props.open}
        {...rowButtonGuards}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          props.onOpenChange(true);
        }}
      >
        {props.icon}
      </Button>
      {/* React bubbles the portaled menu's events to the row, which would choose it. */}
      <span
        className="contents"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        {...rowButtonGuards}
      >
        <Menu open={props.open} onOpenChange={props.onOpenChange}>
          <MenuPopup
            anchor={anchorRef}
            align="end"
            finalFocus={() => pickerSearchInput(anchorRef.current)}
          >
            {props.children}
          </MenuPopup>
        </Menu>
      </span>
    </>
  );
}

export interface SpaceHeaderActions {
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly rename: () => void;
  readonly move: (direction: "up" | "down") => void;
  readonly remove: () => Promise<void>;
}

/**
 * A space's header in the project picker, laid out like its project rows. Choosing the
 * row scopes the sidebar to the whole space; the chevron only folds the list. A real
 * space's actions menu opens from its button or a right-click on the row.
 */
export function SidebarSpaceComboboxItem<Item>(props: {
  readonly item: Item;
  readonly selected: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly projectCount: number;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly actions: SpaceHeaderActions | null;
  /** Position in a virtualized list, which renders only some rows. */
  readonly index?: number;
  readonly setSize?: number;
}) {
  const gt = useGT();
  const [menuOpen, setMenuOpen] = useState(false);
  const { actions } = props;
  const toggleLabel = props.collapsed
    ? gt`Expand ${{ space: props.label }}`
    : gt`Collapse ${{ space: props.label }}`;
  return (
    <ComboboxItem
      hideIndicator
      value={props.item}
      {...(props.index === undefined
        ? {}
        : {
            index: props.index,
            "aria-posinset": props.index + 1,
            "aria-setsize": props.setSize,
          })}
      aria-selected={props.selected}
      // The icon badge marks selection; Base UI's single value would shade one row.
      data-selected={undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        if (actions) setMenuOpen(true);
      }}
    >
      {props.icon}
      <span className="min-w-0 truncate text-sm">{props.label}</span>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {props.projectCount}
      </span>
      <ProjectRowActions
        settings={
          actions ? (
            <RowMenuButton
              label={gt`Actions for ${{ space: props.label }}`}
              icon={<EllipsisIcon className="size-3.5" />}
              open={menuOpen}
              onOpenChange={setMenuOpen}
            >
              <MenuItem onClick={actions.rename}>
                <PencilIcon />
                <T>Rename…</T>
              </MenuItem>
              <MenuItem disabled={!actions.canMoveUp} onClick={() => actions.move("up")}>
                <ArrowUpIcon />
                <T>Move up</T>
              </MenuItem>
              <MenuItem disabled={!actions.canMoveDown} onClick={() => actions.move("down")}>
                <ArrowDownIcon />
                <T>Move down</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => void actions.remove()}>
                <Trash2Icon />
                <T>Delete space</T>
              </MenuItem>
            </RowMenuButton>
          ) : null
        }
        pin={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            tabIndex={-1}
            title={toggleLabel}
            aria-label={toggleLabel}
            {...rowButtonGuards}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              props.onToggleCollapsed();
            }}
          >
            {props.collapsed ? (
              <ChevronRightIcon className="size-3.5" />
            ) : (
              <ChevronDownIcon className="size-3.5" />
            )}
          </Button>
        }
      />
    </ComboboxItem>
  );
}

/** The project row's "Move to space" button and its menu of spaces. */
export function ProjectSpaceMenuButton(props: {
  readonly projectName: string;
  readonly spaces: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly currentKey: string;
  readonly unassignedKey: string;
  readonly unassignedLabel: string;
  readonly onChoose: (spaceKey: string) => void;
  readonly onNewSpace: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <RowMenuButton
      label={gt`Move ${{ project: props.projectName }} to a space`}
      icon={<FolderInputIcon className="size-3.5" />}
      open={open}
      onOpenChange={setOpen}
    >
      <MenuRadioGroup
        value={props.currentKey}
        onValueChange={(next) => {
          if (typeof next === "string") props.onChoose(next);
        }}
      >
        {[
          ...props.spaces.map((space) => ({ key: space.id, label: space.name })),
          { key: props.unassignedKey, label: props.unassignedLabel },
        ].map((option) => (
          <MenuRadioItem key={option.key} value={option.key} closeOnClick>
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuItem onClick={props.onNewSpace}>
        <PlusIcon />
        <T>New space…</T>
      </MenuItem>
    </RowMenuButton>
  );
}
