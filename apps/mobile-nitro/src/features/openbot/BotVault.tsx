import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
  OpenBotVaultTwoStepCode,
} from "@t3tools/contracts/openbotVault";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { cameraPermission, QrScanner, requestCameraPermission } from "../../ui/QrScanner.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, copyText } from "../../ui/uikit.ts";
import { OpenBotAppLockSettings, OpenBotLockGate } from "./OpenBotAppLock.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import {
  formatGroupedTotpCode,
  generateTotpCode,
  parseOtpAuthUri,
  type ParsedOtpAuth,
} from "./openbotTwoStep.ts";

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
      <GroupedSection title={m(msg("Vault"))}>
        <View layout={{ gap: 10, padding: 16 }}>
          <VaultContent environmentId={environmentId} />
        </View>
      </GroupedSection>
      <OpenBotAppLockSettings />
    </OpenBotLockGate>
  );
}

function VaultContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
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

  useEffect(() => {
    if (!codesOpen) return;
    let active = true;
    const fetchCodes = async () => {
      const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
        environmentId,
        input: { _tag: "codes" },
      });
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
  }, [codesOpen, environmentId]);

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

  const dismissSecretRequest = async (req: OpenBotVaultSecretRequest) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "dismissSecretRequest", requestId: req.id },
    });
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
  };

  const saveApiKey = async () => {
    if (!keyName.trim() || !keyValue.trim()) return;
    setBusy(true);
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
          agentIds: null,
        },
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
    setAddKind(null);
    setKeyName("");
    setKeyValue("");
    setFormKey((k) => k + 1);
  };

  const saveLogin = async () => {
    if (!loginWebsite.trim() || !loginPassword.trim()) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
    setAddKind(null);
    setLoginWebsite("");
    setLoginUsername("");
    setLoginPassword("");
    setLoginTwoStep("");
    setFormKey((k) => k + 1);
  };

  const handleImportCsv = async () => {
    if (!csvText.trim()) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "importCsv", csv: csvText },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Import CSV")), result, m);
    if (result.value._tag === "imported") {
      alert(
        m(msg("CSV Import")),
        `${m(msg("Imported"))}: ${result.value.imported} · ${m(msg("Skipped"))}: ${result.value.skipped}`,
      );
      setCsvText("");
      setCsvOpen(false);
      setFormKey((k) => k + 1);
    }
  };

  const updateItemAgents = async (
    item: OpenBotVaultItemSummary,
    agents: readonly string[] | null,
  ) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "save", item: buildItemSavePayload(item, { agents }) },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
  };

  const saveLoginTwoStep = async (item: OpenBotVaultItemSummary) => {
    const draft = twoStepDrafts[item.id] ?? { key: "", remove: false };
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Vault")), result, m);
    setTwoStepDrafts((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setFormKey((k) => k + 1);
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

  const connectBitwarden = async () => {
    if (!bwClientId.trim() || !bwClientSecret.trim() || !bwMasterPassword) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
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
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Bitwarden")), result, m);
    setBwMasterPassword("");
    setBwClientSecret("");
    setFormKey((k) => k + 1);
  };

  const connectOnePassword = async () => {
    if (!opToken.trim()) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: { _tag: "onePasswordConnect", serviceAccountToken: opToken.trim() },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("1Password")), result, m);
    setOpToken("");
    setFormKey((k) => k + 1);
  };

  const connectProtonPass = async () => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
      environmentId,
      input: {
        _tag: "protonPassConnect",
        ...(ppKey.trim() ? { key: ppKey.trim() } : {}),
        ...(ppExtraPassword ? { extraPassword: ppExtraPassword } : {}),
      },
    });
    setBusy(false);
    if (result._tag !== "Success") return reportOpenBotFailure(m(msg("Proton Pass")), result, m);
    setPpKey("");
    setPpExtraPassword("");
    setFormKey((k) => k + 1);
  };

  return (
    <View layout={{ gap: 10 }}>
      {snapshot.pendingSecretRequests.length > 0 ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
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
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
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
                    <Button
                      compact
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

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Button
          compact
          tone={codesOpen ? "primary" : "secondary"}
          label={codesOpen ? m(msg("Hide 2FA codes")) : m(msg("2FA Codes"))}
          onPress={() => setCodesOpen((prev) => !prev)}
        />
        {canManage ? (
          <>
            <Button
              compact
              tone={addKind === "apiKey" ? "primary" : "secondary"}
              label={addKind === "apiKey" ? m(msg("Cancel")) : m(msg("Add API key"))}
              onPress={() => setAddKind((prev) => (prev === "apiKey" ? null : "apiKey"))}
            />
            <Button
              compact
              tone={addKind === "login" ? "primary" : "secondary"}
              label={addKind === "login" ? m(msg("Cancel")) : m(msg("Add login"))}
              onPress={() => setAddKind((prev) => (prev === "login" ? null : "login"))}
            />
            <Button
              compact
              tone={csvOpen ? "primary" : "secondary"}
              label={csvOpen ? m(msg("Cancel CSV")) : m(msg("Import CSV"))}
              onPress={() => setCsvOpen((prev) => !prev)}
            />
          </>
        ) : null}
      </View>

      {codesOpen ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("2FA TOTP Codes"))}
          </Text>
          {codesState === null ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("Loading codes…"))}
            </Text>
          ) : codesState.codes.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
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
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1 }}>
                    <Text color={theme.foreground} fontSize={12} numberOfLines={1}>
                      {item ? titleOf(item) : entry.id}
                    </Text>
                    <Text color={theme.foreground} fontSize={16} fontWeight="semibold">
                      {formatTotpCode(entry.code)}
                    </Text>
                  </View>
                  <Text color={theme.secondary} fontSize={12}>
                    {`${remainingSec}s`}
                  </Text>
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Copy"))}
                    onPress={() => void copyText(entry.code)}
                  />
                </View>
              );
            })
          )}
        </View>
      ) : null}

      {addKind === "apiKey" ? (
        <View key={`apikey-${formKey}`} layout={{ gap: 8 }}>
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
          <Button
            compact
            disabled={busy}
            label={m(msg("Save"))}
            onPress={() => void saveApiKey()}
          />
        </View>
      ) : null}

      {addKind === "login" ? (
        <View key={`login-${formKey}`} layout={{ gap: 8 }}>
          {scanTarget?.kind === "new-login" ? (
            <TwoStepQrScannerPanel
              onClose={() => setScanTarget(null)}
              onAccept={(parsed) => {
                setLoginTwoStep(parsed.raw);
                if (!loginWebsite.trim() && parsed.issuer) setLoginWebsite(parsed.issuer);
                if (!loginUsername.trim() && parsed.account) setLoginUsername(parsed.account);
                setFormKey((k) => k + 1);
                setScanTarget(null);
              }}
            />
          ) : null}
          <TextInput
            defaultValue={loginWebsite}
            onTextChanged={(event) => setLoginWebsite(event.text)}
            placeholder={m(msg("Website (e.g. github.com)"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={loginUsername}
            onTextChanged={(event) => setLoginUsername(event.text)}
            placeholder={m(msg("Username or email"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={loginPassword}
            onTextChanged={(event) => setLoginPassword(event.text)}
            placeholder={m(msg("Password"))}
            layout={{ minHeight: 34 }}
          />
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View layout={{ flex: 1 }}>
              <TextInput
                defaultValue={loginTwoStep}
                onTextChanged={(event) => setLoginTwoStep(event.text)}
                placeholder={m(msg("2FA TOTP secret key (optional)"))}
                layout={{ minHeight: 34 }}
              />
            </View>
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("Scan QR"))}
              onPress={() => setScanTarget({ kind: "new-login" })}
            />
          </View>
          <Button
            compact
            tone="primary"
            disabled={busy || !loginWebsite.trim() || !loginPassword.trim()}
            label={m(msg("Save login"))}
            onPress={() => void saveLogin()}
          />
        </View>
      ) : null}

      {csvOpen && canManage ? (
        <View key={`csv-${formKey}`} layout={{ gap: 8 }}>
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Import CSV"))}
          </Text>
          <TextInput
            defaultValue={csvText}
            onTextChanged={(event) => setCsvText(event.text)}
            multiline
            placeholder={m(msg("Paste password CSV (url,username,password,totp)…"))}
            layout={{ minHeight: 84 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !csvText.trim()}
            label={m(msg("Import"))}
            onPress={() => void handleImportCsv()}
          />
        </View>
      ) : null}

      {snapshot.items.length === 0 ? (
        <Text color={theme.secondary} fontSize={14}>
          {m(msg("No items saved in the Vault yet."))}
        </Text>
      ) : null}
      {snapshot.items.map((item) => {
        const expanded = expandedItemId === item.id;
        const twoStepDraft = twoStepDrafts[item.id] ?? { key: "", remove: false };
        const scopedAgents = item.agents ?? null;
        return (
          <View key={item.id} layout={{ gap: 6 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={15} numberOfLines={1}>
                  {titleOf(item)}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {[
                    item.kind,
                    item.kind === "login" && item.hasTwoStep ? "2FA" : null,
                    scopedAgents ? `${scopedAgents.length} ${m(msg("bots"))}` : m(msg("All bots")),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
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
                <>
                  <Button
                    compact
                    tone="secondary"
                    label={expanded ? m(msg("Done")) : m(msg("Manage"))}
                    onPress={() => setExpandedItemId(expanded ? null : item.id)}
                  />
                  <Button
                    compact
                    tone="danger"
                    label={m(msg("Delete"))}
                    onPress={() => void remove(item)}
                  />
                </>
              ) : null}
            </View>
            {item.id in revealed ? (
              <Text color={theme.foreground} fontSize={12}>
                {revealed[item.id]}
              </Text>
            ) : null}
            {expanded && canManage ? (
              <View
                key={`manage-${item.id}-${formKey}`}
                layout={{ gap: 8, padding: 10 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                {item.kind === "login" ? (
                  <View layout={{ gap: 6 }}>
                    <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                      {m(msg("Two-step verification (2FA)"))}
                    </Text>
                    {scanTarget?.kind === "item" && scanTarget.itemId === item.id ? (
                      <TwoStepQrScannerPanel
                        onClose={() => setScanTarget(null)}
                        onAccept={(parsed) => {
                          setTwoStepDrafts((prev) => ({
                            ...prev,
                            [item.id]: { key: parsed.raw, remove: false },
                          }));
                          setFormKey((k) => k + 1);
                          setScanTarget(null);
                        }}
                      />
                    ) : null}
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View layout={{ flex: 1 }}>
                        <TextInput
                          key={`two-step-${item.id}-${formKey}`}
                          defaultValue={twoStepDraft.key}
                          onTextChanged={(event) =>
                            setTwoStepDrafts((prev) => ({
                              ...prev,
                              [item.id]: { key: event.text, remove: false },
                            }))
                          }
                          placeholder={
                            item.hasTwoStep
                              ? m(msg("Replace 2FA TOTP key (optional)"))
                              : m(msg("Add 2FA TOTP key"))
                          }
                          layout={{ minHeight: 34 }}
                        />
                      </View>
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Scan QR"))}
                        onPress={() => setScanTarget({ kind: "item", itemId: item.id })}
                      />
                    </View>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {item.hasTwoStep ? (
                        <Button
                          compact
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
                          compact
                          tone="primary"
                          disabled={busy}
                          label={m(msg("Save 2FA"))}
                          onPress={() => void saveLoginTwoStep(item)}
                        />
                      ) : null}
                    </View>
                  </View>
                ) : null}

                <View layout={{ gap: 6 }}>
                  <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                    {m(msg("Per-bot access scope"))}
                  </Text>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <Button
                      compact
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
                          compact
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

      <View
        key={`bw-${formKey}`}
        layout={{ gap: 6, padding: 10 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <Text color={theme.foreground} fontSize={13} fontWeight="medium">
          {`${m(msg("Bitwarden"))}: ${
            snapshot.bitwarden.connected
              ? m(msg("Connected"))
              : snapshot.bitwarden.connecting
                ? m(msg("Connecting…"))
                : m(msg("Disconnected"))
          }`}
        </Text>
        {snapshot.bitwarden.error ? (
          <Text color={theme.secondary} fontSize={12}>
            {snapshot.bitwarden.error}
          </Text>
        ) : null}
        {canManage ? (
          snapshot.bitwarden.connected ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                compact
                tone="secondary"
                disabled={busy}
                label={m(msg("Refresh"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                    environmentId,
                    input: { _tag: "bitwardenRefresh" },
                  })
                }
              />
              <Button
                compact
                tone="danger"
                disabled={busy}
                label={m(msg("Disconnect"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                    environmentId,
                    input: { _tag: "bitwardenDisconnect" },
                  })
                }
              />
            </View>
          ) : (
            <View layout={{ gap: 6 }}>
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <Button
                  compact
                  tone={bwMode === "api" ? "primary" : "secondary"}
                  label={m(msg("API Key"))}
                  onPress={() => setBwMode("api")}
                />
                <Button
                  compact
                  tone={bwMode === "cli" ? "primary" : "secondary"}
                  label={m(msg("CLI Session"))}
                  onPress={() => setBwMode("cli")}
                />
              </View>
              <TextInput
                defaultValue={bwServerUrl}
                onTextChanged={(event) => setBwServerUrl(event.text)}
                placeholder={m(msg("Server URL (optional, default bitwarden.com)"))}
                layout={{ minHeight: 34 }}
              />
              {bwMode === "cli" ? (
                <>
                  <TextInput
                    defaultValue={bwSessionKey}
                    onTextChanged={(event) => setBwSessionKey(event.text)}
                    placeholder={m(msg("Bitwarden CLI Session Key (BW_SESSION)"))}
                    layout={{ minHeight: 34 }}
                  />
                  <Button
                    compact
                    tone="primary"
                    disabled={busy || !bwSessionKey.trim()}
                    label={m(msg("Connect Bitwarden CLI"))}
                    onPress={() => {
                      setBusy(true);
                      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                        environmentId,
                        input: {
                          _tag: "bitwardenConnectCli",
                          sessionKey: bwSessionKey.trim(),
                          ...(bwServerUrl.trim() ? { serverUrl: bwServerUrl.trim() } : {}),
                        },
                      }).then((res) => {
                        setBusy(false);
                        if (res._tag !== "Success") {
                          reportOpenBotFailure(m(msg("Vault")), res, m);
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
                    defaultValue={bwClientId}
                    onTextChanged={(event) => setBwClientId(event.text)}
                    placeholder={m(msg("API Client ID"))}
                    layout={{ minHeight: 34 }}
                  />
                  <TextInput
                    defaultValue={bwClientSecret}
                    onTextChanged={(event) => setBwClientSecret(event.text)}
                    placeholder={m(msg("API Client Secret"))}
                    layout={{ minHeight: 34 }}
                  />
                  <TextInput
                    defaultValue={bwMasterPassword}
                    onTextChanged={(event) => setBwMasterPassword(event.text)}
                    placeholder={m(msg("Master Password"))}
                    layout={{ minHeight: 34 }}
                  />
                  <Button
                    compact
                    tone="primary"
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

      <View
        key={`op-${formKey}`}
        layout={{ gap: 6, padding: 10 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <Text color={theme.foreground} fontSize={13} fontWeight="medium">
          {`${m(msg("1Password"))}: ${
            snapshot.onePassword?.connected
              ? m(msg("Connected"))
              : snapshot.onePassword?.connecting
                ? m(msg("Connecting…"))
                : snapshot.onePassword?.installingCli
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
        ) : snapshot.onePasswordInstallHint && !snapshot.onePassword?.cliAvailable ? (
          <Text color={theme.secondary} fontSize={12}>
            {`${m(msg("Install 1Password CLI on host:"))} ${snapshot.onePasswordInstallHint}`}
          </Text>
        ) : null}
        {canManage ? (
          snapshot.onePassword?.connected ? (
            <Button
              compact
              tone="danger"
              disabled={busy}
              label={m(msg("Disconnect"))}
              onPress={() =>
                void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                  environmentId,
                  input: { _tag: "onePasswordDisconnect" },
                })
              }
            />
          ) : (
            <View layout={{ gap: 6 }}>
              <TextInput
                defaultValue={opToken}
                onTextChanged={(event) => setOpToken(event.text)}
                placeholder={m(msg("1Password Service Account Token"))}
                layout={{ minHeight: 34 }}
              />
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busy || !opToken.trim()}
                  label={m(msg("Connect 1Password"))}
                  onPress={() => void connectOnePassword()}
                />
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Connect Desktop App"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                      environmentId,
                      input: { _tag: "onePasswordDesktopConnect" },
                    })
                  }
                />
                {snapshot.onePassword?.connecting ? (
                  <Button
                    compact
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Cancel"))}
                    onPress={() =>
                      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                        environmentId,
                        input: { _tag: "onePasswordDesktopCancel" },
                      })
                    }
                  />
                ) : null}
                {snapshot.onePassword?.canInstallCli && !snapshot.onePassword.cliAvailable ? (
                  <Button
                    compact
                    tone="secondary"
                    disabled={snapshot.onePassword.installingCli}
                    label={m(msg("Install 1Password CLI"))}
                    onPress={() =>
                      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                        environmentId,
                        input: { _tag: "onePasswordInstallCli" },
                      })
                    }
                  />
                ) : null}
                <Button
                  compact
                  tone="secondary"
                  disabled={snapshot.onePassword?.installingCli === true}
                  label={m(msg("Check CLI"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                      environmentId,
                      input: { _tag: "onePasswordInstallCheck" },
                    })
                  }
                />
              </View>
            </View>
          )
        ) : null}
      </View>

      <View
        key={`pp-${formKey}`}
        layout={{ gap: 6, padding: 10 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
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
            {!snapshot.protonPass.connected ? (
              <>
                <TextInput
                  defaultValue={ppKey}
                  onTextChanged={(event) => setPpKey(event.text)}
                  placeholder={m(msg("Proton Pass key (optional)"))}
                  layout={{ minHeight: 34 }}
                />
                <TextInput
                  defaultValue={ppExtraPassword}
                  onTextChanged={(event) => setPpExtraPassword(event.text)}
                  placeholder={m(msg("Extra password (optional)"))}
                  layout={{ minHeight: 34 }}
                />
              </>
            ) : null}
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {!snapshot.protonPass.cliAvailable && snapshot.protonPass.canInstallCli ? (
                <Button
                  compact
                  tone="primary"
                  disabled={snapshot.protonPass.installingCli}
                  label={m(msg("Install Proton Pass CLI"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                      environmentId,
                      input: { _tag: "protonPassInstallCli" },
                    })
                  }
                />
              ) : null}
              {!snapshot.protonPass.connected ? (
                <Button
                  compact
                  tone="primary"
                  disabled={busy}
                  label={m(msg("Connect Proton Pass"))}
                  onPress={() => void connectProtonPass()}
                />
              ) : null}
              <Button
                compact
                tone="secondary"
                disabled={busy}
                label={m(msg("Check status"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                    environmentId,
                    input: { _tag: "protonPassStatus" },
                  })
                }
              />
              {snapshot.protonPass.signingIn ? (
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Cancel sign-in"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                      environmentId,
                      input: { _tag: "protonPassCancel" },
                    })
                  }
                />
              ) : null}
              <Button
                compact
                tone="secondary"
                disabled={busy}
                label={m(msg("Save vault"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                    environmentId,
                    input: { _tag: "protonPassConfigure", vaultName: ppVaultName.trim() },
                  })
                }
              />
              {snapshot.protonPass.cliAvailable ? (
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Sync"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
                      environmentId,
                      input: { _tag: "protonPassSync" },
                    })
                  }
                />
              ) : null}
              {snapshot.protonPass.connected || snapshot.protonPass.vaultName ? (
                <Button
                  compact
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Disconnect"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotVaultAction, {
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
    </View>
  );
}

function TwoStepQrScannerPanel({
  onClose,
  onAccept,
}: {
  readonly onClose: () => void;
  readonly onAccept: (parsed: ParsedOtpAuth) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [granted, setGranted] = useState(() => cameraPermission() === "granted");
  const [scanned, setScanned] = useState<ParsedOtpAuth | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [verifyInput, setVerifyInput] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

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

  const enableCamera = async () => {
    const ok = await requestCameraPermission();
    setGranted(ok);
  };

  return (
    <View layout={{ gap: 10, padding: 12 }} style={{ background: theme.subtle, cornerRadius: 12 }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text color={theme.foreground} fontSize={14} fontWeight="semibold">
          {scanned ? m(msg("Verify 2FA code")) : m(msg("Scan 2FA QR code"))}
        </Text>
        <Button compact tone="secondary" label={m(msg("Cancel"))} onPress={onClose} />
      </View>

      {scanned && live ? (
        <View layout={{ gap: 8 }}>
          {scanned.issuer || scanned.account ? (
            <Text color={theme.secondary} fontSize={12}>
              {[scanned.issuer, scanned.account].filter(Boolean).join(" · ")}
            </Text>
          ) : null}
          <View
            layout={{ alignItems: "center", gap: 4, padding: 14 }}
            style={{ background: theme.screen, cornerRadius: 12 }}
          >
            <Text color={theme.foreground} fontSize={28} fontWeight="semibold">
              {formatGroupedTotpCode(live.code)}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {m(
                msg`Refreshes in ${{ seconds: live.remainingSeconds }}s · ${{ digits: scanned.digits }} digits`,
              )}
            </Text>
            <Button
              compact
              tone="secondary"
              label={m(msg("Copy"))}
              onPress={() => void copyText(live.code)}
            />
          </View>
          <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
            {m(
              msg(
                "Check that this code matches the site or enter the 6-digit code below to verify before saving.",
              ),
            )}
          </Text>
          <TextInput
            defaultValue={verifyInput}
            onTextChanged={(event) => setVerifyInput(event.text)}
            placeholder={m(msg("Optional: type code to verify"))}
            layout={{ minHeight: 34 }}
          />
          {verified ? (
            <Text color={theme.primary} fontSize={12} fontWeight="semibold">
              {m(msg("Code matches"))}
            </Text>
          ) : verifyMismatch ? (
            <Text color={theme.danger} fontSize={12}>
              {m(msg("Code does not match the current 2FA code."))}
            </Text>
          ) : null}
          <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={m(msg("Scan again"))}
              onPress={() => {
                setScanned(null);
                setVerifyInput("");
                setScanError(null);
              }}
            />
            <Button
              compact
              tone="primary"
              disabled={verifyMismatch}
              label={m(msg("Use 2FA key"))}
              onPress={() => onAccept(scanned)}
            />
          </View>
        </View>
      ) : !granted ? (
        <View layout={{ alignItems: "center", gap: 8, paddingTop: 12, paddingBottom: 12 }}>
          <Text color={theme.secondary} fontSize={13} textAlign="center" numberOfLines={0}>
            {m(msg("Allow camera access to scan a two-step verification QR code."))}
          </Text>
          <Button
            compact
            tone="primary"
            label={m(msg("Enable camera"))}
            onPress={() => void enableCamera()}
          />
        </View>
      ) : (
        <View layout={{ gap: 8 }}>
          <View
            layout={{ height: 260, overflow: "hidden" }}
            style={{ background: "#000000", cornerRadius: 12 }}
          >
            <QrScanner
              active
              onScan={(data) => {
                const parsed = parseOtpAuthUri(data);
                if (!parsed) {
                  setScanError(m(msg("That QR code does not contain a valid otpauth:// 2FA key.")));
                  return;
                }
                setScanError(null);
                setVerifyInput("");
                setNowMs(Date.now());
                setScanned(parsed);
              }}
              layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
            />
          </View>
          <Text color={theme.secondary} fontSize={12} textAlign="center" numberOfLines={0}>
            {m(msg("Point the camera at the authenticator QR code (otpauth://totp/…)."))}
          </Text>
          {scanError ? (
            <Text color={theme.danger} fontSize={12} textAlign="center" numberOfLines={0}>
              {scanError}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}
