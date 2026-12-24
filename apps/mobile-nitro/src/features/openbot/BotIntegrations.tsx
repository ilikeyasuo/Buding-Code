import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_MAX_GITHUB_ACCOUNTS,
  OPENBOT_MESSAGING_STATUS_KEYS,
  normalizeOpenBotWhatsAppFailureNoticeLanguage,
  type OpenBotDiscordRole,
  type OpenBotMessagingConnection,
  type OpenBotMessagingHistoryEntry,
  type OpenBotMessagingLiveStatus,
  type OpenBotMessagingPlatform,
  type OpenBotMessagingStatusKey,
  type OpenBotMessagingStatusTexts,
  type OpenBotMessagingStatusTextsPatch,
  type OpenBotWhatsAppGroup,
  type OpenBotWhatsAppMode,
} from "@t3tools/contracts/openbotIntegrations";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { copyText, openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, confirm } from "../../ui/uikit.ts";
import { BotGoogleAppsPanel } from "./BotGoogleApps.tsx";
import { BotOutlookPanel } from "./BotOutlook.tsx";
import { OpenBotQrCode } from "./OpenBotQrCode.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const PLATFORMS = [
  { value: "telegram", label: msg("Telegram") },
  { value: "discord", label: msg("Discord") },
  { value: "slack", label: msg("Slack") },
  { value: "whatsapp", label: msg("WhatsApp") },
  { value: "whatsapp-agent", label: msg("WhatsApp Agent") },
] as const;

const LIVE_STATUS_LABELS = {
  idle: msg("idle"),
  connecting: msg("connecting"),
  connected: msg("connected"),
  reconnecting: msg("reconnecting"),
  disconnected: msg("disconnected"),
  error: msg("error"),
} as const satisfies Record<OpenBotMessagingLiveStatus, string>;

export function BotIntegrations({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Connectors & External Channels"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <IntegrationsContent environmentId={environmentId} />
      </View>
    </GroupedSection>
  );
}

function IntegrationsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const github = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const messaging = useAtomValue(serverEnvironment.openbotMessaging({ environmentId, input: {} }));
  const channelsResult = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canGitHub = useAtomValue(
    serverEnvironment.openbotGitHubAction.permissionAtom(environmentId),
  );
  const canMessaging = useAtomValue(
    serverEnvironment.openbotMessagingAction.permissionAtom(environmentId),
  );

  const [ghToken, setGhToken] = useState("");
  const [ghWebhookSecret, setGhWebhookSecret] = useState("");
  const [addingGhAccount, setAddingGhAccount] = useState(false);
  const [ghAddToken, setGhAddToken] = useState("");
  const [ghAddMakeDefault, setGhAddMakeDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const [adding, setAdding] = useState(false);
  const [platform, setPlatform] = useState<OpenBotMessagingPlatform>("telegram");
  const [connName, setConnName] = useState("");
  const [connToken, setConnToken] = useState("");
  const [connAppToken, setConnAppToken] = useState("");
  const [connGatewayEnabled, setConnGatewayEnabled] = useState(true);
  const [connSecret, setConnSecret] = useState("");
  const [connPhoneId, setConnPhoneId] = useState("");
  const [connVerifyToken, setConnVerifyToken] = useState("");
  const [connWhatsAppMode, setConnWhatsAppMode] = useState<OpenBotWhatsAppMode>("personal");
  const [connEveryMessage, setConnEveryMessage] = useState(false);
  const [connReadOnly, setConnReadOnly] = useState(false);
  const [connStatusReactions, setConnStatusReactions] = useState(true);
  const [connWorkingMessage, setConnWorkingMessage] = useState(true);
  const [connLocale, setConnLocale] = useState("");
  const [connDefaultChat, setConnDefaultChat] = useState("");
  const [connChannelId, setConnChannelId] = useState("");
  const [connBotId, setConnBotId] = useState("");

  const [editing, setEditing] = useState<OpenBotMessagingConnection | null>(null);
  const [editName, setEditName] = useState("");
  const [editToken, setEditToken] = useState("");
  const [editAppToken, setEditAppToken] = useState("");
  const [editClearAppToken, setEditClearAppToken] = useState(false);
  const [editGatewayEnabled, setEditGatewayEnabled] = useState(true);
  const [editSecret, setEditSecret] = useState("");
  const [editPhoneId, setEditPhoneId] = useState("");
  const [editVerifyToken, setEditVerifyToken] = useState("");
  const [editWhatsAppMode, setEditWhatsAppMode] = useState<OpenBotWhatsAppMode>("cloud");
  const [editEveryMessage, setEditEveryMessage] = useState(false);
  const [editReadOnly, setEditReadOnly] = useState(false);
  const [editStatusReactions, setEditStatusReactions] = useState(true);
  const [editWorkingMessage, setEditWorkingMessage] = useState(true);
  const [editLocale, setEditLocale] = useState("");
  const [editDefaultChat, setEditDefaultChat] = useState("");
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");
  const [statusTextsConnId, setStatusTextsConnId] = useState<string | null>(null);
  const [statusTextsDraft, setStatusTextsDraft] = useState<OpenBotMessagingStatusTextsPatch>({});
  const [statusTextsDefaults, setStatusTextsDefaults] =
    useState<OpenBotMessagingStatusTexts | null>(null);
  const [statusTextsRev, setStatusTextsRev] = useState(0);
  const [waFailureDrafts, setWaFailureDrafts] = useState<
    Record<string, { privateGroups: boolean; language: string }>
  >({});
  const [pairingPhones, setPairingPhones] = useState<Record<string, string>>({});
  const [senderDrafts, setSenderDrafts] = useState<
    Record<string, { id: string; name: string; kind: "contact" | "group" }>
  >({});
  const [waGroups, setWaGroups] = useState<Record<string, readonly OpenBotWhatsAppGroup[]>>({});
  const [waHistory, setWaHistory] = useState<
    Record<string, readonly OpenBotMessagingHistoryEntry[]>
  >({});
  const [discordRoles, setDiscordRoles] = useState<Record<string, readonly OpenBotDiscordRole[]>>(
    {},
  );
  const [expandedManageId, setExpandedManageId] = useState<string | null>(null);

  const [testTarget, setTestTarget] = useState<OpenBotMessagingConnection | null>(null);
  const [testPlaceId, setTestPlaceId] = useState("");
  const [testText, setTestText] = useState("");

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const channels = (AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? []).filter(
    (ch) => !ch.archived,
  );

  const channelLabel = (id: string) => {
    const found = channels.find((ch) => ch.id === id);
    return found ? `#${found.name}` : m(msg("None"));
  };

  const botLabel = (id: string) => {
    const found = bots.find((bot) => bot.id === id);
    return found ? found.name : m(msg("None"));
  };

  const pickChannel = async (currentId: string, onPick: (id: string) => void) => {
    const options = [
      { title: m(msg("None")), selected: currentId === "" },
      ...channels.map((ch) => ({ title: `#${ch.name}`, selected: currentId === ch.id })),
    ];
    const picked = await chooseOption(m(msg("Target OpenBot channel")), options);
    if (picked < 0) return;
    onPick(picked === 0 ? "" : (channels[picked - 1]?.id ?? ""));
  };

  const pickBot = async (currentId: string, onPick: (id: string) => void) => {
    const options = [
      { title: m(msg("None")), selected: currentId === "" },
      ...bots.map((bot) => ({ title: bot.name, selected: currentId === bot.id })),
    ];
    const picked = await chooseOption(m(msg("Default recipient bot")), options);
    if (picked < 0) return;
    onPick(picked === 0 ? "" : (bots[picked - 1]?.id ?? ""));
  };

  const connectGitHub = async () => {
    if (!ghToken.trim()) return;
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
      environmentId,
      input: {
        _tag: "connect",
        token: ghToken.trim(),
        ...(ghWebhookSecret.trim() ? { webhookSecret: ghWebhookSecret.trim() } : {}),
      },
    });
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res, m);
    setGhToken("");
    setGhWebhookSecret("");
    setFormKey((k) => k + 1);
  };

  const saveGitHubWebhookSecret = async () => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
      environmentId,
      input: { _tag: "setWebhookSecret", secret: ghWebhookSecret.trim() },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res, m);
    setGhWebhookSecret("");
    setFormKey((k) => k + 1);
    alert(m(msg("GitHub")), m(msg("Webhook secret updated")));
  };

  const isAddingTokenlessWhatsApp =
    platform === "whatsapp-agent" || (platform === "whatsapp" && connWhatsAppMode === "personal");

  const resetCreateForm = () => {
    setConnName("");
    setConnToken("");
    setConnAppToken("");
    setConnGatewayEnabled(true);
    setConnSecret("");
    setConnPhoneId("");
    setConnVerifyToken("");
    setConnWhatsAppMode("personal");
    setConnEveryMessage(false);
    setConnReadOnly(false);
    setConnStatusReactions(true);
    setConnWorkingMessage(true);
    setConnDefaultChat("");
    setConnChannelId("");
    setConnBotId("");
    setFormKey((k) => k + 1);
  };

  const handleConnectMessaging = async () => {
    if (!connName.trim() || (!isAddingTokenlessWhatsApp && !connToken.trim())) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "connect",
        platform,
        name: connName.trim(),
        ...(!isAddingTokenlessWhatsApp ? { token: connToken.trim() } : {}),
        ...(platform === "discord" ? { gatewayEnabled: connGatewayEnabled } : {}),
        ...(platform === "slack" && connAppToken.trim() ? { appToken: connAppToken.trim() } : {}),
        ...(platform === "whatsapp"
          ? {
              whatsappMode: connWhatsAppMode,
              everyMessage: connEveryMessage,
              readOnly: connReadOnly,
              statusReactions: connStatusReactions,
              workingMessage: connWorkingMessage,
            }
          : {}),
        ...(!isAddingTokenlessWhatsApp && connSecret.trim()
          ? { signingSecret: connSecret.trim() }
          : {}),
        ...(!isAddingTokenlessWhatsApp && connPhoneId.trim()
          ? { phoneNumberId: connPhoneId.trim() }
          : {}),
        ...(!isAddingTokenlessWhatsApp && connVerifyToken.trim()
          ? { verifyToken: connVerifyToken.trim() }
          : {}),
        ...(connDefaultChat.trim() ? { defaultChatId: connDefaultChat.trim() } : {}),
        ...(connLocale.trim() ? { locale: connLocale.trim() } : {}),
        ...(connChannelId ? { channelId: connChannelId } : {}),
        ...(connBotId ? { botId: connBotId } : {}),
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      return reportOpenBotFailure(m(msg("External messaging")), res, m);
    }
    setAdding(false);
    setConnLocale("");
    resetCreateForm();
  };

  const startEdit = (conn: OpenBotMessagingConnection) => {
    setEditing(conn);
    setAdding(false);
    setTestTarget(null);
    setEditName(conn.name);
    setEditToken("");
    setEditAppToken("");
    setEditClearAppToken(false);
    setEditGatewayEnabled(conn.gatewayEnabled !== false);
    setEditSecret("");
    setEditPhoneId("");
    setEditVerifyToken("");
    setEditWhatsAppMode(conn.whatsappMode ?? "cloud");
    setEditEveryMessage(conn.everyMessage ?? false);
    setEditReadOnly(conn.readOnly ?? false);
    setEditStatusReactions(conn.statusReactions !== false);
    setEditWorkingMessage(conn.workingMessage !== false);
    setEditLocale(conn.locale ?? "");
    setEditDefaultChat(conn.defaultChatId ?? "");
    setEditChannelId(conn.channelId ?? "");
    setEditBotId(conn.botId ?? "");
    setFormKey((k) => k + 1);
  };

  const handleSaveEdit = async () => {
    if (!editing || !editName.trim()) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "update",
        id: editing.id,
        name: editName.trim(),
        ...(editToken.trim() ? { token: editToken.trim() } : {}),
        ...(editing.platform === "discord" ? { gatewayEnabled: editGatewayEnabled } : {}),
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
        ...(editSecret.trim() ? { signingSecret: editSecret.trim() } : {}),
        ...(editPhoneId.trim() ? { phoneNumberId: editPhoneId.trim() } : {}),
        ...(editVerifyToken.trim() ? { verifyToken: editVerifyToken.trim() } : {}),
        locale: editLocale.trim() || null,
        defaultChatId: editDefaultChat.trim() || null,
        channelId: editChannelId || null,
        botId: editBotId || null,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      return reportOpenBotFailure(m(msg("External messaging")), res, m);
    }
    setEditing(null);
  };

  const handleAddGitHubAccount = async () => {
    if (!ghAddToken.trim()) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
      environmentId,
      input: {
        _tag: "addAccount",
        token: ghAddToken.trim(),
        ...(ghWebhookSecret.trim() ? { webhookSecret: ghWebhookSecret.trim() } : {}),
        makeDefault: ghAddMakeDefault,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res, m);
    setGhAddToken("");
    setGhAddMakeDefault(false);
    setAddingGhAccount(false);
    setFormKey((k) => k + 1);
  };

  const handleOpenStatusTexts = async (conn: OpenBotMessagingConnection) => {
    if (statusTextsConnId === conn.id) {
      setStatusTextsConnId(null);
      return;
    }
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "getStatusTexts", connectionId: conn.id },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Status messages")), res, m);
      return;
    }
    if (res.value._tag === "statusTexts") {
      setStatusTextsConnId(conn.id);
      setStatusTextsDraft({ ...res.value.texts });
      setStatusTextsDefaults(res.value.defaults);
      setStatusTextsRev((r) => r + 1);
    }
  };

  const handleSaveStatusTexts = async (
    connectionId: string,
    texts: OpenBotMessagingStatusTextsPatch,
  ) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "setStatusTexts", connectionId, texts },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Status messages")), res, m);
      return;
    }
    if (res.value._tag === "statusTexts") {
      setStatusTextsDraft({ ...res.value.texts });
      setStatusTextsDefaults(res.value.defaults);
      setStatusTextsRev((r) => r + 1);
    }
  };

  const handleSaveWhatsAppFailureNotices = async (
    connectionId: string,
    privateGroups: boolean,
    language: string,
  ) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "setWhatsAppFailureNotices",
        connectionId,
        failureNotices: {
          privateGroups,
          language: normalizeOpenBotWhatsAppFailureNoticeLanguage(language),
        },
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("WhatsApp failure notices")), res, m);
    }
  };

  const statusKeyLabel = (key: OpenBotMessagingStatusKey) => {
    switch (key) {
      case "working":
        return m(msg("Working"));
      case "queued":
        return m(msg("Queued"));
      case "busy":
        return m(msg("Busy"));
      case "delegated":
        return m(msg("Delegated"));
      case "stopped":
        return m(msg("Stopped"));
      case "failed":
        return m(msg("Failed"));
      case "noAnswer":
        return m(msg("No answer"));
    }
  };

  const handleStartWhatsAppPairing = async (conn: OpenBotMessagingConnection) => {
    const phone = pairingPhones[conn.id]?.trim() ?? "";
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "whatsappStartPairing",
        connectionId: conn.id,
        ...(phone ? { phoneNumber: phone } : {}),
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("WhatsApp pairing")), res, m);
    }
  };

  const handleStopWhatsAppPairing = async (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "whatsappStopPairing",
        connectionId: conn.id,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("WhatsApp pairing")), res, m);
    }
  };

  const handleDelete = async (conn: OpenBotMessagingConnection) => {
    const ok = await confirm({
      title: m(msg("Disconnect channel")),
      message: conn.name,
      confirmText: m(msg("Disconnect")),
      destructive: true,
    });
    if (!ok) return;
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "disconnect", id: conn.id },
    });
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("External messaging")), res, m);
    } else if (editing?.id === conn.id) {
      setEditing(null);
    }
  };

  const handleSendTest = async () => {
    if (!testTarget || !testText.trim()) return;
    const placeId = testPlaceId.trim() || testTarget.defaultChatId || "";
    if (!placeId) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "send",
        connectionId: testTarget.id,
        placeId,
        text: testText.trim(),
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      return reportOpenBotFailure(m(msg("External messaging")), res, m);
    }
    setTestTarget(null);
    setTestText("");
    alert(m(msg("External messaging")), m(msg("Message sent")));
  };

  const liveStatusText = (conn: OpenBotMessagingConnection): string | null => {
    if (conn.platform === "discord" && conn.gatewayStatus) {
      return `${m(msg("Gateway"))}: ${m(LIVE_STATUS_LABELS[conn.gatewayStatus])}`;
    }
    if (conn.platform === "slack" && conn.socketModeEnabled && conn.socketModeStatus) {
      return `${m(msg("Socket Mode"))}: ${m(LIVE_STATUS_LABELS[conn.socketModeStatus])}`;
    }
    if (conn.platform === "whatsapp" && conn.whatsappMode === "personal" && conn.whatsappStatus) {
      return `${m(msg("Personal"))}: ${m(LIVE_STATUS_LABELS[conn.whatsappStatus])}`;
    }
    if (conn.platform === "whatsapp-agent" && conn.whatsappAgentStatus) {
      return `${m(msg("Agent"))}: ${m(LIVE_STATUS_LABELS[conn.whatsappAgentStatus])}`;
    }
    return null;
  };

  const handleCreateOrchestrator = async (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "addPlatformOrchestrator", connectionId: conn.id },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Create Orchestrator Bot")), res, m);
      return;
    }
    if (res.value._tag === "orchestratorAdded") {
      alert(
        m(msg("Orchestrator Bot Created")),
        `${m(msg("Created and linked bot"))}: ${res.value.botId}`,
      );
    }
  };

  const handleAnswerWhatsAppRequest = async (
    connectionId: string,
    code: string,
    approve: boolean,
  ) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "whatsappAnswerRequest", connectionId, code, approve },
    });
    setBusy(false);
    if (res._tag !== "Success") reportOpenBotFailure(m(msg("WhatsApp pairing")), res, m);
  };

  const handleAddWhatsAppSender = async (
    connectionId: string,
    sender: { id: string; name: string; kind: "contact" | "group" },
  ) => {
    const id = sender.id.trim();
    if (!id) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: {
        _tag: "whatsappAddSender",
        connectionId,
        sender: { id, kind: sender.kind, name: sender.name.trim() || id },
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Allowed senders")), res, m);
      return;
    }
    setSenderDrafts((prev) => ({
      ...prev,
      [connectionId]: { id: "", name: "", kind: sender.kind },
    }));
    setFormKey((k) => k + 1);
  };

  const handleListWhatsAppGroups = async (connectionId: string) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "whatsappListGroups", connectionId },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("WhatsApp groups")), res, m);
      return;
    }
    if (res.value._tag === "whatsappGroups") {
      const groups = res.value.groups;
      setWaGroups((prev) => ({ ...prev, [connectionId]: groups }));
    }
  };

  const handleListDiscordRoles = async (connectionId: string) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "discordListRoles", connectionId },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Discord roles")), res, m);
      return;
    }
    if (res.value._tag === "discordRoles") {
      const roles = res.value.roles;
      setDiscordRoles((prev) => ({ ...prev, [connectionId]: roles }));
    }
  };

  const handleToggleDiscordRole = async (
    conn: OpenBotMessagingConnection,
    role: OpenBotDiscordRole,
  ) => {
    const current = conn.discordAllowedRoles ?? [];
    const exists = current.some((entry) => entry.id === role.id);
    const next = exists ? current.filter((entry) => entry.id !== role.id) : [...current, role];
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
      environmentId,
      input: { _tag: "discordSetAccess", connectionId: conn.id, allowedRoles: next },
    });
    setBusy(false);
    if (res._tag !== "Success") reportOpenBotFailure(m(msg("Discord roles")), res, m);
  };

  return (
    <View layout={{ gap: 10 }}>
      <BotGoogleAppsPanel environmentId={environmentId} bots={bots} />
      <BotOutlookPanel environmentId={environmentId} />
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("GitHub"))}
      </Text>
      {AsyncResult.isSuccess(github) ? (
        github.value.connected ? (
          <View layout={{ gap: 8 }}>
            {github.value.state === "expired" ? (
              <View
                layout={{ gap: 6, padding: 10 }}
                style={{ background: theme.dangerBackground, cornerRadius: 10 }}
              >
                <Text color={theme.danger} fontSize={12}>
                  {m(msg("GitHub authorization expired. Reconnect to resume triggers and MCP."))}
                </Text>
                <Button
                  compact
                  tone="primary"
                  disabled={!canGitHub || busy}
                  label={m(msg("Reconnect with GitHub"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
                      environmentId,
                      input: { _tag: "startDeviceFlow" },
                    })
                  }
                />
              </View>
            ) : null}
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={15}>
                  {`@${github.value.defaultLogin ?? github.value.login} (${github.value.repositories.length})`}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {github.value.webhookSecretSet
                    ? `${m(msg("Webhook secret set"))} · ${github.value.webhookPath}`
                    : `${m(msg("No webhook secret"))} · ${github.value.webhookPath}`}
                </Text>
              </View>
              <Button
                compact
                tone="secondary"
                disabled={!canGitHub}
                label={m(msg("Disconnect"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
                    environmentId,
                    input: { _tag: "disconnect" },
                  })
                }
              />
            </View>
            {(() => {
              const accounts =
                github.value.accounts && github.value.accounts.length > 0
                  ? github.value.accounts
                  : github.value.login
                    ? [
                        {
                          login: github.value.login,
                          avatarUrl: github.value.avatarUrl,
                          state: (github.value.state === "expired" ? "expired" : "connected") as
                            | "connected"
                            | "expired",
                          isDefault: true,
                          repositories: github.value.repositories,
                        },
                      ]
                    : [];
              const defaultLogin = github.value.defaultLogin ?? github.value.login;
              return (
                <View layout={{ gap: 6 }}>
                  <View
                    layout={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
                      {`${m(msg("Connected accounts"))} (${accounts.length}/${OPENBOT_MAX_GITHUB_ACCOUNTS})`}
                    </Text>
                    {canGitHub && accounts.length < OPENBOT_MAX_GITHUB_ACCOUNTS ? (
                      <Button
                        compact
                        tone="secondary"
                        label={addingGhAccount ? m(msg("Cancel")) : m(msg("Add account"))}
                        onPress={() => setAddingGhAccount((prev) => !prev)}
                      />
                    ) : null}
                  </View>
                  {accounts.map((acc) => {
                    const isDefault = acc.isDefault || acc.login === defaultLogin;
                    return (
                      <View
                        key={acc.login}
                        layout={{ gap: 6, padding: 8 }}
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
                          <Text color={theme.foreground} fontSize={13} fontWeight="medium">
                            {`@${acc.login}${isDefault ? ` · ${m(msg("Default"))}` : ""}`}
                          </Text>
                          <Text
                            color={acc.state === "expired" ? theme.danger : theme.secondary}
                            fontSize={11}
                          >
                            {`${acc.state}${acc.repositories ? ` · ${acc.repositories.length} repos` : ""}`}
                          </Text>
                        </View>
                        {canGitHub ? (
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {!isDefault ? (
                              <Button
                                compact
                                tone="secondary"
                                disabled={busy}
                                label={m(msg("Set default"))}
                                onPress={() =>
                                  void runAtomCommand(
                                    appAtomRegistry,
                                    serverEnvironment.openbotGitHubAction,
                                    {
                                      environmentId,
                                      input: { _tag: "setDefaultAccount", login: acc.login },
                                    },
                                  ).then((res) => {
                                    if (res._tag !== "Success") {
                                      reportOpenBotFailure(m(msg("GitHub")), res, m);
                                    }
                                  })
                                }
                              />
                            ) : null}
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Refresh"))}
                              onPress={() =>
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotGitHubAction,
                                  {
                                    environmentId,
                                    input: { _tag: "refresh", login: acc.login },
                                  },
                                ).then((res) => {
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("GitHub")), res, m);
                                  }
                                })
                              }
                            />
                            <Button
                              compact
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Remove"))}
                              onPress={() =>
                                void confirm({
                                  title: m(msg("Remove GitHub account?")),
                                  message: `@${acc.login}`,
                                  confirmText: m(msg("Remove")),
                                  destructive: true,
                                }).then((ok) => {
                                  if (!ok) return;
                                  void runAtomCommand(
                                    appAtomRegistry,
                                    serverEnvironment.openbotGitHubAction,
                                    {
                                      environmentId,
                                      input: { _tag: "removeAccount", login: acc.login },
                                    },
                                  ).then((res) => {
                                    if (res._tag !== "Success") {
                                      reportOpenBotFailure(m(msg("GitHub")), res, m);
                                    }
                                  });
                                })
                              }
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                  {addingGhAccount && canGitHub ? (
                    <View
                      key={`gh-add-${formKey}`}
                      layout={{ gap: 6, padding: 8 }}
                      style={{ background: theme.subtle, cornerRadius: 8 }}
                    >
                      <TextInput
                        defaultValue={ghAddToken}
                        onTextChanged={(event) => setGhAddToken(event.text)}
                        placeholder={m(msg("GitHub personal access token"))}
                        layout={{ minHeight: 34 }}
                      />
                      <View
                        layout={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                        }}
                      >
                        <Text color={theme.foreground} fontSize={12}>
                          {m(msg("Make default account"))}
                        </Text>
                        <Button
                          compact
                          tone={ghAddMakeDefault ? "primary" : "secondary"}
                          label={ghAddMakeDefault ? m(msg("Yes")) : m(msg("No"))}
                          onPress={() => setGhAddMakeDefault((prev) => !prev)}
                        />
                      </View>
                      <Button
                        compact
                        tone="primary"
                        disabled={busy || !ghAddToken.trim()}
                        label={m(msg("Add GitHub account"))}
                        onPress={() => void handleAddGitHubAccount()}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })()}
            {canGitHub ? (
              <View
                key={`gh-secret-${formKey}`}
                layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                <TextInput
                  defaultValue={ghWebhookSecret}
                  onTextChanged={(event) => setGhWebhookSecret(event.text)}
                  placeholder={m(msg("GitHub webhook secret (leave blank to clear)"))}
                  layout={{ flex: 1, minHeight: 34 }}
                />
                <Button
                  compact
                  tone="secondary"
                  disabled={busy}
                  label={m(msg("Save secret"))}
                  onPress={() => void saveGitHubWebhookSecret()}
                />
              </View>
            ) : null}
            {canGitHub && bots.length > 0 && github.value.repositories.length > 0 ? (
              <View layout={{ gap: 8, paddingTop: 4 }}>
                <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
                  {m(msg("Per-bot repository access"))}
                </Text>
                {bots.map((bot) => {
                  const allowed = github.value.botRepos?.[bot.id] ?? [];
                  return (
                    <View
                      key={bot.id}
                      layout={{ gap: 6, padding: 8 }}
                      style={{ background: theme.subtle, cornerRadius: 8 }}
                    >
                      <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                        {`${bot.name} (${allowed.length === 0 ? m(msg("All repos")) : `${allowed.length}`})`}
                      </Text>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                        {github.value.repositories.slice(0, 12).map((repo) => {
                          const selected = allowed.includes(repo.fullName);
                          return (
                            <Button
                              key={repo.fullName}
                              compact
                              tone={selected ? "primary" : "secondary"}
                              disabled={busy}
                              label={repo.fullName}
                              onPress={() => {
                                const next = selected
                                  ? allowed.filter((r) => r !== repo.fullName)
                                  : [...allowed, repo.fullName];
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotGitHubAction,
                                  {
                                    environmentId,
                                    input: {
                                      _tag: "setAgentRepos",
                                      agentId: bot.id,
                                      repositories: next,
                                    },
                                  },
                                );
                              }}
                            />
                          );
                        })}
                      </View>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : (
          <View key={`gh-connect-${formKey}`} layout={{ gap: 8 }}>
            {github.value.state === "pending" &&
            (github.value.userCode || github.value.verificationUri) ? (
              <View
                layout={{ gap: 6, padding: 10 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                  {m(msg("Complete GitHub device authorization"))}
                </Text>
                {github.value.userCode ? (
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text color={theme.foreground} fontSize={14} fontWeight="semibold">
                      {github.value.userCode}
                    </Text>
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Copy code"))}
                      onPress={() => copyText(github.value.userCode ?? "")}
                    />
                  </View>
                ) : null}
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {github.value.verificationUri ? (
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Open GitHub verification"))}
                      onPress={() => openUrl(github.value.verificationUri!)}
                    />
                  ) : null}
                  <Button
                    compact
                    tone="secondary"
                    disabled={!canGitHub || busy}
                    label={m(msg("Cancel"))}
                    onPress={() =>
                      void runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
                        environmentId,
                        input: { _tag: "cancelDeviceFlow" },
                      })
                    }
                  />
                </View>
              </View>
            ) : (
              <Button
                compact
                tone="primary"
                disabled={!canGitHub || busy}
                label={m(msg("Sign in with GitHub"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.openbotGitHubAction, {
                    environmentId,
                    input: { _tag: "startDeviceFlow" },
                  })
                }
              />
            )}
            <TextInput
              defaultValue={ghToken}
              onTextChanged={(event) => setGhToken(event.text)}
              placeholder={m(msg("GitHub token"))}
              layout={{ minHeight: 34 }}
            />
            <TextInput
              defaultValue={ghWebhookSecret}
              onTextChanged={(event) => setGhWebhookSecret(event.text)}
              placeholder={m(msg("Webhook secret (optional)"))}
              layout={{ minHeight: 34 }}
            />
            <Button
              compact
              tone="secondary"
              disabled={!canGitHub}
              label={m(msg("Connect GitHub"))}
              onPress={() => void connectGitHub()}
            />
          </View>
        )
      ) : (
        <Text color={theme.secondary} fontSize={13}>
          {m(msg("Loading…"))}
        </Text>
      )}

      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text color={theme.secondary} fontSize={13}>
          {m(msg("External messaging"))}
        </Text>
        {canMessaging ? (
          <Button
            compact
            tone={adding ? "secondary" : "primary"}
            label={adding ? m(msg("Cancel")) : m(msg("Connect channel"))}
            onPress={() => {
              setAdding(!adding);
              setEditing(null);
              setTestTarget(null);
              setFormKey((k) => k + 1);
            }}
          />
        ) : null}
      </View>

      {adding ? (
        <View key={`create-${formKey}`} layout={{ gap: 8 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {PLATFORMS.map((entry) => (
              <Button
                key={entry.value}
                compact
                tone={platform === entry.value ? "primary" : "secondary"}
                label={m(entry.label)}
                onPress={() => setPlatform(entry.value)}
              />
            ))}
          </View>
          <TextInput
            defaultValue={connName}
            onTextChanged={(event) => setConnName(event.text)}
            placeholder={m(msg("Connection name"))}
            layout={{ minHeight: 34 }}
          />
          {platform === "whatsapp" ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                compact
                tone={connWhatsAppMode === "personal" ? "primary" : "secondary"}
                label={m(msg("Personal (QR Pairing)"))}
                onPress={() => setConnWhatsAppMode("personal")}
              />
              <Button
                compact
                tone={connWhatsAppMode === "cloud" ? "primary" : "secondary"}
                label={m(msg("Cloud API"))}
                onPress={() => setConnWhatsAppMode("cloud")}
              />
            </View>
          ) : null}
          {!isAddingTokenlessWhatsApp ? (
            <TextInput
              defaultValue={connToken}
              onTextChanged={(event) => setConnToken(event.text)}
              placeholder={
                platform === "whatsapp"
                  ? m(msg("WhatsApp Cloud API access token"))
                  : m(msg("Bot token"))
              }
              layout={{ minHeight: 34 }}
            />
          ) : (
            <Text color={theme.secondary} fontSize={12}>
              {platform === "whatsapp-agent"
                ? m(msg("Dedicated WhatsApp Agent connection. Link your number after creating."))
                : m(
                    msg(
                      "No API token required. Start pairing after creating the connection to link your account.",
                    ),
                  )}
            </Text>
          )}
          {platform === "discord" ? (
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Discord Gateway (WebSocket)"))}
              </Text>
              <Button
                compact
                tone={connGatewayEnabled ? "primary" : "secondary"}
                label={connGatewayEnabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() => setConnGatewayEnabled(!connGatewayEnabled)}
              />
            </View>
          ) : null}
          {platform === "slack" ? (
            <TextInput
              defaultValue={connAppToken}
              onTextChanged={(event) => setConnAppToken(event.text)}
              placeholder={m(msg("Socket Mode App-Level Token (xapp-…, optional)"))}
              layout={{ minHeight: 34 }}
            />
          ) : null}
          {platform === "whatsapp" && connWhatsAppMode === "cloud" ? (
            <>
              <TextInput
                defaultValue={connPhoneId}
                onTextChanged={(event) => setConnPhoneId(event.text)}
                placeholder={m(msg("WhatsApp Phone Number ID"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={connVerifyToken}
                onTextChanged={(event) => setConnVerifyToken(event.text)}
                placeholder={m(msg("Webhook verify token"))}
                layout={{ minHeight: 34 }}
              />
            </>
          ) : null}
          {platform === "whatsapp" ? (
            <View layout={{ gap: 6 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Every Message"))}
                </Text>
                <Button
                  compact
                  tone={connEveryMessage ? "primary" : "secondary"}
                  label={connEveryMessage ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setConnEveryMessage(!connEveryMessage)}
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Read-Only"))}
                </Text>
                <Button
                  compact
                  tone={connReadOnly ? "primary" : "secondary"}
                  label={connReadOnly ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setConnReadOnly(!connReadOnly)}
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Status Reactions"))}
                </Text>
                <Button
                  compact
                  tone={connStatusReactions ? "primary" : "secondary"}
                  label={connStatusReactions ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setConnStatusReactions(!connStatusReactions)}
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Working Message"))}
                </Text>
                <Button
                  compact
                  tone={connWorkingMessage ? "primary" : "secondary"}
                  label={connWorkingMessage ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setConnWorkingMessage(!connWorkingMessage)}
                />
              </View>
            </View>
          ) : null}
          {platform !== "discord" && !isAddingTokenlessWhatsApp ? (
            <TextInput
              defaultValue={connSecret}
              onTextChanged={(event) => setConnSecret(event.text)}
              placeholder={m(msg("Webhook signing secret (optional)"))}
              layout={{ minHeight: 34 }}
            />
          ) : null}
          <TextInput
            defaultValue={connDefaultChat}
            onTextChanged={(event) => setConnDefaultChat(event.text)}
            placeholder={m(msg("Default chat / channel ID (optional)"))}
            layout={{ minHeight: 34 }}
          />
          {channels.length > 0 ? (
            <Button
              compact
              tone="secondary"
              label={`${m(msg("Channel"))}: ${channelLabel(connChannelId)}`}
              onPress={() => void pickChannel(connChannelId, setConnChannelId)}
            />
          ) : null}
          <TextInput
            defaultValue={connLocale}
            onTextChanged={(event) => setConnLocale(event.text)}
            placeholder={m(msg("Locale (optional, e.g. en, es, fr)"))}
            layout={{ minHeight: 34 }}
          />
          {bots.length > 0 ? (
            <Button
              compact
              tone="secondary"
              label={`${m(msg("Bot"))}: ${botLabel(connBotId)}`}
              onPress={() => void pickBot(connBotId, setConnBotId)}
            />
          ) : null}
          <Button
            compact
            tone="primary"
            disabled={busy || !connName.trim() || (!isAddingTokenlessWhatsApp && !connToken.trim())}
            label={m(msg("Connect"))}
            onPress={() => void handleConnectMessaging()}
          />
        </View>
      ) : null}

      {editing ? (
        <View key={`edit-${editing.id}-${formKey}`} layout={{ gap: 8 }}>
          <Text color={theme.foreground} fontSize={13}>
            {`${m(msg("Edit channel"))} (${editing.platform})`}
          </Text>
          <TextInput
            defaultValue={editName}
            onTextChanged={(event) => setEditName(event.text)}
            placeholder={m(msg("Connection name"))}
            layout={{ minHeight: 34 }}
          />
          {editing.platform === "whatsapp" ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                compact
                tone={editWhatsAppMode === "personal" ? "primary" : "secondary"}
                label={m(msg("Personal (QR Pairing)"))}
                onPress={() => setEditWhatsAppMode("personal")}
              />
              <Button
                compact
                tone={editWhatsAppMode === "cloud" ? "primary" : "secondary"}
                label={m(msg("Cloud API"))}
                onPress={() => setEditWhatsAppMode("cloud")}
              />
            </View>
          ) : null}
          {!(
            editing.platform === "whatsapp-agent" ||
            (editing.platform === "whatsapp" && editWhatsAppMode === "personal")
          ) ? (
            <TextInput
              defaultValue={editToken}
              onTextChanged={(event) => setEditToken(event.text)}
              placeholder={m(msg("New token (optional)"))}
              layout={{ minHeight: 34 }}
            />
          ) : null}
          {editing.platform === "discord" ? (
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Discord Gateway (WebSocket)"))}
              </Text>
              <Button
                compact
                tone={editGatewayEnabled ? "primary" : "secondary"}
                label={editGatewayEnabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() => setEditGatewayEnabled(!editGatewayEnabled)}
              />
            </View>
          ) : null}
          {editing.platform === "slack" ? (
            <>
              <TextInput
                defaultValue={editAppToken}
                onTextChanged={(event) => {
                  setEditAppToken(event.text);
                  if (event.text) setEditClearAppToken(false);
                }}
                placeholder={m(msg("Socket Mode App-Level Token (xapp-…, optional)"))}
                layout={{ minHeight: 34 }}
              />
              {editing.socketModeEnabled ? (
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <Text color={theme.foreground} fontSize={13}>
                    {m(msg("Disable Socket Mode"))}
                  </Text>
                  <Button
                    compact
                    tone={editClearAppToken ? "danger" : "secondary"}
                    label={editClearAppToken ? m(msg("Yes")) : m(msg("No"))}
                    onPress={() => setEditClearAppToken(!editClearAppToken)}
                  />
                </View>
              ) : null}
            </>
          ) : null}
          {editing.platform === "whatsapp" && editWhatsAppMode === "cloud" ? (
            <>
              <TextInput
                defaultValue={editPhoneId}
                onTextChanged={(event) => setEditPhoneId(event.text)}
                placeholder={m(msg("New Phone Number ID (optional)"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={editVerifyToken}
                onTextChanged={(event) => setEditVerifyToken(event.text)}
                placeholder={m(msg("New verify token (optional)"))}
                layout={{ minHeight: 34 }}
              />
            </>
          ) : null}
          {editing.platform === "whatsapp" ? (
            <View layout={{ gap: 6 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Every Message"))}
                </Text>
                <Button
                  compact
                  tone={editEveryMessage ? "primary" : "secondary"}
                  label={editEveryMessage ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setEditEveryMessage(!editEveryMessage)}
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Read-Only"))}
                </Text>
                <Button
                  compact
                  tone={editReadOnly ? "primary" : "secondary"}
                  label={editReadOnly ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setEditReadOnly(!editReadOnly)}
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Status Reactions"))}
                </Text>
                <Button
                  compact
                  tone={editStatusReactions ? "primary" : "secondary"}
                  label={editStatusReactions ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setEditStatusReactions(!editStatusReactions)}
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Working Message"))}
                </Text>
                <Button
                  compact
                  tone={editWorkingMessage ? "primary" : "secondary"}
                  label={editWorkingMessage ? m(msg("On")) : m(msg("Off"))}
                  onPress={() => setEditWorkingMessage(!editWorkingMessage)}
                />
              </View>
            </View>
          ) : null}
          {editing.platform !== "discord" &&
          editing.platform !== "whatsapp-agent" &&
          !(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
            <TextInput
              defaultValue={editSecret}
              onTextChanged={(event) => setEditSecret(event.text)}
              placeholder={m(msg("New signing secret (optional)"))}
              layout={{ minHeight: 34 }}
            />
          ) : null}
          <TextInput
            defaultValue={editLocale}
            onTextChanged={(event) => setEditLocale(event.text)}
            placeholder={m(msg("Locale (optional, e.g. en, es, fr)"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={editDefaultChat}
            onTextChanged={(event) => setEditDefaultChat(event.text)}
            placeholder={m(msg("Default chat / channel ID (optional)"))}
            layout={{ minHeight: 34 }}
          />
          {channels.length > 0 ? (
            <Button
              compact
              tone="secondary"
              label={`${m(msg("Channel"))}: ${channelLabel(editChannelId)}`}
              onPress={() => void pickChannel(editChannelId, setEditChannelId)}
            />
          ) : null}
          {bots.length > 0 ? (
            <Button
              compact
              tone="secondary"
              label={`${m(msg("Bot"))}: ${botLabel(editBotId)}`}
              onPress={() => void pickBot(editBotId, setEditBotId)}
            />
          ) : null}
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="primary"
              disabled={busy || !editName.trim()}
              label={m(msg("Save"))}
              onPress={() => void handleSaveEdit()}
            />
            <Button
              compact
              tone="secondary"
              label={m(msg("Cancel"))}
              onPress={() => setEditing(null)}
            />
          </View>
        </View>
      ) : null}

      {testTarget ? (
        <View key={`test-${testTarget.id}-${formKey}`} layout={{ gap: 8 }}>
          <Text color={theme.foreground} fontSize={13}>
            {`${m(msg("Send test message"))}: ${testTarget.name}`}
          </Text>
          <TextInput
            defaultValue={testPlaceId}
            onTextChanged={(event) => setTestPlaceId(event.text)}
            placeholder={m(msg("Chat / channel / recipient ID"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={testText}
            onTextChanged={(event) => setTestText(event.text)}
            placeholder={m(msg("Message text"))}
            layout={{ minHeight: 34 }}
          />
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="primary"
              disabled={busy || !testText.trim()}
              label={m(msg("Send"))}
              onPress={() => void handleSendTest()}
            />
            <Button
              compact
              tone="secondary"
              label={m(msg("Cancel"))}
              onPress={() => setTestTarget(null)}
            />
          </View>
        </View>
      ) : null}

      {AsyncResult.isSuccess(messaging) ? (
        messaging.value.connections.length === 0 ? (
          <Text color={theme.secondary} fontSize={13}>
            {m(msg("No external messaging bots connected yet."))}
          </Text>
        ) : (
          messaging.value.connections.map((conn) => {
            const live = liveStatusText(conn);
            return (
              <View key={conn.id} layout={{ gap: 6 }}>
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text color={theme.foreground} fontSize={15}>
                      {conn.name}
                    </Text>
                    <Text color={theme.secondary} fontSize={12}>
                      {[conn.platform, conn.accountLabel ?? conn.state, live, conn.locale]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                  <Button
                    compact
                    tone={conn.enabled ? "primary" : "secondary"}
                    disabled={!canMessaging}
                    label={conn.enabled ? m(msg("On")) : m(msg("Off"))}
                    onPress={() =>
                      void runAtomCommand(
                        appAtomRegistry,
                        serverEnvironment.openbotMessagingAction,
                        {
                          environmentId,
                          input: { _tag: "update", id: conn.id, enabled: !conn.enabled },
                        },
                      )
                    }
                  />
                </View>
                {(conn.platform === "whatsapp" && conn.whatsappMode === "personal") ||
                conn.platform === "whatsapp-agent" ? (
                  <View
                    layout={{ gap: 6, padding: 10 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    {conn.whatsappStatus === "connected" ||
                    conn.whatsappStatus === "connecting" ||
                    conn.whatsappStatus === "reconnecting" ||
                    conn.whatsappAgentStatus === "connected" ? (
                      <Button
                        compact
                        tone="secondary"
                        disabled={!canMessaging || busy}
                        label={m(msg("Disconnect session"))}
                        onPress={() => void handleStopWhatsAppPairing(conn)}
                      />
                    ) : (
                      <View layout={{ gap: 6 }}>
                        <TextInput
                          defaultValue={pairingPhones[conn.id] ?? ""}
                          onTextChanged={(event) =>
                            setPairingPhones((prev) => ({ ...prev, [conn.id]: event.text }))
                          }
                          placeholder={m(msg("Phone number for pairing code (optional)"))}
                          layout={{ minHeight: 34 }}
                        />
                        <Button
                          compact
                          tone="primary"
                          disabled={!canMessaging || busy}
                          label={m(msg("Start Pairing"))}
                          onPress={() => void handleStartWhatsAppPairing(conn)}
                        />
                      </View>
                    )}
                    {conn.whatsappPairingCode ? (
                      <View
                        layout={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: 10,
                        }}
                        style={{ background: theme.subtle, cornerRadius: 10 }}
                      >
                        <View layout={{ flex: 1, gap: 2 }}>
                          <Text color={theme.secondary} fontSize={12}>
                            {m(msg("Pairing code"))}
                          </Text>
                          <Text color={theme.foreground} fontSize={16} fontWeight="semibold">
                            {conn.whatsappPairingCode}
                          </Text>
                        </View>
                        <Button
                          compact
                          tone="secondary"
                          label={m(msg("Copy"))}
                          onPress={() => {
                            if (!conn.whatsappPairingCode) return;
                            copyText(conn.whatsappPairingCode);
                            void alert(m(msg("Pairing code copied")), conn.whatsappPairingCode);
                          }}
                        />
                      </View>
                    ) : null}
                    {conn.whatsappQr ? (
                      <View
                        layout={{ alignItems: "center", gap: 8, padding: 12 }}
                        style={{ background: theme.subtle, cornerRadius: 12 }}
                      >
                        <OpenBotQrCode value={conn.whatsappQr} size={200} />
                        <Text
                          color={theme.secondary}
                          fontSize={12}
                          textAlign="center"
                          numberOfLines={0}
                        >
                          {m(
                            msg(
                              "Open WhatsApp on your phone → Linked Devices → Link a Device, then scan this QR code.",
                            ),
                          )}
                        </Text>
                        <Button
                          compact
                          tone="secondary"
                          label={m(msg("Copy QR payload"))}
                          onPress={() => {
                            if (!conn.whatsappQr) return;
                            copyText(conn.whatsappQr);
                            void alert(
                              m(msg("QR payload copied")),
                              m(msg("You can paste this payload into another device if needed.")),
                            );
                          }}
                        />
                      </View>
                    ) : null}
                    {canMessaging ? (
                      <View
                        layout={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <Text color={theme.foreground} fontSize={12} layout={{ flex: 1 }}>
                          {m(msg("Use personal number (own number)"))}
                        </Text>
                        <Button
                          compact
                          tone={conn.whatsappOwnNumber ? "primary" : "secondary"}
                          disabled={busy}
                          label={conn.whatsappOwnNumber ? m(msg("On")) : m(msg("Off"))}
                          onPress={() =>
                            void runAtomCommand(
                              appAtomRegistry,
                              serverEnvironment.openbotMessagingAction,
                              {
                                environmentId,
                                input: {
                                  _tag: "whatsappSetOwnNumber",
                                  connectionId: conn.id,
                                  ownNumber: !conn.whatsappOwnNumber,
                                },
                              },
                            )
                          }
                        />
                      </View>
                    ) : null}
                    {(conn.whatsappPendingRequests ?? []).length > 0 ? (
                      <View layout={{ gap: 6 }}>
                        <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                          {m(msg("Pending pairing requests"))}
                        </Text>
                        {(conn.whatsappPendingRequests ?? []).map((req) => (
                          <View
                            key={req.code}
                            layout={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <View layout={{ flex: 1 }}>
                              <Text color={theme.foreground} fontSize={12} numberOfLines={1}>
                                {`${req.name || req.senderId} (${req.code})`}
                              </Text>
                              <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                                {req.senderId}
                              </Text>
                            </View>
                            {canMessaging ? (
                              <View layout={{ flexDirection: "row", gap: 6 }}>
                                <Button
                                  compact
                                  tone="primary"
                                  disabled={busy}
                                  label={m(msg("Approve"))}
                                  onPress={() =>
                                    void handleAnswerWhatsAppRequest(conn.id, req.code, true)
                                  }
                                />
                                <Button
                                  compact
                                  tone="danger"
                                  disabled={busy}
                                  label={m(msg("Deny"))}
                                  onPress={() =>
                                    void handleAnswerWhatsAppRequest(conn.id, req.code, false)
                                  }
                                />
                              </View>
                            ) : null}
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {expandedManageId === conn.id &&
                (conn.platform === "whatsapp" || conn.platform === "whatsapp-agent") ? (
                  <View
                    key={`wa-access-${conn.id}-${formKey}`}
                    layout={{ gap: 8, padding: 10 }}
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
                      <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                        {m(msg("WhatsApp History"))}
                      </Text>
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Load history"))}
                        onPress={() => {
                          setBusy(true);
                          void runAtomCommand(
                            appAtomRegistry,
                            serverEnvironment.openbotMessagingAction,
                            {
                              environmentId,
                              input: {
                                _tag: "whatsappListHistory",
                                connectionId: conn.id,
                                limit: 20,
                              },
                            },
                          ).then((res) => {
                            setBusy(false);
                            if (res._tag === "Success" && res.value._tag === "whatsappHistory") {
                              const historyMessages = res.value.messages;
                              setWaHistory((prev) => ({ ...prev, [conn.id]: historyMessages }));
                            } else if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("WhatsApp History")), res, m);
                            }
                          });
                        }}
                      />
                    </View>
                    {(waHistory[conn.id] ?? []).length > 0 ? (
                      <View layout={{ gap: 6 }}>
                        {(waHistory[conn.id] ?? []).slice(0, 15).map((entry) => (
                          <View key={entry.id} layout={{ gap: 2 }}>
                            <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                              {`${entry.authorName || entry.authorId} (${entry.direction})`}
                            </Text>
                            <Text color={theme.secondary} fontSize={11} numberOfLines={3}>
                              {entry.text}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                    <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                      {m(msg("Allowed senders & groups"))}
                    </Text>
                    {(conn.whatsappAllowedSenders ?? []).length === 0 ? (
                      <Text color={theme.secondary} fontSize={12}>
                        {m(msg("No allowed senders added yet."))}
                      </Text>
                    ) : (
                      (conn.whatsappAllowedSenders ?? []).map((sender) => (
                        <View key={sender.id} layout={{ gap: 6 }}>
                          <View
                            layout={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <View layout={{ flex: 1 }}>
                              <Text color={theme.foreground} fontSize={12} numberOfLines={1}>
                                {`${sender.name || sender.id} (${sender.kind})`}
                              </Text>
                              <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                                {sender.id}
                              </Text>
                            </View>
                            {canMessaging ? (
                              <Button
                                compact
                                tone="danger"
                                disabled={busy}
                                label={m(msg("Remove"))}
                                onPress={() =>
                                  void runAtomCommand(
                                    appAtomRegistry,
                                    serverEnvironment.openbotMessagingAction,
                                    {
                                      environmentId,
                                      input: {
                                        _tag: "whatsappRemoveSender",
                                        connectionId: conn.id,
                                        senderId: sender.id,
                                      },
                                    },
                                  )
                                }
                              />
                            ) : null}
                          </View>
                          {canMessaging ? (
                            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              <Button
                                compact
                                tone={sender.readOnly ? "primary" : "secondary"}
                                disabled={busy}
                                label={
                                  sender.readOnly
                                    ? m(msg("Read-only: On"))
                                    : m(msg("Read-only: Off"))
                                }
                                onPress={() =>
                                  void runAtomCommand(
                                    appAtomRegistry,
                                    serverEnvironment.openbotMessagingAction,
                                    {
                                      environmentId,
                                      input: {
                                        _tag: "whatsappSetSenderReadOnly",
                                        connectionId: conn.id,
                                        senderId: sender.id,
                                        readOnly: !sender.readOnly,
                                      },
                                    },
                                  )
                                }
                              />
                              {sender.kind === "group" ? (
                                <Button
                                  compact
                                  tone={sender.everyMessage ? "primary" : "secondary"}
                                  disabled={busy}
                                  label={
                                    sender.everyMessage
                                      ? m(msg("Every message: On"))
                                      : m(msg("Every message: Off"))
                                  }
                                  onPress={() =>
                                    void runAtomCommand(
                                      appAtomRegistry,
                                      serverEnvironment.openbotMessagingAction,
                                      {
                                        environmentId,
                                        input: {
                                          _tag: "whatsappSetGroupEveryMessage",
                                          connectionId: conn.id,
                                          groupId: sender.id,
                                          everyMessage: !sender.everyMessage,
                                        },
                                      },
                                    )
                                  }
                                />
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                      ))
                    )}
                    {canMessaging ? (
                      <View layout={{ gap: 6 }}>
                        <View layout={{ flexDirection: "row", gap: 6 }}>
                          {(["contact", "group"] as const).map((kind) => {
                            const currentDraft = senderDrafts[conn.id] ?? {
                              id: "",
                              name: "",
                              kind: "contact" as const,
                            };
                            return (
                              <Button
                                key={kind}
                                compact
                                tone={currentDraft.kind === kind ? "primary" : "secondary"}
                                label={kind === "contact" ? m(msg("Contact")) : m(msg("Group"))}
                                onPress={() =>
                                  setSenderDrafts((prev) => ({
                                    ...prev,
                                    [conn.id]: { ...currentDraft, kind },
                                  }))
                                }
                              />
                            );
                          })}
                        </View>
                        <TextInput
                          defaultValue={senderDrafts[conn.id]?.id ?? ""}
                          onTextChanged={(event) =>
                            setSenderDrafts((prev) => ({
                              ...prev,
                              [conn.id]: {
                                ...(prev[conn.id] ?? { id: "", name: "", kind: "contact" }),
                                id: event.text,
                              },
                            }))
                          }
                          placeholder={m(msg("Sender phone / JID or group ID"))}
                          layout={{ minHeight: 34 }}
                        />
                        <TextInput
                          defaultValue={senderDrafts[conn.id]?.name ?? ""}
                          onTextChanged={(event) =>
                            setSenderDrafts((prev) => ({
                              ...prev,
                              [conn.id]: {
                                ...(prev[conn.id] ?? { id: "", name: "", kind: "contact" }),
                                name: event.text,
                              },
                            }))
                          }
                          placeholder={m(msg("Display name (optional)"))}
                          layout={{ minHeight: 34 }}
                        />
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          <Button
                            compact
                            tone="primary"
                            disabled={busy || !senderDrafts[conn.id]?.id.trim()}
                            label={m(msg("Add sender"))}
                            onPress={() => {
                              const draft = senderDrafts[conn.id];
                              if (draft) void handleAddWhatsAppSender(conn.id, draft);
                            }}
                          />
                          <Button
                            compact
                            tone="secondary"
                            disabled={busy}
                            label={m(msg("Load groups"))}
                            onPress={() => void handleListWhatsAppGroups(conn.id)}
                          />
                        </View>
                        {(waGroups[conn.id] ?? []).map((group) => (
                          <View
                            key={group.id}
                            layout={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <Text
                              color={theme.foreground}
                              fontSize={12}
                              numberOfLines={1}
                              layout={{ flex: 1 }}
                            >
                              {group.name || group.id}
                            </Text>
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Allow"))}
                              onPress={() =>
                                void handleAddWhatsAppSender(conn.id, {
                                  id: group.id,
                                  name: group.name,
                                  kind: "group",
                                })
                              }
                            />
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {expandedManageId === conn.id && conn.platform === "discord" ? (
                  <View
                    layout={{ gap: 8, padding: 10 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <View
                      layout={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                        {m(msg("Discord role allowlist"))}
                      </Text>
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Load roles"))}
                        onPress={() => void handleListDiscordRoles(conn.id)}
                      />
                    </View>
                    {(conn.discordAllowedRoles ?? []).length === 0 ? (
                      <Text color={theme.secondary} fontSize={12}>
                        {m(msg("All server members allowed (no role filter)."))}
                      </Text>
                    ) : (
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {(conn.discordAllowedRoles ?? []).map((role) => (
                          <Button
                            key={role.id}
                            compact
                            tone="primary"
                            disabled={!canMessaging || busy}
                            label={`@${role.name} ×`}
                            onPress={() => void handleToggleDiscordRole(conn, role)}
                          />
                        ))}
                      </View>
                    )}
                    {(discordRoles[conn.id] ?? []).length > 0 ? (
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {(discordRoles[conn.id] ?? []).map((role) => {
                          const allowed = (conn.discordAllowedRoles ?? []).some(
                            (entry) => entry.id === role.id,
                          );
                          return (
                            <Button
                              key={role.id}
                              compact
                              tone={allowed ? "primary" : "secondary"}
                              disabled={!canMessaging || busy}
                              label={`@${role.name}`}
                              onPress={() => void handleToggleDiscordRole(conn, role)}
                            />
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                ) : null}
                {statusTextsConnId === conn.id && canMessaging ? (
                  <View
                    key={`status-texts-${conn.id}-${statusTextsRev}`}
                    layout={{ gap: 6, padding: 10 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                      {m(msg("Custom status messages"))}
                    </Text>
                    {OPENBOT_MESSAGING_STATUS_KEYS.map((key) => (
                      <View key={key} layout={{ gap: 2 }}>
                        <Text color={theme.secondary} fontSize={11}>
                          {statusKeyLabel(key)}
                        </Text>
                        <TextInput
                          defaultValue={statusTextsDraft[key] ?? ""}
                          placeholder={statusTextsDefaults?.[key] ?? ""}
                          onTextChanged={(event) =>
                            setStatusTextsDraft((prev) => ({ ...prev, [key]: event.text }))
                          }
                          layout={{ minHeight: 32 }}
                        />
                      </View>
                    ))}
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Button
                        compact
                        tone="primary"
                        disabled={busy}
                        label={m(msg("Save status messages"))}
                        onPress={() => void handleSaveStatusTexts(conn.id, statusTextsDraft)}
                      />
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Reset defaults"))}
                        onPress={() =>
                          void handleSaveStatusTexts(conn.id, {
                            working: "",
                            queued: "",
                            busy: "",
                            delegated: "",
                            stopped: "",
                            failed: "",
                            noAnswer: "",
                          })
                        }
                      />
                      <Button
                        compact
                        tone="secondary"
                        label={m(msg("Close"))}
                        onPress={() => setStatusTextsConnId(null)}
                      />
                    </View>
                  </View>
                ) : null}
                {(conn.platform === "whatsapp" || conn.platform === "whatsapp-agent") &&
                canMessaging
                  ? (() => {
                      const waFail = waFailureDrafts[conn.id] ?? {
                        privateGroups: conn.whatsappFailureNotices?.privateGroups ?? false,
                        language: conn.whatsappFailureNotices?.language ?? "",
                      };
                      return (
                        <View
                          layout={{ gap: 6, padding: 10 }}
                          style={{ background: theme.subtle, cornerRadius: 10 }}
                        >
                          <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                            {m(msg("WhatsApp failure notices"))}
                          </Text>
                          <View
                            layout={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <Text color={theme.foreground} fontSize={12} layout={{ flex: 1 }}>
                              {m(msg("Send failure notices in private groups"))}
                            </Text>
                            <Button
                              compact
                              tone={waFail.privateGroups ? "primary" : "secondary"}
                              disabled={busy}
                              label={waFail.privateGroups ? m(msg("On")) : m(msg("Off"))}
                              onPress={() => {
                                const nextPrivate = !waFail.privateGroups;
                                setWaFailureDrafts((prev) => ({
                                  ...prev,
                                  [conn.id]: { ...waFail, privateGroups: nextPrivate },
                                }));
                                void handleSaveWhatsAppFailureNotices(
                                  conn.id,
                                  nextPrivate,
                                  waFail.language,
                                );
                              }}
                            />
                          </View>
                          <View layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                            <TextInput
                              defaultValue={waFail.language}
                              placeholder={m(msg("Notice language (e.g. en, es)"))}
                              onTextChanged={(event) =>
                                setWaFailureDrafts((prev) => ({
                                  ...prev,
                                  [conn.id]: { ...waFail, language: event.text },
                                }))
                              }
                              layout={{ flex: 1, minHeight: 32 }}
                            />
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Save"))}
                              onPress={() =>
                                void handleSaveWhatsAppFailureNotices(
                                  conn.id,
                                  waFail.privateGroups,
                                  waFail.language,
                                )
                              }
                            />
                          </View>
                        </View>
                      );
                    })()
                  : null}
                {canMessaging ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Edit"))}
                      onPress={() => startEdit(conn)}
                    />
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={
                        statusTextsConnId === conn.id
                          ? m(msg("Hide status texts"))
                          : m(msg("Status texts"))
                      }
                      onPress={() => void handleOpenStatusTexts(conn)}
                    />
                    {conn.platform === "whatsapp" ||
                    conn.platform === "whatsapp-agent" ||
                    conn.platform === "discord" ? (
                      <Button
                        compact
                        tone="secondary"
                        label={
                          expandedManageId === conn.id ? m(msg("Hide access")) : m(msg("Access"))
                        }
                        onPress={() =>
                          setExpandedManageId((prev) => (prev === conn.id ? null : conn.id))
                        }
                      />
                    ) : null}
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("Create Orchestrator Bot"))}
                      onPress={() => void handleCreateOrchestrator(conn)}
                    />
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Test"))}
                      onPress={() => {
                        setTestTarget(conn);
                        setTestPlaceId(conn.defaultChatId ?? "");
                        setTestText("");
                        setAdding(false);
                        setEditing(null);
                        setFormKey((k) => k + 1);
                      }}
                    />
                    <Button
                      compact
                      tone="danger"
                      label={m(msg("Delete"))}
                      onPress={() => void handleDelete(conn)}
                    />
                  </View>
                ) : null}
              </View>
            );
          })
        )
      ) : (
        <Text color={theme.secondary} fontSize={13}>
          {m(msg("Loading…"))}
        </Text>
      )}
    </View>
  );
}
