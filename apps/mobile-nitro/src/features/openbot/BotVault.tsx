import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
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
  const [secretDrafts, setSecretDrafts] = useState<Record<string, SecretRequestDraft>>({});
  const [ppVaultName, setPpVaultName] = useState("");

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
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
    setSecretDrafts((current) => {
      const next = { ...current };
      delete next[req.id];
      return next;
    });
  };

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

  const configureProtonPass = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "protonPassConfigure", vaultName: ppVaultName.trim() },
    });
    reportOpenBotFailure(m(msg("Proton Pass")), result, m);
  };

  const syncProtonPass = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "protonPassSync" },
    });
    reportOpenBotFailure(m(msg("Proton Pass")), result, m);
  };

  const disconnectProtonPass = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "protonPassDisconnect" },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result, m);
    setPpVaultName("");
  };

  const checkOnePasswordCli = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "onePasswordInstallCheck" },
    });
    reportOpenBotFailure(m(msg("1Password")), result, m);
  };

  const installOnePasswordCli = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "onePasswordInstallCli" },
    });
    reportOpenBotFailure(m(msg("1Password")), result, m);
  };

  const installProtonPassCli = async () => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "protonPassInstallCli" },
    });
    reportOpenBotFailure(m(msg("Proton Pass")), result, m);
  };

  return (
    <View layout={{ gap: 10 }}>
      {snapshot.pendingSecretRequests.length > 0 ? (
        <View layout={{ gap: 8 }}>
          <Text color={theme.foreground} fontSize={14} fontWeight="semibold">
            {`${m(msg("Pending Secret Requests"))} (${snapshot.pendingSecretRequests.length})`}
          </Text>
          {snapshot.pendingSecretRequests.map((req) => {
            const reqDraft = secretDraftFor(req);
            const matching = matchingItemsForRequest(req, snapshot.items);
            const useManual = req.kind !== "card" && reqDraft.itemId === "";
            return (
              <View key={req.id} layout={{ gap: 6 }}>
                <Text color={theme.foreground} fontSize={13} fontWeight="medium">
                  {req.label} ({req.kind})
                </Text>
                {req.website ? (
                  <Text color={theme.secondary} fontSize={12}>
                    {req.website}
                  </Text>
                ) : null}
                <Text color={theme.secondary} fontSize={12}>
                  {req.reason}
                </Text>

                {matching.length > 0 ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {req.kind !== "card" ? (
                      <Button
                        compact
                        tone={reqDraft.itemId === "" ? "primary" : "secondary"}
                        label={m(msg("One-time"))}
                        onPress={() => updateSecretDraft(req, { itemId: "" })}
                      />
                    ) : null}
                    {matching.map((item) => (
                      <Button
                        key={item.id}
                        compact
                        tone={reqDraft.itemId === item.id ? "primary" : "secondary"}
                        label={titleOf(item)}
                        onPress={() => updateSecretDraft(req, { itemId: item.id })}
                      />
                    ))}
                  </View>
                ) : null}

                {useManual ? (
                  <View layout={{ gap: 6 }}>
                    {req.kind === "login" ? (
                      <TextInput
                        defaultValue={reqDraft.manualUsername}
                        onTextChanged={(event) =>
                          updateSecretDraft(req, { manualUsername: event.text })
                        }
                        placeholder={m(msg("Username or email"))}
                        layout={{ minHeight: 34 }}
                      />
                    ) : null}
                    <TextInput
                      defaultValue={reqDraft.manualSecret}
                      onTextChanged={(event) =>
                        updateSecretDraft(req, { manualSecret: event.text })
                      }
                      placeholder={m(msg("One-time secret value"))}
                      layout={{ minHeight: 34 }}
                    />
                    <Button
                      compact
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
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Approve"))}
                      onPress={() => void respondSecretRequest(req, true)}
                    />
                    <Button
                      compact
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

      {!snapshot.onePassword?.connected &&
      (!snapshot.onePassword?.cliAvailable || snapshot.onePasswordInstallHint) ? (
        <View layout={{ gap: 6 }}>
          <Text color={theme.foreground} fontSize={13} fontWeight="medium">
            {`${m(msg("1Password CLI"))}: ${
              snapshot.onePassword?.installingCli
                ? m(msg("Installing CLI…"))
                : snapshot.onePassword?.cliAvailable
                  ? m(msg("CLI ready"))
                  : m(msg("CLI missing"))
            }`}
          </Text>
          {snapshot.onePassword?.error ? (
            <Text color={theme.secondary} fontSize={12}>
              {snapshot.onePassword.error}
            </Text>
          ) : snapshot.onePasswordInstallHint ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("Install 1Password CLI on host:"))} {snapshot.onePasswordInstallHint}
            </Text>
          ) : null}
          {canManage ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {snapshot.onePassword?.canInstallCli && !snapshot.onePassword.cliAvailable ? (
                <Button
                  compact
                  tone="primary"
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
                compact
                tone="secondary"
                disabled={snapshot.onePassword?.installingCli === true}
                label={m(msg("Check CLI"))}
                onPress={() => void checkOnePasswordCli()}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      <View layout={{ gap: 6 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="medium">
          {`${m(msg("Proton Pass"))}: ${
            snapshot.protonPass.connected
              ? m(msg("Connected"))
              : snapshot.protonPass.installingCli
                ? m(msg("Installing CLI…"))
                : snapshot.protonPass.signingIn
                  ? m(msg("Signing in…"))
                  : snapshot.protonPass.cliAvailable
                    ? m(msg("CLI ready"))
                    : m(msg("CLI missing"))
          }`}
        </Text>
        {snapshot.protonPass.error ? (
          <Text color={theme.secondary} fontSize={12}>
            {snapshot.protonPass.error}
          </Text>
        ) : snapshot.protonPass.vaultName ? (
          <Text color={theme.secondary} fontSize={12}>
            {snapshot.protonPass.vaultName}
          </Text>
        ) : null}
        {canManage ? (
          <View layout={{ gap: 6 }}>
            <TextInput
              defaultValue={ppVaultName}
              onTextChanged={(event) => setPpVaultName(event.text)}
              placeholder={snapshot.protonPass.vaultName ?? m(msg("Vault name (optional)"))}
              layout={{ minHeight: 34 }}
            />
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {!snapshot.protonPass.cliAvailable && snapshot.protonPass.canInstallCli ? (
                <Button
                  compact
                  tone="primary"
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
                compact
                tone="secondary"
                label={m(msg("Save"))}
                onPress={() => void configureProtonPass()}
              />
              {snapshot.protonPass.cliAvailable ? (
                <Button
                  compact
                  tone="primary"
                  label={m(msg("Sync"))}
                  onPress={() => void syncProtonPass()}
                />
              ) : null}
              {snapshot.protonPass.connected || snapshot.protonPass.vaultName ? (
                <Button
                  compact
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
