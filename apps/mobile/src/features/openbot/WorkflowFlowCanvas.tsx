import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  placeKeys,
  workflowFlowTree,
  workflowNodeLabels,
  workflowStatus,
  workflowStepName,
  type GraphPlace,
  type WorkflowBranch,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
} from "@t3tools/shared/openbotWorkflows";
import { latestWorkflowSteps, type WorkflowStep } from "@t3tools/shared/openbotWorkflowDraft";
import { msg, useMessages } from "gt-react-native";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

type FlowTree = ReturnType<typeof workflowFlowTree>;
type FlowItem = FlowTree["items"][number];
type FlowPath = Extract<FlowItem, { type: "split" }>["paths"][number];
type RunTone = "idle" | "run" | "done";

const ZOOM_LEVELS = [0.82, 1, 1.2] as const;
const BASE_CARD_WIDTH = 228;

export interface WorkflowFlowCanvasProps {
  readonly graph: WorkflowGraph;
  readonly bots: readonly OpenBotBot[];
  readonly latest?: readonly WorkflowStep[] | undefined;
  readonly collaboratorSpots?: ReadonlyMap<string, number> | undefined;
  readonly editable?: boolean;
  readonly busy?: boolean;
  readonly actions?: (node: WorkflowNode) => ReactNode;
  readonly onAdd?: (place: GraphPlace) => void;
  readonly onOpenStep?: (node: WorkflowNode) => void;
  readonly onSelectNode?: (
    nodeId: string | null,
    at?: { readonly x: number; readonly y: number },
  ) => void;
  readonly onRunFrom?: (nodeId: string) => void;
  readonly onRunStep?: (nodeId: string) => void;
}

function kindBadge(kind: WorkflowNodeKind): {
  readonly glyph: string;
  readonly badgeClass: string;
} {
  switch (kind) {
    case "trigger":
      return { glyph: "⚡", badgeClass: "bg-warning/20 border-warning/40" };
    case "agent":
      return { glyph: "🤖", badgeClass: "bg-accent/20 border-accent/40" };
    case "condition":
      return { glyph: "◇", badgeClass: "bg-warning/20 border-warning/40" };
    case "approval":
      return { glyph: "✓", badgeClass: "bg-success/20 border-success/40" };
    case "prompt":
      return { glyph: "✎", badgeClass: "bg-surface border-border-subtle" };
    case "asset":
      return { glyph: "▣", badgeClass: "bg-surface border-border-subtle" };
    case "output":
      return { glyph: "↗", badgeClass: "bg-accent/15 border-accent/35" };
    default:
      return { glyph: "●", badgeClass: "bg-surface border-border-subtle" };
  }
}

function summarizeNode(
  node: WorkflowNode,
  botsById: ReadonlyMap<string, OpenBotBot>,
  m: ReturnType<typeof useMessages>,
): string {
  const fields = node.fields;
  if (node.kind === "trigger") {
    const type = typeof fields.triggerType === "string" ? fields.triggerType : "manual";
    const schedule = typeof fields.schedule === "string" ? fields.schedule : "";
    const repo = typeof fields.repo === "string" ? fields.repo : "";
    return [type, schedule || repo].filter(Boolean).join(" · ");
  }
  if (node.kind === "agent") {
    const bot = typeof fields.agentId === "string" ? botsById.get(fields.agentId)?.name : undefined;
    const prompt = typeof fields.prompt === "string" ? fields.prompt.trim() : "";
    return [bot ?? m(msg("Choose a bot")), prompt].filter(Boolean).join(" · ");
  }
  if (node.kind === "condition") {
    const check = typeof fields.question === "string" ? fields.question.trim() : "";
    const expr = typeof fields.expression === "string" ? fields.expression.trim() : "";
    return check || expr || m(msg("Branches into Yes / No"));
  }
  if (node.kind === "approval") {
    const question = typeof fields.question === "string" ? fields.question.trim() : "";
    return question || m(msg("Waits for approval"));
  }
  for (const key of ["prompt", "text", "url", "command", "message", "target", "model"]) {
    const val = fields[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return m(workflowNodeLabels[node.kind]);
}

function FlowConnector({ grow = false, tone = "idle" }: { grow?: boolean; tone?: RunTone }) {
  const colorClass =
    tone === "done" ? "bg-success" : tone === "run" ? "bg-accent" : "bg-border-subtle";
  return (
    <View
      className={`h-0.5 self-center rounded-full ${colorClass} ${grow ? "min-w-3 flex-1" : "w-4"}`}
    />
  );
}

function FlowAddButton({ onPress }: { onPress: () => void }) {
  const m = useMessages();
  return (
    <View className="flex-row items-center">
      <FlowConnector />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m(msg("Add step here"))}
        hitSlop={8}
        onPress={onPress}
        className="size-7 items-center justify-center rounded-full border border-border-subtle bg-surface active:opacity-70"
      >
        <Text className="font-t3-semibold text-sm text-foreground">{"+"}</Text>
      </Pressable>
      <FlowConnector />
    </View>
  );
}

function LaneCap({ index, count, join }: { index: number; count: number; join: boolean }) {
  const edge = join ? "border-r-2" : "border-l-2";
  return (
    <View className="w-4 self-stretch">
      <View className={`flex-1 border-border-subtle ${index > 0 ? edge : ""}`} />
      <View className={`flex-1 border-border-subtle ${index < count - 1 ? edge : ""}`} />
      <View
        className="absolute inset-x-0 h-0.5 bg-border-subtle"
        style={{ top: "50%", marginTop: -1 }}
      />
    </View>
  );
}

function BranchBadge({ branch, index }: { branch: WorkflowBranch | null; index: number }) {
  const m = useMessages();
  const label =
    branch === "yes"
      ? m(msg("Yes"))
      : branch === "no"
        ? m(msg("No"))
        : `${m(msg("Path"))} ${index + 1}`;
  const toneClass =
    branch === "yes"
      ? "border-success/40 bg-success/15 text-success"
      : branch === "no"
        ? "border-danger/40 bg-danger/15 text-danger-foreground"
        : "border-border-subtle bg-surface text-foreground-muted";
  return (
    <View className={`rounded-full border px-2 py-0.5 ${toneClass}`}>
      <Text className="font-t3-semibold text-xs text-foreground">{label}</Text>
    </View>
  );
}

function StatusPill({ step }: { step: WorkflowStep }) {
  const m = useMessages();
  const label = workflowStatus(step.waiting ? "waiting" : step.status, m);
  const dotClass =
    step.status === "running"
      ? "bg-accent"
      : step.status === "done"
        ? "bg-success"
        : step.status === "failed"
          ? "bg-danger"
          : step.status === "approval"
            ? "bg-warning"
            : "bg-foreground-muted";
  return (
    <View className="flex-row items-center gap-1 rounded-full bg-surface px-2 py-0.5">
      <View className={`size-1.5 rounded-full ${dotClass}`} />
      <Text className="text-xs text-foreground-muted" numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function WorkflowFlowCanvas({
  graph,
  bots,
  latest,
  collaboratorSpots,
  editable = false,
  busy = false,
  actions,
  onAdd,
  onOpenStep,
  onSelectNode,
  onRunFrom,
  onRunStep,
}: WorkflowFlowCanvasProps) {
  const m = useMessages();
  const [zoomIndex, setZoomIndex] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const zoom = ZOOM_LEVELS[zoomIndex] ?? 1;
  const cardWidth = Math.round(BASE_CARD_WIDTH * zoom);

  const selectNode = (nextId: string | null, at?: { readonly x: number; readonly y: number }) => {
    setSelectedId(nextId);
    onSelectNode?.(nextId, nextId ? at : undefined);
  };

  const tree = useMemo(() => workflowFlowTree(graph), [graph]);
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes]);
  const edgesById = useMemo(
    () => new Map(graph.edges.map((edge) => [edge.id, edge])),
    [graph.edges],
  );
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const statuses = useMemo(() => latestWorkflowSteps(latest ?? []), [latest]);
  const hasRun = latest !== undefined && latest.length > 0;

  const branchCount = useMemo(
    () => graph.nodes.filter((node) => node.kind === "condition").length,
    [graph.nodes],
  );

  const edgeTone = (edgeId: string): RunTone => {
    if (!hasRun) return "idle";
    const edge = edgesById.get(edgeId);
    if (!edge) return "idle";
    const fromKind = byId.get(edge.from)?.kind;
    const fromDone =
      statuses.get(edge.from)?.status === "done" || fromKind === "prompt" || fromKind === "asset";
    const toStatus = statuses.get(edge.to)?.status;
    if (fromDone && toStatus === "running") return "run";
    if (fromDone && toStatus === "done") return "done";
    return "idle";
  };

  const keyOf = (item: FlowItem) =>
    item.type === "step"
      ? item.id
      : item.type === "jump"
        ? `jump-${item.from}-${item.to}`
        : item.type === "split"
          ? `split-${item.from}`
          : item.place.kind === "edge"
            ? `add-${item.place.edgeId}`
            : `add-${item.place.nodeId}-${item.place.branch ?? ""}`;

  const ownLine = (item: FlowItem | undefined) => item?.type === "add" || item?.type === "split";

  const renderCard = (node: WorkflowNode) => {
    const status = statuses.get(node.id);
    const badge = kindBadge(node.kind);
    const isSelected = selectedId === node.id;
    const peerCount = collaboratorSpots?.get(node.id) ?? 0;
    const ringClass = isSelected
      ? "border-2 border-accent"
      : status?.status === "failed"
        ? "border-2 border-danger"
        : status?.status === "running"
          ? "border-2 border-accent"
          : status?.status === "approval"
            ? "border-2 border-warning"
            : peerCount > 0
              ? "border-2 border-accent/60"
              : "border border-border-subtle";
    const quiet = hasRun && (!status || status.status === "skipped" || status.status === "stopped");
    const summary = summarizeNode(node, botsById, m);
    const stepMenu = actions?.(node);

    return (
      <View
        style={{ width: cardWidth, opacity: quiet ? 0.65 : 1 }}
        className={`rounded-2xl bg-screen p-3 ${ringClass}`}
      >
        <View className="flex-row items-start gap-2.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={workflowStepName(node, m)}
            onPress={() => {
              if (onAdd && onOpenStep) {
                onSelectNode?.(node.id, node.at);
                onOpenStep(node);
              } else {
                const nextId = selectedId === node.id ? null : node.id;
                selectNode(nextId, nextId ? node.at : undefined);
              }
            }}
            className="min-w-0 flex-1 flex-row items-start gap-2.5 active:opacity-75"
          >
            <View
              className={`size-8 items-center justify-center rounded-xl border ${badge.badgeClass}`}
            >
              <Text className="text-sm text-foreground">{badge.glyph}</Text>
            </View>
            <View className="min-w-0 flex-1 gap-1">
              <View className="flex-row items-center justify-between gap-1.5">
                <Text
                  className="min-w-0 flex-1 font-t3-semibold text-xs text-foreground"
                  numberOfLines={1}
                >
                  {workflowStepName(node, m)}
                </Text>
                {peerCount > 0 ? (
                  <View className="flex-row items-center gap-1 rounded-full bg-accent/15 px-1.5 py-0.5">
                    <View className="size-1.5 rounded-full bg-accent" />
                    <Text className="font-t3-medium text-xs text-primary-text">
                      {String(peerCount)}
                    </Text>
                  </View>
                ) : null}
                {status ? <StatusPill step={status} /> : null}
              </View>
              <Text className="text-xs text-foreground-muted" numberOfLines={3}>
                {summary}
              </Text>
              {status?.error ? (
                <Text className="text-xs text-danger-foreground" numberOfLines={2}>
                  {status.error}
                </Text>
              ) : null}
            </View>
          </Pressable>
          {stepMenu}
        </View>
      </View>
    );
  };

  const renderItems = (all: readonly FlowItem[]): ReactNode => {
    const items = onAdd
      ? all
      : all.filter((item) => item.type !== "add" || item.place.kind === "edge");
    return items.map((item, index) => (
      <Fragment key={keyOf(item)}>
        {index > 0 && !ownLine(item) && !ownLine(items[index - 1]) ? <FlowConnector /> : null}
        {renderItem(item)}
      </Fragment>
    ));
  };

  const renderItem = (item: FlowItem): ReactNode => {
    if (item.type === "add") {
      const canInsert = onAdd !== undefined && placeKeys(graph, item.place).length > 0;
      if (canInsert) return <FlowAddButton onPress={() => onAdd(item.place)} />;
      return item.place.kind === "edge" ? (
        <FlowConnector tone={edgeTone(item.place.edgeId)} />
      ) : (
        <FlowConnector />
      );
    }
    if (item.type === "jump") {
      const target = byId.get(item.to);
      const label = target ? workflowStepName(target, m) : item.to;
      return (
        <View
          className="rounded-xl border border-border-subtle bg-surface px-2.5 py-1.5"
          style={{ maxWidth: cardWidth }}
        >
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {`${item.loop ? "↶" : "→"} ${label}`}
          </Text>
        </View>
      );
    }
    if (item.type === "step") {
      const node = byId.get(item.id);
      return node ? renderCard(node) : null;
    }

    const taken = statuses.get(item.from)?.branch ?? null;
    return (
      <View className="flex-row items-center">
        <FlowConnector />
        <View>
          {item.paths.map((path: FlowPath, index: number) => {
            const dimmed = Boolean(taken && path.branch && path.branch !== taken);
            const isEmptyPath = path.items.every((child) => child.type === "add");
            return (
              <View key={path.key} className="flex-row">
                <LaneCap index={index} count={item.paths.length} join={false} />
                <View
                  className="flex-1 flex-row items-center py-2"
                  style={{ opacity: dimmed ? 0.5 : 1 }}
                >
                  <View className="px-1.5">
                    <BranchBadge branch={path.branch} index={index} />
                  </View>
                  {renderItems(path.items)}
                  {isEmptyPath ? (
                    <Text className="px-2 text-xs text-foreground-muted">
                      {m(path.goesOn ? msg("Continue") : msg("End"))}
                    </Text>
                  ) : null}
                  {item.joined ? <FlowConnector grow /> : null}
                </View>
                {item.joined ? <LaneCap index={index} count={item.paths.length} join /> : null}
              </View>
            );
          })}
        </View>
        {item.joined ? <FlowConnector /> : null}
      </View>
    );
  };

  const selectedNode = selectedId ? (byId.get(selectedId) ?? null) : null;
  const selectedStatus = selectedNode ? statuses.get(selectedNode.id) : undefined;
  const selectedFields = selectedNode
    ? Object.entries(selectedNode.fields).filter(([key]) => key !== "stepName")
    : [];

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-screen px-3 py-2">
        <Text className="text-xs text-foreground-muted">
          {branchCount > 0
            ? `${graph.nodes.length} ${m(msg("steps"))} · ${branchCount} ${m(msg("branches"))}`
            : `${graph.nodes.length} ${m(msg("steps"))}`}
        </Text>
        <View className="flex-row items-center gap-1.5">
          <Button
            size="compact"
            tone="secondary"
            label={"−"}
            disabled={zoomIndex <= 0}
            onPress={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
          />
          <Text className="min-w-10 text-center text-xs text-foreground">
            {`${Math.round(zoom * 100)}%`}
          </Text>
          <Button
            size="compact"
            tone="secondary"
            label={"+"}
            disabled={zoomIndex >= ZOOM_LEVELS.length - 1}
            onPress={() => setZoomIndex((idx) => Math.min(ZOOM_LEVELS.length - 1, idx + 1))}
          />
        </View>
      </View>

      <View className="overflow-hidden rounded-2xl border border-border-subtle bg-surface/50 py-4">
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator
          contentContainerStyle={{
            paddingHorizontal: 14,
            alignItems: "center",
          }}
        >
          <View className="flex-row items-center">{renderItems(tree.items)}</View>
        </ScrollView>
      </View>

      {tree.loose.length > 0 ? (
        <View className="gap-2 rounded-2xl border border-border-subtle bg-surface/40 p-3">
          <Text className="font-t3-semibold text-xs text-foreground-muted">
            {m(msg("Unconnected steps"))}
          </Text>
          <ScrollView
            horizontal
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 10 }}
          >
            {tree.loose.map((id) => {
              const node = byId.get(id);
              return node ? <Fragment key={id}>{renderCard(node)}</Fragment> : null;
            })}
          </ScrollView>
        </View>
      ) : null}

      {!onAdd && selectedNode ? (
        <View className="gap-2 rounded-2xl border border-border-subtle bg-screen p-3">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1">
              <Text className="font-t3-semibold text-sm text-foreground" numberOfLines={1}>
                {workflowStepName(selectedNode, m)}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {m(workflowNodeLabels[selectedNode.kind])}
              </Text>
            </View>
            <Button
              size="compact"
              tone="text"
              label={m(msg("Close"))}
              onPress={() => selectNode(null)}
            />
          </View>
          {selectedStatus ? (
            <View className="flex-row flex-wrap items-center gap-2">
              <StatusPill step={selectedStatus} />
              <Text className="text-xs text-foreground-muted">
                {`${m(msg("Attempt"))} ${selectedStatus.attempt}`}
              </Text>
            </View>
          ) : null}
          {selectedStatus?.error ? (
            <Text className="text-xs text-danger-foreground" selectable>
              {selectedStatus.error}
            </Text>
          ) : null}
          {selectedFields.length > 0 ? (
            <View className="gap-1">
              {selectedFields.slice(0, 6).map(([name, value]) => (
                <Text key={name} className="text-xs text-foreground-muted" numberOfLines={3}>
                  {`${name} · ${String(value)}`}
                </Text>
              ))}
            </View>
          ) : null}
          {selectedStatus?.output ? (
            <View className="rounded-xl bg-surface p-2">
              <Text className="text-xs text-foreground" numberOfLines={6} selectable>
                {selectedStatus.output}
              </Text>
            </View>
          ) : null}
          {editable ? (
            <View className="flex-row flex-wrap items-center gap-2">
              {onOpenStep ? (
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busy}
                  label={
                    selectedNode.kind === "trigger"
                      ? m(msg("Configure trigger"))
                      : m(msg("Edit step"))
                  }
                  onPress={() => onOpenStep(selectedNode)}
                />
              ) : null}
              {selectedNode.kind !== "trigger" && onRunFrom ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Run from here"))}
                  onPress={() => onRunFrom(selectedNode.id)}
                />
              ) : null}
              {selectedNode.kind !== "trigger" && selectedNode.kind !== "approval" && onRunStep ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Run this step"))}
                  onPress={() => onRunStep(selectedNode.id)}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
