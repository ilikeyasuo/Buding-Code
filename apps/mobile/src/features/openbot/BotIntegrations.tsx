import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotDiscordRole,
  OpenBotMessagingConnection,
  OpenBotMessagingHistoryEntry,
  OpenBotMessagingLiveStatus,
  OpenBotMessagingPlatform,
  OpenBotWhatsAppGroup,
  OpenBotWhatsAppMode,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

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
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Connectors & External Channels"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <IntegrationsContent environmentId={environmentId} /> : null}
      </View>
    </SettingsSection>
  );
}

function IntegrationsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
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
  const runGitHub = useAtomCommand(serverEnvironment.openbotGitHubAction, { reportFailure: false });
  const runMessaging = useAtomCommand(serverEnvironment.openbotMessagingAction, {
    reportFailure: false,
  });

  const [ghToken, setGhToken] = useState("");
  const [ghWebhookSecret, setGhWebhookSecret] = useState("");
  const [busy, setBusy] = useState(false);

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
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");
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
    setAdding(false);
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
    setEditDefaultChat(conn.defaultChatId ?? "");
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
          else if (editing?.id === conn.id) setEditing(null);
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

  return (
    <View className="gap-3">
      <View className="gap-2">
        <Text className="text-xs font-t3-semibold text-foreground-muted">{m(msg("GitHub"))}</Text>
        {AsyncResult.isSuccess(github) ? (
          github.value.connected ? (
            <View className="gap-2">
              {github.value.state === "expired" ? (
                <View className="gap-1.5 rounded-lg border border-danger/40 bg-danger/10 p-2.5">
                  <Text className="text-xs font-medium text-foreground">
                    {m(msg("GitHub authorization expired. Reconnect to resume triggers and MCP."))}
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
                  <Text className="text-sm text-foreground">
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
                    className="flex-1 rounded-lg border border-border px-3 py-2 text-xs text-foreground"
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
              {canGitHub && bots.length > 0 && github.value.repositories.length > 0 ? (
                <View className="gap-2 border-t border-border/60 pt-2">
                  <Text className="text-xs font-t3-semibold text-foreground-muted">
                    {m(msg("Per-bot repository access"))}
                  </Text>
                  {bots.map((bot) => {
                    const allowed = github.value.botRepos?.[bot.id] ?? [];
                    return (
                      <View key={bot.id} className="gap-1.5 rounded-lg border border-border/50 p-2">
                        <Text className="text-xs font-medium text-foreground">
                          {`${bot.name} (${allowed.length === 0 ? m(msg("All repos")) : `${allowed.length}`})`}
                        </Text>
                        <View className="flex-row flex-wrap gap-1">
                          {github.value.repositories.slice(0, 12).map((repo) => {
                            const selected = allowed.includes(repo.fullName);
                            return (
                              <Button
                                key={repo.fullName}
                                size="compact"
                                tone={selected ? "primary" : "secondary"}
                                disabled={busy}
                                label={repo.fullName}
                                onPress={() => {
                                  const next = selected
                                    ? allowed.filter((r) => r !== repo.fullName)
                                    : [...allowed, repo.fullName];
                                  void runGitHub({
                                    environmentId,
                                    input: {
                                      _tag: "setAgentRepos",
                                      agentId: bot.id,
                                      repositories: next,
                                    },
                                  });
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
            <View className="gap-2">
              {github.value.state === "pending" &&
              (github.value.userCode || github.value.verificationUri) ? (
                <View className="gap-2 rounded-lg border border-border p-2.5">
                  <Text className="text-xs font-semibold text-foreground">
                    {m(msg("Complete GitHub device authorization"))}
                  </Text>
                  {github.value.userCode ? (
                    <View className="flex-row items-center gap-2">
                      <Text selectable className="text-sm font-semibold text-foreground">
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
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={ghToken}
                onChangeText={setGhToken}
                secureTextEntry
                placeholder={m(msg("GitHub token"))}
              />
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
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
          )
        ) : (
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        )}
      </View>

      <View className="gap-2 border-t border-border pt-2">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs font-t3-semibold text-foreground-muted">
            {m(msg("External messaging"))}
          </Text>
          {canMessaging ? (
            <Button
              size="compact"
              tone={adding ? "secondary" : "primary"}
              label={adding ? m(msg("Cancel")) : m(msg("Connect channel"))}
              onPress={() => {
                setAdding(!adding);
                setEditing(null);
                setTestTarget(null);
              }}
            />
          ) : null}
        </View>

        {adding ? (
          <View className="gap-2 rounded-lg border border-border p-3">
            <View className="flex-row flex-wrap gap-1.5">
              {PLATFORMS.map((entry) => (
                <Button
                  key={entry.value}
                  size="compact"
                  tone={platform === entry.value ? "primary" : "secondary"}
                  label={m(entry.label)}
                  onPress={() => setPlatform(entry.value)}
                />
              ))}
            </View>
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={connName}
              onChangeText={setConnName}
              placeholder={m(msg("Connection name"))}
            />
            {platform === "whatsapp" ? (
              <View className="flex-row flex-wrap gap-1.5">
                <Button
                  size="compact"
                  tone={connWhatsAppMode === "personal" ? "primary" : "secondary"}
                  label={m(msg("Personal (QR Pairing)"))}
                  onPress={() => setConnWhatsAppMode("personal")}
                />
                <Button
                  size="compact"
                  tone={connWhatsAppMode === "cloud" ? "primary" : "secondary"}
                  label={m(msg("Cloud API"))}
                  onPress={() => setConnWhatsAppMode("cloud")}
                />
              </View>
            ) : null}
            {!isAddingTokenlessWhatsApp ? (
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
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
            {platform === "discord" ? (
              <View className="flex-row items-center justify-between gap-2">
                <Text className="flex-1 text-xs text-foreground">
                  {m(msg("Discord Gateway (WebSocket)"))}
                </Text>
                <Switch value={connGatewayEnabled} onValueChange={setConnGatewayEnabled} />
              </View>
            ) : null}
            {platform === "slack" ? (
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={connAppToken}
                onChangeText={setConnAppToken}
                secureTextEntry
                placeholder={m(msg("Socket Mode App-Level Token (xapp-…, optional)"))}
              />
            ) : null}
            {platform === "whatsapp" && connWhatsAppMode === "cloud" ? (
              <>
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={connPhoneId}
                  onChangeText={setConnPhoneId}
                  placeholder={m(msg("WhatsApp Phone Number ID"))}
                />
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={connVerifyToken}
                  onChangeText={setConnVerifyToken}
                  placeholder={m(msg("Webhook verify token"))}
                />
              </>
            ) : null}
            {platform === "whatsapp" ? (
              <View className="gap-1.5 rounded-lg border border-border/60 p-2.5">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">{m(msg("Every Message"))}</Text>
                  <Switch value={connEveryMessage} onValueChange={setConnEveryMessage} />
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">{m(msg("Read-Only"))}</Text>
                  <Switch value={connReadOnly} onValueChange={setConnReadOnly} />
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">
                    {m(msg("Status Reactions"))}
                  </Text>
                  <Switch value={connStatusReactions} onValueChange={setConnStatusReactions} />
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">
                    {m(msg("Working Message"))}
                  </Text>
                  <Switch value={connWorkingMessage} onValueChange={setConnWorkingMessage} />
                </View>
              </View>
            ) : null}
            {platform !== "discord" && !isAddingTokenlessWhatsApp ? (
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={connSecret}
                onChangeText={setConnSecret}
                secureTextEntry
                placeholder={m(msg("Webhook signing secret (optional)"))}
              />
            ) : null}
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={connDefaultChat}
              onChangeText={setConnDefaultChat}
              placeholder={m(msg("Default chat / channel ID (optional)"))}
            />
            {channels.length > 0 ? (
              <Button
                size="compact"
                tone="secondary"
                label={`${m(msg("Channel"))}: ${channelLabel(connChannelId)}`}
                onPress={() => pickChannel(setConnChannelId)}
              />
            ) : null}
            {bots.length > 0 ? (
              <Button
                size="compact"
                tone="secondary"
                label={`${m(msg("Bot"))}: ${botLabel(connBotId)}`}
                onPress={() => pickBot(setConnBotId)}
              />
            ) : null}
            <Button
              size="compact"
              disabled={
                busy || !connName.trim() || (!isAddingTokenlessWhatsApp && !connToken.trim())
              }
              label={m(msg("Connect"))}
              onPress={() => void handleConnectMessaging()}
            />
          </View>
        ) : null}

        {editing ? (
          <View className="gap-2 rounded-lg border border-border p-3">
            <Text className="text-xs font-t3-semibold text-foreground">
              {m(msg("Edit channel"))} ({editing.platform})
            </Text>
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={editName}
              onChangeText={setEditName}
              placeholder={m(msg("Connection name"))}
            />
            {editing.platform === "whatsapp" ? (
              <View className="flex-row flex-wrap gap-1.5">
                <Button
                  size="compact"
                  tone={editWhatsAppMode === "personal" ? "primary" : "secondary"}
                  label={m(msg("Personal (QR Pairing)"))}
                  onPress={() => setEditWhatsAppMode("personal")}
                />
                <Button
                  size="compact"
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
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editToken}
                onChangeText={setEditToken}
                secureTextEntry
                placeholder={m(msg("New token (optional)"))}
              />
            ) : null}
            {editing.platform === "discord" ? (
              <View className="flex-row items-center justify-between gap-2">
                <Text className="flex-1 text-xs text-foreground">
                  {m(msg("Discord Gateway (WebSocket)"))}
                </Text>
                <Switch value={editGatewayEnabled} onValueChange={setEditGatewayEnabled} />
              </View>
            ) : null}
            {editing.platform === "slack" ? (
              <>
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={editAppToken}
                  onChangeText={(value) => {
                    setEditAppToken(value);
                    if (value) setEditClearAppToken(false);
                  }}
                  secureTextEntry
                  placeholder={m(msg("Socket Mode App-Level Token (xapp-…, optional)"))}
                />
                {editing.socketModeEnabled ? (
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="flex-1 text-xs text-foreground-muted">
                      {m(msg("Disable Socket Mode"))}
                    </Text>
                    <Switch value={editClearAppToken} onValueChange={setEditClearAppToken} />
                  </View>
                ) : null}
              </>
            ) : null}
            {editing.platform === "whatsapp" && editWhatsAppMode === "cloud" ? (
              <>
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={editPhoneId}
                  onChangeText={setEditPhoneId}
                  placeholder={m(msg("New Phone Number ID (optional)"))}
                />
                <TextInput
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={editVerifyToken}
                  onChangeText={setEditVerifyToken}
                  placeholder={m(msg("New verify token (optional)"))}
                />
              </>
            ) : null}
            {editing.platform === "whatsapp" ? (
              <View className="gap-1.5 rounded-lg border border-border/60 p-2.5">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">{m(msg("Every Message"))}</Text>
                  <Switch value={editEveryMessage} onValueChange={setEditEveryMessage} />
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">{m(msg("Read-Only"))}</Text>
                  <Switch value={editReadOnly} onValueChange={setEditReadOnly} />
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">
                    {m(msg("Status Reactions"))}
                  </Text>
                  <Switch value={editStatusReactions} onValueChange={setEditStatusReactions} />
                </View>
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 text-xs text-foreground">
                    {m(msg("Working Message"))}
                  </Text>
                  <Switch value={editWorkingMessage} onValueChange={setEditWorkingMessage} />
                </View>
              </View>
            ) : null}
            {editing.platform !== "discord" &&
            editing.platform !== "whatsapp-agent" &&
            !(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={editSecret}
                onChangeText={setEditSecret}
                secureTextEntry
                placeholder={m(msg("New signing secret (optional)"))}
              />
            ) : null}
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={editDefaultChat}
              onChangeText={setEditDefaultChat}
              placeholder={m(msg("Default chat / channel ID (optional)"))}
            />
            {channels.length > 0 ? (
              <Button
                size="compact"
                tone="secondary"
                label={`${m(msg("Channel"))}: ${channelLabel(editChannelId)}`}
                onPress={() => pickChannel(setEditChannelId)}
              />
            ) : null}
            {bots.length > 0 ? (
              <Button
                size="compact"
                tone="secondary"
                label={`${m(msg("Bot"))}: ${botLabel(editBotId)}`}
                onPress={() => pickBot(setEditBotId)}
              />
            ) : null}
            <View className="flex-row gap-2">
              <Button
                size="compact"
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
          </View>
        ) : null}

        {testTarget ? (
          <View className="gap-2 rounded-lg border border-border p-3">
            <Text className="text-xs font-t3-semibold text-foreground">
              {m(msg("Send test message"))}: {testTarget.name}
            </Text>
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={testPlaceId}
              onChangeText={setTestPlaceId}
              placeholder={m(msg("Chat / channel / recipient ID"))}
            />
            <TextInput
              className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              value={testText}
              onChangeText={setTestText}
              placeholder={m(msg("Message text"))}
            />
            <View className="flex-row gap-2">
              <Button
                size="compact"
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
        ) : null}

        {AsyncResult.isSuccess(messaging) ? (
          messaging.value.connections.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              {m(msg("No external messaging bots connected yet."))}
            </Text>
          ) : (
            messaging.value.connections.map((conn) => {
              const live = liveStatusText(conn);
              return (
                <View key={conn.id} className="gap-2 rounded-lg border border-border/60 p-2.5">
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="flex-1">
                      <Text className="text-sm text-foreground">{conn.name}</Text>
                      <Text className="text-xs text-foreground-muted">
                        {[conn.platform, conn.accountLabel ?? conn.state, live]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                    <Switch
                      value={conn.enabled}
                      disabled={!canMessaging}
                      onValueChange={(enabled) =>
                        void runMessaging({
                          environmentId,
                          input: { _tag: "update", id: conn.id, enabled },
                        })
                      }
                    />
                  </View>
                  {(conn.platform === "whatsapp" && conn.whatsappMode === "personal") ||
                  conn.platform === "whatsapp-agent" ? (
                    <View className="gap-2 rounded-lg border border-border/60 p-2">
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
                        <View className="gap-1.5">
                          <TextInput
                            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                            value={pairingPhones[conn.id] ?? ""}
                            onChangeText={(value) =>
                              setPairingPhones((prev) => ({ ...prev, [conn.id]: value }))
                            }
                            placeholder={m(msg("Phone number for pairing code (optional)"))}
                          />
                          <Button
                            size="compact"
                            disabled={!canMessaging || busy}
                            label={m(msg("Start Pairing"))}
                            onPress={() => void handleStartWhatsAppPairing(conn)}
                          />
                        </View>
                      )}
                      {conn.whatsappPairingCode ? (
                        <Text selectable className="font-mono text-base text-foreground">
                          {`${m(msg("Pairing code"))}: ${conn.whatsappPairingCode}`}
                        </Text>
                      ) : null}
                      {conn.whatsappQr ? (
                        <Text selectable className="font-mono text-xs text-foreground-muted">
                          {`${m(msg("QR data"))}: ${conn.whatsappQr}`}
                        </Text>
                      ) : null}
                      {canMessaging ? (
                        <View className="flex-row items-center justify-between gap-2 pt-1">
                          <Text className="flex-1 text-xs text-foreground">
                            {m(msg("Use personal number (own number)"))}
                          </Text>
                          <Switch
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
                        </View>
                      ) : null}
                      {(conn.whatsappPendingRequests ?? []).length > 0 ? (
                        <View className="gap-1.5 border-t border-border/50 pt-2">
                          <Text className="text-xs font-t3-semibold text-foreground">
                            {m(msg("Pending pairing requests"))}
                          </Text>
                          {(conn.whatsappPendingRequests ?? []).map((req) => (
                            <View
                              key={req.code}
                              className="flex-row items-center justify-between gap-2"
                            >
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
                                    onPress={() =>
                                      void handleAnswerWhatsAppRequest(conn.id, req.code, true)
                                    }
                                  />
                                  <Button
                                    size="compact"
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
                    <View className="gap-2 rounded-lg border border-border/60 p-2.5">
                      <View className="flex-row items-center justify-between gap-2">
                        <Text className="text-xs font-t3-semibold text-foreground">
                          {m(msg("WhatsApp History"))}
                        </Text>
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
                      </View>
                      {(waHistory[conn.id] ?? []).length > 0 ? (
                        <View className="gap-1.5">
                          {(waHistory[conn.id] ?? []).slice(0, 15).map((entry) => (
                            <View
                              key={entry.id}
                              className="gap-0.5 rounded-md border border-border/50 p-2"
                            >
                              <Text className="text-xs font-medium text-foreground">
                                {`${entry.authorName || entry.authorId} (${entry.direction})`}
                              </Text>
                              <Text className="text-xs text-foreground-muted" numberOfLines={3}>
                                {entry.text}
                              </Text>
                            </View>
                          ))}
                        </View>
                      ) : null}
                      <Text className="text-xs font-t3-semibold text-foreground">
                        {m(msg("Allowed senders & groups"))}
                      </Text>
                      {(conn.whatsappAllowedSenders ?? []).length === 0 ? (
                        <Text className="text-xs text-foreground-muted">
                          {m(msg("No allowed senders added yet."))}
                        </Text>
                      ) : (
                        (conn.whatsappAllowedSenders ?? []).map((sender) => (
                          <View
                            key={sender.id}
                            className="gap-1.5 rounded-md border border-border/50 p-2"
                          >
                            <View className="flex-row items-center justify-between gap-2">
                              <View className="min-w-0 flex-1">
                                <Text
                                  className="text-xs font-medium text-foreground"
                                  numberOfLines={1}
                                >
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
                                    sender.readOnly
                                      ? m(msg("Read-only: On"))
                                      : m(msg("Read-only: Off"))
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
                        ))
                      )}
                      {canMessaging ? (
                        <View className="gap-1.5 border-t border-border/50 pt-2">
                          <View className="flex-row gap-1.5">
                            {(["contact", "group"] as const).map((kind) => {
                              const currentDraft = senderDrafts[conn.id] ?? {
                                id: "",
                                name: "",
                                kind: "contact" as const,
                              };
                              return (
                                <Button
                                  key={kind}
                                  size="compact"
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
                            className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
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
                            className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground"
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
                          <View className="flex-row flex-wrap gap-1.5">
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
                            <View className="gap-1 pt-1">
                              {(waGroups[conn.id] ?? []).map((group) => (
                                <View
                                  key={group.id}
                                  className="flex-row items-center justify-between gap-2"
                                >
                                  <Text
                                    className="min-w-0 flex-1 text-xs text-foreground"
                                    numberOfLines={1}
                                  >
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
                    </View>
                  ) : null}
                  {expandedManageId === conn.id && conn.platform === "discord" ? (
                    <View className="gap-2 rounded-lg border border-border/60 p-2.5">
                      <View className="flex-row items-center justify-between gap-2">
                        <Text className="text-xs font-t3-semibold text-foreground">
                          {m(msg("Discord role allowlist"))}
                        </Text>
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Load roles"))}
                          onPress={() => void handleListDiscordRoles(conn.id)}
                        />
                      </View>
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
                        <View className="flex-row flex-wrap gap-1.5 border-t border-border/50 pt-2">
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
                  ) : null}
                  {canMessaging ? (
                    <View className="flex-row flex-wrap gap-1.5">
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("Edit"))}
                        onPress={() => startEdit(conn)}
                      />
                      {conn.platform === "whatsapp" ||
                      conn.platform === "whatsapp-agent" ||
                      conn.platform === "discord" ? (
                        <Button
                          size="compact"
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
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Create Orchestrator Bot"))}
                        onPress={() => void handleCreateOrchestrator(conn)}
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("Test"))}
                        onPress={() => {
                          setTestTarget(conn);
                          setTestPlaceId(conn.defaultChatId ?? "");
                          setTestText("");
                          setAdding(false);
                          setEditing(null);
                        }}
                      />
                      <Button
                        size="compact"
                        tone="danger"
                        label={m(msg("Delete"))}
                        onPress={() => handleDelete(conn)}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })
          )
        ) : (
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        )}
      </View>
    </View>
  );
}
