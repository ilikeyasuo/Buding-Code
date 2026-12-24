import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
  OpenBotVaultTwoStepCode,
} from "@t3tools/contracts/openbotVault";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { OpenBotAppLockSettings, OpenBotLockGate } from "./OpenBotAppLock";
import { reportOpenBotFailure } from "./openbotHelpers";
import {
  formatGroupedTotpCode,
  generateTotpCode,
  parseOtpAuthUri,
  type ParsedOtpAuth,
} from "./openbotTwoStep";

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

function buildItemSavePayload(
  item: OpenBotVaultItemSummary,
  overrides: {
    readonly agents?: readonly string[] | null;
    readonly twoStepKey?: string;
    readonly twoStepRemoved?: boolean;
  },
): Record<string, unknown> {
  const agents = overrides.agents !== undefined ? overrides.agents : (item.agents ?? null);
  const scope = { agents, agentIds: agents };
  switch (item.kind) {
    case "login": {
      const trimmedTwoStep = (overrides.twoStepKey ?? "").trim();
      return {
        kind: "login",
        id: item.id,
        website: item.website,
        username: item.username,
        notes: item.notes,
        password: null,
        ...(trimmedTwoStep.length > 0
          ? { twoStepKey: trimmedTwoStep }
          : overrides.twoStepRemoved
            ? { twoStepKey: "" }
            : {}),
        ...scope,
      };
    }
    case "card":
      return {
        kind: "card",
        id: item.id,
        label: item.label,
        nameOnCard: item.nameOnCard,
        expMonth: item.expMonth,
        expYear: item.expYear,
        billingContactId: item.billingContactId,
        number: null,
        securityCode: null,
        fillSites: [...item.fillSites],
        ...scope,
      };
    case "contact":
      return {
        kind: "contact",
        id: item.id,
        label: item.label,
        fullName: item.fullName,
        address: item.address,
        address2: item.address2,
        city: item.city,
        region: item.region,
        postalCode: item.postalCode,
        country: item.country,
        phone: item.phone,
        email: item.email,
        ...scope,
      };
    case "apiKey":
      return {
        kind: "apiKey",
        id: item.id,
        name: item.name,
        notes: item.notes,
        key: null,
        ...scope,
      };
  }
}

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

function formatTotpCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

export function BotVault({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <OpenBotLockGate scope="vault">
      <SettingsSection title={m(msg("Vault"))}>
        <View className="gap-3 px-4 py-3">
          <VaultContent environmentId={environmentId} />
        </View>
      </SettingsSection>
      <OpenBotAppLockSettings />
    </OpenBotLockGate>
  );
}

function VaultContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction, { reportFailure: false });
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [busy, setBusy] = useState(false);
  const [addKind, setAddKind] = useState<"apiKey" | "login" | null>(null);
  const [keyName, setKeyName] = useState("");
  const [keyValue, setKeyValue] = useState("");
  const [loginWebsite, setLoginWebsite] = useState("");
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginTwoStep, setLoginTwoStep] = useState("");
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, SecretRequestDraft>>({});

  const [codesOpen, setCodesOpen] = useState(false);
  const [codesState, setCodesState] = useState<{
    readonly codes: readonly OpenBotVaultTwoStepCode[];
    readonly fetchedAt: number;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState("");

  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [twoStepDrafts, setTwoStepDrafts] = useState<
    Record<string, { key: string; remove: boolean }>
  >({});
  const [scanTarget, setScanTarget] = useState<
    null | { readonly kind: "new-login" } | { readonly kind: "item"; readonly itemId: string }
  >(null);

  const [bwServerUrl, setBwServerUrl] = useState("");
  const [bwSessionKey, setBwSessionKey] = useState("");
  const [bwMode, setBwMode] = useState<"api" | "cli">("api");
  const [bwClientId, setBwClientId] = useState("");
  const [bwClientSecret, setBwClientSecret] = useState("");
  const [bwMasterPassword, setBwMasterPassword] = useState("");

  const [opToken, setOpToken] = useState("");

  const [ppVaultName, setPpVaultName] = useState("");
  const [ppKey, setPpKey] = useState("");
  const [ppExtraPassword, setPpExtraPassword] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the live 1s countdown and automatic refresh while the 2FA codes sheet is open
  useEffect(() => {
    if (!codesOpen) return;
    let active = true;
    const fetchCodes = async () => {
      const result = await runAction({ environmentId, input: { _tag: "codes" } });
      if (!active) return;
      if (result._tag === "Success" && result.value._tag === "codes") {
        setCodesState({ codes: result.value.codes, fetchedAt: Date.now() });
      }
    };
    void fetchCodes();
    const timer = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      setCodesState((current) => {
        if (!current) return current;
        const elapsed = now - current.fetchedAt;
        const expired = current.codes.some((entry) => entry.remainingMs - elapsed <= 500);
        if (expired) void fetchCodes();
        return current;
      });
    }, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [codesOpen, environmentId, runAction]);

  if (AsyncResult.isFailure(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Could not load Vault."))}</Text>;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  }

  const snapshot = snapshotResult.value;
  const itemById = new Map(snapshot.items.map((item) => [item.id, item]));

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

  const dismissSecretRequest = async (req: OpenBotVaultSecretRequest) => {
    const result = await runAction({
      environmentId,
      input: { _tag: "dismissSecretRequest", requestId: req.id },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
  };

  const saveApiKey = async () => {
    if (!keyName.trim() || !keyValue.trim()) return;
    setBusy(true);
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
          agentIds: null,
        },
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
    setAddKind(null);
    setKeyName("");
    setKeyValue("");
  };

  const saveLogin = async () => {
    if (!loginWebsite.trim() || !loginPassword.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "save",
        item: {
          kind: "login",
          id: null,
          website: loginWebsite.trim(),
          username: loginUsername.trim(),
          password: loginPassword,
          notes: "",
          ...(loginTwoStep.trim() ? { twoStepKey: loginTwoStep.trim() } : {}),
          agents: null,
          agentIds: null,
        },
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
    setAddKind(null);
    setLoginWebsite("");
    setLoginUsername("");
    setLoginPassword("");
    setLoginTwoStep("");
  };

  const handleImportCsv = async () => {
    if (!csvText.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "importCsv", csv: csvText },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Import CSV")), result);
    if (result.value._tag === "imported") {
      Dialog.alert(
        m(msg("CSV Import")),
        `${m(msg("Imported"))}: ${result.value.imported} · ${m(msg("Skipped"))}: ${result.value.skipped}`,
      );
      setCsvText("");
      setCsvOpen(false);
    }
  };

  const updateItemAgents = async (
    item: OpenBotVaultItemSummary,
    agents: readonly string[] | null,
  ) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "save", item: buildItemSavePayload(item, { agents }) },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
  };

  const saveLoginTwoStep = async (item: OpenBotVaultItemSummary) => {
    const draft = twoStepDrafts[item.id] ?? { key: "", remove: false };
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "save",
        item: buildItemSavePayload(item, {
          twoStepKey: draft.key,
          twoStepRemoved: draft.remove,
        }),
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result);
    setTwoStepDrafts((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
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

  const connectBitwarden = async () => {
    if (!bwClientId.trim() || !bwClientSecret.trim() || !bwMasterPassword) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "bitwardenConnect",
        serverUrl: bwServerUrl.trim(),
        clientId: bwClientId.trim(),
        clientSecret: bwClientSecret.trim(),
        masterPassword: bwMasterPassword,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Bitwarden")), result);
    setBwMasterPassword("");
    setBwClientSecret("");
  };

  const connectOnePassword = async () => {
    if (!opToken.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "onePasswordConnect", serviceAccountToken: opToken.trim() },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("1Password")), result);
    setOpToken("");
  };

  const connectProtonPass = async () => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "protonPassConnect",
        ...(ppKey.trim() ? { key: ppKey.trim() } : {}),
        ...(ppExtraPassword ? { extraPassword: ppExtraPassword } : {}),
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result);
    setPpKey("");
    setPpExtraPassword("");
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
                  <View className="flex-row flex-wrap gap-2">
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
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Dismiss"))}
                      onPress={() => void dismissSecretRequest(req)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      <View className="flex-row flex-wrap gap-1.5">
        <Button
          size="compact"
          tone={codesOpen ? "primary" : "secondary"}
          label={codesOpen ? m(msg("Hide 2FA codes")) : m(msg("2FA Codes"))}
          onPress={() => setCodesOpen((prev) => !prev)}
        />
        {canManage ? (
          <>
            <Button
              size="compact"
              tone={addKind === "apiKey" ? "primary" : "secondary"}
              label={addKind === "apiKey" ? m(msg("Cancel")) : m(msg("Add API key"))}
              onPress={() => setAddKind((prev) => (prev === "apiKey" ? null : "apiKey"))}
            />
            <Button
              size="compact"
              tone={addKind === "login" ? "primary" : "secondary"}
              label={addKind === "login" ? m(msg("Cancel")) : m(msg("Add login"))}
              onPress={() => setAddKind((prev) => (prev === "login" ? null : "login"))}
            />
            <Button
              size="compact"
              tone={csvOpen ? "primary" : "secondary"}
              label={csvOpen ? m(msg("Cancel CSV")) : m(msg("Import CSV"))}
              onPress={() => setCsvOpen((prev) => !prev)}
            />
          </>
        ) : null}
      </View>

      {codesOpen ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <Text className="text-xs font-semibold text-foreground">{m(msg("2FA TOTP Codes"))}</Text>
          {codesState === null ? (
            <Text className="text-xs text-foreground-muted">{m(msg("Loading codes…"))}</Text>
          ) : codesState.codes.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("No logins with 2FA keys configured."))}
            </Text>
          ) : (
            codesState.codes.map((entry) => {
              const item = itemById.get(entry.id);
              const remainingSec = Math.max(
                0,
                Math.ceil((entry.remainingMs - (nowMs - codesState.fetchedAt)) / 1000),
              );
              return (
                <View
                  key={entry.id}
                  className="flex-row items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                      {item ? titleOf(item) : entry.id}
                    </Text>
                    <Text className="font-mono text-base font-semibold text-foreground">
                      {formatTotpCode(entry.code)}
                    </Text>
                  </View>
                  <Text className="text-xs tabular-nums text-foreground-muted">{`${remainingSec}s`}</Text>
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Copy"))}
                    onPress={() => copyTextWithHaptic(entry.code)}
                  />
                </View>
              );
            })
          )}
        </View>
      ) : null}

      {addKind === "apiKey" ? (
        <View className="gap-2 rounded-lg border border-border p-3">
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
          <Button
            size="compact"
            disabled={busy}
            label={m(msg("Save"))}
            onPress={() => void saveApiKey()}
          />
        </View>
      ) : null}

      {addKind === "login" ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            value={loginWebsite}
            onChangeText={setLoginWebsite}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={m(msg("Website (e.g. github.com)"))}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            value={loginUsername}
            onChangeText={setLoginUsername}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={m(msg("Username or email"))}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            value={loginPassword}
            onChangeText={setLoginPassword}
            secureTextEntry
            placeholder={m(msg("Password"))}
          />
          <View className="flex-row items-center gap-2">
            <TextInput
              className="min-w-0 flex-1 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={loginTwoStep}
              onChangeText={setLoginTwoStep}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={m(msg("2FA TOTP secret key (optional)"))}
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("Scan QR"))}
              onPress={() => setScanTarget({ kind: "new-login" })}
            />
          </View>
          <Button
            size="compact"
            disabled={busy || !loginWebsite.trim() || !loginPassword.trim()}
            label={m(msg("Save login"))}
            onPress={() => void saveLogin()}
          />
        </View>
      ) : null}

      {csvOpen && canManage ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <Text className="text-xs font-semibold text-foreground">{m(msg("Import CSV"))}</Text>
          <TextInput
            className="min-h-24 rounded-lg border border-border px-3 py-2 text-xs text-foreground"
            value={csvText}
            onChangeText={setCsvText}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={m(msg("Paste password CSV (url,username,password,totp)…"))}
          />
          <Button
            size="compact"
            disabled={busy || !csvText.trim()}
            label={m(msg("Import"))}
            onPress={() => void handleImportCsv()}
          />
        </View>
      ) : null}

      {snapshot.items.length === 0 ? (
        <Text className="text-sm text-foreground-muted">
          {m(msg("No items saved in the Vault yet."))}
        </Text>
      ) : null}
      {snapshot.items.map((item) => {
        const expanded = expandedItemId === item.id;
        const twoStepDraft = twoStepDrafts[item.id] ?? { key: "", remove: false };
        const scopedAgents = item.agents ?? null;
        return (
          <View key={item.id} className="gap-1.5 border-t border-border pt-2">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1">
                <Text className="text-sm text-foreground" numberOfLines={1}>
                  {titleOf(item)}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {[
                    item.kind,
                    item.kind === "login" && item.hasTwoStep ? "2FA" : null,
                    scopedAgents ? `${scopedAgents.length} ${m(msg("bots"))}` : m(msg("All bots")),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-1.5">
                {item.kind !== "contact" ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={item.id in revealed ? m(msg("Hide")) : m(msg("Show"))}
                    onPress={() => void reveal(item)}
                  />
                ) : null}
                {canManage ? (
                  <>
                    <Button
                      size="compact"
                      tone="secondary"
                      label={expanded ? m(msg("Done")) : m(msg("Manage"))}
                      onPress={() => setExpandedItemId(expanded ? null : item.id)}
                    />
                    <Button
                      size="compact"
                      tone="danger"
                      label={m(msg("Delete"))}
                      onPress={() => remove(item)}
                    />
                  </>
                ) : null}
              </View>
            </View>
            {item.id in revealed ? (
              <Text selectable className="font-mono text-xs text-foreground">
                {revealed[item.id]}
              </Text>
            ) : null}
            {expanded && canManage ? (
              <View className="gap-2 rounded-lg border border-border/60 p-2.5">
                {item.kind === "login" ? (
                  <View className="gap-1.5">
                    <Text className="text-xs font-semibold text-foreground">
                      {m(msg("Two-step verification (2FA)"))}
                    </Text>
                    <View className="flex-row items-center gap-1.5">
                      <TextInput
                        className="min-w-0 flex-1 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
                        value={twoStepDraft.key}
                        onChangeText={(key) =>
                          setTwoStepDrafts((prev) => ({
                            ...prev,
                            [item.id]: { key, remove: false },
                          }))
                        }
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={
                          item.hasTwoStep
                            ? m(msg("Replace 2FA TOTP key (optional)"))
                            : m(msg("Add 2FA TOTP key"))
                        }
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Scan QR"))}
                        onPress={() => setScanTarget({ kind: "item", itemId: item.id })}
                      />
                    </View>
                    <View className="flex-row flex-wrap gap-1.5">
                      {item.hasTwoStep ? (
                        <Button
                          size="compact"
                          tone={twoStepDraft.remove ? "danger" : "secondary"}
                          disabled={busy}
                          label={
                            twoStepDraft.remove
                              ? m(msg("Keep 2FA (undo removal)"))
                              : m(msg("Remove 2FA"))
                          }
                          onPress={() =>
                            setTwoStepDrafts((prev) => ({
                              ...prev,
                              [item.id]: { key: "", remove: !twoStepDraft.remove },
                            }))
                          }
                        />
                      ) : null}
                      {twoStepDraft.key.trim().length > 0 || twoStepDraft.remove ? (
                        <Button
                          size="compact"
                          tone="primary"
                          disabled={busy}
                          label={m(msg("Save 2FA"))}
                          onPress={() => void saveLoginTwoStep(item)}
                        />
                      ) : null}
                    </View>
                  </View>
                ) : null}

                <View className="gap-1.5">
                  <Text className="text-xs font-semibold text-foreground">
                    {m(msg("Per-bot access scope"))}
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Button
                      size="compact"
                      tone={scopedAgents === null ? "primary" : "secondary"}
                      disabled={busy}
                      label={m(msg("All bots"))}
                      onPress={() => void updateItemAgents(item, null)}
                    />
                    {bots.map((bot) => {
                      const allowed = scopedAgents !== null && scopedAgents.includes(bot.id);
                      return (
                        <Button
                          key={bot.id}
                          size="compact"
                          tone={allowed ? "primary" : "secondary"}
                          disabled={busy}
                          label={bot.name}
                          onPress={() => {
                            const base = scopedAgents ?? [];
                            const next = base.includes(bot.id)
                              ? base.filter((id) => id !== bot.id)
                              : [...base, bot.id];
                            void updateItemAgents(item, next);
                          }}
                        />
                      );
                    })}
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        );
      })}

      <View className="gap-2 border-t border-border pt-2">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-sm font-medium text-foreground">{m(msg("Bitwarden"))}</Text>
          <Text className="text-xs text-foreground-muted">
            {snapshot.bitwarden.connected
              ? m(msg("Connected"))
              : snapshot.bitwarden.connecting
                ? m(msg("Connecting…"))
                : m(msg("Disconnected"))}
          </Text>
        </View>
        {snapshot.bitwarden.error ? (
          <Text className="text-xs text-foreground-muted">{snapshot.bitwarden.error}</Text>
        ) : null}
        {canManage ? (
          snapshot.bitwarden.connected ? (
            <View className="flex-row flex-wrap gap-1.5">
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Refresh"))}
                onPress={() =>
                  void runAction({ environmentId, input: { _tag: "bitwardenRefresh" } })
                }
              />
              <Button
                size="compact"
                tone="danger"
                disabled={busy}
                label={m(msg("Disconnect"))}
                onPress={() =>
                  void runAction({ environmentId, input: { _tag: "bitwardenDisconnect" } })
                }
              />
            </View>
          ) : (
            <View className="gap-2">
              <View className="flex-row gap-1.5">
                <Button
                  size="compact"
                  tone={bwMode === "api" ? "primary" : "secondary"}
                  label={m(msg("API Key"))}
                  onPress={() => setBwMode("api")}
                />
                <Button
                  size="compact"
                  tone={bwMode === "cli" ? "primary" : "secondary"}
                  label={m(msg("CLI Session"))}
                  onPress={() => setBwMode("cli")}
                />
              </View>
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                value={bwServerUrl}
                onChangeText={setBwServerUrl}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={m(msg("Server URL (optional, default bitwarden.com)"))}
              />
              {bwMode === "cli" ? (
                <>
                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                    value={bwSessionKey}
                    onChangeText={setBwSessionKey}
                    secureTextEntry
                    placeholder={m(msg("Bitwarden CLI Session Key (BW_SESSION)"))}
                  />
                  <Button
                    size="compact"
                    disabled={busy || !bwSessionKey.trim()}
                    label={m(msg("Connect Bitwarden CLI"))}
                    onPress={() => {
                      setBusy(true);
                      void runAction({
                        environmentId,
                        input: {
                          _tag: "bitwardenConnectCli",
                          sessionKey: bwSessionKey.trim(),
                          ...(bwServerUrl.trim() ? { serverUrl: bwServerUrl.trim() } : {}),
                        },
                      }).then((res) => {
                        setBusy(false);
                        if (res._tag !== "Success") {
                          reportOpenBotFailure(m(msg("Vault")), res);
                        } else {
                          setBwSessionKey("");
                        }
                      });
                    }}
                  />
                </>
              ) : (
                <>
                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                    value={bwClientId}
                    onChangeText={setBwClientId}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={m(msg("API Client ID"))}
                  />
                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                    value={bwClientSecret}
                    onChangeText={setBwClientSecret}
                    secureTextEntry
                    placeholder={m(msg("API Client Secret"))}
                  />
                  <TextInput
                    className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                    value={bwMasterPassword}
                    onChangeText={setBwMasterPassword}
                    secureTextEntry
                    placeholder={m(msg("Master Password"))}
                  />
                  <Button
                    size="compact"
                    disabled={
                      busy || !bwClientId.trim() || !bwClientSecret.trim() || !bwMasterPassword
                    }
                    label={m(msg("Connect Bitwarden"))}
                    onPress={() => void connectBitwarden()}
                  />
                </>
              )}
            </View>
          )
        ) : null}
      </View>

      <View className="gap-2 border-t border-border pt-2">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-sm font-medium text-foreground">{m(msg("1Password"))}</Text>
          <Text className="text-xs text-foreground-muted">
            {snapshot.onePassword?.connected
              ? m(msg("Connected"))
              : snapshot.onePassword?.connecting
                ? m(msg("Connecting…"))
                : snapshot.onePassword?.installingCli
                  ? m(msg("Installing CLI…"))
                  : snapshot.onePassword?.cliAvailable
                    ? m(msg("CLI ready"))
                    : m(msg("CLI missing"))}
          </Text>
        </View>
        {snapshot.onePassword?.error ? (
          <Text className="text-xs text-foreground-muted">{snapshot.onePassword.error}</Text>
        ) : snapshot.onePasswordInstallHint && !snapshot.onePassword?.cliAvailable ? (
          <Text className="text-xs text-foreground-muted">
            {m(msg("Install 1Password CLI on host:"))} {snapshot.onePasswordInstallHint}
          </Text>
        ) : null}
        {canManage ? (
          snapshot.onePassword?.connected ? (
            <Button
              size="compact"
              tone="danger"
              disabled={busy}
              label={m(msg("Disconnect"))}
              onPress={() =>
                void runAction({ environmentId, input: { _tag: "onePasswordDisconnect" } })
              }
            />
          ) : (
            <View className="gap-2">
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                value={opToken}
                onChangeText={setOpToken}
                secureTextEntry
                placeholder={m(msg("1Password Service Account Token"))}
              />
              <View className="flex-row flex-wrap gap-1.5">
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busy || !opToken.trim()}
                  label={m(msg("Connect 1Password"))}
                  onPress={() => void connectOnePassword()}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Connect Desktop App"))}
                  onPress={() =>
                    void runAction({
                      environmentId,
                      input: { _tag: "onePasswordDesktopConnect" },
                    })
                  }
                />
                {snapshot.onePassword?.connecting ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Cancel"))}
                    onPress={() =>
                      void runAction({
                        environmentId,
                        input: { _tag: "onePasswordDesktopCancel" },
                      })
                    }
                  />
                ) : null}
                {snapshot.onePassword?.canInstallCli && !snapshot.onePassword.cliAvailable ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    loading={snapshot.onePassword.installingCli}
                    disabled={snapshot.onePassword.installingCli}
                    label={m(msg("Install 1Password CLI"))}
                    onPress={() =>
                      void runAction({ environmentId, input: { _tag: "onePasswordInstallCli" } })
                    }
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
            </View>
          )
        ) : null}
      </View>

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
              className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
              value={ppVaultName}
              onChangeText={setPpVaultName}
              placeholder={snapshot.protonPass.vaultName ?? m(msg("Vault name (optional)"))}
            />
            {!snapshot.protonPass.connected ? (
              <>
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                  value={ppKey}
                  onChangeText={setPpKey}
                  secureTextEntry
                  placeholder={m(msg("Proton Pass key (optional)"))}
                />
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-xs text-foreground"
                  value={ppExtraPassword}
                  onChangeText={setPpExtraPassword}
                  secureTextEntry
                  placeholder={m(msg("Extra password (optional)"))}
                />
              </>
            ) : null}
            <View className="flex-row flex-wrap gap-1.5">
              {!snapshot.protonPass.cliAvailable && snapshot.protonPass.canInstallCli ? (
                <Button
                  size="compact"
                  tone="primary"
                  loading={snapshot.protonPass.installingCli}
                  disabled={snapshot.protonPass.installingCli}
                  label={m(msg("Install Proton Pass CLI"))}
                  onPress={() =>
                    void runAction({ environmentId, input: { _tag: "protonPassInstallCli" } })
                  }
                />
              ) : null}
              {!snapshot.protonPass.connected ? (
                <Button
                  size="compact"
                  tone="primary"
                  disabled={busy}
                  label={m(msg("Connect Proton Pass"))}
                  onPress={() => void connectProtonPass()}
                />
              ) : null}
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Check status"))}
                onPress={() =>
                  void runAction({ environmentId, input: { _tag: "protonPassStatus" } })
                }
              />
              {snapshot.protonPass.signingIn ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Cancel sign-in"))}
                  onPress={() =>
                    void runAction({ environmentId, input: { _tag: "protonPassCancel" } })
                  }
                />
              ) : null}
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Save vault"))}
                onPress={() =>
                  void runAction({
                    environmentId,
                    input: { _tag: "protonPassConfigure", vaultName: ppVaultName.trim() },
                  })
                }
              />
              {snapshot.protonPass.cliAvailable ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Sync"))}
                  onPress={() =>
                    void runAction({ environmentId, input: { _tag: "protonPassSync" } })
                  }
                />
              ) : null}
              {snapshot.protonPass.connected || snapshot.protonPass.vaultName ? (
                <Button
                  size="compact"
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Disconnect"))}
                  onPress={() =>
                    void runAction({
                      environmentId,
                      input: { _tag: "protonPassDisconnect" },
                    }).then((res) => {
                      if (res._tag === "Success") setPpVaultName("");
                    })
                  }
                />
              ) : null}
            </View>
          </View>
        ) : null}
      </View>

      {scanTarget ? (
        <TwoStepQrScannerModal
          onClose={() => setScanTarget(null)}
          onAccept={(parsed) => {
            if (scanTarget.kind === "new-login") {
              setLoginTwoStep(parsed.raw);
              if (!loginWebsite.trim() && parsed.issuer) setLoginWebsite(parsed.issuer);
              if (!loginUsername.trim() && parsed.account) setLoginUsername(parsed.account);
            } else {
              setTwoStepDrafts((prev) => ({
                ...prev,
                [scanTarget.itemId]: { key: parsed.raw, remove: false },
              }));
            }
            setScanTarget(null);
          }}
        />
      ) : null}
    </View>
  );
}

function TwoStepQrScannerModal({
  onClose,
  onAccept,
}: {
  readonly onClose: () => void;
  readonly onAccept: (parsed: ParsedOtpAuth) => void;
}) {
  const m = useMessages();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState<ParsedOtpAuth | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [verifyInput, setVerifyInput] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tick live TOTP verification countdown every second while checking a scanned key.
  useEffect(() => {
    if (!scanned) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [scanned]);

  const live = scanned ? generateTotpCode(scanned, nowMs) : null;
  const cleanedVerify = verifyInput.replace(/\s+/g, "");
  const verified = live !== null && cleanedVerify.length > 0 && cleanedVerify === live.code;
  const verifyMismatch =
    live !== null && cleanedVerify.length >= live.code.length && cleanedVerify !== live.code;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 justify-end bg-black/75">
        <View className="gap-3 rounded-t-3xl border-t border-border bg-surface px-4 pb-8 pt-4">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="font-t3-semibold text-base text-foreground">
              {scanned ? m(msg("Verify 2FA code")) : m(msg("Scan 2FA QR code"))}
            </Text>
            <Button size="compact" tone="secondary" label={m(msg("Cancel"))} onPress={onClose} />
          </View>

          {scanned && live ? (
            <View className="gap-3">
              {scanned.issuer || scanned.account ? (
                <Text className="text-xs text-foreground-muted">
                  {[scanned.issuer, scanned.account].filter(Boolean).join(" · ")}
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={m(msg("Copy verification code"))}
                onPress={() => void copyTextWithHaptic(live.code)}
                className="items-center gap-1 rounded-2xl border border-border bg-screen px-4 py-5"
              >
                <Text className="font-mono text-3xl font-t3-semibold tracking-widest text-foreground">
                  {formatGroupedTotpCode(live.code)}
                </Text>
                <Text className="text-xs tabular-nums text-foreground-muted">
                  {m(
                    msg`Refreshes in ${{ seconds: live.remainingSeconds }}s · ${{ digits: scanned.digits }} digits · Tap to copy`,
                  )}
                </Text>
              </Pressable>
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg(
                    "Check that this code matches the site or enter the 6-digit code below to verify before saving.",
                  ),
                )}
              </Text>
              <TextInput
                value={verifyInput}
                onChangeText={setVerifyInput}
                keyboardType="number-pad"
                maxLength={scanned.digits + 2}
                placeholder={m(msg("Optional: type code to verify"))}
                className="rounded-xl border border-border bg-screen px-3 py-2.5 font-mono text-sm text-foreground"
              />
              {verified ? (
                <Text className="text-xs font-t3-medium text-accent">{m(msg("Code matches"))}</Text>
              ) : verifyMismatch ? (
                <Text className="text-xs text-destructive">
                  {m(msg("Code does not match the current 2FA code."))}
                </Text>
              ) : null}
              <View className="flex-row justify-end gap-2">
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Scan again"))}
                  onPress={() => {
                    setScanned(null);
                    setVerifyInput("");
                    setScanError(null);
                  }}
                />
                <Button
                  size="compact"
                  tone="primary"
                  disabled={verifyMismatch}
                  label={m(msg("Use 2FA key"))}
                  onPress={() => onAccept(scanned)}
                />
              </View>
            </View>
          ) : !permission?.granted ? (
            <View className="items-center gap-3 py-6">
              <Text className="text-center text-sm text-foreground-muted">
                {m(msg("Allow camera access to scan a two-step verification QR code."))}
              </Text>
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Enable camera"))}
                onPress={() => void requestPermission()}
              />
            </View>
          ) : (
            <View className="gap-2.5">
              <View className="h-72 overflow-hidden rounded-2xl bg-black">
                <CameraView
                  active
                  barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                  onBarcodeScanned={({ data }) => {
                    const parsed = parseOtpAuthUri(data);
                    if (!parsed) {
                      setScanError(
                        m(msg("That QR code does not contain a valid otpauth:// 2FA key.")),
                      );
                      return;
                    }
                    setScanError(null);
                    setVerifyInput("");
                    setNowMs(Date.now());
                    setScanned(parsed);
                    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                  }}
                  style={StyleSheet.absoluteFill}
                />
              </View>
              <Text className="text-center text-xs text-foreground-muted">
                {m(msg("Point the camera at the authenticator QR code (otpauth://totp/…)."))}
              </Text>
              {scanError ? (
                <Text className="text-center text-xs text-destructive">{scanError}</Text>
              ) : null}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}
