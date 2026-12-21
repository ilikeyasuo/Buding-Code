import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  ArrowLeftRightIcon,
  BotIcon,
  BrainIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Clock3Icon,
  CodeIcon,
  CpuIcon,
  FileIcon,
  Globe2Icon,
  MessageCircleIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PuzzleIcon,
  RotateCcwIcon,
  SearchIcon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../../lib/utils";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { OpenBotChatCard } from "./OpenBotChatCard";

export type TraceSpanKind = "model" | "tool" | "waiting" | "handoff" | (string & {});

export type TraceSpanIcon =
  | "agent"
  | "thinking"
  | "text"
  | "search"
  | "read"
  | "edit"
  | "command"
  | "web"
  | "tool";

export interface TraceSpan {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly kind: TraceSpanKind;
  readonly start: number;
  readonly end: number | null;
  readonly icon?: TraceSpanIcon | undefined;
  readonly detail?: string | undefined;
  readonly failed?: boolean | undefined;
  readonly error?: string | undefined;
  readonly tokens?: number | undefined;
  readonly cachedInput?: number | undefined;
  readonly costUsd?: number | undefined;
}

export interface OpenBotTraceWaterfallCardData {
  readonly kind: "trace-waterfall";
  readonly title?: string | undefined;
  readonly spans: ReadonlyArray<TraceSpan>;
  readonly now?: number | undefined;
}

export interface TraceWaterfallProps {
  readonly data: OpenBotTraceWaterfallCardData;
  readonly onSelectSpan?: ((spanId: string) => void) | undefined;
}

const SPEED_LEVELS = [1, 2, 5, 10] as const;

const KIND_BAR_COLOR: Readonly<Record<string, string>> = {
  model: "#3987e5",
  tool: "#199e70",
  waiting: "#8b92a1",
  handoff: "#9085e9",
};

function formatDurationMs(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1_000) return `${Math.round(safe)}ms`;
  const seconds = safe / 1_000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${mins}m ${rem}s`;
}

function formatUsd(cost: number): string {
  return `$${cost.toFixed(cost > 0 && cost < 0.01 ? 3 : 2)}`;
}

function renderSpanGlyph(span: TraceSpan) {
  switch (span.icon) {
    case "agent":
      return <BotIcon className="size-3.5 shrink-0" aria-hidden />;
    case "thinking":
      return <BrainIcon className="size-3.5 shrink-0" aria-hidden />;
    case "text":
      return <MessageCircleIcon className="size-3.5 shrink-0" aria-hidden />;
    case "search":
      return <SearchIcon className="size-3.5 shrink-0" aria-hidden />;
    case "read":
      return <FileIcon className="size-3.5 shrink-0" aria-hidden />;
    case "edit":
      return <PencilIcon className="size-3.5 shrink-0" aria-hidden />;
    case "command":
      return <CodeIcon className="size-3.5 shrink-0" aria-hidden />;
    case "web":
      return <Globe2Icon className="size-3.5 shrink-0" aria-hidden />;
    case "tool":
      return <PuzzleIcon className="size-3.5 shrink-0" aria-hidden />;
    default:
      if (span.kind === "model") return <CpuIcon className="size-3.5 shrink-0" aria-hidden />;
      if (span.kind === "tool") return <PuzzleIcon className="size-3.5 shrink-0" aria-hidden />;
      if (span.kind === "waiting") return <Clock3Icon className="size-3.5 shrink-0" aria-hidden />;
      if (span.kind === "handoff") {
        return <ArrowLeftRightIcon className="size-3.5 shrink-0" aria-hidden />;
      }
      return null;
  }
}

interface FlatTraceRow {
  readonly span: TraceSpan;
  readonly depth: number;
  readonly hasChildren: boolean;
}

function buildFlatRows(
  spans: readonly TraceSpan[],
  collapsed: Readonly<Record<string, boolean>>,
  query: string,
): FlatTraceRow[] {
  const ids = new Set(spans.map((span) => span.id));
  const children = new Map<string | null, TraceSpan[]>();
  const parentOf = new Map<string, string>();
  for (const span of spans) {
    const parentId = span.parentId !== null && ids.has(span.parentId) ? span.parentId : null;
    if (parentId !== null) parentOf.set(span.id, parentId);
    const list = children.get(parentId) ?? [];
    list.push(span);
    children.set(parentId, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.start - b.start);

  const normalizedQuery = query.trim().toLowerCase();
  let kept: Set<string> | null = null;
  if (normalizedQuery) {
    kept = new Set<string>();
    for (const span of spans) {
      const text = `${span.name} ${span.detail ?? ""} ${span.error ?? ""}`.toLowerCase();
      if (!text.includes(normalizedQuery)) continue;
      for (
        let cursor: string | undefined = span.id;
        cursor && !kept.has(cursor);
        cursor = parentOf.get(cursor)
      ) {
        kept.add(cursor);
      }
    }
  }

  const rows: FlatTraceRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const span of children.get(parentId) ?? []) {
      if (kept && !kept.has(span.id)) continue;
      const hasChildren = (children.get(span.id)?.length ?? 0) > 0;
      rows.push({ span, depth, hasChildren });
      if (hasChildren && (kept !== null || !collapsed[span.id])) {
        visit(span.id, depth + 1);
      }
    }
  };
  visit(null, 0);
  return rows;
}

export function TraceWaterfall({ data, onSelectSpan }: TraceWaterfallProps) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const [openErrors, setOpenErrors] = useState<Readonly<Record<string, boolean>>>({});
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);
  const [replayOffset, setReplayOffset] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEED_LEVELS)[number]>(1);

  const now = data.now ?? Math.max(0, ...data.spans.map((span) => span.end ?? span.start));
  const origin = data.spans.length > 0 ? Math.min(...data.spans.map((span) => span.start)) : now;
  const maxEnd =
    data.spans.length > 0 ? Math.max(...data.spans.map((span) => span.end ?? now)) : now;
  const totalDuration = Math.max(0, maxEnd - origin);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drive the requestAnimationFrame replay loop while trace playback is active.
  useEffect(() => {
    if (!playing || totalDuration <= 0) return;
    let frameId = 0;
    let lastTs = performance.now();
    const tick = (ts: number) => {
      const delta = (ts - lastTs) * speed;
      lastTs = ts;
      setReplayOffset((prev) => {
        const next = (prev ?? 0) + delta;
        if (next >= totalDuration) {
          setPlaying(false);
          return null;
        }
        return next;
      });
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [playing, speed, totalDuration]);

  const effectiveNow = replayOffset !== null ? origin + replayOffset : now;
  const visibleSpans: TraceSpan[] =
    replayOffset === null
      ? [...data.spans]
      : data.spans
          .filter((span) => span.start <= effectiveNow)
          .map((span) =>
            span.end !== null && span.end <= effectiveNow ? span : { ...span, end: null },
          );

  const rows = buildFlatRows(visibleSpans, collapsed, query);

  let totalCost: number | null = null;
  let totalTokens: number | null = null;
  let errorCount = 0;
  let modelCount = 0;
  let toolCount = 0;
  for (const span of visibleSpans) {
    if (span.costUsd !== undefined) totalCost = (totalCost ?? 0) + span.costUsd;
    if (span.tokens !== undefined) totalTokens = (totalTokens ?? 0) + span.tokens;
    if (span.failed) errorCount += 1;
    if (span.kind === "model") modelCount += 1;
    else if (span.kind === "tool" || span.kind === "handoff") toolCount += 1;
  }

  const pct = (time: number) =>
    totalDuration <= 0 ? 0 : Math.min(100, Math.max(0, ((time - origin) / totalDuration) * 100));

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((share) => share * totalDuration);

  return (
    <OpenBotChatCard
      icon={<WorkflowIcon className="size-4" />}
      eyebrow={<T>Execution trace</T>}
      title={data.title ?? ""}
      subtitle={`${formatDurationMs(totalDuration)} · ${modelCount} ${gt`model`} · ${toolCount} ${gt`tool`}${totalTokens !== null ? ` · ${totalTokens.toLocaleString()} ${gt`tok`}` : ""}${totalCost !== null ? ` · ${formatUsd(totalCost)}` : ""}`}
      headerActions={
        <div className="flex items-center gap-1">
          {errorCount > 0 ? (
            <Badge size="sm" variant="error">
              {errorCount} <T>errors</T>
            </Badge>
          ) : null}
          {totalDuration > 0 ? (
            <>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={playing ? gt`Pause replay` : gt`Replay trace`}
                onClick={() => {
                  if (playing) {
                    setPlaying(false);
                  } else {
                    if (replayOffset === null || replayOffset >= totalDuration) setReplayOffset(0);
                    setPlaying(true);
                  }
                }}
              >
                {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
              </Button>
              {replayOffset !== null ? (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Reset replay`}
                  onClick={() => {
                    setPlaying(false);
                    setReplayOffset(null);
                  }}
                >
                  <RotateCcwIcon aria-hidden />
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  const idx = SPEED_LEVELS.indexOf(speed);
                  setSpeed(SPEED_LEVELS[(idx + 1) % SPEED_LEVELS.length] ?? 1);
                }}
              >
                {speed}×
              </Button>
            </>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-2xs text-muted-foreground">
          {(["model", "tool", "waiting", "handoff"] as const).map((kind) => (
            <span key={kind} className="inline-flex items-center gap-1 capitalize">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: KIND_BAR_COLOR[kind] }}
              />
              {kind}
            </span>
          ))}
        </div>
        <div className="w-44">
          <Input
            size="sm"
            placeholder={gt`Filter spans…`}
            aria-label={gt`Filter trace spans`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border/70 bg-background/70">
        <div className="grid grid-cols-[minmax(140px,42%)_1fr] border-b border-border/60 bg-muted/30 px-2.5 py-1 text-3xs font-medium text-muted-foreground">
          <span>
            <T>Step</T>
          </span>
          <div className="flex items-center justify-between tabular-nums">
            {ticks.map((tick) => (
              <span key={tick}>{formatDurationMs(tick)}</span>
            ))}
          </div>
        </div>

        <div className="max-h-72 divide-y divide-border/40 overflow-y-auto">
          {rows.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-muted-foreground">
              <T>No matching spans</T>
            </div>
          ) : (
            rows.map(({ span, depth, hasChildren }) => {
              const spanEnd = span.end ?? effectiveNow;
              const leftPct = pct(span.start);
              const rightPct = pct(spanEnd);
              const widthPct = Math.max(1.2, rightPct - leftPct);
              const duration = Math.max(0, spanEnd - span.start);
              const knownKindColor = KIND_BAR_COLOR[span.kind];
              const barColor = span.failed
                ? "var(--destructive, #ef4444)"
                : (knownKindColor ?? "var(--muted-foreground)");
              const glyph = renderSpanGlyph(span);
              const isCollapsed = collapsed[span.id] === true;
              const isErrorOpen = openErrors[span.id] === true;
              const isSelected = selectedSpanId === span.id;

              return (
                <div key={span.id} className="flex flex-col">
                  <div className="grid grid-cols-[minmax(140px,42%)_1fr] items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-muted/30">
                    <div
                      className="flex min-w-0 items-center gap-1"
                      style={{ paddingLeft: `${depth * 12}px` }}
                    >
                      {hasChildren ? (
                        <button
                          type="button"
                          aria-label={isCollapsed ? gt`Expand span` : gt`Collapse span`}
                          className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                          onClick={() =>
                            setCollapsed((prev) => ({ ...prev, [span.id]: !prev[span.id] }))
                          }
                        >
                          {isCollapsed ? (
                            <ChevronRightIcon className="size-3" aria-hidden />
                          ) : (
                            <ChevronDownIcon className="size-3" aria-hidden />
                          )}
                        </button>
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}
                      {glyph ? <span className="text-muted-foreground">{glyph}</span> : null}
                      <button
                        type="button"
                        className={cn(
                          "min-w-0 flex-1 truncate text-left font-medium text-foreground",
                          (onSelectSpan || span.detail || span.error) && "hover:underline",
                        )}
                        onClick={() => {
                          if (span.failed && span.error) {
                            setOpenErrors((prev) => ({ ...prev, [span.id]: !prev[span.id] }));
                          }
                          setSelectedSpanId((prev) => (prev === span.id ? null : span.id));
                          onSelectSpan?.(span.id);
                        }}
                      >
                        {span.name}
                      </button>
                      {!knownKindColor ? (
                        <Badge size="sm" variant="outline">
                          {span.kind}
                        </Badge>
                      ) : null}
                      {span.failed ? (
                        <AlertCircleIcon
                          className="size-3.5 shrink-0 text-destructive"
                          aria-hidden
                        />
                      ) : null}
                    </div>

                    <div className="relative flex h-5 items-center">
                      <div
                        className="absolute h-3 rounded-xs"
                        style={{
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                          backgroundColor: barColor,
                          opacity: span.end === null ? 0.65 : 0.88,
                        }}
                      />
                      <span className="relative z-10 ml-auto rounded bg-background/80 px-1 font-mono text-3xs tabular-nums text-muted-foreground">
                        {formatDurationMs(duration)}
                      </span>
                    </div>
                  </div>

                  {isSelected && span.detail ? (
                    <div className="mx-2.5 mb-1.5 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 font-mono text-2xs text-muted-foreground">
                      {span.detail}
                    </div>
                  ) : null}

                  {isErrorOpen && span.error ? (
                    <div
                      role="alert"
                      className="mx-2.5 mb-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-mono text-2xs text-destructive"
                    >
                      {span.error}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </div>
    </OpenBotChatCard>
  );
}
