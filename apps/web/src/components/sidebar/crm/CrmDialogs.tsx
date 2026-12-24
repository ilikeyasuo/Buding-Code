import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmCustomer,
  OpenBotCrmEvery,
  OpenBotCrmMethod,
  OpenBotCrmOverview,
  OpenBotCrmPayment,
} from "@t3tools/contracts/openbotCrm";
import { T, useGT, useMessages, Var } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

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
import { Input } from "../../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import {
  addDays,
  CRM_CURRENCIES,
  CRM_EVERY,
  CRM_LIMITS,
  CRM_METHODS,
  type CrmChange,
  type CrmCustomerPatch,
  type CrmDialogState,
  type CrmPaymentPatch,
  type CrmPlanItem,
  type CrmPlanPatch,
  formatMoney,
  ISO_DATE_PATTERN,
  isCustomerCurrencyLocked,
  moneyInput,
  parseMoney,
  todayIso,
  usualCurrency,
} from "./crmHelpers";
import { resolveEveryLabel, resolveMethodLabel, resolveStatusLabel } from "./crmLabels";

const NONE_VALUE = "__none__";
const DUE_AFTER_DAYS = 14;
const SPLIT_STEP_DAYS = 30;

export interface CrmApplyOutcome {
  readonly ok: boolean;
  readonly id?: string | null;
  readonly conflict?: "revision";
}

interface CrmDialogsProps {
  readonly dialog: CrmDialogState | null;
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly bots: readonly OpenBotBot[];
  readonly onClose: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
  readonly onCustomerCreated: (customerId: string) => void;
}

export function CrmDialogs({
  dialog,
  overview,
  customers,
  bots,
  onClose,
  onApply,
  onCustomerCreated,
}: CrmDialogsProps) {
  if (!dialog) return null;

  switch (dialog.kind) {
    case "customer-create":
      return (
        <CustomerFormDialog
          overview={overview}
          customers={customers}
          bots={bots}
          editing={null}
          onClose={onClose}
          onApply={onApply}
          onCustomerCreated={onCustomerCreated}
        />
      );
    case "customer-edit": {
      const editing = customers.find((item) => item.id === dialog.customerId) ?? null;
      if (!editing) return null;
      return (
        <CustomerFormDialog
          key={`${editing.id}-${editing.revision}`}
          overview={overview}
          customers={customers}
          bots={bots}
          editing={editing}
          onClose={onClose}
          onApply={onApply}
          onCustomerCreated={onCustomerCreated}
        />
      );
    }
    case "plan-create": {
      const customer = customers.find((item) => item.id === dialog.customerId);
      if (!customer) return null;
      return (
        <PlanFormDialog customer={customer} editing={null} onClose={onClose} onApply={onApply} />
      );
    }
    case "plan-edit": {
      const customer = customers.find((item) => item.id === dialog.customerId);
      const plan = customer?.plans.find((item) => item.id === dialog.planId);
      if (!customer || !plan) return null;
      return (
        <PlanFormDialog
          key={plan.id}
          customer={customer}
          editing={plan}
          onClose={onClose}
          onApply={onApply}
        />
      );
    }
    case "plan-end": {
      const customer = customers.find((item) => item.id === dialog.customerId);
      const plan = customer?.plans.find((item) => item.id === dialog.planId);
      if (!customer || !plan) return null;
      return <EndPlanDialog key={plan.id} plan={plan} onClose={onClose} onApply={onApply} />;
    }
    case "payment-create":
      return (
        <PaymentFormDialog
          customers={customers}
          initialCustomerId={dialog.customerId}
          editing={null}
          onClose={onClose}
          onApply={onApply}
        />
      );
    case "payment-edit":
      return (
        <PaymentFormDialog
          key={dialog.payment.id}
          customers={customers}
          initialCustomerId={dialog.payment.customerId}
          editing={dialog.payment}
          onClose={onClose}
          onApply={onApply}
        />
      );
    case "payment-split":
      return (
        <SplitPaymentDialog
          key={dialog.payment.id}
          payment={dialog.payment}
          onClose={onClose}
          onApply={onApply}
        />
      );
  }
}

function CustomerFormDialog({
  overview,
  customers,
  bots,
  editing,
  onClose,
  onApply,
  onCustomerCreated,
}: {
  readonly overview: OpenBotCrmOverview;
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly bots: readonly OpenBotBot[];
  readonly editing: OpenBotCrmCustomer | null;
  readonly onClose: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
  readonly onCustomerCreated: (customerId: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();

  const defaultStatusId = overview.statuses.some((item) => item.id === "customer")
    ? "customer"
    : (overview.statuses[0]?.id ?? "customer");
  const defaultCurrency = editing?.currency ?? usualCurrency(customers);
  const currencyLocked = editing !== null && isCustomerCurrencyLocked(editing);
  const stripeIdLocked = editing !== null && editing.source !== null;

  const [name, setName] = useState(editing?.name ?? "");
  const [contactName, setContactName] = useState(editing?.contactName ?? "");
  const [contactEmail, setContactEmail] = useState(editing?.contactEmail ?? "");
  const [phone, setPhone] = useState(editing?.phone ?? "");
  const [billingEmail, setBillingEmail] = useState(editing?.billingEmail ?? "");
  const [domain, setDomain] = useState(editing?.domain ?? "");
  const [taxId, setTaxId] = useState(editing?.taxId ?? "");
  const [address, setAddress] = useState(editing?.address ?? "");
  const [stripeCustomerId, setStripeCustomerId] = useState(editing?.stripeCustomerId ?? "");
  const [statusId, setStatusId] = useState(editing?.statusId ?? defaultStatusId);
  const [ownerAgentId, setOwnerAgentId] = useState<string>(editing?.ownerAgentId ?? NONE_VALUE);
  const [method, setMethod] = useState<string>(editing?.method ?? NONE_VALUE);
  const [currency, setCurrency] = useState(defaultCurrency);
  const [tagIds, setTagIds] = useState<string[]>(editing ? [...editing.tagIds] : []);
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [busy, setBusy] = useState(false);

  const normalizedCurrency = currency.trim().toUpperCase();
  const currencyValid = /^[A-Z]{3}$/u.test(normalizedCurrency);
  const canSubmit = !busy && name.trim().length > 0 && currencyValid;

  const toggleTag = (id: string) => {
    setTagIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const botLabel = (value: string) => {
    if (value === NONE_VALUE) return gt`Unassigned`;
    return bots.find((bot) => bot.id === value)?.name ?? value;
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setBusy(true);

    const parsedMethod: OpenBotCrmMethod | null =
      method === NONE_VALUE ? null : (method as OpenBotCrmMethod);
    const parsedOwner = ownerAgentId === NONE_VALUE ? null : ownerAgentId;

    if (!editing) {
      const outcome = await onApply({
        kind: "customer-create",
        customer: {
          name: name.trim(),
          contactName: contactName.trim(),
          contactEmail: contactEmail.trim(),
          phone: phone.trim(),
          billingEmail: billingEmail.trim(),
          domain: domain.trim(),
          taxId: taxId.trim(),
          address: address.trim(),
          stripeCustomerId: stripeCustomerId.trim(),
          notes: notes.trim(),
          statusId,
          ownerAgentId: parsedOwner,
          method: parsedMethod,
          currency: normalizedCurrency,
          ...(tagIds.length > 0 ? { tagIds } : {}),
        },
      });
      setBusy(false);
      if (outcome.ok) {
        if (outcome.id) onCustomerCreated(outcome.id);
        onClose();
      }
      return;
    }

    const patch: CrmCustomerPatch = {};
    if (name.trim() !== editing.name) patch.name = name.trim();
    if (contactName.trim() !== editing.contactName) patch.contactName = contactName.trim();
    if (contactEmail.trim() !== editing.contactEmail) patch.contactEmail = contactEmail.trim();
    if (phone.trim() !== editing.phone) patch.phone = phone.trim();
    if (billingEmail.trim() !== editing.billingEmail) patch.billingEmail = billingEmail.trim();
    if (domain.trim() !== editing.domain) patch.domain = domain.trim();
    if (taxId.trim() !== editing.taxId) patch.taxId = taxId.trim();
    if (address.trim() !== editing.address) patch.address = address.trim();
    if (!stripeIdLocked && stripeCustomerId.trim() !== editing.stripeCustomerId) {
      patch.stripeCustomerId = stripeCustomerId.trim();
    }
    if (notes.trim() !== editing.notes) patch.notes = notes.trim();
    if (statusId !== editing.statusId) patch.statusId = statusId;
    if (parsedOwner !== editing.ownerAgentId) patch.ownerAgentId = parsedOwner;
    if (parsedMethod !== editing.method) patch.method = parsedMethod;
    if (!currencyLocked && normalizedCurrency !== editing.currency) {
      patch.currency = normalizedCurrency;
    }

    const tagsChanged =
      tagIds.length !== editing.tagIds.length || tagIds.some((id) => !editing.tagIds.includes(id));

    let ok = true;
    if (Object.keys(patch).length > 0) {
      const outcome = await onApply({
        kind: "customer-update",
        customerId: editing.id,
        baseRevision: editing.revision,
        patch,
      });
      ok = outcome.ok;
    }
    if (ok && tagsChanged) {
      const tagOutcome = await onApply({
        kind: "customer-tags",
        customerId: editing.id,
        tagIds,
      });
      ok = tagOutcome.ok;
    }
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? <T>Edit customer</T> : <T>Add customer</T>}</DialogTitle>
          <DialogDescription>
            {editing ? (
              <T>Update customer profile, contact, billing, and ownership fields.</T>
            ) : (
              <T>Create a customer record with full contact, billing, and tracking details.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Company / Customer name</T>
                </label>
                <Input
                  value={name}
                  maxLength={CRM_LIMITS.name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={gt`Acme Corp`}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Status</T>
                </label>
                <Select
                  value={statusId}
                  onValueChange={(value) => {
                    if (typeof value === "string") setStatusId(value);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{resolveStatusLabel(messages, overview, statusId)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {overview.statuses.map((status) => (
                      <SelectItem key={status.id} value={status.id}>
                        {resolveStatusLabel(messages, overview, status.id)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Owner bot</T>
                </label>
                <Select
                  value={ownerAgentId}
                  onValueChange={(value) => {
                    if (typeof value === "string") setOwnerAgentId(value);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{botLabel(ownerAgentId)}</SelectValue>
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

            <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Contact name</T>
                </label>
                <Input
                  value={contactName}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setContactName(event.target.value)}
                  placeholder={gt`Jane Doe`}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Contact email</T>
                </label>
                <Input
                  type="email"
                  value={contactEmail}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setContactEmail(event.target.value)}
                  placeholder="jane@acme.com"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Phone</T>
                </label>
                <Input
                  type="tel"
                  value={phone}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setPhone(event.target.value)}
                  placeholder="+1 555 0100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Domain</T>
                </label>
                <Input
                  value={domain}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setDomain(event.target.value)}
                  placeholder="acme.com"
                />
              </div>
            </div>

            <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Currency (3-letter ISO)</T>
                </label>
                <div className="flex items-center gap-1.5">
                  <div className="flex-1">
                    <Input
                      value={currency}
                      disabled={currencyLocked}
                      maxLength={3}
                      onChange={(event) => setCurrency(event.target.value.toUpperCase())}
                      placeholder="USD"
                    />
                  </div>
                  <div className="w-24">
                    <Select
                      value={
                        CRM_CURRENCIES.includes(
                          normalizedCurrency as (typeof CRM_CURRENCIES)[number],
                        )
                          ? normalizedCurrency
                          : ""
                      }
                      disabled={currencyLocked}
                      onValueChange={(value) => {
                        if (typeof value === "string" && value.length === 3) setCurrency(value);
                      }}
                    >
                      <SelectTrigger size="sm">
                        <SelectValue>{normalizedCurrency || "USD"}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {CRM_CURRENCIES.map((code) => (
                          <SelectItem key={code} value={code}>
                            {code}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
                {currencyLocked ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>Currency is locked once plans or payments exist.</T>
                  </p>
                ) : null}
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Payment method</T>
                </label>
                <Select
                  value={method}
                  onValueChange={(value) => {
                    if (typeof value === "string") setMethod(value);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>
                      {method === NONE_VALUE
                        ? gt`None`
                        : resolveMethodLabel(messages, method as OpenBotCrmMethod)}
                    </SelectValue>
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
                  <T>Billing email</T>
                </label>
                <Input
                  type="email"
                  value={billingEmail}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setBillingEmail(event.target.value)}
                  placeholder="billing@acme.com"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Tax ID / VAT</T>
                </label>
                <Input
                  value={taxId}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setTaxId(event.target.value)}
                  placeholder={gt`Tax ID or VAT number`}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Stripe customer ID</T>
                </label>
                <Input
                  value={stripeCustomerId}
                  disabled={stripeIdLocked}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setStripeCustomerId(event.target.value)}
                  placeholder="cus_…"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Address</T>
                </label>
                <Input
                  value={address}
                  maxLength={CRM_LIMITS.text}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder={gt`Street, city, country`}
                />
              </div>
            </div>

            {overview.tags.length > 0 ? (
              <div className="space-y-1.5 border-t pt-3">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Tags</T>
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {overview.tags.map((tag) => {
                    const active = tagIds.includes(tag.id);
                    return (
                      <Button
                        key={tag.id}
                        type="button"
                        size="xs"
                        variant={active ? "secondary" : "outline"}
                        onClick={() => toggleTag(tag.id)}
                      >
                        {tag.label}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="space-y-1 border-t pt-3">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Notes</T>
              </label>
              <Textarea
                rows={3}
                value={notes}
                maxLength={CRM_LIMITS.notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder={gt`Internal notes about this customer…`}
              />
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canSubmit} onClick={() => void handleSubmit()}>
            {editing ? <T>Save changes</T> : <T>Create customer</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function PlanFormDialog({
  customer,
  editing,
  onClose,
  onApply,
}: {
  readonly customer: OpenBotCrmCustomer;
  readonly editing: CrmPlanItem | null;
  readonly onClose: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const currency = customer.currency;

  const [name, setName] = useState(editing?.name ?? "");
  const [amount, setAmount] = useState(editing ? moneyInput(editing.amountMinor, currency) : "");
  const [every, setEvery] = useState<OpenBotCrmEvery>(editing?.every ?? "month");
  const [startsOn, setStartsOn] = useState(editing?.startsOn ?? todayIso());
  const [busy, setBusy] = useState(false);

  const parsedMinor = parseMoney(amount, currency);
  const valid =
    !busy &&
    name.trim().length > 0 &&
    parsedMinor !== null &&
    (editing !== null || ISO_DATE_PATTERN.test(startsOn));

  const handleSubmit = async () => {
    if (!valid || parsedMinor === null) return;
    setBusy(true);
    if (editing) {
      const patch: CrmPlanPatch = {};
      if (name.trim() !== editing.name) patch.name = name.trim();
      if (parsedMinor !== editing.amountMinor) patch.amountMinor = parsedMinor;
      if (every !== editing.every) patch.every = every;
      if (Object.keys(patch).length === 0) {
        setBusy(false);
        onClose();
        return;
      }
      const outcome = await onApply({ kind: "plan-update", planId: editing.id, patch });
      setBusy(false);
      if (outcome.ok) onClose();
      return;
    }

    const outcome = await onApply({
      kind: "plan-create",
      plan: {
        customerId: customer.id,
        name: name.trim(),
        amountMinor: parsedMinor,
        every,
        startsOn,
      },
    });
    setBusy(false);
    if (outcome.ok) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {editing ? (
              <T>Edit recurring plan</T>
            ) : (
              <T>
                Add plan for <Var>{customer.name}</Var>
              </T>
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Plan name</T>
              </label>
              <Input
                value={name}
                maxLength={CRM_LIMITS.label}
                onChange={(event) => setName(event.target.value)}
                placeholder={gt`Pro retainer`}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>
                    Amount (<Var>{currency}</Var>)
                  </T>
                </label>
                <Input
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="99.00"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Billing interval</T>
                </label>
                <Select
                  value={every}
                  onValueChange={(value) => {
                    if (
                      value === "month" ||
                      value === "quarter" ||
                      value === "year" ||
                      value === "once"
                    ) {
                      setEvery(value);
                    }
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{resolveEveryLabel(messages, every)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {CRM_EVERY.map((item) => (
                      <SelectItem key={item} value={item}>
                        {resolveEveryLabel(messages, item)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
            {!editing ? (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Starts on</T>
                </label>
                <Input
                  type="date"
                  value={startsOn}
                  onChange={(event) => setStartsOn(event.target.value)}
                />
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!valid} onClick={() => void handleSubmit()}>
            {editing ? <T>Save plan</T> : <T>Add plan</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function EndPlanDialog({
  plan,
  onClose,
  onApply,
}: {
  readonly plan: CrmPlanItem;
  readonly onClose: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
}) {
  const today = todayIso();
  const minDate = plan.startsOn;
  const defaultEnd = today >= minDate ? today : minDate;
  const [endsOn, setEndsOn] = useState(plan.endsOn ?? defaultEnd);
  const [busy, setBusy] = useState(false);

  const valid = !busy && ISO_DATE_PATTERN.test(endsOn) && endsOn >= minDate;

  const handleSubmit = async () => {
    if (!valid) return;
    setBusy(true);
    const outcome = await onApply({ kind: "plan-end", planId: plan.id, endsOn });
    setBusy(false);
    if (outcome.ok) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>
              End plan "<Var>{plan.name}</Var>"
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Unpaid future payments scheduled after this end date will be removed.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">
              <T>End date</T>
            </label>
            <Input
              type="date"
              min={minDate}
              value={endsOn}
              onChange={(event) => setEndsOn(event.target.value)}
            />
            {endsOn < minDate ? (
              <p className="text-xs text-destructive">
                <T>
                  End date cannot be earlier than the start date (<Var>{minDate}</Var>).
                </T>
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!valid} onClick={() => void handleSubmit()}>
            <T>End plan</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function PaymentFormDialog({
  customers,
  initialCustomerId,
  editing,
  onClose,
  onApply,
}: {
  readonly customers: readonly OpenBotCrmCustomer[];
  readonly initialCustomerId: string | null;
  readonly editing: OpenBotCrmPayment | null;
  readonly onClose: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const today = todayIso();
  const sortedCustomers = [...customers].sort((a, b) => a.name.localeCompare(b.name));
  const firstCustomerId = editing?.customerId ?? initialCustomerId ?? sortedCustomers[0]?.id ?? "";
  const firstCustomer = customers.find((item) => item.id === firstCustomerId);

  const [customerId, setCustomerId] = useState(firstCustomerId);
  const [label, setLabel] = useState(editing?.label ?? "");
  const [amount, setAmount] = useState(
    editing ? moneyInput(editing.amountMinor, editing.currency) : "",
  );
  const [dueOn, setDueOn] = useState(editing?.dueOn ?? addDays(today, DUE_AFTER_DAYS));
  const [method, setMethod] = useState<string>(
    (editing ? editing.method : firstCustomer?.method) ?? NONE_VALUE,
  );
  const [alreadyPaid, setAlreadyPaid] = useState(false);
  const [paidOn, setPaidOn] = useState(today);
  const [busy, setBusy] = useState(false);

  const selectedCustomer = customers.find((item) => item.id === customerId);
  const currency = editing?.currency ?? selectedCustomer?.currency ?? "USD";
  const parsedMinor = parseMoney(amount, currency);
  const valid =
    !busy &&
    selectedCustomer !== undefined &&
    label.trim().length > 0 &&
    parsedMinor !== null &&
    ISO_DATE_PATTERN.test(dueOn) &&
    (!alreadyPaid || ISO_DATE_PATTERN.test(paidOn));

  const handleSubmit = async () => {
    if (!valid || parsedMinor === null) return;
    setBusy(true);
    const parsedMethod: OpenBotCrmMethod | null =
      method === NONE_VALUE ? null : (method as OpenBotCrmMethod);

    if (editing) {
      const patch: CrmPaymentPatch = {};
      if (label.trim() !== editing.label) patch.label = label.trim();
      if (parsedMinor !== editing.amountMinor) patch.amountMinor = parsedMinor;
      if (dueOn !== editing.dueOn) patch.dueOn = dueOn;
      if (parsedMethod !== editing.method) patch.method = parsedMethod;
      if (Object.keys(patch).length === 0) {
        setBusy(false);
        onClose();
        return;
      }
      const outcome = await onApply({ kind: "payment-update", paymentId: editing.id, patch });
      setBusy(false);
      if (outcome.ok) onClose();
      return;
    }

    const paidAt = alreadyPaid ? new Date(`${paidOn}T12:00:00`).toISOString() : null;
    const outcome = await onApply({
      kind: "payment-create",
      payment: {
        customerId,
        label: label.trim(),
        amountMinor: parsedMinor,
        dueOn: alreadyPaid ? paidOn : dueOn,
        method: parsedMethod,
        paidAt,
      },
    });
    setBusy(false);
    if (outcome.ok) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {editing ? (
              <T>Edit payment</T>
            ) : alreadyPaid ? (
              <T>Record payment</T>
            ) : (
              <T>Add payment</T>
            )}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {!editing && initialCustomerId === null ? (
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>Customer</T>
                </label>
                <Select
                  value={customerId}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    setCustomerId(value);
                    const nextCustomer = customers.find((item) => item.id === value);
                    setMethod(nextCustomer?.method ?? NONE_VALUE);
                  }}
                >
                  <SelectTrigger size="sm">
                    <SelectValue>{selectedCustomer?.name ?? gt`Select customer`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {sortedCustomers.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Description / For</T>
              </label>
              <Input
                value={label}
                maxLength={CRM_LIMITS.label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={gt`Monthly retainer – June`}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  <T>
                    Amount (<Var>{currency}</Var>)
                  </T>
                </label>
                <Input
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="250.00"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  {alreadyPaid ? <T>Paid date</T> : <T>Due date</T>}
                </label>
                <Input
                  type="date"
                  value={alreadyPaid ? paidOn : dueOn}
                  onChange={(event) => {
                    if (alreadyPaid) setPaidOn(event.target.value);
                    else setDueOn(event.target.value);
                  }}
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                <T>Payment method</T>
              </label>
              <Select
                value={method}
                onValueChange={(value) => {
                  if (typeof value === "string") setMethod(value);
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue>
                    {method === NONE_VALUE
                      ? gt`None`
                      : resolveMethodLabel(messages, method as OpenBotCrmMethod)}
                  </SelectValue>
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

            {!editing ? (
              <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs font-medium">
                <Checkbox
                  checked={alreadyPaid}
                  onCheckedChange={(checked) => setAlreadyPaid(checked === true)}
                />
                <span>
                  <T>Already paid</T>
                </span>
              </label>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!valid} onClick={() => void handleSubmit()}>
            {editing ? (
              <T>Save payment</T>
            ) : alreadyPaid ? (
              <T>Record payment</T>
            ) : (
              <T>Add payment</T>
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface SplitPartDraft {
  readonly id: number;
  readonly amount: string;
  readonly dueOn: string;
}

function buildEvenParts(payment: OpenBotCrmPayment, count: number): SplitPartDraft[] {
  const share = Math.floor(payment.amountMinor / count);
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    amount: moneyInput(
      index === count - 1 ? payment.amountMinor - share * (count - 1) : share,
      payment.currency,
    ),
    dueOn: addDays(payment.dueOn, index * SPLIT_STEP_DAYS),
  }));
}

function SplitPaymentDialog({
  payment,
  onClose,
  onApply,
}: {
  readonly payment: OpenBotCrmPayment;
  readonly onClose: () => void;
  readonly onApply: (change: CrmChange) => Promise<CrmApplyOutcome>;
}) {
  const gt = useGT();
  const [parts, setParts] = useState<SplitPartDraft[]>(() => buildEvenParts(payment, 2));
  const [busy, setBusy] = useState(false);

  const parsedAmounts = parts.map((part) => parseMoney(part.amount, payment.currency));
  const sum = parsedAmounts.reduce<number>((total, val) => total + (val ?? 0), 0);
  const allPartsValid =
    parsedAmounts.every((val) => val !== null && val > 0) &&
    parts.every((part) => ISO_DATE_PATTERN.test(part.dueOn));
  const sumMatches = sum === payment.amountMinor;
  const canSubmit = !busy && parts.length >= 2 && allPartsValid && sumMatches;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    const outcome = await onApply({
      kind: "payment-split",
      paymentId: payment.id,
      parts: parts.map((part, index) => ({
        amountMinor: parsedAmounts[index] ?? 0,
        dueOn: part.dueOn,
      })),
    });
    setBusy(false);
    if (outcome.ok) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              Split invoice #<Var>{payment.number}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Divide <Var>{formatMoney(payment.amountMinor, payment.currency)}</Var> into multiple
              scheduled installments.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="space-y-2">
              {parts.map((part, index) => (
                <div key={part.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                  <div className="space-y-1">
                    <label className="text-2xs font-medium text-muted-foreground">
                      <T>
                        Part <Var>{index + 1}</Var> (<Var>{payment.currency}</Var>)
                      </T>
                    </label>
                    <Input
                      size="sm"
                      inputMode="decimal"
                      value={part.amount}
                      onChange={(event) => {
                        const value = event.target.value;
                        setParts((prev) =>
                          prev.map((item, idx) =>
                            idx === index ? { ...item, amount: value } : item,
                          ),
                        );
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-2xs font-medium text-muted-foreground">
                      <T>Due date</T>
                    </label>
                    <Input
                      size="sm"
                      type="date"
                      value={part.dueOn}
                      onChange={(event) => {
                        const value = event.target.value;
                        setParts((prev) =>
                          prev.map((item, idx) =>
                            idx === index ? { ...item, dueOn: value } : item,
                          ),
                        );
                      }}
                    />
                  </div>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={parts.length <= 2}
                    aria-label={gt`Remove installment`}
                    onClick={() => setParts((prev) => prev.filter((_, idx) => idx !== index))}
                  >
                    <XIcon className="size-3.5" aria-hidden />
                  </Button>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <Button
                size="xs"
                variant="outline"
                disabled={parts.length >= CRM_LIMITS.splitParts}
                onClick={() => setParts((prev) => buildEvenParts(payment, prev.length + 1))}
              >
                <PlusIcon className="size-3" aria-hidden />
                <T>Add part (split evenly)</T>
              </Button>
              <Badge variant={sumMatches ? "success" : "error"}>
                <T>
                  Sum: <Var>{formatMoney(sum, payment.currency)}</Var> /{" "}
                  <Var>{formatMoney(payment.amountMinor, payment.currency)}</Var>
                </T>
              </Badge>
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={!canSubmit} onClick={() => void handleSubmit()}>
            <T>Split payment</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
