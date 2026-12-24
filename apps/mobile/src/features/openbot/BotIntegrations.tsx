import { useAtomValue } from "@effect/atom-react";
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
  type OpenBotWhatsAppGroup,
  type OpenBotWhatsAppMode,
} from "@t3tools/contracts/openbotIntegrations";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useHardwareBack } from "../../lib/backHandler";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { BotGoogleAppsPanel } from "./BotGoogleApps";
import { BotOutlookPanel } from "./BotOutlook";
import { OpenBotQrCode } from "./OpenBotQrCode";
import { reportOpenBotFailure } from "./openbotHelpers";

type IntegrationsView =
  | null
  | { readonly kind: "github" }
  | { readonly kind: "googleApps" }
  | { readonly kind: "outlook" }
  | { readonly kind: "connect" }
  | { readonly kind: "connection"; readonly id: string };

const STATUS_TEXT_LABELS: Readonly<Record<OpenBotMessagingStatusKey, string>> = {
  working: msg("Working"),
  queued: msg("Queued"),
  busy: msg("Busy"),
  delegated: msg("Delegated"),
  stopped: msg("Stopped"),
  failed: msg("Failed"),
  noAnswer: msg("No answer"),
};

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
  return <IntegrationsContent environmentId={environmentId} />;
}

function IntegrationsBackBar({
  label,
  onPress,
}: {
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="flex-row items-center gap-1.5 self-start py-1 active:opacity-70"
    >
      <SymbolView
        name="chevron.left"
        size={15}
        tintColorClassName="accent-primary-text"
        weight="semibold"
      />
      <Text className="font-t3-medium text-sm text-primary-text">{label}</Text>
    </Pressable>
  );
}

function IntegrationsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const github = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const googleApps = useAtomValue(
    serverEnvironment.openbotGoogleApps({ environmentId, input: {} }),
  );
  const outlook = useAtomValue(serverEnvironment.openbotOutlook({ environmentId, input: {} }));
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
  const runGitHub = useAtomCommand(serverEnvironment.openbotGitHubAction, { reportFailure: false });
  const runMessaging = useAtomCommand(serverEnvironment.openbotMessagingAction, {
    reportFailure: false,
  });

  const [activeView, setActiveView] = useState<IntegrationsView>(null);
  const [ghToken, setGhToken] = useState("");
  const [ghWebhookSecret, setGhWebhookSecret] = useState("");
  const [ghAddToken, setGhAddToken] = useState("");
  const [ghAddMakeDefault, setGhAddMakeDefault] = useState(false);
  const [selectedRepoBotId, setSelectedRepoBotId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
  const [editDefaultChat, setEditDefaultChat] = useState("");
  const [editLocale, setEditLocale] = useState("");
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");
  const [statusTextsDrafts, setStatusTextsDrafts] = useState<
    Record<string, Partial<OpenBotMessagingStatusTexts>>
  >({});
  const [statusDefaultsByConn, setStatusDefaultsByConn] = useState<
    Record<string, OpenBotMessagingStatusTexts>
  >({});
  const [waFailureLangDrafts, setWaFailureLangDrafts] = useState<Record<string, string>>({});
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

  const [testTarget, setTestTarget] = useState<OpenBotMessagingConnection | null>(null);
  const [testPlaceId, setTestPlaceId] = useState("");
  const [testText, setTestText] = useState("");

  useHardwareBack(activeView !== null, () => {
    if (selectedRepoBotId !== null) {
      setSelectedRepoBotId(null);
      return true;
    }
    if (editing !== null) {
      setEditing(null);
      return true;
    }
    if (testTarget !== null) {
      setTestTarget(null);
      return true;
    }
    setActiveView(null);
    return true;
  });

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

  const pickChannel = (onPick: (id: string) => void) => {
    void Dialog.choose(m(msg("Target OpenBot channel")), [
      { text: m(msg("None")), onPress: () => onPick("") },
      ...channels.map((ch) => ({ text: `#${ch.name}`, onPress: () => onPick(ch.id) })),
    ]);
  };

  const pickBot = (onPick: (id: string) => void) => {
    void Dialog.choose(m(msg("Default recipient bot")), [
      { text: m(msg("None")), onPress: () => onPick("") },
      ...bots.map((bot) => ({ text: bot.name, onPress: () => onPick(bot.id) })),
    ]);
  };

  const connectGitHub = async () => {
    if (!ghToken.trim()) return;
    const res = await runGitHub({
      environmentId,
      input: {
        _tag: "connect",
        token: ghToken.trim(),
        ...(ghWebhookSecret.trim() ? { webhookSecret: ghWebhookSecret.trim() } : {}),
      },
    });
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res);
    setGhToken("");
    setGhWebhookSecret("");
  };

  const addGitHubAccount = async () => {
    if (!ghAddToken.trim()) return;
    setBusy(true);
    const res = await runGitHub({
      environmentId,
      input: {
        _tag: "addAccount",
        token: ghAddToken.trim(),
        makeDefault: ghAddMakeDefault,
      },
    }).finally(() => setBusy(false));
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res);
    setGhAddToken("");
    setGhAddMakeDefault(false);
  };

  const saveGitHubWebhookSecret = async () => {
    setBusy(true);
    const res = await runGitHub({
      environmentId,
      input: { _tag: "setWebhookSecret", secret: ghWebhookSecret.trim() },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res);
    setGhWebhookSecret("");
    Dialog.alert(m(msg("GitHub")), m(msg("Webhook secret updated")));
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
  };

  const handleConnectMessaging = async () => {
    if (!connName.trim() || (!isAddingTokenlessWhatsApp && !connToken.trim())) return;
    setBusy(true);
    const res = await runMessaging({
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
        ...(connChannelId ? { channelId: connChannelId } : {}),
        ...(connBotId ? { botId: connBotId } : {}),
      },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("External messaging")), res);
    setActiveView(null);
    resetCreateForm();
  };

  const startEdit = (conn: OpenBotMessagingConnection) => {
    setEditing(conn);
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
    setEditDefaultChat(conn.defaultChatId ?? "");
    setEditLocale(conn.locale ?? "");
    setEditChannelId(conn.channelId ?? "");
    setEditBotId(conn.botId ?? "");
  };

  const handleSaveEdit = async () => {
    if (!editing || !editName.trim()) return;
    setBusy(true);
    const res = await runMessaging({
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
        defaultChatId: editDefaultChat.trim() || null,
        locale: editLocale.trim() || null,
        channelId: editChannelId || null,
        botId: editBotId || null,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("External messaging")), res);
    setEditing(null);
  };

  const handleStartWhatsAppPairing = async (conn: OpenBotMessagingConnection) => {
    const phone = pairingPhones[conn.id]?.trim() ?? "";
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "whatsappStartPairing",
        connectionId: conn.id,
        ...(phone ? { phoneNumber: phone } : {}),
      },
    });
    setBusy(false);
    if (res._tag !== "Success") reportOpenBotFailure(m(msg("WhatsApp pairing")), res);
  };

  const handleStopWhatsAppPairing = async (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "whatsappStopPairing",
        connectionId: conn.id,
      },
    });
    setBusy(false);
    if (res._tag !== "Success") reportOpenBotFailure(m(msg("WhatsApp pairing")), res);
  };

  const handleDelete = (conn: OpenBotMessagingConnection) => {
    void Dialog.confirm({
      title: m(msg("Disconnect channel")),
      message: conn.name,
      confirmText: m(msg("Disconnect")),
      destructive: true,
      onConfirm: () => {
        void runMessaging({
          environmentId,
          input: { _tag: "disconnect", id: conn.id },
        }).then((res) => {
          if (res._tag !== "Success") reportOpenBotFailure(m(msg("External messaging")), res);
          else {
            if (editing?.id === conn.id) setEditing(null);
            if (testTarget?.id === conn.id) setTestTarget(null);
            setActiveView(null);
          }
        });
      },
    });
  };

  const handleSendTest = async () => {
    if (!testTarget || !testText.trim()) return;
    const placeId = testPlaceId.trim() || testTarget.defaultChatId || "";
    if (!placeId) return;
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "send",
        connectionId: testTarget.id,
        placeId,
        text: testText.trim(),
      },
    });
    setBusy(false);
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("External messaging")), res);
    setTestTarget(null);
    setTestText("");
    Dialog.alert(m(msg("External messaging")), m(msg("Message sent")));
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
    const res = await runMessaging({
      environmentId,
      input: { _tag: "addPlatformOrchestrator", connectionId: conn.id },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Create Orchestrator Bot")), res);
      return;
    }
    if (res.value._tag === "orchestratorAdded") {
      Dialog.alert(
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
    const res = await runMessaging({
      environmentId,
      input: { _tag: "whatsappAnswerRequest", connectionId, code, approve },
    });
    setBusy(false);
    if (res._tag !== "Success") reportOpenBotFailure(m(msg("WhatsApp pairing")), res);
  };

  const handleAddWhatsAppSender = async (
    connectionId: string,
    sender: { id: string; name: string; kind: "contact" | "group" },
  ) => {
    const id = sender.id.trim();
    if (!id) return;
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "whatsappAddSender",
        connectionId,
        sender: { id, kind: sender.kind, name: sender.name.trim() || id },
      },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Allowed senders")), res);
      return;
    }
    setSenderDrafts((prev) => ({
      ...prev,
      [connectionId]: { id: "", name: "", kind: sender.kind },
    }));
  };

  const handleListWhatsAppGroups = async (connectionId: string) => {
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: { _tag: "whatsappListGroups", connectionId },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("WhatsApp groups")), res);
      return;
    }
    if (res.value._tag === "whatsappGroups") {
      const groups = res.value.groups;
      setWaGroups((prev) => ({ ...prev, [connectionId]: groups }));
    }
  };

  const handleListDiscordRoles = async (connectionId: string) => {
    setBusy(true);
    const res = await runMessaging({
      environmentId,
      input: { _tag: "discordListRoles", connectionId },
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Discord roles")), res);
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
    const res = await runMessaging({
      environmentId,
      input: { _tag: "discordSetAccess", connectionId: conn.id, allowedRoles: next },
    });
    setBusy(false);
    if (res._tag !== "Success") reportOpenBotFailure(m(msg("Discord roles")), res);
  };

  const connections = AsyncResult.isSuccess(messaging) ? messaging.value.connections : [];
  const githubDetail = !AsyncResult.isSuccess(github)
    ? m(msg("Loading…"))
    : github.value.connected
      ? github.value.state === "expired"
        ? m(msg("Expired"))
        : `@${github.value.login}`
      : github.value.state === "pending"
        ? m(msg("Pending"))
        : m(msg("Not connected"));

  const githubDescription =
    AsyncResult.isSuccess(github) && github.value.connected
      ? `${github.value.repositories.length} ${m(msg("repositories"))} · ${
          github.value.webhookSecretSet ? m(msg("Webhook secret set")) : m(msg("No webhook secret"))
        }`
      : m(msg("Repositories, webhooks & MCP"));

  const googleAppsDetail = !AsyncResult.isSuccess(googleApps)
    ? m(msg("Loading…"))
    : googleApps.value.stopCard
      ? m(msg("Limit reached"))
      : googleApps.value.accounts.length > 0
        ? m(msg`${{ count: googleApps.value.accounts.length }} connected`)
        : m(msg("Not connected"));

  const googleAppsDescription =
    AsyncResult.isSuccess(googleApps) && googleApps.value.accounts.length > 0
      ? m(
          msg`Today: ${{ used: googleApps.value.usage.dailyUsed }}/${{ limit: googleApps.value.usage.dailyLimit }} calls`,
        )
      : m(msg("Gmail, Calendar & Drive"));

  const outlookDetail = !AsyncResult.isSuccess(outlook)
    ? m(msg("Loading…"))
    : outlook.value.pendingSendConfirmations.length > 0
      ? m(msg`${{ count: outlook.value.pendingSendConfirmations.length }} pending`)
      : outlook.value.accounts.length > 0
        ? m(msg`${{ count: outlook.value.accounts.length }} connected`)
        : m(msg("Not connected"));

  const outlookDescription =
    AsyncResult.isSuccess(outlook) && outlook.value.accounts.length > 0
      ? outlook.value.accounts.map((acc) => acc.email).join(", ")
      : m(msg("Outlook Mail & Calendar"));

  if (activeView === null) {
    return (
      <View className="gap-5">
        <SettingsSection title={m(msg("Connectors"))}>
          <ListRow
            icon="chevron.left.forwardslash.chevron.right"
            label={m(msg("GitHub"))}
            description={githubDescription}
            detail={githubDetail}
            onPress={() => {
              setSelectedRepoBotId(null);
              setActiveView({ kind: "github" });
            }}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="globe"
            label={m(msg("Google Apps"))}
            description={googleAppsDescription}
            detail={googleAppsDetail}
            onPress={() => setActiveView({ kind: "googleApps" })}
          />
          <View className="ml-4 h-px bg-border-subtle" />
          <ListRow
            icon="envelope.badge"
            label={m(msg("Outlook"))}
            description={outlookDescription}
            detail={outlookDetail}
            onPress={() => setActiveView({ kind: "outlook" })}
          />
        </SettingsSection>

        <SettingsSection title={m(msg("External messaging"))}>
          {!AsyncResult.isSuccess(messaging) ? (
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
            </View>
          ) : connections.length === 0 ? (
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {m(msg("No external messaging bots connected yet."))}
              </Text>
            </View>
          ) : (
            connections.map((conn, index) => {
              const live = liveStatusText(conn);
              return (
                <Fragment key={conn.id}>
                  {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                  <ListRow
                    icon="bubble.left.and.bubble.right"
                    label={conn.name}
                    description={[conn.platform, conn.accountLabel ?? conn.state, live]
                      .filter(Boolean)
                      .join(" · ")}
                    detail={conn.enabled ? m(msg("On")) : m(msg("Off"))}
                    onPress={() => {
                      setEditing(null);
                      setTestTarget(null);
                      setActiveView({ kind: "connection", id: conn.id });
                    }}
                  />
                </Fragment>
              );
            })
          )}
          {canMessaging ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <ListActionRow
                icon="plus"
                label={m(msg("Connect channel"))}
                onPress={() => {
                  setEditing(null);
                  setTestTarget(null);
                  setActiveView({ kind: "connect" });
                }}
              />
            </>
          ) : null}
        </SettingsSection>
      </View>
    );
  }

  if (activeView.kind === "googleApps") {
    return (
      <View className="gap-4">
        <IntegrationsBackBar label={m(msg("Integrations"))} onPress={() => setActiveView(null)} />
        <BotGoogleAppsPanel environmentId={environmentId} bots={bots} />
      </View>
    );
  }

  if (activeView.kind === "outlook") {
    return (
      <View className="gap-4">
        <IntegrationsBackBar label={m(msg("Integrations"))} onPress={() => setActiveView(null)} />
        <BotOutlookPanel environmentId={environmentId} />
      </View>
    );
  }

  if (activeView.kind === "github") {
    const selectedRepoBot =
      selectedRepoBotId !== null ? (bots.find((b) => b.id === selectedRepoBotId) ?? null) : null;

    if (
      selectedRepoBot !== null &&
      AsyncResult.isSuccess(github) &&
      github.value.connected &&
      canGitHub
    ) {
      const allowed = github.value.botRepos?.[selectedRepoBot.id] ?? [];
      return (
        <View className="gap-4">
          <IntegrationsBackBar
            label={m(msg("GitHub"))}
            onPress={() => setSelectedRepoBotId(null)}
          />
          <SettingsSection
            title={selectedRepoBot.name}
            footer={m(msg("Leave all unselected to allow access to all connected repositories."))}
          >
            {github.value.repositories.map((repo, index) => {
              const selected = allowed.includes(repo.fullName);
              return (
                <Fragment key={repo.fullName}>
                  {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                  <SettingsSwitchRow
                    label={repo.fullName}
                    value={selected}
                    disabled={busy}
                    onValueChange={() => {
                      const next = selected
                        ? allowed.filter((r) => r !== repo.fullName)
                        : [...allowed, repo.fullName];
                      void runGitHub({
                        environmentId,
                        input: {
                          _tag: "setAgentRepos",
                          agentId: selectedRepoBot.id,
                          repositories: next,
                        },
                      });
                    }}
                  />
                </Fragment>
              );
            })}
          </SettingsSection>
        </View>
      );
    }

    return (
      <View className="gap-4">
        <IntegrationsBackBar label={m(msg("Integrations"))} onPress={() => setActiveView(null)} />

        {!AsyncResult.isSuccess(github) ? (
          <SettingsSection title={m(msg("GitHub"))}>
            <View className="px-4 py-3">
              <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
            </View>
          </SettingsSection>
        ) : github.value.connected ? (
          <>
            <SettingsSection title={m(msg("GitHub"))}>
              <View className="gap-3 px-4 py-3">
                {github.value.state === "expired" ? (
                  <View className="gap-1.5 rounded-xl border border-danger/40 bg-danger/10 p-3">
                    <Text className="text-xs font-t3-medium text-foreground">
                      {m(
                        msg("GitHub authorization expired. Reconnect to resume triggers and MCP."),
                      )}
                    </Text>
                    <Button
                      size="compact"
                      tone="primary"
                      disabled={!canGitHub || busy}
                      label={m(msg("Reconnect with GitHub"))}
                      onPress={() =>
                        void runGitHub({ environmentId, input: { _tag: "startDeviceFlow" } })
                      }
                    />
                  </View>
                ) : null}
                <View className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1">
                    <Text className="text-sm font-t3-medium text-foreground">
                      @{github.value.login} ({github.value.repositories.length})
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {github.value.webhookSecretSet
                        ? `${m(msg("Webhook secret set"))} · ${github.value.webhookPath}`
                        : `${m(msg("No webhook secret"))} · ${github.value.webhookPath}`}
                    </Text>
                  </View>
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={!canGitHub}
                    label={m(msg("Disconnect"))}
                    onPress={() => void runGitHub({ environmentId, input: { _tag: "disconnect" } })}
                  />
                </View>
                {canGitHub ? (
                  <View className="flex-row items-center gap-2">
                    <TextInput
                      className="min-h-10 flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                      value={ghWebhookSecret}
                      onChangeText={setGhWebhookSecret}
                      secureTextEntry
                      placeholder={m(msg("GitHub webhook secret (leave blank to clear)"))}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("Save secret"))}
                      onPress={() => void saveGitHubWebhookSecret()}
                    />
                  </View>
                ) : null}
              </View>
            </SettingsSection>

            <SettingsSection
              title={m(
                msg`GitHub accounts (${{ count: (github.value.accounts ?? []).length }}/${{ max: OPENBOT_MAX_GITHUB_ACCOUNTS }})`,
              )}
            >
              <View className="gap-2.5 px-4 py-3">
                {(github.value.accounts ?? []).length > 0 ? (
                  (github.value.accounts ?? []).map((acc) => {
                    const isDefault = acc.isDefault || github.value.defaultLogin === acc.login;
                    return (
                      <View
                        key={acc.login}
                        className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text className="text-sm font-t3-medium text-foreground">
                            {`@${acc.login}${isDefault ? ` · ${m(msg("Default"))}` : ""}`}
                          </Text>
                          <Text className="text-xs text-foreground-muted">
                            {`${acc.state} · ${(acc.repositories ?? []).length}`}
                          </Text>
                        </View>
                        {canGitHub ? (
                          <View className="flex-row flex-wrap gap-1.5">
                            {!isDefault ? (
                              <Button
                                size="compact"
                                tone="primary"
                                disabled={busy}
                                label={m(msg("Set default"))}
                                onPress={() =>
                                  void runGitHub({
                                    environmentId,
                                    input: { _tag: "setDefaultAccount", login: acc.login },
                                  })
                                }
                              />
                            ) : null}
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Refresh"))}
                              onPress={() =>
                                void runGitHub({
                                  environmentId,
                                  input: { _tag: "refresh", login: acc.login },
                                })
                              }
                            />
                            <Button
                              size="compact"
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Remove"))}
                              onPress={() =>
                                void runGitHub({
                                  environmentId,
                                  input: { _tag: "removeAccount", login: acc.login },
                                })
                              }
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })
                ) : (
                  <Text className="text-xs text-foreground-muted">
                    {m(
                      msg`Default account: @${{ login: github.value.defaultLogin ?? github.value.login ?? "" }}`,
                    )}
                  </Text>
                )}

                {canGitHub && (github.value.accounts?.length ?? 0) < OPENBOT_MAX_GITHUB_ACCOUNTS ? (
                  <View className="gap-2 border-t border-border-subtle pt-2.5">
                    <Text className="text-xs font-t3-medium text-foreground">
                      {m(msg("Add another GitHub account"))}
                    </Text>
                    <TextInput
                      className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                      value={ghAddToken}
                      onChangeText={setGhAddToken}
                      secureTextEntry
                      placeholder={m(msg("Personal access token"))}
                    />
                    <SettingsSwitchRow
                      label={m(msg("Set as default account"))}
                      value={ghAddMakeDefault}
                      onValueChange={setGhAddMakeDefault}
                    />
                    <Button
                      size="compact"
                      tone="primary"
                      disabled={busy || !ghAddToken.trim()}
                      label={m(msg("Add account"))}
                      onPress={() => void addGitHubAccount()}
                    />
                  </View>
                ) : null}
              </View>
            </SettingsSection>

            {canGitHub && bots.length > 0 && github.value.repositories.length > 0 ? (
              <SettingsSection title={m(msg("Per-bot repository access"))}>
                {bots.map((bot, index) => {
                  const allowed = github.value.botRepos?.[bot.id] ?? [];
                  return (
                    <Fragment key={bot.id}>
                      {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                      <ListRow
                        icon="robot"
                        label={bot.name}
                        detail={allowed.length === 0 ? m(msg("All repos")) : String(allowed.length)}
                        onPress={() => setSelectedRepoBotId(bot.id)}
                      />
                    </Fragment>
                  );
                })}
              </SettingsSection>
            ) : null}
          </>
        ) : (
          <SettingsSection title={m(msg("Connect GitHub"))}>
            <View className="gap-3 px-4 py-3">
              {github.value.state === "pending" &&
              (github.value.userCode || github.value.verificationUri) ? (
                <View className="gap-2 rounded-xl border border-border-subtle p-3">
                  <Text className="text-xs font-t3-semibold text-foreground">
                    {m(msg("Complete GitHub device authorization"))}
                  </Text>
                  {github.value.userCode ? (
                    <View className="flex-row items-center gap-2">
                      <Text selectable className="text-sm font-t3-semibold text-foreground">
                        {github.value.userCode}
                      </Text>
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("Copy code"))}
                        onPress={() => void copyTextWithHaptic(github.value.userCode ?? "")}
                      />
                    </View>
                  ) : null}
                  <View className="flex-row flex-wrap gap-2">
                    {github.value.verificationUri ? (
                      <Button
                        size="compact"
                        tone="primary"
                        label={m(msg("Open GitHub verification"))}
                        onPress={() => void tryOpenWebLink(github.value.verificationUri!)}
                      />
                    ) : null}
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={!canGitHub || busy}
                      label={m(msg("Cancel"))}
                      onPress={() =>
                        void runGitHub({ environmentId, input: { _tag: "cancelDeviceFlow" } })
                      }
                    />
                  </View>
                </View>
              ) : (
                <Button
                  size="compact"
                  tone="primary"
                  disabled={!canGitHub || busy}
                  label={m(msg("Sign in with GitHub"))}
                  onPress={() =>
                    void runGitHub({ environmentId, input: { _tag: "startDeviceFlow" } })
                  }
                />
              )}
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={ghToken}
                onChangeText={setGhToken}
                secureTextEntry
                placeholder={m(msg("GitHub token"))}
              />
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={ghWebhookSecret}
                onChangeText={setGhWebhookSecret}
                secureTextEntry
                placeholder={m(msg("Webhook secret (optional)"))}
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={!canGitHub}
                label={m(msg("Connect GitHub"))}
                onPress={() => void connectGitHub()}
              />
            </View>
          </SettingsSection>
        )}
      </View>
    );
  }

  if (activeView.kind === "connect") {
    const currentPlatformLabel =
      PLATFORMS.find((entry) => entry.value === platform)?.label ?? msg("Telegram");

    return (
      <View className="gap-4">
        <IntegrationsBackBar label={m(msg("Integrations"))} onPress={() => setActiveView(null)} />

        <SettingsSection title={m(msg("Connect channel"))}>
          <ListRow
            icon="bubble.left.and.bubble.right"
            label={m(msg("Platform"))}
            detail={m(currentPlatformLabel)}
            onPress={() =>
              void Dialog.choose(
                m(msg("Platform")),
                PLATFORMS.map((entry) => ({
                  text: m(entry.label),
                  onPress: () => setPlatform(entry.value),
                })),
              )
            }
          />
          <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={connName}
              onChangeText={setConnName}
              placeholder={m(msg("Connection name"))}
            />
            {platform === "whatsapp" ? (
              <SegmentedControl
                selected={connWhatsAppMode}
                onSelect={setConnWhatsAppMode}
                options={[
                  { value: "personal" as const, label: m(msg("Personal (QR Pairing)")) },
                  { value: "cloud" as const, label: m(msg("Cloud API")) },
                ]}
              />
            ) : null}
            {!isAddingTokenlessWhatsApp ? (
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={connToken}
                onChangeText={setConnToken}
                secureTextEntry
                placeholder={
                  platform === "whatsapp"
                    ? m(msg("WhatsApp Cloud API access token"))
                    : m(msg("Bot token"))
                }
              />
            ) : (
              <Text className="text-xs text-foreground-muted">
                {platform === "whatsapp-agent"
                  ? m(msg("Dedicated WhatsApp Agent connection. Link your number after creating."))
                  : m(
                      msg(
                        "No API token required. Start pairing after creating the connection to link your account.",
                      ),
                    )}
              </Text>
            )}
            {platform === "slack" ? (
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={connAppToken}
                onChangeText={setConnAppToken}
                secureTextEntry
                placeholder={m(msg("Socket Mode App-Level Token (xapp-…, optional)"))}
              />
            ) : null}
            {platform === "whatsapp" && connWhatsAppMode === "cloud" ? (
              <>
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={connPhoneId}
                  onChangeText={setConnPhoneId}
                  placeholder={m(msg("WhatsApp Phone Number ID"))}
                />
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={connVerifyToken}
                  onChangeText={setConnVerifyToken}
                  placeholder={m(msg("Webhook verify token"))}
                />
              </>
            ) : null}
            {platform !== "discord" && !isAddingTokenlessWhatsApp ? (
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={connSecret}
                onChangeText={setConnSecret}
                secureTextEntry
                placeholder={m(msg("Webhook signing secret (optional)"))}
              />
            ) : null}
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={connDefaultChat}
              onChangeText={setConnDefaultChat}
              placeholder={m(msg("Default chat / channel ID (optional)"))}
            />
          </View>

          {platform === "discord" ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Discord Gateway (WebSocket)"))}
                value={connGatewayEnabled}
                onValueChange={setConnGatewayEnabled}
              />
            </>
          ) : null}

          {platform === "whatsapp" ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Every Message"))}
                value={connEveryMessage}
                onValueChange={setConnEveryMessage}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Read-Only"))}
                value={connReadOnly}
                onValueChange={setConnReadOnly}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Status Reactions"))}
                value={connStatusReactions}
                onValueChange={setConnStatusReactions}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Working Message"))}
                value={connWorkingMessage}
                onValueChange={setConnWorkingMessage}
              />
            </>
          ) : null}

          {channels.length > 0 ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="bubble.left"
                label={m(msg("Channel"))}
                detail={channelLabel(connChannelId)}
                onPress={() => pickChannel(setConnChannelId)}
              />
            </>
          ) : null}
          {bots.length > 0 ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="robot"
                label={m(msg("Bot"))}
                detail={botLabel(connBotId)}
                onPress={() => pickBot(setConnBotId)}
              />
            </>
          ) : null}
          <View className="border-t border-border-subtle px-4 py-3">
            <Button
              fullWidth
              tone="primary"
              disabled={
                busy || !connName.trim() || (!isAddingTokenlessWhatsApp && !connToken.trim())
              }
              label={m(msg("Connect"))}
              onPress={() => void handleConnectMessaging()}
            />
          </View>
        </SettingsSection>
      </View>
    );
  }

  const conn = connections.find((entry) => entry.id === activeView.id) ?? null;
  if (!conn) {
    return (
      <View className="gap-4">
        <IntegrationsBackBar label={m(msg("Integrations"))} onPress={() => setActiveView(null)} />
        <SettingsSection title={m(msg("External messaging"))}>
          <View className="px-4 py-3">
            <Text className="text-xs text-foreground-muted">{m(msg("Connection not found."))}</Text>
          </View>
        </SettingsSection>
      </View>
    );
  }

  const live = liveStatusText(conn);

  return (
    <View className="gap-4">
      <IntegrationsBackBar
        label={m(msg("Integrations"))}
        onPress={() => {
          setEditing(null);
          setTestTarget(null);
          setActiveView(null);
        }}
      />

      <SettingsSection title={conn.name}>
        <SettingsSwitchRow
          label={m(msg("Enabled"))}
          subtitle={[conn.platform, conn.accountLabel ?? conn.state, live]
            .filter(Boolean)
            .join(" · ")}
          value={conn.enabled}
          disabled={!canMessaging}
          onValueChange={(enabled) =>
            void runMessaging({
              environmentId,
              input: { _tag: "update", id: conn.id, enabled },
            })
          }
        />
        {canMessaging ? (
          <>
            <View className="ml-4 h-px bg-border-subtle" />
            <ListActionRow
              icon="pencil"
              label={editing?.id === conn.id ? m(msg("Close editor")) : m(msg("Edit settings"))}
              onPress={() => {
                if (editing?.id === conn.id) setEditing(null);
                else startEdit(conn);
              }}
            />
            <View className="ml-4 h-px bg-border-subtle" />
            <ListActionRow
              icon="text.bubble"
              label={m(msg("Send test message"))}
              onPress={() => {
                setTestTarget(testTarget?.id === conn.id ? null : conn);
                setTestPlaceId(conn.defaultChatId ?? "");
                setTestText("");
                setEditing(null);
              }}
            />
            <View className="ml-4 h-px bg-border-subtle" />
            <ListActionRow
              icon="robot"
              label={m(msg("Create Orchestrator Bot"))}
              disabled={busy}
              onPress={() => void handleCreateOrchestrator(conn)}
            />
          </>
        ) : null}
      </SettingsSection>

      {editing?.id === conn.id ? (
        <SettingsSection title={`${m(msg("Edit channel"))} (${editing.platform})`}>
          <View className="gap-2.5 px-4 py-3">
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={editName}
              onChangeText={setEditName}
              placeholder={m(msg("Connection name"))}
            />
            {editing.platform === "whatsapp" ? (
              <SegmentedControl
                selected={editWhatsAppMode}
                onSelect={setEditWhatsAppMode}
                options={[
                  { value: "personal" as const, label: m(msg("Personal (QR Pairing)")) },
                  { value: "cloud" as const, label: m(msg("Cloud API")) },
                ]}
              />
            ) : null}
            {!(
              editing.platform === "whatsapp-agent" ||
              (editing.platform === "whatsapp" && editWhatsAppMode === "personal")
            ) ? (
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={editToken}
                onChangeText={setEditToken}
                secureTextEntry
                placeholder={m(msg("New token (optional)"))}
              />
            ) : null}
            {editing.platform === "slack" ? (
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={editAppToken}
                onChangeText={(value) => {
                  setEditAppToken(value);
                  if (value) setEditClearAppToken(false);
                }}
                secureTextEntry
                placeholder={m(msg("Socket Mode App-Level Token (xapp-…, optional)"))}
              />
            ) : null}
            {editing.platform === "whatsapp" && editWhatsAppMode === "cloud" ? (
              <>
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={editPhoneId}
                  onChangeText={setEditPhoneId}
                  placeholder={m(msg("New Phone Number ID (optional)"))}
                />
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={editVerifyToken}
                  onChangeText={setEditVerifyToken}
                  placeholder={m(msg("New verify token (optional)"))}
                />
              </>
            ) : null}
            {editing.platform !== "discord" &&
            editing.platform !== "whatsapp-agent" &&
            !(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
              <TextInput
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                value={editSecret}
                onChangeText={setEditSecret}
                secureTextEntry
                placeholder={m(msg("New signing secret (optional)"))}
              />
            ) : null}
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={editDefaultChat}
              onChangeText={setEditDefaultChat}
              placeholder={m(msg("Default chat / channel ID (optional)"))}
            />
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={editLocale}
              onChangeText={setEditLocale}
              autoCapitalize="none"
              placeholder={m(msg("Locale override (e.g. en, zh, ja; optional)"))}
            />
          </View>

          {editing.platform === "discord" ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Discord Gateway (WebSocket)"))}
                value={editGatewayEnabled}
                onValueChange={setEditGatewayEnabled}
              />
            </>
          ) : null}

          {editing.platform === "slack" && editing.socketModeEnabled ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Disable Socket Mode"))}
                value={editClearAppToken}
                onValueChange={setEditClearAppToken}
              />
            </>
          ) : null}

          {editing.platform === "whatsapp" ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Every Message"))}
                value={editEveryMessage}
                onValueChange={setEditEveryMessage}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Read-Only"))}
                value={editReadOnly}
                onValueChange={setEditReadOnly}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Status Reactions"))}
                value={editStatusReactions}
                onValueChange={setEditStatusReactions}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Working Message"))}
                value={editWorkingMessage}
                onValueChange={setEditWorkingMessage}
              />
            </>
          ) : null}

          {channels.length > 0 ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="bubble.left"
                label={m(msg("Channel"))}
                detail={channelLabel(editChannelId)}
                onPress={() => pickChannel(setEditChannelId)}
              />
            </>
          ) : null}
          {bots.length > 0 ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="robot"
                label={m(msg("Bot"))}
                detail={botLabel(editBotId)}
                onPress={() => pickBot(setEditBotId)}
              />
            </>
          ) : null}
          <View className="flex-row gap-2 border-t border-border-subtle px-4 py-3">
            <Button
              size="compact"
              tone="primary"
              disabled={busy || !editName.trim()}
              label={m(msg("Save"))}
              onPress={() => void handleSaveEdit()}
            />
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Cancel"))}
              onPress={() => setEditing(null)}
            />
          </View>
        </SettingsSection>
      ) : null}

      {testTarget?.id === conn.id ? (
        <SettingsSection title={m(msg("Send test message"))}>
          <View className="gap-2.5 px-4 py-3">
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={testPlaceId}
              onChangeText={setTestPlaceId}
              placeholder={m(msg("Chat / channel / recipient ID"))}
            />
            <TextInput
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              value={testText}
              onChangeText={setTestText}
              placeholder={m(msg("Message text"))}
            />
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="primary"
                disabled={busy || !testText.trim()}
                label={m(msg("Send"))}
                onPress={() => void handleSendTest()}
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Cancel"))}
                onPress={() => setTestTarget(null)}
              />
            </View>
          </View>
        </SettingsSection>
      ) : null}

      {(conn.platform === "whatsapp" && conn.whatsappMode === "personal") ||
      conn.platform === "whatsapp-agent" ? (
        <SettingsSection title={m(msg("WhatsApp pairing"))}>
          <View className="gap-2.5 px-4 py-3">
            {conn.whatsappStatus === "connected" ||
            conn.whatsappStatus === "connecting" ||
            conn.whatsappStatus === "reconnecting" ||
            conn.whatsappAgentStatus === "connected" ? (
              <Button
                size="compact"
                tone="secondary"
                disabled={!canMessaging || busy}
                label={m(msg("Disconnect session"))}
                onPress={() => void handleStopWhatsAppPairing(conn)}
              />
            ) : (
              <View className="gap-2">
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={pairingPhones[conn.id] ?? ""}
                  onChangeText={(value) =>
                    setPairingPhones((prev) => ({ ...prev, [conn.id]: value }))
                  }
                  placeholder={m(msg("Phone number for pairing code (optional)"))}
                />
                <Button
                  size="compact"
                  tone="primary"
                  disabled={!canMessaging || busy}
                  label={m(msg("Start Pairing"))}
                  onPress={() => void handleStartWhatsAppPairing(conn)}
                />
              </View>
            )}
            {conn.whatsappPairingCode ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={m(msg("Copy pairing code"))}
                onPress={() => {
                  if (!conn.whatsappPairingCode) return;
                  void copyTextWithHaptic(conn.whatsappPairingCode);
                  Dialog.alert(m(msg("Pairing code copied")), conn.whatsappPairingCode);
                }}
                className="flex-row items-center justify-between gap-2 rounded-xl border border-border-subtle bg-subtle/40 px-3 py-2.5"
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-xs text-foreground-muted">{m(msg("Pairing code"))}</Text>
                  <Text selectable className="font-mono text-base font-t3-semibold text-foreground">
                    {conn.whatsappPairingCode}
                  </Text>
                </View>
                <Text className="text-xs font-t3-medium text-accent">{m(msg("Copy"))}</Text>
              </Pressable>
            ) : null}
            {conn.whatsappQr ? (
              <View className="items-center gap-2.5 rounded-xl border border-border-subtle bg-subtle/30 p-3">
                <OpenBotQrCode
                  value={conn.whatsappQr}
                  size={200}
                  accessibilityLabel={m(msg("WhatsApp pairing QR code"))}
                />
                <Text className="text-center text-xs text-foreground-muted">
                  {m(
                    msg(
                      "Open WhatsApp on your phone → Linked Devices → Link a Device, then scan this QR code.",
                    ),
                  )}
                </Text>
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Copy QR payload"))}
                  onPress={() => {
                    if (!conn.whatsappQr) return;
                    void copyTextWithHaptic(conn.whatsappQr);
                    Dialog.alert(m(msg("QR payload copied")));
                  }}
                />
              </View>
            ) : null}
          </View>
          {canMessaging ? (
            <>
              <View className="ml-4 h-px bg-border-subtle" />
              <SettingsSwitchRow
                label={m(msg("Use personal number (own number)"))}
                value={Boolean(conn.whatsappOwnNumber)}
                disabled={busy}
                onValueChange={(ownNumber) =>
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
            </>
          ) : null}
          {(conn.whatsappPendingRequests ?? []).length > 0 ? (
            <View className="gap-2 border-t border-border-subtle px-4 py-3">
              <Text className="text-xs font-t3-semibold text-foreground">
                {m(msg("Pending pairing requests"))}
              </Text>
              {(conn.whatsappPendingRequests ?? []).map((req) => (
                <View key={req.code} className="flex-row items-center justify-between gap-2">
                  <View className="min-w-0 flex-1">
                    <Text className="text-xs text-foreground" numberOfLines={1}>
                      {`${req.name || req.senderId} (${req.code})`}
                    </Text>
                    <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                      {req.senderId}
                    </Text>
                  </View>
                  {canMessaging ? (
                    <View className="flex-row gap-1">
                      <Button
                        size="compact"
                        tone="primary"
                        disabled={busy}
                        label={m(msg("Approve"))}
                        onPress={() => void handleAnswerWhatsAppRequest(conn.id, req.code, true)}
                      />
                      <Button
                        size="compact"
                        tone="danger"
                        disabled={busy}
                        label={m(msg("Deny"))}
                        onPress={() => void handleAnswerWhatsAppRequest(conn.id, req.code, false)}
                      />
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection title={m(msg("Custom chat status texts"))}>
        <View className="gap-2.5 px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {conn.locale
              ? m(msg`Connection locale: ${{ locale: conn.locale }}`)
              : m(msg("Uses server default locale unless overridden in Edit."))}
          </Text>
          {OPENBOT_MESSAGING_STATUS_KEYS.map((key) => {
            const draftVal = statusTextsDrafts[conn.id]?.[key];
            const currentVal = draftVal ?? conn.statusTexts?.[key] ?? "";
            const defaultHint = statusDefaultsByConn[conn.id]?.[key];
            return (
              <View key={key} className="gap-1">
                <Text className="text-xs font-t3-medium text-foreground">
                  {m(STATUS_TEXT_LABELS[key])}
                </Text>
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
                  value={currentVal}
                  onChangeText={(value) =>
                    setStatusTextsDrafts((prev) => ({
                      ...prev,
                      [conn.id]: { ...prev[conn.id], [key]: value },
                    }))
                  }
                  placeholder={defaultHint ?? m(STATUS_TEXT_LABELS[key])}
                />
              </View>
            );
          })}
          {canMessaging ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="primary"
                disabled={busy}
                label={m(msg("Save status texts"))}
                onPress={() => {
                  const patch = statusTextsDrafts[conn.id];
                  if (!patch) return;
                  setBusy(true);
                  void runMessaging({
                    environmentId,
                    input: { _tag: "setStatusTexts", connectionId: conn.id, texts: patch },
                  }).then((res) => {
                    setBusy(false);
                    if (res._tag !== "Success") {
                      reportOpenBotFailure(m(msg("Status texts")), res);
                    }
                  });
                }}
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Load defaults"))}
                onPress={() => {
                  setBusy(true);
                  void runMessaging({
                    environmentId,
                    input: { _tag: "getStatusTexts", connectionId: conn.id },
                  }).then((res) => {
                    setBusy(false);
                    if (res._tag === "Success" && res.value._tag === "statusTexts") {
                      const fetched = res.value;
                      setStatusDefaultsByConn((prev) => ({
                        ...prev,
                        [conn.id]: fetched.defaults,
                      }));
                      setStatusTextsDrafts((prev) => ({
                        ...prev,
                        [conn.id]: fetched.texts,
                      }));
                    } else if (res._tag !== "Success") {
                      reportOpenBotFailure(m(msg("Status texts")), res);
                    }
                  });
                }}
              />
            </View>
          ) : null}
        </View>
      </SettingsSection>

      {conn.platform === "whatsapp" || conn.platform === "whatsapp-agent" ? (
        <SettingsSection title={m(msg("WhatsApp failure notices"))}>
          <SettingsSwitchRow
            label={m(msg("Private group failure notices"))}
            subtitle={m(
              msg("Post a failure notice when an agent cannot reply in a private group."),
            )}
            value={conn.whatsappFailureNotices?.privateGroups ?? true}
            disabled={!canMessaging || busy}
            onValueChange={(privateGroups) => {
              setBusy(true);
              void runMessaging({
                environmentId,
                input: {
                  _tag: "setWhatsAppFailureNotices",
                  connectionId: conn.id,
                  failureNotices: { privateGroups },
                },
              }).then((res) => {
                setBusy(false);
                if (res._tag !== "Success") {
                  reportOpenBotFailure(m(msg("WhatsApp failure notices")), res);
                }
              });
            }}
          />
          <View className="flex-row items-center gap-2 border-t border-border-subtle px-4 py-3">
            <TextInput
              className="min-h-10 flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              value={waFailureLangDrafts[conn.id] ?? conn.whatsappFailureNotices?.language ?? ""}
              onChangeText={(value) =>
                setWaFailureLangDrafts((prev) => ({ ...prev, [conn.id]: value }))
              }
              autoCapitalize="none"
              placeholder={m(msg("Notice language (e.g. en, es, zh)"))}
            />
            {canMessaging ? (
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Save"))}
                onPress={() => {
                  const language = (
                    waFailureLangDrafts[conn.id] ??
                    conn.whatsappFailureNotices?.language ??
                    ""
                  ).trim();
                  if (!language) return;
                  setBusy(true);
                  void runMessaging({
                    environmentId,
                    input: {
                      _tag: "setWhatsAppFailureNotices",
                      connectionId: conn.id,
                      failureNotices: {
                        language: normalizeOpenBotWhatsAppFailureNoticeLanguage(language),
                      },
                    },
                  }).then((res) => {
                    setBusy(false);
                    if (res._tag !== "Success") {
                      reportOpenBotFailure(m(msg("WhatsApp failure notices")), res);
                    }
                  });
                }}
              />
            ) : null}
          </View>
        </SettingsSection>
      ) : null}

      {conn.platform === "whatsapp" || conn.platform === "whatsapp-agent" ? (
        <>
          <SettingsSection title={m(msg("WhatsApp History"))}>
            <View className="gap-2.5 px-4 py-3">
              <Button
                size="compact"
                tone="secondary"
                disabled={busy}
                label={m(msg("Load history"))}
                onPress={() => {
                  setBusy(true);
                  void runMessaging({
                    environmentId,
                    input: {
                      _tag: "whatsappListHistory",
                      connectionId: conn.id,
                      limit: 20,
                    },
                  }).then((res) => {
                    setBusy(false);
                    if (res._tag === "Success" && res.value._tag === "whatsappHistory") {
                      const historyMessages = res.value.messages;
                      setWaHistory((prev) => ({
                        ...prev,
                        [conn.id]: historyMessages,
                      }));
                    } else if (res._tag !== "Success") {
                      reportOpenBotFailure(m(msg("WhatsApp History")), res);
                    }
                  });
                }}
              />
              {(waHistory[conn.id] ?? []).slice(0, 15).map((entry) => (
                <View key={entry.id} className="gap-0.5 border-t border-border-subtle pt-2">
                  <Text className="text-xs font-t3-medium text-foreground">
                    {`${entry.authorName || entry.authorId} (${entry.direction})`}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={3}>
                    {entry.text}
                  </Text>
                </View>
              ))}
            </View>
          </SettingsSection>

          <SettingsSection title={m(msg("Allowed senders & groups"))}>
            {(conn.whatsappAllowedSenders ?? []).length === 0 ? (
              <View className="px-4 py-3">
                <Text className="text-xs text-foreground-muted">
                  {m(msg("No allowed senders added yet."))}
                </Text>
              </View>
            ) : (
              (conn.whatsappAllowedSenders ?? []).map((sender, index) => (
                <Fragment key={sender.id}>
                  {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                  <View className="gap-2 px-4 py-3">
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1">
                        <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                          {`${sender.name || sender.id} (${sender.kind})`}
                        </Text>
                        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                          {sender.id}
                        </Text>
                      </View>
                      {canMessaging ? (
                        <Button
                          size="compact"
                          tone="danger"
                          disabled={busy}
                          label={m(msg("Remove"))}
                          onPress={() =>
                            void runMessaging({
                              environmentId,
                              input: {
                                _tag: "whatsappRemoveSender",
                                connectionId: conn.id,
                                senderId: sender.id,
                              },
                            })
                          }
                        />
                      ) : null}
                    </View>
                    {canMessaging ? (
                      <View className="flex-row flex-wrap gap-1.5">
                        <Button
                          size="compact"
                          tone={sender.readOnly ? "primary" : "secondary"}
                          disabled={busy}
                          label={
                            sender.readOnly ? m(msg("Read-only: On")) : m(msg("Read-only: Off"))
                          }
                          onPress={() =>
                            void runMessaging({
                              environmentId,
                              input: {
                                _tag: "whatsappSetSenderReadOnly",
                                connectionId: conn.id,
                                senderId: sender.id,
                                readOnly: !sender.readOnly,
                              },
                            })
                          }
                        />
                        {sender.kind === "group" ? (
                          <Button
                            size="compact"
                            tone={sender.everyMessage ? "primary" : "secondary"}
                            disabled={busy}
                            label={
                              sender.everyMessage
                                ? m(msg("Every message: On"))
                                : m(msg("Every message: Off"))
                            }
                            onPress={() =>
                              void runMessaging({
                                environmentId,
                                input: {
                                  _tag: "whatsappSetGroupEveryMessage",
                                  connectionId: conn.id,
                                  groupId: sender.id,
                                  everyMessage: !sender.everyMessage,
                                },
                              })
                            }
                          />
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                </Fragment>
              ))
            )}

            {canMessaging ? (
              <View className="gap-2 border-t border-border-subtle px-4 py-3">
                <SegmentedControl
                  selected={(senderDrafts[conn.id]?.kind ?? "contact") as "contact" | "group"}
                  onSelect={(kind) => {
                    const currentDraft = senderDrafts[conn.id] ?? {
                      id: "",
                      name: "",
                      kind: "contact" as const,
                    };
                    setSenderDrafts((prev) => ({
                      ...prev,
                      [conn.id]: { ...currentDraft, kind },
                    }));
                  }}
                  options={[
                    { value: "contact" as const, label: m(msg("Contact")) },
                    { value: "group" as const, label: m(msg("Group")) },
                  ]}
                />
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={senderDrafts[conn.id]?.id ?? ""}
                  onChangeText={(id) =>
                    setSenderDrafts((prev) => ({
                      ...prev,
                      [conn.id]: {
                        ...(prev[conn.id] ?? { id: "", name: "", kind: "contact" }),
                        id,
                      },
                    }))
                  }
                  placeholder={m(msg("Sender phone / JID or group ID"))}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <TextInput
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                  value={senderDrafts[conn.id]?.name ?? ""}
                  onChangeText={(name) =>
                    setSenderDrafts((prev) => ({
                      ...prev,
                      [conn.id]: {
                        ...(prev[conn.id] ?? { id: "", name: "", kind: "contact" }),
                        name,
                      },
                    }))
                  }
                  placeholder={m(msg("Display name (optional)"))}
                />
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    size="compact"
                    tone="primary"
                    disabled={busy || !senderDrafts[conn.id]?.id.trim()}
                    label={m(msg("Add sender"))}
                    onPress={() => {
                      const draft = senderDrafts[conn.id];
                      if (draft) void handleAddWhatsAppSender(conn.id, draft);
                    }}
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Load groups"))}
                    onPress={() => void handleListWhatsAppGroups(conn.id)}
                  />
                </View>
                {(waGroups[conn.id] ?? []).length > 0 ? (
                  <View className="gap-1.5 pt-1">
                    {(waGroups[conn.id] ?? []).map((group) => (
                      <View key={group.id} className="flex-row items-center justify-between gap-2">
                        <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                          {group.name || group.id}
                        </Text>
                        <Button
                          size="compact"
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
          </SettingsSection>
        </>
      ) : null}

      {conn.platform === "discord" ? (
        <SettingsSection title={m(msg("Discord role allowlist"))}>
          <View className="gap-2.5 px-4 py-3">
            <Button
              size="compact"
              tone="secondary"
              disabled={busy}
              label={m(msg("Load roles"))}
              onPress={() => void handleListDiscordRoles(conn.id)}
            />
            {(conn.discordAllowedRoles ?? []).length === 0 ? (
              <Text className="text-xs text-foreground-muted">
                {m(msg("All server members allowed (no role filter)."))}
              </Text>
            ) : (
              <View className="flex-row flex-wrap gap-1.5">
                {(conn.discordAllowedRoles ?? []).map((role) => (
                  <Button
                    key={role.id}
                    size="compact"
                    tone="primary"
                    disabled={!canMessaging || busy}
                    label={`@${role.name} ×`}
                    onPress={() => void handleToggleDiscordRole(conn, role)}
                  />
                ))}
              </View>
            )}
            {(discordRoles[conn.id] ?? []).length > 0 ? (
              <View className="flex-row flex-wrap gap-1.5 border-t border-border-subtle pt-2">
                {(discordRoles[conn.id] ?? []).map((role) => {
                  const allowed = (conn.discordAllowedRoles ?? []).some(
                    (entry) => entry.id === role.id,
                  );
                  return (
                    <Button
                      key={role.id}
                      size="compact"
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
        </SettingsSection>
      ) : null}

      {canMessaging ? (
        <SettingsSection title={m(msg("Danger zone"))}>
          <ListActionRow
            icon="trash"
            tone="danger"
            label={m(msg("Disconnect channel"))}
            onPress={() => handleDelete(conn)}
          />
        </SettingsSection>
      ) : null}
    </View>
  );
}
