import { useAtomValue } from "@effect/atom-react";
import {
  COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION,
  type EnvironmentId,
  type OpenBotMacAutomationApp,
  type OpenBotMacAutomationPermissionResult,
  type OpenBotMacAutomationPermissionStatus,
  type OpenBotMacAutomationPermissionTarget,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CameraIcon,
  ClockIcon,
  CpuIcon,
  LockIcon,
  LockOpenIcon,
  MonitorIcon,
  OctagonAlertIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SunIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const UNLOCKED_TARGET = "__unlocked__";

function formatIdleDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function BotComputerUsePanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const stateResult = useAtomValue(
    serverEnvironment.openbotComputerUse({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotComputerUseAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotComputerUseAction);
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState<readonly string[]>([]);
  const [frontmost, setFrontmost] = useState<string | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [permissionResults, setPermissionResults] = useState<
    readonly OpenBotMacAutomationPermissionResult[]
  >([]);

  const snapshot = AsyncResult.getOrElse(stateResult, () => null);
  const overlayActive = Boolean(snapshot?.enabled && !snapshot.emergencyStopped);
  const overlayTargetApp = snapshot?.targetApp ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize native Electron highlight overlay and tray menu with Computer Use active state.
  useEffect(() => {
    const botPanels = window.desktopBridge?.botPanels;
    if (!botPanels || !snapshot) return;
    void botPanels.command({
      type: "computerUseOverlay",
      active: overlayActive,
      targetApp: overlayTargetApp,
    });
  }, [overlayActive, overlayTargetApp, snapshot]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to Electron system tray Emergency Stop menu action.
  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (!onMenuAction) return;
    return onMenuAction((menuAction) => {
      if (menuAction !== COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION) return;
      void runAction({
        environmentId,
        input: { _tag: "emergencyStop", stopped: true },
      });
    });
  }, [environmentId, runAction]);

  const macAppLabel = (
    app: OpenBotMacAutomationApp | OpenBotMacAutomationPermissionTarget,
  ): string => {
    switch (app) {
      case "calendar":
        return gt`Calendar`;
      case "reminders":
        return gt`Reminders`;
      case "notes":
        return gt`Notes`;
      case "contacts":
        return gt`Contacts`;
      case "mail":
        return gt`Mail.app`;
      case "messages":
        return gt`Messages`;
      case "safari":
        return gt`Safari`;
    }
  };

  const permissionStatusBadgeVariant = (
    status: OpenBotMacAutomationPermissionStatus,
  ): "success" | "destructive" | "outline" => {
    switch (status) {
      case "granted":
        return "success";
      case "denied":
        return "destructive";
      case "failed":
        return "outline";
    }
  };

  const permissionStatusLabel = (status: OpenBotMacAutomationPermissionStatus) => {
    switch (status) {
      case "granted":
        return <T>Granted</T>;
      case "denied":
        return <T>Denied</T>;
      case "failed":
        return <T>Unavailable</T>;
    }
  };

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <p className="text-sm text-destructive">
        {formatEnvironmentQueryError(stateResult.cause, m) ??
          gt`Could not load Computer Use status.`}
      </p>
    );
  }

  if (!snapshot) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading Computer Use status…</T>
      </p>
    );
  }

  const isMac = snapshot.platform === "darwin";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MonitorIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Enable Host Computer Use</T>
          </span>
          <Badge variant={snapshot.enabled ? "secondary" : "outline"}>
            {snapshot.platform === "darwin"
              ? "macOS"
              : snapshot.platform === "win32"
                ? "Windows"
                : snapshot.platform === "linux"
                  ? "Linux"
                  : snapshot.platform}
          </Badge>
          <Badge
            variant={snapshot.cuaDriverAvailable ? "success" : "outline"}
            title={snapshot.cuaDriverPath ?? undefined}
          >
            <CpuIcon className="size-3" />
            {snapshot.cuaDriverAvailable ? (
              <T>Native desktop driver</T>
            ) : isMac ? (
              <T>macOS system script driver (JXA)</T>
            ) : (
              <T>Basic fallback driver</T>
            )}
          </Badge>
          {snapshot.emergencyStopped ? (
            <Badge variant="destructive">
              <T>Emergency Stopped</T>
            </Badge>
          ) : null}
        </div>
        <Switch
          checked={snapshot.enabled}
          disabled={!canManage || !snapshot.supported}
          onCheckedChange={(enabled) => {
            void runAction({
              environmentId,
              input: {
                _tag: "setSettings",
                enabled,
                allowScreenCapture: enabled ? snapshot.allowScreenCapture : false,
                allowInputControl: enabled ? snapshot.allowInputControl : false,
              },
            });
          }}
        />
      </div>

      {snapshot.emergencyStopped ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/8 p-3">
          <div className="flex items-start gap-2 text-xs text-destructive-foreground">
            <OctagonAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div className="space-y-0.5">
              <p className="font-medium text-foreground">
                <T>Emergency Stop active</T>
              </p>
              <p className="text-muted-foreground">
                <T>
                  All input control, screen capture, keep-awake, target lock, and macOS automation
                  commands are blocked until resumed.
                </T>
              </p>
            </div>
          </div>
          <Button
            size="xs"
            variant="default"
            disabled={busy || !canManage}
            onClick={async () => {
              setBusy(true);
              const res = await runAction({
                environmentId,
                input: { _tag: "emergencyStop", stopped: false },
              });
              setBusy(false);
              if (res._tag === "Success") {
                toastManager.add({ type: "success", title: gt`Computer Use resumed` });
              }
            }}
          >
            <PlayIcon className="size-3.5" />
            <T>Resume</T>
          </Button>
        </div>
      ) : null}

      {snapshot.enabled ? (
        <div className="space-y-3 rounded-lg border border-border p-3">
          {!snapshot.emergencyStopped ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
              <span className="text-xs text-muted-foreground">
                <T>Immediately halt all host control, keep-awake, and window locks.</T>
              </span>
              <Button
                size="xs"
                variant="destructive"
                disabled={busy || !canManage}
                onClick={async () => {
                  setBusy(true);
                  const res = await runAction({
                    environmentId,
                    input: { _tag: "emergencyStop", stopped: true },
                  });
                  setBusy(false);
                  if (res._tag === "Success") {
                    toastManager.add({ type: "info", title: gt`Emergency Stop activated` });
                  }
                }}
              >
                <OctagonAlertIcon className="size-3.5" />
                <T>Emergency Stop</T>
              </Button>
            </div>
          ) : null}

          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span>
                <T>Allow screen capture (screenshots)</T>
              </span>
              <Switch
                checked={snapshot.allowScreenCapture}
                disabled={!canManage}
                onCheckedChange={(allowScreenCapture) => {
                  void runAction({
                    environmentId,
                    input: {
                      _tag: "setSettings",
                      enabled: true,
                      allowScreenCapture,
                      allowInputControl: snapshot.allowInputControl,
                    },
                  });
                }}
              />
            </div>

            <div className="flex items-center justify-between text-xs">
              <span>
                <T>Allow desktop input control (mouse, keyboard, app focus)</T>
              </span>
              <Switch
                checked={snapshot.allowInputControl}
                disabled={!canManage}
                onCheckedChange={(allowInputControl) => {
                  void runAction({
                    environmentId,
                    input: {
                      _tag: "setSettings",
                      enabled: true,
                      allowScreenCapture: snapshot.allowScreenCapture,
                      allowInputControl,
                    },
                  });
                }}
              />
            </div>

            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1.5">
                <SunIcon className="size-3.5 text-muted-foreground" />
                <span>
                  <T>Keep display awake</T>
                </span>
                {snapshot.keepAwake ? (
                  <Badge variant="success">
                    <T>Active</T>
                  </Badge>
                ) : null}
              </div>
              <Switch
                checked={snapshot.keepAwake}
                disabled={!canManage || !isMac || snapshot.emergencyStopped}
                onCheckedChange={(enabled) => {
                  void runAction({
                    environmentId,
                    input: { _tag: "setKeepAwake", enabled },
                  });
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <ClockIcon className="size-3.5 text-muted-foreground" />
                <span>
                  <T>Host idle time</T>
                </span>
                <Badge variant="outline">
                  <Var>{formatIdleDuration(snapshot.idleSeconds)}</Var>
                </Badge>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !canManage}
                onClick={async () => {
                  setBusy(true);
                  await runAction({ environmentId, input: { _tag: "getIdleTime" } });
                  setBusy(false);
                }}
              >
                <RefreshCwIcon className="size-3" />
                <T>Refresh</T>
              </Button>
            </div>
          </div>

          <div className="space-y-2 border-t border-border pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                {snapshot.targetApp ? (
                  <LockIcon className="size-3.5 text-muted-foreground" />
                ) : (
                  <LockOpenIcon className="size-3.5 text-muted-foreground" />
                )}
                <span>
                  <T>Target Window Lock</T>
                </span>
                <Badge variant={snapshot.targetApp ? "info" : "outline"}>
                  {snapshot.targetApp ? <Var>{snapshot.targetApp}</Var> : <T>Unlocked</T>}
                </Badge>
              </div>
              {snapshot.targetApp ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy || !canManage}
                  onClick={() => {
                    void runAction({
                      environmentId,
                      input: { _tag: "setTargetApp", app: null },
                    });
                  }}
                >
                  <LockOpenIcon className="size-3" />
                  <T>Unlock</T>
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-44 flex-1">
                <Select
                  value={snapshot.targetApp ?? UNLOCKED_TARGET}
                  disabled={busy || !canManage || snapshot.emergencyStopped}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    void runAction({
                      environmentId,
                      input: {
                        _tag: "setTargetApp",
                        app: value === UNLOCKED_TARGET ? null : value,
                      },
                    });
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Target application lock`}>
                    <SelectValue>
                      {(value: string) =>
                        value === UNLOCKED_TARGET ? gt`No target window locked` : value
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={UNLOCKED_TARGET}>
                      <T>No target window locked</T>
                    </SelectItem>
                    {snapshot.targetApp && !apps.includes(snapshot.targetApp) ? (
                      <SelectItem value={snapshot.targetApp}>{snapshot.targetApp}</SelectItem>
                    ) : null}
                    {apps.map((app) => (
                      <SelectItem key={app} value={app}>
                        {app}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !canManage || snapshot.emergencyStopped}
                onClick={async () => {
                  setBusy(true);
                  const res = await runAction({ environmentId, input: { _tag: "listWindows" } });
                  setBusy(false);
                  if (res._tag === "Success" && res.value._tag === "windows") {
                    setApps(res.value.apps);
                    setFrontmost(res.value.frontmost);
                  }
                }}
              >
                <T>List open apps</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  busy || !canManage || !snapshot.allowScreenCapture || snapshot.emergencyStopped
                }
                onClick={async () => {
                  setBusy(true);
                  const res = await runAction({ environmentId, input: { _tag: "captureScreen" } });
                  setBusy(false);
                  if (res._tag === "Success" && res.value._tag === "screenshot") {
                    setPreviewSrc(`data:${res.value.mimeType};base64,${res.value.dataBase64}`);
                    toastManager.add({ type: "success", title: gt`Screen captured` });
                  }
                }}
              >
                <CameraIcon className="size-3.5" />
                <T>Test screenshot</T>
              </Button>
            </div>

            {apps.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {frontmost ? `${frontmost} · ` : ""}
                {apps.join(", ")}
              </p>
            ) : null}
            {previewSrc ? (
              <img
                src={previewSrc}
                alt={gt`Host screen capture`}
                className="max-h-48 rounded border border-border object-contain"
              />
            ) : null}
          </div>

          <div className="space-y-2 border-t border-border pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium">
                  <T>macOS Native App Automation Rules</T>
                </span>
                {!isMac ? (
                  <Badge variant="outline">
                    <T>macOS only</T>
                  </Badge>
                ) : null}
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={busy || !canManage || !isMac || snapshot.emergencyStopped}
                onClick={async () => {
                  setBusy(true);
                  const res = await runAction({
                    environmentId,
                    input: { _tag: "requestMacAutomationPermissions" },
                  });
                  setBusy(false);
                  if (res._tag === "Success" && res.value._tag === "macAutomationPermissions") {
                    setPermissionResults(res.value.results);
                    const grantedCount = res.value.results.filter(
                      (entry) => entry.status === "granted",
                    ).length;
                    toastManager.add({
                      type: "info",
                      title: gt`macOS Automation checked (${grantedCount}/${res.value.results.length} granted)`,
                    });
                  }
                }}
              >
                <ShieldCheckIcon className="size-3.5" />
                <T>Request macOS Automation Permissions</T>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                All native macOS apps are denied by default. Allow individual apps to let bots list,
                search, or create items.
              </T>
            </p>
            {permissionResults.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 p-2 text-xs">
                <span className="font-medium text-muted-foreground">
                  <T>macOS TCC Status:</T>
                </span>
                {permissionResults.map((entry) => (
                  <Badge key={entry.target} variant={permissionStatusBadgeVariant(entry.status)}>
                    <Var>{macAppLabel(entry.target)}</Var>: {permissionStatusLabel(entry.status)}
                  </Badge>
                ))}
              </div>
            ) : null}
            <div className="space-y-1.5">
              {snapshot.macAutomationRules.map((rule) => (
                <div
                  key={rule.app}
                  className="flex items-center justify-between rounded-md border border-border/60 px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{macAppLabel(rule.app)}</span>
                    <Badge variant={rule.allowed ? "success" : "outline"}>
                      {rule.allowed ? <T>Allowed</T> : <T>Denied</T>}
                    </Badge>
                  </div>
                  <Switch
                    checked={rule.allowed}
                    disabled={!canManage}
                    onCheckedChange={(allowed) => {
                      void runAction({
                        environmentId,
                        input: { _tag: "setMacAutomationRule", app: rule.app, allowed },
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>
            Off by default. Turn on only when you want bots to inspect host windows, capture
            screenshots, or automate macOS desktop applications.
          </T>
        </p>
      )}
    </div>
  );
}
