import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotAgentTask,
  OpenBotAgentTaskMessage,
} from "@t3tools/contracts/openbotAgentTasks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotAgentTaskAction.permissionAtom(environmentId),
  );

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
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAgentTaskAction,
      {
        environmentId,
        input: { _tag: "threadMessages", agentId: task.agentId, taskId: task.id },
      },
    );
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not load task messages")), outcome, m);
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
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAgentTaskAction,
      {
        environmentId,
        input: {
          _tag: "start",
          agentId: effectiveBotId,
          title: trimmedTitle,
          brief: trimmedBrief,
          origin: "user",
        },
      },
    );
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not start task thread")), outcome, m);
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
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAgentTaskAction,
      {
        environmentId,
        input: { _tag: "message", agentId: task.agentId, taskId: task.id, text },
      },
    );
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not send message")), outcome, m);
      return;
    }
    setReplyDrafts((current) => ({ ...current, [task.id]: "" }));
    await loadMessages(task);
  };

  const handleAction = async (task: OpenBotAgentTask, action: "stop" | "close" | "reopen") => {
    if (!canOperate || busyKey !== null) return;
    setBusyKey(`${action}:${task.id}`);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAgentTaskAction,
      {
        environmentId,
        input: { _tag: action, agentId: task.agentId, taskId: task.id },
      },
    );
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not update task thread")), outcome, m);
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
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openbotAgentTaskAction,
        {
          environmentId,
          input: { _tag: "listArchived", limit: 20 },
        },
      );
      setBusyKey(null);
      if (outcome._tag !== "Success") {
        reportOpenBotFailure(m(msg("Could not load archived tasks")), outcome, m);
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
      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotAgentTaskAction, {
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
      <View
        key={task.id}
        layout={{
          gap: 8,
          paddingLeft: 18,
          paddingRight: 18,
          paddingTop: 12,
          paddingBottom: 12,
        }}
      >
        <Pressable
          onPress={() => {
            const nextId = expanded ? null : task.id;
            setExpandedTaskId(nextId);
            if (nextId !== null) {
              void loadMessages(task);
            }
          }}
        >
          <View layout={{ gap: 4 }}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {task.title}
                </Text>
              </View>
              <Text fontSize={12} color={theme.secondary}>
                {task.state}
              </Text>
            </View>
            <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
              {`${bot?.name ?? task.agentId}${task.progress ? ` · ${task.progress}` : ""}${task.error ? ` · ${task.error}` : ""}`}
            </Text>
          </View>
        </Pressable>

        {canOperate ? (
          <View layout={{ flexDirection: "row", gap: 8 }}>
            {isRunning ? (
              <Button
                compact
                tone="secondary"
                disabled={busyKey !== null}
                label={m(msg("Stop"))}
                onPress={() => void handleAction(task, "stop")}
              />
            ) : null}
            {!isClosed ? (
              <Button
                compact
                tone="secondary"
                disabled={busyKey !== null}
                label={m(msg("Close"))}
                onPress={() => void handleAction(task, "close")}
              />
            ) : (
              <Button
                compact
                tone="secondary"
                disabled={busyKey !== null}
                label={m(msg("Reopen"))}
                onPress={() => void handleAction(task, "reopen")}
              />
            )}
          </View>
        ) : null}

        {expanded ? (
          <View
            layout={{
              gap: 6,
              padding: 10,
              borderWidth: 1,
            }}
            style={{
              background: theme.card,
              borderColor: theme.border,
              cornerRadius: 10,
            }}
          >
            {messages.length === 0 ? (
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("No messages yet."))}
              </Text>
            ) : (
              messages.map((entry) => (
                <View key={entry.id} layout={{ gap: 2 }}>
                  <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                    {entry.role}
                  </Text>
                  <Text fontSize={12} color={theme.secondary}>
                    {entry.text}
                  </Text>
                </View>
              ))
            )}
            {canOperate && !isClosed ? (
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View layout={{ flex: 1 }}>
                  <TextInput
                    defaultValue={reply}
                    placeholder={m(msg("Reply to task thread…"))}
                    layout={{ minHeight: 34 }}
                    onTextChanged={(event) =>
                      setReplyDrafts((current) => ({ ...current, [task.id]: event.text }))
                    }
                  />
                </View>
                <Button
                  compact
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
    <GroupedSection title={m(msg("Agent task threads"))}>
      {tasks.length === 0 ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
          <Text fontSize={14} color={theme.secondary}>
            {snapshot === null
              ? m(msg("Loading task threads…"))
              : m(msg("No active task threads."))}
          </Text>
        </View>
      ) : (
        tasks.map(renderTaskRow)
      )}

      {canOperate && activeBots.length > 0 ? (
        <View
          layout={{
            gap: 8,
            paddingLeft: 18,
            paddingRight: 18,
            paddingTop: 12,
            paddingBottom: 12,
          }}
        >
          {showCreate ? (
            <View layout={{ gap: 8 }}>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {activeBots.map((bot) => (
                  <Button
                    key={bot.id}
                    compact
                    tone={effectiveBotId === bot.id ? "primary" : "secondary"}
                    label={bot.name}
                    onPress={() => setSelectedBotId(bot.id)}
                  />
                ))}
              </View>
              <TextInput
                defaultValue={title}
                placeholder={m(msg("Task title"))}
                layout={{ minHeight: 34 }}
                onTextChanged={(event) => setTitle(event.text)}
              />
              <TextInput
                defaultValue={brief}
                placeholder={m(msg("Task brief"))}
                layout={{ minHeight: 54 }}
                onTextChanged={(event) => setBrief(event.text)}
              />
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busyKey !== null || !title.trim() || !brief.trim()}
                  label={m(msg("Start task"))}
                  onPress={() => void handleStart()}
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Cancel"))}
                  onPress={() => setShowCreate(false)}
                />
              </View>
            </View>
          ) : (
            <Button
              compact
              tone="secondary"
              label={m(msg("New task thread"))}
              onPress={() => setShowCreate(true)}
            />
          )}
        </View>
      ) : null}

      {archivedCount > 0 ? (
        <View>
          <Pressable onPress={() => void handleToggleArchived()}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingLeft: 18,
                paddingRight: 18,
                paddingTop: 12,
                paddingBottom: 12,
              }}
            >
              <Text fontSize={14} color={theme.secondary}>
                {`${m(msg("Archived task threads"))} (${archivedCount})`}
              </Text>
              <Text fontSize={13} color={theme.primaryText}>
                {showArchived ? m(msg("Hide")) : m(msg("Show"))}
              </Text>
            </View>
          </Pressable>
          {showArchived ? archivedTasks.map(renderTaskRow) : null}
        </View>
      ) : null}
    </GroupedSection>
  );
}
