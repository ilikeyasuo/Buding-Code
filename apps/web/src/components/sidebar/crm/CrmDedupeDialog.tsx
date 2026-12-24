import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmCustomer,
  OpenBotCrmOverview,
  OpenBotCrmPayment,
} from "@t3tools/contracts/openbotCrm";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, MergeIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { toastManager } from "../../ui/toast";
import type { CrmApplyOutcome } from "./CrmDialogs";
import {
  buildCustomerMergePlan,
  type CustomerDuplicateGroup,
  defaultFieldSourceId,
  type DuplicateReasonKind,
  MERGEABLE_TEXT_FIELDS,
  type MergeableField,
  type MergeNotesMode,
  pickDefaultPrimaryId,
} from "./crmDedupe";
import { type CrmChange, formatMoney, localDateOf } from "./crmHelpers";
import { resolveMethodLabel, resolveStatusLabel } from "./crmLabels";

const ALL_MERGE_FIELDS: readonly MergeableField[] = [
  ...MERGEABLE_TEXT_FIELDS,
  "statusId",
  "ownerAgentId",
  "method",
];

function reasonLabel(gt: ReturnType<typeof useGT>, kind: DuplicateReasonKind): string {
  switch (kind) {
    case "email":
      return gt`Same email`;
    case "phone":
      return gt`Same phone`;
    case "domain":
      return gt`Same domain`;
    case "name":
      return gt`Similar name`;
  }
}

export function CrmDedupeDialog({
  open,
  onOpenChange,
  groups,
  initialCustomers,
  overview,
  allPayments,
  bots,
  canManage,
  onApply,
  onMerged,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly groups: readonly CustomerDuplicateGroup[];
  readonly initialCustomers: readonly OpenBotCrmCustomer[] | null;
  readonly overview: OpenBotCrmOverview;
  readonly allPayments: readonly OpenBotCrmPayment[];
  readonly bots: readonly OpenBotBot[];
  readonly canManage: boolean;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
  readonly onMerged?: ((primaryId: string) => void) | undefined;
}) {
  const gt = useGT();
  const [groupIndex, setGroupIndex] = useState(0);

  if (!open) return null;

  const activeGroup =
    initialCustomers && initialCustomers.length >= 2
      ? {
          id: initialCustomers.map((customer) => customer.id).join(":"),
          customers: initialCustomers,
          reasons: [],
        }
      : (groups[Math.min(groupIndex, Math.max(0, groups.length - 1))] ?? null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Merge duplicate customers</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Choose a primary customer to keep, resolve differing fields, and merge tags, notes,
              plans, and payments.
            </T>
          </DialogDescription>
        </DialogHeader>
        {activeGroup ? (
          <CrmDedupeGroupEditor
            key={activeGroup.id}
            group={activeGroup}
            groupIndex={groupIndex}
            totalGroups={initialCustomers ? 1 : groups.length}
            onSelectGroupIndex={setGroupIndex}
            overview={overview}
            allPayments={allPayments}
            bots={bots}
            canManage={canManage}
            onApply={onApply}
            onClose={() => onOpenChange(false)}
            onMerged={onMerged}
          />
        ) : (
          <>
            <DialogPanel>
              <p className="py-6 text-center text-sm text-muted-foreground">
                {gt`No duplicate customers detected.`}
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function CrmDedupeGroupEditor({
  group,
  groupIndex,
  totalGroups,
  onSelectGroupIndex,
  overview,
  allPayments,
  bots,
  canManage,
  onApply,
  onClose,
  onMerged,
}: {
  readonly group: CustomerDuplicateGroup;
  readonly groupIndex: number;
  readonly totalGroups: number;
  readonly onSelectGroupIndex: (index: number) => void;
  readonly overview: OpenBotCrmOverview;
  readonly allPayments: readonly OpenBotCrmPayment[];
  readonly bots: readonly OpenBotBot[];
  readonly canManage: boolean;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
  readonly onClose: () => void;
  readonly onMerged?: ((primaryId: string) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const defaultPrimary = pickDefaultPrimaryId(group.customers);

  const [primaryId, setPrimaryId] = useState(defaultPrimary);
  const [includedIds, setIncludedIds] = useState<readonly string[]>(() =>
    group.customers.map((customer) => customer.id),
  );
  const [fieldSourceByKey, setFieldSourceByKey] = useState<
    Readonly<Partial<Record<MergeableField, string>>>
  >({});
  const [notesMode, setNotesMode] = useState<MergeNotesMode>("append");
  const [mergeTags, setMergeTags] = useState(true);
  const [copyPlans, setCopyPlans] = useState(true);
  const [copyPayments, setCopyPayments] = useState(true);
  const [deleteDuplicates, setDeleteDuplicates] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const primary =
    group.customers.find((customer) => customer.id === primaryId) ?? group.customers[0]!;
  const duplicates = group.customers.filter(
    (customer) => customer.id !== primary.id && includedIds.includes(customer.id),
  );

  const plan = buildCustomerMergePlan({
    primary,
    duplicates,
    fieldSourceByKey,
    notesMode,
    allPayments,
  });

  const botName = (id: string | null) =>
    id ? (bots.find((bot) => bot.id === id)?.name ?? id) : gt`Unassigned`;

  const fieldLabel = (field: MergeableField): string => {
    switch (field) {
      case "name":
        return gt`Company / Name`;
      case "contactName":
        return gt`Contact name`;
      case "contactEmail":
        return gt`Contact email`;
      case "phone":
        return gt`Phone`;
      case "billingEmail":
        return gt`Billing email`;
      case "domain":
        return gt`Domain`;
      case "taxId":
        return gt`Tax ID`;
      case "address":
        return gt`Address`;
      case "stripeCustomerId":
        return gt`Stripe customer ID`;
      case "statusId":
        return gt`Status`;
      case "ownerAgentId":
        return gt`Owner bot`;
      case "method":
        return gt`Payment method`;
    }
  };

  const formatFieldValue = (customer: OpenBotCrmCustomer, field: MergeableField): string => {
    switch (field) {
      case "statusId":
        return resolveStatusLabel(messages, overview, customer.statusId);
      case "ownerAgentId":
        return botName(customer.ownerAgentId);
      case "method":
        return resolveMethodLabel(messages, customer.method);
      default:
        return customer[field].trim() || gt`Empty`;
    }
  };

  const differingFields = ALL_MERGE_FIELDS.filter((field) => {
    if (field === "stripeCustomerId" && primary.source !== null) return false;
    const values = new Set(
      [primary, ...duplicates].map((customer) => String(customer[field] ?? "")),
    );
    return values.size > 1;
  });

  const hasUntransferableRecords =
    plan.blockedPlans.length > 0 ||
    plan.blockedPayments.length > 0 ||
    plan.stripeLinkedDuplicates.length > 0;

  const handleMerge = async () => {
    if (!canManage || duplicates.length === 0 || submitting) return;
    setSubmitting(true);

    if (plan.hasPatchChanges) {
      const updateOutcome = await onApply({
        kind: "customer-update",
        customerId: primary.id,
        patch: plan.patch,
        baseRevision: primary.revision,
      });
      if (!updateOutcome.ok) {
        setSubmitting(false);
        return;
      }
    }

    if (mergeTags && plan.tagsChanged) {
      const tagOutcome = await onApply({
        kind: "customer-tags",
        customerId: primary.id,
        tagIds: [...plan.mergedTagIds],
      });
      if (!tagOutcome.ok) {
        setSubmitting(false);
        return;
      }
    }

    if (copyPlans) {
      for (const item of plan.transferablePlans) {
        const outcome = await onApply({
          kind: "plan-create",
          plan: {
            customerId: primary.id,
            name: item.name,
            amountMinor: item.amountMinor,
            every: item.every,
            startsOn: item.startsOn,
          },
        });
        if (!outcome.ok) {
          setSubmitting(false);
          return;
        }
      }
    }

    if (copyPayments) {
      for (const payment of plan.transferablePayments) {
        const outcome = await onApply({
          kind: "payment-create",
          payment: {
            customerId: primary.id,
            label: payment.label,
            amountMinor: payment.amountMinor,
            dueOn: payment.dueOn,
            method: payment.method,
            paidAt: payment.paidAt,
          },
        });
        if (!outcome.ok) {
          setSubmitting(false);
          return;
        }
      }
    }

    if (deleteDuplicates) {
      for (const duplicate of duplicates) {
        const deleteOutcome = await onApply({
          kind: "customer-delete",
          customerId: duplicate.id,
        });
        if (!deleteOutcome.ok) {
          setSubmitting(false);
          return;
        }
      }
    }

    setSubmitting(false);
    toastManager.add({
      type: "success",
      title: gt`Merged ${plural(
        { count: duplicates.length },
        {
          one: part`${{ count: duplicates.length }} duplicate`,
          other: part`${{ count: duplicates.length }} duplicates`,
        },
      )} into ${{ name: primary.name }}`,
    });
    onMerged?.(primary.id);
    if (totalGroups <= 1) {
      onClose();
    }
  };

  return (
    <>
      <DialogPanel>
        <div className="space-y-4">
          {totalGroups > 1 ? (
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                <T>
                  Duplicate group <Var>{groupIndex + 1}</Var> of <Var>{totalGroups}</Var>
                </T>
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={groupIndex === 0 || submitting}
                  onClick={() => onSelectGroupIndex(Math.max(0, groupIndex - 1))}
                >
                  <T>Previous</T>
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={groupIndex >= totalGroups - 1 || submitting}
                  onClick={() => onSelectGroupIndex(Math.min(totalGroups - 1, groupIndex + 1))}
                >
                  <T>Next</T>
                </Button>
              </div>
            </div>
          ) : null}

          {group.reasons.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">
                <T>Matched by:</T>
              </span>
              {group.reasons.map((reason) => (
                <Badge key={`${reason.kind}:${reason.value}`} variant="secondary" size="sm">
                  {reasonLabel(gt, reason.kind)}: {reason.value}
                </Badge>
              ))}
            </div>
          ) : null}

          <div className="space-y-2">
            <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              <T>Select primary record &amp; duplicates</T>
            </h4>
            <div className="space-y-1.5">
              {group.customers.map((customer) => {
                const isPrimary = customer.id === primary.id;
                const isIncluded = includedIds.includes(customer.id);
                return (
                  <div
                    key={customer.id}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
                      isPrimary
                        ? "border-primary/60 bg-primary/5"
                        : isIncluded
                          ? "border-border bg-card"
                          : "border-border/50 bg-muted/20 opacity-65",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Checkbox
                        aria-label={gt`Include ${{ name: customer.name }} in merge`}
                        checked={isPrimary || isIncluded}
                        disabled={isPrimary || submitting}
                        onCheckedChange={(checked) => {
                          setIncludedIds((current) =>
                            checked === true
                              ? [...current.filter((id) => id !== customer.id), customer.id]
                              : current.filter((id) => id !== customer.id),
                          );
                        }}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{customer.name}</span>
                          <span className="text-muted-foreground">#{customer.number}</span>
                          {isPrimary ? (
                            <Badge variant="default" size="sm">
                              <T>Primary</T>
                            </Badge>
                          ) : null}
                          {customer.source ? (
                            <Badge variant="outline" size="sm">
                              {customer.source}
                            </Badge>
                          ) : null}
                        </div>
                        <p className="truncate text-2xs text-muted-foreground">
                          {[
                            customer.contactEmail,
                            customer.phone,
                            customer.domain,
                            customer.paidMinor > 0
                              ? gt`${{ amount: formatMoney(customer.paidMinor, customer.currency) }} paid`
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || gt`No contact details`}
                        </p>
                      </div>
                    </div>
                    {!isPrimary ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={submitting}
                        onClick={() => {
                          setPrimaryId(customer.id);
                          setIncludedIds((current) =>
                            current.includes(customer.id) ? current : [...current, customer.id],
                          );
                        }}
                      >
                        <T>Make primary</T>
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          {duplicates.length > 0 && differingFields.length > 0 ? (
            <div className="space-y-2">
              <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                <T>Field resolution</T>
              </h4>
              <div className="divide-y rounded-lg border">
                {differingFields.map((field) => {
                  const selectedSourceId =
                    fieldSourceByKey[field] ?? defaultFieldSourceId(field, primary, duplicates);
                  const candidates = [primary, ...duplicates];
                  const selectedCustomer =
                    candidates.find((customer) => customer.id === selectedSourceId) ?? primary;
                  return (
                    <div
                      key={field}
                      className="grid items-center gap-2 px-3 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]"
                    >
                      <span className="text-xs font-medium text-muted-foreground">
                        {fieldLabel(field)}
                      </span>
                      <Select
                        value={selectedSourceId}
                        onValueChange={(value) => {
                          if (typeof value === "string") {
                            setFieldSourceByKey((prev) => ({ ...prev, [field]: value }));
                          }
                        }}
                      >
                        <SelectTrigger size="sm">
                          <SelectValue>{formatFieldValue(selectedCustomer, field)}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {candidates.map((candidate) => (
                            <SelectItem key={candidate.id} value={candidate.id}>
                              {gt`${{ value: formatFieldValue(candidate, field) }} (#${{ number: candidate.number }})`}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {duplicates.length > 0 ? (
            <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3 text-xs">
              <div className="grid items-center gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <span className="font-medium text-muted-foreground">
                  <T>Notes</T>
                </span>
                <Select
                  value={notesMode}
                  onValueChange={(value) => {
                    if (value === "append" || value === "primary" || value === "replace") {
                      setNotesMode(value);
                    }
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {notesMode === "append"
                        ? gt`Append duplicate notes`
                        : notesMode === "replace"
                          ? gt`Replace with duplicate notes`
                          : gt`Keep primary notes only`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="append">
                      <T>Append duplicate notes</T>
                    </SelectItem>
                    <SelectItem value="primary">
                      <T>Keep primary notes only</T>
                    </SelectItem>
                    <SelectItem value="replace">
                      <T>Replace with duplicate notes</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>

              {plan.tagsChanged ? (
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={mergeTags}
                    onCheckedChange={(checked) => setMergeTags(checked === true)}
                  />
                  <span>
                    <T>
                      Merge tags (<Var>{plan.mergedTagIds.length}</Var> total tags on primary)
                    </T>
                  </span>
                </label>
              ) : null}

              {plan.transferablePlans.length > 0 ? (
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={copyPlans}
                    onCheckedChange={(checked) => setCopyPlans(checked === true)}
                  />
                  <span>
                    {gt`Copy ${plural(
                      { count: plan.transferablePlans.length },
                      {
                        one: part`${{ count: plan.transferablePlans.length }} manual plan`,
                        other: part`${{ count: plan.transferablePlans.length }} manual plans`,
                      },
                    )} onto primary`}
                  </span>
                </label>
              ) : null}

              {plan.transferablePayments.length > 0 ? (
                <div className="space-y-1">
                  <label className="flex cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={copyPayments}
                      onCheckedChange={(checked) => setCopyPayments(checked === true)}
                    />
                    <span>
                      {gt`Recreate ${plural(
                        { count: plan.transferablePayments.length },
                        {
                          one: part`${{ count: plan.transferablePayments.length }} manual payment`,
                          other: part`${{ count: plan.transferablePayments.length }} manual payments`,
                        },
                      )} on primary`}
                    </span>
                  </label>
                  <p className="pl-6 text-2xs text-muted-foreground">
                    <T>
                      Payments are recreated with their original amounts, due dates, and paid dates.
                      Invoice numbers and prior activity logs remain tied to the original record.
                    </T>
                  </p>
                </div>
              ) : null}

              {hasUntransferableRecords ? (
                <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-2xs text-foreground">
                  <AlertTriangleIcon
                    className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                    aria-hidden="true"
                  />
                  <div className="space-y-1">
                    {plan.blockedPayments.length > 0 ? (
                      <p>
                        {gt`${plural(
                          { count: plan.blockedPayments.length },
                          {
                            one: part`${{ count: plan.blockedPayments.length }} payment cannot be moved (Stripe-synced or different currency).`,
                            other: part`${{ count: plan.blockedPayments.length }} payments cannot be moved (Stripe-synced or different currency).`,
                          },
                        )}`}
                      </p>
                    ) : null}
                    {plan.blockedPlans.length > 0 ? (
                      <p>
                        {gt`${plural(
                          { count: plan.blockedPlans.length },
                          {
                            one: part`${{ count: plan.blockedPlans.length }} plan cannot be moved (Stripe-synced or different currency).`,
                            other: part`${{ count: plan.blockedPlans.length }} plans cannot be moved (Stripe-synced or different currency).`,
                          },
                        )}`}
                      </p>
                    ) : null}
                    {plan.stripeLinkedDuplicates.length > 0 ? (
                      <p>
                        <T>
                          Deleting a Stripe-synced duplicate ignores its Stripe record on future
                          syncs.
                        </T>
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <label className="flex cursor-pointer items-center gap-2 pt-1">
                <Checkbox
                  checked={deleteDuplicates}
                  onCheckedChange={(checked) => setDeleteDuplicates(checked === true)}
                />
                <span>
                  {gt`Delete ${plural(
                    { count: duplicates.length },
                    {
                      one: part`${{ count: duplicates.length }} duplicate record`,
                      other: part`${{ count: duplicates.length }} duplicate records`,
                    },
                  )} after merging`}
                </span>
              </label>

              {plan.transferablePayments.length > 0 && copyPayments ? (
                <div className="max-h-24 overflow-y-auto rounded border bg-background/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
                  {plan.transferablePayments.slice(0, 6).map((payment) => (
                    <div
                      key={payment.id}
                      className="flex items-center justify-between gap-2 py-0.5"
                    >
                      <span className="truncate">
                        #{payment.number} {payment.label}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {formatMoney(payment.amountMinor, payment.currency)} ·{" "}
                        {payment.paidAt ? localDateOf(payment.paidAt) : payment.dueOn}
                      </span>
                    </div>
                  ))}
                  {plan.transferablePayments.length > 6 ? (
                    <p className="pt-0.5">+{plan.transferablePayments.length - 6}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={submitting} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button
          disabled={!canManage || duplicates.length === 0 || submitting}
          onClick={() => void handleMerge()}
        >
          <MergeIcon className="size-3.5" aria-hidden="true" />
          {submitting ? <T>Merging…</T> : <T>Merge customers</T>}
        </Button>
      </DialogFooter>
    </>
  );
}
