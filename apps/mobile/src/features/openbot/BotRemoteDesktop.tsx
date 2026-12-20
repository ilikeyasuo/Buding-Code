import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  RemoteDesktopAction,
  RemoteDesktopActiveSession,
  RemoteDesktopAuthMode,
  RemoteDesktopControlEvent,
  RemoteDesktopFrame,
  RemoteDesktopTempCodeRotation,
  RemoteDeviceSummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Image, Pressable, TextInput, View, type GestureResponderEvent } from "react-native";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";
import { OpenBotLockGate } from "./OpenBotAppLock";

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

type TouchMode = "trackpad" | "direct";
type ViewMode = "stream" | "frame";
type ModifierKey = "Control" | "Alt" | "Meta" | "Shift";

const MODIFIER_KEYS: readonly ModifierKey[] = ["Control", "Alt", "Meta", "Shift"];
const SPECIAL_KEYS = [
  { key: "Enter", label: "Enter" },
  { key: "Tab", label: "Tab" },
  { key: "Escape", label: "Esc" },
  { key: "Backspace", label: "⌫" },
  { key: "Space", label: "Space" },
  { key: "ArrowLeft", label: "←" },
  { key: "ArrowUp", label: "↑" },
  { key: "ArrowDown", label: "↓" },
  { key: "ArrowRight", label: "→" },
] as const;

interface OptionalLocalAuthModule {
  hasHardwareAsync?: () => Promise<boolean>;
  isEnrolledAsync?: () => Promise<boolean>;
  authenticateAsync?: (opts: {
    promptMessage: string;
    cancelLabel?: string;
    fallbackLabel?: string;
  }) => Promise<{ success: boolean }>;
}

async function promptOptionalBiometricUnlock(
  promptMessage: string,
  cancelLabel: string,
  confirmLabel: string,
): Promise<boolean> {
  try {
    const modName = "expo-local-authentication";
    const dynamicRequire = (globalThis as { require?: (id: string) => unknown }).require;
    const localAuth = (
      typeof dynamicRequire === "function" ? dynamicRequire(modName) : null
    ) as OptionalLocalAuthModule | null;
    if (localAuth?.hasHardwareAsync && localAuth?.authenticateAsync) {
      const hasHardware = await localAuth.hasHardwareAsync();
      const enrolled = localAuth.isEnrolledAsync ? await localAuth.isEnrolledAsync() : hasHardware;
      if (hasHardware && enrolled) {
        const result = await localAuth.authenticateAsync({
          promptMessage,
          cancelLabel,
        });
        return result.success;
      }
    }
  } catch {
    // expo-local-authentication not installed; fall back to explicit confirmation.
  }
  return new Promise<boolean>((resolve) => {
    Dialog.confirm({
      title: promptMessage,
      confirmText: confirmLabel,
      cancelText: cancelLabel,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

export function BotRemoteDesktop({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <OpenBotLockGate scope="remoteDesktop">
      <BotRemoteDesktopContent environmentId={environmentId} />
    </OpenBotLockGate>
  );
}

function BotRemoteDesktopContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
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
  const [pollIntervalMs, setPollIntervalMs] = useState<0 | 1000 | 2500>(2500);
  const [pasteDraft, setPasteDraft] = useState("");
  const [touchMode, setTouchMode] = useState<TouchMode>("trackpad");
  const [viewMode, setViewMode] = useState<ViewMode>("stream");
  const [streamFallbackReason, setStreamFallbackReason] = useState<string | null>(null);
  const [activeModifiers, setActiveModifiers] = useState<readonly ModifierKey[]>([]);
  const [zoom, setZoom] = useState<number>(1);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [cursorNorm, setCursorNorm] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 320,
    height: 220,
  });
  const [requireUnlock, setRequireUnlock] = useState(false);

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const host = snapshot?.host ?? null;
  const devices = snapshot?.devices ?? [];
  const activeSessions = snapshot?.activeSessions ?? [];
  const sunshine = AsyncResult.isSuccess(extensionsResult)
    ? extensionsResult.value.remoteDesktop
    : null;

  const activeStreamSession = sunshine?.sessions?.find((s) => Boolean(s.viewerUrl?.trim())) ?? null;
  const activeViewerUrl = activeStreamSession?.viewerUrl?.trim() || null;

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

  const sendControlEvent = async (sessionId: string, event: RemoteDesktopControlEvent) => {
    if (!canManageDesktop) return;
    await runDesktopAction({
      environmentId,
      input: {
        _tag: "sendSignal",
        sessionId,
        signal: { _tag: "control", event },
      },
    });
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll remote desktop frames on an interval timer while frame polling is active.
  useEffect(() => {
    if (!viewingSessionId || pollIntervalMs === 0) return;
    if (viewMode === "stream" && activeViewerUrl) return;
    const timer = setInterval(() => {
      captureOnInterval(viewingSessionId);
    }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [pollIntervalMs, viewingSessionId, viewMode, activeViewerUrl]);

  const openSessionViewer = async (sessionId: string) => {
    if (requireUnlock) {
      const ok = await promptOptionalBiometricUnlock(
        m(msg("Unlock remote desktop")),
        m(msg("Cancel")),
        m(msg("Unlock")),
      );
      if (!ok) return;
    }
    setStreamFallbackReason(null);
    setViewMode(activeViewerUrl ? "stream" : "frame");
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
      void openSessionViewer(result.session.sessionId);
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
      void openSessionViewer(result.session.sessionId);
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
          event: {
            _tag: "KeyEvent",
            action: "press",
            key,
            ...(activeModifiers.length > 0 ? { modifiers: [...activeModifiers] } : undefined),
          },
        },
      },
      m(msg("Could not send key")),
    );
    void captureSessionFrame(sessionId);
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

  const handleTypeText = async (sessionId: string) => {
    const text = pasteDraft;
    if (!text) return;
    const result = await invokeDesktop(
      "type",
      {
        _tag: "sendSignal",
        sessionId,
        signal: {
          _tag: "control",
          event: { _tag: "KeyEvent", action: "press", key: "Unidentified", text },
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
    input:
      | { readonly _tag: "installSunshine" }
      | { readonly _tag: "startRemoteDesktop" }
      | { readonly _tag: "stopRemoteDesktop" }
      | { readonly _tag: "refreshRemoteDesktop" }
      | { readonly _tag: "createRemoteSession" }
      | { readonly _tag: "selectRemoteDisplay"; readonly displayId: string }
      | { readonly _tag: "closeRemoteSession"; readonly sessionId: string },
    failureTitle: string,
  ) => {
    if (!canManageExtensions || busyKey !== null) return;
    setBusyKey(key);
    const outcome = await runExtensionAction({
      environmentId,
      input,
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome);
    }
  };

  const viewingSession = activeSessions.find((session) => session.sessionId === viewingSessionId);

  const lastTapAtRef = useRef(0);
  const dragOriginRef = useRef({
    pageX: 0,
    pageY: 0,
    x: 0.5,
    y: 0.5,
    panX: 0,
    panY: 0,
    moved: false,
  });
  const lastMoveSentAtRef = useRef(0);

  const handleStageGrant = (evt: GestureResponderEvent) => {
    dragOriginRef.current = {
      pageX: evt.nativeEvent.pageX,
      pageY: evt.nativeEvent.pageY,
      x: cursorNorm.x,
      y: cursorNorm.y,
      panX: panOffset.x,
      panY: panOffset.y,
      moved: false,
    };
  };

  const handleStageMove = (evt: GestureResponderEvent) => {
    if (!viewingSession || !canManageDesktop) return;
    const dx = evt.nativeEvent.pageX - dragOriginRef.current.pageX;
    const dy = evt.nativeEvent.pageY - dragOriginRef.current.pageY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragOriginRef.current.moved = true;
    }
    if (!dragOriginRef.current.moved) return;

    const frameWidth = frame?.width ?? 1280;
    const frameHeight = frame?.height ?? 720;
    if (touchMode === "trackpad") {
      const nx = Math.max(
        0,
        Math.min(1, dragOriginRef.current.x + dx / Math.max(1, stageSize.width)),
      );
      const ny = Math.max(
        0,
        Math.min(1, dragOriginRef.current.y + dy / Math.max(1, stageSize.height)),
      );
      setCursorNorm({ x: nx, y: ny });
      const now = Date.now();
      if (now - lastMoveSentAtRef.current >= 60) {
        lastMoveSentAtRef.current = now;
        void sendControlEvent(viewingSession.sessionId, {
          _tag: "MouseMove",
          x: Math.round(nx * frameWidth),
          y: Math.round(ny * frameHeight),
        });
      }
    } else if (zoom > 1) {
      const maxPanX = ((zoom - 1) * stageSize.width) / 2;
      const maxPanY = ((zoom - 1) * stageSize.height) / 2;
      setPanOffset({
        x: Math.max(-maxPanX, Math.min(maxPanX, dragOriginRef.current.panX + dx)),
        y: Math.max(-maxPanY, Math.min(maxPanY, dragOriginRef.current.panY + dy)),
      });
    }
  };

  const handleStageRelease = (evt: GestureResponderEvent) => {
    if (!viewingSession || !canManageDesktop) return;
    if (dragOriginRef.current.moved) return;

    const frameWidth = frame?.width ?? 1280;
    const frameHeight = frame?.height ?? 720;
    let nx = cursorNorm.x;
    let ny = cursorNorm.y;
    if (touchMode === "direct") {
      nx = Math.max(0, Math.min(1, evt.nativeEvent.locationX / Math.max(1, stageSize.width)));
      ny = Math.max(0, Math.min(1, evt.nativeEvent.locationY / Math.max(1, stageSize.height)));
      setCursorNorm({ x: nx, y: ny });
    }

    const now = Date.now();
    const clicks = now - lastTapAtRef.current < 300 ? 2 : 1;
    lastTapAtRef.current = now;
    const targetSessionId = viewingSession.sessionId;
    void sendControlEvent(targetSessionId, {
      _tag: "MouseClick",
      x: Math.round(nx * frameWidth),
      y: Math.round(ny * frameHeight),
      button: "left",
      clicks,
    });
    setTimeout(() => {
      void captureSessionFrame(targetSessionId);
    }, 250);
  };

  const toggleModifier = (mod: ModifierKey) => {
    setActiveModifiers((prev) =>
      prev.includes(mod) ? prev.filter((item) => item !== mod) : [...prev, mod],
    );
  };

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

          <SettingsSwitchRow
            label={m(msg("Require device unlock before viewing"))}
            value={requireUnlock}
            onValueChange={setRequireUnlock}
          />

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
                    className={`rounded-lg border px-2.5 py-1.5 ${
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
                    className={`rounded-lg border px-2.5 py-1.5 ${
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
            <View className="flex-row items-center gap-2">
              <TextInput
                value={permanentPasswordDraft}
                onChangeText={setPermanentPasswordDraft}
                placeholder={m(msg("Set permanent password"))}
                secureTextEntry
                className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 py-2 text-sm text-foreground"
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Save"))}
                disabled={busyKey !== null || !permanentPasswordDraft.trim()}
                onPress={() => {
                  const password = permanentPasswordDraft.trim();
                  if (!password) return;
                  void invokeDesktop(
                    "perm-pwd",
                    { _tag: "setPermanentPassword", password },
                    m(msg("Could not set permanent password")),
                  ).then((res) => {
                    if (res !== null) setPermanentPasswordDraft("");
                  });
                }}
              />
            </View>
          ) : null}

          {sunshine ? (
            <View className="gap-2 rounded-xl border border-border bg-surface-elevated p-2.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-t3-medium text-xs text-foreground">
                  {m(msg("Sunshine / Stream Host"))}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {sunshine.running ? m(msg("Running")) : m(msg("Stopped"))} · {sunshine.provider}
                </Text>
              </View>
              {sunshine.lastError ? (
                <Text className="text-xs text-destructive">{sunshine.lastError}</Text>
              ) : null}
              {canManageExtensions ? (
                <View className="flex-row flex-wrap gap-1.5">
                  {!sunshine.sunshineInstalled ? (
                    <Button
                      size="compact"
                      tone="primary"
                      label={m(msg("Install Sunshine"))}
                      disabled={busyKey !== null}
                      onPress={() =>
                        void invokeSunshine(
                          "install-sunshine",
                          { _tag: "installSunshine" },
                          m(msg("Could not install Sunshine")),
                        )
                      }
                    />
                  ) : (
                    <>
                      <Button
                        size="compact"
                        tone={sunshine.running ? "secondary" : "primary"}
                        label={sunshine.running ? m(msg("Stop host")) : m(msg("Start host"))}
                        disabled={busyKey !== null}
                        onPress={() =>
                          void invokeSunshine(
                            sunshine.running ? "stop-sunshine" : "start-sunshine",
                            { _tag: sunshine.running ? "stopRemoteDesktop" : "startRemoteDesktop" },
                            m(msg("Could not update Sunshine host")),
                          )
                        }
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("New stream session"))}
                        disabled={busyKey !== null || (!sunshine.enabled && !sunshine.running)}
                        onPress={() =>
                          void invokeSunshine(
                            "create-stream",
                            { _tag: "createRemoteSession" },
                            m(msg("Could not create stream session")),
                          )
                        }
                      />
                    </>
                  )}
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Refresh runtime"))}
                    disabled={busyKey !== null}
                    onPress={() =>
                      void invokeSunshine(
                        "refresh-sunshine",
                        { _tag: "refreshRemoteDesktop" },
                        m(msg("Could not refresh Sunshine status")),
                      )
                    }
                  />
                </View>
              ) : null}
              {sunshine.displays && sunshine.displays.length > 0 ? (
                <View className="flex-row flex-wrap gap-1.5">
                  {sunshine.displays.map((display) => (
                    <Button
                      key={display.id}
                      size="compact"
                      tone={sunshine.selectedDisplayId === display.id ? "primary" : "secondary"}
                      label={display.label}
                      disabled={busyKey !== null || !canManageExtensions}
                      onPress={() =>
                        void invokeSunshine(
                          `display:${display.id}`,
                          { _tag: "selectRemoteDisplay", displayId: display.id },
                          m(msg("Could not select display")),
                        )
                      }
                    />
                  ))}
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
                            } else {
                              void openSessionViewer(session.sessionId);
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

          {viewingSession || activeViewerUrl ? (
            <View className="gap-2.5 rounded-xl border border-accent/40 bg-surface-elevated p-2.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-t3-medium text-xs text-foreground">
                  {m(msg("Interactive remote viewer"))}
                </Text>
                {activeViewerUrl && viewingSession ? (
                  <View className="flex-row gap-1">
                    <Button
                      size="compact"
                      tone={viewMode === "stream" ? "primary" : "secondary"}
                      label={m(msg("Live stream"))}
                      onPress={() => {
                        setStreamFallbackReason(null);
                        setViewMode("stream");
                      }}
                    />
                    <Button
                      size="compact"
                      tone={viewMode === "frame" ? "primary" : "secondary"}
                      label={m(msg("Frames"))}
                      onPress={() => setViewMode("frame")}
                    />
                  </View>
                ) : null}
              </View>

              {streamFallbackReason ? (
                <Text className="text-xs text-foreground-muted">{streamFallbackReason}</Text>
              ) : null}

              {viewMode === "stream" && activeViewerUrl ? (
                <View className="h-64 overflow-hidden rounded-lg bg-black">
                  <WebView
                    source={{ uri: activeViewerUrl }}
                    javaScriptEnabled
                    mediaPlaybackRequiresUserAction={false}
                    allowsInlineMediaPlayback
                    onError={() => {
                      setStreamFallbackReason(
                        m(msg("Stream unavailable; switched to frame mode.")),
                      );
                      setViewMode("frame");
                    }}
                    onHttpError={() => {
                      setStreamFallbackReason(
                        m(msg("Stream unavailable; switched to frame mode.")),
                      );
                      setViewMode("frame");
                    }}
                  />
                </View>
              ) : viewingSession ? (
                <>
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <SegmentedControl<TouchMode>
                      selected={touchMode}
                      onSelect={setTouchMode}
                      options={[
                        { value: "trackpad", label: m(msg("Trackpad")) },
                        { value: "direct", label: m(msg("Touch")) },
                      ]}
                    />
                    <View className="flex-row items-center gap-1">
                      <Button
                        size="compact"
                        tone="secondary"
                        label="−"
                        disabled={zoom <= 1}
                        onPress={() => {
                          const next = Math.max(1, Number((zoom - 0.5).toFixed(1)));
                          setZoom(next);
                          if (next === 1) setPanOffset({ x: 0, y: 0 });
                        }}
                      />
                      <Text className="text-xs tabular-nums text-foreground-muted">
                        {`${Math.round(zoom * 100)}%`}
                      </Text>
                      <Button
                        size="compact"
                        tone="secondary"
                        label="+"
                        disabled={zoom >= 3}
                        onPress={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
                      />
                    </View>
                  </View>

                  <View
                    className="h-60 w-full overflow-hidden rounded-lg bg-black"
                    onLayout={(event) => {
                      const { width, height } = event.nativeEvent.layout;
                      if (width > 0 && height > 0) setStageSize({ width, height });
                    }}
                    onStartShouldSetResponder={() => true}
                    onMoveShouldSetResponder={() => true}
                    onResponderGrant={handleStageGrant}
                    onResponderMove={handleStageMove}
                    onResponderRelease={handleStageRelease}
                  >
                    {frame ? (
                      <Image
                        source={{ uri: `data:${frame.mimeType};base64,${frame.dataBase64}` }}
                        resizeMode="contain"
                        className="h-full w-full"
                        style={{
                          transform: [
                            { translateX: panOffset.x },
                            { translateY: panOffset.y },
                            { scale: zoom },
                          ],
                        }}
                      />
                    ) : (
                      <View className="flex-1 items-center justify-center">
                        <Text className="text-xs text-foreground-muted">
                          {m(msg("Capturing remote screen…"))}
                        </Text>
                      </View>
                    )}
                    {touchMode === "trackpad" ? (
                      <View
                        pointerEvents="none"
                        className="absolute h-3.5 w-3.5 rounded-full border-2 border-white bg-accent"
                        style={{
                          left: Math.max(0, cursorNorm.x * stageSize.width - 7),
                          top: Math.max(0, cursorNorm.y * stageSize.height - 7),
                        }}
                      />
                    ) : null}
                  </View>

                  <View className="flex-row flex-wrap items-center gap-1.5">
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Right click"))}
                      disabled={!canManageDesktop}
                      onPress={() => {
                        void sendControlEvent(viewingSession.sessionId, {
                          _tag: "MouseClick",
                          x: Math.round(cursorNorm.x * (frame?.width ?? 1280)),
                          y: Math.round(cursorNorm.y * (frame?.height ?? 720)),
                          button: "right",
                          clicks: 1,
                        });
                        setTimeout(() => void captureSessionFrame(viewingSession.sessionId), 250);
                      }}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Scroll up"))}
                      disabled={!canManageDesktop}
                      onPress={() =>
                        void sendControlEvent(viewingSession.sessionId, {
                          _tag: "MouseWheel",
                          x: Math.round(cursorNorm.x * (frame?.width ?? 1280)),
                          y: Math.round(cursorNorm.y * (frame?.height ?? 720)),
                          deltaX: 0,
                          deltaY: -120,
                        })
                      }
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Scroll down"))}
                      disabled={!canManageDesktop}
                      onPress={() =>
                        void sendControlEvent(viewingSession.sessionId, {
                          _tag: "MouseWheel",
                          x: Math.round(cursorNorm.x * (frame?.width ?? 1280)),
                          y: Math.round(cursorNorm.y * (frame?.height ?? 720)),
                          deltaX: 0,
                          deltaY: 120,
                        })
                      }
                    />
                    <Button
                      size="compact"
                      tone={pollIntervalMs === 1000 ? "primary" : "secondary"}
                      label={m(msg("1s"))}
                      onPress={() => setPollIntervalMs(pollIntervalMs === 1000 ? 0 : 1000)}
                    />
                    <Button
                      size="compact"
                      tone={pollIntervalMs === 2500 ? "primary" : "secondary"}
                      label={m(msg("2.5s"))}
                      onPress={() => setPollIntervalMs(pollIntervalMs === 2500 ? 0 : 2500)}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Refresh"))}
                      onPress={() => void captureSessionFrame(viewingSession.sessionId)}
                    />
                  </View>
                </>
              ) : null}

              {viewingSession && canManageDesktop ? (
                <View className="gap-2 border-t border-border pt-2">
                  <View className="flex-row gap-1.5">
                    <TextInput
                      value={pasteDraft}
                      onChangeText={setPasteDraft}
                      placeholder={m(msg("Type or paste text to remote desktop"))}
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm text-foreground"
                    />
                    <Button
                      size="compact"
                      tone="primary"
                      label={m(msg("Type"))}
                      disabled={busyKey !== null || !pasteDraft}
                      onPress={() => void handleTypeText(viewingSession.sessionId)}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Paste"))}
                      disabled={busyKey !== null || !pasteDraft.trim()}
                      onPress={() => void handleSendPaste(viewingSession.sessionId)}
                    />
                  </View>
                  <View className="flex-row flex-wrap gap-1.5">
                    {MODIFIER_KEYS.map((mod) => (
                      <Button
                        key={mod}
                        size="compact"
                        tone={activeModifiers.includes(mod) ? "primary" : "secondary"}
                        label={mod}
                        onPress={() => toggleModifier(mod)}
                      />
                    ))}
                  </View>
                  <View className="flex-row flex-wrap gap-1.5">
                    {SPECIAL_KEYS.map((item) => (
                      <Button
                        key={item.key}
                        size="compact"
                        tone="secondary"
                        label={item.label}
                        disabled={busyKey !== null}
                        onPress={() => void handleSendKey(viewingSession.sessionId, item.key)}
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
