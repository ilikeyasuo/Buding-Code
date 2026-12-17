import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotBot,
  OpenBotCrmActivity,
  OpenBotCrmCustomer,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
  OpenBotCrmSnapshot,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  DollarSignIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

type CrmTab = "customers" | "payments" | "review" | "sources";

function formatActivityDetails(details: OpenBotCrmActivity["details"]): string {
  return Object.entries(details)
    .filter(([, value]) => value !== null && String(value).trim() !== "")
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(" · ");
}

function formatActivityKind(kind: string): string {
  return kind.replace(/[-_]+/gu, " ");
}

const formatMinor = (minor: number, currency: string): string => {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency || "USD",
    }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency || "USD"}`;
  }
};

export default function BotCrm({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>CRM</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Manage customers, recurring plans, payments, Stripe sync, and bot-proposed updates.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <CrmEnvironmentPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function BotCrmPanel({
  environmentId,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  return <CrmEnvironmentPanel environmentId={environmentId} label={label} />;
}

function CrmEnvironmentPanel({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotCrm({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(serverEnvironment.openbotCrmAction.permissionAtom(environmentId));
  const runAction = useAtomCommand(serverEnvironment.openbotCrmAction);

  const [tab, setTab] = useState<CrmTab>("customers");
  const [customers, setCustomers] = useState<ReadonlyArray<OpenBotCrmCustomer>>([]);
  const [customersLoaded, setCustomersLoaded] = useState(false);
  const [payments, setPayments] = useState<ReadonlyArray<OpenBotCrmPayment>>([]);
  const [paymentState, setPaymentState] = useState<"open" | "paid">("open");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [notes, setNotes] = useState("");
  const [stripeKey, setStripeKey] = useState("");
  const [busy, setBusy] = useState(false);

  // Selected customer slide-over detail drawer state
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [editCompany, setEditCompany] = useState("");
  const [editContactName, setEditContactName] = useState("");
  const [editContactEmail, setEditContactEmail] = useState("");
  const [editStatusId, setEditStatusId] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [detailPayments, setDetailPayments] = useState<ReadonlyArray<OpenBotCrmPayment>>([]);
  const [detailPaymentState, setDetailPaymentState] = useState<"open" | "paid">("open");
  const [detailActivity, setDetailActivity] = useState<ReadonlyArray<OpenBotCrmActivity>>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const detailRequestRef = useRef(0);

  const bots: readonly OpenBotBot[] = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const botName = (id: string | null) =>
    id ? (bots.find((bot) => bot.id === id)?.name ?? id) : "";

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {formatEnvironmentQueryError(snapshotResult.cause, messages)}
      </p>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading CRM…</T>
      </p>
    );
  }

  const snapshot: OpenBotCrmSnapshot = snapshotResult.value;
  const { overview } = snapshot;

  const loadCustomers = async () => {
    setBusy(true);
    const res = await runAction({ environmentId, input: { _tag: "customers" } });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "customers") {
      setCustomers(res.value.customers);
      setCustomersLoaded(true);
    }
  };

  const loadCustomerDetails = async (customerId: string, state: "open" | "paid") => {
    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    setDetailPaymentState(state);
    setDetailLoading(true);
    const [paymentsRes, activityRes] = await Promise.all([
      runAction({ environmentId, input: { _tag: "payments", state, customerId } }),
      runAction({ environmentId, input: { _tag: "activity", customerId } }),
    ]);
    if (detailRequestRef.current !== requestId) return;
    setDetailLoading(false);
    if (paymentsRes._tag === "Success" && paymentsRes.value._tag === "payments") {
      setDetailPayments(paymentsRes.value.payments);
    }
    if (activityRes._tag === "Success" && activityRes.value._tag === "activity") {
      setDetailActivity(activityRes.value.activity);
    }
  };

  const selectCustomer = (customer: OpenBotCrmCustomer) => {
    setSelectedCustomerId(customer.id);
    setEditCompany(customer.name);
    setEditContactName(customer.contactName);
    setEditContactEmail(customer.contactEmail);
    setEditStatusId(customer.statusId);
    setEditNotes(customer.notes);
    setDetailPayments([]);
    setDetailActivity([]);
    void loadCustomerDetails(customer.id, "open");
  };

  const closeCustomerDetail = () => {
    detailRequestRef.current += 1;
    setSelectedCustomerId(null);
  };

  const selectedCustomer =
    selectedCustomerId === null
      ? null
      : (customers.find((customer) => customer.id === selectedCustomerId) ?? null);

  const isDetailDirty =
    selectedCustomer !== null &&
    (editCompany.trim() !== selectedCustomer.name ||
      editContactName.trim() !== selectedCustomer.contactName ||
      editContactEmail.trim() !== selectedCustomer.contactEmail ||
      editStatusId !== selectedCustomer.statusId ||
      editNotes.trim() !== selectedCustomer.notes);

  const handleSaveCustomer = async () => {
    if (!selectedCustomer || !editCompany.trim()) return;
    setSavingCustomer(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "customer-update",
          customerId: selectedCustomer.id,
          baseRevision: selectedCustomer.revision,
          patch: {
            name: editCompany.trim(),
            contactName: editContactName.trim(),
            contactEmail: editContactEmail.trim(),
            statusId: editStatusId || selectedCustomer.statusId,
            notes: editNotes.trim(),
          },
        },
      },
    });
    setSavingCustomer(false);
    if (res._tag === "Success" && res.value._tag === "applied") {
      if (res.value.ok) {
        toastManager.add({ type: "success", title: gt`Customer updated` });
        await loadCustomers();
        await loadCustomerDetails(selectedCustomer.id, detailPaymentState);
      } else if (res.value.conflict === "revision") {
        toastManager.add({
          type: "error",
          title: gt`Customer was modified elsewhere. Refreshed latest record.`,
        });
        await loadCustomers();
      } else {
        toastManager.add({ type: "error", title: gt`Could not save customer changes.` });
      }
    }
  };

  const handleMarkDetailPaymentPaid = async (payment: OpenBotCrmPayment) => {
    if (!selectedCustomer) return;
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "payment-paid",
          paymentIds: [payment.id],
          paidAt: new Date().toISOString(),
        },
      },
    });
    await loadCustomers();
    await loadCustomerDetails(selectedCustomer.id, detailPaymentState);
  };

  const loadPayments = (state: "open" | "paid") => {
    setPaymentState(state);
    setBusy(true);
    void runAction({ environmentId, input: { _tag: "payments", state } })
      .then((res) => {
        if (res._tag === "Success" && res.value._tag === "payments")
          setPayments(res.value.payments);
      })
      .finally(() => setBusy(false));
  };

  const handleToggleEnabled = (enabled: boolean) => {
    void runAction({ environmentId, input: { _tag: "setSettings", enabled } });
  };

  const handleCreateCustomer = () => {
    if (!name.trim()) return;
    setBusy(true);
    void runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "customer-create",
          customer: {
            name: name.trim(),
            contactName: contactName.trim(),
            contactEmail: contactEmail.trim(),
            currency: currency.trim().toUpperCase() || "USD",
            notes: notes.trim(),
          },
        },
      },
    })
      .then((res) => {
        if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
          setCreating(false);
          setName("");
          setContactName("");
          setContactEmail("");
          setNotes("");
          void loadCustomers();
          toastManager.add({ type: "success", title: gt`Customer added` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleDeleteCustomer = (customer: OpenBotCrmCustomer) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Delete customer "${{ name: customer.name }}"?`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runAction({
        environmentId,
        input: {
          _tag: "apply",
          change: { kind: "customer-delete", customerId: customer.id },
        },
      }).then(() => {
        if (selectedCustomerId === customer.id) closeCustomerDetail();
        void loadCustomers();
      });
    });
  };

  const handleMarkPaid = (payment: OpenBotCrmPayment) => {
    void runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "payment-paid",
          paymentIds: [payment.id],
          paidAt: new Date().toISOString(),
        },
      },
    }).then(() => loadPayments(paymentState));
  };

  const handleProposal = (proposal: OpenBotCrmProposal, approve: boolean) => {
    void runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "proposal-decide",
          proposalId: proposal.id,
          approve,
        },
      },
    }).then(() => {
      toastManager.add({
        type: "success",
        title: approve ? gt`Proposal approved` : gt`Proposal rejected`,
      });
      if (customersLoaded) void loadCustomers();
    });
  };

  const handleConnectStripe = () => {
    if (!stripeKey.trim()) return;
    setBusy(true);
    void runAction({
      environmentId,
      input: { _tag: "sourceConnect", kind: "stripe", key: stripeKey.trim() },
    })
      .then((res) => {
        if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
          setStripeKey("");
          toastManager.add({ type: "success", title: gt`Stripe connected` });
        }
      })
      .finally(() => setBusy(false));
  };

  const statusLabel = (id: string) =>
    overview.statuses.find((status) => status.id === id)?.label ?? id;

  const needle = search.trim().toLowerCase();
  const visibleCustomers = customers.filter(
    (customer) =>
      needle.length === 0 ||
      `${customer.name} ${customer.contactName} ${customer.contactEmail} ${customer.domain}`
        .toLowerCase()
        .includes(needle),
  );

  return (
    <div className="space-y-4">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
        <div className="space-y-0.5">
          <p className="text-sm font-medium">
            <T>Allow bots to read and propose CRM updates</T>
          </p>
          <p className="text-xs text-muted-foreground">
            <T>
              Bot changes always wait in Review for your approval before modifying customer records.
            </T>
          </p>
        </div>
        <Switch
          checked={snapshot.enabled}
          disabled={!canManage}
          onCheckedChange={handleToggleEnabled}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant={tab === "customers" ? "secondary" : "ghost"}
            onClick={() => {
              setTab("customers");
              if (!customersLoaded) void loadCustomers();
            }}
          >
            <UsersIcon className="size-3" aria-hidden />
            <T>Customers</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "payments" ? "secondary" : "ghost"}
            onClick={() => {
              setTab("payments");
              loadPayments(paymentState);
            }}
          >
            <DollarSignIcon className="size-3" aria-hidden />
            <T>Payments</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "review" ? "secondary" : "ghost"}
            onClick={() => setTab("review")}
          >
            <T>Review</T>
            {overview.proposals.length > 0 ? (
              <Badge variant="secondary">{overview.proposals.length}</Badge>
            ) : null}
          </Button>
          <Button
            size="xs"
            variant={tab === "sources" ? "secondary" : "ghost"}
            onClick={() => setTab("sources")}
          >
            <T>Sources</T>
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          {tab === "customers" ? (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void loadCustomers()}
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Refresh</T>
              </Button>
              <Button size="xs" disabled={!canManage} onClick={() => setCreating(true)}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Add customer</T>
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {tab === "customers" ? (
        <div
          className={
            selectedCustomer
              ? "grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(340px,420px)]"
              : "space-y-3"
          }
        >
          <div className="min-w-0 space-y-3">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={gt`Search customers by name, contact, email, or domain…`}
            />
            {!customersLoaded ? (
              <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void loadCustomers()}
                >
                  <T>Load customers</T>
                </Button>
              </div>
            ) : visibleCustomers.length === 0 ? (
              <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                <T>No customers yet.</T>
              </div>
            ) : (
              <div className="max-h-[34rem] divide-y overflow-y-auto rounded-lg border">
                {visibleCustomers.map((customer) => {
                  const isSelected = selectedCustomerId === customer.id;
                  return (
                    <div
                      key={customer.id}
                      className={`flex items-center gap-2 pr-2 transition-colors ${
                        isSelected ? "bg-accent/50" : "hover:bg-accent/25"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => selectCustomer(customer)}
                        className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 p-3 text-left"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-medium">{customer.name}</span>
                            <Badge variant="outline">{statusLabel(customer.statusId)}</Badge>
                            {customer.source ? (
                              <Badge variant="secondary">{customer.source}</Badge>
                            ) : null}
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {[customer.contactName, customer.contactEmail, customer.domain]
                              .filter(Boolean)
                              .join(" · ") || `#${customer.number}`}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 text-xs">
                          <div className="text-right">
                            <div className="font-medium">
                              {formatMinor(customer.paidMinor, customer.currency)}
                            </div>
                            {customer.openMinor > 0 ? (
                              <div className="text-muted-foreground">
                                <T>
                                  Open{" "}
                                  <Var>{formatMinor(customer.openMinor, customer.currency)}</Var>
                                </T>
                              </div>
                            ) : null}
                          </div>
                          <ChevronRightIcon
                            className="size-3.5 shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                        </div>
                      </button>
                      {!customer.source ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={!canManage}
                          aria-label={gt`Delete customer`}
                          onClick={() => handleDeleteCustomer(customer)}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {selectedCustomer ? (
            <aside
              aria-label={gt`Customer details`}
              className="flex max-h-[38rem] flex-col overflow-hidden rounded-lg border bg-card"
            >
              <div className="flex items-start justify-between gap-2 border-b p-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h4 className="truncate text-sm font-semibold">{selectedCustomer.name}</h4>
                    <span className="text-xs text-muted-foreground">
                      #{selectedCustomer.number}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span>
                      <T>
                        Paid{" "}
                        <Var>
                          {formatMinor(selectedCustomer.paidMinor, selectedCustomer.currency)}
                        </Var>
                      </T>
                    </span>
                    {selectedCustomer.openMinor > 0 ? (
                      <span>
                        ·{" "}
                        <T>
                          Open{" "}
                          <Var>
                            {formatMinor(selectedCustomer.openMinor, selectedCustomer.currency)}
                          </Var>
                        </T>
                      </span>
                    ) : null}
                    {selectedCustomer.lateMinor > 0 ? (
                      <Badge variant="error" size="sm">
                        <T>
                          Late{" "}
                          <Var>
                            {formatMinor(selectedCustomer.lateMinor, selectedCustomer.currency)}
                          </Var>
                        </T>
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Close customer details`}
                  onClick={closeCustomerDetail}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-3">
                {/* Inline-editable customer details */}
                <div className="space-y-2.5">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      <T>Company</T>
                    </label>
                    <Input
                      value={editCompany}
                      disabled={!canManage || savingCustomer}
                      onChange={(event) => setEditCompany(event.target.value)}
                      placeholder={gt`Company or customer name`}
                    />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-muted-foreground">
                        <T>Contact name</T>
                      </label>
                      <Input
                        value={editContactName}
                        disabled={!canManage || savingCustomer}
                        onChange={(event) => setEditContactName(event.target.value)}
                        placeholder={gt`Contact name`}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-muted-foreground">
                        <T>Email</T>
                      </label>
                      <Input
                        type="email"
                        value={editContactEmail}
                        disabled={!canManage || savingCustomer}
                        onChange={(event) => setEditContactEmail(event.target.value)}
                        placeholder={gt`Contact email`}
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      <T>Status</T>
                    </label>
                    <Select
                      value={editStatusId}
                      disabled={!canManage || savingCustomer}
                      onValueChange={(value) => {
                        if (typeof value === "string") setEditStatusId(value);
                      }}
                    >
                      <SelectTrigger size="sm">
                        <SelectValue>{statusLabel(editStatusId)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {overview.statuses.map((status) => (
                          <SelectItem key={status.id} value={status.id}>
                            {status.label ?? status.id}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      <T>Notes</T>
                    </label>
                    <Textarea
                      rows={3}
                      value={editNotes}
                      disabled={!canManage || savingCustomer}
                      onChange={(event) => setEditNotes(event.target.value)}
                      placeholder={gt`Add notes about this customer…`}
                    />
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-0.5">
                    <Button
                      size="xs"
                      disabled={
                        !canManage || savingCustomer || !editCompany.trim() || !isDetailDirty
                      }
                      onClick={() => void handleSaveCustomer()}
                    >
                      <SaveIcon className="size-3" aria-hidden />
                      {savingCustomer ? <T>Saving…</T> : <T>Save</T>}
                    </Button>
                  </div>
                </div>

                {/* Filtered customer payments */}
                <div className="space-y-2 border-t pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <T>Payments</T>
                    </h5>
                    <div className="flex items-center gap-1">
                      <Button
                        size="xs"
                        variant={detailPaymentState === "open" ? "secondary" : "ghost"}
                        onClick={() => void loadCustomerDetails(selectedCustomer.id, "open")}
                      >
                        <T>Open</T>
                      </Button>
                      <Button
                        size="xs"
                        variant={detailPaymentState === "paid" ? "secondary" : "ghost"}
                        onClick={() => void loadCustomerDetails(selectedCustomer.id, "paid")}
                      >
                        <T>Paid</T>
                      </Button>
                    </div>
                  </div>
                  {detailLoading ? (
                    <p className="text-xs text-muted-foreground">
                      <T>Loading payments…</T>
                    </p>
                  ) : detailPayments.length === 0 ? (
                    <p className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
                      <T>No payments for this customer.</T>
                    </p>
                  ) : (
                    <div className="divide-y rounded-md border">
                      {detailPayments.map((payment) => (
                        <div
                          key={payment.id}
                          className="flex items-center justify-between gap-2 p-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium">{payment.label}</div>
                            <div className="text-muted-foreground">
                              <T>
                                Due <Var>{payment.dueOn}</Var>
                              </T>
                              {payment.paidAt ? ` · ${payment.paidAt.slice(0, 10)}` : ""}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="font-medium">
                              {formatMinor(payment.amountMinor, payment.currency)}
                            </span>
                            {!payment.paidAt && !payment.source ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={!canManage}
                                onClick={() => void handleMarkDetailPaymentPaid(payment)}
                              >
                                <CheckIcon className="size-3" aria-hidden />
                                <T>Paid</T>
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Activity timeline */}
                <div className="space-y-2 border-t pt-3">
                  <div className="flex items-center gap-1.5">
                    <ClockIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <h5 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <T>Activity timeline</T>
                    </h5>
                  </div>
                  {detailLoading ? (
                    <p className="text-xs text-muted-foreground">
                      <T>Loading activity…</T>
                    </p>
                  ) : detailActivity.length === 0 ? (
                    <p className="rounded-md border border-dashed p-2.5 text-xs text-muted-foreground">
                      <T>No activity recorded yet.</T>
                    </p>
                  ) : (
                    <ol className="space-y-2 border-l border-border pl-3">
                      {detailActivity.map((entry) => {
                        const actorLabel =
                          entry.actor.name ||
                          (entry.actor.kind === "agent"
                            ? botName(entry.actor.id)
                            : entry.actor.kind);
                        const detailText = formatActivityDetails(entry.details);
                        return (
                          <li key={entry.id} className="space-y-0.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="font-medium capitalize">
                                {formatActivityKind(entry.kind)}
                              </span>
                              <span className="text-2xs text-muted-foreground">
                                {entry.createdAt.slice(0, 16).replace("T", " ")}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
                              {actorLabel ? (
                                <Badge variant="outline" size="sm">
                                  {actorLabel}
                                </Badge>
                              ) : null}
                              {detailText ? (
                                <span className="wrap-anywhere">{detailText}</span>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </div>
            </aside>
          ) : null}
        </div>
      ) : null}

      {tab === "payments" ? (
        <div className="space-y-3">
          <div className="flex items-center gap-1">
            <Button
              size="xs"
              variant={paymentState === "open" ? "secondary" : "ghost"}
              onClick={() => loadPayments("open")}
            >
              <T>Open</T>
            </Button>
            <Button
              size="xs"
              variant={paymentState === "paid" ? "secondary" : "ghost"}
              onClick={() => loadPayments("paid")}
            >
              <T>Paid</T>
            </Button>
          </div>
          {payments.length === 0 ? (
            <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
              <T>No payments in this view.</T>
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {payments.map((payment) => (
                <div
                  key={payment.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
                >
                  <div>
                    <div className="font-medium">{payment.label}</div>
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Due <Var>{payment.dueOn}</Var>
                      </T>
                      {payment.paidAt ? ` · ${payment.paidAt.slice(0, 10)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-medium">
                      {formatMinor(payment.amountMinor, payment.currency)}
                    </span>
                    {!payment.paidAt && !payment.source ? (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canManage}
                        onClick={() => handleMarkPaid(payment)}
                      >
                        <CheckIcon className="size-3" aria-hidden />
                        <T>Mark paid</T>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {tab === "review" ? (
        overview.proposals.length === 0 ? (
          <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
            <T>No pending bot proposals.</T>
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {overview.proposals.map((proposal) => (
              <div key={proposal.id} className="space-y-2 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-sm font-medium">{botName(proposal.agentId)}</div>
                    <p className="text-xs text-muted-foreground">{proposal.reason}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canManage}
                      onClick={() => handleProposal(proposal, false)}
                    >
                      <XIcon className="size-3" aria-hidden />
                      <T>Reject</T>
                    </Button>
                    <Button
                      size="xs"
                      disabled={!canManage}
                      onClick={() => handleProposal(proposal, true)}
                    >
                      <CheckIcon className="size-3" aria-hidden />
                      <T>Approve</T>
                    </Button>
                  </div>
                </div>
                <pre className="max-h-32 overflow-auto rounded bg-muted p-2 text-xs">
                  {JSON.stringify(proposal.change, null, 2)}
                </pre>
              </div>
            ))}
          </div>
        )
      ) : null}

      {tab === "sources" ? (
        <div className="space-y-3">
          {overview.sources.map((source) => (
            <div
              key={source.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
            >
              <div>
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <span>{source.accountLabel || gt`Stripe`}</span>
                  <Badge variant={source.state === "error" ? "destructive" : "secondary"}>
                    {source.state}
                  </Badge>
                  {source.testMode ? (
                    <Badge variant="outline">
                      <T>Test</T>
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  {source.keyHint}
                  {source.syncedAt ? ` · ${source.syncedAt.slice(0, 16)}` : ""}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage}
                  onClick={() =>
                    void runAction({
                      environmentId,
                      input: { _tag: "sourceSync", sourceId: source.id },
                    })
                  }
                >
                  <RefreshCwIcon className="size-3" aria-hidden />
                  <T>Sync</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canManage}
                  onClick={() =>
                    void runAction({
                      environmentId,
                      input: { _tag: "sourceDisconnect", sourceId: source.id },
                    })
                  }
                >
                  <T>Disconnect</T>
                </Button>
              </div>
            </div>
          ))}

          {overview.sources.length === 0 ? (
            <div className="space-y-2 rounded-lg border p-3">
              <p className="text-sm font-medium">
                <T>Connect Stripe</T>
              </p>
              <p className="text-xs text-muted-foreground">
                <T>
                  Paste a restricted read-only Stripe API key (rk_live_… or rk_test_…) to sync
                  customers, subscriptions, and invoices.
                </T>
              </p>
              <div className="flex gap-2">
                <Input
                  type="password"
                  value={stripeKey}
                  onChange={(event) => setStripeKey(event.target.value)}
                  placeholder="rk_live_…"
                />
                <Button size="sm" disabled={!canManage || busy} onClick={handleConnectStripe}>
                  <T>Connect</T>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {creating ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setCreating(false);
          }}
        >
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>Add customer</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={gt`Customer or company name`}
                />
                <Input
                  value={contactName}
                  onChange={(event) => setContactName(event.target.value)}
                  placeholder={gt`Contact name`}
                />
                <Input
                  value={contactEmail}
                  onChange={(event) => setContactEmail(event.target.value)}
                  placeholder={gt`Contact email`}
                />
                <Input
                  value={currency}
                  onChange={(event) => setCurrency(event.target.value)}
                  placeholder="USD"
                />
                <Textarea
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder={gt`Notes (optional)`}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setCreating(false)}>
                <T>Cancel</T>
              </Button>
              <Button disabled={busy || !name.trim()} onClick={handleCreateCustomer}>
                <T>Create</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
