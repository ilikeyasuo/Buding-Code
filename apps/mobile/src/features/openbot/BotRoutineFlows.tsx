import { useAtomValue } from "@effect/atom-react";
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
import { msg, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { ScrollView, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

export interface BotRoutineFlowsProps {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<OpenBotBot>;
  readonly initialBotId?: string | null | undefined;
}

const STEP_STATUS_LABELS: Readonly<Record<OpenBotRoutineFlowStep["status"], string | Msg>> = {
  running: msg("Running"),
  succeeded: msg("Succeeded"),
  failed: msg("Failed"),
  skipped: msg("Skipped"),
  cancelled: msg("Cancelled"),
};

function stepStatusBadgeClass(status: OpenBotRoutineFlowStep["status"]): string {
  switch (status) {
    case "running":
      return "bg-accent/20";
    case "succeeded":
      return "bg-success/20";
    case "failed":
      return "bg-danger/20";
    case "skipped":
    case "cancelled":
      return "bg-subtle";
  }
}

function stepStatusTextClass(status: OpenBotRoutineFlowStep["status"]): string {
  switch (status) {
    case "running":
      return "text-primary-text";
    case "succeeded":
      return "text-success";
    case "failed":
      return "text-danger-foreground";
    case "skipped":
    case "cancelled":
      return "text-foreground-muted";
  }
}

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

export function BotRoutineFlows({ environmentId, bots, initialBotId }: BotRoutineFlowsProps) {
  const m = useMessages();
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

  if (!activeBotId) {
    return (
      <SettingsSection title={m(msg("Routine flows"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Create a bot first to configure routine flows."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }

  return (
    <View className="gap-4">
      {selectableBots.length > 1 && !initialBotId ? (
        <SettingsSection title={m(msg("Bot"))}>
          <View className="flex-row flex-wrap gap-1.5 px-4 py-3">
            {selectableBots.map((bot) => (
              <Button
                key={bot.id}
                size="compact"
                tone={bot.id === activeBotId ? "primary" : "secondary"}
                label={bot.name}
                onPress={() => setSelectedBotId(bot.id)}
              />
            ))}
          </View>
        </SettingsSection>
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
  const canvasResult = useAtomValue(
    serverEnvironment.openbotRoutineFlows({ environmentId, input: { botId } }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotRoutineFlowsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotRoutineFlowsAction, {
    label: "routine flow",
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [manualCanvas, setManualCanvas] = useState<OpenBotRoutineFlowCanvas | null>(null);
  const [connectingRoutineId, setConnectingRoutineId] = useState<string | null>(null);
  const [fromAgentDraft, setFromAgentDraft] = useState<string>(botId);
  const [toAgentDraft, setToAgentDraft] = useState<string>("");
  const [connectInstruction, setConnectInstruction] = useState("");
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
  const [editInstruction, setEditInstruction] = useState("");

  const liveCanvas = AsyncResult.getOrElse(canvasResult, () => null);
  const canvas = liveCanvas ?? manualCanvas;
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const nameForAgent = (agentId: string) => botNameById.get(agentId) ?? agentId;

  const dispatch = async (input: OpenBotRoutineFlowAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Routine flows")), res);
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

  const handleDisconnect = (link: OpenBotRoutineFlowLink) => {
    Dialog.confirm({
      title: m(msg("Disconnect routine handoff?")),
      message: `${nameForAgent(link.fromAgentId)} → ${nameForAgent(link.toAgentId)}`,
      confirmText: m(msg("Disconnect")),
      destructive: true,
      onConfirm: () => {
        void dispatch({ _tag: "disconnect", linkId: link.id });
      },
    });
  };

  const handleStopRun = (routineId: string, runId: string) => {
    Dialog.confirm({
      title: m(msg("Stop active routine run?")),
      message: m(msg("This cancels the currently running flow execution.")),
      confirmText: m(msg("Stop run")),
      destructive: true,
      onConfirm: () => {
        void dispatch({ _tag: "stopRun", routineId, runId });
      },
    });
  };

  const handlePinNodePosition = async (nodeKey: string, x: number, y: number) => {
    await dispatch({ _tag: "savePosition", botId, nodeKey, x, y });
  };

  const handleResetNodePosition = async (nodeKey: string) => {
    await dispatch({ _tag: "removePosition", botId, nodeKey });
  };

  if (AsyncResult.isFailure(canvasResult) && !canvas) {
    return (
      <SettingsSection title={m(msg("Routine flows"))}>
        <View className="gap-2 px-4 py-3">
          <Text className="text-xs text-danger-foreground">
            {m(msg("Could not load routine flows."))}
          </Text>
          <Button
            size="compact"
            tone="secondary"
            disabled={busy}
            label={m(msg("Retry"))}
            onPress={() => void handleRefresh()}
          />
        </View>
      </SettingsSection>
    );
  }

  if (!canvas) {
    return (
      <SettingsSection title={m(msg("Routine flows"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading routine flows…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const positionByKey = new Map(canvas.positions.map((pos) => [pos.nodeKey, pos]));
  const activeRunCount = canvas.routines.reduce(
    (sum, entry) => sum + entry.recentRuns.filter((run) => run.status === "running").length,
    0,
  );

  return (
    <View className="gap-4">
      <SettingsSection title={m(msg("Flow overview"))}>
        <View className="gap-2.5 px-4 py-3">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="font-t3-semibold text-sm text-foreground">
                {nameForAgent(botId)}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`${{ routines: canvas.routines.length }} routines · ${{ links: canvas.links.length }} handoffs · ${{ active: activeRunCount }} running`,
                )}
              </Text>
            </View>
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("Refresh"))}
              onPress={() => void handleRefresh()}
            />
          </View>

          {canvas.placedAgentIds.length > 0 ? (
            <View className="gap-1.5">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {m(msg("Placed bots"))}
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {canvas.placedAgentIds.map((agentId, idx) => {
                  const nodeKey = `agent:${agentId}`;
                  const pos = positionByKey.get(nodeKey);
                  return (
                    <View
                      key={agentId}
                      className="flex-row items-center gap-1.5 rounded-lg border border-border-subtle bg-subtle/60 px-2.5 py-1"
                    >
                      <Text className="text-xs text-foreground">
                        {pos
                          ? `${nameForAgent(agentId)} (${Math.round(pos.x)}, ${Math.round(pos.y)})`
                          : nameForAgent(agentId)}
                      </Text>
                      {canOperate ? (
                        pos ? (
                          <Button
                            size="compact"
                            tone="text"
                            disabled={busy}
                            label={m(msg("Reset"))}
                            onPress={() => void handleResetNodePosition(nodeKey)}
                          />
                        ) : (
                          <Button
                            size="compact"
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
      </SettingsSection>

      {canvas.routines.length === 0 ? (
        <SettingsSection title={m(msg("Routines"))}>
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">
              {m(msg("No routines configured for this bot yet."))}
            </Text>
          </View>
        </SettingsSection>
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
            <SettingsSection key={routine.id} title={routine.name}>
              <View className="gap-3 px-4 py-3">
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text className="text-xs text-foreground-muted">
                      {`${summarizeTrigger(entry, m)} · ${routine.timezone}`}
                    </Text>
                    {entry.upcomingRuns[0] ? (
                      <Text className="text-xs text-foreground-muted">
                        {m(
                          msg`Next run: ${{ time: new Date(entry.upcomingRuns[0]).toLocaleString() }}`,
                        )}
                      </Text>
                    ) : null}
                  </View>
                  <View
                    className={`rounded-full px-2 py-0.5 ${
                      routine.active ? "bg-success/20" : "bg-subtle"
                    }`}
                  >
                    <Text
                      className={`font-t3-medium text-[11px] ${
                        routine.active ? "text-success" : "text-foreground-muted"
                      }`}
                    >
                      {routine.active ? m(msg("Active")) : m(msg("Paused"))}
                    </Text>
                  </View>
                </View>

                {routine.instruction.trim().length > 0 ? (
                  <Text className="text-xs text-foreground-secondary" numberOfLines={3}>
                    {routine.instruction.trim()}
                  </Text>
                ) : null}

                {/* Visual routine-to-bot flow graph chain */}
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ alignItems: "center", gap: 8, paddingVertical: 4 }}
                >
                  <View className="min-w-36 gap-1 rounded-xl border border-border-subtle bg-subtle/50 p-2.5">
                    <Text className="font-t3-medium text-[11px] uppercase text-foreground-muted">
                      {m(msg("Trigger"))}
                    </Text>
                    <Text className="font-t3-semibold text-xs text-foreground" numberOfLines={1}>
                      {nameForAgent(routine.agentId)}
                    </Text>
                    <Text className="text-[11px] text-foreground-muted" numberOfLines={1}>
                      {savedPos
                        ? `${Math.round(savedPos.x)}, ${Math.round(savedPos.y)}`
                        : m(msg("Auto layout"))}
                    </Text>
                  </View>
                  {routineLinks.map((link) => (
                    <View key={`chain:${link.id}`} className="flex-row items-center gap-2">
                      <Text className="font-t3-semibold text-xs text-foreground-muted">→</Text>
                      <View className="min-w-36 gap-1 rounded-xl border border-primary/30 bg-card p-2.5">
                        <Text
                          className="font-t3-medium text-[11px] uppercase text-primary-text"
                          numberOfLines={1}
                        >
                          {m(msg("Handoff"))}
                        </Text>
                        <Text
                          className="font-t3-semibold text-xs text-foreground"
                          numberOfLines={1}
                        >
                          {nameForAgent(link.toAgentId)}
                        </Text>
                        {link.instruction.trim().length > 0 ? (
                          <Text className="text-[11px] text-foreground-muted" numberOfLines={2}>
                            {link.instruction.trim()}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </ScrollView>

                {runningRuns.length > 0 ? (
                  <View className="gap-2 rounded-xl border border-accent/40 bg-accent/10 p-2.5">
                    {runningRuns.map((run) => (
                      <View
                        key={run.id}
                        className="flex-row flex-wrap items-center justify-between gap-2"
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text className="font-t3-semibold text-xs text-foreground">
                            {m(msg("Active flow run"))}
                          </Text>
                          <Text className="text-[11px] text-foreground-muted">
                            {new Date(run.scheduledFor).toLocaleString()}
                          </Text>
                        </View>
                        {canOperate ? (
                          <Button
                            size="compact"
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Stop run"))}
                            onPress={() => handleStopRun(routine.id, run.id)}
                          />
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : latestRun ? (
                  <Text className="text-xs text-foreground-muted">
                    {m(
                      msg`Last run: ${{ status: latestRun.status }} · ${{ time: new Date(latestRun.scheduledFor).toLocaleString() }}`,
                    )}
                  </Text>
                ) : null}

                {entry.steps.length > 0 ? (
                  <View className="gap-1.5">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {m(msg`Flow steps (${{ count: entry.steps.length }})`)}
                    </Text>
                    {entry.steps.slice(0, 8).map((step) => (
                      <View
                        key={step.id}
                        className="gap-1 rounded-lg border border-border-subtle bg-subtle/40 p-2"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text
                            className="min-w-0 flex-1 font-t3-medium text-xs text-foreground"
                            numberOfLines={1}
                          >
                            {nameForAgent(step.agentId)}
                          </Text>
                          <View
                            className={`rounded-full px-2 py-0.5 ${stepStatusBadgeClass(step.status)}`}
                          >
                            <Text
                              className={`font-t3-medium text-[11px] ${stepStatusTextClass(step.status)}`}
                            >
                              {m(STEP_STATUS_LABELS[step.status])}
                            </Text>
                          </View>
                        </View>
                        {step.error ? (
                          <Text className="text-xs text-danger-foreground" numberOfLines={2}>
                            {step.error}
                          </Text>
                        ) : step.output ? (
                          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                            {step.output}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                <View className="gap-2">
                  <Text className="text-xs font-t3-medium text-foreground-muted">
                    {m(msg`Handoff links (${{ count: routineLinks.length }})`)}
                  </Text>
                  {routineLinks.length === 0 ? (
                    <Text className="text-xs text-foreground-muted">
                      {m(msg("No downstream bot handoffs configured for this routine."))}
                    </Text>
                  ) : (
                    routineLinks.map((link) => {
                      const isEditing = editingLinkId === link.id;
                      return (
                        <View
                          key={link.id}
                          className="gap-2 rounded-xl border border-border-subtle p-2.5"
                        >
                          <Text className="font-t3-medium text-xs text-foreground">
                            {`${nameForAgent(link.fromAgentId)} → ${nameForAgent(link.toAgentId)}`}
                          </Text>
                          {isEditing ? (
                            <View className="gap-2">
                              <TextInput
                                value={editInstruction}
                                onChangeText={setEditInstruction}
                                multiline
                                placeholder={m(msg("Handoff instruction (optional)"))}
                                className="min-h-16 rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
                              />
                              <View className="flex-row flex-wrap justify-end gap-1.5">
                                <Button
                                  size="compact"
                                  tone="text"
                                  disabled={busy}
                                  label={m(msg("Cancel"))}
                                  onPress={() => setEditingLinkId(null)}
                                />
                                <Button
                                  size="compact"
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
                                <Text className="text-xs text-foreground-muted">
                                  {link.instruction}
                                </Text>
                              ) : null}
                              {canOperate ? (
                                <View className="flex-row flex-wrap gap-1.5">
                                  <Button
                                    size="compact"
                                    tone="secondary"
                                    disabled={busy}
                                    label={m(msg("Edit instruction"))}
                                    onPress={() => {
                                      setEditingLinkId(link.id);
                                      setEditInstruction(link.instruction);
                                    }}
                                  />
                                  <Button
                                    size="compact"
                                    tone="danger"
                                    disabled={busy}
                                    label={m(msg("Disconnect"))}
                                    onPress={() => handleDisconnect(link)}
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
                  <View className="flex-row flex-wrap gap-1.5">
                    {bots.length > 1 ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        label={isConnecting ? m(msg("Cancel")) : m(msg("Connect handoff"))}
                        onPress={() => openConnectForm(routine.id)}
                      />
                    ) : null}
                    {savedPos ? (
                      <Button
                        size="compact"
                        tone="text"
                        disabled={busy}
                        label={m(msg("Reset layout"))}
                        onPress={() => void handleResetNodePosition(nodeKey)}
                      />
                    ) : (
                      <Button
                        size="compact"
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
                  <View className="gap-2 rounded-xl border border-border bg-subtle/40 p-3">
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {m(msg("From bot"))}
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {bots.map((candidate) => (
                        <Button
                          key={`from:${candidate.id}`}
                          size="compact"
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
                    <Text className="text-xs font-t3-medium text-foreground-muted">
                      {m(msg("To bot"))}
                    </Text>
                    <View className="flex-row flex-wrap gap-1.5">
                      {availableTargets.map((candidate) => (
                        <Button
                          key={`to:${candidate.id}`}
                          size="compact"
                          tone={toAgentDraft === candidate.id ? "primary" : "secondary"}
                          label={candidate.name}
                          onPress={() => setToAgentDraft(candidate.id)}
                        />
                      ))}
                    </View>
                    <TextInput
                      value={connectInstruction}
                      onChangeText={setConnectInstruction}
                      multiline
                      placeholder={m(msg("Handoff instruction (optional)"))}
                      className="min-h-16 rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
                    />
                    <View className="flex-row justify-end gap-1.5">
                      <Button
                        size="compact"
                        tone="primary"
                        disabled={busy || !toAgentDraft || toAgentDraft === fromAgentDraft}
                        label={m(msg("Connect"))}
                        onPress={() => void handleConnect(routine.id)}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            </SettingsSection>
          );
        })
      )}
    </View>
  );
}
