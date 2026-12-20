import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { Link2Icon, RefreshCwIcon, ShieldCheckIcon, UnplugIcon, WalletIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";

export function VaultLinkedAccounts({ environmentId }: { readonly environmentId: EnvironmentId }) {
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

  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [dailyBudgetUsd, setDailyBudgetUsd] = useState("25");

  const wallet = AsyncResult.isSuccess(extensionsResult) ? extensionsResult.value.nearWallet : null;

  const invoke = async (
    input:
      | { readonly _tag: "nearWalletCreate"; readonly dailyBudgetUsd: string }
      | { readonly _tag: "nearWalletBackup" }
      | { readonly _tag: "refreshNearBalance" }
      | { readonly _tag: "disconnectNearWallet" },
    successTitle: string,
  ) => {
    if (!canManage || busy) return;
    setBusy(true);
    const outcome = await runAction({ environmentId, input });
    setBusy(false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update linked account`,
        description: formatEnvironmentQueryError(outcome.cause, messages) ?? undefined,
      });
      return;
    }
    toastManager.add({ type: "success", title: successTitle });
    if (input._tag === "nearWalletCreate") {
      setShowCreate(false);
    }
  };

  return (
    <div className="rounded-lg border p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link2Icon className="size-4 text-muted-foreground" aria-hidden />
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-sm font-medium">
                <T>Linked Payment &amp; Wallet Accounts</T>
              </p>
              {wallet ? (
                <Badge variant={wallet.connected ? "success" : "outline"}>
                  {wallet.connected ? <T>Connected</T> : <T>Not linked</T>}
                </Badge>
              ) : null}
              {wallet?.ownerBackupState ? (
                <Badge
                  size="sm"
                  variant={wallet.ownerBackupState === "synced" ? "success" : "warning"}
                >
                  {wallet.ownerBackupState === "synced" ? (
                    <T>Backup synced</T>
                  ) : (
                    <T>Backup needed</T>
                  )}
                </Badge>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {wallet?.connected ? (
                <T>
                  NEAR Wallet (<Var>{wallet.accountId ?? "-"}</Var>) ·{" "}
                  <Var>{wallet.balanceNear ? `${wallet.balanceNear} NEAR` : "-"}</Var>
                </T>
              ) : (
                <T>Link a managed NEAR wallet for passkey-backed payments and bot checkout.</T>
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {wallet?.connected ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || busy}
                onClick={() =>
                  void invoke({ _tag: "nearWalletBackup" }, gt`NEAR wallet backup verified`)
                }
              >
                <ShieldCheckIcon className="size-3" aria-hidden />
                <T>Verify backup</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!canManage || busy}
                onClick={() =>
                  void invoke({ _tag: "refreshNearBalance" }, gt`NEAR balance refreshed`)
                }
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Refresh</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive-outline"
                disabled={!canManage || busy}
                onClick={() =>
                  void invoke({ _tag: "disconnectNearWallet" }, gt`NEAR wallet disconnected`)
                }
              >
                <UnplugIcon className="size-3" aria-hidden />
                <T>Disconnect</T>
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManage || busy}
              onClick={() => setShowCreate((open) => !open)}
            >
              <WalletIcon className="size-3" aria-hidden />
              <T>Link NEAR wallet</T>
            </Button>
          )}
        </div>
      </div>

      {showCreate && !wallet?.connected ? (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
          <div className="min-w-0 flex-1">
            <Input
              size="compact"
              placeholder={gt`Daily spending limit (USD)`}
              aria-label={gt`Daily spending limit (USD)`}
              value={dailyBudgetUsd}
              onChange={(event) => setDailyBudgetUsd(event.target.value)}
            />
          </div>
          <Button
            type="button"
            size="xs"
            disabled={!canManage || busy || !dailyBudgetUsd.trim()}
            onClick={() =>
              void invoke(
                { _tag: "nearWalletCreate", dailyBudgetUsd: dailyBudgetUsd.trim() },
                gt`NEAR wallet linked`,
              )
            }
          >
            <T>Create &amp; Link</T>
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setShowCreate(false)}>
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
