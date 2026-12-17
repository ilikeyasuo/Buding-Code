import {
  isWorkflowStepKind,
  workflowLoopEdges,
  workflowStepName,
  workflowStatus,
  WORKFLOW_PORTS,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowPoint,
  type WorkflowBranch,
  type WorkflowStroke,
} from "@t3tools/shared/openbotWorkflows";
import type { OpenBotWorkflowRuns } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  BotIcon,
  BracesIcon,
  CircleCheckIcon,
  CircleDotIcon,
  FileImageIcon,
  GitBranchIcon,
  HandIcon,
  LockIcon,
  MailIcon,
  MaximizeIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  BrainCircuitIcon,
  StickyNoteIcon,
  TypeIcon,
  WaypointsIcon,
  ZapIcon,
} from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { cn, randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";

const CARD_WIDTH = 202;
const CARD_HEIGHT = 98;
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
type Offset = { x: number; y: number; zoom: number };
type Gesture = { start: WorkflowPoint; offset: Offset } & (
  | { mode: "pan" }
  | { mode: "node" | "resize"; node: WorkflowNode }
  | { mode: "draw"; stroke: WorkflowStroke }
);
export type Wire = { from: string; branch?: WorkflowBranch };
type Props = {
  graph: WorkflowGraph;
  selected: string | null;
  setSelected: (id: string | null) => void;
  wire: Wire | null;
  setWire: (wire: Wire | null) => void;
  link: (to: string) => void;
  change: (graph: WorkflowGraph) => void;
  locked: boolean;
  steps: OpenBotWorkflowRuns["soloSteps"];
  names: Map<string, string>;
  emailAccounts?: ReadonlyMap<string, string>;
};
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

function pathBetween(a: WorkflowNode, b: WorkflowNode, branch?: WorkflowBranch) {
  const x = a.at.x + width(a);
  const y = a.at.y + height(a) * (branch == "yes" ? 0.32 : branch == "no" ? 0.68 : 0.5);
  const end = b.at.y + height(b) / 2;
  const delta = Math.max(48, Math.abs(b.at.x - x) * 0.5);
  if (b.at.x < x + 12) {
    const bottom = Math.max(a.at.y + height(a), b.at.y + height(b)) + 40;
    return `M${x},${y} C${x + 48},${y} ${x + 48},${bottom} ${x},${bottom} L${b.at.x},${bottom} C${b.at.x - 48},${bottom} ${b.at.x - 48},${end} ${b.at.x - 5},${end}`;
  }
  return `M${x},${y} C${x + delta},${y} ${b.at.x - delta},${end} ${b.at.x - 5},${end}`;
}

export function WorkflowCanvas({
  graph,
  selected,
  setSelected,
  wire,
  setWire,
  link,
  change,
  locked,
  steps,
  names,
  emailAccounts,
}: Props) {
  const gt = useGT();
  const m = useMessages();
  const arrow = useId().replaceAll(":", "");
  const canvas = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Offset>({ x: 26, y: 32, zoom: 1 });
  const [pen, setPen] = useState(false);
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<WorkflowGraph | null>(null);
  const shown = preview ?? graph;
  const nodes = new Map(shown.nodes.map((n) => [n.id, n]));
  const loops = workflowLoopEdges(graph.nodes, graph.edges);
  const statuses = new Map(steps.map((step) => [step.nodeId, step.status]));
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
  function fit() {
    const el = canvas.current;
    if (el) setView(fitGraph(graph, el.clientWidth, el.clientHeight));
  }
  const framedNodes = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fit the graph to the canvas DOM bounds.
  useLayoutEffect(() => {
    if (framedNodes.current == graph.nodes.length) return;
    const el = canvas.current;
    if (!el) return;
    framedNodes.current = graph.nodes.length;
    setView(fitGraph(graph, el.clientWidth, el.clientHeight));
  }, [graph]);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button != 0) return;
    const target = e.target;
    if (!(target instanceof Element) || target.closest("button,[data-edge]")) return;
    const start = point(e, view, e.currentTarget);
    const node = nodes.get(target.closest<HTMLElement>("[data-node]")?.dataset.node ?? "");
    if (wire) {
      if (node) link(node.id);
      else setWire(null);
      return;
    }
    setSelected(node?.id ?? null);
    if (node && (node.locked || locked)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (node)
      gesture.current = {
        start,
        offset: view,
        mode: target.closest("[data-resize]") ? "resize" : "node",
        node,
      };
    else if (pen && !locked)
      gesture.current = {
        start,
        offset: view,
        mode: "draw",
        stroke: { id: randomUUID(), brush: "pen", color: "#64748b", width: 3, points: [start] },
      };
    else gesture.current = { start, offset: view, mode: "pan" };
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
        x: down.offset.x + dx * view.zoom,
        y: down.offset.y + dy * view.zoom,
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
    const node = down.node;
    const moved =
      down.mode == "resize"
        ? {
            ...node,
            size: {
              ...node.size,
              width: Math.max(146, width(node) + dx),
              height: Math.max(78, height(node) + dy),
            },
          }
        : { ...node, at: { x: node.at.x + dx, y: node.at.y + dy } };
    setPreview({ ...graph, nodes: graph.nodes.map((n) => (n.id == node.id ? moved : n)) });
  }
  function end(e: PointerEvent<HTMLDivElement>, cancel: boolean) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    gesture.current = null;
    if (preview && !cancel && !locked) change(preview);
    setPreview(null);
  }

  return (
    <div className="relative h-full min-h-64 overflow-hidden rounded-xl border bg-muted/15">
      <div
        ref={canvas}
        role="group"
        aria-label={gt`Workflow canvas`}
        className={cn(
          "absolute inset-0 touch-none overflow-hidden select-none",
          pen || wire ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing",
        )}
        style={{
          backgroundImage: "radial-gradient(var(--border) 1px,transparent 1px)",
          backgroundPosition: `${view.x}px ${view.y}px`,
          backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`,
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
          <svg aria-hidden className="absolute size-px overflow-visible">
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
            {shown.strokes.map((stroke) => (
              <polyline
                key={stroke.id}
                fill="none"
                stroke={/^#[a-f0-9]{6}$/iu.test(stroke.color) ? stroke.color : "currentColor"}
                strokeWidth={stroke.width}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={stroke.points.map((p) => p.x + "," + p.y).join(" ")}
              />
            ))}
            {shown.edges.map((edge) => {
              const a = nodes.get(edge.from);
              const b = nodes.get(edge.to);
              if (!a || !b) return null;
              const active = selected == edge.from || selected == edge.to;
              return (
                <path
                  key={edge.id}
                  d={pathBetween(a, b, edge.branch)}
                  fill="none"
                  strokeWidth={active ? 2.4 : 1.6}
                  className={cn(
                    active ? "stroke-primary" : "stroke-muted-foreground/65",
                    edge.branch == "yes" && "stroke-success",
                    edge.branch == "no" && "stroke-warning",
                  )}
                  strokeDasharray={loops.has(edge.id) ? "6 4" : undefined}
                  markerEnd={`url(#${arrow})`}
                />
              );
            })}
          </svg>
          {shown.nodes.map((node) => {
            const isEmailTrigger = node.kind == "trigger" && node.fields.trigger == "email";
            const Icon = isEmailTrigger ? MailIcon : icons[node.kind];
            const state = statuses.get(node.id);
            const desc = node.kind == "agent" ? names.get(String(node.fields.agentId)) : null;
            const summary = isEmailTrigger
              ? [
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
                  .join(" · ")
              : [
                  desc,
                  node.fields[
                    {
                      agent: "task",
                      output: "message",
                      approval: "question",
                      trigger: "trigger",
                      prompt: "text",
                      condition: "rule",
                      llm: "prompt",
                      image: "prompt",
                      text: "text",
                      note: "text",
                      shape: "text",
                      asset: "file",
                    }[node.kind]
                  ],
                ]
                  .filter(Boolean)
                  .join(" · ");
            const title = workflowStepName(node, m);
            const ports = WORKFLOW_PORTS[node.kind];
            return (
              <div
                key={node.id}
                data-node={node.id}
                role="button"
                tabIndex={0}
                aria-label={title}
                aria-pressed={selected == node.id}
                onKeyDown={(e) => {
                  if (e.target == e.currentTarget && (e.key == "Enter" || e.key == " ")) {
                    e.preventDefault();
                    if (wire) link(node.id);
                    else setSelected(node.id);
                  }
                }}
                onClick={(e) => {
                  if (e.detail == 0 && e.target == e.currentTarget) setSelected(node.id);
                }}
                className={cn(
                  "absolute flex flex-col gap-1 rounded-xl border bg-card px-3 py-2.5 text-left shadow-xs outline-none ring-inset focus-visible:ring-2 focus-visible:ring-ring",
                  !node.locked && "cursor-move",
                  selected == node.id && "border-primary ring-2 ring-primary/20",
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
                  <span className="truncate">{title}</span>
                  {node.locked ? <LockIcon className="size-3" /> : null}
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
                          onClick={() => {
                            setSelected(node.id);
                            setWire({ from: node.id, ...(branch ? { branch } : {}) });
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
        </div>
      </div>
      {!shown.nodes.length ? (
        <div className="pointer-events-none absolute inset-0 grid place-content-center px-6 text-center text-sm text-muted-foreground">{gt`Add a step to start your workflow.`}</div>
      ) : null}
      <div className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-0.5 rounded-lg border bg-background p-1 shadow-sm">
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
        <Button size="icon-sm" variant="ghost" aria-label={gt`Fit to view`} onClick={fit}>
          <MaximizeIcon />
        </Button>
        <Button
          size="icon-sm"
          variant={pen ? "secondary" : "ghost"}
          disabled={locked}
          aria-pressed={pen}
          aria-label={gt`Draw`}
          onClick={() => {
            setPen(!pen);
            setWire(null);
          }}
        >
          <PencilIcon />
        </Button>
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
