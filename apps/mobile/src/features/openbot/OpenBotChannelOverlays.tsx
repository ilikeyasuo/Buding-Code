import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotChannelMessage,
  OpenBotChannelTask,
  OpenBotChannelTaskWait,
  OpenBotChannelWorkStep,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotQueueAction,
  OpenBotQueueItem,
  OpenBotSideQuestionTurn,
} from "@t3tools/contracts/openbotRuntime";
import * as SecureStore from "expo-secure-store";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { copyTextWithHaptic as copyText } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

const CHANNEL_PINS_PREFIX = "t3code.openbot.channel-pins.";
const STORE_OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export interface OpenBotOverlayAgent {
  readonly id: string;
  readonly name: string;
}

function pinsStorageKey(environmentId: string, channelId: string): string {
  const safe = `${environmentId}.${channelId}`.replace(/[^a-z0-9._-]/giu, "_");
  return `${CHANNEL_PINS_PREFIX}${safe}`.slice(0, 120);
}

export function loadChannelPinIds(environmentId: string, channelId: string): string[] {
  try {
    const raw = SecureStore.getItem(pinsStorageKey(environmentId, channelId), STORE_OPTIONS);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveChannelPinIds(
  environmentId: string,
  channelId: string,
  ids: readonly string[],
): void {
  try {
    SecureStore.setItem(
      pinsStorageKey(environmentId, channelId),
      JSON.stringify(ids),
      STORE_OPTIONS,
    );
  } catch {}
}

export function OpenBotTurnThinkingModal({
  visible,
  onClose,
  steps,
  commentary,
  nameOf,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly steps: ReadonlyArray<OpenBotChannelWorkStep>;
  readonly commentary: ReadonlyArray<OpenBotChannelMessage>;
  readonly nameOf: (agentId: string | null) => string;
}) {
  const m = useMessages();
  const [expandedErrors, setExpandedErrors] = useState<Readonly<Record<string, boolean>>>({});

  if (!visible) return null;

  const copyAll = () => {
    const lines = [
      ...steps.map(
        (step) =>
          `[${step.status}] ${nameOf(step.agentId)} · ${step.label}${step.error ? `\n  ${step.error}` : ""}`,
      ),
      ...commentary.map((entry) => `${entry.author.name}: ${entry.message.text}`),
    ];
    if (lines.length > 0) void copyText(lines.join("\n"));
  };

  return (
    <Sheet title={m(msg("Turn thinking"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 14 }}>
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs text-foreground-muted">
            {steps.length > 0
              ? m(msg`${{ count: steps.length }} steps`)
              : m(msg("Reasoning & activity timeline"))}
          </Text>
          {steps.length > 0 || commentary.length > 0 ? (
            <Button size="compact" tone="secondary" label={m(msg("Copy"))} onPress={copyAll} />
          ) : null}
        </View>

        {steps.length === 0 && commentary.length === 0 ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {m(msg("No thinking steps recorded for this turn yet."))}
            </Text>
          </View>
        ) : null}

        {steps.map((step, index) => {
          const isLast = index === steps.length - 1;
          const dotClass =
            step.status === "running"
              ? "bg-accent"
              : step.status === "failed"
                ? "bg-danger"
                : "bg-success";
          const showError = expandedErrors[step.id] === true;
          return (
            <View key={step.id} className="flex-row gap-3">
              <View className="w-4 items-center">
                <View className={`mt-1.5 size-2.5 rounded-full ${dotClass}`} />
                {isLast ? null : <View className="mt-1 w-px flex-1 bg-border-subtle" />}
              </View>
              <View className="min-w-0 flex-1 gap-1 pb-3">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="font-t3-medium text-xs text-foreground-muted" numberOfLines={1}>
                    {`${nameOf(step.agentId)} · ${step.kind}`}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {new Date(step.startedAt).toLocaleTimeString()}
                  </Text>
                </View>
                <Text selectable className="text-sm text-foreground">
                  {step.label}
                </Text>
                {step.error ? (
                  <View className="gap-1 pt-1">
                    <Pressable
                      accessibilityRole="button"
                      onPress={() =>
                        setExpandedErrors((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                      }
                    >
                      <Text className="font-t3-medium text-xs text-danger-foreground">
                        {showError ? m(msg("Hide error")) : m(msg("Show error"))}
                      </Text>
                    </Pressable>
                    {showError ? (
                      <View className="rounded-xl bg-surface p-2.5">
                        <Text selectable className="text-xs text-danger-foreground">
                          {step.error}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </View>
          );
        })}

        {commentary.length > 0 ? (
          <View className="gap-2 pt-2">
            <Text className="font-t3-semibold text-xs text-foreground-muted">
              {m(msg("Notes & plan"))}
            </Text>
            {commentary.map((entry) => (
              <View
                key={entry.id}
                className="gap-1 rounded-xl border border-border-subtle bg-screen p-3"
              >
                <Text className="font-t3-medium text-xs text-foreground-muted">
                  {entry.author.name}
                </Text>
                <Text selectable className="text-sm text-foreground">
                  {entry.message.text}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}

export function OpenBotQueuedMessagesModal({
  visible,
  onClose,
  environmentId,
  agents = [],
  tasks,
  waits,
  nameOf,
  stopping,
  onStopTask,
  onContinueTask,
  onJumpToMessage,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly environmentId?: EnvironmentId;
  readonly agents?: ReadonlyArray<OpenBotOverlayAgent>;
  readonly tasks: ReadonlyArray<OpenBotChannelTask>;
  readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
  readonly nameOf: (agentId: string | null) => string;
  readonly stopping: boolean;
  readonly onStopTask: (taskId: string) => void;
  readonly onContinueTask?: (taskId: string) => void;
  readonly onJumpToMessage?: (messageId: string) => void;
}) {
  const m = useMessages();
  const canOperateQueue = useAtomValue(
    serverEnvironment.openbotQueueAction.permissionAtom(environmentId ?? null),
  );
  const runQueueAction = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
  });

  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => agents[0]?.id ?? "");
  const [deliveries, setDeliveries] = useState<ReadonlyArray<OpenBotQueueItem>>([]);
  const [queueBusy, setQueueBusy] = useState(false);
  const [editingDeliveryId, setEditingDeliveryId] = useState<string | null>(null);
  const [editingHoldId, setEditingHoldId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [queueNotice, setQueueNotice] = useState<string | null>(null);

  const effectiveAgentId = agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (agents[0]?.id ?? "");

  const execQueue = async (input: OpenBotQueueAction) => {
    if (!environmentId) return null;
    setQueueBusy(true);
    const res = await runQueueAction({ environmentId, input }).finally(() => setQueueBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Queued messages")), res);
      return null;
    }
    setDeliveries(res.value.snapshot.deliveries);
    return res.value;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the live agent delivery queue when the sheet opens or the selected bot changes
  useEffect(() => {
    if (!visible || !environmentId || !effectiveAgentId) return;
    let active = true;
    void runQueueAction({
      environmentId,
      input: { _tag: "list", agentId: effectiveAgentId },
    }).then((res) => {
      if (active && res._tag === "Success") {
        setDeliveries(res.value.snapshot.deliveries);
      }
    });
    return () => {
      active = false;
    };
  }, [visible, environmentId, effectiveAgentId, runQueueAction]);

  if (!visible) return null;

  const waitByTask = new Map(waits.map((wait) => [wait.taskId, wait]));
  const queuedDeliveries = deliveries.filter((d) => d.status === "queued");

  const startEditDelivery = async (item: OpenBotQueueItem) => {
    const editId = `edit-${Date.now().toString(36)}`;
    const res = await execQueue({
      _tag: "beginEdit",
      agentId: item.agentId,
      deliveryId: item.deliveryId,
      editId,
    });
    if (res) {
      setEditingDeliveryId(item.deliveryId);
      setEditingHoldId(editId);
      setEditText(item.text);
    }
  };

  const saveEditDelivery = async (item: OpenBotQueueItem) => {
    if (!editingHoldId) return;
    const res = await execQueue({
      _tag: "saveEdit",
      agentId: item.agentId,
      deliveryId: item.deliveryId,
      editId: editingHoldId,
      text: editText,
    });
    if (res) {
      setEditingDeliveryId(null);
      setEditingHoldId(null);
      setEditText("");
    }
  };

  const cancelEditDelivery = async (item: OpenBotQueueItem) => {
    if (editingHoldId) {
      await execQueue({
        _tag: "cancelEdit",
        agentId: item.agentId,
        deliveryId: item.deliveryId,
        editId: editingHoldId,
      });
    }
    setEditingDeliveryId(null);
    setEditingHoldId(null);
    setEditText("");
  };

  const reorderDelivery = async (item: OpenBotQueueItem, delta: -1 | 1) => {
    const ids = queuedDeliveries.map((d) => d.deliveryId);
    const index = ids.indexOf(item.deliveryId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= ids.length) return;
    const next = [...ids];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(targetIndex, 0, moved);
    await execQueue({
      _tag: "reorder",
      agentId: item.agentId,
      deliveryIds: next,
      ...(item.taskId !== null ? { taskId: item.taskId } : {}),
    });
  };

  const steerDelivery = async (item: OpenBotQueueItem) => {
    const res = await execQueue({
      _tag: "steer",
      agentId: item.agentId,
      deliveryId: item.deliveryId,
      ...(item.turnId ? { expectedTurnId: item.turnId } : {}),
    });
    if (res && res._tag === "steered") {
      setQueueNotice(m(msg`Steer result: ${{ outcome: res.outcome }}`));
    }
  };

  const promoteDelivery = async (item: OpenBotQueueItem) => {
    const res = await execQueue({
      _tag: "promoteToTask",
      agentId: item.agentId,
      deliveryId: item.deliveryId,
    });
    if (res && res._tag === "promoted") {
      setQueueNotice(m(msg`Promoted to independent task (${{ taskId: res.taskId }})`));
    }
  };

  const cancelDelivery = (item: OpenBotQueueItem) => {
    Dialog.confirm({
      title: m(msg("Cancel queued message?")),
      message: item.text.slice(0, 120),
      confirmText: m(msg("Cancel message")),
      destructive: true,
      onConfirm: () => {
        void execQueue({
          _tag: "cancel",
          agentId: item.agentId,
          deliveryId: item.deliveryId,
        });
      },
    });
  };

  return (
    <Sheet title={m(msg("Queued messages"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 12 }}>
        {environmentId && agents.length > 0 ? (
          <View className="gap-2.5">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="font-t3-semibold text-xs text-foreground-muted">
                {m(msg("Live delivery queue"))}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={queueBusy || !effectiveAgentId}
                label={m(msg("Refresh"))}
                onPress={() => {
                  if (!effectiveAgentId) return;
                  void execQueue({ _tag: "list", agentId: effectiveAgentId });
                }}
              />
            </View>

            {agents.length > 1 ? (
              <View className="flex-row flex-wrap gap-1.5">
                {agents.map((agent) => (
                  <Button
                    key={agent.id}
                    size="compact"
                    tone={effectiveAgentId === agent.id ? "primary" : "secondary"}
                    label={agent.name}
                    onPress={() => {
                      setQueueNotice(null);
                      setEditingDeliveryId(null);
                      setEditingHoldId(null);
                      setSelectedAgentId(agent.id);
                    }}
                  />
                ))}
              </View>
            ) : null}

            {queueNotice ? (
              <Text className="text-xs font-t3-medium text-primary-text">{queueNotice}</Text>
            ) : null}

            {deliveries.length === 0 ? (
              <Text className="text-xs text-foreground-muted">
                {m(msg("No live deliveries queued for this bot."))}
              </Text>
            ) : (
              deliveries.map((item) => {
                const isEditing = editingDeliveryId === item.deliveryId;
                const queuedIndex = queuedDeliveries.findIndex(
                  (d) => d.deliveryId === item.deliveryId,
                );
                const canReorder = item.status === "queued" && queuedDeliveries.length > 1;
                return (
                  <View
                    key={item.deliveryId}
                    className="gap-2 rounded-2xl border border-border-subtle bg-screen p-3"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="font-t3-semibold text-xs text-foreground">
                        {`${nameOf(item.agentId)} · ${item.status}`}
                      </Text>
                      <Text className="text-[11px] text-foreground-muted">
                        {item.editing ? m(msg("Editing (paused)")) : item.senderKind}
                      </Text>
                    </View>

                    {isEditing ? (
                      <View className="gap-2">
                        <TextInput
                          value={editText}
                          onChangeText={setEditText}
                          multiline
                          editable={!queueBusy}
                          className="min-h-16 rounded-xl border border-border bg-sheet px-3 py-2 text-sm text-foreground"
                        />
                        <View className="flex-row flex-wrap gap-2">
                          <Button
                            size="compact"
                            tone="primary"
                            disabled={queueBusy}
                            label={m(msg("Save"))}
                            onPress={() => void saveEditDelivery(item)}
                          />
                          <Button
                            size="compact"
                            tone="secondary"
                            disabled={queueBusy}
                            label={m(msg("Cancel"))}
                            onPress={() => void cancelEditDelivery(item)}
                          />
                        </View>
                      </View>
                    ) : (
                      <>
                        <Text className="text-sm text-foreground" numberOfLines={5}>
                          {item.text}
                        </Text>
                        {canOperateQueue && item.status === "queued" ? (
                          <View className="flex-row flex-wrap gap-1.5">
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={queueBusy}
                              label={m(msg("Edit"))}
                              onPress={() => void startEditDelivery(item)}
                            />
                            {canReorder ? (
                              <>
                                <Button
                                  size="compact"
                                  tone="secondary"
                                  disabled={queueBusy || queuedIndex <= 0}
                                  label={m(msg("Up"))}
                                  onPress={() => void reorderDelivery(item, -1)}
                                />
                                <Button
                                  size="compact"
                                  tone="secondary"
                                  disabled={queueBusy || queuedIndex >= queuedDeliveries.length - 1}
                                  label={m(msg("Down"))}
                                  onPress={() => void reorderDelivery(item, 1)}
                                />
                              </>
                            ) : null}
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={queueBusy}
                              label={m(msg("Steer"))}
                              onPress={() => void steerDelivery(item)}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={queueBusy}
                              label={m(msg("Promote to task"))}
                              onPress={() => void promoteDelivery(item)}
                            />
                            <Button
                              size="compact"
                              tone="danger"
                              disabled={queueBusy}
                              label={m(msg("Cancel"))}
                              onPress={() => cancelDelivery(item)}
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
        ) : null}

        {tasks.length === 0 && (!environmentId || agents.length === 0) ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {m(msg("No queued messages right now."))}
            </Text>
          </View>
        ) : tasks.length > 0 ? (
          <View className="gap-2.5 pt-1">
            <Text className="font-t3-semibold text-xs text-foreground-muted">
              {m(msg("Channel tasks"))}
            </Text>
            {tasks.map((task, index) => {
              const wait = waitByTask.get(task.id);
              const statusLabel =
                task.state === "queued"
                  ? m(msg("Queued"))
                  : task.state === "waiting"
                    ? m(msg("Waiting"))
                    : m(msg("Paused"));
              return (
                <View
                  key={task.id}
                  className="gap-2 rounded-2xl border border-border-subtle bg-screen p-3"
                >
                  <View className="flex-row items-center gap-2">
                    <View className="size-6 items-center justify-center rounded-full bg-surface">
                      <Text className="font-t3-semibold text-xs text-foreground">
                        {String(index + 1)}
                      </Text>
                    </View>
                    <Text className="min-w-0 flex-1 font-t3-semibold text-sm text-foreground">
                      {nameOf(task.ownerAgentId)}
                    </Text>
                    <Text className="text-xs text-foreground-muted">{statusLabel}</Text>
                  </View>
                  <Text className="text-sm text-foreground" numberOfLines={4}>
                    {task.instruction}
                  </Text>
                  {wait ? (
                    <Text className="text-xs text-foreground-muted">
                      {wait.reason === "channel-full"
                        ? m(msg("Waiting for an open slot in this channel"))
                        : wait.reason === "resource"
                          ? m(msg("Waiting for a shared resource"))
                          : m(msg("Waiting for bot to finish current task"))}
                    </Text>
                  ) : null}
                  <View className="flex-row flex-wrap items-center gap-2">
                    {onJumpToMessage ? (
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("Jump"))}
                        onPress={() => {
                          onClose();
                          onJumpToMessage(task.requestMessageId);
                        }}
                      />
                    ) : null}
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Copy"))}
                      onPress={() => void copyText(task.instruction)}
                    />
                    {onContinueTask && task.state === "paused" ? (
                      <Button
                        size="compact"
                        tone="primary"
                        disabled={stopping}
                        label={m(msg("Resume"))}
                        onPress={() => onContinueTask(task.id)}
                      />
                    ) : null}
                    <Button
                      size="compact"
                      tone="danger"
                      disabled={stopping}
                      label={m(msg("Remove"))}
                      onPress={() => onStopTask(task.id)}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}

export function OpenBotSideQuestionModal({
  visible,
  onClose,
  environmentId,
  agents,
  channelId,
  threadId,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly channelId?: string | null;
  readonly threadId?: string | null;
}) {
  const m = useMessages();
  const canAsk = useAtomValue(serverEnvironment.openbotSideQuestion.permissionAtom(environmentId));
  const askSideQuestion = useAtomCommand(serverEnvironment.openbotSideQuestion, {
    reportFailure: false,
  });

  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => agents[0]?.id ?? "");
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<
    ReadonlyArray<OpenBotSideQuestionTurn & { readonly id: string; readonly model: string | null }>
  >([]);
  const [asking, setAsking] = useState(false);

  const effectiveAgentId = agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (agents[0]?.id ?? "");

  if (!visible) return null;

  const handleAsk = async () => {
    const trimmed = question.trim();
    if (!trimmed || !effectiveAgentId || asking) return;
    setAsking(true);
    const res = await askSideQuestion({
      environmentId,
      input: {
        agentId: effectiveAgentId,
        ...(channelId ? { channelId } : {}),
        ...(threadId ? { threadId } : {}),
        question: trimmed,
        ...(turns.length > 0
          ? { earlier: turns.map((t) => ({ question: t.question, answer: t.answer })) }
          : {}),
      },
    }).finally(() => setAsking(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Side question")), res);
      return;
    }
    setTurns((prev) => [
      ...prev,
      {
        id: `sq-${prev.length + 1}-${trimmed.slice(0, 16)}`,
        question: trimmed,
        answer: res.value.answer,
        model: res.value.model,
      },
    ]);
    setQuestion("");
  };

  return (
    <Sheet title={m(msg("Side question"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 12 }}>
        <Text className="text-xs text-foreground-muted">
          {m(
            msg(
              "Ask a quick side question using this conversation's context without adding messages to the thread.",
            ),
          )}
        </Text>

        {agents.length > 1 ? (
          <View className="flex-row flex-wrap gap-1.5">
            {agents.map((agent) => (
              <Button
                key={agent.id}
                size="compact"
                tone={effectiveAgentId === agent.id ? "primary" : "secondary"}
                label={agent.name}
                onPress={() => setSelectedAgentId(agent.id)}
              />
            ))}
          </View>
        ) : null}

        {turns.map((turn) => (
          <View
            key={turn.id}
            className="gap-2 rounded-2xl border border-border-subtle bg-screen p-3"
          >
            <Text className="font-t3-semibold text-xs text-foreground-muted">
              {m(msg("Question"))}
            </Text>
            <Text selectable className="text-sm text-foreground">
              {turn.question}
            </Text>
            <View className="flex-row items-center justify-between gap-2 pt-1">
              <Text className="font-t3-semibold text-xs text-foreground-muted">
                {turn.model ? `${m(msg("Answer"))} · ${turn.model}` : m(msg("Answer"))}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Copy"))}
                onPress={() => void copyText(turn.answer)}
              />
            </View>
            <Text selectable className="text-sm text-foreground">
              {turn.answer}
            </Text>
          </View>
        ))}

        <TextInput
          value={question}
          onChangeText={setQuestion}
          multiline
          editable={canAsk && !asking}
          placeholder={m(msg("Ask a side question…"))}
          className="min-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
        />

        <View className="flex-row items-center justify-between gap-2">
          {turns.length > 0 ? (
            <Button
              size="compact"
              tone="text"
              disabled={asking}
              label={m(msg("Clear"))}
              onPress={() => setTurns([])}
            />
          ) : (
            <View />
          )}
          <Button
            size="compact"
            tone="primary"
            disabled={!canAsk || asking || !question.trim() || !effectiveAgentId}
            label={asking ? m(msg("Asking…")) : m(msg("Ask"))}
            onPress={() => void handleAsk()}
          />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

export function OpenBotChannelPinsModal({
  visible,
  onClose,
  pinnedMessages,
  onJumpToMessage,
  onUnpin,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly pinnedMessages: ReadonlyArray<OpenBotChannelMessage>;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
}) {
  const m = useMessages();
  const [query, setQuery] = useState("");
  if (!visible) return null;

  const trimmed = query.trim().toLocaleLowerCase();
  const visiblePins =
    trimmed.length === 0
      ? pinnedMessages
      : pinnedMessages.filter(
          (entry) =>
            entry.message.text.toLocaleLowerCase().includes(trimmed) ||
            entry.author.name.toLocaleLowerCase().includes(trimmed),
        );

  return (
    <Sheet title={m(msg("Pinned messages"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 12 }}>
        {pinnedMessages.length > 2 ? (
          <TextInput
            accessibilityLabel={m(msg("Filter pinned messages"))}
            placeholder={m(msg("Filter pinned messages…"))}
            value={query}
            onChangeText={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
          />
        ) : null}
        {visiblePins.length === 0 ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {pinnedMessages.length === 0
                ? m(msg("No pinned messages in this channel yet."))
                : m(msg("No pinned messages match your filter."))}
            </Text>
          </View>
        ) : (
          visiblePins.map((entry) => (
            <View
              key={entry.id}
              className="gap-2 rounded-2xl border border-border-subtle bg-screen p-3"
            >
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-t3-semibold text-xs text-foreground-muted">
                  {entry.author.name}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {new Date(entry.message.createdAt).toLocaleString()}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  onClose();
                  onJumpToMessage(entry.id);
                }}
              >
                <Text className="text-sm text-foreground" numberOfLines={4}>
                  {entry.message.text}
                </Text>
              </Pressable>
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Jump"))}
                  onPress={() => {
                    onClose();
                    onJumpToMessage(entry.id);
                  }}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Copy"))}
                  onPress={() => void copyText(entry.message.text)}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={m(msg("Unpin"))}
                  onPress={() => onUnpin(entry.id)}
                />
              </View>
            </View>
          ))
        )}
      </SheetScrollView>
    </Sheet>
  );
}
