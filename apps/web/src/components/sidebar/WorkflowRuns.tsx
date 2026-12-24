import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotWorkflowConcurrency,
  OpenBotWorkflowConcurrencyMode,
  OpenBotWorkflowDetail,
  OpenBotWorkflowQueuedEvent,
  OpenBotWorkflowResult,
  OpenBotWorkflowRuns,
  OpenBotWorkflowRunSource,
} from "@t3tools/contracts/openbotWorkflows";
import {
  isWorkflowStepKind,
  workflowGraph,
  workflowLoopEdges,
  workflowNodeLabels,
  workflowStatus,
  workflowStepName,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
} from "@t3tools/shared/openbotWorkflows";
import {
  latestWorkflowSteps,
  workflowRunPages,
  type WorkflowCommand,
  type WorkflowStep,
} from "@t3tools/shared/openbotWorkflowDraft";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BotIcon,
  BracesIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CirclePauseIcon,
  EyeIcon,
  FileImageIcon,
  GitBranchIcon,
  HandIcon,
  HashIcon,
  HourglassIcon,
  MailIcon,
  MessageSquareIcon,
  MousePointerClickIcon,
  PlayIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  SquareIcon,
  StickyNoteIcon,
  TypeIcon,
  WaypointsIcon,
  WebhookIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { WorkflowMediaPreview } from "./WorkflowAssets";

function formatRunElapsed(startedAt: string, nowMs: number): string {
  const startMs = Date.parse(startedAt);
  const seconds = Number.isFinite(startMs) ? Math.max(0, Math.floor((nowMs - startMs) / 1000)) : 0;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${remainder < 10 ? "0" : ""}${remainder}`;
}

function isMediaAttachmentOutput(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 256 && !/\s/u.test(trimmed);
}

const DEFAULT_CONCURRENCY: OpenBotWorkflowConcurrency = { mode: "skip" };
const CONCURRENCY_DEFAULT_LIMIT = 3;
const CONCURRENCY_LIMIT_CHOICES = [2, 3, 5, 10] as const;
const QUEUE_PAGE_STEP = 20;

const SOURCE_ICONS: Record<OpenBotWorkflowRunSource, typeof MailIcon> = {
  manual: MousePointerClickIcon,
  schedule: CalendarClockIcon,
  webhook: WebhookIcon,
  email: MailIcon,
  github: GitBranchIcon,
  discord: MessageSquareIcon,
  telegram: SendIcon,
  slack: HashIcon,
};

const SOURCE_LABELS = {
  manual: msg("Manual"),
  schedule: msg("Schedule"),
  webhook: msg("Webhook"),
  email: msg("New email"),
  github: msg("GitHub"),
  discord: msg("Discord"),
  telegram: msg("Telegram"),
  slack: msg("Slack"),
} satisfies Record<OpenBotWorkflowRunSource, unknown>;

const CONCURRENCY_OPTIONS = [
  {
    mode: "skip" as const,
    title: msg("Skip the new event"),
    description: msg("Drop new events while a run is open."),
  },
  {
    mode: "queue" as const,
    title: msg("Wait in line"),
    description: msg("Run one at a time. No event is lost."),
  },
  {
    mode: "parallel" as const,
    title: msg("Run at the same time"),
    description: msg("Start each event right away. Events above the limit wait in line."),
  },
] as const;

type Props = {
  environmentId?: EnvironmentId;
  graph: WorkflowGraph;
  act: WorkflowCommand;
  select: (id: string) => void;
};

function Step({
  step,
  environmentId,
  graph,
  act,
  select,
  retry,
}: Props & { step: WorkflowStep; retry: boolean }) {
  const m = useMessages();
  const gt = useGT();
  const [info, show] = useState<Extract<OpenBotWorkflowResult, { _tag: "settings" }> | null>(null);
  const stepId = step.id;
  const node = graph.nodes.find((n) => n.id == step.nodeId);
  const isMediaNode = node?.kind == "image";
  const isVideoNode = isMediaNode && node?.fields.media == "video";
  const name = (id: string) => {
    const source = graph.nodes.find((n) => n.id == id);
    return source ? workflowStepName(source, m) : id;
  };
  async function settings() {
    if (info) return show(null);
    const result = await act({ _tag: "settings", stepId });
    if (result?._tag == "settings") show(result);
  }
  return (
    <div className="grid gap-1.5 border-l-2 pl-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <button
          type="button"
          disabled={!node}
          onClick={() => select(step.nodeId)}
          className="truncate text-left font-medium hover:underline"
        >
          {name(step.nodeId)} {step.attempt > 1 ? "×" + step.attempt : null}
        </button>
        <span
          className={
            step.status == "approval" ? "text-warning-foreground" : "text-muted-foreground"
          }
        >
          {workflowStatus(step.waiting ? "waiting" : step.status, m)}
        </span>
      </div>
      {step.output ? (
        isMediaNode &&
        environmentId &&
        step.status == "done" &&
        isMediaAttachmentOutput(step.output) ? (
          <WorkflowMediaPreview
            environmentId={environmentId}
            attachmentId={step.output.trim()}
            name={isVideoNode ? "video.mp4" : "image.png"}
            media={isVideoNode ? "video" : "image"}
          />
        ) : (
          <p className="max-h-44 overflow-auto break-words whitespace-pre-wrap">{step.output}</p>
        )
      ) : null}
      {step.branch ? <span>{step.branch == "yes" ? gt`Yes` : gt`No`}</span> : null}
      {step.error ? <p className="break-words text-destructive">{step.error}</p> : null}
      <div className="flex flex-wrap gap-1">
        {step.status == "approval" ? (
          <>
            <Button size="xs" onClick={() => void act({ _tag: "decide", stepId, approved: true })}>
              <T>Approve</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void act({ _tag: "decide", stepId, approved: false })}
            >
              <T>Reject</T>
            </Button>
          </>
        ) : null}
        {step.status == "running" ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void act({ _tag: "stopStep", stepId })}
          >
            <T>Stop step</T>
          </Button>
        ) : null}
        {retry ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void act({ _tag: "retry", stepId, requestId: randomUUID() })}
          >
            <T>Retry</T>
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" aria-expanded={!!info} onClick={() => void settings()}>
          <T>Inputs</T>
        </Button>
      </div>
      {info ? (
        <dl className="grid gap-1 rounded-md bg-muted/50 p-2 break-words">
          {Object.entries(info.settings ?? {}).map(([key, value]) => (
            <div key={key}>
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="whitespace-pre-wrap">{String(value)}</dd>
            </div>
          ))}
          {info.sources?.map((source) => (
            <div key={source.from}>
              <dt>{name(source.from)}</dt>
              <dd>{source.type}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

export function WorkflowRuns({
  workflowId,
  page,
  concurrency,
  paused,
  viewingRunNumber = null,
  onViewRun,
  ...props
}: Props & {
  workflowId: string;
  page: OpenBotWorkflowRuns;
  concurrency?: OpenBotWorkflowConcurrency | undefined;
  paused?: boolean | undefined;
  viewingRunNumber?: number | null;
  onViewRun?: (entry: OpenBotWorkflowRuns["runs"][number] | null) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const [view, setView] = useState<"runs" | "options">("runs");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "approval" | "failed">("all");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [older, setOlder] = useState<readonly OpenBotWorkflowRuns[]>([]);
  const [confirmStopAll, setConfirmStopAll] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const propRule = concurrency ?? DEFAULT_CONCURRENCY;
  const propRuleKey = `${workflowId}:${propRule.mode}:${propRule.limit ?? ""}`;
  const [pendingRule, setPendingRule] = useState<{
    key: string;
    value: OpenBotWorkflowConcurrency;
  } | null>(null);
  const activeConcurrency = pendingRule?.key == propRuleKey ? pendingRule.value : propRule;
  const [extraQueue, setExtraQueue] = useState<{
    base: typeof page.queued;
    items: readonly OpenBotWorkflowQueuedEvent[];
    total?: number;
  } | null>(null);

  const { runs, nextBefore } = workflowRunPages(page, older);
  const openRuns = runs.filter((entry) => entry.run.endedAt == null);
  const hasOpenRuns = openRuns.length > 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tick live elapsed run timer every second while any workflow run is open.
  useEffect(() => {
    if (!hasOpenRuns) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasOpenRuns]);

  const normalizedQuery = query.trim().toLowerCase();
  const approvalCount = runs.filter((entry) => entry.run.status == "approval").length;
  const failedCount = runs.filter((entry) => entry.run.status == "failed").length;
  const filteredRuns = runs.filter((entry) => {
    if (statusFilter == "approval" && entry.run.status != "approval") return false;
    if (statusFilter == "failed" && entry.run.status != "failed") return false;
    if (!normalizedQuery) return true;
    const label = [
      `#${entry.run.number}`,
      entry.run.item ?? "",
      entry.run.source,
      m(SOURCE_LABELS[entry.run.source]),
      entry.run.status,
    ]
      .join(" ")
      .toLowerCase();
    return label.includes(normalizedQuery);
  });
  const baseQueued = page.queued ?? [];
  const mergedQueued = (() => {
    if (!extraQueue || extraQueue.base != page.queued) return baseQueued;
    const seen = new Set(baseQueued.map((item) => item.id));
    return [...baseQueued, ...extraQueue.items.filter((item) => !seen.has(item.id))];
  })();
  const filteredQueued =
    statusFilter != "all"
      ? []
      : normalizedQuery
        ? mergedQueued.filter((entry) => {
            const label = [entry.item, entry.source, m(SOURCE_LABELS[entry.source])]
              .join(" ")
              .toLowerCase();
            return label.includes(normalizedQuery);
          })
        : mergedQueued;
  const queuedTotal = Math.max(
    extraQueue && extraQueue.base == page.queued && extraQueue.total != null ? extraQueue.total : 0,
    page.queuedTotal ?? 0,
    mergedQueued.length,
  );
  const waitingLeft = Math.max(0, queuedTotal - mergedQueued.length);

  const ruleText =
    activeConcurrency.mode == "skip"
      ? gt`Skip`
      : activeConcurrency.mode == "queue"
        ? gt`One by one`
        : gt`Up to ${{ limit: activeConcurrency.limit ?? CONCURRENCY_DEFAULT_LIMIT }}`;

  async function saveConcurrency(next: OpenBotWorkflowConcurrency) {
    setPendingRule({ key: propRuleKey, value: next });
    const result = await props.act({
      _tag: "setConcurrency",
      workflowId,
      mode: next.mode,
      ...(next.mode == "parallel" ? { limit: next.limit ?? CONCURRENCY_DEFAULT_LIMIT } : {}),
    });
    if (result?._tag == "concurrency") {
      setPendingRule({ key: propRuleKey, value: result.concurrency });
    } else if (!result) {
      setPendingRule(null);
    }
  }

  function pickMode(mode: OpenBotWorkflowConcurrencyMode) {
    const next: OpenBotWorkflowConcurrency =
      mode == "parallel"
        ? { mode: "parallel", limit: activeConcurrency.limit ?? CONCURRENCY_DEFAULT_LIMIT }
        : { mode };
    void saveConcurrency(next);
  }

  async function loadMoreQueue() {
    const result = await props.act({
      _tag: "queue",
      workflowId,
      limit: QUEUE_PAGE_STEP,
      offset: mergedQueued.length,
    });
    if (result?._tag == "queue") {
      const prev = extraQueue && extraQueue.base == page.queued ? extraQueue.items : [];
      setExtraQueue({
        base: page.queued,
        items: [...prev, ...result.page.items],
        total: result.page.total,
      });
    }
  }

  async function stopAllRuns() {
    setConfirmStopAll(false);
    await props.act({ _tag: "stopAllRuns", workflowId });
  }

  async function clearQueue() {
    setConfirmClear(false);
    await props.act({ _tag: "clearQueue", workflowId });
  }

  const more = async (before: string) => {
    const result = await props.act({ _tag: "older", workflowId, before });
    if (result?._tag == "older") setOlder([...older, result.page]);
  };

  if (view == "options") {
    const parallelLimit = activeConcurrency.limit ?? CONCURRENCY_DEFAULT_LIMIT;
    return (
      <div className="grid gap-3">
        <div className="flex items-center gap-1.5">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Back to runs`}
            onClick={() => setView("runs")}
          >
            <ArrowLeftIcon />
          </Button>
          <h4 className="text-xs font-medium">
            <T>While a run is open</T>
          </h4>
        </div>
        <p className="text-xs text-muted-foreground">
          <T>For all triggers of this workflow.</T>
        </p>
        <div role="radiogroup" aria-label={gt`While a run is open`} className="grid gap-1.5">
          {CONCURRENCY_OPTIONS.map((option) => {
            const selected = activeConcurrency.mode == option.mode;
            return (
              <button
                key={option.mode}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => pickMode(option.mode)}
                className={cn(
                  "grid gap-0.5 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent/50",
                  selected ? "border-primary bg-primary/5" : "border-border",
                )}
              >
                <span className="font-medium">{m(option.title)}</span>
                <span className="text-muted-foreground">{m(option.description)}</span>
              </button>
            );
          })}
        </div>
        {activeConcurrency.mode == "parallel" ? (
          <fieldset className="grid gap-1.5">
            <legend className="text-xs text-muted-foreground">
              <T>At most</T>
            </legend>
            <div className="flex flex-wrap gap-1">
              {CONCURRENCY_LIMIT_CHOICES.map((choice) => {
                const selected = parallelLimit == choice;
                return (
                  <Button
                    key={choice}
                    size="xs"
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    onClick={() => void saveConcurrency({ mode: "parallel", limit: choice })}
                  >
                    {choice}
                  </Button>
                );
              })}
            </div>
          </fieldset>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {openRuns.length == 0 && queuedTotal == 0 ? (
            <T>Applies to the next trigger event.</T>
          ) : activeConcurrency.mode == "skip" ? (
            <T>
              Now: <Var>{openRuns.length}</Var> running. New events are dropped until open runs
              finish.
            </T>
          ) : activeConcurrency.mode == "queue" ? (
            <T>
              Now: <Var>{openRuns.length}</Var> running, <Var>{queuedTotal}</Var> waiting. New
              events wait their turn.
            </T>
          ) : (
            <T>
              Now: <Var>{openRuns.length}</Var> running, <Var>{queuedTotal}</Var> waiting. Up to{" "}
              <Var>{parallelLimit}</Var> run at the same time.
            </T>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="xs"
          variant="outline"
          aria-label={gt`While a run is open: ${{ rule: ruleText }}. Open settings`}
          onClick={() => setView("options")}
        >
          <SettingsIcon />
          {ruleText}
        </Button>
        {openRuns.length >= 2 ? (
          confirmStopAll ? (
            <div className="ml-auto flex items-center gap-1">
              <Button size="xs" variant="destructive" onClick={() => void stopAllRuns()}>
                <T>
                  Stop <Var>{openRuns.length}</Var>?
                </T>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Cancel`}
                onClick={() => setConfirmStopAll(false)}
              >
                <XIcon />
              </Button>
            </div>
          ) : (
            <Button size="xs" variant="outline" onClick={() => setConfirmStopAll(true)}>
              <SquareIcon />
              <T>Stop all runs</T>
            </Button>
          )
        ) : null}
      </div>
      {paused ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5 text-xs">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <CirclePauseIcon className="size-3.5 shrink-0" aria-hidden />
            <T>Workflow paused</T>
          </span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void props.act({ _tag: "pause", workflowId, paused: false })}
          >
            <T>Resume</T>
          </Button>
        </div>
      ) : null}
      {runs.length > 0 || queuedTotal > 0 ? (
        <div className="grid gap-1.5">
          <div className="flex items-center gap-1">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <Input
                size="sm"
                type="search"
                value={query}
                aria-label={gt`Search runs`}
                placeholder={gt`Filter runs…`}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            {query ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Clear run search`}
                onClick={() => setQuery("")}
              >
                <XIcon />
              </Button>
            ) : null}
          </div>
          {approvalCount > 0 || failedCount > 0 ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label={gt`Filter by status`}>
              <Button
                size="xs"
                variant={statusFilter == "all" ? "secondary" : "ghost"}
                aria-pressed={statusFilter == "all"}
                onClick={() => setStatusFilter("all")}
              >
                <T>All</T>
              </Button>
              {approvalCount > 0 ? (
                <Button
                  size="xs"
                  variant={statusFilter == "approval" ? "secondary" : "ghost"}
                  aria-pressed={statusFilter == "approval"}
                  onClick={() => setStatusFilter("approval")}
                >
                  <T>
                    Needs approval (<Var>{approvalCount}</Var>)
                  </T>
                </Button>
              ) : null}
              {failedCount > 0 ? (
                <Button
                  size="xs"
                  variant={statusFilter == "failed" ? "secondary" : "ghost"}
                  aria-pressed={statusFilter == "failed"}
                  onClick={() => setStatusFilter("failed")}
                >
                  <T>
                    Failed (<Var>{failedCount}</Var>)
                  </T>
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {viewingRunNumber !== null && onViewRun ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/5 px-2.5 py-1.5 text-xs">
          <span className="truncate font-medium">
            <T>
              Viewing #<Var>{viewingRunNumber}</Var>
            </T>
          </span>
          <Button size="xs" variant="ghost" onClick={() => onViewRun(null)}>
            <T>Back to latest</T>
          </Button>
        </div>
      ) : null}
      {queuedTotal > 0 && filteredQueued.length > 0 ? (
        <section className="grid gap-2 border-b pb-3">
          <div className="flex items-center justify-between gap-1 text-xs">
            <span className="flex items-center gap-1.5 font-medium">
              <HourglassIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <T>Waiting</T>
              <span className="text-muted-foreground tabular-nums">{queuedTotal}</span>
            </span>
            {confirmClear ? (
              <div className="flex items-center gap-1">
                <Button size="xs" variant="destructive" onClick={() => void clearQueue()}>
                  <T>
                    Clear <Var>{queuedTotal}</Var>?
                  </T>
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Cancel`}
                  onClick={() => setConfirmClear(false)}
                >
                  <XIcon />
                </Button>
              </div>
            ) : (
              <Button size="xs" variant="ghost" onClick={() => setConfirmClear(true)}>
                <T>Clear queue</T>
              </Button>
            )}
          </div>
          <div className="grid gap-1.5">
            {filteredQueued.map((entry, index) => {
              const SourceIcon = SOURCE_ICONS[entry.source];
              const label = entry.item || m(SOURCE_LABELS[entry.source]);
              return (
                <div
                  key={entry.id}
                  className="grid gap-1 rounded-md border bg-muted/30 px-2 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-1.5">
                    <SourceIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
                    {index == 0 ? (
                      <span className="rounded bg-primary/10 px-1 py-0.5 text-2xs font-medium text-primary">
                        <T>Next</T>
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-muted-foreground">
                      {new Date(entry.receivedAt).toLocaleString()}
                    </span>
                    <div className="flex items-center gap-1">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void props.act({ _tag: "runQueued", workflowId, queueId: entry.id })
                        }
                      >
                        <PlayIcon />
                        <T>Run now</T>
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Remove ${{ item: label }}`}
                        onClick={() =>
                          void props.act({ _tag: "removeQueued", workflowId, queueId: entry.id })
                        }
                      >
                        <XIcon />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
            {waitingLeft > 0 ? (
              <Button size="xs" variant="outline" onClick={() => void loadMoreQueue()}>
                <T>
                  Show <Var>{Math.min(QUEUE_PAGE_STEP, waitingLeft)}</Var> more ·{" "}
                  <Var>{waitingLeft}</Var> left
                </T>
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
      {page.soloSteps.length ? (
        <details open={!runs.length}>
          <summary className="cursor-pointer text-xs font-medium">
            <T>Individual steps</T>
          </summary>
          <div className="mt-2 grid gap-3">
            {page.soloSteps.map((step) => (
              <Step key={step.id} {...props} step={step} retry={false} />
            ))}
          </div>
        </details>
      ) : null}
      {!runs.length && !page.soloSteps.length && !queuedTotal ? (
        <p className="text-sm text-muted-foreground">
          <T>No runs yet.</T>
        </p>
      ) : !filteredRuns.length && !filteredQueued.length && !page.soloSteps.length ? (
        <p className="text-xs text-muted-foreground">
          <T>No runs match the current filter.</T>
        </p>
      ) : null}
      {filteredRuns.map((entry, index) => {
        const { run, steps } = entry;
        const latest = latestWorkflowSteps(steps);
        const SourceIcon = SOURCE_ICONS[run.source];
        const sourceLabel = m(SOURCE_LABELS[run.source]);
        const isViewing = viewingRunNumber === run.number;
        const isOpenRun = run.endedAt == null;
        return (
          <details
            key={run.id}
            open={(!index && viewingRunNumber === null) || isViewing || run.status == "approval"}
            className={cn(
              "border-b pb-2 last:border-0",
              isViewing && "rounded-md bg-primary/5 px-1.5 py-1",
            )}
          >
            <summary className="cursor-pointer text-xs font-medium">
              <span className="inline-flex items-center gap-1 align-middle">
                <SourceIcon
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-label={sourceLabel}
                />
                #{run.number}
              </span>{" "}
              · {run.item ? `${run.item} · ` : `${sourceLabel} · `}
              {workflowStatus(run.status, m)}{" "}
              <span className="text-muted-foreground tabular-nums">
                {isOpenRun
                  ? formatRunElapsed(run.startedAt, nowMs)
                  : new Date(run.startedAt).toLocaleString()}
              </span>
            </summary>
            <div className="mt-3 grid gap-3">
              {run.error ? (
                <p className="text-xs break-words text-destructive">{run.error}</p>
              ) : null}
              <div className="flex flex-wrap gap-1">
                {onViewRun ? (
                  <Button
                    variant={isViewing ? "secondary" : "outline"}
                    size="xs"
                    onClick={() => onViewRun(isViewing ? null : entry)}
                  >
                    <EyeIcon aria-hidden />
                    {isViewing ? <T>Viewing on canvas</T> : <T>View on canvas</T>}
                  </Button>
                ) : null}
                {run.status == "running" || run.status == "approval" ? (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => void props.act({ _tag: "stopRun", runId: run.id })}
                  >
                    <T>Stop run</T>
                  </Button>
                ) : null}
              </div>
              {steps.map((step) => (
                <Step
                  key={step.id}
                  {...props}
                  step={step}
                  retry={
                    latest.get(step.nodeId) == step &&
                    (step.status == "failed" || step.status == "stopped")
                  }
                />
              ))}
            </div>
          </details>
        );
      })}
      {nextBefore ? (
        <Button variant="outline" size="sm" onClick={() => void more(nextBefore)}>
          <T>Load older runs</T>
        </Button>
      ) : null}
    </div>
  );
}

const PREVIEW_NODE_ICONS: Record<WorkflowNodeKind, typeof MailIcon> = {
  trigger: ZapIcon,
  agent: BotIcon,
  llm: BrainCircuitIcon,
  image: FileImageIcon,
  asset: FileImageIcon,
  prompt: BracesIcon,
  condition: GitBranchIcon,
  approval: HandIcon,
  output: CircleCheckIcon,
  note: StickyNoteIcon,
  text: TypeIcon,
  shape: WaypointsIcon,
};

const PREVIEW_FIELD_LABELS = new Map([
  ["trigger", msg("Trigger")],
  ["target", msg("Destination")],
  ["event", msg("Event")],
  ["action", msg("Action")],
  ["repositories", msg("Repositories")],
  ["repository", msg("Repository")],
  ["connectionId", msg("Connection")],
  ["channelId", msg("Channel")],
  ["placeId", msg("Channel ID")],
  ["path", msg("File path")],
  ["folder", msg("Folder")],
  ["from", msg("From")],
  ["to", msg("To")],
  ["title", msg("Title")],
  ["mode", msg("Delivery")],
  ["files", msg("Files")],
  ["provider", msg("Provider")],
  ["model", msg("Model")],
  ["agentId", msg("Bot")],
  ["rule", msg("Rule")],
  ["check", msg("Check")],
  ["question", msg("Question")],
  ["task", msg("Task")],
  ["prompt", msg("Prompt")],
  ["message", msg("Message")],
  ["text", msg("Text")],
  ["timezone", msg("Time zone")],
  ["file", msg("File")],
]);

function orderPreviewNodes(graph: WorkflowGraph): WorkflowNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const incomingCount = new Map(graph.nodes.map((node) => [node.id, 0]));
  const outgoing = new Map<string, string[]>(graph.nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }
  const ordered: WorkflowNode[] = [];
  const seen = new Set<string>();
  const queue = graph.nodes
    .filter((node) => isWorkflowStepKind(node.kind) && (incomingCount.get(node.id) ?? 0) == 0)
    .sort((a, b) => (a.kind == "trigger" ? -1 : b.kind == "trigger" ? 1 : a.at.y - b.at.y));
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index];
    if (!node || seen.has(node.id)) continue;
    seen.add(node.id);
    ordered.push(node);
    for (const nextId of outgoing.get(node.id) ?? []) {
      const nextNode = byId.get(nextId);
      if (nextNode && !seen.has(nextId)) queue.push(nextNode);
    }
  }
  for (const node of graph.nodes) {
    if (!seen.has(node.id)) ordered.push(node);
  }
  return ordered;
}

function previewBadgeTone(kind: WorkflowNodeKind): string {
  if (kind == "trigger") return "bg-primary/10 text-primary";
  if (kind == "output") return "bg-success/10 text-success";
  if (kind == "condition" || kind == "approval") return "bg-warning/15 text-warning-foreground";
  if (!isWorkflowStepKind(kind)) return "bg-muted text-muted-foreground";
  return "bg-secondary text-secondary-foreground";
}

function previewKeyFields(
  node: WorkflowNode,
  m: ReturnType<typeof useMessages>,
): { key: string; label: string; value: string }[] {
  const entries: { key: string; label: string; value: string }[] = [];
  const seen = new Set<string>();
  const preferred = [
    "trigger",
    "target",
    "event",
    "action",
    "repositories",
    "repository",
    "path",
    "channelId",
    "placeId",
    "folder",
    "from",
    "to",
    "title",
    "mode",
    "files",
    "provider",
    "model",
    "agentId",
    "rule",
    "check",
    "question",
    "task",
    "prompt",
    "message",
    "text",
    "file",
    "timezone",
  ];
  for (const key of preferred) {
    const raw = node.fields[key];
    if (raw == null || raw == "") continue;
    const text = String(raw).replace(/\s+/gu, " ").trim();
    if (!text) continue;
    seen.add(key);
    const labelMsg = PREVIEW_FIELD_LABELS.get(key);
    entries.push({
      key,
      label: labelMsg ? m(labelMsg) : key,
      value: text.length > 96 ? `${text.slice(0, 95)}…` : text,
    });
    if (entries.length >= 4) break;
  }
  if (entries.length == 0) {
    for (const [key, raw] of Object.entries(node.fields)) {
      if (key == "stepName" || seen.has(key) || raw == null || raw == "") continue;
      const text = String(raw).replace(/\s+/gu, " ").trim();
      if (!text) continue;
      const labelMsg = PREVIEW_FIELD_LABELS.get(key);
      entries.push({
        key,
        label: labelMsg ? m(labelMsg) : key,
        value: text.length > 96 ? `${text.slice(0, 95)}…` : text,
      });
      if (entries.length >= 3) break;
    }
  }
  return entries;
}

function VersionGraphPreview({ graph }: { graph: WorkflowGraph }) {
  const gt = useGT();
  const m = useMessages();
  const ordered = orderPreviewNodes(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const loops = workflowLoopEdges(graph.nodes, graph.edges);
  const stepCount = graph.nodes.filter((node) => isWorkflowStepKind(node.kind)).length;
  return (
    <div className="mt-1.5 grid gap-2 rounded-lg border bg-muted/25 p-2">
      <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
        <span>
          <T>
            <Var>{stepCount}</Var> steps
          </T>
        </span>
        <span>·</span>
        <span>
          <T>
            <Var>{graph.edges.length}</Var> connections
          </T>
        </span>
        {graph.strokes.length > 0 ? (
          <>
            <span>·</span>
            <span>
              <T>
                <Var>{graph.strokes.length}</Var> drawings
              </T>
            </span>
          </>
        ) : null}
      </div>
      {ordered.length == 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Empty workflow</T>
        </p>
      ) : (
        <div className="grid gap-1.5">
          {ordered.map((node) => {
            const Icon = PREVIEW_NODE_ICONS[node.kind];
            const kindLabel = m(
              workflowNodeLabels[
                node.kind == "image" && node.fields.media == "video" ? "video" : node.kind
              ],
            );
            const title = workflowStepName(node, m);
            const keyFields = previewKeyFields(node, m);
            const outgoing = graph.edges.filter((edge) => edge.from == node.id);
            return (
              <div
                key={node.id}
                className={cn(
                  "grid gap-1 rounded-md border bg-card px-2 py-1.5",
                  !isWorkflowStepKind(node.kind) && "border-dashed bg-muted/40",
                )}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium",
                      previewBadgeTone(node.kind),
                    )}
                  >
                    {kindLabel}
                  </span>
                </div>
                {keyFields.length > 0 ? (
                  <dl className="grid gap-0.5 text-2xs">
                    {keyFields.map((entry) => (
                      <div key={entry.key} className="flex min-w-0 items-baseline gap-1.5">
                        <dt className="shrink-0 text-muted-foreground">{entry.label}:</dt>
                        <dd className="min-w-0 truncate text-foreground/90">{entry.value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
                {outgoing.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1 border-t pt-1 text-2xs text-muted-foreground">
                    {outgoing.map((edge) => {
                      const target = byId.get(edge.to);
                      if (!target) return null;
                      return (
                        <span
                          key={edge.id}
                          className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5"
                        >
                          {edge.branch == "yes" ? (
                            <span className="font-medium text-success">{gt`Yes`}</span>
                          ) : edge.branch == "no" ? (
                            <span className="font-medium text-warning-foreground">{gt`No`}</span>
                          ) : null}
                          <ArrowRightIcon className="size-2.5 shrink-0" aria-hidden />
                          <span className="truncate">
                            {loops.has(edge.id) ? "↺ " : ""}
                            {workflowStepName(target, m)}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function WorkflowVersions({
  detail,
  act,
  dirty,
}: {
  detail: OpenBotWorkflowDetail;
  act: WorkflowCommand;
  dirty: boolean;
}) {
  const [preview, setPreview] = useState<{ id: string; graph: WorkflowGraph } | null>(null);
  const gt = useGT();
  const workflowId = detail.summary.id;
  async function view(versionId: string) {
    if (preview?.id == versionId) return setPreview(null);
    const result = await act({ _tag: "version", workflowId, versionId });
    if (result?._tag == "version")
      setPreview({ id: versionId, graph: workflowGraph(result.graph) });
  }
  async function restore(versionId: string) {
    if (!(await requestConfirmDialog(gt`Restore this version of the workflow?`))) return;
    if (await act({ _tag: "restore", workflowId, versionId })) setPreview(null);
  }
  if (!detail.versions.length)
    return (
      <p className="text-sm text-muted-foreground">
        <T>No earlier versions.</T>
      </p>
    );
  return (
    <div className="grid gap-3">
      {detail.versions.map((version) => (
        <section key={version.id} className="grid gap-1 border-b pb-2 text-xs">
          <span>
            #{version.revision} · {new Date(version.at).toLocaleString()}
          </span>
          <div className="flex gap-1">
            <Button
              size="xs"
              variant="ghost"
              aria-expanded={preview?.id == version.id}
              onClick={() => void view(version.id)}
            >
              <T>Preview</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={dirty}
              onClick={() => void restore(version.id)}
            >
              <T>Restore</T>
            </Button>
          </div>
          {preview?.id == version.id ? <VersionGraphPreview graph={preview.graph} /> : null}
        </section>
      ))}
    </div>
  );
}
