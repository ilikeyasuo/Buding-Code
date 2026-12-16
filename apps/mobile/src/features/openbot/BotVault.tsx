import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotVaultItemSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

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
    <SettingsSection title={m(msg("Vault"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <VaultContent environmentId={environmentId} /> : null}
      </View>
    </SettingsSection>
  );
}

function VaultContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction, { reportFailure: false });
  const [adding, setAdding] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyValue, setKeyValue] = useState("");
  const [revealed, setRevealed] = useState<Record<string, string>>({});

  if (AsyncResult.isFailure(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Could not load Vault."))}</Text>;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;

  const saveApiKey = async () => {
    if (!keyName.trim() || !keyValue.trim()) return;
    const result = await runAction({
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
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
    const result = await runAction({
      environmentId,
      input: { _tag: "reveal", id: item.id, field },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
    if (result.value._tag === "secret") {
      setRevealed({ ...revealed, [item.id]: result.value.value });
    }
  };

  const remove = (item: OpenBotVaultItemSummary) => {
    void Dialog.confirm({
      title: titleOf(item),
      message: m(msg("Delete this item from the Vault?")),
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void runAction({ environmentId, input: { _tag: "delete", id: item.id } });
      },
    });
  };

  return (
    <View className="gap-3">
      {canManage ? (
        <Button
          size="compact"
          tone="secondary"
          label={adding ? m(msg("Cancel")) : m(msg("Add API key"))}
          onPress={() => setAdding(!adding)}
        />
      ) : null}
      {adding ? (
        <View className="gap-2">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            value={keyName}
            onChangeText={setKeyName}
            placeholder={m(msg("OPENAI_API_KEY"))}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            value={keyValue}
            onChangeText={setKeyValue}
            secureTextEntry
            placeholder={m(msg("Secret key value"))}
          />
          <Button size="compact" label={m(msg("Save"))} onPress={() => void saveApiKey()} />
        </View>
      ) : null}
      {snapshot.items.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {m(msg("No items saved in the Vault yet."))}
        </Text>
      ) : null}
      {snapshot.items.map((item) => (
        <View key={item.id} className="gap-1.5 border-t border-border pt-2">
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-1">
              <Text className="text-sm text-foreground">{titleOf(item)}</Text>
              <Text className="text-xs text-foreground-muted">{item.kind}</Text>
            </View>
            <View className="flex-row gap-1.5">
              {item.kind !== "contact" ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={item.id in revealed ? m(msg("Hide")) : m(msg("Show"))}
                  onPress={() => void reveal(item)}
                />
              ) : null}
              {canManage ? (
                <Button
                  size="compact"
                  tone="danger"
                  label={m(msg("Delete"))}
                  onPress={() => remove(item)}
                />
              ) : null}
            </View>
          </View>
          {item.id in revealed ? (
            <Text className="text-xs text-foreground">{revealed[item.id]}</Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
