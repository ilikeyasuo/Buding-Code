import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotArchivedThread,
  OpenBotArchivedThreadReason,
  OpenBotArchivedThreadsAction,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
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
  const [extraThreads, setExtraThreads] = useState<readonly OpenBotArchivedThread[]>([]);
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

  const seenIds = new Set<string>();
  const allThreads: OpenBotArchivedThread[] = [];
  for (const entry of [...snapshot.threads, ...extraThreads]) {
    if (seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    allThreads.push(entry);
  }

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

  const handleLoadMore = async () => {
    const last = allThreads[allThreads.length - 1];
    if (!last) return;
    const res = await exec({
      _tag: "list",
      before: { updatedAt: last.updatedAt, threadId: last.threadId },
      limit: 25,
    });
    if (res && res._tag === "listed") {
      setExtraThreads((prev) => [...prev, ...res.tasks]);
      setHasMore(res.hasMore);
    }
  };

  const handleRunSweep = async () => {
    const res = await exec({ _tag: "runSweep" });
    if (res && res._tag === "swept") {
      Dialog.alert(
        m(msg("Auto-archive sweep")),
        m(msg`Archived ${{ count: res.archivedIds.length }} idle threads.`),
      );
    }
  };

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
                      void exec({ _tag: "restore", taskId: entry.id, threadId: entry.threadId })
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
                          }),
                      });
                    }}
                  />
                </View>
              </View>
            ))
          )}
          {hasMore && allThreads.length < snapshot.totalCount ? (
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
