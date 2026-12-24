import { useAtomValue } from "@effect/atom-react";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OpenBotCatalogPlugin } from "@t3tools/contracts/openbotExtensions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LogInIcon,
  LogOutIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMcpSignInDialog } from "../chat/McpSignInDialog";
import { BotGoogleAppsPanel } from "../sidebar/BotGoogleAppsPanel";
import { BotIntegrationsPanel } from "../sidebar/BotIntegrations";
import { BotOutlookPanel } from "../sidebar/BotOutlookPanel";
import { BotVaultPanel } from "../sidebar/BotVault";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  AppAccessSections,
  type AppAccessRow,
  type MarketplaceSelectableBot,
} from "./MarketplaceAppAccess";
import {
  AppMark,
  customServerOff,
  groupAppsByCategory,
  MARKETPLACE_CATEGORY_LABELS,
  matchesMarketplaceApp,
  normalizeMarketplaceCategory,
  type MarketplaceApp,
  type MarketplaceAppStatus,
  type MarketplaceCategory,
  type MarketplaceConnectorId,
} from "./MarketplaceNav";
import { T3_CODE_MCP_SERVER_ID, T3CodeConnectWizard } from "./MarketplaceT3CodeConnect";
import { MarketplaceXAppPage } from "./MarketplaceXAppPage";
import {
  draftConfig,
  draftOf,
  draftProblem,
  keepsSavedValue,
  newVariableDraft,
  type McpServerDraft,
  type McpVariableDraft,
} from "@t3tools/client-runtime/mcp-server-form";
import { ArgumentRows } from "./ArgumentRows";

const APP_GROUP_LIMIT = 6;

type PluginApp = Extract<MarketplaceApp, { readonly kind: "plugin" }>;
type ConnectorApp = Extract<MarketplaceApp, { readonly kind: "connector" }>;
type CustomApp = Extract<MarketplaceApp, { readonly kind: "custom" }>;

const STATUS_BADGE_VARIANT: Readonly<
  Record<MarketplaceAppStatus, "success" | "warning" | "info" | "outline">
> = {
  connected: "success",
  attention: "warning",
  connecting: "info",
  idle: "outline",
};

const STATUS_LABEL: Readonly<Record<MarketplaceAppStatus, string>> = {
  connected: msg("Connected"),
  attention: msg("Needs attention"),
  connecting: msg("Connecting"),
  idle: msg("Not connected"),
};

interface ConnectorInfo {
  readonly name: string;
  readonly tagline: string;
  readonly category: MarketplaceCategory;
  readonly developer: string;
  readonly description: string;
  readonly links: ReadonlyArray<{
    readonly label: string;
    readonly url: string;
    readonly host: string;
  }>;
  readonly accessRows: ReadonlyArray<AppAccessRow>;
}

const CONNECTOR_INFO: Readonly<Record<MarketplaceConnectorId, ConnectorInfo>> = {
  slack: {
    name: "Slack",
    tagline: msg("Connect Slack workspaces and channels to your bots"),
    category: "automation",
    developer: "Slack",
    description: msg(
      "Receive and reply to Slack messages, threads, and mentions directly from your OpenBot bots.",
    ),
    links: [{ label: msg("Website"), url: "https://slack.com", host: "slack.com" }],
    accessRows: [],
  },
  discord: {
    name: "Discord",
    tagline: msg("Bring your bots into Discord servers and channels"),
    category: "automation",
    developer: "Discord",
    description: msg(
      "Connect Discord bot tokens with role-based access controls and live gateway presence.",
    ),
    links: [{ label: msg("Website"), url: "https://discord.com", host: "discord.com" }],
    accessRows: [],
  },
  telegram: {
    name: "Telegram",
    tagline: msg("Chat with your bots from Telegram chats and groups"),
    category: "automation",
    developer: "Telegram",
    description: msg(
      "Pair Telegram bots to forward direct messages, groups, and media to your OpenBot channels.",
    ),
    links: [{ label: msg("Website"), url: "https://telegram.org", host: "telegram.org" }],
    accessRows: [],
  },
  whatsapp: {
    name: "WhatsApp",
    tagline: msg("Link WhatsApp personal or cloud accounts to your bots"),
    category: "automation",
    developer: "WhatsApp",
    description: msg(
      "Pair WhatsApp via QR code or Cloud API with sender allowlists and group reply rules.",
    ),
    links: [{ label: msg("Website"), url: "https://www.whatsapp.com", host: "whatsapp.com" }],
    accessRows: [],
  },
  github: {
    name: "GitHub",
    tagline: msg("Give bots repository access, PR reviews, and webhooks"),
    category: "coding",
    developer: "GitHub",
    description: msg("Connect one or more GitHub accounts and scope repository access per bot."),
    links: [{ label: msg("Website"), url: "https://github.com", host: "github.com" }],
    accessRows: [{ id: "github", name: "GitHub" }],
  },
  "google-apps": {
    name: "Google Apps",
    tagline: msg("Connect Gmail, Calendar, Drive, Docs, Sheets, and Slides"),
    category: "productivity",
    developer: "Google",
    description: msg(
      "Authorize Google Workspace accounts with per-bot read/write permissions and daily call quotas.",
    ),
    links: [
      {
        label: msg("Website"),
        url: "https://workspace.google.com",
        host: "workspace.google.com",
      },
    ],
    accessRows: [{ id: "google-apps", name: "Google Apps" }],
  },
  outlook: {
    name: "Outlook",
    tagline: msg("Connect Microsoft Outlook Mail and Calendar accounts"),
    category: "productivity",
    developer: "Microsoft",
    description: msg(
      "Authorize Microsoft 365 Outlook Mail and Calendar accounts with per-bot access controls.",
    ),
    links: [{ label: msg("Website"), url: "https://outlook.live.com", host: "outlook.live.com" }],
    accessRows: [
      { id: "outlook-mail", name: "Outlook Mail" },
      { id: "outlook-calendar", name: "Outlook Calendar" },
    ],
  },
  onepassword: {
    name: "1Password",
    tagline: msg("Read credentials securely from your 1Password vaults"),
    category: "other",
    developer: "1Password",
    description: msg(
      "Connect the 1Password desktop app or a service account token so bots can request logins safely.",
    ),
    links: [
      { label: msg("Website"), url: "https://1password.com", host: "1password.com" },
      {
        label: msg("Privacy policy"),
        url: "https://1password.com/legal/privacy",
        host: "1password.com/legal/privacy",
      },
      {
        label: msg("Terms"),
        url: "https://1password.com/legal/terms-of-service",
        host: "1password.com/legal/terms-of-service",
      },
    ],
    accessRows: [],
  },
  bitwarden: {
    name: "Bitwarden",
    tagline: msg("Sync vault items from Bitwarden or Vaultwarden"),
    category: "other",
    developer: "Bitwarden",
    description: msg("Connect your Bitwarden account or self-hosted server to the bot vault."),
    links: [{ label: msg("Website"), url: "https://bitwarden.com", host: "bitwarden.com" }],
    accessRows: [],
  },
  protonpass: {
    name: "Proton Pass",
    tagline: msg("Connect Proton Pass vaults through the Proton Pass CLI"),
    category: "other",
    developer: "Proton",
    description: msg("Sign in with Proton Pass to grant approval-gated credential access."),
    links: [{ label: msg("Website"), url: "https://proton.me/pass", host: "proton.me/pass" }],
    accessRows: [],
  },
  "t3-code": {
    name: "T3 Code",
    tagline: msg("Connect a local or remote T3 Code MCP server to your bots"),
    category: "coding",
    developer: "T3 Code",
    description: msg(
      "Connect T3 Code over MCP so bots can inspect threads, workspaces, and coding tasks.",
    ),
    links: [{ label: msg("Website"), url: "https://t3.codes", host: "t3.codes" }],
    accessRows: [{ id: T3_CODE_MCP_SERVER_ID, name: "T3 Code" }],
  },
};

function openExternalUrl(url: string) {
  const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
  if (externalLinks) {
    void externalLinks.open(url);
  } else if (window.desktopBridge?.openExternal) {
    void window.desktopBridge.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function serverAddress(server: McpServerConfig): string {
  if (server.transport.type === "stdio") return server.transport.command;
  const parsed = URL.parse(server.transport.url);
  return parsed ? `${parsed.origin}${parsed.pathname}` : server.transport.url;
}

export function useMarketplaceApps(
  environmentId: EnvironmentId,
  bots: readonly MarketplaceSelectableBot[],
  loadCatalogEnabled = true,
) {
  const m = useMessages();
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const messagingResult = useAtomValue(
    serverEnvironment.openbotMessaging({ environmentId, input: {} }),
  );
  const githubResult = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const googleResult = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const outlookResult = useAtomValue(
    serverEnvironment.openbotOutlook({ environmentId, input: {} }),
  );
  const vaultResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const gatewayResult = useAtomValue(
    serverEnvironment.mcpGatewayServers({ environmentId, input: {} }),
  );
  const runExtensionsCatalog = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });

  const [catalogPlugins, setCatalogPlugins] = useState<readonly OpenBotCatalogPlugin[]>([]);
  const [catalogLoaded, setCatalogLoaded] = useState(false);

  const loadCatalog = useEffectEvent(() => {
    void runExtensionsCatalog({ environmentId, input: { _tag: "listCatalog" } }).then((res) => {
      if (res._tag === "Success" && res.value._tag === "catalog") {
        setCatalogPlugins(res.value.plugins);
      }
      setCatalogLoaded(true);
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the OpenBot plugin catalog once the Apps surface is active.
  useEffect(() => {
    if (!loadCatalogEnabled || catalogLoaded) return;
    loadCatalog();
  }, [catalogLoaded, loadCatalogEnabled]);

  const extensions = AsyncResult.getOrElse(extensionsResult, () => null);
  const messaging = AsyncResult.getOrElse(messagingResult, () => null);
  const github = AsyncResult.getOrElse(githubResult, () => null);
  const google = AsyncResult.getOrElse(googleResult, () => null);
  const outlook = AsyncResult.getOrElse(outlookResult, () => null);
  const vault = AsyncResult.getOrElse(vaultResult, () => null);
  const gateway = AsyncResult.getOrElse(gatewayResult, () => null);

  const messagingStatus = (
    platform: "slack" | "discord" | "telegram" | "whatsapp",
  ): MarketplaceAppStatus => {
    const matches = (messaging?.connections ?? []).filter(
      (conn) =>
        conn.platform === platform ||
        (platform === "whatsapp" && conn.platform === "whatsapp-agent"),
    );
    if (matches.length === 0) return "idle";
    if (matches.some((conn) => conn.state === "error" || Boolean(conn.error))) return "attention";
    if (matches.some((conn) => conn.state === "connected" && conn.enabled)) return "connected";
    return "attention";
  };

  const githubStatus: MarketplaceAppStatus = !github
    ? "idle"
    : github.state === "pending"
      ? "connecting"
      : github.state === "expired" || Boolean(github.error)
        ? "attention"
        : github.connected
          ? "connected"
          : "idle";

  const googleStatus: MarketplaceAppStatus =
    !google || google.accounts.length === 0
      ? "idle"
      : google.accounts.some((account) => account.status !== "connected") ||
          google.stopCard !== null
        ? "attention"
        : "connected";

  const outlookStatus: MarketplaceAppStatus =
    !outlook || outlook.accounts.length === 0
      ? "idle"
      : outlook.accounts.some((account) => account.status !== "connected")
        ? "attention"
        : "connected";

  const onePasswordStatus: MarketplaceAppStatus = !vault?.onePassword
    ? "idle"
    : vault.onePassword.connecting
      ? "connecting"
      : vault.onePassword.error
        ? "attention"
        : vault.onePassword.connected
          ? "connected"
          : "idle";

  const bitwardenStatus: MarketplaceAppStatus = !vault?.bitwarden
    ? "idle"
    : vault.bitwarden.connecting
      ? "connecting"
      : vault.bitwarden.error
        ? "attention"
        : vault.bitwarden.connected
          ? "connected"
          : "idle";

  const protonPassStatus: MarketplaceAppStatus = !vault?.protonPass
    ? "idle"
    : vault.protonPass.signingIn
      ? "connecting"
      : vault.protonPass.error
        ? "attention"
        : vault.protonPass.connected
          ? "connected"
          : "idle";

  const mcpServers = settings?.mcpServers ?? {};
  const gatewayByName = new Map((gateway?.servers ?? []).map((entry) => [entry.name, entry]));

  const customServerStatusOf = (name: string, config: McpServerConfig): MarketplaceAppStatus => {
    if (!config.enabled) return "idle";
    const status = gatewayByName.get(name);
    if (status?.signIn === "signed-out" && status.unavailable === undefined) return "attention";
    if (status?.unavailable && status.unavailable !== "turned-off") return "attention";
    return "connected";
  };

  const t3ServerConfig = mcpServers[T3_CODE_MCP_SERVER_ID];
  const t3Status: MarketplaceAppStatus = t3ServerConfig
    ? customServerStatusOf(T3_CODE_MCP_SERVER_ID, t3ServerConfig)
    : "idle";

  const xInstalled = bots.some((bot) => bot.name.toLowerCase() === "x desk");

  const apps: MarketplaceApp[] = [];

  const connectorEntries: ReadonlyArray<{
    readonly id: MarketplaceConnectorId;
    readonly status: MarketplaceAppStatus;
  }> = [
    { id: "google-apps", status: googleStatus },
    { id: "outlook", status: outlookStatus },
    { id: "slack", status: messagingStatus("slack") },
    { id: "discord", status: messagingStatus("discord") },
    { id: "telegram", status: messagingStatus("telegram") },
    { id: "whatsapp", status: messagingStatus("whatsapp") },
    { id: "github", status: githubStatus },
    { id: "t3-code", status: t3Status },
    { id: "onepassword", status: onePasswordStatus },
    { id: "bitwarden", status: bitwardenStatus },
    { id: "protonpass", status: protonPassStatus },
  ];

  for (const entry of connectorEntries) {
    const info = CONNECTOR_INFO[entry.id];
    apps.push({
      kind: "connector",
      id: `connector:${entry.id}`,
      connector: entry.id,
      name: info.name,
      tagline: m(info.tagline),
      status: entry.status,
      category: info.category,
    });
  }

  apps.push({
    kind: "x",
    id: "x",
    name: "X",
    tagline: m(msg("Reply to posts on X to send them straight to your bot")),
    status: xInstalled ? "connected" : "idle",
    category: "automation",
  });

  const installedBySlug = new Map(
    (extensions?.plugins ?? []).map((plugin) => [plugin.slug.toLowerCase(), plugin]),
  );
  const seenPluginSlugs = new Set<string>();

  for (const installed of extensions?.plugins ?? []) {
    const key = installed.slug.toLowerCase();
    seenPluginSlugs.add(key);
    const catalogMatch = catalogPlugins.find((item) => item.slug.toLowerCase() === key) ?? null;
    apps.push({
      kind: "plugin",
      id: `plugin:${installed.slug}`,
      slug: installed.slug,
      name: installed.name,
      tagline: installed.description || m(msg("OpenBot plugin")),
      status: installed.enabled ? "connected" : "attention",
      category: normalizeMarketplaceCategory(installed.category),
      version: installed.version,
      installed,
      catalog: catalogMatch,
    });
  }

  for (const catalog of catalogPlugins) {
    const key = catalog.slug.toLowerCase();
    if (seenPluginSlugs.has(key) || installedBySlug.has(key)) continue;
    seenPluginSlugs.add(key);
    apps.push({
      kind: "plugin",
      id: `plugin:${catalog.slug}`,
      slug: catalog.slug,
      name: catalog.name,
      tagline: catalog.description || m(msg("OpenBot plugin")),
      status: "idle",
      category: normalizeMarketplaceCategory(catalog.category),
      version: catalog.version,
      installed: null,
      catalog,
    });
  }

  for (const [serverName, config] of Object.entries(mcpServers)) {
    if (serverName === T3_CODE_MCP_SERVER_ID || !config) continue;
    apps.push({
      kind: "custom",
      id: `custom:${serverName}`,
      serverName,
      name: serverName,
      tagline: serverAddress(config) || m(msg("Custom MCP server")),
      status: customServerStatusOf(serverName, config),
      category: "other",
      server: config,
    });
  }

  return {
    apps,
    catalogLoaded,
    mcpServers,
    gatewayByName,
  };
}

function AppRow({
  app,
  onOpen,
  onQuickConnect,
}: {
  readonly app: MarketplaceApp;
  readonly onOpen: () => void;
  readonly onQuickConnect: () => void;
}) {
  const m = useMessages();
  const isOff = customServerOff(app);

  return (
    <li className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-3 py-2.5 transition-colors hover:bg-accent/30">
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={onOpen}
      >
        <AppMark app={app} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-medium text-foreground">{app.name}</span>
          <span className="block truncate text-2xs text-muted-foreground">{app.tagline}</span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1.5">
        {app.status === "connected" ? (
          <Badge variant={isOff ? "outline" : "success"} size="sm">
            <CheckIcon className="size-3" aria-hidden />
            {isOff ? <T>Disabled</T> : <T>Connected</T>}
          </Badge>
        ) : app.status === "attention" ? (
          <Button type="button" size="xs" variant="outline" onClick={onQuickConnect}>
            <AlertTriangleIcon className="size-3 text-warning" aria-hidden />
            <T>Reconnect</T>
          </Button>
        ) : (
          <Button type="button" size="xs" variant="secondary" onClick={onQuickConnect}>
            <PlusIcon className="size-3" aria-hidden />
            {app.kind === "x" ? <T>Set up</T> : <T>Connect</T>}
          </Button>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={m(msg`Open ${{ name: app.name }}`)}
          onClick={onOpen}
        >
          <ChevronRightIcon className="size-3.5" aria-hidden />
        </Button>
      </div>
    </li>
  );
}

export function MarketplaceAppsBrowse({
  environmentId,
  apps,
  query,
  onQueryChange,
  onOpenApp,
  onOpenGroup,
  onAddServer,
}: {
  readonly environmentId: EnvironmentId;
  readonly apps: readonly MarketplaceApp[];
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly onOpenApp: (id: string, setup?: boolean) => void;
  readonly onOpenGroup: (category: MarketplaceCategory) => void;
  readonly onAddServer: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const filtered = apps.filter((app) => matchesMarketplaceApp(app, query));
  const groups = groupAppsByCategory(filtered);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">
            <T>Apps</T>
          </h3>
          <p className="text-xs text-muted-foreground">
            <T>Connect channels, plugins, vaults, and custom MCP servers for your bots.</T>
          </p>
        </div>
        {canUpdateSettings ? (
          <Button type="button" size="xs" variant="outline" onClick={onAddServer}>
            <PlusIcon className="size-3.5" aria-hidden />
            <T>Add custom server</T>
          </Button>
        ) : null}
      </div>

      <InputGroup>
        <InputGroupAddon align="inline-start">
          <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          size="sm"
          value={query}
          aria-label={gt`Search apps`}
          placeholder={gt`Search apps, connectors, plugins, or MCP servers…`}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </InputGroup>

      {groups.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
          <T>No apps match your search.</T>
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => (
            <section key={group.category} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <h4 className="text-xs font-medium text-foreground">
                    {m(MARKETPLACE_CATEGORY_LABELS[group.category])}
                  </h4>
                  <Badge variant="outline" size="sm">
                    {group.apps.length}
                  </Badge>
                </div>
                {group.apps.length > APP_GROUP_LIMIT ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => onOpenGroup(group.category)}
                  >
                    <T>See all</T>
                    <ChevronRightIcon className="size-3" aria-hidden />
                  </Button>
                ) : null}
              </div>
              <ul className="grid gap-2 sm:grid-cols-2">
                {group.apps.slice(0, APP_GROUP_LIMIT).map((app) => (
                  <AppRow
                    key={app.id}
                    app={app}
                    onOpen={() => onOpenApp(app.id)}
                    onQuickConnect={() => onOpenApp(app.id, true)}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

export function MarketplaceAppGroupPage({
  category,
  apps,
  query,
  onQueryChange,
  onOpenApp,
}: {
  readonly category: MarketplaceCategory;
  readonly apps: readonly MarketplaceApp[];
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly onOpenApp: (id: string, setup?: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = m(MARKETPLACE_CATEGORY_LABELS[category]);
  const shown =
    groupAppsByCategory(apps.filter((app) => matchesMarketplaceApp(app, query))).find(
      (group) => group.category === category,
    )?.apps ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{label}</h3>
        <span className="text-xs text-muted-foreground">
          {gt`${plural(
            { count: shown.length },
            {
              one: part`${{ count: shown.length }} app`,
              other: part`${{ count: shown.length }} apps`,
            },
          )}`}
        </span>
      </div>
      <InputGroup>
        <InputGroupAddon align="inline-start">
          <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          size="sm"
          value={query}
          aria-label={gt`Search in ${{ category: label }}`}
          placeholder={gt`Search in ${{ category: label }}…`}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </InputGroup>
      {shown.length === 0 ? (
        <p className="rounded-lg border border-dashed p-5 text-center text-xs text-muted-foreground">
          <T>No matching apps in this category.</T>
        </p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {shown.map((app) => (
            <AppRow
              key={app.id}
              app={app}
              onOpen={() => onOpenApp(app.id)}
              onQuickConnect={() => onOpenApp(app.id, true)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function PluginAppDetail({
  environmentId,
  app,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly app: PluginApp;
  readonly bots: readonly MarketplaceSelectableBot[];
}) {
  const gt = useGT();
  const m = useMessages();
  const canManagePlugins = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runExtensions = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [busy, setBusy] = useState(false);

  const installed = app.installed;
  const shareLink = `openbot://plugins/${app.slug}`;

  const handleInstall = async () => {
    if (!canManagePlugins || busy) return;
    setBusy(true);
    const result = await runExtensions({
      environmentId,
      input: {
        _tag: "installPlugin",
        slug: app.slug,
        name: app.name,
        description: app.tagline,
        category: app.category,
        version: app.version,
        source: app.catalog?.source ?? "local",
        manifestJson: app.catalog?.manifestJson ?? null,
        orgId: app.catalog?.orgId ?? null,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not install ${{ name: app.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    } else {
      toastManager.add({
        type: "success",
        title: gt`Installed ${{ name: app.name }}`,
      });
    }
  };

  const handleToggleEnabled = async (enabled: boolean) => {
    if (!installed || !canManagePlugins || busy) return;
    setBusy(true);
    const result = await runExtensions({
      environmentId,
      input: { _tag: "setPluginEnabled", id: installed.id, enabled },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update ${{ name: app.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  const handleUninstall = async () => {
    if (!installed || !canManagePlugins || busy) return;
    const confirmed = await requestConfirmDialog(
      gt`Disconnect and uninstall "${{ name: app.name }}"?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runExtensions({
      environmentId,
      input: { _tag: "uninstallPlugin", id: installed.id },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not uninstall ${{ name: app.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    } else {
      toastManager.add({
        type: "info",
        title: gt`Disconnected ${{ name: app.name }}`,
      });
    }
  };

  const accessRows: AppAccessRow[] = installed
    ? installed.syncedMcpServers && installed.syncedMcpServers.length > 0
      ? installed.syncedMcpServers.map((serverId) => ({ id: serverId, name: serverId }))
      : [{ id: `plugin:${installed.slug}`, name: app.name }]
    : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <AppMark app={app} />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">{app.name}</h3>
              <Badge variant={STATUS_BADGE_VARIANT[app.status]} size="sm">
                {installed && !installed.enabled ? <T>Paused</T> : m(STATUS_LABEL[app.status])}
              </Badge>
              <Badge variant="outline" size="sm">
                v{app.version}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{app.tagline}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => copyToClipboard(shareLink)}
          >
            {isCopied ? (
              <CheckIcon className="size-3" aria-hidden />
            ) : (
              <CopyIcon className="size-3" aria-hidden />
            )}
            {isCopied ? <T>Copied link</T> : <T>Copy link</T>}
          </Button>
          {!installed ? (
            <Button
              type="button"
              size="xs"
              disabled={!canManagePlugins || busy}
              onClick={() => void handleInstall()}
            >
              <DownloadIcon className="size-3" aria-hidden />
              {busy ? <T>Installing…</T> : <T>Install</T>}
            </Button>
          ) : null}
        </div>
      </div>

      {installed && !installed.enabled ? (
        <Alert variant="warning" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>
              <Var>{app.name}</Var> is paused
            </T>
          </AlertTitle>
          <AlertDescription>
            <T>Re-enable this plugin below to restore its tools for your bots.</T>
          </AlertDescription>
        </Alert>
      ) : null}

      {installed ? (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            <T>Connection</T>
          </h4>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2.5 text-xs">
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">
                <T>Plugin enabled</T>
              </div>
              <p className="text-muted-foreground">
                {installed.syncedMcpServers && installed.syncedMcpServers.length > 0 ? (
                  <T>
                    Synced MCP servers: <Var>{installed.syncedMcpServers.join(", ")}</Var>
                  </T>
                ) : (
                  <T>Controls whether this plugin is active on this environment.</T>
                )}
              </p>
            </div>
            <Switch
              checked={installed.enabled}
              disabled={!canManagePlugins || busy}
              aria-label={gt`Enable ${{ name: app.name }}`}
              onCheckedChange={(checked) => void handleToggleEnabled(checked === true)}
            />
          </div>
        </section>
      ) : null}

      {accessRows.length > 0 ? (
        <AppAccessSections
          environmentId={environmentId}
          bots={bots}
          rows={accessRows}
          name={app.name}
        />
      ) : null}

      <section className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Information</T>
        </h4>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg border bg-card px-3.5 py-3 text-xs">
          <dt className="text-muted-foreground">
            <T>Category</T>
          </dt>
          <dd className="text-foreground">{m(MARKETPLACE_CATEGORY_LABELS[app.category])}</dd>
          <dt className="text-muted-foreground">
            <T>Version</T>
          </dt>
          <dd className="text-foreground">v{app.version}</dd>
          <dt className="text-muted-foreground">
            <T>Slug</T>
          </dt>
          <dd className="font-mono text-2xs text-foreground">{app.slug}</dd>
        </dl>
      </section>

      {installed && canManagePlugins ? (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-destructive">
            <T>Danger zone</T>
          </h4>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs">
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">
                <T>
                  Disconnect <Var>{app.name}</Var>
                </T>
              </div>
              <p className="text-muted-foreground">
                <T>Removes this plugin and its synced MCP server entries from this environment.</T>
              </p>
            </div>
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => void handleUninstall()}
            >
              <Trash2Icon className="size-3" aria-hidden />
              <T>Disconnect</T>
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function ConnectorAppDetail({
  environmentId,
  app,
  bots,
  setup,
}: {
  readonly environmentId: EnvironmentId;
  readonly app: ConnectorApp;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly setup: boolean;
}) {
  const m = useMessages();
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const [t3WizardOpen, setT3WizardOpen] = useState(
    () => setup && app.connector === "t3-code" && app.status === "idle",
  );
  const info = CONNECTOR_INFO[app.connector];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <AppMark app={app} />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">{info.name}</h3>
              <Badge variant={STATUS_BADGE_VARIANT[app.status]} size="sm">
                {m(STATUS_LABEL[app.status])}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">{m(info.tagline)}</p>
          </div>
        </div>
        {app.connector === "t3-code" && canUpdateSettings ? (
          <Button type="button" size="xs" onClick={() => setT3WizardOpen(true)}>
            {app.status === "connected" ? <T>Reconnect</T> : <T>Connect</T>}
          </Button>
        ) : null}
      </div>

      {app.connector === "slack" ||
      app.connector === "discord" ||
      app.connector === "telegram" ||
      app.connector === "whatsapp" ? (
        <BotIntegrationsPanel environmentId={environmentId} defaultTab="messaging" />
      ) : app.connector === "github" ? (
        <BotIntegrationsPanel environmentId={environmentId} defaultTab="github" />
      ) : app.connector === "google-apps" ? (
        <BotGoogleAppsPanel environmentId={environmentId} />
      ) : app.connector === "outlook" ? (
        <BotOutlookPanel environmentId={environmentId} />
      ) : app.connector === "onepassword" ||
        app.connector === "bitwarden" ||
        app.connector === "protonpass" ? (
        <BotVaultPanel environmentId={environmentId} />
      ) : null}

      {info.accessRows.length > 0 && app.status !== "idle" ? (
        <AppAccessSections
          environmentId={environmentId}
          bots={bots}
          rows={info.accessRows}
          name={info.name}
        />
      ) : null}

      <section className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Information</T>
        </h4>
        <div className="space-y-2 rounded-lg border bg-card px-3.5 py-3 text-xs">
          <p className="text-muted-foreground">{m(info.description)}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
            <dt className="text-muted-foreground">
              <T>Developer</T>
            </dt>
            <dd className="text-foreground">{info.developer}</dd>
            <dt className="text-muted-foreground">
              <T>Category</T>
            </dt>
            <dd className="text-foreground">{m(MARKETPLACE_CATEGORY_LABELS[info.category])}</dd>
            {info.links.map((link) => (
              <div key={link.url} className="contents">
                <dt className="text-muted-foreground">{m(link.label)}</dt>
                <dd>
                  <Button
                    type="button"
                    size="xs"
                    variant="link"
                    onClick={() => openExternalUrl(link.url)}
                  >
                    {link.host}
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </Button>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {app.connector === "t3-code" ? (
        <T3CodeConnectWizard
          environmentId={environmentId}
          bots={bots}
          open={t3WizardOpen}
          onClose={() => setT3WizardOpen(false)}
        />
      ) : null}
    </div>
  );
}

function CustomServerDetail({
  environmentId,
  app,
  bots,
  signInState,
  onEdit,
  onRemoved,
}: {
  readonly environmentId: EnvironmentId;
  readonly app: CustomApp;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly signInState: "signed-in" | "signed-out" | undefined;
  readonly onEdit: () => void;
  readonly onRemoved: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const canSignIn = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const startSignIn = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, {
    reportFailure: false,
  });
  const completeSignIn = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    reportFailure: false,
  });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  const [busy, setBusy] = useState(false);

  const { begin, dialog: signInDialog } = useMcpSignInDialog({
    server: app.serverName,
    start: async () => {
      const result = await startSignIn({
        environmentId,
        input: { server: app.serverName },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value.authorizationUrl };
    },
    complete: async (callbackUrl) => {
      const result = await completeSignIn({
        environmentId,
        input: { server: app.serverName, callbackUrl },
      });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause, m) }
        : { ok: true, value: result.value };
    },
  });

  const handleToggleEnabled = async (enabled: boolean) => {
    if (!canUpdateSettings || busy) return;
    setBusy(true);
    const result = await saveSettings({
      environmentId,
      input: {
        patch: {
          mcpServers: {
            [app.serverName]: { ...app.server, enabled },
          },
        },
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update ${{ server: app.serverName }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  const handleSignOut = async () => {
    if (!canSignIn || busy) return;
    setBusy(true);
    const result = await signOut({
      environmentId,
      input: { server: app.serverName },
    });
    setBusy(false);
    toastManager.add(
      result._tag === "Failure"
        ? {
            type: "error",
            title: gt`Could not sign out of ${{ server: app.serverName }}`,
            description: formatEnvironmentQueryError(result.cause, m),
          }
        : {
            type: "success",
            title: gt`Signed out of ${{ server: app.serverName }}`,
          },
    );
  };

  const handleRemove = async () => {
    if (!canUpdateSettings || busy) return;
    const confirmed = await requestConfirmDialog(
      gt`Remove custom MCP server "${{ name: app.serverName }}"?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await saveSettings({
      environmentId,
      input: { patch: { mcpServers: { [app.serverName]: null } } },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not remove ${{ server: app.serverName }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    toastManager.add({
      type: "info",
      title: gt`Removed ${{ server: app.serverName }}`,
    });
    onRemoved();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <AppMark app={app} />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">{app.serverName}</h3>
              <Badge variant={app.server.enabled ? "success" : "outline"} size="sm">
                {app.server.enabled ? <T>Enabled</T> : <T>Disabled</T>}
              </Badge>
              {signInState === "signed-out" ? (
                <Badge variant="warning" size="sm">
                  <T>Sign-in required</T>
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              <T>Custom MCP server</T>
            </p>
          </div>
        </div>
        {canUpdateSettings ? (
          <Button type="button" size="xs" variant="outline" onClick={onEdit}>
            <PencilIcon className="size-3" aria-hidden />
            <T>Edit</T>
          </Button>
        ) : null}
      </div>

      <section className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Server</T>
        </h4>
        <div className="divide-y rounded-lg border bg-card text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium text-foreground">
                {app.server.transport.type === "stdio" ? <T>Command</T> : <T>Address</T>}
              </div>
              <code className="block truncate font-mono text-2xs text-muted-foreground">
                {serverAddress(app.server)}
              </code>
            </div>
            <Switch
              checked={app.server.enabled}
              disabled={!canUpdateSettings || busy}
              aria-label={gt`Enable ${{ server: app.serverName }}`}
              onCheckedChange={(checked) => void handleToggleEnabled(checked === true)}
            />
          </div>

          {app.server.transport.type === "http" && signInState ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="space-y-0.5">
                <div className="font-medium text-foreground">
                  <T>Account authorization</T>
                </div>
                <p className="text-muted-foreground">
                  {signInState === "signed-in" ? (
                    <T>Signed in to this MCP server.</T>
                  ) : (
                    <T>Sign in to authorize bot requests to this server.</T>
                  )}
                </p>
              </div>
              {signInState === "signed-in" ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!canSignIn || busy}
                  onClick={() => void handleSignOut()}
                >
                  <LogOutIcon className="size-3" aria-hidden />
                  <T>Sign out</T>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="xs"
                  disabled={!canSignIn || busy}
                  onClick={() => void begin()}
                >
                  <LogInIcon className="size-3" aria-hidden />
                  <T>Sign in</T>
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </section>

      <AppAccessSections
        environmentId={environmentId}
        bots={bots}
        rows={[{ id: app.serverName, name: app.serverName }]}
        name={app.serverName}
      />

      {canUpdateSettings ? (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-destructive">
            <T>Danger zone</T>
          </h4>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs">
            <div className="space-y-0.5">
              <div className="font-medium text-foreground">
                <T>Remove server</T>
              </div>
              <p className="text-muted-foreground">
                <T>Deletes this custom MCP server configuration from this environment.</T>
              </p>
            </div>
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => void handleRemove()}
            >
              <Trash2Icon className="size-3" aria-hidden />
              <T>Remove</T>
            </Button>
          </div>
        </section>
      ) : null}
      {signInDialog}
    </div>
  );
}

export function MarketplaceAppPage({
  environmentId,
  app,
  bots,
  modelSelection,
  setup = false,
  gatewaySignInState,
  onEditServer,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly app: MarketplaceApp | undefined;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly modelSelection: ModelSelection | null;
  readonly setup?: boolean;
  readonly gatewaySignInState?: "signed-in" | "signed-out" | undefined;
  readonly onEditServer: (serverName: string) => void;
  readonly onBack: () => void;
}) {
  if (!app) {
    return (
      <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
        <T>This app is no longer available.</T>
      </div>
    );
  }
  switch (app.kind) {
    case "x":
      return (
        <MarketplaceXAppPage
          environmentId={environmentId}
          bots={bots}
          modelSelection={modelSelection}
          initialSetup={setup}
        />
      );
    case "plugin":
      return <PluginAppDetail environmentId={environmentId} app={app} bots={bots} />;
    case "connector":
      return (
        <ConnectorAppDetail environmentId={environmentId} app={app} bots={bots} setup={setup} />
      );
    case "custom":
      return (
        <CustomServerDetail
          environmentId={environmentId}
          app={app}
          bots={bots}
          signInState={gatewaySignInState}
          onEdit={() => onEditServer(app.serverName)}
          onRemoved={onBack}
        />
      );
  }
}

export function MarketplaceServerPage({
  environmentId,
  serverName,
  existingServers,
  onSaved,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverName: string | null;
  readonly existingServers: Readonly<Record<string, McpServerConfig | undefined>>;
  readonly onSaved: (savedName: string, isNew: boolean) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });

  const existingConfig = serverName ? existingServers[serverName] : undefined;
  const isEdit = serverName !== null && existingConfig !== undefined;
  const [draft, setDraft] = useState<McpServerDraft>(() =>
    isEdit ? draftOf(serverName, existingConfig.transport) : draftOf(""),
  );
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const taken = new Set(
    Object.keys(existingServers).filter((name) => !isEdit || name !== serverName),
  );
  const problem = attempted ? draftProblem(draft, taken) : undefined;

  const update = (patch: Partial<McpServerDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  const updateVariable = (id: number, patch: Partial<McpVariableDraft>) =>
    update({
      variables: draft.variables.map((variable) =>
        variable.id === id ? { ...variable, ...patch } : variable,
      ),
    });

  const handleSubmit = async () => {
    if (!canUpdateSettings || saving) return;
    setAttempted(true);
    if (draftProblem(draft, taken) !== undefined) return;
    const cleanName = draft.name.trim();
    const config = draftConfig(draft, isEdit ? existingConfig : undefined);
    setSaving(true);
    setErrorText(null);

    const previousTransport = isEdit ? existingConfig.transport : undefined;
    const moved =
      previousTransport?.type === "http" &&
      (config.transport.type !== "http" || config.transport.url !== previousTransport.url);
    const signedOut = moved
      ? await signOut({ environmentId, input: { server: cleanName } })
      : undefined;
    const result =
      signedOut?._tag === "Failure"
        ? signedOut
        : await saveSettings({
            environmentId,
            input: { patch: { mcpServers: { [cleanName]: config } } },
          });
    setSaving(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    toastManager.add({
      type: "success",
      title: isEdit ? gt`Saved ${{ server: cleanName }}` : gt`Added ${{ server: cleanName }}`,
    });
    onSaved(cleanName, !isEdit);
  };

  const isHttp = draft.kind === "http";

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <PlugIcon className="size-4 text-muted-foreground" aria-hidden />
        <h3 className="text-sm font-semibold text-foreground">
          {isEdit ? (
            <T>
              Edit <Var>{serverName}</Var>
            </T>
          ) : (
            <T>Add custom MCP server</T>
          )}
        </h3>
      </div>

      {errorText ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      ) : null}

      <form
        id={formId}
        className="space-y-3 rounded-xl border bg-card p-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${formId}-name`}>
            <T>Name</T>
          </Label>
          <Input
            id={`${formId}-name`}
            size="sm"
            value={draft.name}
            disabled={isEdit || saving || !canUpdateSettings}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={problem?.field === "name"}
            onChange={(event) => update({ name: event.target.value })}
          />
          {problem?.field === "name" ? (
            <p role="alert" className="text-xs text-destructive">
              {problem.reason === "taken" ? (
                <T>A server with this name already exists.</T>
              ) : (
                <T>Enter a valid server name.</T>
              )}
            </p>
          ) : null}
        </div>

        {!isEdit ? (
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-foreground">
              <T>Transport</T>
            </span>
            <ToggleGroup
              size="sm"
              aria-label={gt`MCP server transport`}
              value={[draft.kind]}
              onValueChange={(values) => {
                const next = values[0];
                if (next === "stdio" || next === "http") update({ kind: next });
              }}
            >
              <ToggleGroupItem value="stdio">
                <T>Command</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="http">
                <T>URL</T>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : null}

        {isHttp ? (
          <div className="grid gap-1.5">
            <Label htmlFor={`${formId}-url`}>
              <T>URL</T>
            </Label>
            <Input
              id={`${formId}-url`}
              size="sm"
              inputMode="url"
              value={draft.url}
              disabled={saving || !canUpdateSettings}
              placeholder="https://"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={problem?.field === "url"}
              onChange={(event) => update({ url: event.target.value })}
            />
            {problem?.field === "url" ? (
              <p role="alert" className="text-xs text-destructive">
                <T>Enter a valid http:// or https:// URL.</T>
              </p>
            ) : null}
          </div>
        ) : (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-command`}>
                <T>Command</T>
              </Label>
              <Input
                id={`${formId}-command`}
                size="sm"
                value={draft.command}
                disabled={saving || !canUpdateSettings}
                placeholder="npx"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={problem?.field === "command"}
                onChange={(event) => update({ command: event.target.value })}
              />
              {problem?.field === "command" ? (
                <p role="alert" className="text-xs text-destructive">
                  <T>Enter a command to run.</T>
                </p>
              ) : null}
            </div>
            <ArgumentRows
              rows={draft.args}
              onChange={(args) => update({ args })}
              readOnly={saving || !canUpdateSettings}
            >
              {({ title, description, addButton, list }) => (
                <div className="grid gap-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label render={<span />} className="grow basis-0">
                      {title}
                    </Label>
                    {saving || !canUpdateSettings ? null : addButton}
                  </div>
                  {list}
                  <p className="text-xs text-muted-foreground">{description}</p>
                </div>
              )}
            </ArgumentRows>
            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-cwd`}>
                <T>Working directory (optional)</T>
              </Label>
              <Input
                id={`${formId}-cwd`}
                size="sm"
                value={draft.cwd}
                disabled={saving || !canUpdateSettings}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => update({ cwd: event.target.value })}
              />
            </div>
          </>
        )}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              {isHttp ? <T>Headers</T> : <T>Environment variables</T>}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={saving || !canUpdateSettings}
              onClick={() => update({ variables: [...draft.variables, newVariableDraft()] })}
            >
              <PlusIcon className="size-3" aria-hidden />
              {isHttp ? <T>Add header</T> : <T>Add variable</T>}
            </Button>
          </div>
          {draft.variables.map((variable) => (
            <div key={variable.id} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
              <Input
                size="sm"
                placeholder={isHttp ? gt`Header name` : gt`Variable name`}
                aria-label={isHttp ? gt`Header name` : gt`Variable name`}
                value={variable.name}
                disabled={saving || !canUpdateSettings}
                onChange={(event) => updateVariable(variable.id, { name: event.target.value })}
              />
              <Input
                size="sm"
                type={variable.sensitive ? "password" : "text"}
                placeholder={
                  keepsSavedValue(variable) ? gt`Saved (leave blank to keep)` : gt`Value`
                }
                aria-label={gt`Value`}
                value={variable.value}
                disabled={saving || !canUpdateSettings}
                onChange={(event) => updateVariable(variable.id, { value: event.target.value })}
              />
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Checkbox
                  checked={variable.sensitive}
                  disabled={saving || !canUpdateSettings}
                  onCheckedChange={(checked) =>
                    updateVariable(variable.id, { sensitive: checked === true })
                  }
                />
                <span>
                  <T>Secret</T>
                </span>
              </label>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove row`}
                disabled={saving || !canUpdateSettings}
                onClick={() =>
                  update({
                    variables: draft.variables.filter((item) => item.id !== variable.id),
                  })
                }
              >
                <XIcon className="size-3.5" aria-hidden />
              </Button>
            </div>
          ))}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" size="sm" disabled={saving || !canUpdateSettings}>
            {saving ? <T>Saving…</T> : isEdit ? <T>Save changes</T> : <T>Add server</T>}
          </Button>
        </div>
      </form>
    </div>
  );
}
