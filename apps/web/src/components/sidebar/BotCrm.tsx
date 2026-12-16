import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotBot,
  OpenBotCrmCustomer,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
  OpenBotCrmSnapshot,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  DollarSignIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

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
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

type CrmTab = "customers" | "payments" | "review" | "sources";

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

  const loadCustomers = () => {
    setBusy(true);
    void runAction({ environmentId, input: { _tag: "customers" } })
      .then((res) => {
        if (res._tag === "Success" && res.value._tag === "customers") {
          setCustomers(res.value.customers);
          setCustomersLoaded(true);
        }
      })
      .finally(() => setBusy(false));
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
          loadCustomers();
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
      }).then(() => loadCustomers());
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
      if (customersLoaded) loadCustomers();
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
              if (!customersLoaded) loadCustomers();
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
              <Button size="xs" variant="outline" disabled={busy} onClick={loadCustomers}>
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
        <div className="space-y-3">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={gt`Search customers by name, contact, email, or domain…`}
          />
          {!customersLoaded ? (
            <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
              <Button size="xs" variant="outline" disabled={busy} onClick={loadCustomers}>
                <T>Load customers</T>
              </Button>
            </div>
          ) : visibleCustomers.length === 0 ? (
            <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
              <T>No customers yet.</T>
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {visibleCustomers.map((customer) => (
                <div
                  key={customer.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{customer.name}</span>
                      <Badge variant="outline">{statusLabel(customer.statusId)}</Badge>
                      {customer.source ? (
                        <Badge variant="secondary">{customer.source}</Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {[customer.contactName, customer.contactEmail, customer.domain]
                        .filter(Boolean)
                        .join(" · ") || `#${customer.number}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <div className="text-right">
                      <div className="font-medium">
                        {formatMinor(customer.paidMinor, customer.currency)}
                      </div>
                      {customer.openMinor > 0 ? (
                        <div className="text-muted-foreground">
                          <T>
                            Open <Var>{formatMinor(customer.openMinor, customer.currency)}</Var>
                          </T>
                        </div>
                      ) : null}
                    </div>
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
                </div>
              ))}
            </div>
          )}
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
