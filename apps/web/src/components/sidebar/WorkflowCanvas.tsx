import type { OpenBotWorkflowRuns } from "@t3tools/contracts";
import {
  WORKFLOW_PORTS,
  isWorkflowStepKind,
  workflowLoopEdges,
  workflowStatus,
  workflowStepName,
  type WorkflowBranch,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowPoint,
  type WorkflowStroke,
} from "@t3tools/shared/openbotWorkflows";
import { msg, useGT, useMessages } from "gt-react";
import {
  AtSignIcon,
  BellIcon,
  BotIcon,
  BracesIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleDotIcon,
  ClipboardPasteIcon,
  CopyIcon,
  EraserIcon,
  FileImageIcon,
  FileTextIcon,
  GitBranchIcon,
  GroupIcon,
  HandIcon,
  HashIcon,
  HighlighterIcon,
  LayoutGridIcon,
  LockIcon,
  MailIcon,
  MaximizeIcon,
  MessageSquareIcon,
  MinusIcon,
  MousePointerIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  StickyNoteIcon,
  Trash2Icon,
  TypeIcon,
  UngroupIcon,
  UnplugIcon,
  WaypointsIcon,
  WebhookIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { observeResize } from "../../lib/observeResize";
import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { buildSmoothInkPath, WorkflowMinimap, type CanvasBox } from "./WorkflowMinimap";

const CARD_WIDTH = 202;
const CARD_HEIGHT = 98;
const ERASER_RADIUS = 10;
const TIDY_COLUMN_GAP = 84;
const TIDY_ROW_GAP = 42;
const TIDY_PART_GAP = 84;
const TIDY_LOOSE_ROW_WIDTH = 1040;
const TIDY_SWEEPS = 4;

const INK_COLORS = [
  { hex: "#64748b", name: msg("Slate") },
  { hex: "#3b82f6", name: msg("Blue") },
  { hex: "#22c55e", name: msg("Green") },
  { hex: "#f59e0b", name: msg("Amber") },
  { hex: "#ef4444", name: msg("Red") },
  { hex: "#a855f7", name: msg("Purple") },
] as const;

const INK_WIDTHS = [
  { width: 2, label: msg("Thin") },
  { width: 4, label: msg("Medium") },
  { width: 8, label: msg("Thick") },
] as const;

const width = (node: WorkflowNode) => Math.max(146, node.size?.width ?? CARD_WIDTH);
const height = (node: WorkflowNode) => Math.max(78, node.size?.height ?? CARD_HEIGHT);

const icons = {
  text: TypeIcon,
  note: StickyNoteIcon,
  shape: WaypointsIcon,
  prompt: BracesIcon,
  asset: FileImageIcon,
  trigger: ZapIcon,
  llm: BrainCircuitIcon,
  image: FileImageIcon,
  condition: GitBranchIcon,
  approval: HandIcon,
  output: CircleCheckIcon,
  agent: BotIcon,
};

function nodeIcon(node: WorkflowNode) {
  if (node.kind == "trigger") {
    switch (node.fields.trigger) {
      case "schedule":
        return CalendarClockIcon;
      case "webhook":
        return WebhookIcon;
      case "email":
        return MailIcon;
      case "github":
        return GitBranchIcon;
      case "discord":
      case "message":
        return MessageSquareIcon;
      case "telegram":
        return SendIcon;
      case "slack":
        return HashIcon;
      default:
        return ZapIcon;
    }
  }
  if (node.kind == "output") {
    switch (node.fields.target) {
      case "file":
        return FileTextIcon;
      case "email":
        return MailIcon;
      case "github":
        return GitBranchIcon;
      case "discord":
        return MessageSquareIcon;
      case "telegram":
        return SendIcon;
      case "slack":
      case "chat-channel":
      case "channel":
        return HashIcon;
      case "notify":
        return BellIcon;
      default:
        return CircleCheckIcon;
    }
  }
  return icons[node.kind];
}

type Offset = { x: number; y: number; zoom: number };
type InkTool = "off" | "select" | "pen" | "marker" | "eraser";
type CanvasGroup = {
  readonly id: string;
  readonly name: string;
  readonly folded: boolean;
  readonly members: readonly WorkflowNode[];
  readonly box: CanvasBox;
};
type DragWirePreview = {
  readonly fromId: string;
  readonly branch?: WorkflowBranch;
  readonly start: WorkflowPoint;
  readonly current: WorkflowPoint;
  readonly hoverNodeId: string | null;
};
type Gesture = { start: WorkflowPoint; offset: Offset } & (
  | { mode: "pan" }
  | { mode: "marquee"; additive: boolean; baseSelection: readonly string[] }
  | { mode: "nodes"; moving: readonly WorkflowNode[] }
  | { mode: "resize"; node: WorkflowNode }
  | { mode: "wire"; fromId: string; branch?: WorkflowBranch; moved: boolean }
  | { mode: "draw"; stroke: WorkflowStroke }
  | { mode: "erase"; strokes: WorkflowStroke[]; changed: boolean }
);
export type Wire = { from: string; branch?: WorkflowBranch };
type Props = {
  workflowId?: string;
  fitVersion?: number;
  graph: WorkflowGraph;
  selected: string | null;
  selectedIds?: ReadonlySet<string>;
  setSelected: (id: string | null) => void;
  setSelectedIds?: (ids: readonly string[]) => void;
  wire: Wire | null;
  setWire: (wire: Wire | null) => void;
  link: (to: string, branch?: WorkflowBranch, fromId?: string) => void;
  change: (graph: WorkflowGraph) => void;
  onDeleteNodes?: (ids: readonly string[]) => void;
  onCopySelection?: () => void;
  onPasteSelection?: () => void;
  onGroupSelection?: (ids: readonly string[]) => void;
  onUngroupNodes?: (ids: readonly string[]) => void;
  onUpdateGroup?: (groupId: string, patch: { name?: string; folded?: boolean }) => void;
  locked: boolean;
  steps: OpenBotWorkflowRuns["soloSteps"];
  names: Map<string, string>;
  emailAccounts?: ReadonlyMap<string, string>;
  highlightedNodeIds?: ReadonlySet<string>;
  referencedNodeIds?: ReadonlySet<string>;
  collaboratorSpots?: ReadonlyMap<string, number>;
  onReferenceNode?: (nodeId: string) => void;
};

const GROUP_PAD = 24;
const GROUP_HEADER_HEIGHT = 34;
const FOLDED_GROUP_WIDTH = 244;
const FOLDED_GROUP_HEIGHT = 126;

function boxesOverlap(a: CanvasBox, b: CanvasBox): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function deriveCanvasGroups(nodeList: readonly WorkflowNode[]): CanvasGroup[] {
  const byId = new Map<string, WorkflowNode[]>();
  for (const node of nodeList) {
    const groupId = typeof node.fields.group === "string" ? node.fields.group : "";
    if (!groupId) continue;
    const list = byId.get(groupId) ?? [];
    list.push(node);
    byId.set(groupId, list);
  }
  const result: CanvasGroup[] = [];
  for (const [id, members] of byId) {
    if (members.length < 2) continue;
    const first = members[0]!;
    const name = typeof first.fields.groupName === "string" ? first.fields.groupName : "";
    const folded = members.some((member) => member.fields.groupFolded === true);
    const left = Math.min(...members.map((m) => m.at.x));
    const top = Math.min(...members.map((m) => m.at.y));
    const right = Math.max(...members.map((m) => m.at.x + width(m)));
    const bottom = Math.max(...members.map((m) => m.at.y + height(m)));
    const box: CanvasBox = folded
      ? { x: left, y: top, width: FOLDED_GROUP_WIDTH, height: FOLDED_GROUP_HEIGHT }
      : {
          x: left - GROUP_PAD,
          y: top - GROUP_PAD - GROUP_HEADER_HEIGHT,
          width: right - left + GROUP_PAD * 2,
          height: bottom - top + GROUP_PAD * 2 + GROUP_HEADER_HEIGHT,
        };
    result.push({ id, name, folded, members, box });
  }
  return result;
}

function pathBetweenBoxes(a: CanvasBox, b: CanvasBox, branch?: WorkflowBranch) {
  const x = a.x + a.width;
  const y = a.y + a.height * (branch == "yes" ? 0.32 : branch == "no" ? 0.68 : 0.5);
  const end = b.y + b.height / 2;
  const delta = Math.max(48, Math.abs(b.x - x) * 0.5);
  if (b.x < x + 12) {
    const bottom = Math.max(a.y + a.height, b.y + b.height) + 40;
    return `M${x},${y} C${x + 48},${y} ${x + 48},${bottom} ${x},${bottom} L${b.x},${bottom} C${b.x - 48},${bottom} ${b.x - 48},${end} ${b.x - 5},${end}`;
  }
  return `M${x},${y} C${x + delta},${y} ${b.x - delta},${end} ${b.x - 5},${end}`;
}

function pathToPoint(from: WorkflowPoint, to: WorkflowPoint): string {
  const delta = Math.max(48, Math.abs(to.x - from.x) * 0.45);
  return `M${from.x},${from.y} C${from.x + delta},${from.y} ${to.x - delta},${to.y} ${to.x},${to.y}`;
}

function point(event: PointerEvent, offset: Offset, element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  return {
    x: Math.round((event.clientX - rect.left - offset.x) / offset.zoom),
    y: Math.round((event.clientY - rect.top - offset.y) / offset.zoom),
  };
}

function fitGraph(graph: WorkflowGraph, w: number, h: number): Offset {
  if (!graph.nodes.length) return { x: 32, y: 32, zoom: 1 };
  const left = Math.min(...graph.nodes.map((n) => n.at.x));
  const right = Math.max(...graph.nodes.map((n) => n.at.x + width(n)));
  const top = Math.min(...graph.nodes.map((n) => n.at.y));
  const bottom = Math.max(...graph.nodes.map((n) => n.at.y + height(n)));
  const zoom = Math.max(0.18, Math.min(1, (w - 56) / (right - left), (h - 56) / (bottom - top)));
  return {
    x: (w - (right - left) * zoom) / 2 - left * zoom,
    y: (h - (bottom - top) * zoom) / 2 - top * zoom,
    zoom,
  };
}

function segmentDistance(p: WorkflowPoint, from: WorkflowPoint, to: WorkflowPoint): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lenSq = dx * dx + dy * dy;
  const t =
    lenSq == 0 ? 0 : Math.min(Math.max(((p.x - from.x) * dx + (p.y - from.y) * dy) / lenSq, 0), 1);
  return Math.hypot(p.x - (from.x + t * dx), p.y - (from.y + t * dy));
}

function touchesStroke(stroke: WorkflowStroke, at: WorkflowPoint, radius: number): boolean {
  return stroke.points.some(
    (pt, index) =>
      segmentDistance(at, stroke.points[index - 1] ?? pt, pt) <= radius + stroke.width / 2,
  );
}

interface TidyBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface TidyLink {
  from: string;
  to: string;
}
interface TidyPart {
  ids: readonly string[];
  links: readonly TidyLink[];
}
interface TidyPlaced {
  at: Map<string, WorkflowPoint>;
  width: number;
  height: number;
}

const boxCenterY = (box: TidyBox) => box.y + box.height / 2;
const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

function splitParts(ids: readonly string[], links: readonly TidyLink[]): TidyPart[] {
  const root = new Map(ids.map((id) => [id, id]));
  const find = (id: string): string => {
    let at = id;
    while (root.get(at) != at) at = root.get(at) ?? at;
    root.set(id, at);
    return at;
  };
  for (const link of links) root.set(find(link.from), find(link.to));
  const parts = new Map<string, { ids: string[]; links: TidyLink[] }>();
  for (const id of ids) {
    const key = find(id);
    const part = parts.get(key) ?? { ids: [], links: [] };
    part.ids.push(id);
    parts.set(key, part);
  }
  for (const link of links) parts.get(find(link.from))?.links.push(link);
  return [...parts.values()];
}

function acyclicLinks(
  ids: readonly string[],
  links: readonly TidyLink[],
  boxes: ReadonlyMap<string, TidyBox>,
): TidyLink[] {
  const next = new Map<string, TidyLink[]>(ids.map((id) => [id, []]));
  const entering = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const link of links) {
    next.get(link.from)?.push(link);
    entering.set(link.to, (entering.get(link.to) ?? 0) + 1);
  }
  const left = (id: string) => boxes.get(id)?.x ?? 0;
  const starts = [...ids].sort(
    (a, b) => (entering.get(a) ?? 0) - (entering.get(b) ?? 0) || left(a) - left(b),
  );
  const state = new Map<string, "open" | "done">();
  const kept: TidyLink[] = [];
  for (const start of starts) {
    if (state.has(start)) continue;
    const stack: { id: string; index: number }[] = [{ id: start, index: 0 }];
    state.set(start, "open");
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top) break;
      const link = next.get(top.id)?.[top.index];
      if (!link) {
        state.set(top.id, "done");
        stack.pop();
        continue;
      }
      top.index += 1;
      const seen = state.get(link.to);
      if (seen == "open") continue;
      kept.push(link);
      if (seen == undefined) {
        state.set(link.to, "open");
        stack.push({ id: link.to, index: 0 });
      }
    }
  }
  return kept;
}

function normalizePlaced(placed: ReadonlyMap<string, TidyBox>): TidyPlaced {
  const boxes = [...placed.values()];
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return {
    at: new Map(
      [...placed].map(([id, box]) => [
        id,
        { x: Math.round(box.x - left), y: Math.round(box.y - top) },
      ]),
    ),
    width: right - left,
    height: bottom - top,
  };
}

function placeTidyPart(part: TidyPart, boxes: ReadonlyMap<string, TidyBox>): TidyPlaced {
  const links = acyclicLinks(part.ids, part.links, boxes);
  const before = new Map<string, string[]>(part.ids.map((id) => [id, []]));
  const after = new Map<string, string[]>(part.ids.map((id) => [id, []]));
  for (const link of links) {
    before.get(link.to)?.push(link.from);
    after.get(link.from)?.push(link.to);
  }
  const waiting = new Map(part.ids.map((id) => [id, before.get(id)?.length ?? 0]));
  const order: string[] = part.ids.filter((id) => waiting.get(id) == 0);
  for (let index = 0; index < order.length; index++) {
    const id = order[index];
    if (id == undefined) continue;
    for (const to of after.get(id) ?? []) {
      const count = (waiting.get(to) ?? 0) - 1;
      waiting.set(to, count);
      if (count == 0) order.push(to);
    }
  }
  const column = new Map<string, number>();
  for (const id of order) {
    column.set(
      id,
      Math.max(0, ...(before.get(id) ?? []).map((from) => (column.get(from) ?? 0) + 1)),
    );
  }
  for (const id of [...order].reverse()) {
    const targets = after.get(id) ?? [];
    if ((before.get(id) ?? []).length > 0 || targets.length == 0) continue;
    column.set(id, Math.min(...targets.map((to) => column.get(to) ?? 1)) - 1);
  }
  const count = Math.max(0, ...column.values()) + 1;
  const columns: string[][] = Array.from({ length: count }, () => []);
  for (const [id, index] of column) columns[index]?.push(id);
  const yOf = (id: string) => {
    const box = boxes.get(id);
    return box ? boxCenterY(box) : 0;
  };
  for (const list of columns) list.sort((a, b) => yOf(a) - yOf(b));
  const rank = new Map<string, number>();
  const rerank = () => {
    for (const list of columns) for (const [index, id] of list.entries()) rank.set(id, index);
  };
  const sweep = (list: string[], side: "before" | "after") => {
    const key = new Map(
      list.map((id) => {
        const neighbours = links.flatMap((link) =>
          side == "before" ? (link.to == id ? [link.from] : []) : link.from == id ? [link.to] : [],
        );
        const near = neighbours.flatMap((other) => rank.get(other) ?? []);
        return [id, near.length > 0 ? mean(near) : (rank.get(id) ?? 0)];
      }),
    );
    list.sort((a, b) => (key.get(a) ?? 0) - (key.get(b) ?? 0));
  };
  rerank();
  for (let round = 0; round < TIDY_SWEEPS; round++) {
    for (const list of columns.slice(1)) {
      sweep(list, "before");
      rerank();
    }
    for (const list of columns.slice(0, -1).reverse()) {
      sweep(list, "after");
      rerank();
    }
  }
  const size = (id: string) =>
    boxes.get(id) ?? { x: 0, y: 0, width: CARD_WIDTH, height: CARD_HEIGHT };
  const placed = new Map<string, TidyBox>();
  let x = 0;
  for (const list of columns) {
    const desired = list.map((id) => {
      const from = links.flatMap((link) => (link.to == id ? (placed.get(link.from) ?? []) : []));
      return from.length > 0 ? mean(from.map(boxCenterY)) : undefined;
    });
    const tops: number[] = [];
    let floor = Number.NEGATIVE_INFINITY;
    list.forEach((id, index) => {
      const h = size(id).height;
      const wish = desired[index];
      const top = Math.max(
        floor,
        wish == undefined ? (Number.isFinite(floor) ? floor : 0) : wish - h / 2,
      );
      tops.push(top);
      floor = top + h + TIDY_ROW_GAP;
    });
    const drift = list.flatMap((id, index) => {
      const wish = desired[index];
      const top = tops[index];
      return wish == undefined || top == undefined ? [] : [top + size(id).height / 2 - wish];
    });
    const lift = drift.length > 0 ? mean(drift) : 0;
    list.forEach((id, index) => {
      const s = size(id);
      placed.set(id, { x, y: (tops[index] ?? 0) - lift, width: s.width, height: s.height });
    });
    x += Math.max(0, ...list.map((id) => size(id).width)) + TIDY_COLUMN_GAP;
  }
  return normalizePlaced(placed);
}

function placeLooseNodes(
  ids: readonly string[],
  boxes: ReadonlyMap<string, TidyBox>,
  rowWidth: number,
): TidyPlaced {
  const placed = new Map<string, TidyBox>();
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const id of ids) {
    const box = boxes.get(id);
    if (!box) continue;
    if (x > 0 && x + box.width > rowWidth) {
      x = 0;
      y += rowHeight + TIDY_ROW_GAP;
      rowHeight = 0;
    }
    placed.set(id, { x, y, width: box.width, height: box.height });
    x += box.width + TIDY_COLUMN_GAP;
    rowHeight = Math.max(rowHeight, box.height);
  }
  return normalizePlaced(placed);
}

function tidyWorkflowGraph(graph: WorkflowGraph): WorkflowGraph {
  const movable = graph.nodes.filter((node) => !node.locked);
  if (movable.length < 2) return graph;
  const boxes = new Map<string, TidyBox>(
    movable.map((node) => [
      node.id,
      { x: node.at.x, y: node.at.y, width: width(node), height: height(node) },
    ]),
  );
  const uniqueLinks = new Map<string, TidyLink>();
  for (const edge of graph.edges) {
    if (edge.from != edge.to && boxes.has(edge.from) && boxes.has(edge.to)) {
      uniqueLinks.set(`${edge.from}\u0000${edge.to}`, { from: edge.from, to: edge.to });
    }
  }
  const parts = splitParts(
    movable.map((node) => node.id),
    [...uniqueLinks.values()],
  );
  const topOf = (part: TidyPart) => Math.min(...part.ids.map((id) => boxes.get(id)?.y ?? 0));
  const leftOf = (part: TidyPart) => Math.min(...part.ids.map((id) => boxes.get(id)?.x ?? 0));
  const flows = parts
    .filter((part) => part.ids.length > 1)
    .sort((a, b) => topOf(a) - topOf(b) || leftOf(a) - leftOf(b))
    .map((part) => placeTidyPart(part, boxes));
  const loose = parts
    .filter((part) => part.ids.length == 1)
    .sort((a, b) => topOf(a) - topOf(b) || leftOf(a) - leftOf(b))
    .flatMap((part) => part.ids);
  const rowWidth = Math.max(TIDY_LOOSE_ROW_WIDTH, ...flows.map((flow) => flow.width));
  const blocks = loose.length > 0 ? [...flows, placeLooseNodes(loose, boxes, rowWidth)] : flows;
  const originX = Math.min(...movable.map((node) => node.at.x));
  const originY = Math.min(...movable.map((node) => node.at.y));
  const positions = new Map<string, WorkflowPoint>();
  let y = originY;
  for (const block of blocks) {
    for (const [id, at] of block.at) {
      positions.set(id, { x: Math.round(originX + at.x), y: Math.round(y + at.y) });
    }
    y += block.height + TIDY_PART_GAP;
  }
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const at = positions.get(node.id);
      return at ? { ...node, at } : node;
    }),
  };
}

export function WorkflowCanvas({
  workflowId,
  fitVersion,
  graph,
  selected,
  selectedIds,
  setSelected,
  setSelectedIds,
  wire,
  setWire,
  link,
  change,
  onDeleteNodes,
  onCopySelection,
  onPasteSelection,
  onGroupSelection,
  onUngroupNodes,
  onUpdateGroup,
  locked,
  steps,
  names,
  emailAccounts,
  highlightedNodeIds,
  referencedNodeIds,
  collaboratorSpots,
  onReferenceNode,
}: Props) {
  const gt = useGT();
  const m = useMessages();
  const arrow = useId().replaceAll(":", "");
  const canvas = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Offset>({ x: 26, y: 32, zoom: 1 });
  const [nodeSearchOpen, setNodeSearchOpen] = useState(false);
  const [nodeSearchQuery, setNodeSearchQuery] = useState("");
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 420,
  });
  const [inkTool, setInkTool] = useState<InkTool>("off");
  const [inkColor, setInkColor] = useState<string>(INK_COLORS[0].hex);
  const [inkWidth, setInkWidth] = useState<number>(3);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<CanvasBox | null>(null);
  const [dragWire, setDragWire] = useState<DragWirePreview | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<WorkflowGraph | null>(null);
  const shown = preview ?? graph;
  const activeSelection = selectedIds ?? new Set(selected ? [selected] : []);
  const activeEdge = selectedEdge ? (shown.edges.find((e) => e.id == selectedEdge) ?? null) : null;
  const nodes = new Map(shown.nodes.map((n) => [n.id, n]));
  const groups = deriveCanvasGroups(shown.nodes);
  const foldedGroupByNodeId = new Map<string, CanvasGroup>();
  for (const group of groups) {
    if (!group.folded) continue;
    for (const member of group.members) {
      foldedGroupByNodeId.set(member.id, group);
    }
  }
  const visibleNodes = shown.nodes.filter((n) => !foldedGroupByNodeId.has(n.id));
  const loops = workflowLoopEdges(graph.nodes, graph.edges);
  const statuses = new Map(steps.map((step) => [step.nodeId, step.status]));
  const fitKey = `${workflowId ?? "__mounted__"}:${fitVersion ?? 0}`;
  const framedKey = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fit the graph once per workflow to the canvas DOM bounds and track viewport dimensions for the minimap.
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    setCanvasSize({ width: Math.max(1, el.clientWidth), height: Math.max(1, el.clientHeight) });
    if (framedKey.current == fitKey) return;
    framedKey.current = fitKey;
    setView(fitGraph(graph, el.clientWidth, el.clientHeight));
  }, [fitKey, graph]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track canvas dimensions via observeResize for accurate minimap viewport bounds.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    return observeResize(el, () => {
      setCanvasSize({ width: Math.max(1, el.clientWidth), height: Math.max(1, el.clientHeight) });
    });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attach a non-passive wheel listener to the canvas DOM element for trackpad pan and pinch zoom.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.008);
        setView((prev) => {
          const zoom = Math.max(0.15, Math.min(2.5, prev.zoom * factor));
          const ratio = zoom / prev.zoom;
          return {
            zoom,
            x: cx - (cx - prev.x) * ratio,
            y: cy - (cy - prev.y) * ratio,
          };
        });
      } else {
        setView((prev) => ({
          ...prev,
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  function zoomBy(factor: number) {
    const el = canvas.current;
    if (!el) return;
    const zoom = Math.max(0.15, Math.min(2.5, view.zoom * factor));
    const ratio = zoom / view.zoom;
    setView({
      zoom,
      x: view.x * ratio + (el.clientWidth / 2) * (1 - ratio),
      y: view.y * ratio + (el.clientHeight / 2) * (1 - ratio),
    });
  }
  function fit(targetGraph: WorkflowGraph = graph) {
    const el = canvas.current;
    if (el) setView(fitGraph(targetGraph, el.clientWidth, el.clientHeight));
  }
  function deleteEdge(edgeId: string) {
    if (locked) return;
    setSelectedEdge(null);
    change({ ...graph, edges: graph.edges.filter((edge) => edge.id != edgeId) });
  }
  function autoTidy() {
    if (locked) return;
    const tidied = tidyWorkflowGraph(graph);
    if (tidied != graph) {
      change(tidied);
      fit(tidied);
    }
  }
  function updateSelectionList(ids: readonly string[]) {
    if (setSelectedIds) {
      setSelectedIds(ids);
      return;
    }
    setSelected(ids.at(-1) ?? null);
  }
  function nodePortOrigin(source: WorkflowNode, branch?: WorkflowBranch): WorkflowPoint {
    return {
      x: source.at.x + width(source),
      y: source.at.y + height(source) * (branch == "yes" ? 0.32 : branch == "no" ? 0.68 : 0.5),
    };
  }
  function findNodeAtWorldPoint(world: WorkflowPoint, excludeId?: string): WorkflowNode | null {
    for (let i = visibleNodes.length - 1; i >= 0; i -= 1) {
      const candidate = visibleNodes[i]!;
      if (candidate.id === excludeId) continue;
      if (
        world.x >= candidate.at.x &&
        world.x <= candidate.at.x + width(candidate) &&
        world.y >= candidate.at.y &&
        world.y <= candidate.at.y + height(candidate)
      ) {
        return candidate;
      }
    }
    return null;
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button != 0) return;
    const target = e.target;
    if (!(target instanceof Element)) return;
    const portEl = target.closest<HTMLElement>("[data-port-from]");
    if (portEl && !locked) {
      const fromId = portEl.dataset.portFrom ?? "";
      const rawBranch = portEl.dataset.portBranch;
      const branch: WorkflowBranch | undefined =
        rawBranch === "yes" || rawBranch === "no" ? rawBranch : undefined;
      const source = nodes.get(fromId);
      if (source) {
        e.stopPropagation();
        setSelectedEdge(null);
        setSelected(source.id);
        e.currentTarget.setPointerCapture(e.pointerId);
        const start = nodePortOrigin(source, branch);
        gesture.current = {
          start,
          offset: view,
          mode: "wire",
          fromId: source.id,
          ...(branch ? { branch } : {}),
          moved: false,
        };
        setDragWire({
          fromId: source.id,
          ...(branch ? { branch } : {}),
          start,
          current: start,
          hoverNodeId: null,
        });
        return;
      }
    }
    if (target.closest("button,input")) return;
    const edgeEl = target.closest<SVGElement>("[data-edge]");
    if (edgeEl?.dataset.edge) {
      setWire(null);
      updateSelectionList([]);
      setSelectedEdge(edgeEl.dataset.edge);
      e.currentTarget.focus();
      return;
    }
    const start = point(e, view, e.currentTarget);
    const groupEl = target.closest<HTMLElement>("[data-group-card]");
    const node = nodes.get(target.closest<HTMLElement>("[data-node]")?.dataset.node ?? "");
    setSelectedEdge(null);
    if (wire) {
      if (node) link(node.id);
      else setWire(null);
      return;
    }
    if (groupEl?.dataset.groupCard && !node) {
      const targetGroup = groups.find((entry) => entry.id === groupEl.dataset.groupCard);
      if (targetGroup) {
        const memberIds = targetGroup.members.map((member) => member.id);
        updateSelectionList(memberIds);
        e.currentTarget.focus();
        const movable = targetGroup.members.filter((member) => !member.locked);
        if (!locked && movable.length > 0) {
          e.currentTarget.setPointerCapture(e.pointerId);
          gesture.current = { start, offset: view, mode: "nodes", moving: movable };
        }
        return;
      }
    }
    if (node) {
      e.currentTarget.focus();
      if (e.shiftKey) {
        const next = new Set(activeSelection);
        if (next.has(node.id)) next.delete(node.id);
        else next.add(node.id);
        updateSelectionList([...next]);
        return;
      }
      const alreadyMultiSelected = activeSelection.has(node.id) && activeSelection.size > 1;
      if (!alreadyMultiSelected) {
        updateSelectionList([node.id]);
      }
      if (node.locked || locked) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      if (target.closest("[data-resize]")) {
        gesture.current = { start, offset: view, mode: "resize", node };
        return;
      }
      const moving = alreadyMultiSelected
        ? shown.nodes.filter((item) => activeSelection.has(item.id) && !item.locked)
        : [node];
      gesture.current = { start, offset: view, mode: "nodes", moving };
      return;
    }
    e.currentTarget.focus();
    if (!e.shiftKey) updateSelectionList([]);
    e.currentTarget.setPointerCapture(e.pointerId);
    if ((inkTool == "pen" || inkTool == "marker") && !locked) {
      gesture.current = {
        start,
        offset: view,
        mode: "draw",
        stroke: {
          id: randomUUID(),
          brush: inkTool,
          color: inkColor,
          width: inkTool == "marker" ? Math.max(12, inkWidth * 3) : inkWidth,
          points: [start],
        },
      };
    } else if (inkTool == "eraser" && !locked) {
      const radius = ERASER_RADIUS / view.zoom;
      const remaining = graph.strokes.filter((stroke) => !touchesStroke(stroke, start, radius));
      const erased = remaining.length != graph.strokes.length;
      gesture.current = {
        start,
        offset: view,
        mode: "erase",
        strokes: remaining,
        changed: erased,
      };
      if (erased) setPreview({ ...graph, strokes: remaining });
    } else if (inkTool == "select" || e.shiftKey) {
      gesture.current = {
        start,
        offset: view,
        mode: "marquee",
        additive: e.shiftKey,
        baseSelection: [...activeSelection],
      };
      setMarquee({ x: start.x, y: start.y, width: 0, height: 0 });
    } else {
      gesture.current = { start, offset: view, mode: "pan" };
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const down = gesture.current;
    if (!down || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const pos = point(e, down.offset, e.currentTarget);
    const dx = pos.x - down.start.x;
    const dy = pos.y - down.start.y;
    if (down.mode == "pan") {
      setView({
        ...down.offset,
        x: down.offset.x + dx * down.offset.zoom,
        y: down.offset.y + dy * down.offset.zoom,
      });
      return;
    }
    if (down.mode == "marquee") {
      const box: CanvasBox = {
        x: Math.min(down.start.x, pos.x),
        y: Math.min(down.start.y, pos.y),
        width: Math.abs(dx),
        height: Math.abs(dy),
      };
      setMarquee(box);
      const hitIds = new Set<string>(down.additive ? down.baseSelection : []);
      for (const candidate of visibleNodes) {
        const nodeBox: CanvasBox = {
          x: candidate.at.x,
          y: candidate.at.y,
          width: width(candidate),
          height: height(candidate),
        };
        if (boxesOverlap(box, nodeBox)) hitIds.add(candidate.id);
      }
      for (const group of groups) {
        if (!group.folded) continue;
        if (boxesOverlap(box, group.box)) {
          for (const member of group.members) hitIds.add(member.id);
        }
      }
      updateSelectionList([...hitIds]);
      return;
    }
    if (down.mode == "wire") {
      const moved = down.moved || Math.hypot(dx, dy) >= 6;
      if (moved !== down.moved) {
        gesture.current = { ...down, moved };
      }
      const hovered = findNodeAtWorldPoint(pos, down.fromId);
      setDragWire({
        fromId: down.fromId,
        ...(down.branch ? { branch: down.branch } : {}),
        start: down.start,
        current: pos,
        hoverNodeId: hovered?.id ?? null,
      });
      return;
    }
    if (down.mode == "draw") {
      const last = down.stroke.points.at(-1);
      if (last && Math.hypot(last.x - pos.x, last.y - pos.y) < 3) return;
      const stroke = { ...down.stroke, points: [...down.stroke.points, pos] };
      gesture.current = { ...down, stroke };
      setPreview({ ...graph, strokes: [...graph.strokes, stroke] });
      return;
    }
    if (down.mode == "erase") {
      const radius = ERASER_RADIUS / down.offset.zoom;
      const remaining = down.strokes.filter((stroke) => !touchesStroke(stroke, pos, radius));
      if (remaining.length == down.strokes.length) return;
      gesture.current = { ...down, strokes: remaining, changed: true };
      setPreview({ ...graph, strokes: remaining });
      return;
    }
    if (down.mode == "resize") {
      const node = down.node;
      const moved = {
        ...node,
        size: {
          ...node.size,
          width: Math.max(146, width(node) + dx),
          height: Math.max(78, height(node) + dy),
        },
      };
      setPreview({ ...graph, nodes: graph.nodes.map((n) => (n.id == node.id ? moved : n)) });
      return;
    }
    const movingMap = new Map(down.moving.map((item) => [item.id, item]));
    setPreview({
      ...graph,
      nodes: graph.nodes.map((item) => {
        const origin = movingMap.get(item.id);
        return origin ? { ...origin, at: { x: origin.at.x + dx, y: origin.at.y + dy } } : item;
      }),
    });
  }
  function end(e: PointerEvent<HTMLDivElement>, cancel: boolean) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const down = gesture.current;
    gesture.current = null;
    setMarquee(null);
    if (down?.mode == "wire") {
      const endPos = point(e, down.offset, e.currentTarget);
      setDragWire(null);
      if (!cancel && !locked) {
        if (down.moved) {
          const hovered = findNodeAtWorldPoint(endPos, down.fromId);
          if (hovered) {
            link(hovered.id, down.branch, down.fromId);
          }
        } else {
          setWire({ from: down.fromId, ...(down.branch ? { branch: down.branch } : {}) });
        }
      }
      return;
    }
    if (!cancel && !locked) {
      if (preview) change(preview);
      else if (down?.mode == "erase" && down.changed) change({ ...graph, strokes: down.strokes });
    }
    setPreview(null);
  }
  function nodeSummary(node: WorkflowNode): string {
    if (node.kind == "trigger") {
      const type = typeof node.fields.trigger == "string" ? node.fields.trigger : "manual";
      if (type == "email") {
        return [
          gt`New email`,
          emailAccounts?.get(String(node.fields.connectionId ?? "")) ??
            (typeof node.fields.connectionId == "string" && node.fields.connectionId
              ? node.fields.connectionId
              : null),
          typeof node.fields.from == "string" && node.fields.from ? node.fields.from : null,
          typeof node.fields.text == "string" && node.fields.text ? node.fields.text : null,
          node.fields.files == "only" ? gt`Only with files` : null,
        ]
          .filter(Boolean)
          .join(" · ");
      }
      if (type == "github") {
        const repo =
          typeof node.fields.repositories == "string"
            ? node.fields.repositories.split("\n").find((line) => line.trim())
            : typeof node.fields.repository == "string"
              ? node.fields.repository
              : null;
        return [gt`GitHub`, repo, node.fields.event].filter(Boolean).join(" · ");
      }
      if (type == "discord" || type == "telegram" || type == "slack" || type == "message") {
        return [type, node.fields.placeId, node.fields.text].filter(Boolean).join(" · ");
      }
      return type;
    }
    if (node.kind == "output") {
      const target = typeof node.fields.target == "string" ? node.fields.target : "notify";
      if (target == "file") return [gt`File`, node.fields.path].filter(Boolean).join(" · ");
      if (target == "github") {
        return [gt`GitHub`, node.fields.action, node.fields.repository].filter(Boolean).join(" · ");
      }
      if (target == "email") {
        return [gt`Email`, node.fields.action, node.fields.to, node.fields.title]
          .filter(Boolean)
          .join(" · ");
      }
      if (target == "discord" || target == "telegram" || target == "slack") {
        return [target, node.fields.action, node.fields.message].filter(Boolean).join(" · ");
      }
      return [target == "channel" ? node.fields.placeId : null, node.fields.message]
        .filter(Boolean)
        .join(" · ");
    }
    const desc = node.kind == "agent" ? names.get(String(node.fields.agentId)) : null;
    const primary =
      node.fields[
        {
          agent: "task",
          approval: "question",
          prompt: "text",
          condition: "rule",
          llm: "prompt",
          image: "prompt",
          text: "text",
          note: "text",
          shape: "text",
          asset: "file",
        }[node.kind]
      ];
    return [desc, primary].filter(Boolean).join(" · ");
  }

  return (
    <div className="relative h-full min-h-64 overflow-hidden rounded-xl border bg-muted/15">
      <div
        ref={canvas}
        role="group"
        tabIndex={-1}
        aria-label={gt`Workflow canvas`}
        className={cn(
          "absolute inset-0 touch-none overflow-hidden outline-none select-none",
          inkTool != "off" || wire ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing",
        )}
        style={{
          backgroundImage: "radial-gradient(var(--border) 1px,transparent 1px)",
          backgroundPosition: `${view.x}px ${view.y}px`,
          backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`,
        }}
        onKeyDown={(e) => {
          if (
            e.target instanceof HTMLElement &&
            e.target.closest("input,textarea,[contenteditable]")
          )
            return;
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() == "f") {
            e.preventDefault();
            setNodeSearchOpen(true);
            return;
          }
          if ((e.key == "Backspace" || e.key == "Delete") && !locked) {
            if (activeEdge) {
              e.preventDefault();
              deleteEdge(activeEdge.id);
              return;
            }
            if (activeSelection.size > 0 && onDeleteNodes) {
              e.preventDefault();
              onDeleteNodes([...activeSelection]);
              return;
            }
          } else if (e.key == "Escape") {
            setSelectedEdge(null);
            setWire(null);
            setDragWire(null);
            setMarquee(null);
            setInkTool("off");
          }
        }}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={(e) => end(e, false)}
        onPointerCancel={(e) => end(e, true)}
      >
        <div
          className="absolute origin-top-left"
          style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})` }}
        >
          {groups.map((group) => {
            const allMembersSelected = group.members.every((member) =>
              activeSelection.has(member.id),
            );
            const displayName = group.name || gt`Group`;
            return (
              <div
                key={group.id}
                data-group-card={group.id}
                className={cn(
                  "absolute rounded-2xl border transition-colors",
                  group.folded
                    ? "flex flex-col justify-between bg-card px-3 py-2.5 shadow-sm"
                    : "border-dashed bg-primary/4",
                  allMembersSelected ? "border-primary ring-2 ring-primary/20" : "border-border",
                )}
                style={{
                  left: group.box.x,
                  top: group.box.y,
                  width: group.box.width,
                  height: group.box.height,
                }}
              >
                <div className="flex items-center gap-1 px-2 pt-1.5 text-xs">
                  <input
                    type="text"
                    disabled={locked}
                    aria-label={gt`Group name`}
                    value={group.name}
                    placeholder={displayName}
                    onChange={(e) => onUpdateGroup?.(group.id, { name: e.target.value })}
                    className="min-w-0 flex-1 truncate rounded bg-transparent px-1 py-0.5 text-xs font-semibold text-foreground outline-none focus:bg-background/80"
                  />
                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
                    {group.members.length}
                  </span>
                  {!locked && onUpdateGroup ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={group.folded ? gt`Expand group` : gt`Collapse group`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateGroup(group.id, { folded: !group.folded });
                      }}
                    >
                      {group.folded ? (
                        <ChevronDownIcon className="size-3.5" aria-hidden />
                      ) : (
                        <ChevronUpIcon className="size-3.5" aria-hidden />
                      )}
                    </Button>
                  ) : null}
                  {!locked && onUngroupNodes ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Ungroup`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onUngroupNodes(group.members.map((member) => member.id));
                      }}
                    >
                      <UngroupIcon className="size-3.5" aria-hidden />
                    </Button>
                  ) : null}
                </div>
                {group.folded ? (
                  <div className="mt-1 grid gap-0.5 px-1 text-xs text-muted-foreground">
                    {group.members.slice(0, 3).map((member) => (
                      <div key={member.id} className="truncate">
                        · {workflowStepName(member, m)}
                      </div>
                    ))}
                    {group.members.length > 3 ? (
                      <div className="text-2xs text-muted-foreground/80">
                        +{group.members.length - 3} {gt`more`}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          <svg aria-hidden className="pointer-events-none absolute size-px overflow-visible">
            <defs>
              <marker
                id={arrow}
                viewBox="0 0 10 10"
                refX={9}
                refY={5}
                markerWidth={6}
                markerHeight={6}
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" className="fill-muted-foreground" />
              </marker>
            </defs>
            {shown.strokes.map((stroke) => {
              const isMarker = stroke.brush === "marker";
              const d = buildSmoothInkPath(stroke.points);
              if (!d) return null;
              return (
                <path
                  key={stroke.id}
                  fill="none"
                  stroke={/^#[a-f0-9]{6}$/iu.test(stroke.color) ? stroke.color : "currentColor"}
                  strokeWidth={stroke.width}
                  strokeOpacity={isMarker ? 0.34 : 0.95}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d={d}
                />
              );
            })}
            {shown.edges.map((edge) => {
              const a = nodes.get(edge.from);
              const b = nodes.get(edge.to);
              if (!a || !b) return null;
              const foldedA = foldedGroupByNodeId.get(edge.from);
              const foldedB = foldedGroupByNodeId.get(edge.to);
              if (foldedA && foldedB && foldedA.id === foldedB.id) return null;
              const boxA: CanvasBox = foldedA
                ? foldedA.box
                : { x: a.at.x, y: a.at.y, width: width(a), height: height(a) };
              const boxB: CanvasBox = foldedB
                ? foldedB.box
                : { x: b.at.x, y: b.at.y, width: width(b), height: height(b) };
              const isSelectedEdge = activeEdge?.id == edge.id;
              const active =
                isSelectedEdge || activeSelection.has(edge.from) || activeSelection.has(edge.to);
              const d = pathBetweenBoxes(boxA, boxB, foldedA ? undefined : edge.branch);
              return (
                <g key={edge.id}>
                  <path
                    data-edge={edge.id}
                    d={d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                    className="pointer-events-auto cursor-pointer"
                  />
                  <path
                    d={d}
                    fill="none"
                    strokeWidth={isSelectedEdge ? 3 : active ? 2.4 : 1.6}
                    className={cn(
                      isSelectedEdge
                        ? "stroke-primary"
                        : active
                          ? "stroke-primary"
                          : "stroke-muted-foreground/65",
                      !isSelectedEdge && edge.branch == "yes" && "stroke-success",
                      !isSelectedEdge && edge.branch == "no" && "stroke-warning",
                    )}
                    strokeDasharray={loops.has(edge.id) ? "6 4" : undefined}
                    markerEnd={`url(#${arrow})`}
                  />
                </g>
              );
            })}
            {dragWire ? (
              <path
                d={pathToPoint(dragWire.start, dragWire.current)}
                fill="none"
                strokeWidth={2.2}
                strokeDasharray="6 4"
                className={cn(
                  dragWire.branch === "yes"
                    ? "stroke-success"
                    : dragWire.branch === "no"
                      ? "stroke-warning"
                      : "stroke-primary",
                )}
                markerEnd={`url(#${arrow})`}
              />
            ) : null}
          </svg>
          {visibleNodes.map((node) => {
            const Icon = nodeIcon(node);
            const state = statuses.get(node.id);
            const summary = nodeSummary(node);
            const title = workflowStepName(node, m);
            const ports = WORKFLOW_PORTS[node.kind];
            const isNodeSelected = activeSelection.has(node.id);
            const isWireHover = dragWire?.hoverNodeId === node.id;
            const highlighted = highlightedNodeIds?.has(node.id) ?? false;
            const referenced = referencedNodeIds?.has(node.id) ?? false;
            const collaboratorCount = collaboratorSpots?.get(node.id) ?? 0;
            return (
              <div
                key={node.id}
                data-node={node.id}
                data-ai-highlighted={highlighted ? "" : undefined}
                role="button"
                tabIndex={0}
                aria-label={title}
                aria-pressed={isNodeSelected}
                onKeyDown={(e) => {
                  if (e.target == e.currentTarget && (e.key == "Enter" || e.key == " ")) {
                    e.preventDefault();
                    if (wire) link(node.id);
                    else setSelected(node.id);
                  } else if (
                    e.target == e.currentTarget &&
                    (e.key == "Backspace" || e.key == "Delete") &&
                    !locked &&
                    onDeleteNodes
                  ) {
                    e.preventDefault();
                    onDeleteNodes(activeSelection.size > 0 ? [...activeSelection] : [node.id]);
                  }
                }}
                onClick={(e) => {
                  if (e.detail == 0 && e.target == e.currentTarget) setSelected(node.id);
                }}
                className={cn(
                  "absolute flex flex-col gap-1 rounded-xl border bg-card px-3 py-2.5 text-left shadow-xs outline-none ring-inset transition-shadow duration-300 focus-visible:ring-2 focus-visible:ring-ring",
                  !node.locked && "cursor-move",
                  isNodeSelected && "border-primary ring-2 ring-primary/20",
                  isWireHover && "border-primary ring-2 ring-primary/45",
                  highlighted &&
                    !isNodeSelected &&
                    "border-info bg-info/6 ring-2 ring-info/35 shadow-sm",
                  collaboratorCount > 0 &&
                    !isNodeSelected &&
                    !highlighted &&
                    "border-info/70 ring-2 ring-info/25",
                  referenced &&
                    !isNodeSelected &&
                    !highlighted &&
                    "border-primary/60 ring-1 ring-primary/25",
                  state == "failed" && "border-destructive",
                  !isWorkflowStepKind(node.kind) &&
                    "border-dashed bg-warning-surface text-warning-foreground",
                )}
                style={{
                  left: node.at.x,
                  top: node.at.y,
                  width: width(node),
                  height: height(node),
                }}
              >
                <div className="flex min-w-0 items-center gap-2 text-xs font-semibold">
                  <Icon aria-hidden className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  {node.locked ? <LockIcon className="size-3 shrink-0" /> : null}
                  {collaboratorCount > 0 ? (
                    <span
                      aria-label={
                        collaboratorCount === 1
                          ? gt`1 collaborator viewing this step`
                          : gt`${{ count: collaboratorCount }} collaborators viewing this step`
                      }
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-info/15 px-1.5 py-0.5 text-2xs font-medium text-info"
                    >
                      <span className="size-1.5 rounded-full bg-info" aria-hidden />
                      {collaboratorCount}
                    </span>
                  ) : null}
                  {onReferenceNode && !locked ? (
                    <button
                      type="button"
                      aria-pressed={referenced}
                      aria-label={
                        referenced
                          ? gt`Remove ${{ step: title }} from AI prompt`
                          : gt`Reference ${{ step: title }} in AI prompt`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onReferenceNode(node.id);
                      }}
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors",
                        referenced
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {referenced ? (
                        <CheckIcon aria-hidden className="size-3" />
                      ) : (
                        <AtSignIcon aria-hidden className="size-3" />
                      )}
                    </button>
                  ) : null}
                </div>
                <div className="flex-1 overflow-hidden text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                  {summary}
                </div>
                {state ? (
                  <div
                    className={cn(
                      "flex items-center gap-1 text-2xs",
                      state == "done"
                        ? "text-success"
                        : state == "failed"
                          ? "text-destructive"
                          : "text-primary",
                    )}
                  >
                    <CircleDotIcon className="size-3" />
                    {workflowStatus(state, m)}
                  </div>
                ) : null}
                {ports.in.length ? (
                  <span className="absolute top-1/2 -left-1.5 size-3 -translate-y-1/2 rounded-full border-2 border-muted-foreground bg-card" />
                ) : null}
                {ports.out.length && !locked
                  ? (node.kind == "condition" ? (["yes", "no"] as const) : [undefined]).map(
                      (branch) => (
                        <button
                          key={branch ?? "out"}
                          type="button"
                          data-port-from={node.id}
                          data-port-branch={branch ?? ""}
                          aria-label={
                            branch == "yes"
                              ? gt`Connect yes branch`
                              : branch == "no"
                                ? gt`Connect no branch`
                                : gt`Connect step`
                          }
                          className={cn(
                            "absolute -right-2.5 size-5 -translate-y-1/2 cursor-crosshair rounded-full border-2 border-background text-white shadow-sm",
                            branch == "yes"
                              ? "top-[32%] bg-success"
                              : branch == "no"
                                ? "top-[68%] bg-warning"
                                : "top-1/2 bg-primary text-primary-foreground",
                          )}
                          onClick={(e) => {
                            if (e.detail === 0) {
                              setSelectedEdge(null);
                              setSelected(node.id);
                              setWire({ from: node.id, ...(branch ? { branch } : {}) });
                            }
                          }}
                        >
                          <PlusIcon aria-hidden className="mx-auto size-3" />
                        </button>
                      ),
                    )
                  : null}
                {!node.locked && !locked ? (
                  <span
                    data-resize
                    className="absolute right-1 bottom-1 size-3 cursor-nwse-resize rounded-br-lg border-r-2 border-b-2 border-muted-foreground/30"
                  />
                ) : null}
              </div>
            );
          })}
          {marquee ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute rounded-md border border-primary bg-primary/10"
              style={{
                left: marquee.x,
                top: marquee.y,
                width: marquee.width,
                height: marquee.height,
              }}
            />
          ) : null}
        </div>
      </div>
      {!shown.nodes.length ? (
        <div className="pointer-events-none absolute inset-0 grid place-content-center px-6 text-center text-sm text-muted-foreground">{gt`Add a step to start your workflow.`}</div>
      ) : null}
      <WorkflowMinimap
        boxes={[
          ...visibleNodes.map((n) => ({
            id: n.id,
            x: n.at.x,
            y: n.at.y,
            width: width(n),
            height: height(n),
            selected: activeSelection.has(n.id),
          })),
          ...groups
            .filter((group) => group.folded)
            .map((group) => ({
              id: group.id,
              ...group.box,
              selected: group.members.some((member) => activeSelection.has(member.id)),
            })),
        ]}
        strokes={shown.strokes}
        viewport={{
          x: -view.x / view.zoom,
          y: -view.y / view.zoom,
          width: canvasSize.width / view.zoom,
          height: canvasSize.height / view.zoom,
        }}
        onPanToWorld={(world) => {
          setView((prev) => ({
            ...prev,
            x: canvasSize.width / 2 - world.x * prev.zoom,
            y: canvasSize.height / 2 - world.y * prev.zoom,
          }));
        }}
      />
      {nodeSearchOpen ? (
        <div
          className="absolute top-3 right-3 z-20 w-72 rounded-lg border bg-popover p-2 text-popover-foreground shadow-md"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <div className="flex items-center gap-1.5">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <Input
              size="sm"
              autoFocus
              value={nodeSearchQuery}
              aria-label={gt`Find workflow node`}
              placeholder={gt`Jump to node…`}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setNodeSearchOpen(false);
                  setNodeSearchQuery("");
                }
              }}
              onChange={(event) => setNodeSearchQuery(event.target.value)}
            />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Close node search`}
              onClick={() => {
                setNodeSearchOpen(false);
                setNodeSearchQuery("");
              }}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </div>
          <ul className="mt-1.5 max-h-56 space-y-0.5 overflow-y-auto">
            {graph.nodes
              .filter((node) => {
                const q = nodeSearchQuery.trim().toLowerCase();
                if (!q) return true;
                const haystack = [workflowStepName(node, m), nodeSummary(node), node.id]
                  .filter(Boolean)
                  .join(" ")
                  .toLowerCase();
                return haystack.includes(q);
              })
              .map((node) => {
                const Icon = nodeIcon(node);
                const subtitle = nodeSummary(node);
                return (
                  <li key={node.id}>
                    <button
                      type="button"
                      onClick={() => {
                        const centerX = node.at.x + width(node) / 2;
                        const centerY = node.at.y + height(node) / 2;
                        setView((prev) => ({
                          ...prev,
                          x: canvasSize.width / 2 - centerX * prev.zoom,
                          y: canvasSize.height / 2 - centerY * prev.zoom,
                        }));
                        setSelected(node.id);
                        setSelectedIds?.([node.id]);
                        setNodeSearchOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent"
                    >
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">
                          {workflowStepName(node, m)}
                        </span>
                        {subtitle ? (
                          <span className="block truncate text-2xs text-muted-foreground">
                            {subtitle}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
          </ul>
        </div>
      ) : null}
      <div className="absolute bottom-3 left-3 flex max-w-[calc(100%-13rem)] flex-wrap items-center gap-0.5 rounded-lg border bg-background p-1 shadow-sm">
        <Button
          size="icon-sm"
          variant={nodeSearchOpen ? "secondary" : "ghost"}
          aria-pressed={nodeSearchOpen}
          aria-label={gt`Search nodes`}
          onClick={() => setNodeSearchOpen((open) => !open)}
        >
          <SearchIcon />
        </Button>
        <Button
          size="icon-sm"
          variant={inkTool == "select" ? "secondary" : "ghost"}
          disabled={locked}
          aria-pressed={inkTool == "select"}
          aria-label={gt`Box select`}
          onClick={() => {
            setInkTool(inkTool == "select" ? "off" : "select");
            setWire(null);
            setSelectedEdge(null);
          }}
        >
          <MousePointerIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(0.8)}
        >
          <MinusIcon />
        </Button>
        <span className="min-w-11 text-center text-xs tabular-nums">
          {Math.round(view.zoom * 100)}%
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(1.25)}
        >
          <PlusIcon />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={gt`Fit to view`} onClick={() => fit()}>
          <MaximizeIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={locked || graph.nodes.length < 2}
          aria-label={gt`Auto-tidy layout`}
          onClick={autoTidy}
        >
          <LayoutGridIcon />
        </Button>
        <Button
          size="icon-sm"
          variant={inkTool == "pen" ? "secondary" : "ghost"}
          disabled={locked}
          aria-pressed={inkTool == "pen"}
          aria-label={gt`Draw`}
          onClick={() => {
            setInkTool(inkTool == "pen" ? "off" : "pen");
            setWire(null);
            setSelectedEdge(null);
          }}
        >
          <PencilIcon />
        </Button>
        <Button
          size="icon-sm"
          variant={inkTool == "marker" ? "secondary" : "ghost"}
          disabled={locked}
          aria-pressed={inkTool == "marker"}
          aria-label={gt`Highlighter`}
          onClick={() => {
            setInkTool(inkTool == "marker" ? "off" : "marker");
            setWire(null);
            setSelectedEdge(null);
          }}
        >
          <HighlighterIcon />
        </Button>
        <Button
          size="icon-sm"
          variant={inkTool == "eraser" ? "secondary" : "ghost"}
          disabled={locked || !shown.strokes.length}
          aria-pressed={inkTool == "eraser"}
          aria-label={gt`Erase ink`}
          onClick={() => {
            setInkTool(inkTool == "eraser" ? "off" : "eraser");
            setWire(null);
            setSelectedEdge(null);
          }}
        >
          <EraserIcon />
        </Button>
        {(inkTool == "pen" || inkTool == "marker") && !locked ? (
          <div className="ml-1 flex items-center gap-1 border-l pl-1.5">
            {INK_COLORS.map((swatch) => (
              <button
                key={swatch.hex}
                type="button"
                aria-label={m(swatch.name)}
                aria-pressed={inkColor == swatch.hex}
                onClick={() => setInkColor(swatch.hex)}
                className={cn(
                  "flex size-5 items-center justify-center rounded-full border transition-transform",
                  inkColor == swatch.hex ? "scale-110 border-foreground" : "border-transparent",
                )}
              >
                <span className="size-3 rounded-full" style={{ backgroundColor: swatch.hex }} />
              </button>
            ))}
            <div className="ml-1 flex items-center gap-0.5 border-l pl-1">
              {INK_WIDTHS.map((preset) => (
                <Button
                  key={preset.width}
                  size="icon-xs"
                  variant={inkWidth == preset.width ? "secondary" : "ghost"}
                  aria-label={m(preset.label)}
                  aria-pressed={inkWidth == preset.width}
                  onClick={() => setInkWidth(preset.width)}
                >
                  <span
                    className="rounded-full bg-current"
                    style={{ width: preset.width + 2, height: preset.width + 2 }}
                  />
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {(inkTool == "pen" || inkTool == "marker" || inkTool == "eraser") &&
        shown.strokes.length > 0 &&
        !locked ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Clear all ink`}
            onClick={() => {
              setInkTool("off");
              change({ ...graph, strokes: [] });
            }}
          >
            <Trash2Icon />
          </Button>
        ) : null}
        {activeSelection.size > 0 && !locked ? (
          <div className="ml-1 flex items-center gap-0.5 border-l pl-1">
            {onCopySelection ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Copy selected steps`}
                onClick={onCopySelection}
              >
                <CopyIcon />
              </Button>
            ) : null}
            {onPasteSelection ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Paste steps`}
                onClick={onPasteSelection}
              >
                <ClipboardPasteIcon />
              </Button>
            ) : null}
            {activeSelection.size >= 2 && onGroupSelection ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Group selected steps`}
                onClick={() => onGroupSelection([...activeSelection])}
              >
                <GroupIcon />
              </Button>
            ) : null}
            {onDeleteNodes ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Delete selected steps`}
                onClick={() => onDeleteNodes([...activeSelection])}
              >
                <Trash2Icon />
              </Button>
            ) : null}
          </div>
        ) : null}
        {activeEdge && !locked ? (
          <Button size="xs" variant="destructive" onClick={() => deleteEdge(activeEdge.id)}>
            <UnplugIcon />
            {gt`Remove connection`}
          </Button>
        ) : null}
        {wire ? (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => setWire(null)}
          >{gt`Select a destination or cancel`}</Button>
        ) : null}
      </div>
    </div>
  );
}
