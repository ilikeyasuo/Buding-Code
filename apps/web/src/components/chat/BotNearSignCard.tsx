import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotNearSignRequest } from "@t3tools/contracts/openbotExtensions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, ExternalLinkIcon, ShieldCheckIcon, WalletIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const NEAR_RULE_DAILY_USD_OPTIONS = [5, 10, 25, 50, 100] as const;
type NearRuleDailyUsd = (typeof NEAR_RULE_DAILY_USD_OPTIONS)[number];

export function BotNearSignCard({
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
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    reportFailure: false,
  });
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [allowingRequestId, setAllowingRequestId] = useState<string | null>(null);
  const [selectedDailyUsd, setSelectedDailyUsd] = useState<NearRuleDailyUsd>(25);

  const snapshot = AsyncResult.isSuccess(extensionsResult) ? extensionsResult.value : null;
  const wallet = snapshot?.nearWallet ?? null;
  const allPending = wallet
    ? wallet.pendingRequests.filter((request) => request.status === "pending")
    : [];
  const agentIdSet = agentIds != null ? new Set(agentIds) : null;
  const isScoped = Boolean(agentId) || agentIdSet !== null;
  const matchesScope = (request: OpenBotNearSignRequest): boolean => {
    if (agentId) return request.botId === agentId;
    if (agentIdSet) return Boolean(request.botId && agentIdSet.has(request.botId));
    return true;
  };
  const pending = allPending.filter(matchesScope);
  const rawPasskeySigning = Boolean(wallet?.signing || wallet?.signingPageUrl);
  const signingRequestId = wallet?.signing?.requestId ?? null;
  const signingRequest =
    signingRequestId !== null
      ? (wallet?.pendingRequests.find((request) => request.id === signingRequestId) ?? null)
      : null;
  const hasPasskeySigning =
    rawPasskeySigning &&
    (!isScoped || (signingRequest !== null ? matchesScope(signingRequest) : pending.length > 0));

  if (pending.length === 0 && !hasPasskeySigning) return null;

  const kindLabel = (kind: OpenBotNearSignRequest["kind"]): string => {
    if (kind === "transfer") return gt`NEAR transfer`;
    if (kind === "functionCall") return gt`Contract call`;
    return gt`Sign message`;
  };

  const respond = async (request: OpenBotNearSignRequest, approved: boolean) => {
    if (!canManage || submittingId !== null) return;
    setSubmittingId(request.id);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "respondNearSignRequest",
        requestId: request.id,
        approved,
      },
    });
    setSubmittingId(null);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not process NEAR request`,
        description: formatEnvironmentQueryError(outcome.cause, messages) ?? undefined,
      });
      return;
    }
    if (approved) {
      const txHash = outcome.value._tag === "nearSigned" ? outcome.value.txHash : null;
      toastManager.add({
        type: "success",
        title: txHash
          ? gt`NEAR payment approved (tx ${{ hash: txHash.slice(0, 10) }}…)`
          : gt`NEAR request approved`,
      });
    } else {
      toastManager.add({
        type: "info",
        title: gt`NEAR request rejected`,
      });
    }
  };

  const allowWithRule = async (request: OpenBotNearSignRequest, dailyUsd: NearRuleDailyUsd) => {
    if (!canManage || submittingId !== null) return;
    setSubmittingId(request.id);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "nearWalletAllowPayment",
        requestId: request.id,
        dailyUsd,
      },
    });
    if (outcome._tag === "Failure") {
      setSubmittingId(null);
      toastManager.add({
        type: "error",
        title: gt`Could not allow NEAR payment rule`,
        description: formatEnvironmentQueryError(outcome.cause, messages) ?? undefined,
      });
      return;
    }
    const approveOutcome = await runAction({
      environmentId,
      input: {
        _tag: "respondNearSignRequest",
        requestId: request.id,
        approved: true,
      },
    });
    setSubmittingId(null);
    setAllowingRequestId(null);
    if (approveOutcome._tag === "Failure") {
      toastManager.add({
        type: "warning",
        title: gt`Daily rule saved, but payment approval failed`,
        description: formatEnvironmentQueryError(approveOutcome.cause, messages) ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Payment approved with $${{ amount: dailyUsd }}/day auto-pay rule`,
    });
  };

  const cancelPasskeySigning = async () => {
    if (!canManage || submittingId !== null) return;
    setSubmittingId("__signing__");
    await runAction({
      environmentId,
      input: { _tag: "nearWalletCancelSigning" },
    });
    setSubmittingId(null);
  };

  return (
    <div
      role="region"
      aria-label={gt`NEAR wallet payment approval`}
      className="mx-auto mb-2 w-full max-w-3xl rounded-xl border border-warning/40 bg-warning/8 p-3 shadow-xs"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <WalletIcon className="size-3.5 text-warning" aria-hidden />
          <T>NEAR Wallet Approval Requested</T>
        </div>
        <div className="flex items-center gap-1.5">
          {wallet?.accountId ? (
            <Badge size="sm" variant="outline">
              {wallet.accountId}
            </Badge>
          ) : null}
          {pending.length > 0 ? (
            <Badge size="sm" variant="warning">
              {pending.length}
            </Badge>
          ) : null}
        </div>
      </div>

      {hasPasskeySigning ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <ShieldCheckIcon className="size-3.5 text-info" aria-hidden />
            <span className="font-medium text-foreground">
              {wallet?.signing?.action ? (
                <T>
                  Passkey confirmation required (<Var>{wallet.signing.action}</Var>)
                </T>
              ) : (
                <T>Passkey signature pending</T>
              )}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {wallet?.signingPageUrl ? (
              <a
                href={wallet.signingPageUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <T>Open passkey signing</T>
                <ExternalLinkIcon className="size-3" aria-hidden />
              </a>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={!canManage || submittingId !== null}
              onClick={() => void cancelPasskeySigning()}
            >
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        {pending.map((request) => {
          const busy = submittingId === request.id;
          return (
            <div
              key={request.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5"
            >
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" variant="secondary">
                    {kindLabel(request.kind)}
                  </Badge>
                  {request.amountNear ? (
                    <Badge size="sm" variant="info">
                      <T>
                        <Var>{request.amountNear}</Var> NEAR
                      </T>
                    </Badge>
                  ) : null}
                  {request.receiverId ? (
                    <span className="truncate font-mono text-foreground">{request.receiverId}</span>
                  ) : null}
                  {request.methodName ? (
                    <Badge size="sm" variant="outline">
                      {request.methodName}()
                    </Badge>
                  ) : null}
                </div>
                {request.reason ? (
                  <p className="text-muted-foreground wrap-anywhere">{request.reason}</p>
                ) : null}
                {request.message ? (
                  <p className="line-clamp-2 rounded bg-muted/40 px-2 py-1 font-mono text-2xs text-foreground/90">
                    {request.message}
                  </p>
                ) : null}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  disabled={!canManage || submittingId !== null}
                  onClick={() => void respond(request, true)}
                >
                  <CheckIcon className="size-3.5" aria-hidden />
                  {busy ? <T>Approving…</T> : <T>Approve</T>}
                </Button>
                {request.kind === "transfer" ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    aria-expanded={allowingRequestId === request.id}
                    disabled={!canManage || submittingId !== null}
                    onClick={() =>
                      setAllowingRequestId((current) =>
                        current === request.id ? null : request.id,
                      )
                    }
                  >
                    <ShieldCheckIcon className="size-3.5" aria-hidden />
                    <T>Always allow</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canManage || submittingId !== null}
                  onClick={() => void respond(request, false)}
                >
                  <XIcon className="size-3.5" aria-hidden />
                  <T>Reject</T>
                </Button>
              </div>

              {allowingRequestId === request.id ? (
                <div className="mt-2 flex w-full flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-muted-foreground">
                      <T>Daily auto-pay cap:</T>
                    </span>
                    {NEAR_RULE_DAILY_USD_OPTIONS.map((amount) => (
                      <Button
                        key={amount}
                        type="button"
                        size="xs"
                        variant={selectedDailyUsd === amount ? "default" : "outline"}
                        aria-pressed={selectedDailyUsd === amount}
                        disabled={!canManage || submittingId !== null}
                        onClick={() => setSelectedDailyUsd(amount)}
                      >
                        ${amount}
                      </Button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={submittingId !== null}
                      onClick={() => setAllowingRequestId(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={!canManage || submittingId !== null}
                      onClick={() => void allowWithRule(request, selectedDailyUsd)}
                    >
                      <CheckIcon className="size-3.5" aria-hidden />
                      <T>Save &amp; approve</T>
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
