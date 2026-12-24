import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotArchivedThread,
  OpenBotArchivedThreadReason,
  OpenBotArchivedThreadsAction,
} from "@t3tools/contracts/openbotArchivedThreads";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function parseIntBounded(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

function formatDate(iso: string | null): string {
  if (!iso) return "-";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

export function BotArchivedThreads({
  environmentId,
  bots = [],
  embedded = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots?: readonly OpenBotBot[];
  readonly embedded?: boolean;
}) {
  const m = useMessages();
  if (embedded) {
    return <ArchivedThreadsContent environmentId={environmentId} bots={bots} />;
  }
  return (
    <GroupedSection title={m(msg("Auto-Archive & Archived Threads"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <ArchivedThreadsContent environmentId={environmentId} bots={bots} />
      </View>
    </GroupedSection>
  );
}

interface PolicyDraft {
  readonly enabled: boolean;
  readonly idleAfterDays: string;
  readonly maxOpenThreadsPerAgent: string;
  readonly checkIntervalMinutes: string;
}

function ArchivedThreadsContent({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotArchivedThreads({ environmentId, input: {} }),
  );
  const liveBotsResult = useAtomValue(
    serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotArchivedThreadsAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<PolicyDraft | null>(null);
  const [agentFilter, setAgentFilter] = useState<string>("");
  const [pagedThreads, setPagedThreads] = useState<readonly OpenBotArchivedThread[] | null>(null);
  const [hasMore, setHasMore] = useState(false);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load archived threads."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;
  const resolvedBots =
    bots.length > 0 ? bots : (AsyncResult.getOrElse(liveBotsResult, () => null)?.bots ?? []);
  const committed: PolicyDraft = {
    enabled: snapshot.policy.enabled,
    idleAfterDays: String(snapshot.policy.idleAfterDays),
    maxOpenThreadsPerAgent: String(snapshot.policy.maxOpenThreadsPerAgent),
    checkIntervalMinutes: String(snapshot.policy.checkIntervalMinutes),
  };
  const current = policyDraft ?? committed;
  const policyDirty =
    policyDraft !== null &&
    (policyDraft.enabled !== committed.enabled ||
      policyDraft.idleAfterDays !== committed.idleAfterDays ||
      policyDraft.maxOpenThreadsPerAgent !== committed.maxOpenThreadsPerAgent ||
      policyDraft.checkIntervalMinutes !== committed.checkIntervalMinutes);

  const agentName = (agentId: string) =>
    resolvedBots.find((bot) => bot.id === agentId)?.name ?? agentId;

  const reasonLabel = (reason: OpenBotArchivedThreadReason) => {
    switch (reason) {
      case "manual":
        return m(msg("Manual"));
      case "idle":
        return m(msg("Idle"));
      case "capacity":
        return m(msg("Capacity"));
    }
  };

  const dispatch = async (input: OpenBotArchivedThreadsAction) => {
    setBusy(true);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotArchivedThreadsAction,
      { environmentId, input },
    );
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Archived Threads")), res, m);
      return null;
    }
    return res.value;
  };

  const handleSavePolicy = async () => {
    const idleAfterDays = parseIntBounded(current.idleAfterDays, 1, 365);
    const maxOpenThreadsPerAgent = parseIntBounded(current.maxOpenThreadsPerAgent, 5, 500);
    const checkIntervalMinutes = parseIntBounded(current.checkIntervalMinutes, 5, 1440);
    const res = await dispatch({
      _tag: "updatePolicy",
      enabled: current.enabled,
      ...(idleAfterDays !== null ? { idleAfterDays } : {}),
      ...(maxOpenThreadsPerAgent !== null ? { maxOpenThreadsPerAgent } : {}),
      ...(checkIntervalMinutes !== null ? { checkIntervalMinutes } : {}),
    });
    if (res) setPolicyDraft(null);
  };

  const handleRunSweep = async () => {
    const res = await dispatch({ _tag: "runSweep" });
    if (res && res._tag === "swept") {
      setPagedThreads(null);
      alert(
        m(msg("Auto-archive sweep")),
        m(msg`Archived ${{ count: res.archivedIds.length }} idle threads.`),
      );
    }
  };

  const loadList = async (nextAgentId: string, append: boolean) => {
    const existing = append
      ? (pagedThreads ??
        (nextAgentId
          ? snapshot.threads.filter((thread) => thread.agentId === nextAgentId)
          : snapshot.threads))
      : [];
    const last = existing[existing.length - 1];
    const res = await dispatch({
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

  const handleRestore = async (thread: OpenBotArchivedThread) => {
    const res = await dispatch({
      _tag: "restore",
      taskId: thread.id,
      threadId: thread.threadId,
    });
    if (res && pagedThreads) {
      setPagedThreads(pagedThreads.filter((entry) => entry.id !== thread.id));
    }
  };

  const handleDelete = async (thread: OpenBotArchivedThread) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete archived thread?")),
      message: thread.title,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const res = await dispatch({
      _tag: "delete",
      taskId: thread.id,
      threadId: thread.threadId,
    });
    if (res && pagedThreads) {
      setPagedThreads(pagedThreads.filter((entry) => entry.id !== thread.id));
    }
  };

  const displayedThreads =
    pagedThreads !== null
      ? pagedThreads
      : agentFilter
        ? snapshot.threads.filter((t) => t.agentId === agentFilter)
        : snapshot.threads;

  const canLoadMore =
    pagedThreads !== null ? hasMore : snapshot.totalCount > snapshot.threads.length;

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View layout={{ flex: 1, gap: 2 }}>
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Auto-Archive Idle Threads"))}
            </Text>
            <Text color={theme.secondary} fontSize={11}>
              {`${m(msg("Last sweep"))}: ${formatDate(snapshot.lastSweepAt)}`}
            </Text>
          </View>
          <Button
            compact
            tone={current.enabled ? "primary" : "secondary"}
            disabled={!canManage || busy}
            label={current.enabled ? m(msg("On")) : m(msg("Off"))}
            onPress={() => setPolicyDraft({ ...current, enabled: !current.enabled })}
          />
        </View>

        <View layout={{ flexDirection: "row", gap: 8 }}>
          <View layout={{ flex: 1, gap: 4 }}>
            <Text color={theme.secondary} fontSize={11}>
              {m(msg("Idle days (1-365)"))}
            </Text>
            <TextInput
              defaultValue={current.idleAfterDays}
              onTextChanged={(e) => setPolicyDraft({ ...current, idleAfterDays: e.text })}
              layout={{ minHeight: 34 }}
            />
          </View>
          <View layout={{ flex: 1, gap: 4 }}>
            <Text color={theme.secondary} fontSize={11}>
              {m(msg("Max open / bot"))}
            </Text>
            <TextInput
              defaultValue={current.maxOpenThreadsPerAgent}
              onTextChanged={(e) => setPolicyDraft({ ...current, maxOpenThreadsPerAgent: e.text })}
              layout={{ minHeight: 34 }}
            />
          </View>
        </View>

        <View layout={{ gap: 4 }}>
          <Text color={theme.secondary} fontSize={11}>
            {m(msg("Check interval (minutes, 5-1440)"))}
          </Text>
          <TextInput
            defaultValue={current.checkIntervalMinutes}
            onTextChanged={(e) => setPolicyDraft({ ...current, checkIntervalMinutes: e.text })}
            layout={{ minHeight: 34 }}
          />
        </View>

        {canManage ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {policyDirty ? (
              <>
                <Button
                  compact
                  tone="primary"
                  disabled={busy}
                  label={m(msg("Save policy"))}
                  onPress={() => void handleSavePolicy()}
                />
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Reset"))}
                  onPress={() => setPolicyDraft(null)}
                />
              </>
            ) : null}
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("Run sweep now"))}
              onPress={() => void handleRunSweep()}
            />
          </View>
        ) : null}
      </View>

      <View layout={{ gap: 8, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {`${m(msg("Archived Threads"))} (${snapshot.totalCount})`}
          </Text>
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={m(msg("Refresh"))}
            onPress={() => void loadList(agentFilter, false)}
          />
        </View>

        {resolvedBots.length > 0 ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Button
              compact
              tone={agentFilter === "" ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("All bots"))}
              onPress={() => {
                setAgentFilter("");
                void loadList("", false);
              }}
            />
            {resolvedBots.map((bot) => (
              <Button
                key={bot.id}
                compact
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

        {displayedThreads.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No archived threads."))}
          </Text>
        ) : (
          displayedThreads.map((thread) => (
            <View
              key={thread.id}
              layout={{ gap: 4, padding: 8 }}
              style={{ background: theme.screen, cornerRadius: 8 }}
            >
              <Text color={theme.foreground} fontSize={13} fontWeight="medium" numberOfLines={2}>
                {thread.title || thread.threadId}
              </Text>
              <Text color={theme.secondary} fontSize={11}>
                {`${agentName(thread.agentId)} · ${reasonLabel(thread.archivedReason)} · ${thread.outcome} · ${formatDate(thread.closedAt)}`}
              </Text>
              {canManage ? (
                <View layout={{ flexDirection: "row", gap: 6, paddingTop: 2 }}>
                  <Button
                    compact
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Restore"))}
                    onPress={() => void handleRestore(thread)}
                  />
                  <Button
                    compact
                    tone="danger"
                    disabled={busy}
                    label={m(msg("Delete"))}
                    onPress={() => void handleDelete(thread)}
                  />
                </View>
              ) : null}
            </View>
          ))
        )}

        {canLoadMore ? (
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={m(msg("Load more"))}
            onPress={() => void loadList(agentFilter, pagedThreads !== null)}
          />
        ) : null}
      </View>
    </View>
  );
}
