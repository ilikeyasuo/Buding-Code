import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotClientComputerAccess,
  OpenBotClientComputerDevice,
  OpenBotClientComputerDeviceStatus,
  OpenBotClientComputerPlatform,
  OpenBotClientComputerSession,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { LaptopIcon, SquareIcon, UnplugIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsSection } from "./settingsLayout";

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
      return gt`Ask before running`;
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

export function OpenBotClientComputerSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const stateResult = useAtomValue(
    serverEnvironment.openbotClientComputer({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotClientComputerAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotClientComputerAction);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const renderSection = (content: React.ReactNode) => (
    <SettingsSection
      id="client-computers"
      title={gt`Client Computers`}
      description={
        <T>
          Inspect connected companion devices shared with this environment and stop active remote
          computer-use sessions.
        </T>
      }
    >
      <div className="p-4">{content}</div>
    </SettingsSection>
  );

  if (AsyncResult.isFailure(stateResult)) {
    return renderSection(
      <p role="alert" className="text-sm text-destructive">
        {formatEnvironmentQueryError(stateResult.cause, messages) ??
          gt`Could not load client computer status.`}
      </p>,
    );
  }

  const snapshot = AsyncResult.getOrElse(stateResult, () => null);
  if (!snapshot) {
    return renderSection(
      <p className="text-sm text-muted-foreground">
        <T>Loading connected client computers...</T>
      </p>,
    );
  }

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

  return renderSection(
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
                    <span className="text-xs font-medium text-foreground">{session.agentName}</span>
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
                  disabled={!canManage || busyKey !== null || session.stopped || !session.active}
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
    </div>,
  );
}
