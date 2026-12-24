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
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { Fragment, useMemo, useState, type ReactNode } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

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

function kindGlyph(kind: WorkflowNodeKind): string {
  switch (kind) {
    case "trigger":
      return "⚡";
    case "agent":
      return "🤖";
    case "condition":
      return "◇";
    case "approval":
      return "✓";
    case "prompt":
      return "✎";
    case "asset":
      return "▣";
    case "output":
      return "↗";
    default:
      return "●";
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
  const theme = useTheme();
  const color = tone === "done" ? "#22c55e" : tone === "run" ? theme.primary : theme.border;
  return (
    <View
      layout={{
        height: 2,
        ...(grow ? { minWidth: 12, flex: 1 } : { width: 16 }),
        alignSelf: "center",
      }}
      style={{ background: color, cornerRadius: 1 }}
    />
  );
}

function FlowAddButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", alignItems: "center" }}>
      <FlowConnector />
      <Pressable
        onPress={onPress}
        layout={{
          width: 28,
          height: 28,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
        }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
      >
        <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
          {"+"}
        </Text>
      </Pressable>
      <FlowConnector />
    </View>
  );
}

function LaneCap({ index, count, join }: { index: number; count: number; join: boolean }) {
  const theme = useTheme();
  const showTop = index > 0;
  const showBottom = index < count - 1;
  return (
    <View layout={{ width: 16, alignSelf: "stretch", justifyContent: "center" }}>
      <View
        layout={{
          flex: 1,
          ...(join ? { borderRightWidth: showTop ? 2 : 0 } : { borderLeftWidth: showTop ? 2 : 0 }),
        }}
        style={{ borderColor: theme.border }}
      />
      <View layout={{ height: 2, width: 16 }} style={{ background: theme.border }} />
      <View
        layout={{
          flex: 1,
          ...(join
            ? { borderRightWidth: showBottom ? 2 : 0 }
            : { borderLeftWidth: showBottom ? 2 : 0 }),
        }}
        style={{ borderColor: theme.border }}
      />
    </View>
  );
}

function BranchBadge({ branch, index }: { branch: WorkflowBranch | null; index: number }) {
  const m = useMessages();
  const theme = useTheme();
  const label =
    branch === "yes"
      ? m(msg("Yes"))
      : branch === "no"
        ? m(msg("No"))
        : `${m(msg("Path"))} ${index + 1}`;
  const borderColor = branch === "yes" ? "#22c55e" : branch === "no" ? theme.danger : theme.border;
  return (
    <View
      layout={{
        paddingLeft: 8,
        paddingRight: 8,
        paddingTop: 3,
        paddingBottom: 3,
        borderWidth: 1,
      }}
      style={{ background: theme.card, borderColor, cornerRadius: 10 }}
    >
      <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
        {label}
      </Text>
    </View>
  );
}

function StatusPill({ step }: { step: WorkflowStep }) {
  const m = useMessages();
  const theme = useTheme();
  const label = workflowStatus(step.waiting ? "waiting" : step.status, m);
  const dotColor =
    step.status === "running"
      ? theme.primary
      : step.status === "done"
        ? "#22c55e"
        : step.status === "failed"
          ? theme.danger
          : step.status === "approval"
            ? "#f59e0b"
            : theme.muted;
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingLeft: 7,
        paddingRight: 7,
        paddingTop: 2,
        paddingBottom: 2,
      }}
      style={{ background: theme.subtle, cornerRadius: 10 }}
    >
      <View layout={{ width: 6, height: 6 }} style={{ background: dotColor, cornerRadius: 3 }} />
      <Text fontSize={11} color={theme.secondary} numberOfLines={1}>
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
  const theme = useTheme();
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
    const isSelected = selectedId === node.id;
    const peerCount = collaboratorSpots?.get(node.id) ?? 0;
    const borderColor = isSelected
      ? theme.primary
      : status?.status === "failed"
        ? theme.danger
        : status?.status === "running"
          ? theme.primary
          : status?.status === "approval"
            ? "#f59e0b"
            : peerCount > 0
              ? theme.primary
              : theme.border;
    const borderWidth =
      isSelected ||
      peerCount > 0 ||
      status?.status === "failed" ||
      status?.status === "running" ||
      status?.status === "approval"
        ? 2
        : 1;
    const quiet = hasRun && (!status || status.status === "skipped" || status.status === "stopped");
    const summary = summarizeNode(node, botsById, m);
    const stepMenu = actions?.(node);

    return (
      <View
        layout={{ width: cardWidth, padding: 12, borderWidth }}
        style={{
          background: theme.screen,
          borderColor,
          cornerRadius: 14,
          opacity: quiet ? 0.65 : 1,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
          <Pressable
            onPress={() => {
              if (onAdd && onOpenStep) {
                onSelectNode?.(node.id, node.at);
                onOpenStep(node);
              } else {
                const nextId = selectedId === node.id ? null : node.id;
                selectNode(nextId, nextId ? node.at : undefined);
              }
            }}
            layout={{ flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 10 }}
          >
            <View
              layout={{
                width: 30,
                height: 30,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
              }}
              style={{ background: theme.subtle, borderColor: theme.border, cornerRadius: 9 }}
            >
              <Text fontSize={14} color={theme.foreground}>
                {kindGlyph(node.kind)}
              </Text>
            </View>
            <View layout={{ flex: 1, gap: 4 }}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <Text
                  fontSize={13}
                  fontWeight="semibold"
                  color={theme.foreground}
                  numberOfLines={1}
                  layout={{ flex: 1 }}
                >
                  {workflowStepName(node, m)}
                </Text>
                {peerCount > 0 ? (
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingLeft: 6,
                      paddingRight: 6,
                      paddingTop: 2,
                      paddingBottom: 2,
                    }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <View
                      layout={{ width: 6, height: 6 }}
                      style={{ background: theme.primary, cornerRadius: 3 }}
                    />
                    <Text fontSize={11} fontWeight="medium" color={theme.primaryText}>
                      {String(peerCount)}
                    </Text>
                  </View>
                ) : null}
                {status ? <StatusPill step={status} /> : null}
              </View>
              <Text fontSize={12} color={theme.secondary} numberOfLines={3}>
                {summary}
              </Text>
              {status?.error ? (
                <Text fontSize={12} color={theme.danger} numberOfLines={2}>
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
          layout={{
            maxWidth: cardWidth,
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 6,
            paddingBottom: 6,
            borderWidth: 1,
          }}
          style={{ background: theme.subtle, borderColor: theme.border, cornerRadius: 10 }}
        >
          <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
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
      <View layout={{ flexDirection: "row", alignItems: "center" }}>
        <FlowConnector />
        <View>
          {item.paths.map((path: FlowPath, index: number) => {
            const dimmed = Boolean(taken && path.branch && path.branch !== taken);
            const isEmptyPath = path.items.every((child) => child.type === "add");
            return (
              <View key={path.key} layout={{ flexDirection: "row" }}>
                <LaneCap index={index} count={item.paths.length} join={false} />
                <View
                  layout={{
                    flex: 1,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingTop: 8,
                    paddingBottom: 8,
                  }}
                  style={{ opacity: dimmed ? 0.5 : 1 }}
                >
                  <View layout={{ paddingLeft: 6, paddingRight: 6 }}>
                    <BranchBadge branch={path.branch} index={index} />
                  </View>
                  {renderItems(path.items)}
                  {isEmptyPath ? (
                    <Text
                      fontSize={12}
                      color={theme.secondary}
                      layout={{ paddingLeft: 6, paddingRight: 6 }}
                    >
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
    <View layout={{ gap: 12 }}>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 8,
          paddingBottom: 8,
          borderWidth: 1,
        }}
        style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 12 }}
      >
        <Text fontSize={12} color={theme.secondary}>
          {branchCount > 0
            ? `${graph.nodes.length} ${m(msg("steps"))} · ${branchCount} ${m(msg("branches"))}`
            : `${graph.nodes.length} ${m(msg("steps"))}`}
        </Text>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Button
            compact
            tone="secondary"
            label={"−"}
            disabled={zoomIndex <= 0}
            onPress={() => setZoomIndex((idx) => Math.max(0, idx - 1))}
          />
          <Text fontSize={12} color={theme.foreground}>
            {`${Math.round(zoom * 100)}%`}
          </Text>
          <Button
            compact
            tone="secondary"
            label={"+"}
            disabled={zoomIndex >= ZOOM_LEVELS.length - 1}
            onPress={() => setZoomIndex((idx) => Math.min(ZOOM_LEVELS.length - 1, idx + 1))}
          />
        </View>
      </View>

      <View
        layout={{ borderWidth: 1, paddingTop: 14, paddingBottom: 14 }}
        style={{ background: theme.subtle, borderColor: theme.border, cornerRadius: 14 }}
      >
        <ScrollView layout={{ flex: undefined, flexDirection: "row" }}>
          <ScrollViewContent
            layout={{
              flexDirection: "row",
              alignItems: "center",
              paddingLeft: 14,
              paddingRight: 14,
            }}
          >
            {renderItems(tree.items)}
          </ScrollViewContent>
        </ScrollView>
      </View>

      {tree.loose.length > 0 ? (
        <View
          layout={{ gap: 8, padding: 12, borderWidth: 1 }}
          style={{ background: theme.subtle, borderColor: theme.border, cornerRadius: 14 }}
        >
          <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
            {m(msg("Unconnected steps"))}
          </Text>
          <ScrollView layout={{ flex: undefined, flexDirection: "row" }}>
            <ScrollViewContent layout={{ flexDirection: "row", gap: 10 }}>
              {tree.loose.map((id) => {
                const node = byId.get(id);
                return node ? <Fragment key={id}>{renderCard(node)}</Fragment> : null;
              })}
            </ScrollViewContent>
          </ScrollView>
        </View>
      ) : null}

      {!onAdd && selectedNode ? (
        <View
          layout={{ gap: 8, padding: 12, borderWidth: 1 }}
          style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1 }}>
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
                {workflowStepName(selectedNode, m)}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(workflowNodeLabels[selectedNode.kind])}
              </Text>
            </View>
            <Button compact tone="text" label={m(msg("Close"))} onPress={() => selectNode(null)} />
          </View>
          {selectedStatus ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <StatusPill step={selectedStatus} />
              <Text fontSize={12} color={theme.secondary}>
                {`${m(msg("Attempt"))} ${selectedStatus.attempt}`}
              </Text>
            </View>
          ) : null}
          {selectedStatus?.error ? (
            <Text fontSize={12} color={theme.danger} numberOfLines={0}>
              {selectedStatus.error}
            </Text>
          ) : null}
          {selectedFields.length > 0 ? (
            <View layout={{ gap: 4 }}>
              {selectedFields.slice(0, 6).map(([name, value]) => (
                <Text key={name} fontSize={12} color={theme.secondary} numberOfLines={3}>
                  {`${name} · ${String(value)}`}
                </Text>
              ))}
            </View>
          ) : null}
          {selectedStatus?.output ? (
            <View layout={{ padding: 8 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
              <Text fontSize={12} color={theme.foreground} numberOfLines={6}>
                {selectedStatus.output}
              </Text>
            </View>
          ) : null}
          {editable ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              {onOpenStep ? (
                <Button
                  compact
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
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Run from here"))}
                  onPress={() => onRunFrom(selectedNode.id)}
                />
              ) : null}
              {selectedNode.kind !== "trigger" && selectedNode.kind !== "approval" && onRunStep ? (
                <Button
                  compact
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
