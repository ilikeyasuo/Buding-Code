import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmActivity,
  OpenBotCrmCustomer,
  OpenBotCrmMethod,
  OpenBotCrmOverview,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
} from "@t3tools/contracts/openbotCrm";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ClockIcon,
  EllipsisIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RepeatIcon,
  SaveIcon,
  SplitIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import type { CrmApplyOutcome } from "./CrmDialogs";
import {
  activePlans,
  CRM_CURRENCIES,
  CRM_LIMITS,
  CRM_METHODS,
  type CrmChange,
  type CrmCustomerPatch,
  type CrmDialogState,
  type CrmPlanItem,
  type CrmPrivateField,
  daysBetween,
  daysLate,
  formatDateWithYear,
  formatMoney,
  formatShortDate,
  formatTimestamp,
  isCustomerCurrencyLocked,
  localDateOf,
  payState,
  todayIso,
  toneToBadgeVariant,
} from "./crmHelpers";
import {
  type CrmLookupContext,
  formatActivitySummary,
  formatProposalDetails,
  resolveEveryLabel,
  resolveMethodLabel,
  resolveStatusLabel,
  resolveTimingLabel,
  resolveDueLabel,
} from "./crmLabels";

const NONE_VALUE = "__none__";

interface CrmCustomerDrawerProps {
  readonly customer: OpenBotCrmCustomer;
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly allPayments: readonly OpenBotCrmPayment[];
  readonly bots: readonly OpenBotBot[];
  readonly canManage: boolean;
  readonly detailPayments: readonly OpenBotCrmPayment[];
  readonly detailPaymentState: "open" | "paid";
  readonly detailActivity: readonly OpenBotCrmActivity[];
  readonly detailActivityNext: string | null;
  readonly detailLoading: boolean;
  readonly onChangeDetailPaymentState: (state: "open" | "paid") => void;
  readonly onLoadMoreActivity: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
  readonly onOpenDialog: (dialog: CrmDialogState) => void;
  readonly onDeleteCustomer: (customer: OpenBotCrmCustomer) => void;
  readonly onDecideProposal: (proposal: OpenBotCrmProposal, approve: boolean) => void;
  readonly onClose: () => void;
}

export function CrmCustomerDrawer({
  customer,
  overview,
  customers,
  allPayments,
  bots,
  canManage,
  detailPayments,
  detailPaymentState,
  detailActivity,
  detailActivityNext,
  detailLoading,
  onChangeDetailPaymentState,
  onLoadMoreActivity,
  onApply,
  onOpenDialog,
  onDeleteCustomer,
  onDecideProposal,
  onClose,
}: CrmCustomerDrawerProps) {
  const gt = useGT();
  const messages = useMessages();
  const today = todayIso();

  const [name, setName] = useState(customer.name);
  const [contactName, setContactName] = useState(customer.contactName);
  const [contactEmail, setContactEmail] = useState(customer.contactEmail);
  const [phone, setPhone] = useState(customer.phone);
  const [billingEmail, setBillingEmail] = useState(customer.billingEmail);
  const [domain, setDomain] = useState(customer.domain);
  const [taxId, setTaxId] = useState(customer.taxId);
  const [address, setAddress] = useState(customer.address);
  const [stripeCustomerId, setStripeCustomerId] = useState(customer.stripeCustomerId);
  const [statusId, setStatusId] = useState(customer.statusId);
  const [ownerAgentId, setOwnerAgentId] = useState<string>(customer.ownerAgentId ?? NONE_VALUE);
  const [method, setMethod] = useState<string>(customer.method ?? NONE_VALUE);
  const [currency, setCurrency] = useState(customer.currency);
  const [notes, setNotes] = useState(customer.notes);
  const [saving, setSaving] = useState(false);

  const [newTagLabel, setNewTagLabel] = useState("");
  const [newStatusLabel, setNewStatusLabel] = useState("");
  const [addingStatus, setAddingStatus] = useState(false);
  const [addingTag, setAddingTag] = useState(false);

  const lookupCtx: CrmLookupContext = {
    overview,
    customers,
    payments: allPayments,
    bots,
  };

  const currencyLocked = isCustomerCurrencyLocked(customer);
  const stripeIdLocked = customer.source !== null;
  const normalizedCurrency = currency.trim().toUpperCase();
  const currencyValid = /^[A-Z]{3}$/u.test(normalizedCurrency);

  const parsedOwner = ownerAgentId === NONE_VALUE ? null : ownerAgentId;
  const parsedMethod: OpenBotCrmMethod | null =
    method === NONE_VALUE ? null : (method as OpenBotCrmMethod);

  const isDirty =
    name.trim() !== customer.name ||
    contactName.trim() !== customer.contactName ||
    contactEmail.trim() !== customer.contactEmail ||
    phone.trim() !== customer.phone ||
    billingEmail.trim() !== customer.billingEmail ||
    domain.trim() !== customer.domain ||
    taxId.trim() !== customer.taxId ||
    address.trim() !== customer.address ||
    (!stripeIdLocked && stripeCustomerId.trim() !== customer.stripeCustomerId) ||
    statusId !== customer.statusId ||
    parsedOwner !== customer.ownerAgentId ||
    parsedMethod !== customer.method ||
    (!currencyLocked && normalizedCurrency !== customer.currency) ||
    notes.trim() !== customer.notes;

  const isFieldPrivate = (field: CrmPrivateField) => overview.privateFields.includes(field);

  const togglePrivateField = (field: CrmPrivateField) => {
    if (!canManage) return;
    const current = overview.privateFields.filter(
      (item): item is CrmPrivateField => item !== field,
    );
    const next = isFieldPrivate(field) ? current : [...current, field];
    void onApply({ kind: "private-fields", fields: next });
  };

  const renderPrivateLock = (field: CrmPrivateField) => {
    if (!isFieldPrivate(field)) return null;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              disabled={!canManage}
              aria-label={gt`Hidden from bots. Click to make visible to bots.`}
              className="inline-flex items-center text-warning-foreground hover:opacity-80"
              onClick={() => togglePrivateField(field)}
            >
              <LockIcon className="size-3" aria-hidden />
            </button>
          }
        />
        <TooltipPopup>
          <T>Hidden from bots. Click to make visible to bots.</T>
        </TooltipPopup>
      </Tooltip>
    );
  };

  const handleSave = async () => {
    if (!canManage || saving || !name.trim() || !currencyValid || !isDirty) return;
    const patch: CrmCustomerPatch = {};
    if (name.trim() !== customer.name) patch.name = name.trim();
    if (contactName.trim() !== customer.contactName) patch.contactName = contactName.trim();
    if (contactEmail.trim() !== customer.contactEmail) patch.contactEmail = contactEmail.trim();
    if (phone.trim() !== customer.phone) patch.phone = phone.trim();
    if (billingEmail.trim() !== customer.billingEmail) patch.billingEmail = billingEmail.trim();
    if (domain.trim() !== customer.domain) patch.domain = domain.trim();
    if (taxId.trim() !== customer.taxId) patch.taxId = taxId.trim();
    if (address.trim() !== customer.address) patch.address = address.trim();
    if (!stripeIdLocked && stripeCustomerId.trim() !== customer.stripeCustomerId) {
      patch.stripeCustomerId = stripeCustomerId.trim();
    }
    if (statusId !== customer.statusId) patch.statusId = statusId;
    if (parsedOwner !== customer.ownerAgentId) patch.ownerAgentId = parsedOwner;
    if (parsedMethod !== customer.method) patch.method = parsedMethod;
    if (!currencyLocked && normalizedCurrency !== customer.currency) {
      patch.currency = normalizedCurrency;
    }
    if (notes.trim() !== customer.notes) patch.notes = notes.trim();
    if (Object.keys(patch).length === 0) return;

    setSaving(true);
    await onApply({
      kind: "customer-update",
      customerId: customer.id,
      baseRevision: customer.revision,
      patch,
    });
    setSaving(false);
  };

  const handleToggleTag = (tagId: string) => {
    if (!canManage) return;
    const next = customer.tagIds.includes(tagId)
      ? customer.tagIds.filter((id) => id !== tagId)
      : [...customer.tagIds, tagId];
    void onApply({ kind: "customer-tags", customerId: customer.id, tagIds: next });
  };

  const handleCreateAndAttachTag = async () => {
    const label = newTagLabel.trim();
    if (!label || !canManage) return;
    setNewTagLabel("");
    setAddingTag(false);
    const existing = overview.tags.find((item) => item.label.toLowerCase() === label.toLowerCase());
    if (existing) {
      if (!customer.tagIds.includes(existing.id)) {
        await onApply({
          kind: "customer-tags",
          customerId: customer.id,
          tagIds: [...customer.tagIds, existing.id],
        });
      }
      return;
    }
    const created = await onApply({ kind: "tag-create", label });
    if (created.ok && created.id && !customer.tagIds.includes(created.id)) {
      await onApply({
        kind: "customer-tags",
        customerId: customer.id,
        tagIds: [...customer.tagIds, created.id],
      });
    }
  };

  const handleCreateAndApplyStatus = async () => {
    const label = newStatusLabel.trim();
    if (!label || !canManage) return;
    setNewStatusLabel("");
    setAddingStatus(false);
    const created = await onApply({ kind: "status-create", label });
    if (created.ok && created.id) {
      setStatusId(created.id);
      await onApply({
        kind: "customer-update",
        customerId: customer.id,
        baseRevision: customer.revision,
        patch: { statusId: created.id },
      });
    }
  };

  const handleDeletePlan = (plan: CrmPlanItem) => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Delete plan "${{ name: plan.name }}"? Any unpaid future payments from this plan will be removed.`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void onApply({ kind: "plan-delete", planId: plan.id });
    });
  };

  const handleDeletePayment = (payment: OpenBotCrmPayment) => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Delete invoice #${{ number: payment.number }} (${{ label: payment.label }})?`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      void onApply({ kind: "payment-delete", paymentId: payment.id });
    });
  };

  const handleTogglePaymentPaid = (payment: OpenBotCrmPayment) => {
    void onApply({
      kind: "payment-paid",
      paymentIds: [payment.id],
      paidAt: payment.paidAt === null ? new Date().toISOString() : null,
    });
  };

  const botName = (id: string | null) =>
    id ? (bots.find((bot) => bot.id === id)?.name ?? id) : gt`Unassigned`;

  const customerPendingProposals = overview.proposals.filter(
    (proposal) => proposal.customerId === customer.id,
  );
  const currentActivePlans = activePlans(customer, today);
  const sortedPlans = [...customer.plans].sort((a, b) => {
    const aActive = currentActivePlans.some((item) => item.id === a.id) ? 1 : 0;
    const bActive = currentActivePlans.some((item) => item.id === b.id) ? 1 : 0;
    return bActive - aActive || b.startsOn.localeCompare(a.startsOn);
  });

  const statusObj = overview.statuses.find((item) => item.id === customer.statusId);
  const tagMap = new Map(overview.tags.map((tag) => [tag.id, tag.label]));
  const availableTags = overview.tags.filter((tag) => !customer.tagIds.includes(tag.id));

  const formatPlanTerm = (plan: CrmPlanItem) => {
    const everyText = resolveEveryLabel(messages, plan.every);
    if (plan.every === "once") {
      return gt`One-time · ${{ date: formatDateWithYear(plan.startsOn) }}`;
    }
    if (plan.endsOn !== null) {
      return gt`${{ every: everyText }} · ends ${{ date: formatDateWithYear(plan.endsOn) }}`;
    }
    return daysBetween(today, plan.startsOn) > 0
      ? gt`${{ every: everyText }} · starts ${{ date: formatDateWithYear(plan.startsOn) }}`
      : gt`${{ every: everyText }} · since ${{ date: formatDateWithYear(plan.startsOn) }}`;
  };

  return (
    <aside
      aria-label={gt`Customer details`}
      className="flex max-h-[42rem] flex-col overflow-hidden rounded-lg border bg-card"
    >
      <div className="flex items-start justify-between gap-2 border-b p-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="truncate text-sm font-semibold">{customer.name}</h4>
            <span className="text-xs text-muted-foreground">#{customer.number}</span>
            <Badge variant={toneToBadgeVariant(statusObj?.tone)} size="sm">
              {resolveStatusLabel(messages, overview, customer.statusId)}
            </Badge>
            {customer.source ? (
              <Badge variant="outline" size="sm">
                {customer.source}
              </Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            <span>
              <T>
                Paid <Var>{formatMoney(customer.paidMinor, customer.currency)}</Var>
              </T>
            </span>
            {customer.openMinor > 0 ? (
              <span>
                ·{" "}
                <T>
                  Open <Var>{formatMoney(customer.openMinor, customer.currency)}</Var>
                </T>
              </span>
            ) : null}
            {customer.lateMinor > 0 ? (
              <Badge variant="error" size="sm">
                <T>
                  Late <Var>{formatMoney(customer.lateMinor, customer.currency)}</Var>
                </T>
              </Badge>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="icon-xs"
            variant="ghost"
            disabled={!canManage}
            aria-label={gt`Edit in full dialog`}
            onClick={() => onOpenDialog({ kind: "customer-edit", customerId: customer.id })}
          >
            <PencilIcon className="size-3.5" aria-hidden />
          </Button>
          {!customer.source ? (
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={!canManage}
              aria-label={gt`Delete customer`}
              onClick={() => onDeleteCustomer(customer)}
            >
              <Trash2Icon className="size-3.5" aria-hidden />
            </Button>
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Close customer details`}
            onClick={onClose}
          >
            <XIcon className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {customerPendingProposals.length > 0 ? (
          <div className="space-y-2">
            {customerPendingProposals.map((proposal) => {
              const formatted = formatProposalDetails(messages, lookupCtx, proposal);
              return (
                <div
                  key={proposal.id}
                  className="space-y-2 rounded-md border border-warning/30 bg-warning/8 p-2.5 text-xs"
                >
                  <div className="flex items-start gap-1.5">
                    <BotIcon
                      className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      aria-hidden
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-medium">{formatted.headline}</p>
                      <p className="text-muted-foreground">
                        <T>
                          Proposed by <Var>{botName(proposal.agentId)}</Var>
                        </T>
                        {proposal.reason ? `: ${proposal.reason}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canManage}
                      onClick={() => onDecideProposal(proposal, false)}
                    >
                      <XIcon className="size-3" aria-hidden />
                      <T>Reject</T>
                    </Button>
                    <Button
                      size="xs"
                      disabled={!canManage}
                      onClick={() => onDecideProposal(proposal, true)}
                    >
                      <CheckIcon className="size-3" aria-hidden />
                      <T>Approve</T>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Tags strip */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <TagIcon className="size-3" aria-hidden />
              <span>
                <T>Tags</T>
              </span>
              {renderPrivateLock("tags")}
            </div>
            <Button
              size="xs"
              variant="ghost"
              disabled={!canManage}
              onClick={() => setAddingTag((prev) => !prev)}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Tag</T>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {customer.tagIds.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                <T>No tags</T>
              </span>
            ) : (
              customer.tagIds.map((tagId) => (
                <Badge key={tagId} variant="secondary" size="sm">
                  <span>{tagMap.get(tagId) ?? tagId}</span>
                  {canManage ? (
                    <button
                      type="button"
                      aria-label={gt`Remove tag`}
                      className="ml-0.5 opacity-70 hover:opacity-100"
                      onClick={() => handleToggleTag(tagId)}
                    >
                      <XIcon className="size-2.5" aria-hidden />
                    </button>
                  ) : null}
                </Badge>
              ))
            )}
          </div>
          {addingTag ? (
            <div className="space-y-2 rounded-md border p-2">
              {availableTags.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {availableTags.map((tag) => (
                    <Button
                      key={tag.id}
                      size="xs"
                      variant="outline"
                      onClick={() => handleToggleTag(tag.id)}
                    >
                      <PlusIcon className="size-2.5" aria-hidden />
                      {tag.label}
                    </Button>
                  ))}
                </div>
              ) : null}
              <div className="flex items-center gap-1.5">
                <Input
                  size="sm"
                  maxLength={CRM_LIMITS.tag}
                  value={newTagLabel}
                  onChange={(event) => setNewTagLabel(event.target.value)}
                  placeholder={gt`New tag name…`}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleCreateAndAttachTag();
                    }
                  }}
                />
                <Button
                  size="xs"
                  disabled={!newTagLabel.trim()}
                  onClick={() => void handleCreateAndAttachTag()}
                >
                  <T>Add</T>
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Recurring Plans */}
        <div className="space-y-2 border-t pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <RepeatIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <T>Recurring plans</T>
              </h5>
              {renderPrivateLock("plans")}
            </div>
            <Button
              size="xs"
              variant="ghost"
              disabled={!canManage}
              onClick={() => onOpenDialog({ kind: "plan-create", customerId: customer.id })}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Add plan</T>
            </Button>
          </div>
          {sortedPlans.length === 0 ? (
            <p className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
              <T>No recurring plans yet.</T>
            </p>
          ) : (
            <div className="divide-y rounded-md border">
              {sortedPlans.map((plan) => {
                const isEnded = plan.endsOn !== null && daysBetween(today, plan.endsOn) < 0;
                return (
                  <div
                    key={plan.id}
                    className="flex items-center justify-between gap-2 p-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{plan.name}</span>
                        {isEnded ? (
                          <Badge variant="outline" size="sm">
                            <T>Ended</T>
                          </Badge>
                        ) : null}
                      </div>
                      <div className="text-muted-foreground">{formatPlanTerm(plan)}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-medium tabular-nums">
                        {formatMoney(plan.amountMinor, customer.currency)}
                      </span>
                      {plan.source ? (
                        <Badge variant="outline" size="sm">
                          {plan.source}
                        </Badge>
                      ) : canManage ? (
                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Plan actions`}
                              />
                            }
                          >
                            <EllipsisIcon className="size-3.5" aria-hidden />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            <MenuItem
                              onClick={() =>
                                onOpenDialog({
                                  kind: "plan-edit",
                                  customerId: customer.id,
                                  planId: plan.id,
                                })
                              }
                            >
                              <PencilIcon aria-hidden />
                              <T>Edit plan</T>
                            </MenuItem>
                            {plan.endsOn === null ? (
                              <MenuItem
                                onClick={() =>
                                  onOpenDialog({
                                    kind: "plan-end",
                                    customerId: customer.id,
                                    planId: plan.id,
                                  })
                                }
                              >
                                <XIcon aria-hidden />
                                <T>End plan</T>
                              </MenuItem>
                            ) : null}
                            <MenuSeparator />
                            <MenuItem variant="destructive" onClick={() => handleDeletePlan(plan)}>
                              <Trash2Icon aria-hidden />
                              <T>Delete plan</T>
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Customer Payments */}
        <div className="space-y-2 border-t pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>Payments</T>
            </h5>
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant={detailPaymentState === "open" ? "secondary" : "ghost"}
                onClick={() => onChangeDetailPaymentState("open")}
              >
                <T>Open</T>
              </Button>
              <Button
                size="xs"
                variant={detailPaymentState === "paid" ? "secondary" : "ghost"}
                onClick={() => onChangeDetailPaymentState("paid")}
              >
                <T>Paid</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={!canManage}
                onClick={() => onOpenDialog({ kind: "payment-create", customerId: customer.id })}
              >
                <PlusIcon className="size-3" aria-hidden />
                <T>Add</T>
              </Button>
            </div>
          </div>
          {detailLoading ? (
            <p className="text-xs text-muted-foreground">
              <T>Loading payments…</T>
            </p>
          ) : detailPayments.length === 0 ? (
            <p className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
              <T>No payments in this view.</T>
            </p>
          ) : (
            <div className="divide-y rounded-md border">
              {detailPayments.map((payment) => {
                const state = payState(payment, today);
                const lateCount = daysLate(payment, today);
                return (
                  <div
                    key={payment.id}
                    className="flex items-center justify-between gap-2 p-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{payment.label}</span>
                        <span className="text-2xs text-muted-foreground">#{payment.number}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
                        {payment.paidAt ? (
                          <>
                            <span>
                              <T>
                                Paid <Var>{formatShortDate(localDateOf(payment.paidAt))}</Var>
                              </T>
                            </span>
                            <Badge variant={lateCount === 0 ? "success" : "warning"} size="sm">
                              {resolveTimingLabel(messages, lateCount)}
                            </Badge>
                          </>
                        ) : (
                          <>
                            <span>
                              <T>
                                Due <Var>{formatShortDate(payment.dueOn)}</Var>
                              </T>
                            </span>
                            <Badge variant={state === "late" ? "error" : "info"} size="sm">
                              {resolveDueLabel(messages, payment.dueOn, today)}
                            </Badge>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="font-medium tabular-nums">
                        {formatMoney(payment.amountMinor, payment.currency)}
                      </span>
                      {payment.source ? (
                        <Badge variant="outline" size="sm">
                          {payment.source}
                        </Badge>
                      ) : canManage ? (
                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Payment actions`}
                              />
                            }
                          >
                            <EllipsisIcon className="size-3.5" aria-hidden />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            <MenuItem onClick={() => handleTogglePaymentPaid(payment)}>
                              {payment.paidAt === null ? (
                                <>
                                  <CheckIcon aria-hidden />
                                  <T>Mark paid</T>
                                </>
                              ) : (
                                <>
                                  <Undo2Icon aria-hidden />
                                  <T>Mark unpaid</T>
                                </>
                              )}
                            </MenuItem>
                            <MenuItem
                              onClick={() => onOpenDialog({ kind: "payment-edit", payment })}
                            >
                              <PencilIcon aria-hidden />
                              <T>Edit</T>
                            </MenuItem>
                            {payment.paidAt === null ? (
                              <MenuItem
                                onClick={() => onOpenDialog({ kind: "payment-split", payment })}
                              >
                                <SplitIcon aria-hidden />
                                <T>Split payment</T>
                              </MenuItem>
                            ) : null}
                            <MenuSeparator />
                            <MenuItem
                              variant="destructive"
                              onClick={() => handleDeletePayment(payment)}
                            >
                              <Trash2Icon aria-hidden />
                              <T>Delete</T>
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* All Server-Supported Customer Fields */}
        <div className="space-y-2.5 border-t pt-3">
          <div className="flex items-center justify-between gap-2">
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>Customer details</T>
            </h5>
            <Button
              size="xs"
              disabled={!canManage || saving || !name.trim() || !currencyValid || !isDirty}
              onClick={() => void handleSave()}
            >
              <SaveIcon className="size-3" aria-hidden />
              {saving ? <T>Saving…</T> : <T>Save</T>}
            </Button>
          </div>

          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Company / Name</T>
              </label>
              {renderPrivateLock("name")}
            </div>
            <Input
              size="sm"
              value={name}
              maxLength={CRM_LIMITS.name}
              disabled={!canManage || saving}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    <T>Status</T>
                  </label>
                  {renderPrivateLock("status")}
                </div>
                {canManage ? (
                  <button
                    type="button"
                    className="text-2xs text-muted-foreground hover:text-foreground"
                    onClick={() => setAddingStatus((prev) => !prev)}
                  >
                    <T>+ New</T>
                  </button>
                ) : null}
              </div>
              <Select
                value={statusId}
                disabled={!canManage || saving}
                onValueChange={(value) => {
                  if (typeof value === "string") setStatusId(value);
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue>{resolveStatusLabel(messages, overview, statusId)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {overview.statuses.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {resolveStatusLabel(messages, overview, item.id)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {addingStatus ? (
                <div className="flex items-center gap-1 pt-1">
                  <Input
                    size="sm"
                    maxLength={CRM_LIMITS.label}
                    value={newStatusLabel}
                    onChange={(event) => setNewStatusLabel(event.target.value)}
                    placeholder={gt`New status…`}
                  />
                  <Button
                    size="xs"
                    disabled={!newStatusLabel.trim()}
                    onClick={() => void handleCreateAndApplyStatus()}
                  >
                    <T>Add</T>
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Owner bot</T>
                </label>
                {renderPrivateLock("owner")}
              </div>
              <Select
                value={ownerAgentId}
                disabled={!canManage || saving}
                onValueChange={(value) => {
                  if (typeof value === "string") setOwnerAgentId(value);
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue>{botName(parsedOwner)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={NONE_VALUE}>
                    <T>Unassigned</T>
                  </SelectItem>
                  {bots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Contact name</T>
                </label>
                {renderPrivateLock("contactName")}
              </div>
              <Input
                size="sm"
                value={contactName}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setContactName(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Contact email</T>
                </label>
                {renderPrivateLock("contactEmail")}
              </div>
              <Input
                size="sm"
                type="email"
                value={contactEmail}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setContactEmail(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Phone</T>
                </label>
                {renderPrivateLock("phone")}
              </div>
              <Input
                size="sm"
                type="tel"
                value={phone}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setPhone(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Domain</T>
                </label>
                {renderPrivateLock("domain")}
              </div>
              <Input
                size="sm"
                value={domain}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setDomain(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Payment method</T>
                </label>
                {renderPrivateLock("method")}
              </div>
              <Select
                value={method}
                disabled={!canManage || saving}
                onValueChange={(value) => {
                  if (typeof value === "string") setMethod(value);
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue>{resolveMethodLabel(messages, parsedMethod)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={NONE_VALUE}>
                    <T>None</T>
                  </SelectItem>
                  {CRM_METHODS.map((item) => (
                    <SelectItem key={item} value={item}>
                      {resolveMethodLabel(messages, item)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Currency</T>
              </label>
              {currencyLocked ? (
                <Input size="sm" value={customer.currency} disabled />
              ) : (
                <Select
                  value={normalizedCurrency}
                  disabled={!canManage || saving}
                  onValueChange={(value) => {
                    if (typeof value === "string") setCurrency(value);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{normalizedCurrency}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {(CRM_CURRENCIES.includes(customer.currency as (typeof CRM_CURRENCIES)[number])
                      ? [...CRM_CURRENCIES]
                      : [customer.currency, ...CRM_CURRENCIES]
                    ).map((code) => (
                      <SelectItem key={code} value={code}>
                        {code}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Billing email</T>
                </label>
                {renderPrivateLock("billingEmail")}
              </div>
              <Input
                size="sm"
                type="email"
                value={billingEmail}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setBillingEmail(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Tax ID</T>
                </label>
                {renderPrivateLock("taxId")}
              </div>
              <Input
                size="sm"
                value={taxId}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setTaxId(event.target.value)}
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Stripe customer ID</T>
                </label>
                {renderPrivateLock("stripeCustomerId")}
              </div>
              <Input
                size="sm"
                value={stripeCustomerId}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving || stripeIdLocked}
                onChange={(event) => setStripeCustomerId(event.target.value)}
                placeholder="cus_…"
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <div className="flex items-center gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Address</T>
                </label>
                {renderPrivateLock("address")}
              </div>
              <Input
                size="sm"
                value={address}
                maxLength={CRM_LIMITS.text}
                disabled={!canManage || saving}
                onChange={(event) => setAddress(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Notes</T>
              </label>
              {renderPrivateLock("notes")}
            </div>
            <Textarea
              rows={3}
              value={notes}
              maxLength={CRM_LIMITS.notes}
              disabled={!canManage || saving}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={gt`Add notes about this customer…`}
            />
          </div>
        </div>

        {/* Activity Timeline */}
        <div className="space-y-2 border-t pt-3">
          <div className="flex items-center gap-1.5">
            <ClockIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <T>Activity timeline</T>
            </h5>
          </div>
          {detailLoading && detailActivity.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>Loading activity…</T>
            </p>
          ) : detailActivity.length === 0 ? (
            <p className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
              <T>No activity recorded yet.</T>
            </p>
          ) : (
            <div className="space-y-2">
              <ol className="space-y-2 border-l border-border pl-3">
                {detailActivity.map((entry) => {
                  const actorLabel =
                    entry.actor.kind === "agent"
                      ? botName(entry.actor.id)
                      : entry.actor.name ||
                        (entry.actor.kind === "source" ? gt`Stripe` : gt`Owner`);
                  return (
                    <li key={entry.id} className="space-y-0.5 text-xs">
                      <p className="font-medium text-foreground">
                        {formatActivitySummary(messages, lookupCtx, entry)}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                        <Badge variant="outline" size="sm">
                          {actorLabel}
                        </Badge>
                        {entry.proposedBy ? (
                          <span>
                            <T>
                              suggested by <Var>{botName(entry.proposedBy)}</Var>
                            </T>
                          </span>
                        ) : null}
                        <span>· {formatTimestamp(entry.createdAt)}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
              {detailActivityNext ? (
                <Button size="xs" variant="ghost" onClick={onLoadMoreActivity}>
                  <T>Load older activity</T>
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
