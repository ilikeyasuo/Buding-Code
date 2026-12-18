import {
  WORKFLOW_PORTS,
  isWorkflowGraph,
  linkType,
  workflowGraphProblem,
  type WorkflowBranch,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
  type WorkflowPoint,
} from "@t3tools/shared/openbotWorkflows";
import { msg, type useMessages } from "gt-react";

const CARD_WIDTH = 202;
const CARD_HEIGHT = 98;
const LAYOUT_COLUMN_GAP = 84;
const LAYOUT_ROW_GAP = 42;
const WORKFLOW_STEP_NAME_FIELD = "stepName";

const VALID_NODE_KINDS = new Set<WorkflowNodeKind>([
  "text",
  "prompt",
  "asset",
  "llm",
  "agent",
  "image",
  "trigger",
  "condition",
  "approval",
  "output",
  "note",
  "shape",
]);

const FIELD_LABELS = {
  stepName: msg("Step name"),
  kind: msg("Step type"),
  trigger: msg("Trigger"),
  schedule: msg("Schedule"),
  timezone: msg("Time zone"),
  agentId: msg("Bot"),
  task: msg("Task"),
  prompt: msg("Prompt"),
  system: msg("System prompt"),
  provider: msg("Provider"),
  model: msg("Model"),
  effort: msg("Reasoning effort"),
  rule: msg("Rule"),
  check: msg("Field check"),
  question: msg("Question"),
  target: msg("Destination"),
  channelId: msg("Channel"),
  connectionId: msg("Connection"),
  placeId: msg("Channel or chat ID"),
  path: msg("File path"),
  message: msg("Message"),
  title: msg("Title"),
  text: msg("Text"),
  answer: msg("Answer fields"),
  repository: msg("Repository"),
  repositories: msg("Repositories"),
  event: msg("Event"),
  action: msg("Action"),
  labels: msg("Labels"),
  filters: msg("Filters"),
  to: msg("To"),
  from: msg("From"),
  folder: msg("Folder"),
  mode: msg("Delivery"),
  media: msg("Media"),
  aspect: msg("Aspect ratio"),
  duration: msg("Duration"),
  resolution: msg("Resolution"),
  locked: msg("Lock"),
} as const;

export type BuilderChangeKind = "added" | "changed" | "removed" | "linked";

export interface BuilderChangeItem {
  readonly id: string;
  readonly kind: WorkflowNodeKind;
  readonly name: string | undefined;
  readonly change: BuilderChangeKind;
  readonly changedFields: readonly string[];
}

export interface ModifiedWorkflowNode {
  readonly id: string;
  readonly before: WorkflowNode;
  readonly after: WorkflowNode;
  readonly changedFields: readonly string[];
}

export interface WorkflowGraphDiff {
  readonly addedNodes: readonly WorkflowNode[];
  readonly modifiedNodes: readonly ModifiedWorkflowNode[];
  readonly removedNodes: readonly WorkflowNode[];
  readonly addedEdges: readonly WorkflowEdge[];
  readonly removedEdges: readonly WorkflowEdge[];
  readonly items: readonly BuilderChangeItem[];
  readonly touchedNodeIds: readonly string[];
  readonly hasChanges: boolean;
}

export interface BuilderChange {
  readonly turnId: string;
  readonly before: WorkflowGraph;
  readonly after: WorkflowGraph;
  readonly items: readonly BuilderChangeItem[];
  readonly undone: boolean;
}

export type ParsedWorkflowBuilderReply =
  | {
      readonly kind: "update";
      readonly graph: WorkflowGraph;
      readonly diff: WorkflowGraphDiff;
      readonly displayText: string;
    }
  | {
      readonly kind: "message";
      readonly displayText: string;
    }
  | {
      readonly kind: "invalid";
      readonly displayText: string;
      readonly reason: string;
    };

export interface WorkflowBuilderPromptContext {
  readonly workflowTitle: string;
  readonly graph: WorkflowGraph;
  readonly userPrompt: string;
  readonly referencedStepIds: readonly string[];
  readonly bots: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly title: string;
  }>;
  readonly channels: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly emailAccounts: ReadonlyArray<{ readonly id: string; readonly address: string }>;
}

const sameValue = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

function customStepName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function workflowFieldLabel(key: string, m: ReturnType<typeof useMessages>): string {
  const descriptor = Object.hasOwn(FIELD_LABELS, key)
    ? FIELD_LABELS[key as keyof typeof FIELD_LABELS]
    : undefined;
  return descriptor ? (m(descriptor) ?? key) : key;
}

function changedNodeFieldKeys(before: WorkflowNode, after: WorkflowNode): string[] {
  const keys: string[] = [];
  if (before.kind !== after.kind) keys.push("kind");
  if (!sameValue(before.schedule, after.schedule)) keys.push("schedule");
  if (Boolean(before.locked) !== Boolean(after.locked)) keys.push("locked");
  const fieldNames = new Set([...Object.keys(before.fields), ...Object.keys(after.fields)]);
  for (const name of fieldNames) {
    if (!sameValue(before.fields[name], after.fields[name])) {
      keys.push(name);
    }
  }
  return keys;
}

function changedIds<T extends { readonly id: string }>(
  from: readonly T[],
  to: readonly T[],
): Set<string> {
  const before = new Map(from.map((entry) => [entry.id, entry]));
  const after = new Map(to.map((entry) => [entry.id, entry]));
  const ids = new Set<string>();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (!sameValue(before.get(id), after.get(id))) ids.add(id);
  }
  return ids;
}

function patchList<T extends { readonly id: string }>(
  current: readonly T[],
  from: readonly T[],
  to: readonly T[],
  ids: ReadonlySet<string>,
): T[] | null {
  const now = new Map(current.map((entry) => [entry.id, entry]));
  const old = new Map(from.map((entry) => [entry.id, entry]));
  if ([...ids].some((id) => !sameValue(now.get(id), old.get(id)))) return null;
  const target = new Map(to.map((entry) => [entry.id, entry]));
  const kept = current.flatMap((entry) => {
    if (!ids.has(entry.id)) return [entry];
    const next = target.get(entry.id);
    return next ? [next] : [];
  });
  const present = new Set(kept.map((entry) => entry.id));
  return [...kept, ...to.filter((entry) => ids.has(entry.id) && !present.has(entry.id))];
}

/** Three-way graph patch ported from OpenBot for safe per-turn Undo/Redo. */
export function patchGraph(
  current: WorkflowGraph,
  from: WorkflowGraph,
  to: WorkflowGraph,
): WorkflowGraph | null {
  const nodes = patchList(current.nodes, from.nodes, to.nodes, changedIds(from.nodes, to.nodes));
  const edges = patchList(current.edges, from.edges, to.edges, changedIds(from.edges, to.edges));
  if (!nodes || !edges) return null;
  const nodeIds = new Set(nodes.map((node) => node.id));
  return {
    ...current,
    nodes,
    edges: edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
  };
}

function edgeSignature(edge: WorkflowEdge): string {
  return `${edge.from}\u0000${edge.to}\u0000${edge.branch ?? ""}\u0000${edge.type}`;
}

function diffWorkflowGraphs(before: WorkflowGraph, after: WorkflowGraph): WorkflowGraphDiff {
  const beforeNodes = new Map(before.nodes.map((node) => [node.id, node]));
  const afterNodes = new Map(after.nodes.map((node) => [node.id, node]));

  const addedNodes: WorkflowNode[] = [];
  const modifiedNodes: ModifiedWorkflowNode[] = [];
  const removedNodes: WorkflowNode[] = [];
  const items: BuilderChangeItem[] = [];

  for (const node of after.nodes) {
    const prev = beforeNodes.get(node.id);
    if (!prev) {
      addedNodes.push(node);
      items.push({
        id: node.id,
        kind: node.kind,
        name: customStepName(node.fields[WORKFLOW_STEP_NAME_FIELD]),
        change: "added",
        changedFields: [],
      });
      continue;
    }
    const changedFields = changedNodeFieldKeys(prev, node);
    if (changedFields.length > 0) {
      modifiedNodes.push({ id: node.id, before: prev, after: node, changedFields });
      items.push({
        id: node.id,
        kind: node.kind,
        name: customStepName(node.fields[WORKFLOW_STEP_NAME_FIELD]),
        change: "changed",
        changedFields,
      });
    }
  }

  for (const node of before.nodes) {
    if (!afterNodes.has(node.id)) {
      removedNodes.push(node);
      items.push({
        id: node.id,
        kind: node.kind,
        name: customStepName(node.fields[WORKFLOW_STEP_NAME_FIELD]),
        change: "removed",
        changedFields: [],
      });
    }
  }

  const beforeEdgeSigs = new Set(before.edges.map(edgeSignature));
  const afterEdgeSigs = new Set(after.edges.map(edgeSignature));
  const addedEdges = after.edges.filter((edge) => !beforeEdgeSigs.has(edgeSignature(edge)));
  const removedEdges = before.edges.filter((edge) => !afterEdgeSigs.has(edgeSignature(edge)));

  const listed = new Set(items.map((item) => item.id));
  for (const edge of [...addedEdges, ...removedEdges]) {
    const node = afterNodes.get(edge.to) ?? afterNodes.get(edge.from);
    if (!node || listed.has(node.id)) continue;
    listed.add(node.id);
    items.push({
      id: node.id,
      kind: node.kind,
      name: customStepName(node.fields[WORKFLOW_STEP_NAME_FIELD]),
      change: "linked",
      changedFields: [],
    });
  }

  const touchedNodeIds = items.filter((item) => item.change !== "removed").map((item) => item.id);

  return {
    addedNodes,
    modifiedNodes,
    removedNodes,
    addedEdges,
    removedEdges,
    items,
    touchedNodeIds,
    hasChanges:
      addedNodes.length > 0 ||
      modifiedNodes.length > 0 ||
      removedNodes.length > 0 ||
      addedEdges.length > 0 ||
      removedEdges.length > 0,
  };
}

export function onCanvas(change: Pick<BuilderChange, "undone">, item: BuilderChangeItem): boolean {
  return change.undone ? item.change !== "added" : item.change !== "removed";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128;
}

function sanitizeFields(raw: unknown): Record<string, string | number | boolean> {
  if (!isRecord(raw)) return {};
  const result: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 64) break;
    if (key.length === 0 || key.length > 64) continue;
    if (typeof value === "boolean") {
      result[key] = value;
      count += 1;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      result[key] = value;
      count += 1;
    } else if (typeof value === "string") {
      if (value.length > 0) {
        result[key] = value.slice(0, 16_000);
        count += 1;
      }
    } else if (Array.isArray(value)) {
      const joined = value
        .filter(
          (entry): entry is string | number | boolean =>
            typeof entry === "string" ||
            (typeof entry === "number" && Number.isFinite(entry)) ||
            typeof entry === "boolean",
        )
        .map(String)
        .join("\n");
      if (joined.length > 0) {
        result[key] = joined.slice(0, 16_000);
        count += 1;
      }
    }
  }
  return result;
}

function sanitizePoint(raw: unknown): WorkflowPoint | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.x !== "number" ||
    !Number.isFinite(raw.x) ||
    typeof raw.y !== "number" ||
    !Number.isFinite(raw.y)
  ) {
    return null;
  }
  return { x: Math.round(raw.x), y: Math.round(raw.y) };
}

function normalizeNodeKind(
  rawKind: unknown,
): { readonly kind: WorkflowNodeKind; readonly mediaVideo?: boolean } | null {
  if (rawKind === "video") return { kind: "image", mediaVideo: true };
  if (typeof rawKind === "string" && VALID_NODE_KINDS.has(rawKind as WorkflowNodeKind)) {
    return { kind: rawKind as WorkflowNodeKind };
  }
  return null;
}

function sanitizeSchedule(
  kind: WorkflowNodeKind,
  fields: Record<string, string | number | boolean>,
  rawSchedule: unknown,
  existingSchedule: WorkflowNode["schedule"],
): WorkflowNode["schedule"] {
  if (kind !== "trigger") return undefined;
  if (fields.trigger !== "schedule") return undefined;
  if (rawSchedule !== undefined) {
    const probe: unknown = {
      nodes: [
        {
          id: "probe",
          kind: "trigger",
          at: { x: 0, y: 0 },
          fields: { trigger: "schedule" },
          schedule: rawSchedule,
        },
      ],
      edges: [],
      strokes: [],
    };
    if (isWorkflowGraph(probe)) {
      return probe.nodes[0]?.schedule;
    }
  }
  return existingSchedule ?? { kind: "daily", time: "09:00" };
}

function normalizeCandidateNode(
  raw: unknown,
  existingById: ReadonlyMap<string, WorkflowNode>,
  uuid: () => string,
  needsPosition: Set<string>,
): WorkflowNode | null {
  if (!isRecord(raw)) return null;
  const id = isValidIdentifier(raw.id) ? raw.id.trim() : uuid();
  const existing = existingById.get(id);
  const normalizedKind = normalizeNodeKind(raw.kind ?? existing?.kind);
  if (!normalizedKind) return null;

  const fields = sanitizeFields(raw.fields ?? existing?.fields ?? {});
  if (normalizedKind.mediaVideo && !fields.media) {
    fields.media = "video";
  }
  if (normalizedKind.kind === "trigger" && typeof fields.trigger !== "string") {
    fields.trigger = "manual";
  }
  if (normalizedKind.kind === "output" && typeof fields.target !== "string") {
    fields.target = "notify";
  }

  const parsedAt = sanitizePoint(raw.at);
  let at: WorkflowPoint;
  if (parsedAt) {
    at = parsedAt;
  } else if (existing) {
    at = existing.at;
  } else {
    at = { x: 0, y: 0 };
    needsPosition.add(id);
  }

  const schedule = sanitizeSchedule(normalizedKind.kind, fields, raw.schedule, existing?.schedule);

  const locked = typeof raw.locked === "boolean" ? raw.locked : existing?.locked;
  const size = existing?.size;

  return {
    id,
    kind: normalizedKind.kind,
    at,
    ...(size !== undefined ? { size } : {}),
    ...(locked !== undefined ? { locked } : {}),
    fields,
    ...(schedule !== undefined ? { schedule } : {}),
  };
}

function normalizeCandidateEdges(
  rawEdges: readonly unknown[],
  nodeById: ReadonlyMap<string, WorkflowNode>,
  uuid: () => string,
): WorkflowEdge[] {
  const edges: WorkflowEdge[] = [];
  const usedIds = new Set<string>();
  const seenSignatures = new Set<string>();

  for (const raw of rawEdges) {
    if (!isRecord(raw)) continue;
    const from = isValidIdentifier(raw.from) ? raw.from.trim() : null;
    const to = isValidIdentifier(raw.to) ? raw.to.trim() : null;
    if (!from || !to || from === to) continue;
    const fromNode = nodeById.get(from);
    const toNode = nodeById.get(to);
    if (!fromNode || !toNode) continue;

    const inferredType = linkType(fromNode, toNode);
    if (!inferredType) continue;

    let branch: WorkflowBranch | undefined;
    if (fromNode.kind === "condition") {
      if (raw.branch === "yes" || raw.branch === "no") {
        branch = raw.branch;
      } else {
        const hasYes = edges.some((e) => e.from === from && e.branch === "yes");
        branch = hasYes ? "no" : "yes";
      }
    }

    const candidate: WorkflowEdge = {
      id: isValidIdentifier(raw.id) && !usedIds.has(raw.id.trim()) ? raw.id.trim() : uuid(),
      from,
      to,
      type: inferredType,
      ...(branch ? { branch } : {}),
    };
    const sig = edgeSignature(candidate);
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);
    usedIds.add(candidate.id);
    edges.push(candidate);
  }

  return edges;
}

function overlapsAny(at: WorkflowPoint, placed: readonly WorkflowPoint[]): boolean {
  return placed.some(
    (other) =>
      Math.abs(other.x - at.x) < CARD_WIDTH + 24 && Math.abs(other.y - at.y) < CARD_HEIGHT + 20,
  );
}

/**
 * Cleanly lays out newly added nodes (or an entire freshly built workflow) in left-to-right
 * flow columns so AI-generated steps never stack on top of each other.
 */
function autoPositionWorkflowNodes(
  baseGraph: WorkflowGraph,
  nextGraph: WorkflowGraph,
  needsPosition: ReadonlySet<string>,
): WorkflowGraph {
  if (nextGraph.nodes.length === 0) return nextGraph;

  const baseIds = new Set(baseGraph.nodes.map((n) => n.id));
  const addedNodes = nextGraph.nodes.filter((n) => !baseIds.has(n.id));
  const allNew = baseGraph.nodes.length === 0 || addedNodes.length === nextGraph.nodes.length;

  const hasNewCollisions =
    !allNew &&
    addedNodes.some((node) => {
      if (needsPosition.has(node.id)) return true;
      return nextGraph.nodes.some(
        (other) =>
          other.id !== node.id &&
          Math.abs(other.at.x - node.at.x) < CARD_WIDTH - 20 &&
          Math.abs(other.at.y - node.at.y) < CARD_HEIGHT - 20,
      );
    });

  if (!allNew && needsPosition.size === 0 && !hasNewCollisions) {
    return nextGraph;
  }

  const predecessors = new Map<string, string[]>();
  const successors = new Map<string, string[]>();
  for (const node of nextGraph.nodes) {
    predecessors.set(node.id, []);
    successors.set(node.id, []);
  }
  for (const edge of nextGraph.edges) {
    predecessors.get(edge.to)?.push(edge.from);
    successors.get(edge.from)?.push(edge.to);
  }

  if (allNew) {
    const inDegree = new Map<string, number>();
    for (const node of nextGraph.nodes) {
      inDegree.set(node.id, predecessors.get(node.id)?.length ?? 0);
    }
    const queue = nextGraph.nodes
      .filter((node) => (inDegree.get(node.id) ?? 0) === 0)
      .map((node) => node.id);
    const column = new Map<string, number>();
    const visited = new Set<string>();

    for (let i = 0; i < queue.length; i += 1) {
      const id = queue[i]!;
      if (visited.has(id)) continue;
      visited.add(id);
      const preds = predecessors.get(id) ?? [];
      const col = preds.length === 0 ? 0 : Math.max(...preds.map((p) => (column.get(p) ?? 0) + 1));
      column.set(id, col);
      for (const nextId of successors.get(id) ?? []) {
        const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
        inDegree.set(nextId, nextDeg);
        if (nextDeg <= 0) queue.push(nextId);
      }
    }
    let fallbackCol = Math.max(0, ...column.values());
    for (const node of nextGraph.nodes) {
      if (!column.has(node.id)) {
        fallbackCol += 1;
        column.set(node.id, fallbackCol);
      }
    }

    const columns = new Map<number, string[]>();
    for (const node of nextGraph.nodes) {
      const col = column.get(node.id) ?? 0;
      const list = columns.get(col) ?? [];
      list.push(node.id);
      columns.set(col, list);
    }

    const positions = new Map<string, WorkflowPoint>();
    for (const [col, ids] of columns) {
      const totalHeight = ids.length * CARD_HEIGHT + Math.max(0, ids.length - 1) * LAYOUT_ROW_GAP;
      const startY = Math.round(-totalHeight / 2 + CARD_HEIGHT / 2);
      ids.forEach((id, row) => {
        positions.set(id, {
          x: col * (CARD_WIDTH + LAYOUT_COLUMN_GAP),
          y: startY + row * (CARD_HEIGHT + LAYOUT_ROW_GAP),
        });
      });
    }

    const minY = Math.min(...[...positions.values()].map((p) => p.y));
    const offsetY = minY < 0 ? -minY : 0;

    return {
      ...nextGraph,
      nodes: nextGraph.nodes.map((node) => {
        const pt = positions.get(node.id);
        return pt ? { ...node, at: { x: pt.x, y: pt.y + offsetY } } : node;
      }),
    };
  }

  // Incremental placement: keep existing nodes where they are and place new nodes neatly nearby.
  const positions = new Map<string, WorkflowPoint>(
    nextGraph.nodes.filter((node) => baseIds.has(node.id)).map((node) => [node.id, node.at]),
  );
  const placed: WorkflowPoint[] = [...positions.values()];
  const maxY = placed.reduce((acc, pt) => Math.max(acc, pt.y), 0);
  const minX = placed.reduce((acc, pt) => Math.min(acc, pt.x), 0);

  const toPlace = nextGraph.nodes.filter((node) => !baseIds.has(node.id));
  for (const node of toPlace) {
    if (!needsPosition.has(node.id) && !overlapsAny(node.at, placed)) {
      positions.set(node.id, node.at);
      placed.push(node.at);
      continue;
    }

    const predPoints = (predecessors.get(node.id) ?? [])
      .map((id) => positions.get(id))
      .filter((pt): pt is WorkflowPoint => pt !== undefined);

    let candidate: WorkflowPoint;
    if (predPoints.length > 0) {
      const avgY = predPoints.reduce((sum, pt) => sum + pt.y, 0) / predPoints.length;
      const rightX = Math.max(...predPoints.map((pt) => pt.x)) + CARD_WIDTH + LAYOUT_COLUMN_GAP;
      candidate = { x: Math.round(rightX), y: Math.round(avgY) };
    } else {
      candidate = { x: minX, y: maxY + CARD_HEIGHT + LAYOUT_ROW_GAP };
    }

    let attempts = 0;
    while (overlapsAny(candidate, placed) && attempts < 24) {
      candidate = {
        x: candidate.x,
        y: candidate.y + CARD_HEIGHT + LAYOUT_ROW_GAP,
      };
      attempts += 1;
    }
    positions.set(node.id, candidate);
    placed.push(candidate);
  }

  return {
    ...nextGraph,
    nodes: nextGraph.nodes.map((node) => {
      const pt = positions.get(node.id);
      return pt ? { ...node, at: pt } : node;
    }),
  };
}

function applyStructuredPatch(
  payload: Record<string, unknown>,
  baseGraph: WorkflowGraph,
  uuid: () => string,
): { readonly graph: WorkflowGraph; readonly needsPosition: Set<string> } | null {
  const needsPosition = new Set<string>();
  const nodeMap = new Map<string, WorkflowNode>(baseGraph.nodes.map((node) => [node.id, node]));
  let rawEdges: unknown[] = [...baseGraph.edges];

  const applyUpdateNode = (entry: Record<string, unknown>) => {
    const id = isValidIdentifier(entry.id) ? entry.id.trim() : null;
    if (!id) return;
    const existing = nodeMap.get(id);
    if (!existing) {
      const created = normalizeCandidateNode(entry, nodeMap, uuid, needsPosition);
      if (created) nodeMap.set(created.id, created);
      return;
    }
    const mergedFields = isRecord(entry.fields)
      ? { ...existing.fields, ...sanitizeFields(entry.fields) }
      : existing.fields;
    if (isRecord(entry.fields)) {
      for (const [key, val] of Object.entries(entry.fields)) {
        if (val === null || val === "") delete mergedFields[key];
      }
    }
    const updated = normalizeCandidateNode(
      {
        ...existing,
        ...entry,
        id,
        fields: mergedFields,
      },
      nodeMap,
      uuid,
      needsPosition,
    );
    if (updated) nodeMap.set(id, updated);
  };

  if (Array.isArray(payload.ops)) {
    for (const rawOp of payload.ops) {
      if (!isRecord(rawOp) || typeof rawOp.op !== "string") continue;
      switch (rawOp.op) {
        case "add_node":
        case "upsert_node": {
          const source = isRecord(rawOp.node) ? rawOp.node : rawOp;
          const node = normalizeCandidateNode(source, nodeMap, uuid, needsPosition);
          if (node) nodeMap.set(node.id, node);
          break;
        }
        case "update_node":
          applyUpdateNode(rawOp);
          break;
        case "remove_node": {
          const id = isValidIdentifier(rawOp.id) ? rawOp.id.trim() : null;
          if (id) {
            nodeMap.delete(id);
            rawEdges = rawEdges.filter(
              (edge) => isRecord(edge) && edge.from !== id && edge.to !== id,
            );
          }
          break;
        }
        case "add_edge":
          rawEdges.push(isRecord(rawOp.edge) ? rawOp.edge : rawOp);
          break;
        case "remove_edge": {
          const edgeId = isValidIdentifier(rawOp.id) ? rawOp.id.trim() : null;
          const from = isValidIdentifier(rawOp.from) ? rawOp.from.trim() : null;
          const to = isValidIdentifier(rawOp.to) ? rawOp.to.trim() : null;
          rawEdges = rawEdges.filter((edge) => {
            if (!isRecord(edge)) return false;
            if (edgeId && edge.id === edgeId) return false;
            if (from && to && edge.from === from && edge.to === to) return false;
            return true;
          });
          break;
        }
      }
    }
  } else {
    const hasPatchKeys =
      Array.isArray(payload.addNodes) ||
      Array.isArray(payload.updateNodes) ||
      Array.isArray(payload.removeNodeIds) ||
      Array.isArray(payload.addEdges) ||
      Array.isArray(payload.removeEdgeIds);
    if (!hasPatchKeys) return null;

    if (Array.isArray(payload.removeNodeIds)) {
      for (const rawId of payload.removeNodeIds) {
        if (!isValidIdentifier(rawId)) continue;
        const id = rawId.trim();
        nodeMap.delete(id);
        rawEdges = rawEdges.filter((edge) => isRecord(edge) && edge.from !== id && edge.to !== id);
      }
    }
    if (Array.isArray(payload.addNodes)) {
      for (const entry of payload.addNodes) {
        const node = normalizeCandidateNode(entry, nodeMap, uuid, needsPosition);
        if (node) nodeMap.set(node.id, node);
      }
    }
    if (Array.isArray(payload.updateNodes)) {
      for (const entry of payload.updateNodes) {
        if (isRecord(entry)) applyUpdateNode(entry);
      }
    }
    if (Array.isArray(payload.removeEdgeIds)) {
      const removeIds = new Set(
        payload.removeEdgeIds.filter(isValidIdentifier).map((id) => id.trim()),
      );
      rawEdges = rawEdges.filter((edge) => isRecord(edge) && !removeIds.has(String(edge.id ?? "")));
    }
    if (Array.isArray(payload.addEdges)) {
      rawEdges.push(...payload.addEdges);
    }
  }

  const nodes = [...nodeMap.values()];
  const edges = normalizeCandidateEdges(rawEdges, nodeMap, uuid);
  return {
    graph: { nodes, edges, strokes: baseGraph.strokes },
    needsPosition,
  };
}

function buildGraphFromPayload(
  payload: unknown,
  baseGraph: WorkflowGraph,
  uuid: () => string,
): WorkflowGraph | null {
  if (!isRecord(payload)) return null;

  const container = isRecord(payload.graph) ? payload.graph : payload;
  let candidate: WorkflowGraph;
  let needsPosition: Set<string>;

  if (Array.isArray(container.nodes)) {
    needsPosition = new Set<string>();
    const existingById = new Map(baseGraph.nodes.map((node) => [node.id, node]));
    const nodes: WorkflowNode[] = [];
    const seenNodeIds = new Set<string>();
    for (const rawNode of container.nodes) {
      const normalized = normalizeCandidateNode(rawNode, existingById, uuid, needsPosition);
      if (!normalized || seenNodeIds.has(normalized.id)) continue;
      seenNodeIds.add(normalized.id);
      nodes.push(normalized);
    }
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const rawEdges = Array.isArray(container.edges) ? container.edges : [];
    const edges = normalizeCandidateEdges(rawEdges, nodeById, uuid);
    candidate = {
      nodes,
      edges,
      strokes: baseGraph.strokes,
    };
  } else {
    const patched = applyStructuredPatch(container, baseGraph, uuid);
    if (!patched) return null;
    candidate = patched.graph;
    needsPosition = patched.needsPosition;
  }

  let positioned = autoPositionWorkflowNodes(baseGraph, candidate, needsPosition);

  // If the model emitted an edge that violates OpenBot's graph rules (e.g., duplicate branch or
  // illegal fan-in), prune only offending edges one by one so valid steps still apply cleanly.
  if (workflowGraphProblem(positioned)) {
    const keptEdges: WorkflowEdge[] = [];
    for (const edge of positioned.edges) {
      const trial: WorkflowGraph = { ...positioned, edges: [...keptEdges, edge] };
      if (!workflowGraphProblem(trial)) {
        keptEdges.push(edge);
      }
    }
    positioned = { ...positioned, edges: keptEdges };
  }

  if (!isWorkflowGraph(positioned) || workflowGraphProblem(positioned)) {
    return null;
  }
  return positioned;
}

interface ExtractedJsonBlock {
  readonly raw: string;
  readonly parsed: unknown;
  readonly strippedText: string;
}

function safeJsonParse(
  source: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(source) };
  } catch {
    return { ok: false };
  }
}

function looksLikeWorkflowPayload(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (isRecord(value.graph) && Array.isArray(value.graph.nodes)) return true;
  return (
    Array.isArray(value.nodes) ||
    Array.isArray(value.ops) ||
    Array.isArray(value.addNodes) ||
    Array.isArray(value.updateNodes) ||
    Array.isArray(value.removeNodeIds) ||
    Array.isArray(value.addEdges) ||
    Array.isArray(value.removeEdgeIds)
  );
}

function extractWorkflowJsonBlock(rawText: string): ExtractedJsonBlock | null {
  const fencePattern = /```(?:workflow-json|workflow|json)?\s*\n([\s\S]*?)```/giu;
  const matches = [...rawText.matchAll(fencePattern)];

  // Prefer the last fenced block that parses as a workflow payload.
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index]!;
    const body = match[1]?.trim() ?? "";
    const parsed = safeJsonParse(body);
    if (parsed.ok && looksLikeWorkflowPayload(parsed.value)) {
      const strippedText = (
        rawText.slice(0, match.index) + rawText.slice((match.index ?? 0) + match[0].length)
      ).trim();
      return { raw: body, parsed: parsed.value, strippedText };
    }
  }

  // Also detect a fenced block tagged workflow-json/json even if malformed so we surface an error
  // rather than silently treating broken JSON as plain chat.
  for (let index = matches.length - 1; index >= 0; index -= 1) {
    const match = matches[index]!;
    const full = match[0];
    if (/^```(?:workflow-json|workflow)/iu.test(full)) {
      const strippedText = (
        rawText.slice(0, match.index) + rawText.slice((match.index ?? 0) + full.length)
      ).trim();
      return { raw: match[1]?.trim() ?? "", parsed: null, strippedText };
    }
  }

  // Fallback: raw JSON object response without fences.
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const parsed = safeJsonParse(trimmed);
    if (parsed.ok && looksLikeWorkflowPayload(parsed.value)) {
      const summary =
        isRecord(parsed.value) && typeof parsed.value.summary === "string"
          ? parsed.value.summary.trim()
          : "";
      return { raw: trimmed, parsed: parsed.value, strippedText: summary };
    }
  }

  return null;
}

export function parseWorkflowBuilderReply(
  rawText: string,
  baseGraph: WorkflowGraph,
  uuid: () => string,
): ParsedWorkflowBuilderReply {
  const extracted = extractWorkflowJsonBlock(rawText);
  if (!extracted) {
    return { kind: "message", displayText: rawText.trim() };
  }

  const summary =
    isRecord(extracted.parsed) && typeof extracted.parsed.summary === "string"
      ? extracted.parsed.summary.trim()
      : "";
  const displayText = extracted.strippedText || summary;

  if (extracted.parsed === null) {
    return {
      kind: "invalid",
      displayText,
      reason: "The assistant returned malformed workflow JSON.",
    };
  }

  const nextGraph = buildGraphFromPayload(extracted.parsed, baseGraph, uuid);
  if (!nextGraph) {
    return {
      kind: "invalid",
      displayText,
      reason: "The assistant returned a workflow graph that failed schema validation.",
    };
  }

  const diff = diffWorkflowGraphs(baseGraph, nextGraph);
  return {
    kind: "update",
    graph: nextGraph,
    diff,
    displayText,
  };
}

export function buildWorkflowBuilderPrompt(context: WorkflowBuilderPromptContext): string {
  const compactGraph = {
    nodes: context.graph.nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      at: node.at,
      ...(node.locked ? { locked: true } : {}),
      fields: node.fields,
      ...(node.schedule ? { schedule: node.schedule } : {}),
    })),
    edges: context.graph.edges.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      type: edge.type,
      ...(edge.branch ? { branch: edge.branch } : {}),
    })),
  };

  const referenced = context.referencedStepIds
    .map((id) => {
      const node = context.graph.nodes.find((n) => n.id === id);
      if (!node) return null;
      const name = customStepName(node.fields[WORKFLOW_STEP_NAME_FIELD]) ?? node.kind;
      return `${id} (${node.kind}: ${name})`;
    })
    .filter((entry): entry is string => entry !== null);

  const botsList =
    context.bots.length > 0
      ? context.bots
          .map((bot) => `- ${bot.id}: ${bot.name}${bot.title ? ` (${bot.title})` : ""}`)
          .join("\n")
      : "- (none)";

  const channelsList =
    context.channels.length > 0
      ? context.channels.map((ch) => `- ${ch.id}: ${ch.name}`).join("\n")
      : "- (none)";

  const emailList =
    context.emailAccounts.length > 0
      ? context.emailAccounts.map((acc) => `- ${acc.id}: ${acc.address}`).join("\n")
      : "- (none)";

  const portsSummary = Object.entries(WORKFLOW_PORTS)
    .map(([kind, ports]) => `${kind}(in:[${ports.in.join(",")}], out:[${ports.out.join(",")}])`)
    .join(", ");

  return [
    "# Workflow Builder Request",
    "You are editing an OpenBot visual workflow on the user's canvas.",
    "Do NOT run shell commands, edit files, or perform external tasks. Only design/update the workflow JSON.",
    "",
    `Workflow title: ${context.workflowTitle}`,
    referenced.length > 0
      ? `Referenced steps: ${referenced.join(", ")}`
      : "Referenced steps: (none)",
    "",
    "Available bots (use exact `id` in `fields.agentId` for `agent` steps):",
    botsList,
    "",
    'Available chat channels (use exact `id` in `fields.channelId` for `output` with `target: "chat-channel"`):',
    channelsList,
    "",
    "Available email mailboxes (use exact `id` in `fields.connectionId` for email triggers/outputs):",
    emailList,
    "",
    "Schema rules:",
    `- Node kinds & ports: ${portsSummary}`,
    '- Trigger `fields.trigger` values: "manual", "schedule", "webhook", "message", "github", "discord", "telegram", "slack", "email".',
    '- For `trigger: "schedule"`, include `schedule` (e.g. `{"kind":"daily","time":"09:00"}` or `{"kind":"weekly","days":[1,3,5],"time":"09:00"}` or `{"kind":"every","hours":2}`).',
    '- Output `fields.target` values: "notify", "chat-channel", "channel", "file", "github", "discord", "telegram", "slack", "email".',
    "- Name every step clearly using `fields.stepName`.",
    '- For `agent` steps set `fields.agentId` and `fields.task`. For `llm` steps set `fields.prompt` (and optional `fields.system`). For `condition` steps set `fields.rule` (or `fields.check`) and set edge `branch` to "yes" or "no". For `approval` steps set `fields.question`. For `output` steps set `fields.target` and `fields.message` (or `fields.path` for `target: "file"`).',
    "- Preserve existing node IDs when keeping or editing existing steps. Keep `locked: true` nodes intact.",
    "",
    "Current workflow graph JSON:",
    "```json",
    JSON.stringify(compactGraph, null, 2),
    "```",
    "",
    "Response format:",
    "1. Reply with 1-2 short sentences describing what you changed (or asking a clarifying question if the request is ambiguous).",
    '2. If you updated the workflow, include ONE fenced ```workflow-json block containing the full updated `{ "nodes": [...], "edges": [...] }` JSON.',
    "",
    "User request:",
    context.userPrompt.trim(),
  ].join("\n");
}
