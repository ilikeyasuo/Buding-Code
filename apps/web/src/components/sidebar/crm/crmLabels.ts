import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmActivity,
  OpenBotCrmCustomer,
  OpenBotCrmEvery,
  OpenBotCrmMethod,
  OpenBotCrmOverview,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
} from "@t3tools/contracts/openbotCrm";
import { msg, part, plural, type useMessages } from "gt-react";

import {
  type CrmBuiltinStatusId,
  type CrmPayView,
  type CrmPrivateField,
  type CrmProposedChange,
  type CrmSourceErrorCode,
  type CrmTextField,
  daysBetween,
  formatDateWithYear,
  formatMoney,
  formatShortDate,
  isBuiltinStatusId,
  isEveryValue,
  isMethodValue,
  localDateOf,
  parseProposedChange,
} from "./crmHelpers";

type MessageResolver = ReturnType<typeof useMessages>;

const BUILTIN_STATUS_LABELS: Record<CrmBuiltinStatusId, string> = {
  lead: msg("Lead"),
  customer: msg("Customer"),
  former: msg("Former"),
};

const METHOD_LABELS: Record<OpenBotCrmMethod, string> = {
  stripe: msg("Stripe"),
  transfer: msg("Bank transfer"),
  crypto: msg("Crypto"),
  paypal: msg("PayPal"),
  cash: msg("Cash"),
};

const EVERY_LABELS: Record<OpenBotCrmEvery, string> = {
  month: msg("Monthly"),
  quarter: msg("Quarterly"),
  year: msg("Yearly"),
  once: msg("One-time"),
};

export const PAY_VIEW_LABELS: Record<CrmPayView, string> = {
  upcoming: msg("Upcoming"),
  late: msg("Late"),
  history: msg("Paid"),
  all: msg("All"),
};

const TEXT_FIELD_LABELS: Record<CrmTextField, string> = {
  name: msg("Company / Name"),
  contactName: msg("Contact name"),
  contactEmail: msg("Contact email"),
  phone: msg("Phone"),
  billingEmail: msg("Billing email"),
  domain: msg("Domain"),
  taxId: msg("Tax ID"),
  address: msg("Address"),
  stripeCustomerId: msg("Stripe customer ID"),
  notes: msg("Notes"),
};

export const PRIVATE_FIELD_LABELS: Record<CrmPrivateField, string> = {
  ...TEXT_FIELD_LABELS,
  amounts: msg("Amounts"),
  dates: msg("Dates"),
  status: msg("Status"),
  tags: msg("Tags"),
  plans: msg("Plans"),
  method: msg("Payment method"),
  owner: msg("Owner bot"),
};

export const SOURCE_ERROR_LABELS: Record<CrmSourceErrorCode, string> = {
  "invalid-key": msg("The Stripe API key was rejected. Disconnect and reconnect with a valid key."),
  permission: msg(
    "This Stripe key is missing required read permissions (Customers, Invoices, Subscriptions, Products, Plans).",
  ),
  "rate-limited": msg("Stripe rate-limited the sync. Try syncing again in a moment."),
  network: msg("Could not reach Stripe over the network. Try syncing again."),
  stripe: msg("Stripe returned an unexpected error while syncing."),
};

const PATCH_FIELD_LABELS: Record<string, string> = {
  ...TEXT_FIELD_LABELS,
  statusId: msg("Status"),
  ownerAgentId: msg("Owner bot"),
  method: msg("Payment method"),
  currency: msg("Currency"),
};

const PLAN_FIELD_LABELS: Record<string, string> = {
  name: msg("Plan name"),
  amountMinor: msg("Amount"),
  every: msg("Interval"),
  startsOn: msg("Starts on"),
  endsOn: msg("Ends on"),
};

const PAYMENT_FIELD_LABELS: Record<string, string> = {
  label: msg("Label"),
  amountMinor: msg("Amount"),
  dueOn: msg("Due date"),
  method: msg("Payment method"),
  paidAt: msg("Paid date"),
};

export function resolveStatusLabel(
  m: MessageResolver,
  overview: OpenBotCrmOverview,
  statusId: string,
): string {
  const found = overview.statuses.find((item) => item.id === statusId);
  if (found?.label) return found.label;
  if (isBuiltinStatusId(statusId)) return m(BUILTIN_STATUS_LABELS[statusId]);
  return statusId;
}

export function resolveMethodLabel(m: MessageResolver, method: OpenBotCrmMethod | null): string {
  if (method === null) return m(msg("None"));
  return m(METHOD_LABELS[method]);
}

export function resolveEveryLabel(m: MessageResolver, every: OpenBotCrmEvery): string {
  return m(EVERY_LABELS[every]);
}

export function resolvePlanPrice(
  m: MessageResolver,
  amountMinor: number,
  every: OpenBotCrmEvery,
  currency: string,
): string {
  const amount = formatMoney(amountMinor, currency);
  switch (every) {
    case "month":
      return m(msg`${{ amount }}/mo`);
    case "quarter":
      return m(msg`${{ amount }}/qtr`);
    case "year":
      return m(msg`${{ amount }}/yr`);
    case "once":
      return m(msg`${{ amount }} once`);
  }
}

export function resolveDueLabel(m: MessageResolver, dueOn: string, today: string): string {
  const days = daysBetween(today, dueOn);
  if (days < 0) {
    const count = -days;
    return m(
      msg`${plural({ count }, { one: part`${{ count }}d late`, other: part`${{ count }}d late` })}`,
    );
  }
  if (days === 0) return m(msg("Due today"));
  if (days === 1) return m(msg("Due tomorrow"));
  return m(
    msg`${plural({ count: days }, { one: part`In ${{ count: days }}d`, other: part`In ${{ count: days }}d` })}`,
  );
}

export function resolveTimingLabel(m: MessageResolver, lateDays: number): string {
  if (lateDays <= 0) return m(msg("On time"));
  return m(
    msg`${plural({ count: lateDays }, { one: part`${{ count: lateDays }}d late`, other: part`${{ count: lateDays }}d late` })}`,
  );
}

export interface CrmLookupContext {
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly payments: readonly OpenBotCrmPayment[];
  readonly bots: readonly OpenBotBot[];
}

function findBotName(m: MessageResolver, bots: readonly OpenBotBot[], id: string | null): string {
  if (!id) return m(msg("Unassigned"));
  return bots.find((bot) => bot.id === id)?.name ?? id;
}

function findCustomer(
  customers: readonly OpenBotCrmCustomer[],
  id: string | null | undefined,
): OpenBotCrmCustomer | undefined {
  if (!id) return undefined;
  return customers.find((item) => item.id === id);
}

function findPlan(customers: readonly OpenBotCrmCustomer[], planId: string) {
  for (const customer of customers) {
    const plan = customer.plans.find((item) => item.id === planId);
    if (plan) return { plan, customer };
  }
  return undefined;
}

function formatPatchValue(
  m: MessageResolver,
  ctx: CrmLookupContext,
  field: string,
  raw: unknown,
  currency: string,
): string {
  if (raw === null || raw === undefined || raw === "") return m(msg("Empty"));
  if (field === "statusId" && typeof raw === "string") {
    return resolveStatusLabel(m, ctx.overview, raw);
  }
  if (field === "ownerAgentId") {
    return findBotName(m, ctx.bots, typeof raw === "string" ? raw : null);
  }
  if (field === "method") {
    return isMethodValue(typeof raw === "string" ? raw : null)
      ? resolveMethodLabel(m, raw as OpenBotCrmMethod)
      : m(msg("None"));
  }
  if (field === "every" && typeof raw === "string" && isEveryValue(raw)) {
    return resolveEveryLabel(m, raw);
  }
  if (field === "amountMinor" && typeof raw === "number") {
    return formatMoney(raw, currency);
  }
  if (
    (field === "dueOn" || field === "startsOn" || field === "endsOn") &&
    typeof raw === "string"
  ) {
    return formatDateWithYear(raw);
  }
  if (field === "paidAt" && typeof raw === "string") {
    return formatDateWithYear(localDateOf(raw));
  }
  if (field === "tagIds" && Array.isArray(raw)) {
    const labels = raw
      .filter((id): id is string => typeof id === "string")
      .map((id) => ctx.overview.tags.find((tag) => tag.id === id)?.label ?? id);
    return labels.length > 0 ? labels.join(", ") : m(msg("None"));
  }
  return String(raw);
}

export interface ProposalDiffRow {
  readonly field: string;
  readonly previous?: string;
  readonly next: string;
}

export interface FormattedProposal {
  readonly kind: CrmProposedChange["kind"] | "unknown";
  readonly headline: string;
  readonly customerId: string | null;
  readonly customerName: string | null;
  readonly rows: readonly ProposalDiffRow[];
}

export function formatProposalDetails(
  m: MessageResolver,
  ctx: CrmLookupContext,
  proposal: OpenBotCrmProposal,
): FormattedProposal {
  const change = parseProposedChange(proposal.change);
  if (!change) {
    return {
      kind: "unknown",
      headline: m(msg("Proposed CRM update")),
      customerId: proposal.customerId,
      customerName: findCustomer(ctx.customers, proposal.customerId)?.name ?? null,
      rows: [],
    };
  }

  switch (change.kind) {
    case "customer-create": {
      const c = change.customer;
      const rows: ProposalDiffRow[] = [];
      for (const [key, value] of Object.entries(c)) {
        if (value === undefined || value === "") continue;
        const label = PATCH_FIELD_LABELS[key] ? m(PATCH_FIELD_LABELS[key]) : key;
        rows.push({
          field: label,
          next: formatPatchValue(m, ctx, key, value, c.currency),
        });
      }
      return {
        kind: change.kind,
        headline: m(msg`Create customer "${{ name: c.name }}"`),
        customerId: null,
        customerName: c.name,
        rows,
      };
    }

    case "customer-update": {
      const customer = findCustomer(ctx.customers, change.customerId);
      const customerName = customer?.name ?? m(msg("Customer"));
      const currency = customer?.currency ?? "USD";
      const rows: ProposalDiffRow[] = [];
      for (const [key, value] of Object.entries(change.patch)) {
        if (value === undefined) continue;
        const label = PATCH_FIELD_LABELS[key] ? m(PATCH_FIELD_LABELS[key]) : key;
        const currentRaw = customer ? (customer as Record<string, unknown>)[key] : undefined;
        rows.push({
          field: label,
          ...(customer ? { previous: formatPatchValue(m, ctx, key, currentRaw, currency) } : {}),
          next: formatPatchValue(m, ctx, key, value, currency),
        });
      }
      const fieldNames = rows.map((row) => row.field).join(", ");
      return {
        kind: change.kind,
        headline: m(msg`Update ${{ customer: customerName }} (${{ fields: fieldNames }})`),
        customerId: change.customerId,
        customerName: customer?.name ?? null,
        rows,
      };
    }

    case "customer-tags": {
      const customer = findCustomer(ctx.customers, change.customerId);
      const customerName = customer?.name ?? m(msg("Customer"));
      const previousTags = customer
        ? formatPatchValue(m, ctx, "tagIds", customer.tagIds, customer.currency)
        : undefined;
      const nextTags = formatPatchValue(
        m,
        ctx,
        "tagIds",
        change.tagIds,
        customer?.currency ?? "USD",
      );
      return {
        kind: change.kind,
        headline:
          change.tagIds.length === 0
            ? m(msg`Clear tags on ${{ customer: customerName }}`)
            : m(msg`Update tags on ${{ customer: customerName }}`),
        customerId: change.customerId,
        customerName: customer?.name ?? null,
        rows: [
          {
            field: m(msg("Tags")),
            ...(previousTags !== undefined ? { previous: previousTags } : {}),
            next: nextTags,
          },
        ],
      };
    }

    case "plan-create": {
      const customer = findCustomer(ctx.customers, change.plan.customerId);
      const currency = customer?.currency ?? "USD";
      const price = resolvePlanPrice(m, change.plan.amountMinor, change.plan.every, currency);
      return {
        kind: change.kind,
        headline: m(
          msg`Add plan "${{ plan: change.plan.name }}" (${{ price }}) for ${{ customer: customer?.name ?? m(msg("Customer")) }}`,
        ),
        customerId: change.plan.customerId,
        customerName: customer?.name ?? null,
        rows: [
          { field: m(msg("Plan name")), next: change.plan.name },
          { field: m(msg("Amount")), next: formatMoney(change.plan.amountMinor, currency) },
          { field: m(msg("Interval")), next: resolveEveryLabel(m, change.plan.every) },
          { field: m(msg("Starts on")), next: formatDateWithYear(change.plan.startsOn) },
        ],
      };
    }

    case "plan-update": {
      const found = findPlan(ctx.customers, change.planId);
      const customer = found?.customer ?? findCustomer(ctx.customers, proposal.customerId);
      const currency = customer?.currency ?? "USD";
      const planName = found?.plan.name ?? change.patch.name ?? m(msg("Plan"));
      const rows: ProposalDiffRow[] = [];
      for (const [key, value] of Object.entries(change.patch)) {
        if (value === undefined) continue;
        const label = PLAN_FIELD_LABELS[key] ? m(PLAN_FIELD_LABELS[key]) : key;
        const prevRaw = found ? (found.plan as Record<string, unknown>)[key] : undefined;
        rows.push({
          field: label,
          ...(found ? { previous: formatPatchValue(m, ctx, key, prevRaw, currency) } : {}),
          next: formatPatchValue(m, ctx, key, value, currency),
        });
      }
      return {
        kind: change.kind,
        headline: m(
          msg`Update plan "${{ plan: planName }}" for ${{ customer: customer?.name ?? m(msg("Customer")) }}`,
        ),
        customerId: customer?.id ?? proposal.customerId,
        customerName: customer?.name ?? null,
        rows,
      };
    }

    case "plan-end": {
      const found = findPlan(ctx.customers, change.planId);
      const customer = found?.customer ?? findCustomer(ctx.customers, proposal.customerId);
      const planName = found?.plan.name ?? m(msg("Plan"));
      return {
        kind: change.kind,
        headline: m(
          msg`End plan "${{ plan: planName }}" on ${{ date: formatDateWithYear(change.endsOn) }}`,
        ),
        customerId: customer?.id ?? proposal.customerId,
        customerName: customer?.name ?? null,
        rows: [
          { field: m(msg("Plan name")), next: planName },
          {
            field: m(msg("Ends on")),
            ...(found?.plan.endsOn ? { previous: formatDateWithYear(found.plan.endsOn) } : {}),
            next: formatDateWithYear(change.endsOn),
          },
        ],
      };
    }

    case "payment-create": {
      const p = change.payment;
      const customer = findCustomer(ctx.customers, p.customerId);
      const currency = customer?.currency ?? "USD";
      const amount = formatMoney(p.amountMinor, currency);
      const rows: ProposalDiffRow[] = [
        { field: m(msg("Label")), next: p.label },
        { field: m(msg("Amount")), next: amount },
        { field: m(msg("Due date")), next: formatDateWithYear(p.dueOn) },
      ];
      if (p.method !== undefined) {
        rows.push({
          field: m(msg("Payment method")),
          next: resolveMethodLabel(m, p.method),
        });
      }
      if (p.paidAt) {
        rows.push({
          field: m(msg("Paid date")),
          next: formatDateWithYear(localDateOf(p.paidAt)),
        });
      }
      return {
        kind: change.kind,
        headline: p.paidAt
          ? m(
              msg`Record paid ${{ amount }} for ${{ customer: customer?.name ?? m(msg("Customer")) }}`,
            )
          : m(
              msg`Schedule ${{ amount }} payment for ${{ customer: customer?.name ?? m(msg("Customer")) }}`,
            ),
        customerId: p.customerId,
        customerName: customer?.name ?? null,
        rows,
      };
    }

    case "payment-update": {
      const payment = ctx.payments.find((item) => item.id === change.paymentId);
      const customer = findCustomer(ctx.customers, payment?.customerId ?? proposal.customerId);
      const currency = payment?.currency ?? customer?.currency ?? "USD";
      const rows: ProposalDiffRow[] = [];
      for (const [key, value] of Object.entries(change.patch)) {
        if (value === undefined) continue;
        const label = PAYMENT_FIELD_LABELS[key] ? m(PAYMENT_FIELD_LABELS[key]) : key;
        const prevRaw = payment ? (payment as Record<string, unknown>)[key] : undefined;
        rows.push({
          field: label,
          ...(payment ? { previous: formatPatchValue(m, ctx, key, prevRaw, currency) } : {}),
          next: formatPatchValue(m, ctx, key, value, currency),
        });
      }
      return {
        kind: change.kind,
        headline: payment
          ? m(
              msg`Update invoice #${{ number: payment.number }} for ${{ customer: customer?.name ?? m(msg("Customer")) }}`,
            )
          : m(msg`Update payment for ${{ customer: customer?.name ?? m(msg("Customer")) }}`),
        customerId: customer?.id ?? proposal.customerId,
        customerName: customer?.name ?? null,
        rows,
      };
    }

    case "payment-paid": {
      const matched = change.paymentIds
        .map((id) => ctx.payments.find((item) => item.id === id))
        .filter((item): item is OpenBotCrmPayment => item !== undefined);
      const firstPayment = matched[0];
      const customer = findCustomer(ctx.customers, firstPayment?.customerId ?? proposal.customerId);
      const count = change.paymentIds.length;
      const rows: ProposalDiffRow[] = [
        {
          field: m(msg("Payments")),
          next:
            matched.length > 0
              ? matched
                  .map((p) => `#${p.number} ${p.label} (${formatMoney(p.amountMinor, p.currency)})`)
                  .join(", ")
              : m(
                  msg`${plural({ count }, { one: part`${{ count }} payment`, other: part`${{ count }} payments` })}`,
                ),
        },
        {
          field: m(msg("Status")),
          next:
            change.paidAt === null
              ? m(msg("Unpaid"))
              : m(msg`Paid on ${{ date: formatDateWithYear(localDateOf(change.paidAt)) }}`),
        },
      ];
      return {
        kind: change.kind,
        headline:
          change.paidAt === null
            ? m(
                msg`Mark ${plural({ count }, { one: part`${{ count }} payment`, other: part`${{ count }} payments` })} unpaid`,
              )
            : firstPayment && count === 1
              ? m(
                  msg`Mark invoice #${{ number: firstPayment.number }} paid for ${{ customer: customer?.name ?? m(msg("Customer")) }}`,
                )
              : m(
                  msg`Mark ${plural({ count }, { one: part`${{ count }} payment`, other: part`${{ count }} payments` })} paid`,
                ),
        customerId: customer?.id ?? proposal.customerId,
        customerName: customer?.name ?? null,
        rows,
      };
    }

    case "payment-split": {
      const payment = ctx.payments.find((item) => item.id === change.paymentId);
      const customer = findCustomer(ctx.customers, payment?.customerId ?? proposal.customerId);
      const currency = payment?.currency ?? customer?.currency ?? "USD";
      const rows: ProposalDiffRow[] = change.parts.map((partItem, index) => ({
        field: m(msg`Part ${{ index: index + 1 }}`),
        next: `${formatMoney(partItem.amountMinor, currency)} · ${formatDateWithYear(partItem.dueOn)}`,
      }));
      return {
        kind: change.kind,
        headline: payment
          ? m(
              msg`Split invoice #${{ number: payment.number }} into ${{ count: change.parts.length }} parts`,
            )
          : m(msg`Split payment into ${{ count: change.parts.length }} parts`),
        customerId: customer?.id ?? proposal.customerId,
        customerName: customer?.name ?? null,
        rows,
      };
    }
  }
}

export function formatActivitySummary(
  m: MessageResolver,
  ctx: CrmLookupContext,
  entry: OpenBotCrmActivity,
): string {
  const str = (key: string) => {
    const val = entry.details[key];
    return val === null || val === undefined ? "" : String(val);
  };
  const customer = findCustomer(ctx.customers, entry.customerId);
  const currency = str("currency") || customer?.currency || "USD";
  const amountText = () => formatMoney(Number(str("amountMinor") || 0), currency);

  switch (entry.kind) {
    case "customer-created":
      return m(msg("Created customer record"));
    case "field-changed": {
      const field = str("field");
      const label = PATCH_FIELD_LABELS[field] ? m(PATCH_FIELD_LABELS[field]) : field;
      const to = str("to");
      if (field === "notes") return m(msg`Updated ${{ field: label }}`);
      if (to === "" && field !== "ownerAgentId" && field !== "method") {
        return m(msg`Cleared ${{ field: label }}`);
      }
      return m(
        msg`Set ${{ field: label }} to ${{ value: formatPatchValue(m, ctx, field, to, currency) }}`,
      );
    }
    case "status-changed": {
      const from = str("fromLabel") || resolveStatusLabel(m, ctx.overview, str("from"));
      const to = str("toLabel") || resolveStatusLabel(m, ctx.overview, str("to"));
      return m(msg`Changed status from ${{ from }} to ${{ to }}`);
    }
    case "tags-changed": {
      const added = str("added");
      const removed = str("removed");
      if (added && removed) return m(msg`Added tags (${{ added }}), removed (${{ removed }})`);
      if (added) return m(msg`Added tags: ${{ added }}`);
      return m(msg`Removed tags: ${{ removed }}`);
    }
    case "plan-created": {
      const every = str("every");
      const price = isEveryValue(every)
        ? resolvePlanPrice(m, Number(str("amountMinor") || 0), every, currency)
        : amountText();
      return m(msg`Added plan "${{ plan: str("plan") }}" (${{ price }})`);
    }
    case "plan-changed": {
      const field = str("field");
      const label = PLAN_FIELD_LABELS[field] ? m(PLAN_FIELD_LABELS[field]) : field;
      return m(
        msg`Updated plan "${{ plan: str("plan") }}" (${{ field: label }}: ${{ to: formatPatchValue(m, ctx, field, str("to"), currency) }})`,
      );
    }
    case "plan-ended":
      return m(
        msg`Ended plan "${{ plan: str("plan") }}" on ${{ date: formatShortDate(str("endsOn")) }}`,
      );
    case "plan-deleted":
      return m(msg`Deleted plan "${{ plan: str("plan") }}"`);
    case "payment-created":
      return str("paidAt")
        ? m(msg`Recorded payment #${{ number: str("number") }} (${{ amount: amountText() }})`)
        : m(
            msg`Scheduled payment #${{ number: str("number") }} (${{ amount: amountText() }}, due ${{ date: formatShortDate(str("dueOn")) }})`,
          );
    case "payment-changed": {
      const field = str("field");
      const label = PAYMENT_FIELD_LABELS[field] ? m(PAYMENT_FIELD_LABELS[field]) : field;
      return m(msg`Updated invoice #${{ number: str("number") }} (${{ field: label }})`);
    }
    case "payment-paid":
      return m(
        msg`Marked invoice #${{ number: str("number") }} paid (${{ amount: amountText() }})`,
      );
    case "payment-unpaid":
      return m(msg`Marked invoice #${{ number: str("number") }} unpaid`);
    case "payment-split":
      return m(
        msg`Split invoice #${{ number: str("number") }} into ${{ count: str("parts") || "2" }} parts`,
      );
    case "payment-deleted":
      return m(msg`Deleted invoice #${{ number: str("number") }} (${{ amount: amountText() }})`);
    case "proposal-rejected":
      return m(msg("Rejected a bot proposal"));
    case "customer-linked":
      return m(msg`Linked to Stripe customer ${{ id: str("id") }}`);
    default:
      return entry.kind.replace(/[-_]+/gu, " ");
  }
}
