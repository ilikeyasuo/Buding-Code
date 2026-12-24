import type {
  OpenBotCrmCustomer,
  OpenBotCrmEvery,
  OpenBotCrmMethod,
  OpenBotCrmPayment,
  OpenBotCrmSource,
  OpenBotCrmTone,
} from "@t3tools/contracts/openbotCrm";

export type CrmPlanItem = OpenBotCrmCustomer["plans"][number];
export type CrmSourceErrorCode = NonNullable<OpenBotCrmSource["errorCode"]>;

export const CRM_LIMITS = {
  name: 200,
  text: 500,
  notes: 4000,
  label: 80,
  tag: 40,
  splitParts: 24,
  amountMinor: 1_000_000_000_000,
} as const;

export const CRM_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "CAD",
  "AUD",
  "CHF",
  "JPY",
  "PLN",
  "BRL",
] as const;

export const CRM_METHODS: readonly OpenBotCrmMethod[] = [
  "stripe",
  "transfer",
  "crypto",
  "paypal",
  "cash",
];

export const CRM_EVERY: readonly OpenBotCrmEvery[] = ["month", "quarter", "year", "once"];

const CRM_BUILTIN_STATUS_IDS = ["lead", "customer", "former"] as const;
export type CrmBuiltinStatusId = (typeof CRM_BUILTIN_STATUS_IDS)[number];

export const CRM_TEXT_FIELDS = [
  "name",
  "contactName",
  "contactEmail",
  "phone",
  "billingEmail",
  "domain",
  "taxId",
  "address",
  "stripeCustomerId",
  "notes",
] as const;
export type CrmTextField = (typeof CRM_TEXT_FIELDS)[number];

export const CRM_PRIVATE_PARTS = [
  "amounts",
  "dates",
  "status",
  "tags",
  "plans",
  "method",
  "owner",
] as const;
export type CrmPrivatePart = (typeof CRM_PRIVATE_PARTS)[number];

export const CRM_PRIVATE_FIELDS = [...CRM_TEXT_FIELDS, ...CRM_PRIVATE_PARTS] as const;
export type CrmPrivateField = (typeof CRM_PRIVATE_FIELDS)[number];

export const STRIPE_KEY_PAGE =
  "https://dashboard.stripe.com/apikeys/create?name=OpenBot&permissions%5B%5D=rak_customer_read&permissions%5B%5D=rak_invoice_read&permissions%5B%5D=rak_subscription_read&permissions%5B%5D=rak_product_read&permissions%5B%5D=rak_plan_read";

export const STRIPE_KEY_PATTERN = /^rk_(live|test)_[A-Za-z0-9]+$/u;
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export type CrmCustomerText = Record<CrmTextField, string>;

export type CrmCustomerInput = Partial<CrmCustomerText> & {
  name: string;
  statusId?: string;
  ownerAgentId?: string | null;
  method?: OpenBotCrmMethod | null;
  currency: string;
  tagIds?: string[];
};

export type CrmCustomerPatch = Partial<CrmCustomerText> & {
  statusId?: string;
  ownerAgentId?: string | null;
  method?: OpenBotCrmMethod | null;
  currency?: string;
};

export interface CrmPlanInput {
  customerId: string;
  name: string;
  amountMinor: number;
  every: OpenBotCrmEvery;
  startsOn: string;
}

export interface CrmPlanPatch {
  name?: string;
  amountMinor?: number;
  every?: OpenBotCrmEvery;
}

export interface CrmPaymentInput {
  customerId: string;
  label: string;
  amountMinor: number;
  dueOn: string;
  method?: OpenBotCrmMethod | null;
  paidAt?: string | null;
}

export interface CrmPaymentPatch {
  label?: string;
  amountMinor?: number;
  dueOn?: string;
  method?: OpenBotCrmMethod | null;
}

export interface CrmSplitPart {
  amountMinor: number;
  dueOn: string;
}

export type CrmProposedChange =
  | { kind: "customer-create"; customer: CrmCustomerInput }
  | { kind: "customer-update"; customerId: string; patch: CrmCustomerPatch }
  | { kind: "customer-tags"; customerId: string; tagIds: string[] }
  | { kind: "plan-create"; plan: CrmPlanInput }
  | { kind: "plan-update"; planId: string; patch: CrmPlanPatch }
  | { kind: "plan-end"; planId: string; endsOn: string }
  | { kind: "payment-create"; payment: CrmPaymentInput }
  | { kind: "payment-update"; paymentId: string; patch: CrmPaymentPatch }
  | { kind: "payment-paid"; paymentIds: string[]; paidAt: string | null }
  | { kind: "payment-split"; paymentId: string; parts: CrmSplitPart[] };

export type CrmChange =
  | Exclude<CrmProposedChange, { kind: "customer-update" }>
  | {
      kind: "customer-update";
      customerId: string;
      patch: CrmCustomerPatch;
      baseRevision: number;
    }
  | { kind: "customer-delete"; customerId: string }
  | { kind: "tag-create"; label: string }
  | { kind: "tag-delete"; tagId: string }
  | { kind: "status-create"; label: string }
  | { kind: "status-rename"; statusId: string; label: string }
  | { kind: "status-delete"; statusId: string; replaceWith: string }
  | { kind: "plan-delete"; planId: string }
  | { kind: "payment-delete"; paymentId: string }
  | { kind: "private-fields"; fields: CrmPrivateField[] }
  | { kind: "agent-access"; agentIds: string[] }
  | { kind: "proposal-decide"; proposalId: string; approve: boolean };

export type CrmPayView = "upcoming" | "late" | "history" | "all";
export type CrmPayState = "paid" | "late" | "upcoming";

export type CrmDialogState =
  | { kind: "customer-create" }
  | { kind: "customer-edit"; customerId: string }
  | { kind: "plan-create"; customerId: string }
  | { kind: "plan-edit"; customerId: string; planId: string }
  | { kind: "plan-end"; customerId: string; planId: string }
  | { kind: "payment-create"; customerId: string | null }
  | { kind: "payment-edit"; payment: OpenBotCrmPayment }
  | { kind: "payment-split"; payment: OpenBotCrmPayment };

export type CrmBadgeVariant =
  | "default"
  | "destructive"
  | "error"
  | "info"
  | "outline"
  | "secondary"
  | "success"
  | "warning";

export function toneToBadgeVariant(tone: OpenBotCrmTone | undefined): CrmBadgeVariant {
  switch (tone) {
    case "info-light":
      return "info";
    case "warning-light":
      return "warning";
    case "success-light":
      return "success";
    case "primary-light":
      return "default";
    case "outline":
      return "outline";
    default:
      return "secondary";
  }
}

export function isBuiltinStatusId(id: string): id is CrmBuiltinStatusId {
  return id === "lead" || id === "customer" || id === "former";
}

const DAY_MS = 86_400_000;

function pad2(part: number): string {
  return String(part).padStart(2, "0");
}

function isoDate(at: Date): string {
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
}

export function todayIso(): string {
  return isoDate(new Date());
}

export function localDateOf(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp.slice(0, 10) : isoDate(date);
}

function dayNumber(iso: string): number {
  const [year = 1970, month = 1, day = 1] = iso.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

export function addDays(iso: string, days: number): string {
  const [year = 1970, month = 1, day = 1] = iso.split("-").map(Number);
  return isoDate(new Date(year, month - 1, day + days, 12));
}

export function formatShortDate(iso: string): string {
  if (!ISO_DATE_PATTERN.test(iso)) return iso;
  const [year = 1970, month = 1, day = 1] = iso.split("-").map(Number);
  try {
    return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(
      new Date(year, month - 1, day, 12),
    );
  } catch {
    return iso;
  }
}

export function formatDateWithYear(iso: string): string {
  if (!ISO_DATE_PATTERN.test(iso)) return iso;
  const [year = 1970, month = 1, day = 1] = iso.split("-").map(Number);
  try {
    return new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(new Date(year, month - 1, day, 12));
  } catch {
    return iso;
  }
}

export function formatTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return timestamp.slice(0, 16).replace("T", " ");
  }
}

export function payState(payment: OpenBotCrmPayment, today: string): CrmPayState {
  if (payment.paidAt !== null) return "paid";
  return daysBetween(today, payment.dueOn) < 0 ? "late" : "upcoming";
}

export function daysLate(payment: OpenBotCrmPayment, today: string): number {
  const end = payment.paidAt === null ? today : localDateOf(payment.paidAt);
  return Math.max(0, daysBetween(payment.dueOn, end));
}

export function inPayView(payment: OpenBotCrmPayment, view: CrmPayView, today: string): boolean {
  if (view === "all") return true;
  if (view === "history") return payment.paidAt !== null;
  return payState(payment, today) === view;
}

const fractionCache = new Map<string, number>();

function fractionDigits(currency: string): number {
  const code = currency || "USD";
  const cached = fractionCache.get(code);
  if (cached !== undefined) return cached;
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions()
        .maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  fractionCache.set(code, digits);
  return digits;
}

export function formatMoney(minor: number, currency: string): string {
  const code = currency || "USD";
  const digits = fractionDigits(code);
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
    }).format(minor / 10 ** digits);
  } catch {
    return `${(minor / 10 ** digits).toFixed(digits)} ${code}`;
  }
}

export function moneyInput(minor: number, currency: string): string {
  const digits = fractionDigits(currency);
  return (minor / 10 ** digits).toFixed(digits);
}

export function parseMoney(text: string, currency: string): number | null {
  const clean = text.trim().replace(/\s/gu, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/u.test(clean)) return null;
  const digits = fractionDigits(currency);
  const [whole = "0", fraction = ""] = clean.split(".");
  if (fraction.length > digits) return null;
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, "0") || "0");
  return Number.isSafeInteger(minor) && minor <= CRM_LIMITS.amountMinor ? minor : null;
}

export interface CurrencyTotal {
  currency: string;
  minor: number;
}

export function totalsByCurrency<R>(
  rows: readonly R[],
  amount: (row: R) => number,
  currency: (row: R) => string,
): CurrencyTotal[] {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const value = amount(row);
    if (value === 0) continue;
    const code = currency(row) || "USD";
    sums.set(code, (sums.get(code) ?? 0) + value);
  }
  return [...sums.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, minor]) => ({ currency: code, minor }));
}

export function formatCurrencyTotals(totals: readonly CurrencyTotal[]): string {
  if (totals.length === 0) return formatMoney(0, "USD");
  return totals.map((item) => formatMoney(item.minor, item.currency)).join(" · ");
}

export function monthlyMinor(plan: CrmPlanItem): number {
  if (plan.every === "month") return plan.amountMinor;
  if (plan.every === "quarter") return Math.round(plan.amountMinor / 3);
  if (plan.every === "year") return Math.round(plan.amountMinor / 12);
  return 0;
}

export function activePlans(customer: OpenBotCrmCustomer, today: string): CrmPlanItem[] {
  return customer.plans.filter(
    (plan) => plan.endsOn === null || daysBetween(today, plan.endsOn) >= 0,
  );
}

export function usualCurrency(customers: readonly OpenBotCrmCustomer[]): string {
  const counts = new Map<string, number>();
  for (const customer of customers) {
    counts.set(customer.currency, (counts.get(customer.currency) ?? 0) + 1);
  }
  let best = "USD";
  let most = 0;
  for (const [currency, count] of counts) {
    if (count > most) {
      best = currency;
      most = count;
    }
  }
  return best;
}

export function isCustomerCurrencyLocked(customer: OpenBotCrmCustomer): boolean {
  return customer.plans.length > 0 || customer.openMinor > 0 || customer.paidMinor > 0;
}

export function downloadCsv(
  filename: string,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): void {
  const safe = (value: string) => (/^[=+@\t\r]|^-(?!\d)/u.test(value) ? `'${value}` : value);
  const escapeCell = (raw: string) => {
    const value = safe(raw);
    return /[",\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  };
  const lines = [
    headers.map(escapeCell).join(","),
    ...rows.map((row) => row.map(escapeCell).join(",")),
  ];
  const blob = new Blob([`${lines.join("\n")}\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseProposedChange(value: unknown): CrmProposedChange | null {
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  switch (value.kind) {
    case "customer-create":
    case "customer-update":
    case "customer-tags":
    case "plan-create":
    case "plan-update":
    case "plan-end":
    case "payment-create":
    case "payment-update":
    case "payment-paid":
    case "payment-split":
      return value as unknown as CrmProposedChange;
    default:
      return null;
  }
}

export function isMethodValue(value: string | null | undefined): value is OpenBotCrmMethod {
  return (
    value === "stripe" ||
    value === "transfer" ||
    value === "crypto" ||
    value === "paypal" ||
    value === "cash"
  );
}

export function isEveryValue(value: string | null | undefined): value is OpenBotCrmEvery {
  return value === "month" || value === "quarter" || value === "year" || value === "once";
}

export function isSourceErrorCode(value: string | null): value is CrmSourceErrorCode {
  return (
    value === "invalid-key" ||
    value === "permission" ||
    value === "rate-limited" ||
    value === "network" ||
    value === "stripe"
  );
}
