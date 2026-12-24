import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OPENBOT_MAX_GITHUB_ACCOUNTS,
  OPENBOT_MESSAGING_STATUS_KEYS,
  OPENBOT_MESSAGING_STATUS_LIMIT,
  normalizeOpenBotWhatsAppFailureNoticeLanguage,
  type OpenBotDiscordRole,
  type OpenBotMessagingAttachment,
  type OpenBotMessagingConnection,
  type OpenBotMessagingHistoryEntry,
  type OpenBotMessagingLiveStatus,
  type OpenBotMessagingPlatform,
  type OpenBotMessagingState,
  type OpenBotMessagingStatusKey,
  type OpenBotMessagingStatusTexts,
  type OpenBotWhatsAppGroup,
  type OpenBotWhatsAppMode,
} from "@t3tools/contracts/openbotIntegrations";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BotIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  GlobeIcon,
  HistoryIcon,
  KeyRoundIcon,
  MailIcon,
  MessageCircleIcon,
  MessageSquareTextIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldIcon,
  SmartphoneIcon,
  StarIcon,
  Trash2Icon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useEnvironment, useEnvironmentHttpBaseUrl } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { BotGoogleAppsPanel } from "./BotGoogleAppsPanel";
import { BotMeetPanel } from "./BotMeetPanel";
import { BotMobileBridgePanel } from "./BotMobileBridgePanel";
import { BotOutlookPanel } from "./BotOutlookPanel";
import { openOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const PLATFORMS = [
  { value: "telegram", label: msg("Telegram") },
  { value: "discord", label: msg("Discord") },
  { value: "slack", label: msg("Slack") },
  { value: "whatsapp-agent", label: msg("WhatsApp Agent") },
  { value: "whatsapp", label: msg("WhatsApp") },
] as const;

const PLATFORM_LABELS = {
  telegram: msg("Telegram"),
  discord: msg("Discord"),
  slack: msg("Slack"),
  whatsapp: msg("WhatsApp"),
  "whatsapp-agent": msg("WhatsApp Agent"),
} as const satisfies Record<OpenBotMessagingPlatform, string>;

const CONNECTION_STATE_LABELS = {
  connected: msg("Connected"),
  disconnected: msg("Disconnected"),
  error: msg("Error"),
} as const satisfies Record<OpenBotMessagingState, string>;

const LIVE_STATUS_LABELS = {
  idle: msg("idle"),
  connecting: msg("connecting"),
  connected: msg("connected"),
  reconnecting: msg("reconnecting"),
  disconnected: msg("disconnected"),
  error: msg("error"),
} as const satisfies Record<OpenBotMessagingLiveStatus, string>;

const STATUS_TEXT_KEY_LABELS = {
  working: msg("Working"),
  queued: msg("Queued"),
  busy: msg("Busy"),
  delegated: msg("Delegated"),
  stopped: msg("Stopped"),
  failed: msg("Failed"),
  noAnswer: msg("No answer"),
} as const satisfies Record<OpenBotMessagingStatusKey, string>;

export type BotIntegrationsTab =
  | "github"
  | "messaging"
  | "google-apps"
  | "mobile-bridge"
  | "outlook"
  | "meet";

const NONE_SELECT_VALUE = "__none__";
const AUTO_MODEL_SELECT_VALUE = "__auto_model__";

const SLACK_OAUTH_START_URL = "https://openbot.run/connect/slack";
const DISCORD_OAUTH_START_URL = "https://openbot.run/connect/discord";

function resolveWebhookUrl(baseUrl: string | null, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedBase = baseUrl?.trim() || window.location.origin;
  const parsed = URL.parse(path, normalizedBase);
  if (parsed) return parsed.href;
  const trimmedBase = normalizedBase.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
}

function getWebhookReachabilityIssue(url: string): "localhost" | "hosted-web" | null {
  const parsed = URL.parse(url);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  ) {
    return "localhost";
  }
  if (host === "app.t3.codes" || host.endsWith(".app.t3.codes")) {
    return "hosted-web";
  }
  return null;
}

interface ConnectionDiagnostic {
  readonly kind:
    | "invalid_token"
    | "missing_scopes"
    | "rate_limited"
    | "relay_unavailable"
    | "secret_storage"
    | "not_linked"
    | "removed"
    | "error";
  readonly detail: string | null;
}

function diagnoseMessagingConnection(
  conn: OpenBotMessagingConnection,
): ConnectionDiagnostic | null {
  const err = conn.error?.trim() ?? "";
  const lower = err.toLowerCase();
  if (!err && conn.state !== "error") return null;
  if (
    lower.includes("invalid_token") ||
    lower.includes("invalid_auth") ||
    lower.includes("unauthorized") ||
    lower.includes("401") ||
    lower.includes("token_revoked")
  ) {
    return { kind: "invalid_token", detail: err || null };
  }
  if (lower.includes("missing_scope") || lower.includes("missing scope")) {
    return { kind: "missing_scopes", detail: err || null };
  }
  if (
    lower.includes("rate_limit") ||
    lower.includes("rate limit") ||
    lower.includes("retry_after") ||
    lower.includes("retryat") ||
    lower.includes("429")
  ) {
    return { kind: "rate_limited", detail: err || null };
  }
  if (lower.includes("relay_unavailable") || lower.includes("relay unavailable")) {
    return { kind: "relay_unavailable", detail: err || null };
  }
  if (lower.includes("secret_storage")) {
    return { kind: "secret_storage", detail: err || null };
  }
  if (lower.includes("not_linked")) {
    return { kind: "not_linked", detail: err || null };
  }
  if (lower.includes("removed") || lower.includes("kicked")) {
    return { kind: "removed", detail: err || null };
  }
  return { kind: "error", detail: err || null };
}

function isLikelyWhatsAppAgentToken(token: string): boolean {
  const trimmed = token.trim();
  return trimmed.length >= 12 && !/\s/u.test(trimmed);
}

interface ModelChoiceOption {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

function needsConnectionReconnect(conn: OpenBotMessagingConnection): boolean {
  const hasRowError =
    conn.state === "error" || conn.state === "disconnected" || Boolean(conn.error);
  if (conn.platform === "slack") {
    if (!conn.socketModeEnabled) return false;
    return (
      hasRowError || conn.socketModeStatus === "disconnected" || conn.socketModeStatus === "error"
    );
  }
  if (conn.platform === "discord") {
    if (conn.gatewayEnabled === false) return false;
    return hasRowError || conn.gatewayStatus === "disconnected" || conn.gatewayStatus === "error";
  }
  if (conn.platform === "whatsapp-agent") {
    return (
      hasRowError ||
      conn.whatsappAgentStatus === "disconnected" ||
      conn.whatsappAgentStatus === "error"
    );
  }
  if (conn.platform === "telegram") {
    return hasRowError;
  }
  return false;
}

interface PickedAttachment {
  readonly id: string;
  readonly attachment: OpenBotMessagingAttachment;
}

let nextAttachmentSeq = 0;

async function fileToAttachment(file: File): Promise<PickedAttachment> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  nextAttachmentSeq += 1;
  return {
    id: `${file.name}-${file.size}-${file.lastModified}-${nextAttachmentSeq}`,
    attachment: {
      name: file.name || "attachment",
      mimeType: file.type || "application/octet-stream",
      dataBase64: btoa(binary),
      sizeBytes: file.size,
    },
  };
}

export default function BotIntegrations({
  environments,
  close,
  defaultTab = "messaging",
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
  readonly defaultTab?: BotIntegrationsTab;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <T>Connectors &amp; External Channels</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Connect Google Apps, Outlook Mail &amp; Calendar, Google Meet, GitHub accounts, or
              Telegram, Discord, Slack, and WhatsApp bots.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <BotIntegrationsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
                defaultTab={defaultTab}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function BotIntegrationsPanel({
  environmentId,
  label = null,
  defaultTab = "github",
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
  readonly defaultTab?: BotIntegrationsTab;
}) {
  const gt = useGT();
  const messages = useMessages();
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const environment = useEnvironment(environmentId);
  const webhookBaseUrl = environmentHttpBaseUrl ?? environment?.displayUrl ?? null;
  const githubResult = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const messagingResult = useAtomValue(
    serverEnvironment.openbotMessaging({ environmentId, input: {} }),
  );
  const channelsResult = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const canManageGitHub = useAtomValue(
    serverEnvironment.openbotGitHubAction.permissionAtom(environmentId),
  );
  const canManageMessaging = useAtomValue(
    serverEnvironment.openbotMessagingAction.permissionAtom(environmentId),
  );
  const runGitHub = useAtomCommand(serverEnvironment.openbotGitHubAction);
  const runMessaging = useAtomCommand(serverEnvironment.openbotMessagingAction);
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });

  const [tab, setTab] = useState<BotIntegrationsTab>(defaultTab);
  const [ghToken, setGhToken] = useState("");
  const [ghWebhookSecret, setGhWebhookSecret] = useState("");
  const [ghClientId, setGhClientId] = useState("");
  const [ghRepoFilter, setGhRepoFilter] = useState("");
  const [ghAddToken, setGhAddToken] = useState("");
  const [ghAddMakeDefault, setGhAddMakeDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);

  const [adding, setAdding] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2>(1);
  const [setupMode, setSetupMode] = useState<"oauth" | "token">("token");
  const [oauthWaiting, setOauthWaiting] = useState(false);
  const [oauthCallback, setOauthCallback] = useState<{
    readonly platform: "slack" | "discord";
    readonly nonce: string;
    readonly grant: string;
  } | null>(null);
  const [telegramBotHandle, setTelegramBotHandle] = useState("");
  const [wizardCreatedConnectionId, setWizardCreatedConnectionId] = useState<string | null>(null);
  const [orchestratorTarget, setOrchestratorTarget] = useState<OpenBotMessagingConnection | null>(
    null,
  );
  const [selectedOrchestratorModelKey, setSelectedOrchestratorModelKey] =
    useState<string>(AUTO_MODEL_SELECT_VALUE);
  const [platform, setPlatform] = useState<OpenBotMessagingPlatform>("telegram");
  const [connName, setConnName] = useState("");
  const [connToken, setConnToken] = useState("");
  const [connAppToken, setConnAppToken] = useState("");
  const [connGatewayEnabled, setConnGatewayEnabled] = useState(true);
  const [connDiscordGuildId, setConnDiscordGuildId] = useState("");
  const [connSecret, setConnSecret] = useState("");
  const [connPhoneId, setConnPhoneId] = useState("");
  const [connVerifyToken, setConnVerifyToken] = useState("");
  const [connWhatsAppMode, setConnWhatsAppMode] = useState<OpenBotWhatsAppMode>("personal");
  const [connWhatsAppOwnNumber, setConnWhatsAppOwnNumber] = useState(true);
  const [connEveryMessage, setConnEveryMessage] = useState(false);
  const [connReadOnly, setConnReadOnly] = useState(false);
  const [connStatusReactions, setConnStatusReactions] = useState(true);
  const [connWorkingMessage, setConnWorkingMessage] = useState(true);
  const [connDefaultChat, setConnDefaultChat] = useState("");
  const [connChannelId, setConnChannelId] = useState("");
  const [connBotId, setConnBotId] = useState("");
  const [connLocale, setConnLocale] = useState("");

  const [editing, setEditing] = useState<OpenBotMessagingConnection | null>(null);
  const [editName, setEditName] = useState("");
  const [editToken, setEditToken] = useState("");
  const [editAppToken, setEditAppToken] = useState("");
  const [editClearAppToken, setEditClearAppToken] = useState(false);
  const [editGatewayEnabled, setEditGatewayEnabled] = useState(true);
  const [editDiscordGuildId, setEditDiscordGuildId] = useState("");
  const [editSecret, setEditSecret] = useState("");
  const [editPhoneId, setEditPhoneId] = useState("");
  const [editVerifyToken, setEditVerifyToken] = useState("");
  const [editWhatsAppMode, setEditWhatsAppMode] = useState<OpenBotWhatsAppMode>("cloud");
  const [editEveryMessage, setEditEveryMessage] = useState(false);
  const [editReadOnly, setEditReadOnly] = useState(false);
  const [editStatusReactions, setEditStatusReactions] = useState(true);
  const [editWorkingMessage, setEditWorkingMessage] = useState(true);
  const [editLocale, setEditLocale] = useState("");
  const [editWaNoticePrivateGroups, setEditWaNoticePrivateGroups] = useState(false);
  const [editWaNoticeLanguage, setEditWaNoticeLanguage] = useState("");
  const [editDefaultChat, setEditDefaultChat] = useState("");
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");

  const [statusTextsTarget, setStatusTextsTarget] = useState<OpenBotMessagingConnection | null>(
    null,
  );
  const [statusTextsDraft, setStatusTextsDraft] = useState<OpenBotMessagingStatusTexts | null>(
    null,
  );
  const [statusTextsDefaults, setStatusTextsDefaults] =
    useState<OpenBotMessagingStatusTexts | null>(null);
  const [statusTextsLoading, setStatusTextsLoading] = useState(false);
  const [pairingPhones, setPairingPhones] = useState<Record<string, string>>({});
  const [newSenderKind, setNewSenderKind] = useState<Record<string, "contact" | "group">>({});
  const [newSenderId, setNewSenderId] = useState<Record<string, string>>({});
  const [newSenderName, setNewSenderName] = useState<Record<string, string>>({});
  const [loadedGroups, setLoadedGroups] = useState<Record<string, readonly OpenBotWhatsAppGroup[]>>(
    {},
  );
  const [loadedDiscordRoles, setLoadedDiscordRoles] = useState<
    Record<string, readonly OpenBotDiscordRole[]>
  >({});
  const [manualRoleId, setManualRoleId] = useState<Record<string, string>>({});
  const [manualRoleName, setManualRoleName] = useState<Record<string, string>>({});

  const [historyTarget, setHistoryTarget] = useState<OpenBotMessagingConnection | null>(null);
  const [historyChatId, setHistoryChatId] = useState("");
  const [historyEntries, setHistoryEntries] = useState<readonly OpenBotMessagingHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [testTarget, setTestTarget] = useState<OpenBotMessagingConnection | null>(null);
  const [testPlaceId, setTestPlaceId] = useState("");
  const [testText, setTestText] = useState("");
  const [testAttachments, setTestAttachments] = useState<PickedAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const channels = (AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? []).filter(
    (ch) => !ch.archived,
  );
  const modelChoices: ModelChoiceOption[] = providers.flatMap((provider) =>
    provider.models.map((model) => ({
      key: `${provider.instanceId}::${model.slug}`,
      label: `${getTriggerDisplayModelName(model, provider.driver)} (${provider.displayName ?? provider.driver})`,
      selection: {
        provider: provider.driver,
        instanceId: provider.instanceId,
        model: model.slug,
      },
    })),
  );

  const applyWorkspaceOAuthCallback = useEffectEvent(
    (targetPlatform: "slack" | "discord", nonce: string, grant: string) => {
      setTab("messaging");
      setPlatform(targetPlatform);
      setSetupMode("oauth");
      setOauthWaiting(false);
      setOauthCallback({ platform: targetPlatform, nonce, grant });
      setConnName((prev) =>
        prev.trim() ? prev : targetPlatform === "slack" ? gt`Slack workspace` : gt`Discord server`,
      );
      setConnToken(grant);
      setWizardStep(1);
      setAdding(true);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to queued openbot://slack-workspace and openbot://discord-guild deep links from the external OS deep-link store.
  useEffect(() => {
    const unsubSlack = subscribeOpenBotDeepLink("slack-workspace", (entry) => {
      applyWorkspaceOAuthCallback("slack", entry.nonce, entry.grant);
    });
    const unsubDiscord = subscribeOpenBotDeepLink("discord-guild", (entry) => {
      applyWorkspaceOAuthCallback("discord", entry.nonce, entry.grant);
    });
    return () => {
      unsubSlack();
      unsubDiscord();
    };
  }, []);

  const copyPath = (path: string) => {
    const resolved = resolveWebhookUrl(webhookBaseUrl, path);
    void navigator.clipboard.writeText(resolved);
    const issue = getWebhookReachabilityIssue(resolved);
    if (issue === "localhost") {
      toastManager.add({
        type: "warning",
        title: gt`Webhook URL copied (localhost only)`,
        description: gt`External platforms cannot reach localhost. Use T3 Connect, Tailscale Funnel, or a public HTTPS tunnel for inbound webhooks.`,
      });
      return;
    }
    if (issue === "hosted-web") {
      toastManager.add({
        type: "warning",
        title: gt`Webhook URL copied (hosted web origin)`,
        description: gt`app.t3.codes serves the web client and does not receive webhooks. Copy the URL from your host's public tunnel or server origin instead.`,
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Webhook URL copied` });
  };

  const handleConnectGitHub = () => {
    if (!ghToken.trim()) return;
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "connect",
        token: ghToken.trim(),
        ...(ghWebhookSecret.trim() ? { webhookSecret: ghWebhookSecret.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setGhToken("");
          setGhWebhookSecret("");
          toastManager.add({ type: "success", title: gt`GitHub connected` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleAddGitHubAccount = () => {
    if (!ghAddToken.trim()) return;
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "addAccount",
        token: ghAddToken.trim(),
        makeDefault: ghAddMakeDefault,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setGhAddToken("");
          setGhAddMakeDefault(false);
          toastManager.add({ type: "success", title: gt`GitHub account added` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleSetDefaultGitHubAccount = (login: string) => {
    setBusy(true);
    void runGitHub({
      environmentId,
      input: { _tag: "setDefaultAccount", login },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({
            type: "success",
            title: gt`Default GitHub account set to @${{ login }}`,
          });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleDisconnectAllGitHub = (accountCount: number, login: string | null) => {
    const prompt =
      accountCount > 1
        ? gt`Disconnect all ${{ count: accountCount }} GitHub accounts? Bots will lose access to GitHub MCP tools and webhooks.`
        : login
          ? gt`Disconnect GitHub account "@${{ login }}"? Bots will lose access to GitHub MCP tools and webhooks.`
          : gt`Disconnect GitHub? Bots will lose access to GitHub MCP tools and webhooks.`;
    void Promise.resolve(
      requestConfirmDialog(prompt, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      setBusy(true);
      void runGitHub({ environmentId, input: { _tag: "disconnect" } })
        .then((res) => {
          if (res._tag === "Success") {
            toastManager.add({ type: "info", title: gt`GitHub disconnected` });
          }
        })
        .finally(() => setBusy(false));
    });
  };

  const handleRemoveGitHubAccount = (login: string) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Remove GitHub account "@${{ login }}"?`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      setBusy(true);
      void runGitHub({
        environmentId,
        input: { _tag: "removeAccount", login },
      })
        .then((res) => {
          if (res._tag === "Success") {
            toastManager.add({
              type: "info",
              title: gt`GitHub account @${{ login }} removed`,
            });
          }
        })
        .finally(() => setBusy(false));
    });
  };

  const handleStartGitHubDeviceFlow = () => {
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "startDeviceFlow",
        ...(ghClientId.trim() ? { clientId: ghClientId.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "info", title: gt`GitHub device authorization started` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleCancelGitHubDeviceFlow = () => {
    setBusy(true);
    void runGitHub({
      environmentId,
      input: { _tag: "cancelDeviceFlow" },
    }).finally(() => setBusy(false));
  };

  const handleToggleBotGitHubRepo = (
    agentId: string,
    currentRepos: readonly string[],
    repoFullName: string,
  ) => {
    const exists = currentRepos.includes(repoFullName);
    const nextRepos = exists
      ? currentRepos.filter((item) => item !== repoFullName)
      : [...currentRepos, repoFullName];
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "setAgentRepos",
        agentId,
        repositories: nextRepos,
      },
    }).finally(() => setBusy(false));
  };

  const isAddingPersonalWhatsApp = platform === "whatsapp" && connWhatsAppMode === "personal";

  const resetAddWizard = () => {
    setAdding(false);
    setWizardStep(1);
    setOauthWaiting(false);
    setOauthCallback(null);
    setWizardCreatedConnectionId(null);
    setSelectedOrchestratorModelKey(AUTO_MODEL_SELECT_VALUE);
    setConnName("");
    setConnToken("");
    setConnAppToken("");
    setConnGatewayEnabled(true);
    setConnDiscordGuildId("");
    setConnSecret("");
    setConnPhoneId("");
    setConnVerifyToken("");
    setConnWhatsAppMode("personal");
    setConnWhatsAppOwnNumber(true);
    setConnEveryMessage(false);
    setConnReadOnly(false);
    setConnStatusReactions(true);
    setConnWorkingMessage(true);
    setConnDefaultChat("");
    setConnChannelId("");
    setConnBotId("");
    setConnLocale("");
  };

  const handleOpenExternalUrl = (url: string) => {
    if (window.desktopBridge?.openExternal) {
      void window.desktopBridge.openExternal(url);
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleConnectMessaging = () => {
    if (!connName.trim() || (!isAddingPersonalWhatsApp && !connToken.trim())) return;
    if (platform === "whatsapp-agent" && !isLikelyWhatsAppAgentToken(connToken)) {
      toastManager.add({
        type: "error",
        title: gt`Invalid WhatsApp Agent key`,
        description: gt`Paste the full API key generated in WhatsApp Agent settings without spaces.`,
      });
      return;
    }
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "connect",
        platform,
        name: connName.trim(),
        ...(!isAddingPersonalWhatsApp ? { token: connToken.trim() } : {}),
        ...(platform === "slack" && connAppToken.trim() ? { appToken: connAppToken.trim() } : {}),
        ...(platform === "discord"
          ? {
              gatewayEnabled: connGatewayEnabled,
              ...(connDiscordGuildId.trim() ? { discordGuildId: connDiscordGuildId.trim() } : {}),
            }
          : {}),
        ...(platform === "whatsapp"
          ? {
              whatsappMode: connWhatsAppMode,
              whatsappOwnNumber: connWhatsAppOwnNumber,
              everyMessage: connEveryMessage,
              readOnly: connReadOnly,
              statusReactions: connStatusReactions,
              workingMessage: connWorkingMessage,
            }
          : {}),
        ...(!isAddingPersonalWhatsApp &&
        platform !== "whatsapp-agent" &&
        platform !== "discord" &&
        connSecret.trim()
          ? { signingSecret: connSecret.trim() }
          : {}),
        ...(platform === "whatsapp" && connWhatsAppMode === "cloud" && connPhoneId.trim()
          ? { phoneNumberId: connPhoneId.trim() }
          : {}),
        ...(platform === "whatsapp" && connWhatsAppMode === "cloud" && connVerifyToken.trim()
          ? { verifyToken: connVerifyToken.trim() }
          : {}),
        ...(connDefaultChat.trim() ? { defaultChatId: connDefaultChat.trim() } : {}),
        ...(connChannelId ? { channelId: connChannelId } : {}),
        ...(connBotId ? { botId: connBotId } : {}),
        ...(connLocale.trim() ? { locale: connLocale.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "success", title: gt`Channel connected` });
          const created =
            res.value._tag === "snapshot"
              ? (res.value.snapshot.connections.find(
                  (entry) => entry.platform === platform && entry.name === connName.trim(),
                ) ??
                res.value.snapshot.connections.at(-1) ??
                null)
              : null;
          if (!connBotId && created && !created.botId) {
            setWizardCreatedConnectionId(created.id);
            setWizardStep(2);
          } else {
            resetAddWizard();
          }
        }
      })
      .finally(() => setBusy(false));
  };

  const openEditDialog = (conn: OpenBotMessagingConnection) => {
    setEditing(conn);
    setEditName(conn.name);
    setEditToken("");
    setEditAppToken("");
    setEditClearAppToken(false);
    setEditGatewayEnabled(conn.gatewayEnabled !== false);
    setEditDiscordGuildId(conn.discordGuildId ?? "");
    setEditSecret("");
    setEditPhoneId("");
    setEditVerifyToken("");
    setEditWhatsAppMode(conn.whatsappMode ?? "cloud");
    setEditEveryMessage(conn.everyMessage ?? false);
    setEditReadOnly(conn.readOnly ?? false);
    setEditStatusReactions(conn.statusReactions !== false);
    setEditWorkingMessage(conn.workingMessage !== false);
    setEditLocale(conn.locale ?? "");
    setEditWaNoticePrivateGroups(conn.whatsappFailureNotices?.privateGroups ?? false);
    setEditWaNoticeLanguage(conn.whatsappFailureNotices?.language ?? "");
    setEditDefaultChat(conn.defaultChatId ?? "");
    setEditChannelId(conn.channelId ?? "");
    setEditBotId(conn.botId ?? "");
  };

  const openStatusTextsDialog = async (conn: OpenBotMessagingConnection) => {
    setStatusTextsTarget(conn);
    setStatusTextsLoading(true);
    const res = await runMessaging({
      environmentId,
      input: { _tag: "getStatusTexts", connectionId: conn.id },
    });
    setStatusTextsLoading(false);
    if (res._tag === "Success" && res.value._tag === "statusTexts") {
      setStatusTextsDraft(res.value.texts);
      setStatusTextsDefaults(res.value.defaults);
      return;
    }
    const fallback: OpenBotMessagingStatusTexts = conn.statusTexts ?? {
      working: "",
      queued: "",
      busy: "",
      delegated: "",
      stopped: "",
      failed: "",
      noAnswer: "",
    };
    setStatusTextsDraft(fallback);
    setStatusTextsDefaults(fallback);
  };

  const handleSaveStatusTexts = async () => {
    if (!statusTextsTarget || !statusTextsDraft) return;
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "setStatusTexts",
        connectionId: statusTextsTarget.id,
        texts: statusTextsDraft,
      },
    });
    setBusy(false);
    if (res._tag === "Success") {
      setStatusTextsTarget(null);
      toastManager.add({ type: "success", title: gt`Custom status texts saved` });
    }
  };

  const handleSaveEdit = () => {
    if (!editing || !editName.trim()) return;
    const isEditingPersonalWhatsApp =
      editing.platform === "whatsapp" && editWhatsAppMode === "personal";
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "update",
        id: editing.id,
        name: editName.trim(),
        ...(editToken.trim() ? { token: editToken.trim() } : {}),
        ...(editing.platform === "discord"
          ? {
              gatewayEnabled: editGatewayEnabled,
              discordGuildId: editDiscordGuildId.trim() || null,
            }
          : {}),
        ...(editing.platform === "slack"
          ? editClearAppToken
            ? { appToken: null }
            : editAppToken.trim()
              ? { appToken: editAppToken.trim() }
              : {}
          : {}),
        ...(editing.platform === "whatsapp"
          ? {
              whatsappMode: editWhatsAppMode,
              everyMessage: editEveryMessage,
              readOnly: editReadOnly,
              statusReactions: editStatusReactions,
              workingMessage: editWorkingMessage,
            }
          : {}),
        ...(editing.platform !== "discord" &&
        editing.platform !== "whatsapp-agent" &&
        !isEditingPersonalWhatsApp &&
        editSecret.trim()
          ? { signingSecret: editSecret.trim() }
          : {}),
        ...(editing.platform === "whatsapp" && editWhatsAppMode === "cloud" && editPhoneId.trim()
          ? { phoneNumberId: editPhoneId.trim() }
          : {}),
        ...(editing.platform === "whatsapp" &&
        editWhatsAppMode === "cloud" &&
        editVerifyToken.trim()
          ? { verifyToken: editVerifyToken.trim() }
          : {}),
        defaultChatId: editDefaultChat.trim() || null,
        channelId: editChannelId || null,
        botId: editBotId || null,
        locale: editLocale.trim() || null,
        ...(editing.platform === "whatsapp" || editing.platform === "whatsapp-agent"
          ? {
              whatsappFailureNotices: {
                privateGroups: editWaNoticePrivateGroups,
                language: normalizeOpenBotWhatsAppFailureNoticeLanguage(editWaNoticeLanguage),
              },
            }
          : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setEditing(null);
          toastManager.add({ type: "success", title: gt`Channel updated` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleReconnect = async (conn: OpenBotMessagingConnection) => {
    setReconnectingId(conn.id);
    if (conn.platform === "whatsapp" && conn.whatsappMode === "personal") {
      await runMessaging({
        environmentId,
        input: { _tag: "whatsappStopPairing", connectionId: conn.id },
      });
      const started = await runMessaging({
        environmentId,
        input: { _tag: "whatsappStartPairing", connectionId: conn.id },
      });
      setReconnectingId(null);
      if (started._tag === "Success") {
        toastManager.add({ type: "success", title: gt`Reconnecting ${{ name: conn.name }}` });
      }
      return;
    }
    if (conn.enabled) {
      const paused = await runMessaging({
        environmentId,
        input: { _tag: "update", id: conn.id, enabled: false },
      });
      if (paused._tag !== "Success") {
        setReconnectingId(null);
        return;
      }
    }
    const resumed = await runMessaging({
      environmentId,
      input: { _tag: "update", id: conn.id, enabled: true },
    });
    setReconnectingId(null);
    if (resumed._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Reconnecting ${{ name: conn.name }}` });
    }
  };

  const loadWhatsAppHistory = async (conn: OpenBotMessagingConnection, chatId: string) => {
    setHistoryLoading(true);
    setHistoryError(null);
    const trimmedChat = chatId.trim();
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "whatsappListHistory",
        connectionId: conn.id,
        ...(trimmedChat ? { chatId: trimmedChat } : {}),
        limit: 50,
      },
    });
    setHistoryLoading(false);
    if (res._tag === "Success" && res.value._tag === "whatsappHistory") {
      setHistoryEntries(res.value.messages);
    } else if (res._tag !== "Success") {
      setHistoryError(gt`Could not load WhatsApp message history.`);
    }
  };

  const openWhatsAppHistory = (conn: OpenBotMessagingConnection) => {
    setHistoryTarget(conn);
    setHistoryChatId("");
    setHistoryEntries([]);
    setHistoryError(null);
    void loadWhatsAppHistory(conn, "");
  };

  const handleStartWhatsAppPairing = (conn: OpenBotMessagingConnection) => {
    const phone = pairingPhones[conn.id]?.trim() ?? "";
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappStartPairing",
        connectionId: conn.id,
        ...(phone ? { phoneNumber: phone } : {}),
      },
    }).finally(() => setBusy(false));
  };

  const handleStopWhatsAppPairing = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappStopPairing",
        connectionId: conn.id,
      },
    }).finally(() => setBusy(false));
  };

  const handleAnswerWhatsAppRequest = (
    conn: OpenBotMessagingConnection,
    code: string,
    approve: boolean,
  ) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappAnswerRequest",
        connectionId: conn.id,
        code,
        approve,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({
            type: "success",
            title: approve ? gt`Pairing request approved` : gt`Pairing request denied`,
          });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleAddWhatsAppSender = (conn: OpenBotMessagingConnection) => {
    const kind = newSenderKind[conn.id] ?? "contact";
    const id = newSenderId[conn.id]?.trim() ?? "";
    if (!id) return;
    const name = newSenderName[conn.id]?.trim() || id;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappAddSender",
        connectionId: conn.id,
        sender: { id, kind, name, readOnly: false },
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setNewSenderId((prev) => ({ ...prev, [conn.id]: "" }));
          setNewSenderName((prev) => ({ ...prev, [conn.id]: "" }));
          toastManager.add({ type: "success", title: gt`Allowed sender added` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleLoadWhatsAppGroups = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappListGroups",
        connectionId: conn.id,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          const result = res.value;
          if (result._tag === "whatsappGroups") {
            setLoadedGroups((prev) => ({ ...prev, [conn.id]: result.groups }));
          }
        }
      })
      .finally(() => setBusy(false));
  };

  const handleLoadDiscordRoles = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "discordListRoles",
        connectionId: conn.id,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          const result = res.value;
          if (result._tag === "discordRoles") {
            setLoadedDiscordRoles((prev) => ({ ...prev, [conn.id]: result.roles }));
          }
        }
      })
      .finally(() => setBusy(false));
  };

  const handleToggleDiscordRole = (conn: OpenBotMessagingConnection, role: OpenBotDiscordRole) => {
    const current = conn.discordAllowedRoles ?? [];
    const exists = current.some((r) => r.id === role.id);
    const next = exists ? current.filter((r) => r.id !== role.id) : [...current, role];
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "discordSetAccess",
        connectionId: conn.id,
        allowedRoles: next,
      },
    }).finally(() => setBusy(false));
  };

  const handleAddManualDiscordRole = (conn: OpenBotMessagingConnection) => {
    const id = manualRoleId[conn.id]?.trim() ?? "";
    if (!id) return;
    const name = manualRoleName[conn.id]?.trim() || id;
    const current = conn.discordAllowedRoles ?? [];
    if (current.some((r) => r.id === id)) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "discordSetAccess",
        connectionId: conn.id,
        allowedRoles: [...current, { id, name }],
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setManualRoleId((prev) => ({ ...prev, [conn.id]: "" }));
          setManualRoleName((prev) => ({ ...prev, [conn.id]: "" }));
        }
      })
      .finally(() => setBusy(false));
  };

  const handleCreateOrchestratorWithModel = async (
    connectionId: string,
    modelKey: string,
  ): Promise<boolean> => {
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "addPlatformOrchestrator",
        connectionId,
      },
    });
    if (res._tag === "Success") {
      const chosen = modelChoices.find((choice) => choice.key === modelKey) ?? null;
      if (chosen && res.value._tag === "orchestratorAdded") {
        await updateBot({
          environmentId,
          input: {
            botId: res.value.botId,
            modelSelection: chosen.selection,
          },
        });
      }
      setBusy(false);
      toastManager.add({ type: "success", title: gt`Orchestrator bot created` });
      return true;
    }
    setBusy(false);
    return false;
  };

  const handleDisconnectAllMessaging = (connections: readonly OpenBotMessagingConnection[]) => {
    if (connections.length === 0) return;
    void Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect all ${{ count: connections.length }} external messaging connections? Active listeners and auto-replies will stop immediately.`,
        { variant: "destructive" },
      ),
    ).then(async (confirmed) => {
      if (!confirmed) return;
      setBusy(true);
      await Promise.all(
        connections.map((conn) =>
          runMessaging({ environmentId, input: { _tag: "disconnect", id: conn.id } }),
        ),
      );
      setBusy(false);
      toastManager.add({ type: "info", title: gt`All messaging connections disconnected` });
    });
  };

  const handleDisconnectMessaging = (conn: OpenBotMessagingConnection) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Disconnect "${{ name: conn.name }}"?`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runMessaging({ environmentId, input: { _tag: "disconnect", id: conn.id } });
    });
  };

  const handlePickFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, 10 - testAttachments.length);
    void Promise.all(list.map(fileToAttachment)).then((encoded) => {
      setTestAttachments((prev) => [...prev, ...encoded].slice(0, 10));
    });
  };

  const handleTestSend = () => {
    if (!testTarget || (!testText.trim() && testAttachments.length === 0)) return;
    const placeId = testPlaceId.trim() || testTarget.defaultChatId || "";
    if (!placeId) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "send",
        connectionId: testTarget.id,
        placeId,
        text: testText.trim(),
        ...(testAttachments.length > 0
          ? { attachments: testAttachments.map((entry) => entry.attachment) }
          : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setTestTarget(null);
          setTestText("");
          setTestAttachments([]);
          toastManager.add({ type: "success", title: gt`Message sent` });
        }
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="space-y-4">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant={tab === "messaging" ? "secondary" : "ghost"}
            onClick={() => setTab("messaging")}
          >
            <MessageCircleIcon className="size-3" aria-hidden />
            <T>External messaging</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "github" ? "secondary" : "ghost"}
            onClick={() => setTab("github")}
          >
            <GitBranchIcon className="size-3" aria-hidden />
            <T>GitHub</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "google-apps" ? "secondary" : "ghost"}
            onClick={() => setTab("google-apps")}
          >
            <GlobeIcon className="size-3" aria-hidden />
            <T>Google Apps</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "outlook" ? "secondary" : "ghost"}
            onClick={() => setTab("outlook")}
          >
            <MailIcon className="size-3" aria-hidden />
            <T>Outlook</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "meet" ? "secondary" : "ghost"}
            onClick={() => setTab("meet")}
          >
            <VideoIcon className="size-3" aria-hidden />
            <T>Google Meet</T>
          </Button>
          <Button
            size="xs"
            variant={tab === "mobile-bridge" ? "secondary" : "ghost"}
            onClick={() => setTab("mobile-bridge")}
          >
            <SmartphoneIcon className="size-3" aria-hidden />
            <T>Mobile Bridge</T>
          </Button>
        </div>
        <div className="flex items-center gap-1.5">
          {!canManageMessaging && !canManageGitHub ? (
            <Badge size="sm" variant="outline">
              <T>Read-only</T>
            </Badge>
          ) : null}
          <Button size="xs" variant="outline" onClick={() => openOpenBotWorkspaceModal("vault")}>
            <KeyRoundIcon className="size-3" aria-hidden />
            <T>Password managers (Vault)</T>
          </Button>
        </div>
      </div>

      {tab === "google-apps" ? (
        <BotGoogleAppsPanel environmentId={environmentId} />
      ) : tab === "mobile-bridge" ? (
        <BotMobileBridgePanel environmentId={environmentId} />
      ) : tab === "outlook" ? (
        <BotOutlookPanel environmentId={environmentId} />
      ) : tab === "meet" ? (
        <BotMeetPanel environmentId={environmentId} />
      ) : tab === "github" ? (
        AsyncResult.isFailure(githubResult) ? (
          <WorkspaceQueryFailure cause={githubResult.cause} />
        ) : !AsyncResult.isSuccess(githubResult) ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading GitHub status…</T>
          </p>
        ) : (
          <div className="space-y-3 rounded-lg border p-3">
            {githubResult.value.state === "expired" ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs"
              >
                <span className="font-medium text-foreground">
                  <T>
                    GitHub authorization has expired. Re-authorize to resume triggers and MCP
                    access.
                  </T>
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManageGitHub || busy}
                  onClick={handleStartGitHubDeviceFlow}
                >
                  <T>Reconnect with GitHub</T>
                </Button>
              </div>
            ) : null}

            {githubResult.value.state === "pending" &&
            (githubResult.value.userCode || githubResult.value.verificationUri) ? (
              <div className="space-y-2 rounded-md border border-info/50 bg-info/8 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    <T>Complete GitHub device authorization</T>
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!canManageGitHub || busy}
                    onClick={handleCancelGitHubDeviceFlow}
                  >
                    <XIcon className="size-3" aria-hidden />
                    <T>Cancel</T>
                  </Button>
                </div>
                {githubResult.value.userCode ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-background px-2.5 py-1 font-mono text-sm font-semibold tracking-wider">
                      {githubResult.value.userCode}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void navigator.clipboard.writeText(githubResult.value.userCode ?? "");
                        toastManager.add({ type: "success", title: gt`Verification code copied` });
                      }}
                    >
                      <CopyIcon className="size-3" aria-hidden />
                      <T>Copy code</T>
                    </Button>
                  </div>
                ) : null}
                {githubResult.value.verificationUri ? (
                  <a
                    href={githubResult.value.verificationUri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <span>{githubResult.value.verificationUri}</span>
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                ) : null}
              </div>
            ) : null}

            {githubResult.value.error ? (
              <p role="alert" className="text-xs text-destructive">
                {githubResult.value.error}
              </p>
            ) : null}

            {githubResult.value.connected ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <span>@{githubResult.value.login}</span>
                      <Badge
                        variant={githubResult.value.state === "expired" ? "warning" : "secondary"}
                      >
                        {githubResult.value.state === "expired" ? <T>Expired</T> : <T>Connected</T>}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <T>
                        <Var>{githubResult.value.repositories.length}</Var> accessible repositories
                      </T>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canManageGitHub || busy}
                      onClick={() => void runGitHub({ environmentId, input: { _tag: "refresh" } })}
                    >
                      <RefreshCwIcon className="size-3" aria-hidden />
                      <T>Refresh all</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canManageGitHub || busy}
                      onClick={() =>
                        handleDisconnectAllGitHub(
                          githubResult.value.accounts?.length ?? 1,
                          githubResult.value.login,
                        )
                      }
                    >
                      <T>Disconnect all</T>
                    </Button>
                  </div>
                </div>

                {(() => {
                  const accounts =
                    githubResult.value.accounts && githubResult.value.accounts.length > 0
                      ? githubResult.value.accounts
                      : githubResult.value.login
                        ? [
                            {
                              login: githubResult.value.login,
                              avatarUrl: githubResult.value.avatarUrl,
                              state:
                                githubResult.value.state === "expired"
                                  ? ("expired" as const)
                                  : ("connected" as const),
                              isDefault: true,
                              repositories: githubResult.value.repositories,
                            },
                          ]
                        : [];
                  const defaultLogin =
                    githubResult.value.defaultLogin ?? githubResult.value.login ?? null;
                  const canAddMore = accounts.length < OPENBOT_MAX_GITHUB_ACCOUNTS;
                  return (
                    <div className="space-y-2.5 border-t border-border/60 pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-medium">
                          <T>
                            Connected GitHub accounts (<Var>{accounts.length}</Var>/
                            <Var>{OPENBOT_MAX_GITHUB_ACCOUNTS}</Var>)
                          </T>
                        </div>
                        {canManageGitHub && canAddMore ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={handleStartGitHubDeviceFlow}
                          >
                            <GitBranchIcon className="size-3" aria-hidden />
                            <T>Add via Device Flow</T>
                          </Button>
                        ) : null}
                      </div>
                      <div className="divide-y rounded-md border">
                        {accounts.map((account) => {
                          const isDefault =
                            account.isDefault ||
                            (defaultLogin !== null && account.login === defaultLogin);
                          const repoCount = account.repositories?.length ?? 0;
                          return (
                            <div
                              key={account.login}
                              className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-foreground">
                                  @{account.login}
                                </span>
                                {isDefault ? (
                                  <Badge size="sm" variant="default">
                                    <StarIcon className="size-3" aria-hidden />
                                    <T>Default</T>
                                  </Badge>
                                ) : null}
                                <Badge
                                  size="sm"
                                  variant={account.state === "expired" ? "warning" : "secondary"}
                                >
                                  {account.state === "expired" ? <T>Expired</T> : <T>Connected</T>}
                                </Badge>
                                {repoCount > 0 ? (
                                  <span className="text-2xs text-muted-foreground">
                                    <T>
                                      <Var>{repoCount}</Var> repos
                                    </T>
                                  </span>
                                ) : null}
                              </div>
                              {canManageGitHub ? (
                                <div className="flex flex-wrap items-center gap-1">
                                  {!isDefault ? (
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={busy}
                                      onClick={() => handleSetDefaultGitHubAccount(account.login)}
                                    >
                                      <T>Set default</T>
                                    </Button>
                                  ) : null}
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() =>
                                      void runGitHub({
                                        environmentId,
                                        input: { _tag: "refresh", login: account.login },
                                      })
                                    }
                                  >
                                    <RefreshCwIcon className="size-3" aria-hidden />
                                    <T>Refresh</T>
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => handleRemoveGitHubAccount(account.login)}
                                  >
                                    <Trash2Icon className="size-3" aria-hidden />
                                    <T>Remove</T>
                                  </Button>
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                      {canManageGitHub && canAddMore ? (
                        <details className="rounded-md border border-border/70 px-3 py-2 text-xs">
                          <summary className="cursor-pointer font-medium text-muted-foreground">
                            <T>Add another GitHub account by token</T>
                          </summary>
                          <div className="mt-2 space-y-2">
                            <Input
                              size="sm"
                              type="password"
                              value={ghAddToken}
                              onChange={(event) => setGhAddToken(event.target.value)}
                              placeholder={gt`GitHub personal access token (ghp_… or github_pat_…)`}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <Switch
                                  checked={ghAddMakeDefault}
                                  onCheckedChange={setGhAddMakeDefault}
                                />
                                <span>
                                  <T>Set as default account</T>
                                </span>
                              </div>
                              <Button
                                size="xs"
                                disabled={busy || !ghAddToken.trim()}
                                onClick={handleAddGitHubAccount}
                              >
                                <PlusIcon className="size-3" aria-hidden />
                                <T>Add account</T>
                              </Button>
                            </div>
                          </div>
                        </details>
                      ) : null}
                    </div>
                  );
                })()}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/50 px-2.5 py-2 text-xs">
                    <span className="font-mono break-all">
                      {resolveWebhookUrl(webhookBaseUrl, githubResult.value.webhookPath)}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => copyPath(githubResult.value.webhookPath)}
                    >
                      <CopyIcon className="size-3" aria-hidden />
                      <T>Copy URL</T>
                    </Button>
                  </div>
                  {getWebhookReachabilityIssue(
                    resolveWebhookUrl(webhookBaseUrl, githubResult.value.webhookPath),
                  ) ? (
                    <p className="flex items-center gap-1 text-xs text-warning-foreground">
                      <AlertTriangleIcon className="size-3 shrink-0" aria-hidden />
                      <T>
                        This URL is not publicly reachable by GitHub. Expose this host via T3
                        Connect or a public HTTPS reverse proxy to receive webhooks.
                      </T>
                    </p>
                  ) : null}
                </div>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={ghWebhookSecret}
                    onChange={(event) => setGhWebhookSecret(event.target.value)}
                    placeholder={
                      githubResult.value.webhookSecretSet
                        ? gt`Update GitHub webhook secret`
                        : gt`Set GitHub webhook secret (X-Hub-Signature-256)`
                    }
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canManageGitHub || busy}
                    onClick={() =>
                      void runGitHub({
                        environmentId,
                        input: { _tag: "setWebhookSecret", secret: ghWebhookSecret },
                      }).then((res) => {
                        if (res._tag === "Success") {
                          setGhWebhookSecret("");
                          toastManager.add({ type: "success", title: gt`Webhook secret updated` });
                        }
                      })
                    }
                  >
                    <T>Save secret</T>
                  </Button>
                </div>

                {githubResult.value.repositories.length > 0 ? (
                  <div className="space-y-2.5 border-t border-border/60 pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-medium">
                          {bots.length > 0 ? (
                            <T>Accessible repositories &amp; per-bot access</T>
                          ) : (
                            <T>
                              Accessible repositories (
                              <Var>{githubResult.value.repositories.length}</Var>)
                            </T>
                          )}
                        </div>
                        <p className="text-2xs text-muted-foreground">
                          {bots.length > 0 ? (
                            <T>
                              Restrict which repositories each bot can access via GitHub MCP and
                              CLI. Empty list means no repository restriction.
                            </T>
                          ) : (
                            <T>Repositories currently available to this GitHub connection.</T>
                          )}
                        </p>
                      </div>
                      <Input
                        size="sm"
                        value={ghRepoFilter}
                        onChange={(event) => setGhRepoFilter(event.target.value)}
                        placeholder={gt`Filter ${{ count: githubResult.value.repositories.length }} repositories…`}
                      />
                    </div>
                    {(() => {
                      const needle = ghRepoFilter.trim().toLowerCase();
                      const filteredRepos = needle
                        ? githubResult.value.repositories.filter((repo) =>
                            repo.fullName.toLowerCase().includes(needle),
                          )
                        : githubResult.value.repositories;
                      if (filteredRepos.length === 0) {
                        return (
                          <p className="text-xs text-muted-foreground">
                            <T>
                              No repositories match &ldquo;<Var>{ghRepoFilter.trim()}</Var>&rdquo;.
                            </T>
                          </p>
                        );
                      }
                      if (bots.length === 0) {
                        return (
                          <ul
                            className="max-h-60 divide-y overflow-y-auto rounded-md border text-xs"
                            aria-label={gt`Accessible repositories`}
                          >
                            {filteredRepos.map((repo) => (
                              <li
                                key={repo.fullName}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                              >
                                <span className="truncate font-mono text-foreground">
                                  {repo.fullName}
                                </span>
                                {repo.private ? (
                                  <Badge size="sm" variant="secondary">
                                    <T>Private</T>
                                  </Badge>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        );
                      }
                      return (
                        <div className="space-y-2">
                          {bots.map((bot) => {
                            const allowed = githubResult.value.botRepos?.[bot.id] ?? [];
                            return (
                              <div
                                key={bot.id}
                                className="space-y-2 rounded-md border border-border/70 p-2.5 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 font-medium">
                                    <BotIcon
                                      className="size-3.5 text-muted-foreground"
                                      aria-hidden
                                    />
                                    <span>{bot.name}</span>
                                    <Badge size="sm" variant="secondary">
                                      {allowed.length === 0 ? (
                                        <T>All repos</T>
                                      ) : (
                                        <T>
                                          <Var>{allowed.length}</Var> selected
                                        </T>
                                      )}
                                    </Badge>
                                  </div>
                                  {allowed.length > 0 ? (
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      disabled={!canManageGitHub || busy}
                                      onClick={() => {
                                        setBusy(true);
                                        void runGitHub({
                                          environmentId,
                                          input: {
                                            _tag: "setAgentRepos",
                                            agentId: bot.id,
                                            repositories: [],
                                          },
                                        }).finally(() => setBusy(false));
                                      }}
                                    >
                                      <T>Clear restrictions</T>
                                    </Button>
                                  ) : null}
                                </div>
                                <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
                                  {filteredRepos.map((repo) => {
                                    const selected = allowed.includes(repo.fullName);
                                    return (
                                      <Button
                                        key={repo.fullName}
                                        size="xs"
                                        variant={selected ? "secondary" : "outline"}
                                        disabled={!canManageGitHub || busy}
                                        onClick={() =>
                                          handleToggleBotGitHubRepo(bot.id, allowed, repo.fullName)
                                        }
                                      >
                                        {selected ? (
                                          <CheckIcon className="size-3" aria-hidden />
                                        ) : null}
                                        <span className="font-mono">{repo.fullName}</span>
                                      </Button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="space-y-3">
                <div className="space-y-2">
                  <p className="text-sm font-medium">
                    <T>Connect GitHub</T>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Sign in with GitHub Device Flow or provide a personal access token to power
                      GitHub workflow triggers, MCP tools, and CLI credentials.
                    </T>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      disabled={!canManageGitHub || busy}
                      onClick={handleStartGitHubDeviceFlow}
                    >
                      <GitBranchIcon className="size-3.5" aria-hidden />
                      <T>Sign in with GitHub</T>
                    </Button>
                    <Input
                      size="sm"
                      value={ghClientId}
                      disabled={!canManageGitHub || busy}
                      onChange={(event) => setGhClientId(event.target.value)}
                      placeholder={gt`OAuth App Client ID (optional)`}
                    />
                  </div>
                </div>

                <details className="rounded-md border border-border/70 px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                    <T>Or connect with a personal access token</T>
                  </summary>
                  <div className="mt-2.5 space-y-2">
                    <Input
                      type="password"
                      value={ghToken}
                      onChange={(event) => setGhToken(event.target.value)}
                      placeholder={gt`GitHub token (ghp_… or github_pat_…)`}
                    />
                    <Input
                      type="password"
                      value={ghWebhookSecret}
                      onChange={(event) => setGhWebhookSecret(event.target.value)}
                      placeholder={gt`Webhook signing secret (optional)`}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!canManageGitHub || busy || !ghToken.trim()}
                      onClick={handleConnectGitHub}
                    >
                      <T>Connect with token</T>
                    </Button>
                  </div>
                </details>
              </div>
            )}
          </div>
        )
      ) : null}

      {tab === "messaging" ? (
        AsyncResult.isFailure(messagingResult) ? (
          <WorkspaceQueryFailure cause={messagingResult.cause} />
        ) : !AsyncResult.isSuccess(messagingResult) ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading messaging connections…</T>
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                <T>
                  Bridge Slack, Discord, Telegram, and WhatsApp chats to your OpenBot channels and
                  orchestrator bots.
                </T>
              </p>
              <div className="flex items-center gap-1.5">
                {messagingResult.value.connections.length > 1 && canManageMessaging ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => handleDisconnectAllMessaging(messagingResult.value.connections)}
                  >
                    <Trash2Icon className="size-3" aria-hidden />
                    <T>Disconnect all</T>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  disabled={!canManageMessaging}
                  onClick={() => {
                    setWizardStep(1);
                    setAdding(true);
                  }}
                >
                  <PlusIcon className="size-3" aria-hidden />
                  <T>Connect channel</T>
                </Button>
              </div>
            </div>
            {messagingResult.value.connections.length === 0 ? (
              <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                <T>No external messaging bots connected yet.</T>
              </div>
            ) : (
              <div className="divide-y rounded-lg border">
                {messagingResult.value.connections.map((conn) => {
                  const diagnostic = diagnoseMessagingConnection(conn);
                  const webhookUrl = conn.webhookPath
                    ? resolveWebhookUrl(webhookBaseUrl, conn.webhookPath)
                    : null;
                  const webhookIssue = webhookUrl ? getWebhookReachabilityIssue(webhookUrl) : null;
                  const isReconnecting = reconnectingId === conn.id;
                  return (
                    <div key={conn.id} className="space-y-2 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                            <span>{conn.name}</span>
                            <Badge variant="outline">
                              {messages(PLATFORM_LABELS[conn.platform])}
                            </Badge>
                            <Badge
                              variant={
                                conn.state === "error"
                                  ? "error"
                                  : conn.state === "connected" && conn.enabled
                                    ? "success"
                                    : "outline"
                              }
                            >
                              {messages(CONNECTION_STATE_LABELS[conn.state])}
                            </Badge>
                            {conn.platform === "discord" && conn.gatewayStatus ? (
                              <Badge
                                variant={
                                  conn.gatewayStatus === "connected" ? "secondary" : "outline"
                                }
                              >
                                <T>
                                  Gateway:{" "}
                                  <Var>{messages(LIVE_STATUS_LABELS[conn.gatewayStatus])}</Var>
                                </T>
                              </Badge>
                            ) : null}
                            {conn.platform === "slack" &&
                            conn.socketModeEnabled &&
                            conn.socketModeStatus ? (
                              <Badge
                                variant={
                                  conn.socketModeStatus === "connected" ? "secondary" : "outline"
                                }
                              >
                                <T>
                                  Socket Mode:{" "}
                                  <Var>{messages(LIVE_STATUS_LABELS[conn.socketModeStatus])}</Var>
                                </T>
                              </Badge>
                            ) : null}
                            {conn.platform === "whatsapp" ? (
                              <Badge variant="outline">
                                {conn.whatsappMode === "personal" ? (
                                  <T>Personal</T>
                                ) : (
                                  <T>Cloud API</T>
                                )}
                              </Badge>
                            ) : null}
                            {conn.platform === "whatsapp" &&
                            conn.whatsappMode === "personal" &&
                            conn.whatsappStatus ? (
                              <Badge
                                variant={
                                  conn.whatsappStatus === "connected" ? "secondary" : "outline"
                                }
                              >
                                <T>
                                  WhatsApp:{" "}
                                  <Var>{messages(LIVE_STATUS_LABELS[conn.whatsappStatus])}</Var>
                                </T>
                              </Badge>
                            ) : null}
                            {conn.platform === "whatsapp" && conn.everyMessage ? (
                              <Badge variant="outline">
                                <T>Every message</T>
                              </Badge>
                            ) : null}
                            {conn.platform === "whatsapp" && conn.readOnly ? (
                              <Badge variant="outline">
                                <T>Read-only</T>
                              </Badge>
                            ) : null}
                            {conn.platform === "whatsapp-agent" && conn.whatsappAgentStatus ? (
                              <Badge
                                variant={
                                  conn.whatsappAgentStatus === "connected" ? "secondary" : "outline"
                                }
                              >
                                <T>
                                  Agent:{" "}
                                  <Var>
                                    {messages(LIVE_STATUS_LABELS[conn.whatsappAgentStatus])}
                                  </Var>
                                </T>
                              </Badge>
                            ) : null}
                            {conn.twoWayAutoReply ? (
                              <Badge variant="secondary">
                                <T>Two-way auto-reply</T>
                              </Badge>
                            ) : null}
                            {conn.locale ? (
                              <Badge variant="outline">
                                <T>
                                  Locale: <Var>{conn.locale}</Var>
                                </T>
                              </Badge>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {[
                              conn.accountLabel ??
                                conn.whatsappPhoneNumber ??
                                conn.whatsappAgentOwnerId,
                              conn.defaultChatId,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                          {diagnostic ? (
                            <div
                              role="alert"
                              className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <p className="font-medium text-foreground">
                                  {diagnostic.kind === "invalid_token" ? (
                                    <T>
                                      Token or key is no longer valid. Update credentials to resume
                                      this connection.
                                    </T>
                                  ) : diagnostic.kind === "missing_scopes" ? (
                                    <T>
                                      Missing required platform scopes. Re-authorize or update app
                                      permissions and reconnect.
                                    </T>
                                  ) : diagnostic.kind === "rate_limited" ? (
                                    <T>
                                      Rate limited by platform. Automatic backoff is active; retry
                                      shortly.
                                    </T>
                                  ) : diagnostic.kind === "relay_unavailable" ? (
                                    <T>
                                      Host relay or network transport is unreachable. Check your
                                      connection and reconnect.
                                    </T>
                                  ) : diagnostic.kind === "secret_storage" ? (
                                    <T>
                                      Saved credentials could not be decrypted. Re-enter the token
                                      to re-encrypt it.
                                    </T>
                                  ) : diagnostic.kind === "not_linked" ? (
                                    <T>
                                      This workspace or chat is no longer linked. Pair or reconnect
                                      to restore messaging.
                                    </T>
                                  ) : diagnostic.kind === "removed" ? (
                                    <T>
                                      The bot was removed from this workspace or group. Re-invite
                                      the bot to resume.
                                    </T>
                                  ) : (
                                    <T>Connection needs attention.</T>
                                  )}
                                </p>
                                {diagnostic.detail ? (
                                  <p className="truncate font-mono text-destructive">
                                    {diagnostic.detail}
                                  </p>
                                ) : null}
                              </div>
                              {canManageMessaging &&
                              (diagnostic.kind === "invalid_token" ||
                                diagnostic.kind === "secret_storage") ? (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => openEditDialog(conn)}
                                >
                                  {conn.platform === "whatsapp-agent" ? (
                                    <T>New key</T>
                                  ) : (
                                    <T>Update token</T>
                                  )}
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {needsConnectionReconnect(conn) ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManageMessaging || busy || isReconnecting}
                              onClick={() => void handleReconnect(conn)}
                            >
                              <RefreshCwIcon className="size-3" aria-hidden />
                              {isReconnecting ? <T>Reconnecting…</T> : <T>Reconnect</T>}
                            </Button>
                          ) : null}
                          {conn.platform === "whatsapp" || conn.platform === "whatsapp-agent" ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManageMessaging || busy}
                              onClick={() => openWhatsAppHistory(conn)}
                            >
                              <HistoryIcon className="size-3" aria-hidden />
                              <T>View history</T>
                            </Button>
                          ) : null}
                          {!conn.botId ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManageMessaging || busy}
                              onClick={() => {
                                setSelectedOrchestratorModelKey(AUTO_MODEL_SELECT_VALUE);
                                setOrchestratorTarget(conn);
                              }}
                            >
                              <BotIcon className="size-3" aria-hidden />
                              <T>Create orchestrator bot</T>
                            </Button>
                          ) : null}
                          {conn.platform === "discord" ? (
                            <div className="flex items-center gap-1.5 pr-1 text-xs text-muted-foreground">
                              <span>
                                <T>Gateway</T>
                              </span>
                              <Switch
                                checked={conn.gatewayEnabled !== false}
                                disabled={!canManageMessaging}
                                onCheckedChange={(gatewayEnabled) =>
                                  void runMessaging({
                                    environmentId,
                                    input: { _tag: "update", id: conn.id, gatewayEnabled },
                                  })
                                }
                              />
                            </div>
                          ) : null}
                          <Switch
                            checked={conn.enabled}
                            disabled={!canManageMessaging}
                            onCheckedChange={(enabled) =>
                              void runMessaging({
                                environmentId,
                                input: { _tag: "update", id: conn.id, enabled },
                              })
                            }
                          />
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canManageMessaging || busy}
                            onClick={() => void openStatusTextsDialog(conn)}
                          >
                            <MessageSquareTextIcon className="size-3" aria-hidden />
                            <T>Status texts</T>
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={!canManageMessaging}
                            aria-label={gt`Edit channel`}
                            onClick={() => openEditDialog(conn)}
                          >
                            <PencilIcon className="size-3.5" aria-hidden />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={!canManageMessaging}
                            aria-label={gt`Send test message`}
                            onClick={() => {
                              setTestTarget(conn);
                              setTestPlaceId(conn.defaultChatId ?? conn.whatsappAgentOwnerId ?? "");
                              setTestAttachments([]);
                            }}
                          >
                            <SendIcon className="size-3.5" aria-hidden />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={!canManageMessaging}
                            aria-label={gt`Disconnect channel`}
                            onClick={() => handleDisconnectMessaging(conn)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden />
                          </Button>
                        </div>
                      </div>
                      {conn.platform === "whatsapp" && conn.whatsappMode === "personal" ? (
                        <div className="space-y-3 rounded-md border bg-muted/30 p-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {conn.whatsappStatus === "connected" ||
                            conn.whatsappStatus === "connecting" ||
                            conn.whatsappStatus === "reconnecting" ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={!canManageMessaging || busy}
                                onClick={() => handleStopWhatsAppPairing(conn)}
                              >
                                <T>Disconnect session</T>
                              </Button>
                            ) : (
                              <>
                                <Input
                                  value={pairingPhones[conn.id] ?? ""}
                                  onChange={(event) =>
                                    setPairingPhones((prev) => ({
                                      ...prev,
                                      [conn.id]: event.target.value,
                                    }))
                                  }
                                  placeholder={gt`Phone number for pairing code (optional, leave blank for QR)`}
                                />
                                <Button
                                  size="xs"
                                  disabled={!canManageMessaging || busy}
                                  onClick={() => handleStartWhatsAppPairing(conn)}
                                >
                                  <QrCodeIcon className="size-3" aria-hidden />
                                  <T>Start Pairing</T>
                                </Button>
                              </>
                            )}
                          </div>
                          {conn.whatsappPairingCode ? (
                            <div className="flex items-center justify-between gap-2 rounded bg-background px-2.5 py-2">
                              <div>
                                <p className="text-xs text-muted-foreground">
                                  <T>Enter this code in WhatsApp → Linked Devices</T>
                                </p>
                                <p className="font-mono text-base font-semibold tracking-widest">
                                  {conn.whatsappPairingCode}
                                </p>
                              </div>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => {
                                  void navigator.clipboard.writeText(
                                    conn.whatsappPairingCode ?? "",
                                  );
                                  toastManager.add({
                                    type: "success",
                                    title: gt`Pairing code copied`,
                                  });
                                }}
                              >
                                <CopyIcon className="size-3" aria-hidden />
                                <T>Copy</T>
                              </Button>
                            </div>
                          ) : null}
                          {conn.whatsappQr ? (
                            <div className="flex flex-wrap items-center gap-3">
                              <div className="inline-flex rounded-md bg-white p-2">
                                <QRCodeSvg
                                  value={conn.whatsappQr}
                                  size={168}
                                  marginSize={2}
                                  title={gt`WhatsApp pairing QR code`}
                                />
                              </div>
                              <p className="max-w-xs text-xs text-muted-foreground">
                                <T>
                                  Open WhatsApp on your phone → Linked Devices → Link a Device, then
                                  scan this QR code.
                                </T>
                              </p>
                            </div>
                          ) : null}

                          <div className="flex items-center justify-between gap-2 border-t pt-2">
                            <div>
                              <p className="text-xs font-medium">
                                <T>Own personal number</T>
                              </p>
                              <p className="text-xs text-muted-foreground">
                                <T>
                                  When disabled, unknown direct messages request a 6-character
                                  pairing code for approval.
                                </T>
                              </p>
                            </div>
                            <Switch
                              checked={conn.whatsappOwnNumber !== false}
                              disabled={!canManageMessaging || busy}
                              onCheckedChange={(ownNumber) =>
                                void runMessaging({
                                  environmentId,
                                  input: {
                                    _tag: "whatsappSetOwnNumber",
                                    connectionId: conn.id,
                                    ownNumber,
                                  },
                                })
                              }
                            />
                          </div>

                          {(conn.whatsappPendingRequests?.length ?? 0) > 0 ? (
                            <div className="space-y-1.5 border-t pt-2">
                              <p className="text-xs font-medium">
                                <T>Pending pairing requests</T>
                              </p>
                              <div className="space-y-1.5">
                                {conn.whatsappPendingRequests!.map((req) => (
                                  <div
                                    key={req.code}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-medium">{req.name}</span>
                                      <span className="text-muted-foreground">{req.senderId}</span>
                                      <Badge variant="outline">{req.code}</Badge>
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <Button
                                        size="xs"
                                        variant="secondary"
                                        disabled={!canManageMessaging || busy}
                                        onClick={() =>
                                          handleAnswerWhatsAppRequest(conn, req.code, true)
                                        }
                                      >
                                        <CheckIcon className="size-3" aria-hidden />
                                        <T>Approve</T>
                                      </Button>
                                      <Button
                                        size="xs"
                                        variant="ghost"
                                        disabled={!canManageMessaging || busy}
                                        onClick={() =>
                                          handleAnswerWhatsAppRequest(conn, req.code, false)
                                        }
                                      >
                                        <XIcon className="size-3" aria-hidden />
                                        <T>Deny</T>
                                      </Button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}

                          <div className="space-y-2 border-t pt-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-medium">
                                <T>Allowed senders & groups</T>
                              </p>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={!canManageMessaging || busy}
                                onClick={() => handleLoadWhatsAppGroups(conn)}
                              >
                                <UsersIcon className="size-3" aria-hidden />
                                <T>Load groups</T>
                              </Button>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <div className="w-28 shrink-0">
                                <Select
                                  value={newSenderKind[conn.id] ?? "contact"}
                                  onValueChange={(value) => {
                                    if (value !== "contact" && value !== "group") return;
                                    setNewSenderKind((prev) => ({
                                      ...prev,
                                      [conn.id]: value,
                                    }));
                                  }}
                                >
                                  <SelectTrigger size="xs" aria-label={gt`Allowed sender type`}>
                                    <SelectValue>
                                      {(value: string) =>
                                        value === "group" ? gt`Group` : gt`Contact`
                                      }
                                    </SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup>
                                    <SelectItem value="contact">
                                      <T>Contact</T>
                                    </SelectItem>
                                    <SelectItem value="group">
                                      <T>Group</T>
                                    </SelectItem>
                                  </SelectPopup>
                                </Select>
                              </div>
                              <Input
                                value={newSenderId[conn.id] ?? ""}
                                onChange={(event) =>
                                  setNewSenderId((prev) => ({
                                    ...prev,
                                    [conn.id]: event.target.value,
                                  }))
                                }
                                placeholder={
                                  (newSenderKind[conn.id] ?? "contact") === "group"
                                    ? gt`Group JID (…@g.us)`
                                    : gt`Phone number (with country code)`
                                }
                              />
                              <Input
                                value={newSenderName[conn.id] ?? ""}
                                onChange={(event) =>
                                  setNewSenderName((prev) => ({
                                    ...prev,
                                    [conn.id]: event.target.value,
                                  }))
                                }
                                placeholder={gt`Label (optional)`}
                              />
                              <Button
                                size="xs"
                                disabled={
                                  !canManageMessaging ||
                                  busy ||
                                  !(newSenderId[conn.id]?.trim() ?? "")
                                }
                                onClick={() => handleAddWhatsAppSender(conn)}
                              >
                                <PlusIcon className="size-3" aria-hidden />
                                <T>Add</T>
                              </Button>
                            </div>

                            {(conn.whatsappAllowedSenders?.length ?? 0) > 0 ? (
                              <div className="space-y-1">
                                {conn.whatsappAllowedSenders!.map((sender) => (
                                  <div
                                    key={sender.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-medium">{sender.name}</span>
                                      <span className="font-mono text-muted-foreground">
                                        {sender.id}
                                      </span>
                                      <Badge variant="outline">
                                        {sender.kind === "group" ? <T>Group</T> : <T>Contact</T>}
                                      </Badge>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      {sender.kind === "group" ? (
                                        <div className="flex items-center gap-1 text-muted-foreground">
                                          <span>
                                            <T>Every message</T>
                                          </span>
                                          <Switch
                                            checked={Boolean(sender.everyMessage)}
                                            disabled={!canManageMessaging || busy}
                                            onCheckedChange={(everyMessage) =>
                                              void runMessaging({
                                                environmentId,
                                                input: {
                                                  _tag: "whatsappSetGroupEveryMessage",
                                                  connectionId: conn.id,
                                                  groupId: sender.id,
                                                  everyMessage,
                                                },
                                              })
                                            }
                                          />
                                        </div>
                                      ) : null}
                                      <div className="flex items-center gap-1 text-muted-foreground">
                                        <span>
                                          <T>Read-only</T>
                                        </span>
                                        <Switch
                                          checked={Boolean(sender.readOnly)}
                                          disabled={!canManageMessaging || busy}
                                          onCheckedChange={(readOnly) =>
                                            void runMessaging({
                                              environmentId,
                                              input: {
                                                _tag: "whatsappSetSenderReadOnly",
                                                connectionId: conn.id,
                                                senderId: sender.id,
                                                readOnly,
                                              },
                                            })
                                          }
                                        />
                                      </div>
                                      <Button
                                        size="icon-xs"
                                        variant="ghost"
                                        disabled={!canManageMessaging || busy}
                                        aria-label={gt`Remove sender`}
                                        onClick={() =>
                                          void runMessaging({
                                            environmentId,
                                            input: {
                                              _tag: "whatsappRemoveSender",
                                              connectionId: conn.id,
                                              senderId: sender.id,
                                            },
                                          })
                                        }
                                      >
                                        <Trash2Icon className="size-3" aria-hidden />
                                      </Button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : null}

                            {(loadedGroups[conn.id]?.length ?? 0) > 0 ? (
                              <div className="space-y-1 pt-1">
                                <p className="text-xs text-muted-foreground">
                                  <T>Discovered WhatsApp groups</T>
                                </p>
                                {loadedGroups[conn.id]!.map((group) => {
                                  const allowed = conn.whatsappAllowedSenders?.find(
                                    (s) => s.kind === "group" && s.id === group.id,
                                  );
                                  return (
                                    <div
                                      key={group.id}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                                    >
                                      <div>
                                        <span className="font-medium">{group.name}</span>{" "}
                                        <span className="font-mono text-muted-foreground">
                                          {group.id}
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-2">
                                        {allowed ? (
                                          <>
                                            <Badge size="sm" variant="secondary">
                                              <T>Added</T>
                                            </Badge>
                                            <span className="text-muted-foreground">
                                              <T>Every message</T>
                                            </span>
                                            <Switch
                                              checked={Boolean(allowed.everyMessage)}
                                              disabled={!canManageMessaging || busy}
                                              onCheckedChange={(everyMessage) =>
                                                void runMessaging({
                                                  environmentId,
                                                  input: {
                                                    _tag: "whatsappSetGroupEveryMessage",
                                                    connectionId: conn.id,
                                                    groupId: group.id,
                                                    everyMessage,
                                                  },
                                                })
                                              }
                                            />
                                          </>
                                        ) : (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            disabled={!canManageMessaging || busy}
                                            onClick={() => {
                                              setBusy(true);
                                              void runMessaging({
                                                environmentId,
                                                input: {
                                                  _tag: "whatsappAddSender",
                                                  connectionId: conn.id,
                                                  sender: {
                                                    kind: "group",
                                                    id: group.id,
                                                    name: group.name,
                                                  },
                                                },
                                              })
                                                .then((res) => {
                                                  if (res._tag === "Success") {
                                                    toastManager.add({
                                                      type: "success",
                                                      title: gt`WhatsApp group added`,
                                                    });
                                                  }
                                                })
                                                .finally(() => setBusy(false));
                                            }}
                                          >
                                            <PlusIcon className="size-3" aria-hidden />
                                            <T>Add group</T>
                                          </Button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      ) : null}

                      {conn.platform === "discord" ? (
                        <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-medium">
                              <ShieldIcon className="size-3.5" aria-hidden />
                              <T>Discord role allowlist</T>
                            </div>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManageMessaging || busy}
                              onClick={() => handleLoadDiscordRoles(conn)}
                            >
                              <RefreshCwIcon className="size-3" aria-hidden />
                              <T>Load server roles</T>
                            </Button>
                          </div>
                          {(conn.discordAllowedRoles?.length ?? 0) > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {conn.discordAllowedRoles!.map((role) => (
                                <Badge key={role.id} variant="secondary">
                                  <span>{role.name}</span>
                                  <button
                                    type="button"
                                    aria-label={gt`Remove allowed role`}
                                    className="ml-1 inline-flex items-center"
                                    disabled={!canManageMessaging || busy}
                                    onClick={() => handleToggleDiscordRole(conn, role)}
                                  >
                                    <XIcon className="size-3" aria-hidden />
                                  </button>
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              <T>All server members can trigger this bot (no role restrictions).</T>
                            </p>
                          )}
                          {(loadedDiscordRoles[conn.id]?.length ?? 0) > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {loadedDiscordRoles[conn.id]!.map((role) => {
                                const selected = (conn.discordAllowedRoles ?? []).some(
                                  (r) => r.id === role.id,
                                );
                                return (
                                  <Button
                                    key={role.id}
                                    size="xs"
                                    variant={selected ? "secondary" : "outline"}
                                    disabled={!canManageMessaging || busy}
                                    onClick={() => handleToggleDiscordRole(conn, role)}
                                  >
                                    {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                                    {role.name}
                                  </Button>
                                );
                              })}
                            </div>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Input
                              value={manualRoleId[conn.id] ?? ""}
                              onChange={(event) =>
                                setManualRoleId((prev) => ({
                                  ...prev,
                                  [conn.id]: event.target.value,
                                }))
                              }
                              placeholder={gt`Role ID`}
                            />
                            <Input
                              value={manualRoleName[conn.id] ?? ""}
                              onChange={(event) =>
                                setManualRoleName((prev) => ({
                                  ...prev,
                                  [conn.id]: event.target.value,
                                }))
                              }
                              placeholder={gt`Role name (optional)`}
                            />
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={
                                !canManageMessaging ||
                                busy ||
                                !(manualRoleId[conn.id]?.trim() ?? "")
                              }
                              onClick={() => handleAddManualDiscordRole(conn)}
                            >
                              <PlusIcon className="size-3" aria-hidden />
                              <T>Add role</T>
                            </Button>
                          </div>
                        </div>
                      ) : null}
                      {webhookUrl ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 rounded bg-muted/50 px-2 py-1 text-xs">
                            <span className="font-mono break-all">{webhookUrl}</span>
                            <Button
                              size="xs"
                              variant="ghost"
                              aria-label={gt`Copy webhook URL`}
                              onClick={() => copyPath(conn.webhookPath!)}
                            >
                              <CopyIcon className="size-3" aria-hidden />
                            </Button>
                          </div>
                          {webhookIssue ? (
                            <p className="flex items-center gap-1 text-xs text-warning-foreground">
                              <AlertTriangleIcon className="size-3 shrink-0" aria-hidden />
                              {webhookIssue === "localhost" ? (
                                <T>
                                  Localhost URLs cannot receive external webhooks. Use a public
                                  tunnel or T3 Connect origin.
                                </T>
                              ) : (
                                <T>
                                  app.t3.codes does not proxy inbound webhooks. Use your host
                                  server's public HTTPS origin.
                                </T>
                              )}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )
      ) : null}

      {adding ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) resetAddWizard();
          }}
        >
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {wizardStep === 1 ? (
                  <T>Connect external messaging</T>
                ) : (
                  <T>Set up orchestrator bot</T>
                )}
              </DialogTitle>
              <DialogDescription>
                <span className="inline-flex items-center gap-2 text-xs">
                  <Badge size="sm" variant={wizardStep === 1 ? "secondary" : "outline"}>
                    <T>1. Connect channel</T>
                  </Badge>
                  <Badge size="sm" variant={wizardStep === 2 ? "secondary" : "outline"}>
                    <T>2. Orchestrator bot</T>
                  </Badge>
                </span>
              </DialogDescription>
            </DialogHeader>
            {wizardStep === 2 && wizardCreatedConnectionId ? (
              <>
                <DialogPanel>
                  <div className="space-y-3">
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Create a dedicated orchestrator bot for this channel to receive external
                        messages, delegate tasks to teammates, and reply automatically.
                      </T>
                    </p>
                    <div className="space-y-1">
                      <div className="text-xs font-medium text-foreground">
                        <T>Orchestrator model</T>
                      </div>
                      <Select
                        value={selectedOrchestratorModelKey}
                        onValueChange={(value) => {
                          if (typeof value === "string") setSelectedOrchestratorModelKey(value);
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt`Orchestrator model`}>
                          <SelectValue>
                            {(value: string) =>
                              value === AUTO_MODEL_SELECT_VALUE
                                ? gt`Default server model`
                                : (modelChoices.find((choice) => choice.key === value)?.label ??
                                  value)
                            }
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value={AUTO_MODEL_SELECT_VALUE}>
                            <T>Default server model</T>
                          </SelectItem>
                          {modelChoices.map((choice) => (
                            <SelectItem key={choice.key} value={choice.key}>
                              {choice.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>
                </DialogPanel>
                <DialogFooter>
                  <Button variant="ghost" onClick={resetAddWizard}>
                    <T>Skip for now</T>
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => {
                      void handleCreateOrchestratorWithModel(
                        wizardCreatedConnectionId,
                        selectedOrchestratorModelKey,
                      ).then((ok) => {
                        if (ok) resetAddWizard();
                      });
                    }}
                  >
                    <BotIcon className="size-3.5" aria-hidden />
                    <T>Create orchestrator bot</T>
                  </Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogPanel>
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-1">
                      {PLATFORMS.map((entry) => (
                        <Button
                          key={entry.value}
                          size="xs"
                          variant={platform === entry.value ? "secondary" : "outline"}
                          onClick={() => {
                            setPlatform(entry.value);
                            setOauthWaiting(false);
                          }}
                        >
                          {messages(entry.label)}
                        </Button>
                      ))}
                    </div>
                    {platform === "slack" || platform === "discord" ? (
                      <div className="space-y-2 rounded-md border bg-muted/25 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium text-foreground">
                            <T>Setup mode</T>
                          </span>
                          <div className="flex gap-1">
                            <Button
                              size="xs"
                              variant={setupMode === "oauth" ? "secondary" : "outline"}
                              onClick={() => setSetupMode("oauth")}
                            >
                              <T>OAuth / 1-Click</T>
                            </Button>
                            <Button
                              size="xs"
                              variant={setupMode === "token" ? "secondary" : "outline"}
                              onClick={() => setSetupMode("token")}
                            >
                              <T>Self-hosted token</T>
                            </Button>
                          </div>
                        </div>
                        {setupMode === "oauth" ? (
                          <div className="space-y-2 text-xs text-muted-foreground">
                            <ol className="list-decimal space-y-0.5 pl-4">
                              <li>
                                {platform === "slack" ? (
                                  <T>Open Slack in your browser to authorize the OpenBot app.</T>
                                ) : (
                                  <T>Open Discord in your browser and choose your server.</T>
                                )}
                              </li>
                              <li>
                                <T>Approve the requested messaging permissions.</T>
                              </li>
                              <li>
                                <T>Return automatically via the openbot:// link to finish setup.</T>
                              </li>
                            </ol>
                            {oauthCallback && oauthCallback.platform === platform ? (
                              <p className="rounded bg-success/15 px-2 py-1 font-medium text-foreground">
                                <T>
                                  Authorization grant received. Confirm the name below and click
                                  Connect.
                                </T>
                              </p>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => {
                                    setOauthWaiting(true);
                                    handleOpenExternalUrl(
                                      platform === "slack"
                                        ? SLACK_OAUTH_START_URL
                                        : DISCORD_OAUTH_START_URL,
                                    );
                                  }}
                                >
                                  <ExternalLinkIcon className="size-3" aria-hidden />
                                  {platform === "slack" ? (
                                    <T>Connect in Slack</T>
                                  ) : (
                                    <T>Connect in Discord</T>
                                  )}
                                </Button>
                                {oauthWaiting ? (
                                  <span>
                                    <T>Waiting for browser authorization…</T>
                                  </span>
                                ) : null}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {platform === "telegram" ? (
                      <div className="space-y-2 rounded-md border bg-muted/25 p-2.5 text-xs">
                        <p className="text-muted-foreground">
                          <T>
                            Create a bot with @BotFather, paste its token below, or open a 1-click
                            chat / group link once your bot handle is set.
                          </T>
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <div className="min-w-0 flex-1">
                            <Input
                              size="sm"
                              value={telegramBotHandle}
                              onChange={(event) => setTelegramBotHandle(event.target.value)}
                              placeholder={gt`Bot username (optional, e.g. my_openbot)`}
                            />
                          </div>
                          {telegramBotHandle.trim() ? (
                            <>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  handleOpenExternalUrl(
                                    `https://t.me/${encodeURIComponent(telegramBotHandle.trim().replace(/^@+/u, ""))}`,
                                  )
                                }
                              >
                                <ExternalLinkIcon className="size-3" aria-hidden />
                                <T>Open direct chat</T>
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() =>
                                  handleOpenExternalUrl(
                                    `https://t.me/${encodeURIComponent(telegramBotHandle.trim().replace(/^@+/u, ""))}?startgroup=true`,
                                  )
                                }
                              >
                                <UsersIcon className="size-3" aria-hidden />
                                <T>Add to group</T>
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                    <Input
                      value={connName}
                      onChange={(event) => setConnName(event.target.value)}
                      placeholder={gt`Connection name`}
                    />
                    {platform === "whatsapp" ? (
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="xs"
                          variant={connWhatsAppMode === "personal" ? "secondary" : "outline"}
                          onClick={() => setConnWhatsAppMode("personal")}
                        >
                          <QrCodeIcon className="size-3" aria-hidden />
                          <T>Personal (QR Pairing)</T>
                        </Button>
                        <Button
                          size="xs"
                          variant={connWhatsAppMode === "cloud" ? "secondary" : "outline"}
                          onClick={() => setConnWhatsAppMode("cloud")}
                        >
                          <T>Cloud API</T>
                        </Button>
                      </div>
                    ) : null}
                    {!isAddingPersonalWhatsApp ? (
                      <Input
                        type="password"
                        value={connToken}
                        onChange={(event) => setConnToken(event.target.value)}
                        placeholder={
                          platform === "whatsapp"
                            ? gt`WhatsApp Cloud API access token`
                            : platform === "whatsapp-agent"
                              ? gt`WhatsApp Agent API key`
                              : gt`Bot token or authorization grant`
                        }
                      />
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        <T>
                          No API token required. After connecting, start pairing to scan a QR code
                          or enter a pairing code from WhatsApp.
                        </T>
                      </p>
                    )}
                    {platform === "whatsapp-agent" ? (
                      <ol className="list-decimal space-y-0.5 rounded-md border bg-muted/25 py-2 pr-3 pl-6 text-xs text-muted-foreground">
                        <li>
                          <T>Open WhatsApp Agent settings and create a new bot key.</T>
                        </li>
                        <li>
                          <T>Copy the generated API key and paste it above.</T>
                        </li>
                        <li>
                          <T>
                            Send a first message to the agent in WhatsApp to link your owner chat.
                          </T>
                        </li>
                      </ol>
                    ) : null}
                    {platform === "discord" ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                          <div>
                            <p className="text-sm font-medium">
                              <T>Discord Gateway (WebSocket)</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>Listen for inbound messages and mentions in real time.</T>
                            </p>
                          </div>
                          <Switch
                            checked={connGatewayEnabled}
                            onCheckedChange={setConnGatewayEnabled}
                          />
                        </div>
                        <Input
                          value={connDiscordGuildId}
                          onChange={(event) => setConnDiscordGuildId(event.target.value)}
                          placeholder={gt`Discord server (guild) ID (optional)`}
                        />
                      </div>
                    ) : null}
                    {platform === "slack" ? (
                      <Input
                        type="password"
                        value={connAppToken}
                        onChange={(event) => setConnAppToken(event.target.value)}
                        placeholder={gt`Socket Mode App-Level Token (xapp-…, optional)`}
                      />
                    ) : null}
                    {platform === "whatsapp" && connWhatsAppMode === "cloud" ? (
                      <>
                        <Input
                          value={connPhoneId}
                          onChange={(event) => setConnPhoneId(event.target.value)}
                          placeholder={gt`WhatsApp Phone Number ID`}
                        />
                        <Input
                          value={connVerifyToken}
                          onChange={(event) => setConnVerifyToken(event.target.value)}
                          placeholder={gt`Webhook verify token`}
                        />
                      </>
                    ) : null}
                    {platform === "whatsapp" ? (
                      <div className="space-y-2 rounded-md border p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium">
                              <T>Every Message</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>
                                Respond to every message in bound group chats, not just mentions.
                              </T>
                            </p>
                          </div>
                          <Switch
                            checked={connEveryMessage}
                            onCheckedChange={setConnEveryMessage}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium">
                              <T>Read-Only</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>Archive and ingest messages without sending outbound replies.</T>
                            </p>
                          </div>
                          <Switch checked={connReadOnly} onCheckedChange={setConnReadOnly} />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium">
                              <T>Status Reactions</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>React with 👀 and ✅ on incoming messages while processing.</T>
                            </p>
                          </div>
                          <Switch
                            checked={connStatusReactions}
                            onCheckedChange={setConnStatusReactions}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium">
                              <T>Working Message</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>Send a temporary “Working on it…” reply while the bot runs.</T>
                            </p>
                          </div>
                          <Switch
                            checked={connWorkingMessage}
                            onCheckedChange={setConnWorkingMessage}
                          />
                        </div>
                      </div>
                    ) : null}
                    {platform !== "discord" &&
                    platform !== "whatsapp-agent" &&
                    !isAddingPersonalWhatsApp ? (
                      <Input
                        type="password"
                        value={connSecret}
                        onChange={(event) => setConnSecret(event.target.value)}
                        placeholder={gt`Webhook signing secret (optional)`}
                      />
                    ) : null}
                    <Input
                      value={connDefaultChat}
                      onChange={(event) => setConnDefaultChat(event.target.value)}
                      placeholder={gt`Default chat / channel ID (optional)`}
                    />
                    <Input
                      value={connLocale}
                      maxLength={32}
                      onChange={(event) => setConnLocale(event.target.value)}
                      placeholder={gt`Connection locale override (e.g. en, es, fr, ja, optional)`}
                    />
                    {channels.length > 0 ? (
                      <Select
                        value={connChannelId || NONE_SELECT_VALUE}
                        onValueChange={(value) => {
                          if (typeof value !== "string") return;
                          setConnChannelId(value === NONE_SELECT_VALUE ? "" : value);
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={gt`Route inbound messages to OpenBot channel`}
                        >
                          <SelectValue>
                            {(value: string) => {
                              if (value === NONE_SELECT_VALUE) {
                                return gt`Route inbound messages to OpenBot channel (optional)`;
                              }
                              const matched = channels.find((ch) => ch.id === value);
                              return matched ? `#${matched.name}` : value;
                            }}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value={NONE_SELECT_VALUE}>
                            <T>Route inbound messages to OpenBot channel (optional)</T>
                          </SelectItem>
                          {channels.map((ch) => (
                            <SelectItem key={ch.id} value={ch.id}>
                              #{ch.name}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    ) : null}
                    {bots.length > 0 ? (
                      <Select
                        value={connBotId || NONE_SELECT_VALUE}
                        onValueChange={(value) => {
                          if (typeof value !== "string") return;
                          setConnBotId(value === NONE_SELECT_VALUE ? "" : value);
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt`Default recipient bot`}>
                          <SelectValue>
                            {(value: string) => {
                              if (value === NONE_SELECT_VALUE) {
                                return gt`Default recipient bot (optional)`;
                              }
                              return bots.find((bot) => bot.id === value)?.name ?? value;
                            }}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value={NONE_SELECT_VALUE}>
                            <T>Default recipient bot (optional)</T>
                          </SelectItem>
                          {bots.map((bot) => (
                            <SelectItem key={bot.id} value={bot.id}>
                              {bot.name}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    ) : null}
                  </div>
                </DialogPanel>
                <DialogFooter>
                  <Button variant="ghost" onClick={resetAddWizard}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    disabled={
                      busy || !connName.trim() || (!isAddingPersonalWhatsApp && !connToken.trim())
                    }
                    onClick={handleConnectMessaging}
                  >
                    <T>Connect</T>
                  </Button>
                </DialogFooter>
              </>
            )}
          </DialogPopup>
        </Dialog>
      ) : null}

      {orchestratorTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setOrchestratorTarget(null);
          }}
        >
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>
                  Create orchestrator bot for <Var>{orchestratorTarget.name}</Var>
                </T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  Choose the model that this channel's orchestrator bot will use to triage messages
                  and reply.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">
                  <T>Model</T>
                </div>
                <Select
                  value={selectedOrchestratorModelKey}
                  onValueChange={(value) => {
                    if (typeof value === "string") setSelectedOrchestratorModelKey(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Orchestrator model`}>
                    <SelectValue>
                      {(value: string) =>
                        value === AUTO_MODEL_SELECT_VALUE
                          ? gt`Default server model`
                          : (modelChoices.find((choice) => choice.key === value)?.label ?? value)
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={AUTO_MODEL_SELECT_VALUE}>
                      <T>Default server model</T>
                    </SelectItem>
                    {modelChoices.map((choice) => (
                      <SelectItem key={choice.key} value={choice.key}>
                        {choice.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setOrchestratorTarget(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  const targetId = orchestratorTarget.id;
                  void handleCreateOrchestratorWithModel(
                    targetId,
                    selectedOrchestratorModelKey,
                  ).then((ok) => {
                    if (ok) setOrchestratorTarget(null);
                  });
                }}
              >
                <BotIcon className="size-3.5" aria-hidden />
                <T>Create bot</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {editing ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
        >
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <T>
                  Edit <Var>{editing.name}</Var>
                </T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                  placeholder={gt`Connection name`}
                />
                {editing.platform === "whatsapp" ? (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="xs"
                      variant={editWhatsAppMode === "personal" ? "secondary" : "outline"}
                      onClick={() => setEditWhatsAppMode("personal")}
                    >
                      <QrCodeIcon className="size-3" aria-hidden />
                      <T>Personal (QR Pairing)</T>
                    </Button>
                    <Button
                      size="xs"
                      variant={editWhatsAppMode === "cloud" ? "secondary" : "outline"}
                      onClick={() => setEditWhatsAppMode("cloud")}
                    >
                      <T>Cloud API</T>
                    </Button>
                  </div>
                ) : null}
                {!(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
                  <Input
                    type="password"
                    value={editToken}
                    onChange={(event) => setEditToken(event.target.value)}
                    placeholder={gt`Rotate bot / access token (leave blank to keep current)`}
                  />
                ) : null}
                {editing.platform === "whatsapp" && editWhatsAppMode === "cloud" ? (
                  <>
                    <Input
                      value={editPhoneId}
                      onChange={(event) => setEditPhoneId(event.target.value)}
                      placeholder={gt`New Phone Number ID (leave blank to keep current)`}
                    />
                    <Input
                      value={editVerifyToken}
                      onChange={(event) => setEditVerifyToken(event.target.value)}
                      placeholder={gt`New webhook verify token (leave blank to keep current)`}
                    />
                  </>
                ) : null}
                {editing.platform === "whatsapp" ? (
                  <div className="space-y-2 rounded-md border p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Every Message</T>
                      </span>
                      <Switch checked={editEveryMessage} onCheckedChange={setEditEveryMessage} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Read-Only</T>
                      </span>
                      <Switch checked={editReadOnly} onCheckedChange={setEditReadOnly} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Status Reactions</T>
                      </span>
                      <Switch
                        checked={editStatusReactions}
                        onCheckedChange={setEditStatusReactions}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Working Message</T>
                      </span>
                      <Switch
                        checked={editWorkingMessage}
                        onCheckedChange={setEditWorkingMessage}
                      />
                    </div>
                  </div>
                ) : null}
                {editing.platform === "discord" ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                      <span className="text-sm">
                        <T>Discord Gateway (WebSocket)</T>
                      </span>
                      <Switch
                        checked={editGatewayEnabled}
                        onCheckedChange={setEditGatewayEnabled}
                      />
                    </div>
                    <Input
                      value={editDiscordGuildId}
                      onChange={(event) => setEditDiscordGuildId(event.target.value)}
                      placeholder={gt`Discord server (guild) ID (optional)`}
                    />
                  </div>
                ) : null}
                {editing.platform === "slack" ? (
                  <div className="space-y-2">
                    <Input
                      type="password"
                      value={editAppToken}
                      onChange={(event) => {
                        setEditAppToken(event.target.value);
                        if (event.target.value) setEditClearAppToken(false);
                      }}
                      placeholder={
                        editing.socketModeEnabled
                          ? gt`Update Socket Mode App-Level Token (xapp-…)`
                          : gt`Set Socket Mode App-Level Token (xapp-…, optional)`
                      }
                    />
                    {editing.socketModeEnabled ? (
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          <T>Disable Socket Mode (clear App-Level Token)</T>
                        </span>
                        <Switch
                          checked={editClearAppToken}
                          onCheckedChange={setEditClearAppToken}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {editing.platform !== "discord" &&
                editing.platform !== "whatsapp-agent" &&
                !(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
                  <Input
                    type="password"
                    value={editSecret}
                    onChange={(event) => setEditSecret(event.target.value)}
                    placeholder={gt`New webhook signing secret (leave blank to keep current)`}
                  />
                ) : null}
                <Input
                  value={editDefaultChat}
                  onChange={(event) => setEditDefaultChat(event.target.value)}
                  placeholder={gt`Default chat / channel ID (optional)`}
                />
                <Input
                  value={editLocale}
                  maxLength={32}
                  onChange={(event) => setEditLocale(event.target.value)}
                  placeholder={gt`Connection locale override (e.g. en, es, fr, ja, leave blank for default)`}
                />
                {editing.platform === "whatsapp" || editing.platform === "whatsapp-agent" ? (
                  <div className="space-y-2 rounded-md border p-2.5 text-xs">
                    <div className="font-medium text-foreground">
                      <T>WhatsApp failure notices</T>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">
                        <T>Send failure notices in private groups</T>
                      </span>
                      <Switch
                        checked={editWaNoticePrivateGroups}
                        onCheckedChange={setEditWaNoticePrivateGroups}
                      />
                    </div>
                    <Input
                      size="sm"
                      maxLength={32}
                      value={editWaNoticeLanguage}
                      onChange={(event) => setEditWaNoticeLanguage(event.target.value)}
                      placeholder={gt`Failure notice language (e.g. auto, en, es)`}
                    />
                  </div>
                ) : null}
                {channels.length > 0 ? (
                  <Select
                    value={editChannelId || NONE_SELECT_VALUE}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setEditChannelId(value === NONE_SELECT_VALUE ? "" : value);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={gt`Route inbound messages to OpenBot channel`}
                    >
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_SELECT_VALUE) {
                            return gt`Route inbound messages to OpenBot channel (optional)`;
                          }
                          const matched = channels.find((ch) => ch.id === value);
                          return matched ? `#${matched.name}` : value;
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_SELECT_VALUE}>
                        <T>Route inbound messages to OpenBot channel (optional)</T>
                      </SelectItem>
                      {channels.map((ch) => (
                        <SelectItem key={ch.id} value={ch.id}>
                          #{ch.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
                {bots.length > 0 ? (
                  <Select
                    value={editBotId || NONE_SELECT_VALUE}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setEditBotId(value === NONE_SELECT_VALUE ? "" : value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Default recipient bot`}>
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_SELECT_VALUE) {
                            return gt`Default recipient bot (optional)`;
                          }
                          return bots.find((bot) => bot.id === value)?.name ?? value;
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_SELECT_VALUE}>
                        <T>Default recipient bot (optional)</T>
                      </SelectItem>
                      {bots.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {bot.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                <T>Cancel</T>
              </Button>
              <Button disabled={busy || !editName.trim()} onClick={handleSaveEdit}>
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {testTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setTestTarget(null);
              setTestAttachments([]);
            }
          }}
        >
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>
                  Send test message via <Var>{testTarget.name}</Var>
                </T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={testPlaceId}
                  onChange={(event) => setTestPlaceId(event.target.value)}
                  placeholder={gt`Chat / channel / recipient ID`}
                />
                <Input
                  value={testText}
                  onChange={(event) => setTestText(event.target.value)}
                  placeholder={gt`Message text`}
                />
                <div className="space-y-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      handlePickFiles(event.target.files);
                      event.target.value = "";
                    }}
                  />
                  <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
                    <PaperclipIcon className="size-3" aria-hidden />
                    <T>Attach files</T>
                  </Button>
                  {testAttachments.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {testAttachments.map((entry) => (
                        <Badge key={entry.id} variant="secondary">
                          <span className="max-w-44 truncate">{entry.attachment.name}</span>
                          <button
                            type="button"
                            aria-label={gt`Remove attachment`}
                            className="ml-1 inline-flex items-center"
                            onClick={() =>
                              setTestAttachments((prev) =>
                                prev.filter((item) => item.id !== entry.id),
                              )
                            }
                          >
                            <XIcon className="size-3" aria-hidden />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="ghost"
                onClick={() => {
                  setTestTarget(null);
                  setTestAttachments([]);
                }}
              >
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy || (!testText.trim() && testAttachments.length === 0)}
                onClick={handleTestSend}
              >
                <T>Send</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {historyTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setHistoryTarget(null);
          }}
        >
          <DialogPopup className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                <T>
                  WhatsApp history: <Var>{historyTarget.name}</Var>
                </T>
              </DialogTitle>
              <DialogDescription>
                <T>Inspect recent incoming and outgoing messages archived for this connection.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void loadWhatsAppHistory(historyTarget, historyChatId);
                  }}
                >
                  <div className="min-w-48 flex-1">
                    <Input
                      size="compact"
                      value={historyChatId}
                      onChange={(event) => setHistoryChatId(event.target.value)}
                      placeholder={gt`Filter by chat JID or phone number (optional)`}
                      aria-label={gt`Filter by chat ID`}
                    />
                  </div>
                  <Button size="xs" variant="outline" type="submit" disabled={historyLoading}>
                    <RefreshCwIcon className="size-3" aria-hidden />
                    <T>Refresh</T>
                  </Button>
                </form>

                {historyError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {historyError}
                  </p>
                ) : historyLoading && historyEntries.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Loading WhatsApp history…</T>
                  </p>
                ) : historyEntries.length === 0 ? (
                  <div className="rounded-lg border p-4 text-center text-xs text-muted-foreground">
                    <T>No archived WhatsApp messages found for this filter.</T>
                  </div>
                ) : (
                  <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                    {historyEntries.map((entry) => (
                      <div
                        key={`${entry.chatId}:${entry.id}:${entry.sentAt}`}
                        className="space-y-1 rounded-md border bg-muted/20 px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              size="sm"
                              variant={entry.direction === "outgoing" ? "secondary" : "outline"}
                            >
                              {entry.direction === "outgoing" ? <T>Outgoing</T> : <T>Incoming</T>}
                            </Badge>
                            <span className="font-medium text-foreground">
                              {entry.authorName || entry.authorId}
                            </span>
                            <span className="font-mono text-muted-foreground">{entry.chatId}</span>
                          </div>
                          <span className="text-muted-foreground tabular-nums">
                            {Number.isFinite(Date.parse(entry.sentAt))
                              ? new Date(entry.sentAt).toLocaleString()
                              : entry.sentAt}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap break-words text-foreground">
                          {entry.text}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setHistoryTarget(null)}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {statusTextsTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setStatusTextsTarget(null);
          }}
        >
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <T>
                  Custom chat status texts: <Var>{statusTextsTarget.name}</Var>
                </T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  Customize automated status messages sent to users on this channel. Leave a field
                  blank to use the default message.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              {statusTextsLoading || !statusTextsDraft ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading status texts…</T>
                </p>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {OPENBOT_MESSAGING_STATUS_KEYS.map((key) => (
                    <div key={key} className="space-y-1">
                      <div className="text-2xs font-medium text-muted-foreground">
                        {messages(STATUS_TEXT_KEY_LABELS[key])}
                      </div>
                      <Input
                        size="sm"
                        maxLength={OPENBOT_MESSAGING_STATUS_LIMIT}
                        value={statusTextsDraft[key]}
                        placeholder={statusTextsDefaults?.[key] || ""}
                        onChange={(event) =>
                          setStatusTextsDraft({
                            ...statusTextsDraft,
                            [key]: event.target.value,
                          })
                        }
                      />
                    </div>
                  ))}
                  {statusTextsDefaults ? (
                    <div className="pt-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setStatusTextsDraft({ ...statusTextsDefaults })}
                      >
                        <T>Reset to defaults</T>
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setStatusTextsTarget(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy || statusTextsLoading || !statusTextsDraft}
                onClick={() => void handleSaveStatusTexts()}
              >
                <T>Save status texts</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
