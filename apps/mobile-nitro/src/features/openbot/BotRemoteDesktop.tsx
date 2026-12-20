import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { Image, Text, TextInput, View } from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";
import { useEffect, useEffectEvent, useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { decodeDataImageUri } from "../../ui/dataImageUri.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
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

  const frameDataUri = frame ? `data:${frame.mimeType};base64,${frame.dataBase64}` : null;
  const frameLoader = useMemo(
    () =>
      frameDataUri
        ? new ImageLoader(
            async () => {
              const bytes = decodeDataImageUri(frameDataUri);
              if (!bytes) {
                throw new Error("Could not decode remote desktop frame");
              }
              return bytes;
            },
            { allowCaching: false },
          )
        : null,
    [frameDataUri],
  );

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
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.remoteDesktopAction, {
      environmentId,
      input: action,
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome, m);
      return null;
    }
    return outcome.value;
  };

  const captureSessionFrame = async (sessionId: string) => {
    if (!canManageDesktop) return;
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.remoteDesktopAction, {
      environmentId,
      input: { _tag: "captureFrame", sessionId, maxWidth: 960, quality: 70 },
    });
    if (outcome._tag === "Success" && outcome.value._tag === "frame") {
      setFrame(outcome.value.frame);
    } else if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not capture remote screen")), outcome, m);
    }
  };

  const captureOnInterval = useEffectEvent((sessionId: string) => {
    void captureSessionFrame(sessionId);
  });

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
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotExtensionsAction,
      {
        environmentId,
        input: { _tag: tag },
      },
    );
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome, m);
    }
  };

  const viewingSession = activeSessions.find((session) => session.sessionId === viewingSessionId);

  return (
    <GroupedSection title={m(msg("Remote Desktop"))}>
      {!host ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading remote desktop status…"))}
          </Text>
        </View>
      ) : (
        <View
          layout={{
            gap: 10,
            paddingLeft: 18,
            paddingRight: 18,
            paddingTop: 12,
            paddingBottom: 14,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1 }}>
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {host.enabled ? m(msg("Host enabled")) : m(msg("Host disabled"))}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {`${m(msg("Remote code"))}: ${host.remoteCode}${host.tempCode ? ` · ${m(msg("Temp"))}: ${host.tempCode}` : ""}`}
              </Text>
            </View>
            {canManageDesktop ? (
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <Button
                  compact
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
                  compact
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
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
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
                compact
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

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Auth mode"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {AUTH_MODES.map((mode) => {
                const selected = host.authMode === mode;
                return (
                  <Pressable
                    key={mode}
                    onPress={() =>
                      void invokeDesktop(
                        `auth:${mode}`,
                        { _tag: "setAuthMode", authMode: mode },
                        m(msg("Could not update auth mode")),
                      )
                    }
                  >
                    <View
                      layout={{
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderWidth: 1,
                      }}
                      style={{
                        cornerRadius: 999,
                        borderColor: selected ? theme.primary : theme.border,
                        background: selected ? theme.subtle : theme.card,
                      }}
                    >
                      <Text fontSize={12} color={theme.foreground}>
                        {authModeLabel(mode)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Temp code rotation"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {ROTATION_POLICIES.map((policy) => {
                const selected = host.tempCodeRotation === policy;
                return (
                  <Pressable
                    key={policy}
                    onPress={() =>
                      void invokeDesktop(
                        `rot:${policy}`,
                        { _tag: "setTempCodeRotation", rotation: policy },
                        m(msg("Could not update rotation policy")),
                      )
                    }
                  >
                    <View
                      layout={{
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderWidth: 1,
                      }}
                      style={{
                        cornerRadius: 999,
                        borderColor: selected ? theme.primary : theme.border,
                        background: selected ? theme.subtle : theme.card,
                      }}
                    >
                      <Text fontSize={12} color={theme.foreground}>
                        {rotationLabel(policy)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {canManageDesktop ? (
            <View
              layout={{ gap: 6, padding: 10, borderWidth: 1 }}
              style={{
                cornerRadius: 10,
                borderColor: theme.border,
                background: theme.card,
              }}
            >
              <Text fontSize={12} color={theme.secondary}>
                {host.hasPermanentPassword
                  ? m(msg("Permanent password is set"))
                  : m(msg("Set permanent password"))}
              </Text>
              <TextInput
                defaultValue={permanentPasswordDraft}
                placeholder={m(msg("New permanent password"))}
                onTextChanged={(event) => setPermanentPasswordDraft(event.text)}
                layout={{ minHeight: 34, paddingLeft: 10, paddingRight: 10, borderWidth: 1 }}
                style={{
                  cornerRadius: 8,
                  borderColor: theme.inputBorder,
                  background: theme.inputBackground,
                }}
              />
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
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
                    compact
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
            <View
              layout={{ gap: 6, padding: 10, borderWidth: 1 }}
              style={{
                cornerRadius: 10,
                borderColor: theme.border,
                background: theme.card,
              }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                {m(msg("Sunshine host runtime"))}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {`${sunshine.sunshineInstalled ? m(msg("Installed")) : m(msg("Not installed"))} · ${sunshine.running ? m(msg("Running")) : m(msg("Stopped"))} · ${sunshine.hostAddress}:${sunshine.port}`}
              </Text>
              {sunshine.lastError ? (
                <Text fontSize={12} color={theme.danger}>
                  {sunshine.lastError}
                </Text>
              ) : null}
              {canManageExtensions ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {!sunshine.sunshineInstalled ? (
                    <Button
                      compact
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
                      compact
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
                    compact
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
            <View
              layout={{ gap: 6, padding: 10, borderWidth: 1 }}
              style={{
                cornerRadius: 10,
                borderColor: theme.border,
                background: theme.card,
              }}
            >
              <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                {m(msg("Connect by remote code"))}
              </Text>
              <TextInput
                defaultValue={connectCode}
                placeholder={m(msg("Remote code (e.g. 123-456-789)"))}
                onTextChanged={(event) => setConnectCode(event.text)}
                layout={{ minHeight: 34, paddingLeft: 10, paddingRight: 10, borderWidth: 1 }}
                style={{
                  cornerRadius: 8,
                  borderColor: theme.inputBorder,
                  background: theme.inputBackground,
                }}
              />
              <TextInput
                defaultValue={connectPassword}
                placeholder={m(msg("Temporary or permanent password"))}
                onTextChanged={(event) => setConnectPassword(event.text)}
                layout={{ minHeight: 34, paddingLeft: 10, paddingRight: 10, borderWidth: 1 }}
                style={{
                  cornerRadius: 8,
                  borderColor: theme.inputBorder,
                  background: theme.inputBackground,
                }}
              />
              <Button
                compact
                tone="primary"
                label={m(msg("Connect"))}
                disabled={busyKey !== null || !connectCode.trim() || !connectPassword.trim()}
                onPress={() => void handleConnectByCode()}
              />
            </View>
          ) : null}

          {devices.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Devices"))}
              </Text>
              {devices.map((device) => (
                <View
                  key={device.deviceId}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: 10,
                    borderWidth: 1,
                  }}
                  style={{
                    cornerRadius: 10,
                    borderColor: theme.border,
                    background: theme.card,
                  }}
                >
                  <View layout={{ flex: 1 }}>
                    <Text
                      fontSize={14}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                    >
                      {device.name}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {`${device.online ? m(msg("Online")) : m(msg("Offline"))} · ${device.platform}`}
                    </Text>
                  </View>
                  {canManageDesktop ? (
                    <Button
                      compact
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
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Active sessions"))}
              </Text>
              {activeSessions.map((session) => {
                const isViewing = viewingSessionId === session.sessionId;
                return (
                  <View
                    key={session.sessionId}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: 10,
                      borderWidth: 1,
                    }}
                    style={{
                      cornerRadius: 10,
                      borderColor: theme.border,
                      background: theme.card,
                    }}
                  >
                    <View layout={{ flex: 1 }}>
                      <Text
                        fontSize={14}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {session.targetCode ?? session.targetDeviceId ?? session.sessionId}
                      </Text>
                      <Text fontSize={12} color={theme.secondary}>
                        {`${session.transport} · ${session.mode}`}
                      </Text>
                    </View>
                    <View layout={{ flexDirection: "row", gap: 6 }}>
                      <Button
                        compact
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
                          compact
                          tone="danger"
                          label={m(msg("Disconnect"))}
                          disabled={busyKey !== null}
                          onPress={() => void handleDisconnect(session)}
                        />
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {viewingSession ? (
            <View
              layout={{ gap: 8, padding: 10, borderWidth: 1 }}
              style={{
                cornerRadius: 10,
                borderColor: theme.primary,
                background: theme.card,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text fontSize={13} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("Remote screen viewer"))}
                </Text>
                <View layout={{ flexDirection: "row", gap: 6 }}>
                  <Button
                    compact
                    tone={autoRefresh ? "primary" : "secondary"}
                    label={autoRefresh ? m(msg("Auto on")) : m(msg("Auto off"))}
                    onPress={() => setAutoRefresh((current) => !current)}
                  />
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Refresh frame"))}
                    onPress={() => void captureSessionFrame(viewingSession.sessionId)}
                  />
                </View>
              </View>
              {frameLoader ? (
                <Image
                  image={frameLoader}
                  resizeMode="contain"
                  layout={{ height: 196, width: "100%" }}
                  style={{ cornerRadius: 8, background: "#000000" }}
                />
              ) : (
                <Text fontSize={12} color={theme.secondary}>
                  {m(msg("Capturing remote screen…"))}
                </Text>
              )}
              {canManageDesktop ? (
                <View layout={{ gap: 6 }}>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <TextInput
                      defaultValue={pasteDraft}
                      placeholder={m(msg("Send text to remote clipboard"))}
                      onTextChanged={(event) => setPasteDraft(event.text)}
                      layout={{
                        flex: 1,
                        minHeight: 34,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderWidth: 1,
                      }}
                      style={{
                        cornerRadius: 8,
                        borderColor: theme.inputBorder,
                        background: theme.inputBackground,
                      }}
                    />
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Send"))}
                      disabled={busyKey !== null || !pasteDraft.trim()}
                      onPress={() => void handleSendPaste(viewingSession.sessionId)}
                    />
                  </View>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {(["Enter", "Escape", "Space"] as const).map((keyName) => (
                      <Button
                        key={keyName}
                        compact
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
    </GroupedSection>
  );
}
