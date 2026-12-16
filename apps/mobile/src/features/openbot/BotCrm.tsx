import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotCrmCustomer, OpenBotCrmProposal } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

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
  const [customers, setCustomers] = useState<ReadonlyArray<OpenBotCrmCustomer>>([]);
  const [loaded, setLoaded] = useState(false);
  const [newName, setNewName] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Could not load CRM."))}</Text>;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;

  const loadCustomers = async () => {
    const result = await runAction({ environmentId, input: { _tag: "customers" } });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
    if (result.value._tag === "customers") {
      setCustomers(result.value.customers);
      setLoaded(true);
    }
  };

  const addCustomer = async () => {
    if (!newName.trim()) return;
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
    setNewName("");
    await loadCustomers();
  };

  const review = async (proposal: OpenBotCrmProposal, approve: boolean) => {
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result);
  };

  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="flex-1 text-sm text-foreground">{m(msg("Enable CRM for bots"))}</Text>
        <Switch
          value={snapshot.enabled}
          disabled={!canManage}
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
                  disabled={!canManage}
                  label={m(msg("Reject"))}
                  onPress={() => void review(proposal, false)}
                />
                <Button
                  size="compact"
                  disabled={!canManage}
                  label={m(msg("Approve"))}
                  onPress={() => void review(proposal, true)}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <View className="gap-2">
        <Button
          size="compact"
          tone="secondary"
          label={loaded ? m(msg("Refresh customers")) : m(msg("Load customers"))}
          onPress={() => void loadCustomers()}
        />
        {canManage ? (
          <View className="flex-row items-center gap-2">
            <TextInput
              className="flex-1 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={newName}
              onChangeText={setNewName}
              placeholder={m(msg("New customer name"))}
            />
            <Button size="compact" label={m(msg("Add"))} onPress={() => void addCustomer()} />
          </View>
        ) : null}
        {customers.map((customer) => (
          <View key={customer.id} className="border-t border-border pt-2">
            <Text className="text-sm text-foreground">{customer.name}</Text>
            <Text className="text-xs text-foreground-muted">
              {customer.statusId} · {(customer.paidMinor / 100).toFixed(2)} {customer.currency}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
