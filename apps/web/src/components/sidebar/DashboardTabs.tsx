import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import {
  OpenBotDashboardPageIcon as OpenBotDashboardPageIconSchema,
  type OpenBotDashboardPageIcon,
  type OpenBotDashboardPageSummary,
} from "@t3tools/contracts/openbotDashboardPages";
import { T, useGT } from "gt-react";
import {
  BarChart3Icon,
  BookOpenIcon,
  BrainIcon,
  BriefcaseIcon,
  CalendarIcon,
  CheckIcon,
  Code2Icon,
  CreditCardIcon,
  GiftIcon,
  GlobeIcon,
  LayoutGridIcon,
  LifeBuoyIcon,
  MailIcon,
  MegaphoneIcon,
  PaletteIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldIcon,
  StarIcon,
  StoreIcon,
  SunIcon,
  WorkflowIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useState,
} from "react";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { PanelTabCloseButton } from "../ui/panel-tab-close-button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const DASHBOARD_CARDS_VIEW = ":cards";

const TABS_STORAGE_PREFIX = "openbot:dashboard-tabs:";
const SELECTED_STORAGE_PREFIX = "openbot:dashboard-page:";
const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];

const PAGE_ICON_COMPONENTS: Readonly<Record<OpenBotDashboardPageIcon, LucideIcon>> = {
  megaphone: MegaphoneIcon,
  chart: BarChart3Icon,
  lifebuoy: LifeBuoyIcon,
  search: SearchIcon,
  briefcase: BriefcaseIcon,
  code: Code2Icon,
  globe: GlobeIcon,
  mail: MailIcon,
  calendar: CalendarIcon,
  gift: GiftIcon,
  palette: PaletteIcon,
  brain: BrainIcon,
  book: BookOpenIcon,
  sparkles: SunIcon,
  star: StarIcon,
  zap: ZapIcon,
  shield: ShieldIcon,
  store: StoreIcon,
  workflow: WorkflowIcon,
  card: CreditCardIcon,
};

export const PAGE_ICON_OPTIONS: ReadonlyArray<OpenBotDashboardPageIcon> =
  OpenBotDashboardPageIconSchema.literals;

export function DashboardPageGlyph({
  icon,
  className = "size-4 shrink-0",
}: {
  readonly icon?: OpenBotDashboardPageIcon | undefined;
  readonly className?: string;
}) {
  const Icon = icon ? PAGE_ICON_COMPONENTS[icon] : LayoutGridIcon;
  return <Icon className={className} aria-hidden />;
}

export function activeDashboardPageId(
  pages: readonly OpenBotDashboardPageSummary[],
  hasCards: boolean,
  selected: string | null,
  mainPageId: string | null = null,
): string | null {
  const known = (pageId: string | null) =>
    pageId !== null && pages.some((page) => page.id === pageId);
  if (known(selected)) return selected;
  if (selected === DASHBOARD_CARDS_VIEW && hasCards) return null;
  if (known(mainPageId)) return mainPageId;
  if (hasCards || pages.length === 0) return null;
  return pages[0]?.id ?? null;
}

export function readPersistedDashboardTabs(scopeId: string): readonly string[] {
  try {
    const raw = localStorage.getItem(`${TABS_STORAGE_PREFIX}${scopeId}`);
    if (!raw) return [];
    const seen = new Set<string>();
    const views: string[] = [];
    for (const entry of raw.split("\n")) {
      if (entry === "" || seen.has(entry)) continue;
      seen.add(entry);
      views.push(entry);
    }
    return views;
  } catch {
    return [];
  }
}

export function writePersistedDashboardTabs(scopeId: string, views: readonly string[]): void {
  try {
    localStorage.setItem(`${TABS_STORAGE_PREFIX}${scopeId}`, views.join("\n"));
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

export function readPersistedDashboardView(scopeId: string): string | null {
  try {
    return localStorage.getItem(`${SELECTED_STORAGE_PREFIX}${scopeId}`) || null;
  } catch {
    return null;
  }
}

export function writePersistedDashboardView(scopeId: string, view: string | null): void {
  try {
    if (view === null) localStorage.removeItem(`${SELECTED_STORAGE_PREFIX}${scopeId}`);
    else localStorage.setItem(`${SELECTED_STORAGE_PREFIX}${scopeId}`, view);
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

export function reconcileDashboardTabs(
  stored: readonly string[],
  knownViews: readonly string[],
  activeView: string,
): readonly string[] {
  const knownSet = new Set(knownViews);
  const seen = new Set<string>();
  const shown: string[] = [];
  for (const view of stored) {
    if (!knownSet.has(view) || seen.has(view)) continue;
    seen.add(view);
    shown.push(view);
  }
  if (knownSet.has(activeView) && !seen.has(activeView)) {
    shown.push(activeView);
  }
  return shown;
}

export function closeDashboardTab(
  views: readonly string[],
  target: string,
  activeView: string,
): { readonly views: readonly string[]; readonly nextActive: string } | null {
  const index = views.indexOf(target);
  if (index < 0) return null;
  const rest = views.filter((entry) => entry !== target);
  if (rest.length === 0) return null;
  const nextActive =
    activeView === target ? (rest[index] ?? rest[index - 1] ?? rest[0]!) : activeView;
  return { views: rest, nextActive };
}

export function closeOtherDashboardTabs(
  views: readonly string[],
  target: string,
): { readonly views: readonly string[]; readonly nextActive: string } | null {
  if (!views.includes(target)) return null;
  return { views: [target], nextActive: target };
}

export function closeLeftDashboardTabs(
  views: readonly string[],
  target: string,
  activeView: string,
): { readonly views: readonly string[]; readonly nextActive: string } | null {
  const index = views.indexOf(target);
  if (index <= 0) return null;
  const rest = views.slice(index);
  return { views: rest, nextActive: rest.includes(activeView) ? activeView : target };
}

export function closeRightDashboardTabs(
  views: readonly string[],
  target: string,
  activeView: string,
): { readonly views: readonly string[]; readonly nextActive: string } | null {
  const index = views.indexOf(target);
  if (index < 0 || index >= views.length - 1) return null;
  const rest = views.slice(0, index + 1);
  return { views: rest, nextActive: rest.includes(activeView) ? activeView : target };
}

export function moveDashboardTab(
  views: readonly string[],
  target: string,
  toIndex: number,
): readonly string[] {
  if (!views.includes(target)) return views;
  const rest = views.filter((entry) => entry !== target);
  const clamped = Math.max(0, Math.min(toIndex, rest.length));
  rest.splice(clamped, 0, target);
  return rest;
}

export interface DashboardPageTabsControl {
  readonly ids: readonly string[];
  readonly onClose: (view: string) => void;
  readonly onCloseOthers: (view: string) => void;
  readonly onCloseLeft: (view: string) => void;
  readonly onCloseRight: (view: string) => void;
  readonly onMove: (view: string, index: number) => void;
}

export function useDashboardTabs(input: {
  readonly scopeId: string;
  readonly activeView: string;
  readonly knownViews: readonly string[];
  readonly onSelect: (view: string) => void;
}): DashboardPageTabsControl {
  const { scopeId, activeView, knownViews, onSelect } = input;
  const [prevScopeId, setPrevScopeId] = useState(scopeId);
  const [stored, setStored] = useState<readonly string[]>(() =>
    readPersistedDashboardTabs(scopeId),
  );
  if (scopeId !== prevScopeId) {
    setPrevScopeId(scopeId);
    setStored(readPersistedDashboardTabs(scopeId));
  }

  const shown = reconcileDashboardTabs(stored, knownViews, activeView);
  const shownSignature = shown.join("\n");
  const shouldPersistShown = knownViews.includes(activeView) && !stored.includes(activeView);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist newly activated dashboard view into per-scope localStorage tab strip.
  useEffect(() => {
    if (!shouldPersistShown) return;
    writePersistedDashboardTabs(scopeId, shownSignature === "" ? [] : shownSignature.split("\n"));
  }, [scopeId, shouldPersistShown, shownSignature]);

  const commit = (
    next: { readonly views: readonly string[]; readonly nextActive: string } | null,
  ) => {
    if (!next) return;
    setStored(next.views);
    writePersistedDashboardTabs(scopeId, next.views);
    if (next.nextActive !== activeView) {
      onSelect(next.nextActive);
    }
  };

  return {
    ids: shown,
    onClose: (view) => commit(closeDashboardTab(shown, view, activeView)),
    onCloseOthers: (view) => commit(closeOtherDashboardTabs(shown, view)),
    onCloseLeft: (view) => commit(closeLeftDashboardTabs(shown, view, activeView)),
    onCloseRight: (view) => commit(closeRightDashboardTabs(shown, view, activeView)),
    onMove: (view, index) => {
      const next = moveDashboardTab(shown, view, index);
      setStored(next);
      writePersistedDashboardTabs(scopeId, next);
    },
  };
}

interface DashboardTabEntry {
  readonly id: string;
  readonly title: string;
  readonly page: OpenBotDashboardPageSummary | null;
}

type TabMenuAction = "rename" | "close" | "close-others" | "close-left" | "close-right";

function preventMiddleButtonDefault(event: ReactMouseEvent) {
  if (event.button === 1) {
    event.preventDefault();
  }
}

function SortableDashboardTab({
  entry,
  tabCount,
  isActive,
  isMain,
  canRename,
  onSelect,
  onClose,
  onMoveBy,
  onNavigateBy,
  onContextMenu,
}: {
  readonly entry: DashboardTabEntry;
  readonly tabCount: number;
  readonly isActive: boolean;
  readonly isMain: boolean;
  readonly canRename: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly onMoveBy: (delta: -1 | 1) => void;
  readonly onNavigateBy: (delta: -1 | 1) => void;
  readonly onContextMenu: (event: ReactMouseEvent) => void;
}) {
  const gt = useGT();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id,
    disabled: tabCount < 2,
  });
  const translate = CSS.Translate.toString(transform);
  const canClose = tabCount > 1;

  const icon = entry.page ? (
    <DashboardPageGlyph icon={entry.page.icon} className="size-3.5 shrink-0" />
  ) : (
    <LayoutGridIcon className="size-3.5 shrink-0" aria-hidden />
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    openContextMenuFromKeyboard(event);
    if (event.defaultPrevented) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect();
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && canClose) {
      event.preventDefault();
      onClose();
      return;
    }
    if (
      event.altKey &&
      event.shiftKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      event.preventDefault();
      onMoveBy(event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onNavigateBy(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onNavigateBy(1);
      }
    }
  };

  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      role="tab"
      tabIndex={isActive ? 0 : -1}
      aria-selected={isActive}
      data-dashboard-tab-id={entry.id}
      style={
        translate || transition
          ? {
              transform: translate,
              transition,
            }
          : undefined
      }
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button")) return;
        onSelect();
      }}
      onMouseDown={preventMiddleButtonDefault}
      onMouseUp={preventMiddleButtonDefault}
      onAuxClick={(event) => {
        if (event.button === 1 && canClose) {
          event.preventDefault();
          onClose();
        }
      }}
      onContextMenu={onContextMenu}
      onKeyDown={handleKeyDown}
      className={cn(
        "group/tab relative flex h-8 max-w-52 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-lg border px-2 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        isActive
          ? "border-border bg-accent text-foreground shadow-2xs"
          : "border-transparent bg-muted/40 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        isDragging && "z-10 opacity-85 shadow-sm",
      )}
    >
      {canClose ? (
        <PanelTabCloseButton label={gt`Close tab ${{ title: entry.title }}`} onClick={onClose}>
          {icon}
        </PanelTabCloseButton>
      ) : (
        <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
      )}
      <span className="min-w-0 flex-1 truncate font-medium">{entry.title}</span>
      {entry.page?.nextRefreshAt ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex shrink-0 text-muted-foreground">
                <RefreshCwIcon className="size-3" aria-label={gt`Refreshes on a schedule`} />
              </span>
            }
          />
          <TooltipPopup>
            <T>Refreshes on a schedule</T>
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {isMain ? <StarIcon className="size-3 shrink-0 text-info-foreground" aria-hidden /> : null}
      {entry.page?.publicUrl ? (
        <GlobeIcon className="size-3 shrink-0 text-success-foreground" aria-hidden />
      ) : null}
      {canRename && isActive && entry.page ? (
        <span className="sr-only">
          <T>Right-click tab for options</T>
        </span>
      ) : null}
    </div>
  );
}

export interface DashboardTabsProps {
  readonly pages: readonly OpenBotDashboardPageSummary[];
  readonly mainPageId: string | null;
  readonly activeView: string;
  readonly showCards: boolean;
  readonly control: DashboardPageTabsControl;
  readonly onSelect: (view: string) => void;
  readonly canRename?: boolean;
  readonly onRenamePage?: (page: OpenBotDashboardPageSummary) => void;
}

export function DashboardTabs({
  pages,
  mainPageId,
  activeView,
  showCards,
  control,
  onSelect,
  canRename = false,
  onRenamePage,
}: DashboardTabsProps) {
  const gt = useGT();
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  const cardsTitle = gt`Cards`;
  const resolveEntry = (view: string): DashboardTabEntry | null => {
    if (view === DASHBOARD_CARDS_VIEW) {
      return showCards ? { id: view, title: cardsTitle, page: null } : null;
    }
    const page = pages.find((entry) => entry.id === view);
    return page ? { id: page.id, title: page.title, page } : null;
  };

  const viewIds = control.ids.includes(activeView) ? control.ids : [...control.ids, activeView];
  const tabs: DashboardTabEntry[] = [];
  for (const view of viewIds) {
    const entry = resolveEntry(view);
    if (entry) tabs.push(entry);
  }
  const tabIds = tabs.map((tab) => tab.id);

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    const activeId = String(active.id);
    const overId = String(over.id);
    if (activeId === overId) return;
    const targetIndex = tabIds.indexOf(overId);
    if (targetIndex >= 0) {
      control.onMove(activeId, targetIndex);
    }
  };

  const openTabContextMenu = async (
    event: ReactMouseEvent,
    entry: DashboardTabEntry,
    index: number,
  ) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const hasOthers = tabs.length > 1;
    const hasLeft = index > 0;
    const hasRight = index < tabs.length - 1;
    const renameablePage = canRename && onRenamePage && entry.page ? entry.page : null;

    const items: ContextMenuItem<TabMenuAction>[] = [
      ...(renameablePage ? [{ id: "rename" as const, label: gt`Rename`, icon: "pencil" }] : []),
      {
        id: "close",
        label: gt`Close tab`,
        disabled: !hasOthers,
        separatorBefore: renameablePage !== null,
      },
      {
        id: "close-others",
        label: gt`Close other tabs`,
        disabled: !hasOthers,
      },
      {
        id: "close-left",
        label: gt`Close tabs to the left`,
        disabled: !hasLeft,
      },
      {
        id: "close-right",
        label: gt`Close tabs to the right`,
        disabled: !hasRight,
      },
    ];

    const choice = await api.contextMenu
      .show(items, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event))
      .catch(() => null);
    if (!choice) return;
    switch (choice) {
      case "rename":
        if (renameablePage) onRenamePage?.(renameablePage);
        return;
      case "close":
        control.onClose(entry.id);
        return;
      case "close-others":
        control.onCloseOthers(entry.id);
        return;
      case "close-left":
        control.onCloseLeft(entry.id);
        return;
      case "close-right":
        control.onCloseRight(entry.id);
        return;
    }
  };

  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-1"
      data-single={tabs.length < 2 ? "" : undefined}
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={TAB_DRAG_MODIFIERS}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={tabIds} strategy={horizontalListSortingStrategy}>
          <div
            role="tablist"
            aria-label={gt`Open dashboard pages`}
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5"
          >
            {tabs.map((entry, index) => (
              <SortableDashboardTab
                key={entry.id}
                entry={entry}
                tabCount={tabs.length}
                isActive={entry.id === activeView}
                isMain={entry.page !== null && entry.page.id === mainPageId}
                canRename={canRename && onRenamePage !== undefined}
                onSelect={() => onSelect(entry.id)}
                onClose={() => control.onClose(entry.id)}
                onMoveBy={(delta) => {
                  const nextIndex = index + delta;
                  if (nextIndex >= 0 && nextIndex < tabs.length) {
                    control.onMove(entry.id, nextIndex);
                  }
                }}
                onNavigateBy={(delta) => {
                  const nextTab = tabs[(index + delta + tabs.length) % tabs.length];
                  if (nextTab) onSelect(nextTab.id);
                }}
                onContextMenu={(event) => void openTabContextMenu(event, entry, index)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      <DashboardPagesSwitcher
        pages={pages}
        mainPageId={mainPageId}
        openViews={tabIds}
        showCards={showCards}
        onSelect={onSelect}
      />
    </div>
  );
}

function DashboardPagesSwitcher({
  pages,
  mainPageId,
  openViews,
  showCards,
  onSelect,
}: {
  readonly pages: readonly OpenBotDashboardPageSummary[];
  readonly mainPageId: string | null;
  readonly openViews: readonly string[];
  readonly showCards: boolean;
  readonly onSelect: (view: string) => void;
}) {
  const gt = useGT();
  const mainPage = pages.find((page) => page.id === mainPageId);
  const orderedPages = mainPage ? [mainPage, ...pages.filter((page) => page !== mainPage)] : pages;
  const openSet = new Set(openViews);

  return (
    <div className="shrink-0">
      <Menu>
        <MenuTrigger
          render={
            <Button type="button" variant="ghost" size="icon-xs" aria-label={gt`Open a page`}>
              <PlusIcon aria-hidden />
            </Button>
          }
        />
        <MenuPopup align="start" aria-label={gt`Dashboard pages`}>
          {orderedPages.map((page) => {
            const isOpen = openSet.has(page.id);
            const isMain = page.id === mainPageId;
            return (
              <MenuItem key={page.id} onClick={() => onSelect(page.id)}>
                <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
                  {isOpen ? <CheckIcon className="size-3.5" /> : null}
                </span>
                <DashboardPageGlyph icon={page.icon} className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{page.title}</span>
                {page.nextRefreshAt ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="inline-flex shrink-0 text-muted-foreground">
                          <RefreshCwIcon
                            className="size-3.5"
                            aria-label={gt`Refreshes on a schedule`}
                          />
                        </span>
                      }
                    />
                    <TooltipPopup>
                      <T>Refreshes on a schedule</T>
                    </TooltipPopup>
                  </Tooltip>
                ) : null}
                {isMain ? (
                  <Badge variant="info" size="sm">
                    <T>Main</T>
                  </Badge>
                ) : null}
              </MenuItem>
            );
          })}
          {showCards ? (
            <>
              {orderedPages.length > 0 ? <MenuSeparator /> : null}
              <MenuItem onClick={() => onSelect(DASHBOARD_CARDS_VIEW)}>
                <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
                  {openSet.has(DASHBOARD_CARDS_VIEW) ? <CheckIcon className="size-3.5" /> : null}
                </span>
                <LayoutGridIcon className="size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  <T>Cards</T>
                </span>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );
}
