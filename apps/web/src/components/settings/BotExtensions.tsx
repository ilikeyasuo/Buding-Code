import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotBackgroundProcessStatus,
  OpenBotCatalogPlugin,
  OpenBotExtensionsAction,
  OpenBotExtensionsResult,
  OpenBotExtensionsSnapshot,
  OpenBotHostedSiteVisibility,
  OpenBotNearNetwork,
  OpenBotNearSignRequestKind,
  OpenBotOrgEdition,
  OpenBotOrgRole,
  OpenBotRemoteDesktopProvider,
} from "@t3tools/contracts/openbotExtensions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  Building2Icon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  GlobeIcon,
  Link2Icon,
  LockIcon,
  MonitorPlayIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  PuzzleIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
  UnlockIcon,
  UnplugIcon,
  UserPlusIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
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
import { openRemoteDesktopWorkspace } from "../remoteDesktop/RemoteDesktopWorkspace";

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

export function BotPluginsPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const messages = useMessages();
  const live = useAtomValue(serverEnvironment.openbotExtensions({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction);
  const runCatalogAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });
  const dispatch: DispatchAction = (input) => runAction({ environmentId, input });
  const dispatchCatalog: DispatchAction = (input) => runCatalogAction({ environmentId, input });

  if (AsyncResult.isFailure(live)) {
    return (
      <p role="alert" className="text-xs text-destructive">
        {formatEnvironmentQueryError(live.cause, messages)}
      </p>
    );
  }
  const snapshot = AsyncResult.getOrElse(live, () => null);
  if (!snapshot) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>Loading plugins…</T>
      </p>
    );
  }
  return (
    <PluginsTab
      snapshot={snapshot}
      canManage={canManage}
      dispatch={dispatch}
      dispatchCatalog={dispatchCatalog}
    />
  );
}

export function BotExtensionsPanel({
  environmentId,
  excludeTabs = [],
}: {
  readonly environmentId: EnvironmentId;
  readonly excludeTabs?: ReadonlyArray<ExtensionsTab>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const stateResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction);
  const runCatalogAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });
  const defaultTab: ExtensionsTab =
    (["orgs", "sites", "processes", "near", "plugins", "remoteDesktop"] as const).find(
      (candidate) => !excludeTabs.includes(candidate),
    ) ?? "plugins";
  const [tab, setTab] = useState<ExtensionsTab>(defaultTab);
  const canShowNear = !excludeTabs.includes("near");
  const canShowPlugins = !excludeTabs.includes("plugins");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Switch to the target extension tab when an OS openbot:// deep link arrives for NEAR or plugins.
  useEffect(() => {
    const unsubNear = subscribeOpenBotDeepLink(
      "near-signature",
      () => {
        if (canShowNear) setTab("near");
      },
      { consume: false },
    );
    const unsubPlugin = subscribeOpenBotDeepLink(
      "plugin",
      () => {
        if (canShowPlugins) setTab("plugins");
      },
      { consume: false },
    );
    return () => {
      unsubNear();
      unsubPlugin();
    };
  }, [canShowNear, canShowPlugins]);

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
  const dispatchCatalog: DispatchAction = (input) => runCatalogAction({ environmentId, input });
  const pendingSignCount = snapshot.nearWallet.pendingRequests.filter(
    (req) => req.status === "pending",
  ).length;
  const runningProcessCount = snapshot.processes.filter((proc) => proc.status === "running").length;

  const allTabs: ReadonlyArray<{
    readonly id: ExtensionsTab;
    readonly label: string;
    readonly badge?: string | null;
    readonly alert?: boolean;
  }> = [
    {
      id: "orgs",
      label: gt`Organizations`,
      badge: snapshot.orgs.length > 0 ? String(snapshot.orgs.length) : null,
    },
    {
      id: "sites",
      label: gt`Hosted Sites`,
      badge: snapshot.sites.length > 0 ? String(snapshot.sites.length) : null,
    },
    {
      id: "processes",
      label: gt`Background Processes`,
      badge: runningProcessCount > 0 ? String(runningProcessCount) : null,
    },
    {
      id: "near",
      label: gt`NEAR Wallet`,
      badge: pendingSignCount > 0 ? String(pendingSignCount) : null,
      alert: pendingSignCount > 0,
    },
    {
      id: "plugins",
      label: gt`Plugins`,
      badge: snapshot.plugins.length > 0 ? String(snapshot.plugins.length) : null,
    },
    {
      id: "remoteDesktop",
      label: gt`Remote Desktop`,
      badge: snapshot.remoteDesktop.running ? gt`Live` : null,
    },
  ];
  const tabs = allTabs.filter((item) => !excludeTabs.includes(item.id));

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
        <PluginsTab
          snapshot={snapshot}
          canManage={canManage}
          dispatch={dispatch}
          dispatchCatalog={dispatchCatalog}
        />
      ) : null}
      {tab === "sites" ? (
        <HostedSitesTab snapshot={snapshot} canManage={canManage} dispatch={dispatch} />
      ) : null}
      {tab === "near" ? (
        <NearWalletTab
          environmentId={environmentId}
          snapshot={snapshot}
          canManage={canManage}
          dispatch={dispatch}
        />
      ) : null}
      {tab === "remoteDesktop" ? (
        <RemoteDesktopTab
          environmentId={environmentId}
          snapshot={snapshot}
          canManage={canManage}
          dispatch={dispatch}
        />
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
  dispatchCatalog,
}: {
  readonly snapshot: OpenBotExtensionsSnapshot;
  readonly canManage: boolean;
  readonly dispatch: DispatchAction;
  readonly dispatchCatalog: DispatchAction;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogRelayConnected, setCatalogRelayConnected] = useState(false);
  const [catalogPlugins, setCatalogPlugins] = useState<readonly OpenBotCatalogPlugin[]>([]);

  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [category, setCategory] = useState("general");
  const [version, setVersion] = useState("1.0.0");
  const [description, setDescription] = useState("");
  const [deepLinkPluginSlug, setDeepLinkPluginSlug] = useState<string | null>(null);

  const searchCatalogForSlug = useEffectEvent((targetSlug: string) => {
    setCatalogQuery(targetSlug);
    setSlug((prev) => prev || targetSlug);
    setName((prev) => prev || targetSlug);
    setDeepLinkPluginSlug(targetSlug);
    void dispatchCatalog({ _tag: "listCatalog", query: targetSlug }).then((res) => {
      if (res._tag === "Success" && res.value._tag === "catalog") {
        setCatalogError(null);
        setCatalogPlugins(res.value.plugins);
        setCatalogRelayConnected(res.value.relayConnected);
        setCatalogLoaded(true);
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to queued openbot://plugins/<slug> deep links from the external OS deep-link store.
  useEffect(() => {
    return subscribeOpenBotDeepLink("plugin", (entry) => {
      searchCatalogForSlug(entry.slug);
    });
  }, []);

  const loadInitialCatalog = useEffectEvent(() => {
    void dispatchCatalog({ _tag: "listCatalog" }).then((res) => {
      if (res._tag === "Success" && res.value._tag === "catalog") {
        setCatalogError(null);
        setCatalogPlugins(res.value.plugins);
        setCatalogRelayConnected(res.value.relayConnected);
        setCatalogLoaded(true);
      } else {
        setCatalogLoaded(true);
        setCatalogError(gt`Could not load plugin catalog.`);
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load the plugin store catalog on mount so both managers and read-only viewers can browse plugins immediately.
  useEffect(() => {
    loadInitialCatalog();
  }, []);

  const handleBrowseCatalog = async () => {
    setBusy(true);
    setCatalogError(null);
    const res = await dispatchCatalog({
      _tag: "listCatalog",
      ...(catalogQuery.trim() ? { query: catalogQuery.trim() } : {}),
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "catalog") {
      setCatalogPlugins(res.value.plugins);
      setCatalogRelayConnected(res.value.relayConnected);
      setCatalogLoaded(true);
    } else {
      setCatalogLoaded(true);
      setCatalogError(gt`Could not load plugin catalog.`);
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
    }
  };

  const deepLinkCatalogMatch = deepLinkPluginSlug
    ? (catalogPlugins.find(
        (plugin) => plugin.slug.toLowerCase() === deepLinkPluginSlug.toLowerCase(),
      ) ?? null)
    : null;
  const deepLinkAlreadyInstalled = deepLinkPluginSlug
    ? snapshot.plugins.some(
        (plugin) => plugin.slug.toLowerCase() === deepLinkPluginSlug.toLowerCase(),
      )
    : false;

  return (
    <div className="space-y-4">
      {deepLinkPluginSlug ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-xs font-medium text-foreground">
              <T>
                Plugin link opened: <Var>{deepLinkPluginSlug}</Var>
              </T>
            </p>
            <p className="text-xs text-muted-foreground">
              {deepLinkAlreadyInstalled ? (
                <T>This plugin is already installed in this environment.</T>
              ) : deepLinkCatalogMatch ? (
                <T>Ready to install from the plugin store.</T>
              ) : (
                <T>
                  Search results filtered below, or install manually with the prefilled plugin slug.
                </T>
              )}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {!deepLinkAlreadyInstalled && deepLinkCatalogMatch && canManage ? (
              <Button
                size="xs"
                disabled={busy}
                onClick={() => {
                  void handleInstallCatalog(deepLinkCatalogMatch).then(() => {
                    setDeepLinkPluginSlug(null);
                  });
                }}
              >
                <DownloadIcon className="size-3.5" />
                <T>Install</T>
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Dismiss plugin link banner`}
              onClick={() => setDeepLinkPluginSlug(null)}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      ) : null}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <PuzzleIcon className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium">
              <T>Plugin Store</T>
            </span>
            {catalogLoaded ? (
              <Badge size="sm" variant={catalogRelayConnected ? "success" : "outline"}>
                {catalogRelayConnected ? <T>Online</T> : <T>Local</T>}
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Input
              size="compact"
              placeholder={gt`Search plugins…`}
              aria-label={gt`Filter plugin catalog`}
              value={catalogQuery}
              onChange={(event) => setCatalogQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleBrowseCatalog();
                }
              }}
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
        {!catalogLoaded ? (
          <p className="text-xs text-muted-foreground">
            <T>Loading plugin catalog…</T>
          </p>
        ) : catalogError ? (
          <p className="text-xs text-muted-foreground">{catalogError}</p>
        ) : catalogPlugins.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No matching plugins in catalog.</T>
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {catalogPlugins.map((plugin) => (
              <div
                key={plugin.id}
                className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 p-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">{plugin.name}</span>
                    <Badge size="sm" variant="outline">
                      v{plugin.version}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge size="sm" variant="secondary">
                      {plugin.category}
                    </Badge>
                  </div>
                  {plugin.description ? (
                    <p className="line-clamp-2 text-xs text-muted-foreground">
                      {plugin.description}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center justify-end">
                  {plugin.installed ? (
                    <Badge size="sm" variant="success">
                      <T>Installed</T>
                    </Badge>
                  ) : (
                    <Button
                      size="xs"
                      variant="default"
                      disabled={busy || !canManage}
                      onClick={() => void handleInstallCatalog(plugin)}
                    >
                      <DownloadIcon className="size-3" />
                      <T>Install</T>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Installed Plugins</T>
        </span>
        {snapshot.plugins.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No plugins installed yet. Install any plugin from the store above.</T>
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
                      v{plugin.version}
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
      </div>

      <details className="rounded-lg border border-border/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          <T>Developer: Register or publish a local plugin manually</T>
        </summary>
        <div className="mt-3 space-y-2.5">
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
          </div>
        </div>
      </details>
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
  const [slug, setSlug] = useState("");
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<OpenBotHostedSiteVisibility>("public");
  const [htmlContent, setHtmlContent] = useState(
    "<!doctype html><html><body><h1>Hello from Buding Code</h1></body></html>",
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
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <GlobeIcon className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">
          <T>Hosted Sites</T>
        </span>
      </div>

      {snapshot.sites.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No hosted sites yet. Ask any agent or bot to publish a web page or report and it will
            appear here.
          </T>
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

      <details className="rounded-lg border border-border/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          <T>Advanced: Publish HTML site manually</T>
        </summary>
        <div className="mt-3 space-y-2.5">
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
          <Button
            size="xs"
            variant="default"
            disabled={busy || !canManage || !slug.trim() || !title.trim()}
            onClick={() => void handlePublish()}
          >
            <T>Publish</T>
          </Button>
        </div>
      </details>
    </div>
  );
}

const NEAR_RULE_CAPS = [5, 10, 25, 50, 100] as const;

interface ParsedNearRule {
  readonly domain: string;
  readonly recipients: readonly string[];
  readonly dailyUsd: number;
}

interface ParsedDepositAsset {
  readonly id: string;
  readonly label: string;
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

function parseNearDepositAssets(
  raw: readonly unknown[] | undefined,
): readonly ParsedDepositAsset[] {
  if (!raw) return [];
  const out: ParsedDepositAsset[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push({ id: item, label: item });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id =
      typeof record.assetId === "string"
        ? record.assetId
        : typeof record.id === "string"
          ? record.id
          : "";
    if (!id) continue;
    const symbol = typeof record.symbol === "string" ? record.symbol : "";
    const chain = typeof record.chain === "string" ? record.chain : "";
    const label = symbol && chain ? `${symbol} (${chain})` : symbol || id;
    out.push({ id, label });
  }
  return out;
}

function NearWalletTab({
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
  const gt = useGT();
  const wallet = snapshot.nearWallet;
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const [busy, setBusy] = useState(false);
  const [networkDraft, setNetworkDraft] = useState<OpenBotNearNetwork | null>(null);
  const [accountIdDraft, setAccountIdDraft] = useState<string | null>(null);
  const [privateKey, setPrivateKey] = useState("");
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState(wallet.dailyBudgetUsd ?? "25");
  const [passkeyMode, setPasskeyMode] = useState<"keep" | "replace">("keep");
  const [ruleDomain, setRuleDomain] = useState("");
  const [ruleRecipients, setRuleRecipients] = useState("");
  const [ruleDailyUsd, setRuleDailyUsd] = useState<5 | 10 | 25 | 50 | 100>(25);
  const [depositAssetId, setDepositAssetId] = useState("nep141:usdc.near");
  const [depositInfo, setDepositInfo] = useState<{
    readonly address: string;
    readonly memo: string | null;
    readonly minAmount: string | null;
    readonly expiresAt: string | null;
  } | null>(null);
  const [sigNonceDraft, setSigNonceDraft] = useState("");
  const [sigDataDraft, setSigDataDraft] = useState("");
  const [signKind, setSignKind] = useState<OpenBotNearSignRequestKind>("transfer");
  const [signReceiverId, setSignReceiverId] = useState("");
  const [signAmountNear, setSignAmountNear] = useState("");
  const [signMethodName, setSignMethodName] = useState("");
  const [signMessage, setSignMessage] = useState("");
  const [signReason, setSignReason] = useState("");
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
  const parsedRules = parseNearRules(wallet.rules);
  const parsedDepositAssets = parseNearDepositAssets(wallet.depositAssets);
  const isFrozen = wallet.frozen === true || wallet.intentsState === "frozen";
  const allAgentsAllowed = wallet.allAgents !== false;
  const allowedAgentIds = wallet.agentIds ?? [];

  const submitSignatureCallback = useEffectEvent(async (nonce: string, data: string) => {
    const cleanNonce = nonce.trim();
    const cleanData = data.trim();
    if (!cleanNonce || !cleanData || !canManage) return;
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
      toastManager.add({ type: "success", title: gt`NEAR wallet signature submitted` });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to queued openbot://near-signature desktop deep links into NEAR wallet signature verification.
  useEffect(() => {
    return subscribeOpenBotDeepLink("near-signature", (entry) => {
      if (entry.nonce && entry.data) {
        void submitSignatureCallback(entry.nonce, entry.data);
      }
    });
  }, []);

  const handleCreateWallet = async () => {
    const budget = dailyBudgetUsd.trim();
    if (!budget) return;
    setBusy(true);
    const res = await dispatch({
      _tag: "nearWalletCreate",
      dailyBudgetUsd: budget,
      passkey: passkeyMode,
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`NEAR wallet created` });
    }
  };

  const handleBackupWallet = async () => {
    setBusy(true);
    const res = await dispatch({ _tag: "nearWalletBackup" });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`NEAR wallet backup checked` });
    }
  };

  const handleToggleFreeze = async () => {
    setBusy(true);
    const res = await dispatch({ _tag: isFrozen ? "nearWalletUnfreeze" : "nearWalletFreeze" });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({
        type: "info",
        title: isFrozen ? gt`NEAR wallet unfrozen` : gt`NEAR wallet frozen`,
      });
    }
  };

  const handleUpdateBudget = async () => {
    const budget = dailyBudgetUsd.trim();
    if (!budget) return;
    setBusy(true);
    const res = await dispatch({ _tag: "nearWalletSetBudget", dailyBudgetUsd: budget });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Daily spending limit updated` });
    }
  };

  const handleRenewGrant = async () => {
    setBusy(true);
    const res = await dispatch({ _tag: "nearWalletRenewGrant" });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Wallet spending grant renewed` });
    }
  };

  const handleSetAgentsPolicy = async (nextAllAgents: boolean, nextAgentIds: readonly string[]) => {
    setBusy(true);
    const res = await dispatch({
      _tag: "nearWalletSetAgents",
      allAgents: nextAllAgents,
      agentIds: [...nextAgentIds],
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Wallet bot permissions updated` });
    }
  };

  const handleSaveRule = async () => {
    const domain = ruleDomain.trim();
    if (!domain) return;
    const recipients = ruleRecipients
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    setBusy(true);
    const res = await dispatch({
      _tag: "nearWalletSaveRule",
      domain,
      recipients,
      dailyUsd: ruleDailyUsd,
    });
    setBusy(false);
    if (res._tag === "Success") {
      setRuleDomain("");
      setRuleRecipients("");
      toastManager.add({ type: "success", title: gt`Domain spending rule saved` });
    }
  };

  const handleRemoveRule = async (domain: string) => {
    setBusy(true);
    const res = await dispatch({ _tag: "nearWalletRemoveRule", domain });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Domain rule removed` });
    }
  };

  const handleGetDepositAddress = async () => {
    const asset = depositAssetId.trim();
    if (!asset) return;
    setBusy(true);
    const res = await dispatch({ _tag: "nearWalletDeposit", assetId: asset });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "nearDeposit") {
      setDepositInfo({
        address: res.value.address,
        memo: res.value.memo,
        minAmount: res.value.minAmount,
        expiresAt: res.value.expiresAt,
      });
      toastManager.add({ type: "success", title: gt`Deposit address generated` });
    }
  };

  const handleCreateSignRequest = async () => {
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
      toastManager.add({ type: "info", title: gt`NEAR sign request queued for approval` });
    }
  };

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
        <div className="space-y-3 rounded-lg border border-border/70 px-3 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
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
            {wallet.dailyBudgetUsd ? (
              <span>
                <T>
                  Daily limit: $<Var>{wallet.dailyBudgetUsd}</Var>
                </T>
              </span>
            ) : null}
            {wallet.spentTodayUsd ? (
              <span>
                <T>
                  Spent today: $<Var>{wallet.spentTodayUsd}</Var>
                </T>
              </span>
            ) : null}
            <Badge size="sm" variant={isFrozen ? "error" : "success"}>
              {isFrozen ? <T>Frozen</T> : <T>Active</T>}
            </Badge>
            <Badge size="sm" variant={wallet.hasPrivateKey ? "info" : "outline"}>
              {wallet.hasPrivateKey ? <T>Signing key stored</T> : <T>Watch-only / approval mode</T>}
            </Badge>
            {wallet.ownerBackupState ? (
              <Badge
                size="sm"
                variant={wallet.ownerBackupState === "synced" ? "success" : "warning"}
              >
                {wallet.ownerBackupState === "synced" ? (
                  <T>Backup synced</T>
                ) : wallet.ownerBackupState === "deviceOnly" ? (
                  <T>Device-only backup</T>
                ) : (
                  <T>Backup needed</T>
                )}
              </Badge>
            ) : null}
            {wallet.ownerBackupCheckedAt ? (
              <span className="text-2xs text-muted-foreground">
                <T>
                  Checked: <Var>{new Date(wallet.ownerBackupCheckedAt).toLocaleString()}</Var>
                </T>
              </span>
            ) : null}
            {wallet.grantExpiresAt ? (
              <span className="text-2xs text-muted-foreground">
                <T>
                  Grant expires: <Var>{new Date(wallet.grantExpiresAt).toLocaleDateString()}</Var>
                </T>
              </span>
            ) : null}
            {wallet.lastTxHash ? (
              <Badge size="sm" variant="success">
                <T>
                  Last tx: <Var>{wallet.lastTxHash.slice(0, 12)}</Var>…
                </T>
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage}
              onClick={() => void handleBackupWallet()}
            >
              <ShieldCheckIcon className="size-3.5" aria-hidden />
              <T>Verify Backup</T>
            </Button>
            <Button
              size="xs"
              variant={isFrozen ? "default" : "destructive-outline"}
              disabled={busy || !canManage}
              onClick={() => void handleToggleFreeze()}
            >
              {isFrozen ? (
                <>
                  <UnlockIcon className="size-3.5" aria-hidden />
                  <T>Unfreeze Wallet</T>
                </>
              ) : (
                <>
                  <LockIcon className="size-3.5" aria-hidden />
                  <T>Freeze Wallet</T>
                </>
              )}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage}
              onClick={() => void handleRenewGrant()}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Renew Grant</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                await dispatch({ _tag: "nearWalletRefresh" });
                setBusy(false);
              }}
            >
              <T>Sync Policy</T>
            </Button>
          </div>

          <div className="grid gap-3 border-t border-border/60 pt-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="font-medium">
                <T>Daily spending limit (USD)</T>
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  size="compact"
                  value={dailyBudgetUsd}
                  disabled={busy || !canManage}
                  aria-label={gt`Daily spending limit (USD)`}
                  onChange={(event) => setDailyBudgetUsd(event.target.value)}
                />
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canManage || !dailyBudgetUsd.trim()}
                  onClick={() => void handleUpdateBudget()}
                >
                  <T>Update</T>
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">
                  <T>Allowed bots</T>
                </span>
                <label className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground">
                  <Switch
                    checked={allAgentsAllowed}
                    disabled={busy || !canManage}
                    aria-label={gt`Allow all bots to use wallet`}
                    onCheckedChange={(checked) =>
                      void handleSetAgentsPolicy(Boolean(checked), allowedAgentIds)
                    }
                  />
                  <T>All bots</T>
                </label>
              </div>
              {!allAgentsAllowed && bots.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {bots.map((bot) => {
                    const included = allowedAgentIds.includes(bot.id);
                    return (
                      <Button
                        key={bot.id}
                        size="xs"
                        variant={included ? "secondary" : "outline"}
                        disabled={busy || !canManage}
                        onClick={() => {
                          const next = included
                            ? allowedAgentIds.filter((id) => id !== bot.id)
                            : [...allowedAgentIds, bot.id];
                          void handleSetAgentsPolicy(false, next);
                        }}
                      >
                        {included ? <CheckIcon className="size-3" aria-hidden /> : null}
                        <span>{bot.name}</span>
                      </Button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>

          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="font-medium">
              <T>Domain spending rules</T>
            </div>
            {parsedRules.length > 0 ? (
              <div className="space-y-1.5">
                {parsedRules.map((rule) => (
                  <div
                    key={rule.domain}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-medium">{rule.domain}</span>
                      <Badge size="sm" variant="secondary">
                        <T>
                          $<Var>{rule.dailyUsd}</Var>/day
                        </T>
                      </Badge>
                      {rule.recipients.length > 0 ? (
                        <span className="text-2xs text-muted-foreground">
                          {rule.recipients.join(", ")}
                        </span>
                      ) : null}
                    </div>
                    <Button
                      size="xs"
                      variant="ghost-destructive"
                      disabled={busy || !canManage}
                      onClick={() => void handleRemoveRule(rule.domain)}
                    >
                      <Trash2Icon className="size-3" aria-hidden />
                      <T>Remove</T>
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-2xs text-muted-foreground">
                <T>No domain spending rules configured.</T>
              </p>
            )}
            <div className="grid gap-2 sm:grid-cols-3">
              <Input
                size="compact"
                value={ruleDomain}
                disabled={busy || !canManage}
                placeholder={gt`Domain (e.g. api.example.com)`}
                aria-label={gt`Rule domain`}
                onChange={(event) => setRuleDomain(event.target.value)}
              />
              <Input
                size="compact"
                value={ruleRecipients}
                disabled={busy || !canManage}
                placeholder={gt`Recipients (comma-separated)`}
                aria-label={gt`Rule recipients`}
                onChange={(event) => setRuleRecipients(event.target.value)}
              />
              <div className="flex items-center gap-1.5">
                <Select
                  value={String(ruleDailyUsd)}
                  disabled={busy || !canManage}
                  onValueChange={(value) => {
                    const num = Number(value);
                    if (num === 5 || num === 10 || num === 25 || num === 50 || num === 100) {
                      setRuleDailyUsd(num);
                    }
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Daily cap`}>
                    <SelectValue>{(v: string) => `$${v}/day`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {NEAR_RULE_CAPS.map((cap) => (
                      <SelectItem key={cap} value={String(cap)}>
                        ${cap}/day
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canManage || !ruleDomain.trim()}
                  onClick={() => void handleSaveRule()}
                >
                  <PlusIcon className="size-3" aria-hidden />
                  <T>Add rule</T>
                </Button>
              </div>
            </div>
          </div>

          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="font-medium">
              <T>Deposit address</T>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {parsedDepositAssets.length > 0 ? (
                <Select
                  value={depositAssetId}
                  disabled={busy || !canManage}
                  onValueChange={(value) => {
                    if (value) setDepositAssetId(value);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Deposit asset`}>
                    <SelectValue>
                      {(val: string) =>
                        parsedDepositAssets.find((item) => item.id === val)?.label ?? val
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {parsedDepositAssets.map((asset) => (
                      <SelectItem key={asset.id} value={asset.id}>
                        {asset.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : (
                <Input
                  size="compact"
                  value={depositAssetId}
                  disabled={busy || !canManage}
                  placeholder={gt`Asset ID (e.g. nep141:usdc.near)`}
                  aria-label={gt`Deposit asset ID`}
                  onChange={(event) => setDepositAssetId(event.target.value)}
                />
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !canManage || !depositAssetId.trim()}
                onClick={() => void handleGetDepositAddress()}
              >
                <T>Get deposit address</T>
              </Button>
            </div>
            {depositInfo ? (
              <div className="space-y-1 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono break-all">{depositInfo.address}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard.writeText(depositInfo.address);
                      toastManager.add({ type: "success", title: gt`Deposit address copied` });
                    }}
                  >
                    <CopyIcon className="size-3" aria-hidden />
                    <T>Copy</T>
                  </Button>
                </div>
                {depositInfo.memo ? (
                  <div className="text-2xs text-muted-foreground">
                    <T>
                      Memo: <Var>{depositInfo.memo}</Var>
                    </T>
                  </div>
                ) : null}
                {depositInfo.minAmount ? (
                  <div className="text-2xs text-muted-foreground">
                    <T>
                      Minimum deposit: <Var>{depositInfo.minAmount}</Var>
                    </T>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium">
              <T>Create Managed NEAR Wallet</T>
            </span>
            {wallet.intentsState ? (
              <Badge size="sm" variant="outline">
                {wallet.intentsState}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Create a passkey-backed NEAR wallet with a daily spending limit for bot payments and
              Intents swaps.
            </T>
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              size="compact"
              placeholder={gt`Daily spending limit (USD)`}
              aria-label={gt`Daily spending limit (USD)`}
              value={dailyBudgetUsd}
              onChange={(event) => setDailyBudgetUsd(event.target.value)}
            />
            <Select
              value={passkeyMode}
              onValueChange={(value) => {
                if (value === "keep" || value === "replace") setPasskeyMode(value);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Passkey handling`}>
                <SelectValue>
                  {(value: string) =>
                    value === "replace" ? gt`Replace existing passkey` : gt`Keep existing passkey`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="keep">{gt`Keep existing passkey`}</SelectItem>
                <SelectItem value="replace">{gt`Replace existing passkey`}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
          <Button
            size="xs"
            variant="default"
            disabled={busy || !canManage || !dailyBudgetUsd.trim()}
            onClick={() => void handleCreateWallet()}
          >
            <WalletIcon className="size-3.5" aria-hidden />
            <T>Create NEAR Wallet</T>
          </Button>
        </div>
      )}

      {wallet.signing || wallet.signingPageUrl || wallet.signingNonce ? (
        <div className="space-y-2 rounded-lg border border-info/40 bg-info/8 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              {wallet.signing?.action ? (
                <T>
                  Pending Passkey Signature (<Var>{wallet.signing.action}</Var>)
                </T>
              ) : (
                <T>Pending Passkey Signature</T>
              )}
            </span>
            <div className="flex items-center gap-2">
              {wallet.signingPageUrl ? (
                <a
                  href={wallet.signingPageUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  <T>Open signing page</T>
                  <ExternalLinkIcon className="size-3" aria-hidden />
                </a>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canManage}
                  onClick={async () => {
                    setBusy(true);
                    await dispatch({ _tag: "nearWalletOpenSigning" });
                    setBusy(false);
                  }}
                >
                  <ExternalLinkIcon className="size-3" aria-hidden />
                  <T>Open signing page</T>
                </Button>
              )}
              <Button
                size="xs"
                variant="ghost"
                disabled={busy || !canManage}
                onClick={async () => {
                  setBusy(true);
                  await dispatch({ _tag: "nearWalletCancelSigning" });
                  setBusy(false);
                }}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              size="compact"
              placeholder={wallet.signingNonce ?? gt`Signature nonce`}
              aria-label={gt`Signature nonce`}
              value={sigNonceDraft}
              onChange={(event) => setSigNonceDraft(event.target.value)}
            />
            <Input
              size="compact"
              placeholder={gt`Signed payload data`}
              aria-label={gt`Signed payload data`}
              value={sigDataDraft}
              onChange={(event) => setSigDataDraft(event.target.value)}
            />
          </div>
          <Button
            size="xs"
            variant="default"
            disabled={
              busy ||
              !canManage ||
              !(sigNonceDraft.trim() || wallet.signingNonce) ||
              !sigDataDraft.trim()
            }
            onClick={() =>
              void submitSignatureCallback(
                sigNonceDraft.trim() || wallet.signingNonce || "",
                sigDataDraft,
              )
            }
          >
            <CheckIcon className="size-3.5" aria-hidden />
            <T>Submit Signature</T>
          </Button>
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

      <details className="rounded-lg border border-border/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          <T>Advanced: Manual NEAR account key &amp; Intents swap</T>
        </summary>
        <div className="mt-3 space-y-3">
          <div className="space-y-2.5 rounded-lg border border-border p-3">
            <span className="text-xs font-medium">
              <T>Create Sign / Payment Request</T>
            </span>
            <div className="grid gap-2 sm:grid-cols-3">
              <Select
                value={signKind}
                onValueChange={(value) => {
                  if (value === "transfer" || value === "functionCall" || value === "signMessage") {
                    setSignKind(value);
                  }
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Sign request kind`}>
                  <SelectValue>
                    {(value: string) =>
                      value === "transfer"
                        ? gt`Transfer`
                        : value === "functionCall"
                          ? gt`Function call`
                          : gt`Sign message`
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="transfer">{gt`Transfer`}</SelectItem>
                  <SelectItem value="functionCall">{gt`Function call`}</SelectItem>
                  <SelectItem value="signMessage">{gt`Sign message`}</SelectItem>
                </SelectPopup>
              </Select>
              {signKind !== "signMessage" ? (
                <Input
                  size="compact"
                  placeholder={gt`Receiver account ID`}
                  aria-label={gt`Receiver account ID`}
                  value={signReceiverId}
                  onChange={(event) => setSignReceiverId(event.target.value)}
                />
              ) : (
                <Input
                  size="compact"
                  placeholder={gt`Message to sign`}
                  aria-label={gt`Message to sign`}
                  value={signMessage}
                  onChange={(event) => setSignMessage(event.target.value)}
                />
              )}
              {signKind === "transfer" ? (
                <Input
                  size="compact"
                  placeholder={gt`Amount (NEAR)`}
                  aria-label={gt`Amount (NEAR)`}
                  value={signAmountNear}
                  onChange={(event) => setSignAmountNear(event.target.value)}
                />
              ) : signKind === "functionCall" ? (
                <Input
                  size="compact"
                  placeholder={gt`Method name`}
                  aria-label={gt`Method name`}
                  value={signMethodName}
                  onChange={(event) => setSignMethodName(event.target.value)}
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  size="compact"
                  placeholder={gt`Reason for payment or signature`}
                  aria-label={gt`Reason for payment or signature`}
                  value={signReason}
                  onChange={(event) => setSignReason(event.target.value)}
                />
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !canManage || !signReason.trim()}
                onClick={() => void handleCreateSignRequest()}
              >
                <SendIcon className="size-3" aria-hidden />
                <T>Request Approval</T>
              </Button>
            </div>
          </div>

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
      </details>
    </div>
  );
}

function RemoteDesktopTab({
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
  const gt = useGT();
  const rd = snapshot.remoteDesktop;
  const runtimeReady = Boolean(rd.remoteDesktopCapabilities?.runtimeResolved);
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
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MonitorPlayIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Remote Desktop</T>
          </span>
          <Badge variant={rd.running ? "success" : runtimeReady ? "info" : "outline"}>
            {rd.running ? (
              <T>Connected</T>
            ) : runtimeReady ? (
              <T>Ready</T>
            ) : (
              <T>Runtime not installed</T>
            )}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {rd.running ? (
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                const res = await dispatch({ _tag: "stopRemoteDesktop" });
                setBusy(false);
                if (res._tag === "Success") {
                  toastManager.add({
                    type: "success",
                    title: gt`Remote desktop stopped`,
                  });
                }
              }}
            >
              <SquareIcon className="size-3" />
              <T>Disconnect</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="default"
            disabled={busy || !canManage}
            onClick={() => openRemoteDesktopWorkspace(environmentId)}
          >
            <PlayIcon className="size-3" />
            {rd.running ? <T>Resume Remote Desktop</T> : <T>Open Remote Desktop</T>}
          </Button>
        </div>
      </div>

      {rd.lastError ? (
        <p role="alert" className="text-xs text-destructive">
          {rd.lastError}
        </p>
      ) : null}

      {!runtimeReady ? (
        <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
          <div className="font-medium text-foreground">
            <T>Install Sunshine + Moonlight WebRTC runtime on demand</T>
          </div>
          <p className="text-muted-foreground">
            <T>
              Not bundled in the app installer to keep downloads small. Click below to download and
              verify Sunshine + Moonlight WebRTC (~65 MB) on demand so browsers and mobile devices
              can view and control this desktop at 60 FPS.
            </T>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="default"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                const res = await dispatch({ _tag: "installSunshine" });
                setBusy(false);
                if (res._tag === "Success") {
                  toastManager.add({
                    type: "success",
                    title: gt`Sunshine/Moonlight runtime installed`,
                  });
                }
              }}
            >
              <DownloadIcon className="size-3" />
              {busy ? <T>Downloading &amp; installing…</T> : <T>Download &amp; install runtime</T>}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                await dispatch({ _tag: "refreshRemoteDesktop" });
                setBusy(false);
              }}
            >
              <RefreshCwIcon className="size-3" />
              <T>Re-check</T>
            </Button>
            <a
              href="https://github.com/LizardByte/Sunshine/releases/latest"
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
            >
              <ExternalLinkIcon className="size-3" />
              <T>Manual Sunshine download</T>
            </a>
          </div>
        </div>
      ) : null}

      <details className="rounded-lg border border-border/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          <T>Advanced settings (engine, port, quality &amp; Moonlight PIN pairing)</T>
        </summary>
        <div className="mt-3 space-y-3">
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
                    <T>Runtime not installed (fallback mode)</T>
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
                      <p className="truncate font-mono text-muted-foreground">
                        {session.viewerUrl}
                      </p>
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
            <div className="grid gap-2.5 sm:grid-cols-4">
              <div className="space-y-1">
                <span className="block text-xs font-medium text-muted-foreground">
                  <T>Stream engine</T>
                </span>
                <Select
                  value={provider}
                  onValueChange={(value) => {
                    if (value === "sunshine" || value === "vnc" || value === "screen-gateway") {
                      setProviderDraft(value);
                    }
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Stream engine`}>
                    <SelectValue>
                      {(value: string) =>
                        value === "sunshine"
                          ? gt`Sunshine / Moonlight`
                          : value === "screen-gateway"
                            ? gt`Screen Gateway`
                            : "VNC"
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {REMOTE_DESKTOP_PROVIDERS.map((item) => (
                      <SelectItem key={item} value={item}>
                        {item === "sunshine"
                          ? gt`Sunshine / Moonlight`
                          : item === "screen-gateway"
                            ? gt`Screen Gateway`
                            : "VNC"}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <label className="space-y-1">
                <span className="block text-xs font-medium text-muted-foreground">
                  <T>Port</T>
                </span>
                <Input
                  size="compact"
                  type="number"
                  placeholder={gt`Port`}
                  aria-label={gt`Stream port`}
                  value={port}
                  onChange={(event) => setPortDraft(event.target.value)}
                />
              </label>
              <label className="space-y-1">
                <span className="block text-xs font-medium text-muted-foreground">
                  <T>Frame rate (FPS)</T>
                </span>
                <Input
                  size="compact"
                  type="number"
                  placeholder={gt`FPS`}
                  aria-label={gt`Frames per second`}
                  value={fps}
                  onChange={(event) => setFpsDraft(event.target.value)}
                />
              </label>
              <label className="space-y-1">
                <span className="block text-xs font-medium text-muted-foreground">
                  <T>Bitrate (Kbps)</T>
                </span>
                <Input
                  size="compact"
                  type="number"
                  placeholder={gt`Bitrate (kbps)`}
                  aria-label={gt`Bitrate in kbps`}
                  value={bitrateKbps}
                  onChange={(event) => setBitrateDraft(event.target.value)}
                />
              </label>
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
      </details>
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
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <TerminalIcon className="size-4 text-muted-foreground" />
        <span className="text-sm font-medium">
          <T>Background Processes</T>
        </span>
      </div>

      {snapshot.processes.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No background processes running. Services started by agents or bots will appear here.
          </T>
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

      <details className="rounded-lg border border-border/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
          <T>Advanced: Start a background process manually</T>
        </summary>
        <div className="mt-3 space-y-2.5">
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
          <Button
            size="xs"
            variant="default"
            disabled={busy || !canManage || !name.trim() || !command.trim()}
            onClick={() => void handleStart()}
          >
            <PlayIcon className="size-3" />
            <T>Start</T>
          </Button>
        </div>
      </details>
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
  const [editingOrgId, setEditingOrgId] = useState<string | null>(null);
  const [editOrgName, setEditOrgName] = useState("");
  const [editOrgEdition, setEditOrgEdition] = useState<OpenBotOrgEdition>("team");
  const [editOrgSeatLimit, setEditOrgSeatLimit] = useState("10");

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

  const handleUpdateOrg = async (orgId: string) => {
    const cleanName = editOrgName.trim();
    if (!cleanName) return;
    const parsedSeats = parsePositiveInt(editOrgSeatLimit);
    setBusy(true);
    const res = await dispatch({
      _tag: "updateOrg",
      id: orgId,
      name: cleanName,
      edition: editOrgEdition,
      ...(parsedSeats !== undefined ? { seatLimit: parsedSeats } : {}),
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Organization updated` });
      setEditingOrgId(null);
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
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant={editingOrgId === org.id ? "secondary" : "outline"}
                    disabled={!canManage}
                    onClick={() => {
                      if (editingOrgId === org.id) {
                        setEditingOrgId(null);
                        return;
                      }
                      setEditingOrgId(org.id);
                      setEditOrgName(org.name);
                      setEditOrgEdition(org.edition);
                      setEditOrgSeatLimit(String(org.seatLimit));
                    }}
                  >
                    <PencilIcon className="size-3" aria-hidden />
                    <T>Edit</T>
                  </Button>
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
              </div>

              {editingOrgId === org.id ? (
                <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-2.5">
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Input
                      size="compact"
                      placeholder={gt`Organization name`}
                      aria-label={gt`Edit organization name`}
                      value={editOrgName}
                      onChange={(event) => setEditOrgName(event.target.value)}
                    />
                    <Select
                      value={editOrgEdition}
                      onValueChange={(value) => {
                        if (value === "personal" || value === "team" || value === "enterprise") {
                          setEditOrgEdition(value);
                        }
                      }}
                    >
                      <SelectTrigger size="xs" aria-label={gt`Edit organization edition`}>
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
                      aria-label={gt`Edit seat limit`}
                      value={editOrgSeatLimit}
                      onChange={(event) => setEditOrgSeatLimit(event.target.value)}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="xs"
                      variant="default"
                      disabled={busy || !canManage || !editOrgName.trim()}
                      onClick={() => void handleUpdateOrg(org.id)}
                    >
                      <CheckIcon className="size-3.5" aria-hidden />
                      <T>Save Changes</T>
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setEditingOrgId(null)}>
                      <T>Cancel</T>
                    </Button>
                  </div>
                </div>
              ) : null}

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
