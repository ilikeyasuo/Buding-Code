import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  OpenBotDashboardPageIcon as OpenBotDashboardPageIconSchema,
  type OpenBotDashboardAction,
  type OpenBotDashboardCard,
  type OpenBotDashboardPage,
  type OpenBotDashboardPageAction,
  type OpenBotDashboardPageIcon,
  type OpenBotDashboardPageSummary,
} from "@t3tools/contracts";
import {
  dashboardActions,
  dashboardPrompt,
  dashboardStatus,
} from "@t3tools/shared/openbotDashboard";
import { dashboardChart } from "@t3tools/shared/openbotDashboardChart";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BarChart3Icon,
  BookOpenIcon,
  BrainIcon,
  BriefcaseIcon,
  CalendarIcon,
  Code2Icon,
  CreditCardIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GiftIcon,
  GlobeIcon,
  LayoutGridIcon,
  LifeBuoyIcon,
  LockIcon,
  MailIcon,
  MegaphoneIcon,
  MinusIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  ShieldIcon,
  StarIcon,
  StoreIcon,
  SunIcon,
  Trash2Icon,
  UploadIcon,
  WorkflowIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { create } from "zustand";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useTheme } from "../../hooks/useTheme";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export type BotDashboardTab = "cards" | "pages";

interface BotDashboardRequest {
  readonly open: boolean;
  readonly tab: BotDashboardTab;
  readonly session: number;
}

const useBotDashboardStore = create<BotDashboardRequest>(() => ({
  open: false,
  tab: "cards",
  session: 0,
}));

export function openBotDashboard(tab: BotDashboardTab = "cards") {
  useBotDashboardStore.setState((state) => ({
    open: true,
    tab,
    session: state.session + 1,
  }));
}

function closeBotDashboard() {
  useBotDashboardStore.setState((state) => ({ ...state, open: false }));
}

export function BotDashboardHost() {
  const { open, tab, session } = useBotDashboardStore();
  const environments = useOpenBotEnvironments();
  if (!open || environments.length === 0) return null;
  return (
    <BotDashboard
      key={session}
      environments={environments}
      initialTab={tab}
      close={closeBotDashboard}
    />
  );
}

export default function BotDashboard({
  environments,
  close,
  initialTab = "cards",
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
  initialTab?: BotDashboardTab;
}) {
  const gt = useGT();
  const [tab, setTab] = useState<BotDashboardTab>(initialTab);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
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
              value={[tab]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "cards" || value === "pages") setTab(value);
              }}
            >
              <Toggle value="cards">
                <LayoutGridIcon aria-hidden />
                <T>Cards</T>
              </Toggle>
              <Toggle value="pages">
                <FileTextIcon aria-hidden />
                <T>Pages</T>
              </Toggle>
            </ToggleGroup>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            {tab === "cards"
              ? environments.map((environment) => (
                  <DashboardGrid
                    key={environment.environmentId}
                    environment={environment}
                    showLabel={environments.length > 1}
                    close={close}
                  />
                ))
              : environments.map((environment) => (
                  <DashboardPagesSection
                    key={environment.environmentId}
                    environment={environment}
                    showLabel={environments.length > 1}
                    close={close}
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
  return (
    <section className="@container">
      {showLabel ? <h3 className="mb-2 font-medium">{environment.label}</h3> : null}
      {!cards.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          <T>Ask a bot to add a number, note or chart to your dashboard.</T>
        </p>
      ) : null}
      <div className="grid auto-rows-[9rem] grid-cols-1 gap-3 @md:grid-cols-2 @3xl:grid-cols-4">
        {cards.map((card) => {
          const bot = bots?.find((bot) => bot.id == card.agentId);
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
              className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-3 @md:col-span-(--medium) @3xl:col-span-(--wide)"
              style={
                {
                  gridRow: "span " + card.rows,
                  "--medium": Math.min(2, card.cols),
                  "--wide": card.cols,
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
                  {dashboardStatus(card, m, locale)}
                </span>
              </div>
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

const PAGE_ICON_OPTIONS: ReadonlyArray<OpenBotDashboardPageIcon> =
  OpenBotDashboardPageIconSchema.literals;

function DashboardPageGlyph({
  icon,
  className = "size-4 shrink-0",
}: {
  readonly icon?: OpenBotDashboardPageIcon | undefined;
  readonly className?: string;
}) {
  const Icon = icon ? PAGE_ICON_COMPONENTS[icon] : LayoutGridIcon;
  return <Icon className={className} aria-hidden />;
}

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
      <p className="min-h-0 flex-1 overflow-auto text-sm wrap-anywhere whitespace-pre-wrap">
        {body.text}
      </p>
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

function formatPageUpdatedAt(iso: string, locale: string): string {
  const timestamp = Date.parse(iso);
  if (Number.isNaN(timestamp)) return iso;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

function DashboardPagesSection({
  environment,
  showLabel,
  close,
}: {
  readonly environment: OpenBotEnvironment;
  readonly showLabel: boolean;
  readonly close: () => void;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const createThread = useNewThreadHandler();
  const titleId = useId();
  const bodyId = useId();
  const passwordId = useId();
  const askPromptId = useId();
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
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [loadedPage, setLoadedPage] = useState<OpenBotDashboardPage | null>(null);
  const [readingPageId, setReadingPageId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [updatePrompt, setUpdatePrompt] = useState("");
  const [askingUpdate, setAskingUpdate] = useState(false);
  const [protectionDraft, setProtectionDraft] = useState<{
    readonly pageId: string;
    readonly mode: "public" | "password";
    readonly password: string;
  } | null>(null);
  const readSeq = useRef(0);

  if (AsyncResult.isFailure(snapshot)) {
    return <p role="alert">{formatEnvironmentQueryError(snapshot.cause, m)}</p>;
  }
  if (!AsyncResult.isSuccess(snapshot)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading pages…</T>
      </p>
    );
  }

  const list = snapshot.value;
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const ownerOptions = [
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
    ...(bots.some((bot) => bot.id === "code") ? [] : [{ id: "code", name: gt`Code` }]),
  ];
  const effectiveAgentId = ownerOptions.some((owner) => owner.id === selectedAgentId)
    ? selectedAgentId
    : (ownerOptions[0]?.id ?? "code");
  const selectedSummary = list.pages.find((page) => page.id === selectedPageId) ?? null;
  const activePage =
    selectedSummary !== null && loadedPage?.id === selectedSummary.id ? loadedPage : null;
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

  const readPage = async (pageId: string) => {
    setSelectedPageId(pageId);
    setReadingPageId(pageId);
    const seq = ++readSeq.current;
    const result = await runAction({ environmentId, input: { _tag: "read", pageId } });
    if (readSeq.current !== seq) return;
    setReadingPageId(null);
    if (result._tag === "Success" && result.value._tag === "page") {
      setLoadedPage(result.value.page);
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
      await readPage(result.value.pageId);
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
      await readPage(page.id);
    }
  };

  const handleAskUpdatePage = async (page: OpenBotDashboardPageSummary) => {
    const trimmed = updatePrompt.trim();
    if (!trimmed || askingUpdate) return;
    const ownerBot = bots.find((bot) => bot.id === page.agentId) ?? bots[0];
    if (!ownerBot) {
      toastManager.add({
        type: "error",
        title: gt`No bot available to update this page`,
      });
      return;
    }
    setAskingUpdate(true);
    const draft = await createThread(scopeProjectRef(environmentId, ownerBot.projectId), {
      prompt: gt`Update the dashboard page "${{ title: page.title }}" (${{ id: page.id }}): ${{ request: trimmed }}`,
    }).catch(() => null);
    setAskingUpdate(false);
    if (draft) {
      setUpdatePrompt("");
      close();
    }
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
      await readPage(page.id);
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
      await readPage(page.id);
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
      await readPage(page.id);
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
      if (selectedPageId === page.id) {
        setSelectedPageId(null);
        setLoadedPage(null);
        setProtectionDraft(null);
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          {showLabel ? <h3 className="font-medium">{environment.label}</h3> : null}
          <p className="text-xs text-muted-foreground">
            <T>
              <Var>{list.pages.length}</Var> saved pages
            </T>
          </p>
        </div>
        {canEdit ? (
          <Button
            type="button"
            size="sm"
            variant={creating ? "outline" : "default"}
            onClick={() => setCreating((open) => !open)}
          >
            {creating ? <XIcon aria-hidden /> : <PlusIcon aria-hidden />}
            {creating ? <T>Cancel</T> : <T>New page</T>}
          </Button>
        ) : null}
      </div>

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
              placeholder={gt`# Overview\n\nWrite markdown or dashboard blocks…`}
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

      {list.pages.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          <T>No dashboard pages saved yet. Create one here or ask an agent to build a page.</T>
        </p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <div className="space-y-2">
            {list.pages.map((page) => {
              const isSelected = selectedSummary?.id === page.id;
              const isMain = list.mainPageId === page.id;
              return (
                <button
                  key={page.id}
                  type="button"
                  onClick={() => void readPage(page.id)}
                  className={
                    isSelected
                      ? "flex w-full flex-col gap-1.5 rounded-xl border border-ring bg-accent/50 p-3 text-start transition-colors"
                      : "flex w-full flex-col gap-1.5 rounded-xl border bg-card p-3 text-start transition-colors hover:bg-accent/30"
                  }
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <DashboardPageGlyph
                      icon={page.icon}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {page.title}
                    </span>
                    {isMain ? (
                      <Badge variant="info" size="sm">
                        <StarIcon aria-hidden />
                        <T>Main</T>
                      </Badge>
                    ) : null}
                    {page.publicUrl ? (
                      <Badge variant="success" size="sm">
                        <GlobeIcon aria-hidden />
                        <T>Published</T>
                      </Badge>
                    ) : null}
                    {page.protected ? (
                      <Badge variant="secondary" size="sm">
                        <LockIcon aria-hidden />
                        <T>Password</T>
                      </Badge>
                    ) : page.publicUrl ? (
                      <Badge variant="outline" size="sm">
                        <T>Public</T>
                      </Badge>
                    ) : null}
                    {page.publicOutdated ? (
                      <Badge variant="warning" size="sm">
                        <T>Outdated</T>
                      </Badge>
                    ) : null}
                  </div>
                  {page.publicUrl ? (
                    <span className="truncate text-xs text-muted-foreground">{page.publicUrl}</span>
                  ) : null}
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="truncate">{botNameOf(page.agentId)}</span>
                    <span className="shrink-0">{formatPageUpdatedAt(page.updatedAt, locale)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 rounded-xl border bg-card p-4">
            {selectedSummary === null ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                <T>Select a dashboard page to preview and manage it.</T>
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
                  <div className="min-w-0 space-y-1">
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
                                <DashboardPageGlyph
                                  icon={selectedSummary.icon}
                                  className="size-3.5"
                                />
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
                                  variant={
                                    selectedSummary.icon === iconName ? "secondary" : "ghost"
                                  }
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
                      <h4 className="truncate text-base font-semibold">{selectedSummary.title}</h4>
                      {list.mainPageId === selectedSummary.id ? (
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
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{botNameOf(selectedSummary.agentId)}</span>
                      <span aria-hidden>·</span>
                      <span>{formatPageUpdatedAt(selectedSummary.updatedAt, locale)}</span>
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

                  {canEdit ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busyAction !== null || list.mainPageId === selectedSummary.id}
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
                              disabled={busyAction !== null || list.canPublish !== true}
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
                          disabled={busyAction !== null || list.canPublish !== true}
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
                    </div>
                  ) : null}
                </div>

                {canEdit && (selectedSummary.publicUrl || list.canPublish === true) ? (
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

                {readingPageId === selectedSummary.id ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    <T>Loading page content…</T>
                  </p>
                ) : activePage === null ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    <T>Could not load this page's content.</T>
                  </p>
                ) : activePage.html !== undefined ? (
                  <iframe
                    className="min-h-80 w-full rounded-lg border bg-background"
                    title={activePage.title}
                    sandbox="allow-scripts allow-forms"
                    referrerPolicy="no-referrer"
                    srcDoc={activePage.html}
                  />
                ) : (
                  <div className="max-h-[32rem] overflow-auto rounded-lg border bg-background p-4">
                    {activePage.markdown && activePage.markdown.length > 0 ? (
                      <ChatMarkdown
                        text={activePage.markdown}
                        cwd={undefined}
                        isStreaming={false}
                      />
                    ) : (
                      <span className="text-sm text-muted-foreground">
                        <T>This page has no content yet.</T>
                      </span>
                    )}
                  </div>
                )}

                {bots.length > 0 ? (
                  <form
                    className="flex flex-wrap items-center gap-2 border-t pt-3"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleAskUpdatePage(selectedSummary);
                    }}
                  >
                    <Label htmlFor={askPromptId} className="sr-only">
                      <T>Ask agent to update this page</T>
                    </Label>
                    <Input
                      id={askPromptId}
                      size="sm"
                      className="min-w-48 flex-1"
                      value={updatePrompt}
                      disabled={askingUpdate}
                      placeholder={gt`Ask ${{ agent: botNameOf(selectedSummary.agentId) }} to update this page…`}
                      onChange={(event) => setUpdatePrompt(event.target.value)}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={askingUpdate || updatePrompt.trim().length === 0}
                    >
                      <SendIcon className="size-3.5" aria-hidden />
                      <T>Ask agent</T>
                    </Button>
                  </form>
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
