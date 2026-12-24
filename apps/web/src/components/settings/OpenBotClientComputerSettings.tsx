import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotClientComputerAccess,
  OpenBotClientComputerDevice,
  OpenBotClientComputerDeviceStatus,
  OpenBotClientComputerPlatform,
  OpenBotClientComputerSession,
} from "@t3tools/contracts/openbotClientComputer";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  HistoryIcon,
  LaptopIcon,
  MonitorIcon,
  Share2Icon,
  SquareIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";
import { useState } from "react";

import { useOpenBotEnvironments } from "../../state/botProjects";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearClientComputerHistory,
  detectClientPlatform,
  setClientComputerSettings,
  useClientComputerRuntime,
  useClientComputerSettings,
  type ClientComputerCommandOutcome,
  type ClientComputerConnectionStatus,
} from "../desktop/bots/clientComputerStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsSection } from "./settingsLayout";

const AUTO_TARGET_ENV = "__auto__";
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("client-computer-settings-false"));

function platformLabel(platform: OpenBotClientComputerPlatform): string {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
  }
}

function accessModeLabel(
  access: OpenBotClientComputerAccess,
  gt: ReturnType<typeof useGT>,
): string {
  switch (access) {
    case "ask":
      return gt`Ask every time`;
    case "full":
      return gt`Full access`;
  }
}

function deviceStatusVariant(status: OpenBotClientComputerDeviceStatus): "success" | "warning" {
  switch (status) {
    case "connected":
      return "success";
    case "reconnecting":
      return "warning";
  }
}

function connectionStatusVariant(
  status: ClientComputerConnectionStatus,
): "outline" | "warning" | "success" | "error" {
  switch (status) {
    case "idle":
      return "outline";
    case "connecting":
      return "warning";
    case "connected":
      return "success";
    case "error":
      return "error";
  }
}

function connectionStatusDotClass(status: ClientComputerConnectionStatus): string {
  switch (status) {
    case "idle":
      return "bg-muted-foreground/45";
    case "connecting":
      return "bg-amber-500";
    case "connected":
      return "bg-emerald-500";
    case "error":
      return "bg-destructive";
  }
}

function commandOutcomeVariant(
  outcome: ClientComputerCommandOutcome,
): "success" | "warning" | "error" {
  switch (outcome) {
    case "allowed":
      return "success";
    case "denied":
      return "warning";
    case "error":
      return "error";
  }
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function ShareThisComputerCard({
  currentEnvironmentId,
}: {
  readonly currentEnvironmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useClientComputerSettings();
  const runtime = useClientComputerRuntime();
  const openBotEnvironments = useOpenBotEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [draftName, setDraftName] = useState<string | null>(null);
  const hasDesktopClientComputer =
    typeof window !== "undefined" && Boolean(window.desktopBridge?.clientComputer);

  const localPlatform = detectClientPlatform();
  const primaryEnv =
    (primaryEnvironmentId !== null
      ? openBotEnvironments.find((env) => env.environmentId === primaryEnvironmentId)
      : null) ??
    openBotEnvironments[0] ??
    null;

  const selectedTargetEnv =
    (settings.targetEnvironmentId !== null
      ? openBotEnvironments.find((env) => env.environmentId === settings.targetEnvironmentId)
      : null) ??
    primaryEnv ??
    openBotEnvironments.find((env) => env.environmentId === currentEnvironmentId) ??
    null;

  const targetEnvId = selectedTargetEnv?.environmentId ?? null;
  const canShareOnTarget = useAtomValue(
    targetEnvId
      ? serverEnvironment.openbotClientComputerAction.permissionAtom(targetEnvId)
      : FALSE_ATOM,
  );

  const targetSelectValue =
    settings.targetEnvironmentId !== null &&
    openBotEnvironments.some((env) => env.environmentId === settings.targetEnvironmentId)
      ? settings.targetEnvironmentId
      : AUTO_TARGET_ENV;

  const displayedName = draftName ?? settings.deviceName;

  const commitDeviceName = () => {
    if (draftName === null) return;
    const trimmed = draftName.trim();
    if (trimmed.length > 0 && trimmed !== settings.deviceName) {
      setClientComputerSettings({ deviceName: trimmed });
    }
    setDraftName(null);
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/80 bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Share2Icon className="size-3.5 text-muted-foreground" />
            <h3 className="text-sm font-medium text-foreground">
              <T>Share This Computer</T>
            </h3>
            <Badge size="sm" variant={connectionStatusVariant(runtime.connectionStatus)}>
              <span
                className={`size-1.5 rounded-full ${connectionStatusDotClass(runtime.connectionStatus)}`}
              />
              {runtime.connectionStatus === "idle" ? (
                <T>Idle</T>
              ) : runtime.connectionStatus === "connecting" ? (
                <T>Connecting</T>
              ) : runtime.connectionStatus === "connected" ? (
                <T>Connected</T>
              ) : (
                <T>Error</T>
              )}
            </Badge>
            <Badge size="sm" variant="secondary">
              {platformLabel(localPlatform)}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Register this device as a client computer so bots on the target environment can run
              approved local actions.
            </T>
          </p>
        </div>

        <Switch
          checked={settings.enabled}
          disabled={
            !settings.enabled && (!hasDesktopClientComputer || !targetEnvId || !canShareOnTarget)
          }
          aria-label={gt`Share this computer`}
          onCheckedChange={(enabled) => {
            setClientComputerSettings({ enabled });
          }}
        />
      </div>

      {!hasDesktopClientComputer ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-border bg-background/80 px-3 py-2 text-xs text-muted-foreground"
        >
          <MonitorIcon className="mt-0.5 size-3.5 shrink-0 text-foreground" aria-hidden />
          <div className="space-y-0.5">
            <p className="font-medium text-foreground">
              <T>Desktop app required for local control</T>
            </p>
            <p>
              <T>
                Web browsers cannot capture your desktop or execute local OS actions. Open the
                Desktop app on this machine to share local computer control, or monitor already
                connected desktop devices below.
              </T>
            </p>
          </div>
        </div>
      ) : null}

      {!canShareOnTarget && targetEnvId ? (
        <p className="text-xs text-muted-foreground">
          <T>This connection does not have permission to register a client computer.</T>
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label
            htmlFor="client-computer-device-name"
            className="text-xs font-medium text-muted-foreground"
          >
            <T>Device name</T>
          </label>
          <Input
            id="client-computer-device-name"
            size="sm"
            maxLength={80}
            value={displayedName}
            placeholder={gt`My computer`}
            onChange={(event) => {
              setDraftName(event.currentTarget.value);
            }}
            onBlur={commitDeviceName}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                commitDeviceName();
              } else if (event.key === "Escape") {
                setDraftName(null);
              }
            }}
          />
        </div>

        <div className="space-y-1">
          <div className="text-xs font-medium text-muted-foreground">
            <T>Access mode</T>
          </div>
          <Select
            value={settings.accessMode}
            onValueChange={(value) => {
              if (value === "ask" || value === "full") {
                setClientComputerSettings({ accessMode: value });
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Client computer access mode`}>
              <SelectValue>
                {(value: string) =>
                  value === "ask" || value === "full" ? accessModeLabel(value, gt) : value
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="ask">
                <T>Ask every time</T>
              </SelectItem>
              <SelectItem value="full">
                <T>Full access</T>
              </SelectItem>
            </SelectPopup>
          </Select>
          <p className="text-xs text-muted-foreground">
            {settings.accessMode === "full" ? (
              <T>Bots run local actions automatically without prompting.</T>
            ) : (
              <T>Prompts you to approve or deny each incoming action.</T>
            )}
          </p>
        </div>

        {openBotEnvironments.length > 1 ? (
          <div className="space-y-1 sm:col-span-2">
            <div className="text-xs font-medium text-muted-foreground">
              <T>Target environment</T>
            </div>
            <Select
              value={targetSelectValue}
              onValueChange={(value) => {
                if (typeof value !== "string") return;
                setClientComputerSettings({
                  targetEnvironmentId: value === AUTO_TARGET_ENV ? null : (value as EnvironmentId),
                });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Target environment for computer sharing`}>
                <SelectValue>
                  {(value: string) => {
                    if (value === AUTO_TARGET_ENV) {
                      return primaryEnv
                        ? gt`Automatic (${{ environment: primaryEnv.label }})`
                        : gt`Automatic (primary environment)`;
                    }
                    return (
                      openBotEnvironments.find((env) => env.environmentId === value)?.label ?? value
                    );
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value={AUTO_TARGET_ENV}>
                  {primaryEnv ? (
                    <T>
                      Automatic (<Var>{primaryEnv.label}</Var>)
                    </T>
                  ) : (
                    <T>Automatic (primary environment)</T>
                  )}
                </SelectItem>
                {openBotEnvironments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <ActivityIcon className="size-3.5 shrink-0" />
          {runtime.connectionStatus === "connected" && runtime.lastHeartbeatAt ? (
            <span>
              <T>
                Last heartbeat at <Var>{formatShortTime(runtime.lastHeartbeatAt)}</Var>
              </T>
            </span>
          ) : runtime.connectionStatus === "connecting" ? (
            <span>
              <T>Registering device presence…</T>
            </span>
          ) : (
            <span>
              <T>Not sharing right now.</T>
            </span>
          )}
        </div>
        {selectedTargetEnv ? (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {selectedTargetEnv.label}
          </span>
        ) : null}
      </div>

      {runtime.lastError ? (
        <p role="alert" className="text-xs text-destructive">
          {runtime.lastError}
        </p>
      ) : null}

      <div className="space-y-1.5 border-t border-border/60 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <HistoryIcon className="size-3.5 text-muted-foreground" />
            <span className="text-xs font-medium text-foreground">
              <T>Recent Local Commands</T>
            </span>
            <Badge size="sm" variant="outline">
              <Var>{runtime.recentCommands.length}</Var>
            </Badge>
          </div>
          {runtime.recentCommands.length > 0 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                clearClientComputerHistory();
              }}
            >
              <Trash2Icon className="size-3" />
              <T>Clear</T>
            </Button>
          ) : null}
        </div>

        {runtime.recentCommands.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No local commands executed in this session yet.</T>
          </p>
        ) : (
          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
            {runtime.recentCommands.map((entry) => (
              <div
                key={`${entry.id}:${entry.timestamp}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background/70 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{entry.agentName}</span>
                    <span className="truncate font-mono text-muted-foreground">
                      {entry.summary}
                    </span>
                  </div>
                  {entry.detail ? (
                    <p className="truncate text-muted-foreground">{entry.detail}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="font-mono text-muted-foreground">
                    {formatShortTime(entry.timestamp)}
                  </span>
                  <Badge size="sm" variant={commandOutcomeVariant(entry.outcome)}>
                    {entry.outcome === "allowed" ? (
                      <T>Allowed</T>
                    ) : entry.outcome === "denied" ? (
                      <T>Denied</T>
                    ) : (
                      <T>Error</T>
                    )}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function OpenBotClientComputerSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const localSettings = useClientComputerSettings();
  const stateResult = useAtomValue(
    serverEnvironment.openbotClientComputer({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientComputerAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotClientComputerAction);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const handleDisconnectDevice = async (device: OpenBotClientComputerDevice) => {
    const key = `device:${device.sessionId}`;
    setBusyKey(key);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "disconnectDevice",
        sessionId: device.sessionId,
        computerId: device.id,
        memberId: device.memberId,
      },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      if (device.id === localSettings.deviceId && localSettings.enabled) {
        setClientComputerSettings({ enabled: false });
      }
      toastManager.add({
        type: "info",
        title: gt`Disconnected ${{ device: device.name }}`,
      });
    }
  };

  const handleStopSession = async (session: OpenBotClientComputerSession) => {
    const key = `session:${session.tapId}`;
    setBusyKey(key);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "stopSession",
        tapId: session.tapId,
        serverId: session.serverId,
        agentId: session.agentId,
      },
    });
    setBusyKey(null);
    if (res._tag === "Success") {
      toastManager.add({
        type: "info",
        title: gt`Stopped session for ${{ agent: session.agentName }}`,
      });
    }
  };

  const snapshot = AsyncResult.getOrElse(stateResult, () => null);

  return (
    <SettingsSection
      id="client-computers"
      title={gt`Client Computers`}
      description={
        <T>
          Share this computer with your environment, inspect connected companion devices, and stop
          active remote computer-use sessions.
        </T>
      }
    >
      <div className="space-y-4 p-4">
        <ShareThisComputerCard currentEnvironmentId={environmentId} />

        {AsyncResult.isFailure(stateResult) ? (
          <p role="alert" className="text-sm text-destructive">
            {formatEnvironmentQueryError(stateResult.cause, messages) ??
              gt`Could not load client computer status.`}
          </p>
        ) : !snapshot ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading connected client computers...</T>
          </p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={snapshot.devices.length > 0 ? "success" : "outline"}>
                <T>
                  <Var>{snapshot.devices.length}</Var> connected devices
                </T>
              </Badge>
              <Badge variant={snapshot.remoteComputerUseActive ? "success" : "outline"}>
                {snapshot.remoteComputerUseActive ? (
                  <T>Remote computer use active</T>
                ) : snapshot.remoteComputerUseAvailable ? (
                  <T>Remote computer use ready</T>
                ) : (
                  <T>Remote computer use idle</T>
                )}
              </Badge>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <LaptopIcon className="size-3.5 text-muted-foreground" />
                <h3 className="text-xs font-semibold text-foreground">
                  <T>Connected Devices</T>
                </h3>
              </div>

              {snapshot.devices.length === 0 ? (
                <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                  <T>
                    No client computers are connected right now. Devices shared from a desktop or
                    companion app will appear here.
                  </T>
                </p>
              ) : (
                <div className="space-y-2">
                  {snapshot.devices.map((device) => (
                    <div
                      key={device.sessionId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-foreground">{device.name}</span>
                          {device.id === localSettings.deviceId ? (
                            <Badge size="sm" variant="info">
                              <T>This device</T>
                            </Badge>
                          ) : null}
                          <Badge size="sm" variant="secondary">
                            {platformLabel(device.platform)}
                          </Badge>
                          <Badge size="sm" variant="outline">
                            <Var>{accessModeLabel(device.access, gt)}</Var>
                          </Badge>
                          <Badge size="sm" variant={deviceStatusVariant(device.status)}>
                            {device.status === "connected" ? <T>Connected</T> : <T>Reconnecting</T>}
                          </Badge>
                          {device.computerUse ? (
                            <Badge size="sm" variant="info">
                              <T>Computer Use</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="truncate font-mono text-xs text-muted-foreground">
                          {device.shell} · {device.home}
                        </p>
                      </div>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canManage || busyKey !== null}
                        onClick={() => {
                          void handleDisconnectDevice(device);
                        }}
                      >
                        <UnplugIcon className="size-3.5" />
                        <T>Disconnect</T>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              <h3 className="text-xs font-semibold text-foreground">
                <T>Remote Computer-Use Sessions</T>
              </h3>

              {snapshot.sessions.length === 0 ? (
                <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
                  <T>No active remote computer-use sessions.</T>
                </p>
              ) : (
                <div className="space-y-2">
                  {snapshot.sessions.map((session) => (
                    <div
                      key={session.tapId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-medium text-foreground">
                            {session.agentName}
                          </span>
                          <Badge size="sm" variant="outline">
                            <Var>{session.serverName}</Var>
                          </Badge>
                          <Badge
                            size="sm"
                            variant={session.active && !session.stopped ? "success" : "outline"}
                          >
                            {session.active && !session.stopped ? <T>Active</T> : <T>Stopped</T>}
                          </Badge>
                        </div>
                      </div>
                      <Button
                        size="xs"
                        variant="destructive"
                        disabled={
                          !canManage || busyKey !== null || session.stopped || !session.active
                        }
                        onClick={() => {
                          void handleStopSession(session);
                        }}
                      >
                        <SquareIcon className="size-3" />
                        <T>Stop session</T>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </SettingsSection>
  );
}
