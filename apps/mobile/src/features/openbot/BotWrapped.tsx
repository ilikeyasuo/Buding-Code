import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotWrappedDaypart,
  OpenBotWrappedSummary,
} from "@t3tools/contracts/openbotWrapped";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Share, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  buildWrappedActivityCells,
  buildWrappedShareText,
  formatWrappedCostUsd,
  formatWrappedHour,
  formatWrappedTokens,
  resolveWrappedTimeZone,
  summarizeWrappedDayparts,
  wrappedProfileTitleMsg,
} from "./openbotWrappedLogic";

const HEATMAP_LEVEL_CLASSES: Readonly<Record<0 | 1 | 2 | 3 | 4, string>> = {
  0: "bg-subtle",
  1: "bg-primary/25",
  2: "bg-primary/50",
  3: "bg-primary/75",
  4: "bg-primary",
};

function daypartLabel(kind: OpenBotWrappedDaypart, m: ReturnType<typeof useMessages>): string {
  switch (kind) {
    case "morning":
      return m(msg("Morning"));
    case "afternoon":
      return m(msg("Afternoon"));
    case "evening":
      return m(msg("Evening"));
    case "night":
      return m(msg("Night"));
  }
}

function MetricTile({
  label,
  value,
  hint,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string | undefined;
}) {
  return (
    <View className="min-w-[46%] flex-1 gap-1 rounded-2xl border border-border-subtle bg-card p-3">
      <Text className="text-[11px] font-t3-medium uppercase tracking-wider text-foreground-muted">
        {label}
      </Text>
      <Text className="font-t3-semibold text-xl tabular-nums text-foreground">{value}</Text>
      {hint ? <Text className="text-xs text-foreground-muted">{hint}</Text> : null}
    </View>
  );
}

function WeeklySparkline({
  seriesId,
  values,
}: {
  readonly seriesId: string;
  readonly values: ReadonlyArray<number>;
}) {
  if (values.length === 0) return null;
  const tail = values.slice(-20);
  const startOffset = values.length - tail.length;
  const max = tail.reduce((best, value) => (value > best ? value : best), 1);
  const bars = tail.map((value, offset) => ({
    id: `${seriesId}:w${startOffset + offset}`,
    height: Math.max(2, Math.round((value / max) * 18)),
  }));
  return (
    <View className="h-5 flex-row items-end gap-0.5">
      {bars.map((bar) => (
        <View
          key={bar.id}
          className="w-1 rounded-full bg-primary/70"
          style={{ height: bar.height }}
        />
      ))}
    </View>
  );
}

export function BotWrapped({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const [currentYear] = useState(() => new Date().getFullYear());
  const [year, setYear] = useState(currentYear);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestKey = `${environmentId}:${year}:${reloadNonce}`;
  const [fetchState, setFetchState] = useState<{
    readonly key: string;
    readonly summary: OpenBotWrappedSummary | null;
    readonly errorText: string | null;
  }>({
    key: "",
    summary: null,
    errorText: null,
  });
  const runWrapped = useAtomCommand(serverEnvironment.openbotWrappedSummary, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch server openbotWrappedSummary when environment, selected year, or retry trigger changes
  useEffect(() => {
    let cancelled = false;
    void runWrapped({
      environmentId,
      input: { year, timeZone: resolveWrappedTimeZone() },
    }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        setFetchState({ key: requestKey, summary: result.value, errorText: null });
      } else {
        setFetchState((prev) => ({
          key: requestKey,
          summary: prev.summary,
          errorText: m(msg("Could not load OpenBot Wrapped from this server.")),
        }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [environmentId, year, requestKey, runWrapped, m]);

  const loading = fetchState.key !== requestKey;
  const summary = fetchState.summary;
  const errorText = fetchState.key === requestKey ? fetchState.errorText : null;
  const years = [currentYear, currentYear - 1];
  const shareText = summary
    ? buildWrappedShareText(summary, m(wrappedProfileTitleMsg(summary.profile)))
    : null;

  return (
    <View className="gap-4">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="flex-row items-center gap-2">
          {years.map((candidate) => (
            <Pressable
              key={candidate}
              accessibilityRole="button"
              onPress={() => setYear(candidate)}
              className={`rounded-full px-3 py-1.5 ${
                year === candidate ? "bg-primary" : "border border-border-subtle bg-card"
              }`}
            >
              <Text
                className={`font-t3-semibold text-xs ${
                  year === candidate ? "text-primary-foreground" : "text-foreground"
                }`}
              >
                {candidate}
              </Text>
            </Pressable>
          ))}
        </View>
        <View className="flex-row items-center gap-2">
          {shareText ? (
            <>
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Copy"))}
                onPress={() => copyTextWithHaptic(shareText)}
              />
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Share"))}
                onPress={() => {
                  void Share.share({ message: shareText }).catch(() => undefined);
                }}
              />
            </>
          ) : null}
        </View>
      </View>

      {loading && !summary ? (
        <View className="items-center gap-2 rounded-2xl border border-border-subtle bg-card p-8">
          <ActivityIndicator />
          <Text className="text-xs text-foreground-muted">{m(msg("Loading your recap…"))}</Text>
        </View>
      ) : null}

      {errorText ? (
        <View className="gap-2 rounded-2xl border border-danger/50 bg-card p-4">
          <Text className="text-xs text-danger-foreground">{errorText}</Text>
          <View className="flex-row justify-end">
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Retry"))}
              onPress={() => setReloadNonce((n) => n + 1)}
            />
          </View>
        </View>
      ) : null}

      {summary ? <WrappedBody summary={summary} /> : null}
    </View>
  );
}

function WrappedBody({ summary }: { readonly summary: OpenBotWrappedSummary }) {
  const m = useMessages();
  const dayparts = summarizeWrappedDayparts(summary);
  const cells = buildWrappedActivityCells(summary);
  const visibleCells = cells.length > 140 ? cells.slice(-140) : cells;
  const totalTokens = summary.tokens ?? summary.estimatedTotalTokens;
  const outputTokens = summary.outputTokens ?? summary.estimatedOutputTokens;
  const recapAgents = summary.agents ?? [];
  const recapModels = summary.models ?? [];
  const recapRoutines = summary.routines ?? [];

  return (
    <View className="gap-4">
      <View className="gap-1.5 rounded-2xl border border-border-subtle bg-card p-4">
        <Text className="font-t3-medium text-[11px] uppercase tracking-wider text-primary-text">
          {m(msg`OpenBot Wrapped ${{ year: summary.year }}`)}
        </Text>
        <Text className="font-t3-semibold text-2xl text-foreground">
          {m(wrappedProfileTitleMsg(summary.profile))}
        </Text>
        <Text className="text-xs text-foreground-secondary">
          {summary.start && summary.end
            ? m(
                msg`${{ start: summary.start }} to ${{ end: summary.end }} · ${{ tz: summary.timeZone }}`,
              )
            : m(msg`Time zone: ${{ tz: summary.timeZone }}`)}
        </Text>
      </View>

      <View className="flex-row flex-wrap gap-2.5">
        <MetricTile
          label={m(msg("Messages"))}
          value={summary.totalMessages.toLocaleString()}
          hint={m(
            msg`${{ user: summary.totalUserMessages.toLocaleString() }} you · ${{ bots: summary.totalAssistantMessages.toLocaleString() }} bots`,
          )}
        />
        <MetricTile
          label={m(msg("Active days"))}
          value={String(summary.activeDays)}
          hint={m(msg`Longest streak: ${{ days: summary.longestStreak }}d`)}
        />
        <MetricTile
          label={m(msg("Bots & channels"))}
          value={`${summary.activeAgents ?? summary.totalBots} / ${summary.totalChannels}`}
          hint={m(msg`${{ threads: summary.totalThreads.toLocaleString() }} threads`)}
        />
        <MetricTile
          label={m(msg("Tokens & cost"))}
          value={formatWrappedTokens(totalTokens)}
          hint={m(
            msg`${{ out: formatWrappedTokens(outputTokens) }} out · ${{ cost: formatWrappedCostUsd(summary.estimatedCostUsd) }}`,
          )}
        />
      </View>

      <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-4">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="font-t3-semibold text-sm text-foreground">
            {m(msg("Activity heatmap"))}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {summary.daily && summary.daily.length > 0
              ? m(msg`${{ days: summary.daily.length }} days tracked`)
              : m(msg("Last 42 days"))}
          </Text>
        </View>
        <View className="flex-row flex-wrap gap-1">
          {visibleCells.map((cell) => (
            <View
              key={cell.index}
              className={`size-2.5 rounded-[2px] ${HEATMAP_LEVEL_CLASSES[cell.level]}`}
            />
          ))}
        </View>
        {summary.busiestDay ? (
          <Text className="text-xs text-foreground-muted">
            {m(
              msg`Busiest day: ${{ day: summary.busiestDay }} (${{ count: summary.busiestDayCount }}) · Peak hour: ${{ hour: formatWrappedHour(summary.peakHour) }}`,
            )}
          </Text>
        ) : null}
      </View>

      <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-4">
        <Text className="font-t3-semibold text-sm text-foreground">{m(msg("Time of day"))}</Text>
        {dayparts.map((part) => {
          const pct = Math.round(part.share * 100);
          return (
            <View key={part.kind} className="gap-1">
              <View className="flex-row items-center justify-between">
                <Text className="text-xs font-t3-medium text-foreground">
                  {daypartLabel(part.kind, m)}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">
                  {part.total.toLocaleString()} ({pct}%)
                </Text>
              </View>
              <View className="h-2 w-full overflow-hidden rounded-full bg-subtle">
                <View
                  className="h-2 rounded-full bg-primary"
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              </View>
            </View>
          );
        })}
      </View>

      {recapAgents.length > 0 || summary.topBots.length > 0 ? (
        <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-4">
          <Text className="font-t3-semibold text-sm text-foreground">{m(msg("Top bots"))}</Text>
          {recapAgents.length > 0
            ? recapAgents.slice(0, 6).map((agent, index) => (
                <View
                  key={agent.id}
                  className="flex-row items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-b-0 last:pb-0"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                      {index + 1}. {agent.name}
                    </Text>
                    <Text className="text-[11px] text-foreground-muted">
                      {m(msg`${{ turns: agent.turns.toLocaleString() }} turns`)}
                    </Text>
                  </View>
                  <WeeklySparkline seriesId={`agent:${agent.id}`} values={agent.weekly} />
                </View>
              ))
            : summary.topBots.slice(0, 6).map((bot, index) => (
                <View
                  key={bot.id}
                  className="flex-row items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-b-0 last:pb-0"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                      {index + 1}. {bot.name}
                    </Text>
                    <Text className="text-[11px] text-foreground-muted">
                      {m(
                        msg`${{ messages: bot.messages.toLocaleString() }} messages · ${{ threads: bot.threads }} threads`,
                      )}
                    </Text>
                  </View>
                  {bot.weekly ? (
                    <WeeklySparkline seriesId={`bot:${bot.id}`} values={bot.weekly} />
                  ) : null}
                </View>
              ))}
        </View>
      ) : null}

      {recapModels.length > 0 || summary.topModels.length > 0 ? (
        <View className="gap-2.5 rounded-2xl border border-border-subtle bg-card p-4">
          <Text className="font-t3-semibold text-sm text-foreground">{m(msg("Top models"))}</Text>
          {recapModels.length > 0
            ? recapModels.slice(0, 6).map((model) => (
                <View
                  key={model.id}
                  className="flex-row items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-b-0 last:pb-0"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                      {model.id}
                    </Text>
                    <Text className="text-[11px] text-foreground-muted">
                      {m(
                        msg`${{ turns: model.turns.toLocaleString() }} turns · ${{ tokens: formatWrappedTokens(model.tokens) }} tokens`,
                      )}
                    </Text>
                  </View>
                  <WeeklySparkline seriesId={`model:${model.id}`} values={model.weekly} />
                </View>
              ))
            : summary.topModels.slice(0, 6).map((model) => (
                <View
                  key={`${model.provider}:${model.model}`}
                  className="flex-row items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-b-0 last:pb-0"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                      {model.model}
                    </Text>
                    <Text className="text-[11px] text-foreground-muted">
                      {model.provider} · {formatWrappedTokens(model.estimatedTokens)} ·{" "}
                      {formatWrappedCostUsd(model.estimatedCostUsd)}
                    </Text>
                  </View>
                  {model.weekly ? (
                    <WeeklySparkline seriesId={`topmodel:${model.model}`} values={model.weekly} />
                  ) : null}
                </View>
              ))}
        </View>
      ) : null}

      {recapRoutines.length > 0 || summary.routineCount > 0 ? (
        <View className="gap-2 rounded-2xl border border-border-subtle bg-card p-4">
          <Text className="font-t3-semibold text-sm text-foreground">{m(msg("Routines"))}</Text>
          <Text className="text-xs text-foreground-muted">
            {m(
              msg`${{ count: summary.routineCount }} routines · ${{ runs: (summary.scheduledRoutineRuns || summary.routineRuns).toLocaleString() }} scheduled runs`,
            )}
          </Text>
          {recapRoutines.slice(0, 5).map((routine) => (
            <View
              key={routine.id}
              className="flex-row items-center justify-between gap-2 border-b border-border-subtle pb-2 last:border-b-0 last:pb-0"
            >
              <View className="min-w-0 flex-1">
                <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                  {routine.name}
                </Text>
                <Text className="text-[11px] text-foreground-muted">
                  {m(msg`${{ runs: routine.scheduledRuns.toLocaleString() }} runs`)}
                </Text>
              </View>
              <WeeklySparkline seriesId={`routine:${routine.id}`} values={routine.weekly} />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}
