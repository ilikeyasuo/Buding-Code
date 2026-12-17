import type {
  OpenBotWorkflowConcurrency,
  OpenBotWorkflowConcurrencyMode,
  OpenBotWorkflowDetail,
  OpenBotWorkflowQueuedEvent,
  OpenBotWorkflowResult,
  OpenBotWorkflowRuns,
  OpenBotWorkflowRunSource,
} from "@t3tools/contracts";
import {
  workflowGraph,
  workflowStatus,
  workflowStepName,
  type WorkflowGraph,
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
  CalendarClockIcon,
  CirclePauseIcon,
  GitBranchIcon,
  HashIcon,
  HourglassIcon,
  MailIcon,
  MessageSquareIcon,
  MousePointerClickIcon,
  PlayIcon,
  SendIcon,
  SettingsIcon,
  SquareIcon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";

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
  graph: WorkflowGraph;
  act: WorkflowCommand;
  select: (id: string) => void;
};

function Step({ step, graph, act, select, retry }: Props & { step: WorkflowStep; retry: boolean }) {
  const m = useMessages();
  const gt = useGT();
  const [info, show] = useState<Extract<OpenBotWorkflowResult, { _tag: "settings" }> | null>(null);
  const stepId = step.id;
  const node = graph.nodes.find((n) => n.id == step.nodeId);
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
        <p className="max-h-44 overflow-auto break-words whitespace-pre-wrap">{step.output}</p>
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
  ...props
}: Props & {
  workflowId: string;
  page: OpenBotWorkflowRuns;
  concurrency?: OpenBotWorkflowConcurrency | undefined;
  paused?: boolean | undefined;
}) {
  const m = useMessages();
  const gt = useGT();
  const [view, setView] = useState<"runs" | "options">("runs");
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
  const baseQueued = page.queued ?? [];
  const mergedQueued = (() => {
    if (!extraQueue || extraQueue.base != page.queued) return baseQueued;
    const seen = new Set(baseQueued.map((item) => item.id));
    return [...baseQueued, ...extraQueue.items.filter((item) => !seen.has(item.id))];
  })();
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
      {queuedTotal > 0 ? (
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
            {mergedQueued.map((entry, index) => {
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
      ) : null}
      {runs.map(({ run, steps }, index) => {
        const latest = latestWorkflowSteps(steps);
        const SourceIcon = SOURCE_ICONS[run.source];
        const sourceLabel = m(SOURCE_LABELS[run.source]);
        return (
          <details
            key={run.id}
            open={!index || run.status == "approval"}
            className="border-b pb-2 last:border-0"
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
              <span className="text-muted-foreground">
                {new Date(run.startedAt).toLocaleString()}
              </span>
            </summary>
            <div className="mt-3 grid gap-3">
              {run.error ? (
                <p className="text-xs break-words text-destructive">{run.error}</p>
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
  const m = useMessages();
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
          {preview?.id == version.id
            ? preview.graph.nodes.map((n) => (
                <div key={n.id} className="grid gap-0.5">
                  <b>{workflowStepName(n, m)}</b>
                  <span className="line-clamp-3 break-words text-muted-foreground">
                    {Object.values(n.fields).join(" · ")}
                  </span>
                </div>
              ))
            : null}
        </section>
      ))}
    </div>
  );
}
