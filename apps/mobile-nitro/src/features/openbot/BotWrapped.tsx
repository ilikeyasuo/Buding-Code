import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotWrappedDaypart,
  OpenBotWrappedSummary,
} from "@t3tools/contracts/openbotWrapped";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  buildWrappedActivityCells,
  buildWrappedShareText,
  formatWrappedCostUsd,
  formatWrappedHour,
  formatWrappedTokens,
  resolveWrappedTimeZone,
  summarizeWrappedDayparts,
  wrappedProfileTitleMsg,
} from "./openbotWrappedLogic.ts";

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
  const theme = useTheme();
  return (
    <View
      layout={{ flex: 1, minWidth: 140, gap: 4, padding: 12, borderWidth: 1 }}
      style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
    >
      <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
        {label.toUpperCase()}
      </Text>
      <Text fontSize={20} fontWeight="semibold" color={theme.foreground}>
        {value}
      </Text>
      {hint ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
          {hint}
        </Text>
      ) : null}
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
  const theme = useTheme();
  if (values.length === 0) return null;
  const tail = values.slice(-20);
  const startOffset = values.length - tail.length;
  const max = tail.reduce((best, value) => (value > best ? value : best), 1);
  const bars = tail.map((value, offset) => ({
    id: `${seriesId}:w${startOffset + offset}`,
    height: Math.max(2, Math.round((value / max) * 18)),
  }));
  return (
    <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 2, height: 20 }}>
      {bars.map((bar) => (
        <View
          key={bar.id}
          layout={{ width: 4, height: bar.height }}
          style={{ background: themeColorWithAlpha(theme.primary, 0.75), cornerRadius: 2 }}
        />
      ))}
    </View>
  );
}

export function BotWrapped({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const [currentYear] = useState(() => new Date().getFullYear());
  const [year, setYear] = useState(currentYear);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [copied, setCopied] = useState(false);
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

  useEffect(() => {
    let cancelled = false;
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotWrappedSummary,
      {
        environmentId,
        input: { year, timeZone: resolveWrappedTimeZone() },
      },
      { reportFailure: false },
    ).then((result) => {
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
  }, [environmentId, year, requestKey, m]);

  const loading = fetchState.key !== requestKey;
  const summary = fetchState.summary;
  const errorText = fetchState.key === requestKey ? fetchState.errorText : null;
  const years = [currentYear, currentYear - 1];
  const shareText = summary
    ? buildWrappedShareText(summary, m(wrappedProfileTitleMsg(summary.profile)))
    : null;

  return (
    <View layout={{ gap: 16 }}>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {years.map((candidate) => {
            const active = year === candidate;
            return (
              <Pressable key={candidate} onPress={() => setYear(candidate)}>
                <View
                  layout={{
                    paddingLeft: 12,
                    paddingRight: 12,
                    paddingTop: 6,
                    paddingBottom: 6,
                    borderWidth: active ? 0 : 1,
                  }}
                  style={{
                    background: active ? theme.primary : theme.card,
                    borderColor: theme.border,
                    cornerRadius: 999,
                  }}
                >
                  <Text
                    fontSize={12}
                    fontWeight="semibold"
                    color={active ? theme.primaryForeground : theme.foreground}
                  >
                    {String(candidate)}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
        {shareText ? (
          <Button
            compact
            tone="secondary"
            label={copied ? m(msg("Copied")) : m(msg("Copy recap"))}
            onPress={() => {
              copyText(shareText);
              setCopied(true);
            }}
          />
        ) : null}
      </View>

      {loading && !summary ? (
        <View
          layout={{ alignItems: "center", padding: 24, borderWidth: 1 }}
          style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
        >
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Loading your recap…"))}
          </Text>
        </View>
      ) : null}

      {errorText ? (
        <View
          layout={{ gap: 8, padding: 14, borderWidth: 1 }}
          style={{ background: theme.card, borderColor: theme.danger, cornerRadius: 14 }}
        >
          <Text fontSize={12} color={theme.danger} numberOfLines={0}>
            {errorText}
          </Text>
          <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button
              compact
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
  const theme = useTheme();
  const dayparts = summarizeWrappedDayparts(summary);
  const cells = buildWrappedActivityCells(summary);
  const visibleCells = cells.length > 140 ? cells.slice(-140) : cells;
  const totalTokens = summary.tokens ?? summary.estimatedTotalTokens;
  const outputTokens = summary.outputTokens ?? summary.estimatedOutputTokens;
  const recapAgents = summary.agents ?? [];
  const recapModels = summary.models ?? [];
  const recapRoutines = summary.routines ?? [];

  const levelColor = (level: 0 | 1 | 2 | 3 | 4): string => {
    switch (level) {
      case 0:
        return theme.subtle;
      case 1:
        return themeColorWithAlpha(theme.primary, 0.25);
      case 2:
        return themeColorWithAlpha(theme.primary, 0.5);
      case 3:
        return themeColorWithAlpha(theme.primary, 0.75);
      case 4:
        return theme.primary;
    }
  };

  return (
    <View layout={{ gap: 14 }}>
      <View
        layout={{ gap: 6, padding: 16, borderWidth: 1 }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 16 }}
      >
        <Text fontSize={11} fontWeight="medium" color={theme.primaryText}>
          {m(msg`OpenBot Wrapped ${{ year: summary.year }}`).toUpperCase()}
        </Text>
        <Text fontSize={22} fontWeight="semibold" color={theme.foreground}>
          {m(wrappedProfileTitleMsg(summary.profile))}
        </Text>
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {summary.start && summary.end
            ? m(
                msg`${{ start: summary.start }} to ${{ end: summary.end }} · ${{ tz: summary.timeZone }}`,
              )
            : m(msg`Time zone: ${{ tz: summary.timeZone }}`)}
        </Text>
      </View>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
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

      <View
        layout={{ gap: 8, padding: 14, borderWidth: 1 }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
      >
        <View
          layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Activity heatmap"))}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {summary.daily && summary.daily.length > 0
              ? m(msg`${{ days: summary.daily.length }} days tracked`)
              : m(msg("Last 42 days"))}
          </Text>
        </View>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
          {visibleCells.map((cell) => (
            <View
              key={cell.index}
              layout={{ width: 10, height: 10 }}
              style={{ background: levelColor(cell.level), cornerRadius: 2 }}
            />
          ))}
        </View>
        {summary.busiestDay ? (
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {m(
              msg`Busiest day: ${{ day: summary.busiestDay }} (${{ count: summary.busiestDayCount }}) · Peak hour: ${{ hour: formatWrappedHour(summary.peakHour) }}`,
            )}
          </Text>
        ) : null}
      </View>

      <View
        layout={{ gap: 10, padding: 14, borderWidth: 1 }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
      >
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {m(msg("Time of day"))}
        </Text>
        {dayparts.map((part) => {
          const pct = Math.round(part.share * 100);
          return (
            <View key={part.kind} layout={{ gap: 4 }}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                  {daypartLabel(part.kind, m)}
                </Text>
                <Text fontSize={12} color={theme.secondary}>
                  {`${part.total.toLocaleString()} (${pct}%)`}
                </Text>
              </View>
              <View
                layout={{ height: 6, width: "100%", overflow: "hidden" }}
                style={{ background: theme.subtle, cornerRadius: 999 }}
              >
                <View
                  layout={{ height: 6, width: `${Math.max(2, pct)}%` }}
                  style={{ background: theme.primary, cornerRadius: 999 }}
                />
              </View>
            </View>
          );
        })}
      </View>

      {recapAgents.length > 0 || summary.topBots.length > 0 ? (
        <View
          layout={{ gap: 10, padding: 14, borderWidth: 1 }}
          style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Top bots"))}
          </Text>
          {recapAgents.length > 0
            ? recapAgents.slice(0, 6).map((agent, index) => (
                <View
                  key={agent.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <Text
                      fontSize={12}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {`${index + 1}. ${agent.name}`}
                    </Text>
                    <Text fontSize={11} color={theme.secondary}>
                      {m(msg`${{ turns: agent.turns.toLocaleString() }} turns`)}
                    </Text>
                  </View>
                  <WeeklySparkline seriesId={`agent:${agent.id}`} values={agent.weekly} />
                </View>
              ))
            : summary.topBots.slice(0, 6).map((bot, index) => (
                <View
                  key={bot.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <Text
                      fontSize={12}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {`${index + 1}. ${bot.name}`}
                    </Text>
                    <Text fontSize={11} color={theme.secondary}>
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
        <View
          layout={{ gap: 10, padding: 14, borderWidth: 1 }}
          style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Top models"))}
          </Text>
          {recapModels.length > 0
            ? recapModels.slice(0, 6).map((model) => (
                <View
                  key={model.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <Text
                      fontSize={12}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {model.id}
                    </Text>
                    <Text fontSize={11} color={theme.secondary}>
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
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <Text
                      fontSize={12}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {model.model}
                    </Text>
                    <Text fontSize={11} color={theme.secondary}>
                      {`${model.provider} · ${formatWrappedTokens(model.estimatedTokens)} · ${formatWrappedCostUsd(model.estimatedCostUsd)}`}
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
        <View
          layout={{ gap: 8, padding: 14, borderWidth: 1 }}
          style={{ background: theme.card, borderColor: theme.border, cornerRadius: 14 }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Routines"))}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {m(
              msg`${{ count: summary.routineCount }} routines · ${{ runs: (summary.scheduledRoutineRuns || summary.routineRuns).toLocaleString() }} scheduled runs`,
            )}
          </Text>
          {recapRoutines.slice(0, 5).map((routine) => (
            <View
              key={routine.id}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1, minWidth: 0 }}>
                <Text fontSize={12} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {routine.name}
                </Text>
                <Text fontSize={11} color={theme.secondary}>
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
