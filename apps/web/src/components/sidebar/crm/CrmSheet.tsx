import { T, useGT, useLocale, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  EyeIcon,
  EyeOffIcon,
  FilterIcon,
  LockIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import { useOwnerWindow } from "../../../lib/ownerWindow";
import { cn } from "../../../lib/utils";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import type { CrmPrivateField } from "./crmHelpers";
import {
  COLUMN_MAX_WIDTH,
  COLUMN_MIN_WIDTH,
  filterCount,
  parseNumber,
  type SheetColumn,
  type SheetRange,
  type SheetSort,
  type SheetSortKind,
} from "./crmSheetModel";

export interface SheetActionConfig<R, C> {
  readonly label: string;
  readonly width: number;
  readonly Component: ComponentType<{ readonly row: R; readonly context: C }>;
}

export interface SheetPick<R> {
  readonly ids: readonly string[];
  readonly label: (row: R) => string;
  readonly onChange: (ids: readonly string[]) => void;
}

interface ColumnDragState {
  readonly id: string;
  readonly offset: number;
  readonly target: string | null;
  readonly after: boolean;
  readonly lineLeft: number | null;
}

const INDEX_WIDTH = 44;
const DRAG_START_PX = 4;

function sortOptionLabels(kind: SheetSortKind, gt: ReturnType<typeof useGT>): [string, string] {
  switch (kind) {
    case "date":
      return [gt`Earliest first`, gt`Latest first`];
    case "number":
      return [gt`Low to high`, gt`High to low`];
    case "text":
      return [gt`A to Z`, gt`Z to A`];
  }
}

function SheetHead<R>({
  column,
  width,
  sort,
  first,
  second,
  last,
  onSort,
  onHide,
  onMove,
  onWidth,
  isPrivate,
  canManagePrivate,
  onPrivate,
  onStartDrag,
  dragOffset,
}: {
  readonly column: SheetColumn<R>;
  readonly width: number;
  readonly sort: SheetSort | null;
  readonly first: boolean;
  readonly second: boolean;
  readonly last: boolean;
  readonly onSort: (sort: SheetSort | null) => void;
  readonly onHide: (id: string) => void;
  readonly onMove: (step: -1 | 1) => void;
  readonly onWidth: (width: number | null) => void;
  readonly isPrivate: boolean;
  readonly canManagePrivate: boolean;
  readonly onPrivate: ((on: boolean) => void) | undefined;
  readonly onStartDrag: (event: ReactPointerEvent<HTMLElement>, click: () => void) => void;
  readonly dragOffset: number | null;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const [menuOpen, setMenuOpen] = useState(false);

  const active = sort?.column === column.id;
  const order = !active ? "none" : sort.descending ? "descending" : "ascending";
  const [ascLabel, descLabel] = sortOptionLabels(column.sort?.kind ?? "text", gt);

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = width;

    const onMovePointer = (moveEvent: PointerEvent) => {
      const next = Math.min(
        COLUMN_MAX_WIDTH,
        Math.max(COLUMN_MIN_WIDTH, Math.round(startWidth + (moveEvent.clientX - startX))),
      );
      onWidth(next);
    };
    const onStop = () => {
      ownerWindow.removeEventListener("pointermove", onMovePointer);
      ownerWindow.removeEventListener("pointerup", onStop);
      ownerWindow.removeEventListener("pointercancel", onStop);
    };

    ownerWindow.addEventListener("pointermove", onMovePointer);
    ownerWindow.addEventListener("pointerup", onStop);
    ownerWindow.addEventListener("pointercancel", onStop);
  };

  return (
    <th
      scope="col"
      data-column={column.id}
      aria-sort={active ? order : undefined}
      style={{
        width: `${width}px`,
        transform: dragOffset === null ? undefined : `translateX(${dragOffset}px)`,
      }}
      className={cn(
        "relative border-b border-r border-border/70 bg-muted/40 px-1.5 py-1 text-left align-middle select-none last:border-r-0",
        dragOffset !== null && "z-20 bg-muted shadow-sm",
      )}
    >
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuTrigger
          render={
            <button
              type="button"
              onPointerDown={(event) => {
                if (first || event.button !== 0 || event.pointerType === "touch") return;
                event.stopPropagation();
                onStartDrag(event, () => setMenuOpen((prev) => !prev));
              }}
              onClick={(event) => {
                if (!first) {
                  // Drag handler triggers toggle on click without drag.
                  event.preventDefault();
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuOpen(true);
              }}
              className={cn(
                "flex h-7 w-full items-center gap-1 rounded px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                column.numeric && "flex-row-reverse",
                !first && "cursor-grab active:cursor-grabbing",
              )}
            >
              <span className="truncate">{column.label}</span>
              {isPrivate ? (
                <LockIcon
                  className="size-3 shrink-0 text-warning-foreground"
                  aria-label={gt`Hidden from bots`}
                />
              ) : null}
              {order === "ascending" ? (
                <ArrowUpIcon className="size-3 shrink-0 text-foreground" aria-hidden="true" />
              ) : null}
              {order === "descending" ? (
                <ArrowDownIcon className="size-3 shrink-0 text-foreground" aria-hidden="true" />
              ) : null}
            </button>
          }
        />
        <MenuPopup align="start">
          {column.sort ? (
            <MenuRadioGroup
              value={order}
              onValueChange={(value) => {
                if (value === "none") onSort(null);
                else if (value === "ascending" || value === "descending") {
                  onSort({ column: column.id, descending: value === "descending" });
                }
              }}
            >
              <MenuRadioItem value="ascending">
                <span className="flex items-center justify-between gap-2">
                  <span>{ascLabel}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
              <MenuRadioItem value="descending">
                <span className="flex items-center justify-between gap-2">
                  <span>{descLabel}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
              <MenuRadioItem value="none">
                <span className="flex items-center justify-between gap-2">
                  <span>
                    <T>No sort</T>
                  </span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            </MenuRadioGroup>
          ) : null}
          {!first ? (
            <>
              {column.sort ? <MenuSeparator /> : null}
              <MenuItem disabled={second} onClick={() => onMove(-1)}>
                <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
                <T>Move left</T>
              </MenuItem>
              <MenuItem disabled={last} onClick={() => onMove(1)}>
                <ArrowRightIcon className="size-3.5" aria-hidden="true" />
                <T>Move right</T>
              </MenuItem>
              <MenuItem onClick={() => onHide(column.id)}>
                <EyeOffIcon className="size-3.5" aria-hidden="true" />
                <T>Hide column</T>
              </MenuItem>
            </>
          ) : null}
          {onPrivate ? (
            <>
              {column.sort || !first ? <MenuSeparator /> : null}
              <MenuCheckboxItem
                checked={isPrivate}
                disabled={!canManagePrivate}
                onCheckedChange={(checked) => onPrivate(checked)}
              >
                <T>Hide from bots</T>
              </MenuCheckboxItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={gt`Resize ${{ column: column.label }} column`}
        onPointerDown={beginResize}
        onDoubleClick={() => onWidth(null)}
        className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize hover:bg-primary/40"
      />
    </th>
  );
}

function FindCell({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}) {
  const gt = useGT();
  return (
    <Input
      size="sm"
      type="search"
      aria-label={gt`Filter ${{ column: label }}`}
      placeholder={gt`Filter…`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || value === "") return;
        event.preventDefault();
        event.stopPropagation();
        onChange("");
      }}
    />
  );
}

function RangeCell({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: SheetRange | undefined;
  readonly onChange: (range: SheetRange | null) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [minText, setMinText] = useState("");
  const [maxText, setMaxText] = useState("");

  const formatNum = (num: number) =>
    new Intl.NumberFormat(locale === "en" ? "en-US" : locale).format(num);

  const low = value?.min ?? null;
  const high = value?.max ?? null;
  const summary =
    low !== null && high !== null
      ? gt`${{ min: formatNum(low) }} – ${{ max: formatNum(high) }}`
      : low !== null
        ? gt`≥ ${{ min: formatNum(low) }}`
        : high !== null
          ? gt`≤ ${{ max: formatNum(high) }}`
          : null;

  const isInvalid = (text: string) => text.trim() !== "" && parseNumber(text) === null;

  const commit = (nextMin: string, nextMax: string) => {
    const parsedMin = parseNumber(nextMin);
    const parsedMax = parseNumber(nextMax);
    onChange(parsedMin === null && parsedMax === null ? null : { min: parsedMin, max: parsedMax });
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setMinText(low === null ? "" : String(low));
          setMaxText(high === null ? "" : String(high));
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={gt`Filter ${{ column: label }} range`}
            className={cn(
              "flex h-7 w-full items-center truncate rounded-md border border-input bg-background px-2 text-xs tabular-nums transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
              summary === null ? "text-muted-foreground" : "font-medium text-foreground",
            )}
          >
            {summary ?? gt`Any`}
          </button>
        }
      />
      <PopoverPopup align="start" className="w-52">
        <div className="space-y-2.5 p-1">
          <div className="space-y-1">
            <label className="block text-2xs font-medium text-muted-foreground">
              <T>Min</T>
            </label>
            <Input
              size="sm"
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={isInvalid(minText)}
              value={minText}
              onChange={(event) => {
                setMinText(event.target.value);
                commit(event.target.value, maxText);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  setOpen(false);
                }
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-2xs font-medium text-muted-foreground">
              <T>Max</T>
            </label>
            <Input
              size="sm"
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={isInvalid(maxText)}
              value={maxText}
              onChange={(event) => {
                setMaxText(event.target.value);
                commit(minText, event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  setOpen(false);
                }
              }}
            />
          </div>
          {value ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              <XIcon className="size-3" aria-hidden="true" />
              <T>Clear range</T>
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function CrmSheet<R, C>({
  label,
  columns,
  rows,
  rowId,
  cellContext,
  CellComponent,
  sort,
  widths,
  onSort,
  onHide,
  onMove,
  onPlace,
  onWidth,
  onOpen,
  current,
  isPrivate,
  canManagePrivate,
  onPrivate,
  find,
  range,
  onFind,
  onRange,
  onClearFilters,
  empty,
  pick,
  action,
}: {
  readonly label: string;
  readonly columns: readonly SheetColumn<R>[];
  readonly rows: readonly R[];
  readonly rowId: (row: R) => string;
  readonly cellContext: C;
  readonly CellComponent: ComponentType<{
    readonly row: R;
    readonly columnId: string;
    readonly context: C;
  }>;
  readonly sort: SheetSort | null;
  readonly widths: Readonly<Record<string, number>>;
  readonly onSort: (sort: SheetSort | null) => void;
  readonly onHide: (id: string) => void;
  readonly onMove: (id: string, step: -1 | 1) => void;
  readonly onPlace: (id: string, target: string, after: boolean) => void;
  readonly onWidth: (id: string, width: number | null) => void;
  readonly onOpen: (id: string) => void;
  readonly current: (row: R) => boolean;
  readonly isPrivate: (field: CrmPrivateField) => boolean;
  readonly canManagePrivate: boolean;
  readonly onPrivate: (field: CrmPrivateField, on: boolean) => void;
  readonly find: Readonly<Record<string, string>>;
  readonly range: Readonly<Record<string, SheetRange>>;
  readonly onFind: (id: string, text: string) => void;
  readonly onRange: (id: string, range: SheetRange | null) => void;
  readonly onClearFilters: () => void;
  readonly empty: ReactNode;
  readonly pick?: SheetPick<R>;
  readonly action?: SheetActionConfig<R, C>;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<ColumnDragState | null>(null);

  const columnWidth = (column: SheetColumn<R>) => widths[column.id] ?? column.width;
  const totalWidth =
    INDEX_WIDTH +
    columns.reduce((sum, column) => sum + columnWidth(column), 0) +
    (action?.width ?? 0);

  const pickedSet = new Set(pick?.ids ?? []);
  const allPicked = rows.length > 0 && rows.every((row) => pickedSet.has(rowId(row)));
  const hasFilters = filterCount(columns, find, range) > 0;

  const togglePick = (row: R, checked: boolean) => {
    if (!pick) return;
    const id = rowId(row);
    const next = checked
      ? [...pick.ids.filter((item) => item !== id), id]
      : pick.ids.filter((item) => item !== id);
    pick.onChange(next);
  };

  const startColumnDrag = (
    columnId: string,
    event: ReactPointerEvent<HTMLElement>,
    onClickWithoutDrag: () => void,
  ) => {
    const box = scrollerRef.current;
    if (!box) return;
    const startX = event.clientX;
    const startScroll = box.scrollLeft;
    let moving = false;
    let latest: ColumnDragState | null = null;

    const computeState = (clientX: number): ColumnDragState => {
      const offset = clientX - startX + box.scrollLeft - startScroll;
      const heads = [...box.querySelectorAll<HTMLElement>("thead th[data-column]")];
      const others = heads.slice(1);
      const getRect = (head: HTMLElement) => {
        const rect = head.getBoundingClientRect();
        const shift =
          head.dataset.column === columnId
            ? new DOMMatrixReadOnly(ownerWindow.getComputedStyle(head).transform).m41
            : 0;
        return { left: rect.left - shift, right: rect.right - shift };
      };
      let target: HTMLElement | undefined;
      let after = false;
      for (const head of others) {
        const rect = getRect(head);
        if (clientX >= rect.left && clientX < rect.right) {
          target = head;
          after = clientX > (rect.left + rect.right) / 2;
        }
      }
      const firstOther = others[0];
      const lastOther = others.at(-1);
      if (!target && lastOther && clientX >= getRect(lastOther).right) {
        target = lastOther;
        after = true;
      } else if (!target && firstOther && clientX < getRect(firstOther).left) {
        target = firstOther;
        after = false;
      }
      const targetId =
        target && target.dataset.column !== columnId ? (target.dataset.column ?? null) : null;
      const edge = target && targetId ? getRect(target)[after ? "right" : "left"] : null;
      return {
        id: columnId,
        offset,
        target: targetId,
        after,
        lineLeft: edge === null ? null : edge - box.getBoundingClientRect().left + box.scrollLeft,
      };
    };

    const cleanup = () => {
      ownerWindow.removeEventListener("pointermove", onPointerMove, true);
      ownerWindow.removeEventListener("pointerup", onPointerUp, true);
      ownerWindow.removeEventListener("pointercancel", onPointerCancel, true);
      ownerWindow.removeEventListener("keydown", onKeyDown, true);
      setDrag(null);
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (!moving) {
        if (Math.abs(moveEvent.clientX - startX) < DRAG_START_PX) return;
        moving = true;
      }
      latest = computeState(moveEvent.clientX);
      setDrag(latest);
    };

    const onPointerUp = () => {
      const finished = latest;
      cleanup();
      if (!moving) {
        onClickWithoutDrag();
      } else if (finished?.target) {
        onPlace(columnId, finished.target, finished.after);
      }
    };

    const onPointerCancel = () => {
      cleanup();
    };

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cleanup();
    };

    ownerWindow.addEventListener("pointermove", onPointerMove, true);
    ownerWindow.addEventListener("pointerup", onPointerUp, true);
    ownerWindow.addEventListener("pointercancel", onPointerCancel, true);
    ownerWindow.addEventListener("keydown", onKeyDown, true);
  };

  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-card">
      <div ref={scrollerRef} className="scrollbar-gutter-both relative max-h-[34rem] overflow-auto">
        {drag?.lineLeft !== null && drag?.lineLeft !== undefined ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 bg-primary"
            style={{ left: `${drag.lineLeft - 1}px` }}
          />
        ) : null}
        <table
          aria-label={label}
          className="border-separate border-spacing-0 text-xs"
          style={{ width: `${totalWidth}px`, minWidth: "100%" }}
        >
          <colgroup>
            <col style={{ width: `${INDEX_WIDTH}px` }} />
            {columns.map((column) => (
              <col key={column.id} style={{ width: `${columnWidth(column)}px` }} />
            ))}
            {action ? <col style={{ width: `${action.width}px` }} /> : null}
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr>
              <th
                scope="col"
                className="border-b border-r border-border/70 bg-muted/40 px-2 py-1 text-center align-middle"
              >
                {pick ? (
                  <div className="flex items-center justify-center">
                    <Checkbox
                      aria-label={gt`Select all rows`}
                      checked={allPicked}
                      onCheckedChange={(checked) => pick.onChange(checked ? rows.map(rowId) : [])}
                    />
                  </div>
                ) : (
                  <span className="sr-only">
                    <T>Row</T>
                  </span>
                )}
              </th>
              {columns.map((column, index) => (
                <SheetHead
                  key={column.id}
                  column={column}
                  width={columnWidth(column)}
                  sort={sort}
                  first={index === 0}
                  second={index === 1}
                  last={index === columns.length - 1}
                  onSort={onSort}
                  onHide={onHide}
                  onMove={(step) => onMove(column.id, step)}
                  onWidth={(value) => onWidth(column.id, value)}
                  isPrivate={column.field !== undefined && isPrivate(column.field)}
                  canManagePrivate={canManagePrivate}
                  onPrivate={
                    column.field !== undefined ? (on) => onPrivate(column.field!, on) : undefined
                  }
                  onStartDrag={(event, click) => startColumnDrag(column.id, event, click)}
                  dragOffset={drag?.id === column.id ? drag.offset : null}
                />
              ))}
              {action ? (
                <th
                  scope="col"
                  className="border-b border-border/70 bg-muted/40 px-2 py-1 text-right align-middle"
                >
                  <span className="sr-only">{action.label}</span>
                </th>
              ) : null}
            </tr>
            <tr className="bg-muted/20">
              <td className="border-b border-r border-border/70 px-1 py-1 text-center align-middle">
                {hasFilters ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Clear column filters`}
                    onClick={onClearFilters}
                  >
                    <XIcon className="size-3" aria-hidden="true" />
                  </Button>
                ) : (
                  <FilterIcon
                    className="mx-auto size-3 text-muted-foreground/60"
                    aria-hidden="true"
                  />
                )}
              </td>
              {columns.map((column) => (
                <td
                  key={`filter:${column.id}`}
                  className="border-b border-r border-border/70 px-1.5 py-1 align-middle last:border-r-0"
                >
                  {typeof column.filter === "object" ? (
                    <RangeCell
                      label={column.label}
                      value={range[column.id]}
                      onChange={(nextRange) => onRange(column.id, nextRange)}
                    />
                  ) : column.filter !== "none" ? (
                    <FindCell
                      label={column.label}
                      value={find[column.id] ?? ""}
                      onChange={(text) => onFind(column.id, text)}
                    />
                  ) : null}
                </td>
              ))}
              {action ? <td className="border-b border-border/70 px-1 py-1" /> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => {
              const id = rowId(row);
              const isSelectedRow = current(row);
              const isPicked = pickedSet.has(id);
              return (
                <tr
                  key={id}
                  data-row={id}
                  data-state={isSelectedRow || isPicked ? "selected" : undefined}
                  onClick={(event) => {
                    const target = event.target instanceof Element ? event.target : null;
                    if (
                      target?.closest(
                        "button, input, textarea, select, a, [role='checkbox'], [role='combobox'], [data-sheet-interactive]",
                      )
                    ) {
                      return;
                    }
                    onOpen(id);
                  }}
                  className={cn(
                    "group cursor-pointer transition-colors hover:bg-muted/40",
                    (isSelectedRow || isPicked) && "bg-muted/50",
                  )}
                >
                  <td className="border-b border-r border-border/60 px-1.5 py-1.5 text-center align-middle text-muted-foreground tabular-nums">
                    {pick ? (
                      <div className="relative flex items-center justify-center">
                        <span
                          className={cn(
                            "text-2xs transition-opacity",
                            isPicked || pickedSet.size > 0 ? "opacity-0" : "group-hover:opacity-0",
                          )}
                        >
                          {rowIndex + 1}
                        </span>
                        <div
                          className={cn(
                            "absolute inset-0 flex items-center justify-center transition-opacity",
                            isPicked || pickedSet.size > 0
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                          )}
                        >
                          <Checkbox
                            aria-label={gt`Select ${{ name: pick.label(row) }}`}
                            checked={isPicked}
                            onCheckedChange={(checked) => togglePick(row, checked === true)}
                          />
                        </div>
                      </div>
                    ) : (
                      <span className="text-2xs">{rowIndex + 1}</span>
                    )}
                  </td>
                  {columns.map((column) => (
                    <td
                      key={column.id}
                      className={cn(
                        "border-b border-r border-border/60 px-2 py-1.5 align-middle last:border-r-0",
                        column.numeric && "text-right tabular-nums",
                      )}
                    >
                      <CellComponent row={row} columnId={column.id} context={cellContext} />
                    </td>
                  ))}
                  {action ? (
                    <td className="border-b border-border/60 px-1.5 py-1.5 text-right align-middle">
                      <action.Component row={row} context={cellContext} />
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
          {rows.length > 0 ? (
            <tfoot className="sticky bottom-0 z-10 bg-muted/60 font-medium">
              <tr>
                <td className="border-t border-r border-border/70 px-1.5 py-1.5" />
                {columns.map((column) => {
                  const total = column.total?.(rows) ?? null;
                  return (
                    <td
                      key={`total:${column.id}`}
                      className={cn(
                        "border-t border-r border-border/70 px-2 py-1.5 align-middle last:border-r-0",
                        column.numeric && "text-right tabular-nums",
                      )}
                    >
                      {total ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-2xs tracking-wide text-muted-foreground uppercase">
                            {total.label}
                          </span>
                          <span className="truncate text-xs text-foreground tabular-nums">
                            {total.lines.join(" · ")}
                          </span>
                        </div>
                      ) : null}
                    </td>
                  );
                })}
                {action ? <td className="border-t border-border/70 px-1.5 py-1.5" /> : null}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {rows.length === 0 ? <div className="p-6 text-center">{empty}</div> : null}
    </div>
  );
}

export function CrmColumnsMenu<R>({
  columns,
  hidden,
  moved,
  isPrivate,
  onChange,
  onResetOrder,
}: {
  readonly columns: readonly SheetColumn<R>[];
  readonly hidden: readonly string[];
  readonly moved: boolean;
  readonly isPrivate: (field: CrmPrivateField) => boolean;
  readonly onChange: (hidden: readonly string[]) => void;
  readonly onResetOrder: () => void;
}) {
  const toggleable = columns.slice(1);
  const hiddenCount = toggleable.filter((column) => hidden.includes(column.id)).length;

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="outline" size="xs">
            <SlidersHorizontalIcon className="size-3" aria-hidden="true" />
            <T>Columns</T>
            {hiddenCount > 0 ? (
              <Badge variant="secondary" size="sm">
                <T>
                  <Var>{hiddenCount}</Var> hidden
                </T>
              </Badge>
            ) : null}
          </Button>
        }
      />
      <MenuPopup align="end">
        {toggleable.map((column) => {
          const shown = !hidden.includes(column.id);
          const priv = column.field !== undefined && isPrivate(column.field);
          return (
            <MenuCheckboxItem
              key={column.id}
              checked={shown}
              closeOnClick={false}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? hidden.filter((id) => id !== column.id)
                    : [...hidden.filter((id) => id !== column.id), column.id],
                )
              }
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate">{column.label}</span>
                {priv ? (
                  <LockIcon
                    className="size-3 shrink-0 text-warning-foreground"
                    aria-hidden="true"
                  />
                ) : null}
              </span>
            </MenuCheckboxItem>
          );
        })}
        {hiddenCount > 0 || moved ? (
          <>
            <MenuSeparator />
            {hiddenCount > 0 ? (
              <MenuItem onClick={() => onChange([])}>
                <EyeIcon className="size-3.5" aria-hidden="true" />
                <T>Show all columns</T>
              </MenuItem>
            ) : null}
            {moved ? (
              <MenuItem onClick={onResetOrder}>
                <RotateCcwIcon className="size-3.5" aria-hidden="true" />
                <T>Default column order</T>
              </MenuItem>
            ) : null}
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
