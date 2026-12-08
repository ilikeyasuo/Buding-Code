import type { ContextMenuSource } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, FolderInputIcon } from "lucide-react";
import { useGT } from "gt-react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { Button } from "../ui/button";

/**
 * A space's header inside the project picker. Choosing the row scopes the sidebar to the
 * whole space; the chevron only folds the list, so it must not commit the row.
 */
export function SidebarSpaceHeaderRow(props: {
  readonly label: string;
  readonly projectCount: number;
  readonly collapsed: boolean;
  readonly selected: boolean;
  readonly onToggleCollapsed: () => void;
}) {
  const gt = useGT();
  const toggleLabel = props.collapsed
    ? gt`Expand ${{ space: props.label }}`
    : gt`Collapse ${{ space: props.label }}`;
  return (
    <>
      <Button
        size="icon-xs"
        variant="ghost-muted"
        tabIndex={-1}
        title={toggleLabel}
        aria-label={toggleLabel}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        // Base UI items commit on mouseup once the popup has been open briefly.
        onMouseUp={(event) => event.stopPropagation()}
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
      <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">
        {props.label}
      </span>
      {props.collapsed ? (
        <span className="text-xs text-muted-foreground tabular-nums">{props.projectCount}</span>
      ) : null}
      <span className="ml-auto flex size-7 shrink-0 items-center justify-center sm:size-6">
        {props.selected ? <CheckIcon className="size-3.5 text-primary" aria-hidden /> : null}
      </span>
    </>
  );
}

/** The project row's "Move to space" button; it opens the menu below itself. */
export function ProjectSpaceButton(props: {
  readonly projectName: string;
  readonly onOpenMenu: (position: { x: number; y: number }, source: ContextMenuSource) => void;
}) {
  const gt = useGT();
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      tabIndex={-1}
      aria-hidden="true"
      title={gt`Move ${{ project: props.projectName }} to a space`}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.preventDefault()}
      onMouseUp={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        props.onOpenMenu({ x: bounds.left, y: bounds.bottom }, contextMenuSourceOf(event));
      }}
    >
      <FolderInputIcon className="size-3.5" />
    </Button>
  );
}
