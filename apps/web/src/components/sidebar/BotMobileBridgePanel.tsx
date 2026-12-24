import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotMobileBridgeRequest } from "@t3tools/contracts/openbotMobileBridge";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { HeartPulseIcon, MapPinIcon, QrCodeIcon, SmartphoneIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

function requestKindIcon(kind: OpenBotMobileBridgeRequest["kind"]) {
  if (kind === "location") {
    return <MapPinIcon className="size-3.5 text-muted-foreground" aria-hidden />;
  }
  return <HeartPulseIcon className="size-3.5 text-muted-foreground" aria-hidden />;
}

export function BotMobileBridgePanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotMobileBridge({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotMobileBridgeAction);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (AsyncResult.isFailure(snapshotResult)) {
    return <WorkspaceQueryFailure cause={snapshotResult.cause} />;
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading mobile device requests…</T>
      </p>
    );
  }

  const requests = snapshotResult.value.pendingRequests;

  const handleDecline = async (request: OpenBotMobileBridgeRequest) => {
    setBusyId(request.requestId);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "decline",
        requestId: request.requestId,
        reason: "Declined from desktop/web client",
      },
    });
    setBusyId(null);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Mobile device request declined` });
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <SmartphoneIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <T>Pending mobile device requests</T>
          <Badge size="sm" variant="secondary">
            {requests.length}
          </Badge>
        </div>
        <Button
          size="xs"
          variant="outline"
          onClick={() => void navigate({ to: "/settings/devices", hash: "devices" })}
        >
          <QrCodeIcon className="size-3" aria-hidden />
          <T>Manage paired devices</T>
        </Button>
      </div>
      {requests.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No pending location or health bridge requests. When a bot asks for device location or
            Apple Health / Health Connect data, fulfill it on your mobile device or decline it here.
          </T>
        </p>
      ) : (
        <div className="space-y-2">
          {requests.map((request) => (
            <div
              key={request.requestId}
              className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border/60 p-2.5 text-xs"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {requestKindIcon(request.kind)}
                  <span className="font-medium text-foreground">{request.agentName}</span>
                  <Badge size="sm" variant="warning">
                    {request.kind === "location" ? (
                      <T>Location</T>
                    ) : request.kind === "health_read" ? (
                      <T>Read health</T>
                    ) : (
                      <T>Write health</T>
                    )}
                  </Badge>
                </div>
                <p className="text-muted-foreground">{request.reason}</p>
                {request.healthRead ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Metrics: <Var>{request.healthRead.types.join(", ")}</Var> (
                      <Var>{request.healthRead.startDate}</Var> –{" "}
                      <Var>{request.healthRead.endDate}</Var>)
                    </T>
                  </p>
                ) : null}
                {request.healthWrite ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Samples to save: <Var>{request.healthWrite.samples.length}</Var>
                    </T>
                  </p>
                ) : null}
              </div>
              {canOperate ? (
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={busyId === request.requestId}
                  onClick={() => void handleDecline(request)}
                >
                  <XIcon className="size-3" aria-hidden />
                  <T>Decline</T>
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
