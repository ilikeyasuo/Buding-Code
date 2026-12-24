import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotSafeModeBanner({
  environmentId,
  onOpenAdminPolicies,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpenAdminPolicies?: () => void;
}) {
  const m = useMessages();
  const accessResult = useAtomValue(serverEnvironment.openbotAccess({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAccessAction, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);

  if (!AsyncResult.isSuccess(accessResult) || !accessResult.value.safeMode.active) {
    return null;
  }

  const { safeMode } = accessResult.value;
  const reason = safeMode.reason;

  const handleExit = () => {
    Dialog.confirm({
      title: m(msg("Exit Server Safe Mode?")),
      message: m(msg("Bots, routines, and external channels will resume normal execution.")),
      confirmText: m(msg("Exit Safe Mode")),
      onConfirm: () => {
        setBusy(true);
        void runAction({ environmentId, input: { _tag: "exitSafeMode" } })
          .finally(() => setBusy(false))
          .then((res) => {
            if (res._tag !== "Success") {
              reportOpenBotFailure(m(msg("Server Safe Mode")), res);
            }
          });
      },
    });
  };

  return (
    <View className="gap-2 rounded-2xl border border-danger/50 bg-danger/10 p-3.5">
      <View className="gap-0.5">
        <Text className="font-t3-semibold text-sm text-danger-foreground">
          {m(msg("Server Safe Mode is active"))}
        </Text>
        <Text className="text-xs text-foreground">
          {reason?.reason
            ? reason.detail
              ? `${reason.reason}: ${reason.detail}`
              : reason.reason
            : m(msg("Autonomous runs and external channel deliveries are paused."))}
        </Text>
        {reason?.enteredAt ? (
          <Text className="text-xs text-foreground-muted">
            {m(msg`Entered ${{ time: new Date(reason.enteredAt).toLocaleString() }}`)}
          </Text>
        ) : null}
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        {canManage ? (
          <Button
            size="compact"
            tone="primary"
            disabled={busy}
            label={m(msg("Exit Safe Mode"))}
            onPress={handleExit}
          />
        ) : null}
        {onOpenAdminPolicies ? (
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Admin policies"))}
            onPress={onOpenAdminPolicies}
          />
        ) : null}
      </View>
    </View>
  );
}
