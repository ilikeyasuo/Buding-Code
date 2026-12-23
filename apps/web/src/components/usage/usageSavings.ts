import type { UsageProviderKind } from "@t3tools/contracts";
import type { DailyTotals, MergedUsage } from "@t3tools/shared/usageMerge";

export const API_KEY_PLAN_ID = "api-key";

export interface UsageSubscriptionPlan {
  readonly id: string;
  readonly name: string;
  readonly monthlyUsd: number;
}

export const usageSubscriptionPlans = {
  codex: [
    { id: "chatgpt-free", name: "ChatGPT Free", monthlyUsd: 0 },
    { id: "chatgpt-go", name: "ChatGPT Go", monthlyUsd: 8 },
    { id: "chatgpt-plus", name: "ChatGPT Plus", monthlyUsd: 20 },
    { id: "chatgpt-pro-100", name: "ChatGPT Pro", monthlyUsd: 100 },
    { id: "chatgpt-pro", name: "ChatGPT Pro", monthlyUsd: 200 },
    { id: "chatgpt-pro-500", name: "ChatGPT Pro", monthlyUsd: 500 },
  ],
  claude: [
    { id: "claude-pro", name: "Claude Pro", monthlyUsd: 20 },
    { id: "claude-max-5x", name: "Claude Max", monthlyUsd: 100 },
    { id: "claude-max-20x", name: "Claude Ultra", monthlyUsd: 200 },
  ],
  antigravity: [
    { id: "google-ai-pro", name: "Google AI Pro", monthlyUsd: 19.99 },
    { id: "google-ai-ultra", name: "Google AI Ultra", monthlyUsd: 99.99 },
    { id: "google-ai-ultra-20x", name: "Google AI Ultra", monthlyUsd: 199.99 },
  ],
  grok: [
    { id: "supergrok", name: "SuperGrok", monthlyUsd: 30 },
    { id: "x-super", name: "X Super", monthlyUsd: 100 },
    { id: "x-ultra", name: "X Ultra", monthlyUsd: 200 },
    { id: "supergrok-heavy", name: "SuperGrok Heavy", monthlyUsd: 300 },
  ],
} as const satisfies Partial<Record<UsageProviderKind, readonly UsageSubscriptionPlan[]>>;

export type UsageSavingsProvider = keyof typeof usageSubscriptionPlans;
export type UsagePlanChoices = Readonly<Partial<Record<UsageSavingsProvider, string>>>;

const DEFAULT_PLAN_IDS: Record<UsageSavingsProvider, string> = {
  codex: "chatgpt-plus",
  claude: "claude-pro",
  antigravity: "google-ai-pro",
  grok: "supergrok",
};

export function isUsageSavingsProvider(value: string): value is UsageSavingsProvider {
  return Object.hasOwn(usageSubscriptionPlans, value);
}

export function usagePlanIds(provider: UsageSavingsProvider): readonly string[] {
  return [...usageSubscriptionPlans[provider].map((plan) => plan.id), API_KEY_PLAN_ID];
}

export function usagePlanId(
  provider: UsageSavingsProvider,
  choices: Readonly<Record<string, string | undefined>>,
): string {
  const chosen = choices[provider];
  return chosen !== undefined && usagePlanIds(provider).includes(chosen)
    ? chosen
    : DEFAULT_PLAN_IDS[provider];
}

export function usageSubscriptionPlan(
  provider: UsageSavingsProvider,
  planId: string,
): UsageSubscriptionPlan | null {
  return usageSubscriptionPlans[provider].find((plan) => plan.id === planId) ?? null;
}

export interface UsageProviderSavings {
  readonly provider: UsageSavingsProvider;
  readonly planId: string;
  readonly plan: UsageSubscriptionPlan | null;
  readonly apiUsd: number;
  readonly paidUsd: number;
  readonly savedUsd: number | null;
}

export interface UsagePaidOff {
  readonly date: string;
  readonly day: number;
}

export interface UsageSavings {
  readonly rows: readonly UsageProviderSavings[];
  readonly covered: readonly UsageProviderSavings[];
  readonly days: number;
  readonly coveredApiUsd: number;
  readonly planUsd: number;
  readonly savedUsd: number;
  readonly dailyUsd: number;
  readonly yearlyUsd: number;
  readonly multiple: number | null;
  readonly paidOff: UsagePaidOff | null;
}

function periodMonths(days: number): number {
  return days >= 365 ? 12 : days / 30;
}

function paidOffDay(
  daily: readonly DailyTotals[],
  dates: readonly string[],
  covered: ReadonlySet<UsageSavingsProvider>,
  planUsd: number,
): UsagePaidOff | null {
  if (planUsd <= 0) return null;
  const byDay = new Map<string, number>();
  for (const date of dates) byDay.set(date, 0);
  for (const row of daily) {
    if (!byDay.has(row.day)) continue;
    let dayCost = byDay.get(row.day) ?? 0;
    for (const provider of covered) {
      dayCost += row.byProvider.get(provider)?.costUsd ?? 0;
    }
    byDay.set(row.day, dayCost);
  }
  let total = 0;
  let day = 0;
  for (const [date, cost] of byDay) {
    total += cost;
    day += 1;
    if (total >= planUsd) return { date, day };
  }
  return null;
}

export function computeUsageSavings(
  merged: Pick<MergedUsage, "providers" | "daily">,
  windowDates: readonly string[],
  choices: Readonly<Record<string, string | undefined>>,
  periodDays?: number,
): UsageSavings {
  const dates = windowDates.length > 0 ? windowDates : merged.daily.map((row) => row.day);
  const days = Math.max(1, periodDays ?? dates.length);
  const months = periodMonths(days);

  const rows: UsageProviderSavings[] = merged.providers
    .flatMap((row): UsageProviderSavings[] => {
      if (!isUsageSavingsProvider(row.provider) || row.costUsd <= 0) return [];
      const planId = usagePlanId(row.provider, choices);
      const plan = usageSubscriptionPlan(row.provider, planId);
      const apiUsd = row.costUsd;
      const paidUsd = plan ? plan.monthlyUsd * months : apiUsd;
      return [
        {
          provider: row.provider,
          planId,
          plan,
          apiUsd,
          paidUsd,
          savedUsd: plan ? apiUsd - paidUsd : null,
        },
      ];
    })
    .toSorted((left, right) => right.apiUsd - left.apiUsd);

  const covered = rows.filter((row) => row.plan !== null);
  const coveredApiUsd = covered.reduce((sum, row) => sum + row.apiUsd, 0);
  const planUsd = covered.reduce((sum, row) => sum + row.paidUsd, 0);
  const savedUsd = coveredApiUsd - planUsd;

  return {
    rows,
    covered,
    days,
    coveredApiUsd,
    planUsd,
    savedUsd,
    dailyUsd: savedUsd / days,
    yearlyUsd: days >= 365 ? savedUsd : (savedUsd / days) * 365,
    multiple: planUsd > 0 ? coveredApiUsd / planUsd : null,
    paidOff:
      covered.length > 0
        ? paidOffDay(merged.daily, dates, new Set(covered.map((row) => row.provider)), planUsd)
        : null,
  };
}
