import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotMobileBridgeRequest } from "@t3tools/contracts/openbotMobileBridge";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { HeartPulseIcon, MapPinIcon, SmartphoneIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

function requestKindIcon(kind: OpenBotMobileBridgeRequest["kind"]) {
  if (kind === "location") {
    return <MapPinIcon className="size-3.5 text-warning" aria-hidden />;
  }
  return <HeartPulseIcon className="size-3.5 text-warning" aria-hidden />;
}

export function BotMobileBridgeCard({
  environmentId,
  agentId,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string | null | undefined;
  readonly agentIds?: ReadonlyArray<string> | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotMobileBridge({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotMobileBridgeAction, {
    reportFailure: false,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const allPending = snapshot?.pendingRequests ?? [];
  const agentIdSet = agentIds != null ? new Set(agentIds) : null;
  const pending = allPending.filter((request) => {
    if (agentId) return request.agentId === agentId;
    if (agentIdSet) return agentIdSet.has(request.agentId);
    return true;
  });

  if (pending.length === 0) return null;

  const handleDecline = async (request: OpenBotMobileBridgeRequest) => {
    if (!canOperate || busyId !== null) return;
    setBusyId(request.requestId);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "decline",
        requestId: request.requestId,
        reason: "Declined from channel request card",
      },
    });
    setBusyId(null);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not decline mobile device request`,
        description: formatEnvironmentQueryError(outcome.cause, messages) ?? undefined,
      });
      return;
    }
    toastManager.add({ type: "info", title: gt`Mobile device request declined` });
  };

  return (
    <div
      role="region"
      aria-label={gt`Pending mobile device requests`}
      className="mx-auto mb-2 w-full max-w-3xl rounded-xl border border-warning/40 bg-warning/8 p-3 shadow-xs"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <SmartphoneIcon className="size-3.5 text-warning" aria-hidden />
          <T>Mobile Device Request</T>
        </div>
        <Badge size="sm" variant="warning">
          {pending.length}
        </Badge>
      </div>

      <div className="space-y-2">
        {pending.map((request) => {
          const busy = busyId === request.requestId;
          return (
            <div
              key={request.requestId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {requestKindIcon(request.kind)}
                  <span className="font-medium text-foreground">{request.agentName}</span>
                  <Badge size="sm" variant="secondary">
                    {request.kind === "location" ? (
                      <T>Location</T>
                    ) : request.kind === "health_read" ? (
                      <T>Read health</T>
                    ) : request.kind === "health_write" ? (
                      <T>Write health</T>
                    ) : (
                      request.kind
                    )}
                  </Badge>
                </div>
                {request.reason ? (
                  <p className="text-muted-foreground wrap-anywhere">{request.reason}</p>
                ) : null}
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
                <p className="text-2xs text-muted-foreground">
                  <T>Fulfill this request on your paired mobile device, or decline it here.</T>
                </p>
              </div>
              {canOperate ? (
                <Button
                  type="button"
                  size="xs"
                  variant="destructive-outline"
                  disabled={busyId !== null}
                  onClick={() => void handleDecline(request)}
                >
                  <XIcon className="size-3.5" aria-hidden />
                  {busy ? <T>Declining…</T> : <T>Decline</T>}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
