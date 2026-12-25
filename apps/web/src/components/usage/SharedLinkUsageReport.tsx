import type { SharedLinkUsageTotals } from "@t3tools/client-runtime/usage/shared-link-usage";
import type { UsageSharedLinkStatus } from "@t3tools/contracts/usage";
import {
  formatCount,
  formatDateTimeShort,
  formatPercent,
  formatTokens,
  formatUsd,
} from "@t3tools/shared/usageFormat";
import { T, Var, part, plural, useGT, useLocale } from "gt-react";
import { Link2Icon, XIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { UsageShareBar } from "./UsageShareBar";
import { tokenTypeSegments } from "./usageBreakdown";
import { PROVIDER_PRESENTATION } from "./usageProviders";

export interface SharedLinkUsageReportProps {
  readonly links: readonly SharedLinkUsageTotals[];
  readonly metric: "tokens" | "cost";
  readonly loading: boolean;
  readonly timeZone: string;
  readonly hour12: boolean;
}

const STATUS_BADGE_VARIANT = {
  active: "success",
  expired: "warning",
  revoked: "error",
} as const satisfies Record<UsageSharedLinkStatus, "success" | "warning" | "error">;

function linkCacheHitRate(link: SharedLinkUsageTotals): number | null {
  const input =
    link.totals.uncachedInputTokens +
    link.totals.cachedInputTokens +
    link.totals.cacheCreationTokens;
  return input === 0 ? null : link.totals.cachedInputTokens / input;
}

function linkAccentColor(link: SharedLinkUsageTotals): string {
  const primaryProvider = link.models[0]?.provider;
  if (primaryProvider !== undefined) return PROVIDER_PRESENTATION[primaryProvider].color;
  return "var(--foreground)";
}

function statusLabel(status: UsageSharedLinkStatus, gt: ReturnType<typeof useGT>): string {
  switch (status) {
    case "active":
      return gt({ context: "shared link status" })`Active`;
    case "expired":
      return gt({ context: "shared link status" })`Expired`;
    case "revoked":
      return gt({ context: "shared link status" })`Revoked`;
  }
}

function linkTitle(link: SharedLinkUsageTotals, gt: ReturnType<typeof useGT>): string {
  if (link.label !== null) return link.label;
  if (link.sandboxName !== undefined) return link.sandboxName;
  return gt`Shared link ${{ id: link.pairingLinkId.slice(0, 8) }}`;
}

export function SharedLinkUsageReport({
  links,
  metric,
  loading,
  timeZone,
  hour12,
}: SharedLinkUsageReportProps) {
  const gt = useGT();
  const locale = useLocale();
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);

  const rankedLinks =
    metric === "tokens"
      ? links.toSorted(
          (left, right) =>
            right.totalTokens - left.totalTokens ||
            right.costUsd - left.costUsd ||
            linkTitle(left, gt).localeCompare(linkTitle(right, gt)),
        )
      : links;

  const selectedLink =
    selectedLinkId === null
      ? undefined
      : rankedLinks.find((candidate) => candidate.pairingLinkId === selectedLinkId);

  const displayedLinks = selectedLink !== undefined ? [selectedLink] : rankedLinks;
  const peak = rankedLinks.reduce(
    (highest, entry) => Math.max(highest, metric === "tokens" ? entry.totalTokens : entry.costUsd),
    0,
  );
  const figureClass = cn("transition-opacity", loading && "opacity-40 delay-150");

  return (
    <div className="flex flex-col gap-3">
      {selectedLink !== undefined ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/30 px-3 py-1.5 text-xs">
          <span className="text-muted-foreground">
            <T>
              Filtered to <Var>{linkTitle(selectedLink, gt)}</Var>
            </T>
          </span>
          <Button variant="ghost" size="xs" onClick={() => setSelectedLinkId(null)}>
            <XIcon aria-hidden className="size-3" />
            <T>Show all links</T>
          </Button>
        </div>
      ) : null}

      <div
        className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        role="region"
        aria-label={gt`Usage breakdown by shared link`}
        tabIndex={0}
      >
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-right text-xs whitespace-nowrap text-muted-foreground">
              <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
              <th className="w-full py-2 text-left font-normal">
                <T>Shared link</T>
              </th>
              <th className="py-2 pl-6 font-normal">
                <T>Cost</T>
              </th>
              <th className="hidden py-2 pl-6 font-normal sm:table-cell">
                <T context="column heading, percentage share">Share</T>
              </th>
              <th className="py-2 pl-6 font-normal lg:pr-0">
                <T>Tokens</T>
              </th>
              <th className="hidden py-2 pr-2 pl-6 font-normal lg:table-cell">
                <T>Turns</T>
              </th>
            </tr>
          </thead>
          <tbody>
            {displayedLinks.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-muted-foreground">
                  <T>No shared link activity in this window.</T>
                </td>
              </tr>
            ) : (
              displayedLinks.map((link) => {
                const rank =
                  rankedLinks.findIndex((entry) => entry.pairingLinkId === link.pairingLinkId) + 1;
                const title = linkTitle(link, gt);
                const showSandboxSubtitle =
                  link.sandboxName !== undefined && link.sandboxName !== title;
                const value = metric === "tokens" ? link.totalTokens : link.costUsd;
                const hasBar = value > 0 && peak > 0;
                const share = metric === "tokens" ? link.tokenShare : link.costShare;
                const hitRate = linkCacheHitRate(link);
                const isSelected = selectedLink?.pairingLinkId === link.pairingLinkId;
                const visibleModels = link.models.slice(0, 2);
                const extraModels = link.models.length - visibleModels.length;

                return (
                  <Fragment key={link.pairingLinkId}>
                    <tr className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:bg-muted/50">
                      <td className="py-2.5 pr-3 pl-2 text-left text-xs">{rank}</td>
                      <td className="py-2.5 text-left whitespace-normal">
                        <button
                          type="button"
                          aria-expanded={isSelected}
                          onClick={() =>
                            setSelectedLinkId((current) =>
                              current === link.pairingLinkId ? null : link.pairingLinkId,
                            )
                          }
                          className="flex w-full items-center gap-2.5 text-left text-foreground outline-none focus-visible:underline"
                        >
                          <span
                            aria-hidden
                            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
                          >
                            <Link2Icon className="size-3.5" />
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span dir="auto" className="truncate font-medium text-foreground">
                                {title}
                              </span>
                              <Badge size="sm" variant={STATUS_BADGE_VARIANT[link.status]}>
                                {statusLabel(link.status, gt)}
                              </Badge>
                              {showSandboxSubtitle ? (
                                <span
                                  dir="auto"
                                  className="max-w-40 truncate text-xs text-muted-foreground"
                                >
                                  {link.sandboxName}
                                </span>
                              ) : null}
                              {visibleModels.map((model) => (
                                <span
                                  key={`${model.provider}:${model.model}`}
                                  className="inline-flex max-w-36 items-center gap-1 truncate rounded bg-muted px-1.5 py-px text-2xs text-muted-foreground"
                                >
                                  <ProviderInstanceIcon
                                    driverKind={PROVIDER_PRESENTATION[model.provider].driverKind}
                                    displayName={PROVIDER_PRESENTATION[model.provider].label}
                                    iconClassName="size-3 shrink-0"
                                  />
                                  <span className="truncate">{model.model}</span>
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
                                    backgroundColor: linkAccentColor(link),
                                  }}
                                />
                              </span>
                            ) : null}
                          </span>
                        </button>
                      </td>
                      <td className={cn("py-2.5 pl-6 text-foreground", figureClass)}>
                        {formatUsd(link.costUsd, locale)}
                      </td>
                      <td className={cn("hidden py-2.5 pl-6 sm:table-cell", figureClass)}>
                        {formatPercent(share, undefined, locale)}
                      </td>
                      <td className={cn("py-2.5 pr-2 pl-6 lg:pr-0", figureClass)}>
                        <div className="flex flex-col items-end">
                          <span className="text-foreground">
                            {formatTokens(link.totalTokens, locale)}
                          </span>
                          <span className="text-2xs text-muted-foreground">
                            {gt`${{ input: formatTokens(link.totals.uncachedInputTokens, locale) }} in · ${{ cached: formatTokens(link.totals.cachedInputTokens, locale) }} cached · ${{ output: formatTokens(link.totals.outputTokens, locale) }} out`}
                          </span>
                        </div>
                      </td>
                      <td className={cn("hidden py-2.5 pr-2 pl-6 lg:table-cell", figureClass)}>
                        {formatCount(link.turns, locale)}
                      </td>
                    </tr>
                    {isSelected ? (
                      <tr className="border-b border-border/50 bg-muted/20">
                        <td colSpan={6} className="px-4 py-4">
                          <div className="flex flex-col gap-4">
                            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
                              {link.sandboxName !== undefined ? (
                                <div>
                                  <dt className="text-muted-foreground">
                                    <T>Sandbox</T>
                                  </dt>
                                  <dd dir="auto" className="font-medium text-foreground">
                                    {link.sandboxName}
                                  </dd>
                                </div>
                              ) : null}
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
                                  <T>Turns</T>
                                </dt>
                                <dd className="font-medium text-foreground tabular-nums">
                                  {gt`${plural(
                                    { count: link.turns },
                                    {
                                      one: part`${{ formatted: formatCount(link.turns, locale) }} turn`,
                                      other: part`${{ formatted: formatCount(link.turns, locale) }} turns`,
                                    },
                                  )}`}
                                </dd>
                              </div>
                              {link.lastActiveAt !== null ? (
                                <div>
                                  <dt className="text-muted-foreground">
                                    <T>Last active</T>
                                  </dt>
                                  <dd className="font-medium text-foreground tabular-nums">
                                    {formatDateTimeShort(
                                      link.lastActiveAt,
                                      timeZone,
                                      hour12,
                                      locale,
                                    )}
                                  </dd>
                                </div>
                              ) : null}
                            </dl>

                            {link.totalTokens > 0 ? (
                              <UsageShareBar
                                label={gt`Tokens by type`}
                                segments={tokenTypeSegments(link.totals)}
                                format={(segmentValue) => formatTokens(segmentValue, locale)}
                              />
                            ) : null}

                            {link.models.length > 0 ? (
                              <div className="flex flex-col gap-2">
                                <h3 className="text-xs font-medium text-muted-foreground">
                                  <T>By model</T>
                                </h3>
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="border-b border-border/70 text-right text-muted-foreground">
                                      <th className="py-1.5 pr-4 text-left font-normal">
                                        <T>Model</T>
                                      </th>
                                      <th className="py-1.5 pl-4 font-normal">
                                        <T>Turns</T>
                                      </th>
                                      <th className="py-1.5 pl-4 font-normal">
                                        <T>Cost</T>
                                      </th>
                                      <th className="py-1.5 pl-4 font-normal">
                                        <T>Tokens</T>
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {link.models.map((model) => (
                                      <tr
                                        key={`${model.provider}:${model.model}`}
                                        className="border-b border-border/40 text-right text-muted-foreground tabular-nums last:border-b-0"
                                      >
                                        <td className="py-1.5 pr-4 text-left">
                                          <span className="inline-flex items-center gap-1.5 text-foreground">
                                            <ProviderInstanceIcon
                                              driverKind={
                                                PROVIDER_PRESENTATION[model.provider].driverKind
                                              }
                                              displayName={
                                                PROVIDER_PRESENTATION[model.provider].label
                                              }
                                              iconClassName="size-3 shrink-0"
                                            />
                                            <span>{model.model}</span>
                                          </span>
                                        </td>
                                        <td className="py-1.5 pl-4">
                                          {formatCount(model.turns, locale)}
                                        </td>
                                        <td className="py-1.5 pl-4 text-foreground">
                                          {formatUsd(model.costUsd, locale)}
                                        </td>
                                        <td className="py-1.5 pl-4">
                                          <div className="flex flex-col items-end">
                                            <span className="text-foreground">
                                              {formatTokens(model.totalTokens, locale)}
                                            </span>
                                            <span className="text-2xs text-muted-foreground">
                                              {gt`${{ input: formatTokens(model.totals.uncachedInputTokens, locale) }} in · ${{ cached: formatTokens(model.totals.cachedInputTokens, locale) }} cached · ${{ output: formatTokens(model.totals.outputTokens, locale) }} out`}
                                            </span>
                                          </div>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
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
