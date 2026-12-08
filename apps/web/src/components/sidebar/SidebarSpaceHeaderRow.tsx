import type { ContextMenuSource } from "@t3tools/contracts";
import { ChevronDownIcon, ChevronRightIcon, FolderInputIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { Button } from "../ui/button";

/**
 * A space's header inside the project picker, laid out like the picker's project rows.
 * Choosing the row scopes the sidebar to the whole space; the chevron only folds the
 * list, so it must not commit the row.
 */
export function SidebarSpaceHeaderRow(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly projectCount: number;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
}) {
  const gt = useGT();
  const toggleLabel = props.collapsed
    ? gt`Expand ${{ space: props.label }}`
    : gt`Collapse ${{ space: props.label }}`;
  return (
    <>
      {props.icon}
      <span className="min-w-0 truncate text-sm font-medium">{props.label}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {props.collapsed ? (
          <span className="text-xs text-muted-foreground tabular-nums">{props.projectCount}</span>
        ) : null}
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
