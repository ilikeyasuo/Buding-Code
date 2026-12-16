import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export function BotComputerUse({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const state = useAtomValue(serverEnvironment.openbotComputerUse({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotComputerUseAction.permissionAtom(environmentId),
  );
  const snapshot = AsyncResult.getOrElse(state, () => null);

  return (
    <GroupedSection title={m(msg("Host Computer Use"))}>
      <View layout={{ gap: 8, padding: 16 }}>
        <View
          layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <Text color={theme.foreground} fontSize={13}>
            {m(msg("Enable Host Computer Use"))}
          </Text>
          <Button
            compact
            tone={snapshot?.enabled ? "primary" : "secondary"}
            label={snapshot?.enabled ? m(msg("On")) : m(msg("Off"))}
            disabled={!canManage || !snapshot?.supported}
            onPress={() => {
              const enabled = !snapshot?.enabled;
              void runAtomCommand(appAtomRegistry, serverEnvironment.openbotComputerUseAction, {
                environmentId,
                input: {
                  _tag: "setSettings",
                  enabled,
                  allowScreenCapture: enabled ? snapshot?.allowScreenCapture : false,
                  allowInputControl: enabled ? snapshot?.allowInputControl : false,
                },
              }).then((res) => {
                if (res._tag !== "Success")
                  reportOpenBotFailure(m(msg("Host Computer Use")), res, m);
              });
            }}
          />
        </View>
        <Text color={theme.secondary} fontSize={12}>
          {m(
            msg(
              "Allow bots to inspect host windows, capture screenshots, or automate desktop apps.",
            ),
          )}
        </Text>
      </View>
    </GroupedSection>
  );
}
