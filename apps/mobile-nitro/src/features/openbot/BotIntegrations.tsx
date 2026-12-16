import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotMessagingConnection,
  OpenBotMessagingLiveStatus,
  OpenBotMessagingPlatform,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, confirm } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
    <GroupedSection title={m(msg("Connectors & External Channels"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <IntegrationsContent environmentId={environmentId} /> : null}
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
  const [editDefaultChat, setEditDefaultChat] = useState("");
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");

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
      input: { _tag: "connect", token: ghToken.trim() },
    });
    if (res._tag !== "Success") return reportOpenBotFailure(m(msg("GitHub")), res, m);
    setGhToken("");
  };

  const resetCreateForm = () => {
    setConnName("");
    setConnToken("");
    setConnAppToken("");
    setConnGatewayEnabled(true);
    setConnSecret("");
    setConnPhoneId("");
    setConnVerifyToken("");
    setConnDefaultChat("");
    setConnChannelId("");
    setConnBotId("");
    setFormKey((k) => k + 1);
  };

  const handleConnectMessaging = async () => {
    if (!connName.trim() || !connToken.trim()) return;
    setBusy(true);
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
        environmentId,
        input: {
          _tag: "connect",
          platform,
          name: connName.trim(),
          token: connToken.trim(),
          ...(platform === "discord" ? { gatewayEnabled: connGatewayEnabled } : {}),
          ...(platform === "slack" && connAppToken.trim() ? { appToken: connAppToken.trim() } : {}),
          ...(connSecret.trim() ? { signingSecret: connSecret.trim() } : {}),
          ...(connPhoneId.trim() ? { phoneNumberId: connPhoneId.trim() } : {}),
          ...(connVerifyToken.trim() ? { verifyToken: connVerifyToken.trim() } : {}),
          ...(connDefaultChat.trim() ? { defaultChatId: connDefaultChat.trim() } : {}),
          ...(connChannelId ? { channelId: connChannelId } : {}),
          ...(connBotId ? { botId: connBotId } : {}),
        },
      });
      if (res._tag !== "Success") {
        return reportOpenBotFailure(m(msg("External messaging")), res, m);
      }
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
    setEditDefaultChat(conn.defaultChatId ?? "");
    setEditChannelId(conn.channelId ?? "");
    setEditBotId(conn.botId ?? "");
    setFormKey((k) => k + 1);
  };

  const handleSaveEdit = async () => {
    if (!editing || !editName.trim()) return;
    setBusy(true);
    try {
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
          ...(editSecret.trim() ? { signingSecret: editSecret.trim() } : {}),
          ...(editPhoneId.trim() ? { phoneNumberId: editPhoneId.trim() } : {}),
          ...(editVerifyToken.trim() ? { verifyToken: editVerifyToken.trim() } : {}),
          defaultChatId: editDefaultChat.trim() || null,
          channelId: editChannelId || null,
          botId: editBotId || null,
        },
      });
      if (res._tag !== "Success") {
        return reportOpenBotFailure(m(msg("External messaging")), res, m);
      }
      setEditing(null);
    } finally {
      setBusy(false);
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
    try {
      const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMessagingAction, {
        environmentId,
        input: {
          _tag: "send",
          connectionId: testTarget.id,
          placeId,
          text: testText.trim(),
        },
      });
      if (res._tag !== "Success") {
        return reportOpenBotFailure(m(msg("External messaging")), res, m);
      }
      setTestTarget(null);
      setTestText("");
      alert(m(msg("External messaging")), m(msg("Message sent")));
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
    return null;
  };

  return (
    <View layout={{ gap: 10 }}>
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("GitHub"))}
      </Text>
      {AsyncResult.isSuccess(github) ? (
        github.value.connected ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text color={theme.foreground} fontSize={15} layout={{ flex: 1 }}>
              {`@${github.value.login}`}
            </Text>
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
        ) : (
          <View layout={{ gap: 8 }}>
            <TextInput
              defaultValue={ghToken}
              onTextChanged={(event) => setGhToken(event.text)}
              placeholder={m(msg("GitHub token"))}
              layout={{ minHeight: 34 }}
            />
            <Button
              compact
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
          {platform === "whatsapp" ? (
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
          {platform !== "discord" ? (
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
            disabled={busy || !connName.trim() || !connToken.trim()}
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
          <TextInput
            defaultValue={editToken}
            onTextChanged={(event) => setEditToken(event.text)}
            placeholder={m(msg("New token (optional)"))}
            layout={{ minHeight: 34 }}
          />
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
          {editing.platform === "whatsapp" ? (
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
          {editing.platform !== "discord" ? (
            <TextInput
              defaultValue={editSecret}
              onTextChanged={(event) => setEditSecret(event.text)}
              placeholder={m(msg("New signing secret (optional)"))}
              layout={{ minHeight: 34 }}
            />
          ) : null}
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
                      {[conn.platform, conn.accountLabel ?? conn.state, live]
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
