import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotCrmCustomer,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

type CrmTab = "customers" | "payments" | "sources";

export function BotCrm({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("CRM"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <CrmContent environmentId={environmentId} /> : null}
      </View>
    </SettingsSection>
  );
}

function CrmContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotCrm({ environmentId, input: {} }));
  const canManage = useAtomValue(serverEnvironment.openbotCrmAction.permissionAtom(environmentId));
  const runAction = useAtomCommand(serverEnvironment.openbotCrmAction, { reportFailure: false });

  const [tab, setTab] = useState<CrmTab>("customers");
  const [busy, setBusy] = useState(false);
  const [customers, setCustomers] = useState<ReadonlyArray<OpenBotCrmCustomer>>([]);
  const [loadedCustomers, setLoadedCustomers] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [newName, setNewName] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editContactName, setEditContactName] = useState("");
  const [editContactEmail, setEditContactEmail] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editStatusId, setEditStatusId] = useState("");
  const [editTagIds, setEditTagIds] = useState<readonly string[]>([]);

  const [paymentState, setPaymentState] = useState<"open" | "paid">("open");
  const [payments, setPayments] = useState<ReadonlyArray<OpenBotCrmPayment>>([]);
  const [loadedPayments, setLoadedPayments] = useState(false);
  const [stripeKey, setStripeKey] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Could not load CRM."))}</Text>;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;
  const statuses = snapshot.overview.statuses;
  const tags = snapshot.overview.tags;
  const sources = snapshot.overview.sources;
  const statusLabel = (id: string) => statuses.find((s) => s.id === id)?.label ?? id;

  const loadCustomers = async () => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "customers" } });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
    if (result.value._tag === "customers") {
      setCustomers(result.value.customers);
      setLoadedCustomers(true);
    }
  };

  const loadPayments = async (state: "open" | "paid" = paymentState) => {
    setBusy(true);
    setPaymentState(state);
    const result = await runAction({ environmentId, input: { _tag: "payments", state } });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
    if (result.value._tag === "payments") {
      setPayments(result.value.payments);
      setLoadedPayments(true);
    }
  };

  const openCustomerEditor = (customer: OpenBotCrmCustomer) => {
    setSelectedCustomerId(customer.id);
    setEditName(customer.name);
    setEditContactName(customer.contactName);
    setEditContactEmail(customer.contactEmail);
    setEditPhone(customer.phone);
    setEditNotes(customer.notes);
    setEditStatusId(customer.statusId);
    setEditTagIds(customer.tagIds);
  };

  const addCustomer = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "customer-create",
          customer: { name: newName.trim(), currency: "USD" },
        },
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
    setNewName("");
    await loadCustomers();
  };

  const saveCustomer = async (customer: OpenBotCrmCustomer) => {
    if (!editName.trim()) return;
    setBusy(true);
    const updateRes = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "customer-update",
          customerId: customer.id,
          expectedRevision: customer.revision,
          patch: {
            name: editName.trim(),
            contactName: editContactName.trim(),
            contactEmail: editContactEmail.trim(),
            phone: editPhone.trim(),
            notes: editNotes.trim(),
            statusId: editStatusId || customer.statusId,
          },
        },
      },
    });
    if (updateRes._tag !== "Success") {
      setBusy(false);
      return reportOpenBotFailure(m(msg("CRM")), updateRes);
    }
    const tagsRes = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "customer-tags",
          customerId: customer.id,
          tagIds: [...editTagIds],
        },
      },
    });
    setBusy(false);
    if (tagsRes._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), tagsRes);
    setSelectedCustomerId(null);
    await loadCustomers();
  };

  const deleteCustomer = (customer: OpenBotCrmCustomer) => {
    Dialog.confirm({
      title: m(msg("Delete customer?")),
      message: customer.name,
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void runAction({
          environmentId,
          input: {
            _tag: "apply",
            change: { kind: "customer-delete", customerId: customer.id },
          },
        }).then((res) => {
          setBusy(false);
          if (res._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), res);
          setSelectedCustomerId(null);
          void loadCustomers();
        });
      },
    });
  };

  const togglePaymentPaid = async (payment: OpenBotCrmPayment) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "payment-paid",
          paymentIds: [payment.id],
          paidAt: payment.paidAt ? null : new Date().toISOString(),
        },
      },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), res);
    await loadPayments(paymentState);
  };

  const review = async (proposal: OpenBotCrmProposal, approve: boolean) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "proposal-decide",
          proposalId: proposal.id,
          approve,
        },
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
  };

  const connectStripe = async () => {
    if (!stripeKey.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "sourceConnect", kind: "stripe", key: stripeKey.trim() },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
    setStripeKey("");
  };

  const needle = searchQuery.trim().toLowerCase();
  const filteredCustomers = customers.filter((customer) => {
    if (statusFilter !== "all" && customer.statusId !== statusFilter) return false;
    if (!needle) return true;
    return `${customer.name} ${customer.contactName} ${customer.contactEmail} ${customer.phone} ${customer.notes}`
      .toLowerCase()
      .includes(needle);
  });
  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId) ?? null;

  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="flex-1 text-sm text-foreground">{m(msg("Enable CRM for bots"))}</Text>
        <Switch
          value={snapshot.enabled}
          disabled={!canManage || busy}
          onValueChange={(enabled) =>
            void runAction({ environmentId, input: { _tag: "setSettings", enabled } })
          }
        />
      </View>

      {snapshot.overview.proposals.length > 0 ? (
        <View className="gap-2">
          <Text className="text-xs font-t3-semibold text-foreground-muted">
            {m(msg("Pending proposals"))} ({snapshot.overview.proposals.length})
          </Text>
          {snapshot.overview.proposals.map((proposal) => (
            <View key={proposal.id} className="gap-2 rounded-lg border border-border p-2.5">
              <Text className="text-xs text-foreground">{proposal.reason}</Text>
              <View className="flex-row gap-2">
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={!canManage || busy}
                  label={m(msg("Reject"))}
                  onPress={() => void review(proposal, false)}
                />
                <Button
                  size="compact"
                  disabled={!canManage || busy}
                  label={m(msg("Approve"))}
                  onPress={() => void review(proposal, true)}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <View className="flex-row flex-wrap gap-1.5">
        {(
          [
            { id: "customers", label: m(msg("Customers")) },
            { id: "payments", label: m(msg("Payments")) },
            { id: "sources", label: m(msg("Sources")) },
          ] as const
        ).map((item) => (
          <Button
            key={item.id}
            size="compact"
            tone={tab === item.id ? "primary" : "secondary"}
            label={item.label}
            onPress={() => {
              setTab(item.id);
              if (item.id === "payments" && !loadedPayments) void loadPayments("open");
              if (item.id === "customers" && !loadedCustomers) void loadCustomers();
            }}
          />
        ))}
      </View>

      {tab === "customers" ? (
        <View className="gap-2">
          <Button
            size="compact"
            tone="secondary"
            disabled={busy}
            label={loadedCustomers ? m(msg("Refresh customers")) : m(msg("Load customers"))}
            onPress={() => void loadCustomers()}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={m(msg("Search customers, email, or notes…"))}
          />
          {statuses.length > 0 ? (
            <View className="flex-row flex-wrap gap-1.5">
              <Button
                size="compact"
                tone={statusFilter === "all" ? "primary" : "secondary"}
                label={m(msg("All"))}
                onPress={() => setStatusFilter("all")}
              />
              {statuses.map((status) => (
                <Button
                  key={status.id}
                  size="compact"
                  tone={statusFilter === status.id ? "primary" : "secondary"}
                  label={status.label ?? status.id}
                  onPress={() => setStatusFilter(status.id)}
                />
              ))}
            </View>
          ) : null}
          {canManage ? (
            <View className="flex-row items-center gap-2">
              <TextInput
                className="flex-1 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={newName}
                onChangeText={setNewName}
                placeholder={m(msg("New customer name"))}
              />
              <Button
                size="compact"
                disabled={busy || !newName.trim()}
                label={m(msg("Add"))}
                onPress={() => void addCustomer()}
              />
            </View>
          ) : null}

          {selectedCustomer ? (
            <View className="gap-2 rounded-lg border border-border p-3">
              <Text className="text-xs font-t3-semibold text-foreground">
                {m(msg("Edit customer"))}
              </Text>
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editName}
                onChangeText={setEditName}
                placeholder={m(msg("Customer name"))}
              />
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editContactName}
                onChangeText={setEditContactName}
                placeholder={m(msg("Contact name"))}
              />
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editContactEmail}
                onChangeText={setEditContactEmail}
                autoCapitalize="none"
                keyboardType="email-address"
                placeholder={m(msg("Contact email"))}
              />
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editPhone}
                onChangeText={setEditPhone}
                placeholder={m(msg("Phone"))}
              />
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editNotes}
                onChangeText={setEditNotes}
                multiline
                placeholder={m(msg("Notes"))}
              />
              {statuses.length > 0 ? (
                <View className="gap-1">
                  <Text className="text-xs text-foreground-muted">{m(msg("Status"))}</Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    {statuses.map((status) => (
                      <Button
                        key={status.id}
                        size="compact"
                        tone={editStatusId === status.id ? "primary" : "secondary"}
                        label={status.label ?? status.id}
                        onPress={() => setEditStatusId(status.id)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
              {tags.length > 0 ? (
                <View className="gap-1">
                  <Text className="text-xs text-foreground-muted">{m(msg("Tags"))}</Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    {tags.map((tag) => {
                      const active = editTagIds.includes(tag.id);
                      return (
                        <Button
                          key={tag.id}
                          size="compact"
                          tone={active ? "primary" : "secondary"}
                          label={tag.label}
                          onPress={() =>
                            setEditTagIds((prev) =>
                              prev.includes(tag.id)
                                ? prev.filter((id) => id !== tag.id)
                                : [...prev, tag.id],
                            )
                          }
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  disabled={!canManage || busy || !editName.trim()}
                  label={m(msg("Save"))}
                  onPress={() => void saveCustomer(selectedCustomer)}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Cancel"))}
                  onPress={() => setSelectedCustomerId(null)}
                />
                <Button
                  size="compact"
                  tone="danger"
                  disabled={!canManage || busy}
                  label={m(msg("Delete"))}
                  onPress={() => deleteCustomer(selectedCustomer)}
                />
              </View>
            </View>
          ) : null}

          {filteredCustomers.map((customer) => (
            <Pressable
              key={customer.id}
              onPress={() => openCustomerEditor(customer)}
              className="gap-0.5 border-t border-border pt-2"
            >
              <Text className="text-sm font-medium text-foreground">{customer.name}</Text>
              <Text className="text-xs text-foreground-muted">
                {`${statusLabel(customer.statusId)} · ${(customer.paidMinor / 100).toFixed(2)} ${customer.currency}`}
              </Text>
              {customer.contactEmail ? (
                <Text className="text-xs text-foreground-muted">{customer.contactEmail}</Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : tab === "payments" ? (
        <View className="gap-2">
          <View className="flex-row gap-1.5">
            <Button
              size="compact"
              tone={paymentState === "open" ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Open payments"))}
              onPress={() => void loadPayments("open")}
            />
            <Button
              size="compact"
              tone={paymentState === "paid" ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Paid payments"))}
              onPress={() => void loadPayments("paid")}
            />
          </View>
          {payments.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {loadedPayments
                ? m(msg("No payments found."))
                : m(msg("Tap a filter to load payments."))}
            </Text>
          ) : (
            payments.map((payment) => (
              <View
                key={payment.id}
                className="flex-row items-center justify-between gap-2 border-t border-border pt-2"
              >
                <View className="min-w-0 flex-1">
                  <Text className="text-sm text-foreground" numberOfLines={1}>
                    {payment.label}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {`${(payment.amountMinor / 100).toFixed(2)} ${payment.currency} · ${payment.dueOn}`}
                  </Text>
                </View>
                {canManage ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    label={payment.paidAt ? m(msg("Mark unpaid")) : m(msg("Mark paid"))}
                    onPress={() => void togglePaymentPaid(payment)}
                  />
                ) : null}
              </View>
            ))
          )}
        </View>
      ) : (
        <View className="gap-2.5">
          {sources.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("No CRM data sources connected."))}
            </Text>
          ) : (
            sources.map((source) => (
              <View key={source.id} className="gap-2 rounded-lg border border-border p-2.5">
                <Text className="text-sm font-medium text-foreground">
                  {`${source.accountLabel || source.kind} (${source.keyHint})`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {source.syncedAt
                    ? `${source.state} · ${new Date(source.syncedAt).toLocaleString()}`
                    : source.state}
                </Text>
                <View className="flex-row gap-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={!canManage || busy}
                    label={m(msg("Sync now"))}
                    onPress={() => {
                      setBusy(true);
                      void runAction({
                        environmentId,
                        input: { _tag: "sourceSync", sourceId: source.id },
                      }).then((res) => {
                        setBusy(false);
                        if (res._tag !== "Success") reportOpenBotFailure(m(msg("CRM")), res);
                      });
                    }}
                  />
                  <Button
                    size="compact"
                    tone="danger"
                    disabled={!canManage || busy}
                    label={m(msg("Disconnect"))}
                    onPress={() => {
                      setBusy(true);
                      void runAction({
                        environmentId,
                        input: { _tag: "sourceDisconnect", sourceId: source.id },
                      }).then((res) => {
                        setBusy(false);
                        if (res._tag !== "Success") reportOpenBotFailure(m(msg("CRM")), res);
                      });
                    }}
                  />
                </View>
              </View>
            ))
          )}
          {canManage ? (
            <View className="gap-2 rounded-lg border border-border p-2.5">
              <Text className="text-xs font-t3-semibold text-foreground">
                {m(msg("Connect Stripe"))}
              </Text>
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={stripeKey}
                onChangeText={setStripeKey}
                secureTextEntry
                autoCapitalize="none"
                placeholder={m(msg("Stripe restricted API key (rk_…)"))}
              />
              <Button
                size="compact"
                disabled={busy || !stripeKey.trim()}
                label={m(msg("Connect Stripe"))}
                onPress={() => void connectStripe()}
              />
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}
