import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotRoutineFlowAction,
  OpenBotRoutineFlowCanvas,
  OpenBotRoutineFlowLink,
  OpenBotRoutineFlowRoutine,
  OpenBotRoutineFlowStep,
} from "@t3tools/contracts/openbotRoutineFlows";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type Msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export interface BotRoutineFlowsProps {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly initialBotId?: string | null | undefined;
  readonly collapsible?: boolean | undefined;
}

const STEP_STATUS_LABELS: Readonly<Record<OpenBotRoutineFlowStep["status"], string | Msg>> = {
  running: msg("Running"),
  succeeded: msg("Succeeded"),
  failed: msg("Failed"),
  skipped: msg("Skipped"),
  cancelled: msg("Cancelled"),
};

function summarizeTrigger(
  entry: OpenBotRoutineFlowRoutine,
  m: ReturnType<typeof useMessages>,
): string {
  const { trigger } = entry.routine;
  if (trigger.kind === "webhook") {
    return trigger.eventType
      ? m(msg`Webhook · ${{ event: trigger.eventType }}`)
      : m(msg("Webhook trigger"));
  }
  const schedule = trigger.schedule;
  switch (schedule.kind) {
    case "hourly":
      return m(msg`Hourly at :${{ minute: String(schedule.minute).padStart(2, "0") }}`);
    case "interval":
      return m(msg`Every ${{ amount: schedule.amount }} ${{ unit: schedule.unit }}`);
    case "daily":
      return m(msg`Daily at ${{ time: schedule.time }}`);
    case "weekdays":
      return m(msg`Weekdays at ${{ time: schedule.time }}`);
    case "weekly":
      return m(msg`Weekly · ${{ time: schedule.time }}`);
    case "monthly":
      return m(msg`Monthly · ${{ time: schedule.time }}`);
    case "once":
      return m(msg`Once · ${{ date: schedule.date }} ${{ time: schedule.time }}`);
    case "custom":
      return m(msg`Cron · ${{ expr: schedule.expression }}`);
    case "advanced":
      return m(msg("Advanced schedule"));
  }
}

export function BotRoutineFlows({
  environmentId,
  bots,
  initialBotId,
  collapsible = false,
}: BotRoutineFlowsProps) {
  const m = useMessages();
  const theme = useTheme();
  const [open, setOpen] = useState(!collapsible);
  const visibleBots = bots.filter((bot) => bot.hiddenAt == null);
  const selectableBots = visibleBots.length > 0 ? visibleBots : bots;
  const defaultBotId =
    (initialBotId && selectableBots.some((b) => b.id === initialBotId) ? initialBotId : null) ??
    selectableBots[0]?.id ??
    null;
  const [selectedBotId, setSelectedBotId] = useState<string | null>(defaultBotId);
  const activeBotId =
    selectedBotId && selectableBots.some((b) => b.id === selectedBotId)
      ? selectedBotId
      : defaultBotId;

  if (collapsible && !open) {
    return (
      <GroupedSection title={m(msg("Routine flows"))}>
        <View layout={{ gap: 10, padding: 16 }}>
          <Button compact tone="secondary" label={m(msg("Open"))} onPress={() => setOpen(true)} />
        </View>
      </GroupedSection>
    );
  }

  if (!activeBotId) {
    return (
      <GroupedSection title={m(msg("Routine flows"))}>
        <View layout={{ padding: 16 }}>
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("Create a bot first to configure routine flows."))}
          </Text>
        </View>
      </GroupedSection>
    );
  }

  return (
    <View layout={{ gap: 14 }}>
      {collapsible ? (
        <GroupedSection title={m(msg("Routine flows"))}>
          <View layout={{ padding: 16 }}>
            <Button
              compact
              tone="secondary"
              label={m(msg("Collapse"))}
              onPress={() => setOpen(false)}
            />
          </View>
        </GroupedSection>
      ) : null}

      {selectableBots.length > 1 && !initialBotId ? (
        <GroupedSection title={m(msg("Bot"))}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 16 }}>
            {selectableBots.map((bot) => (
              <Button
                key={bot.id}
                compact
                tone={bot.id === activeBotId ? "primary" : "secondary"}
                label={bot.name}
                onPress={() => setSelectedBotId(bot.id)}
              />
            ))}
          </View>
        </GroupedSection>
      ) : null}

      <BotRoutineFlowCanvasView
        key={`${environmentId}:${activeBotId}`}
        environmentId={environmentId}
        botId={activeBotId}
        bots={selectableBots}
      />
    </View>
  );
}

function BotRoutineFlowCanvasView({
  environmentId,
  botId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const canvasResult = useAtomValue(
    serverEnvironment.openbotRoutineFlows({ environmentId, input: { botId } }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotRoutineFlowsAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [manualCanvas, setManualCanvas] = useState<OpenBotRoutineFlowCanvas | null>(null);
  const [connectingRoutineId, setConnectingRoutineId] = useState<string | null>(null);
  const [connectFormKey, setConnectFormKey] = useState(0);
  const [fromAgentDraft, setFromAgentDraft] = useState<string>(botId);
  const [toAgentDraft, setToAgentDraft] = useState<string>("");
  const [connectInstruction, setConnectInstruction] = useState("");
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
  const [editFormKey, setEditFormKey] = useState(0);
  const [editInstruction, setEditInstruction] = useState("");

  const liveCanvas = AsyncResult.getOrElse(canvasResult, () => null);
  const canvas = liveCanvas ?? manualCanvas;
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const nameForAgent = (agentId: string) => botNameById.get(agentId) ?? agentId;

  const dispatch = async (input: OpenBotRoutineFlowAction) => {
    setBusy(true);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotRoutineFlowsAction,
      { environmentId, input },
      { label: "routine flow", reportFailure: false },
    );
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Routine flows")), res, m);
      return res;
    }
    if (res.value._tag === "canvas") {
      setManualCanvas(res.value.canvas);
    }
    return res;
  };

  const handleRefresh = async () => {
    await dispatch({ _tag: "canvas", botId });
  };

  const openConnectForm = (routineId: string) => {
    if (connectingRoutineId === routineId) {
      setConnectingRoutineId(null);
      return;
    }
    const defaultTarget = bots.find((b) => b.id !== botId)?.id ?? "";
    setConnectingRoutineId(routineId);
    setFromAgentDraft(botId);
    setToAgentDraft(defaultTarget);
    setConnectInstruction("");
    setConnectFormKey((k) => k + 1);
  };

  const handleConnect = async (routineId: string) => {
    if (!toAgentDraft || toAgentDraft === fromAgentDraft) return;
    const trimmed = connectInstruction.trim();
    const res = await dispatch({
      _tag: "connect",
      routineId,
      fromAgentId: fromAgentDraft,
      toAgentId: toAgentDraft,
      ...(trimmed.length > 0 ? { instruction: trimmed } : {}),
    });
    if (res._tag === "Success") {
      setConnectingRoutineId(null);
      setConnectInstruction("");
    }
  };

  const handleUpdateLink = async (link: OpenBotRoutineFlowLink) => {
    const res = await dispatch({
      _tag: "updateLink",
      linkId: link.id,
      instruction: editInstruction.trim(),
    });
    if (res._tag === "Success") {
      setEditingLinkId(null);
    }
  };

  const handleDisconnect = async (link: OpenBotRoutineFlowLink) => {
    const confirmed = await confirmAlert({
      title: m(msg("Disconnect routine handoff?")),
      message: `${nameForAgent(link.fromAgentId)} → ${nameForAgent(link.toAgentId)}`,
      confirmTitle: m(msg("Disconnect")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch({ _tag: "disconnect", linkId: link.id });
  };

  const handleStopRun = async (routineId: string, runId: string) => {
    const confirmed = await confirmAlert({
      title: m(msg("Stop active routine run?")),
      message: m(msg("This cancels the currently running flow execution.")),
      confirmTitle: m(msg("Stop run")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch({ _tag: "stopRun", routineId, runId });
  };

  const handlePinNodePosition = async (nodeKey: string, x: number, y: number) => {
    await dispatch({ _tag: "savePosition", botId, nodeKey, x, y });
  };

  const handleResetNodePosition = async (nodeKey: string) => {
    await dispatch({ _tag: "removePosition", botId, nodeKey });
  };

  if (AsyncResult.isFailure(canvasResult) && !canvas) {
    return (
      <GroupedSection title={m(msg("Routine flows"))}>
        <View layout={{ gap: 8, padding: 16 }}>
          <Text fontSize={13} color={theme.danger}>
            {m(msg("Could not load routine flows."))}
          </Text>
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={m(msg("Retry"))}
            onPress={() => void handleRefresh()}
          />
        </View>
      </GroupedSection>
    );
  }

  if (!canvas) {
    return (
      <GroupedSection title={m(msg("Routine flows"))}>
        <View layout={{ padding: 16 }}>
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("Loading routine flows…"))}
          </Text>
        </View>
      </GroupedSection>
    );
  }

  const positionByKey = new Map(canvas.positions.map((pos) => [pos.nodeKey, pos]));
  const activeRunCount = canvas.routines.reduce(
    (sum, entry) => sum + entry.recentRuns.filter((run) => run.status === "running").length,
    0,
  );

  return (
    <View layout={{ gap: 14 }}>
      <GroupedSection title={m(msg("Flow overview"))}>
        <View layout={{ gap: 10, padding: 16 }}>
          <View
            layout={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {nameForAgent(botId)}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(
                  msg`${{ routines: canvas.routines.length }} routines · ${{ links: canvas.links.length }} handoffs · ${{ active: activeRunCount }} running`,
                )}
              </Text>
            </View>
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("Refresh"))}
              onPress={() => void handleRefresh()}
            />
          </View>

          {canvas.placedAgentIds.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                {m(msg("Placed bots"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {canvas.placedAgentIds.map((agentId, idx) => {
                  const nodeKey = `agent:${agentId}`;
                  const pos = positionByKey.get(nodeKey);
                  return (
                    <View
                      key={agentId}
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 6,
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderWidth: 1,
                      }}
                      style={{
                        background: theme.subtle,
                        borderColor: theme.border,
                        cornerRadius: 8,
                      }}
                    >
                      <Text fontSize={12} color={theme.foreground}>
                        {pos
                          ? `${nameForAgent(agentId)} (${Math.round(pos.x)}, ${Math.round(pos.y)})`
                          : nameForAgent(agentId)}
                      </Text>
                      {canOperate ? (
                        pos ? (
                          <Button
                            compact
                            tone="text"
                            disabled={busy}
                            label={m(msg("Reset"))}
                            onPress={() => void handleResetNodePosition(nodeKey)}
                          />
                        ) : (
                          <Button
                            compact
                            tone="text"
                            disabled={busy}
                            label={m(msg("Pin"))}
                            onPress={() => void handlePinNodePosition(nodeKey, idx * 240, 120)}
                          />
                        )
                      ) : null}
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      </GroupedSection>

      {canvas.routines.length === 0 ? (
        <GroupedSection title={m(msg("Routines"))}>
          <View layout={{ padding: 16 }}>
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("No routines configured for this bot yet."))}
            </Text>
          </View>
        </GroupedSection>
      ) : (
        canvas.routines.map((entry, routineIndex) => {
          const routine = entry.routine;
          const routineLinks = canvas.links.filter((link) => link.routineId === routine.id);
          const runningRuns = entry.recentRuns.filter((run) => run.status === "running");
          const latestRun = entry.recentRuns[0] ?? null;
          const nodeKey = `routine:${routine.id}`;
          const savedPos = positionByKey.get(nodeKey);
          const isConnecting = connectingRoutineId === routine.id;
          const availableTargets = bots.filter((b) => b.id !== fromAgentDraft);

          return (
            <GroupedSection key={routine.id} title={routine.name}>
              <View layout={{ gap: 10, padding: 16 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text fontSize={12} color={theme.secondary}>
                      {`${summarizeTrigger(entry, m)} · ${routine.timezone}`}
                    </Text>
                    {entry.upcomingRuns[0] ? (
                      <Text fontSize={12} color={theme.secondary}>
                        {m(
                          msg`Next run: ${{ time: new Date(entry.upcomingRuns[0]).toLocaleString() }}`,
                        )}
                      </Text>
                    ) : null}
                  </View>
                  <View
                    layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                    style={{
                      background: routine.active ? theme.primary : theme.subtle,
                      cornerRadius: 999,
                    }}
                  >
                    <Text
                      fontSize={11}
                      fontWeight="medium"
                      color={routine.active ? theme.primaryForeground : theme.secondary}
                    >
                      {routine.active ? m(msg("Active")) : m(msg("Paused"))}
                    </Text>
                  </View>
                </View>

                {routine.instruction.trim().length > 0 ? (
                  <Text fontSize={12} color={theme.secondary} numberOfLines={3}>
                    {routine.instruction.trim()}
                  </Text>
                ) : null}

                {/* Visual routine-to-bot flow graph chain */}
                <ScrollView layout={{ flex: undefined, flexDirection: "row" }}>
                  <ScrollViewContent
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      paddingTop: 4,
                      paddingBottom: 4,
                    }}
                  >
                    <View
                      layout={{ minWidth: 140, gap: 3, padding: 10, borderWidth: 1 }}
                      style={{
                        background: theme.subtle,
                        borderColor: theme.border,
                        cornerRadius: 10,
                      }}
                    >
                      <Text fontSize={10} fontWeight="medium" color={theme.secondary}>
                        {m(msg("Trigger")).toUpperCase()}
                      </Text>
                      <Text
                        fontSize={12}
                        fontWeight="semibold"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {nameForAgent(routine.agentId)}
                      </Text>
                      <Text fontSize={11} color={theme.secondary} numberOfLines={1}>
                        {savedPos
                          ? `${Math.round(savedPos.x)}, ${Math.round(savedPos.y)}`
                          : m(msg("Auto layout"))}
                      </Text>
                    </View>
                    {routineLinks.map((link) => (
                      <View
                        key={`chain:${link.id}`}
                        layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                      >
                        <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                          →
                        </Text>
                        <View
                          layout={{ minWidth: 140, gap: 3, padding: 10, borderWidth: 1 }}
                          style={{
                            background: theme.card,
                            borderColor: theme.primary,
                            cornerRadius: 10,
                          }}
                        >
                          <Text fontSize={10} fontWeight="medium" color={theme.primaryText}>
                            {m(msg("Handoff")).toUpperCase()}
                          </Text>
                          <Text
                            fontSize={12}
                            fontWeight="semibold"
                            color={theme.foreground}
                            numberOfLines={1}
                          >
                            {nameForAgent(link.toAgentId)}
                          </Text>
                          {link.instruction.trim().length > 0 ? (
                            <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
                              {link.instruction.trim()}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    ))}
                  </ScrollViewContent>
                </ScrollView>

                {runningRuns.length > 0 ? (
                  <View
                    layout={{ gap: 8, padding: 10, borderWidth: 1 }}
                    style={{
                      background: theme.subtleStrong,
                      borderColor: theme.primary,
                      cornerRadius: 10,
                    }}
                  >
                    {runningRuns.map((run) => (
                      <View
                        key={run.id}
                        layout={{
                          flexDirection: "row",
                          flexWrap: "wrap",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                            {m(msg("Active flow run"))}
                          </Text>
                          <Text fontSize={11} color={theme.secondary}>
                            {new Date(run.scheduledFor).toLocaleString()}
                          </Text>
                        </View>
                        {canOperate ? (
                          <Button
                            compact
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Stop run"))}
                            onPress={() => void handleStopRun(routine.id, run.id)}
                          />
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : latestRun ? (
                  <Text fontSize={12} color={theme.secondary}>
                    {m(
                      msg`Last run: ${{ status: latestRun.status }} · ${{ time: new Date(latestRun.scheduledFor).toLocaleString() }}`,
                    )}
                  </Text>
                ) : null}

                {entry.steps.length > 0 ? (
                  <View layout={{ gap: 6 }}>
                    <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                      {m(msg`Flow steps (${{ count: entry.steps.length }})`)}
                    </Text>
                    {entry.steps.slice(0, 8).map((step) => (
                      <View
                        key={step.id}
                        layout={{ gap: 4, padding: 8, borderWidth: 1 }}
                        style={{
                          background: theme.subtle,
                          borderColor: theme.border,
                          cornerRadius: 8,
                        }}
                      >
                        <View
                          layout={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text
                            fontSize={12}
                            fontWeight="medium"
                            color={theme.foreground}
                            numberOfLines={1}
                            layout={{ flex: 1, minWidth: 0 }}
                          >
                            {nameForAgent(step.agentId)}
                          </Text>
                          <Text
                            fontSize={11}
                            fontWeight="medium"
                            color={
                              step.status === "failed"
                                ? theme.danger
                                : step.status === "running"
                                  ? theme.primaryText
                                  : theme.secondary
                            }
                          >
                            {m(STEP_STATUS_LABELS[step.status])}
                          </Text>
                        </View>
                        {step.error ? (
                          <Text fontSize={12} color={theme.danger} numberOfLines={2}>
                            {step.error}
                          </Text>
                        ) : step.output ? (
                          <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                            {step.output}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                <View layout={{ gap: 8 }}>
                  <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                    {m(msg`Handoff links (${{ count: routineLinks.length }})`)}
                  </Text>
                  {routineLinks.length === 0 ? (
                    <Text fontSize={12} color={theme.secondary}>
                      {m(msg("No downstream bot handoffs configured for this routine."))}
                    </Text>
                  ) : (
                    routineLinks.map((link) => {
                      const isEditing = editingLinkId === link.id;
                      return (
                        <View
                          key={link.id}
                          layout={{ gap: 8, padding: 10, borderWidth: 1 }}
                          style={{
                            background: theme.groupedCard,
                            borderColor: theme.border,
                            cornerRadius: 10,
                          }}
                        >
                          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                            {`${nameForAgent(link.fromAgentId)} → ${nameForAgent(link.toAgentId)}`}
                          </Text>
                          {isEditing ? (
                            <View key={`edit-${link.id}-${editFormKey}`} layout={{ gap: 8 }}>
                              <View
                                layout={{ padding: 8, borderWidth: 1 }}
                                style={{
                                  background: theme.screen,
                                  borderColor: theme.border,
                                  cornerRadius: 8,
                                }}
                              >
                                <TextInput
                                  defaultValue={editInstruction}
                                  multiline
                                  placeholder={m(msg("Handoff instruction (optional)"))}
                                  onTextChanged={(event) => setEditInstruction(event.text)}
                                  layout={{ minHeight: 54 }}
                                />
                              </View>
                              <View
                                layout={{
                                  flexDirection: "row",
                                  flexWrap: "wrap",
                                  justifyContent: "flex-end",
                                  gap: 6,
                                }}
                              >
                                <Button
                                  compact
                                  tone="text"
                                  disabled={busy}
                                  label={m(msg("Cancel"))}
                                  onPress={() => setEditingLinkId(null)}
                                />
                                <Button
                                  compact
                                  tone="primary"
                                  disabled={busy || !canOperate}
                                  label={m(msg("Save"))}
                                  onPress={() => void handleUpdateLink(link)}
                                />
                              </View>
                            </View>
                          ) : (
                            <>
                              {link.instruction.trim().length > 0 ? (
                                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                                  {link.instruction}
                                </Text>
                              ) : null}
                              {canOperate ? (
                                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                                  <Button
                                    compact
                                    tone="secondary"
                                    disabled={busy}
                                    label={m(msg("Edit instruction"))}
                                    onPress={() => {
                                      setEditingLinkId(link.id);
                                      setEditInstruction(link.instruction);
                                      setEditFormKey((k) => k + 1);
                                    }}
                                  />
                                  <Button
                                    compact
                                    tone="danger"
                                    disabled={busy}
                                    label={m(msg("Disconnect"))}
                                    onPress={() => void handleDisconnect(link)}
                                  />
                                </View>
                              ) : null}
                            </>
                          )}
                        </View>
                      );
                    })
                  )}
                </View>

                {canOperate ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {bots.length > 1 ? (
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={isConnecting ? m(msg("Cancel")) : m(msg("Connect handoff"))}
                        onPress={() => openConnectForm(routine.id)}
                      />
                    ) : null}
                    {savedPos ? (
                      <Button
                        compact
                        tone="text"
                        disabled={busy}
                        label={m(msg("Reset layout"))}
                        onPress={() => void handleResetNodePosition(nodeKey)}
                      />
                    ) : (
                      <Button
                        compact
                        tone="text"
                        disabled={busy}
                        label={m(msg("Pin position"))}
                        onPress={() =>
                          void handlePinNodePosition(nodeKey, 80, routineIndex * 180 + 80)
                        }
                      />
                    )}
                  </View>
                ) : null}

                {isConnecting && canOperate ? (
                  <View
                    key={`connect-${routine.id}-${connectFormKey}`}
                    layout={{ gap: 8, padding: 12, borderWidth: 1 }}
                    style={{
                      background: theme.subtle,
                      borderColor: theme.border,
                      cornerRadius: 10,
                    }}
                  >
                    <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                      {m(msg("From bot"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {bots.map((candidate) => (
                        <Button
                          key={`from:${candidate.id}`}
                          compact
                          tone={fromAgentDraft === candidate.id ? "primary" : "secondary"}
                          label={candidate.name}
                          onPress={() => {
                            setFromAgentDraft(candidate.id);
                            if (toAgentDraft === candidate.id) {
                              setToAgentDraft(bots.find((b) => b.id !== candidate.id)?.id ?? "");
                            }
                          }}
                        />
                      ))}
                    </View>
                    <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                      {m(msg("To bot"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {availableTargets.map((candidate) => (
                        <Button
                          key={`to:${candidate.id}`}
                          compact
                          tone={toAgentDraft === candidate.id ? "primary" : "secondary"}
                          label={candidate.name}
                          onPress={() => setToAgentDraft(candidate.id)}
                        />
                      ))}
                    </View>
                    <View
                      layout={{ padding: 8, borderWidth: 1 }}
                      style={{
                        background: theme.screen,
                        borderColor: theme.border,
                        cornerRadius: 8,
                      }}
                    >
                      <TextInput
                        defaultValue={connectInstruction}
                        multiline
                        placeholder={m(msg("Handoff instruction (optional)"))}
                        onTextChanged={(event) => setConnectInstruction(event.text)}
                        layout={{ minHeight: 54 }}
                      />
                    </View>
                    <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                      <Button
                        compact
                        tone="primary"
                        disabled={busy || !toAgentDraft || toAgentDraft === fromAgentDraft}
                        label={m(msg("Connect"))}
                        onPress={() => void handleConnect(routine.id)}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            </GroupedSection>
          );
        })
      )}
    </View>
  );
}
