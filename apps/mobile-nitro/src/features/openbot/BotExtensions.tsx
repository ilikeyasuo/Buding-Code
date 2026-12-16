import { useAtomValue } from "@effect/atom-react";
import { type AtomCommandResult, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotCatalogPlugin,
  OpenBotExtensionsAction,
  OpenBotExtensionsResult,
  OpenBotExtensionsSnapshot,
  OpenBotHostedSiteVisibility,
  OpenBotNearNetwork,
  OpenBotOrgEdition,
  OpenBotOrgRole,
  OpenBotRemoteDesktopProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type ExtensionsTab = "plugins" | "sites" | "near" | "remoteDesktop" | "processes" | "orgs";

const SITE_VISIBILITIES: readonly OpenBotHostedSiteVisibility[] = ["public", "org", "private"];
const NEAR_NETWORKS: readonly OpenBotNearNetwork[] = ["testnet", "mainnet"];
const REMOTE_DESKTOP_PROVIDERS: readonly OpenBotRemoteDesktopProvider[] = [
  "sunshine",
  "vnc",
  "screen-gateway",
];
const ORG_EDITIONS: readonly OpenBotOrgEdition[] = ["personal", "team", "enterprise"];
const ORG_ROLES: readonly OpenBotOrgRole[] = ["owner", "admin", "member", "viewer"];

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

export function BotExtensions({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();

  return (
    <GroupedSection title={m(msg("Extensions & Platform"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen((prev) => !prev)}
        />
        {open ? <ExtensionsContent environmentId={environmentId} /> : null}
      </View>
    </GroupedSection>
  );
}

function ExtensionsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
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
    { id: "remoteDesktop", label: m(msg("Remote Desktop")) },
    { id: "processes", label: `${m(msg("Processes"))} (${snapshot.processes.length})` },
    { id: "orgs", label: `${m(msg("Organizations"))} (${snapshot.orgs.length})` },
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
        <PluginsSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "sites" ? (
        <HostedSitesSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "near" ? (
        <NearWalletSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "remoteDesktop" ? (
        <RemoteDesktopSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "processes" ? (
        <ProcessesSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "orgs" ? (
        <OrganizationsSection snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
    </View>
  );
}

function PluginsSection({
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
  const [catalog, setCatalog] = useState<readonly OpenBotCatalogPlugin[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const browseCatalog = async () => {
    setBusy(true);
    const res = await dispatch({ _tag: "listCatalog" });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "catalog") {
      setCatalog(res.value.plugins);
    }
  };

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
  const wallet = snapshot.nearWallet;
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [networkDraft, setNetworkDraft] = useState<OpenBotNearNetwork | null>(null);
  const [accountIdDraft, setAccountIdDraft] = useState<string | null>(null);
  const [privateKey, setPrivateKey] = useState("");
  const [originAsset, setOriginAsset] = useState("nep141:wrap.near");
  const [destinationAsset, setDestinationAsset] = useState("nep141:usdc.near");
  const [quoteAmount, setQuoteAmount] = useState("1000000000000000000000000");
  const [quoteSummary, setQuoteSummary] = useState<string | null>(null);

  const network = networkDraft ?? wallet.network;
  const accountId = accountIdDraft ?? wallet.accountId ?? "";
  const pendingRequests = wallet.pendingRequests.filter((req) => req.status === "pending");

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
          <Text color={theme.secondary} fontSize={12}>
            {`${m(msg("Balance"))}: ${wallet.balanceNear ? `${wallet.balanceNear} NEAR` : "-"}`}
          </Text>
        ) : null}
        {wallet.lastTxHash ? (
          <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
            {`${m(msg("Last tx"))}: ${wallet.lastTxHash}`}
          </Text>
        ) : null}
        {wallet.connected ? (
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

function RemoteDesktopSection({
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
  const rd = snapshot.remoteDesktop;
  const [busy, setBusy] = useState(false);
  const [pairKey, setPairKey] = useState(0);
  const [providerDraft, setProviderDraft] = useState<OpenBotRemoteDesktopProvider | null>(null);
  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [fpsDraft, setFpsDraft] = useState<string | null>(null);
  const [bitrateDraft, setBitrateDraft] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const [clientName, setClientName] = useState("");

  const provider = providerDraft ?? rd.provider;
  const port = portDraft ?? String(rd.port);
  const fps = fpsDraft ?? String(rd.fps);
  const bitrateKbps = bitrateDraft ?? String(rd.bitrateKbps);

  const saveSettings = async () => {
    const parsedPort = parsePositiveInt(port);
    const parsedFps = parsePositiveInt(fps);
    const parsedBitrate = parsePositiveInt(bitrateKbps);
    setBusy(true);
    const res = await dispatch({
      _tag: "configureRemoteDesktop",
      provider,
      ...(parsedPort !== undefined ? { port: parsedPort } : {}),
      ...(parsedFps !== undefined ? { fps: parsedFps } : {}),
      ...(parsedBitrate !== undefined ? { bitrateKbps: parsedBitrate } : {}),
    });
    setBusy(false);
    if (res._tag === "Success") {
      setProviderDraft(null);
      setPortDraft(null);
      setFpsDraft(null);
      setBitrateDraft(null);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 6, padding: 12 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {`${rd.running ? m(msg("Streaming")) : m(msg("Stopped"))} · ${rd.hostAddress}:${rd.port}`}
        </Text>
        <Text color={theme.secondary} fontSize={12}>
          {rd.sunshineInstalled ? m(msg("Sunshine installed")) : m(msg("Sunshine not installed"))}
        </Text>
        {rd.remoteDesktopCapabilities?.runtimePath ? (
          <Text color={theme.secondary} fontSize={12} numberOfLines={1}>
            {`${m(msg("Runtime"))}: ${rd.remoteDesktopCapabilities.runtimePath}`}
          </Text>
        ) : null}
        {rd.remoteDesktopCapabilities ? (
          <Text color={theme.secondary} fontSize={12}>
            {`${m(msg("Active sessions"))}: ${rd.remoteDesktopCapabilities.activeSessions}`}
          </Text>
        ) : null}
        {rd.lastError ? (
          <Text color={theme.danger} fontSize={12}>
            {rd.lastError}
          </Text>
        ) : null}
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
            tone={rd.running ? "danger" : "primary"}
            disabled={busy || !canManage}
            label={rd.running ? m(msg("Stop Streaming")) : m(msg("Start Streaming"))}
            onPress={async () => {
              setBusy(true);
              await dispatch({
                _tag: rd.running ? "stopRemoteDesktop" : "startRemoteDesktop",
              });
              setBusy(false);
            }}
          />
          <Button
            compact
            tone="secondary"
            disabled={busy || !canManage || (!rd.enabled && !rd.running)}
            label={m(msg("New Session"))}
            onPress={async () => {
              setBusy(true);
              await dispatch({ _tag: "createRemoteSession" });
              setBusy(false);
            }}
          />
        </View>
        {rd.displays && rd.displays.length > 0 ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {rd.displays.map((display) => (
              <Button
                key={display.id}
                compact
                tone={rd.selectedDisplayId === display.id ? "primary" : "secondary"}
                disabled={busy || !canManage}
                label={display.label}
                onPress={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "selectRemoteDisplay", displayId: display.id });
                  setBusy(false);
                }}
              />
            ))}
          </View>
        ) : null}
        {rd.sessions && rd.sessions.length > 0
          ? rd.sessions.map((session) => (
              <View
                key={session.id}
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: 8,
                }}
                style={{ background: theme.groupedCard, cornerRadius: 8 }}
              >
                <Text color={theme.foreground} fontSize={12} numberOfLines={1}>
                  {`${session.id} · ${session.phase}`}
                </Text>
                <Button
                  compact
                  tone="danger"
                  disabled={busy || !canManage}
                  label={m(msg("Close"))}
                  onPress={async () => {
                    setBusy(true);
                    await dispatch({ _tag: "closeRemoteSession", sessionId: session.id });
                    setBusy(false);
                  }}
                />
              </View>
            ))
          : null}
      </View>

      <View layout={{ gap: 8, padding: 12 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {REMOTE_DESKTOP_PROVIDERS.map((item) => (
            <Button
              key={item}
              compact
              tone={provider === item ? "primary" : "secondary"}
              label={item}
              onPress={() => setProviderDraft(item)}
            />
          ))}
        </View>
        <TextInput
          defaultValue={port}
          onTextChanged={(event) => setPortDraft(event.text)}
          placeholder={m(msg("Port"))}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          defaultValue={fps}
          onTextChanged={(event) => setFpsDraft(event.text)}
          placeholder={m(msg("FPS"))}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          defaultValue={bitrateKbps}
          onTextChanged={(event) => setBitrateDraft(event.text)}
          placeholder={m(msg("Bitrate (kbps)"))}
          layout={{ minHeight: 34 }}
        />
        <Button
          compact
          tone="secondary"
          disabled={busy || !canManage}
          label={m(msg("Save Settings"))}
          onPress={() => void saveSettings()}
        />
      </View>

      <View
        key={`pair-${pairKey}`}
        layout={{ gap: 8, padding: 12 }}
        style={{ background: theme.subtle, cornerRadius: 10 }}
      >
        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
          {m(msg("Pair Moonlight / Remote Client"))}
        </Text>
        <TextInput
          defaultValue={pin}
          onTextChanged={(event) => setPin(event.text)}
          placeholder={m(msg("4-digit pairing PIN"))}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          defaultValue={clientName}
          onTextChanged={(event) => setClientName(event.text)}
          placeholder={m(msg("Client name (optional)"))}
          layout={{ minHeight: 34 }}
        />
        <Button
          compact
          tone="secondary"
          disabled={busy || !canManage || !pin.trim()}
          label={m(msg("Pair Client"))}
          onPress={async () => {
            setBusy(true);
            const res = await dispatch({
              _tag: "pairRemoteDesktop",
              pin: pin.trim(),
              ...(clientName.trim() ? { clientName: clientName.trim() } : {}),
            });
            setBusy(false);
            if (res._tag === "Success") {
              setPin("");
              setClientName("");
              setPairKey((k) => k + 1);
            }
          }}
        />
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
