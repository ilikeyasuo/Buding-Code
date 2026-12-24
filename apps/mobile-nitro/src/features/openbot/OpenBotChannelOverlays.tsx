import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OpenBotChannelMessage,
  OpenBotChannelTask,
  OpenBotChannelTaskWait,
  OpenBotChannelWorkStep,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotContextAction,
  OpenBotContextResult,
  OpenBotQueueAction,
  OpenBotQueueItem,
  OpenBotSideQuestionTurn,
} from "@t3tools/contracts/openbotRuntime";
import { T3UIKit } from "app-t3uikit";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { renderRoot, Text, TextInput, View, ViewController } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, copyText } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const CHANNEL_PINS_PREFIX = "t3code.openbot.channel-pins.";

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
    const raw = t3Platform().getSecureItem(pinsStorageKey(environmentId, channelId));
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
    t3Platform().setSecureItem(pinsStorageKey(environmentId, channelId), JSON.stringify(ids));
  } catch {}
}

type OverlaySheetState =
  | {
      readonly session: number;
      readonly kind: "thinking";
      readonly steps: ReadonlyArray<OpenBotChannelWorkStep>;
      readonly commentary: ReadonlyArray<OpenBotChannelMessage>;
      readonly nameOf: (agentId: string | null) => string;
    }
  | {
      readonly session: number;
      readonly kind: "queue";
      readonly environmentId?: EnvironmentId;
      readonly agents?: ReadonlyArray<OpenBotOverlayAgent>;
      readonly tasks: ReadonlyArray<OpenBotChannelTask>;
      readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
      readonly nameOf: (agentId: string | null) => string;
      readonly stopping: boolean;
      readonly onStopTask: (taskId: string) => void;
      readonly onContinueTask?: (taskId: string) => void;
      readonly onJumpToMessage?: (messageId: string) => void;
    }
  | {
      readonly session: number;
      readonly kind: "sideQuestion";
      readonly environmentId: EnvironmentId;
      readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
      readonly channelId?: string | null;
      readonly threadId?: string | null;
    }
  | {
      readonly session: number;
      readonly kind: "pins";
      readonly pinnedMessages: ReadonlyArray<OpenBotChannelMessage>;
      readonly onJumpToMessage: (messageId: string) => void;
      readonly onUnpin: (messageId: string) => void;
    }
  | {
      readonly session: number;
      readonly kind: "threadThinking";
      readonly threadRef: ScopedThreadRef;
      readonly botName: string;
    }
  | {
      readonly session: number;
      readonly kind: "memoryChanges";
      readonly environmentId: EnvironmentId;
      readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
    }
  | {
      readonly session: number;
      readonly kind: "contextUsage";
      readonly environmentId: EnvironmentId;
      readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
      readonly channelId?: string | null;
    };

const overlaySheetAtom = Atom.make<OverlaySheetState | null>(null).pipe(Atom.keepAlive);
let overlayController: ViewController | undefined;
let nativeUIKit: T3UIKit | undefined;
let overlaySession = 0;
const uikit = () => (nativeUIKit ??= new T3UIKit());

function dismissOverlaySheet(session: number) {
  if (appAtomRegistry.get(overlaySheetAtom)?.session !== session) return;
  appAtomRegistry.set(overlaySheetAtom, null);
  uikit().dismissSheet();
}

function presentOverlaySheet(title: string, next: OverlaySheetState) {
  appAtomRegistry.set(overlaySheetAtom, next);
  if (overlayController === undefined) {
    overlayController = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <OpenBotChannelOverlayHost />
      </RegistryContext.Provider>,
      overlayController,
    );
  }
  const session = next.session;
  uikit().presentSheet(
    overlayController,
    title,
    "",
    () => {},
    () => {
      if (appAtomRegistry.get(overlaySheetAtom)?.session === session) {
        appAtomRegistry.set(overlaySheetAtom, null);
      }
    },
  );
}

export function openChannelThinkingSheet(input: {
  readonly steps: ReadonlyArray<OpenBotChannelWorkStep>;
  readonly commentary: ReadonlyArray<OpenBotChannelMessage>;
  readonly nameOf: (agentId: string | null) => string;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Turn thinking")), { session, kind: "thinking", ...input });
}

export function openChannelQueueSheet(input: {
  readonly environmentId?: EnvironmentId;
  readonly agents?: ReadonlyArray<OpenBotOverlayAgent>;
  readonly tasks: ReadonlyArray<OpenBotChannelTask>;
  readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
  readonly nameOf: (agentId: string | null) => string;
  readonly stopping: boolean;
  readonly onStopTask: (taskId: string) => void;
  readonly onContinueTask?: (taskId: string) => void;
  readonly onJumpToMessage?: (messageId: string) => void;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Queued messages")), { session, kind: "queue", ...input });
}

export function openSideQuestionSheet(input: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly channelId?: string | null;
  readonly threadId?: string | null;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Side question")), { session, kind: "sideQuestion", ...input });
}

export function openChannelPinsSheet(input: {
  readonly pinnedMessages: ReadonlyArray<OpenBotChannelMessage>;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Pinned messages")), { session, kind: "pins", ...input });
}

export function openThreadTurnThinkingSheet(input: {
  readonly threadRef: ScopedThreadRef;
  readonly botName: string;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Turn thinking")), { session, kind: "threadThinking", ...input });
}

export function openMemoryChangesSheet(input: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Memory changes")), { session, kind: "memoryChanges", ...input });
}

export function openContextUsageSheet(input: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly channelId?: string | null;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Context usage")), { session, kind: "contextUsage", ...input });
}

function OpenBotChannelOverlayHost() {
  const state = useAtomValue(overlaySheetAtom);
  if (state === null) return null;
  const close = () => dismissOverlaySheet(state.session);
  if (state.kind === "thinking") {
    return (
      <ThinkingSheetContent
        key={state.session}
        steps={state.steps}
        commentary={state.commentary}
        nameOf={state.nameOf}
      />
    );
  }
  if (state.kind === "sideQuestion") {
    return (
      <SideQuestionSheetContent
        key={state.session}
        environmentId={state.environmentId}
        agents={state.agents}
        channelId={state.channelId}
        threadId={state.threadId}
      />
    );
  }
  if (state.kind === "queue") {
    return (
      <QueueSheetContent
        key={state.session}
        environmentId={state.environmentId}
        agents={state.agents ?? []}
        tasks={state.tasks}
        waits={state.waits}
        nameOf={state.nameOf}
        stopping={state.stopping}
        onStopTask={(id) => {
          state.onStopTask(id);
          close();
        }}
        {...(state.onContinueTask
          ? {
              onContinueTask: (id: string) => {
                state.onContinueTask!(id);
                close();
              },
            }
          : {})}
        {...(state.onJumpToMessage
          ? {
              onJumpToMessage: (id: string) => {
                close();
                state.onJumpToMessage!(id);
              },
            }
          : {})}
      />
    );
  }
  if (state.kind === "threadThinking") {
    return (
      <ThreadThinkingSheetContent
        key={state.session}
        threadRef={state.threadRef}
        botName={state.botName}
      />
    );
  }
  if (state.kind === "memoryChanges") {
    return (
      <MemoryChangesSheetContent
        key={state.session}
        environmentId={state.environmentId}
        agents={state.agents}
      />
    );
  }
  if (state.kind === "contextUsage") {
    return (
      <ContextUsageSheetContent
        key={state.session}
        environmentId={state.environmentId}
        agents={state.agents}
        channelId={state.channelId}
      />
    );
  }
  return (
    <PinsSheetContent
      key={state.session}
      pinnedMessages={state.pinnedMessages}
      onJumpToMessage={(id) => {
        close();
        state.onJumpToMessage(id);
      }}
      onUnpin={(id) => {
        state.onUnpin(id);
        close();
      }}
    />
  );
}

function ThinkingSheetContent(props: {
  readonly steps: ReadonlyArray<OpenBotChannelWorkStep>;
  readonly commentary: ReadonlyArray<OpenBotChannelMessage>;
  readonly nameOf: (agentId: string | null) => string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [expandedErrors, setExpandedErrors] = useState<Readonly<Record<string, boolean>>>({});

  const copyAll = () => {
    const lines = [
      ...props.steps.map(
        (step) =>
          `[${step.status}] ${props.nameOf(step.agentId)} · ${step.label}${step.error ? `\n  ${step.error}` : ""}`,
      ),
      ...props.commentary.map((entry) => `${entry.author.name}: ${entry.message.text}`),
    ];
    if (lines.length > 0) copyText(lines.join("\n"));
  };

  return (
    <ScrollPage
      lazy
      gap={14}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text fontSize={12} color={theme.secondary}>
          {props.steps.length > 0
            ? m(msg`${{ count: props.steps.length }} steps`)
            : m(msg("Reasoning & activity timeline"))}
        </Text>
        {props.steps.length > 0 || props.commentary.length > 0 ? (
          <Button compact tone="secondary" label={m(msg("Copy"))} onPress={copyAll} />
        ) : null}
      </View>

      {props.steps.length === 0 && props.commentary.length === 0 ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("No thinking steps recorded for this turn yet."))}
        </Text>
      ) : null}

      {props.steps.map((step, index) => {
        const isLast = index === props.steps.length - 1;
        const dotColor =
          step.status === "running"
            ? theme.primary
            : step.status === "failed"
              ? theme.danger
              : "#22c55e";
        const showError = expandedErrors[step.id] === true;
        return (
          <View key={step.id} layout={{ flexDirection: "row", gap: 10 }}>
            <View layout={{ width: 14, alignItems: "center" }}>
              <View
                layout={{ width: 8, height: 8, marginTop: 5 }}
                style={{ background: dotColor, cornerRadius: 4 }}
              />
              {isLast ? null : (
                <View
                  layout={{ width: 1, flex: 1, marginTop: 4 }}
                  style={{ background: theme.border }}
                />
              )}
            </View>
            <View layout={{ flex: 1, gap: 4, paddingBottom: 10 }}>
              <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                <Text fontSize={12} fontWeight="medium" color={theme.secondary} numberOfLines={1}>
                  {`${props.nameOf(step.agentId)} · ${step.kind}`}
                </Text>
                <Text fontSize={11} color={theme.muted}>
                  {new Date(step.startedAt).toLocaleTimeString()}
                </Text>
              </View>
              <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                {step.label}
              </Text>
              {step.error ? (
                <View layout={{ gap: 6, paddingTop: 2 }}>
                  <Pressable
                    onPress={() =>
                      setExpandedErrors((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                    }
                  >
                    <Text fontSize={12} fontWeight="medium" color={theme.danger}>
                      {showError ? m(msg("Hide error")) : m(msg("Show error"))}
                    </Text>
                  </Pressable>
                  {showError ? (
                    <View
                      layout={{ padding: 10 }}
                      style={{ background: theme.subtle, cornerRadius: 10 }}
                    >
                      <Text fontSize={12} color={theme.danger} numberOfLines={0}>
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

      {props.commentary.length > 0 ? (
        <View layout={{ gap: 8, paddingTop: 6 }}>
          <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
            {m(msg("Notes & plan"))}
          </Text>
          {props.commentary.map((entry) => (
            <View
              key={entry.id}
              layout={{ gap: 4, padding: 12, borderWidth: 1 }}
              style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 12 }}
            >
              <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                {entry.author.name}
              </Text>
              <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
                {entry.message.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollPage>
  );
}

function QueueSheetContent(props: {
  readonly environmentId?: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly tasks: ReadonlyArray<OpenBotChannelTask>;
  readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
  readonly nameOf: (agentId: string | null) => string;
  readonly stopping: boolean;
  readonly onStopTask: (taskId: string) => void;
  readonly onContinueTask?: (taskId: string) => void;
  readonly onJumpToMessage?: (messageId: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const canOperateQueue = useAtomValue(
    serverEnvironment.openbotQueueAction.permissionAtom(props.environmentId ?? null),
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => props.agents[0]?.id ?? "");
  const [deliveries, setDeliveries] = useState<ReadonlyArray<OpenBotQueueItem>>([]);
  const [queueBusy, setQueueBusy] = useState(false);
  const [editingDeliveryId, setEditingDeliveryId] = useState<string | null>(null);
  const [editingHoldId, setEditingHoldId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editRev, setEditRev] = useState(0);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);

  const effectiveAgentId = props.agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (props.agents[0]?.id ?? "");

  const execQueue = async (input: OpenBotQueueAction) => {
    if (!props.environmentId) return null;
    setQueueBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotQueueAction, {
      environmentId: props.environmentId,
      input,
    }).finally(() => setQueueBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Queued messages")), res, m);
      return null;
    }
    setDeliveries(res.value.snapshot.deliveries);
    return res.value;
  };

  useEffect(() => {
    if (!props.environmentId || !effectiveAgentId) return;
    let active = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotQueueAction, {
      environmentId: props.environmentId,
      input: { _tag: "list", agentId: effectiveAgentId },
    }).then((res) => {
      if (active && res._tag === "Success") {
        setDeliveries(res.value.snapshot.deliveries);
      }
    });
    return () => {
      active = false;
    };
  }, [props.environmentId, effectiveAgentId]);

  const waitByTask = new Map(props.waits.map((wait) => [wait.taskId, wait]));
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
      setEditRev((rev) => rev + 1);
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

  const cancelDelivery = async (item: OpenBotQueueItem) => {
    const confirmed = await confirmAlert({
      title: m(msg("Cancel queued message?")),
      message: item.text.slice(0, 120),
      confirmTitle: m(msg("Cancel message")),
      destructive: true,
    });
    if (!confirmed) return;
    await execQueue({
      _tag: "cancel",
      agentId: item.agentId,
      deliveryId: item.deliveryId,
    });
  };

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {props.environmentId && props.agents.length > 0 ? (
        <View layout={{ gap: 10 }}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
              {m(msg("Live delivery queue"))}
            </Text>
            <Button
              compact
              tone="secondary"
              disabled={queueBusy || !effectiveAgentId}
              label={m(msg("Refresh"))}
              onPress={() => {
                if (!effectiveAgentId) return;
                void execQueue({ _tag: "list", agentId: effectiveAgentId });
              }}
            />
          </View>

          {props.agents.length > 1 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {props.agents.map((agent) => (
                <Button
                  key={agent.id}
                  compact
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
            <Text fontSize={12} fontWeight="medium" color={theme.primary}>
              {queueNotice}
            </Text>
          ) : null}

          {deliveries.length === 0 ? (
            <Text fontSize={13} color={theme.secondary}>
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
                    <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                      {`${props.nameOf(item.agentId)} · ${item.status}`}
                    </Text>
                    <Text fontSize={11} color={theme.secondary}>
                      {item.editing ? m(msg("Editing (paused)")) : item.senderKind}
                    </Text>
                  </View>

                  {isEditing ? (
                    <View layout={{ gap: 8 }}>
                      <View
                        layout={{ padding: 10 }}
                        style={{ background: theme.subtle, cornerRadius: 10 }}
                      >
                        <TextInput
                          key={`q-edit-${editRev}`}
                          defaultValue={editText}
                          multiline
                          onTextChanged={(e) => setEditText(e.text)}
                          layout={{ minHeight: 56 }}
                        />
                      </View>
                      <View layout={{ flexDirection: "row", gap: 8 }}>
                        <Button
                          compact
                          tone="primary"
                          disabled={queueBusy}
                          label={m(msg("Save"))}
                          onPress={() => void saveEditDelivery(item)}
                        />
                        <Button
                          compact
                          tone="secondary"
                          disabled={queueBusy}
                          label={m(msg("Cancel"))}
                          onPress={() => void cancelEditDelivery(item)}
                        />
                      </View>
                    </View>
                  ) : (
                    <>
                      <Text fontSize={14} color={theme.foreground} numberOfLines={5}>
                        {item.text}
                      </Text>
                      {canOperateQueue && item.status === "queued" ? (
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          <Button
                            compact
                            tone="secondary"
                            disabled={queueBusy}
                            label={m(msg("Edit"))}
                            onPress={() => void startEditDelivery(item)}
                          />
                          {canReorder ? (
                            <>
                              <Button
                                compact
                                tone="secondary"
                                disabled={queueBusy || queuedIndex <= 0}
                                label={m(msg("Up"))}
                                onPress={() => void reorderDelivery(item, -1)}
                              />
                              <Button
                                compact
                                tone="secondary"
                                disabled={queueBusy || queuedIndex >= queuedDeliveries.length - 1}
                                label={m(msg("Down"))}
                                onPress={() => void reorderDelivery(item, 1)}
                              />
                            </>
                          ) : null}
                          <Button
                            compact
                            tone="secondary"
                            disabled={queueBusy}
                            label={m(msg("Steer"))}
                            onPress={() => void steerDelivery(item)}
                          />
                          <Button
                            compact
                            tone="secondary"
                            disabled={queueBusy}
                            label={m(msg("Promote to task"))}
                            onPress={() => void promoteDelivery(item)}
                          />
                          <Button
                            compact
                            tone="danger"
                            disabled={queueBusy}
                            label={m(msg("Cancel"))}
                            onPress={() => void cancelDelivery(item)}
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

      {props.tasks.length === 0 && (!props.environmentId || props.agents.length === 0) ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("No queued messages right now."))}
        </Text>
      ) : props.tasks.length > 0 ? (
        <View layout={{ gap: 10 }}>
          <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
            {m(msg("Channel tasks"))}
          </Text>
          {props.tasks.map((task, index) => {
            const wait = waitByTask.get(task.id);
            const statusLabel =
              task.state === "queued"
                ? m(msg("Queued"))
                : task.state === "waiting"
                  ? m(msg("Waiting"))
                  : task.state === "paused"
                    ? m(msg("Paused"))
                    : String(task.state ?? "");
            return (
              <View
                key={task.id}
                layout={{ gap: 8, padding: 12, borderWidth: 1 }}
                style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View
                    layout={{
                      width: 22,
                      height: 22,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                    style={{ background: theme.subtle, cornerRadius: 11 }}
                  >
                    <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                      {String(index + 1)}
                    </Text>
                  </View>
                  <Text
                    fontSize={14}
                    fontWeight="semibold"
                    color={theme.foreground}
                    layout={{ flex: 1 }}
                  >
                    {props.nameOf(task.ownerAgentId)}
                  </Text>
                  <Text fontSize={12} color={theme.secondary}>
                    {statusLabel}
                  </Text>
                </View>
                <Text fontSize={14} color={theme.foreground} numberOfLines={4}>
                  {task.instruction}
                </Text>
                {wait ? (
                  <Text fontSize={12} color={theme.secondary}>
                    {wait.reason === "channel-full"
                      ? m(msg("Waiting for an open slot in this channel"))
                      : wait.reason === "resource"
                        ? m(msg("Waiting for a shared resource"))
                        : wait.reason === "agent-busy" || wait.reason === "agent-working"
                          ? m(msg("Waiting for bot to finish current task"))
                          : String(wait.reason ?? "")}
                  </Text>
                ) : null}
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {props.onJumpToMessage ? (
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Jump"))}
                      onPress={() => props.onJumpToMessage!(task.requestMessageId)}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Copy"))}
                    onPress={() => copyText(task.instruction)}
                  />
                  {props.onContinueTask && task.state === "paused" ? (
                    <Button
                      compact
                      tone="primary"
                      disabled={props.stopping}
                      label={m(msg("Resume"))}
                      onPress={() => props.onContinueTask!(task.id)}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="danger"
                    disabled={props.stopping}
                    label={m(msg("Remove"))}
                    onPress={() => props.onStopTask(task.id)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </ScrollPage>
  );
}

function SideQuestionSheetContent(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly channelId?: string | null;
  readonly threadId?: string | null;
}) {
  const m = useMessages();
  const theme = useTheme();
  const canAsk = useAtomValue(
    serverEnvironment.openbotSideQuestion.permissionAtom(props.environmentId),
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => props.agents[0]?.id ?? "");
  const [question, setQuestion] = useState("");
  const [inputRev, setInputRev] = useState(0);
  const [turns, setTurns] = useState<
    ReadonlyArray<OpenBotSideQuestionTurn & { readonly id: string; readonly model: string | null }>
  >([]);
  const [asking, setAsking] = useState(false);

  const effectiveAgentId = props.agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (props.agents[0]?.id ?? "");

  const handleAsk = async () => {
    const trimmed = question.trim();
    if (!trimmed || !effectiveAgentId || asking) return;
    setAsking(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotSideQuestion, {
      environmentId: props.environmentId,
      input: {
        agentId: effectiveAgentId,
        ...(props.channelId ? { channelId: props.channelId } : {}),
        ...(props.threadId ? { threadId: props.threadId } : {}),
        question: trimmed,
        ...(turns.length > 0
          ? { earlier: turns.map((t) => ({ question: t.question, answer: t.answer })) }
          : {}),
      },
    }).finally(() => setAsking(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Side question")), res, m);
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
    setInputRev((rev) => rev + 1);
  };

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {m(
          msg(
            "Ask a quick side question using this conversation's context without adding messages to the thread.",
          ),
        )}
      </Text>

      {props.agents.length > 1 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {props.agents.map((agent) => (
            <Button
              key={agent.id}
              compact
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
          layout={{ gap: 6, padding: 12, borderWidth: 1 }}
          style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
        >
          <Text fontSize={11} fontWeight="semibold" color={theme.secondary}>
            {m(msg("Question"))}
          </Text>
          <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
            {turn.question}
          </Text>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              paddingTop: 4,
            }}
          >
            <Text fontSize={11} fontWeight="semibold" color={theme.secondary}>
              {turn.model ? `${m(msg("Answer"))} · ${turn.model}` : m(msg("Answer"))}
            </Text>
            <Button
              compact
              tone="secondary"
              label={m(msg("Copy"))}
              onPress={() => copyText(turn.answer)}
            />
          </View>
          <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
            {turn.answer}
          </Text>
        </View>
      ))}

      <View
        layout={{ padding: 10, borderWidth: 1 }}
        style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 12 }}
      >
        <TextInput
          key={`sq-input-${inputRev}`}
          defaultValue={question}
          multiline
          placeholder={m(msg("Ask a side question…"))}
          onTextChanged={(e) => setQuestion(e.text)}
          layout={{ minHeight: 60 }}
        />
      </View>

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        {turns.length > 0 ? (
          <Button
            compact
            tone="text"
            disabled={asking}
            label={m(msg("Clear"))}
            onPress={() => setTurns([])}
          />
        ) : (
          <View />
        )}
        <Button
          compact
          tone="primary"
          disabled={!canAsk || asking || !question.trim() || !effectiveAgentId}
          label={asking ? m(msg("Asking…")) : m(msg("Ask"))}
          onPress={() => void handleAsk()}
        />
      </View>
    </ScrollPage>
  );
}

function PinsSheetContent(props: {
  readonly pinnedMessages: ReadonlyArray<OpenBotChannelMessage>;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const trimmed = query.trim().toLocaleLowerCase();
  const visiblePins =
    trimmed.length === 0
      ? props.pinnedMessages
      : props.pinnedMessages.filter(
          (entry) =>
            entry.message.text.toLocaleLowerCase().includes(trimmed) ||
            entry.author.name.toLocaleLowerCase().includes(trimmed),
        );

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {props.pinnedMessages.length > 2 ? (
        <View layout={{ padding: 10 }} style={{ background: theme.screen, cornerRadius: 12 }}>
          <TextInput
            defaultValue={query}
            placeholder={m(msg("Filter pinned messages…"))}
            onTextChanged={(event) => setQuery(event.text)}
            layout={{ minHeight: 28 }}
          />
        </View>
      ) : null}
      {visiblePins.length === 0 ? (
        <Text fontSize={14} color={theme.secondary}>
          {props.pinnedMessages.length === 0
            ? m(msg("No pinned messages in this channel yet."))
            : m(msg("No pinned messages match your filter."))}
        </Text>
      ) : (
        visiblePins.map((entry) => (
          <View
            key={entry.id}
            layout={{ gap: 8, padding: 12, borderWidth: 1 }}
            style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
          >
            <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.secondary}>
                {entry.author.name}
              </Text>
              <Text fontSize={11} color={theme.muted}>
                {new Date(entry.message.createdAt).toLocaleString()}
              </Text>
            </View>
            <Pressable onPress={() => props.onJumpToMessage(entry.id)}>
              <Text fontSize={14} color={theme.foreground} numberOfLines={4}>
                {entry.message.text}
              </Text>
            </Pressable>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone="secondary"
                label={m(msg("Jump"))}
                onPress={() => props.onJumpToMessage(entry.id)}
              />
              <Button
                compact
                tone="secondary"
                label={m(msg("Copy"))}
                onPress={() => copyText(entry.message.text)}
              />
              <Button
                compact
                tone="text"
                label={m(msg("Unpin"))}
                onPress={() => props.onUnpin(entry.id)}
              />
            </View>
          </View>
        ))
      )}
    </ScrollPage>
  );
}

function ThreadThinkingSheetContent(props: {
  readonly threadRef: ScopedThreadRef;
  readonly botName: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const visibleItems = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(props.threadRef));
  const [expandedErrors, setExpandedErrors] = useState<Readonly<Record<string, boolean>>>({});

  const steps = visibleItems
    .filter(({ item }) => item.type !== "user_message" && item.type !== "assistant_message")
    .slice(-40)
    .map(({ item }) => {
      let label: string = item.type;
      let detail = "";
      let error: string | undefined;
      let isThought = false;
      if (item.type === "reasoning") {
        isThought = true;
        label = item.text.trim() || m(msg("Thinking…"));
      } else if (item.type === "proposed_plan") {
        isThought = true;
        label = item.markdown.trim() || m(msg("Proposed plan"));
      } else if (item.type === "command_execution") {
        label = item.description?.trim() || item.input;
        if (item.outputIndicatesFailure && item.output) error = item.output;
      } else if (item.type === "file_change") {
        label = item.operation ? `${item.operation} ${item.fileName}` : item.fileName;
      } else if (item.type === "file_search") {
        label = item.pattern ? `Search: ${item.pattern}` : m(msg("File search"));
      } else if (item.type === "web_search") {
        label = item.patterns?.length ? `Web: ${item.patterns.join(", ")}` : m(msg("Web search"));
      } else if (item.type === "dynamic_tool") {
        label = item.toolName ?? item.type;
        if (item.status === "failed" && typeof item.output === "string" && item.output.length > 0) {
          error = item.output;
        }
      } else if (item.type === "todo_list") {
        label = item.explanation || m(msg`${{ count: item.steps.length }} plan steps`);
        detail = item.steps.map((step) => `• [${step.status}] ${step.text}`).join("\n");
      }
      return {
        id: item.id,
        kind: item.type,
        status: item.status,
        label,
        detail,
        error,
        isThought,
        at: item.startedAt,
      };
    });

  const copyAll = () => {
    const lines = steps.map(
      (step) => `[${step.kind}:${step.status}] ${step.label}${step.error ? `\n${step.error}` : ""}`,
    );
    if (lines.length > 0) copyText(lines.join("\n"));
  };

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text fontSize={12} color={theme.secondary}>
          {`${props.botName} · ${m(msg`${{ count: steps.length }} steps`)}`}
        </Text>
        {steps.length > 0 ? (
          <Button compact tone="secondary" label={m(msg("Copy"))} onPress={copyAll} />
        ) : null}
      </View>

      {steps.length === 0 ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("No thinking or tool steps recorded in this conversation yet."))}
        </Text>
      ) : (
        steps.map((step, index) => {
          const isLast = index === steps.length - 1;
          const dotColor =
            step.status === "running" || step.status === "pending"
              ? theme.primary
              : step.status === "failed"
                ? theme.danger
                : "#22c55e";
          const showError = expandedErrors[step.id] === true;
          return (
            <View key={step.id} layout={{ flexDirection: "row", gap: 10 }}>
              <View layout={{ width: 14, alignItems: "center" }}>
                <View
                  layout={{
                    width: step.isThought ? 9 : 7,
                    height: step.isThought ? 9 : 7,
                    marginTop: 5,
                  }}
                  style={{ background: dotColor, cornerRadius: 5 }}
                />
                {isLast ? null : (
                  <View
                    layout={{ width: 1, flex: 1, marginTop: 4 }}
                    style={{ background: theme.border }}
                  />
                )}
              </View>
              <View layout={{ flex: 1, gap: 4, paddingBottom: 10 }}>
                <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                  <Text fontSize={11} fontWeight="medium" color={theme.secondary} numberOfLines={1}>
                    {`${step.kind} · ${step.status}`}
                  </Text>
                  {step.at ? (
                    <Text fontSize={11} color={theme.muted}>
                      {new Date(DateTime.toEpochMillis(step.at)).toLocaleTimeString()}
                    </Text>
                  ) : null}
                </View>
                <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
                  {step.label}
                </Text>
                {step.detail ? (
                  <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                    {step.detail}
                  </Text>
                ) : null}
                {step.error ? (
                  <View layout={{ gap: 4 }}>
                    <Pressable
                      onPress={() =>
                        setExpandedErrors((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                      }
                    >
                      <Text fontSize={12} fontWeight="medium" color={theme.danger}>
                        {showError ? m(msg("Hide error")) : m(msg("Show error"))}
                      </Text>
                    </Pressable>
                    {showError ? (
                      <View
                        layout={{ padding: 8 }}
                        style={{ background: theme.subtle, cornerRadius: 8 }}
                      >
                        <Text fontSize={11} color={theme.danger} numberOfLines={0}>
                          {step.error}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            </View>
          );
        })
      )}
    </ScrollPage>
  );
}

function MemoryChangesSheetContent(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => props.agents[0]?.id ?? "");
  const effectiveAgentId = props.agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (props.agents[0]?.id ?? "");

  const memoriesResult = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({
      environmentId: props.environmentId,
      input: { botId: effectiveAgentId },
    }),
  );
  const snapshot = AsyncResult.getOrElse(memoriesResult, () => null);
  const activeMemories = snapshot?.memories ?? [];
  const archivedMemories = snapshot?.archivedMemories ?? [];
  const combined = [
    ...activeMemories.map((mem) => ({
      id: mem.id,
      action: mem.inclusion === "essential" ? m(msg("Saved (always included)")) : m(msg("Saved")),
      tone: "saved" as const,
      text: mem.text,
      updatedAt: mem.updatedAt,
    })),
    ...archivedMemories.map((mem) => ({
      id: `archived:${mem.id}`,
      action: m(msg("Archived")),
      tone: "archived" as const,
      text: mem.text,
      updatedAt: mem.updatedAt,
    })),
  ].toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {props.agents.length > 1 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {props.agents.map((agent) => (
            <Button
              key={agent.id}
              compact
              tone={effectiveAgentId === agent.id ? "primary" : "secondary"}
              label={agent.name}
              onPress={() => setSelectedAgentId(agent.id)}
            />
          ))}
        </View>
      ) : null}

      <Text fontSize={12} color={theme.secondary}>
        {m(
          msg`${{ active: activeMemories.length }} active · ${{ archived: archivedMemories.length }} archived`,
        )}
      </Text>

      {combined.length === 0 ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("No memory entries recorded for this bot yet."))}
        </Text>
      ) : (
        combined.map((entry) => (
          <View
            key={entry.id}
            layout={{ gap: 6, padding: 12, borderWidth: 1 }}
            style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 12 }}
          >
            <View layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text
                fontSize={11}
                fontWeight="semibold"
                color={entry.tone === "saved" ? theme.primary : theme.secondary}
              >
                {entry.action}
              </Text>
              <Text fontSize={11} color={theme.muted}>
                {new Date(entry.updatedAt).toLocaleString()}
              </Text>
            </View>
            <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
              {entry.text}
            </Text>
            <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Button
                compact
                tone="text"
                label={m(msg("Copy"))}
                onPress={() => copyText(entry.text)}
              />
            </View>
          </View>
        ))
      )}
    </ScrollPage>
  );
}

const CACHE_EXPIRY_PRESETS = [
  { ms: 60_000, label: msg("1m") },
  { ms: 300_000, label: msg("5m") },
  { ms: 900_000, label: msg("15m") },
  { ms: 1_800_000, label: msg("30m") },
] as const;

function ContextUsageSheetContent(props: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly channelId?: string | null;
}) {
  const m = useMessages();
  const theme = useTheme();
  const canOperate = useAtomValue(
    serverEnvironment.openbotContextAction.permissionAtom(props.environmentId),
  );
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => props.agents[0]?.id ?? "");
  const effectiveAgentId = props.agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (props.agents[0]?.id ?? "");
  const [result, setResult] = useState<OpenBotContextResult | null>(null);
  const [busy, setBusy] = useState(false);

  const exec = async (input: OpenBotContextAction) => {
    setBusy(true);
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotContextAction, {
      environmentId: props.environmentId,
      input,
    }).finally(() => setBusy(false));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Context usage")), outcome, m);
      return;
    }
    setResult(outcome.value);
  };

  useEffect(() => {
    if (!effectiveAgentId) return;
    let active = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotContextAction, {
      environmentId: props.environmentId,
      input: {
        _tag: "status",
        agentId: effectiveAgentId,
        ...(props.channelId ? { channelId: props.channelId } : {}),
      },
    }).then((outcome) => {
      if (active && outcome._tag === "Success") setResult(outcome.value);
    });
    return () => {
      active = false;
    };
  }, [props.environmentId, effectiveAgentId, props.channelId]);

  const state = result?.state ?? null;
  const share =
    state && state.usedTokens !== null && state.windowTokens !== null && state.windowTokens > 0
      ? Math.min(1, Math.max(0, state.usedTokens / state.windowTokens))
      : null;
  const barColor =
    share === null
      ? theme.primary
      : share >= 0.9
        ? theme.danger
        : share >= 0.75
          ? theme.warning
          : theme.primary;

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {props.agents.length > 1 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {props.agents.map((agent) => (
            <Button
              key={agent.id}
              compact
              tone={effectiveAgentId === agent.id ? "primary" : "secondary"}
              label={agent.name}
              onPress={() => setSelectedAgentId(agent.id)}
            />
          ))}
        </View>
      ) : null}

      {state ? (
        <View
          layout={{ gap: 10, padding: 14, borderWidth: 1 }}
          style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
        >
          {share !== null ? (
            <>
              <Text fontSize={22} fontWeight="semibold" color={barColor}>
                {m(msg`${{ percent: Math.round(share * 100) }}% context used`)}
              </Text>
              <View
                layout={{ height: 10, overflow: "hidden", flexDirection: "row" }}
                style={{ background: theme.subtle, cornerRadius: 5 }}
              >
                <View
                  layout={{ flex: Math.max(0.01, share) }}
                  style={{ background: barColor, cornerRadius: 5 }}
                />
                {share < 1 ? <View layout={{ flex: 1 - share }} /> : null}
              </View>
              <Text fontSize={12} color={theme.secondary}>
                {m(
                  msg`${{ used: state.usedTokens!.toLocaleString() }} / ${{ total: state.windowTokens!.toLocaleString() }} tokens`,
                )}
              </Text>
            </>
          ) : (
            <Text fontSize={13} color={theme.secondary}>
              {m(msg`Compaction status: ${{ status: state.compactionStatus }}`)}
            </Text>
          )}

          <Text fontSize={12} color={theme.secondary}>
            {m(msg`Auto-compact at ${{ percent: Math.round(state.autoCompactAt * 100) }}%`)}
          </Text>

          {state.lastCompactedAt ? (
            <Text fontSize={12} color={theme.secondary}>
              {m(
                msg`Last compacted: ${{ time: new Date(state.lastCompactedAt).toLocaleString() }}${{ trigger: state.lastCompactionTrigger ? ` (${state.lastCompactionTrigger})` : "" }}`,
              )}
            </Text>
          ) : null}

          {state.cacheExpiryAt ? (
            <Text fontSize={12} color={theme.secondary}>
              {m(
                msg`Cache expires: ${{ time: new Date(state.cacheExpiryAt).toLocaleTimeString() }}`,
              )}
            </Text>
          ) : null}

          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 4 }}>
            <Button
              compact
              tone="secondary"
              disabled={!canOperate || busy || !effectiveAgentId}
              label={m(msg("Refresh"))}
              onPress={() =>
                void exec({
                  _tag: "status",
                  agentId: effectiveAgentId,
                  ...(props.channelId ? { channelId: props.channelId } : {}),
                })
              }
            />
            <Button
              compact
              tone="primary"
              disabled={!canOperate || busy || !effectiveAgentId}
              label={m(msg("Compact context"))}
              onPress={() =>
                void exec({
                  _tag: "compact",
                  agentId: effectiveAgentId,
                  ...(props.channelId ? { channelId: props.channelId } : {}),
                  reason: "manual",
                })
              }
            />
            <Button
              compact
              tone="danger"
              disabled={!canOperate || busy || !effectiveAgentId}
              label={m(msg("Reset context"))}
              onPress={() =>
                void confirmAlert({
                  title: m(msg("Reset context?")),
                  message: m(
                    msg("Starts a fresh context window for this bot while keeping chat history."),
                  ),
                  confirmTitle: m(msg("Reset")),
                  destructive: true,
                }).then((confirmed) => {
                  if (confirmed) {
                    void exec({
                      _tag: "reset",
                      agentId: effectiveAgentId,
                      ...(props.channelId ? { channelId: props.channelId } : {}),
                    });
                  }
                })
              }
            />
          </View>
        </View>
      ) : (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("Loading context usage…"))}
        </Text>
      )}

      {result ? (
        <View
          layout={{ gap: 10, padding: 14, borderWidth: 1 }}
          style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
            }}
          >
            <View layout={{ flex: 1, gap: 2 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
                {m(msg("Compact on cache expiry"))}
              </Text>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {m(msg("Automatically compact idle context before prompt cache expires."))}
              </Text>
            </View>
            <Button
              compact
              tone={result.cacheExpiryEnabled ? "primary" : "secondary"}
              disabled={!canOperate || busy}
              label={result.cacheExpiryEnabled ? m(msg("On")) : m(msg("Off"))}
              onPress={() =>
                void exec({
                  _tag: "setCacheExpiry",
                  enabled: !result.cacheExpiryEnabled,
                  delayMs: result.cacheExpiryDelayMs,
                })
              }
            />
          </View>
          {result.cacheExpiryEnabled ? (
            <View layout={{ gap: 6, paddingTop: 4 }}>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Cache expiry delay"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {CACHE_EXPIRY_PRESETS.map((preset) => (
                  <Button
                    key={preset.ms}
                    compact
                    tone={result.cacheExpiryDelayMs === preset.ms ? "primary" : "secondary"}
                    disabled={!canOperate || busy}
                    label={m(preset.label)}
                    onPress={() =>
                      void exec({
                        _tag: "setCacheExpiry",
                        enabled: true,
                        delayMs: preset.ms,
                      })
                    }
                  />
                ))}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollPage>
  );
}
