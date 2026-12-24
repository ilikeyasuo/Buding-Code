import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotComputerUseAction,
  OpenBotMacAutomationApp,
  OpenBotMacAutomationPermissionResult,
  OpenBotMacAutomationPermissionStatus,
  OpenBotMacAutomationPermissionTarget,
} from "@t3tools/contracts/openbotComputerUse";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Image, Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

function formatIdleDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function BotComputerUse({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const state = useAtomValue(serverEnvironment.openbotComputerUse({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotComputerUseAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState<readonly string[]>([]);
  const [debugX, setDebugX] = useState("400");
  const [debugY, setDebugY] = useState("300");
  const [debugScrollY, setDebugScrollY] = useState("-240");
  const [treeSummary, setTreeSummary] = useState<string | null>(null);
  const [screenshot, setScreenshot] = useState<{
    readonly uri: string;
    readonly path: string;
  } | null>(null);
  const [permissionResults, setPermissionResults] = useState<
    readonly OpenBotMacAutomationPermissionResult[]
  >([]);
  const snapshot = AsyncResult.getOrElse(state, () => null);
  const isMac = snapshot?.platform === "darwin";

  const dispatch = async (input: OpenBotComputerUseAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Host Computer Use")), res);
    }
    return res;
  };

  const macAppLabel = (
    app: OpenBotMacAutomationApp | OpenBotMacAutomationPermissionTarget,
  ): string => {
    switch (app) {
      case "calendar":
        return m(msg("Calendar"));
      case "reminders":
        return m(msg("Reminders"));
      case "notes":
        return m(msg("Notes"));
      case "contacts":
        return m(msg("Contacts"));
      case "mail":
        return m(msg("Mail.app"));
      case "messages":
        return m(msg("Messages"));
      case "safari":
        return m(msg("Safari"));
    }
  };

  const permissionStatusLabel = (status: OpenBotMacAutomationPermissionStatus): string => {
    switch (status) {
      case "granted":
        return m(msg("Granted"));
      case "denied":
        return m(msg("Denied"));
      case "failed":
        return m(msg("Unavailable"));
    }
  };

  return (
    <SettingsSection title={m(msg("Host Computer Use"))}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center justify-between">
          <View className="gap-0.5">
            <Text className="text-sm font-medium">{m(msg("Enable Host Computer Use"))}</Text>
            {snapshot ? (
              <Text className="text-xs text-foreground-muted">
                {snapshot.cuaDriverAvailable
                  ? m(msg("CUA Driver: native"))
                  : isMac
                    ? m(msg("CUA Driver: macOS JXA fallback"))
                    : m(msg("CUA Driver: fallback"))}
              </Text>
            ) : null}
          </View>
          <Switch
            value={Boolean(snapshot?.enabled)}
            disabled={!canManage || !snapshot?.supported}
            onValueChange={(enabled) => {
              void dispatch({
                _tag: "setSettings",
                enabled,
                allowScreenCapture: enabled ? snapshot?.allowScreenCapture : false,
                allowInputControl: enabled ? snapshot?.allowInputControl : false,
              });
            }}
          />
        </View>

        {snapshot?.restartRequired || snapshot?.status === "restart-required" ? (
          <View className="gap-1 rounded-lg border border-warning/50 bg-warning/10 p-3">
            <Text className="text-sm font-semibold text-foreground">
              {m(msg("Restart required"))}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {snapshot.statusMessage ??
                m(
                  msg(
                    "Permissions were updated on the host. Restart the T3 Code host app or server for Computer Use changes to take effect.",
                  ),
                )}
            </Text>
          </View>
        ) : null}

        {snapshot?.waylandInputRefused ? (
          <View className="gap-1 rounded-lg border border-warning/50 bg-warning/10 p-3">
            <Text className="text-sm font-semibold text-foreground">
              {m(msg("Wayland input control refused"))}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {snapshot.statusMessage ??
                m(
                  msg(
                    "The Wayland compositor refused synthetic mouse/keyboard input. Switch to an X11 session or enable compositor remote-desktop portal access.",
                  ),
                )}
            </Text>
          </View>
        ) : null}

        {snapshot?.emergencyStopped ? (
          <View className="gap-2 rounded-lg border border-danger/50 bg-danger/10 p-3">
            <Text className="text-sm font-semibold text-danger">
              {m(msg("Emergency Stop active"))}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {m(
                msg(
                  "All input control, screen capture, keep-awake, target lock, and macOS automation commands are blocked until resumed.",
                ),
              )}
            </Text>
            <Button
              size="compact"
              tone="primary"
              disabled={busy || !canManage}
              label={m(msg("Resume"))}
              onPress={() => {
                void dispatch({ _tag: "emergencyStop", stopped: false });
              }}
            />
          </View>
        ) : null}

        {snapshot?.enabled ? (
          <View className="gap-3">
            {!snapshot.emergencyStopped ? (
              <Button
                size="compact"
                tone="danger"
                fullWidth
                disabled={busy || !canManage}
                label={m(msg("Emergency Stop"))}
                onPress={() => {
                  void dispatch({ _tag: "emergencyStop", stopped: true });
                }}
              />
            ) : null}

            <View className="flex-row items-center justify-between">
              <Text className="text-xs">{m(msg("Allow screen capture (screenshots)"))}</Text>
              <Switch
                value={snapshot.allowScreenCapture}
                disabled={!canManage}
                onValueChange={(allowScreenCapture) => {
                  void dispatch({
                    _tag: "setSettings",
                    enabled: true,
                    allowScreenCapture,
                    allowInputControl: snapshot.allowInputControl,
                  });
                }}
              />
            </View>

            {snapshot.allowScreenCapture ? (
              <View className="gap-2">
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy || !canManage || snapshot.emergencyStopped}
                    label={m(msg("Capture test screenshot"))}
                    onPress={() => {
                      void dispatch({ _tag: "captureScreen" }).then((res) => {
                        if (res._tag === "Success" && res.value._tag === "screenshot") {
                          setScreenshot({
                            uri: `data:${res.value.mimeType};base64,${res.value.dataBase64}`,
                            path: res.value.path,
                          });
                        }
                      });
                    }}
                  />
                  {screenshot ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Clear"))}
                      onPress={() => setScreenshot(null)}
                    />
                  ) : null}
                </View>
                {screenshot ? (
                  <View className="gap-1.5 rounded-lg border border-border/60 p-2">
                    <Image
                      source={{ uri: screenshot.uri }}
                      className="h-44 w-full rounded-md bg-subtle"
                      resizeMode="contain"
                    />
                    <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                      {screenshot.path}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            <View className="flex-row items-center justify-between">
              <Text className="text-xs">{m(msg("Allow desktop input control"))}</Text>
              <Switch
                value={snapshot.allowInputControl}
                disabled={!canManage}
                onValueChange={(allowInputControl) => {
                  void dispatch({
                    _tag: "setSettings",
                    enabled: true,
                    allowScreenCapture: snapshot.allowScreenCapture,
                    allowInputControl,
                  });
                }}
              />
            </View>

            <View className="flex-row items-center justify-between gap-3">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-xs font-medium">
                  {m(msg("Use signed-in browser profiles"))}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {m(
                    msg(
                      "Allow Computer Use browser sessions to reuse your existing signed-in browser profiles.",
                    ),
                  )}
                </Text>
              </View>
              <Switch
                value={snapshot.browserProfileAccess}
                disabled={!canManage || busy}
                onValueChange={(enabled) => {
                  void dispatch({ _tag: "setBrowserProfileAccess", enabled });
                }}
              />
            </View>

            <View className="flex-row items-center justify-between">
              <Text className="text-xs">{m(msg("Keep display awake"))}</Text>
              <Switch
                value={snapshot.keepAwake}
                disabled={!canManage || !isMac || snapshot.emergencyStopped}
                onValueChange={(enabled) => {
                  void dispatch({ _tag: "setKeepAwake", enabled });
                }}
              />
            </View>

            <View className="flex-row items-center justify-between">
              <Text className="text-xs text-foreground-muted">
                {`${m(msg("Host idle time"))}: ${formatIdleDuration(snapshot.idleSeconds)}`}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Refresh"))}
                onPress={() => {
                  void dispatch({ _tag: "getIdleTime" });
                }}
              />
            </View>

            <View className="gap-2 border-t border-border/50 pt-2">
              <View className="flex-row items-center justify-between">
                <Text className="text-xs font-medium">
                  {snapshot.targetApp
                    ? `${m(msg("Target Window Lock"))}: ${snapshot.targetApp}`
                    : `${m(msg("Target Window Lock"))}: ${m(msg("Unlocked"))}`}
                </Text>
                {snapshot.targetApp ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    disabled={busy || !canManage}
                    label={m(msg("Unlock"))}
                    onPress={() => {
                      void dispatch({ _tag: "setTargetApp", app: null });
                    }}
                  />
                ) : null}
              </View>
              <Button
                size="compact"
                tone="secondary"
                disabled={busy || !canManage || snapshot.emergencyStopped}
                label={m(msg("List open apps"))}
                onPress={() => {
                  void dispatch({ _tag: "listWindows" }).then((res) => {
                    if (res._tag === "Success" && res.value._tag === "windows") {
                      setApps(res.value.apps);
                    }
                  });
                }}
              />
              {apps.length > 0 ? (
                <View className="flex-row flex-wrap gap-2">
                  {apps.slice(0, 12).map((app) => (
                    <Button
                      key={app}
                      size="compact"
                      tone={snapshot.targetApp === app ? "primary" : "secondary"}
                      disabled={busy || !canManage || snapshot.emergencyStopped}
                      label={app}
                      onPress={() => {
                        void dispatch({ _tag: "setTargetApp", app });
                      }}
                    />
                  ))}
                </View>
              ) : null}
            </View>

            <View className="gap-2 border-t border-border/50 pt-2">
              <Text className="text-xs font-medium">{m(msg("Manual Debug Actions"))}</Text>
              <View className="flex-row gap-2">
                <TextInput
                  className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                  value={debugX}
                  onChangeText={setDebugX}
                  keyboardType="numeric"
                  placeholder={m(msg("X"))}
                />
                <TextInput
                  className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                  value={debugY}
                  onChangeText={setDebugY}
                  keyboardType="numeric"
                  placeholder={m(msg("Y"))}
                />
                <TextInput
                  className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                  value={debugScrollY}
                  onChangeText={setDebugScrollY}
                  keyboardType="numeric"
                  placeholder={m(msg("Scroll ΔY"))}
                />
              </View>
              <View className="flex-row flex-wrap gap-1.5">
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={
                    busy || !canManage || !snapshot.allowInputControl || snapshot.emergencyStopped
                  }
                  label={m(msg("Click"))}
                  onPress={() => {
                    const x = Number(debugX) || 0;
                    const y = Number(debugY) || 0;
                    void dispatch({ _tag: "mouseClick", x, y, button: "left", clicks: 1 });
                  }}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={
                    busy || !canManage || !snapshot.allowInputControl || snapshot.emergencyStopped
                  }
                  label={m(msg("Move"))}
                  onPress={() => {
                    const x = Number(debugX) || 0;
                    const y = Number(debugY) || 0;
                    void dispatch({ _tag: "mouseMove", x, y });
                  }}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={
                    busy || !canManage || !snapshot.allowInputControl || snapshot.emergencyStopped
                  }
                  label={m(msg("Scroll"))}
                  onPress={() => {
                    const x = Number(debugX) || 0;
                    const y = Number(debugY) || 0;
                    const deltaY = Number(debugScrollY) || 0;
                    void dispatch({ _tag: "mouseScroll", x, y, deltaX: 0, deltaY });
                  }}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={busy || !canManage || snapshot.emergencyStopped}
                  label={m(msg("Read UI tree"))}
                  onPress={() => {
                    void dispatch({
                      _tag: "readStructuredTree",
                      ...(snapshot.targetApp ? { app: snapshot.targetApp } : {}),
                      maxElements: 40,
                    }).then((res) => {
                      if (res._tag === "Success" && res.value._tag === "structuredTree") {
                        setTreeSummary(`${res.value.source} · ${res.value.text.slice(0, 120)}`);
                      }
                    });
                  }}
                />
              </View>
              {treeSummary ? (
                <Text className="text-xs text-foreground-muted">{treeSummary}</Text>
              ) : null}
            </View>

            <View className="gap-2 border-t border-border/50 pt-2">
              <Text className="text-xs font-medium">
                {m(msg("macOS Native App Automation Rules"))}
              </Text>
              <Button
                size="compact"
                tone="secondary"
                disabled={busy || !canManage || !isMac || snapshot.emergencyStopped}
                label={m(msg("Request macOS Automation Permissions"))}
                onPress={() => {
                  void dispatch({ _tag: "requestMacAutomationPermissions" }).then((res) => {
                    if (res._tag === "Success" && res.value._tag === "macAutomationPermissions") {
                      setPermissionResults(res.value.results);
                    }
                  });
                }}
              />
              {permissionResults.length > 0 ? (
                <View className="gap-1 rounded-md border border-border/50 p-2">
                  <Text className="text-xs font-medium text-foreground-muted">
                    {m(msg("macOS TCC Status"))}
                  </Text>
                  {permissionResults.map((entry) => (
                    <Text key={entry.target} className="text-xs text-foreground-muted">
                      {`${macAppLabel(entry.target)}: ${permissionStatusLabel(entry.status)}`}
                    </Text>
                  ))}
                </View>
              ) : null}
              {snapshot.macAutomationRules.map((rule) => (
                <View key={rule.app} className="flex-row items-center justify-between">
                  <View className="gap-0.5">
                    <Text className="text-xs font-medium">{macAppLabel(rule.app)}</Text>
                    <Text className="text-xs text-foreground-muted">
                      {rule.allowed ? m(msg("Allowed")) : m(msg("Denied"))}
                    </Text>
                  </View>
                  <Switch
                    value={rule.allowed}
                    disabled={!canManage}
                    onValueChange={(allowed) => {
                      void dispatch({
                        _tag: "setMacAutomationRule",
                        app: rule.app,
                        allowed,
                      });
                    }}
                  />
                </View>
              ))}
            </View>
          </View>
        ) : (
          <Text className="text-xs text-foreground-muted">
            {m(
              msg(
                "Allow bots to inspect host windows, capture screenshots, or automate desktop apps.",
              ),
            )}
          </Text>
        )}
      </View>
    </SettingsSection>
  );
}
