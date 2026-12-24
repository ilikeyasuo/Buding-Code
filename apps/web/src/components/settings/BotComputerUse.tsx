import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotMacAutomationApp,
  OpenBotMacAutomationPermissionResult,
  OpenBotMacAutomationPermissionStatus,
  OpenBotMacAutomationPermissionTarget,
} from "@t3tools/contracts/openbotComputerUse";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CameraIcon,
  CircleCheckIcon,
  ClockIcon,
  CpuIcon,
  GlobeIcon,
  LockIcon,
  LockOpenIcon,
  MonitorIcon,
  OctagonAlertIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SunIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { MacAccessibilityIcon, MacScreenRecordingIcon } from "../Icons";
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

type MacSystemPermissionKind = "screen-recording" | "accessibility";

interface MacSystemPermissionState {
  readonly screenRecording: boolean;
  readonly accessibility: boolean;
}

interface DesktopBridgeWithRelaunch {
  readonly relaunch?: () => Promise<void>;
}

function MacSystemPermissionsSection() {
  const gt = useGT();
  const bridge = window.desktopBridge;
  const canQueryDesktopMac = bridge?.getClientPlatform() === "darwin";

  const [permissions, setPermissions] = useState<MacSystemPermissionState | null>(null);
  const [checking, setChecking] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [openingKind, setOpeningKind] = useState<MacSystemPermissionKind | null>(null);
  const [attempted, setAttempted] = useState<ReadonlySet<MacSystemPermissionKind>>(() => new Set());
  const [checkError, setCheckError] = useState<string | null>(null);

  const needsRestart =
    canQueryDesktopMac &&
    attempted.has("screen-recording") &&
    permissions !== null &&
    !permissions.screenRecording;

  const handleRestartToEnable = async () => {
    if (!canQueryDesktopMac || !bridge || restarting) return;
    const relaunch =
      (bridge as DesktopBridgeWithRelaunch).relaunch ?? readOpenBotDesktopBridge()?.relaunch;
    if (relaunch) {
      setRestarting(true);
      const outcome = await settlePromise(() => relaunch());
      setRestarting(false);
      if (outcome._tag === "Success") return;
    }
    toastManager.add({
      type: "info",
      title: gt`Quit and reopen the app to apply Screen Recording permission`,
    });
  };

  const refreshPermissions = async () => {
    if (!canQueryDesktopMac || !bridge) return;
    setChecking(true);
    setCheckError(null);
    const result = await settlePromise(() => bridge.getSnapShotState());
    setChecking(false);
    if (result._tag === "Success") {
      setPermissions(result.value.macPermissions ?? null);
    } else {
      setCheckError(gt`Could not check macOS system permissions.`);
    }
  };

  const refreshPermissionsOnMountOrFocus = useEffectEvent(() => {
    if (!canQueryDesktopMac || !bridge) return;
    void settlePromise(() => bridge.getSnapShotState()).then((result) => {
      if (result._tag === "Success") {
        setCheckError(null);
        setPermissions(result.value.macPermissions ?? null);
      } else {
        setCheckError(gt`Could not check macOS system permissions.`);
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll macOS Screen Recording and Accessibility TCC status on mount and when returning from System Settings.
  useEffect(() => {
    if (!canQueryDesktopMac) return;
    refreshPermissionsOnMountOrFocus();
    const handleFocus = () => {
      refreshPermissionsOnMountOrFocus();
    };
    window.addEventListener("focus", handleFocus);
    return () => {
      window.removeEventListener("focus", handleFocus);
    };
  }, [canQueryDesktopMac]);

  const openPermissionPane = async (kind: MacSystemPermissionKind) => {
    if (!canQueryDesktopMac || !bridge || openingKind !== null) return;
    setAttempted((prev) => {
      const next = new Set(prev);
      next.add(kind);
      return next;
    });
    setOpeningKind(kind);
    setCheckError(null);
    const action = kind === "screen-recording" ? "allow-screen-recording" : "allow-accessibility";
    const result = await settlePromise(() => bridge.setupSnapShot(action));
    void readOpenBotDesktopBridge()
      ?.computerUsePermissionHelp?.show(kind)
      .catch(() => undefined);
    setOpeningKind(null);
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: gt`Could not open macOS System Settings`,
        description:
          kind === "screen-recording"
            ? gt`Open System Settings → Privacy & Security → Screen Recording manually.`
            : gt`Open System Settings → Privacy & Security → Accessibility manually.`,
      });
    }
    await refreshPermissions();
  };

  const rows: ReadonlyArray<{
    readonly kind: MacSystemPermissionKind;
    readonly title: string;
    readonly description: string;
    readonly stillMissingHint: string;
    readonly granted: boolean | null;
  }> = [
    {
      kind: "screen-recording",
      title: gt`Screen Recording`,
      description: gt`Required so bots can capture screenshots and inspect open macOS windows.`,
      stillMissingHint: gt`Still missing. Toggle this app on in System Settings → Privacy & Security → Screen Recording, then restart the app if macOS prompts you.`,
      granted: permissions ? permissions.screenRecording : null,
    },
    {
      kind: "accessibility",
      title: gt`Accessibility`,
      description: gt`Required so bots can control the mouse, keyboard, and read UI trees.`,
      stillMissingHint: gt`Still missing. Toggle this app on in System Settings → Privacy & Security → Accessibility.`,
      granted: permissions ? permissions.accessibility : null,
    },
  ];

  return (
    <div className="space-y-2.5 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
          <span className="text-xs font-medium">
            <T>macOS System Permissions</T>
          </span>
          {permissions && permissions.screenRecording && permissions.accessibility ? (
            <Badge variant="success">
              <CircleCheckIcon className="size-3" />
              <T>Ready</T>
            </Badge>
          ) : null}
        </div>
        {canQueryDesktopMac ? (
          <Button
            size="xs"
            variant="outline"
            disabled={checking || openingKind !== null}
            onClick={() => void refreshPermissions()}
          >
            <RefreshCwIcon className="size-3" />
            <T>Check again</T>
          </Button>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        {canQueryDesktopMac ? (
          <T>
            macOS requires Screen Recording and Accessibility permissions for Computer Use. Status
            updates automatically when you return from System Settings.
          </T>
        ) : (
          <T>
            On the macOS host, open System Settings → Privacy & Security and enable Screen Recording
            and Accessibility for the host app (or manage them directly in the macOS desktop app).
          </T>
        )}
      </p>

      {checkError ? (
        <p role="alert" className="text-xs text-destructive">
          {checkError}
        </p>
      ) : null}

      {needsRestart ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <div className="space-y-0.5">
              <p className="font-medium text-foreground">
                <T>Restart required</T>
              </p>
              <p className="text-muted-foreground">
                <T>
                  macOS applies Screen Recording access after the app restarts. Restart now to
                  enable Computer Use screenshots.
                </T>
              </p>
            </div>
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={restarting}
            onClick={() => void handleRestartToEnable()}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Restart to enable</T>
          </Button>
        </div>
      ) : null}

      <div className="space-y-1.5">
        {rows.map((row) => (
          <div
            key={row.kind}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-2 text-xs"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              {row.kind === "screen-recording" ? (
                <MacScreenRecordingIcon className="mt-0.5 size-6 shrink-0" />
              ) : (
                <MacAccessibilityIcon className="mt-0.5 size-6 shrink-0" />
              )}
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-foreground">{row.title}</span>
                  {row.granted === true ? (
                    <Badge size="sm" variant="success">
                      <T>Granted</T>
                    </Badge>
                  ) : row.granted === false ? (
                    <Badge size="sm" variant="outline">
                      <T>Not granted</T>
                    </Badge>
                  ) : canQueryDesktopMac && checking ? (
                    <Badge size="sm" variant="outline">
                      <T>Checking…</T>
                    </Badge>
                  ) : (
                    <Badge size="sm" variant="outline">
                      <T>Required on host</T>
                    </Badge>
                  )}
                </div>
                <p className="text-muted-foreground">{row.description}</p>
                {row.granted === false && attempted.has(row.kind) ? (
                  <p className="text-warning-foreground">{row.stillMissingHint}</p>
                ) : null}
              </div>
            </div>
            {canQueryDesktopMac ? (
              <Button
                size="xs"
                variant="outline"
                disabled={openingKind !== null}
                onClick={() => void openPermissionPane(row.kind)}
              >
                {row.granted ? <T>Manage</T> : <T>Open System Settings</T>}
              </Button>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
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

            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="flex min-w-0 items-start gap-1.5">
                <GlobeIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="space-y-0.5">
                  <div className="font-medium text-foreground">
                    <T>Use signed-in browser profiles</T>
                  </div>
                  <p className="text-muted-foreground">
                    <T>
                      Allow Computer Use browser sessions to reuse your existing signed-in browser
                      profiles.
                    </T>
                  </p>
                </div>
              </div>
              <Switch
                checked={snapshot.browserProfileAccess}
                disabled={!canManage || busy}
                aria-label={gt`Use signed-in browser profiles`}
                onCheckedChange={async (enabled) => {
                  setBusy(true);
                  const res = await runAction({
                    environmentId,
                    input: { _tag: "setBrowserProfileAccess", enabled },
                  });
                  setBusy(false);
                  if (res._tag !== "Success") {
                    toastManager.add({
                      type: "error",
                      title: gt`Could not update browser profile access`,
                    });
                  }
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

      {isMac ? <MacSystemPermissionsSection /> : null}
    </div>
  );
}
