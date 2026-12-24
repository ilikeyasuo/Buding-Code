import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotAgentTask,
  OpenBotAgentTaskMessage,
} from "@t3tools/contracts/openbotAgentTasks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SettingsSection } from "../settings/components/SettingsSection";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotAgentTasks({
  environmentId,
  bots,
  focusTaskId = null,
  focusNonce = 0,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly focusTaskId?: string | null;
  readonly focusNonce?: number;
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotAgentTaskAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAgentTaskAction, {
    label: "agent task thread",
    reportFailure: false,
  });

  const activeBots = bots.filter((bot) => !bot.hiddenAt);
  const botsById = new Map(bots.map((bot) => [bot.id, bot]));

  const [showCreate, setShowCreate] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [messagesByTask, setMessagesByTask] = useState<
    Readonly<Record<string, readonly OpenBotAgentTaskMessage[]>>
  >({});
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [showArchived, setShowArchived] = useState(false);
  const [archivedTasks, setArchivedTasks] = useState<readonly OpenBotAgentTask[]>([]);

  const effectiveBotId =
    selectedBotId && activeBots.some((bot) => bot.id === selectedBotId)
      ? selectedBotId
      : (activeBots[0]?.id ?? "");

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const tasks = snapshot?.tasks ?? [];
  const archivedCount = snapshot?.archivedCount ?? 0;

  const loadMessages = async (task: OpenBotAgentTask) => {
    setBusyKey(`msg:${task.id}`);
    const outcome = await runAction({
      environmentId,
      input: { _tag: "threadMessages", agentId: task.agentId, taskId: task.id },
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not load task messages")), outcome);
      return;
    }
    const result = outcome.value;
    if (result._tag === "messages") {
      setMessagesByTask((current) => ({ ...current, [task.id]: result.messages }));
    }
  };

  const handleStart = async () => {
    const trimmedTitle = title.trim();
    const trimmedBrief = brief.trim();
    if (!canOperate || !effectiveBotId || !trimmedTitle || !trimmedBrief || busyKey !== null) {
      return;
    }
    setBusyKey("start");
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "start",
        agentId: effectiveBotId,
        title: trimmedTitle,
        brief: trimmedBrief,
        origin: "user",
      },
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not start task thread")), outcome);
      return;
    }
    setTitle("");
    setBrief("");
    setShowCreate(false);
  };

  const handleSendReply = async (task: OpenBotAgentTask) => {
    const text = (replyDrafts[task.id] ?? "").trim();
    if (!canOperate || !text || busyKey !== null) return;
    setBusyKey(`reply:${task.id}`);
    const outcome = await runAction({
      environmentId,
      input: { _tag: "message", agentId: task.agentId, taskId: task.id, text },
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not send message")), outcome);
      return;
    }
    setReplyDrafts((current) => ({ ...current, [task.id]: "" }));
    await loadMessages(task);
  };

  const handleAction = async (task: OpenBotAgentTask, action: "stop" | "close" | "reopen") => {
    if (!canOperate || busyKey !== null) return;
    setBusyKey(`${action}:${task.id}`);
    const outcome = await runAction({
      environmentId,
      input: { _tag: action, agentId: task.agentId, taskId: task.id },
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not update task thread")), outcome);
      return;
    }
    if (action === "reopen") {
      setArchivedTasks((current) => current.filter((item) => item.id !== task.id));
    }
  };

  const handleToggleArchived = async () => {
    const next = !showArchived;
    setShowArchived(next);
    if (next) {
      setBusyKey("archived");
      const outcome = await runAction({
        environmentId,
        input: { _tag: "listArchived", limit: 20 },
      });
      setBusyKey(null);
      if (outcome._tag !== "Success") {
        reportOpenBotFailure(m(msg("Could not load archived tasks")), outcome);
      } else if (outcome.value._tag === "archivedPage") {
        setArchivedTasks(outcome.value.tasks);
      }
    }
  };

  const applyFocusTask = useEffectEvent(() => {
    if (!focusTaskId) return;
    const matched =
      tasks.find((task) => task.id === focusTaskId || task.threadId === focusTaskId) ??
      archivedTasks.find((task) => task.id === focusTaskId || task.threadId === focusTaskId);
    if (matched) {
      setExpandedTaskId(matched.id);
      void loadMessages(matched);
      return;
    }
    if (!showArchived && archivedCount > 0) {
      setShowArchived(true);
      void runAction({
        environmentId,
        input: { _tag: "listArchived", limit: 20 },
      }).then((outcome) => {
        if (outcome._tag !== "Success" || outcome.value._tag !== "archivedPage") return;
        const page = outcome.value;
        setArchivedTasks(page.tasks);
        const target = page.tasks.find(
          (task) => task.id === focusTaskId || task.threadId === focusTaskId,
        );
        if (target) {
          setExpandedTaskId(target.id);
          void loadMessages(target);
        }
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expand and load the targeted agent task when opened from mobile conversation search.
  useEffect(() => {
    if (!focusTaskId || focusNonce < 0) return;
    queueMicrotask(() => {
      applyFocusTask();
    });
  }, [focusTaskId, focusNonce]);

  const renderTaskRow = (task: OpenBotAgentTask) => {
    const bot = botsById.get(task.agentId);
    const expanded = expandedTaskId === task.id;
    const messages = messagesByTask[task.id] ?? [];
    const reply = replyDrafts[task.id] ?? "";
    const isRunning = task.state === "running" || task.state === "queued";
    const isClosed = task.state === "closed";

    return (
      <View key={task.id} className="gap-2 border-t border-border-subtle px-4 py-3">
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            const nextId = expanded ? null : task.id;
            setExpandedTaskId(nextId);
            if (nextId !== null) {
              void loadMessages(task);
            }
          }}
          className="gap-1"
        >
          <View className="flex-row items-center justify-between gap-2">
            <Text className="flex-1 font-t3-medium text-sm text-foreground" numberOfLines={1}>
              {task.title}
            </Text>
            <Text className="text-xs text-foreground-muted">{task.state}</Text>
          </View>
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {bot?.name ?? task.agentId}
            {task.progress ? ` · ${task.progress}` : ""}
            {task.error ? ` · ${task.error}` : ""}
          </Text>
        </Pressable>

        {canOperate ? (
          <View className="flex-row flex-wrap gap-2">
            {isRunning ? (
              <Button
                size="compact"
                tone="secondary"
                disabled={busyKey !== null}
                label={m(msg("Stop"))}
                onPress={() => void handleAction(task, "stop")}
              />
            ) : null}
            {!isClosed ? (
              <Button
                size="compact"
                tone="secondary"
                disabled={busyKey !== null}
                label={m(msg("Close"))}
                onPress={() => void handleAction(task, "close")}
              />
            ) : (
              <Button
                size="compact"
                tone="secondary"
                disabled={busyKey !== null}
                label={m(msg("Reopen"))}
                onPress={() => void handleAction(task, "reopen")}
              />
            )}
          </View>
        ) : null}

        {expanded ? (
          <View className="gap-2 rounded-lg border border-border-subtle bg-subtle/40 p-2.5">
            {messages.length === 0 ? (
              <Text className="text-xs text-foreground-muted">{m(msg("No messages yet."))}</Text>
            ) : (
              messages.map((entry) => (
                <View key={entry.id} className="gap-0.5">
                  <Text className="font-t3-medium text-xs text-foreground">{entry.role}</Text>
                  <Text className="text-xs text-foreground-muted">{entry.text}</Text>
                </View>
              ))
            )}
            {canOperate && !isClosed ? (
              <View className="flex-row items-center gap-2 pt-1">
                <TextInput
                  className="flex-1 rounded-md border border-border-subtle bg-background px-2.5 py-1.5 text-xs text-foreground"
                  placeholder={m(msg("Reply to task thread…"))}
                  value={reply}
                  onChangeText={(value) =>
                    setReplyDrafts((current) => ({ ...current, [task.id]: value }))
                  }
                />
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busyKey !== null || !reply.trim()}
                  label={m(msg("Send"))}
                  onPress={() => void handleSendReply(task)}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <SettingsSection title={m(msg("Agent task threads"))}>
      {tasks.length === 0 ? (
        <View className="px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            {snapshot === null
              ? m(msg("Loading task threads…"))
              : m(msg("No active task threads."))}
          </Text>
        </View>
      ) : (
        tasks.map(renderTaskRow)
      )}

      {canOperate && activeBots.length > 0 ? (
        <View className="gap-2 border-t border-border-subtle px-4 py-3">
          {showCreate ? (
            <View className="gap-2">
              <View className="flex-row flex-wrap gap-1.5">
                {activeBots.map((bot) => (
                  <Button
                    key={bot.id}
                    size="compact"
                    tone={effectiveBotId === bot.id ? "primary" : "secondary"}
                    label={bot.name}
                    onPress={() => setSelectedBotId(bot.id)}
                  />
                ))}
              </View>
              <TextInput
                className="rounded-md border border-border-subtle bg-background px-2.5 py-1.5 text-sm text-foreground"
                placeholder={m(msg("Task title"))}
                value={title}
                onChangeText={setTitle}
              />
              <TextInput
                className="rounded-md border border-border-subtle bg-background px-2.5 py-1.5 text-sm text-foreground"
                placeholder={m(msg("Task brief"))}
                multiline
                value={brief}
                onChangeText={setBrief}
              />
              <View className="flex-row gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busyKey !== null || !title.trim() || !brief.trim()}
                  label={m(msg("Start task"))}
                  onPress={() => void handleStart()}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Cancel"))}
                  onPress={() => setShowCreate(false)}
                />
              </View>
            </View>
          ) : (
            <Button
              size="compact"
              tone="secondary"
              icon="plus"
              label={m(msg("New task thread"))}
              onPress={() => setShowCreate(true)}
            />
          )}
        </View>
      ) : null}

      {archivedCount > 0 ? (
        <View className="border-t border-border-subtle">
          <Pressable
            accessibilityRole="button"
            onPress={() => void handleToggleArchived()}
            className="flex-row items-center justify-between px-4 py-3"
          >
            <Text className="text-sm text-foreground-muted">
              {`${m(msg("Archived task threads"))} (${archivedCount})`}
            </Text>
            <Text className="text-xs text-primary-text">
              {showArchived ? m(msg("Hide")) : m(msg("Show"))}
            </Text>
          </Pressable>
          {showArchived ? archivedTasks.map(renderTaskRow) : null}
        </View>
      ) : null}
    </SettingsSection>
  );
}
