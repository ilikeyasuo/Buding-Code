import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export function BotSafeModeBanner({
  environmentId,
  onOpenAdminPolicies,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpenAdminPolicies?: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const accessResult = useAtomValue(serverEnvironment.openbotAccess({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);

  if (!AsyncResult.isSuccess(accessResult) || !accessResult.value.safeMode.active) {
    return null;
  }

  const { safeMode } = accessResult.value;
  const reason = safeMode.reason;

  const handleExit = async () => {
    const confirmed = await confirmAlert({
      title: m(msg("Exit Server Safe Mode?")),
      message: m(msg("Bots, routines, and external channels will resume normal execution.")),
      confirmTitle: m(msg("Exit Safe Mode")),
    });
    if (!confirmed) return;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotAccessAction, {
      environmentId,
      input: { _tag: "exitSafeMode" },
    }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Server Safe Mode")), res, m);
    }
  };

  return (
    <View
      layout={{ gap: 8, padding: 12, borderWidth: 1 }}
      style={{
        background: theme.dangerBackground,
        borderColor: theme.danger,
        cornerRadius: 14,
      }}
    >
      <View layout={{ gap: 3 }}>
        <Text color={theme.danger} fontSize={14} fontWeight="semibold">
          {m(msg("Server Safe Mode is active"))}
        </Text>
        <Text color={theme.foreground} fontSize={12} numberOfLines={0}>
          {reason?.reason
            ? reason.detail
              ? `${reason.reason}: ${reason.detail}`
              : reason.reason
            : m(msg("Autonomous runs and external channel deliveries are paused."))}
        </Text>
        {reason?.enteredAt ? (
          <Text color={theme.secondary} fontSize={11}>
            {m(msg`Entered ${{ time: new Date(reason.enteredAt).toLocaleString() }}`)}
          </Text>
        ) : null}
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {canManage ? (
          <Button
            compact
            tone="primary"
            disabled={busy}
            label={m(msg("Exit Safe Mode"))}
            onPress={() => void handleExit()}
          />
        ) : null}
        {onOpenAdminPolicies ? (
          <Button
            compact
            tone="secondary"
            label={m(msg("Admin policies"))}
            onPress={onOpenAdminPolicies}
          />
        ) : null}
      </View>
    </View>
  );
}
