import { formatCount, formatDayShort, formatUsd } from "@t3tools/shared/usageFormat";
import { part, plural, T, useGT, useLocale } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { PROVIDER_PRESENTATION } from "./usageProviders";
import {
  type UsagePlanChoices,
  type UsageProviderSavings,
  type UsageSavings,
  type UsageSavingsProvider,
  usagePlanId,
  usagePlanIds,
  usageSubscriptionPlan,
} from "./usageSavings";

const COUNT_UP_MS = 1400;

function formatWholeDollars(value: number, locale: string): string {
  const intlLocale = locale === "en" ? "en-US" : locale;
  return new Intl.NumberFormat(intlLocale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatMultipleValue(value: number, locale: string): string {
  const intlLocale = locale === "en" ? "en-US" : locale;
  return new Intl.NumberFormat(intlLocale, {
    maximumFractionDigits: 1,
  }).format(value);
}

function useCountUp(target: number): number {
  const ownerWindow = useOwnerWindow();
  const reducedMotion =
    typeof ownerWindow.matchMedia === "function" &&
    ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [shown, setShown] = useState(0);
  const currentRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one-shot count-up animation driven by requestAnimationFrame
  useEffect(() => {
    if (reducedMotion || currentRef.current === target) {
      currentRef.current = target;
      return;
    }
    const from = currentRef.current;
    const start = ownerWindow.performance.now();
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / COUNT_UP_MS));
      const next = from + (target - from) * (1 - (1 - progress) ** 4);
      currentRef.current = next;
      setShown(next);
      if (progress < 1) {
        frame = ownerWindow.requestAnimationFrame(step);
      }
    };
    frame = ownerWindow.requestAnimationFrame(step);
    return () => ownerWindow.cancelAnimationFrame(frame);
  }, [target, reducedMotion, ownerWindow]);

  return reducedMotion ? target : shown;
}

function sharePercent(value: number, scale: number): string {
  return `${scale > 0 ? (Math.max(0, value) / scale) * 100 : 0}%`;
}

function CountMoney({
  value,
  whole = false,
  formatLabel,
}: {
  readonly value: number;
  readonly whole?: boolean;
  readonly formatLabel?: (amount: string) => string;
}) {
  const locale = useLocale();
  const shown = useCountUp(value);
  const renderAmount = (amount: number) =>
    whole ? formatWholeDollars(amount, locale) : formatUsd(amount, locale);
  const animated = renderAmount(shown);
  const exact = renderAmount(value);
  return (
    <>
      <span aria-hidden="true">{formatLabel ? formatLabel(animated) : animated}</span>
      <span className="sr-only">{formatLabel ? formatLabel(exact) : exact}</span>
    </>
  );
}

interface PlanControls {
  readonly plans: UsagePlanChoices;
  readonly onPlan: (provider: UsageSavingsProvider, planId: string) => void;
}

function PlanSelect({
  provider,
  plans,
  onPlan,
}: { readonly provider: UsageSavingsProvider } & PlanControls) {
  const gt = useGT();
  const locale = useLocale();
  const value = usagePlanId(provider, plans);
  const planIds = usagePlanIds(provider);
  const formatPlanOption = (planId: string) => {
    const plan = usageSubscriptionPlan(provider, planId);
    if (!plan) return gt`API key / pay-as-you-go`;
    const price = Number.isInteger(plan.monthlyUsd)
      ? formatWholeDollars(plan.monthlyUsd, locale)
      : formatUsd(plan.monthlyUsd, locale);
    return gt`${{ plan: plan.name }} (${{ price }}/mo)`;
  };

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string" && next !== value) onPlan(provider, next);
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={gt`Plan for ${{ provider: PROVIDER_PRESENTATION[provider].label }}`}
      >
        <SelectValue>{formatPlanOption(value)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start">
        {planIds.map((planId) => (
          <SelectItem key={planId} value={planId}>
            {formatPlanOption(planId)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function ProviderName({ provider }: { readonly provider: UsageSavingsProvider }) {
  const presentation = PROVIDER_PRESENTATION[provider];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-foreground">
      <ProviderInstanceIcon
        driverKind={presentation.driverKind}
        displayName={presentation.label}
        iconClassName="size-4 shrink-0"
      />
      <span>{presentation.label}</span>
    </span>
  );
}

function CompareBars({ savings }: { readonly savings: UsageSavings }) {
  const gt = useGT();
  const locale = useLocale();
  const scale = Math.max(savings.coveredApiUsd, savings.planUsd);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-[5.5rem_minmax(0,1fr)_5.5rem] items-center gap-3">
        <span className="text-xs text-muted-foreground">
          <T>API price</T>
        </span>
        <div className="flex h-7 gap-0.5 overflow-hidden" aria-hidden="true">
          {savings.covered.map((row) => (
            <span
              key={row.provider}
              className="block h-full min-w-0 rounded-sm transition-[width] duration-300 ease-out"
              style={{
                width: sharePercent(row.apiUsd, scale),
                backgroundColor: PROVIDER_PRESENTATION[row.provider].color,
              }}
            />
          ))}
        </div>
        <strong className="text-right text-sm font-semibold text-foreground tabular-nums">
          {formatUsd(savings.coveredApiUsd, locale)}
        </strong>
      </div>
      <div className="grid grid-cols-[5.5rem_minmax(0,1fr)_5.5rem] items-center gap-3">
        <span className="text-xs text-muted-foreground">
          <T>Your plans</T>
        </span>
        <div className="flex h-7 gap-0.5 overflow-hidden">
          <span
            aria-hidden="true"
            className="block h-full min-w-0 rounded-sm bg-muted-foreground/45 transition-[width] duration-300 ease-out"
            style={{ width: sharePercent(savings.planUsd, scale) }}
          />
          {savings.savedUsd > 0 ? (
            <span
              className="flex h-full min-w-0 items-center justify-center overflow-hidden rounded-sm border border-dashed border-success/70 bg-success/12 px-1.5 transition-[width] duration-300 ease-out"
              style={{ width: sharePercent(savings.savedUsd, scale) }}
            >
              <span className="truncate text-xs font-semibold text-success-foreground tabular-nums">
                {gt`Saved ${{ amount: formatUsd(savings.savedUsd, locale) }}`}
              </span>
            </span>
          ) : null}
        </div>
        <strong className="text-right text-sm font-semibold text-foreground tabular-nums">
          {formatUsd(savings.planUsd, locale)}
        </strong>
      </div>
    </div>
  );
}

function ProviderCard({
  row,
  plans,
  onPlan,
}: { readonly row: UsageProviderSavings } & PlanControls) {
  const gt = useGT();
  const locale = useLocale();
  const saved = row.savedUsd;
  const hasGain = (saved ?? 0) > 0;

  return (
    <li className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-background/70 p-3">
      <div className="flex items-center justify-between gap-2">
        <ProviderName provider={row.provider} />
        {saved === null ? (
          <strong className="text-xs font-medium text-muted-foreground">
            <T>Not counted</T>
          </strong>
        ) : hasGain ? (
          <strong className="text-sm font-semibold text-success-foreground tabular-nums">
            {gt`+${{ amount: formatUsd(saved, locale) }}`}
          </strong>
        ) : null}
      </div>
      <PlanSelect provider={row.provider} plans={plans} onPlan={onPlan} />
      <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span>{gt`${{ amount: formatUsd(row.apiUsd, locale) }} API`}</span>
        {saved !== null ? (
          <span>{gt`${{ amount: formatUsd(row.paidUsd, locale) }} plan`}</span>
        ) : null}
      </p>
    </li>
  );
}

function SavingsHero({
  savings,
  plan,
}: {
  readonly savings: UsageSavings;
  readonly plan?: ReactNode;
}) {
  const gt = useGT();
  const locale = useLocale();
  const titleText = gt`${plural(
    { count: savings.days },
    {
      one: part`Saved in ${{ count: savings.days }} day`,
      other: part`Saved in ${{ count: savings.days }} days`,
    },
  )}`;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-6 pr-8">
        <div className="flex min-w-0 flex-col">
          <p className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {titleText}
          </p>
          <p className="my-2 text-4xl leading-none font-bold tracking-tight whitespace-nowrap text-success-foreground tabular-nums">
            <CountMoney value={savings.savedUsd} />
          </p>
          <p className="text-sm text-foreground tabular-nums">
            <CountMoney
              value={savings.yearlyUsd}
              whole
              formatLabel={(amount) => gt`~${{ amount }}/year at this pace`}
            />
          </p>
          {plan}
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5">
          {savings.multiple !== null ? (
            <div className="col-span-2 flex flex-col items-end text-right">
              <dt className="text-xs text-muted-foreground">
                <T>Value per dollar</T>
              </dt>
              <dd className="text-2xl leading-tight font-bold tracking-tight text-success-foreground tabular-nums">
                {gt`${{ value: formatMultipleValue(savings.multiple, locale) }}×`}
              </dd>
            </div>
          ) : null}
          {savings.planUsd > 0 ? (
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs text-muted-foreground">
                <T>Paid off</T>
              </dt>
              <dd className="text-sm font-semibold text-foreground tabular-nums">
                {savings.paidOff ? (
                  gt`${{ date: formatDayShort(savings.paidOff.date, locale) }} (day ${{ day: formatCount(savings.paidOff.day, locale) }})`
                ) : (
                  <T>Not yet</T>
                )}
              </dd>
            </div>
          ) : null}
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">
              <T>Per day</T>
            </dt>
            <dd className="text-sm font-semibold text-foreground tabular-nums">
              {formatUsd(savings.dailyUsd, locale)}
            </dd>
          </div>
        </dl>
      </div>
      <CompareBars savings={savings} />
    </>
  );
}

export function UsageSavingsBand({
  savings,
  collapsed,
  onCollapsedChange,
  plans,
  onPlan,
}: {
  readonly savings: UsageSavings;
  readonly collapsed: boolean;
  readonly onCollapsedChange: (collapsed: boolean) => void;
} & PlanControls) {
  const gt = useGT();
  const locale = useLocale();
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const collapseRef = useRef<HTMLButtonElement | null>(null);

  if (savings.rows.length === 0) return null;

  const hasSaved = savings.savedUsd > 0;
  const single = hasSaved && savings.rows.length === 1 ? (savings.rows[0] ?? null) : null;
  const titleText = hasSaved
    ? gt`${plural(
        { count: savings.days },
        {
          one: part`Saved in ${{ count: savings.days }} day`,
          other: part`Saved in ${{ count: savings.days }} days`,
        },
      )}`
    : gt`Your plans`;

  const handleToggleCollapsed = (nextCollapsed: boolean) => {
    onCollapsedChange(nextCollapsed);
    queueMicrotask(() => {
      if (nextCollapsed) {
        toggleRef.current?.focus();
      } else {
        collapseRef.current?.focus();
      }
    });
  };

  if (collapsed) {
    return (
      <section
        aria-label={gt`Subscription savings`}
        className="overflow-hidden rounded-xl border border-border bg-card"
      >
        <button
          ref={toggleRef}
          type="button"
          aria-expanded="false"
          onClick={() => handleToggleCollapsed(false)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {titleText}
          </span>
          {hasSaved ? (
            <strong className="text-sm font-semibold text-success-foreground tabular-nums">
              {formatUsd(savings.savedUsd, locale)}
            </strong>
          ) : null}
          <ChevronDownIcon className="ms-auto size-4 text-muted-foreground" aria-hidden="true" />
        </button>
      </section>
    );
  }

  return (
    <section
      aria-label={gt`Subscription savings`}
      className={cn(
        "relative flex flex-col gap-5 overflow-hidden rounded-xl border p-5",
        hasSaved
          ? "border-success/25 bg-gradient-to-br from-success/8 via-card to-success/5"
          : "border-border bg-card",
      )}
    >
      <div className="absolute top-3 right-3">
        <Button
          ref={collapseRef}
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Collapse subscription savings`}
          aria-expanded="true"
          onClick={() => handleToggleCollapsed(true)}
        >
          <ChevronUpIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>

      {hasSaved ? (
        <SavingsHero
          savings={savings}
          plan={
            single ? (
              <div className="mt-3 flex flex-wrap items-center gap-2.5">
                <ProviderName provider={single.provider} />
                <div className="w-56">
                  <PlanSelect provider={single.provider} plans={plans} onPlan={onPlan} />
                </div>
              </div>
            ) : null
          }
        />
      ) : (
        <p className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          <T>Your plans</T>
        </p>
      )}

      {single === null ? (
        <ul
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
          aria-label={gt`Savings by provider`}
        >
          {savings.rows.map((row) => (
            <ProviderCard key={row.provider} row={row} plans={plans} onPlan={onPlan} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
