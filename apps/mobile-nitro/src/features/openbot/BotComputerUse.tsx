import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotComputerUseAction,
  OpenBotMacAutomationApp,
  OpenBotMacAutomationPermissionResult,
  OpenBotMacAutomationPermissionStatus,
  OpenBotMacAutomationPermissionTarget,
} from "@t3tools/contracts/openbotComputerUse";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Image, Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
  const state = useAtomValue(serverEnvironment.openbotComputerUse({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotComputerUseAction.permissionAtom(environmentId),
  );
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
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotComputerUseAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Host Computer Use")), res, m);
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

  const permissionStatusColor = (status: OpenBotMacAutomationPermissionStatus): string => {
    switch (status) {
      case "granted":
        return theme.done;
      case "denied":
        return theme.danger;
      case "failed":
        return theme.secondary;
    }
  };

  return (
    <GroupedSection title={m(msg("Host Computer Use"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <View
          layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <View layout={{ gap: 2 }}>
            <Text color={theme.foreground} fontSize={13}>
              {m(msg("Enable Host Computer Use"))}
            </Text>
            {snapshot ? (
              <Text
                color={snapshot.cuaDriverAvailable ? theme.done : theme.secondary}
                fontSize={12}
              >
                {snapshot.cuaDriverAvailable
                  ? m(msg("CUA Driver: native"))
                  : isMac
                    ? m(msg("CUA Driver: macOS JXA fallback"))
                    : m(msg("CUA Driver: fallback"))}
              </Text>
            ) : null}
          </View>
          <Button
            compact
            tone={snapshot?.enabled ? "primary" : "secondary"}
            label={snapshot?.enabled ? m(msg("On")) : m(msg("Off"))}
            disabled={busy || !canManage || !snapshot?.supported}
            onPress={() => {
              const enabled = !snapshot?.enabled;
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
          <View
            layout={{ gap: 4, padding: 12, borderWidth: 1 }}
            style={{ background: theme.subtle, borderColor: theme.border, cornerRadius: 12 }}
          >
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Restart required"))}
            </Text>
            <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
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
          <View
            layout={{ gap: 4, padding: 12, borderWidth: 1 }}
            style={{ background: theme.subtle, borderColor: theme.border, cornerRadius: 12 }}
          >
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Wayland input control refused"))}
            </Text>
            <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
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
          <View
            layout={{ gap: 8, padding: 12 }}
            style={{ background: theme.dangerBackground, cornerRadius: 12 }}
          >
            <Text color={theme.danger} fontSize={13} fontWeight="semibold">
              {m(msg("Emergency Stop active"))}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {m(
                msg(
                  "All input control, screen capture, keep-awake, target lock, and macOS automation commands are blocked until resumed.",
                ),
              )}
            </Text>
            <Button
              compact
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
          <View layout={{ gap: 10 }}>
            {!snapshot.emergencyStopped ? (
              <Button
                compact
                fullWidth
                tone="danger"
                disabled={busy || !canManage}
                label={m(msg("Emergency Stop"))}
                onPress={() => {
                  void dispatch({ _tag: "emergencyStop", stopped: true });
                }}
              />
            ) : null}

            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Allow screen capture (screenshots)"))}
              </Text>
              <Button
                compact
                tone={snapshot.allowScreenCapture ? "primary" : "secondary"}
                label={snapshot.allowScreenCapture ? m(msg("On")) : m(msg("Off"))}
                disabled={busy || !canManage}
                onPress={() => {
                  void dispatch({
                    _tag: "setSettings",
                    enabled: true,
                    allowScreenCapture: !snapshot.allowScreenCapture,
                    allowInputControl: snapshot.allowInputControl,
                  });
                }}
              />
            </View>

            {snapshot.allowScreenCapture ? (
              <View layout={{ gap: 8 }}>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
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
                      compact
                      tone="secondary"
                      label={m(msg("Clear"))}
                      onPress={() => setScreenshot(null)}
                    />
                  ) : null}
                </View>
                {screenshot ? (
                  <View
                    layout={{ gap: 6, padding: 8 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Image
                      image={imageLoaderFor(screenshot.uri)}
                      resizeMode="contain"
                      layout={{ width: "100%", height: 180 }}
                      style={{ cornerRadius: 8 }}
                    />
                    <Text color={theme.secondary} fontSize={11} numberOfLines={1}>
                      {screenshot.path}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Allow desktop input control"))}
              </Text>
              <Button
                compact
                tone={snapshot.allowInputControl ? "primary" : "secondary"}
                label={snapshot.allowInputControl ? m(msg("On")) : m(msg("Off"))}
                disabled={busy || !canManage}
                onPress={() => {
                  void dispatch({
                    _tag: "setSettings",
                    enabled: true,
                    allowScreenCapture: snapshot.allowScreenCapture,
                    allowInputControl: !snapshot.allowInputControl,
                  });
                }}
              />
            </View>

            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Use signed-in browser profiles"))}
                </Text>
                <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
                  {m(
                    msg(
                      "Allow Computer Use browser sessions to reuse your existing signed-in browser profiles.",
                    ),
                  )}
                </Text>
              </View>
              <Button
                compact
                tone={snapshot.browserProfileAccess ? "primary" : "secondary"}
                label={snapshot.browserProfileAccess ? m(msg("On")) : m(msg("Off"))}
                disabled={busy || !canManage}
                onPress={() => {
                  void dispatch({
                    _tag: "setBrowserProfileAccess",
                    enabled: !snapshot.browserProfileAccess,
                  });
                }}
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
                {m(msg("Keep display awake"))}
              </Text>
              <Button
                compact
                tone={snapshot.keepAwake ? "primary" : "secondary"}
                label={snapshot.keepAwake ? m(msg("On")) : m(msg("Off"))}
                disabled={busy || !canManage || !isMac || snapshot.emergencyStopped}
                onPress={() => {
                  void dispatch({ _tag: "setKeepAwake", enabled: !snapshot.keepAwake });
                }}
              />
            </View>

            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.secondary} fontSize={12}>
                {`${m(msg("Host idle time"))}: ${formatIdleDuration(snapshot.idleSeconds)}`}
              </Text>
              <Button
                compact
                tone="secondary"
                disabled={busy || !canManage}
                label={m(msg("Refresh"))}
                onPress={() => {
                  void dispatch({ _tag: "getIdleTime" });
                }}
              />
            </View>

            <View layout={{ gap: 8 }}>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {snapshot.targetApp
                    ? `${m(msg("Target Window Lock"))}: ${snapshot.targetApp}`
                    : `${m(msg("Target Window Lock"))}: ${m(msg("Unlocked"))}`}
                </Text>
                {snapshot.targetApp ? (
                  <Button
                    compact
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
                compact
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
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {apps.slice(0, 12).map((app) => (
                    <Button
                      key={app}
                      compact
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

            <View layout={{ gap: 8 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {m(msg("Manual Debug Actions"))}
              </Text>
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <TextInput
                  defaultValue={debugX}
                  placeholder={m(msg("X"))}
                  onTextChanged={(event) => setDebugX(event.text)}
                  layout={{ flex: 1, minHeight: 34 }}
                />
                <TextInput
                  defaultValue={debugY}
                  placeholder={m(msg("Y"))}
                  onTextChanged={(event) => setDebugY(event.text)}
                  layout={{ flex: 1, minHeight: 34 }}
                />
                <TextInput
                  defaultValue={debugScrollY}
                  placeholder={m(msg("Scroll ΔY"))}
                  onTextChanged={(event) => setDebugScrollY(event.text)}
                  layout={{ flex: 1, minHeight: 34 }}
                />
              </View>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Button
                  compact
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
                  compact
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
                  compact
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
                  compact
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
                <Text color={theme.secondary} fontSize={12}>
                  {treeSummary}
                </Text>
              ) : null}
            </View>

            <View layout={{ gap: 8 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {m(msg("macOS Native App Automation Rules"))}
              </Text>
              <Button
                compact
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
                <View layout={{ gap: 4 }}>
                  <Text color={theme.secondary} fontSize={12}>
                    {m(msg("macOS TCC Status"))}
                  </Text>
                  {permissionResults.map((entry) => (
                    <Text
                      key={entry.target}
                      color={permissionStatusColor(entry.status)}
                      fontSize={12}
                    >
                      {`${macAppLabel(entry.target)}: ${permissionStatusLabel(entry.status)}`}
                    </Text>
                  ))}
                </View>
              ) : null}
              {snapshot.macAutomationRules.map((rule) => (
                <View
                  key={rule.app}
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <View layout={{ gap: 2 }}>
                    <Text color={theme.foreground} fontSize={13}>
                      {macAppLabel(rule.app)}
                    </Text>
                    <Text color={theme.secondary} fontSize={12}>
                      {rule.allowed ? m(msg("Allowed")) : m(msg("Denied"))}
                    </Text>
                  </View>
                  <Button
                    compact
                    tone={rule.allowed ? "primary" : "secondary"}
                    label={rule.allowed ? m(msg("Allowed")) : m(msg("Denied"))}
                    disabled={busy || !canManage}
                    onPress={() => {
                      void dispatch({
                        _tag: "setMacAutomationRule",
                        app: rule.app,
                        allowed: !rule.allowed,
                      });
                    }}
                  />
                </View>
              ))}
            </View>
          </View>
        ) : (
          <Text color={theme.secondary} fontSize={12}>
            {m(
              msg(
                "Allow bots to inspect host windows, capture screenshots, or automate desktop apps.",
              ),
            )}
          </Text>
        )}
      </View>
    </GroupedSection>
  );
}
