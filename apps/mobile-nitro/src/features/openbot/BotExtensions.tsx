import { useAtomValue } from "@effect/atom-react";
import { type AtomCommandResult, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotAgentExtrasAction } from "@t3tools/contracts/openbotAgentExtras";
import type {
  OpenBotClientComputerAccess,
  OpenBotClientComputerAction,
  OpenBotClientComputerDevice,
  OpenBotClientComputerPlatform,
  OpenBotClientComputerSession,
} from "@t3tools/contracts/openbotClientComputer";
import type {
  OpenBotCatalogPlugin,
  OpenBotExtensionsAction,
  OpenBotExtensionsResult,
  OpenBotExtensionsSnapshot,
  OpenBotHostedSiteVisibility,
  OpenBotNearNetwork,
  OpenBotNearSignRequestKind,
  OpenBotOrgEdition,
  OpenBotOrgRole,
} from "@t3tools/contracts/openbotExtensions";
import {
  DEFAULT_OPENBOT_MCP_SERVER_ACCESS,
  OPENBOT_MCP_ACCESS_ACTIONS,
  OPENBOT_MCP_SERVER_ACCESS_LEVELS,
  type OpenBotMcpAccessAction,
  type OpenBotMcpAccessConnection,
  type OpenBotMcpAccessPermissionAction,
  type OpenBotMcpServerAccess,
  type OpenBotMcpServerAccessLevel,
  type OpenBotMcpServerAccessSnapshot,
} from "@t3tools/contracts/openbotMcpAccess";
import { openBotPluginLink } from "@t3tools/shared/openbotLinks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, copyText } from "../../ui/uikit.ts";
import { Switch } from "../settings/controls.tsx";
import { BotMeet } from "./BotMeet.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type ExtensionsTab =
  | "plugins"
  | "sites"
  | "near"
  | "processes"
  | "orgs"
  | "mcpAccess"
  | "meet"
  | "agentExtras"
  | "clientComputers";

const DEFAULT_MCP_ACTIONS: readonly OpenBotMcpAccessPermissionAction[] = ["tasks"];

const SITE_VISIBILITIES: readonly OpenBotHostedSiteVisibility[] = ["public", "org", "private"];
const NEAR_NETWORKS: readonly OpenBotNearNetwork[] = ["testnet", "mainnet"];
const NEAR_RULE_CAPS = [5, 10, 25, 50, 100] as const;
const NEAR_SIGN_KINDS: readonly OpenBotNearSignRequestKind[] = [
  "transfer",
  "functionCall",
  "signMessage",
];
const ORG_EDITIONS: readonly OpenBotOrgEdition[] = ["personal", "team", "enterprise"];
const ORG_ROLES: readonly OpenBotOrgRole[] = ["owner", "admin", "member", "viewer"];

interface ParsedNearRule {
  readonly domain: string;
  readonly recipients: readonly string[];
  readonly dailyUsd: number;
}

function parseNearRules(raw: readonly unknown[] | undefined): readonly ParsedNearRule[] {
  if (!raw) return [];
  const out: ParsedNearRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const domain = typeof record.domain === "string" ? record.domain : "";
    if (!domain) continue;
    const recipients = Array.isArray(record.recipients)
      ? record.recipients.filter((entry): entry is string => typeof entry === "string")
      : [];
    const dailyUsd = typeof record.dailyUsd === "number" ? record.dailyUsd : 25;
    out.push({ domain, recipients, dailyUsd });
  }
  return out;
}

function parsePositiveNumber(raw: string): number | undefined {
  const value = Number(raw.trim());
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

type DispatchAction = (
  input: OpenBotExtensionsAction,
) => Promise<AtomCommandResult<OpenBotExtensionsResult, unknown>>;

function parseArgsInput(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

function parsePositiveInt(raw: string): number | undefined {
  const value = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

function resolveIncomingPluginSlug(openbot: string | undefined): string | null {
  if (!openbot) return null;
  const parsed = openBotPluginLink(openbot);
  if (parsed) return parsed.slug;
  const match = /^https:\/\/openbot\.run\/plugins\/([^?#]+)$/i.exec(openbot.trim());
  return match?.[1]?.replace(/\/+$/, "") || null;
}

export function BotExtensions({
  environmentId,
  openbot,
}: {
  readonly environmentId: EnvironmentId;
  readonly openbot?: string | undefined;
}) {
  const m = useMessages();

  return (
    <GroupedSection title={m(msg("Extensions & Platform"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <ExtensionsContent environmentId={environmentId} openbot={openbot} />
      </View>
    </GroupedSection>
  );
}

function ExtensionsContent({
  environmentId,
  openbot,
}: {
  readonly environmentId: EnvironmentId;
  readonly openbot?: string | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const incomingPluginSlug = resolveIncomingPluginSlug(openbot);
  const state = useAtomValue(serverEnvironment.openbotExtensions({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const [tab, setTab] = useState<ExtensionsTab>("plugins");

  if (AsyncResult.isFailure(state)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load Extensions & Platform state."))}
      </Text>
    );
  }
  const snapshot = AsyncResult.getOrElse(state, () => null);
  if (!snapshot) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const dispatch: DispatchAction = async (input) => {
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotExtensionsAction, {
      environmentId,
      input,
    });
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Extensions & Platform")), res, m);
    }
    return res;
  };

  const pendingSignCount = snapshot.nearWallet.pendingRequests.filter(
    (req) => req.status === "pending",
  ).length;

  const tabs: ReadonlyArray<{ readonly id: ExtensionsTab; readonly label: string }> = [
    { id: "plugins", label: `${m(msg("Plugins"))} (${snapshot.plugins.length})` },
    { id: "sites", label: `${m(msg("Hosted Sites"))} (${snapshot.sites.length})` },
    {
      id: "near",
      label:
        pendingSignCount > 0
          ? `${m(msg("NEAR Wallet"))} (${pendingSignCount})`
          : m(msg("NEAR Wallet")),
    },
    { id: "processes", label: `${m(msg("Processes"))} (${snapshot.processes.length})` },
    { id: "orgs", label: `${m(msg("Organizations"))} (${snapshot.orgs.length})` },
    { id: "mcpAccess", label: m(msg("MCP Access")) },
    { id: "meet", label: m(msg("Google Meet")) },
    { id: "agentExtras", label: m(msg("Agent Extras & Voice")) },
    { id: "clientComputers", label: m(msg("Client Computers")) },
  ];

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {tabs.map((item) => (
          <Button
            key={item.id}
            compact
            tone={tab === item.id ? "primary" : "secondary"}
            label={item.label}
            onPress={() => setTab(item.id)}
          />
        ))}
      </View>

      {tab === "plugins" ? (
        <PluginsSection
          snapshot={snapshot}
          canManage={canManage}
          dispatch={dispatch}
          incomingSlug={incomingPluginSlug}
        />
      ) : null}
      {tab === "sites" ? (
        <HostedSitesSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "near" ? (
        <NearWalletSection
          environmentId={environmentId}
          snapshot={snapshot}
          canManage={canManage}
          dispatch={dispatch}
        />
      ) : null}
      {tab === "processes" ? (
        <ProcessesSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "orgs" ? (
        <OrganizationsSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "mcpAccess" ? <McpAccessSection environmentId={environmentId} /> : null}
      {tab === "meet" ? <BotMeet environmentId={environmentId} /> : null}
      {tab === "agentExtras" ? <AgentExtrasSection environmentId={environmentId} /> : null}
      {tab === "clientComputers" ? <ClientComputersSection environmentId={environmentId} /> : null}
    </View>
  );
}

function PluginsSection({
  snapshot,
  canManage,
  dispatch,
  incomingSlug,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
  readonly incomingSlug: string | null;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<readonly OpenBotCatalogPlugin[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [slug, setSlug] = useState(incomingSlug ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const fetchedIncomingRef = useRef<string | null>(null);

  const browseCatalog = async () => {
    setBusy(true);
    const res = await dispatch({ _tag: "listCatalog" });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "catalog") {
      setCatalog(res.value.plugins);
    }
  };

  const loadIncomingCatalog = useEffectEvent(() => {
    void browseCatalog();
  });

  useEffect(() => {
    if (!incomingSlug || !canManage || fetchedIncomingRef.current === incomingSlug) return;
    fetchedIncomingRef.current = incomingSlug;
    loadIncomingCatalog();
  }, [incomingSlug, canManage]);

  const incomingInstalled = incomingSlug
    ? (snapshot.plugins.find((p) => p.slug === incomingSlug) ?? null)
    : null;
  const incomingCatalogMatch = incomingSlug
    ? (catalog?.find((p) => p.slug === incomingSlug) ?? null)
    : null;

  const installOrPublish = async (mode: "install" | "publish") => {
    const cleanSlug = slug.trim();
    const cleanName = name.trim();
    if (!cleanSlug || !cleanName) return;
    setBusy(true);
    const res = await dispatch(
      mode === "publish"
        ? {
            _tag: "publishPlugin",
            slug: cleanSlug,
            name: cleanName,
            description: description.trim(),
          }
        : {
            _tag: "installPlugin",
            slug: cleanSlug,
            name: cleanName,
            description: description.trim(),
            source: "local",
          },
    );
    setBusy(false);
    if (res._tag === "Success") {
      setSlug("");
      setName("");
      setDescription("");
      setFormKey((k) => k + 1);
      setAdding(false);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      {incomingSlug ? (
        <View
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg`Plugin link: ${{ slug: incomingSlug }}`)}
          </Text>
          {incomingInstalled ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg`Already installed (${{ name: incomingInstalled.name }})`)}
            </Text>
          ) : incomingCatalogMatch ? (
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={13}>
                  {incomingCatalogMatch.name}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {`${incomingCatalogMatch.category} · v${incomingCatalogMatch.version}`}
                </Text>
              </View>
              <Button
                compact
                tone="primary"
                disabled={busy || !canManage || incomingCatalogMatch.installed}
                label={incomingCatalogMatch.installed ? m(msg("Installed")) : m(msg("Install"))}
                onPress={async () => {
                  setBusy(true);
                  const res = await dispatch({
                    _tag: "installPlugin",
                    slug: incomingCatalogMatch.slug,
                    name: incomingCatalogMatch.name,
                    description: incomingCatalogMatch.description,
                    category: incomingCatalogMatch.category,
                    version: incomingCatalogMatch.version,
                    source: incomingCatalogMatch.source,
                    manifestJson: incomingCatalogMatch.manifestJson,
                    orgId: incomingCatalogMatch.orgId,
                  });
                  setBusy(false);
                  if (res._tag === "Success") {
                    setCatalog((prev) =>
                      prev
                        ? prev.map((entry) =>
                            entry.slug === incomingCatalogMatch.slug
                              ? { ...entry, installed: true }
                              : entry,
                          )
                        : prev,
                    );
                  }
                }}
              />
            </View>
          ) : (
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text color={theme.secondary} fontSize={12} layout={{ flex: 1 }} numberOfLines={0}>
                {catalog === null
                  ? m(msg("Checking relay catalog…"))
                  : m(msg("Not found in relay catalog. You can install it locally."))}
              </Text>
              {canManage ? (
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Install Local"))}
                  onPress={() => {
                    setSlug(incomingSlug);
                    setAdding(true);
                    setFormKey((k) => k + 1);
                  }}
                />
              ) : null}
            </View>
          )}
        </View>
      ) : null}

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          compact
          tone="secondary"
          disabled={busy || !canManage}
          label={m(msg("Browse Relay Catalog"))}
          onPress={() => void browseCatalog()}
        />
        <Button
          compact
          tone="secondary"
          disabled={!canManage}
          label={adding ? m(msg("Cancel")) : m(msg("Install Local"))}
          onPress={() => {
            setAdding((prev) => !prev);
            setFormKey((k) => k + 1);
          }}
        />
      </View>

      {adding ? (
        <View
          key={`plugin-form-${formKey}`}
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <TextInput
            defaultValue={slug}
            onTextChanged={(event) => setSlug(event.text)}
            placeholder={m(msg("Plugin slug"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={name}
            onTextChanged={(event) => setName(event.text)}
            placeholder={m(msg("Display name"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={description}
            onTextChanged={(event) => setDescription(event.text)}
            placeholder={m(msg("Short description"))}
            layout={{ minHeight: 34 }}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="primary"
              disabled={busy || !canManage || !slug.trim() || !name.trim()}
              label={m(msg("Install Local"))}
              onPress={() => void installOrPublish("install")}
            />
            <Button
              compact
              tone="secondary"
              disabled={busy || !canManage || !slug.trim() || !name.trim()}
              label={m(msg("Publish to Relay"))}
              onPress={() => void installOrPublish("publish")}
            />
          </View>
        </View>
      ) : null}

      {snapshot.plugins.length === 0 ? (
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("No plugins installed yet."))}
        </Text>
      ) : (
        snapshot.plugins.map((plugin) => (
          <View
            key={plugin.id}
            layout={{ gap: 6, padding: 12 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                  {plugin.name}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {`${plugin.slug} · v${plugin.version} · ${plugin.source}${plugin.syncedMcpServers && plugin.syncedMcpServers.length > 0 ? ` · ${m(msg("MCP synced"))} (${plugin.syncedMcpServers.length})` : ""}`}
                </Text>
              </View>
              <Button
                compact
                tone={plugin.enabled ? "primary" : "secondary"}
                disabled={busy || !canManage}
                label={plugin.enabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() => {
                  void dispatch({
                    _tag: "setPluginEnabled",
                    id: plugin.id,
                    enabled: !plugin.enabled,
                  });
                }}
              />
            </View>
            {plugin.description ? (
              <Text color={theme.secondary} fontSize={12}>
                {plugin.description}
              </Text>
            ) : null}
            <View layout={{ flexDirection: "row" }}>
              <Button
                compact
                tone="danger"
                disabled={busy || !canManage}
                label={m(msg("Uninstall"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "uninstallPlugin", id: plugin.id });
                  setBusy(false);
                }}
              />
            </View>
          </View>
        ))
      )}

      {catalog !== null ? (
        <View layout={{ gap: 8 }}>
          <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
            {m(msg("Relay Plugin Catalog"))}
          </Text>
          {catalog.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No matching plugins in catalog."))}
            </Text>
          ) : (
            catalog.map((plugin) => (
              <View
                key={plugin.id}
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: 10,
                }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text color={theme.foreground} fontSize={13}>
                    {plugin.name}
                  </Text>
                  <Text color={theme.secondary} fontSize={12}>
                    {`${plugin.category} · v${plugin.version}`}
                  </Text>
                </View>
                <Button
                  compact
                  tone={plugin.installed ? "secondary" : "primary"}
                  disabled={busy || !canManage || plugin.installed}
                  label={plugin.installed ? m(msg("Installed")) : m(msg("Install"))}
                  onPress={async () => {
                    setBusy(true);
                    const res = await dispatch({
                      _tag: "installPlugin",
                      slug: plugin.slug,
                      name: plugin.name,
                      description: plugin.description,
                      category: plugin.category,
                      version: plugin.version,
                      source: plugin.source,
                      manifestJson: plugin.manifestJson,
                      orgId: plugin.orgId,
                    });
                    setBusy(false);
                    if (res._tag === "Success") {
                      setCatalog((prev) =>
                        prev
                          ? prev.map((item) =>
                              item.slug === plugin.slug ? { ...item, installed: true } : item,
                            )
                          : prev,
                      );
                    }
                  }}
                />
              </View>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

function HostedSitesSection({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<OpenBotHostedSiteVisibility>("public");
  const [htmlContent, setHtmlContent] = useState(
    "<!doctype html><html><body><h1>Hello from OpenBot</h1></body></html>",
  );

  const publish = async () => {
    const cleanSlug = slug.trim();
    const cleanTitle = title.trim();
    if (!cleanSlug || !cleanTitle) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "publishSite",
      slug: cleanSlug,
      title: cleanTitle,
      visibility,
      files: [{ path: "index.html", content: htmlContent, encoding: "utf8" }],
    });
    setBusy(false);
    if (res._tag === "Success") {
      setSlug("");
      setTitle("");
      setFormKey((k) => k + 1);
      setAdding(false);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <Button
        compact
        tone="secondary"
        disabled={!canManage}
        label={adding ? m(msg("Cancel")) : m(msg("Publish Site"))}
        onPress={() => {
          setAdding((prev) => !prev);
          setFormKey((k) => k + 1);
        }}
      />

      {adding ? (
        <View
          key={`site-form-${formKey}`}
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <TextInput
            defaultValue={slug}
            onTextChanged={(event) => setSlug(event.text)}
            placeholder={m(msg("Site slug"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={title}
            onTextChanged={(event) => setTitle(event.text)}
            placeholder={m(msg("Site title"))}
            layout={{ minHeight: 34 }}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {SITE_VISIBILITIES.map((option) => (
              <Button
                key={option}
                compact
                tone={visibility === option ? "primary" : "secondary"}
                label={option}
                onPress={() => setVisibility(option)}
              />
            ))}
          </View>
          <TextInput
            defaultValue={htmlContent}
            onTextChanged={(event) => setHtmlContent(event.text)}
            placeholder={m(msg("HTML content for index.html"))}
            multiline
            layout={{ minHeight: 76 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !canManage || !slug.trim() || !title.trim()}
            label={m(msg("Publish"))}
            onPress={() => void publish()}
          />
        </View>
      ) : null}

      {snapshot.sites.length === 0 ? (
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("No hosted sites published yet."))}
        </Text>
      ) : (
        snapshot.sites.map((site) => (
          <View
            key={site.id}
            layout={{ gap: 6, padding: 12 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {site.title}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {`${site.visibility} · ${site.fileCount} ${m(msg("files"))}`}
            </Text>
            {site.url ? (
              <Text color={theme.primaryText} fontSize={12} numberOfLines={1}>
                {site.url}
              </Text>
            ) : null}
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {site.url ? (
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Open"))}
                  onPress={() => openUrl(site.url)}
                />
              ) : null}
              <Button
                compact
                tone="danger"
                disabled={busy || !canManage}
                label={m(msg("Delete"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "deleteSite", slug: site.slug });
                  setBusy(false);
                }}
              />
            </View>
          </View>
        ))
      )}
    </View>
  );
}

function NearWalletSection({
  environmentId,
  snapshot,
  canManage,
  dispatch,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const m = useMessages();
  const theme = useTheme();
  const wallet = snapshot.nearWallet;
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [ruleFormKey, setRuleFormKey] = useState(0);
  const [sigFormKey, setSigFormKey] = useState(0);
  const [signRequestFormKey, setSignRequestFormKey] = useState(0);
  const [networkDraft, setNetworkDraft] = useState<OpenBotNearNetwork | null>(null);
  const [accountIdDraft, setAccountIdDraft] = useState<string | null>(null);
  const [privateKey, setPrivateKey] = useState("");
  const [originAsset, setOriginAsset] = useState("nep141:wrap.near");
  const [destinationAsset, setDestinationAsset] = useState("nep141:usdc.near");
  const [quoteAmount, setQuoteAmount] = useState("1000000000000000000000000");
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState(wallet.dailyBudgetUsd ?? "25");
  const [ruleDomain, setRuleDomain] = useState("");
  const [ruleRecipients, setRuleRecipients] = useState("");
  const [ruleDailyUsd, setRuleDailyUsd] = useState<5 | 10 | 25 | 50 | 100>(25);
  const [depositAssetId, setDepositAssetId] = useState("nep141:usdc.near");
  const [depositAddress, setDepositAddress] = useState<string | null>(null);
  const [sigNonceDraft, setSigNonceDraft] = useState("");
  const [sigDataDraft, setSigDataDraft] = useState("");
  const [signKind, setSignKind] = useState<OpenBotNearSignRequestKind>("transfer");
  const [signReceiverId, setSignReceiverId] = useState("");
  const [signAmountNear, setSignAmountNear] = useState("");
  const [signMethodName, setSignMethodName] = useState("");
  const [signMessage, setSignMessage] = useState("");
  const [signReason, setSignReason] = useState("");
  const isFrozen = wallet.frozen === true || wallet.intentsState === "frozen";
  const [quoteSummary, setQuoteSummary] = useState<string | null>(null);

  const network = networkDraft ?? wallet.network;
  const accountId = accountIdDraft ?? wallet.accountId ?? "";
  const pendingRequests = wallet.pendingRequests.filter((req) => req.status === "pending");
  const parsedRules = parseNearRules(wallet.rules);
  const allAgentsAllowed = wallet.allAgents !== false;
  const allowedAgentIds = wallet.agentIds ?? [];

  const signKindLabel = (kind: OpenBotNearSignRequestKind): string => {
    switch (kind) {
      case "transfer":
        return m(msg("Transfer"));
      case "functionCall":
        return m(msg("Function call"));
      case "signMessage":
        return m(msg("Sign message"));
    }
  };

  const setAgentsPolicy = async (nextAllAgents: boolean, nextAgentIds: readonly string[]) => {
    setBusy(true);
    await dispatch({
      _tag: "nearWalletSetAgents",
      allAgents: nextAllAgents,
      agentIds: [...nextAgentIds],
    });
    setBusy(false);
  };

  const submitSignature = async () => {
    const cleanNonce = (sigNonceDraft.trim() || wallet.signingNonce || "").trim();
    const cleanData = sigDataDraft.trim();
    if (!cleanNonce || !cleanData) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "submitNearSignature",
      nonce: cleanNonce,
      data: cleanData,
    });
    setBusy(false);
    if (res._tag === "Success") {
      setSigNonceDraft("");
      setSigDataDraft("");
      setSigFormKey((k) => k + 1);
    }
  };

  const createSignRequest = async () => {
    const cleanReason = signReason.trim();
    if (!cleanReason) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "requestNearSign",
      kind: signKind,
      ...(signReceiverId.trim() ? { receiverId: signReceiverId.trim() } : {}),
      ...(signAmountNear.trim() ? { amountNear: signAmountNear.trim() } : {}),
      ...(signMethodName.trim() ? { methodName: signMethodName.trim() } : {}),
      ...(signMessage.trim() ? { message: signMessage.trim() } : {}),
      reason: cleanReason,
    });
    setBusy(false);
    if (res._tag === "Success") {
      setSignReceiverId("");
      setSignAmountNear("");
      setSignMethodName("");
      setSignMessage("");
      setSignReason("");
      setSignRequestFormKey((k) => k + 1);
    }
  };

  const runQuote = async (dryRun: boolean) => {
    if (!originAsset.trim() || !destinationAsset.trim() || !quoteAmount.trim()) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "nearIntentsQuote",
      originAsset: originAsset.trim(),
      destinationAsset: destinationAsset.trim(),
      amount: quoteAmount.trim(),
      dryRun,
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "nearQuote") {
      const parts = [
        `${m(msg("Out"))}: ${res.value.amountOut ?? "-"}${res.value.amountOutUsd ? ` ($${res.value.amountOutUsd})` : ""}`,
        ...(res.value.txHash ? [`${m(msg("Tx"))}: ${res.value.txHash}`] : []),
      ];
      setQuoteSummary(parts.join(" · "));
    }
  };

  const saveAccount = async () => {
    const cleanAccount = accountId.trim();
    if (!cleanAccount) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "configureNearWallet",
      network,
      accountId: cleanAccount,
      ...(privateKey.trim() ? { privateKey: privateKey.trim() } : {}),
    });
    setBusy(false);
    if (res._tag === "Success") {
      setPrivateKey("");
      setAccountIdDraft(null);
      setNetworkDraft(null);
      setFormKey((k) => k + 1);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 6, padding: 12 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {wallet.connected
            ? `${wallet.accountId ?? ""} (${wallet.network})`
            : m(msg("Disconnected"))}
        </Text>
        {wallet.connected ? (
          <>
            <Text color={theme.secondary} fontSize={12}>
              {`${m(msg("Balance"))}: ${wallet.balanceNear ? `${wallet.balanceNear} NEAR` : "-"} · ${isFrozen ? m(msg("Frozen")) : m(msg("Active"))}`}
            </Text>
            {wallet.ownerBackupState ? (
              <Text color={theme.secondary} fontSize={12}>
                {`${m(msg("Backup"))}: ${wallet.ownerBackupState}`}
              </Text>
            ) : null}
          </>
        ) : null}
        {wallet.lastTxHash ? (
          <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
            {`${m(msg("Last tx"))}: ${wallet.lastTxHash}`}
          </Text>
        ) : null}
        {wallet.connected ? (
          <View layout={{ gap: 8 }}>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Refresh Balance"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "refreshNearBalance" });
                  setBusy(false);
                }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Verify Backup"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "nearWalletBackup" });
                  setBusy(false);
                }}
              />
              <Button
                compact
                tone={isFrozen ? "primary" : "danger"}
                disabled={busy || !canManage}
                label={isFrozen ? m(msg("Unfreeze Wallet")) : m(msg("Freeze Wallet"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({
                    _tag: isFrozen ? "nearWalletUnfreeze" : "nearWalletFreeze",
                  });
                  setBusy(false);
                }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Renew Grant"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "nearWalletRenewGrant" });
                  setBusy(false);
                }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Sync Policy"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "nearWalletRefresh" });
                  setBusy(false);
                }}
              />
              <Button
                compact
                tone="danger"
                disabled={busy || !canManage}
                label={m(msg("Disconnect"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "disconnectNearWallet" });
                  setBusy(false);
                  setAccountIdDraft(null);
                  setNetworkDraft(null);
                  setFormKey((k) => k + 1);
                }}
              />
            </View>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <TextInput
                defaultValue={dailyBudgetUsd}
                onTextChanged={(event) => setDailyBudgetUsd(event.text)}
                placeholder={m(msg("Daily spending limit (USD)"))}
                layout={{ flex: 1, minHeight: 34 }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage || !dailyBudgetUsd.trim()}
                label={m(msg("Update limit"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({
                    _tag: "nearWalletSetBudget",
                    dailyBudgetUsd: dailyBudgetUsd.trim(),
                  });
                  setBusy(false);
                }}
              />
            </View>
            <View layout={{ gap: 8, paddingTop: 4 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                  {m(msg("Allowed bots"))}
                </Text>
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text color={theme.secondary} fontSize={12}>
                    {m(msg("All bots"))}
                  </Text>
                  <Switch
                    value={allAgentsAllowed}
                    disabled={busy || !canManage}
                    onChange={(checked) => {
                      void setAgentsPolicy(checked, allowedAgentIds);
                    }}
                  />
                </View>
              </View>
              {!allAgentsAllowed && bots.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {bots.map((bot) => {
                    const included = allowedAgentIds.includes(bot.id);
                    return (
                      <Button
                        key={bot.id}
                        compact
                        tone={included ? "primary" : "secondary"}
                        disabled={busy || !canManage}
                        label={bot.name}
                        onPress={() => {
                          const next = included
                            ? allowedAgentIds.filter((id) => id !== bot.id)
                            : [...allowedAgentIds, bot.id];
                          void setAgentsPolicy(false, next);
                        }}
                      />
                    );
                  })}
                </View>
              ) : null}
            </View>
            <View key={`near-rule-${ruleFormKey}`} layout={{ gap: 8, paddingTop: 4 }}>
              <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                {m(msg("Domain spending rules"))}
              </Text>
              {parsedRules.length > 0 ? (
                <View layout={{ gap: 6 }}>
                  {parsedRules.map((rule) => (
                    <View
                      key={rule.domain}
                      layout={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        padding: 8,
                      }}
                      style={{ background: theme.groupedCard, cornerRadius: 8 }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text
                          color={theme.foreground}
                          fontSize={12}
                          fontWeight="medium"
                          numberOfLines={1}
                        >
                          {m(msg`${{ domain: rule.domain }} · $${{ dailyUsd: rule.dailyUsd }}/day`)}
                        </Text>
                        {rule.recipients.length > 0 ? (
                          <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                            {rule.recipients.join(", ")}
                          </Text>
                        ) : null}
                      </View>
                      <Button
                        compact
                        tone="danger"
                        disabled={busy || !canManage}
                        label={m(msg("Remove"))}
                        onPress={async () => {
                          setBusy(true);
                          await dispatch({ _tag: "nearWalletRemoveRule", domain: rule.domain });
                          setBusy(false);
                        }}
                      />
                    </View>
                  ))}
                </View>
              ) : null}
              <TextInput
                defaultValue={ruleDomain}
                onTextChanged={(event) => setRuleDomain(event.text)}
                placeholder={m(msg("Rule domain (e.g. api.example.com)"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={ruleRecipients}
                onTextChanged={(event) => setRuleRecipients(event.text)}
                placeholder={m(msg("Recipients (comma-separated)"))}
                layout={{ minHeight: 34 }}
              />
              <View
                layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}
              >
                {NEAR_RULE_CAPS.map((cap) => (
                  <Button
                    key={cap}
                    compact
                    tone={ruleDailyUsd === cap ? "primary" : "secondary"}
                    disabled={busy || !canManage}
                    label={`$${cap}`}
                    onPress={() => setRuleDailyUsd(cap)}
                  />
                ))}
                <Button
                  compact
                  tone="secondary"
                  disabled={busy || !canManage || !ruleDomain.trim()}
                  label={m(msg("Add rule"))}
                  onPress={async () => {
                    const recipients = ruleRecipients
                      .split(",")
                      .map((entry) => entry.trim())
                      .filter(Boolean);
                    setBusy(true);
                    const res = await dispatch({
                      _tag: "nearWalletSaveRule",
                      domain: ruleDomain.trim(),
                      recipients,
                      dailyUsd: ruleDailyUsd,
                    });
                    setBusy(false);
                    if (res._tag === "Success") {
                      setRuleDomain("");
                      setRuleRecipients("");
                      setRuleFormKey((k) => k + 1);
                    }
                  }}
                />
              </View>
            </View>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <TextInput
                defaultValue={depositAssetId}
                onTextChanged={(event) => setDepositAssetId(event.text)}
                placeholder={m(msg("Deposit asset ID"))}
                layout={{ flex: 1, minHeight: 34 }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage || !depositAssetId.trim()}
                label={m(msg("Deposit address"))}
                onPress={async () => {
                  setBusy(true);
                  const res = await dispatch({
                    _tag: "nearWalletDeposit",
                    assetId: depositAssetId.trim(),
                  });
                  setBusy(false);
                  if (res._tag === "Success" && res.value._tag === "nearDeposit") {
                    setDepositAddress(res.value.address);
                  }
                }}
              />
            </View>
            {depositAddress ? (
              <Text color={theme.secondary} fontSize={12}>
                {`${m(msg("Deposit address"))}: ${depositAddress}`}
              </Text>
            ) : null}
          </View>
        ) : (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TextInput
              defaultValue={dailyBudgetUsd}
              onTextChanged={(event) => setDailyBudgetUsd(event.text)}
              placeholder={m(msg("Daily spending limit (USD)"))}
              layout={{ flex: 1, minHeight: 34 }}
            />
            <Button
              compact
              tone="primary"
              disabled={busy || !canManage || !dailyBudgetUsd.trim()}
              label={m(msg("Create NEAR Wallet"))}
              onPress={async () => {
                setBusy(true);
                await dispatch({
                  _tag: "nearWalletCreate",
                  dailyBudgetUsd: dailyBudgetUsd.trim(),
                  passkey: "keep",
                });
                setBusy(false);
              }}
            />
          </View>
        )}
        {wallet.signing || wallet.signingPageUrl || wallet.signingNonce ? (
          <View key={`near-sig-${sigFormKey}`} layout={{ gap: 8, paddingTop: 4 }}>
            <Text color={theme.foreground} fontSize={12} fontWeight="medium">
              {wallet.signing?.action
                ? m(msg`Pending Passkey Signature (${{ action: wallet.signing.action }})`)
                : m(msg("Pending Passkey Signature"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {wallet.signingPageUrl ? (
                <Button
                  compact
                  tone="primary"
                  label={m(msg("Open signing page"))}
                  onPress={() => openUrl(wallet.signingPageUrl!)}
                />
              ) : (
                <Button
                  compact
                  tone="primary"
                  disabled={busy || !canManage}
                  label={m(msg("Open signing page"))}
                  onPress={async () => {
                    setBusy(true);
                    await dispatch({ _tag: "nearWalletOpenSigning" });
                    setBusy(false);
                  }}
                />
              )}
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Cancel signing"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "nearWalletCancelSigning" });
                  setBusy(false);
                }}
              />
            </View>
            <TextInput
              defaultValue={sigNonceDraft}
              onTextChanged={(event) => setSigNonceDraft(event.text)}
              placeholder={wallet.signingNonce ?? m(msg("Signature nonce"))}
              layout={{ minHeight: 34 }}
            />
            <TextInput
              defaultValue={sigDataDraft}
              onTextChanged={(event) => setSigDataDraft(event.text)}
              placeholder={m(msg("Signed payload data"))}
              layout={{ minHeight: 34 }}
            />
            <Button
              compact
              tone="primary"
              disabled={
                busy ||
                !canManage ||
                !(sigNonceDraft.trim() || wallet.signingNonce) ||
                !sigDataDraft.trim()
              }
              label={m(msg("Submit Signature"))}
              onPress={() => void submitSignature()}
            />
          </View>
        ) : null}
      </View>

      {pendingRequests.length > 0 ? (
        <View
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.dangerBackground, cornerRadius: 10 }}
        >
          <Text color={theme.danger} fontSize={13} fontWeight="semibold">
            {`${m(msg("Pending Sign Requests"))} (${pendingRequests.length})`}
          </Text>
          {pendingRequests.map((req) => (
            <View
              key={req.id}
              layout={{ gap: 6, padding: 10 }}
              style={{ background: theme.groupedCard, cornerRadius: 8 }}
            >
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {`${req.kind}${req.receiverId ? ` · ${req.receiverId}` : ""}${req.amountNear ? ` · ${req.amountNear} NEAR` : ""}`}
              </Text>
              <Text color={theme.secondary} fontSize={12}>
                {req.reason}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busy || !canManage}
                  label={m(msg("Approve"))}
                  onPress={async () => {
                    setBusy(true);
                    await dispatch({
                      _tag: "respondNearSignRequest",
                      requestId: req.id,
                      approved: true,
                    });
                    setBusy(false);
                  }}
                />
                <Button
                  compact
                  tone="danger"
                  disabled={busy || !canManage}
                  label={m(msg("Reject"))}
                  onPress={async () => {
                    setBusy(true);
                    await dispatch({
                      _tag: "respondNearSignRequest",
                      requestId: req.id,
                      approved: false,
                    });
                    setBusy(false);
                  }}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <View
        key={`near-sign-req-${signRequestFormKey}`}
        layout={{ gap: 8, padding: 12 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Create Sign / Payment Request"))}
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {NEAR_SIGN_KINDS.map((kind) => (
            <Button
              key={kind}
              compact
              tone={signKind === kind ? "primary" : "secondary"}
              label={signKindLabel(kind)}
              onPress={() => setSignKind(kind)}
            />
          ))}
        </View>
        {signKind !== "signMessage" ? (
          <TextInput
            defaultValue={signReceiverId}
            onTextChanged={(event) => setSignReceiverId(event.text)}
            placeholder={m(msg("Receiver account ID"))}
            layout={{ minHeight: 34 }}
          />
        ) : (
          <TextInput
            defaultValue={signMessage}
            onTextChanged={(event) => setSignMessage(event.text)}
            placeholder={m(msg("Message to sign"))}
            layout={{ minHeight: 34 }}
          />
        )}
        {signKind === "transfer" ? (
          <TextInput
            defaultValue={signAmountNear}
            onTextChanged={(event) => setSignAmountNear(event.text)}
            placeholder={m(msg("Amount (NEAR)"))}
            layout={{ minHeight: 34 }}
          />
        ) : signKind === "functionCall" ? (
          <TextInput
            defaultValue={signMethodName}
            onTextChanged={(event) => setSignMethodName(event.text)}
            placeholder={m(msg("Method name"))}
            layout={{ minHeight: 34 }}
          />
        ) : null}
        <TextInput
          defaultValue={signReason}
          onTextChanged={(event) => setSignReason(event.text)}
          placeholder={m(msg("Reason for payment or signature"))}
          layout={{ minHeight: 34 }}
        />
        <Button
          compact
          tone="secondary"
          disabled={busy || !canManage || !signReason.trim()}
          label={m(msg("Request Approval"))}
          onPress={() => void createSignRequest()}
        />
      </View>

      <View
        key={`near-form-${formKey}`}
        layout={{ gap: 8, padding: 12 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {wallet.connected ? m(msg("Update NEAR Account")) : m(msg("Connect NEAR Account"))}
        </Text>
        <View layout={{ flexDirection: "row", gap: 6 }}>
          {NEAR_NETWORKS.map((net) => (
            <Button
              key={net}
              compact
              tone={network === net ? "primary" : "secondary"}
              label={net}
              onPress={() => setNetworkDraft(net)}
            />
          ))}
        </View>
        <TextInput
          defaultValue={accountId}
          onTextChanged={(event) => setAccountIdDraft(event.text)}
          placeholder={m(msg("Account ID (e.g. alice.testnet)"))}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          defaultValue={privateKey}
          onTextChanged={(event) => setPrivateKey(event.text)}
          placeholder={m(msg("Private key (optional)"))}
          layout={{ minHeight: 34 }}
        />
        <Button
          compact
          tone="primary"
          disabled={busy || !canManage || !accountId.trim()}
          label={m(msg("Save NEAR Account"))}
          onPress={() => void saveAccount()}
        />
      </View>

      <View layout={{ gap: 8, padding: 12 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("NEAR Intents Quote & Swap"))}
        </Text>
        <TextInput
          defaultValue={originAsset}
          onTextChanged={(event) => setOriginAsset(event.text)}
          placeholder={m(msg("Origin asset"))}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          defaultValue={destinationAsset}
          onTextChanged={(event) => setDestinationAsset(event.text)}
          placeholder={m(msg("Destination asset"))}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          defaultValue={quoteAmount}
          onTextChanged={(event) => setQuoteAmount(event.text)}
          placeholder={m(msg("Amount (atomic)"))}
          layout={{ minHeight: 34 }}
        />
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
            tone="secondary"
            disabled={busy || !canManage}
            label={m(msg("Get Quote"))}
            onPress={() => void runQuote(true)}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !canManage || !wallet.connected}
            label={m(msg("Execute Swap"))}
            onPress={() => void runQuote(false)}
          />
        </View>
        {quoteSummary ? (
          <Text color={theme.secondary} fontSize={12}>
            {quoteSummary}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ProcessesSection({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [cwd, setCwd] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [logsById, setLogsById] = useState<Readonly<Record<string, readonly string[]>>>({});

  const startProc = async () => {
    const cleanName = name.trim();
    const cleanCommand = command.trim();
    if (!cleanName || !cleanCommand) return;
    setBusy(true);
    const args = parseArgsInput(argsText);
    const res = await dispatch({
      _tag: "startProcess",
      name: cleanName,
      command: cleanCommand,
      ...(args.length > 0 ? { args } : {}),
      ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
    });
    setBusy(false);
    if (res._tag === "Success") {
      setName("");
      setCommand("");
      setArgsText("");
      setCwd("");
      setFormKey((k) => k + 1);
      setAdding(false);
    }
  };

  const fetchLogs = async (id: string) => {
    setBusy(true);
    const res = await dispatch({ _tag: "readProcessLogs", id, tail: 100 });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "processLogs") {
      const nextLogs = res.value.logs;
      setLogsById((prev) => ({ ...prev, [id]: nextLogs }));
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <Button
        compact
        tone="secondary"
        disabled={!canManage}
        label={adding ? m(msg("Cancel")) : m(msg("Start Process"))}
        onPress={() => {
          setAdding((prev) => !prev);
          setFormKey((k) => k + 1);
        }}
      />

      {adding ? (
        <View
          key={`proc-form-${formKey}`}
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <TextInput
            defaultValue={name}
            onTextChanged={(event) => setName(event.text)}
            placeholder={m(msg("Process name"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={command}
            onTextChanged={(event) => setCommand(event.text)}
            placeholder={m(msg("Command (e.g. node)"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={argsText}
            onTextChanged={(event) => setArgsText(event.text)}
            placeholder={m(msg("Arguments (space-separated)"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={cwd}
            onTextChanged={(event) => setCwd(event.text)}
            placeholder={m(msg("Working directory (optional)"))}
            layout={{ minHeight: 34 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !canManage || !name.trim() || !command.trim()}
            label={m(msg("Start"))}
            onPress={() => void startProc()}
          />
        </View>
      ) : null}

      {snapshot.processes.length === 0 ? (
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("No supervised background processes."))}
        </Text>
      ) : (
        snapshot.processes.map((proc) => {
          const isOpen = expandedId === proc.id;
          const lines = logsById[proc.id] ?? proc.recentLogs;
          return (
            <View
              key={proc.id}
              layout={{ gap: 8, padding: 12 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View layout={{ gap: 2 }}>
                <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                  {`${proc.name} · ${proc.status}${proc.pid !== null ? ` (PID ${proc.pid})` : ""}`}
                </Text>
                <Text color={theme.secondary} fontSize={12} numberOfLines={2}>
                  {[proc.command, ...proc.args].join(" ")}
                </Text>
              </View>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={isOpen ? m(msg("Hide Logs")) : m(msg("Logs"))}
                  onPress={() => {
                    if (isOpen) {
                      setExpandedId(null);
                    } else {
                      setExpandedId(proc.id);
                      void fetchLogs(proc.id);
                    }
                  }}
                />
                {proc.status === "running" ? (
                  <Button
                    compact
                    tone="danger"
                    disabled={busy || !canManage}
                    label={m(msg("Stop"))}
                    onPress={async () => {
                      setBusy(true);
                      await dispatch({ _tag: "stopProcess", id: proc.id });
                      setBusy(false);
                    }}
                  />
                ) : null}
                <Button
                  compact
                  tone="danger"
                  disabled={busy || !canManage}
                  label={m(msg("Remove"))}
                  onPress={async () => {
                    setBusy(true);
                    await dispatch({ _tag: "removeProcess", id: proc.id });
                    setBusy(false);
                    if (expandedId === proc.id) setExpandedId(null);
                  }}
                />
              </View>
              {isOpen ? (
                <View
                  layout={{ gap: 6, padding: 10 }}
                  style={{ background: theme.codeBackground, cornerRadius: 8 }}
                >
                  <Button
                    compact
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Refresh"))}
                    onPress={() => void fetchLogs(proc.id)}
                  />
                  <Text color={theme.foreground} fontSize={12}>
                    {lines.length > 0 ? lines.join("\n") : m(msg("No output yet."))}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        })
      )}
    </View>
  );
}

function OrganizationsSection({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [edition, setEdition] = useState<OpenBotOrgEdition>("team");
  const [seatLimit, setSeatLimit] = useState("10");

  const [memberOrgId, setMemberOrgId] = useState<string | null>(null);
  const [memberFormKey, setMemberFormKey] = useState(0);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<OpenBotOrgRole>("member");

  const createOrg = async () => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const parsedSeats = parsePositiveInt(seatLimit);
    setBusy(true);
    const res = await dispatch({
      _tag: "createOrg",
      name: cleanName,
      ...(slug.trim() ? { slug: slug.trim() } : {}),
      edition,
      ...(parsedSeats !== undefined ? { seatLimit: parsedSeats } : {}),
    });
    setBusy(false);
    if (res._tag === "Success") {
      setName("");
      setSlug("");
      setFormKey((k) => k + 1);
      setCreating(false);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <Text color={theme.secondary} fontSize={12}>
        {snapshot.relayUrl ? `${m(msg("Relay"))}: ${snapshot.relayUrl}` : m(msg("Local mode"))}
      </Text>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          compact
          tone="secondary"
          disabled={busy || !canManage}
          label={m(msg("Refresh"))}
          onPress={async () => {
            setBusy(true);
            await dispatch({ _tag: "listOrgs" });
            setBusy(false);
          }}
        />
        <Button
          compact
          tone="secondary"
          disabled={!canManage}
          label={creating ? m(msg("Cancel")) : m(msg("Create Organization"))}
          onPress={() => {
            setCreating((prev) => !prev);
            setFormKey((k) => k + 1);
          }}
        />
      </View>

      {creating ? (
        <View
          key={`org-form-${formKey}`}
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <TextInput
            defaultValue={name}
            onTextChanged={(event) => setName(event.text)}
            placeholder={m(msg("Organization name"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={slug}
            onTextChanged={(event) => setSlug(event.text)}
            placeholder={m(msg("Slug (optional)"))}
            layout={{ minHeight: 34 }}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {ORG_EDITIONS.map((item) => (
              <Button
                key={item}
                compact
                tone={edition === item ? "primary" : "secondary"}
                label={item}
                onPress={() => setEdition(item)}
              />
            ))}
          </View>
          <TextInput
            defaultValue={seatLimit}
            onTextChanged={(event) => setSeatLimit(event.text)}
            placeholder={m(msg("Seat limit"))}
            layout={{ minHeight: 34 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !canManage || !name.trim()}
            label={m(msg("Create"))}
            onPress={() => void createOrg()}
          />
        </View>
      ) : null}

      {snapshot.orgs.length === 0 ? (
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("No organizations configured yet."))}
        </Text>
      ) : (
        snapshot.orgs.map((org) => (
          <View
            key={org.id}
            layout={{ gap: 8, padding: 12 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <View layout={{ gap: 2 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {org.name}
              </Text>
              <Text color={theme.secondary} fontSize={12}>
                {`${org.edition} · ${org.memberCount} / ${org.seatLimit} ${m(msg("seats"))}`}
              </Text>
            </View>
            <Button
              compact
              tone="secondary"
              disabled={!canManage}
              label={memberOrgId === org.id ? m(msg("Cancel")) : m(msg("Add Member"))}
              onPress={() => {
                setMemberOrgId(memberOrgId === org.id ? null : org.id);
                setMemberEmail("");
                setMemberRole("member");
                setMemberFormKey((k) => k + 1);
              }}
            />

            {memberOrgId === org.id ? (
              <View
                key={`member-form-${memberFormKey}`}
                layout={{ gap: 8, padding: 10 }}
                style={{ background: theme.groupedCard, cornerRadius: 8 }}
              >
                <TextInput
                  defaultValue={memberEmail}
                  onTextChanged={(event) => setMemberEmail(event.text)}
                  placeholder={m(msg("Email or user ID"))}
                  layout={{ minHeight: 34 }}
                />
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {ORG_ROLES.map((item) => (
                    <Button
                      key={item}
                      compact
                      tone={memberRole === item ? "primary" : "secondary"}
                      label={item}
                      onPress={() => setMemberRole(item)}
                    />
                  ))}
                </View>
                <Button
                  compact
                  tone="primary"
                  disabled={busy || !canManage || !memberEmail.trim()}
                  label={m(msg("Add"))}
                  onPress={async () => {
                    setBusy(true);
                    const res = await dispatch({
                      _tag: "addOrgMember",
                      orgId: org.id,
                      email: memberEmail.trim(),
                      role: memberRole,
                    });
                    setBusy(false);
                    if (res._tag === "Success") {
                      setMemberEmail("");
                      setMemberOrgId(null);
                      setMemberFormKey((k) => k + 1);
                    }
                  }}
                />
              </View>
            ) : null}

            {org.members.map((member) => (
              <View
                key={member.id}
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text color={theme.foreground} fontSize={13} numberOfLines={1}>
                    {member.displayName || member.email}
                  </Text>
                  <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
                    {`${member.email} · ${member.role}`}
                  </Text>
                </View>
                <Button
                  compact
                  tone="danger"
                  disabled={busy || !canManage}
                  label={m(msg("Remove"))}
                  onPress={async () => {
                    setBusy(true);
                    await dispatch({
                      _tag: "removeOrgMember",
                      orgId: org.id,
                      memberId: member.id,
                    });
                    setBusy(false);
                  }}
                />
              </View>
            ))}
          </View>
        ))
      )}
    </View>
  );
}

interface CreatedMcpKeyBanner {
  readonly name: string;
  readonly connection: OpenBotMcpAccessConnection | null;
  readonly config: string | null;
}

function platformLabel(platform: OpenBotClientComputerPlatform): string {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
  }
}

function accessModeLabel(access: OpenBotClientComputerAccess, m: MessageResolver): string {
  switch (access) {
    case "ask":
      return m(msg("Ask before running"));
    case "full":
      return m(msg("Full access"));
  }
}

function McpAccessSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const stateResult = useAtomValue(
    serverEnvironment.openbotMcpAccess({ environmentId, input: {} }),
  );
  const configuredMcpServers = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => Object.keys(settings?.mcpServers ?? {}),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotMcpAccessAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const [expandedStdioGrant, setExpandedStdioGrant] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [keyName, setKeyName] = useState("");
  const [selectedActions, setSelectedActions] =
    useState<readonly OpenBotMcpAccessPermissionAction[]>(DEFAULT_MCP_ACTIONS);
  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [createdKey, setCreatedKey] = useState<CreatedMcpKeyBanner | null>(null);
  const [editingKeyName, setEditingKeyName] = useState<string | null>(null);
  const [editFormKey, setEditFormKey] = useState(0);
  const [editActions, setEditActions] = useState<readonly OpenBotMcpAccessPermissionAction[]>([]);
  const [editAgentIds, setEditAgentIds] = useState<readonly string[]>([]);
  const [editRunsPerHour, setEditRunsPerHour] = useState("");
  const [editMaxConcurrent, setEditMaxConcurrent] = useState("");
  const [editBudgetUsd, setEditBudgetUsd] = useState("");

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load MCP Access status."))}
      </Text>
    );
  }
  const state = AsyncResult.getOrElse(stateResult, () => null);
  if (!state) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading MCP Access…"))}
      </Text>
    );
  }

  const availableActions = state.actions.length > 0 ? state.actions : OPENBOT_MCP_ACCESS_ACTIONS;

  const dispatch = async (input: OpenBotMcpAccessAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMcpAccessAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("MCP Access")), res, m);
    }
    return res;
  };

  const copyValue = (target: string, value: string) => {
    copyText(value);
    setCopiedTarget(target);
  };

  const stdioConfigJsonFor = (grantName: string, keyPreview: string) =>
    JSON.stringify(
      {
        mcpServers: {
          [grantName]: {
            command: "npx",
            args: [
              "-y",
              "mcp-remote",
              state.endpointUrl ?? "http://localhost:3773/mcp",
              "--header",
              `Authorization: Bearer ${keyPreview}`,
            ],
          },
        },
      },
      null,
      2,
    );

  const toggleAction = (action: OpenBotMcpAccessPermissionAction) => {
    setSelectedActions((prev) =>
      prev.includes(action) ? prev.filter((item) => item !== action) : [...prev, action],
    );
  };

  const toggleAgent = (agentId: string) => {
    setSelectedAgentIds((prev) =>
      prev.includes(agentId) ? prev.filter((item) => item !== agentId) : [...prev, agentId],
    );
  };

  const toggleEditAction = (action: OpenBotMcpAccessPermissionAction) => {
    setEditActions((prev) =>
      prev.includes(action) ? prev.filter((item) => item !== action) : [...prev, action],
    );
  };

  const toggleEditAgent = (agentId: string) => {
    setEditAgentIds((prev) =>
      prev.includes(agentId) ? prev.filter((item) => item !== agentId) : [...prev, agentId],
    );
  };

  const beginEditKey = (grant: (typeof state.grants)[number]) => {
    if (editingKeyName === grant.name) {
      setEditingKeyName(null);
      return;
    }
    setEditingKeyName(grant.name);
    setEditActions([...grant.actions]);
    setEditAgentIds([...grant.agentIds]);
    setEditRunsPerHour(String(grant.runsPerHour));
    setEditMaxConcurrent(grant.maxConcurrent != null ? String(grant.maxConcurrent) : "");
    setEditBudgetUsd(grant.budgetUsd != null ? String(grant.budgetUsd) : "");
    setEditFormKey((k) => k + 1);
  };

  const editRunsPerHourParsed = editRunsPerHour.trim()
    ? parsePositiveInt(editRunsPerHour)
    : undefined;
  const editMaxConcurrentParsed = editMaxConcurrent.trim()
    ? parsePositiveInt(editMaxConcurrent)
    : undefined;
  const editBudgetUsdParsed = editBudgetUsd.trim() ? parsePositiveNumber(editBudgetUsd) : undefined;
  const editFieldsValid =
    editActions.length > 0 &&
    (editRunsPerHour.trim() === "" || editRunsPerHourParsed !== undefined) &&
    (editMaxConcurrent.trim() === "" || editMaxConcurrentParsed !== undefined) &&
    (editBudgetUsd.trim() === "" || editBudgetUsdParsed !== undefined);

  const handleUpdateKey = async (grant: (typeof state.grants)[number]) => {
    if (!editFieldsValid) return;
    const res = await dispatch({
      _tag: "updateKey",
      name: grant.name,
      agentIds: [...editAgentIds],
      actions: [...editActions],
      resourceIds: [...grant.resourceIds],
      ...(editRunsPerHourParsed !== undefined ? { runsPerHour: editRunsPerHourParsed } : {}),
      maxConcurrent: editMaxConcurrent.trim() ? (editMaxConcurrentParsed ?? null) : null,
      budgetUsd: editBudgetUsd.trim() ? (editBudgetUsdParsed ?? null) : null,
    });
    if (res._tag === "Success") {
      setEditingKeyName(null);
    }
  };

  const handleCreateKey = async () => {
    const cleanName = keyName.trim();
    if (!cleanName || selectedActions.length === 0) return;
    const res = await dispatch({
      _tag: "createKey",
      name: cleanName,
      agentIds: [...selectedAgentIds],
      actions: [...selectedActions],
    });
    if (res._tag === "Success" && res.value._tag === "keyCreated") {
      setCreatedKey({
        name: cleanName,
        connection: res.value.connection,
        config: res.value.config,
      });
      setKeyName("");
      setSelectedActions(DEFAULT_MCP_ACTIONS);
      setSelectedAgentIds([]);
      setFormKey((k) => k + 1);
      setCreating(false);
    }
  };

  const handleRevokeKey = async (name: string) => {
    const confirmed = await confirmAlert({
      title: m(msg("Revoke API key?")),
      message: name,
      confirmTitle: m(msg("Revoke")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch({ _tag: "revokeKey", name });
  };

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 8, padding: 12 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View layout={{ flex: 1, gap: 4 }}>
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Enable MCP Access"))}
            </Text>
            <View layout={{ flexDirection: "row" }}>
              <View
                layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                style={{
                  background: state.running ? theme.primary : theme.groupedCard,
                  cornerRadius: 10,
                }}
              >
                <Text
                  fontSize={11}
                  fontWeight="medium"
                  color={state.running ? theme.primaryForeground : theme.secondary}
                >
                  {state.running ? m(msg("Running")) : m(msg("Stopped"))}
                </Text>
              </View>
            </View>
          </View>
          <Switch
            value={state.enabled}
            disabled={busy || !canManage}
            onChange={(enabled) => {
              void dispatch({ _tag: "setEnabled", enabled });
            }}
          />
        </View>

        {state.endpointUrl ? (
          <Pressable
            onPress={() => copyValue("endpoint", state.endpointUrl!)}
            layout={{ gap: 4, padding: 10 }}
            style={{ background: theme.groupedCard, cornerRadius: 8 }}
          >
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                {m(msg("Endpoint URL"))}
              </Text>
              <Text color={theme.primaryText} fontSize={12}>
                {copiedTarget === "endpoint" ? m(msg("Copied")) : m(msg("Tap to copy"))}
              </Text>
            </View>
            <Text color={theme.foreground} fontSize={12} numberOfLines={2}>
              {state.endpointUrl}
            </Text>
          </Pressable>
        ) : (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Enable MCP Access to expose an endpoint URL."))}
          </Text>
        )}
      </View>

      {createdKey ? (
        <View
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtleStrong, cornerRadius: 10 }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg`API key created for ${{ name: createdKey.name }}`)}
          </Text>
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Copy this secret now. It will not be shown again."))}
          </Text>
          {createdKey.connection?.apiKey ? (
            <View
              layout={{ padding: 8 }}
              style={{ background: theme.codeBackground, cornerRadius: 8 }}
            >
              <Text color={theme.foreground} fontSize={12}>
                {createdKey.connection.apiKey}
              </Text>
            </View>
          ) : null}
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {createdKey.connection?.apiKey ? (
              <Button
                compact
                tone="primary"
                label={copiedTarget === "apiKey" ? m(msg("Copied")) : m(msg("Copy API key"))}
                onPress={() => copyValue("apiKey", createdKey.connection!.apiKey)}
              />
            ) : null}
            {createdKey.config ? (
              <Button
                compact
                tone="secondary"
                label={copiedTarget === "config" ? m(msg("Copied")) : m(msg("Copy config"))}
                onPress={() => copyValue("config", createdKey.config!)}
              />
            ) : null}
            <Button
              compact
              tone="secondary"
              label={m(msg("Dismiss"))}
              onPress={() => setCreatedKey(null)}
            />
          </View>
        </View>
      ) : null}

      <Button
        compact
        tone="secondary"
        disabled={!canManage}
        label={creating ? m(msg("Cancel")) : m(msg("Create API key"))}
        onPress={() => {
          setCreating((prev) => !prev);
          setFormKey((k) => k + 1);
        }}
      />

      {creating ? (
        <View
          key={`mcp-key-form-${formKey}`}
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <TextInput
            defaultValue={keyName}
            onTextChanged={(event) => setKeyName(event.text)}
            placeholder={m(msg("Key name"))}
            layout={{ minHeight: 34 }}
          />
          <Text color={theme.secondary} fontSize={12} fontWeight="medium">
            {m(msg("Permissions"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {availableActions.map((action) => (
              <Button
                key={action}
                compact
                tone={selectedActions.includes(action) ? "primary" : "secondary"}
                label={action}
                onPress={() => toggleAction(action)}
              />
            ))}
          </View>
          {state.agents.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                {m(msg("Authorized bots (select at least one)"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {state.agents.map((agent) => (
                  <Button
                    key={agent.id}
                    compact
                    tone={selectedAgentIds.includes(agent.id) ? "primary" : "secondary"}
                    label={agent.name}
                    onPress={() => toggleAgent(agent.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}
          <Button
            compact
            tone="primary"
            disabled={
              busy ||
              !canManage ||
              !keyName.trim() ||
              selectedActions.length === 0 ||
              (state.agents.length > 0 && selectedAgentIds.length === 0)
            }
            label={m(msg("Create key"))}
            onPress={() => void handleCreateKey()}
          />
        </View>
      ) : null}

      <View layout={{ gap: 8 }}>
        <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
          {`${m(msg("API Keys"))} (${state.grants.length})`}
        </Text>
        {state.grants.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No API keys created yet."))}
          </Text>
        ) : (
          state.grants.map((grant) => {
            const stdioJson = stdioConfigJsonFor(grant.name, grant.keyPreview);
            const showStdio = expandedStdioGrant === grant.name;
            return (
              <View
                key={grant.name}
                layout={{ gap: 6, padding: 12 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                  {grant.name}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {`${grant.keyPreview} · ${grant.actions.join(", ")}`}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {m(msg`${{ used: grant.used }} / ${{ limit: grant.runsPerHour }} runs per hour`)}
                </Text>
                {state.endpointUrl ? (
                  <View
                    layout={{ gap: 2, padding: 8 }}
                    style={{ background: theme.groupedCard, cornerRadius: 8 }}
                  >
                    <Text color={theme.secondary} fontSize={11} fontWeight="medium">
                      {m(msg("Endpoint URL"))}
                    </Text>
                    <Text color={theme.foreground} fontSize={11} numberOfLines={2}>
                      {state.endpointUrl}
                    </Text>
                  </View>
                ) : null}
                {showStdio ? (
                  <View
                    layout={{ padding: 8 }}
                    style={{ background: theme.codeBackground, cornerRadius: 8 }}
                  >
                    <Text color={theme.foreground} fontSize={11}>
                      {stdioJson}
                    </Text>
                  </View>
                ) : null}
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {state.endpointUrl ? (
                    <Button
                      compact
                      tone="secondary"
                      label={
                        copiedTarget === `url:${grant.name}` ? m(msg("Copied")) : m(msg("Copy URL"))
                      }
                      onPress={() => copyValue(`url:${grant.name}`, state.endpointUrl!)}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="secondary"
                    label={
                      copiedTarget === `stdio:${grant.name}`
                        ? m(msg("Copied"))
                        : m(msg("Copy stdio JSON"))
                    }
                    onPress={() => copyValue(`stdio:${grant.name}`, stdioJson)}
                  />
                  <Button
                    compact
                    tone="secondary"
                    label={showStdio ? m(msg("Hide JSON")) : m(msg("View JSON"))}
                    onPress={() => setExpandedStdioGrant(showStdio ? null : grant.name)}
                  />
                  {canManage ? (
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={editingKeyName === grant.name ? m(msg("Cancel")) : m(msg("Edit"))}
                      onPress={() => beginEditKey(grant)}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="danger"
                    disabled={busy || !canManage}
                    label={m(msg("Revoke"))}
                    onPress={() => void handleRevokeKey(grant.name)}
                  />
                </View>
                {editingKeyName === grant.name ? (
                  <View
                    key={`mcp-edit-${grant.name}-${editFormKey}`}
                    layout={{ gap: 8, padding: 10 }}
                    style={{ background: theme.groupedCard, cornerRadius: 8 }}
                  >
                    <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                      {m(msg("Permissions"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {availableActions.map((action) => (
                        <Button
                          key={action}
                          compact
                          tone={editActions.includes(action) ? "primary" : "secondary"}
                          label={action}
                          onPress={() => toggleEditAction(action)}
                        />
                      ))}
                    </View>
                    {state.agents.length > 0 ? (
                      <View layout={{ gap: 6 }}>
                        <Text color={theme.secondary} fontSize={12} fontWeight="medium">
                          {m(msg("Authorized bots"))}
                        </Text>
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {state.agents.map((agent) => (
                            <Button
                              key={agent.id}
                              compact
                              tone={editAgentIds.includes(agent.id) ? "primary" : "secondary"}
                              label={agent.name}
                              onPress={() => toggleEditAgent(agent.id)}
                            />
                          ))}
                        </View>
                      </View>
                    ) : null}
                    <TextInput
                      defaultValue={editRunsPerHour}
                      onTextChanged={(event) => setEditRunsPerHour(event.text)}
                      placeholder={m(msg("Runs per hour"))}
                      layout={{ minHeight: 34 }}
                    />
                    <TextInput
                      defaultValue={editMaxConcurrent}
                      onTextChanged={(event) => setEditMaxConcurrent(event.text)}
                      placeholder={m(msg("Max concurrent runs (optional)"))}
                      layout={{ minHeight: 34 }}
                    />
                    <TextInput
                      defaultValue={editBudgetUsd}
                      onTextChanged={(event) => setEditBudgetUsd(event.text)}
                      placeholder={m(msg("Budget USD (optional)"))}
                      layout={{ minHeight: 34 }}
                    />
                    <Button
                      compact
                      tone="primary"
                      disabled={busy || !canManage || !editFieldsValid}
                      label={m(msg("Save changes"))}
                      onPress={() => void handleUpdateKey(grant)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </View>

      <View layout={{ gap: 8 }}>
        <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
          {`${m(msg("Recent Activity"))} (${state.activity.length})`}
        </Text>
        {state.activity.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No recent MCP activity."))}
          </Text>
        ) : (
          state.activity.slice(0, 20).map((entry) => (
            <View
              key={`${entry.at}:${entry.name}:${entry.action}:${entry.outcome}`}
              layout={{ gap: 2, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 8 }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Text color={theme.foreground} fontSize={12} fontWeight="medium" numberOfLines={1}>
                  {`${entry.name} · ${entry.action}`}
                </Text>
                <Text
                  color={
                    entry.outcome === "denied" || entry.outcome === "failed"
                      ? theme.danger
                      : theme.secondary
                  }
                  fontSize={11}
                >
                  {entry.outcome}
                </Text>
              </View>
              <Text color={theme.tertiary} fontSize={11}>
                {new Date(entry.at).toLocaleString()}
              </Text>
            </View>
          ))
        )}
      </View>

      <McpInvitesAndLinksSection
        grants={state.grants}
        links={state.links}
        canManage={canManage}
        busy={busy}
        dispatch={dispatch}
      />

      <McpServerRbacSection
        configuredServerIds={configuredMcpServers}
        agents={state.agents}
        serverAccess={state.serverAccess ?? null}
        canManage={canManage}
        busy={busy}
        dispatch={dispatch}
      />
    </View>
  );
}

function mcpServerAccessLevelLabel(level: OpenBotMcpServerAccessLevel, m: MessageResolver): string {
  switch (level) {
    case "none":
      return m(msg("None"));
    case "use":
      return m(msg("Use"));
    case "manage":
      return m(msg("Manage"));
  }
}

function McpServerRbacSection({
  configuredServerIds,
  agents,
  serverAccess,
  canManage,
  busy,
  dispatch,
}: {
  readonly configuredServerIds: ReadonlyArray<string>;
  readonly agents: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly serverAccess: OpenBotMcpServerAccessSnapshot | null;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly dispatch: (
    action: OpenBotMcpAccessAction,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [newServerId, setNewServerId] = useState("");
  const [addFormKey, setAddFormKey] = useState(0);
  const [expandedServerId, setExpandedServerId] = useState<string | null>(null);

  const serverRules = serverAccess?.servers;
  const mineLevels = serverAccess?.mine ?? {};
  const canEditRules = canManage && serverRules !== undefined;
  const serverIds = Array.from(
    new Set([
      ...configuredServerIds,
      ...Object.keys(serverRules ?? {}),
      ...Object.keys(mineLevels),
    ]),
  ).sort();

  const saveRule = async (mcpServerId: string, nextAccess: OpenBotMcpServerAccess) => {
    if (!canEditRules || serverAccess === null) return;
    await dispatch({
      _tag: "setServerAccess",
      mcpServerId,
      revision: serverAccess.revision,
      access: nextAccess,
    });
  };

  const handleAddServerRule = async () => {
    const trimmed = newServerId.trim();
    if (!trimmed || !canEditRules || serverAccess === null) return;
    const res = await dispatch({
      _tag: "setServerAccess",
      mcpServerId: trimmed,
      revision: serverAccess.revision,
      access: { ...DEFAULT_OPENBOT_MCP_SERVER_ACCESS, roles: {} },
    });
    if (res._tag === "Success") {
      setNewServerId("");
      setAddFormKey((k) => k + 1);
      setExpandedServerId(trimmed);
    }
  };

  const handleToggleAgent = async (
    mcpServerId: string,
    current: OpenBotMcpServerAccess,
    agentId: string,
  ) => {
    const currentAllowed = current.agents ?? agents.map((agent) => agent.id);
    const hasAgent = currentAllowed.includes(agentId);
    const nextList = hasAgent
      ? currentAllowed.filter((id) => id !== agentId)
      : [...currentAllowed, agentId];
    const allSelected = agents.length > 0 && agents.every((agent) => nextList.includes(agent.id));
    await saveRule(mcpServerId, {
      ...current,
      agents: allSelected ? null : nextList,
    });
  };

  const handleSetRoleLevel = async (
    mcpServerId: string,
    current: OpenBotMcpServerAccess,
    role: OpenBotOrgRole,
    level: OpenBotMcpServerAccessLevel | null,
  ) => {
    const nextRoles = { ...current.roles };
    if (level === null) {
      delete nextRoles[role];
    } else {
      nextRoles[role] = level;
    }
    await saveRule(mcpServerId, {
      ...current,
      roles: nextRoles,
    });
  };

  return (
    <View layout={{ gap: 10, paddingTop: 6 }}>
      <View layout={{ gap: 2 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("MCP Server Permissions"))}
        </Text>
        <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
          {m(
            msg(
              "Set per-server access levels (none, use, manage), bot scopes, and role overrides.",
            ),
          )}
        </Text>
      </View>

      {canEditRules ? (
        <View
          key={`mcp-rbac-add-${addFormKey}`}
          layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
        >
          <View
            layout={{ flex: 1, paddingLeft: 10, paddingRight: 10, borderWidth: 1 }}
            style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 8 }}
          >
            <TextInput
              defaultValue={newServerId}
              onTextChanged={(event) => setNewServerId(event.text)}
              placeholder={m(msg("MCP server ID (e.g. linear)"))}
              layout={{ minHeight: 34 }}
            />
          </View>
          <Button
            compact
            tone="secondary"
            disabled={busy || !newServerId.trim()}
            label={m(msg("Add rule"))}
            onPress={() => void handleAddServerRule()}
          />
        </View>
      ) : null}

      {serverIds.length === 0 ? (
        <Text color={theme.secondary} fontSize={12}>
          {m(msg("No third-party MCP servers configured yet."))}
        </Text>
      ) : (
        <View layout={{ gap: 8 }}>
          {serverIds.map((serverId) => {
            const rule = serverRules?.[serverId] ?? DEFAULT_OPENBOT_MCP_SERVER_ACCESS;
            const hasCustomRule = serverRules !== undefined && Object.hasOwn(serverRules, serverId);
            const myLevel = mineLevels[serverId];
            const expanded = expandedServerId === serverId;

            return (
              <View
                key={serverId}
                layout={{ gap: 8, padding: 10 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    color={theme.foreground}
                    fontSize={13}
                    fontWeight="medium"
                    numberOfLines={1}
                    layout={{ flex: 1, minWidth: 0 }}
                  >
                    {serverId}
                  </Text>
                  {!canEditRules && myLevel ? (
                    <View
                      layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                      style={{ background: theme.groupedCard, cornerRadius: 999 }}
                    >
                      <Text fontSize={11} color={theme.secondary}>
                        {mcpServerAccessLevelLabel(myLevel, m)}
                      </Text>
                    </View>
                  ) : null}
                  {canEditRules && hasCustomRule ? (
                    <Button
                      compact
                      tone="text"
                      disabled={busy}
                      label={m(msg("Reset"))}
                      onPress={() =>
                        void dispatch({ _tag: "removeServerAccess", mcpServerId: serverId })
                      }
                    />
                  ) : null}
                </View>

                {canEditRules ? (
                  <>
                    <View layout={{ gap: 6 }}>
                      <Text color={theme.secondary} fontSize={11}>
                        {m(msg("Default access"))}
                      </Text>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {OPENBOT_MCP_SERVER_ACCESS_LEVELS.map((level) => (
                          <Button
                            key={level}
                            compact
                            tone={rule.everyone === level ? "primary" : "secondary"}
                            disabled={busy}
                            label={mcpServerAccessLevelLabel(level, m)}
                            onPress={() => void saveRule(serverId, { ...rule, everyone: level })}
                          />
                        ))}
                      </View>
                    </View>

                    <Button
                      compact
                      tone="text"
                      label={
                        expanded ? m(msg("Hide bot & role rules")) : m(msg("Bot & role rules"))
                      }
                      onPress={() => setExpandedServerId(expanded ? null : serverId)}
                    />

                    {expanded ? (
                      <View
                        layout={{ gap: 8, padding: 10 }}
                        style={{ background: theme.groupedCard, cornerRadius: 8 }}
                      >
                        {agents.length > 0 ? (
                          <View layout={{ gap: 6 }}>
                            <View
                              layout={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                              }}
                            >
                              <Text color={theme.secondary} fontSize={11}>
                                {m(msg("All bots allowed"))}
                              </Text>
                              <Switch
                                value={rule.agents === null}
                                disabled={busy}
                                onChange={(allBots) =>
                                  void saveRule(serverId, {
                                    ...rule,
                                    agents: allBots ? null : agents.map((a) => a.id),
                                  })
                                }
                              />
                            </View>
                            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              {agents.map((agent) => {
                                const allowed =
                                  rule.agents === null || rule.agents.includes(agent.id);
                                return (
                                  <Button
                                    key={agent.id}
                                    compact
                                    tone={allowed ? "primary" : "secondary"}
                                    disabled={busy}
                                    label={agent.name}
                                    onPress={() => void handleToggleAgent(serverId, rule, agent.id)}
                                  />
                                );
                              })}
                            </View>
                          </View>
                        ) : null}

                        <View layout={{ gap: 6 }}>
                          <Text color={theme.secondary} fontSize={11}>
                            {m(msg("Role overrides"))}
                          </Text>
                          {ORG_ROLES.map((role) => {
                            const override = rule.roles[role] ?? null;
                            return (
                              <View
                                key={role}
                                layout={{
                                  flexDirection: "row",
                                  flexWrap: "wrap",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 6,
                                }}
                              >
                                <Text color={theme.foreground} fontSize={12}>
                                  {role}
                                </Text>
                                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                                  <Button
                                    compact
                                    tone={override === null ? "primary" : "secondary"}
                                    disabled={busy}
                                    label={m(msg("Default"))}
                                    onPress={() =>
                                      void handleSetRoleLevel(serverId, rule, role, null)
                                    }
                                  />
                                  {OPENBOT_MCP_SERVER_ACCESS_LEVELS.map((level) => (
                                    <Button
                                      key={level}
                                      compact
                                      tone={override === level ? "primary" : "secondary"}
                                      disabled={busy}
                                      label={mcpServerAccessLevelLabel(level, m)}
                                      onPress={() =>
                                        void handleSetRoleLevel(serverId, rule, role, level)
                                      }
                                    />
                                  ))}
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      </View>
                    ) : null}
                  </>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

function McpInvitesAndLinksSection({
  grants,
  links,
  canManage,
  busy,
  dispatch,
}: {
  readonly grants: ReadonlyArray<{ readonly name: string }>;
  readonly links: ReadonlyArray<{
    readonly hostId: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly connectedAt?: string | null | undefined;
  }>;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly dispatch: (
    action: OpenBotMcpAccessAction,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [selectedGrant, setSelectedGrant] = useState(grants[0]?.name ?? "");
  const [createdInvite, setCreatedInvite] = useState<string | null>(null);
  const [redeemCode, setRedeemCode] = useState("");
  const [redeemName, setRedeemName] = useState("");
  const activeGrant = grants.some((g) => g.name === selectedGrant)
    ? selectedGrant
    : (grants[0]?.name ?? "");

  return (
    <View layout={{ gap: 10, paddingTop: 6 }}>
      <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
        {m(msg("Invites & Server Links"))}
      </Text>
      {grants.length > 0 && canManage ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Create invite from an existing key"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {grants.map((grant) => (
              <Button
                key={grant.name}
                compact
                tone={activeGrant === grant.name ? "primary" : "secondary"}
                label={grant.name}
                onPress={() => setSelectedGrant(grant.name)}
              />
            ))}
          </View>
          <Button
            compact
            tone="secondary"
            disabled={busy || !activeGrant}
            label={m(msg("Create invite"))}
            onPress={() => {
              void dispatch({ _tag: "createInvite", name: activeGrant }).then((res) => {
                if (
                  res._tag === "Success" &&
                  typeof res.value === "object" &&
                  res.value !== null &&
                  "_tag" in res.value &&
                  "invite" in res.value &&
                  res.value._tag === "inviteCreated" &&
                  typeof res.value.invite === "string"
                ) {
                  setCreatedInvite(res.value.invite);
                }
              });
            }}
          />
          {createdInvite ? (
            <View layout={{ gap: 6 }}>
              <Text color={theme.secondary} fontSize={11}>
                {createdInvite}
              </Text>
              <Button
                compact
                tone="secondary"
                label={m(msg("Copy invite"))}
                onPress={() => copyText(createdInvite)}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {canManage ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("Redeem invite from another OpenBot server"))}
          </Text>
          <TextInput
            defaultValue={redeemCode}
            onTextChanged={(event) => setRedeemCode(event.text)}
            placeholder={m(msg("Paste invite token or URL"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={redeemName}
            onTextChanged={(event) => setRedeemName(event.text)}
            placeholder={m(msg("Display name (optional)"))}
            layout={{ minHeight: 34 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !redeemCode.trim()}
            label={m(msg("Redeem invite"))}
            onPress={() => {
              void dispatch({
                _tag: "redeemInvite",
                invite: redeemCode.trim(),
                ...(redeemName.trim() ? { name: redeemName.trim() } : {}),
              }).then((res) => {
                if (res._tag === "Success") {
                  setRedeemCode("");
                  setRedeemName("");
                }
              });
            }}
          />
        </View>
      ) : null}

      {links.length > 0 ? (
        <View layout={{ gap: 8 }}>
          {links.map((link) => (
            <View
              key={link.hostId}
              layout={{ gap: 6, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <Text color={theme.foreground} fontSize={13} fontWeight="medium">
                {link.name}
              </Text>
              <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
                {link.hostId}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone={link.enabled ? "primary" : "secondary"}
                  disabled={busy || !canManage}
                  label={link.enabled ? m(msg("Enabled")) : m(msg("Disabled"))}
                  onPress={() =>
                    void dispatch({
                      _tag: "toggleServerLink",
                      peerHostId: link.hostId,
                      peerName: link.name,
                      enabled: !link.enabled,
                    })
                  }
                />
                <Button
                  compact
                  tone="danger"
                  disabled={busy || !canManage}
                  label={m(msg("Remove"))}
                  onPress={() =>
                    void dispatch({ _tag: "removeServerLink", peerHostId: link.hostId })
                  }
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function AgentExtrasSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const stateResult = useAtomValue(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotAgentExtrasAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [keyFormKey, setKeyFormKey] = useState(0);
  const [geminiKey, setGeminiKey] = useState("");

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load Agent Extras & Voice settings."))}
      </Text>
    );
  }
  const extras = AsyncResult.getOrElse(stateResult, () => null);
  if (!extras) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading Agent Extras & Voice…"))}
      </Text>
    );
  }

  const dispatch = async (input: OpenBotAgentExtrasAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotAgentExtrasAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Agent Extras & Voice")), res, m);
    }
    return res;
  };

  const toggleItems: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly value: boolean;
    readonly onChange: (next: boolean) => void;
  }> = [
    {
      key: "backgroundCompaction",
      label: m(msg("Background Compaction")),
      value: extras.backgroundCompaction.enabled,
      onChange: (enabled) => void dispatch({ _tag: "setBackgroundCompaction", enabled }),
    },
    {
      key: "promptSuggestions",
      label: m(msg("Prompt Suggestions")),
      value: extras.promptSuggestions.enabled,
      onChange: (enabled) => void dispatch({ _tag: "setPromptSuggestions", enabled }),
    },
    {
      key: "apiReference",
      label: m(msg("Automatic API Reference")),
      value: extras.apiReference.enabled,
      onChange: (enabled) => void dispatch({ _tag: "setApiReference", enabled }),
    },
    {
      key: "spokenReplies",
      label: m(msg("Spoken Replies")),
      value: extras.voiceAudio.spokenReplies,
      onChange: (spokenReplies) => void dispatch({ _tag: "setVoiceAudio", spokenReplies }),
    },
    {
      key: "readRepliesAloud",
      label: m(msg("Read Replies Aloud")),
      value: extras.voiceAudio.readRepliesAloud,
      onChange: (readRepliesAloud) => void dispatch({ _tag: "setVoiceAudio", readRepliesAloud }),
    },
  ];

  const handleSaveKey = async () => {
    const trimmed = geminiKey.trim();
    if (!trimmed) return;
    const res = await dispatch({ _tag: "setGeminiLiveKey", apiKey: trimmed });
    if (res._tag === "Success") {
      setGeminiKey("");
      setKeyFormKey((k) => k + 1);
    }
  };

  const handleClearKey = async () => {
    const res = await dispatch({ _tag: "clearGeminiLiveKey" });
    if (res._tag === "Success") {
      setGeminiKey("");
      setKeyFormKey((k) => k + 1);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <View
        layout={{ gap: 10, padding: 12 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        {toggleItems.map((item) => (
          <View
            key={item.key}
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
            }}
          >
            <View layout={{ flex: 1 }}>
              <Text color={theme.foreground} fontSize={13}>
                {item.label}
              </Text>
            </View>
            <Switch value={item.value} disabled={busy || !canManage} onChange={item.onChange} />
          </View>
        ))}
      </View>

      <View
        key={`gemini-key-${keyFormKey}`}
        layout={{ gap: 8, padding: 12 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
            {m(msg("Gemini Live"))}
          </Text>
          <View
            layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
            style={{
              background: extras.geminiLive.configured ? theme.primary : theme.groupedCard,
              cornerRadius: 10,
            }}
          >
            <Text
              fontSize={11}
              fontWeight="medium"
              color={extras.geminiLive.configured ? theme.primaryForeground : theme.secondary}
            >
              {extras.geminiLive.configured ? m(msg("Configured")) : m(msg("Not configured"))}
            </Text>
          </View>
        </View>

        {extras.geminiLive.keyPreview ? (
          <Text color={theme.secondary} fontSize={12}>
            {`${extras.geminiLive.keyPreview}${extras.geminiLive.keySource ? ` · ${extras.geminiLive.keySource}` : ""}`}
          </Text>
        ) : null}

        {extras.geminiLive.activeSessionId ? (
          <GeminiLiveActiveSessionBox
            sessionId={extras.geminiLive.activeSessionId}
            activeAgentId={extras.geminiLive.activeAgentId}
            busy={busy}
            canManage={canManage}
            dispatch={dispatch}
          />
        ) : extras.geminiLive.configured && canManage ? (
          <GeminiLiveSessionLauncher
            environmentId={environmentId}
            busy={busy}
            dispatch={dispatch}
          />
        ) : null}

        <TextInput
          defaultValue={geminiKey}
          onTextChanged={(event) => setGeminiKey(event.text)}
          placeholder={m(msg("Gemini Live API key"))}
          layout={{ minHeight: 34 }}
        />
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
            tone="primary"
            disabled={busy || !canManage || !geminiKey.trim()}
            label={m(msg("Save"))}
            onPress={() => void handleSaveKey()}
          />
          {extras.geminiLive.configured ? (
            <Button
              compact
              tone="danger"
              disabled={busy || !canManage}
              label={m(msg("Clear"))}
              onPress={() => void handleClearKey()}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

function GeminiLiveSessionLauncher({
  environmentId,
  busy,
  dispatch,
}: {
  readonly environmentId: EnvironmentId;
  readonly busy: boolean;
  readonly dispatch: (
    action: OpenBotAgentExtrasAction,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const [selectedBotId, setSelectedBotId] = useState(bots[0]?.id ?? "");
  const effectiveBotId = bots.some((b) => b.id === selectedBotId)
    ? selectedBotId
    : (bots[0]?.id ?? "");

  if (bots.length === 0) return null;
  return (
    <View
      layout={{ gap: 8, padding: 10 }}
      style={{ background: theme.groupedCard, cornerRadius: 8 }}
    >
      <Text color={theme.foreground} fontSize={12} fontWeight="medium">
        {m(msg("Start Gemini Live session"))}
      </Text>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {bots.map((bot) => (
          <Button
            key={bot.id}
            compact
            tone={effectiveBotId === bot.id ? "primary" : "secondary"}
            label={bot.name}
            onPress={() => setSelectedBotId(bot.id)}
          />
        ))}
      </View>
      <Button
        compact
        tone="primary"
        disabled={busy || !effectiveBotId}
        label={m(msg("Start Live Session"))}
        onPress={() => void dispatch({ _tag: "geminiLiveSessionStart", agentId: effectiveBotId })}
      />
    </View>
  );
}

function GeminiLiveActiveSessionBox({
  sessionId,
  activeAgentId,
  busy,
  canManage,
  dispatch,
}: {
  readonly sessionId: string;
  readonly activeAgentId: string | null;
  readonly busy: boolean;
  readonly canManage: boolean;
  readonly dispatch: (
    action: OpenBotAgentExtrasAction,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [askText, setAskText] = useState("");
  return (
    <View
      layout={{ gap: 8, padding: 10 }}
      style={{ background: theme.groupedCard, cornerRadius: 8 }}
    >
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View layout={{ flex: 1, gap: 2 }}>
          <Text color={theme.foreground} fontSize={12} fontWeight="medium">
            {m(msg("Active voice session"))}
          </Text>
          <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
            {activeAgentId ?? sessionId}
          </Text>
        </View>
        <Button
          compact
          tone="danger"
          disabled={busy || !canManage}
          label={m(msg("Stop"))}
          onPress={() => void dispatch({ _tag: "geminiLiveSessionStop", sessionId })}
        />
      </View>
      {canManage ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            defaultValue={askText}
            onTextChanged={(event) => setAskText(event.text)}
            placeholder={m(msg("Send live prompt to bot…"))}
            layout={{ flex: 1, minHeight: 34 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !askText.trim()}
            label={m(msg("Send"))}
            onPress={() => {
              const trimmed = askText.trim();
              if (!trimmed) return;
              void dispatch({
                _tag: "geminiLiveAsk",
                sessionId,
                callId: `live-${Date.now()}`,
                request: trimmed,
              }).then((res) => {
                if (res._tag === "Success") setAskText("");
              });
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

function ClientComputersSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const stateResult = useAtomValue(
    serverEnvironment.openbotClientComputer({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientComputerAction.permissionAtom(environmentId),
  );

  const [busyKey, setBusyKey] = useState<string | null>(null);

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load client computer status."))}
      </Text>
    );
  }
  const snapshot = AsyncResult.getOrElse(stateResult, () => null);
  if (!snapshot) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading connected client computers…"))}
      </Text>
    );
  }

  const dispatch = async (key: string, input: OpenBotClientComputerAction) => {
    setBusyKey(key);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotClientComputerAction,
      { environmentId, input },
    );
    setBusyKey(null);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Client Computers")), res, m);
    }
    return res;
  };

  const handleDisconnectDevice = (device: OpenBotClientComputerDevice) => {
    void dispatch(`device:${device.sessionId}`, {
      _tag: "disconnectDevice",
      sessionId: device.sessionId,
      computerId: device.id,
      memberId: device.memberId,
    });
  };

  const handleStopSession = (session: OpenBotClientComputerSession) => {
    void dispatch(`session:${session.tapId}`, {
      _tag: "stopSession",
      tapId: session.tapId,
      serverId: session.serverId,
      agentId: session.agentId,
    });
  };

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <View
          layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
          style={{ background: theme.subtle, cornerRadius: 12 }}
        >
          <Text color={theme.foreground} fontSize={12} fontWeight="medium">
            {m(msg`${{ count: snapshot.devices.length }} connected devices`)}
          </Text>
        </View>
        <View
          layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 4 }}
          style={{
            background: snapshot.remoteComputerUseActive ? theme.primary : theme.subtle,
            cornerRadius: 12,
          }}
        >
          <Text
            color={snapshot.remoteComputerUseActive ? theme.primaryForeground : theme.secondary}
            fontSize={12}
            fontWeight="medium"
          >
            {snapshot.remoteComputerUseActive
              ? m(msg("Remote computer use active"))
              : snapshot.remoteComputerUseAvailable
                ? m(msg("Remote computer use ready"))
                : m(msg("Remote computer use idle"))}
          </Text>
        </View>
      </View>

      <View layout={{ gap: 8 }}>
        <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
          {m(msg("Connected Companion Devices"))}
        </Text>
        {snapshot.devices.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No companion devices connected right now."))}
          </Text>
        ) : (
          snapshot.devices.map((device) => (
            <View
              key={device.sessionId}
              layout={{ gap: 6, padding: 12 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {device.name}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <View
                  layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                  style={{ background: theme.groupedCard, cornerRadius: 10 }}
                >
                  <Text color={theme.foreground} fontSize={11}>
                    {platformLabel(device.platform)}
                  </Text>
                </View>
                <View
                  layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                  style={{ background: theme.groupedCard, cornerRadius: 10 }}
                >
                  <Text color={theme.secondary} fontSize={11}>
                    {device.status === "connected" ? m(msg("Connected")) : m(msg("Reconnecting"))}
                  </Text>
                </View>
                {device.computerUse ? (
                  <View
                    layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                    style={{ background: theme.primary, cornerRadius: 10 }}
                  >
                    <Text color={theme.primaryForeground} fontSize={11} fontWeight="medium">
                      {m(msg("Computer Use"))}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
                {`${accessModeLabel(device.access, m)} · ${device.shell}`}
              </Text>
              <View layout={{ flexDirection: "row" }}>
                <Button
                  compact
                  tone="secondary"
                  disabled={busyKey !== null || !canManage}
                  label={m(msg("Disconnect"))}
                  onPress={() => handleDisconnectDevice(device)}
                />
              </View>
            </View>
          ))
        )}
      </View>

      <View layout={{ gap: 8 }}>
        <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
          {m(msg("Active Remote Computer-Use Sessions"))}
        </Text>
        {snapshot.sessions.length === 0 ? (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No active remote computer-use sessions."))}
          </Text>
        ) : (
          snapshot.sessions.map((session) => (
            <View
              key={session.tapId}
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                padding: 12,
              }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text
                  color={theme.foreground}
                  fontSize={13}
                  fontWeight="semibold"
                  numberOfLines={1}
                >
                  {session.agentName}
                </Text>
                <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
                  {`${session.serverName} · ${session.active && !session.stopped ? m(msg("Active")) : m(msg("Stopped"))}`}
                </Text>
              </View>
              <Button
                compact
                tone="danger"
                disabled={busyKey !== null || !canManage || !session.active || session.stopped}
                label={m(msg("Stop"))}
                onPress={() => handleStopSession(session)}
              />
            </View>
          ))
        )}
      </View>
    </View>
  );
}
