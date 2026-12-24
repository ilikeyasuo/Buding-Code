import { useAtomValue } from "@effect/atom-react";
import type {
  OpenBotWorkflowDetail,
  OpenBotWorkflowRuns,
} from "@t3tools/contracts/openbotWorkflows";
import {
  addWorkflowStep,
  connectWorkflowStep,
  deleteWorkflowStep,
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
  removeWorkflowNode,
  workflowNodeLabels,
  workflowStatus,
  type WorkflowBranch,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
  type WorkflowPoint,
} from "@t3tools/shared/openbotWorkflows";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { BotIcon, PauseIcon, PlayIcon, PlusIcon, RedoIcon, UndoIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn, randomUUID } from "../../lib/utils";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import type { LocalWorkflow } from "./BotWorkflows";
import { WorkflowBuilderPanel } from "./WorkflowBuilderPanel";
import { WorkflowCanvas, type CanvasPeerSpot, type Wire } from "./WorkflowCanvas";
import { WorkflowFileMenu } from "./WorkflowFiles";

const PEER_COLORS = ["#3b82f6", "#22c55e", "#f59e0b", "#ec4899", "#8b5cf6", "#06b6d4"] as const;

function peerColorForId(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return PEER_COLORS[hash % PEER_COLORS.length] ?? PEER_COLORS[0];
}
import { WorkflowInspector } from "./WorkflowInspector";
import { WorkflowRuns, WorkflowVersions } from "./WorkflowRuns";

interface WorkflowNodeClip {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly pasteCount: number;
}

let workflowClipboard: WorkflowNodeClip | null = null;

function setWorkflowClipboard(clip: WorkflowNodeClip): void {
  workflowClipboard = clip;
}

function hasWorkflowClipboard(): boolean {
  return workflowClipboard != null && workflowClipboard.nodes.length > 0;
}

function consumeWorkflowClipboardPaste(): WorkflowNodeClip | null {
  if (!workflowClipboard || workflowClipboard.nodes.length === 0) return null;
  const next: WorkflowNodeClip = {
    ...workflowClipboard,
    pasteCount: workflowClipboard.pasteCount + 1,
  };
  workflowClipboard = next;
  return next;
}

function stripGroupFields(fields: WorkflowNode["fields"]): WorkflowNode["fields"] {
  const next = { ...fields };
  delete next.group;
  delete next.groupName;
  delete next.groupFolded;
  return next;
}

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
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [wire, setWire] = useState<Wire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<number | null>(null);
  const [panel, setPanel] = useState<Panel>("runs");
  const [viewedRun, setViewedRun] = useState<OpenBotWorkflowRuns["runs"][number] | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderMounted, setBuilderMounted] = useState(false);
  const [referencedStepIds, setReferencedStepIds] = useState<string[]>([]);
  const [highlightedNodeIds, setHighlightedNodeIds] = useState<readonly string[]>([]);
  const [morphToken, setMorphToken] = useState(0);
  const [fitVersion, setFitVersion] = useState(0);
  const [spotClientId] = useState(() => randomUUID());
  const lastSyncedSpotRef = useRef<string | null>(null);
  const lastCursorSentAtRef = useRef(0);
  const latestDraftRef = useRef<WorkflowDraft | null>(null);
  const syncSpot = useAtomCommand(serverEnvironment.openbotWorkflowAction, {
    reportFailure: false,
    reportDefect: false,
  });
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
  const activeViewedRun = viewedRun
    ? (page.runs.find((entry) => entry.run.number === viewedRun.run.number) ?? viewedRun)
    : null;
  const current = activeViewedRun ?? page.runs[0];
  const allSteps = [...page.soloSteps, ...page.runs.flatMap((entry) => entry.steps)];
  const node = graph.nodes.find((n) => n.id == selected);
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const activeSelectedIds = selectedIds.filter((id) => nodeIds.has(id));
  const selectedIdSet = new Set(
    activeSelectedIds.length > 0 ? activeSelectedIds : node ? [node.id] : [],
  );
  const activeReferencedStepIds = referencedStepIds.filter((id) => nodeIds.has(id));
  const activeHighlightedNodeIds = new Set(highlightedNodeIds.filter((id) => nodeIds.has(id)));
  const activeReferencedSet = new Set(activeReferencedStepIds);
  const collaboratorSpots = new Map<string, number>();
  if (detail.spots) {
    for (const [clientId, nodeId] of Object.entries(detail.spots)) {
      if (clientId === spotClientId || !nodeIds.has(nodeId)) continue;
      collaboratorSpots.set(nodeId, (collaboratorSpots.get(nodeId) ?? 0) + 1);
    }
  }
  const peerSpots: CanvasPeerSpot[] = (detail.spotDetails ?? [])
    .filter((spot) => spot.clientId !== spotClientId)
    .map((spot, index) => ({
      clientId: spot.clientId,
      label: spot.memberId ? spot.memberId.slice(0, 12) : gt`Peer ${{ index: index + 1 }}`,
      color: peerColorForId(spot.memberId ?? spot.clientId),
      nodeId: spot.nodeId,
      ...(spot.x !== undefined ? { x: spot.x } : {}),
      ...(spot.y !== undefined ? { y: spot.y } : {}),
    }));

  function publishPointerSpot(world: WorkflowPoint) {
    if (!canEdit) return;
    const now = Date.now();
    if (now - lastCursorSentAtRef.current < 150) return;
    lastCursorSentAtRef.current = now;
    void syncSpot({
      environmentId,
      input: {
        _tag: "setSpot",
        workflowId,
        nodeId: selected,
        clientId: spotClientId,
        x: world.x,
        y: world.y,
      },
    });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest workflow draft ref synced for delete-undo toast closures.
  useEffect(() => {
    latestDraftRef.current = draft;
  }, [draft]);

  function select(id: string | null) {
    setWire(null);
    setSelected(id);
    setSelectedIds(id ? [id] : []);
    setPanel(id ? "step" : "runs");
  }

  function selectMany(ids: readonly string[]) {
    setWire(null);
    const unique = [...new Set(ids.filter((id) => nodeIds.has(id)))];
    setSelectedIds(unique);
    const primary = unique.at(-1) ?? null;
    setSelected(primary);
    if (unique.length === 1 && primary) setPanel("step");
    else if (unique.length === 0) setPanel("runs");
  }

  function deleteSelection(ids: readonly string[]) {
    if (busy) return;
    const removable = graph.nodes.filter((n) => ids.includes(n.id) && !n.locked);
    if (removable.length === 0) return;
    const previousGraph = graph;
    let nextGraph = graph;
    if (removable.length === 1 && removable[0]) {
      nextGraph = deleteWorkflowStep(graph, removable[0]);
    } else {
      for (const item of removable) {
        nextGraph = removeWorkflowNode(nextGraph, item.id);
      }
    }
    change(nextGraph);
    select(null);
    const title =
      removable.length === 1 && removable[0]
        ? gt`Deleted step`
        : gt`Deleted ${{ count: removable.length }} steps`;
    const toastId = toastManager.add({
      type: "info",
      title,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          const currentDraft = latestDraftRef.current;
          if (currentDraft) {
            commit(editWorkflow(currentDraft, previousGraph));
          }
        },
      },
    });
  }

  function copySelection() {
    const picked = graph.nodes.filter((n) => selectedIdSet.has(n.id));
    if (picked.length === 0) return;
    const pickedIds = new Set(picked.map((n) => n.id));
    const internalEdges = graph.edges.filter(
      (edge) => pickedIds.has(edge.from) && pickedIds.has(edge.to),
    );
    setWorkflowClipboard({
      nodes: picked.map((n) => ({
        ...n,
        at: { ...n.at },
        ...(n.size ? { size: { ...n.size } } : {}),
        fields: { ...n.fields },
      })),
      edges: internalEdges.map((edge) => ({ ...edge })),
      pasteCount: 0,
    });
    toastManager.add({
      type: "info",
      title: picked.length === 1 ? gt`Copied step` : gt`Copied ${{ count: picked.length }} steps`,
    });
  }

  function pasteSelection() {
    if (busy) return;
    const clip = consumeWorkflowClipboardPaste();
    if (!clip) return;
    const shift = 44 * clip.pasteCount;
    const idMap = new Map<string, string>();
    const groupCounts = new Map<string, number>();
    for (const item of clip.nodes) {
      idMap.set(item.id, randomUUID());
      if (typeof item.fields.group === "string" && item.fields.group) {
        groupCounts.set(item.fields.group, (groupCounts.get(item.fields.group) ?? 0) + 1);
      }
    }
    const freshGroupIds = new Map<string, string>();
    for (const [oldGroupId, count] of groupCounts) {
      if (count > 1) freshGroupIds.set(oldGroupId, `group-${randomUUID()}`);
    }
    const pastedNodes: WorkflowNode[] = clip.nodes.map((item) => {
      const { locked: _locked, ...rest } = item;
      const nextId = idMap.get(item.id) ?? randomUUID();
      const oldGroup = typeof item.fields.group === "string" ? item.fields.group : "";
      const nextGroup = oldGroup ? freshGroupIds.get(oldGroup) : undefined;
      const fields = nextGroup
        ? { ...item.fields, group: nextGroup }
        : stripGroupFields(item.fields);
      return {
        ...rest,
        id: nextId,
        at: { x: item.at.x + shift, y: item.at.y + shift },
        ...(item.size ? { size: { ...item.size } } : {}),
        fields,
      };
    });
    const pastedEdges: WorkflowEdge[] = clip.edges.flatMap((edge) => {
      const from = idMap.get(edge.from);
      const to = idMap.get(edge.to);
      if (!from || !to) return [];
      return [{ ...edge, id: randomUUID(), from, to }];
    });
    change({
      ...graph,
      nodes: [...graph.nodes, ...pastedNodes],
      edges: [...graph.edges, ...pastedEdges],
    });
    selectMany(pastedNodes.map((n) => n.id));
  }

  function groupSelection(ids: readonly string[]) {
    if (busy) return;
    const members = graph.nodes.filter((n) => ids.includes(n.id) && !n.locked);
    if (members.length < 2) return;
    const memberSet = new Set(members.map((n) => n.id));
    const groupId = `group-${randomUUID()}`;
    const defaultName = gt`Group`;
    change({
      ...graph,
      nodes: graph.nodes.map((n) => {
        if (!memberSet.has(n.id)) return n;
        const fields: WorkflowNode["fields"] = {
          ...n.fields,
          group: groupId,
          groupName: defaultName,
        };
        delete fields.groupFolded;
        return { ...n, fields };
      }),
    });
  }

  function ungroupNodes(ids: readonly string[]) {
    if (busy) return;
    const targetSet = new Set(ids);
    const nextNodes = graph.nodes.map((n) =>
      targetSet.has(n.id) && !n.locked ? { ...n, fields: stripGroupFields(n.fields) } : n,
    );
    change({ ...graph, nodes: nextNodes });
  }

  function updateGroup(groupId: string, patch: { name?: string; folded?: boolean }) {
    if (busy) return;
    change({
      ...graph,
      nodes: graph.nodes.map((n) => {
        if (n.fields.group !== groupId) return n;
        const fields = { ...n.fields };
        if (patch.name !== undefined) fields.groupName = patch.name;
        if (patch.folded !== undefined) {
          if (patch.folded) fields.groupFolded = true;
          else delete fields.groupFolded;
        }
        return { ...n, fields };
      }),
    });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce and sync selected node focus to the server for live collaborator presence and AI Builder context.
  useEffect(() => {
    if (!canEdit) return;
    if (selected === lastSyncedSpotRef.current) return;
    const timer = window.setTimeout(() => {
      lastSyncedSpotRef.current = selected;
      void syncSpot({
        environmentId,
        input: {
          _tag: "setSpot",
          workflowId,
          nodeId: selected,
          clientId: spotClientId,
        },
      });
    }, 120);
    return () => {
      window.clearTimeout(timer);
    };
  }, [canEdit, environmentId, selected, spotClientId, syncSpot, workflowId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear published collaborator presence spot on unmount.
  useEffect(
    () => () => {
      if (!canEdit || lastSyncedSpotRef.current === null) return;
      lastSyncedSpotRef.current = null;
      void syncSpot({
        environmentId,
        input: {
          _tag: "setSpot",
          workflowId,
          nodeId: null,
          clientId: spotClientId,
        },
      });
    },
    [canEdit, environmentId, spotClientId, syncSpot, workflowId],
  );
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
    setMorphToken((value) => value + 1);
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
  function dropAddNode(
    fromId: string,
    branch: WorkflowBranch | undefined,
    key: WorkflowNodeKind | "video",
    at: WorkflowPoint,
  ) {
    if (busy) return;
    const source = graph.nodes.find((n) => n.id === fromId);
    if (!source || source.locked) return;
    const created = newWorkflowNode(key, randomUUID(), {
      x: Math.round(at.x),
      y: Math.round(at.y - 49),
    });
    const withNode: WorkflowGraph = {
      ...graph,
      nodes: [...graph.nodes, created],
    };
    const connected = connectWorkflowStep(withNode, source, created, randomUUID(), branch);
    if (!connected) {
      setError(gt`These steps cannot be connected.`);
      return;
    }
    change(connected);
    select(created.id);
  }
  function link(to: string, branch?: WorkflowBranch, fromId?: string) {
    const source = fromId
      ? graph.nodes.find((n) => n.id == fromId)
      : wire
        ? graph.nodes.find((n) => n.id == wire.from)
        : node;
    const target = graph.nodes.find((n) => n.id == to);
    const resolvedBranch = fromId ? branch : wire ? wire.branch : branch;
    const next =
      source &&
      target &&
      !source.locked &&
      !target.locked &&
      connectWorkflowStep(graph, source, target, randomUUID(), resolvedBranch);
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
        if (busy) return;
        const inEditable =
          e.target instanceof HTMLElement && e.target.closest("input,textarea,[contenteditable]");
        if (e.metaKey || e.ctrlKey) {
          const key = e.key.toLowerCase();
          if (key == "s") {
            e.preventDefault();
            if (!newer) void save();
            return;
          }
          if (inEditable) return;
          if (key == "z") {
            e.preventDefault();
            if (e.shiftKey ? draft.redo.length : draft.undo.length)
              commit(e.shiftKey ? redoWorkflow(draft) : undoWorkflow(draft));
            return;
          }
          if (key == "c" && selectedIdSet.size > 0) {
            e.preventDefault();
            copySelection();
            return;
          }
          if (key == "v" && hasWorkflowClipboard()) {
            e.preventDefault();
            pasteSelection();
            return;
          }
          if (key == "g" && selectedIdSet.size >= 2) {
            e.preventDefault();
            if (e.shiftKey) ungroupNodes([...selectedIdSet]);
            else groupSelection([...selectedIdSet]);
          }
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
          environmentId={environmentId}
          workflowId={workflowId}
          fitVersion={fitVersion}
          graph={graph}
          selected={selected}
          selectedIds={selectedIdSet}
          setSelected={select}
          setSelectedIds={selectMany}
          wire={wire}
          setWire={setWire}
          change={change}
          link={link}
          onDropAddNode={dropAddNode}
          onDeleteNodes={deleteSelection}
          onCopySelection={copySelection}
          onPasteSelection={pasteSelection}
          onGroupSelection={groupSelection}
          onUngroupNodes={ungroupNodes}
          onUpdateGroup={updateGroup}
          locked={busy}
          steps={current?.steps ?? page.soloSteps}
          allSteps={allSteps}
          viewingRunNumber={activeViewedRun?.run.number ?? null}
          onExitViewRun={() => setViewedRun(null)}
          names={new Map(bots.map((b) => [b.id, b.name]))}
          emailAccounts={emailAccountNames}
          highlightedNodeIds={activeHighlightedNodeIds}
          morphToken={morphToken}
          referencedNodeIds={activeReferencedSet}
          collaboratorSpots={collaboratorSpots}
          peerSpots={peerSpots}
          {...(canEdit ? { onPointerWorldMove: publishPointerSpot } : {})}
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
                environmentId={environmentId}
                workflowId={workflowId}
                concurrency={summary.concurrency}
                paused={summary.paused === true}
                page={page}
                graph={graph}
                act={act}
                select={select}
                viewingRunNumber={activeViewedRun?.run.number ?? null}
                onViewRun={setViewedRun}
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
              open={builderOpen}
              workflowId={workflowId}
              workflowTitle={summary.title}
              graph={graph}
              revision={detail.revision}
              dirty={dirty}
              bots={bots}
              channels={channels}
              emailAccounts={emailAccounts}
              referencedStepIds={activeReferencedStepIds}
              onAddReferencedStep={addReferencedStep}
              onRemoveReferencedStep={removeReferencedStep}
              onClearReferencedSteps={() => setReferencedStepIds([])}
              onApplyGraph={applyBuilderGraph}
              onHighlightNodes={setHighlightedNodeIds}
              onBeforeServerSend={() => save()}
              onServerRevisionApplied={() => {
                setConflict(null);
                setMorphToken((value) => value + 1);
                update(null);
              }}
              onSelectNode={(id) => {
                select(id);
                setHighlightedNodeIds([id]);
              }}
              onClose={() => setBuilderOpen(false)}
              act={act}
              disabled={busy || newer}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
