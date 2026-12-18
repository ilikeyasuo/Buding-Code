import { useAtomValue } from "@effect/atom-react";
import type { OpenBotWorkflowDetail, OpenBotWorkflowRuns } from "@t3tools/contracts";
import {
  addWorkflowStep,
  connectWorkflowStep,
  editWorkflow,
  redoWorkflow,
  undoWorkflow,
  workflowDraft,
  workflowProblem,
  type WorkflowCommand,
  type WorkflowDraft,
} from "@t3tools/shared/openbotWorkflowDraft";
import {
  ADD_KEYS,
  newWorkflowNode,
  placeAfter,
  placeKeys,
  workflowNodeLabels,
  workflowStatus,
  type WorkflowNodeKind,
  type WorkflowGraph,
  type WorkflowBranch,
} from "@t3tools/shared/openbotWorkflows";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { BotIcon, PauseIcon, PlayIcon, PlusIcon, RedoIcon, UndoIcon } from "lucide-react";
import { useState } from "react";
import { cn, randomUUID } from "../../lib/utils";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import type { LocalWorkflow } from "./BotWorkflows";
import { WorkflowBuilderPanel } from "./WorkflowBuilderPanel";
import { WorkflowCanvas, type Wire } from "./WorkflowCanvas";
import { WorkflowFileMenu } from "./WorkflowFiles";
import { WorkflowInspector } from "./WorkflowInspector";
import { WorkflowRuns, WorkflowVersions } from "./WorkflowRuns";

type Panel = "step" | "runs" | "versions";
type Props = {
  environment: OpenBotEnvironment;
  detail: OpenBotWorkflowDetail;
  page: OpenBotWorkflowRuns;
  local: LocalWorkflow | null;
  update: (value: LocalWorkflow | null) => void;
  busy: boolean;
  onCreated: (id: string) => void;
  act: WorkflowCommand;
  canEdit?: boolean;
};
const kinds = ["trigger", ...ADD_KEYS, "note", "text", "shape"] as const;
export function WorkflowEditor({
  environment,
  detail,
  page,
  local,
  update,
  busy,
  onCreated,
  act,
  canEdit = true,
}: Props) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = environment;
  const { summary } = detail;
  const workflowId = summary.id;
  const [selected, setSelected] = useState<string | null>(null);
  const [wire, setWire] = useState<Wire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<number | null>(null);
  const [panel, setPanel] = useState<Panel>("runs");
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderMounted, setBuilderMounted] = useState(false);
  const [referencedStepIds, setReferencedStepIds] = useState<string[]>([]);
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<readonly string[]>([]);
  const [fitVersion, setFitVersion] = useState(0);
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const channels =
    AsyncResult.getOrElse(environment.channels, () => null)?.channels.filter((c) => !c.archived) ??
    [];
  const emailSnapshot = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} })),
    () => null,
  );
  const emailAccounts = emailSnapshot?.overview.accounts ?? [];
  const emailFolders = emailSnapshot?.overview.folders ?? [];
  const emailAccountNames = new Map(emailAccounts.map((a) => [a.id, a.address]));
  const dirty = local?.dirty ?? false;
  const draft =
    local && (dirty || local.draft.baseRevision >= detail.revision)
      ? local.draft
      : workflowDraft(detail);
  const graph = draft.graph;
  const newer = dirty && (detail.revision > draft.baseRevision || conflict != null);
  const current = page.runs[0];
  const node = graph.nodes.find((n) => n.id == selected);
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const activeReferencedStepIds = referencedStepIds.filter((id) => nodeIds.has(id));
  const activeHighlightedNodeIds = new Set(highlightedNodeIds.filter((id) => nodeIds.has(id)));
  const activeReferencedSet = new Set(activeReferencedStepIds);

  function select(id: string | null) {
    setWire(null);
    setSelected(id);
    setPanel(id ? "step" : "runs");
  }
  function commit(next: WorkflowDraft) {
    setError(null);
    update({ draft: next, dirty: true });
  }
  function change(next: WorkflowGraph) {
    if (next != graph) {
      setHighlightedNodeIds([]);
      commit(editWorkflow(draft, next));
    }
  }
  function applyBuilderGraph(next: WorkflowGraph, touchedIds: readonly string[]) {
    const wasEmpty = graph.nodes.length === 0 && next.nodes.length > 0;
    setHighlightedNodeIds(touchedIds);
    commit(editWorkflow(draft, next));
    if (wasEmpty) {
      setFitVersion((value) => value + 1);
    }
  }
  function toggleBuilder() {
    setBuilderMounted(true);
    setBuilderOpen((open) => !open);
  }
  function addReferencedStep(nodeId: string) {
    setReferencedStepIds((current) => (current.includes(nodeId) ? current : [...current, nodeId]));
  }
  function removeReferencedStep(nodeId: string) {
    setReferencedStepIds((current) => current.filter((id) => id !== nodeId));
  }
  function toggleReferencedStep(nodeId: string) {
    setReferencedStepIds((current) =>
      current.includes(nodeId) ? current.filter((id) => id !== nodeId) : [...current, nodeId],
    );
  }
  async function save(revision?: number) {
    if (!dirty) return true;
    const issue = workflowProblem(graph, bots, m);
    if (issue) {
      setError(issue);
      return false;
    }
    const result = await act({
      _tag: "save",
      workflowId,
      baseRevision: revision ?? draft.baseRevision,
      graph,
    });
    if (result?._tag == "conflict") setConflict(result.revision);
    if (result?._tag != "saved") return false;
    setConflict(null);
    update({ draft: { ...draft, baseRevision: result.revision }, dirty: false });
    return true;
  }
  async function copy() {
    const result = await act({
      _tag: "create",
      title: summary.title + " " + gt`Copy`,
      graph,
      paused: true,
    });
    if (result?._tag == "created") onCreated(result.workflowId);
  }
  async function run(mode: "all" | "only" | "from") {
    if (newer || !(await save())) return;
    const requestId = randomUUID();
    const result = await act(
      mode == "only" && node
        ? { _tag: "step", workflowId, nodeId: node.id, requestId }
        : {
            _tag: "start",
            workflowId,
            requestId,
            ...(mode == "from" && node ? { fromNodeId: node.id } : {}),
          },
    );
    if (result) setPanel("runs");
  }
  function add(key: WorkflowNodeKind | "video") {
    const from = wire ? graph.nodes.find((n) => n.id == wire.from) : node;
    const place =
      from && !from.locked && (from.kind != "condition" || wire?.branch)
        ? placeAfter(graph, from.id, wire?.branch)
        : null;
    const step = ADD_KEYS.find((k) => k == key);
    if (step && place && placeKeys(graph, place).includes(step)) {
      const inserted = addWorkflowStep(graph, step, place, randomUUID);
      if (inserted) {
        change(inserted.graph);
        select(inserted.id);
        return;
      }
    }
    const next = newWorkflowNode(key, randomUUID(), {
      x: 0,
      y: graph.nodes.reduce(
        (bottom, n) => Math.max(bottom, n.at.y + (n.size?.height ?? 98) + 72),
        0,
      ),
    });
    change({ ...graph, nodes: [...graph.nodes, next] });
    select(next.id);
  }
  function link(to: string, branch?: WorkflowBranch) {
    const source = wire ? graph.nodes.find((n) => n.id == wire.from) : node;
    const target = graph.nodes.find((n) => n.id == to);
    const next =
      source &&
      target &&
      !source.locked &&
      !target.locked &&
      connectWorkflowStep(graph, source, target, randomUUID(), wire ? wire.branch : branch);
    setWire(null);
    if (!next) {
      setError(gt`These steps cannot be connected.`);
      return;
    }
    change(next);
    select(to);
  }
  const tabs = { step: gt`Step`, runs: gt`Runs`, versions: gt`Versions` };
  return (
    <div
      className="grid min-w-0 gap-3"
      onKeyDown={(e) => {
        if (busy || !(e.metaKey || e.ctrlKey)) return;
        const key = e.key.toLowerCase();
        if (key == "s") {
          e.preventDefault();
          if (!newer) void save();
          return;
        }
        if (e.target instanceof HTMLElement && e.target.closest("input,textarea,[contenteditable]"))
          return;
        if (key == "z") {
          e.preventDefault();
          if (e.shiftKey ? draft.redo.length : draft.undo.length)
            commit(e.shiftKey ? redoWorkflow(draft) : undoWorkflow(draft));
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="mr-auto min-w-24 flex-1 truncate text-sm font-medium">
          {summary.title}
          {dirty ? " *" : ""}
        </h3>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!draft.undo.length}
          aria-label={gt`Undo`}
          onClick={() => commit(undoWorkflow(draft))}
        >
          <UndoIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!draft.redo.length}
          aria-label={gt`Redo`}
          onClick={() => commit(redoWorkflow(draft))}
        >
          <RedoIcon />
        </Button>
        <Menu>
          <MenuTrigger render={<Button size="sm" variant="outline" />}>
            <PlusIcon />
            <T>Add step</T>
          </MenuTrigger>
          <MenuPopup align="start">
            {kinds.map((key) => (
              <MenuItem key={key} onClick={() => add(key)}>
                {m(workflowNodeLabels[key])}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
        {canEdit ? (
          <Button
            size="sm"
            variant={builderOpen ? "secondary" : "outline"}
            aria-pressed={builderOpen}
            onClick={toggleBuilder}
          >
            <BotIcon />
            <T>AI Builder</T>
          </Button>
        ) : null}
        {!dirty ? (
          <WorkflowFileMenu
            environmentId={environmentId}
            workflowId={workflowId}
            onCreated={onCreated}
          />
        ) : null}
        <Button size="sm" variant="outline" disabled={newer || !dirty} onClick={() => void save()}>
          <T>Save</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void act({ _tag: "pause", workflowId, paused: !summary.paused })}
        >
          {summary.paused ? (
            <T>Resume</T>
          ) : (
            <>
              <PauseIcon />
              <T>Pause</T>
            </>
          )}
        </Button>
        <Button size="sm" disabled={newer || !graph.nodes.length} onClick={() => void run("all")}>
          <PlayIcon />
          <T>Run</T>
        </Button>
      </div>
      {newer ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-xs"
        >
          <span className="mr-auto">
            <T>Another device saved this workflow. Your edits are still here.</T>
          </span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              update(null);
              setConflict(null);
              select(null);
              setError(null);
            }}
          >
            <T>Discard and reload</T>
          </Button>
          <Button variant="outline" size="xs" onClick={() => void copy()}>
            <T>Save a copy</T>
          </Button>
          <Button
            variant="destructive"
            size="xs"
            onClick={() => void save(Math.max(detail.revision, conflict ?? 0))}
          >
            <T>Overwrite</T>
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div
        className={cn(
          "grid min-w-0 gap-3 md:h-[min(62vh,44rem)] md:grid-rows-1",
          builderOpen
            ? "md:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_18rem_21rem]"
            : "md:grid-cols-[minmax(0,1fr)_18rem]",
        )}
      >
        <WorkflowCanvas
          workflowId={workflowId}
          fitVersion={fitVersion}
          graph={graph}
          selected={selected}
          setSelected={select}
          wire={wire}
          setWire={setWire}
          change={change}
          link={link}
          locked={busy}
          steps={current?.steps ?? page.soloSteps}
          names={new Map(bots.map((b) => [b.id, b.name]))}
          emailAccounts={emailAccountNames}
          highlightedNodeIds={activeHighlightedNodeIds}
          referencedNodeIds={activeReferencedSet}
          {...(builderOpen && canEdit ? { onReferenceNode: toggleReferencedStep } : {})}
        />
        <div className={cn("flex min-h-0 min-w-0 flex-col gap-3", builderOpen && "hidden xl:flex")}>
          <div className="flex items-center gap-1 border-b pb-2">
            {(["step", "runs", "versions"] as const).map((key) => (
              <Button
                key={key}
                variant={panel == key ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={panel == key}
                onClick={() => setPanel(key)}
              >
                {tabs[key]}
              </Button>
            ))}
            {current ? (
              <button
                type="button"
                onClick={() => setPanel("runs")}
                className="ml-auto truncate text-xs text-muted-foreground hover:underline"
              >
                {workflowStatus(current.run.status, m)}
              </button>
            ) : null}
          </div>
          <div className="min-h-0 overflow-y-auto px-1 pb-2">
            {panel == "runs" ? (
              <WorkflowRuns
                workflowId={workflowId}
                concurrency={summary.concurrency}
                paused={summary.paused === true}
                page={page}
                graph={graph}
                act={act}
                select={select}
              />
            ) : panel == "versions" ? (
              <WorkflowVersions detail={detail} act={act} dirty={dirty} />
            ) : node ? (
              <WorkflowInspector
                key={node.id}
                environmentId={environmentId}
                node={node}
                graph={graph}
                detail={detail}
                bots={bots}
                channels={channels}
                emailAccounts={emailAccounts}
                emailFolders={emailFolders}
                dirty={dirty}
                change={change}
                select={select}
                run={(only) => void run(only ? "only" : "from")}
                act={act}
                link={link}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                <T>Select a step to edit its settings.</T>
              </p>
            )}
          </div>
        </div>
        {canEdit && builderMounted ? (
          <div className={cn("flex min-h-0 min-w-0 flex-col", !builderOpen && "hidden")}>
            <WorkflowBuilderPanel
              environmentId={environmentId}
              workflowTitle={summary.title}
              graph={graph}
              bots={bots}
              channels={channels}
              emailAccounts={emailAccounts}
              referencedStepIds={activeReferencedStepIds}
              onAddReferencedStep={addReferencedStep}
              onRemoveReferencedStep={removeReferencedStep}
              onClearReferencedSteps={() => setReferencedStepIds([])}
              onApplyGraph={applyBuilderGraph}
              onSelectNode={(id) => {
                select(id);
                setHighlightedNodeIds([id]);
              }}
              onClose={() => setBuilderOpen(false)}
              disabled={busy || newer}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
