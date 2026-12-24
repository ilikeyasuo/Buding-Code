import type {
  OpenBotWorkflowAction,
  OpenBotWorkflowDetail,
  OpenBotWorkflowResult,
  OpenBotWorkflowRuns,
  OpenBotWorkflows,
} from "@t3tools/contracts/openbotWorkflows";
import { msg, type M } from "gt-i18n";
import {
  type WorkflowGraph,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowBranch,
  type GraphPlace,
  type AddKey,
  workflowGraph,
  workflowFlowTree,
  flowRows,
  newWorkflowNode,
  insertAtPlace,
  removeWorkflowNode,
  workflowAnswerProblems,
  isWorkflowGraph,
  workflowGraphProblem,
  workflowStepName,
  linkType,
} from "./openbotWorkflows.ts";

export type WorkflowDraft = {
  /** Revision read before the first local edit. Only an explicit conflict decision replaces it. */
  baseRevision: number;
  graph: WorkflowGraph;
  undo: readonly WorkflowGraph[];
  redo: readonly WorkflowGraph[];
};

export function workflowDraft(
  detail: Pick<OpenBotWorkflowDetail, "revision" | "graph">,
): WorkflowDraft {
  return { baseRevision: detail.revision, graph: workflowGraph(detail.graph), undo: [], redo: [] };
}

export function editWorkflow(draft: WorkflowDraft, graph: WorkflowGraph): WorkflowDraft {
  if (draft.graph == graph) return draft;
  return { ...draft, graph, undo: [...draft.undo.slice(-99), draft.graph], redo: [] };
}

export function undoWorkflow(draft: WorkflowDraft): WorkflowDraft {
  const graph = draft.undo.at(-1);
  if (!graph) return draft;
  return { ...draft, graph, undo: draft.undo.slice(0, -1), redo: [...draft.redo, draft.graph] };
}

export function redoWorkflow(draft: WorkflowDraft): WorkflowDraft {
  const graph = draft.redo.at(-1);
  if (!graph) return draft;
  return { ...draft, graph, undo: [...draft.undo, draft.graph], redo: draft.redo.slice(0, -1) };
}

export function addWorkflowStep(
  graph: WorkflowGraph,
  key: AddKey,
  place: GraphPlace | null,
  uuid: () => string,
) {
  const at = { x: 0, y: Math.max(0, ...graph.nodes.map((node) => node.at.y)) + 200 };
  const node = newWorkflowNode(key, uuid(), at);
  const feeder = key == "prompt" || key == "asset";
  const appending = !place;
  // The mobile editor appends to the only open path. A split needs a chosen branch.
  if (!place && !feeder) {
    const tails = workflowRows(graph, true).filter(
      (row) => row.type == "add" && row.place.kind == "after",
    );
    const tail = tails[0];
    if (tails.length == 1 && tail?.type == "add") place = tail.place;
  }
  let next = place
    ? insertAtPlace(graph, place, node, uuid)
    : { ...graph, nodes: [...graph.nodes, node] };
  if (!next) return null;
  if (appending && place?.kind == "after") {
    // Text and picture inputs feed the next step without taking over the control path.
    for (const input of [...graph.nodes].reverse()) {
      if (input.kind != "prompt" && input.kind != "asset") break;
      if (graph.edges.some((edge) => edge.from == input.id)) break;
      const joined = connectWorkflowStep(next, input, node, uuid());
      if (joined) next = joined;
    }
  }
  return { graph: next, id: node.id };
}

export function connectWorkflowStep(
  graph: WorkflowGraph,
  from: WorkflowNode,
  to: WorkflowNode,
  id: string,
  branch?: WorkflowBranch,
) {
  const type = linkType(from, to);
  if (!type || from.id == to.id) return null;
  const edge = { id, from: from.id, to: to.id, type, ...(branch ? { branch } : {}) };
  const next = { ...graph, edges: [...graph.edges, edge] };
  return workflowGraphProblem(next) ? null : next;
}

// Removing an ordinary step rejoins its neighbours. Splits have no single successor.
export function deleteWorkflowStep(graph: WorkflowGraph, node: WorkflowNode) {
  let next = removeWorkflowNode(graph, node.id);
  const successors = graph.edges.filter((edge) => edge.from == node.id);
  if (successors.length != 1 || node.kind == "condition") return next;
  const to = next.nodes.find((item) => item.id == successors[0]!.to);
  if (!to) return next;
  for (const edge of graph.edges) {
    if (edge.to != node.id) continue;
    const from = next.nodes.find((item) => item.id == edge.from);
    if (!from) continue;
    const joined = connectWorkflowStep(next, from, to, edge.id, edge.branch);
    if (joined) next = joined;
  }
  return next;
}

export function duplicateWorkflowStep(
  graph: WorkflowGraph,
  node: WorkflowNode,
  uuid: () => string,
) {
  if (node.kind == "condition" || node.kind == "trigger") return null;
  const copy = { ...node, id: uuid(), at: { x: node.at.x, y: node.at.y + 200 } };
  const feeder = node.kind == "prompt" || node.kind == "asset";
  const links = graph.edges.filter((edge) => (feeder ? edge.from == node.id : edge.to == node.id));
  const next = { ...graph, nodes: [...graph.nodes, copy] };
  if (links.length == 0 || node.kind == "output" || feeder) {
    const edges = links.map((edge) => ({
      ...edge,
      id: uuid(),
      ...(feeder ? { from: copy.id } : { to: copy.id }),
    }));
    return { graph: { ...next, edges: [...next.edges, ...edges] }, id: copy.id };
  }
  const added = insertAtPlace(graph, { kind: "after", nodeId: node.id }, copy, uuid);
  if (!added) return null;
  const edges = added.edges.map((edge) =>
    edge.from == node.id && edge.to != copy.id ? { ...edge, from: copy.id } : edge,
  );
  return { graph: { ...added, edges }, id: copy.id };
}

export function moveWorkflowStep(graph: WorkflowGraph, node: WorkflowNode, direction: -1 | 1) {
  const links = graph.edges.filter((edge) =>
    direction < 0 ? edge.to == node.id : edge.from == node.id,
  );
  if (links.length != 1) return null;
  const other = graph.nodes.find(
    (item) => item.id == (direction < 0 ? links[0]!.from : links[0]!.to),
  );
  if (
    !other ||
    [node, other].some(
      (item) =>
        item.kind == "trigger" ||
        item.kind == "condition" ||
        graph.edges.filter((edge) => edge.from == item.id).length > 1 ||
        graph.edges.filter((edge) => edge.to == item.id).length > 1,
    )
  )
    return null;
  const swap = (id: string) => (id == node.id ? other.id : id == other.id ? node.id : id);
  const nodes = graph.nodes.map((item) =>
    item.id == node.id
      ? { ...item, at: other.at }
      : item.id == other.id
        ? { ...item, at: node.at }
        : item,
  );
  const byId = new Map(nodes.map((item) => [item.id, item]));
  const edges: WorkflowEdge[] = [];
  for (const edge of graph.edges) {
    const from = swap(edge.from);
    const to = swap(edge.to);
    if (from == edge.from && to == edge.to) {
      edges.push(edge);
      continue;
    }
    const type = linkType(byId.get(from)!, byId.get(to)!);
    if (!type) return null;
    edges.push({ ...edge, from, to, type });
  }
  const next = { ...graph, nodes, edges };
  return workflowGraphProblem(next) ? null : next;
}

export function workflowProblem(graph: WorkflowGraph, bots: readonly { id: string }[], m: M) {
  if (!isWorkflowGraph(graph)) return m(msg("Check the workflow fields before saving."));
  if (workflowGraphProblem(graph)) return m(msg("Check the connections between steps."));
  for (const node of graph.nodes) {
    const label = workflowStepName(node, m);
    if (node.kind == "asset" && !node.fields.fileId)
      return label + " · " + m(msg("Choose an image."));
    if (
      (node.kind == "asset" || node.kind == "prompt") &&
      !graph.edges.some((edge) => edge.from == node.id)
    )
      return label + " · " + m(msg("Connect this input to a step."));
    if (node.kind == "agent" && !bots.some((bot) => bot.id == node.fields.agentId))
      return label + " · " + m(msg("Choose a bot."));
  }
  const problem = workflowAnswerProblems(graph)[0];
  if (problem)
    return m(msg("Check the answer fields, conditions and references to earlier steps."));
  return null;
}

export type WorkflowSummary = OpenBotWorkflows["items"][number];
export type WorkflowStep = OpenBotWorkflowRuns["soloSteps"][number];
export type WorkflowCommand = (
  input: OpenBotWorkflowAction,
) => Promise<OpenBotWorkflowResult | null>;

type FlowItem = ReturnType<typeof workflowFlowTree>["items"][number];
type FlowRow =
  | ReturnType<typeof flowRows>[number]
  | { type: "add"; key: string; depth: number; place: GraphPlace }
  | { type: "join"; key: string; depth: number };

/** Keep insertion points on the actual edges, even when parallel paths join or loop back. */
export function workflowRows(graph: WorkflowGraph, flow: boolean): FlowRow[] {
  const tree = workflowFlowTree(graph);
  if (!flow) return flowRows(tree);
  const rows: FlowRow[] = [];
  const walk = (items: FlowItem[], depth: number) => {
    for (const item of items) {
      if (item.type == "step") rows.push({ ...item, depth });
      if (item.type == "jump")
        rows.push({ ...item, key: "jump-" + item.from + "-" + item.to, depth });
      if (item.type == "add") {
        const place = item.place;
        const key = place.kind == "edge" ? place.edgeId : place.nodeId + "-" + place.branch;
        rows.push({ type: "add", key: "add-" + key, depth, place });
      }
      if (item.type == "split") {
        item.paths.forEach((path, index) => {
          const key = item.from + "-" + path.key;
          rows.push({ type: "path", key, branch: path.branch, index, depth: depth + 1 });
          walk(path.items, depth + 1);
          if (!path.goesOn)
            rows.push({ type: "end", key: "end-" + key, goesOn: false, depth: depth + 1 });
        });
        if (item.joined) rows.push({ type: "join", key: "join-" + item.from, depth });
      }
    }
  };
  walk(tree.items, 0);
  if (tree.loose.length) rows.push({ type: "loose", depth: 0 });
  for (const id of tree.loose) rows.push({ type: "step", id, depth: 1 });
  return rows;
}

export function latestWorkflowSteps(steps: readonly WorkflowStep[]) {
  const latest = new Map<string, WorkflowStep>();
  for (const step of steps) {
    const prior = latest.get(step.nodeId);
    if (!prior || step.attempt >= prior.attempt) latest.set(step.nodeId, step);
  }
  return latest;
}

export function workflowRunPages(
  current: OpenBotWorkflowRuns,
  older: readonly OpenBotWorkflowRuns[],
) {
  const runs = new Map(current.runs.map((item) => [item.run.id, item]));
  for (const page of older) {
    for (const item of page.runs) if (!runs.has(item.run.id)) runs.set(item.run.id, item);
  }
  const tail = older.at(-1);
  return { runs: [...runs.values()], nextBefore: tail ? tail.nextBefore : current.nextBefore };
}
