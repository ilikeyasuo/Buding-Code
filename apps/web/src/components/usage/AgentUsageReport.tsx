import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotAvatarHue, OpenBotBot } from "@t3tools/contracts/openbot";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  formatCount,
  formatDateTimeShort,
  formatPercent,
  formatTokens,
  formatUsd,
} from "@t3tools/shared/usageFormat";
import type { BotUsageTotals } from "@t3tools/shared/usageMerge";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useLocale, Var, plural, part } from "gt-react";
import { MessageSquareIcon, XIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "../../lib/utils";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import { Button } from "../ui/button";
import { UsageShareBar } from "./UsageShareBar";
import { tokenTypeSegments } from "./usageBreakdown";
import { PROVIDER_PRESENTATION } from "./usageProviders";

export interface AgentUsageReportProps {
  readonly bots: readonly BotUsageTotals[];
  readonly metric: "tokens" | "cost";
  readonly loading: boolean;
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
}

interface ResolvedLiveBot {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}

function botCacheHitRate(bot: BotUsageTotals): number | null {
  const input =
    bot.totals.uncachedInputTokens + bot.totals.cachedInputTokens + bot.totals.cacheCreationTokens;
  return input === 0 ? null : bot.totals.cachedInputTokens / input;
}

function botAccentColor(bot: BotUsageTotals): string {
  if (bot.avatarHue !== null && Number.isFinite(bot.avatarHue)) {
    return `oklch(0.62 0.14 ${bot.avatarHue})`;
  }
  const primaryProvider = bot.providers[0];
  if (primaryProvider !== undefined) return PROVIDER_PRESENTATION[primaryProvider].color;
  return "var(--foreground)";
}

export function AgentUsageReport({
  bots,
  metric,
  loading,
  timeZone,
  hour12,
  hiddenProviders,
}: AgentUsageReportProps) {
  const gt = useGT();
  const locale = useLocale();
  const openBotEnvironments = useOpenBotEnvironments();
  const { open: openBotDm } = useBotDirectMessages();
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);

  const liveBotById = new Map<string, ResolvedLiveBot>();
  for (const environment of openBotEnvironments) {
    const listed = AsyncResult.getOrElse(environment.bots, () => null);
    for (const liveBot of listed?.bots ?? []) {
      if (!liveBotById.has(liveBot.id)) {
        liveBotById.set(liveBot.id, { environmentId: environment.environmentId, bot: liveBot });
      }
    }
  }

  const visibleBots = bots.filter(
    (bot) =>
      hiddenProviders.size === 0 ||
      bot.providers.length === 0 ||
      bot.providers.some((provider) => !hiddenProviders.has(provider)),
  );

  const rankedBots =
    metric === "tokens"
      ? visibleBots.toSorted(
          (left, right) =>
            right.totalTokens - left.totalTokens ||
            right.costUsd - left.costUsd ||
            left.botName.localeCompare(right.botName),
        )
      : visibleBots;

  const selectedBot =
    selectedBotId === null
      ? undefined
      : rankedBots.find((candidate) => candidate.botId === selectedBotId);

  const displayedBots = selectedBot !== undefined ? [selectedBot] : rankedBots;
  const hasLiveAction = displayedBots.some((bot) => liveBotById.has(bot.botId));
  const columnCount = hasLiveAction ? 8 : 7;

  const peak = rankedBots.reduce(
    (highest, entry) => Math.max(highest, metric === "tokens" ? entry.totalTokens : entry.costUsd),
    0,
  );

  const figureClass = cn("transition-opacity", loading && "opacity-40 delay-150");

  return (
    <div className="flex flex-col gap-3">
      {selectedBot !== undefined ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-1.5 text-xs">
          <span className="text-muted-foreground">
            <T>
              Filtered to <Var>{selectedBot.botName}</Var>
            </T>
          </span>
          <Button variant="ghost" size="xs" onClick={() => setSelectedBotId(null)}>
            <XIcon aria-hidden className="size-3" />
            <T>Show all bots</T>
          </Button>
        </div>
      ) : null}

      <div
        className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        role="region"
        aria-label={gt`Usage breakdown by bot`}
        tabIndex={0}
      >
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-right text-xs whitespace-nowrap text-muted-foreground">
              <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
              <th className="w-full py-2 text-left font-normal">
                <T>Bot</T>
              </th>
              <th className="py-2 pl-6 font-normal">
                <T>Cost</T>
              </th>
              <th className="hidden py-2 pl-6 font-normal md:table-cell">
                <T>Cache savings</T>
              </th>
              <th className="hidden py-2 pl-6 font-normal sm:table-cell">
                <T context="column heading, percentage share">Share</T>
              </th>
              <th className={cn("py-2 pl-6 font-normal", !hasLiveAction && "pr-2 lg:pr-0")}>
                <T>Tokens</T>
              </th>
              <th
                className={cn(
                  "hidden py-2 pl-6 font-normal lg:table-cell",
                  !hasLiveAction && "pr-2",
                )}
              >
                <T>Sessions</T>
              </th>
              {hasLiveAction ? (
                <th className="py-2 pr-2 pl-4 font-normal">
                  <span className="sr-only">
                    <T>Actions</T>
                  </span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {displayedBots.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="py-6 text-center text-muted-foreground">
                  <T>No bot activity in this window.</T>
                </td>
              </tr>
            ) : (
              displayedBots.map((bot) => {
                const rank = rankedBots.findIndex((entry) => entry.botId === bot.botId) + 1;
                const live = liveBotById.get(bot.botId);
                const value = metric === "tokens" ? bot.totalTokens : bot.costUsd;
                const hasBar = value > 0 && peak > 0;
                const share = metric === "tokens" ? bot.tokenShare : bot.costShare;
                const hitRate = botCacheHitRate(bot);
                const isSelected = selectedBot?.botId === bot.botId;
                const visibleModels = bot.models.slice(0, 2);
                const extraModels = bot.models.length - visibleModels.length;
                const avatarHue = (live?.bot.avatarHue ?? bot.avatarHue) as OpenBotAvatarHue | null;

                return (
                  <Fragment key={bot.botId}>
                    <tr className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:bg-muted/50">
                      <td className="py-2.5 pr-3 pl-2 text-left text-xs">{rank}</td>
                      <td className="py-2.5 text-left whitespace-normal">
                        <button
                          type="button"
                          aria-expanded={isSelected}
                          onClick={() =>
                            setSelectedBotId((current) =>
                              current === bot.botId ? null : bot.botId,
                            )
                          }
                          className="flex w-full items-center gap-2.5 text-left text-foreground outline-none focus-visible:underline"
                        >
                          <MemberAvatar
                            id={bot.botId}
                            name={bot.botName}
                            environmentId={live?.environmentId}
                            avatarUrl={live?.bot.avatarUrl}
                            avatarSeed={live?.bot.avatarSeed}
                            avatarHue={avatarHue}
                            className="size-6 shrink-0"
                          />
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="truncate font-medium text-foreground">
                                {bot.botName}
                              </span>
                              {bot.providers.map((provider) => (
                                <ProviderInstanceIcon
                                  key={provider}
                                  driverKind={PROVIDER_PRESENTATION[provider].driverKind}
                                  displayName={PROVIDER_PRESENTATION[provider].label}
                                  iconClassName="size-3 shrink-0"
                                />
                              ))}
                              {visibleModels.map((model) => (
                                <span
                                  key={model}
                                  className="max-w-36 truncate rounded bg-muted px-1.5 py-px text-2xs text-muted-foreground"
                                >
                                  {model}
                                </span>
                              ))}
                              {extraModels > 0 ? (
                                <span className="text-2xs text-muted-foreground">
                                  +{extraModels}
                                </span>
                              ) : null}
                            </span>
                            {hasBar ? (
                              <span
                                aria-hidden
                                className={cn("mt-1 block h-0.5 max-w-52", figureClass)}
                              >
                                <span
                                  className="block h-full rounded-full"
                                  style={{
                                    width: `max(0.5rem, ${(value / peak) * 100}%)`,
                                    backgroundColor: botAccentColor(bot),
                                  }}
                                />
                              </span>
                            ) : null}
                          </span>
                        </button>
                      </td>
                      <td className={cn("py-2.5 pl-6 text-foreground", figureClass)}>
                        {formatUsd(bot.costUsd, locale)}
                      </td>
                      <td className={cn("hidden py-2.5 pl-6 md:table-cell", figureClass)}>
                        {bot.cacheSavingsUsd > 0 ? formatUsd(bot.cacheSavingsUsd, locale) : "-"}
                      </td>
                      <td className={cn("hidden py-2.5 pl-6 sm:table-cell", figureClass)}>
                        {formatPercent(share, undefined, locale)}
                      </td>
                      <td
                        className={cn("py-2.5 pl-6", !hasLiveAction && "pr-2 lg:pr-0", figureClass)}
                      >
                        <div className="flex flex-col items-end">
                          <span className="text-foreground">
                            {formatTokens(bot.totalTokens, locale)}
                          </span>
                          <span className="text-2xs text-muted-foreground">
                            {gt`${{ input: formatTokens(bot.totals.uncachedInputTokens, locale) }} in · ${{ cached: formatTokens(bot.totals.cachedInputTokens, locale) }} cached · ${{ output: formatTokens(bot.totals.outputTokens, locale) }} out`}
                          </span>
                        </div>
                      </td>
                      <td
                        className={cn(
                          "hidden py-2.5 pl-6 lg:table-cell",
                          !hasLiveAction && "pr-2",
                          figureClass,
                        )}
                      >
                        {formatCount(bot.sessions, locale)}
                      </td>
                      {hasLiveAction ? (
                        <td className="py-2.5 pr-2 pl-4">
                          {live !== undefined ? (
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={gt`Open chat with ${{ name: bot.botName }}`}
                              title={gt`Open chat with ${{ name: bot.botName }}`}
                              onClick={() => void openBotDm(live.environmentId, live.bot)}
                            >
                              <MessageSquareIcon aria-hidden className="size-3.5" />
                            </Button>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                    {isSelected ? (
                      <tr className="border-b border-border/50 bg-muted/20">
                        <td colSpan={columnCount} className="px-4 py-4">
                          <div className="flex flex-col gap-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
                                <div>
                                  <dt className="text-muted-foreground">
                                    <T>Cache hit rate</T>
                                  </dt>
                                  <dd className="font-medium text-foreground tabular-nums">
                                    {hitRate === null
                                      ? "-"
                                      : formatPercent(hitRate, undefined, locale)}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-muted-foreground">
                                    <T>Cache savings</T>
                                  </dt>
                                  <dd className="font-medium text-foreground tabular-nums">
                                    {formatUsd(bot.cacheSavingsUsd, locale)}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-muted-foreground">
                                    <T>Records</T>
                                  </dt>
                                  <dd className="font-medium text-foreground tabular-nums">
                                    {formatCount(bot.records, locale)}
                                  </dd>
                                </div>
                                <div>
                                  <dt className="text-muted-foreground">
                                    <T>Sessions</T>
                                  </dt>
                                  <dd className="font-medium text-foreground tabular-nums">
                                    {gt`${plural(
                                      { count: bot.sessions },
                                      {
                                        one: part`${{ formatted: formatCount(bot.sessions, locale) }} session`,
                                        other: part`${{ formatted: formatCount(bot.sessions, locale) }} sessions`,
                                      },
                                    )}`}
                                  </dd>
                                </div>
                                {bot.lastActiveAt !== null ? (
                                  <div>
                                    <dt className="text-muted-foreground">
                                      <T>Last active</T>
                                    </dt>
                                    <dd className="font-medium text-foreground tabular-nums">
                                      {formatDateTimeShort(
                                        bot.lastActiveAt,
                                        timeZone,
                                        hour12,
                                        locale,
                                      )}
                                    </dd>
                                  </div>
                                ) : null}
                              </dl>
                              {live !== undefined ? (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => void openBotDm(live.environmentId, live.bot)}
                                >
                                  <MessageSquareIcon aria-hidden className="size-3.5" />
                                  <T>Open bot chat</T>
                                </Button>
                              ) : null}
                            </div>

                            {bot.totalTokens > 0 ? (
                              <UsageShareBar
                                label={gt`Tokens by type`}
                                segments={tokenTypeSegments(bot.totals)}
                                format={(value) => formatTokens(value, locale)}
                              />
                            ) : null}

                            {bot.models.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                <span className="text-muted-foreground">
                                  <T>Models:</T>
                                </span>
                                {bot.models.map((model) => (
                                  <span
                                    key={model}
                                    className="rounded bg-muted px-1.5 py-0.5 text-2xs text-foreground"
                                  >
                                    {model}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
