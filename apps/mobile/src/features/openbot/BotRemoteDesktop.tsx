import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  RemoteDesktopAction,
  RemoteDesktopActiveSession,
  RemoteDesktopAuthMode,
  RemoteDesktopFrame,
  RemoteDesktopTempCodeRotation,
  RemoteDeviceSummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Image, Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

const AUTH_MODES: readonly RemoteDesktopAuthMode[] = [
  "temp_only",
  "permanent_only",
  "temp_or_permanent",
];

const ROTATION_POLICIES: readonly RemoteDesktopTempCodeRotation[] = [
  "after_each_connection",
  "hourly",
  "daily",
  "manual",
];

export function BotRemoteDesktop({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.remoteDesktop({ environmentId, input: {} }),
  );
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManageDesktop = useAtomValue(
    serverEnvironment.remoteDesktopAction.permissionAtom(environmentId),
  );
  const canManageExtensions = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runDesktopAction = useAtomCommand(serverEnvironment.remoteDesktopAction, {
    label: "remote desktop",
    reportFailure: false,
  });
  const runExtensionAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    label: "remote desktop runtime",
    reportFailure: false,
  });

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [permanentPasswordDraft, setPermanentPasswordDraft] = useState("");
  const [connectCode, setConnectCode] = useState("");
  const [connectPassword, setConnectPassword] = useState("");
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(null);
  const [frame, setFrame] = useState<RemoteDesktopFrame | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [pasteDraft, setPasteDraft] = useState("");

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const host = snapshot?.host ?? null;
  const devices = snapshot?.devices ?? [];
  const activeSessions = snapshot?.activeSessions ?? [];
  const sunshine = AsyncResult.isSuccess(extensionsResult)
    ? extensionsResult.value.remoteDesktop
    : null;

  const authModeLabel = (mode: RemoteDesktopAuthMode) => {
    if (mode === "temp_only") return m(msg("Temp code"));
    if (mode === "permanent_only") return m(msg("Permanent"));
    return m(msg("Both"));
  };

  const rotationLabel = (policy: RemoteDesktopTempCodeRotation) => {
    if (policy === "after_each_connection") return m(msg("Per session"));
    if (policy === "hourly") return m(msg("Hourly"));
    if (policy === "daily") return m(msg("Daily"));
    return m(msg("Manual"));
  };

  const invokeDesktop = async (key: string, action: RemoteDesktopAction, failureTitle: string) => {
    if (!canManageDesktop || busyKey !== null) return null;
    setBusyKey(key);
    const outcome = await runDesktopAction({ environmentId, input: action });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome);
      return null;
    }
    return outcome.value;
  };

  const captureSessionFrame = async (sessionId: string) => {
    if (!canManageDesktop) return;
    const outcome = await runDesktopAction({
      environmentId,
      input: { _tag: "captureFrame", sessionId, maxWidth: 960, quality: 70 },
    });
    if (outcome._tag === "Success" && outcome.value._tag === "frame") {
      setFrame(outcome.value.frame);
    } else if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not capture remote screen")), outcome);
    }
  };

  const captureOnInterval = useEffectEvent((sessionId: string) => {
    void captureSessionFrame(sessionId);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll remote desktop frames on an interval timer while auto-refresh is enabled.
  useEffect(() => {
    if (!viewingSessionId || !autoRefresh) return;
    const timer = setInterval(() => {
      captureOnInterval(viewingSessionId);
    }, 2_500);
    return () => clearInterval(timer);
  }, [autoRefresh, viewingSessionId]);

  const openSessionViewer = (sessionId: string) => {
    setViewingSessionId(sessionId);
    void captureSessionFrame(sessionId);
  };

  const handleConnectByCode = async () => {
    const code = connectCode.trim();
    const password = connectPassword.trim();
    if (!code || !password) return;
    const result = await invokeDesktop(
      "connect",
      { _tag: "connectByCode", remoteCode: code, password },
      m(msg("Could not connect to remote desktop")),
    );
    if (result && result._tag === "session") {
      setConnectCode("");
      setConnectPassword("");
      openSessionViewer(result.session.sessionId);
    }
  };

  const handleConnectDevice = async (device: RemoteDeviceSummary) => {
    const result = await invokeDesktop(
      `device:${device.deviceId}`,
      {
        _tag: "connectToDevice",
        deviceId: device.deviceId,
        transportPreference: device.transportPreference,
      },
      m(msg("Could not connect to device")),
    );
    if (result && result._tag === "session") {
      openSessionViewer(result.session.sessionId);
    }
  };

  const handleDisconnect = async (session: RemoteDesktopActiveSession) => {
    const result = await invokeDesktop(
      `disconnect:${session.sessionId}`,
      { _tag: "disconnectSession", sessionId: session.sessionId },
      m(msg("Could not disconnect remote session")),
    );
    if (result !== null && viewingSessionId === session.sessionId) {
      setViewingSessionId(null);
      setFrame(null);
      setAutoRefresh(false);
    }
  };

  const handleSendKey = async (sessionId: string, key: string) => {
    await invokeDesktop(
      `key:${key}`,
      {
        _tag: "sendSignal",
        sessionId,
        signal: {
          _tag: "control",
          event: { _tag: "KeyEvent", action: "press", key },
        },
      },
      m(msg("Could not send key")),
    );
  };

  const handleSendPaste = async (sessionId: string) => {
    const text = pasteDraft.trim();
    if (!text) return;
    const result = await invokeDesktop(
      "paste",
      {
        _tag: "sendSignal",
        sessionId,
        signal: {
          _tag: "control",
          event: { _tag: "ClipboardPaste", text },
        },
      },
      m(msg("Could not send text")),
    );
    if (result !== null) {
      setPasteDraft("");
      void captureSessionFrame(sessionId);
    }
  };

  const invokeSunshine = async (
    key: string,
    tag: "installSunshine" | "startRemoteDesktop" | "stopRemoteDesktop" | "refreshRemoteDesktop",
    failureTitle: string,
  ) => {
    if (!canManageExtensions || busyKey !== null) return;
    setBusyKey(key);
    const outcome = await runExtensionAction({
      environmentId,
      input: { _tag: tag },
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome);
    }
  };

  const viewingSession = activeSessions.find((session) => session.sessionId === viewingSessionId);

  return (
    <SettingsSection title={m(msg("Remote Desktop"))}>
      {!host ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">
          {m(msg("Loading remote desktop status…"))}
        </Text>
      ) : (
        <View className="gap-3 px-4 py-3">
          <View className="flex-row items-center justify-between gap-2">
            <View className="min-w-0 flex-1">
              <Text className="font-t3-medium text-sm text-foreground">
                {host.enabled ? m(msg("Host enabled")) : m(msg("Host disabled"))}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {m(msg("Remote code"))}: {host.remoteCode}
                {host.tempCode ? ` · ${m(msg("Temp"))}: ${host.tempCode}` : ""}
              </Text>
            </View>
            {canManageDesktop ? (
              <View className="flex-row gap-1.5">
                <Button
                  size="compact"
                  tone={host.enabled ? "secondary" : "primary"}
                  label={host.enabled ? m(msg("Disable")) : m(msg("Enable"))}
                  disabled={busyKey !== null}
                  onPress={() =>
                    void invokeDesktop(
                      "toggle",
                      { _tag: "setEnabled", enabled: !host.enabled },
                      m(msg("Could not update remote desktop")),
                    )
                  }
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Refresh"))}
                  disabled={busyKey !== null}
                  onPress={() =>
                    void invokeDesktop(
                      "refresh",
                      { _tag: "refreshStatus" },
                      m(msg("Could not refresh remote desktop status")),
                    )
                  }
                />
              </View>
            ) : null}
          </View>

          {canManageDesktop ? (
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Rotate code"))}
                disabled={busyKey !== null}
                onPress={() =>
                  void invokeDesktop(
                    "rotate-code",
                    { _tag: "rotateRemoteCode" },
                    m(msg("Could not rotate remote code")),
                  )
                }
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Refresh temp code"))}
                disabled={busyKey !== null}
                onPress={() =>
                  void invokeDesktop(
                    "refresh-temp",
                    { _tag: "refreshTempCode" },
                    m(msg("Could not refresh temporary code")),
                  )
                }
              />
            </View>
          ) : null}

          <View className="gap-1.5">
            <Text className="text-xs text-foreground-muted">{m(msg("Auth mode"))}</Text>
            <View className="flex-row flex-wrap gap-1.5">
              {AUTH_MODES.map((mode) => {
                const selected = host.authMode === mode;
                return (
                  <Pressable
                    key={mode}
                    disabled={!canManageDesktop || busyKey !== null}
                    onPress={() =>
                      void invokeDesktop(
                        `auth:${mode}`,
                        { _tag: "setAuthMode", authMode: mode },
                        m(msg("Could not update auth mode")),
                      )
                    }
                    className={`rounded-full border px-2.5 py-1 ${
                      selected ? "border-accent bg-accent/15" : "border-border bg-surface-elevated"
                    }`}
                  >
                    <Text className="text-xs text-foreground">{authModeLabel(mode)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View className="gap-1.5">
            <Text className="text-xs text-foreground-muted">{m(msg("Temp code rotation"))}</Text>
            <View className="flex-row flex-wrap gap-1.5">
              {ROTATION_POLICIES.map((policy) => {
                const selected = host.tempCodeRotation === policy;
                return (
                  <Pressable
                    key={policy}
                    disabled={!canManageDesktop || busyKey !== null}
                    onPress={() =>
                      void invokeDesktop(
                        `rot:${policy}`,
                        { _tag: "setTempCodeRotation", rotation: policy },
                        m(msg("Could not update rotation policy")),
                      )
                    }
                    className={`rounded-full border px-2.5 py-1 ${
                      selected ? "border-accent bg-accent/15" : "border-border bg-surface-elevated"
                    }`}
                  >
                    <Text className="text-xs text-foreground">{rotationLabel(policy)}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {canManageDesktop ? (
            <View className="gap-1.5 rounded-xl border border-border bg-surface-elevated p-2.5">
              <Text className="text-xs text-foreground-muted">
                {host.hasPermanentPassword
                  ? m(msg("Permanent password is set"))
                  : m(msg("Set permanent password"))}
              </Text>
              <TextInput
                value={permanentPasswordDraft}
                onChangeText={setPermanentPasswordDraft}
                placeholder={m(msg("New permanent password"))}
                secureTextEntry
                className="rounded-lg border border-border bg-surface px-2.5 py-2 text-sm text-foreground"
              />
              <View className="flex-row gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Save password"))}
                  disabled={busyKey !== null || permanentPasswordDraft.trim().length < 4}
                  onPress={() =>
                    void invokeDesktop(
                      "set-pwd",
                      {
                        _tag: "setPermanentPassword",
                        password: permanentPasswordDraft.trim(),
                      },
                      m(msg("Could not save permanent password")),
                    ).then((res) => {
                      if (res !== null) setPermanentPasswordDraft("");
                    })
                  }
                />
                {host.hasPermanentPassword ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Clear"))}
                    disabled={busyKey !== null}
                    onPress={() =>
                      void invokeDesktop(
                        "clear-pwd",
                        { _tag: "clearPermanentPassword" },
                        m(msg("Could not clear permanent password")),
                      )
                    }
                  />
                ) : null}
              </View>
            </View>
          ) : null}

          {sunshine ? (
            <View className="gap-2 rounded-xl border border-border bg-surface-elevated p-2.5">
              <Text className="font-t3-medium text-xs text-foreground">
                {m(msg("Sunshine host runtime"))}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {sunshine.sunshineInstalled ? m(msg("Installed")) : m(msg("Not installed"))} ·{" "}
                {sunshine.running ? m(msg("Running")) : m(msg("Stopped"))} · {sunshine.hostAddress}:
                {sunshine.port}
              </Text>
              {sunshine.lastError ? (
                <Text className="text-xs text-destructive">{sunshine.lastError}</Text>
              ) : null}
              {canManageExtensions ? (
                <View className="flex-row flex-wrap gap-2">
                  {!sunshine.sunshineInstalled ? (
                    <Button
                      size="compact"
                      tone="primary"
                      label={m(msg("Install Sunshine"))}
                      disabled={busyKey !== null}
                      onPress={() =>
                        void invokeSunshine(
                          "install-sunshine",
                          "installSunshine",
                          m(msg("Could not install Sunshine")),
                        )
                      }
                    />
                  ) : (
                    <Button
                      size="compact"
                      tone={sunshine.running ? "secondary" : "primary"}
                      label={sunshine.running ? m(msg("Stop host")) : m(msg("Start host"))}
                      disabled={busyKey !== null}
                      onPress={() =>
                        void invokeSunshine(
                          sunshine.running ? "stop-sunshine" : "start-sunshine",
                          sunshine.running ? "stopRemoteDesktop" : "startRemoteDesktop",
                          m(msg("Could not update Sunshine host")),
                        )
                      }
                    />
                  )}
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Refresh runtime"))}
                    disabled={busyKey !== null}
                    onPress={() =>
                      void invokeSunshine(
                        "refresh-sunshine",
                        "refreshRemoteDesktop",
                        m(msg("Could not refresh Sunshine status")),
                      )
                    }
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {canManageDesktop ? (
            <View className="gap-2 rounded-xl border border-border bg-surface-elevated p-2.5">
              <Text className="font-t3-medium text-xs text-foreground">
                {m(msg("Connect by remote code"))}
              </Text>
              <TextInput
                value={connectCode}
                onChangeText={setConnectCode}
                placeholder={m(msg("Remote code (e.g. 123-456-789)"))}
                autoCapitalize="none"
                className="rounded-lg border border-border bg-surface px-2.5 py-2 text-sm text-foreground"
              />
              <TextInput
                value={connectPassword}
                onChangeText={setConnectPassword}
                placeholder={m(msg("Temporary or permanent password"))}
                secureTextEntry
                className="rounded-lg border border-border bg-surface px-2.5 py-2 text-sm text-foreground"
              />
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Connect"))}
                disabled={busyKey !== null || !connectCode.trim() || !connectPassword.trim()}
                onPress={() => void handleConnectByCode()}
              />
            </View>
          ) : null}

          {devices.length > 0 ? (
            <View className="gap-1.5">
              <Text className="text-xs text-foreground-muted">{m(msg("Devices"))}</Text>
              {devices.map((device) => (
                <View
                  key={device.deviceId}
                  className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-surface-elevated px-3 py-2"
                >
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                      {device.name}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {device.online ? m(msg("Online")) : m(msg("Offline"))} · {device.platform}
                    </Text>
                  </View>
                  {canManageDesktop ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Connect"))}
                      disabled={
                        busyKey !== null || !device.online || device.desktopStatus !== "ready"
                      }
                      onPress={() => void handleConnectDevice(device)}
                    />
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {activeSessions.length > 0 ? (
            <View className="gap-2">
              <Text className="text-xs text-foreground-muted">{m(msg("Active sessions"))}</Text>
              {activeSessions.map((session) => {
                const isViewing = viewingSessionId === session.sessionId;
                return (
                  <View
                    key={session.sessionId}
                    className="gap-2 rounded-xl border border-border bg-surface-elevated p-2.5"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1">
                        <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                          {session.targetCode ?? session.targetDeviceId ?? session.sessionId}
                        </Text>
                        <Text className="text-xs text-foreground-muted">
                          {session.transport} · {session.mode}
                        </Text>
                      </View>
                      <View className="flex-row gap-1.5">
                        <Button
                          size="compact"
                          tone={isViewing ? "primary" : "secondary"}
                          label={isViewing ? m(msg("Hide")) : m(msg("View"))}
                          onPress={() => {
                            if (isViewing) {
                              setViewingSessionId(null);
                              setAutoRefresh(false);
                            } else {
                              openSessionViewer(session.sessionId);
                            }
                          }}
                        />
                        {canManageDesktop ? (
                          <Button
                            size="compact"
                            tone="danger"
                            label={m(msg("Disconnect"))}
                            disabled={busyKey !== null}
                            onPress={() => void handleDisconnect(session)}
                          />
                        ) : null}
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {viewingSession ? (
            <View className="gap-2 rounded-xl border border-accent/40 bg-surface-elevated p-2.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-t3-medium text-xs text-foreground">
                  {m(msg("Remote screen viewer"))}
                </Text>
                <View className="flex-row gap-1.5">
                  <Button
                    size="compact"
                    tone={autoRefresh ? "primary" : "secondary"}
                    label={autoRefresh ? m(msg("Auto on")) : m(msg("Auto off"))}
                    onPress={() => setAutoRefresh((current) => !current)}
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Refresh frame"))}
                    onPress={() => void captureSessionFrame(viewingSession.sessionId)}
                  />
                </View>
              </View>
              {frame ? (
                <Image
                  source={{ uri: `data:${frame.mimeType};base64,${frame.dataBase64}` }}
                  resizeMode="contain"
                  className="h-48 w-full rounded-lg bg-black"
                />
              ) : (
                <Text className="py-6 text-center text-xs text-foreground-muted">
                  {m(msg("Capturing remote screen…"))}
                </Text>
              )}
              {canManageDesktop ? (
                <View className="gap-2">
                  <View className="flex-row gap-1.5">
                    <TextInput
                      value={pasteDraft}
                      onChangeText={setPasteDraft}
                      placeholder={m(msg("Send text to remote clipboard"))}
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
                    />
                    <Button
                      size="compact"
                      tone="primary"
                      label={m(msg("Send"))}
                      disabled={busyKey !== null || !pasteDraft.trim()}
                      onPress={() => void handleSendPaste(viewingSession.sessionId)}
                    />
                  </View>
                  <View className="flex-row flex-wrap gap-1.5">
                    {(["Enter", "Escape", "Space"] as const).map((keyName) => (
                      <Button
                        key={keyName}
                        size="compact"
                        tone="secondary"
                        label={keyName}
                        disabled={busyKey !== null}
                        onPress={() => void handleSendKey(viewingSession.sessionId, keyName)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      )}
    </SettingsSection>
  );
}
