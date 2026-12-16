import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export function BotTransfer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const [summary, setSummary] = useState<{
    bots: number;
    channels: number;
    workflows: number;
  } | null>(null);

  return (
    <GroupedSection title={m(msg("Instance Transfer"))}>
      <View layout={{ gap: 8, padding: 16 }}>
        <Text color={theme.secondary} fontSize={12}>
          {m(
            msg(
              "Inspect exportable bots, channels, and workflows. Use desktop or web to download or restore full instance ZIP archives.",
            ),
          )}
        </Text>
        <Button
          compact
          tone="secondary"
          disabled={!canTransfer}
          label={m(msg("Inspect instance"))}
          onPress={() => {
            void runAtomCommand(appAtomRegistry, serverEnvironment.openbotTransfer, {
              environmentId,
              input: { _tag: "summary" },
            }).then((res) => {
              if (res._tag === "Success" && res.value._tag === "summary") {
                setSummary({
                  bots: res.value.agents.length,
                  channels: res.value.channelCount,
                  workflows: res.value.workflowCount,
                });
              } else if (res._tag !== "Success") {
                reportOpenBotFailure(m(msg("Instance Transfer")), res, m);
              }
            });
          }}
        />
        {summary ? (
          <Text color={theme.foreground} fontSize={12}>
            {`${summary.bots} · ${summary.channels} · ${summary.workflows}`}
          </Text>
        ) : null}
      </View>
    </GroupedSection>
  );
}
