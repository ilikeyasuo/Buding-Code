import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  OpenBotDashboardAction,
  OpenBotDashboardCard,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotDashboardPage,
  OpenBotDashboardPageAction,
  OpenBotDashboardPageIcon,
  OpenBotDashboardPageSummary,
} from "@t3tools/contracts/openbotDashboardPages";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  dashboardActions,
  dashboardPrompt,
  dashboardStatus,
} from "@t3tools/shared/openbotDashboard";
import { dashboardChart } from "@t3tools/shared/openbotDashboardChart";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import {
  AppWindowIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  CpuIcon,
  ExternalLinkIcon,
  EyeIcon,
  GlobeIcon,
  LayoutGridIcon,
  LockIcon,
  Maximize2Icon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  Minimize2Icon,
  MinusIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  Share2Icon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useComposerDraftStore } from "../../composerDraftStore";
import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useTheme } from "../../hooks/useTheme";
import { OwnerWindowContext, useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { type OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { readAppliedThemeCss, subscribeThemeCss } from "../../themeCss";
import ChatMarkdown from "../ChatMarkdown";
import { ChatVisualReply } from "../chat/openbot/ChatVisualReply";
import { useBotDirectMessages } from "./botDirectMessages";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { DashboardCustomWidgetsSection } from "./CustomWidgetCard";
import {
  activeDashboardPageId,
  DASHBOARD_CARDS_VIEW,
  DashboardPageGlyph,
  DashboardTabs,
  PAGE_ICON_OPTIONS,
  readPersistedDashboardView,
  useDashboardTabs,
  writePersistedDashboardView,
} from "./DashboardTabs";
import { openOpenBotShareCard } from "./OpenBotShareCard";
import { type BotDashboardTab } from "./OpenBotWorkspaceModalsHost";

type DashboardSectionMode = "dashboard" | "widgets";

export default function BotDashboard({
  environments,
  close,
  initialTab = "cards",
  initialPageId = null,
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
  initialTab?: BotDashboardTab;
  initialPageId?: string | null;
}) {
  const gt = useGT();
  const [section, setSection] = useState<DashboardSectionMode>(
    initialTab === "widgets" && !initialPageId ? "widgets" : "dashboard",
  );
  const [fullscreenTarget, setFullscreenTarget] = useState<{
    readonly environmentId: string;
    readonly pageId: string;
  } | null>(null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && fullscreenTarget === null) close();
      }}
    >
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 pe-10">
            <DialogTitle>
              <T>Dashboard</T>
            </DialogTitle>
            <ToggleGroup
              aria-label={gt`Dashboard view`}
              value={[section]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "dashboard" || value === "widgets") {
                  setSection(value);
                  setFullscreenTarget(null);
                }
              }}
            >
              <Toggle value="dashboard">
                <LayoutGridIcon aria-hidden />
                <T>Dashboard</T>
              </Toggle>
              <Toggle value="widgets">
                <ZapIcon aria-hidden />
                <T>Widgets</T>
              </Toggle>
            </ToggleGroup>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {section === "widgets"
              ? environments.map((environment) => (
                  <DashboardCustomWidgetsSection
                    key={environment.environmentId}
                    environmentId={environment.environmentId}
                    label={environment.label}
                    showLabel={environments.length > 1}
                  />
                ))
              : environments.map((environment) => (
                  <EnvironmentDashboard
                    key={environment.environmentId}
                    environment={environment}
                    showLabel={environments.length > 1}
                    initialTab={initialTab}
                    initialPageId={initialPageId}
                    close={close}
                    fullscreenPageId={
                      fullscreenTarget?.environmentId === environment.environmentId
                        ? fullscreenTarget.pageId
                        : null
                    }
                    onFullscreenPageIdChange={(pageId) =>
                      setFullscreenTarget(
                        pageId ? { environmentId: environment.environmentId, pageId } : null,
                      )
                    }
                  />
                ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function DashboardGrid({
  environment,
  showLabel,
  close,
}: {
  environment: OpenBotEnvironment;
  showLabel: boolean;
  close: () => void;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { resolvedTheme } = useTheme();
  const create = useNewThreadHandler();
  const snapshot = useAtomValue(serverEnvironment.openbotDashboard({ environmentId, input: {} }));
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotDashboard.permissionAtom(environmentId),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotDashboard);
  const [dragging, setDragging] = useState<string | null>(null);
  const [resizingCard, setResizingCard] = useState<{
    readonly cardId: string;
    readonly cols: number;
    readonly rows: number;
  } | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  if (AsyncResult.isFailure(snapshot))
    return <p role="alert">{formatEnvironmentQueryError(snapshot.cause, m)}</p>;
  if (!AsyncResult.isSuccess(snapshot)) return <T>Loading…</T>;
  const cards = snapshot.value.cards;
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots;
  const act = async (input: OpenBotDashboardAction) => {
    if (
      input.type == "remove" &&
      !(await requestConfirmDialog(gt`Remove card?`, { variant: "destructive" }))
    )
      return;
    await change({ environmentId, input });
  };

  const beginCardResize = (
    event: React.PointerEvent<HTMLButtonElement>,
    card: OpenBotDashboardCard,
  ) => {
    if (!canEdit) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const gridWidth = gridRef.current?.clientWidth ?? 800;
    const colUnit = Math.max(120, gridWidth / 4);
    const rowUnit = 156;
    let latestCols = card.cols;
    let latestRows = card.rows;
    setResizingCard({ cardId: card.id, cols: card.cols, rows: card.rows });

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      const nextCols = Math.min(4, Math.max(1, card.cols + Math.round(dx / colUnit)));
      const nextRows = Math.min(4, Math.max(1, card.rows + Math.round(dy / rowUnit)));
      if (nextCols !== latestCols || nextRows !== latestRows) {
        latestCols = nextCols;
        latestRows = nextRows;
        setResizingCard({ cardId: card.id, cols: nextCols, rows: nextRows });
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setResizingCard(null);
      if (latestCols !== card.cols || latestRows !== card.rows) {
        void act({
          type: "resize",
          cardId: card.id,
          cols: latestCols,
          rows: latestRows,
        });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  return (
    <section className="@container">
      <div className="mb-2 flex items-center justify-between gap-2">
        {showLabel ? <h3 className="font-medium">{environment.label}</h3> : <span />}
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() =>
            openOpenBotShareCard({
              kind: "dashboard",
              label: environment.label,
              cardCount: cards.length,
              highlights: cards.slice(0, 4).map((card) => card.title),
            })
          }
        >
          <Share2Icon className="size-3.5" aria-hidden />
          <T>Share card</T>
        </Button>
      </div>
      {!cards.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          <T>Ask a bot to add a number, note or chart to your dashboard.</T>
        </p>
      ) : null}
      <div
        ref={gridRef}
        className="grid auto-rows-[9rem] grid-cols-1 gap-3 @md:grid-cols-2 @3xl:grid-cols-4"
      >
        {cards.map((card) => {
          const bot = bots?.find((bot) => bot.id == card.agentId);
          const previewSize = resizingCard?.cardId === card.id ? resizingCard : null;
          const displayCols = previewSize?.cols ?? card.cols;
          const displayRows = previewSize?.rows ?? card.rows;
          const ask = async () => {
            if (!bot) return;
            const draft = await create(scopeProjectRef(environmentId, bot.projectId), {
              prompt: dashboardPrompt(card, m),
            });
            if (draft) close();
          };
          return (
            <article
              key={card.id}
              className={cn(
                "relative flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 @md:col-span-(--medium) @3xl:col-span-(--wide)",
                previewSize && "ring-2 ring-primary/60",
              )}
              style={
                {
                  gridRow: "span " + displayRows,
                  "--medium": Math.min(2, displayCols),
                  "--wide": displayCols,
                } as React.CSSProperties
              }
              onDragOver={(event) => {
                if (dragging && dragging != card.id) event.preventDefault();
              }}
              onDrop={(event) => {
                if (!dragging || dragging == card.id) return;
                event.preventDefault();
                void act({ type: "move", cardId: dragging, beforeCardId: card.id });
                setDragging(null);
              }}
            >
              <header
                className="flex items-center gap-2"
                draggable={canEdit}
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", card.id);
                  setDragging(card.id);
                }}
                onDragEnd={() => setDragging(null)}
              >
                <h4 className="min-w-0 flex-1 truncate text-sm font-medium">
                  {card.request ? (
                    <Tooltip>
                      <TooltipTrigger render={<span />}>{card.title}</TooltipTrigger>
                      <TooltipPopup>{card.request}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    card.title
                  )}
                </h4>
                {canEdit ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button variant="ghost" size="icon-xs" aria-label={card.title}>
                          <MoreHorizontalIcon aria-hidden />
                        </Button>
                      }
                    />
                    <MenuPopup align="end">
                      {bot ? (
                        <MenuItem onClick={() => void ask()}>
                          <T>Ask bot to update</T>
                        </MenuItem>
                      ) : null}
                      {dashboardActions(cards, card, m).map(({ label, input }) => (
                        <MenuItem key={label} onClick={() => void act(input)}>
                          {label}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </header>
              <DashboardBody card={card} locale={locale} dark={resolvedTheme == "dark"} />
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">{bot?.name}</span>
                <span className={card.refresh?.failure ? "text-destructive" : undefined}>
                  {previewSize ? `${displayCols}×${displayRows}` : dashboardStatus(card, m, locale)}
                </span>
              </div>
              {canEdit ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={gt`Drag corner to resize ${{ title: card.title }}`}
                        onPointerDown={(event) => beginCardResize(event, card)}
                        className="absolute right-1 bottom-1 flex size-4 cursor-nwse-resize items-end justify-end rounded-br text-muted-foreground/50 transition-colors hover:text-foreground"
                      >
                        <svg className="size-3" viewBox="0 0 12 12" aria-hidden="true">
                          <path
                            d="M4 11L11 4M8 11L11 8"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                          />
                        </svg>
                      </button>
                    }
                  />
                  <TooltipPopup>
                    {gt`Drag to resize (${{ cols: displayCols }}×${{ rows: displayRows }})`}
                  </TooltipPopup>
                </Tooltip>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}

const TREND_WIDTH = 100;
const TREND_HEIGHT = 40;
const TREND_INSET = 4;
const RING_RADIUS = 15;

type DashboardStatBody = Extract<OpenBotDashboardCard["body"], { readonly kind: "stat" }>;

function progressPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, value / max)) * 100);
}

function trendCoordinates(
  values: readonly number[],
): ReadonlyArray<{ readonly x: number; readonly y: number }> {
  if (values.length < 2) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const lastIndex = values.length - 1;
  return values.map((value, index) => {
    const x = (index / lastIndex) * TREND_WIDTH;
    const y = span === 0 ? TREND_HEIGHT / 2 : TREND_HEIGHT - ((value - min) / span) * TREND_HEIGHT;
    return { x, y };
  });
}

function StatChange({ change }: { readonly change: NonNullable<DashboardStatBody["change"]> }) {
  const toneClass =
    change.tone === "good"
      ? "text-success-foreground"
      : change.tone === "bad"
        ? "text-destructive"
        : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${toneClass}`}>
      {change.direction === "up" ? (
        <ArrowUpIcon className="size-3 shrink-0" aria-hidden />
      ) : change.direction === "down" ? (
        <ArrowDownIcon className="size-3 shrink-0" aria-hidden />
      ) : (
        <MinusIcon className="size-3 shrink-0" aria-hidden />
      )}
      <span>{change.text}</span>
    </span>
  );
}

function StatRing({
  progress,
  label,
}: {
  readonly progress: NonNullable<DashboardStatBody["progress"]>;
  readonly label: string;
}) {
  const percent = progressPercent(progress.value, progress.max);
  return (
    <div className="shrink-0">
      <meter
        className="sr-only"
        aria-label={label}
        min={0}
        max={progress.max}
        value={Math.min(progress.value, progress.max)}
      />
      <svg className="size-10" viewBox="0 0 36 36" aria-hidden="true">
        <circle
          className="stroke-muted"
          cx="18"
          cy="18"
          r={RING_RADIUS}
          fill="none"
          strokeWidth={3.5}
          pathLength={100}
        />
        <circle
          className="stroke-primary"
          cx="18"
          cy="18"
          r={RING_RADIUS}
          fill="none"
          strokeWidth={3.5}
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${percent} 100`}
          transform="rotate(-90 18 18)"
        />
      </svg>
    </div>
  );
}

function StatBar({
  progress,
  label,
}: {
  readonly progress: NonNullable<DashboardStatBody["progress"]>;
  readonly label: string;
}) {
  const percent = progressPercent(progress.value, progress.max);
  return (
    <div className="w-full pt-1">
      <meter
        className="sr-only"
        aria-label={label}
        min={0}
        max={progress.max}
        value={Math.min(progress.value, progress.max)}
      />
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div
          className="h-full rounded-full bg-primary transition-[width]"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

function StatTrend({
  values,
  tone,
}: {
  readonly values: readonly number[];
  readonly tone?: "good" | "bad" | "neutral" | undefined;
}) {
  const gt = useGT();
  const gradientId = useId();
  const points = trendCoordinates(values);
  if (points.length < 2) return null;
  const line = points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");
  const last = points.at(-1);
  const frameHeight = TREND_HEIGHT + TREND_INSET * 2;
  const colorClass =
    tone === "good"
      ? "text-success-foreground"
      : tone === "bad"
        ? "text-destructive"
        : "text-primary";

  return (
    <div className={`relative h-10 w-full ${colorClass}`}>
      <svg
        className="size-full overflow-visible"
        viewBox={`0 ${-TREND_INSET} ${TREND_WIDTH} ${frameHeight}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={gt`Trend`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <polygon
          fill={`url(#${gradientId})`}
          points={`0,${TREND_HEIGHT + TREND_INSET} ${line} ${TREND_WIDTH},${TREND_HEIGHT + TREND_INSET}`}
        />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          points={line}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {last ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
          style={{
            left: `${(last.x / TREND_WIDTH) * 100}%`,
            top: `${((last.y + TREND_INSET) / frameHeight) * 100}%`,
          }}
        />
      ) : null}
    </div>
  );
}

function StatBody({ stat, title }: { readonly stat: DashboardStatBody; readonly title: string }) {
  const ring = stat.progress?.shape === "ring" ? stat.progress : undefined;
  const bar = stat.progress?.shape === "bar" ? stat.progress : undefined;
  const trend = stat.trend && stat.trend.length >= 2 ? stat.trend : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 overflow-auto">
      <div className="flex items-center gap-3">
        {ring ? <StatRing progress={ring} label={title} /> : null}
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="text-2xl font-semibold tracking-tight wrap-anywhere tabular-nums">
            {stat.value}
          </div>
          {stat.change || stat.caption ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {stat.change ? <StatChange change={stat.change} /> : null}
              {stat.caption ? (
                <span className="text-xs text-muted-foreground wrap-anywhere">{stat.caption}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {bar ? <StatBar progress={bar} label={title} /> : null}
      {trend ? <StatTrend values={trend} tone={stat.change?.tone} /> : null}
    </div>
  );
}

function DashboardBody({
  card,
  locale,
  dark,
}: {
  card: OpenBotDashboardCard;
  locale: string;
  dark: boolean;
}) {
  const { body } = card;
  if (body.kind == "chart")
    return (
      <iframe
        loading="lazy"
        className="min-h-0 w-full flex-1 border-0"
        title={card.title}
        sandbox="allow-scripts"
        srcDoc={dashboardChart(body.source, card.title, card.rows * 156 - 96, locale, dark)}
      />
    );
  if (body.kind == "text")
    return (
      <div className="min-h-0 flex-1 overflow-auto text-sm">
        <ChatMarkdown text={body.text} cwd="" />
      </div>
    );
  if (body.kind == "numbers")
    return (
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 overflow-auto">
        {body.items.map((item) => (
          <div key={`${item.label}:${item.value}`} className="min-w-0">
            <div className="text-xl font-semibold tracking-tight wrap-anywhere tabular-nums">
              {item.value}
            </div>
            <div className="text-xs text-muted-foreground wrap-anywhere">{item.label}</div>
          </div>
        ))}
      </div>
    );
  return <StatBody stat={body} title={card.title} />;
}

interface ParsedStatTile {
  readonly id: string;
  readonly value: string;
  readonly label: string;
  readonly note?: string;
  readonly tone?: "good" | "bad";
  readonly context: string;
}

interface ParsedChartSeries {
  readonly name: string;
  readonly values: ReadonlyArray<number | null>;
}

interface ParsedChartSpec {
  readonly type: "bar" | "line" | "area" | "pie";
  readonly title: string;
  readonly unit: string;
  readonly stacked: boolean;
  readonly horizontal: boolean;
  readonly categories: ReadonlyArray<string>;
  readonly series: ReadonlyArray<ParsedChartSeries>;
}

interface ParsedActionLink {
  readonly id: string;
  readonly label: string;
}

type DashboardBlockPart =
  | {
      readonly kind: "stats";
      readonly id: string;
      readonly label: string;
      readonly context: string;
      readonly tiles: ReadonlyArray<ParsedStatTile>;
    }
  | {
      readonly kind: "chart";
      readonly id: string;
      readonly label: string;
      readonly context: string;
      readonly source: string;
      readonly spec: ParsedChartSpec | null;
      readonly title: string;
    }
  | {
      readonly kind: "columns";
      readonly id: string;
      readonly label: string;
      readonly context: string;
      readonly columns: readonly [
        ReadonlyArray<DashboardBlockPart>,
        ReadonlyArray<DashboardBlockPart>,
      ];
    }
  | {
      readonly kind: "item";
      readonly id: string;
      readonly label: string;
      readonly context: string;
      readonly text: string;
      readonly actions: ReadonlyArray<ParsedActionLink>;
    }
  | {
      readonly kind: "markdown";
      readonly id: string;
      readonly label: string;
      readonly context: string;
      readonly markdown: string;
      readonly isTable: boolean;
      readonly actions: ReadonlyArray<ParsedActionLink>;
    };

type DashboardPageRow =
  | {
      readonly kind: "charts";
      readonly id: string;
      readonly charts: ReadonlyArray<Extract<DashboardBlockPart, { readonly kind: "chart" }>>;
    }
  | {
      readonly kind: "part";
      readonly id: string;
      readonly part: DashboardBlockPart;
    };

interface DashboardSectionPanel {
  readonly id: string;
  readonly title: string;
  readonly rows: ReadonlyArray<DashboardPageRow>;
  readonly itemCount: number;
  readonly wide: boolean;
}

interface PinnedDashboardNote {
  readonly id: string;
  readonly partId: string;
  readonly label: string;
  readonly context: string;
  readonly note: string;
}

const CHART_SERIES_COLORS = [
  "var(--primary)",
  "var(--info)",
  "var(--success)",
  "var(--warning)",
  "var(--guest)",
  "var(--destructive)",
] as const;

const CHART_LANGUAGES = new Set([
  "chart",
  "line",
  "area",
  "bar",
  "pie",
  "radar",
  "funnel",
  "scatter",
  "heatmap",
  "sankey",
  "gauge",
  "candlestick",
  "gantt",
]);

const ACTION_LINK_GLOBAL = /\[([^\]\n]+)\]\(\s*<?action:([^\s)>]+)>?(?:\s+"[^"\n]*")?\s*\)/gu;
const TRAILING_ACTION_LINKS =
  /(?:\s*\[[^\]\n]+\]\(\s*<?action:[^\s)>]+>?(?:\s+"[^"\n]*")?\s*\))+\s*$/u;
const LIST_ITEM_PREFIX = /^(?:[-*+]|\d+[.)])\s+/u;
const CHART_OPTION_LINE = /^(type|title|unit|stacked|horizontal)\s*:\s*(.*)$/iu;
const CHART_UNKNOWN_OPTION = /^[a-z][\w -]*:[^,]*$/iu;
const CHART_TRUE_VALUE = /^(true|yes|1)$/iu;
const CHART_MISSING_VALUE = /^(-|—|n\/?a|null|none)$/iu;
const CHART_GROUPED_NUMBER = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/u;

function shortBlockLabel(text: string): string {
  const flat = text
    .replace(/[#*_`>[\]]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return flat.length > 56 ? `${flat.slice(0, 55)}…` : flat;
}

function decodeActionId(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function extractActionLinks(text: string): {
  readonly cleaned: string;
  readonly actions: ReadonlyArray<ParsedActionLink>;
} {
  const actions: ParsedActionLink[] = [];
  const cleaned = text
    .replace(ACTION_LINK_GLOBAL, (_match, label: string, rawId: string) => {
      const id = decodeActionId(rawId);
      if (id.length > 0) {
        actions.push({ id, label: label.trim() || id });
      }
      return "";
    })
    .replace(/[ \t]+\n/gu, "\n")
    .trim();
  return { cleaned, actions };
}

function parseDashboardStatsBlock(
  baseId: string,
  source: string,
  heading: string | undefined,
): ReadonlyArray<ParsedStatTile> {
  const tiles: ParsedStatTile[] = [];
  const lines = source.split(/\r?\n/u);
  for (let index = 0; index < lines.length && tiles.length < 24; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (!line) continue;
    const [value = "", label = "", note = "", toneRaw = ""] = line
      .split("|")
      .map((cell) => cell.trim());
    if (!value) continue;
    const normalizedTone = toneRaw.toLowerCase();
    const tone: "good" | "bad" | undefined =
      normalizedTone === "good"
        ? "good"
        : normalizedTone === "bad"
          ? "bad"
          : note.startsWith("+")
            ? "good"
            : note.startsWith("-") && /\d/u.test(note)
              ? "bad"
              : undefined;
    const summary = [value, label, note].filter(Boolean).join(" | ");
    tiles.push({
      id: `${baseId}-stat-${index}`,
      value,
      label,
      ...(note ? { note } : {}),
      ...(tone ? { tone } : {}),
      context: heading ? `${heading}\n\n${summary}` : summary,
    });
  }
  return tiles;
}

function splitCsvCells(line: string): string[] | null {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  let wasQuoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line.charAt(index);
    if (inQuotes) {
      if (ch === '"' && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"' && current.trim() === "" && !wasQuoted) {
      inQuotes = true;
      wasQuoted = true;
      current = "";
    } else if (ch === ",") {
      cells.push(wasQuoted ? current : current.trim());
      current = "";
      wasQuoted = false;
    } else if (!wasQuoted) {
      current += ch;
    } else if (ch.trim() !== "") {
      return null;
    }
  }
  if (inQuotes) return null;
  cells.push(wasQuoted ? current : current.trim());
  return cells;
}

function parseChartNumber(raw: string): number | null | undefined {
  const text = raw.trim();
  if (!text || CHART_MISSING_VALUE.test(text)) return null;
  const cleaned = text
    .replace(/[\s_]/gu, "")
    .replace(/^([-+]?)[$€£¥]/u, "$1")
    .replace(/%$/u, "");
  if (!cleaned) return undefined;
  const normalized = cleaned.includes(",")
    ? CHART_GROUPED_NUMBER.test(cleaned)
      ? cleaned.replaceAll(",", "")
      : undefined
    : cleaned;
  if (normalized === undefined) return undefined;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : undefined;
}

function parseDashboardChartBlock(source: string, fenceLang: string): ParsedChartSpec | null {
  const lines = source
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const langWord = fenceLang.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  let type: "bar" | "line" | "area" | "pie" | undefined =
    langWord === "bar" || langWord === "line" || langWord === "area" || langWord === "pie"
      ? langWord
      : undefined;
  let title = "";
  let unit = "";
  let stacked = false;
  let horizontal = false;

  let start = 0;
  for (; start < lines.length; start += 1) {
    const line = lines[start] ?? "";
    const match = CHART_OPTION_LINE.exec(line);
    if (!match) {
      if (CHART_UNKNOWN_OPTION.test(line)) continue;
      break;
    }
    const key = match[1]?.toLowerCase();
    const val = match[2]?.trim() ?? "";
    if (key === "type") {
      const normalized = val.toLowerCase();
      if (
        normalized !== "bar" &&
        normalized !== "line" &&
        normalized !== "area" &&
        normalized !== "pie"
      ) {
        return null;
      }
      type = normalized;
    } else if (key === "title") title = val;
    else if (key === "unit") unit = val;
    else if (key === "stacked") stacked = CHART_TRUE_VALUE.test(val);
    else if (key === "horizontal") horizontal = CHART_TRUE_VALUE.test(val);
  }

  if (!type) return null;
  const tableLines = lines.slice(start);
  if (tableLines.length < 2) return null;
  const parsedRows: string[][] = [];
  for (const line of tableLines) {
    const cells = splitCsvCells(line);
    if (!cells || cells.length < 2) return null;
    parsedRows.push(cells);
  }
  const header = parsedRows[0]!;
  const body = parsedRows.slice(1);
  if (header.length < 2 || header.some((cell) => cell.length === 0)) return null;
  const seriesCount = Math.min(header.length - 1, 6);
  const categories: string[] = [];
  const seriesBuffers: Array<Array<number | null>> = Array.from({ length: seriesCount }, () => []);

  for (const row of body) {
    if (row.length < header.length) return null;
    const category = row[0]?.trim() ?? "";
    if (!category) return null;
    categories.push(category);
    for (let s = 0; s < seriesCount; s += 1) {
      const num = parseChartNumber(row[s + 1] ?? "");
      if (num === undefined) return null;
      seriesBuffers[s]!.push(num);
    }
  }

  if (categories.length === 0) return null;
  const series: ParsedChartSeries[] = seriesBuffers.map((values, index) => ({
    name: header[index + 1] ?? `Series ${index + 1}`,
    values,
  }));

  return { type, title, unit, stacked, horizontal, categories, series };
}

function parseSectionParts(
  rawLines: readonly string[],
  idPrefix: string,
  heading: string | undefined,
): ReadonlyArray<DashboardBlockPart> {
  const parts: DashboardBlockPart[] = [];
  let buffer: string[] = [];
  let partIndex = 0;

  const nextId = () => `${idPrefix}-${partIndex++}`;
  const withHeading = (raw: string) => (heading ? `${heading}\n\n${raw}` : raw);

  const flushBuffer = () => {
    const raw = buffer.join("\n").trim();
    buffer = [];
    if (!raw) return;

    const subBlocks = raw.split(/\n{2,}/u);
    for (const block of subBlocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      const lines = trimmed.split("\n");
      const allListItems = lines.every((line) => LIST_ITEM_PREFIX.test(line));
      if (allListItems && lines.some((line) => TRAILING_ACTION_LINKS.test(line))) {
        for (const line of lines) {
          const withoutBullet = line.replace(LIST_ITEM_PREFIX, "");
          const { cleaned, actions } = extractActionLinks(withoutBullet);
          if (cleaned && actions.length > 0) {
            parts.push({
              kind: "item",
              id: nextId(),
              label: shortBlockLabel(cleaned),
              context: withHeading(withoutBullet),
              text: cleaned,
              actions,
            });
          } else {
            parts.push({
              kind: "markdown",
              id: nextId(),
              label: shortBlockLabel(line),
              context: withHeading(line),
              markdown: line,
              isTable: false,
              actions: [],
            });
          }
        }
        continue;
      }

      const { cleaned, actions } = extractActionLinks(trimmed);
      if (actions.length > 0 && cleaned.length === 0) {
        const previous = parts.at(-1);
        if (previous?.kind === "markdown" && !previous.isTable && previous.actions.length === 0) {
          parts[parts.length - 1] = {
            kind: "item",
            id: previous.id,
            label: previous.label,
            context: withHeading(`${previous.markdown}\n${trimmed}`),
            text: previous.markdown,
            actions,
          };
          continue;
        }
      }
      if (actions.length > 0 && cleaned.length > 0 && !cleaned.includes("\n|")) {
        parts.push({
          kind: "item",
          id: nextId(),
          label: shortBlockLabel(cleaned),
          context: withHeading(trimmed),
          text: cleaned,
          actions,
        });
        continue;
      }

      const isTable =
        lines.length >= 2 && lines[0]!.includes("|") && /^\s*\|?[\s:-]+\|/u.test(lines[1] ?? "");
      parts.push({
        kind: "markdown",
        id: nextId(),
        label: shortBlockLabel(cleaned || trimmed),
        context: withHeading(trimmed),
        markdown: actions.length > 0 ? cleaned : trimmed,
        isTable,
        actions,
      });
    }
  };

  for (let index = 0; index < rawLines.length; index += 1) {
    const line = rawLines[index] ?? "";
    const fenceMatch = /^(`{3,}|~{3,})([^\n]*)$/u.exec(line.trimStart());
    if (!fenceMatch) {
      buffer.push(line);
      continue;
    }

    const fenceMarker = fenceMatch[1]!;
    const fenceChar = fenceMarker[0]!;
    const fenceLen = fenceMarker.length;
    const fenceLang = fenceMatch[2]?.trim() ?? "";
    const langWord = fenceLang.split(/\s+/u)[0]?.toLowerCase() ?? "";

    const bodyLines: string[] = [];
    let end = index + 1;
    for (; end < rawLines.length; end += 1) {
      const candidate = rawLines[end] ?? "";
      const closeMatch = /^(`{3,}|~{3,})\s*$/u.exec(candidate.trimStart());
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
        break;
      }
      bodyLines.push(candidate);
    }

    if (langWord === "stats") {
      flushBuffer();
      const id = nextId();
      const source = bodyLines.join("\n");
      const tiles = parseDashboardStatsBlock(id, source, heading);
      if (tiles.length > 0) {
        parts.push({
          kind: "stats",
          id,
          label: heading ? shortBlockLabel(heading) : tiles[0]!.label || tiles[0]!.value,
          context: withHeading(source),
          tiles,
        });
      }
      index = end;
      continue;
    }

    if (CHART_LANGUAGES.has(langWord)) {
      flushBuffer();
      const id = nextId();
      const source = bodyLines.join("\n");
      const spec = parseDashboardChartBlock(source, fenceLang);
      const titleMatch = /^title\s*:\s*(.+)$/imu.exec(source);
      const title = spec?.title || titleMatch?.[1]?.trim() || "";
      parts.push({
        kind: "chart",
        id,
        label: title || shortBlockLabel(heading ?? "Chart"),
        context: withHeading(source),
        source,
        spec,
        title,
      });
      index = end;
      continue;
    }

    if (langWord === "columns" || langWord === "cols" || langWord === "two-columns") {
      flushBuffer();
      const id = nextId();
      const splitIndex = bodyLines.findIndex((entry) => /^\s*(?:---|\|\|\|)\s*$/u.test(entry));
      if (splitIndex > 0 && splitIndex < bodyLines.length - 1) {
        const leftLines = bodyLines.slice(0, splitIndex);
        const rightLines = bodyLines.slice(splitIndex + 1);
        parts.push({
          kind: "columns",
          id,
          label: heading ? shortBlockLabel(heading) : "",
          context: withHeading(bodyLines.join("\n")),
          columns: [
            parseSectionParts(leftLines, `${id}-col0`, heading),
            parseSectionParts(rightLines, `${id}-col1`, heading),
          ],
        });
        index = end;
        continue;
      }
    }

    buffer.push(line, ...bodyLines);
    if (end < rawLines.length) buffer.push(rawLines[end]!);
    index = end;
  }

  flushBuffer();
  return parts;
}

function groupPartsIntoRows(parts: readonly DashboardBlockPart[]): ReadonlyArray<DashboardPageRow> {
  const rows: DashboardPageRow[] = [];
  for (const part of parts) {
    const previous = rows.at(-1);
    if (part.kind === "chart" && previous?.kind === "charts" && previous.charts.length < 2) {
      rows[rows.length - 1] = {
        ...previous,
        charts: [...previous.charts, part],
      };
      continue;
    }
    rows.push(
      part.kind === "chart"
        ? { kind: "charts", id: part.id, charts: [part] }
        : { kind: "part", id: part.id, part },
    );
  }
  return rows;
}

function sectionNeedsFullWidth(parts: readonly DashboardBlockPart[]): boolean {
  const chartCount = parts.filter((part) => part.kind === "chart").length;
  return (
    chartCount > 1 ||
    parts.some(
      (part) =>
        part.kind === "stats" ||
        part.kind === "columns" ||
        (part.kind === "markdown" && part.isTable),
    )
  );
}

function parseDashboardDocument(markdown: string): {
  readonly introRows: ReadonlyArray<DashboardPageRow>;
  readonly panels: ReadonlyArray<DashboardSectionPanel>;
} {
  const lines = markdown.split(/\r?\n/u);
  const rawSections: Array<{ id: string; title: string; heading?: string; lines: string[] }> = [
    { id: "intro", title: "", lines: [] },
  ];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trimStart();
    if (inFence) {
      rawSections.at(-1)!.lines.push(line);
      const closeMatch = /^(`{3,}|~{3,})\s*$/u.exec(trimmed);
      if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }

    const openMatch = /^(`{3,}|~{3,})([^\n]*)$/u.exec(trimmed);
    if (openMatch) {
      inFence = true;
      fenceChar = openMatch[1]![0]!;
      fenceLen = openMatch[1]!.length;
      rawSections.at(-1)!.lines.push(line);
      continue;
    }

    const headingMatch = /^#{1,2}\s+(.+)$/u.exec(trimmed);
    if (headingMatch) {
      rawSections.push({
        id: `section-${index}`,
        title: headingMatch[1]!.trim(),
        heading: line,
        lines: [],
      });
      continue;
    }

    rawSections.at(-1)!.lines.push(line);
  }

  const introParts = parseSectionParts(rawSections[0]!.lines, "intro", undefined);
  const introRows = groupPartsIntoRows(introParts);

  const builtPanels = rawSections.slice(1).map((section) => {
    const parts = parseSectionParts(section.lines, section.id, section.heading);
    return {
      id: section.id,
      title: section.title,
      rows: groupPartsIntoRows(parts),
      itemCount: parts.filter((part) => part.kind === "item").length,
      wide: sectionNeedsFullWidth(parts),
    };
  });

  // Pair consecutive narrow sections into 2-column rows; any orphan narrow section spans full width.
  const panels: DashboardSectionPanel[] = [];
  let pendingNarrowIndex: number | null = null;
  for (const panel of builtPanels) {
    if (panel.wide) {
      if (pendingNarrowIndex !== null) {
        panels[pendingNarrowIndex] = { ...panels[pendingNarrowIndex]!, wide: true };
        pendingNarrowIndex = null;
      }
      panels.push(panel);
    } else if (pendingNarrowIndex === null) {
      pendingNarrowIndex = panels.length;
      panels.push(panel);
    } else {
      pendingNarrowIndex = null;
      panels.push(panel);
    }
  }
  if (pendingNarrowIndex !== null) {
    panels[pendingNarrowIndex] = { ...panels[pendingNarrowIndex]!, wide: true };
  }

  return { introRows, panels };
}

function formatChartValue(value: number, unit: string, locale: string): string {
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  if (!unit) return formatted;
  if (unit === "%" || unit === "px" || unit === "ms" || unit === "s") return `${formatted}${unit}`;
  if (unit === "$" || unit === "€" || unit === "£" || unit === "¥") return `${unit}${formatted}`;
  return `${formatted} ${unit}`;
}

function buildPieSlices(
  entries: ReadonlyArray<{
    readonly label: string;
    readonly value: number;
    readonly index: number;
  }>,
  total: number,
) {
  let cumulative = 0;
  return entries.map((entry, idx) => {
    const startAngle = (cumulative / total) * Math.PI * 2 - Math.PI / 2;
    cumulative += entry.value;
    const endAngle = (cumulative / total) * Math.PI * 2 - Math.PI / 2;
    const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
    const cx = 80;
    const cy = 80;
    const r = 64;
    const innerR = 36;
    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(endAngle);
    const y2 = cy + r * Math.sin(endAngle);
    const ix1 = cx + innerR * Math.cos(endAngle);
    const iy1 = cy + innerR * Math.sin(endAngle);
    const ix2 = cx + innerR * Math.cos(startAngle);
    const iy2 = cy + innerR * Math.sin(startAngle);
    const path =
      entries.length === 1
        ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z M ${cx} ${cy - innerR} A ${innerR} ${innerR} 0 1 0 ${cx - 0.01} ${cy - innerR} Z`
        : `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${ix1.toFixed(2)} ${iy1.toFixed(2)} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2.toFixed(2)} ${iy2.toFixed(2)} Z`;
    return {
      ...entry,
      key: `${entry.label}:${entry.index}`,
      path,
      color: CHART_SERIES_COLORS[idx % CHART_SERIES_COLORS.length]!,
      percent: Math.round((entry.value / total) * 100),
    };
  });
}

function buildCategoryItems(categories: ReadonlyArray<string>) {
  const seen = new Map<string, number>();
  return categories.map((label, index) => {
    const count = seen.get(label) ?? 0;
    seen.set(label, count + 1);
    return { key: count === 0 ? label : `${label}#${count}`, label, index };
  });
}

function DashboardSvgChart({
  spec,
  locale,
}: {
  readonly spec: ParsedChartSpec;
  readonly locale: string;
}) {
  const gt = useGT();
  const gradientPrefix = useId();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const activeCategory = activeIndex !== null ? (spec.categories[activeIndex] ?? null) : null;
  const categoryItems = buildCategoryItems(spec.categories);

  if (spec.type === "pie") {
    const firstSeries = spec.series[0];
    if (!firstSeries) return null;
    const entries = spec.categories
      .map((label, index) => ({
        label,
        value: Math.max(0, firstSeries.values[index] ?? 0),
        index,
      }))
      .filter((entry) => entry.value > 0);
    const total = entries.reduce((sum, entry) => sum + entry.value, 0);
    if (total <= 0) return null;

    const slices = buildPieSlices(entries, total);
    const hoveredSlice =
      activeIndex !== null ? slices.find((slice) => slice.index === activeIndex) : null;

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-4">
          <svg
            className="size-40 shrink-0"
            viewBox="0 0 160 160"
            role="img"
            aria-label={spec.title || gt`Chart`}
          >
            {slices.map((slice) => (
              <path
                key={slice.key}
                d={slice.path}
                fill={slice.color}
                fillRule="evenodd"
                opacity={activeIndex === null || activeIndex === slice.index ? 1 : 0.45}
                className="cursor-pointer transition-opacity"
                onMouseEnter={() => setActiveIndex(slice.index)}
                onMouseLeave={() => setActiveIndex(null)}
              >
                <title>{`${slice.label}: ${formatChartValue(slice.value, spec.unit, locale)} (${slice.percent}%)`}</title>
              </path>
            ))}
            <text
              x="80"
              y="78"
              textAnchor="middle"
              className="fill-foreground text-xs font-semibold tabular-nums"
            >
              {hoveredSlice
                ? `${hoveredSlice.percent}%`
                : formatChartValue(total, spec.unit, locale)}
            </text>
            <text x="80" y="93" textAnchor="middle" className="fill-muted-foreground text-3xs">
              {hoveredSlice ? hoveredSlice.label.slice(0, 14) : gt`Total`}
            </text>
          </svg>
          <ul className="min-w-36 flex-1 space-y-1.5 text-xs">
            {slices.map((slice) => (
              <li
                key={slice.key}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-md px-1.5 py-0.5 transition-colors",
                  activeIndex === slice.index && "bg-accent/60",
                )}
                onMouseEnter={() => setActiveIndex(slice.index)}
                onMouseLeave={() => setActiveIndex(null)}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className="size-2.5 shrink-0 rounded-xs"
                    style={{ backgroundColor: slice.color }}
                    aria-hidden
                  />
                  <span className="truncate">{slice.label}</span>
                </span>
                <span className="shrink-0 font-medium tabular-nums">
                  {formatChartValue(slice.value, spec.unit, locale)} ({slice.percent}%)
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  const count = spec.categories.length;
  const numericValues: number[] = [];
  if (spec.type === "bar" && spec.stacked) {
    for (let i = 0; i < count; i += 1) {
      let sum = 0;
      for (const s of spec.series) sum += Math.max(0, s.values[i] ?? 0);
      numericValues.push(sum);
    }
  } else {
    for (const s of spec.series) {
      for (const val of s.values) {
        if (val !== null) numericValues.push(val);
      }
    }
  }

  const rawMin = numericValues.length > 0 ? Math.min(0, ...numericValues) : 0;
  const rawMax = numericValues.length > 0 ? Math.max(...numericValues) : 1;
  const maxVal = rawMax === rawMin ? rawMin + 1 : rawMax;
  const minVal = spec.type === "bar" ? Math.min(0, rawMin) : rawMin;
  const valueSpan = maxVal - minVal || 1;

  if (spec.type === "bar" && spec.horizontal) {
    const rowHeight = 28;
    const svgHeight = Math.max(120, count * rowHeight + 24);
    return (
      <div className="space-y-2">
        <div className="min-h-5 text-xs text-muted-foreground">
          {activeCategory !== null && activeIndex !== null ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{activeCategory}</span>
              {spec.series.map((series, sIdx) => {
                const value = series.values[activeIndex];
                if (value === null || value === undefined) return null;
                return (
                  <span key={series.name} className="inline-flex items-center gap-1 tabular-nums">
                    <span
                      className="size-2 rounded-xs"
                      style={{
                        backgroundColor: CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length],
                      }}
                      aria-hidden
                    />
                    {spec.series.length > 1 ? `${series.name}: ` : ""}
                    {formatChartValue(value, spec.unit, locale)}
                  </span>
                );
              })}
            </div>
          ) : null}
        </div>
        <div className="space-y-1.5" style={{ minHeight: `${Math.min(svgHeight, 260)}px` }}>
          {categoryItems.map(({ key, label: category, index }) => (
            <div
              key={key}
              className={cn(
                "grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-md px-1.5 py-1 text-xs transition-colors",
                activeIndex === index && "bg-accent/50",
              )}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseLeave={() => setActiveIndex(null)}
            >
              <span className="truncate text-muted-foreground">{category}</span>
              <div className="flex h-3.5 overflow-hidden rounded-sm bg-muted/60">
                {spec.series.map((series, sIdx) => {
                  const val = Math.max(0, series.values[index] ?? 0);
                  const pct = Math.min(100, (val / (maxVal || 1)) * 100);
                  return (
                    <div
                      key={series.name}
                      style={{
                        width: `${pct}%`,
                        backgroundColor: CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length],
                      }}
                    />
                  );
                })}
              </div>
              <span className="font-medium tabular-nums">
                {formatChartValue(
                  spec.series.reduce((acc, s) => acc + (s.values[index] ?? 0), 0),
                  spec.unit,
                  locale,
                )}
              </span>
            </div>
          ))}
        </div>
        {spec.series.length > 1 ? (
          <div className="flex flex-wrap gap-3 pt-1 text-xs text-muted-foreground">
            {spec.series.map((series, sIdx) => (
              <span key={series.name} className="inline-flex items-center gap-1.5">
                <span
                  className="size-2.5 rounded-xs"
                  style={{
                    backgroundColor: CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length],
                  }}
                  aria-hidden
                />
                <span>{series.name}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const width = 480;
  const height = 200;
  const padLeft = 46;
  const padRight = 14;
  const padTop = 14;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const yFor = (val: number) => padTop + plotH - ((val - minVal) / valueSpan) * plotH;
  const ticks = [minVal, minVal + valueSpan / 2, maxVal];
  const labelStride = Math.max(1, Math.ceil(count / 6));

  return (
    <div className="space-y-2">
      <div className="flex min-h-5 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        {activeCategory !== null && activeIndex !== null ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/60 px-2 py-0.5">
            <span className="font-medium text-foreground">{activeCategory}</span>
            {spec.series.map((series, sIdx) => {
              const value = series.values[activeIndex];
              if (value === null || value === undefined) return null;
              return (
                <span key={series.name} className="inline-flex items-center gap-1 tabular-nums">
                  <span
                    className="size-2 rounded-full"
                    style={{
                      backgroundColor: CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length],
                    }}
                    aria-hidden
                  />
                  {spec.series.length > 1 ? `${series.name}: ` : ""}
                  <strong className="font-medium text-foreground">
                    {formatChartValue(value, spec.unit, locale)}
                  </strong>
                </span>
              );
            })}
          </div>
        ) : (
          <span className="text-muted-foreground/70">
            <T>Hover a data point for values</T>
          </span>
        )}
      </div>

      <svg
        className="h-48 w-full overflow-visible"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={spec.title || gt`Chart`}
        onMouseLeave={() => setActiveIndex(null)}
      >
        <defs>
          {spec.series.map((series, sIdx) => (
            <linearGradient
              key={series.name}
              id={`${gradientPrefix}-${sIdx}`}
              x1="0"
              x2="0"
              y1="0"
              y2="1"
            >
              <stop
                offset="0%"
                stopColor={CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length]}
                stopOpacity="0.28"
              />
              <stop
                offset="100%"
                stopColor={CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length]}
                stopOpacity="0.02"
              />
            </linearGradient>
          ))}
        </defs>

        {[
          { key: "min", value: ticks[0]!, solid: true },
          { key: "mid", value: ticks[1]!, solid: false },
          { key: "max", value: ticks[2]!, solid: false },
        ].map((tick) => {
          const y = yFor(tick.value);
          return (
            <g key={tick.key}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                className="stroke-border"
                strokeDasharray={tick.solid ? undefined : "3 3"}
                strokeWidth={1}
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-muted-foreground text-3xs tabular-nums"
              >
                {formatChartValue(tick.value, spec.unit, locale)}
              </text>
            </g>
          );
        })}

        {spec.type === "bar"
          ? categoryItems.map(({ key, label: category, index: catIdx }) => {
              const slotW = plotW / Math.max(1, count);
              const groupPad = Math.min(8, slotW * 0.16);
              const usableW = Math.max(4, slotW - groupPad * 2);
              const xStart = padLeft + catIdx * slotW + groupPad;
              const zeroY = yFor(0);
              let stackedOffset = 0;

              return (
                <g key={key} onMouseEnter={() => setActiveIndex(catIdx)}>
                  <rect
                    x={padLeft + catIdx * slotW}
                    y={padTop}
                    width={slotW}
                    height={plotH}
                    fill="transparent"
                    className="cursor-pointer"
                  />
                  {spec.series.map((series, sIdx) => {
                    const value = series.values[catIdx];
                    if (value === null || value === undefined) return null;
                    const color = CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length]!;
                    if (spec.stacked) {
                      const prevTop = yFor(stackedOffset);
                      stackedOffset += Math.max(0, value);
                      const nextTop = yFor(stackedOffset);
                      const barH = Math.max(1, prevTop - nextTop);
                      return (
                        <rect
                          key={series.name}
                          x={xStart}
                          y={nextTop}
                          width={usableW}
                          height={barH}
                          rx={2}
                          fill={color}
                          opacity={activeIndex === null || activeIndex === catIdx ? 0.92 : 0.45}
                        >
                          <title>{`${category} · ${series.name}: ${formatChartValue(value, spec.unit, locale)}`}</title>
                        </rect>
                      );
                    }
                    const barW = Math.max(
                      3,
                      (usableW - (spec.series.length - 1) * 2) / spec.series.length,
                    );
                    const barX = xStart + sIdx * (barW + 2);
                    const valY = yFor(value);
                    const topY = Math.min(valY, zeroY);
                    const barH = Math.max(1.5, Math.abs(zeroY - valY));
                    return (
                      <rect
                        key={series.name}
                        x={barX}
                        y={topY}
                        width={barW}
                        height={barH}
                        rx={2}
                        fill={color}
                        opacity={activeIndex === null || activeIndex === catIdx ? 0.92 : 0.45}
                      >
                        <title>{`${category} · ${series.name}: ${formatChartValue(value, spec.unit, locale)}`}</title>
                      </rect>
                    );
                  })}
                  {catIdx % labelStride === 0 || catIdx === count - 1 ? (
                    <text
                      x={padLeft + catIdx * slotW + slotW / 2}
                      y={height - 8}
                      textAnchor="middle"
                      className="fill-muted-foreground text-3xs"
                    >
                      {category.length > 10 ? `${category.slice(0, 9)}…` : category}
                    </text>
                  ) : null}
                </g>
              );
            })
          : (() => {
              const xFor = (idx: number) =>
                count === 1 ? padLeft + plotW / 2 : padLeft + (idx / (count - 1)) * plotW;
              return (
                <>
                  {activeIndex !== null ? (
                    <line
                      x1={xFor(activeIndex)}
                      x2={xFor(activeIndex)}
                      y1={padTop}
                      y2={padTop + plotH}
                      className="stroke-border"
                      strokeWidth={1}
                    />
                  ) : null}
                  {spec.series.map((series, sIdx) => {
                    const color = CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length]!;
                    const coords = series.values
                      .map((val, idx) =>
                        val === null ? null : { idx, val, x: xFor(idx), y: yFor(val) },
                      )
                      .filter(
                        (pt): pt is { idx: number; val: number; x: number; y: number } =>
                          pt !== null,
                      );
                    if (coords.length === 0) return null;
                    const polyPoints = coords
                      .map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
                      .join(" ");
                    const baseY = padTop + plotH;
                    const first = coords[0]!;
                    const last = coords.at(-1)!;
                    return (
                      <g key={series.name}>
                        {spec.type === "area" && coords.length >= 2 ? (
                          <polygon
                            fill={`url(#${gradientPrefix}-${sIdx})`}
                            points={`${first.x.toFixed(1)},${baseY} ${polyPoints} ${last.x.toFixed(1)},${baseY}`}
                          />
                        ) : null}
                        {coords.length >= 2 ? (
                          <polyline
                            fill="none"
                            stroke={color}
                            strokeWidth={2}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            points={polyPoints}
                          />
                        ) : null}
                        {coords.map((pt) => (
                          <circle
                            key={pt.idx}
                            cx={pt.x}
                            cy={pt.y}
                            r={activeIndex === pt.idx ? 4.5 : 2.75}
                            fill={color}
                            className="cursor-pointer transition-all"
                            onMouseEnter={() => setActiveIndex(pt.idx)}
                          >
                            <title>{`${spec.categories[pt.idx]} · ${series.name}: ${formatChartValue(pt.val, spec.unit, locale)}`}</title>
                          </circle>
                        ))}
                      </g>
                    );
                  })}
                  {categoryItems.map(({ key, label: category, index: idx }) => {
                    const hitW = plotW / Math.max(1, count);
                    const hitX = Math.max(padLeft, xFor(idx) - hitW / 2);
                    return (
                      <g key={key}>
                        <rect
                          x={hitX}
                          y={padTop}
                          width={hitW}
                          height={plotH}
                          fill="transparent"
                          className="cursor-pointer"
                          onMouseEnter={() => setActiveIndex(idx)}
                        />
                        {idx % labelStride === 0 || idx === count - 1 ? (
                          <text
                            x={xFor(idx)}
                            y={height - 8}
                            textAnchor="middle"
                            className="fill-muted-foreground text-3xs"
                          >
                            {category.length > 10 ? `${category.slice(0, 9)}…` : category}
                          </text>
                        ) : null}
                      </g>
                    );
                  })}
                </>
              );
            })()}
      </svg>

      {spec.series.length > 1 ? (
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {spec.series.map((series, sIdx) => (
            <span key={series.name} className="inline-flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-full"
                style={{
                  backgroundColor: CHART_SERIES_COLORS[sIdx % CHART_SERIES_COLORS.length],
                }}
                aria-hidden
              />
              <span>{series.name}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function DashboardBlockFrame({
  partId,
  label,
  context,
  annotateMode,
  pinnedCount,
  onStartPin,
  className,
  children,
}: {
  readonly partId: string;
  readonly label: string;
  readonly context: string;
  readonly annotateMode: boolean;
  readonly pinnedCount: number;
  readonly onStartPin: (target: { partId: string; label: string; context: string }) => void;
  readonly className?: string;
  readonly children: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <div
      className={cn(
        "group/block relative rounded-lg transition-colors",
        annotateMode && "ring-1 ring-primary/30 hover:ring-primary/70",
        pinnedCount > 0 && "ring-1 ring-primary/60 bg-primary/5",
        className,
      )}
    >
      {children}
      <div
        className={cn(
          "absolute top-1.5 right-1.5 flex items-center gap-1 transition-opacity",
          annotateMode || pinnedCount > 0
            ? "opacity-100"
            : "opacity-0 group-focus-within/block:opacity-100 group-hover/block:opacity-100",
        )}
      >
        {pinnedCount > 0 ? (
          <Badge variant="info" size="sm">
            <PinIcon aria-hidden />
            {pinnedCount}
          </Badge>
        ) : null}
        <Button
          type="button"
          size="icon-xs"
          variant="outline"
          aria-label={gt`Pin note on ${{ block: label }}`}
          onClick={() => onStartPin({ partId, label, context })}
        >
          <MessageSquarePlusIcon className="size-3" aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function DashboardRichPageView({
  markdown,
  locale,
  dark,
  annotateMode,
  pinnedNotes,
  dispatchedActions,
  onPinTarget,
  onRunAction,
}: {
  readonly markdown: string;
  readonly locale: string;
  readonly dark: boolean;
  readonly annotateMode: boolean;
  readonly pinnedNotes: ReadonlyArray<PinnedDashboardNote>;
  readonly dispatchedActions: ReadonlySet<string>;
  readonly onPinTarget: (target: { partId: string; label: string; context: string }) => void;
  readonly onRunAction: (action: ParsedActionLink, blockContext: string, actionKey: string) => void;
}) {
  const gt = useGT();
  const { introRows, panels } = parseDashboardDocument(markdown);
  const pinnedCountFor = (partId: string) =>
    pinnedNotes.filter((note) => note.partId === partId).length;

  const renderPart = (part: DashboardBlockPart): React.ReactNode => {
    if (part.kind === "stats") {
      return (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {part.tiles.map((tile) => (
            <DashboardBlockFrame
              key={tile.id}
              partId={tile.id}
              label={tile.label || tile.value}
              context={tile.context}
              annotateMode={annotateMode}
              pinnedCount={pinnedCountFor(tile.id)}
              onStartPin={onPinTarget}
              className="flex flex-col justify-between gap-1.5 rounded-xl border bg-card p-3"
            >
              <div className="pe-6 text-xs font-medium text-muted-foreground wrap-anywhere">
                {tile.label}
              </div>
              <div className="text-2xl font-semibold tracking-tight wrap-anywhere tabular-nums">
                {tile.value}
              </div>
              {tile.note ? (
                <div className="flex items-center gap-1.5 pt-0.5">
                  <Badge
                    variant={
                      tile.tone === "good" ? "success" : tile.tone === "bad" ? "error" : "secondary"
                    }
                    size="sm"
                  >
                    {tile.tone === "good" ? (
                      <ArrowUpIcon aria-hidden />
                    ) : tile.tone === "bad" ? (
                      <ArrowDownIcon aria-hidden />
                    ) : null}
                    <span>{tile.note}</span>
                  </Badge>
                </div>
              ) : null}
            </DashboardBlockFrame>
          ))}
        </div>
      );
    }

    if (part.kind === "chart") {
      return (
        <DashboardBlockFrame
          partId={part.id}
          label={part.label}
          context={part.context}
          annotateMode={annotateMode}
          pinnedCount={pinnedCountFor(part.id)}
          onStartPin={onPinTarget}
          className="rounded-xl border bg-card p-3"
        >
          {part.title ? (
            <h5 className="mb-2 pe-7 text-sm font-medium text-foreground">{part.title}</h5>
          ) : null}
          {part.spec ? (
            <DashboardSvgChart spec={part.spec} locale={locale} />
          ) : (
            <iframe
              loading="lazy"
              className="h-60 w-full border-0"
              title={part.title || gt`Chart`}
              sandbox="allow-scripts"
              srcDoc={dashboardChart(part.source, part.title, 220, locale, dark)}
            />
          )}
        </DashboardBlockFrame>
      );
    }

    if (part.kind === "columns") {
      return (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {[
            { key: `${part.id}-left`, items: part.columns[0] },
            { key: `${part.id}-right`, items: part.columns[1] },
          ].map((column) => (
            <div key={column.key} className="min-w-0 space-y-3 rounded-xl border bg-card/50 p-3">
              {column.items.map((child) => (
                <div key={child.id}>{renderPart(child)}</div>
              ))}
            </div>
          ))}
        </div>
      );
    }

    if (part.kind === "item") {
      return (
        <DashboardBlockFrame
          partId={part.id}
          label={part.label}
          context={part.context}
          annotateMode={annotateMode}
          pinnedCount={pinnedCountFor(part.id)}
          onStartPin={onPinTarget}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card/70 px-3 py-2.5"
        >
          <div className="min-w-0 flex-1 pe-6">
            <ChatMarkdown text={part.text} cwd={undefined} isStreaming={false} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {part.actions.map((action, idx) => {
              const actionKey = `${part.id}:${action.id}:${idx}`;
              const dispatched = dispatchedActions.has(actionKey);
              return (
                <Button
                  key={actionKey}
                  type="button"
                  size="xs"
                  variant={dispatched ? "secondary" : "outline"}
                  onClick={() => onRunAction(action, part.context, actionKey)}
                >
                  {dispatched ? (
                    <CheckIcon className="size-3" aria-hidden />
                  ) : (
                    <ZapIcon className="size-3" aria-hidden />
                  )}
                  <span>{action.label}</span>
                </Button>
              );
            })}
          </div>
        </DashboardBlockFrame>
      );
    }

    return (
      <DashboardBlockFrame
        partId={part.id}
        label={part.label}
        context={part.context}
        annotateMode={annotateMode}
        pinnedCount={pinnedCountFor(part.id)}
        onStartPin={onPinTarget}
        className="space-y-2 p-1"
      >
        {part.markdown ? (
          <ChatMarkdown text={part.markdown} cwd={undefined} isStreaming={false} />
        ) : null}
        {part.actions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {part.actions.map((action, idx) => {
              const actionKey = `${part.id}:${action.id}:${idx}`;
              const dispatched = dispatchedActions.has(actionKey);
              return (
                <Button
                  key={actionKey}
                  type="button"
                  size="xs"
                  variant={dispatched ? "secondary" : "outline"}
                  onClick={() => onRunAction(action, part.context, actionKey)}
                >
                  {dispatched ? (
                    <CheckIcon className="size-3" aria-hidden />
                  ) : (
                    <ZapIcon className="size-3" aria-hidden />
                  )}
                  <span>{action.label}</span>
                </Button>
              );
            })}
          </div>
        ) : null}
      </DashboardBlockFrame>
    );
  };

  const renderRows = (rows: ReadonlyArray<DashboardPageRow>) => (
    <div className="space-y-3">
      {rows.map((row) =>
        row.kind === "charts" ? (
          <div
            key={row.id}
            className={cn(
              "grid gap-3",
              row.charts.length > 1 ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1",
            )}
          >
            {row.charts.map((chart) => (
              <div key={chart.id} className="min-w-0">
                {renderPart(chart)}
              </div>
            ))}
          </div>
        ) : (
          <div key={row.id}>{renderPart(row.part)}</div>
        ),
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {introRows.length > 0 ? renderRows(introRows) : null}
      {panels.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {panels.map((panel) => (
            <section
              key={panel.id}
              className={cn(
                "min-w-0 space-y-3 rounded-xl border bg-card/40 p-4",
                panel.wide && "md:col-span-2",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <h5 className="text-sm font-semibold text-foreground">{panel.title}</h5>
                {panel.itemCount > 0 ? (
                  <Badge variant="outline" size="sm">
                    {panel.itemCount}
                  </Badge>
                ) : null}
              </div>
              {renderRows(panel.rows)}
            </section>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function formatPageUpdatedAt(iso: string, locale: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return iso;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

const DEFAULT_MODEL_CHOICE = "__default__";

interface DashboardPageModelChoice {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly label: string;
}

interface DashboardPopoutHandle {
  readonly pageId: string;
  readonly win: Window;
  readonly root: HTMLElement;
  readonly cleanup: () => void;
}

interface DashboardSelectionQuote {
  readonly text: string;
  readonly left: number;
  readonly top: number;
}

function openDashboardPagePopout(
  ownerWindow: Window,
  pageId: string,
  title: string,
  onClosed: () => void,
): DashboardPopoutHandle | null {
  const popup = ownerWindow.open(
    "about:blank",
    `t3-dashboard-page-${pageId}-${Date.now()}`,
    "popup,width=1080,height=780,resizable=yes,scrollbars=yes",
  );
  if (!popup) return null;
  const sourceDoc = ownerWindow.document;
  const childDoc = popup.document;
  childDoc.title = title;

  const syncStyles = () => {
    const rootAttrNames = sourceDoc.documentElement.getAttributeNames();
    for (const name of childDoc.documentElement.getAttributeNames()) {
      if (!sourceDoc.documentElement.hasAttribute(name)) {
        childDoc.documentElement.removeAttribute(name);
      }
    }
    for (const name of rootAttrNames) {
      childDoc.documentElement.setAttribute(
        name,
        sourceDoc.documentElement.getAttribute(name) ?? "",
      );
    }
  };

  for (const node of sourceDoc.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    childDoc.head.appendChild(childDoc.importNode(node, true));
  }
  syncStyles();
  const themeStyle = childDoc.createElement("style");
  const syncThemeCss = () => {
    themeStyle.textContent = readAppliedThemeCss();
  };
  childDoc.head.appendChild(themeStyle);
  syncThemeCss();
  const stopThemeCss = subscribeThemeCss(syncThemeCss);
  const rootObserver = new MutationObserver(syncStyles);
  rootObserver.observe(sourceDoc.documentElement, { attributes: true });

  childDoc.body.className = "bg-background text-foreground antialiased";
  childDoc.body.style.margin = "0";
  const root = childDoc.createElement("div");
  childDoc.body.appendChild(root);

  let disposed = false;
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    rootObserver.disconnect();
    stopThemeCss();
    popup.removeEventListener("beforeunload", handleUnload);
    if (!popup.closed) popup.close();
  };
  const handleUnload = () => {
    if (disposed) return;
    disposed = true;
    rootObserver.disconnect();
    stopThemeCss();
    onClosed();
  };
  popup.addEventListener("beforeunload", handleUnload);

  return { pageId, win: popup, root, cleanup };
}

function readDashboardSelectionQuote(
  ownerWindow: Window,
  container: HTMLElement | null,
): DashboardSelectionQuote | null {
  if (!container) return null;
  const selection = ownerWindow.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startElement =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const endElement =
    range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  if (!startElement || !endElement) return null;
  if (!container.contains(startElement) || !container.contains(endElement)) return null;
  if (
    startElement.closest("[data-comment-ui],[data-spatial-pin],input,textarea,button") ||
    endElement.closest("[data-comment-ui],[data-spatial-pin],input,textarea,button")
  ) {
    return null;
  }
  const text = selection.toString().replaceAll(/\s+/gu, " ").trim();
  if (!text) return null;
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
  const firstRect = rects[0];
  if (!firstRect) return null;
  const box = container.getBoundingClientRect();
  const left = Math.max(
    8,
    Math.min(
      Math.max(8, container.clientWidth - 196),
      firstRect.left - box.left + container.scrollLeft,
    ),
  );
  const top = Math.max(8, firstRect.top - box.top + container.scrollTop - 36);
  return { text: text.slice(0, 600), left, top };
}

const FULLSCREEN_STATIC_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data: https:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const FULLSCREEN_INTERACTIVE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: https:",
  "font-src data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

function buildDashboardFullscreenHtmlSrcDoc(html: string, interactive: boolean): string {
  const csp = interactive ? FULLSCREEN_INTERACTIVE_CSP : FULLSCREEN_STATIC_CSP;
  const trimmed = html.trim();
  const baseHead = [
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="referrer" content="no-referrer">',
    '<meta name="color-scheme" content="light dark">',
    "<style>:root{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}body{margin:0;padding:16px;overflow-x:auto;}</style>",
  ].join("");

  if (/<html[\s>]/iu.test(trimmed)) {
    return /<head[\s>]/iu.test(trimmed)
      ? trimmed.replace(/<head([^>]*)>/iu, `<head$1>${baseHead}`)
      : trimmed.replace(/<html([^>]*)>/iu, `<html$1><head>${baseHead}</head>`);
  }

  return `<!doctype html><html><head>${baseHead}</head><body>${trimmed}</body></html>`;
}

function DashboardFullscreenPreview({
  page,
  isMain,
  ownerName,
  locale,
  dark,
  onOpenChat,
  onPopout,
  onExit,
}: {
  readonly page: OpenBotDashboardPage;
  readonly isMain: boolean;
  readonly ownerName: string;
  readonly locale: string;
  readonly dark: boolean;
  readonly onOpenChat?: (() => void) | undefined;
  readonly onPopout: () => void;
  readonly onExit: () => void;
}) {
  const ownerWindow = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const [interactive, setInteractive] = useState(false);

  const handleExit = useEffectEvent(onExit);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Capture Escape key on ownerWindow while fullscreen preview is mounted so Esc exits fullscreen without closing the parent dialog.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      handleExit();
    };
    ownerWindow.addEventListener("keydown", onKeyDown, true);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown, true);
  }, [ownerWindow]);

  const target = portalContainer ?? ownerWindow.document.body;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={page.title}
      className="fixed inset-0 z-[120] flex flex-col bg-background text-foreground [-webkit-app-region:no-drag]"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b bg-card px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <DashboardPageGlyph icon={page.icon} className="size-4 shrink-0 text-muted-foreground" />
          <h2 className="truncate text-sm font-semibold">{page.title}</h2>
          <span className="truncate text-xs text-muted-foreground">{ownerName}</span>
          {isMain ? (
            <Badge variant="info" size="sm">
              <StarIcon aria-hidden />
              <T>Main</T>
            </Badge>
          ) : null}
          {page.nextRefreshAt ? (
            <Badge variant="outline" size="sm">
              <RefreshCwIcon aria-hidden />
              <T>Live</T>
            </Badge>
          ) : null}
          {page.html !== undefined ? (
            <Badge variant={interactive ? "info" : "secondary"} size="sm">
              {interactive ? <T>Interactive</T> : <T>Static preview</T>}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {page.html !== undefined ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setInteractive((current) => !current)}
            >
              {interactive ? <EyeIcon aria-hidden /> : <PlayIcon aria-hidden />}
              {interactive ? <T>Return to static preview</T> : <T>Run scripts</T>}
            </Button>
          ) : null}
          {onOpenChat ? (
            <Button type="button" size="xs" variant="outline" onClick={onOpenChat}>
              <MessageSquareIcon aria-hidden />
              <T>Open chat</T>
            </Button>
          ) : null}
          <Button type="button" size="xs" variant="outline" onClick={onPopout}>
            <AppWindowIcon aria-hidden />
            <T>Pop out</T>
          </Button>
          <Button type="button" size="xs" variant="secondary" onClick={onExit}>
            <Minimize2Icon aria-hidden />
            <T>Exit fullscreen</T>
            <Kbd>Esc</Kbd>
          </Button>
        </div>
      </header>
      {page.html !== undefined ? (
        <iframe
          title={page.title}
          sandbox={interactive ? "allow-scripts" : ""}
          referrerPolicy="no-referrer"
          srcDoc={buildDashboardFullscreenHtmlSrcDoc(page.html, interactive)}
          className="block min-h-0 w-full flex-1 border-0 bg-background"
        />
      ) : page.markdown && page.markdown.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-auto p-6 scrollbar-gutter-both">
          <div className="mx-auto max-w-6xl">
            <DashboardRichPageView
              markdown={page.markdown}
              locale={locale}
              dark={dark}
              annotateMode={false}
              pinnedNotes={[]}
              dispatchedActions={new Set()}
              onPinTarget={() => undefined}
              onRunAction={() => undefined}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="text-sm text-muted-foreground">
            <T>This page has no content yet.</T>
          </p>
        </div>
      )}
    </div>,
    target,
  );
}

function EnvironmentDashboard({
  environment,
  showLabel,
  initialTab = "cards",
  initialPageId = null,
  close,
  fullscreenPageId,
  onFullscreenPageIdChange,
}: {
  readonly environment: OpenBotEnvironment;
  readonly showLabel: boolean;
  readonly initialTab?: BotDashboardTab;
  readonly initialPageId?: string | null;
  readonly close: () => void;
  readonly fullscreenPageId: string | null;
  readonly onFullscreenPageIdChange: (pageId: string | null) => void;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { resolvedTheme } = useTheme();
  const createThread = useNewThreadHandler();
  const titleId = useId();
  const bodyId = useId();
  const passwordId = useId();
  const askPromptId = useId();
  const pinInputId = useId();
  const renameInputId = useId();
  const ownerWindow = useOwnerWindow();
  const botDms = useBotDirectMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { copyToClipboard, isCopied: isPublicLinkCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Public link copied` }),
  });
  const cardsSnapshot = useAtomValue(
    serverEnvironment.openbotDashboard({ environmentId, input: {} }),
  );
  const snapshot = useAtomValue(
    serverEnvironment.openbotDashboardPages({ environmentId, input: {} }),
  );
  const canEdit = useAtomValue(
    serverEnvironment.openbotDashboardPagesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotDashboardPagesAction);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [preferPage, setPreferPage] = useState(initialTab === "pages" && initialPageId === null);
  const [selectedView, setSelectedView] = useState<string | null>(() => {
    if (initialPageId) return initialPageId;
    const persisted = readPersistedDashboardView(environmentId);
    if (initialTab === "pages" && persisted === DASHBOARD_CARDS_VIEW) return null;
    return persisted;
  });
  const [loadedPage, setLoadedPage] = useState<OpenBotDashboardPage | null>(null);
  const [failedReadPageId, setFailedReadPageId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [annotateMode, setAnnotateMode] = useState(false);
  const [pinnedNotes, setPinnedNotes] = useState<ReadonlyArray<PinnedDashboardNote>>([]);
  const [spatialPins, setSpatialPins] = useState<
    ReadonlyArray<{
      readonly id: string;
      readonly pageId: string;
      readonly xPct: number;
      readonly yPct: number;
      readonly note: string;
      readonly resolved: boolean;
    }>
  >([]);
  const [activeSpatialPinId, setActiveSpatialPinId] = useState<string | null>(null);
  const [draftSpatialCoords, setDraftSpatialCoords] = useState<{
    readonly xPct: number;
    readonly yPct: number;
  } | null>(null);
  const [draftSpatialText, setDraftSpatialText] = useState("");
  const [pinDraftTarget, setPinDraftTarget] = useState<{
    readonly partId: string;
    readonly label: string;
    readonly context: string;
  } | null>(null);
  const [pinDraftText, setPinDraftText] = useState("");
  const [batchedChoices, setBatchedChoices] = useState<
    ReadonlyArray<{
      readonly key: string;
      readonly actionId: string;
      readonly label: string;
      readonly blockContext: string;
    }>
  >([]);
  const [updatePrompt, setUpdatePrompt] = useState("");
  const [askingUpdate, setAskingUpdate] = useState(false);
  const [modelChoiceByPage, setModelChoiceByPage] = useState<Readonly<Record<string, string>>>({});
  const [selectionQuote, setSelectionQuote] = useState<DashboardSelectionQuote | null>(null);
  const [popout, setPopout] = useState<DashboardPopoutHandle | null>(null);
  const [protectionDraft, setProtectionDraft] = useState<{
    readonly pageId: string;
    readonly mode: "public" | "password";
    readonly password: string;
  } | null>(null);
  const readSeq = useRef(0);
  const pageContentRef = useRef<HTMLDivElement | null>(null);
  const askInputRef = useRef<HTMLInputElement | null>(null);
  const selectingQuoteRef = useRef(false);
  const popoutRef = useRef<DashboardPopoutHandle | null>(null);

  const cardsList = AsyncResult.isSuccess(cardsSnapshot) ? cardsSnapshot.value : null;
  const list = AsyncResult.isSuccess(snapshot) ? snapshot.value : null;
  const pages = list?.pages ?? [];
  const mainPageId = list?.mainPageId ?? null;
  const hasCards = cardsList === null || cardsList.cards.length > 0;
  const showCards = hasCards || pages.length === 0;
  const knownViews: readonly string[] =
    list !== null
      ? showCards
        ? [...pages.map((page) => page.id), DASHBOARD_CARDS_VIEW]
        : pages.map((page) => page.id)
      : [];
  const resolvedPageId =
    preferPage && selectedView === null && pages.length > 0
      ? mainPageId && pages.some((page) => page.id === mainPageId)
        ? mainPageId
        : (pages[0]?.id ?? null)
      : activeDashboardPageId(pages, hasCards, selectedView, mainPageId);
  const activeView = resolvedPageId ?? DASHBOARD_CARDS_VIEW;
  const selectedSummary =
    resolvedPageId !== null ? (pages.find((page) => page.id === resolvedPageId) ?? null) : null;
  const selectedId = selectedSummary?.id ?? null;
  const selectedUpdatedAt = selectedSummary?.updatedAt ?? null;
  const activePage =
    selectedSummary !== null && loadedPage?.id === selectedSummary.id ? loadedPage : null;
  const isFullscreenOpen =
    fullscreenPageId !== null && activePage !== null && activePage.id === fullscreenPageId;

  const selectView = (view: string) => {
    setPreferPage(false);
    setSelectedView(view);
    writePersistedDashboardView(environmentId, view);
    setRenamingPageId(null);
    setPinDraftTarget(null);
    setPinDraftText("");
    setPinnedNotes([]);
    setBatchedChoices([]);
    setProtectionDraft(null);
    onFullscreenPageIdChange(null);
  };

  const tabControl = useDashboardTabs({
    scopeId: environmentId,
    activeView,
    knownViews,
    onSelect: selectView,
  });

  const fetchSelectedPage = useEffectEvent((pageId: string, _revision: string | null) => {
    const seq = ++readSeq.current;
    void runAction({ environmentId, input: { _tag: "read", pageId } }).then((result) => {
      if (readSeq.current !== seq) return;
      if (result._tag === "Success" && result.value._tag === "page") {
        setLoadedPage(result.value.page);
        setFailedReadPageId(result.value.page === null ? pageId : null);
      } else {
        setFailedReadPageId(pageId);
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the active dashboard page's full body from the host when the selected tab or its revision changes.
  useEffect(() => {
    if (selectedId === null) return;
    fetchSelectedPage(selectedId, selectedUpdatedAt);
  }, [selectedId, selectedUpdatedAt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track text selection inside the dashboard page document via ownerWindow to position the floating quote popover.
  useEffect(() => {
    const doc = ownerWindow.document;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-quote-popover]")) return;
      selectingQuoteRef.current = true;
      setSelectionQuote(null);
    };
    const onPointerUp = () => {
      if (!selectingQuoteRef.current) return;
      selectingQuoteRef.current = false;
      setSelectionQuote(readDashboardSelectionQuote(ownerWindow, pageContentRef.current));
    };
    const onSelectionChange = () => {
      const sel = ownerWindow.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelectionQuote(null);
      } else if (!selectingQuoteRef.current) {
        setSelectionQuote(readDashboardSelectionQuote(ownerWindow, pageContentRef.current));
      }
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointerup", onPointerUp, true);
    doc.addEventListener("selectionchange", onSelectionChange);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointerup", onPointerUp, true);
      doc.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [ownerWindow]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync active pop-out window ref so unmount can close it cleanly.
  useEffect(() => {
    popoutRef.current = popout;
  }, [popout]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close any popped-out dashboard page window when the dashboard modal unmounts.
  useEffect(
    () => () => {
      popoutRef.current?.cleanup();
      popoutRef.current = null;
    },
    [],
  );

  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const modelChoices: readonly DashboardPageModelChoice[] = (serverConfig?.providers ?? []).flatMap(
    (provider) => {
      if (!provider.enabled) return [];
      return provider.models.map((model) => ({
        key: `${provider.instanceId}\u0000${model.slug}`,
        instanceId: provider.instanceId,
        model: model.slug,
        label: `${model.name} (${provider.displayName ?? provider.driver})`,
      }));
    },
  );
  const selectedModelKey = selectedSummary
    ? (modelChoiceByPage[selectedSummary.id] ?? DEFAULT_MODEL_CHOICE)
    : DEFAULT_MODEL_CHOICE;
  const selectedModelChoice =
    selectedModelKey !== DEFAULT_MODEL_CHOICE
      ? (modelChoices.find((choice) => choice.key === selectedModelKey) ?? null)
      : null;
  const ownerOptions = [
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
    ...(bots.some((bot) => bot.id === "code") ? [] : [{ id: "code", name: gt`Code` }]),
  ];
  const effectiveAgentId = ownerOptions.some((owner) => owner.id === selectedAgentId)
    ? selectedAgentId
    : (ownerOptions[0]?.id ?? "code");
  const isReadingPage =
    selectedSummary !== null && activePage === null && failedReadPageId !== selectedSummary.id;
  const botNameOf = (agentId: string) =>
    ownerOptions.find((owner) => owner.id === agentId)?.name ?? agentId;

  const dispatch = async (actionKey: string, input: OpenBotDashboardPageAction) => {
    setBusyAction(actionKey);
    const result = await runAction({ environmentId, input });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update dashboard page`,
        description: formatEnvironmentQueryError(result.cause, m) ?? undefined,
      });
    }
    return result;
  };

  const readPageNow = async (pageId: string) => {
    setPreferPage(false);
    setSelectedView(pageId);
    writePersistedDashboardView(environmentId, pageId);
    setFailedReadPageId(null);
    const seq = ++readSeq.current;
    const result = await runAction({ environmentId, input: { _tag: "read", pageId } });
    if (readSeq.current !== seq) return;
    if (result._tag === "Success" && result.value._tag === "page") {
      setLoadedPage(result.value.page);
    } else {
      setFailedReadPageId(pageId);
    }
  };

  const handleCreate = async () => {
    const title = newTitle.trim();
    if (!title || !effectiveAgentId || busyAction !== null) return;
    const result = await dispatch("create", {
      _tag: "create",
      agentId: effectiveAgentId,
      title,
      markdown: newBody,
    });
    if (result._tag === "Success" && result.value._tag === "saved") {
      setNewTitle("");
      setNewBody("");
      setCreating(false);
      selectView(result.value.pageId);
      await readPageNow(result.value.pageId);
    }
  };

  const handleRenameSubmit = async (page: OpenBotDashboardPageSummary) => {
    const nextTitle = renameTitle.trim();
    if (!nextTitle || nextTitle === page.title || busyAction !== null) {
      setRenamingPageId(null);
      return;
    }
    const result = await dispatch(`rename:${page.id}`, {
      _tag: "update",
      pageId: page.id,
      title: nextTitle,
    });
    if (result._tag === "Success") {
      setRenamingPageId(null);
      await readPageNow(page.id);
    }
  };

  const handleSetMain = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    await dispatch(`setMain:${page.id}`, { _tag: "setMain", pageId: page.id });
  };

  const handleSetIcon = async (
    page: OpenBotDashboardPageSummary,
    icon: OpenBotDashboardPageIcon | null,
  ) => {
    if (busyAction !== null) return;
    const result = await dispatch(`setIcon:${page.id}`, {
      _tag: "setIcon",
      pageId: page.id,
      icon,
    });
    if (result._tag === "Success") {
      await readPageNow(page.id);
    }
  };

  const handleSendFeedback = async (page: OpenBotDashboardPageSummary, overridePrompt?: string) => {
    const trimmed = (overridePrompt ?? updatePrompt).trim();
    const isManualRefresh = overridePrompt !== undefined;
    if (
      (trimmed.length === 0 && pinnedNotes.length === 0 && batchedChoices.length === 0) ||
      askingUpdate
    ) {
      return;
    }
    const ownerBot = bots.find((bot) => bot.id === page.agentId) ?? bots[0];
    if (!ownerBot) {
      toastManager.add({
        type: "error",
        title: gt`No bot available to update this page`,
      });
      return;
    }
    const segments: string[] = [];
    if (!isManualRefresh) {
      for (const choice of batchedChoices) {
        segments.push(
          `Action "${choice.label}" (action:${choice.actionId}):\n> ${choice.blockContext.replaceAll("\n", "\n> ")}`,
        );
      }
      for (const note of pinnedNotes) {
        segments.push(
          `Section "${note.label}":\n> ${note.context.replaceAll("\n", "\n> ")}\nNote: ${note.note}`,
        );
      }
    }
    if (trimmed.length > 0) {
      segments.push(trimmed);
    }
    const prompt = isManualRefresh
      ? trimmed
      : pinnedNotes.length > 0 || batchedChoices.length > 0
        ? `Feedback on dashboard page "${page.title}" (${page.id}):\n\n${segments.join("\n\n")}`
        : `Update the dashboard page "${page.title}" (${page.id}): ${trimmed}`;
    const pageModelKey = modelChoiceByPage[page.id] ?? DEFAULT_MODEL_CHOICE;
    const pickedModel =
      pageModelKey !== DEFAULT_MODEL_CHOICE
        ? (modelChoices.find((choice) => choice.key === pageModelKey) ?? null)
        : null;
    setAskingUpdate(true);
    const draft = await createThread(scopeProjectRef(environmentId, ownerBot.projectId), {
      prompt,
    }).catch(() => null);
    setAskingUpdate(false);
    if (draft) {
      if (pickedModel) {
        useComposerDraftStore.getState().setModelSelection(
          draft.draftId,
          {
            instanceId: pickedModel.instanceId,
            model: pickedModel.model,
          },
          { explicit: true },
        );
      }
      if (!isManualRefresh) {
        setUpdatePrompt("");
        setPinnedNotes([]);
        setBatchedChoices([]);
        setSpatialPins((current) => current.filter((pin) => pin.pageId !== page.id));
        setPinDraftTarget(null);
        setPinDraftText("");
      }
      toastManager.add({
        type: "success",
        title: isManualRefresh
          ? gt`Opened refresh draft with ${{ agent: ownerBot.name }}`
          : gt`Sent feedback to ${{ agent: ownerBot.name }}`,
      });
      close();
    }
  };

  const handleRefreshPage = (page: OpenBotDashboardPageSummary) => {
    void handleSendFeedback(
      page,
      `Refresh and regenerate the dashboard page "${page.title}" (${page.id}) with the latest data.`,
    );
  };

  const handlePopoutPage = (page: OpenBotDashboardPageSummary) => {
    if (popout && popout.pageId === page.id && !popout.win.closed) {
      popout.win.focus();
      return;
    }
    popout?.cleanup();
    const opened = openDashboardPagePopout(ownerWindow, page.id, page.title, () => {
      setPopout((current) => (current?.pageId === page.id ? null : current));
    });
    if (!opened) {
      toastManager.add({
        type: "error",
        title: gt`Could not open pop-out window`,
      });
      return;
    }
    setPopout(opened);
  };

  const handleAskAboutSelection = () => {
    if (!selectionQuote) return;
    const quoted = `“${selectionQuote.text}” `;
    setUpdatePrompt((current) => (current.trim() ? `${current.trimEnd()}\n${quoted}` : quoted));
    setSelectionQuote(null);
    ownerWindow.getSelection()?.removeAllRanges();
    askInputRef.current?.focus({ preventScroll: true });
  };

  const handlePinSelectionQuote = () => {
    if (!selectionQuote || !selectedSummary) return;
    setPinDraftTarget({
      partId: `quote:${selectedSummary.id}:${Date.now()}`,
      label: gt`Selected text`,
      context: selectionQuote.text,
    });
    setPinDraftText("");
    setSelectionQuote(null);
    ownerWindow.getSelection()?.removeAllRanges();
  };

  const handleToggleMarkdownAction = (
    action: ParsedActionLink,
    blockContext: string,
    actionKey: string,
  ) => {
    setBatchedChoices((current) => {
      if (current.some((item) => item.key === actionKey)) {
        return current.filter((item) => item.key !== actionKey);
      }
      return [
        ...current,
        {
          key: actionKey,
          actionId: action.id,
          label: action.label,
          blockContext,
        },
      ];
    });
  };

  const openVisualLink = (url: string) => {
    const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
    if (externalLinks) {
      void externalLinks.open(url).catch(() => undefined);
      return;
    }
    if (window.desktopBridge?.openExternal) {
      void window.desktopBridge.openExternal(url).catch(() => undefined);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleAddPinnedNote = () => {
    const noteText = pinDraftText.trim();
    if (!noteText || !selectedSummary) return;
    const target = pinDraftTarget ?? {
      partId: `page:${selectedSummary.id}`,
      label: selectedSummary.title,
      context: selectedSummary.title,
    };
    setPinnedNotes((current) => [
      ...current,
      {
        id: `${target.partId}:${Date.now()}:${current.length}`,
        partId: target.partId,
        label: target.label,
        context: target.context,
        note: noteText,
      },
    ]);
    setPinDraftTarget(null);
    setPinDraftText("");
  };

  const handlePublish = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    const result = await dispatch(`publish:${page.id}`, {
      _tag: "publish",
      pageId: page.id,
      expectedUpdatedAt: page.updatedAt,
      expectedPublishedAt: page.publishedAt ?? null,
    });
    if (result._tag === "Success") {
      await readPageNow(page.id);
    }
  };

  const handleUnpublish = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    const result = await dispatch(`unpublish:${page.id}`, {
      _tag: "unpublish",
      pageId: page.id,
    });
    if (result._tag === "Success") {
      setProtectionDraft(null);
      await readPageNow(page.id);
    }
  };

  const handleSetProtection = async (
    page: OpenBotDashboardPageSummary,
    password: string | null,
  ) => {
    if (busyAction !== null) return;
    const result = await dispatch(`protection:${page.id}`, {
      _tag: "setProtection",
      pageId: page.id,
      password,
      expectedUpdatedAt: page.updatedAt,
      expectedPublishedAt: page.publishedAt ?? null,
    });
    if (result._tag === "Success") {
      setProtectionDraft(null);
      await readPageNow(page.id);
    }
  };

  const handleDelete = async (page: OpenBotDashboardPageSummary) => {
    if (busyAction !== null) return;
    const confirmed = await requestConfirmDialog(gt`Delete page "${{ title: page.title }}"?`, {
      variant: "destructive",
    });
    if (!confirmed) return;
    const result = await dispatch(`delete:${page.id}`, {
      _tag: "delete",
      pageId: page.id,
    });
    if (result._tag === "Success") {
      if (selectedId === page.id) {
        setSelectedView(null);
        writePersistedDashboardView(environmentId, null);
        setLoadedPage(null);
        setProtectionDraft(null);
        setPinnedNotes([]);
        setPinDraftTarget(null);
        onFullscreenPageIdChange(null);
      }
    }
  };

  const currentProtectionMode: "public" | "password" =
    selectedSummary !== null && protectionDraft?.pageId === selectedSummary.id
      ? protectionDraft.mode
      : selectedSummary?.protected
        ? "password"
        : "public";
  const currentPasswordValue =
    selectedSummary !== null && protectionDraft?.pageId === selectedSummary.id
      ? protectionDraft.password
      : "";

  return (
    <section className="space-y-4">
      {showLabel ? <h3 className="font-medium">{environment.label}</h3> : null}

      {pages.length > 0 || (list !== null && canEdit) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
          {pages.length > 0 ? (
            <DashboardTabs
              pages={pages}
              mainPageId={mainPageId}
              activeView={activeView}
              showCards={showCards}
              control={tabControl}
              onSelect={selectView}
              canRename={canEdit && busyAction === null}
              onRenamePage={(page) => {
                selectView(page.id);
                setRenamingPageId(page.id);
                setRenameTitle(page.title);
              }}
            />
          ) : (
            <span className="text-xs text-muted-foreground">
              {initialTab === "pages" ? <T>No saved pages yet</T> : null}
            </span>
          )}
          {canEdit ? (
            <div className="shrink-0">
              <Button
                type="button"
                size="xs"
                variant={creating ? "outline" : "default"}
                onClick={() => setCreating((open) => !open)}
              >
                {creating ? <XIcon aria-hidden /> : <PlusIcon aria-hidden />}
                {creating ? <T>Cancel</T> : <T>New page</T>}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {AsyncResult.isFailure(snapshot) && initialTab === "pages" ? (
        <p role="alert" className="text-sm text-destructive">
          {formatEnvironmentQueryError(snapshot.cause, m)}
        </p>
      ) : null}

      {creating && canEdit ? (
        <form
          className="grid gap-3 rounded-xl border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={titleId}>
                <T>Page title</T>
              </Label>
              <Input
                id={titleId}
                value={newTitle}
                maxLength={80}
                placeholder={gt`Weekly operations summary`}
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">
                <T>Owner</T>
              </span>
              <Select
                value={effectiveAgentId}
                onValueChange={(value) => {
                  if (value) setSelectedAgentId(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Owner`}>
                  <SelectValue>{(value: string) => botNameOf(value)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  {ownerOptions.map((owner) => (
                    <SelectItem key={owner.id} value={owner.id}>
                      {owner.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={bodyId}>
              <T>Markdown or blocks body</T>
            </Label>
            <Textarea
              id={bodyId}
              rows={6}
              value={newBody}
              placeholder={gt`# Overview\n\nWrite markdown, stats, chart, columns, or [Action](action:run) links…`}
              onChange={(event) => setNewBody(event.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyAction !== null}
              onClick={() => setCreating(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={
                busyAction !== null || newTitle.trim().length === 0 || effectiveAgentId.length === 0
              }
            >
              <T>Create page</T>
            </Button>
          </div>
        </form>
      ) : null}

      {selectedSummary === null ? (
        <DashboardGrid environment={environment} showLabel={false} close={close} />
      ) : (
        <div className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {canEdit ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="outline"
                          disabled={busyAction !== null}
                          aria-label={gt`Change page icon`}
                        >
                          <DashboardPageGlyph icon={selectedSummary.icon} className="size-3.5" />
                        </Button>
                      }
                    />
                    <MenuPopup align="start" className="w-60">
                      <div className="grid grid-cols-5 gap-1 p-1.5">
                        <Button
                          type="button"
                          size="icon-xs"
                          variant={selectedSummary.icon === undefined ? "secondary" : "ghost"}
                          aria-label={gt`Default icon`}
                          onClick={() => void handleSetIcon(selectedSummary, null)}
                        >
                          <LayoutGridIcon className="size-3.5" aria-hidden />
                        </Button>
                        {PAGE_ICON_OPTIONS.map((iconName) => (
                          <Button
                            key={iconName}
                            type="button"
                            size="icon-xs"
                            variant={selectedSummary.icon === iconName ? "secondary" : "ghost"}
                            aria-label={iconName}
                            onClick={() => void handleSetIcon(selectedSummary, iconName)}
                          >
                            <DashboardPageGlyph icon={iconName} className="size-3.5" />
                          </Button>
                        ))}
                      </div>
                    </MenuPopup>
                  </Menu>
                ) : (
                  <DashboardPageGlyph
                    icon={selectedSummary.icon}
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                )}
                {renamingPageId === selectedSummary.id ? (
                  <form
                    className="flex flex-wrap items-center gap-1.5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleRenameSubmit(selectedSummary);
                    }}
                  >
                    <Label htmlFor={renameInputId} className="sr-only">
                      <T>Rename page</T>
                    </Label>
                    <Input
                      id={renameInputId}
                      size="sm"
                      autoFocus
                      maxLength={80}
                      value={renameTitle}
                      disabled={busyAction !== null}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setRenamingPageId(null);
                      }}
                      onChange={(event) => setRenameTitle(event.target.value)}
                    />
                    <Button
                      type="submit"
                      size="xs"
                      disabled={busyAction !== null || renameTitle.trim().length === 0}
                    >
                      <T>Save</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRenamingPageId(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                  </form>
                ) : (
                  <div className="flex min-w-0 items-center gap-1">
                    <h4 className="truncate text-base font-semibold">{selectedSummary.title}</h4>
                    {canEdit ? (
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost"
                        disabled={busyAction !== null}
                        aria-label={gt`Rename ${{ title: selectedSummary.title }}`}
                        onClick={() => {
                          setRenamingPageId(selectedSummary.id);
                          setRenameTitle(selectedSummary.title);
                        }}
                      >
                        <PencilIcon className="size-3" aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                )}
                {mainPageId === selectedSummary.id ? (
                  <Badge variant="info" size="sm">
                    <StarIcon aria-hidden />
                    <T>Main</T>
                  </Badge>
                ) : null}
                {selectedSummary.protected ? (
                  <Badge variant="secondary" size="sm">
                    <LockIcon aria-hidden />
                    <T>Password</T>
                  </Badge>
                ) : selectedSummary.publicUrl ? (
                  <Badge variant="outline" size="sm">
                    <GlobeIcon aria-hidden />
                    <T>Public</T>
                  </Badge>
                ) : null}
                {selectedSummary.publicOutdated ? (
                  <Badge variant="warning" size="sm">
                    <T>Outdated</T>
                  </Badge>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{botNameOf(selectedSummary.agentId)}</span>
                <span aria-hidden>·</span>
                <span>{formatPageUpdatedAt(selectedSummary.updatedAt, locale)}</span>
                {selectedSummary.sources && selectedSummary.sources.length > 0 ? (
                  <>
                    <span aria-hidden>·</span>
                    <span>
                      {gt`${plural(
                        { count: selectedSummary.sources.length },
                        {
                          one: part`${{ count: selectedSummary.sources.length }} source`,
                          other: part`${{ count: selectedSummary.sources.length }} sources`,
                        },
                      )}`}
                    </span>
                  </>
                ) : null}
              </div>
              {selectedSummary.publicUrl ? (
                <a
                  href={selectedSummary.publicUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex max-w-full items-center gap-1 truncate text-xs text-foreground underline underline-offset-2"
                >
                  <span className="truncate">{selectedSummary.publicUrl}</span>
                  <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
                </a>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(() => {
                const ownerBot = bots.find((bot) => bot.id === selectedSummary.agentId);
                return ownerBot ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      close();
                      void botDms.open(environmentId, ownerBot);
                    }}
                  >
                    <MessageSquareIcon aria-hidden />
                    <T>Open chat</T>
                  </Button>
                ) : null;
              })()}
              <Button
                type="button"
                size="xs"
                variant={isFullscreenOpen ? "secondary" : "outline"}
                disabled={activePage === null}
                onClick={() => onFullscreenPageIdChange(selectedSummary.id)}
              >
                <Maximize2Icon aria-hidden />
                <T>Fullscreen</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={popout?.pageId === selectedSummary.id ? "secondary" : "outline"}
                disabled={activePage === null}
                onClick={() => handlePopoutPage(selectedSummary)}
              >
                <AppWindowIcon aria-hidden />
                <T>Pop out</T>
              </Button>
              {bots.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={askingUpdate}
                  onClick={() => handleRefreshPage(selectedSummary)}
                >
                  <RefreshCwIcon aria-hidden />
                  <T>Refresh</T>
                </Button>
              ) : null}
              {selectedSummary.publicUrl ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => copyToClipboard(selectedSummary.publicUrl!, undefined)}
                >
                  {isPublicLinkCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  {isPublicLinkCopied ? <T>Copied link</T> : <T>Copy public link</T>}
                </Button>
              ) : null}
              {bots.length > 0 && activePage?.html === undefined ? (
                <Button
                  type="button"
                  size="xs"
                  variant={annotateMode ? "default" : "outline"}
                  aria-pressed={annotateMode}
                  onClick={() => setAnnotateMode((on) => !on)}
                >
                  <PinIcon aria-hidden />
                  <T>Pin note</T>
                </Button>
              ) : null}
              {canEdit ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busyAction !== null || mainPageId === selectedSummary.id}
                    onClick={() => void handleSetMain(selectedSummary)}
                  >
                    <StarIcon aria-hidden />
                    <T>Set as main</T>
                  </Button>
                  {selectedSummary.publicUrl ? (
                    <>
                      {selectedSummary.publicOutdated ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busyAction !== null || list?.canPublish !== true}
                          onClick={() => void handlePublish(selectedSummary)}
                        >
                          <UploadIcon aria-hidden />
                          <T>Republish</T>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyAction !== null}
                        onClick={() => void handleUnpublish(selectedSummary)}
                      >
                        <T>Unpublish</T>
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busyAction !== null || list?.canPublish !== true}
                      onClick={() => void handlePublish(selectedSummary)}
                    >
                      <UploadIcon aria-hidden />
                      <T>Publish</T>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive-outline"
                    disabled={busyAction !== null}
                    onClick={() => void handleDelete(selectedSummary)}
                  >
                    <Trash2Icon aria-hidden />
                    <T>Delete</T>
                  </Button>
                </>
              ) : null}
            </div>
          </div>

          {canEdit && (selectedSummary.publicUrl || list?.canPublish === true) ? (
            <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border bg-muted/30 p-3">
              <div className="space-y-1">
                <span className="text-xs font-medium">
                  <T>Access protection</T>
                </span>
                <ToggleGroup
                  aria-label={gt`Page access protection`}
                  size="sm"
                  value={[currentProtectionMode]}
                  onValueChange={(next) => {
                    const mode = next[0];
                    if (mode !== "public" && mode !== "password") return;
                    if (mode === "public") {
                      setProtectionDraft({
                        pageId: selectedSummary.id,
                        mode: "public",
                        password: "",
                      });
                      if (selectedSummary.protected) {
                        void handleSetProtection(selectedSummary, null);
                      }
                    } else {
                      setProtectionDraft({
                        pageId: selectedSummary.id,
                        mode: "password",
                        password: "",
                      });
                    }
                  }}
                >
                  <Toggle value="public">
                    <GlobeIcon aria-hidden />
                    <T>Public</T>
                  </Toggle>
                  <Toggle value="password">
                    <LockIcon aria-hidden />
                    <T>Password</T>
                  </Toggle>
                </ToggleGroup>
              </div>
              {currentProtectionMode === "password" ? (
                <form
                  className="flex min-w-0 flex-1 flex-wrap items-end justify-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const trimmed = currentPasswordValue.trim();
                    if (trimmed.length > 0) {
                      void handleSetProtection(selectedSummary, trimmed);
                    }
                  }}
                >
                  <div className="grid min-w-44 flex-1 gap-1">
                    <Label htmlFor={passwordId}>
                      <T>Page password</T>
                    </Label>
                    <Input
                      id={passwordId}
                      type="password"
                      size="sm"
                      value={currentPasswordValue}
                      placeholder={gt`Enter a password`}
                      onChange={(event) =>
                        setProtectionDraft({
                          pageId: selectedSummary.id,
                          mode: "password",
                          password: event.target.value,
                        })
                      }
                    />
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busyAction !== null || currentPasswordValue.trim().length === 0}
                  >
                    <T>Save password</T>
                  </Button>
                </form>
              ) : null}
            </div>
          ) : null}

          {isReadingPage ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              <T>Loading page content…</T>
            </p>
          ) : activePage === null ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              <T>Could not load this page's content.</T>
            </p>
          ) : activePage.html !== undefined ? (
            <ChatVisualReply
              data={{
                kind: "chat-visual",
                title: activePage.title,
                html: activePage.html,
                height: 480,
              }}
              onOpenLink={openVisualLink}
              onQuote={
                bots.length > 0
                  ? (quotedText) => {
                      const trimmed = quotedText.trim();
                      if (!trimmed) return;
                      setPinnedNotes((current) => [
                        ...current,
                        {
                          id: `quote:${Date.now()}:${current.length}`,
                          partId: `visual:${activePage.id}`,
                          label: activePage.title,
                          context: trimmed,
                          note: gt`Quoted selection`,
                        },
                      ]);
                    }
                  : undefined
              }
              onMessage={
                bots.length > 0
                  ? (text) => {
                      const trimmed = text.trim();
                      if (!trimmed) return;
                      setUpdatePrompt((current) =>
                        current.trim() ? `${current.trimEnd()}\n${trimmed}` : trimmed,
                      );
                    }
                  : undefined
              }
            />
          ) : (
            <div
              ref={pageContentRef}
              className={cn(
                "relative max-h-[34rem] overflow-auto rounded-lg border bg-background p-4",
                annotateMode && "cursor-crosshair ring-1 ring-primary/40",
              )}
              onClick={(event) => {
                if (!annotateMode || !selectedSummary) return;
                const target = event.target as HTMLElement | null;
                if (target?.closest("[data-spatial-pin]")) return;
                const rect = event.currentTarget.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const xPct = Math.round(
                  Math.min(96, Math.max(4, ((event.clientX - rect.left) / rect.width) * 100)),
                );
                const yPct = Math.round(
                  Math.min(
                    96,
                    Math.max(
                      4,
                      ((event.clientY - rect.top + event.currentTarget.scrollTop) /
                        Math.max(event.currentTarget.scrollHeight, rect.height)) *
                        100,
                    ),
                  ),
                );
                setDraftSpatialCoords({ xPct, yPct });
                setDraftSpatialText("");
                setActiveSpatialPinId(null);
              }}
            >
              {activePage.markdown && activePage.markdown.length > 0 ? (
                <DashboardRichPageView
                  markdown={activePage.markdown}
                  locale={locale}
                  dark={resolvedTheme === "dark"}
                  annotateMode={annotateMode}
                  pinnedNotes={pinnedNotes}
                  dispatchedActions={new Set(batchedChoices.map((choice) => choice.key))}
                  onPinTarget={(target) => {
                    setPinDraftTarget(target);
                    setPinDraftText("");
                  }}
                  onRunAction={(action, blockContext, actionKey) =>
                    handleToggleMarkdownAction(action, blockContext, actionKey)
                  }
                />
              ) : (
                <span className="text-sm text-muted-foreground">
                  <T>This page has no content yet.</T>
                </span>
              )}

              {spatialPins
                .filter((pin) => pin.pageId === selectedSummary.id)
                .map((pin, index) => {
                  const isOpen = activeSpatialPinId === pin.id;
                  return (
                    <div
                      key={pin.id}
                      data-spatial-pin="true"
                      className="absolute z-20 -translate-x-1/2 -translate-y-1/2"
                      style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%` }}
                    >
                      <button
                        type="button"
                        aria-label={gt`Comment pin #${{ index: String(index + 1) }}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setActiveSpatialPinId(isOpen ? null : pin.id);
                        }}
                        className={cn(
                          "flex size-6 items-center justify-center rounded-full border text-2xs font-semibold shadow-sm transition-transform hover:scale-110",
                          pin.resolved
                            ? "border-border bg-muted text-muted-foreground"
                            : "border-primary bg-primary text-primary-foreground",
                        )}
                      >
                        {index + 1}
                      </button>
                      {isOpen ? (
                        <div className="absolute top-7 left-1/2 z-30 w-56 -translate-x-1/2 rounded-lg border bg-popover p-2.5 text-xs text-popover-foreground shadow-lg">
                          <p className="whitespace-pre-wrap wrap-anywhere">{pin.note}</p>
                          <div className="mt-2 flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() =>
                                setSpatialPins((current) =>
                                  current.map((item) =>
                                    item.id === pin.id
                                      ? { ...item, resolved: !item.resolved }
                                      : item,
                                  ),
                                )
                              }
                            >
                              {pin.resolved ? <T>Reopen</T> : <T>Resolve</T>}
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Delete comment pin`}
                              onClick={() => {
                                setSpatialPins((current) =>
                                  current.filter((item) => item.id !== pin.id),
                                );
                                setPinnedNotes((current) =>
                                  current.filter((item) => item.id !== pin.id),
                                );
                                setActiveSpatialPinId(null);
                              }}
                            >
                              <Trash2Icon className="size-3" aria-hidden />
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}

              {selectionQuote && bots.length > 0 ? (
                <div
                  data-quote-popover=""
                  data-comment-ui=""
                  role="toolbar"
                  aria-label={gt`Selection actions`}
                  className="absolute z-30 flex items-center gap-1 rounded-lg border bg-popover p-1 shadow-md"
                  style={{ left: selectionQuote.left, top: selectionQuote.top }}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={(event) => event.stopPropagation()}
                >
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={handleAskAboutSelection}
                  >
                    <MessageSquarePlusIcon className="size-3" aria-hidden />
                    <T>Ask about selection</T>
                  </Button>
                  <Button type="button" size="xs" variant="ghost" onClick={handlePinSelectionQuote}>
                    <PinIcon className="size-3" aria-hidden />
                    <T>Pin quote</T>
                  </Button>
                </div>
              ) : null}

              {draftSpatialCoords && selectedSummary ? (
                <form
                  data-spatial-pin="true"
                  className="absolute z-30 w-64 -translate-x-1/2 rounded-lg border border-primary bg-popover p-2.5 text-xs shadow-lg"
                  style={{
                    left: `${Math.min(82, Math.max(18, draftSpatialCoords.xPct))}%`,
                    top: `${draftSpatialCoords.yPct}%`,
                  }}
                  onClick={(event) => event.stopPropagation()}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const trimmed = draftSpatialText.trim();
                    if (!trimmed) return;
                    const pinId = `pin:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
                    setSpatialPins((current) => [
                      ...current,
                      {
                        id: pinId,
                        pageId: selectedSummary.id,
                        xPct: draftSpatialCoords.xPct,
                        yPct: draftSpatialCoords.yPct,
                        note: trimmed,
                        resolved: false,
                      },
                    ]);
                    setPinnedNotes((current) => [
                      ...current,
                      {
                        id: pinId,
                        partId: `spatial:${pinId}`,
                        label: gt`Pin (${{ x: draftSpatialCoords.xPct }}%, ${{ y: draftSpatialCoords.yPct }}%)`,
                        context: gt`Spatial pin at (${{ x: draftSpatialCoords.xPct }}%, ${{ y: draftSpatialCoords.yPct }}%) on "${{ title: selectedSummary.title }}"`,
                        note: trimmed,
                      },
                    ]);
                    setDraftSpatialCoords(null);
                    setDraftSpatialText("");
                  }}
                >
                  <p className="mb-1.5 font-medium text-foreground">
                    <T>Add spatial comment pin</T>
                  </p>
                  <Input
                    size="sm"
                    autoFocus
                    value={draftSpatialText}
                    placeholder={gt`Write a comment at this spot…`}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setDraftSpatialCoords(null);
                    }}
                    onChange={(event) => setDraftSpatialText(event.target.value)}
                  />
                  <div className="mt-2 flex items-center justify-end gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setDraftSpatialCoords(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button type="submit" size="xs" disabled={draftSpatialText.trim().length === 0}>
                      <T>Drop pin</T>
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          )}

          {bots.length > 0 ? (
            <div className="space-y-2.5 border-t pt-3">
              {pinDraftTarget ? (
                <form
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleAddPinnedNote();
                  }}
                >
                  <PinIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
                  <span className="max-w-44 truncate text-xs font-medium text-foreground">
                    {pinDraftTarget.label}
                  </span>
                  <Label htmlFor={pinInputId} className="sr-only">
                    <T>Pin note text</T>
                  </Label>
                  <Input
                    id={pinInputId}
                    size="sm"
                    autoFocus
                    className="min-w-44 flex-1"
                    value={pinDraftText}
                    placeholder={gt`Add a note for this section…`}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setPinDraftTarget(null);
                    }}
                    onChange={(event) => setPinDraftText(event.target.value)}
                  />
                  <Button type="submit" size="xs" disabled={pinDraftText.trim().length === 0}>
                    <T>Pin</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setPinDraftTarget(null)}
                  >
                    <T>Cancel</T>
                  </Button>
                </form>
              ) : null}

              {pinnedNotes.length > 0 || batchedChoices.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {batchedChoices.map((choice) => (
                    <span
                      key={choice.key}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 py-0.5 ps-2.5 pe-1 text-xs"
                    >
                      <ZapIcon className="size-3 shrink-0 text-primary" aria-hidden />
                      <span className="max-w-48 truncate font-medium">{choice.label}</span>
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost"
                        aria-label={gt`Remove selected action`}
                        onClick={() =>
                          setBatchedChoices((current) =>
                            current.filter((item) => item.key !== choice.key),
                          )
                        }
                      >
                        <XIcon className="size-3" aria-hidden />
                      </Button>
                    </span>
                  ))}
                  {pinnedNotes.map((note) => (
                    <span
                      key={note.id}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-muted/50 py-0.5 ps-2.5 pe-1 text-xs"
                    >
                      <PinIcon className="size-3 shrink-0 text-primary" aria-hidden />
                      <span className="max-w-32 truncate font-medium">{note.label}:</span>
                      <span className="max-w-48 truncate text-muted-foreground">{note.note}</span>
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost"
                        aria-label={gt`Remove pinned note`}
                        onClick={() => {
                          setPinnedNotes((current) =>
                            current.filter((item) => item.id !== note.id),
                          );
                          setSpatialPins((current) =>
                            current.filter((item) => item.id !== note.id),
                          );
                        }}
                      >
                        <XIcon className="size-3" aria-hidden />
                      </Button>
                    </span>
                  ))}
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setPinnedNotes([]);
                      setBatchedChoices([]);
                      setSpatialPins((current) =>
                        current.filter((item) => item.pageId !== selectedSummary.id),
                      );
                    }}
                  >
                    <T>Clear notes</T>
                  </Button>
                </div>
              ) : null}

              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSendFeedback(selectedSummary);
                }}
              >
                <Label htmlFor={askPromptId} className="sr-only">
                  <T>Send feedback to update this page</T>
                </Label>
                <div className="min-w-48 flex-1">
                  <Input
                    ref={askInputRef}
                    id={askPromptId}
                    size="sm"
                    value={updatePrompt}
                    disabled={askingUpdate}
                    placeholder={
                      pinnedNotes.length > 0 || batchedChoices.length > 0
                        ? gt`Add overall feedback for ${{ agent: botNameOf(selectedSummary.agentId) }} (optional)…`
                        : gt`Send feedback or ask ${{ agent: botNameOf(selectedSummary.agentId) }} to update this page…`
                    }
                    onChange={(event) => setUpdatePrompt(event.target.value)}
                  />
                </div>
                {modelChoices.length > 0 ? (
                  <div className="w-48">
                    <Select
                      value={selectedModelKey}
                      disabled={askingUpdate}
                      onValueChange={(nextValue) => {
                        if (nextValue != null) {
                          setModelChoiceByPage((prev) => ({
                            ...prev,
                            [selectedSummary.id]: nextValue,
                          }));
                        }
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`Model for page refresh and feedback`}>
                        <CpuIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <SelectValue>
                          {selectedModelChoice ? selectedModelChoice.label : gt`Default model`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end">
                        <SelectItem value={DEFAULT_MODEL_CHOICE}>
                          <T>Default model</T>
                        </SelectItem>
                        {modelChoices.map((choice) => (
                          <SelectItem key={choice.key} value={choice.key}>
                            {choice.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
                {!pinDraftTarget ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={askingUpdate}
                    onClick={() =>
                      setPinDraftTarget({
                        partId: `page:${selectedSummary.id}`,
                        label: selectedSummary.title,
                        context: selectedSummary.title,
                      })
                    }
                  >
                    <PinIcon className="size-3.5" aria-hidden />
                    <T>Pin note</T>
                  </Button>
                ) : null}
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    askingUpdate ||
                    (updatePrompt.trim().length === 0 &&
                      pinnedNotes.length === 0 &&
                      batchedChoices.length === 0)
                  }
                >
                  <SendIcon className="size-3.5" aria-hidden />
                  <T>Send feedback</T>
                </Button>
              </form>
            </div>
          ) : null}
        </div>
      )}

      {isFullscreenOpen && activePage ? (
        <DashboardFullscreenPreview
          page={activePage}
          isMain={mainPageId === activePage.id}
          ownerName={botNameOf(activePage.agentId)}
          locale={locale}
          dark={resolvedTheme === "dark"}
          onOpenChat={(() => {
            const ownerBot = bots.find((bot) => bot.id === activePage.agentId);
            return ownerBot
              ? () => {
                  onFullscreenPageIdChange(null);
                  close();
                  void botDms.open(environmentId, ownerBot);
                }
              : undefined;
          })()}
          onPopout={() => {
            if (selectedSummary) {
              onFullscreenPageIdChange(null);
              handlePopoutPage(selectedSummary);
            }
          }}
          onExit={() => onFullscreenPageIdChange(null)}
        />
      ) : null}

      {popout && activePage && popout.pageId === activePage.id
        ? createPortal(
            <OwnerWindowContext.Provider value={popout.win}>
              <PortalContainerContext.Provider value={popout.root}>
                <div className="min-h-screen bg-background p-5 text-foreground">
                  <header className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <DashboardPageGlyph
                        icon={activePage.icon}
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <h1 className="truncate text-base font-semibold">{activePage.title}</h1>
                      <span className="text-xs text-muted-foreground">
                        {botNameOf(activePage.agentId)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        popout.cleanup();
                        setPopout(null);
                      }}
                    >
                      <XIcon aria-hidden />
                      <T>Close pop-out</T>
                    </Button>
                  </header>
                  {activePage.html !== undefined ? (
                    <ChatVisualReply
                      data={{
                        kind: "chat-visual",
                        title: activePage.title,
                        html: activePage.html,
                        height: 640,
                      }}
                      onOpenLink={openVisualLink}
                    />
                  ) : activePage.markdown && activePage.markdown.length > 0 ? (
                    <DashboardRichPageView
                      markdown={activePage.markdown}
                      locale={locale}
                      dark={resolvedTheme === "dark"}
                      annotateMode={false}
                      pinnedNotes={[]}
                      dispatchedActions={new Set()}
                      onPinTarget={() => undefined}
                      onRunAction={() => undefined}
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      <T>This page has no content yet.</T>
                    </p>
                  )}
                </div>
              </PortalContainerContext.Provider>
            </OwnerWindowContext.Provider>,
            popout.root,
          )
        : null}
    </section>
  );
}
