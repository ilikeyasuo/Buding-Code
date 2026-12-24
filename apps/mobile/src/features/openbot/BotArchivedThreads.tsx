import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotArchivedThread,
  OpenBotArchivedThreadReason,
  OpenBotArchivedThreadsAction,
} from "@t3tools/contracts/openbotArchivedThreads";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";

const REASON_LABELS: Readonly<Record<OpenBotArchivedThreadReason, string>> = {
  manual: msg("Manual"),
  idle: msg("Idle"),
  capacity: msg("Capacity"),
};

function parseClampedInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function BotArchivedThreads({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotArchivedThreads({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canOperate = useAtomValue(
    serverEnvironment.openbotArchivedThreadsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotArchivedThreadsAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [idleDaysDraft, setIdleDaysDraft] = useState<string | null>(null);
  const [maxOpenDraft, setMaxOpenDraft] = useState<string | null>(null);
  const [intervalDraft, setIntervalDraft] = useState<string | null>(null);
  const [agentFilter, setAgentFilter] = useState<string>("");
  const [pagedThreads, setPagedThreads] = useState<readonly OpenBotArchivedThread[] | null>(null);
  const [hasMore, setHasMore] = useState(true);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Archived threads"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load archived threads."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Archived threads"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const snapshot = snapshotResult.value;
  const { policy } = snapshot;
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));

  const allThreads: readonly OpenBotArchivedThread[] =
    pagedThreads !== null
      ? pagedThreads
      : agentFilter
        ? snapshot.threads.filter((entry) => entry.agentId === agentFilter)
        : snapshot.threads;

  const exec = async (input: OpenBotArchivedThreadsAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Archived threads")), res);
      return null;
    }
    return res.value;
  };

  const handleSavePolicy = async () => {
    const idleAfterDays = parseClampedInt(
      idleDaysDraft ?? String(policy.idleAfterDays),
      1,
      365,
      policy.idleAfterDays,
    );
    const maxOpenThreadsPerAgent = parseClampedInt(
      maxOpenDraft ?? String(policy.maxOpenThreadsPerAgent),
      5,
      500,
      policy.maxOpenThreadsPerAgent,
    );
    const checkIntervalMinutes = parseClampedInt(
      intervalDraft ?? String(policy.checkIntervalMinutes),
      5,
      1_440,
      policy.checkIntervalMinutes,
    );
    const res = await exec({
      _tag: "updatePolicy",
      enabled: policy.enabled,
      idleAfterDays,
      maxOpenThreadsPerAgent,
      checkIntervalMinutes,
    });
    if (res) {
      setIdleDaysDraft(null);
      setMaxOpenDraft(null);
      setIntervalDraft(null);
    }
  };

  const loadList = async (nextAgentId: string, append: boolean) => {
    const existing = append
      ? (pagedThreads ??
        (nextAgentId
          ? snapshot.threads.filter((entry) => entry.agentId === nextAgentId)
          : snapshot.threads))
      : [];
    const last = existing[existing.length - 1];
    const res = await exec({
      _tag: "list",
      ...(nextAgentId ? { agentId: nextAgentId } : {}),
      ...(append && last ? { before: { updatedAt: last.updatedAt, threadId: last.threadId } } : {}),
      limit: 25,
    });
    if (res && res._tag === "listed") {
      setPagedThreads(append ? [...existing, ...res.tasks] : res.tasks);
      setHasMore(res.hasMore);
    }
  };

  const handleLoadMore = async () => {
    await loadList(agentFilter, true);
  };

  const handleRunSweep = async () => {
    const res = await exec({ _tag: "runSweep" });
    if (res && res._tag === "swept") {
      setPagedThreads(null);
      Dialog.alert(
        m(msg("Auto-archive sweep")),
        m(msg`Archived ${{ count: res.archivedIds.length }} idle threads.`),
      );
    }
  };

  const canLoadMore =
    pagedThreads !== null ? hasMore : snapshot.totalCount > snapshot.threads.length;

  return (
    <View className="gap-4">
      <SettingsSection title={m(msg("Auto-archive policy"))}>
        <SettingsSwitchRow
          label={m(msg("Auto-archive idle threads"))}
          subtitle={m(msg("Automatically archive inactive agent threads to keep workspaces tidy."))}
          value={policy.enabled}
          disabled={!canOperate || busy}
          onValueChange={(enabled) => void exec({ _tag: "updatePolicy", enabled })}
        />
        <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Archive after idle days (1–365)"))}
          </Text>
          <TextInput
            value={idleDaysDraft ?? String(policy.idleAfterDays)}
            onChangeText={setIdleDaysDraft}
            keyboardType="number-pad"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <Text className="text-xs text-foreground-muted">
            {m(msg("Max open threads per agent (5–500)"))}
          </Text>
          <TextInput
            value={maxOpenDraft ?? String(policy.maxOpenThreadsPerAgent)}
            onChangeText={setMaxOpenDraft}
            keyboardType="number-pad"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          <Text className="text-xs text-foreground-muted">
            {m(msg("Check interval in minutes (5–1440)"))}
          </Text>
          <TextInput
            value={intervalDraft ?? String(policy.checkIntervalMinutes)}
            onChangeText={setIntervalDraft}
            keyboardType="number-pad"
            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
          />
          {snapshot.lastSweepAt ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg`Last sweep: ${{ at: new Date(snapshot.lastSweepAt).toLocaleString() }}`)}
            </Text>
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="primary"
              label={m(msg("Save policy"))}
              disabled={!canOperate || busy}
              onPress={() => void handleSavePolicy()}
            />
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Run sweep now"))}
              disabled={!canOperate || busy}
              onPress={() => void handleRunSweep()}
            />
          </View>
        </View>
      </SettingsSection>

      <SettingsSection title={m(msg`Archived threads (${{ count: snapshot.totalCount }})`)}>
        <View className="gap-2.5 px-4 py-3">
          {bots.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5">
              <Button
                size="compact"
                tone={agentFilter === "" ? "primary" : "secondary"}
                disabled={busy}
                label={m(msg("All bots"))}
                onPress={() => {
                  setAgentFilter("");
                  void loadList("", false);
                }}
              />
              {bots.map((bot) => (
                <Button
                  key={bot.id}
                  size="compact"
                  tone={agentFilter === bot.id ? "primary" : "secondary"}
                  disabled={busy}
                  label={bot.name}
                  onPress={() => {
                    setAgentFilter(bot.id);
                    void loadList(bot.id, false);
                  }}
                />
              ))}
            </View>
          ) : null}
          {allThreads.length === 0 ? (
            <Text className="text-xs text-foreground-muted">{m(msg("No archived threads."))}</Text>
          ) : (
            allThreads.map((entry) => (
              <View key={entry.id} className="gap-1.5 rounded-xl border border-border bg-card p-3">
                <Text className="text-sm font-medium text-foreground">
                  {entry.title || entry.threadId}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${botNameById.get(entry.agentId) ?? entry.agentId} · ${m(REASON_LABELS[entry.archivedReason])} · ${new Date(entry.closedAt).toLocaleDateString()}`}
                </Text>
                <View className="flex-row flex-wrap gap-2 pt-1">
                  <Button
                    size="compact"
                    tone="primary"
                    label={m(msg("Restore"))}
                    disabled={!canOperate || busy}
                    onPress={() =>
                      void exec({
                        _tag: "restore",
                        taskId: entry.id,
                        threadId: entry.threadId,
                      }).then((res) => {
                        if (res) {
                          setPagedThreads((prev) =>
                            prev ? prev.filter((item) => item.id !== entry.id) : prev,
                          );
                        }
                      })
                    }
                  />
                  <Button
                    size="compact"
                    tone="danger"
                    label={m(msg("Delete"))}
                    disabled={!canOperate || busy}
                    onPress={() => {
                      Dialog.confirm({
                        title: m(msg("Delete archived thread?")),
                        message: entry.title || entry.threadId,
                        confirmText: m(msg("Delete")),
                        destructive: true,
                        onConfirm: () =>
                          void exec({
                            _tag: "delete",
                            taskId: entry.id,
                            threadId: entry.threadId,
                          }).then((res) => {
                            if (res) {
                              setPagedThreads((prev) =>
                                prev ? prev.filter((item) => item.id !== entry.id) : prev,
                              );
                            }
                          }),
                      });
                    }}
                  />
                </View>
              </View>
            ))
          )}
          {canLoadMore ? (
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Load more"))}
              disabled={busy}
              onPress={() => void handleLoadMore()}
            />
          ) : null}
        </View>
      </SettingsSection>
    </View>
  );
}
