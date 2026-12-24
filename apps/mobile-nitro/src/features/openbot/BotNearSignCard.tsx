import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotNearSignRequest } from "@t3tools/contracts/openbotExtensions";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export function BotNearSignCard({
  environmentId,
  agentId,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string | null;
  readonly agentIds?: readonly string[];
}) {
  const m = useMessages();
  const theme = useTheme();
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const snapshot = AsyncResult.isSuccess(extensionsResult) ? extensionsResult.value : null;
  const wallet = snapshot?.nearWallet ?? null;
  const allPending = wallet
    ? wallet.pendingRequests.filter((request) => request.status === "pending")
    : [];

  const pending = allPending.filter((request) => {
    if (!request.botId) return true;
    if (agentId) return request.botId === agentId;
    if (agentIds && agentIds.length > 0) return agentIds.includes(request.botId);
    return true;
  });

  const hasPasskeySigning = Boolean(wallet?.signing || wallet?.signingPageUrl);
  if (pending.length === 0 && !hasPasskeySigning) return null;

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
    setNotice(null);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotExtensionsAction,
      {
        environmentId,
        input: {
          _tag: "respondNearSignRequest",
          requestId: request.id,
          approved,
        },
      },
      { reportFailure: false },
    ).finally(() => setSubmittingId(null));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not process NEAR request")), outcome, m);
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
    setNotice(null);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotExtensionsAction,
      {
        environmentId,
        input: {
          _tag: "nearWalletAllowPayment",
          requestId: request.id,
          dailyUsd: 25,
        },
      },
      { reportFailure: false },
    ).finally(() => setSubmittingId(null));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not allow NEAR payment rule")), outcome, m);
      return;
    }
    setNotice(m(msg("Payment allowed with daily rule")));
  };

  const cancelPasskeySigning = async () => {
    if (!canManage || submittingId !== null) return;
    setSubmittingId("__signing__");
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotExtensionsAction,
      {
        environmentId,
        input: { _tag: "nearWalletCancelSigning" },
      },
      { reportFailure: false },
    ).finally(() => setSubmittingId(null));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not cancel passkey signing")), outcome, m);
    }
  };

  return (
    <View
      layout={{
        marginLeft: 16,
        marginRight: 16,
        marginTop: 6,
        marginBottom: 6,
        padding: 12,
        gap: 10,
        borderWidth: 1,
      }}
      style={{
        background: theme.card,
        borderColor: theme.warning,
        cornerRadius: 12,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {pending.length > 1
            ? m(msg`NEAR Wallet Approval Requested (${{ count: pending.length }})`)
            : m(msg("NEAR Wallet Approval Requested"))}
        </Text>
        {wallet?.accountId ? (
          <Text fontSize={11} color={theme.secondary} numberOfLines={1}>
            {wallet.accountId}
          </Text>
        ) : null}
      </View>

      {notice ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {notice}
        </Text>
      ) : null}

      {hasPasskeySigning ? (
        <View
          layout={{ gap: 8, padding: 10 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text fontSize={12} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
            {wallet?.signing?.action
              ? m(msg`Passkey confirmation required (${{ action: wallet.signing.action }})`)
              : m(msg("Passkey signature pending"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {wallet?.signingPageUrl ? (
              <Button
                compact
                tone="primary"
                label={m(msg("Open passkey signing"))}
                onPress={() => openUrl(wallet.signingPageUrl!)}
              />
            ) : null}
            <Button
              compact
              tone="secondary"
              disabled={!canManage || submittingId !== null}
              label={m(msg("Cancel"))}
              onPress={() => void cancelPasskeySigning()}
            />
          </View>
        </View>
      ) : null}

      {pending.map((request) => {
        const busy = submittingId === request.id;
        return (
          <View
            key={request.id}
            layout={{ gap: 6, padding: 10, borderWidth: 1 }}
            style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 10 }}
          >
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                {kindLabel(request.kind)}
              </Text>
              {request.amountNear ? (
                <Text fontSize={12} fontWeight="semibold" color={theme.primary}>
                  {`${request.amountNear} NEAR`}
                </Text>
              ) : null}
              {request.receiverId ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                  {request.receiverId}
                </Text>
              ) : null}
              {request.methodName ? (
                <Text fontSize={12} color={theme.secondary}>
                  {`${request.methodName}()`}
                </Text>
              ) : null}
            </View>
            {request.reason ? (
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {request.reason}
              </Text>
            ) : null}
            {request.message ? (
              <View layout={{ padding: 8 }} style={{ background: theme.subtle, cornerRadius: 8 }}>
                <Text fontSize={11} color={theme.foreground} numberOfLines={3}>
                  {request.message}
                </Text>
              </View>
            ) : null}
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: 6,
                paddingTop: 2,
              }}
            >
              <Button
                compact
                tone="danger"
                disabled={!canManage || submittingId !== null}
                label={m(msg("Reject"))}
                onPress={() => void respond(request, false)}
              />
              {request.kind === "transfer" ? (
                <Button
                  compact
                  tone="secondary"
                  disabled={!canManage || submittingId !== null}
                  label={m(msg("Allow & trust"))}
                  onPress={() => void allowWithRule(request)}
                />
              ) : null}
              <Button
                compact
                tone="primary"
                disabled={!canManage || submittingId !== null}
                label={busy ? m(msg("Approving…")) : m(msg("Approve"))}
                onPress={() => void respond(request, true)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
