import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { Share2Icon } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { usePortalContainer } from "../ui/portal-container";
import { ProfileShareDialog, renderProfileActivityPng } from "./ProfileShareDialog";
import {
  type HeatLevel,
  heatLevel,
  heatmapMonths,
  heatmapWeeks,
  isKnownUsageProvider,
  type ProfileAgentSummary,
  type ProfileDay,
  type ProfileStats,
} from "./profileStats";
import { PROVIDER_PRESENTATION } from "./usageProviders";

export type ProfileActivityPhase = "loading" | "ready" | "error" | "unsupported";

const MONTH_LABEL_MIN_WEEKS = 3;

const HEAT_CELL_CLASS: Record<HeatLevel, string> = {
  0: "bg-foreground/8",
  1: "bg-primary/30",
  2: "bg-primary/55",
  3: "bg-primary/78",
  4: "bg-primary",
};

function parseUtcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function formatLongDate(date: string, locale: string): string {
  const intlLocale = locale === "en" ? "en-US" : locale;
  return new Intl.DateTimeFormat(intlLocale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parseUtcDate(date));
}

function formatShortDate(date: string, locale: string): string {
  const intlLocale = locale === "en" ? "en-US" : locale;
  return new Intl.DateTimeFormat(intlLocale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(parseUtcDate(date));
}

function formatMonthLabel(date: string, locale: string): string {
  const intlLocale = locale === "en" ? "en-US" : locale;
  return new Intl.DateTimeFormat(intlLocale, {
    month: "short",
    timeZone: "UTC",
  }).format(parseUtcDate(date));
}

function formatWeekday(weekday: number, locale: string): string {
  const intlLocale = locale === "en" ? "en-US" : locale;
  return new Intl.DateTimeFormat(intlLocale, {
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(2023, 0, 1 + weekday)));
}

function monthLabelEnd(column: number, columns: number): number {
  return Math.min(column + 5, columns + 1);
}

function buildHeatmapCells(
  weeks: ReadonlyArray<ReadonlyArray<ProfileDay | null>>,
  maxTokens: number,
  maxMessages: number,
) {
  return weeks.flatMap((week, weekIndex) =>
    week.map((day, dayIndex) =>
      day !== null
        ? {
            key: day.date,
            day,
            level: heatLevel(day, maxTokens, maxMessages),
          }
        : {
            key: `empty-${weekIndex}-${dayIndex}`,
            day: null,
            level: 0 as HeatLevel,
          },
    ),
  );
}

function ProfileHeatmap({
  days,
  label,
}: {
  readonly days: readonly ProfileDay[];
  readonly label: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const ownerWindow = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const [hover, setHover] = useState<{
    readonly day: ProfileDay;
    readonly x: number;
    readonly y: number;
  } | null>(null);

  const weeks = heatmapWeeks(days);
  const maxTokens = Math.max(0, ...days.map((day) => day.tokens));
  const maxMessages = Math.max(0, ...days.map((day) => day.messages));
  const cells = buildHeatmapCells(weeks, maxTokens, maxMessages);
  const months = heatmapMonths(weeks)
    .filter((month) => weeks.length - month.week >= MONTH_LABEL_MIN_WEEKS)
    .map((month) => ({ column: month.week, label: formatMonthLabel(month.date, locale) }));

  const showDay = (day: ProfileDay, cell: HTMLElement) => {
    const rect = cell.getBoundingClientRect();
    const half = 96;
    const x = Math.min(Math.max(rect.left + rect.width / 2, half), ownerWindow.innerWidth - half);
    setHover({ day, x, y: rect.top });
  };

  const columnCount = Math.max(1, weeks.length);
  const minGridWidth = columnCount * 8 + (columnCount - 1) * 2;

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 overflow-x-auto p-1"
      onScroll={() => setHover(null)}
    >
      <div
        aria-hidden="true"
        className="grid gap-x-0.5 text-2xs text-muted-foreground"
        style={{
          minWidth: `${minGridWidth}px`,
          gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
        }}
      >
        {months.map((month) => (
          <span
            key={month.column}
            className="whitespace-nowrap"
            style={{
              gridColumn: `${month.column + 1} / ${monthLabelEnd(month.column, columnCount)}`,
            }}
          >
            {month.label}
          </span>
        ))}
      </div>
      <div
        role="img"
        aria-label={label}
        className="grid grid-flow-col grid-rows-7 gap-0.5"
        style={{
          minWidth: `${minGridWidth}px`,
          gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
        }}
        onPointerLeave={() => setHover(null)}
      >
        {cells.map((cell) => {
          const active = cell.day !== null && hover?.day.date === cell.day.date;
          return (
            <span
              key={cell.key}
              className={cn(
                "block aspect-square rounded-xs transition-transform duration-100",
                cell.day === null ? "bg-transparent" : HEAT_CELL_CLASS[cell.level],
                active && "relative z-10 scale-125 outline outline-1 outline-foreground",
              )}
              onPointerEnter={(event) => {
                if (cell.day) showDay(cell.day, event.currentTarget);
                else setHover(null);
              }}
            />
          );
        })}
      </div>
      {hover
        ? createPortal(
            <div
              aria-hidden="true"
              className="pointer-events-none fixed z-[140] -translate-x-1/2 -translate-y-[calc(100%+8px)] rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap text-popover-foreground shadow-md"
              style={{ left: `${hover.x}px`, top: `${hover.y}px` }}
            >
              <strong className="font-medium">{formatLongDate(hover.day.date, locale)}</strong>
              <div className="text-muted-foreground tabular-nums">
                {hover.day.tokens > 0
                  ? gt`${{ tokens: formatTokens(hover.day.tokens, locale) }} tokens`
                  : gt`${plural(
                      { count: hover.day.messages },
                      {
                        one: part`${{ formatted: formatCount(hover.day.messages, locale) }} message`,
                        other: part`${{ formatted: formatCount(hover.day.messages, locale) }} messages`,
                      },
                    )}`}
              </div>
            </div>,
            portalContainer ?? ownerWindow.document.body,
          )
        : null}
      <div
        aria-hidden="true"
        className="flex items-center justify-end gap-1 text-2xs text-muted-foreground"
      >
        <span>
          <T>Less</T>
        </span>
        {([0, 1, 2, 3, 4] as const).map((level) => (
          <span key={level} className={cn("block size-2.5 rounded-xs", HEAT_CELL_CLASS[level])} />
        ))}
        <span>
          <T>More</T>
        </span>
      </div>
    </div>
  );
}

function ProfileTiles({ stats }: { readonly stats: ProfileStats<ProfileAgentSummary> }) {
  const gt = useGT();
  const locale = useLocale();

  const formatDaysCount = (count: number) =>
    gt`${plural(
      { count },
      {
        one: part`${{ formatted: formatCount(count, locale) }} day`,
        other: part`${{ formatted: formatCount(count, locale) }} days`,
      },
    )}`;

  const formatRange = (start: string, end: string) =>
    start === end
      ? formatLongDate(end, locale)
      : gt`${{ start: start.slice(0, 4) === end.slice(0, 4) ? formatShortDate(start, locale) : formatLongDate(start, locale) }} – ${{ end: formatLongDate(end, locale) }}`;

  const noneLabel = gt`None yet`;
  const peakValue =
    stats.peak === null
      ? "–"
      : stats.peak.tokens > 0
        ? formatTokens(stats.peak.tokens, locale)
        : formatCount(stats.peak.messages, locale);

  const tiles = [
    {
      id: "tokens",
      label: gt`Tokens`,
      value: formatTokens(stats.tokens, locale),
      detail: gt`Active window`,
    },
    {
      id: "peak",
      label: gt`Peak day`,
      value: peakValue,
      detail: stats.peak ? formatLongDate(stats.peak.date, locale) : noneLabel,
    },
    {
      id: "messages",
      label: gt`Messages`,
      value: formatCount(stats.messages, locale),
      detail: gt`Recorded`,
    },
    {
      id: "current-streak",
      label: gt`Current streak`,
      value: formatDaysCount(stats.currentStreak),
      detail: stats.currentStreakStart
        ? gt`Since ${{ date: formatShortDate(stats.currentStreakStart, locale) }}`
        : noneLabel,
    },
    {
      id: "longest-streak",
      label: gt`Longest streak`,
      value: formatDaysCount(stats.longestStreak),
      detail: stats.longestStreakDates
        ? formatRange(stats.longestStreakDates.start, stats.longestStreakDates.end)
        : noneLabel,
    },
  ];

  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      {tiles.map((tile) => (
        <div
          key={tile.id}
          className="flex flex-col gap-1 rounded-lg border border-border/80 bg-card p-3 transition-colors hover:bg-muted/30"
        >
          <dt className="text-xs text-muted-foreground">{tile.label}</dt>
          <dd className="flex flex-col gap-0.5">
            <strong className="text-xl font-semibold text-foreground tabular-nums">
              {tile.value}
            </strong>
            <span className="truncate text-2xs text-muted-foreground">{tile.detail}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ProviderBadge({ provider }: { readonly provider: string }) {
  if (!isKnownUsageProvider(provider)) {
    return <span className="truncate">{provider}</span>;
  }
  const presentation = PROVIDER_PRESENTATION[provider];
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ProviderInstanceIcon
        driverKind={presentation.driverKind}
        displayName={presentation.label}
        iconClassName="size-3.5 shrink-0"
      />
      <span className="truncate">{presentation.label}</span>
    </span>
  );
}

export function ProfileActivity({
  phase,
  stats,
  serverName = null,
  onRetry,
}: {
  readonly phase: ProfileActivityPhase;
  readonly stats: ProfileStats<ProfileAgentSummary> | null;
  readonly serverName?: string | null;
  readonly onRetry?: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [shareOpen, setShareOpen] = useState(false);

  const title = serverName === null ? gt`Activity` : gt`Activity on ${{ server: serverName }}`;

  if (phase === "loading" && !stats) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        <div
          role="status"
          className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground"
        >
          <T>Loading activity…</T>
        </div>
      </section>
    );
  }

  if (phase === "error" && !stats) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
          <p role="alert" className="text-sm text-destructive">
            <T>Could not load activity summary.</T>
          </p>
          {onRetry ? (
            <Button variant="outline" size="xs" onClick={onRetry}>
              <T>Retry</T>
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  if (!stats) return null;

  const topProvider = stats.providers[0] ?? null;
  const topModel = stats.models[0] ?? null;
  const busiestWeekdayName =
    stats.busiestWeekday === null ? null : formatWeekday(stats.busiestWeekday, locale);

  const activeDaysDescription =
    stats.activeDays > 0
      ? gt`${plural(
          { count: stats.activeDays },
          {
            one: part`Active on ${{ formatted: formatCount(stats.activeDays, locale) }} day`,
            other: part`Active on ${{ formatted: formatCount(stats.activeDays, locale) }} days`,
          },
        )}`
      : gt`No activity recorded yet.`;

  const heatmapAriaLabel = gt`${{ tokens: formatTokens(stats.tokens, locale) }} tokens across ${plural(
    { count: stats.activeDays },
    {
      one: part`${{ formatted: formatCount(stats.activeDays, locale) }} active day`,
      other: part`${{ formatted: formatCount(stats.activeDays, locale) }} active days`,
    },
  )}`;

  const hasInsights = stats.tokens > 0 || stats.messages > 0;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-medium text-foreground">{title}</h2>
          <p className="text-xs text-muted-foreground">{activeDaysDescription}</p>
        </div>
        {hasInsights ? (
          <Button variant="outline" size="xs" onClick={() => setShareOpen(true)}>
            <Share2Icon className="size-3.5" aria-hidden="true" />
            <T>Share</T>
          </Button>
        ) : null}
      </div>

      <ProfileTiles stats={stats} />

      {stats.days.length > 0 ? (
        <div className="rounded-lg border border-border/80 bg-card p-3.5">
          <ProfileHeatmap days={stats.days} label={heatmapAriaLabel} />
        </div>
      ) : null}

      {hasInsights ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              <T>Insights</T>
            </h3>
            <dl className="divide-y divide-border/70 rounded-lg border border-border/80 bg-card px-3.5 py-1 text-sm">
              {topProvider ? (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="text-xs text-muted-foreground">
                    <T>Top provider</T>
                  </dt>
                  <dd className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                    <ProviderBadge provider={topProvider.provider} />
                    <span className="text-xs text-muted-foreground tabular-nums">
                      · {formatPercent(topProvider.share, 0, locale)}
                    </span>
                  </dd>
                </div>
              ) : null}
              {topModel ? (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="text-xs text-muted-foreground">
                    <T>Top model</T>
                  </dt>
                  <dd className="min-w-0 truncate font-medium text-foreground">{topModel.model}</dd>
                </div>
              ) : null}
              {busiestWeekdayName ? (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="text-xs text-muted-foreground">
                    <T>Busiest day</T>
                  </dt>
                  <dd className="font-medium text-foreground">{busiestWeekdayName}</dd>
                </div>
              ) : null}
              {stats.cost !== null ? (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="text-xs text-muted-foreground">
                    <T>Estimated API cost</T>
                  </dt>
                  <dd className="font-medium text-foreground tabular-nums">
                    {formatUsd(stats.cost, locale)}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>

          {stats.teammates.length > 0 ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">
                <T>Top bots</T>
              </h3>
              <ol className="divide-y divide-border/70 rounded-lg border border-border/80 bg-card px-3.5 py-1 text-sm">
                {stats.teammates.slice(0, 4).map((row) => (
                  <li
                    key={row.agent.id}
                    className="flex min-h-10 items-center gap-2.5 py-1.5 text-foreground"
                  >
                    <MemberAvatar
                      id={row.agent.id}
                      name={row.agent.name}
                      environmentId={row.agent.environmentId}
                      avatarUrl={row.agent.avatarUrl}
                      avatarSeed={row.agent.avatarSeed}
                      avatarHue={row.agent.avatarHue ?? null}
                      className="size-6 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{row.agent.name}</span>
                    <strong className="text-xs font-medium text-muted-foreground tabular-nums">
                      {formatTokens(row.tokens, locale)}
                    </strong>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
      ) : null}

      {stats.models.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Model share</T>
          </h3>
          <ul className="divide-y divide-border/50 rounded-lg border border-border/80 bg-card px-3.5 py-1 text-sm">
            {stats.models.slice(0, 8).map((model) => {
              const barColor = isKnownUsageProvider(model.provider)
                ? PROVIDER_PRESENTATION[model.provider].color
                : "var(--primary)";
              return (
                <li
                  key={`${model.provider}/${model.model}`}
                  className="grid min-h-9 grid-cols-[minmax(0,12rem)_minmax(0,1fr)_3.25rem] items-center gap-3 py-1.5"
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-foreground">
                    {isKnownUsageProvider(model.provider) ? (
                      <ProviderInstanceIcon
                        driverKind={PROVIDER_PRESENTATION[model.provider].driverKind}
                        displayName={PROVIDER_PRESENTATION[model.provider].label}
                        iconClassName="size-3.5 shrink-0"
                      />
                    ) : null}
                    <span className="truncate">{model.model}</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className="block h-2 overflow-hidden rounded-full bg-foreground/8"
                  >
                    <span
                      className="block h-full rounded-full"
                      style={{
                        width: `${Math.max(2, Math.round(model.share * 100))}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </span>
                  <span className="text-right text-xs text-muted-foreground tabular-nums">
                    {formatPercent(model.share, 0, locale)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <ProfileShareDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        createImage={() =>
          renderProfileActivityPng(stats, locale, {
            heading: title,
            tokensLabel: gt`Tokens`,
            messagesLabel: gt`Messages`,
            streakLabel: gt`Longest streak`,
            activeDaysLabel: gt`Active days`,
            topProviderLabel: gt`Top provider`,
            topModelLabel: gt`Top model`,
            costLabel: gt`Estimated API cost`,
            daysUnit: gt`days`,
          })
        }
      />
    </section>
  );
}
