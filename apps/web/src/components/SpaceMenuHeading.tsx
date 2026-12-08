import { ChevronDownIcon, ChevronRightIcon, FoldersIcon } from "lucide-react";

import { MenuItem } from "./ui/menu";

/** A space's heading inside a filter menu; it folds the space's projects, like the picker. */
export function SpaceMenuHeading(props: {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <MenuItem closeOnClick={false} aria-expanded={!props.collapsed} onClick={props.onToggle}>
      <FoldersIcon />
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{props.count}</span>
      {props.collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
    </MenuItem>
  );
}
