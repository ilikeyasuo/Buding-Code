import type { OpenBotCrmCustomer, OpenBotCrmPayment } from "@t3tools/contracts";

import type { CrmCustomerPatch, CrmPlanItem } from "./crmHelpers";

export type DuplicateReasonKind = "email" | "phone" | "domain" | "name";

export interface DuplicateMatchReason {
  readonly kind: DuplicateReasonKind;
  readonly value: string;
}

export interface CustomerDuplicateGroup {
  readonly id: string;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly reasons: readonly DuplicateMatchReason[];
}

export const MERGEABLE_TEXT_FIELDS = [
  "name",
  "contactName",
  "contactEmail",
  "phone",
  "billingEmail",
  "domain",
  "taxId",
  "address",
  "stripeCustomerId",
] as const;
export type MergeableTextField = (typeof MERGEABLE_TEXT_FIELDS)[number];

export type MergeableField = MergeableTextField | "statusId" | "ownerAgentId" | "method";

export type MergeNotesMode = "append" | "primary" | "replace";

const COMPANY_SUFFIX_RE =
  /\b(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|gmbh|ag|sa|sas|sarl|bv|nv|pty|plc|lp|llp)\b/gu;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizePhone(value: string): string {
  const digits = value.replace(/\D+/gu, "");
  return digits.length >= 7 ? digits : "";
}

export function normalizeDomain(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return "";
  return trimmed
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/\/.*$/u, "")
    .trim();
}

export function normalizeName(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(COMPANY_SUFFIX_RE, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned.length >= 2 ? cleaned : "";
}

export function findDuplicateGroups(
  customers: readonly OpenBotCrmCustomer[],
): CustomerDuplicateGroup[] {
  if (customers.length < 2) return [];

  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const next = parent.get(id);
    if (!next || next === id) return id;
    const root = find(next);
    parent.set(id, root);
    return root;
  };
  const unite = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (const customer of customers) {
    parent.set(customer.id, customer.id);
  }

  const keyBuckets = new Map<
    string,
    { readonly reason: DuplicateMatchReason; readonly ids: string[] }
  >();

  const register = (kind: DuplicateReasonKind, normalized: string, display: string, id: string) => {
    if (!normalized) return;
    const key = `${kind}:${normalized}`;
    const existing = keyBuckets.get(key);
    if (existing) {
      if (!existing.ids.includes(id)) existing.ids.push(id);
    } else {
      keyBuckets.set(key, {
        reason: { kind, value: display || normalized },
        ids: [id],
      });
    }
  };

  for (const customer of customers) {
    const contactEmail = normalizeEmail(customer.contactEmail);
    if (contactEmail) register("email", contactEmail, contactEmail, customer.id);
    const billingEmail = normalizeEmail(customer.billingEmail);
    if (billingEmail) register("email", billingEmail, billingEmail, customer.id);
    const phone = normalizePhone(customer.phone);
    if (phone) register("phone", phone, customer.phone.trim(), customer.id);
    const domain = normalizeDomain(customer.domain);
    if (domain) register("domain", domain, domain, customer.id);
    const name = normalizeName(customer.name);
    if (name) register("name", name, customer.name.trim(), customer.id);
  }

  for (const bucket of keyBuckets.values()) {
    if (bucket.ids.length < 2) continue;
    const first = bucket.ids[0]!;
    for (let index = 1; index < bucket.ids.length; index += 1) {
      unite(first, bucket.ids[index]!);
    }
  }

  const membersByRoot = new Map<string, OpenBotCrmCustomer[]>();
  for (const customer of customers) {
    const root = find(customer.id);
    const list = membersByRoot.get(root);
    if (list) list.push(customer);
    else membersByRoot.set(root, [customer]);
  }

  const reasonsByRoot = new Map<string, DuplicateMatchReason[]>();
  for (const bucket of keyBuckets.values()) {
    if (bucket.ids.length < 2) continue;
    const root = find(bucket.ids[0]!);
    const list = reasonsByRoot.get(root) ?? [];
    if (
      !list.some(
        (existing) =>
          existing.kind === bucket.reason.kind && existing.value === bucket.reason.value,
      )
    ) {
      list.push(bucket.reason);
    }
    reasonsByRoot.set(root, list);
  }

  const groups: CustomerDuplicateGroup[] = [];
  for (const [root, members] of membersByRoot) {
    if (members.length < 2) continue;
    const sortedMembers = [...members].toSorted((a, b) => a.number - b.number);
    groups.push({
      id: sortedMembers.map((item) => item.id).join(":"),
      customers: sortedMembers,
      reasons: reasonsByRoot.get(root) ?? [],
    });
  }

  return groups.toSorted(
    (a, b) =>
      b.customers.length - a.customers.length || a.customers[0]!.number - b.customers[0]!.number,
  );
}

export function pickDefaultPrimaryId(customers: readonly OpenBotCrmCustomer[]): string {
  const ranked = [...customers].toSorted((a, b) => {
    const aStripe = a.source !== null ? 1 : 0;
    const bStripe = b.source !== null ? 1 : 0;
    if (aStripe !== bStripe) return bStripe - aStripe;
    const aMoney = a.paidMinor + a.openMinor;
    const bMoney = b.paidMinor + b.openMinor;
    if (aMoney !== bMoney) return bMoney - aMoney;
    if (a.plans.length !== b.plans.length) return b.plans.length - a.plans.length;
    return a.number - b.number;
  });
  return ranked[0]?.id ?? customers[0]?.id ?? "";
}

export function defaultFieldSourceId(
  field: MergeableField,
  primary: OpenBotCrmCustomer,
  duplicates: readonly OpenBotCrmCustomer[],
): string {
  const isPopulated = (customer: OpenBotCrmCustomer): boolean => {
    if (field === "ownerAgentId" || field === "method") {
      return customer[field] !== null;
    }
    if (field === "statusId") {
      return customer.statusId.trim().length > 0;
    }
    return customer[field].trim().length > 0;
  };
  if (isPopulated(primary)) return primary.id;
  const firstWithData = duplicates.find(isPopulated);
  return firstWithData?.id ?? primary.id;
}

export interface CustomerMergePlan {
  readonly patch: CrmCustomerPatch;
  readonly hasPatchChanges: boolean;
  readonly mergedTagIds: readonly string[];
  readonly tagsChanged: boolean;
  readonly transferablePlans: readonly CrmPlanItem[];
  readonly blockedPlans: readonly {
    readonly plan: CrmPlanItem;
    readonly reason: "stripe" | "currency";
  }[];
  readonly transferablePayments: readonly OpenBotCrmPayment[];
  readonly blockedPayments: readonly {
    readonly payment: OpenBotCrmPayment;
    readonly reason: "stripe" | "currency";
  }[];
  readonly stripeLinkedDuplicates: readonly OpenBotCrmCustomer[];
}

export function buildCustomerMergePlan({
  primary,
  duplicates,
  fieldSourceByKey,
  notesMode,
  allPayments,
}: {
  readonly primary: OpenBotCrmCustomer;
  readonly duplicates: readonly OpenBotCrmCustomer[];
  readonly fieldSourceByKey: Readonly<Partial<Record<MergeableField, string>>>;
  readonly notesMode: MergeNotesMode;
  readonly allPayments: readonly OpenBotCrmPayment[];
}): CustomerMergePlan {
  const byId = new Map<string, OpenBotCrmCustomer>([
    [primary.id, primary],
    ...duplicates.map((customer): [string, OpenBotCrmCustomer] => [customer.id, customer]),
  ]);

  const patch: CrmCustomerPatch = {};
  const pickSource = (field: MergeableField): OpenBotCrmCustomer => {
    const chosenId = fieldSourceByKey[field] ?? defaultFieldSourceId(field, primary, duplicates);
    return byId.get(chosenId) ?? primary;
  };

  for (const field of MERGEABLE_TEXT_FIELDS) {
    // Do not change stripeCustomerId on a Stripe-linked primary record.
    if (field === "stripeCustomerId" && primary.source !== null) continue;
    const chosen = pickSource(field)[field];
    if (chosen !== primary[field]) {
      patch[field] = chosen;
    }
  }

  const chosenStatus = pickSource("statusId").statusId;
  if (chosenStatus !== primary.statusId) {
    patch.statusId = chosenStatus;
  }
  const chosenOwner = pickSource("ownerAgentId").ownerAgentId;
  if (chosenOwner !== primary.ownerAgentId) {
    patch.ownerAgentId = chosenOwner;
  }
  const chosenMethod = pickSource("method").method;
  if (chosenMethod !== primary.method) {
    patch.method = chosenMethod;
  }

  const duplicateNotes = duplicates
    .map((customer) => customer.notes.trim())
    .filter((note) => note.length > 0 && note !== primary.notes.trim());
  let nextNotes = primary.notes;
  if (notesMode === "append" && duplicateNotes.length > 0) {
    const parts =
      primary.notes.trim().length > 0 ? [primary.notes.trim(), ...duplicateNotes] : duplicateNotes;
    nextNotes = parts.join("\n\n---\n\n");
  } else if (notesMode === "replace" && duplicateNotes.length > 0) {
    nextNotes = duplicateNotes.join("\n\n---\n\n");
  }
  if (nextNotes !== primary.notes) {
    patch.notes = nextNotes;
  }

  const tagSet = new Set<string>(primary.tagIds);
  for (const duplicate of duplicates) {
    for (const tagId of duplicate.tagIds) {
      tagSet.add(tagId);
    }
  }
  const mergedTagIds = [...tagSet];
  const tagsChanged = mergedTagIds.length !== primary.tagIds.length;

  const duplicateIds = new Set(duplicates.map((customer) => customer.id));
  const transferablePlans: CrmPlanItem[] = [];
  const blockedPlans: Array<{
    readonly plan: CrmPlanItem;
    readonly reason: "stripe" | "currency";
  }> = [];
  for (const duplicate of duplicates) {
    for (const plan of duplicate.plans) {
      if (plan.source !== null) {
        blockedPlans.push({ plan, reason: "stripe" });
      } else if (duplicate.currency !== primary.currency) {
        blockedPlans.push({ plan, reason: "currency" });
      } else {
        transferablePlans.push(plan);
      }
    }
  }

  const transferablePayments: OpenBotCrmPayment[] = [];
  const blockedPayments: Array<{
    readonly payment: OpenBotCrmPayment;
    readonly reason: "stripe" | "currency";
  }> = [];
  for (const payment of allPayments) {
    if (!duplicateIds.has(payment.customerId)) continue;
    if (payment.source !== null) {
      blockedPayments.push({ payment, reason: "stripe" });
    } else if (payment.currency !== primary.currency) {
      blockedPayments.push({ payment, reason: "currency" });
    } else {
      transferablePayments.push(payment);
    }
  }

  const stripeLinkedDuplicates = duplicates.filter((customer) => customer.source !== null);

  return {
    patch,
    hasPatchChanges: Object.keys(patch).length > 0,
    mergedTagIds,
    tagsChanged,
    transferablePlans,
    blockedPlans,
    transferablePayments,
    blockedPayments,
    stripeLinkedDuplicates,
  };
}
