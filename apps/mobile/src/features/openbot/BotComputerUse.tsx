import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { Switch, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotComputerUse({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const state = useAtomValue(serverEnvironment.openbotComputerUse({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotComputerUseAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
  });
  const snapshot = AsyncResult.getOrElse(state, () => null);

  return (
    <SettingsSection title={m(msg("Host Computer Use"))}>
      <View className="gap-2 px-4 py-3">
        <View className="flex-row items-center justify-between">
          <Text className="text-sm font-medium">{m(msg("Enable Host Computer Use"))}</Text>
          <Switch
            value={Boolean(snapshot?.enabled)}
            disabled={!canManage || !snapshot?.supported}
            onValueChange={(enabled) => {
              void runAction({
                environmentId,
                input: {
                  _tag: "setSettings",
                  enabled,
                  allowScreenCapture: enabled ? snapshot?.allowScreenCapture : false,
                  allowInputControl: enabled ? snapshot?.allowInputControl : false,
                },
              }).then((res) => {
                if (res._tag !== "Success") reportOpenBotFailure(m(msg("Host Computer Use")), res);
              });
            }}
          />
        </View>
        <Text className="text-xs text-foreground-muted">
          {m(
            msg(
              "Allow bots to inspect host windows, capture screenshots, or automate desktop apps.",
            ),
          )}
        </Text>
      </View>
    </SettingsSection>
  );
}
