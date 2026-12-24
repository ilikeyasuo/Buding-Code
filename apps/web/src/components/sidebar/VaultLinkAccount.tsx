import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DISCONNECTED_OPENBOT_LINK_ACCOUNT,
  type OpenBotLinkAccountStatus,
} from "@t3tools/contracts/openbotVault";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { Link2Icon, UnplugIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

export function VaultLinkAccount({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const vaultResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const status: OpenBotLinkAccountStatus =
    (AsyncResult.isSuccess(vaultResult) ? vaultResult.value.linkAccount : undefined) ??
    DISCONNECTED_OPENBOT_LINK_ACCOUNT;

  const handleConnect = async () => {
    if (!canManage || busy) return;
    setBusy(true);
    setErrorMessage(null);
    const trimmedEmail = emailInput.trim();
    const res = await runAction({
      environmentId,
      input: {
        _tag: "linkAccountConnect",
        ...(trimmedEmail ? { email: trimmedEmail } : {}),
      },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      const detail =
        formatEnvironmentQueryError(res.cause, messages) ?? gt`Could not connect Link account.`;
      setErrorMessage(detail);
      toastManager.add({ type: "error", title: gt`Could not connect Link`, description: detail });
      return;
    }
    setConnectOpen(false);
    setEmailInput("");
    toastManager.add({
      type: "success",
      title: trimmedEmail ? gt`Stripe Link connected` : gt`Waiting for Stripe Link sign-in`,
    });
  };

  const handleCancel = async () => {
    if (!canManage || busy) return;
    setBusy(true);
    setErrorMessage(null);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "linkAccountSetStatus",
        state: "disconnected",
        email: null,
        error: null,
      },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      const detail =
        formatEnvironmentQueryError(res.cause, messages) ??
        gt`Could not cancel Stripe Link connection.`;
      setErrorMessage(detail);
      return;
    }
    toastManager.add({ type: "info", title: gt`Stripe Link sign-in cancelled` });
  };

  const handleDisconnect = async () => {
    if (!canManage || busy) return;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        status.email
          ? gt`Disconnect Stripe Link account "${{ email: status.email }}"? Agents will no longer use Link for checkout.`
          : gt`Disconnect Stripe Link account? Agents will no longer use Link for checkout.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    setErrorMessage(null);
    const res = await runAction({
      environmentId,
      input: { _tag: "linkAccountDisconnect" },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      const detail =
        formatEnvironmentQueryError(res.cause, messages) ?? gt`Could not disconnect Link account.`;
      setErrorMessage(detail);
      toastManager.add({
        type: "error",
        title: gt`Could not disconnect Link`,
        description: detail,
      });
      return;
    }
    toastManager.add({ type: "info", title: gt`Stripe Link disconnected` });
  };

  const detailText =
    status.state === "pending"
      ? gt`Waiting for Stripe Link sign-in…`
      : status.state === "connected"
        ? (status.email ?? gt`Connected`)
        : status.error
          ? status.error
          : status.state === "expired"
            ? gt`Your Stripe Link session expired. Reconnect to continue.`
            : gt`Connect your Stripe Link account for faster saved checkout.`;

  const isFailedDetail =
    status.state !== "pending" &&
    status.state !== "connected" &&
    (Boolean(status.error) || status.state === "expired");

  return (
    <div className="space-y-2.5 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2Icon className="size-4 text-muted-foreground" aria-hidden />
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-sm font-medium">
                <T>Stripe Link</T>
              </p>
              <Badge
                size="sm"
                variant={
                  status.state === "connected"
                    ? "success"
                    : status.state === "pending"
                      ? "info"
                      : status.state === "expired"
                        ? "warning"
                        : "outline"
                }
              >
                {status.state === "connected" ? (
                  <T>Connected</T>
                ) : status.state === "pending" ? (
                  <T>Pending</T>
                ) : status.state === "expired" ? (
                  <T>Expired</T>
                ) : (
                  <T>Not linked</T>
                )}
              </Badge>
            </div>
            <p
              aria-live="polite"
              className={
                isFailedDetail ? "text-xs text-destructive" : "text-xs text-muted-foreground"
              }
            >
              {detailText}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {status.state === "pending" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={!canManage || busy}
              onClick={() => void handleCancel()}
            >
              <T>Cancel</T>
            </Button>
          ) : null}
          {status.state !== "connected" && status.state !== "pending" ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManage || busy}
              onClick={() => setConnectOpen((open) => !open)}
            >
              <T>Connect</T>
            </Button>
          ) : null}
          {status.state === "connected" || status.state === "expired" ? (
            <Button
              type="button"
              size="xs"
              variant="destructive-outline"
              disabled={!canManage || busy}
              onClick={() => void handleDisconnect()}
            >
              <UnplugIcon className="size-3" aria-hidden />
              <T>Disconnect</T>
            </Button>
          ) : null}
        </div>
      </div>

      {connectOpen && status.state !== "connected" && status.state !== "pending" ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
          <div className="min-w-44 flex-1">
            <Input
              size="compact"
              type="email"
              value={emailInput}
              placeholder={gt`Stripe Link email (optional)`}
              aria-label={gt`Stripe Link email`}
              onChange={(event) => setEmailInput(event.target.value)}
            />
          </div>
          <Button
            type="button"
            size="xs"
            disabled={!canManage || busy}
            onClick={() => void handleConnect()}
          >
            <T>Connect Link</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              setConnectOpen(false);
              setErrorMessage(null);
            }}
          >
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
