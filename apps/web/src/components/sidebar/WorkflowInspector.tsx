import { randomUUID } from "../../lib/utils";
import type {
  EnvironmentId,
  OpenBotWorkflowDetail,
  OpenBotWorkflowResult,
} from "@t3tools/contracts";
import {
  ROUTINE_DRAFT_KINDS,
  ROUTINE_KINDS,
  routineScheduleFields,
  routineScheduleFromDraft,
  routineScheduleHint,
  routineScheduleToDraft,
  switchDraftKind,
  type RoutineScheduleDraft,
} from "@t3tools/shared/openbotRoutineSchedule";
import {
  workflowFields,
  setWorkflowField,
  workflowStepName,
  isWorkflowStepKind,
  isWorkflowGraph,
  linkType,
  WORKFLOW_PORTS,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowBranch,
} from "@t3tools/shared/openbotWorkflows";
import {
  deleteWorkflowStep,
  duplicateWorkflowStep,
  type WorkflowCommand,
} from "@t3tools/shared/openbotWorkflowDraft";
import { T, useGT, useMessages } from "gt-react";
import { CopyIcon, LockIcon, PlayIcon, Trash2Icon, UnlockIcon, UnplugIcon } from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { WorkflowAssetPicker } from "./WorkflowFiles";

const answerSyntax = "summary: text\nscore: number";
const conditionSyntax = "score >= 80";

export function WorkflowSelect({
  label,
  value,
  options,
  change,
  placeholder,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next != null) change(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue>
          {options.find((o) => o.value == value)?.label ?? (value == "" ? placeholder : value)}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function TriggerSchedule({
  node,
  update,
}: {
  node: WorkflowNode;
  update: (node: WorkflowNode) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const [draft, setDraft] = useState(() => routineScheduleToDraft(node.schedule));
  const apply = (value: RoutineScheduleDraft) => {
    setDraft(value);
    const next = { ...node, schedule: routineScheduleFromDraft(value) };
    const graph = { nodes: [next], edges: [], strokes: [] };
    if (isWorkflowGraph(graph) && graph.nodes[0]) update(graph.nodes[0]);
  };
  const hint = routineScheduleHint(draft, m);
  return (
    <>
      <WorkflowSelect
        label={gt`Frequency`}
        value={draft.kind}
        options={ROUTINE_DRAFT_KINDS.map((kind) => ({
          value: kind,
          label: m(ROUTINE_KINDS[kind]),
        }))}
        change={(v) => {
          const kind = ROUTINE_DRAFT_KINDS.find((k) => k == v);
          if (kind) apply(switchDraftKind(draft, kind, new Date()));
        }}
      />
      {routineScheduleFields(draft, m).map((field) => (
        <div className="grid gap-1" key={field.label}>
          <span className="text-xs text-muted-foreground">{field.label}</span>
          {field.type != "choices" ? (
            <Input
              type={field.type}
              value={field.value}
              aria-label={field.label}
              aria-invalid={!field.valid}
              min={field.min}
              max={field.max}
              maxLength={field.maxLength}
              onChange={(e) => apply(field.change(e.target.value))}
            />
          ) : field.multiple ? (
            <div className="flex flex-wrap gap-1">
              {field.options.map((o) => (
                <Button
                  key={o.value}
                  size="xs"
                  variant={o.selected ? "default" : "outline"}
                  aria-pressed={o.selected}
                  onClick={() => apply(o.select())}
                >
                  {o.label}
                </Button>
              ))}
            </div>
          ) : (
            <WorkflowSelect
              value={field.options.find((o) => o.selected)?.value ?? ""}
              options={field.options}
              label={field.label}
              change={(v) => {
                const opt = field.options.find((o) => o.value == v);
                if (opt) apply(opt.select());
              }}
            />
          )}
        </div>
      ))}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </>
  );
}

type Choice = { id: string; name: string };
type InspectorProps = {
  environmentId: EnvironmentId;
  node: WorkflowNode;
  graph: WorkflowGraph;
  detail: OpenBotWorkflowDetail;
  bots: readonly Choice[];
  channels: readonly Choice[];
  dirty: boolean;
  change: (graph: WorkflowGraph) => void;
  select: (id: string | null) => void;
  run: (only: boolean) => void;
  act: WorkflowCommand;
  link: (to: string, branch?: WorkflowBranch) => void;
};
export function WorkflowInspector({
  environmentId,
  node,
  graph,
  detail,
  bots,
  channels,
  dirty,
  change,
  select,
  run,
  act,
  link,
}: InspectorProps) {
  const gt = useGT();
  const m = useMessages();
  const [secret, setSecret] = useState<string | null>(null);
  const update = (next: WorkflowNode) =>
    change({ ...graph, nodes: graph.nodes.map((n) => (n.id == node.id ? next : n)) });
  const [models, setModels] = useState<Extract<OpenBotWorkflowResult, { _tag: "models" }>>();
  const [estimate, setEstimate] = useState<{
    fields: WorkflowNode["fields"];
    quote: Extract<OpenBotWorkflowResult, { _tag: "quote" }>;
  }>();
  const fields = workflowFields(node, bots, channels, m, models);
  async function loadModels() {
    setEstimate(undefined);
    const result = await act({ _tag: "models", media: node.kind == "image" });
    if (result?._tag == "models") setModels(result);
  }
  async function quote() {
    const result = await act({ _tag: "quote", fields: node.fields });
    if (result?._tag == "quote") setEstimate({ fields: node.fields, quote: result });
  }
  const credits = (value: number | null) =>
    value == null ? gt`Unavailable` : value.toLocaleString();
  const showModels =
    node.kind == "llm" || node.kind == "image" || (node.kind == "condition" && !node.fields.check);
  const links = graph.edges.filter((e) => e.from == node.id || e.to == node.id);
  const choices = graph.nodes.flatMap((n, i) =>
    n.id != node.id && linkType(node, n)
      ? [{ value: n.id, label: i + 1 + ". " + workflowStepName(n, m) }]
      : [],
  );
  const current = detail.triggers.find((t) => t.nodeId == node.id);
  const rotate = async () => {
    if (
      current?.webhookUrl &&
      !(await requestConfirmDialog(gt`Replace the webhook secret?`, { variant: "destructive" }))
    )
      return;
    const result = await act({ _tag: "rotate", workflowId: detail.summary.id, nodeId: node.id });
    if (result?._tag == "rotated") setSecret(result.secret);
  };
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-1">
        <h4 className="mr-auto max-w-36 truncate text-sm font-medium">
          {workflowStepName(node, m)}
        </h4>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={node.locked ? gt`Unlock` : gt`Lock`}
          onClick={() => update({ ...node, locked: !node.locked })}
        >
          {node.locked ? <UnlockIcon /> : <LockIcon />}
        </Button>
        {node.kind != "trigger" && node.kind != "condition" ? (
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={node.locked}
            aria-label={gt`Duplicate step`}
            onClick={() => {
              const copied = duplicateWorkflowStep(graph, node, () => randomUUID());
              if (copied) {
                change(copied.graph);
                select(copied.id);
              }
            }}
          >
            <CopyIcon />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={node.locked}
          aria-label={gt`Remove step`}
          onClick={() => {
            change(deleteWorkflowStep(graph, node));
            select(null);
          }}
        >
          <Trash2Icon />
        </Button>
      </div>
      {isWorkflowStepKind(node.kind) ? (
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="xs" onClick={() => run(true)}>
            <PlayIcon />
            <T>Run step</T>
          </Button>
          <Button variant="outline" size="xs" onClick={() => run(false)}>
            <T>Run from here</T>
          </Button>
        </div>
      ) : null}
      <fieldset disabled={node.locked} className="grid min-w-0 gap-2.5">
        {showModels ? (
          <div className="flex flex-wrap gap-1">
            <Button size="xs" variant="outline" onClick={() => void loadModels()}>
              <T>Load models</T>
            </Button>
            {node.kind == "image" && node.fields.model ? (
              <Button size="xs" variant="outline" onClick={() => void quote()}>
                <T>Estimate cost</T>
              </Button>
            ) : null}
            {estimate?.fields == node.fields ? (
              <div className="w-full text-xs text-muted-foreground">
                <T>Credits</T> · {credits(estimate.quote.credits)}
                <br />
                <T>Available credits</T> · {credits(estimate.quote.available)}
              </div>
            ) : null}
          </div>
        ) : null}
        {fields.map((f) => {
          const value = f.value ?? String(node.fields[f.key] ?? "");
          const set = (next: string) => update(setWorkflowField(node, f.key, next));
          if (f.key == "fileId")
            return (
              <div className="grid gap-1" key={f.key}>
                <span className="truncate text-xs text-muted-foreground">
                  {String(node.fields.file ?? f.label)}
                </span>
                <WorkflowAssetPicker
                  environmentId={environmentId}
                  selected={node.fields}
                  onClear={() => {
                    const { fileId: _id, file: _name, media: _media, ...others } = node.fields;
                    update({ ...node, fields: others });
                  }}
                  onPicked={(id, name, media) => {
                    const next = setWorkflowField(node, "media", media ?? "");
                    update({ ...next, fields: { ...next.fields, fileId: id, file: name } });
                  }}
                />
              </div>
            );
          return (
            <div key={f.key} className="grid min-w-0 gap-1">
              <span className="text-xs text-muted-foreground">{f.label}</span>
              {f.options ? (
                <WorkflowSelect
                  label={f.label}
                  value={value}
                  placeholder={gt`Choose…`}
                  options={f.options}
                  change={set}
                />
              ) : f.multi ? (
                <Textarea
                  aria-label={f.label}
                  value={value}
                  rows={3}
                  placeholder={
                    f.key == "answer"
                      ? answerSyntax
                      : f.key == "check"
                        ? conditionSyntax
                        : undefined
                  }
                  onChange={(e) => set(e.target.value)}
                />
              ) : (
                <Input
                  size="sm"
                  aria-label={f.label}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              )}
            </div>
          );
        })}
        {node.fields.trigger == "schedule" ? <TriggerSchedule node={node} update={update} /> : null}
        {node.fields.trigger == "webhook" ? (
          <div className="grid gap-2">
            {current?.webhookUrl ? (
              <Input
                size="sm"
                readOnly
                value={current.webhookUrl}
                aria-label={gt`Webhook URL`}
                onFocus={(e) => e.target.select()}
              />
            ) : null}
            <Button size="xs" variant="outline" disabled={dirty} onClick={() => void rotate()}>
              {current?.webhookUrl ? gt`Rotate secret` : gt`Generate webhook URL`}
            </Button>
            {secret ? (
              <div className="grid gap-1">
                <p className="text-xs text-muted-foreground">
                  <T>Copy this secret now. It is only shown once.</T>
                </p>
                <Input
                  size="sm"
                  readOnly
                  value={secret}
                  aria-label={gt`Webhook secret`}
                  onFocus={(e) => e.target.select()}
                />
                <Button size="xs" variant="ghost" onClick={() => setSecret(null)}>
                  <T>Hide</T>
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {current?.nextDueAt ? (
          <p className="text-xs text-muted-foreground">
            <T>Next run</T> · {new Date(current.nextDueAt).toLocaleString()}
          </p>
        ) : null}
      </fieldset>
      {links.length || WORKFLOW_PORTS[node.kind].out.length ? (
        <section className="grid gap-2 border-t pt-3">
          <h5 className="text-xs font-medium">
            <T>Connections</T>
          </h5>
          {links.map((edge) => {
            const from = graph.nodes.find((n) => n.id == edge.from);
            const to = graph.nodes.find((n) => n.id == edge.to);
            if (!from || !to) return null;
            return (
              <div key={edge.id} className="flex items-center gap-1 text-xs">
                <button
                  className="flex-1 truncate text-left hover:underline"
                  type="button"
                  onClick={() => select(from == node ? to.id : from.id)}
                >
                  {workflowStepName(from, m)}{" "}
                  {edge.branch == "yes" ? gt`Yes` : edge.branch == "no" ? gt`No` : null} →{" "}
                  {workflowStepName(to, m)}
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={node.locked}
                  aria-label={gt`Disconnect`}
                  onClick={() =>
                    change({ ...graph, edges: graph.edges.filter((e) => e.id != edge.id) })
                  }
                >
                  <UnplugIcon />
                </Button>
              </div>
            );
          })}
          {choices.length && !node.locked
            ? (node.kind == "condition" ? (["yes", "no"] as const) : [undefined]).map((branch) => {
                const label =
                  branch == "yes"
                    ? gt`Connect yes branch`
                    : branch == "no"
                      ? gt`Connect no branch`
                      : gt`Connect to…`;
                return (
                  <WorkflowSelect
                    key={branch ?? "next"}
                    label={label}
                    placeholder={label}
                    value=""
                    options={choices}
                    change={(id) => link(id, branch)}
                  />
                );
              })
            : null}
        </section>
      ) : null}
    </div>
  );
}
