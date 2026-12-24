import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotCrmActivity,
  OpenBotCrmCustomer,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
  OpenBotCrmSnapshot,
  OpenBotCrmSource,
} from "@t3tools/contracts/openbotCrm";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import {
  ClipboardCheckIcon,
  DollarSignIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  Settings2Icon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { CrmCustomerDrawer } from "./crm/CrmCustomerDrawer";
import { CrmCustomersTable } from "./crm/CrmCustomersTable";
import { CrmDedupeDialog } from "./crm/CrmDedupeDialog";
import { type CrmApplyOutcome, CrmDialogs } from "./crm/CrmDialogs";
import { findDuplicateGroups } from "./crm/crmDedupe";
import { type CrmChange, type CrmDialogState, payState, todayIso } from "./crm/crmHelpers";
import { formatProposalDetails } from "./crm/crmLabels";
import { CrmPaymentsView } from "./crm/CrmPaymentsView";
import { CrmProposalsView, CrmSettingsPanel, CrmSourcesPanel } from "./crm/CrmReviewAndSettings";

type CrmTab = "customers" | "payments" | "review" | "sources" | "settings";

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
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>
            <T>CRM</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Manage customers, recurring plans, payments, Stripe sync, bot access, and proposed
              updates.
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
  const [openPayments, setOpenPayments] = useState<ReadonlyArray<OpenBotCrmPayment>>([]);
  const [paidPayments, setPaidPayments] = useState<ReadonlyArray<OpenBotCrmPayment>>([]);
  const [paidLoaded, setPaidLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<CrmDialogState | null>(null);
  const [dedupeModal, setDedupeModal] = useState<
    | { readonly kind: "auto" }
    | { readonly kind: "manual"; readonly customerIds: readonly string[] }
    | null
  >(null);

  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [detailPayments, setDetailPayments] = useState<ReadonlyArray<OpenBotCrmPayment>>([]);
  const [detailPaymentState, setDetailPaymentState] = useState<"open" | "paid">("open");
  const [detailActivity, setDetailActivity] = useState<ReadonlyArray<OpenBotCrmActivity>>([]);
  const [detailActivityNext, setDetailActivityNext] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadRequestRef = useRef(0);
  const detailRequestRef = useRef(0);

  const bots: readonly OpenBotBot[] = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const fetchAllCustomers = async (targetEnvId: EnvironmentId) => {
    const collected: OpenBotCrmCustomer[] = [];
    let after: number | undefined;
    for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
      const res = await runAction({
        environmentId: targetEnvId,
        input: after === undefined ? { _tag: "customers" } : { _tag: "customers", after },
      });
      if (res._tag !== "Success" || res.value._tag !== "customers") return null;
      collected.push(...res.value.customers);
      if (res.value.next === null) break;
      after = res.value.next;
    }
    return collected;
  };

  const fetchAllPayments = async (
    targetEnvId: EnvironmentId,
    state: "open" | "paid",
    customerId?: string,
  ) => {
    const collected: OpenBotCrmPayment[] = [];
    let after: string | undefined;
    for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
      const res = await runAction({
        environmentId: targetEnvId,
        input: {
          _tag: "payments",
          state,
          ...(customerId !== undefined ? { customerId } : {}),
          ...(after !== undefined ? { after } : {}),
        },
      });
      if (res._tag !== "Success" || res.value._tag !== "payments") return null;
      collected.push(...res.value.payments);
      if (res.value.next === null) break;
      after = res.value.next;
    }
    return collected;
  };

  const loadCustomerDetails = async (customerId: string, state: "open" | "paid") => {
    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    setDetailPaymentState(state);
    setDetailLoading(true);
    const [paymentsList, activityRes] = await Promise.all([
      fetchAllPayments(environmentId, state, customerId),
      runAction({ environmentId, input: { _tag: "activity", customerId } }),
    ]);
    if (detailRequestRef.current !== requestId) return;
    setDetailLoading(false);
    if (paymentsList !== null) setDetailPayments(paymentsList);
    if (activityRes._tag === "Success" && activityRes.value._tag === "activity") {
      setDetailActivity(activityRes.value.activity);
      setDetailActivityNext(activityRes.value.next);
    }
  };

  const loadMoreActivity = async () => {
    if (!selectedCustomerId || !detailActivityNext) return;
    const requestId = detailRequestRef.current;
    const res = await runAction({
      environmentId,
      input: { _tag: "activity", customerId: selectedCustomerId, after: detailActivityNext },
    });
    if (detailRequestRef.current !== requestId) return;
    if (res._tag === "Success" && res.value._tag === "activity") {
      const page = res.value;
      setDetailActivity((prev) => [...prev, ...page.activity]);
      setDetailActivityNext(page.next);
    }
  };

  const refreshData = async (options?: { readonly includePaid?: boolean }) => {
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    const shouldLoadPaid = options?.includePaid ?? paidLoaded;
    setLoading(true);
    const [nextCustomers, nextOpen, nextPaid] = await Promise.all([
      fetchAllCustomers(environmentId),
      fetchAllPayments(environmentId, "open"),
      shouldLoadPaid ? fetchAllPayments(environmentId, "paid") : Promise.resolve(null),
    ]);
    if (loadRequestRef.current !== requestId) return;
    setLoading(false);
    if (nextCustomers !== null) setCustomers(nextCustomers);
    if (nextOpen !== null) setOpenPayments(nextOpen);
    if (nextPaid !== null) {
      setPaidPayments(nextPaid);
      setPaidLoaded(true);
    }
  };

  const loadInitialEnvironment = useEffectEvent(async (targetEnvId: EnvironmentId) => {
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    detailRequestRef.current += 1;
    const [nextCustomers, nextOpen] = await Promise.all([
      fetchAllCustomers(targetEnvId),
      fetchAllPayments(targetEnvId, "open"),
    ]);
    if (loadRequestRef.current !== requestId) return;
    setCustomers(nextCustomers ?? []);
    setOpenPayments(nextOpen ?? []);
    setPaidPayments([]);
    setPaidLoaded(false);
    setSelectedCustomerId(null);
    setDetailPayments([]);
    setDetailActivity([]);
    setDetailActivityNext(null);
    setLoading(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-loads CRM customers and open payments on mount and whenever the target environment changes.
  useEffect(() => {
    void loadInitialEnvironment(environmentId);
  }, [environmentId]);

  const ensurePaidLoaded = async () => {
    if (paidLoaded) return;
    const list = await fetchAllPayments(environmentId, "paid");
    if (list !== null) {
      setPaidPayments(list);
      setPaidLoaded(true);
    }
  };

  if (AsyncResult.isFailure(snapshotResult)) {
    return <WorkspaceQueryFailure cause={snapshotResult.cause} />;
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
  const today = todayIso();
  const overdueCount = openPayments.filter((item) => payState(item, today) === "late").length;
  const duplicateGroups = findDuplicateGroups(customers);
  const dedupeManualCustomers =
    dedupeModal?.kind === "manual"
      ? customers.filter((customer) => dedupeModal.customerIds.includes(customer.id))
      : null;

  const selectedCustomer =
    selectedCustomerId === null
      ? null
      : (customers.find((customer) => customer.id === selectedCustomerId) ?? null);

  const selectCustomer = (customer: OpenBotCrmCustomer) => {
    setTab("customers");
    setSelectedCustomerId(customer.id);
    setDetailPayments([]);
    setDetailActivity([]);
    setDetailActivityNext(null);
    void loadCustomerDetails(customer.id, "open");
  };

  const selectCustomerById = (customerId: string) => {
    const found = customers.find((item) => item.id === customerId);
    if (found) {
      selectCustomer(found);
    } else {
      setTab("customers");
      setSelectedCustomerId(customerId);
      void loadCustomerDetails(customerId, "open");
    }
  };

  const closeCustomerDetail = () => {
    detailRequestRef.current += 1;
    setSelectedCustomerId(null);
  };

  const applySuccessToast = (change: CrmChange) => {
    switch (change.kind) {
      case "customer-create":
        toastManager.add({ type: "success", title: gt`Customer added` });
        break;
      case "customer-update":
        toastManager.add({ type: "success", title: gt`Customer updated` });
        break;
      case "customer-delete":
        toastManager.add({ type: "success", title: gt`Customer deleted` });
        break;
      case "plan-create":
        toastManager.add({ type: "success", title: gt`Plan added` });
        break;
      case "plan-update":
        toastManager.add({ type: "success", title: gt`Plan updated` });
        break;
      case "plan-end":
        toastManager.add({ type: "success", title: gt`Plan ended` });
        break;
      case "plan-delete":
        toastManager.add({ type: "success", title: gt`Plan deleted` });
        break;
      case "payment-create":
        toastManager.add({ type: "success", title: gt`Payment saved` });
        break;
      case "payment-update":
        toastManager.add({ type: "success", title: gt`Payment updated` });
        break;
      case "payment-split":
        toastManager.add({ type: "success", title: gt`Payment split into installments` });
        break;
      case "payment-delete":
        toastManager.add({ type: "success", title: gt`Payment deleted` });
        break;
      case "status-create":
        toastManager.add({ type: "success", title: gt`Status created` });
        break;
      case "status-rename":
        toastManager.add({ type: "success", title: gt`Status renamed` });
        break;
      case "status-delete":
        toastManager.add({ type: "success", title: gt`Status deleted` });
        break;
      case "tag-create":
        toastManager.add({ type: "success", title: gt`Tag created` });
        break;
      case "tag-delete":
        toastManager.add({ type: "success", title: gt`Tag deleted` });
        break;
      default:
        break;
    }
  };

  const handleApply = async (change: CrmChange): Promise<CrmApplyOutcome> => {
    setBusy(true);
    const res = await runAction({ environmentId, input: { _tag: "apply", change } });
    setBusy(false);

    if (res._tag !== "Success" || res.value._tag !== "applied") {
      toastManager.add({ type: "error", title: gt`Could not apply CRM change.` });
      return { ok: false };
    }
    if (!res.value.ok) {
      if (res.value.conflict === "revision") {
        toastManager.add({
          type: "error",
          title: gt`Customer was modified elsewhere. Refreshed latest record.`,
        });
        await refreshData();
        return { ok: false, conflict: "revision" };
      }
      toastManager.add({ type: "error", title: gt`Could not apply CRM change.` });
      return { ok: false };
    }

    applySuccessToast(change);

    const needsListRefresh = change.kind !== "private-fields" && change.kind !== "agent-access";
    if (needsListRefresh) {
      await refreshData({ includePaid: paidLoaded });
      if (selectedCustomerId) {
        if (change.kind === "customer-delete" && change.customerId === selectedCustomerId) {
          closeCustomerDetail();
        } else {
          await loadCustomerDetails(selectedCustomerId, detailPaymentState);
        }
      }
    }

    return { ok: true, id: res.value.id ?? null };
  };

  const handleToggleEnabled = (enabled: boolean) => {
    void runAction({ environmentId, input: { _tag: "setSettings", enabled } });
  };

  const handleDeleteCustomer = (customer: OpenBotCrmCustomer) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Delete customer "${{ name: customer.name }}"?`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void handleApply({ kind: "customer-delete", customerId: customer.id });
    });
  };

  const handleDecideProposal = (proposal: OpenBotCrmProposal, approve: boolean) => {
    const formatted = formatProposalDetails(
      messages,
      {
        overview,
        customers,
        payments: [...openPayments, ...paidPayments],
        bots,
      },
      proposal,
    );
    const promptText = approve
      ? gt`Approve proposal: ${{ headline: formatted.headline }}?`
      : gt`Reject proposal: ${{ headline: formatted.headline }}?`;
    void Promise.resolve(
      requestConfirmDialog(promptText, approve ? {} : { variant: "destructive" }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void handleApply({
        kind: "proposal-decide",
        proposalId: proposal.id,
        approve,
      }).then((outcome) => {
        if (outcome.ok) {
          toastManager.add({
            type: "success",
            title: approve ? gt`Proposal approved` : gt`Proposal rejected`,
          });
        }
      });
    });
  };

  const handleConnectStripe = async (key: string): Promise<boolean> => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "sourceConnect", kind: "stripe", key },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
      toastManager.add({ type: "success", title: gt`Stripe connected` });
      await refreshData();
      return true;
    }
    toastManager.add({ type: "error", title: gt`Could not connect Stripe.` });
    return false;
  };

  const handleSyncSource = (sourceId: string) => {
    setBusy(true);
    void runAction({ environmentId, input: { _tag: "sourceSync", sourceId } }).then(async (res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
        toastManager.add({ type: "success", title: gt`Stripe sync complete` });
        await refreshData();
      } else {
        toastManager.add({ type: "error", title: gt`Stripe sync failed.` });
      }
    });
  };

  const handleDisconnectSource = (source: OpenBotCrmSource) => {
    void Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect "${{ name: source.accountLabel || gt`Stripe` }}"? Synced records remain read-only or removed according to source rules.`,
        { variant: "destructive" },
      ),
    ).then((confirmed) => {
      if (!confirmed) return;
      setBusy(true);
      void runAction({
        environmentId,
        input: { _tag: "sourceDisconnect", sourceId: source.id },
      }).then(async (res) => {
        setBusy(false);
        if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
          toastManager.add({ type: "success", title: gt`Stripe disconnected` });
          await refreshData();
        } else {
          toastManager.add({ type: "error", title: gt`Could not disconnect Stripe.` });
        }
      });
    });
  };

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
            onClick={() => setTab("customers")}
          >
            <UsersIcon className="size-3" aria-hidden />
            <T>Customers</T>
            {customers.length > 0 ? (
              <Badge variant="outline" size="sm">
                {customers.length}
              </Badge>
            ) : null}
          </Button>
          <Button
            size="xs"
            variant={tab === "payments" ? "secondary" : "ghost"}
            onClick={() => setTab("payments")}
          >
            <DollarSignIcon className="size-3" aria-hidden />
            <T>Payments</T>
            {overdueCount > 0 ? (
              <Badge variant="error" size="sm">
                {overdueCount}
              </Badge>
            ) : null}
          </Button>
          <Button
            size="xs"
            variant={tab === "review" ? "secondary" : "ghost"}
            onClick={() => setTab("review")}
          >
            <ClipboardCheckIcon className="size-3" aria-hidden />
            <T>Review</T>
            {overview.proposals.length > 0 ? (
              <Badge variant="secondary" size="sm">
                {overview.proposals.length}
              </Badge>
            ) : null}
          </Button>
          <Button
            size="xs"
            variant={tab === "sources" ? "secondary" : "ghost"}
            onClick={() => setTab("sources")}
          >
            <PlugIcon className="size-3" aria-hidden />
            <T>Sources</T>
            {overview.sources.length > 0 ? (
              <Badge
                variant={overview.sources.some((s) => s.state === "error") ? "error" : "outline"}
                size="sm"
              >
                {overview.sources.length}
              </Badge>
            ) : null}
          </Button>
          <Button
            size="xs"
            variant={tab === "settings" ? "secondary" : "ghost"}
            onClick={() => setTab("settings")}
          >
            <Settings2Icon className="size-3" aria-hidden />
            <T>Settings &amp; Access</T>
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || loading}
            onClick={() => void refreshData({ includePaid: paidLoaded })}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Refresh</T>
          </Button>
          <Button
            size="xs"
            disabled={!canManage}
            onClick={() => setDialog({ kind: "customer-create" })}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>Add customer</T>
          </Button>
        </div>
      </div>

      {tab === "customers" ? (
        <div
          className={
            selectedCustomer
              ? "grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(340px,430px)]"
              : "space-y-3"
          }
        >
          <CrmCustomersTable
            overview={overview}
            customers={customers}
            bots={bots}
            loading={loading}
            canManage={canManage}
            selectedCustomerId={selectedCustomerId}
            duplicateGroupCount={duplicateGroups.length}
            onSelectCustomer={selectCustomer}
            onEditCustomer={(customer) =>
              setDialog({ kind: "customer-edit", customerId: customer.id })
            }
            onDeleteCustomer={handleDeleteCustomer}
            onApplyChange={handleApply}
            onOpenDuplicates={() => {
              void ensurePaidLoaded();
              setDedupeModal({ kind: "auto" });
            }}
            onMergeSelected={(customerIds) => {
              void ensurePaidLoaded();
              setDedupeModal({ kind: "manual", customerIds });
            }}
          />
          {selectedCustomer ? (
            <CrmCustomerDrawer
              key={`${selectedCustomer.id}-${selectedCustomer.revision}`}
              customer={selectedCustomer}
              overview={overview}
              customers={customers}
              allPayments={[...openPayments, ...paidPayments]}
              bots={bots}
              canManage={canManage}
              detailPayments={detailPayments}
              detailPaymentState={detailPaymentState}
              detailActivity={detailActivity}
              detailActivityNext={detailActivityNext}
              detailLoading={detailLoading}
              onChangeDetailPaymentState={(state) =>
                void loadCustomerDetails(selectedCustomer.id, state)
              }
              onLoadMoreActivity={() => void loadMoreActivity()}
              onApply={handleApply}
              onOpenDialog={setDialog}
              onDeleteCustomer={handleDeleteCustomer}
              onDecideProposal={handleDecideProposal}
              onClose={closeCustomerDetail}
            />
          ) : null}
        </div>
      ) : null}

      {tab === "payments" ? (
        <CrmPaymentsView
          openPayments={openPayments}
          paidPayments={paidPayments}
          paidLoaded={paidLoaded}
          loading={loading}
          customers={customers}
          bots={bots}
          canManage={canManage}
          onEnsurePaidLoaded={() => void ensurePaidLoaded()}
          onSelectCustomerId={selectCustomerById}
          onOpenDialog={setDialog}
          onApply={handleApply}
        />
      ) : null}

      {tab === "review" ? (
        <CrmProposalsView
          overview={overview}
          customers={customers}
          payments={[...openPayments, ...paidPayments]}
          bots={bots}
          canManage={canManage}
          onSelectCustomerId={selectCustomerById}
          onDecideProposal={handleDecideProposal}
        />
      ) : null}

      {tab === "sources" ? (
        <CrmSourcesPanel
          sources={overview.sources}
          canManage={canManage}
          busy={busy}
          onConnectStripe={handleConnectStripe}
          onSyncSource={handleSyncSource}
          onDisconnectSource={handleDisconnectSource}
        />
      ) : null}

      {tab === "settings" ? (
        <CrmSettingsPanel
          overview={overview}
          customers={customers}
          bots={bots}
          canManage={canManage}
          onApply={handleApply}
        />
      ) : null}

      <CrmDialogs
        dialog={dialog}
        overview={overview}
        customers={customers}
        bots={bots}
        onClose={() => setDialog(null)}
        onApply={handleApply}
        onCustomerCreated={(customerId) => selectCustomerById(customerId)}
      />

      <CrmDedupeDialog
        open={dedupeModal !== null}
        onOpenChange={(open) => {
          if (!open) setDedupeModal(null);
        }}
        groups={duplicateGroups}
        initialCustomers={dedupeManualCustomers}
        overview={overview}
        allPayments={[...openPayments, ...paidPayments]}
        bots={bots}
        canManage={canManage}
        onApply={handleApply}
        onMerged={(primaryId) => selectCustomerById(primaryId)}
      />
    </div>
  );
}
