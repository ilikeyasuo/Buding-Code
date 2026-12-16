import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotBackgroundProcessStatus,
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
import { T, useGT, useMessages, Var } from "gt-react";
import {
  Building2Icon,
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GlobeIcon,
  Link2Icon,
  MonitorPlayIcon,
  PlayIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  UnplugIcon,
  UserPlusIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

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

function processStatusVariant(
  status: OpenBotBackgroundProcessStatus,
): "success" | "outline" | "warning" | "destructive" {
  switch (status) {
    case "running":
      return "success";
    case "stopped":
      return "outline";
    case "exited":
      return "warning";
    case "failed":
      return "destructive";
  }
}

export function BotExtensionsPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const stateResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction);
  const [tab, setTab] = useState<ExtensionsTab>("plugins");

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {formatEnvironmentQueryError(stateResult.cause, messages) ??
          gt`Could not load Extensions & Platform state.`}
      </p>
    );
  }

  const snapshot = AsyncResult.getOrElse(stateResult, () => null);
  if (!snapshot) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading Extensions & Platform…</T>
      </p>
    );
  }

  const dispatch: DispatchAction = (input) => runAction({ environmentId, input });
  const pendingSignCount = snapshot.nearWallet.pendingRequests.filter(
    (req) => req.status === "pending",
  ).length;
  const runningProcessCount = snapshot.processes.filter((proc) => proc.status === "running").length;

  const tabs: ReadonlyArray<{
    readonly id: ExtensionsTab;
    readonly label: string;
    readonly badge?: string | null;
    readonly alert?: boolean;
  }> = [
    {
      id: "plugins",
      label: gt`Plugins`,
      badge: snapshot.plugins.length > 0 ? String(snapshot.plugins.length) : null,
    },
    {
      id: "sites",
      label: gt`Hosted Sites`,
      badge: snapshot.sites.length > 0 ? String(snapshot.sites.length) : null,
    },
    {
      id: "near",
      label: gt`NEAR Wallet`,
      badge: pendingSignCount > 0 ? String(pendingSignCount) : null,
      alert: pendingSignCount > 0,
    },
    {
      id: "remoteDesktop",
      label: gt`Remote Desktop`,
      badge: snapshot.remoteDesktop.running ? gt`Live` : null,
    },
    {
      id: "processes",
      label: gt`Background Processes`,
      badge: runningProcessCount > 0 ? String(runningProcessCount) : null,
    },
    {
      id: "orgs",
      label: gt`Organizations`,
      badge: snapshot.orgs.length > 0 ? String(snapshot.orgs.length) : null,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5 border-b border-border pb-3">
        {tabs.map((item) => (
          <Button
            key={item.id}
            size="xs"
            variant={tab === item.id ? "secondary" : "ghost"}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.badge ? (
              <Badge size="sm" variant={item.alert ? "warning" : "outline"}>
                {item.badge}
              </Badge>
            ) : null}
          </Button>
        ))}
      </div>

      {tab === "plugins" ? (
        <PluginsTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "sites" ? (
        <HostedSitesTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "near" ? (
        <NearWalletTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "remoteDesktop" ? (
        <RemoteDesktopTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "processes" ? (
        <BackgroundProcessesTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "orgs" ? (
        <OrganizationsTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
    </div>
  );
}

function PluginsTab({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [catalogRelayConnected, setCatalogRelayConnected] = useState(false);
  const [catalogPlugins, setCatalogPlugins] = useState<readonly OpenBotCatalogPlugin[]>([]);

  const [showForm, setShowForm] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("general");
  const [version, setVersion] = useState("1.0.0");
  const [description, setDescription] = useState("");

  const handleBrowseCatalog = async () => {
    setBusy(true);
    const res = await dispatch({
      _tag: "listCatalog",
      ...(catalogQuery.trim() ? { query: catalogQuery.trim() } : {}),
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "catalog") {
      setCatalogPlugins(res.value.plugins);
      setCatalogRelayConnected(res.value.relayConnected);
      setCatalogLoaded(true);
    }
  };

  const handleInstallCatalog = async (plugin: OpenBotCatalogPlugin) => {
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
      toastManager.add({ type: "success", title: gt`Plugin installed` });
      setCatalogPlugins((prev) =>
        prev.map((item) => (item.slug === plugin.slug ? { ...item, installed: true } : item)),
      );
    }
  };

  const handleSubmitLocal = async (mode: "install" | "publish") => {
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
            category: category.trim() || "general",
            version: version.trim() || "1.0.0",
          }
        : {
            _tag: "installPlugin",
            slug: cleanSlug,
            name: cleanName,
            description: description.trim(),
            category: category.trim() || "general",
            version: version.trim() || "1.0.0",
            source: "local",
          },
    );
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({
        type: "success",
        title: mode === "publish" ? gt`Plugin published` : gt`Plugin installed`,
      });
      setSlug("");
      setName("");
      setDescription("");
      setShowForm(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PuzzleIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Installed Plugins</T>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage}
            onClick={() => void handleBrowseCatalog()}
          >
            <DownloadIcon className="size-3.5" />
            <T>Browse Relay Catalog</T>
          </Button>
          <Button
            size="xs"
            variant={showForm ? "secondary" : "outline"}
            disabled={!canManage}
            onClick={() => setShowForm((open) => !open)}
          >
            <PlusIcon className="size-3.5" />
            <T>Install / Publish Local</T>
          </Button>
        </div>
      </div>

      {showForm ? (
        <div className="space-y-2.5 rounded-lg border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              size="compact"
              placeholder={gt`Plugin slug (e.g. sales-helper)`}
              aria-label={gt`Plugin slug`}
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Display name`}
              aria-label={gt`Plugin display name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Category`}
              aria-label={gt`Plugin category`}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Version (e.g. 1.0.0)`}
              aria-label={gt`Plugin version`}
              value={version}
              onChange={(event) => setVersion(event.target.value)}
            />
          </div>
          <Input
            size="compact"
            placeholder={gt`Short description`}
            aria-label={gt`Plugin description`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !canManage || !slug.trim() || !name.trim()}
              onClick={() => void handleSubmitLocal("install")}
            >
              <T>Install Local</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage || !slug.trim() || !name.trim()}
              onClick={() => void handleSubmitLocal("publish")}
            >
              <T>Publish to Relay</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setShowForm(false)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.plugins.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No plugins installed yet. Browse the relay catalog or install a local plugin.</T>
        </p>
      ) : (
        <div className="space-y-2">
          {snapshot.plugins.map((plugin) => (
            <div
              key={plugin.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium">{plugin.name}</span>
                  <Badge size="sm" variant="outline">
                    {plugin.slug}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    v{plugin.version}
                  </Badge>
                  <Badge size="sm" variant="secondary">
                    {plugin.source}
                  </Badge>
                  {plugin.syncedMcpServers && plugin.syncedMcpServers.length > 0 ? (
                    <Badge size="sm" variant="success">
                      <T>
                        MCP synced (<Var>{plugin.syncedMcpServers.length}</Var>)
                      </T>
                    </Badge>
                  ) : null}
                </div>
                {plugin.description ? (
                  <p className="text-xs text-muted-foreground">{plugin.description}</p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  aria-label={gt`Toggle ${{ plugin: plugin.name }}`}
                  checked={plugin.enabled}
                  disabled={busy || !canManage}
                  onCheckedChange={(enabled) => {
                    void dispatch({ _tag: "setPluginEnabled", id: plugin.id, enabled });
                  }}
                />
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={busy || !canManage}
                  aria-label={gt`Uninstall ${{ plugin: plugin.name }}`}
                  onClick={async () => {
                    setBusy(true);
                    const res = await dispatch({ _tag: "uninstallPlugin", id: plugin.id });
                    setBusy(false);
                    if (res._tag === "Success") {
                      toastManager.add({ type: "info", title: gt`Plugin uninstalled` });
                    }
                  }}
                >
                  <Trash2Icon className="size-3.5" />
                  <T>Uninstall</T>
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {catalogLoaded ? (
        <div className="space-y-2.5 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium">
                <T>Relay Plugin Catalog</T>
              </span>
              <Badge size="sm" variant={catalogRelayConnected ? "success" : "outline"}>
                {catalogRelayConnected ? <T>Relay connected</T> : <T>Local catalog</T>}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <Input
                size="compact"
                placeholder={gt`Filter catalog…`}
                aria-label={gt`Filter plugin catalog`}
                value={catalogQuery}
                onChange={(event) => setCatalogQuery(event.target.value)}
              />
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleBrowseCatalog()}
              >
                <RefreshCwIcon className="size-3" />
                <T>Search</T>
              </Button>
            </div>
          </div>
          {catalogPlugins.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No matching plugins in catalog.</T>
            </p>
          ) : (
            <div className="space-y-2">
              {catalogPlugins.map((plugin) => (
                <div
                  key={plugin.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium">{plugin.name}</span>
                      <Badge size="sm" variant="outline">
                        {plugin.category}
                      </Badge>
                      <Badge size="sm" variant="outline">
                        v{plugin.version}
                      </Badge>
                    </div>
                    {plugin.description ? (
                      <p className="text-xs text-muted-foreground">{plugin.description}</p>
                    ) : null}
                  </div>
                  {plugin.installed ? (
                    <Badge size="sm" variant="success">
                      <T>Installed</T>
                    </Badge>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy || !canManage}
                      onClick={() => void handleInstallCatalog(plugin)}
                    >
                      <DownloadIcon className="size-3.5" />
                      <T>Install</T>
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

function HostedSitesTab({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<OpenBotHostedSiteVisibility>("public");
  const [htmlContent, setHtmlContent] = useState(
    "<!doctype html><html><body><h1>Hello from OpenBot</h1></body></html>",
  );

  const visibilityLabel = (value: OpenBotHostedSiteVisibility): string => {
    switch (value) {
      case "public":
        return gt`Public`;
      case "org":
        return gt`Organization`;
      case "private":
        return gt`Private`;
    }
  };

  const handlePublish = async () => {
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
      toastManager.add({ type: "success", title: gt`Site published` });
      setSlug("");
      setTitle("");
      setShowForm(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GlobeIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Hosted Sites</T>
          </span>
        </div>
        <Button
          size="xs"
          variant={showForm ? "secondary" : "outline"}
          disabled={!canManage}
          onClick={() => setShowForm((open) => !open)}
        >
          <PlusIcon className="size-3.5" />
          <T>Publish Site</T>
        </Button>
      </div>

      {showForm ? (
        <div className="space-y-2.5 rounded-lg border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <Input
              size="compact"
              placeholder={gt`Site slug (e.g. status-page)`}
              aria-label={gt`Site slug`}
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Site title`}
              aria-label={gt`Site title`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <Select
              value={visibility}
              onValueChange={(value) => {
                if (value === "public" || value === "org" || value === "private") {
                  setVisibility(value);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Site visibility`}>
                <SelectValue>
                  {(value: string) =>
                    value === "public" || value === "org" || value === "private"
                      ? visibilityLabel(value)
                      : value
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {SITE_VISIBILITIES.map((option) => (
                  <SelectItem key={option} value={option}>
                    {visibilityLabel(option)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <Textarea
            size="sm"
            rows={4}
            aria-label={gt`index.html content`}
            placeholder={gt`HTML content for index.html`}
            value={htmlContent}
            onChange={(event) => setHtmlContent(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !canManage || !slug.trim() || !title.trim()}
              onClick={() => void handlePublish()}
            >
              <T>Publish</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setShowForm(false)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.sites.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No hosted sites published yet.</T>
        </p>
      ) : (
        <div className="space-y-2">
          {snapshot.sites.map((site) => (
            <div
              key={site.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium">{site.title}</span>
                  <Badge size="sm" variant="outline">
                    {visibilityLabel(site.visibility)}
                  </Badge>
                  <Badge size="sm" variant="secondary">
                    <T>
                      <Var>{site.fileCount}</Var> files
                    </T>
                  </Badge>
                  {site.remoteSynced ? (
                    <Badge size="sm" variant="success">
                      <T>Synced</T>
                    </Badge>
                  ) : null}
                </div>
                {site.url ? (
                  <a
                    href={site.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
                  >
                    <span className="truncate">{site.url}</span>
                    <ExternalLinkIcon className="size-3 shrink-0" />
                  </a>
                ) : null}
              </div>
              <Button
                size="xs"
                variant="ghost-destructive"
                disabled={busy || !canManage}
                aria-label={gt`Delete ${{ site: site.title }}`}
                onClick={async () => {
                  setBusy(true);
                  const res = await dispatch({ _tag: "deleteSite", slug: site.slug });
                  setBusy(false);
                  if (res._tag === "Success") {
                    toastManager.add({ type: "info", title: gt`Site deleted` });
                  }
                }}
              >
                <Trash2Icon className="size-3.5" />
                <T>Delete</T>
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function NearWalletTab({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const gt = useGT();
  const wallet = snapshot.nearWallet;
  const [busy, setBusy] = useState(false);
  const [networkDraft, setNetworkDraft] = useState<OpenBotNearNetwork | null>(null);
  const [accountIdDraft, setAccountIdDraft] = useState<string | null>(null);
  const [privateKey, setPrivateKey] = useState("");
  const [originAsset, setOriginAsset] = useState("nep141:wrap.near");
  const [destinationAsset, setDestinationAsset] = useState("nep141:usdc.near");
  const [quoteAmount, setQuoteAmount] = useState("1000000000000000000000000");
  const [lastQuote, setLastQuote] = useState<{
    readonly amountOut: string | null;
    readonly amountOutUsd: string | null;
    readonly depositAddress: string | null;
    readonly txHash: string | null;
    readonly dryRun: boolean;
  } | null>(null);

  const network = networkDraft ?? wallet.network;
  const accountId = accountIdDraft ?? wallet.accountId ?? "";
  const pendingRequests = wallet.pendingRequests.filter((req) => req.status === "pending");

  const handleQuote = async (dryRun: boolean) => {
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
      setLastQuote({
        amountOut: res.value.amountOut,
        amountOutUsd: res.value.amountOutUsd,
        depositAddress: res.value.depositAddress,
        txHash: res.value.txHash,
        dryRun: res.value.dryRun,
      });
      toastManager.add({
        type: "success",
        title: dryRun ? gt`NEAR Intents quote fetched` : gt`NEAR Intents swap submitted`,
      });
    }
  };

  const handleSave = async () => {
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
      toastManager.add({ type: "success", title: gt`NEAR wallet connected` });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <WalletIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>NEAR Wallet</T>
          </span>
          <Badge variant={wallet.connected ? "success" : "outline"}>
            {wallet.connected ? <T>Connected</T> : <T>Disconnected</T>}
          </Badge>
          {wallet.connected ? <Badge variant="secondary">{wallet.network}</Badge> : null}
        </div>
        {wallet.connected ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                const res = await dispatch({ _tag: "refreshNearBalance" });
                setBusy(false);
                if (res._tag === "Success") {
                  toastManager.add({ type: "success", title: gt`NEAR balance refreshed` });
                }
              }}
            >
              <RefreshCwIcon className="size-3" />
              <T>Refresh Balance</T>
            </Button>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                const res = await dispatch({ _tag: "disconnectNearWallet" });
                setBusy(false);
                if (res._tag === "Success") {
                  setAccountIdDraft(null);
                  setNetworkDraft(null);
                  toastManager.add({ type: "info", title: gt`NEAR wallet disconnected` });
                }
              }}
            >
              <UnplugIcon className="size-3.5" />
              <T>Disconnect</T>
            </Button>
          </div>
        ) : null}
      </div>

      {wallet.connected ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/70 px-3 py-2 text-xs">
          <span>
            <T>
              Account: <Var>{wallet.accountId ?? "-"}</Var>
            </T>
          </span>
          <span>
            <T>
              Balance: <Var>{wallet.balanceNear ? `${wallet.balanceNear} NEAR` : "-"}</Var>
            </T>
          </span>
          <Badge size="sm" variant={wallet.hasPrivateKey ? "info" : "outline"}>
            {wallet.hasPrivateKey ? <T>Signing key stored</T> : <T>Watch-only / approval mode</T>}
          </Badge>
          {wallet.lastTxHash ? (
            <Badge size="sm" variant="success">
              <T>
                Last tx: <Var>{wallet.lastTxHash.slice(0, 12)}</Var>…
              </T>
            </Badge>
          ) : null}
        </div>
      ) : null}

      {pendingRequests.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/8 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">
              <T>Pending Sign Requests</T>
            </span>
            <Badge size="sm" variant="warning">
              {pendingRequests.length}
            </Badge>
          </div>
          {pendingRequests.map((request) => (
            <div
              key={request.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2"
            >
              <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant="secondary">
                    {request.kind}
                  </Badge>
                  {request.receiverId ? (
                    <span className="font-mono">{request.receiverId}</span>
                  ) : null}
                  {request.amountNear ? (
                    <Badge size="sm" variant="outline">
                      {request.amountNear} NEAR
                    </Badge>
                  ) : null}
                  {request.methodName ? (
                    <Badge size="sm" variant="outline">
                      {request.methodName}()
                    </Badge>
                  ) : null}
                </div>
                <p className="text-muted-foreground">{request.reason}</p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="default"
                  disabled={busy || !canManage}
                  onClick={async () => {
                    setBusy(true);
                    const res = await dispatch({
                      _tag: "respondNearSignRequest",
                      requestId: request.id,
                      approved: true,
                    });
                    setBusy(false);
                    if (res._tag === "Success") {
                      const txHash = res.value._tag === "nearSigned" ? res.value.txHash : null;
                      toastManager.add({
                        type: "success",
                        title: txHash
                          ? gt`Sign request approved (tx ${txHash.slice(0, 10)}…)`
                          : gt`Sign request approved`,
                      });
                    }
                  }}
                >
                  <CheckIcon className="size-3.5" />
                  <T>Approve</T>
                </Button>
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={busy || !canManage}
                  onClick={async () => {
                    setBusy(true);
                    const res = await dispatch({
                      _tag: "respondNearSignRequest",
                      requestId: request.id,
                      approved: false,
                    });
                    setBusy(false);
                    if (res._tag === "Success") {
                      toastManager.add({ type: "info", title: gt`Sign request rejected` });
                    }
                  }}
                >
                  <XIcon className="size-3.5" />
                  <T>Reject</T>
                </Button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="space-y-2.5 rounded-lg border border-border p-3">
        <span className="text-xs font-medium">
          {wallet.connected ? <T>Update NEAR Account</T> : <T>Connect NEAR Account</T>}
        </span>
        <div className="grid gap-2 sm:grid-cols-3">
          <Select
            value={network}
            onValueChange={(value) => {
              if (value === "mainnet" || value === "testnet") setNetworkDraft(value);
            }}
          >
            <SelectTrigger size="xs" aria-label={gt`NEAR network`}>
              <SelectValue>{(value: string) => value}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {NEAR_NETWORKS.map((net) => (
                <SelectItem key={net} value={net}>
                  {net}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Input
            size="compact"
            placeholder={gt`Account ID (e.g. alice.testnet)`}
            aria-label={gt`NEAR account ID`}
            value={accountId}
            onChange={(event) => setAccountIdDraft(event.target.value)}
          />
          <Input
            size="compact"
            type="password"
            placeholder={gt`Private key (optional)`}
            aria-label={gt`NEAR private key`}
            value={privateKey}
            onChange={(event) => setPrivateKey(event.target.value)}
          />
        </div>
        <Button
          size="xs"
          variant="default"
          disabled={busy || !canManage || !accountId.trim()}
          onClick={() => void handleSave()}
        >
          <T>Save NEAR Account</T>
        </Button>
      </div>

      <div className="space-y-2.5 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium">
            <T>NEAR Intents Quote &amp; Swap</T>
          </span>
          {wallet.intentsState ? (
            <Badge size="sm" variant="outline">
              {wallet.intentsState}
            </Badge>
          ) : null}
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          <Input
            size="compact"
            placeholder={gt`Origin asset`}
            aria-label={gt`NEAR Intents origin asset`}
            value={originAsset}
            onChange={(event) => setOriginAsset(event.target.value)}
          />
          <Input
            size="compact"
            placeholder={gt`Destination asset`}
            aria-label={gt`NEAR Intents destination asset`}
            value={destinationAsset}
            onChange={(event) => setDestinationAsset(event.target.value)}
          />
          <Input
            size="compact"
            placeholder={gt`Amount (atomic)`}
            aria-label={gt`NEAR Intents amount`}
            value={quoteAmount}
            onChange={(event) => setQuoteAmount(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage}
            onClick={() => void handleQuote(true)}
          >
            <T>Get Quote</T>
          </Button>
          <Button
            size="xs"
            variant="default"
            disabled={busy || !canManage || !wallet.connected}
            onClick={() => void handleQuote(false)}
          >
            <T>Execute Swap</T>
          </Button>
        </div>
        {lastQuote ? (
          <div className="space-y-1 rounded-md border border-border/60 bg-muted/30 p-2 text-xs">
            <div>
              <T>
                Estimated out: <Var>{lastQuote.amountOut ?? "-"}</Var>
                <Var>{lastQuote.amountOutUsd ? ` ($${lastQuote.amountOutUsd})` : ""}</Var>
              </T>
            </div>
            {lastQuote.depositAddress ? (
              <div className="truncate font-mono text-muted-foreground">
                <T>
                  Deposit: <Var>{lastQuote.depositAddress}</Var>
                </T>
              </div>
            ) : null}
            {lastQuote.txHash ? (
              <div className="truncate font-mono text-foreground">
                <T>
                  Tx hash: <Var>{lastQuote.txHash}</Var>
                </T>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function RemoteDesktopTab({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const gt = useGT();
  const rd = snapshot.remoteDesktop;
  const [busy, setBusy] = useState(false);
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

  const handleSaveSettings = async () => {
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
      toastManager.add({ type: "success", title: gt`Remote desktop settings saved` });
    }
  };

  const handlePair = async () => {
    const cleanPin = pin.trim();
    if (!cleanPin) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "pairRemoteDesktop",
      pin: cleanPin,
      ...(clientName.trim() ? { clientName: clientName.trim() } : {}),
    });
    setBusy(false);
    if (res._tag === "Success") {
      setPin("");
      setClientName("");
      toastManager.add({ type: "success", title: gt`Client paired` });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MonitorPlayIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Remote Desktop Streaming</T>
          </span>
          <Badge variant={rd.running ? "success" : "outline"}>
            {rd.running ? <T>Streaming</T> : <T>Stopped</T>}
          </Badge>
          <Badge variant={rd.sunshineInstalled ? "info" : "outline"}>
            {rd.sunshineInstalled ? <T>Sunshine installed</T> : <T>Sunshine not installed</T>}
          </Badge>
        </div>
        <Button
          size="xs"
          variant={rd.running ? "destructive-outline" : "default"}
          disabled={busy || !canManage}
          onClick={async () => {
            setBusy(true);
            const res = await dispatch({
              _tag: rd.running ? "stopRemoteDesktop" : "startRemoteDesktop",
            });
            setBusy(false);
            if (res._tag === "Success") {
              toastManager.add({
                type: "success",
                title: rd.running ? gt`Remote desktop stopped` : gt`Remote desktop started`,
              });
            }
          }}
        >
          {rd.running ? <SquareIcon className="size-3" /> : <PlayIcon className="size-3" />}
          {rd.running ? <T>Stop Streaming</T> : <T>Start Streaming</T>}
        </Button>
      </div>

      {rd.lastError ? (
        <p role="alert" className="text-xs text-destructive">
          {rd.lastError}
        </p>
      ) : null}

      {rd.remoteDesktopCapabilities ? (
        <div className="space-y-1.5 rounded-lg border border-border/70 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              size="sm"
              variant={rd.remoteDesktopCapabilities.runtimeResolved ? "success" : "outline"}
            >
              {rd.remoteDesktopCapabilities.runtimeResolved ? (
                <T>Sunshine/Moonlight runtime ready</T>
              ) : (
                <T>Host fallback mode</T>
              )}
            </Badge>
            <Badge size="sm" variant="outline">
              <T>
                Active sessions: <Var>{rd.remoteDesktopCapabilities.activeSessions}</Var>
              </T>
            </Badge>
            {rd.remoteDesktopCapabilities.keyboardScriptReady ? (
              <Badge size="sm" variant="secondary">
                <T>Keyboard/Clipboard scripts ready</T>
              </Badge>
            ) : null}
          </div>
          {rd.remoteDesktopCapabilities.runtimePath ? (
            <p className="truncate font-mono text-muted-foreground">
              {rd.remoteDesktopCapabilities.runtimePath}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2.5 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium">
            <T>Remote Sessions &amp; Displays</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage || (!rd.enabled && !rd.running)}
            onClick={async () => {
              setBusy(true);
              const res = await dispatch({ _tag: "createRemoteSession" });
              setBusy(false);
              if (res._tag === "Success") {
                toastManager.add({ type: "success", title: gt`Remote session created` });
              }
            }}
          >
            <PlusIcon className="size-3.5" />
            <T>New Session</T>
          </Button>
        </div>
        {rd.displays && rd.displays.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {rd.displays.map((display) => (
              <Button
                key={display.id}
                size="xs"
                variant={rd.selectedDisplayId === display.id ? "secondary" : "outline"}
                disabled={busy || !canManage}
                onClick={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "selectRemoteDisplay", displayId: display.id });
                  setBusy(false);
                }}
              >
                {display.label} ({display.width}x{display.height})
              </Button>
            ))}
          </div>
        ) : null}
        {rd.sessions && rd.sessions.length > 0 ? (
          <div className="space-y-1.5">
            {rd.sessions.map((session) => (
              <div
                key={session.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono">{session.id}</span>
                    <Badge size="sm" variant="success">
                      {session.phase}
                    </Badge>
                    <Badge size="sm" variant="outline">
                      {session.transport}
                    </Badge>
                  </div>
                  <p className="truncate font-mono text-muted-foreground">{session.viewerUrl}</p>
                </div>
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={busy || !canManage}
                  onClick={async () => {
                    setBusy(true);
                    await dispatch({ _tag: "closeRemoteSession", sessionId: session.id });
                    setBusy(false);
                  }}
                >
                  <XIcon className="size-3.5" />
                  <T>Close</T>
                </Button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>No active remote desktop sessions.</T>
          </p>
        )}
      </div>

      <div className="space-y-2.5 rounded-lg border border-border p-3">
        <div className="grid gap-2 sm:grid-cols-4">
          <Select
            value={provider}
            onValueChange={(value) => {
              if (value === "sunshine" || value === "vnc" || value === "screen-gateway") {
                setProviderDraft(value);
              }
            }}
          >
            <SelectTrigger size="xs" aria-label={gt`Remote desktop provider`}>
              <SelectValue>{(value: string) => value}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {REMOTE_DESKTOP_PROVIDERS.map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Input
            size="compact"
            type="number"
            placeholder={gt`Port`}
            aria-label={gt`Stream port`}
            value={port}
            onChange={(event) => setPortDraft(event.target.value)}
          />
          <Input
            size="compact"
            type="number"
            placeholder={gt`FPS`}
            aria-label={gt`Frames per second`}
            value={fps}
            onChange={(event) => setFpsDraft(event.target.value)}
          />
          <Input
            size="compact"
            type="number"
            placeholder={gt`Bitrate (kbps)`}
            aria-label={gt`Bitrate in kbps`}
            value={bitrateKbps}
            onChange={(event) => setBitrateDraft(event.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            <T>
              Host: <Var>{rd.hostAddress}</Var>:<Var>{rd.port}</Var>
            </T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage}
            onClick={() => void handleSaveSettings()}
          >
            <T>Save Settings</T>
          </Button>
        </div>
      </div>

      <div className="space-y-2.5 rounded-lg border border-border p-3">
        <span className="text-xs font-medium">
          <T>Pair Moonlight / Remote Client</T>
        </span>
        <div className="grid gap-2 sm:grid-cols-3">
          <Input
            size="compact"
            placeholder={gt`4-digit pairing PIN`}
            aria-label={gt`Client pairing PIN`}
            value={pin}
            onChange={(event) => setPin(event.target.value)}
          />
          <Input
            size="compact"
            placeholder={gt`Client name (optional)`}
            aria-label={gt`Client name`}
            value={clientName}
            onChange={(event) => setClientName(event.target.value)}
          />
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage || !pin.trim()}
            onClick={() => void handlePair()}
          >
            <Link2Icon className="size-3.5" />
            <T>Pair Client</T>
          </Button>
        </div>
        {rd.pairedClients.length > 0 ? (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {rd.pairedClients.map((client) => (
              <Badge key={client.id} size="sm" variant="secondary">
                {client.name}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function BackgroundProcessesTab({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [cwd, setCwd] = useState("");
  const [expandedLogsId, setExpandedLogsId] = useState<string | null>(null);
  const [logsById, setLogsById] = useState<Readonly<Record<string, readonly string[]>>>({});

  const handleStart = async () => {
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
      toastManager.add({ type: "success", title: gt`Process started` });
      setName("");
      setCommand("");
      setArgsText("");
      setCwd("");
      setShowForm(false);
    }
  };

  const handleLoadLogs = async (id: string) => {
    setBusy(true);
    const res = await dispatch({ _tag: "readProcessLogs", id, tail: 100 });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "processLogs") {
      const nextLogs = res.value.logs;
      setLogsById((prev) => ({ ...prev, [id]: nextLogs }));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TerminalIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Background Processes</T>
          </span>
        </div>
        <Button
          size="xs"
          variant={showForm ? "secondary" : "outline"}
          disabled={!canManage}
          onClick={() => setShowForm((open) => !open)}
        >
          <PlusIcon className="size-3.5" />
          <T>Start Process</T>
        </Button>
      </div>

      {showForm ? (
        <div className="space-y-2.5 rounded-lg border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              size="compact"
              placeholder={gt`Process name`}
              aria-label={gt`Process name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Command (e.g. node)`}
              aria-label={gt`Process command`}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Arguments (space-separated)`}
              aria-label={gt`Process arguments`}
              value={argsText}
              onChange={(event) => setArgsText(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Working directory (optional)`}
              aria-label={gt`Working directory`}
              value={cwd}
              onChange={(event) => setCwd(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !canManage || !name.trim() || !command.trim()}
              onClick={() => void handleStart()}
            >
              <PlayIcon className="size-3" />
              <T>Start</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setShowForm(false)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.processes.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No supervised background processes.</T>
        </p>
      ) : (
        <div className="space-y-2">
          {snapshot.processes.map((proc) => {
            const isExpanded = expandedLogsId === proc.id;
            const logLines = logsById[proc.id] ?? proc.recentLogs;
            return (
              <div key={proc.id} className="space-y-2 rounded-lg border border-border/70 px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{proc.name}</span>
                      <Badge size="sm" variant={processStatusVariant(proc.status)}>
                        {proc.status}
                      </Badge>
                      {proc.pid !== null ? (
                        <Badge size="sm" variant="outline">
                          PID {proc.pid}
                        </Badge>
                      ) : null}
                      {proc.exitCode !== null ? (
                        <Badge size="sm" variant="outline">
                          exit {proc.exitCode}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {[proc.command, ...proc.args].join(" ")}
                      {proc.cwd ? ` (${proc.cwd})` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (isExpanded) {
                          setExpandedLogsId(null);
                        } else {
                          setExpandedLogsId(proc.id);
                          void handleLoadLogs(proc.id);
                        }
                      }}
                    >
                      {isExpanded ? <T>Hide Logs</T> : <T>Logs</T>}
                    </Button>
                    {proc.status === "running" ? (
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={busy || !canManage}
                        onClick={async () => {
                          setBusy(true);
                          await dispatch({ _tag: "stopProcess", id: proc.id });
                          setBusy(false);
                        }}
                      >
                        <SquareIcon className="size-3" />
                        <T>Stop</T>
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={busy || !canManage}
                      aria-label={gt`Remove ${{ process: proc.name }}`}
                      onClick={async () => {
                        setBusy(true);
                        await dispatch({ _tag: "removeProcess", id: proc.id });
                        setBusy(false);
                        if (expandedLogsId === proc.id) setExpandedLogsId(null);
                      }}
                    >
                      <Trash2Icon className="size-3.5" />
                      <T>Remove</T>
                    </Button>
                  </div>
                </div>
                {isExpanded ? (
                  <div className="space-y-1.5 border-t border-border/60 pt-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">
                        <T>Process Output</T>
                      </span>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleLoadLogs(proc.id)}
                      >
                        <RefreshCwIcon className="size-3" />
                        <T>Refresh</T>
                      </Button>
                    </div>
                    <pre className="max-h-48 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap text-foreground">
                      {logLines.length > 0 ? logLines.join("\n") : gt`No output yet.`}
                    </pre>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function OrganizationsTab({
  snapshot,
  canManage,
  dispatch,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [edition, setEdition] = useState<OpenBotOrgEdition>("team");
  const [seatLimit, setSeatLimit] = useState("10");

  const [memberOrgId, setMemberOrgId] = useState<string | null>(null);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<OpenBotOrgRole>("member");

  const editionLabel = (value: OpenBotOrgEdition): string => {
    switch (value) {
      case "personal":
        return gt`Personal`;
      case "team":
        return gt`Team`;
      case "enterprise":
        return gt`Enterprise`;
    }
  };

  const roleLabel = (value: OpenBotOrgRole): string => {
    switch (value) {
      case "owner":
        return gt`Owner`;
      case "admin":
        return gt`Admin`;
      case "member":
        return gt`Member`;
      case "viewer":
        return gt`Viewer`;
    }
  };

  const handleCreateOrg = async () => {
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
      toastManager.add({ type: "success", title: gt`Organization created` });
      setName("");
      setSlug("");
      setShowCreate(false);
    }
  };

  const handleAddMember = async (orgId: string) => {
    const cleanEmail = memberEmail.trim();
    if (!cleanEmail) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "addOrgMember",
      orgId,
      email: cleanEmail,
      role: memberRole,
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Member added` });
      setMemberEmail("");
      setMemberOrgId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Building2Icon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Organizations</T>
          </span>
          <Badge size="sm" variant={snapshot.relayUrl ? "info" : "outline"}>
            {snapshot.relayUrl ? <Var>{snapshot.relayUrl}</Var> : <T>Local mode</T>}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={busy || !canManage}
            onClick={async () => {
              setBusy(true);
              await dispatch({ _tag: "listOrgs" });
              setBusy(false);
            }}
          >
            <RefreshCwIcon className="size-3" />
            <T>Refresh</T>
          </Button>
          <Button
            size="xs"
            variant={showCreate ? "secondary" : "outline"}
            disabled={!canManage}
            onClick={() => setShowCreate((open) => !open)}
          >
            <PlusIcon className="size-3.5" />
            <T>Create Organization</T>
          </Button>
        </div>
      </div>

      {showCreate ? (
        <div className="space-y-2.5 rounded-lg border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              size="compact"
              placeholder={gt`Organization name`}
              aria-label={gt`Organization name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Slug (optional)`}
              aria-label={gt`Organization slug`}
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
            />
            <Select
              value={edition}
              onValueChange={(value) => {
                if (value === "personal" || value === "team" || value === "enterprise") {
                  setEdition(value);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Organization edition`}>
                <SelectValue>
                  {(value: string) =>
                    value === "personal" || value === "team" || value === "enterprise"
                      ? editionLabel(value)
                      : value
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {ORG_EDITIONS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {editionLabel(item)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Input
              size="compact"
              type="number"
              placeholder={gt`Seat limit`}
              aria-label={gt`Seat limit`}
              value={seatLimit}
              onChange={(event) => setSeatLimit(event.target.value)}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !canManage || !name.trim()}
              onClick={() => void handleCreateOrg()}
            >
              <T>Create</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      {snapshot.orgs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No organizations configured yet.</T>
        </p>
      ) : (
        <div className="space-y-3">
          {snapshot.orgs.map((org) => (
            <div key={org.id} className="space-y-2.5 rounded-lg border border-border/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm font-medium">{org.name}</span>
                  <Badge size="sm" variant="outline">
                    {org.slug}
                  </Badge>
                  <Badge
                    size="sm"
                    variant={
                      org.edition === "enterprise"
                        ? "default"
                        : org.edition === "team"
                          ? "info"
                          : "secondary"
                    }
                  >
                    {editionLabel(org.edition)}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <T>
                      <Var>{org.memberCount}</Var> / <Var>{org.seatLimit}</Var> seats
                    </T>
                  </Badge>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManage}
                  onClick={() => {
                    setMemberOrgId(memberOrgId === org.id ? null : org.id);
                    setMemberEmail("");
                    setMemberRole("member");
                  }}
                >
                  <UserPlusIcon className="size-3.5" />
                  <T>Add Member</T>
                </Button>
              </div>

              {memberOrgId === org.id ? (
                <div className="grid gap-2 rounded-md border border-border/60 p-2.5 sm:grid-cols-3">
                  <Input
                    size="compact"
                    placeholder={gt`Email or user ID`}
                    aria-label={gt`Member email or user ID`}
                    value={memberEmail}
                    onChange={(event) => setMemberEmail(event.target.value)}
                  />
                  <Select
                    value={memberRole}
                    onValueChange={(value) => {
                      if (
                        value === "owner" ||
                        value === "admin" ||
                        value === "member" ||
                        value === "viewer"
                      ) {
                        setMemberRole(value);
                      }
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Member role`}>
                      <SelectValue>
                        {(value: string) =>
                          value === "owner" ||
                          value === "admin" ||
                          value === "member" ||
                          value === "viewer"
                            ? roleLabel(value)
                            : value
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {ORG_ROLES.map((item) => (
                        <SelectItem key={item} value={item}>
                          {roleLabel(item)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <Button
                    size="xs"
                    variant="default"
                    disabled={busy || !canManage || !memberEmail.trim()}
                    onClick={() => void handleAddMember(org.id)}
                  >
                    <T>Add</T>
                  </Button>
                </div>
              ) : null}

              <div className="space-y-1.5">
                {org.members.map((member) => (
                  <div
                    key={member.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/50 px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{member.displayName || member.email}</span>
                      <span className="text-muted-foreground">{member.email}</span>
                      <Badge size="sm" variant="outline">
                        {roleLabel(member.role)}
                      </Badge>
                    </div>
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={busy || !canManage}
                      aria-label={gt`Remove ${{ member: member.email }}`}
                      onClick={async () => {
                        setBusy(true);
                        const res = await dispatch({
                          _tag: "removeOrgMember",
                          orgId: org.id,
                          memberId: member.id,
                        });
                        setBusy(false);
                        if (res._tag === "Success") {
                          toastManager.add({ type: "info", title: gt`Member removed` });
                        }
                      }}
                    >
                      <Trash2Icon className="size-3.5" />
                      <T>Remove</T>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
