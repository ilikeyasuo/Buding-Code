import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OpenBotContextAction, OpenBotContextResult } from "@t3tools/contracts/openbotRuntime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { copyTextWithHaptic as copyText } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers";
import type { OpenBotOverlayAgent } from "./OpenBotChannelOverlays";

interface ThreadThinkingStep {
  readonly id: string;
  readonly kind: "thought" | "progress";
  readonly status: string;
  readonly badge: string;
  readonly text: string;
  readonly detail?: string;
  readonly error?: string;
  readonly timestamp?: string;
}

export function OpenBotThreadTurnThinkingSheet({
  visible,
  onClose,
  threadRef,
  botName,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly threadRef: ScopedThreadRef | null;
  readonly botName: string;
}) {
  const m = useMessages();
  const [expandedErrors, setExpandedErrors] = useState<Readonly<Record<string, boolean>>>({});

  if (!visible || !threadRef) return null;

  return (
    <ThreadTurnThinkingBody
      threadRef={threadRef}
      botName={botName}
      expandedErrors={expandedErrors}
      onToggleError={(id) =>
        setExpandedErrors((prev) => ({
          ...prev,
          [id]: !prev[id],
        }))
      }
      onClose={onClose}
      m={m}
    />
  );
}

function ThreadTurnThinkingBody({
  threadRef,
  botName,
  expandedErrors,
  onToggleError,
  onClose,
  m,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly botName: string;
  readonly expandedErrors: Readonly<Record<string, boolean>>;
  readonly onToggleError: (id: string) => void;
  readonly onClose: () => void;
  readonly m: ReturnType<typeof useMessages>;
}) {
  const projectedItems = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(threadRef));

  const itemStatus = (status: string | undefined): string => {
    if (!status) return "";
    if (status === "failed" || status === "cancelled" || status === "interrupted") return "failed";
    if (status === "running" || status === "pending" || status === "waiting") return "running";
    if (status === "completed") return "completed";
    return status;
  };

  const itemTimestamp = (item: { readonly startedAt?: unknown; readonly updatedAt?: unknown }) => {
    const raw = item.startedAt ?? item.updatedAt;
    if (typeof raw === "string") return raw;
    if (raw && typeof (raw as { toString?: () => string }).toString === "function") {
      const str = String(raw);
      return Number.isNaN(Date.parse(str)) ? undefined : str;
    }
    return undefined;
  };

  const steps: ThreadThinkingStep[] = [];
  for (const entry of projectedItems) {
    const item = entry.item;
    const ts = itemTimestamp(item);
    if (item.type === "reasoning") {
      steps.push({
        id: String(item.id),
        kind: "thought",
        status: item.streaming ? "running" : "completed",
        badge: m(msg("Thinking")),
        text: item.text,
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "command_execution") {
      const failed =
        item.outputIndicatesFailure === true || (item.exitCode != null && item.exitCode !== 0);
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: failed ? "failed" : itemStatus(item.status),
        badge: m(msg("Command")),
        text: item.description || item.input,
        ...(item.output && failed
          ? { error: item.output }
          : item.output
            ? { detail: item.output }
            : {}),
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "file_change") {
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: itemStatus(item.status),
        badge: m(msg("File change")),
        text: item.fileName,
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "file_search") {
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: itemStatus(item.status),
        badge: m(msg("File search")),
        text: item.pattern ?? m(msg("File search")),
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "web_search") {
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: itemStatus(item.status),
        badge: m(msg("Web search")),
        text: item.patterns?.join(", ") || m(msg("Web search")),
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "dynamic_tool") {
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: itemStatus(item.status),
        badge: m(msg("Tool")),
        text: item.toolName ?? "",
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "compaction") {
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: itemStatus(item.status),
        badge: m(msg("Compaction")),
        text: item.summary || m(msg("Context compacted")),
        ...(ts ? { timestamp: ts } : {}),
      });
    } else if (item.type === "error") {
      steps.push({
        id: String(item.id),
        kind: "progress",
        status: "failed",
        badge: m(msg("Error")),
        text: item.failure.message,
        error: item.failure.message,
        ...(ts ? { timestamp: ts } : {}),
      });
    }
  }

  const copyAll = () => {
    const text = steps
      .map(
        (step) =>
          `[${step.status}] ${step.badge}: ${step.text}${step.error ? `\n  ${step.error}` : ""}`,
      )
      .join("\n");
    if (text) void copyText(text);
  };

  return (
    <Sheet title={m(msg("Turn thinking"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 14 }}>
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs text-foreground-muted">
            {`${botName} · ${m(msg`${{ count: steps.length }} steps`)}`}
          </Text>
          {steps.length > 0 ? (
            <Button size="compact" tone="secondary" label={m(msg("Copy"))} onPress={copyAll} />
          ) : null}
        </View>

        {steps.length === 0 ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {m(msg("No thinking or tool steps recorded in this thread yet."))}
            </Text>
          </View>
        ) : (
          steps.map((step, index) => {
            const isLast = index === steps.length - 1;
            const dotClass =
              step.status === "running"
                ? "bg-accent"
                : step.status === "failed"
                  ? "bg-danger"
                  : step.status === "completed"
                    ? "bg-success"
                    : "bg-foreground-muted";
            const showRawStatus =
              step.status.length > 0 &&
              step.status !== "running" &&
              step.status !== "completed" &&
              step.status !== "failed";
            const showError = expandedErrors[step.id] === true;
            return (
              <View key={step.id} className="flex-row gap-3">
                <View className="w-4 items-center">
                  <View className={`mt-1.5 size-2.5 rounded-full ${dotClass}`} />
                  {isLast ? null : <View className="mt-1 w-px flex-1 bg-border-subtle" />}
                </View>
                <View className="min-w-0 flex-1 gap-1 pb-3">
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="font-t3-medium text-xs text-foreground-muted">
                      {showRawStatus ? `${step.badge} · ${step.status}` : step.badge}
                    </Text>
                    {step.timestamp ? (
                      <Text className="text-xs text-foreground-muted">
                        {new Date(step.timestamp).toLocaleTimeString()}
                      </Text>
                    ) : null}
                  </View>
                  <Text selectable className="text-sm text-foreground">
                    {step.text}
                  </Text>
                  {step.error ? (
                    <View className="gap-1 pt-1">
                      <Pressable accessibilityRole="button" onPress={() => onToggleError(step.id)}>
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
          })
        )}
      </SheetScrollView>
    </Sheet>
  );
}

export function OpenBotMemoryChangesSheet({
  visible,
  onClose,
  environmentId,
  target,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly environmentId: EnvironmentId;
  readonly target:
    | { readonly kind: "bot"; readonly botId: string; readonly botName: string }
    | { readonly kind: "channel"; readonly channelId: string; readonly channelName: string };
}) {
  if (!visible) return null;
  if (target.kind === "bot") {
    return (
      <BotMemoryChangesBody
        environmentId={environmentId}
        botId={target.botId}
        botName={target.botName}
        onClose={onClose}
      />
    );
  }
  return (
    <ChannelMemoryChangesBody
      environmentId={environmentId}
      channelId={target.channelId}
      channelName={target.channelName}
      onClose={onClose}
    />
  );
}

function BotMemoryChangesBody({
  environmentId,
  botId,
  botName,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const formatTime = useMessageTimeFormatter();
  const result = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({ environmentId, input: { botId } }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = [...(snapshot?.memories ?? [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  const archived = [...(snapshot?.archivedMemories ?? [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );

  return (
    <Sheet title={m(msg("Memory changes"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 14 }}>
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs text-foreground-muted">
            {`${botName} · ${m(msg`${{ count: memories.length }} saved · ${{ archived: archived.length }} archived`)}`}
          </Text>
          {snapshot ? (
            <Text className="text-xs text-foreground-muted">
              {formatEssentialBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
            </Text>
          ) : null}
        </View>

        {!snapshot ? (
          <Text className="text-sm text-foreground-muted">{m(msg("Loading memories…"))}</Text>
        ) : memories.length === 0 && archived.length === 0 ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {m(msg("No memory entries recorded for this bot yet."))}
            </Text>
          </View>
        ) : (
          <>
            {memories.length > 0 ? (
              <View className="gap-2">
                <Text className="font-t3-semibold text-xs text-foreground-muted">
                  {m(msg("Saved memories"))}
                </Text>
                {memories.map((memory) => (
                  <View
                    key={memory.id}
                    className="gap-1 rounded-xl border border-border-subtle bg-screen p-3"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="font-t3-medium text-xs text-success">
                        {memory.inclusion === "essential"
                          ? m(msg("Saved · Always included"))
                          : memory.inclusion === "searchable"
                            ? m(msg("Saved · Searchable"))
                            : (memory.inclusion ?? "")}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {formatTime(memory.updatedAt)}
                      </Text>
                    </View>
                    <Text selectable className="text-sm text-foreground">
                      {memory.text}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            {archived.length > 0 ? (
              <View className="gap-2">
                <Text className="font-t3-semibold text-xs text-foreground-muted">
                  {m(msg("Forgotten / archived"))}
                </Text>
                {archived.map((memory) => (
                  <View
                    key={memory.id}
                    className="gap-1 rounded-xl border border-border-subtle bg-screen p-3 opacity-75"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="font-t3-medium text-xs text-foreground-muted">
                        {m(msg("Archived"))}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {formatTime(memory.updatedAt)}
                      </Text>
                    </View>
                    <Text selectable className="text-sm text-foreground-muted line-through">
                      {memory.text}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

function ChannelMemoryChangesBody({
  environmentId,
  channelId,
  channelName,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly channelName: string;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const formatTime = useMessageTimeFormatter();
  const result = useAtomValue(
    serverEnvironment.openbotChannelMemoriesLive({ environmentId, input: { channelId } }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = [...(snapshot?.memories ?? [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );

  return (
    <Sheet title={m(msg("Memory changes"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 14 }}>
        <Text className="text-xs text-foreground-muted">
          {`#${channelName} · ${m(msg`${{ count: memories.length }} memories`)}`}
        </Text>

        {!snapshot ? (
          <Text className="text-sm text-foreground-muted">{m(msg("Loading memories…"))}</Text>
        ) : memories.length === 0 ? (
          <View className="items-center py-8">
            <Text className="text-sm text-foreground-muted">
              {m(msg("No memory entries recorded for this channel yet."))}
            </Text>
          </View>
        ) : (
          <View className="gap-2">
            {memories.map((memory) => (
              <View
                key={memory.id}
                className="gap-1 rounded-xl border border-border-subtle bg-screen p-3"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="font-t3-medium text-xs text-primary-text">
                    {memory.origin === "automatic"
                      ? m(msg("Learned"))
                      : memory.origin === "manual"
                        ? m(msg("Added by you"))
                        : (memory.origin ?? "")}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {formatTime(memory.updatedAt)}
                  </Text>
                </View>
                <Text selectable className="text-sm text-foreground">
                  {memory.text}
                </Text>
              </View>
            ))}
          </View>
        )}
      </SheetScrollView>
    </Sheet>
  );
}

const CACHE_EXPIRY_PRESETS = [
  { ms: 60_000, label: msg("1m") },
  { ms: 300_000, label: msg("5m") },
  { ms: 900_000, label: msg("15m") },
  { ms: 1_800_000, label: msg("30m") },
] as const;

export function OpenBotContextUsageSheet({
  visible,
  onClose,
  environmentId,
  agents,
  channelId,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<OpenBotOverlayAgent>;
  readonly channelId?: string | null;
}) {
  const m = useMessages();
  const canOperate = useAtomValue(
    serverEnvironment.openbotContextAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotContextAction, {
    reportFailure: false,
  });

  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => agents[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpenBotContextResult | null>(null);

  const effectiveAgentId = agents.some((a) => a.id === selectedAgentId)
    ? selectedAgentId
    : (agents[0]?.id ?? "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live context usage when the sheet opens or agent changes
  useEffect(() => {
    if (!visible || !effectiveAgentId) return;
    let active = true;
    void runAction({
      environmentId,
      input: {
        _tag: "status",
        agentId: effectiveAgentId,
        ...(channelId ? { channelId } : {}),
      },
    }).then((outcome) => {
      if (active && outcome._tag === "Success") {
        setResult(outcome.value);
      }
    });
    return () => {
      active = false;
    };
  }, [visible, environmentId, effectiveAgentId, channelId, runAction]);

  if (!visible) return null;

  const exec = async (input: OpenBotContextAction) => {
    setBusy(true);
    const outcome = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Context usage")), outcome);
      return;
    }
    setResult(outcome.value);
  };

  const state = result?.state ?? null;
  const usedTokens = state?.usedTokens ?? null;
  const windowTokens = state?.windowTokens ?? null;
  const share =
    usedTokens !== null && windowTokens !== null && windowTokens > 0
      ? Math.max(0, Math.min(1, usedTokens / windowTokens))
      : null;
  const percent = share !== null ? Math.round(share * 100) : null;
  const autoCompactPct = state ? Math.round(state.autoCompactAt * 100) : null;
  const barTone =
    share !== null && share >= 0.9
      ? "bg-danger"
      : share !== null && share >= 0.75
        ? "bg-warning"
        : "bg-accent";

  return (
    <Sheet title={m(msg("Context usage"))} onClose={onClose}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 12, gap: 14 }}>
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

        {!effectiveAgentId ? (
          <Text className="text-sm text-foreground-muted">
            {m(msg("No bot available to inspect context usage."))}
          </Text>
        ) : !state ? (
          <Text className="text-sm text-foreground-muted">{m(msg("Loading context usage…"))}</Text>
        ) : (
          <View className="gap-3 rounded-2xl border border-border-subtle bg-screen p-4">
            <View className="flex-row items-baseline justify-between gap-2">
              <Text
                className={
                  share !== null && share >= 0.9
                    ? "font-t3-semibold text-xl text-danger-foreground"
                    : "font-t3-semibold text-xl text-foreground"
                }
              >
                {percent !== null
                  ? m(msg`${{ percent }}% used`)
                  : m(msg`Status: ${{ status: state.compactionStatus }}`)}
              </Text>
              <Text className="text-xs text-foreground-muted">{state.compactionStatus}</Text>
            </View>

            {share !== null ? (
              <View className="relative h-3 w-full overflow-hidden rounded-full bg-surface">
                <View
                  className={`h-full rounded-full ${barTone}`}
                  style={{ width: `${Math.max(2, Math.round(share * 100))}%` }}
                />
                {autoCompactPct !== null && autoCompactPct > 0 && autoCompactPct < 100 ? (
                  <View
                    className="absolute inset-y-0 w-0.5 bg-foreground"
                    style={{ left: `${autoCompactPct}%` }}
                  />
                ) : null}
              </View>
            ) : null}

            {usedTokens !== null && windowTokens !== null ? (
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`${{ used: usedTokens.toLocaleString() }} / ${{ total: windowTokens.toLocaleString() }} tokens · ${{ free: Math.max(0, windowTokens - usedTokens).toLocaleString() }} free`,
                )}
              </Text>
            ) : null}

            {autoCompactPct !== null ? (
              <Text className="text-xs text-foreground-muted">
                {m(msg`Auto-compacts at ${{ percent: autoCompactPct }}%`)}
              </Text>
            ) : null}

            {state.lastCompactedAt ? (
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`Last compacted: ${{ time: new Date(state.lastCompactedAt).toLocaleString() }}${{ trigger: state.lastCompactionTrigger ? ` (${state.lastCompactionTrigger})` : "" }}`,
                )}
              </Text>
            ) : null}

            {state.cacheExpiryAt ? (
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`Prompt cache expires: ${{ time: new Date(state.cacheExpiryAt).toLocaleTimeString() }}`,
                )}
              </Text>
            ) : null}

            <View className="flex-row flex-wrap gap-2 pt-1">
              <Button
                size="compact"
                tone="secondary"
                disabled={!canOperate || busy}
                label={m(msg("Refresh"))}
                onPress={() =>
                  void exec({
                    _tag: "status",
                    agentId: effectiveAgentId,
                    ...(channelId ? { channelId } : {}),
                  })
                }
              />
              <Button
                size="compact"
                tone="primary"
                disabled={!canOperate || busy}
                label={m(msg("Compact context"))}
                onPress={() =>
                  void exec({
                    _tag: "compact",
                    agentId: effectiveAgentId,
                    ...(channelId ? { channelId } : {}),
                    reason: "manual",
                  })
                }
              />
              <Button
                size="compact"
                tone="danger"
                disabled={!canOperate || busy}
                label={m(msg("Reset context"))}
                onPress={() =>
                  Dialog.confirm({
                    title: m(msg("Reset context?")),
                    message: m(
                      msg("Starts a fresh context window for this bot while keeping chat history."),
                    ),
                    confirmText: m(msg("Reset")),
                    destructive: true,
                    onConfirm: () => {
                      void exec({
                        _tag: "reset",
                        agentId: effectiveAgentId,
                        ...(channelId ? { channelId } : {}),
                      });
                    },
                  })
                }
              />
            </View>
          </View>
        )}

        {result ? (
          <View className="overflow-hidden rounded-2xl border border-border-subtle bg-screen">
            <SettingsSwitchRow
              label={m(msg("Compact on cache expiry"))}
              subtitle={m(msg("Automatically compact idle context before prompt cache expires."))}
              value={result.cacheExpiryEnabled}
              disabled={!canOperate || busy}
              onValueChange={(enabled) =>
                void exec({
                  _tag: "setCacheExpiry",
                  enabled,
                  delayMs: result.cacheExpiryDelayMs,
                })
              }
            />
            {result.cacheExpiryEnabled ? (
              <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
                <Text className="text-xs text-foreground-muted">
                  {m(msg("Cache expiry delay"))}
                </Text>
                <View className="flex-row flex-wrap gap-1.5">
                  {CACHE_EXPIRY_PRESETS.map((preset) => (
                    <Button
                      key={preset.ms}
                      size="compact"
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
      </SheetScrollView>
    </Sheet>
  );
}
