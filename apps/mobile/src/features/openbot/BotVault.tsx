import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
} from "@t3tools/contracts";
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

interface SecretRequestDraft {
  readonly itemId: string;
  readonly manualUsername: string;
  readonly manualSecret: string;
  readonly saveToVault: boolean;
}

const matchingItemsForRequest = (
  request: OpenBotVaultSecretRequest,
  items: readonly OpenBotVaultItemSummary[],
): readonly OpenBotVaultItemSummary[] => {
  switch (request.kind) {
    case "login":
      return items.filter((item) => item.kind === "login");
    case "card":
      return items.filter((item) => item.kind === "card");
    case "apiKey":
      return items.filter((item) => item.kind === "apiKey");
    case "vaultItem":
      return items;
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
  const [secretDrafts, setSecretDrafts] = useState<Record<string, SecretRequestDraft>>({});
  const [ppVaultName, setPpVaultName] = useState("");

  if (AsyncResult.isFailure(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Could not load Vault."))}</Text>;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;

  const secretDraftFor = (req: OpenBotVaultSecretRequest): SecretRequestDraft =>
    secretDrafts[req.id] ?? {
      itemId: req.itemId ?? "",
      manualUsername: "",
      manualSecret: "",
      saveToVault: false,
    };

  const updateSecretDraft = (
    req: OpenBotVaultSecretRequest,
    patch: Partial<SecretRequestDraft>,
  ) => {
    setSecretDrafts((current) => {
      const base = current[req.id] ?? {
        itemId: req.itemId ?? "",
        manualUsername: "",
        manualSecret: "",
        saveToVault: false,
      };
      return { ...current, [req.id]: { ...base, ...patch } };
    });
  };

  const respondSecretRequest = async (req: OpenBotVaultSecretRequest, approved: boolean) => {
    const draft = secretDraftFor(req);
    const result = await runAction({
      environmentId,
      input: approved
        ? {
            _tag: "respondSecretRequest",
            requestId: req.id,
            approved: true,
            ...(draft.itemId ? { itemId: draft.itemId } : {}),
            ...(!draft.itemId && draft.manualSecret ? { manualSecret: draft.manualSecret } : {}),
            ...(!draft.itemId && draft.manualUsername
              ? { manualUsername: draft.manualUsername }
              : {}),
            ...(!draft.itemId && draft.saveToVault ? { saveToVault: true } : {}),
          }
        : {
            _tag: "respondSecretRequest",
            requestId: req.id,
            approved: false,
          },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
    setSecretDrafts((current) => {
      const next = { ...current };
      delete next[req.id];
      return next;
    });
  };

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

  const installOnePasswordCli = async () => {
    const result = await runAction({
      environmentId,
      input: { _tag: "onePasswordInstallCli" },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("1Password")), result);
  };

  const installProtonPassCli = async () => {
    const result = await runAction({
      environmentId,
      input: { _tag: "protonPassInstallCli" },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result);
  };

  const configureProtonPass = async () => {
    const result = await runAction({
      environmentId,
      input: { _tag: "protonPassConfigure", vaultName: ppVaultName.trim() },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result);
  };

  const syncProtonPass = async () => {
    const result = await runAction({
      environmentId,
      input: { _tag: "protonPassSync" },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result);
  };

  const disconnectProtonPass = async () => {
    const result = await runAction({
      environmentId,
      input: { _tag: "protonPassDisconnect" },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result);
    setPpVaultName("");
  };

  return (
    <View className="gap-3">
      {snapshot.pendingSecretRequests.length > 0 ? (
        <View className="gap-2.5 rounded-lg border border-border p-3">
          <Text className="text-sm font-semibold text-foreground">
            {m(msg("Pending Secret Requests"))} ({snapshot.pendingSecretRequests.length})
          </Text>
          {snapshot.pendingSecretRequests.map((req) => {
            const reqDraft = secretDraftFor(req);
            const matching = matchingItemsForRequest(req, snapshot.items);
            const useManual = req.kind !== "card" && reqDraft.itemId === "";
            return (
              <View key={req.id} className="gap-2 border-t border-border pt-2">
                <Text className="text-sm font-medium text-foreground">
                  {req.label} ({req.kind})
                </Text>
                {req.website ? (
                  <Text className="text-xs text-foreground-muted">{req.website}</Text>
                ) : null}
                <Text className="text-xs text-foreground-muted">{req.reason}</Text>

                {matching.length > 0 ? (
                  <View className="flex-row flex-wrap gap-1.5">
                    {req.kind !== "card" ? (
                      <Button
                        size="compact"
                        tone={reqDraft.itemId === "" ? "primary" : "secondary"}
                        label={m(msg("One-time"))}
                        onPress={() => updateSecretDraft(req, { itemId: "" })}
                      />
                    ) : null}
                    {matching.map((item) => (
                      <Button
                        key={item.id}
                        size="compact"
                        tone={reqDraft.itemId === item.id ? "primary" : "secondary"}
                        label={titleOf(item)}
                        onPress={() => updateSecretDraft(req, { itemId: item.id })}
                      />
                    ))}
                  </View>
                ) : null}

                {useManual ? (
                  <View className="gap-2">
                    {req.kind === "login" ? (
                      <TextInput
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        value={reqDraft.manualUsername}
                        onChangeText={(text) => updateSecretDraft(req, { manualUsername: text })}
                        placeholder={m(msg("Username or email"))}
                      />
                    ) : null}
                    <TextInput
                      className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      value={reqDraft.manualSecret}
                      onChangeText={(text) => updateSecretDraft(req, { manualSecret: text })}
                      secureTextEntry
                      placeholder={m(msg("One-time secret value"))}
                    />
                    <Button
                      size="compact"
                      tone={reqDraft.saveToVault ? "primary" : "secondary"}
                      label={
                        reqDraft.saveToVault
                          ? m(msg("Save to Vault: On"))
                          : m(msg("Save to Vault: Off"))
                      }
                      onPress={() => updateSecretDraft(req, { saveToVault: !reqDraft.saveToVault })}
                    />
                  </View>
                ) : null}

                {canManage ? (
                  <View className="flex-row gap-2">
                    <Button
                      size="compact"
                      label={m(msg("Approve"))}
                      onPress={() => void respondSecretRequest(req, true)}
                    />
                    <Button
                      size="compact"
                      tone="danger"
                      label={m(msg("Deny"))}
                      onPress={() => void respondSecretRequest(req, false)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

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

      {!snapshot.onePassword?.connected &&
      (!snapshot.onePassword?.cliAvailable || snapshot.onePasswordInstallHint) ? (
        <View className="gap-1.5 border-t border-border pt-2">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-sm font-medium text-foreground">{m(msg("1Password CLI"))}</Text>
            <Text className="text-xs text-foreground-muted">
              {snapshot.onePassword?.installingCli
                ? m(msg("Installing CLI…"))
                : snapshot.onePassword?.cliAvailable
                  ? m(msg("CLI ready"))
                  : m(msg("CLI missing"))}
            </Text>
          </View>
          {snapshot.onePassword?.error ? (
            <Text className="text-xs text-foreground-muted">{snapshot.onePassword.error}</Text>
          ) : snapshot.onePasswordInstallHint ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("Install 1Password CLI on host:"))} {snapshot.onePasswordInstallHint}
            </Text>
          ) : null}
          {canManage ? (
            <View className="flex-row flex-wrap gap-1.5">
              {snapshot.onePassword?.canInstallCli && !snapshot.onePassword.cliAvailable ? (
                <Button
                  size="compact"
                  tone="primary"
                  loading={snapshot.onePassword.installingCli}
                  disabled={snapshot.onePassword.installingCli}
                  label={
                    snapshot.onePassword.installingCli
                      ? m(msg("Installing…"))
                      : m(msg("Install 1Password CLI"))
                  }
                  onPress={() => void installOnePasswordCli()}
                />
              ) : null}
              <Button
                size="compact"
                tone="secondary"
                disabled={snapshot.onePassword?.installingCli === true}
                label={m(msg("Check CLI"))}
                onPress={() =>
                  void runAction({ environmentId, input: { _tag: "onePasswordInstallCheck" } })
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <View className="gap-2 border-t border-border pt-2">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-sm font-medium text-foreground">{m(msg("Proton Pass"))}</Text>
          <Text className="text-xs text-foreground-muted">
            {snapshot.protonPass.connected
              ? m(msg("Connected"))
              : snapshot.protonPass.installingCli
                ? m(msg("Installing CLI…"))
                : snapshot.protonPass.signingIn
                  ? m(msg("Signing in…"))
                  : snapshot.protonPass.cliAvailable
                    ? m(msg("CLI ready"))
                    : m(msg("CLI missing"))}
          </Text>
        </View>
        {snapshot.protonPass.error ? (
          <Text className="text-xs text-foreground-muted">{snapshot.protonPass.error}</Text>
        ) : snapshot.protonPass.vaultName ? (
          <Text className="text-xs text-foreground-muted">{snapshot.protonPass.vaultName}</Text>
        ) : null}
        {canManage ? (
          <View className="gap-2">
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={ppVaultName}
              onChangeText={setPpVaultName}
              placeholder={snapshot.protonPass.vaultName ?? m(msg("Vault name (optional)"))}
            />
            <View className="flex-row flex-wrap gap-1.5">
              {!snapshot.protonPass.cliAvailable && snapshot.protonPass.canInstallCli ? (
                <Button
                  size="compact"
                  tone="primary"
                  loading={snapshot.protonPass.installingCli}
                  disabled={snapshot.protonPass.installingCli}
                  label={
                    snapshot.protonPass.installingCli
                      ? m(msg("Installing…"))
                      : m(msg("Install Proton Pass CLI"))
                  }
                  onPress={() => void installProtonPassCli()}
                />
              ) : null}
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Save"))}
                onPress={() => void configureProtonPass()}
              />
              {snapshot.protonPass.cliAvailable ? (
                <Button
                  size="compact"
                  label={m(msg("Sync"))}
                  onPress={() => void syncProtonPass()}
                />
              ) : null}
              {snapshot.protonPass.connected || snapshot.protonPass.vaultName ? (
                <Button
                  size="compact"
                  tone="danger"
                  label={m(msg("Disconnect"))}
                  onPress={() => void disconnectProtonPass()}
                />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );
}
