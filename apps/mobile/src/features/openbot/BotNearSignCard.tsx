import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotNearSignRequest } from "@t3tools/contracts/openbotExtensions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotNearSignCard({
  environmentId,
  agentId,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string | null;
  readonly agentIds?: ReadonlyArray<string>;
}) {
  const m = useMessages();
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotExtensionsAction, {
    label: "NEAR wallet approval",
    reportFailure: false,
  });
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const snapshot = AsyncResult.isSuccess(extensionsResult) ? extensionsResult.value : null;
  const wallet = snapshot?.nearWallet ?? null;
  const allPending = wallet
    ? wallet.pendingRequests.filter((request) => request.status === "pending")
    : [];
  const pending = (() => {
    if (agentId) {
      return allPending.filter((request) => !request.botId || request.botId === agentId);
    }
    if (agentIds && agentIds.length > 0) {
      const allowed = new Set(agentIds);
      return allPending.filter((request) => !request.botId || allowed.has(request.botId));
    }
    return allPending;
  })();
  const hasPasskeySigning = Boolean(wallet?.signing || wallet?.signingPageUrl);

  if (pending.length === 0 && !hasPasskeySigning && !notice) return null;

  const kindLabel = (kind: OpenBotNearSignRequest["kind"]): string => {
    switch (kind) {
      case "transfer":
        return m(msg("NEAR transfer"));
      case "functionCall":
        return m(msg("Contract call"));
      case "signMessage":
        return m(msg("Sign message"));
      default:
        return String(kind);
    }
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
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not process NEAR request")), outcome);
      return;
    }
    if (approved) {
      const txHash = outcome.value._tag === "nearSigned" ? outcome.value.txHash : null;
      setNotice(
        txHash
          ? m(msg`NEAR payment approved (tx ${{ hash: txHash.slice(0, 10) }}…)`)
          : m(msg("NEAR request approved")),
      );
    } else {
      setNotice(m(msg("NEAR request rejected")));
    }
  };

  const allowWithRule = async (request: OpenBotNearSignRequest) => {
    if (!canManage || submittingId !== null) return;
    setSubmittingId(request.id);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "nearWalletAllowPayment",
        requestId: request.id,
        dailyUsd: 25,
      },
    });
    setSubmittingId(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not allow NEAR payment rule")), outcome);
      return;
    }
    setNotice(m(msg("Payment allowed with daily rule")));
  };

  const cancelPasskeySigning = async () => {
    if (!canManage || submittingId !== null) return;
    setSubmittingId("__signing__");
    const outcome = await runAction({
      environmentId,
      input: { _tag: "nearWalletCancelSigning" },
    });
    setSubmittingId(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not cancel passkey signing")), outcome);
    }
  };

  return (
    <View className="mx-4 my-2 gap-2.5 rounded-xl border border-warning/40 bg-card p-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="font-t3-semibold text-sm text-foreground">
          {pending.length > 1
            ? m(msg`NEAR Wallet Approval Requested (${{ count: pending.length }})`)
            : m(msg("NEAR Wallet Approval Requested"))}
        </Text>
        {wallet?.accountId ? (
          <Text className="text-xs text-foreground-muted">{wallet.accountId}</Text>
        ) : null}
      </View>

      {notice ? (
        <View className="flex-row items-center justify-between gap-2 rounded-lg bg-surface px-2.5 py-1.5">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted">{notice}</Text>
          <Button
            size="compact"
            tone="text"
            label={m(msg("Dismiss"))}
            onPress={() => setNotice(null)}
          />
        </View>
      ) : null}

      {hasPasskeySigning ? (
        <View className="gap-2 rounded-lg border border-border bg-screen p-2.5">
          <Text className="font-t3-medium text-xs text-foreground">
            {wallet?.signing?.action
              ? m(msg`Passkey confirmation required (${{ action: wallet.signing.action }})`)
              : m(msg("Passkey signature pending"))}
          </Text>
          <View className="flex-row flex-wrap items-center justify-end gap-1.5">
            {wallet?.signingPageUrl ? (
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Open passkey signing"))}
                onPress={() => {
                  if (wallet.signingPageUrl) void tryOpenWebLink(wallet.signingPageUrl);
                }}
              />
            ) : null}
            <Button
              size="compact"
              tone="text"
              disabled={!canManage || submittingId !== null}
              label={m(msg("Cancel"))}
              onPress={() => void cancelPasskeySigning()}
            />
          </View>
        </View>
      ) : null}

      {pending.map((request) => {
        const busy = submittingId !== null;
        const isThisBusy = submittingId === request.id;
        return (
          <View key={request.id} className="gap-2 border-t border-border pt-2">
            <View className="gap-1">
              <View className="flex-row flex-wrap items-center gap-1.5">
                <Text className="font-t3-medium text-xs text-foreground">
                  {kindLabel(request.kind)}
                </Text>
                {request.amountNear ? (
                  <Text className="font-t3-semibold text-xs text-primary-text">
                    {`${request.amountNear} NEAR`}
                  </Text>
                ) : null}
                {request.receiverId ? (
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {request.receiverId}
                  </Text>
                ) : null}
                {request.methodName ? (
                  <Text className="text-xs text-foreground-muted">{`${request.methodName}()`}</Text>
                ) : null}
              </View>
              {request.reason ? (
                <Text className="text-xs text-foreground-muted">{request.reason}</Text>
              ) : null}
              {request.message ? (
                <Text
                  className="rounded-lg bg-surface px-2 py-1 text-xs text-foreground"
                  numberOfLines={3}
                >
                  {request.message}
                </Text>
              ) : null}
            </View>

            <View className="flex-row flex-wrap justify-end gap-1.5">
              <Button
                size="compact"
                tone="danger"
                disabled={!canManage || busy}
                label={m(msg("Reject"))}
                onPress={() => void respond(request, false)}
              />
              {request.kind === "transfer" ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={!canManage || busy}
                  label={m(msg("Allow & trust"))}
                  onPress={() => void allowWithRule(request)}
                />
              ) : null}
              <Button
                size="compact"
                tone="primary"
                disabled={!canManage || busy}
                label={isThisBusy ? m(msg("Approving…")) : m(msg("Approve"))}
                onPress={() => void respond(request, true)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
