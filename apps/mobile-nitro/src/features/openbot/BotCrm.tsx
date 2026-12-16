import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotCrmCustomer, OpenBotCrmProposal } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const [customers, setCustomers] = useState<ReadonlyArray<OpenBotCrmCustomer>>([]);
  const [loaded, setLoaded] = useState(false);
  const [newName, setNewName] = useState("");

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

  const loadCustomers = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotCrmAction, {
      environmentId,
      input: { _tag: "customers" },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result, m);
    if (result.value._tag === "customers") {
      setCustomers(result.value.customers);
      setLoaded(true);
    }
  };

  const addCustomer = async () => {
    if (!newName.trim()) return;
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("CRM")), result, m);
    setNewName("");
    await loadCustomers();
  };

  const review = async (proposal: OpenBotCrmProposal, approve: boolean) => {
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
    reportOpenBotFailure(m(msg("CRM")), result, m);
  };

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text color={theme.foreground} fontSize={15} layout={{ flex: 1 }}>
          {m(msg("Enable CRM for bots"))}
        </Text>
        <Button
          compact
          tone={snapshot.enabled ? "primary" : "secondary"}
          disabled={!canManage}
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
                  disabled={!canManage}
                  label={m(msg("Reject"))}
                  onPress={() => void review(proposal, false)}
                />
                <Button
                  compact
                  disabled={!canManage}
                  label={m(msg("Approve"))}
                  onPress={() => void review(proposal, true)}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <Button
        compact
        tone="secondary"
        label={loaded ? m(msg("Refresh customers")) : m(msg("Load customers"))}
        onPress={() => void loadCustomers()}
      />
      {canManage ? (
        <View layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <TextInput
            defaultValue={newName}
            onTextChanged={(event) => setNewName(event.text)}
            placeholder={m(msg("New customer name"))}
            layout={{ flex: 1, minHeight: 34 }}
          />
          <Button compact label={m(msg("Add"))} onPress={() => void addCustomer()} />
        </View>
      ) : null}
      {customers.map((customer) => (
        <View key={customer.id} layout={{ gap: 2 }}>
          <Text color={theme.foreground} fontSize={15}>
            {customer.name}
          </Text>
          <Text color={theme.secondary} fontSize={13}>
            {`${customer.statusId} · ${(customer.paidMinor / 100).toFixed(2)} ${customer.currency}`}
          </Text>
        </View>
      ))}
    </View>
  );
}
