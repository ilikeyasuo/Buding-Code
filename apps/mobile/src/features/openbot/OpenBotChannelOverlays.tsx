import type {
  OpenBotChannelMessage,
  OpenBotChannelTask,
  OpenBotChannelTaskWait,
  OpenBotChannelWorkStep,
} from "@t3tools/contracts";
import * as SecureStore from "expo-secure-store";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { copyTextWithHaptic as copyText } from "../../lib/copyTextWithHaptic";

const CHANNEL_PINS_PREFIX = "t3code.openbot.channel-pins.";
const STORE_OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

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
  readonly tasks: ReadonlyArray<OpenBotChannelTask>;
  readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
  readonly nameOf: (agentId: string | null) => string;
  readonly stopping: boolean;
  readonly onStopTask: (taskId: string) => void;
  readonly onContinueTask?: (taskId: string) => void;
  readonly onJumpToMessage: (messageId: string) => void;
}) {
  const m = useMessages();
  if (!visible) return null;

  const waitByTask = new Map(waits.map((wait) => [wait.taskId, wait]));

  return (
    <Sheet title={m(msg("Queued messages"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 12 }}>
        {tasks.length === 0 ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {m(msg("No queued messages right now."))}
            </Text>
          </View>
        ) : (
          tasks.map((task, index) => {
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
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Jump"))}
                    onPress={() => {
                      onClose();
                      onJumpToMessage(task.requestMessageId);
                    }}
                  />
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
          })
        )}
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
