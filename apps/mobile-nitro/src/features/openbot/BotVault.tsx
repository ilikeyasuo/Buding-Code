import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotVaultItemSummary } from "@t3tools/contracts";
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
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const titleOf = (item: OpenBotVaultItemSummary): string => {
  switch (item.kind) {
    case "login":
      return item.website;
    case "card":
      return item.label || item.nameOnCard || `•••• ${item.last4}`;
    case "contact":
      return item.label || item.fullName || item.email;
    case "apiKey":
      return item.name;
  }
};

export function BotVault({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Vault"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <VaultContent environmentId={environmentId} /> : null}
      </View>
    </GroupedSection>
  );
}

function VaultContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const [adding, setAdding] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyValue, setKeyValue] = useState("");
  const [revealed, setRevealed] = useState<Record<string, string>>({});

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Could not load Vault."))}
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

  const saveApiKey = async () => {
    if (!keyName.trim() || !keyValue.trim()) return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: {
        _tag: "save",
        item: {
          kind: "apiKey",
          id: null,
          name: keyName.trim().toUpperCase(),
          key: keyValue.trim(),
          notes: "",
          agents: null,
        },
      },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
    setAdding(false);
    setKeyName("");
    setKeyValue("");
  };

  const reveal = async (item: OpenBotVaultItemSummary) => {
    const field =
      item.kind === "login"
        ? "password"
        : item.kind === "apiKey"
          ? "key"
          : item.kind === "card"
            ? "number"
            : null;
    if (!field) return;
    if (item.id in revealed) {
      const next = { ...revealed };
      delete next[item.id];
      setRevealed(next);
      return;
    }
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "reveal", id: item.id, field },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
    if (result.value._tag === "secret") {
      setRevealed({ ...revealed, [item.id]: result.value.value });
    }
  };

  const remove = async (item: OpenBotVaultItemSummary) => {
    if (
      !(await confirmAlert({
        title: titleOf(item),
        message: m(msg("Delete this item from the Vault?")),
        confirmTitle: m(msg("Delete")),
        destructive: true,
      }))
    ) {
      return;
    }
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "delete", id: item.id },
    });
    reportOpenBotFailure(m(msg("Vault")), result, m);
  };

  return (
    <View layout={{ gap: 10 }}>
      {canManage ? (
        <Button
          compact
          tone="secondary"
          label={adding ? m(msg("Cancel")) : m(msg("Add API key"))}
          onPress={() => setAdding(!adding)}
        />
      ) : null}
      {adding ? (
        <View layout={{ gap: 8 }}>
          <TextInput
            defaultValue={keyName}
            onTextChanged={(event) => setKeyName(event.text)}
            placeholder={m(msg("OPENAI_API_KEY"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={keyValue}
            onTextChanged={(event) => setKeyValue(event.text)}
            placeholder={m(msg("Secret key value"))}
            layout={{ minHeight: 34 }}
          />
          <Button compact label={m(msg("Save"))} onPress={() => void saveApiKey()} />
        </View>
      ) : null}
      {snapshot.items.length === 0 ? (
        <Text color={theme.secondary} fontSize={14}>
          {m(msg("No items saved in the Vault yet."))}
        </Text>
      ) : null}
      {snapshot.items.map((item) => (
        <View key={item.id} layout={{ gap: 6 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View layout={{ flex: 1, gap: 2 }}>
              <Text color={theme.foreground} fontSize={15}>
                {titleOf(item)}
              </Text>
              <Text color={theme.secondary} fontSize={12}>
                {item.kind}
              </Text>
            </View>
            {item.kind !== "contact" ? (
              <Button
                compact
                tone="secondary"
                label={item.id in revealed ? m(msg("Hide")) : m(msg("Show"))}
                onPress={() => void reveal(item)}
              />
            ) : null}
            {canManage ? (
              <Button
                compact
                tone="danger"
                label={m(msg("Delete"))}
                onPress={() => void remove(item)}
              />
            ) : null}
          </View>
          {item.id in revealed ? (
            <Text color={theme.foreground} fontSize={12}>
              {revealed[item.id]}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
