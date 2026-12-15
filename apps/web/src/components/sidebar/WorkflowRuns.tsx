import type {
  OpenBotWorkflowDetail,
  OpenBotWorkflowResult,
  OpenBotWorkflowRuns,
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
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";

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
  ...props
}: Props & { workflowId: string; page: OpenBotWorkflowRuns }) {
  const m = useMessages();
  const [older, setOlder] = useState<readonly OpenBotWorkflowRuns[]>([]);
  const { runs, nextBefore } = workflowRunPages(page, older);
  const more = async (before: string) => {
    const result = await props.act({ _tag: "older", workflowId, before });
    if (result?._tag == "older") setOlder([...older, result.page]);
  };
  return (
    <div className="grid gap-3">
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
      {!runs.length && !page.soloSteps.length ? (
        <p className="text-sm text-muted-foreground">
          <T>No runs yet.</T>
        </p>
      ) : null}
      {runs.map(({ run, steps }, index) => {
        const latest = latestWorkflowSteps(steps);
        return (
          <details
            key={run.id}
            open={!index || run.status == "approval"}
            className="border-b pb-2 last:border-0"
          >
            <summary className="cursor-pointer text-xs font-medium">
              #{run.number} · {workflowStatus(run.status, m)}{" "}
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
