import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotCrmCustomer,
  OpenBotCrmPayment,
  OpenBotCrmProposal,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type CrmTab = "customers" | "payments" | "sources";

export function BotCrm({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("CRM"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <CrmContent environmentId={environmentId} /> : null}
      </View>
    </GroupedSection>
  );
}

function CrmContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotCrm({ environmentId, input: {} }));
  const canManage = useAtomValue(serverEnvironment.openbotCrmAction.permissionAtom(environmentId));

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
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Could not load CRM."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;
  const statuses = snapshot.overview.statuses;
  const tags = snapshot.overview.tags;
  const sources = snapshot.overview.sources;
  const statusLabel = (id: string) => statuses.find((s) => s.id === id)?.label ?? id;

  const loadCustomers = async () => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
      environmentId,
      input: { _tag: "customers" },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result, m);
    if (result.value._tag === "customers") {
      setCustomers(result.value.customers);
      setLoadedCustomers(true);
    }
  };

  const loadPayments = async (state: "open" | "paid" = paymentState) => {
    setBusy(true);
    setPaymentState(state);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
      environmentId,
      input: { _tag: "payments", state },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result, m);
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
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result, m);
    setNewName("");
    await loadCustomers();
  };

  const saveCustomer = async (customer: OpenBotCrmCustomer) => {
    if (!editName.trim()) return;
    setBusy(true);
    const updateRes = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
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
      return reportOpenBotFailure(m(msg("CRM")), updateRes, m);
    }
    const tagsRes = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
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
    if (tagsRes._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), tagsRes, m);
    setSelectedCustomerId(null);
    await loadCustomers();
  };

  const deleteCustomer = async (customer: OpenBotCrmCustomer) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete customer?")),
      message: customer.name,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
      environmentId,
      input: {
        _tag: "apply",
        change: { kind: "customer-delete", customerId: customer.id },
      },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), res, m);
    setSelectedCustomerId(null);
    await loadCustomers();
  };

  const togglePaymentPaid = async (payment: OpenBotCrmPayment) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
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
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), res, m);
    await loadPayments(paymentState);
  };

  const review = async (proposal: OpenBotCrmProposal, approve: boolean) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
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
    reportOpenBotFailure(m(msg("CRM")), result, m);
  };

  const connectStripe = async () => {
    if (!stripeKey.trim()) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
      environmentId,
      input: { _tag: "sourceConnect", kind: "stripe", key: stripeKey.trim() },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result, m);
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
    <View layout={{ gap: 10 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text color={theme.foreground} fontSize={15} layout={{ flex: 1 }}>
          {m(msg("Enable CRM for bots"))}
        </Text>
        <Button
          compact
          tone={snapshot.enabled ? "primary" : "secondary"}
          disabled={!canManage || busy}
          label={snapshot.enabled ? m(msg("On")) : m(msg("Off"))}
          onPress={() =>
            void runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
              environmentId,
              input: { _tag: "setSettings", enabled: !snapshot.enabled },
            })
          }
        />
      </View>

      {snapshot.overview.proposals.length > 0 ? (
        <View layout={{ gap: 8 }}>
          <Text color={theme.secondary} fontSize={13}>
            {`${m(msg("Pending proposals"))} (${snapshot.overview.proposals.length})`}
          </Text>
          {snapshot.overview.proposals.map((proposal) => (
            <View key={proposal.id} layout={{ gap: 6 }}>
              <Text color={theme.foreground} fontSize={13}>
                {proposal.reason}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="secondary"
                  disabled={!canManage || busy}
                  label={m(msg("Reject"))}
                  onPress={() => void review(proposal, false)}
                />
                <Button
                  compact
                  disabled={!canManage || busy}
                  label={m(msg("Approve"))}
                  onPress={() => void review(proposal, true)}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {(
          [
            { id: "customers", label: m(msg("Customers")) },
            { id: "payments", label: m(msg("Payments")) },
            { id: "sources", label: m(msg("Sources")) },
          ] as const
        ).map((item) => (
          <Button
            key={item.id}
            compact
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
        <View layout={{ gap: 8 }}>
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={loadedCustomers ? m(msg("Refresh customers")) : m(msg("Load customers"))}
            onPress={() => void loadCustomers()}
          />
          <TextInput
            defaultValue={searchQuery}
            onTextChanged={(event) => setSearchQuery(event.text)}
            placeholder={m(msg("Search customers, email, or notes…"))}
            layout={{ minHeight: 34 }}
          />
          {statuses.length > 0 ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                compact
                tone={statusFilter === "all" ? "primary" : "secondary"}
                label={m(msg("All"))}
                onPress={() => setStatusFilter("all")}
              />
              {statuses.map((status) => (
                <Button
                  key={status.id}
                  compact
                  tone={statusFilter === status.id ? "primary" : "secondary"}
                  label={status.label ?? status.id}
                  onPress={() => setStatusFilter(status.id)}
                />
              ))}
            </View>
          ) : null}
          {canManage ? (
            <View layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <TextInput
                defaultValue={newName}
                onTextChanged={(event) => setNewName(event.text)}
                placeholder={m(msg("New customer name"))}
                layout={{ flex: 1, minHeight: 34 }}
              />
              <Button
                compact
                disabled={busy || !newName.trim()}
                label={m(msg("Add"))}
                onPress={() => void addCustomer()}
              />
            </View>
          ) : null}

          {selectedCustomer ? (
            <View layout={{ gap: 8 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {m(msg("Edit customer"))}
              </Text>
              <TextInput
                defaultValue={editName}
                onTextChanged={(event) => setEditName(event.text)}
                placeholder={m(msg("Customer name"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={editContactName}
                onTextChanged={(event) => setEditContactName(event.text)}
                placeholder={m(msg("Contact name"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={editContactEmail}
                onTextChanged={(event) => setEditContactEmail(event.text)}
                placeholder={m(msg("Contact email"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={editPhone}
                onTextChanged={(event) => setEditPhone(event.text)}
                placeholder={m(msg("Phone"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={editNotes}
                onTextChanged={(event) => setEditNotes(event.text)}
                placeholder={m(msg("Notes"))}
                layout={{ minHeight: 44 }}
              />
              {statuses.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {statuses.map((status) => (
                    <Button
                      key={status.id}
                      compact
                      tone={editStatusId === status.id ? "primary" : "secondary"}
                      label={status.label ?? status.id}
                      onPress={() => setEditStatusId(status.id)}
                    />
                  ))}
                </View>
              ) : null}
              {tags.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {tags.map((tag) => {
                    const active = editTagIds.includes(tag.id);
                    return (
                      <Button
                        key={tag.id}
                        compact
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
              ) : null}
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  disabled={!canManage || busy || !editName.trim()}
                  label={m(msg("Save"))}
                  onPress={() => void saveCustomer(selectedCustomer)}
                />
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Cancel"))}
                  onPress={() => setSelectedCustomerId(null)}
                />
                <Button
                  compact
                  tone="danger"
                  disabled={!canManage || busy}
                  label={m(msg("Delete"))}
                  onPress={() => void deleteCustomer(selectedCustomer)}
                />
              </View>
            </View>
          ) : null}

          {filteredCustomers.map((customer) => (
            <Pressable
              key={customer.id}
              onPress={() => openCustomerEditor(customer)}
              layout={{ gap: 2, paddingVertical: 6 }}
            >
              <Text color={theme.foreground} fontSize={14}>
                {customer.name}
              </Text>
              <Text color={theme.secondary} fontSize={12}>
                {`${statusLabel(customer.statusId)} · ${(customer.paidMinor / 100).toFixed(2)} ${customer.currency}`}
              </Text>
              {customer.contactEmail ? (
                <Text color={theme.secondary} fontSize={12}>
                  {customer.contactEmail}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : tab === "payments" ? (
        <View layout={{ gap: 8 }}>
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone={paymentState === "open" ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Open payments"))}
              onPress={() => void loadPayments("open")}
            />
            <Button
              compact
              tone={paymentState === "paid" ? "primary" : "secondary"}
              disabled={busy}
              label={m(msg("Paid payments"))}
              onPress={() => void loadPayments("paid")}
            />
          </View>
          {payments.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {loadedPayments
                ? m(msg("No payments found."))
                : m(msg("Tap a filter to load payments."))}
            </Text>
          ) : (
            payments.map((payment) => (
              <View
                key={payment.id}
                layout={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}
              >
                <View layout={{ flex: 1 }}>
                  <Text color={theme.foreground} fontSize={13} numberOfLines={1}>
                    {payment.label}
                  </Text>
                  <Text color={theme.secondary} fontSize={12}>
                    {`${(payment.amountMinor / 100).toFixed(2)} ${payment.currency} · ${payment.dueOn}`}
                  </Text>
                </View>
                {canManage ? (
                  <Button
                    compact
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
        <View layout={{ gap: 8 }}>
          {sources.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No CRM data sources connected."))}
            </Text>
          ) : (
            sources.map((source) => (
              <View key={source.id} layout={{ gap: 6, paddingVertical: 4 }}>
                <Text color={theme.foreground} fontSize={13}>
                  {`${source.accountLabel || source.kind} (${source.keyHint})`}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {source.syncedAt
                    ? `${source.state} · ${new Date(source.syncedAt).toLocaleString()}`
                    : source.state}
                </Text>
                <View layout={{ flexDirection: "row", gap: 8 }}>
                  <Button
                    compact
                    tone="secondary"
                    disabled={!canManage || busy}
                    label={m(msg("Sync now"))}
                    onPress={() => {
                      setBusy(true);
                      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
                        environmentId,
                        input: { _tag: "sourceSync", sourceId: source.id },
                      }).then((res) => {
                        setBusy(false);
                        reportOpenBotFailure(m(msg("CRM")), res, m);
                      });
                    }}
                  />
                  <Button
                    compact
                    tone="danger"
                    disabled={!canManage || busy}
                    label={m(msg("Disconnect"))}
                    onPress={() => {
                      setBusy(true);
                      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
                        environmentId,
                        input: { _tag: "sourceDisconnect", sourceId: source.id },
                      }).then((res) => {
                        setBusy(false);
                        reportOpenBotFailure(m(msg("CRM")), res, m);
                      });
                    }}
                  />
                </View>
              </View>
            ))
          )}
          {canManage ? (
            <View layout={{ gap: 8 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {m(msg("Connect Stripe"))}
              </Text>
              <TextInput
                defaultValue={stripeKey}
                onTextChanged={(event) => setStripeKey(event.text)}
                placeholder={m(msg("Stripe restricted API key (rk_…)"))}
                layout={{ minHeight: 34 }}
              />
              <Button
                compact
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
