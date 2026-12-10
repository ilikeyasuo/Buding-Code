import { ChevronDownIcon, ChevronRightIcon, FoldersIcon } from "lucide-react";

import { ComboboxItem } from "./ui/combobox";
import { MenuItem } from "./ui/menu";

/** A project's space, which project pickers group and fold by. */
export interface SpaceTag {
  readonly key: string;
  readonly label: string;
}

/** A space's heading as an item of a picker's list, so the keyboard reaches it. */
export interface SpaceHeadingItem {
  readonly kind: "space-heading";
  readonly value: string;
  readonly label: string;
  readonly spaceKey: string;
  readonly count: number;
  readonly collapsed: boolean;
}

export function isSpaceHeadingItem(item: object): item is SpaceHeadingItem {
  return "kind" in item && item.kind === "space-heading";
}

/**
 * Puts a heading before each run of items from one space and drops a folded space's items.
 * While searching the list stays flat, as in the sidebar's picker, so every match shows.
 */
export function withSpaceHeadings<Item>(
  items: ReadonlyArray<Item>,
  spaceOf: (item: Item) => SpaceTag | undefined,
  collapsedSpaceKeys: ReadonlyArray<string>,
  searching: boolean,
): Array<Item | SpaceHeadingItem> {
  if (searching) return [...items];
  const result: Array<Item | SpaceHeadingItem> = [];
  let index = 0;
  while (index < items.length) {
    const space = spaceOf(items[index]!);
    if (space === undefined) {
      result.push(items[index]!);
      index += 1;
      continue;
    }
    let end = index;
    while (end < items.length && spaceOf(items[end]!)?.key === space.key) end += 1;
    const collapsed = collapsedSpaceKeys.includes(space.key);
    result.push({
      kind: "space-heading",
      value: `space-heading:${space.key}`,
      label: space.label,
      spaceKey: space.key,
      count: end - index,
      collapsed,
    });
    if (!collapsed) result.push(...items.slice(index, end));
    index = end;
  }
  return result;
}

function SpaceHeadingContent(props: {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
}) {
  return (
    <>
      <FoldersIcon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-sm">{props.label}</span>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{props.count}</span>
      {props.collapsed ? (
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
    </>
  );
}

/** A space heading inside a filter menu; choosing it folds the space and keeps the menu open. */
export function SpaceMenuHeading(props: {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <MenuItem closeOnClick={false} aria-expanded={!props.collapsed} onClick={props.onToggle}>
      <SpaceHeadingContent label={props.label} count={props.count} collapsed={props.collapsed} />
    </MenuItem>
  );
}

/** A space heading inside a combobox; the combobox's change handler folds it on choose. */
export function SpaceComboboxHeading(props: {
  readonly item: SpaceHeadingItem;
  /** A keyed list's value for the heading, instead of the item itself. */
  readonly value?: string;
  /** Position in a virtualized list, which renders only some rows. */
  readonly index?: number;
  readonly setSize?: number;
}) {
  return (
    <ComboboxItem
      hideIndicator
      value={props.value ?? props.item}
      {...(props.index === undefined
        ? {}
        : {
            index: props.index,
            "aria-posinset": props.index + 1,
            "aria-setsize": props.setSize,
          })}
      aria-expanded={!props.item.collapsed}
    >
      <SpaceHeadingContent
        label={props.item.label}
        count={props.item.count}
        collapsed={props.item.collapsed}
      />
    </ComboboxItem>
  );
}
