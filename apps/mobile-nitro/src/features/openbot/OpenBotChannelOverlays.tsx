import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type {
  OpenBotChannelMessage,
  OpenBotChannelTask,
  OpenBotChannelTaskWait,
  OpenBotChannelWorkStep,
} from "@t3tools/contracts";
import { T3UIKit } from "app-t3uikit";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { renderRoot, Text, TextInput, View, ViewController } from "nitro-ui-renderer";
import { useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";

const CHANNEL_PINS_PREFIX = "t3code.openbot.channel-pins.";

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
      readonly tasks: ReadonlyArray<OpenBotChannelTask>;
      readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
      readonly nameOf: (agentId: string | null) => string;
      readonly stopping: boolean;
      readonly onStopTask: (taskId: string) => void;
      readonly onContinueTask?: (taskId: string) => void;
      readonly onJumpToMessage: (messageId: string) => void;
    }
  | {
      readonly session: number;
      readonly kind: "pins";
      readonly pinnedMessages: ReadonlyArray<OpenBotChannelMessage>;
      readonly onJumpToMessage: (messageId: string) => void;
      readonly onUnpin: (messageId: string) => void;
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
  readonly tasks: ReadonlyArray<OpenBotChannelTask>;
  readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
  readonly nameOf: (agentId: string | null) => string;
  readonly stopping: boolean;
  readonly onStopTask: (taskId: string) => void;
  readonly onContinueTask?: (taskId: string) => void;
  readonly onJumpToMessage: (messageId: string) => void;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Queued messages")), { session, kind: "queue", ...input });
}

export function openChannelPinsSheet(input: {
  readonly pinnedMessages: ReadonlyArray<OpenBotChannelMessage>;
  readonly onJumpToMessage: (messageId: string) => void;
  readonly onUnpin: (messageId: string) => void;
}): void {
  const session = ++overlaySession;
  presentOverlaySheet(mNow(msg("Pinned messages")), { session, kind: "pins", ...input });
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
  if (state.kind === "queue") {
    return (
      <QueueSheetContent
        key={state.session}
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
        onJumpToMessage={(id) => {
          close();
          state.onJumpToMessage(id);
        }}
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
  readonly tasks: ReadonlyArray<OpenBotChannelTask>;
  readonly waits: ReadonlyArray<OpenBotChannelTaskWait>;
  readonly nameOf: (agentId: string | null) => string;
  readonly stopping: boolean;
  readonly onStopTask: (taskId: string) => void;
  readonly onContinueTask?: (taskId: string) => void;
  readonly onJumpToMessage: (messageId: string) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const waitByTask = new Map(props.waits.map((wait) => [wait.taskId, wait]));

  return (
    <ScrollPage
      lazy
      gap={12}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {props.tasks.length === 0 ? (
        <Text fontSize={14} color={theme.secondary}>
          {m(msg("No queued messages right now."))}
        </Text>
      ) : (
        props.tasks.map((task, index) => {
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
              layout={{ gap: 8, padding: 12, borderWidth: 1 }}
              style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 14 }}
            >
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View
                  layout={{ width: 22, height: 22, alignItems: "center", justifyContent: "center" }}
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
                      : m(msg("Waiting for bot to finish current task"))}
                </Text>
              ) : null}
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Jump"))}
                  onPress={() => props.onJumpToMessage(task.requestMessageId)}
                />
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
        })
      )}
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
