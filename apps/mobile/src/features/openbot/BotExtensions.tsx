import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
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
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import { Pressable, Switch, TextInput, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { useHardwareBack } from "../../lib/backHandler";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { BotMeetPanel } from "./BotMeet";
import { reportOpenBotFailure } from "./openbotHelpers";

type ExtensionsTab =
  | "plugins"
  | "sites"
  | "mcpAccess"
  | "meet"
  | "orgs"
  | "processes"
  | "clientComputers"
  | "near"
  | "agentExtras";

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
  return <ExtensionsContent environmentId={environmentId} openbot={openbot} />;
}

function ExtensionsContent({
  environmentId,
  openbot,
}: {
  readonly environmentId: EnvironmentId;
  readonly openbot?: string | undefined;
}) {
  const m = useMessages();
  const gt = useGT();
  const incomingPluginSlug = resolveIncomingPluginSlug(openbot);
  const state = useAtomValue(serverEnvironment.openbotExtensions({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });
  const [activeTab, setActiveTab] = useState<ExtensionsTab | null>(
    incomingPluginSlug ? "plugins" : null,
  );
  useHardwareBack(activeTab !== null, () => {
    setActiveTab(null);
    return true;
  });

  if (AsyncResult.isFailure(state)) {
    return (
      <SettingsSection title={m(msg("Extensions & MCP"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-danger">
            {m(msg("Could not load Extensions & Platform state."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  const snapshot = AsyncResult.getOrElse(state, () => null);
  if (!snapshot) {
    return (
      <SettingsSection title={m(msg("Extensions & MCP"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const dispatch: DispatchAction = async (input) => {
    const res = await runAction({ environmentId, input });
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Extensions & Platform")), res);
    }
    return res;
  };

  const pendingSignCount = snapshot.nearWallet.pendingRequests.filter(
    (req) => req.status === "pending",
  ).length;

  const items: ReadonlyArray<{
    readonly id: ExtensionsTab;
    readonly icon: AppSymbolName;
    readonly label: string;
    readonly detail?: string;
  }> = [
    {
      id: "plugins",
      icon: "cube",
      label: m(msg("Plugins")),
      detail: String(snapshot.plugins.length),
    },
    {
      id: "sites",
      icon: "globe",
      label: m(msg("Hosted Sites")),
      detail: String(snapshot.sites.length),
    },
    {
      id: "mcpAccess",
      icon: "cable.connector",
      label: gt`MCP Access`,
    },
    {
      id: "meet",
      icon: "headphones",
      label: m(msg("Google Meet")),
    },
    {
      id: "orgs",
      icon: "person.2",
      label: m(msg("Organizations")),
      detail: String(snapshot.orgs.length),
    },
    {
      id: "processes",
      icon: "terminal",
      label: m(msg("Processes")),
      detail: String(snapshot.processes.length),
    },
    {
      id: "clientComputers",
      icon: "laptopcomputer",
      label: gt`Client Computers`,
    },
    {
      id: "near",
      icon: "exclamationmark.shield",
      label: m(msg("NEAR Wallet")),
      ...(pendingSignCount > 0 ? { detail: String(pendingSignCount) } : {}),
    },
    {
      id: "agentExtras",
      icon: "waveform",
      label: gt`Agent Extras & Voice`,
    },
  ];

  if (activeTab === null) {
    return (
      <SettingsSection title={m(msg("Extensions & MCP"))}>
        {items.map((item, index) => (
          <Fragment key={item.id}>
            {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
            <ListRow
              icon={item.icon}
              label={item.label}
              detail={item.detail}
              onPress={() => setActiveTab(item.id)}
            />
          </Fragment>
        ))}
      </SettingsSection>
    );
  }

  const activeItem = items.find((item) => item.id === activeTab);

  return (
    <View className="gap-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m(msg("Extensions & MCP"))}
        onPress={() => setActiveTab(null)}
        className="flex-row items-center gap-1.5 self-start py-1 active:opacity-70"
      >
        <SymbolView
          name="chevron.left"
          size={15}
          tintColorClassName="accent-primary-text"
          weight="semibold"
        />
        <Text className="font-t3-medium text-sm text-primary-text">
          {m(msg("Extensions & MCP"))}
        </Text>
      </Pressable>

      <SettingsSection title={activeItem?.label ?? m(msg("Extensions & MCP"))}>
        <View className="gap-3 px-4 py-3">
          {activeTab === "plugins" ? (
            <PluginsSection
              snapshot={snapshot}
              canManage={canManage}
              dispatch={dispatch}
              incomingSlug={incomingPluginSlug}
            />
          ) : null}
          {activeTab === "sites" ? (
            <HostedSitesSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
          ) : null}
          {activeTab === "near" ? (
            <NearWalletSection
              environmentId={environmentId}
              snapshot={snapshot}
              canManage={canManage}
              dispatch={dispatch}
            />
          ) : null}
          {activeTab === "processes" ? (
            <ProcessesSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
          ) : null}
          {activeTab === "orgs" ? (
            <OrganizationsSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
          ) : null}
          {activeTab === "mcpAccess" ? <McpAccessSection environmentId={environmentId} /> : null}
          {activeTab === "meet" ? <BotMeetPanel environmentId={environmentId} /> : null}
          {activeTab === "agentExtras" ? (
            <AgentExtrasSection environmentId={environmentId} />
          ) : null}
          {activeTab === "clientComputers" ? (
            <ClientComputersSection environmentId={environmentId} />
          ) : null}
        </View>
      </SettingsSection>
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
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<readonly OpenBotCatalogPlugin[] | null>(null);
  const [adding, setAdding] = useState(false);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-fetch relay plugin catalog once when opened via an openbot://plugins/<slug> deep link.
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
      setAdding(false);
    }
  };

  return (
    <View className="gap-3">
      {incomingSlug ? (
        <View className="gap-2 rounded-lg border border-accent/50 bg-subtle/40 p-3">
          <Text className="text-xs font-semibold text-foreground">
            {m(msg`Plugin link: ${{ slug: incomingSlug }}`)}
          </Text>
          {incomingInstalled ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg`Already installed (${{ name: incomingInstalled.name }})`)}
            </Text>
          ) : incomingCatalogMatch ? (
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-medium text-foreground">
                  {incomingCatalogMatch.name}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`${incomingCatalogMatch.category} · v${incomingCatalogMatch.version}`}
                </Text>
              </View>
              <Button
                size="compact"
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
            <View className="flex-row items-center justify-between gap-2">
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                {catalog === null
                  ? m(msg("Checking relay catalog…"))
                  : m(msg("Not found in relay catalog. You can install it locally."))}
              </Text>
              {canManage ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Install Local"))}
                  onPress={() => {
                    setSlug(incomingSlug);
                    setAdding(true);
                  }}
                />
              ) : null}
            </View>
          )}
        </View>
      ) : null}

      <View className="flex-row flex-wrap gap-2">
        <Button
          size="compact"
          tone="secondary"
          disabled={busy || !canManage}
          label={m(msg("Browse Relay Catalog"))}
          onPress={() => void browseCatalog()}
        />
        <Button
          size="compact"
          tone="secondary"
          disabled={!canManage}
          label={adding ? m(msg("Cancel")) : m(msg("Install Local"))}
          onPress={() => setAdding((prev) => !prev)}
        />
      </View>

      {adding ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Plugin slug"))}
            value={slug}
            onChangeText={setSlug}
            autoCapitalize="none"
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Display name"))}
            value={name}
            onChangeText={setName}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Short description"))}
            value={description}
            onChangeText={setDescription}
          />
          <View className="flex-row gap-2">
            <Button
              size="compact"
              tone="primary"
              disabled={busy || !canManage || !slug.trim() || !name.trim()}
              label={m(msg("Install Local"))}
              onPress={() => void installOrPublish("install")}
            />
            <Button
              size="compact"
              tone="secondary"
              disabled={busy || !canManage || !slug.trim() || !name.trim()}
              label={m(msg("Publish to Relay"))}
              onPress={() => void installOrPublish("publish")}
            />
          </View>
        </View>
      ) : null}

      {snapshot.plugins.length === 0 ? (
        <Text className="text-xs text-foreground-muted">{m(msg("No plugins installed yet."))}</Text>
      ) : (
        snapshot.plugins.map((plugin) => (
          <View key={plugin.id} className="gap-2 rounded-lg border border-border/60 p-3">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-medium text-foreground">{plugin.name}</Text>
                <Text className="text-xs text-foreground-muted">
                  {`${plugin.slug} · v${plugin.version} · ${plugin.source}${plugin.syncedMcpServers && plugin.syncedMcpServers.length > 0 ? ` · ${m(msg("MCP synced"))} (${plugin.syncedMcpServers.length})` : ""}`}
                </Text>
              </View>
              <Switch
                value={plugin.enabled}
                disabled={busy || !canManage}
                onValueChange={(enabled) => {
                  void dispatch({ _tag: "setPluginEnabled", id: plugin.id, enabled });
                }}
              />
            </View>
            {plugin.description ? (
              <Text className="text-xs text-foreground-muted">{plugin.description}</Text>
            ) : null}
            <View className="flex-row">
              <Button
                size="compact"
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
        <View className="gap-2 border-t border-border/60 pt-2">
          <Text className="text-xs font-medium text-foreground-muted">
            {m(msg("Relay Plugin Catalog"))}
          </Text>
          {catalog.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("No matching plugins in catalog."))}
            </Text>
          ) : (
            catalog.map((plugin) => (
              <View
                key={plugin.id}
                className="flex-row items-center justify-between gap-2 rounded-lg border border-border/50 p-2.5"
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-xs font-medium text-foreground">{plugin.name}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {`${plugin.category} · v${plugin.version}`}
                  </Text>
                </View>
                <Button
                  size="compact"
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
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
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
      setAdding(false);
    }
  };

  return (
    <View className="gap-3">
      <Button
        size="compact"
        tone="secondary"
        disabled={!canManage}
        label={adding ? m(msg("Cancel")) : m(msg("Publish Site"))}
        onPress={() => setAdding((prev) => !prev)}
      />

      {adding ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Site slug"))}
            value={slug}
            onChangeText={setSlug}
            autoCapitalize="none"
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Site title"))}
            value={title}
            onChangeText={setTitle}
          />
          <View className="flex-row flex-wrap gap-1.5">
            {SITE_VISIBILITIES.map((option) => (
              <Button
                key={option}
                size="compact"
                tone={visibility === option ? "primary" : "secondary"}
                label={option}
                onPress={() => setVisibility(option)}
              />
            ))}
          </View>
          <TextInput
            className="min-h-20 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("HTML content for index.html"))}
            value={htmlContent}
            onChangeText={setHtmlContent}
            multiline
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canManage || !slug.trim() || !title.trim()}
            label={m(msg("Publish"))}
            onPress={() => void publish()}
          />
        </View>
      ) : null}

      {snapshot.sites.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg("No hosted sites published yet."))}
        </Text>
      ) : (
        snapshot.sites.map((site) => (
          <View key={site.id} className="gap-2 rounded-lg border border-border/60 p-3">
            <View className="gap-0.5">
              <Text className="text-sm font-medium text-foreground">{site.title}</Text>
              <Text className="text-xs text-foreground-muted">
                {`${site.visibility} · ${site.fileCount} ${m(msg("files"))}`}
              </Text>
              {site.url ? (
                <Text className="text-xs text-primary-text" numberOfLines={1}>
                  {site.url}
                </Text>
              ) : null}
            </View>
            <View className="flex-row flex-wrap gap-2">
              {site.url ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Open"))}
                  onPress={() => void tryOpenWebLink(site.url)}
                />
              ) : null}
              <Button
                size="compact"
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
  const wallet = snapshot.nearWallet;
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const [busy, setBusy] = useState(false);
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
    }
  };

  return (
    <View className="gap-3">
      <View className="gap-1.5 rounded-lg border border-border/60 p-3">
        <Text className="text-sm font-medium text-foreground">
          {wallet.connected
            ? `${wallet.accountId ?? ""} (${wallet.network})`
            : m(msg("Disconnected"))}
        </Text>
        {wallet.connected ? (
          <>
            <Text className="text-xs text-foreground-muted">
              {`${m(msg("Balance"))}: ${wallet.balanceNear ? `${wallet.balanceNear} NEAR` : "-"} · ${isFrozen ? m(msg("Frozen")) : m(msg("Active"))}`}
            </Text>
            {wallet.ownerBackupState ? (
              <Text className="text-xs text-foreground-muted">
                {`${m(msg("Backup"))}: ${wallet.ownerBackupState}`}
              </Text>
            ) : null}
          </>
        ) : null}
        {wallet.lastTxHash ? (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {`${m(msg("Last tx"))}: ${wallet.lastTxHash}`}
          </Text>
        ) : null}
        {wallet.connected ? (
          <View className="gap-2 pt-1">
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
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
                size="compact"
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
                size="compact"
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
                size="compact"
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
                size="compact"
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
                size="compact"
                tone="danger"
                disabled={busy || !canManage}
                label={m(msg("Disconnect"))}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "disconnectNearWallet" });
                  setBusy(false);
                  setAccountIdDraft(null);
                  setNetworkDraft(null);
                }}
              />
            </View>
            <View className="flex-row items-center gap-2">
              <TextInput
                className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                value={dailyBudgetUsd}
                onChangeText={setDailyBudgetUsd}
                placeholder={m(msg("Daily spending limit (USD)"))}
              />
              <Button
                size="compact"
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
            <View className="gap-2 border-t border-border/50 pt-2">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-xs font-medium text-foreground">
                  {m(msg("Allowed bots"))}
                </Text>
                <View className="flex-row items-center gap-2">
                  <Text className="text-xs text-foreground-muted">{m(msg("All bots"))}</Text>
                  <Switch
                    value={allAgentsAllowed}
                    disabled={busy || !canManage}
                    onValueChange={(checked) => {
                      void setAgentsPolicy(checked, allowedAgentIds);
                    }}
                  />
                </View>
              </View>
              {!allAgentsAllowed && bots.length > 0 ? (
                <View className="flex-row flex-wrap gap-1.5">
                  {bots.map((bot) => {
                    const included = allowedAgentIds.includes(bot.id);
                    return (
                      <Button
                        key={bot.id}
                        size="compact"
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
            <View className="gap-2 border-t border-border/50 pt-2">
              <Text className="text-xs font-medium text-foreground">
                {m(msg("Domain spending rules"))}
              </Text>
              {parsedRules.length > 0 ? (
                <View className="gap-1.5">
                  {parsedRules.map((rule) => (
                    <View
                      key={rule.domain}
                      className="flex-row items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5"
                    >
                      <View className="min-w-0 flex-1">
                        <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                          {m(msg`${{ domain: rule.domain }} · $${{ dailyUsd: rule.dailyUsd }}/day`)}
                        </Text>
                        {rule.recipients.length > 0 ? (
                          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                            {rule.recipients.join(", ")}
                          </Text>
                        ) : null}
                      </View>
                      <Button
                        size="compact"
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
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                value={ruleDomain}
                onChangeText={setRuleDomain}
                autoCapitalize="none"
                placeholder={m(msg("Rule domain (e.g. api.example.com)"))}
              />
              <TextInput
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                value={ruleRecipients}
                onChangeText={setRuleRecipients}
                autoCapitalize="none"
                placeholder={m(msg("Recipients (comma-separated)"))}
              />
              <View className="flex-row flex-wrap items-center gap-1.5">
                {NEAR_RULE_CAPS.map((cap) => (
                  <Button
                    key={cap}
                    size="compact"
                    tone={ruleDailyUsd === cap ? "primary" : "secondary"}
                    disabled={busy || !canManage}
                    label={`$${cap}`}
                    onPress={() => setRuleDailyUsd(cap)}
                  />
                ))}
                <Button
                  size="compact"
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
                    }
                  }}
                />
              </View>
            </View>
            <View className="flex-row items-center gap-2">
              <TextInput
                className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                value={depositAssetId}
                onChangeText={setDepositAssetId}
                autoCapitalize="none"
                placeholder={m(msg("Deposit asset ID"))}
              />
              <Button
                size="compact"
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
              <Text selectable className="text-xs text-foreground-muted">
                {`${m(msg("Deposit address"))}: ${depositAddress}`}
              </Text>
            ) : null}
          </View>
        ) : (
          <View className="flex-row items-center gap-2 pt-1">
            <TextInput
              className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
              value={dailyBudgetUsd}
              onChangeText={setDailyBudgetUsd}
              placeholder={m(msg("Daily spending limit (USD)"))}
            />
            <Button
              size="compact"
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
          <View className="gap-2 border-t border-border/50 pt-2">
            <Text className="text-xs font-medium text-foreground">
              {wallet.signing?.action
                ? m(msg`Pending Passkey Signature (${{ action: wallet.signing.action }})`)
                : m(msg("Pending Passkey Signature"))}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {wallet.signingPageUrl ? (
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Open signing page"))}
                  onPress={() => void tryOpenWebLink(wallet.signingPageUrl!)}
                />
              ) : (
                <Button
                  size="compact"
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
                size="compact"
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
              className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
              value={sigNonceDraft}
              onChangeText={setSigNonceDraft}
              autoCapitalize="none"
              placeholder={wallet.signingNonce ?? m(msg("Signature nonce"))}
            />
            <TextInput
              className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
              value={sigDataDraft}
              onChangeText={setSigDataDraft}
              autoCapitalize="none"
              placeholder={m(msg("Signed payload data"))}
            />
            <Button
              size="compact"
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
        <View className="gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3">
          <Text className="text-xs font-semibold text-foreground">
            {`${m(msg("Pending Sign Requests"))} (${pendingRequests.length})`}
          </Text>
          {pendingRequests.map((req) => (
            <View key={req.id} className="gap-2 rounded-md border border-border bg-card p-2.5">
              <Text className="text-xs font-medium text-foreground">
                {`${req.kind}${req.receiverId ? ` · ${req.receiverId}` : ""}${req.amountNear ? ` · ${req.amountNear} NEAR` : ""}`}
              </Text>
              <Text className="text-xs text-foreground-muted">{req.reason}</Text>
              <View className="flex-row gap-2">
                <Button
                  size="compact"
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
                  size="compact"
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

      <View className="gap-2 rounded-lg border border-border p-3">
        <Text className="text-xs font-medium text-foreground">
          {m(msg("Create Sign / Payment Request"))}
        </Text>
        <View className="flex-row flex-wrap gap-1.5">
          {NEAR_SIGN_KINDS.map((kind) => (
            <Button
              key={kind}
              size="compact"
              tone={signKind === kind ? "primary" : "secondary"}
              label={signKindLabel(kind)}
              onPress={() => setSignKind(kind)}
            />
          ))}
        </View>
        {signKind !== "signMessage" ? (
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Receiver account ID"))}
            value={signReceiverId}
            onChangeText={setSignReceiverId}
            autoCapitalize="none"
          />
        ) : (
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Message to sign"))}
            value={signMessage}
            onChangeText={setSignMessage}
          />
        )}
        {signKind === "transfer" ? (
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Amount (NEAR)"))}
            value={signAmountNear}
            onChangeText={setSignAmountNear}
            autoCapitalize="none"
          />
        ) : signKind === "functionCall" ? (
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Method name"))}
            value={signMethodName}
            onChangeText={setSignMethodName}
            autoCapitalize="none"
          />
        ) : null}
        <TextInput
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={m(msg("Reason for payment or signature"))}
          value={signReason}
          onChangeText={setSignReason}
        />
        <Button
          size="compact"
          tone="secondary"
          disabled={busy || !canManage || !signReason.trim()}
          label={m(msg("Request Approval"))}
          onPress={() => void createSignRequest()}
        />
      </View>

      <View className="gap-2 rounded-lg border border-border p-3">
        <Text className="text-xs font-medium text-foreground">
          {wallet.connected ? m(msg("Update NEAR Account")) : m(msg("Connect NEAR Account"))}
        </Text>
        <View className="flex-row gap-1.5">
          {NEAR_NETWORKS.map((net) => (
            <Button
              key={net}
              size="compact"
              tone={network === net ? "primary" : "secondary"}
              label={net}
              onPress={() => setNetworkDraft(net)}
            />
          ))}
        </View>
        <TextInput
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={m(msg("Account ID (e.g. alice.testnet)"))}
          value={accountId}
          onChangeText={setAccountIdDraft}
          autoCapitalize="none"
        />
        <TextInput
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={m(msg("Private key (optional)"))}
          value={privateKey}
          onChangeText={setPrivateKey}
          secureTextEntry
          autoCapitalize="none"
        />
        <Button
          size="compact"
          tone="primary"
          disabled={busy || !canManage || !accountId.trim()}
          label={m(msg("Save NEAR Account"))}
          onPress={() => void saveAccount()}
        />
      </View>

      <View className="gap-2 rounded-lg border border-border p-3">
        <Text className="text-xs font-medium text-foreground">
          {m(msg("NEAR Intents Quote & Swap"))}
        </Text>
        <TextInput
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={m(msg("Origin asset"))}
          value={originAsset}
          onChangeText={setOriginAsset}
          autoCapitalize="none"
        />
        <TextInput
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={m(msg("Destination asset"))}
          value={destinationAsset}
          onChangeText={setDestinationAsset}
          autoCapitalize="none"
        />
        <TextInput
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={m(msg("Amount (atomic)"))}
          value={quoteAmount}
          onChangeText={setQuoteAmount}
          autoCapitalize="none"
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="secondary"
            disabled={busy || !canManage}
            label={m(msg("Get Quote"))}
            onPress={() => void runQuote(true)}
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canManage || !wallet.connected}
            label={m(msg("Execute Swap"))}
            onPress={() => void runQuote(false)}
          />
        </View>
        {quoteSummary ? (
          <Text className="text-xs text-foreground-muted">{quoteSummary}</Text>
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
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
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
    <View className="gap-3">
      <Button
        size="compact"
        tone="secondary"
        disabled={!canManage}
        label={adding ? m(msg("Cancel")) : m(msg("Start Process"))}
        onPress={() => setAdding((prev) => !prev)}
      />

      {adding ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Process name"))}
            value={name}
            onChangeText={setName}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Command (e.g. node)"))}
            value={command}
            onChangeText={setCommand}
            autoCapitalize="none"
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Arguments (space-separated)"))}
            value={argsText}
            onChangeText={setArgsText}
            autoCapitalize="none"
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Working directory (optional)"))}
            value={cwd}
            onChangeText={setCwd}
            autoCapitalize="none"
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canManage || !name.trim() || !command.trim()}
            label={m(msg("Start"))}
            onPress={() => void startProc()}
          />
        </View>
      ) : null}

      {snapshot.processes.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg("No supervised background processes."))}
        </Text>
      ) : (
        snapshot.processes.map((proc) => {
          const isOpen = expandedId === proc.id;
          const lines = logsById[proc.id] ?? proc.recentLogs;
          return (
            <View key={proc.id} className="gap-2 rounded-lg border border-border/60 p-3">
              <View className="gap-0.5">
                <Text className="text-sm font-medium text-foreground">
                  {`${proc.name} · ${proc.status}${proc.pid !== null ? ` (PID ${proc.pid})` : ""}`}
                </Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {[proc.command, ...proc.args].join(" ")}
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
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
                    size="compact"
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
                  size="compact"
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
                <View className="gap-1.5 rounded-md bg-subtle p-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Refresh"))}
                    onPress={() => void fetchLogs(proc.id)}
                  />
                  <Text className="text-xs text-foreground">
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
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [edition, setEdition] = useState<OpenBotOrgEdition>("team");
  const [seatLimit, setSeatLimit] = useState("10");

  const [memberOrgId, setMemberOrgId] = useState<string | null>(null);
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
      setCreating(false);
    }
  };

  return (
    <View className="gap-3">
      <Text className="text-xs text-foreground-muted">
        {snapshot.relayUrl ? `${m(msg("Relay"))}: ${snapshot.relayUrl}` : m(msg("Local mode"))}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          size="compact"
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
          size="compact"
          tone="secondary"
          disabled={!canManage}
          label={creating ? m(msg("Cancel")) : m(msg("Create Organization"))}
          onPress={() => setCreating((prev) => !prev)}
        />
      </View>

      {creating ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Organization name"))}
            value={name}
            onChangeText={setName}
          />
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Slug (optional)"))}
            value={slug}
            onChangeText={setSlug}
            autoCapitalize="none"
          />
          <View className="flex-row flex-wrap gap-1.5">
            {ORG_EDITIONS.map((item) => (
              <Button
                key={item}
                size="compact"
                tone={edition === item ? "primary" : "secondary"}
                label={item}
                onPress={() => setEdition(item)}
              />
            ))}
          </View>
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={m(msg("Seat limit"))}
            value={seatLimit}
            onChangeText={setSeatLimit}
            keyboardType="number-pad"
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canManage || !name.trim()}
            label={m(msg("Create"))}
            onPress={() => void createOrg()}
          />
        </View>
      ) : null}

      {snapshot.orgs.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg("No organizations configured yet."))}
        </Text>
      ) : (
        snapshot.orgs.map((org) => (
          <View key={org.id} className="gap-2 rounded-lg border border-border/60 p-3">
            <View className="gap-0.5">
              <Text className="text-sm font-medium text-foreground">{org.name}</Text>
              <Text className="text-xs text-foreground-muted">
                {`${org.edition} · ${org.memberCount} / ${org.seatLimit} ${m(msg("seats"))}`}
              </Text>
            </View>
            <Button
              size="compact"
              tone="secondary"
              disabled={!canManage}
              label={memberOrgId === org.id ? m(msg("Cancel")) : m(msg("Add Member"))}
              onPress={() => {
                setMemberOrgId(memberOrgId === org.id ? null : org.id);
                setMemberEmail("");
                setMemberRole("member");
              }}
            />

            {memberOrgId === org.id ? (
              <View className="gap-2 rounded-md border border-border p-2.5">
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  placeholder={m(msg("Email or user ID"))}
                  value={memberEmail}
                  onChangeText={setMemberEmail}
                  autoCapitalize="none"
                />
                <View className="flex-row flex-wrap gap-1.5">
                  {ORG_ROLES.map((item) => (
                    <Button
                      key={item}
                      size="compact"
                      tone={memberRole === item ? "primary" : "secondary"}
                      label={item}
                      onPress={() => setMemberRole(item)}
                    />
                  ))}
                </View>
                <Button
                  size="compact"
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
                    }
                  }}
                />
              </View>
            ) : null}

            {org.members.map((member) => (
              <View
                key={member.id}
                className="flex-row items-center justify-between gap-2 border-t border-border/40 pt-2"
              >
                <View className="min-w-0 flex-1">
                  <Text className="text-xs font-medium text-foreground" numberOfLines={1}>
                    {member.displayName || member.email}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {`${member.email} · ${member.role}`}
                  </Text>
                </View>
                <Button
                  size="compact"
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

function accessModeLabel(
  access: OpenBotClientComputerAccess,
  gt: ReturnType<typeof useGT>,
): string {
  switch (access) {
    case "ask":
      return gt`Ask before running`;
    case "full":
      return gt`Full access`;
  }
}

function McpAccessSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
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
  const runAction = useAtomCommand(serverEnvironment.openbotMcpAccessAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [selectedActions, setSelectedActions] =
    useState<readonly OpenBotMcpAccessPermissionAction[]>(DEFAULT_MCP_ACTIONS);
  const [selectedAgentIds, setSelectedAgentIds] = useState<readonly string[]>([]);
  const [createdKey, setCreatedKey] = useState<CreatedMcpKeyBanner | null>(null);
  const [editingKeyName, setEditingKeyName] = useState<string | null>(null);
  const [editActions, setEditActions] = useState<readonly OpenBotMcpAccessPermissionAction[]>([]);
  const [editAgentIds, setEditAgentIds] = useState<readonly string[]>([]);
  const [editRunsPerHour, setEditRunsPerHour] = useState("");
  const [editMaxConcurrent, setEditMaxConcurrent] = useState("");
  const [editBudgetUsd, setEditBudgetUsd] = useState("");

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <Text className="text-xs text-danger">
        <T>Could not load MCP Access status.</T>
      </Text>
    );
  }
  const state = AsyncResult.getOrElse(stateResult, () => null);
  if (!state) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Loading MCP Access…</T>
      </Text>
    );
  }

  const availableActions = state.actions.length > 0 ? state.actions : OPENBOT_MCP_ACCESS_ACTIONS;

  const dispatch = async (input: OpenBotMcpAccessAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(gt`MCP Access`, res);
    }
    return res;
  };

  const copyValue = (target: string, value: string) => {
    copyTextWithHaptic(value, { target });
    setCopiedTarget(target);
  };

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
      setCreating(false);
    }
  };

  const handleRevokeKey = (name: string) => {
    Dialog.confirm({
      title: gt`Revoke API key?`,
      message: name,
      confirmText: gt`Revoke`,
      destructive: true,
      onConfirm: () => {
        void dispatch({ _tag: "revokeKey", name });
      },
    });
  };

  return (
    <View className="gap-3">
      <View className="gap-2 rounded-lg border border-border/60 p-3">
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-sm font-medium text-foreground">
              <T>Enable MCP Access</T>
            </Text>
            <View className="flex-row flex-wrap items-center gap-1.5">
              <View
                className={
                  state.running
                    ? "rounded-full bg-primary/20 px-2 py-0.5"
                    : "rounded-full bg-subtle px-2 py-0.5"
                }
              >
                <Text
                  className={
                    state.running
                      ? "font-t3-medium text-xs text-primary-text"
                      : "font-t3-medium text-xs text-foreground-muted"
                  }
                >
                  {state.running ? <T>Running</T> : <T>Stopped</T>}
                </Text>
              </View>
            </View>
          </View>
          <Switch
            value={state.enabled}
            disabled={busy || !canManage}
            onValueChange={(enabled) => {
              void dispatch({ _tag: "setEnabled", enabled });
            }}
          />
        </View>

        {state.endpointUrl ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => copyValue("endpoint", state.endpointUrl!)}
            className="gap-1 rounded-md bg-subtle p-2.5 active:opacity-70"
          >
            <View className="flex-row items-center justify-between gap-2">
              <Text className="font-t3-medium text-xs text-foreground-muted">
                <T>Endpoint URL</T>
              </Text>
              <Text className="text-xs text-primary-text">
                {copiedTarget === "endpoint" ? <T>Copied</T> : <T>Tap to copy</T>}
              </Text>
            </View>
            <Text selectable numberOfLines={2} className="text-xs text-foreground">
              {state.endpointUrl}
            </Text>
          </Pressable>
        ) : (
          <Text className="text-xs text-foreground-muted">
            <T>Enable MCP Access to expose an endpoint URL.</T>
          </Text>
        )}
      </View>

      {createdKey ? (
        <View className="gap-2 rounded-lg border border-primary/40 bg-primary/10 p-3">
          <Text className="font-t3-semibold text-xs text-foreground">
            <T>
              API key created for <Var>{createdKey.name}</Var>
            </T>
          </Text>
          <Text className="text-xs text-foreground-muted">
            <T>Copy this secret now. It will not be shown again.</T>
          </Text>
          {createdKey.connection?.apiKey ? (
            <View className="rounded-md bg-card p-2">
              <Text selectable className="text-xs text-foreground">
                {createdKey.connection.apiKey}
              </Text>
            </View>
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            {createdKey.connection?.apiKey ? (
              <Button
                size="compact"
                tone="primary"
                label={copiedTarget === "apiKey" ? gt`Copied` : gt`Copy API key`}
                onPress={() => copyValue("apiKey", createdKey.connection!.apiKey)}
              />
            ) : null}
            {createdKey.config ? (
              <Button
                size="compact"
                tone="secondary"
                label={copiedTarget === "config" ? gt`Copied` : gt`Copy config`}
                onPress={() => copyValue("config", createdKey.config!)}
              />
            ) : null}
            <Button
              size="compact"
              tone="secondary"
              label={gt`Dismiss`}
              onPress={() => setCreatedKey(null)}
            />
          </View>
        </View>
      ) : null}

      <Button
        size="compact"
        tone="secondary"
        disabled={!canManage}
        label={creating ? gt`Cancel` : gt`Create API key`}
        onPress={() => setCreating((prev) => !prev)}
      />

      {creating ? (
        <View className="gap-2 rounded-lg border border-border p-3">
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={gt`Key name`}
            value={keyName}
            onChangeText={setKeyName}
            autoCapitalize="none"
          />
          <Text className="text-xs font-medium text-foreground-muted">
            <T>Permissions</T>
          </Text>
          <View className="flex-row flex-wrap gap-1.5">
            {availableActions.map((action) => (
              <Button
                key={action}
                size="compact"
                tone={selectedActions.includes(action) ? "primary" : "secondary"}
                label={action}
                onPress={() => toggleAction(action)}
              />
            ))}
          </View>
          {state.agents.length > 0 ? (
            <View className="gap-1.5">
              <Text className="text-xs font-medium text-foreground-muted">
                <T>Authorized bots (select at least one)</T>
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {state.agents.map((agent) => (
                  <Button
                    key={agent.id}
                    size="compact"
                    tone={selectedAgentIds.includes(agent.id) ? "primary" : "secondary"}
                    label={agent.name}
                    onPress={() => toggleAgent(agent.id)}
                  />
                ))}
              </View>
            </View>
          ) : null}
          <Button
            size="compact"
            tone="primary"
            disabled={
              busy ||
              !canManage ||
              !keyName.trim() ||
              selectedActions.length === 0 ||
              (state.agents.length > 0 && selectedAgentIds.length === 0)
            }
            label={gt`Create key`}
            onPress={() => void handleCreateKey()}
          />
        </View>
      ) : null}

      <View className="gap-2">
        <Text className="text-xs font-medium text-foreground-muted">
          <T>
            API Keys (<Var>{state.grants.length}</Var>)
          </T>
        </Text>
        {state.grants.length === 0 ? (
          <Text className="text-xs text-foreground-muted">
            <T>No API keys created yet.</T>
          </Text>
        ) : (
          state.grants.map((grant) => (
            <View key={grant.name} className="gap-2 rounded-lg border border-border/60 p-3">
              <View className="gap-0.5">
                <Text className="text-sm font-medium text-foreground">{grant.name}</Text>
                <Text className="text-xs text-foreground-muted">
                  {`${grant.keyPreview} · ${grant.actions.join(", ")}`}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  <T>
                    <Var>{grant.used}</Var> / <Var>{grant.runsPerHour}</Var> runs per hour
                  </T>
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-2">
                {state.endpointUrl ? (
                  <>
                    <Button
                      size="compact"
                      tone="secondary"
                      label={copiedTarget === `url:${grant.name}` ? gt`Copied` : gt`Copy URL`}
                      onPress={() => copyValue(`url:${grant.name}`, state.endpointUrl!)}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      label={
                        copiedTarget === `stdio:${grant.name}` ? gt`Copied` : gt`Copy stdio config`
                      }
                      onPress={() =>
                        copyValue(
                          `stdio:${grant.name}`,
                          JSON.stringify(
                            {
                              mcpServers: {
                                [grant.name]: {
                                  command: "npx",
                                  args: ["-y", "mcp-remote", state.endpointUrl],
                                },
                              },
                            },
                            null,
                            2,
                          ),
                        )
                      }
                    />
                  </>
                ) : null}
                {canManage ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    label={editingKeyName === grant.name ? gt`Cancel` : gt`Edit`}
                    onPress={() => beginEditKey(grant)}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="danger"
                  disabled={busy || !canManage}
                  label={gt`Revoke`}
                  onPress={() => handleRevokeKey(grant.name)}
                />
              </View>
              {editingKeyName === grant.name ? (
                <View className="gap-2 border-t border-border/50 pt-2">
                  <Text className="text-xs font-medium text-foreground-muted">
                    <T>Permissions</T>
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    {availableActions.map((action) => (
                      <Button
                        key={action}
                        size="compact"
                        tone={editActions.includes(action) ? "primary" : "secondary"}
                        label={action}
                        onPress={() => toggleEditAction(action)}
                      />
                    ))}
                  </View>
                  {state.agents.length > 0 ? (
                    <View className="gap-1.5">
                      <Text className="text-xs font-medium text-foreground-muted">
                        <T>Authorized bots</T>
                      </Text>
                      <View className="flex-row flex-wrap gap-1.5">
                        {state.agents.map((agent) => (
                          <Button
                            key={agent.id}
                            size="compact"
                            tone={editAgentIds.includes(agent.id) ? "primary" : "secondary"}
                            label={agent.name}
                            onPress={() => toggleEditAgent(agent.id)}
                          />
                        ))}
                      </View>
                    </View>
                  ) : null}
                  <TextInput
                    className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                    value={editRunsPerHour}
                    onChangeText={setEditRunsPerHour}
                    keyboardType="number-pad"
                    placeholder={gt`Runs per hour`}
                  />
                  <TextInput
                    className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                    value={editMaxConcurrent}
                    onChangeText={setEditMaxConcurrent}
                    keyboardType="number-pad"
                    placeholder={gt`Max concurrent runs (optional)`}
                  />
                  <TextInput
                    className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                    value={editBudgetUsd}
                    onChangeText={setEditBudgetUsd}
                    keyboardType="decimal-pad"
                    placeholder={gt`Budget USD (optional)`}
                  />
                  <Button
                    size="compact"
                    tone="primary"
                    disabled={busy || !canManage || !editFieldsValid}
                    label={gt`Save changes`}
                    onPress={() => void handleUpdateKey(grant)}
                  />
                </View>
              ) : null}
            </View>
          ))
        )}
      </View>

      {state.activity.length > 0 ? (
        <View className="gap-1.5 rounded-lg border border-border/60 p-3">
          <Text className="text-xs font-medium text-foreground-muted">
            <T>
              Recent MCP activity (<Var>{state.activity.length}</Var>)
            </T>
          </Text>
          {state.activity.slice(0, 10).map((entry) => (
            <View
              key={`${entry.at}:${entry.name}:${entry.action}`}
              className="flex-row items-center justify-between gap-2 border-t border-border-subtle pt-1"
            >
              <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                {`${entry.name} · ${entry.action}`}
              </Text>
              <Text className="text-xs text-foreground-muted">{entry.outcome}</Text>
            </View>
          ))}
        </View>
      ) : null}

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

function mcpServerAccessLevelLabel(
  level: OpenBotMcpServerAccessLevel,
  gt: ReturnType<typeof useGT>,
): string {
  switch (level) {
    case "none":
      return gt`None`;
    case "use":
      return gt`Use`;
    case "manage":
      return gt`Manage`;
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
  const gt = useGT();
  const [newServerId, setNewServerId] = useState("");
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
    <View className="gap-3 border-t border-border/60 pt-3">
      <View className="gap-1">
        <Text className="text-xs font-semibold text-foreground">
          <T>MCP Server Permissions</T>
        </Text>
        <Text className="text-xs text-foreground-muted">
          <T>Set per-server access levels (none, use, manage), bot scopes, and role overrides.</T>
        </Text>
      </View>

      {canEditRules ? (
        <View className="flex-row items-center gap-2">
          <TextInput
            className="min-w-0 flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
            value={newServerId}
            onChangeText={setNewServerId}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={gt`MCP server ID (e.g. linear)`}
          />
          <Button
            size="compact"
            tone="secondary"
            disabled={busy || !newServerId.trim()}
            label={gt`Add rule`}
            onPress={() => void handleAddServerRule()}
          />
        </View>
      ) : null}

      {serverIds.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          <T>No third-party MCP servers configured yet.</T>
        </Text>
      ) : (
        <View className="gap-2">
          {serverIds.map((serverId) => {
            const rule = serverRules?.[serverId] ?? DEFAULT_OPENBOT_MCP_SERVER_ACCESS;
            const hasCustomRule = serverRules !== undefined && Object.hasOwn(serverRules, serverId);
            const myLevel = mineLevels[serverId];
            const expanded = expandedServerId === serverId;

            return (
              <View key={serverId} className="gap-2 rounded-lg border border-border/60 p-2.5">
                <View className="flex-row items-center justify-between gap-2">
                  <Text
                    className="min-w-0 flex-1 font-t3-medium text-xs text-foreground"
                    numberOfLines={1}
                  >
                    {serverId}
                  </Text>
                  {!canEditRules && myLevel ? (
                    <View className="rounded-full bg-subtle px-2 py-0.5">
                      <Text className="text-[11px] text-foreground-muted">
                        {mcpServerAccessLevelLabel(myLevel, gt)}
                      </Text>
                    </View>
                  ) : null}
                  {canEditRules && hasCustomRule ? (
                    <Button
                      size="compact"
                      tone="text"
                      disabled={busy}
                      label={gt`Reset`}
                      onPress={() =>
                        void dispatch({ _tag: "removeServerAccess", mcpServerId: serverId })
                      }
                    />
                  ) : null}
                </View>

                {canEditRules ? (
                  <>
                    <View className="gap-1">
                      <Text className="text-[11px] text-foreground-muted">
                        <T>Default access</T>
                      </Text>
                      <View className="flex-row flex-wrap gap-1.5">
                        {OPENBOT_MCP_SERVER_ACCESS_LEVELS.map((level) => (
                          <Button
                            key={level}
                            size="compact"
                            tone={rule.everyone === level ? "primary" : "secondary"}
                            disabled={busy}
                            label={mcpServerAccessLevelLabel(level, gt)}
                            onPress={() => void saveRule(serverId, { ...rule, everyone: level })}
                          />
                        ))}
                      </View>
                    </View>

                    <Button
                      size="compact"
                      tone="text"
                      label={expanded ? gt`Hide bot & role rules` : gt`Bot & role rules`}
                      onPress={() => setExpandedServerId(expanded ? null : serverId)}
                    />

                    {expanded ? (
                      <View className="gap-2 border-t border-border-subtle pt-2">
                        {agents.length > 0 ? (
                          <View className="gap-1.5">
                            <View className="flex-row items-center justify-between gap-2">
                              <Text className="text-[11px] text-foreground-muted">
                                <T>All bots allowed</T>
                              </Text>
                              <Switch
                                value={rule.agents === null}
                                disabled={busy}
                                onValueChange={(allBots) =>
                                  void saveRule(serverId, {
                                    ...rule,
                                    agents: allBots ? null : agents.map((a) => a.id),
                                  })
                                }
                              />
                            </View>
                            <View className="flex-row flex-wrap gap-1.5">
                              {agents.map((agent) => {
                                const allowed =
                                  rule.agents === null || rule.agents.includes(agent.id);
                                return (
                                  <Button
                                    key={agent.id}
                                    size="compact"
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

                        <View className="gap-1.5">
                          <Text className="text-[11px] text-foreground-muted">
                            <T>Role overrides</T>
                          </Text>
                          {ORG_ROLES.map((role) => {
                            const override = rule.roles[role] ?? null;
                            return (
                              <View
                                key={role}
                                className="flex-row flex-wrap items-center justify-between gap-1.5"
                              >
                                <Text className="text-xs text-foreground">{role}</Text>
                                <View className="flex-row flex-wrap gap-1">
                                  <Button
                                    size="compact"
                                    tone={override === null ? "primary" : "secondary"}
                                    disabled={busy}
                                    label={gt`Default`}
                                    onPress={() =>
                                      void handleSetRoleLevel(serverId, rule, role, null)
                                    }
                                  />
                                  {OPENBOT_MCP_SERVER_ACCESS_LEVELS.map((level) => (
                                    <Button
                                      key={level}
                                      size="compact"
                                      tone={override === level ? "primary" : "secondary"}
                                      disabled={busy}
                                      label={mcpServerAccessLevelLabel(level, gt)}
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
  const gt = useGT();
  const [selectedGrant, setSelectedGrant] = useState(grants[0]?.name ?? "");
  const [createdInvite, setCreatedInvite] = useState<string | null>(null);
  const [redeemCode, setRedeemCode] = useState("");
  const [redeemName, setRedeemName] = useState("");
  const activeGrant = grants.some((g) => g.name === selectedGrant)
    ? selectedGrant
    : (grants[0]?.name ?? "");

  return (
    <View className="gap-3 border-t border-border/60 pt-3">
      <View className="gap-2">
        <Text className="text-xs font-semibold text-foreground">
          <T>Invites &amp; Server Links</T>
        </Text>
        {grants.length > 0 && canManage ? (
          <View className="gap-2 rounded-lg border border-border/60 p-2.5">
            <Text className="text-xs text-foreground-muted">
              <T>Create invite from an existing key</T>
            </Text>
            <View className="flex-row flex-wrap gap-1.5">
              {grants.map((grant) => (
                <Button
                  key={grant.name}
                  size="compact"
                  tone={activeGrant === grant.name ? "primary" : "secondary"}
                  label={grant.name}
                  onPress={() => setSelectedGrant(grant.name)}
                />
              ))}
            </View>
            <Button
              size="compact"
              tone="secondary"
              disabled={busy || !activeGrant}
              label={gt`Create invite`}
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
              <View className="gap-1.5">
                <Text selectable className="text-xs text-foreground-muted">
                  {createdInvite}
                </Text>
                <Button
                  size="compact"
                  tone="secondary"
                  label={gt`Copy invite`}
                  onPress={() => void copyTextWithHaptic(createdInvite)}
                />
              </View>
            ) : null}
          </View>
        ) : null}

        {canManage ? (
          <View className="gap-2 rounded-lg border border-border/60 p-2.5">
            <Text className="text-xs text-foreground-muted">
              <T>Redeem invite from another OpenBot server</T>
            </Text>
            <TextInput
              className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
              value={redeemCode}
              onChangeText={setRedeemCode}
              autoCapitalize="none"
              placeholder={gt`Paste invite token or URL`}
            />
            <TextInput
              className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
              value={redeemName}
              onChangeText={setRedeemName}
              placeholder={gt`Display name (optional)`}
            />
            <Button
              size="compact"
              tone="primary"
              disabled={busy || !redeemCode.trim()}
              label={gt`Redeem invite`}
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
          <View className="gap-2">
            {links.map((link) => (
              <View key={link.hostId} className="gap-2 rounded-lg border border-border/60 p-2.5">
                <Text className="text-xs font-medium text-foreground">{link.name}</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  {link.hostId}
                </Text>
                <View className="flex-row gap-2">
                  <Button
                    size="compact"
                    tone={link.enabled ? "primary" : "secondary"}
                    disabled={busy || !canManage}
                    label={link.enabled ? gt`Enabled` : gt`Disabled`}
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
                    size="compact"
                    tone="danger"
                    disabled={busy || !canManage}
                    label={gt`Remove`}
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
    </View>
  );
}

function AgentExtrasSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const stateResult = useAtomValue(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotAgentExtrasAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAgentExtrasAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <Text className="text-xs text-danger">
        <T>Could not load Agent Extras & Voice settings.</T>
      </Text>
    );
  }
  const extras = AsyncResult.getOrElse(stateResult, () => null);
  if (!extras) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Loading Agent Extras & Voice…</T>
      </Text>
    );
  }

  const dispatch = async (input: OpenBotAgentExtrasAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(gt`Agent Extras & Voice`, res);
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
      label: gt`Background Compaction`,
      value: extras.backgroundCompaction.enabled,
      onChange: (enabled) => void dispatch({ _tag: "setBackgroundCompaction", enabled }),
    },
    {
      key: "promptSuggestions",
      label: gt`Prompt Suggestions`,
      value: extras.promptSuggestions.enabled,
      onChange: (enabled) => void dispatch({ _tag: "setPromptSuggestions", enabled }),
    },
    {
      key: "apiReference",
      label: gt`Automatic API Reference`,
      value: extras.apiReference.enabled,
      onChange: (enabled) => void dispatch({ _tag: "setApiReference", enabled }),
    },
    {
      key: "spokenReplies",
      label: gt`Spoken Replies`,
      value: extras.voiceAudio.spokenReplies,
      onChange: (spokenReplies) => void dispatch({ _tag: "setVoiceAudio", spokenReplies }),
    },
    {
      key: "readRepliesAloud",
      label: gt`Read Replies Aloud`,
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
    }
  };

  const handleClearKey = async () => {
    const res = await dispatch({ _tag: "clearGeminiLiveKey" });
    if (res._tag === "Success") {
      setGeminiKey("");
    }
  };

  return (
    <View className="gap-3">
      <View className="gap-2 rounded-lg border border-border/60 p-3">
        {toggleItems.map((item) => (
          <View key={item.key} className="flex-row items-center justify-between gap-3 py-1">
            <Text className="flex-1 text-sm text-foreground">{item.label}</Text>
            <Switch
              value={item.value}
              disabled={busy || !canManage}
              onValueChange={item.onChange}
            />
          </View>
        ))}
      </View>

      <View className="gap-2.5 rounded-lg border border-border/60 p-3">
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text className="text-sm font-medium text-foreground">
            <T>Gemini Live</T>
          </Text>
          <View
            className={
              extras.geminiLive.configured
                ? "rounded-full bg-primary/20 px-2 py-0.5"
                : "rounded-full bg-subtle px-2 py-0.5"
            }
          >
            <Text
              className={
                extras.geminiLive.configured
                  ? "font-t3-medium text-xs text-primary-text"
                  : "font-t3-medium text-xs text-foreground-muted"
              }
            >
              {extras.geminiLive.configured ? <T>Configured</T> : <T>Not configured</T>}
            </Text>
          </View>
        </View>

        {extras.geminiLive.keyPreview ? (
          <Text className="text-xs text-foreground-muted">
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
          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
          placeholder={gt`Gemini Live API key`}
          value={geminiKey}
          onChangeText={setGeminiKey}
          secureTextEntry
          autoCapitalize="none"
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !canManage || !geminiKey.trim()}
            label={gt`Save`}
            onPress={() => void handleSaveKey()}
          />
          {extras.geminiLive.configured ? (
            <Button
              size="compact"
              tone="danger"
              disabled={busy || !canManage}
              label={gt`Clear`}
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
  const gt = useGT();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const [selectedBotId, setSelectedBotId] = useState(bots[0]?.id ?? "");
  const effectiveBotId = bots.some((b) => b.id === selectedBotId)
    ? selectedBotId
    : (bots[0]?.id ?? "");

  if (bots.length === 0) return null;
  return (
    <View className="gap-2 rounded-md border border-border/60 p-2.5">
      <Text className="text-xs font-medium text-foreground">
        <T>Start Gemini Live session</T>
      </Text>
      <View className="flex-row flex-wrap gap-1.5">
        {bots.map((bot) => (
          <Button
            key={bot.id}
            size="compact"
            tone={effectiveBotId === bot.id ? "primary" : "secondary"}
            label={bot.name}
            onPress={() => setSelectedBotId(bot.id)}
          />
        ))}
      </View>
      <Button
        size="compact"
        tone="primary"
        disabled={busy || !effectiveBotId}
        label={gt`Start Live Session`}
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
  const gt = useGT();
  const [askText, setAskText] = useState("");
  return (
    <View className="gap-2 rounded-md bg-subtle p-2.5">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-medium text-xs text-foreground">
            <T>Active voice session</T>
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {activeAgentId ?? sessionId}
          </Text>
        </View>
        <Button
          size="compact"
          tone="danger"
          disabled={busy || !canManage}
          label={gt`Stop`}
          onPress={() => void dispatch({ _tag: "geminiLiveSessionStop", sessionId })}
        />
      </View>
      {canManage ? (
        <View className="flex-row items-center gap-1.5">
          <TextInput
            className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
            value={askText}
            onChangeText={setAskText}
            placeholder={gt`Send live prompt to bot…`}
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busy || !askText.trim()}
            label={gt`Send`}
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
  const gt = useGT();
  const stateResult = useAtomValue(
    serverEnvironment.openbotClientComputer({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientComputerAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotClientComputerAction, {
    reportFailure: false,
  });

  const [busyKey, setBusyKey] = useState<string | null>(null);

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <Text className="text-xs text-danger">
        <T>Could not load client computer status.</T>
      </Text>
    );
  }
  const snapshot = AsyncResult.getOrElse(stateResult, () => null);
  if (!snapshot) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Loading connected client computers…</T>
      </Text>
    );
  }

  const dispatch = async (key: string, input: OpenBotClientComputerAction) => {
    setBusyKey(key);
    const res = await runAction({ environmentId, input });
    setBusyKey(null);
    if (res._tag !== "Success") {
      reportOpenBotFailure(gt`Client Computers`, res);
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
    <View className="gap-3">
      <View className="flex-row flex-wrap gap-1.5">
        <View className="rounded-full bg-subtle px-2.5 py-1">
          <Text className="font-t3-medium text-xs text-foreground">
            <T>
              <Var>{snapshot.devices.length}</Var> connected devices
            </T>
          </Text>
        </View>
        <View
          className={
            snapshot.remoteComputerUseActive
              ? "rounded-full bg-primary/20 px-2.5 py-1"
              : "rounded-full bg-subtle px-2.5 py-1"
          }
        >
          <Text
            className={
              snapshot.remoteComputerUseActive
                ? "font-t3-medium text-xs text-primary-text"
                : "font-t3-medium text-xs text-foreground-muted"
            }
          >
            {snapshot.remoteComputerUseActive ? (
              <T>Remote computer use active</T>
            ) : snapshot.remoteComputerUseAvailable ? (
              <T>Remote computer use ready</T>
            ) : (
              <T>Remote computer use idle</T>
            )}
          </Text>
        </View>
      </View>

      <View className="gap-2">
        <Text className="text-xs font-medium text-foreground-muted">
          <T>Connected Companion Devices</T>
        </Text>
        {snapshot.devices.length === 0 ? (
          <Text className="text-xs text-foreground-muted">
            <T>No companion devices connected right now.</T>
          </Text>
        ) : (
          snapshot.devices.map((device) => (
            <View key={device.sessionId} className="gap-2 rounded-lg border border-border/60 p-3">
              <View className="gap-1">
                <Text className="text-sm font-medium text-foreground">{device.name}</Text>
                <View className="flex-row flex-wrap items-center gap-1.5">
                  <View className="rounded-full bg-subtle px-2 py-0.5">
                    <Text className="text-xs text-foreground">
                      {platformLabel(device.platform)}
                    </Text>
                  </View>
                  <View className="rounded-full bg-subtle px-2 py-0.5">
                    <Text className="text-xs text-foreground-muted">
                      {device.status === "connected" ? <T>Connected</T> : <T>Reconnecting</T>}
                    </Text>
                  </View>
                  {device.computerUse ? (
                    <View className="rounded-full bg-primary/20 px-2 py-0.5">
                      <Text className="font-t3-medium text-xs text-primary-text">
                        <T>Computer Use</T>
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  {`${accessModeLabel(device.access, gt)} · ${device.shell}`}
                </Text>
              </View>
              <View className="flex-row">
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busyKey !== null || !canManage}
                  label={gt`Disconnect`}
                  onPress={() => handleDisconnectDevice(device)}
                />
              </View>
            </View>
          ))
        )}
      </View>

      <View className="gap-2 border-t border-border/60 pt-2">
        <Text className="text-xs font-medium text-foreground-muted">
          <T>Active Remote Computer-Use Sessions</T>
        </Text>
        {snapshot.sessions.length === 0 ? (
          <Text className="text-xs text-foreground-muted">
            <T>No active remote computer-use sessions.</T>
          </Text>
        ) : (
          snapshot.sessions.map((session) => (
            <View key={session.tapId} className="gap-2 rounded-lg border border-border/60 p-3">
              <View className="flex-row items-center justify-between gap-2">
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm font-medium text-foreground" numberOfLines={1}>
                    {session.agentName}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {`${session.serverName} · ${session.active && !session.stopped ? gt`Active` : gt`Stopped`}`}
                  </Text>
                </View>
                <Button
                  size="compact"
                  tone="danger"
                  disabled={busyKey !== null || !canManage || !session.active || session.stopped}
                  label={gt`Stop`}
                  onPress={() => handleStopSession(session)}
                />
              </View>
            </View>
          ))
        )}
      </View>
    </View>
  );
}
