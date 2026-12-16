import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotMessagingConnection,
  OpenBotMessagingLiveStatus,
  OpenBotMessagingPlatform,
  OpenBotWhatsAppMode,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

const PLATFORMS = [
  { value: "telegram", label: msg("Telegram") },
  { value: "discord", label: msg("Discord") },
  { value: "slack", label: msg("Slack") },
  { value: "whatsapp", label: msg("WhatsApp") },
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
      input: { _tag: "connect", token: ghToken.trim() },
    });
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res);
    setGhToken("");
  };

  const isAddingPersonalWhatsApp = platform === "whatsapp" && connWhatsAppMode === "personal";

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
    if (!connName.trim() || (!isAddingPersonalWhatsApp && !connToken.trim())) return;
    setBusy(true);
    try {
      const res = await runMessaging({
        environmentId,
        input: {
          _tag: "connect",
          platform,
          name: connName.trim(),
          ...(!isAddingPersonalWhatsApp ? { token: connToken.trim() } : {}),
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
          ...(!isAddingPersonalWhatsApp && connSecret.trim()
            ? { signingSecret: connSecret.trim() }
            : {}),
          ...(!isAddingPersonalWhatsApp && connPhoneId.trim()
            ? { phoneNumberId: connPhoneId.trim() }
            : {}),
          ...(!isAddingPersonalWhatsApp && connVerifyToken.trim()
            ? { verifyToken: connVerifyToken.trim() }
            : {}),
          ...(connDefaultChat.trim() ? { defaultChatId: connDefaultChat.trim() } : {}),
          ...(connChannelId ? { channelId: connChannelId } : {}),
          ...(connBotId ? { botId: connBotId } : {}),
        },
      });
      if (res._tag !== "Success") return reportOpenBotFailure(m(msg("External messaging")), res);
      setAdding(false);
      resetCreateForm();
    } finally {
      setBusy(false);
    }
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
    try {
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
      if (res._tag !== "Success") return reportOpenBotFailure(m(msg("External messaging")), res);
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  const handleStartWhatsAppPairing = async (conn: OpenBotMessagingConnection) => {
    const phone = pairingPhones[conn.id]?.trim() ?? "";
    setBusy(true);
    try {
      const res = await runMessaging({
        environmentId,
        input: {
          _tag: "whatsappStartPairing",
          connectionId: conn.id,
          ...(phone ? { phoneNumber: phone } : {}),
        },
      });
      if (res._tag !== "Success") reportOpenBotFailure(m(msg("WhatsApp pairing")), res);
    } finally {
      setBusy(false);
    }
  };

  const handleStopWhatsAppPairing = async (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    try {
      const res = await runMessaging({
        environmentId,
        input: {
          _tag: "whatsappStopPairing",
          connectionId: conn.id,
        },
      });
      if (res._tag !== "Success") reportOpenBotFailure(m(msg("WhatsApp pairing")), res);
    } finally {
      setBusy(false);
    }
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
    try {
      const res = await runMessaging({
        environmentId,
        input: {
          _tag: "send",
          connectionId: testTarget.id,
          placeId,
          text: testText.trim(),
        },
      });
      if (res._tag !== "Success") return reportOpenBotFailure(m(msg("External messaging")), res);
      setTestTarget(null);
      setTestText("");
      Dialog.alert(m(msg("External messaging")), m(msg("Message sent")));
    } finally {
      setBusy(false);
    }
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
    return null;
  };

  return (
    <View className="gap-3">
      <View className="gap-2">
        <Text className="text-xs font-t3-semibold text-foreground-muted">{m(msg("GitHub"))}</Text>
        {AsyncResult.isSuccess(github) ? (
          github.value.connected ? (
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-sm text-foreground">@{github.value.login}</Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={!canGitHub}
                label={m(msg("Disconnect"))}
                onPress={() => void runGitHub({ environmentId, input: { _tag: "disconnect" } })}
              />
            </View>
          ) : (
            <View className="gap-2">
              <TextInput
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                value={ghToken}
                onChangeText={setGhToken}
                secureTextEntry
                placeholder={m(msg("GitHub token"))}
              />
              <Button
                size="compact"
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
            {!isAddingPersonalWhatsApp ? (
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
                {m(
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
            {platform !== "discord" && !isAddingPersonalWhatsApp ? (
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
                busy || !connName.trim() || (!isAddingPersonalWhatsApp && !connToken.trim())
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
            {!(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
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
                  {conn.platform === "whatsapp" && conn.whatsappMode === "personal" ? (
                    <View className="gap-2 rounded-lg border border-border/60 p-2">
                      {conn.whatsappStatus === "connected" ||
                      conn.whatsappStatus === "connecting" ||
                      conn.whatsappStatus === "reconnecting" ? (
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
