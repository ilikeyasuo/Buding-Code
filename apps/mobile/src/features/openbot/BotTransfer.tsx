import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

export function BotTransfer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const canTransfer = useAtomValue(serverEnvironment.openbotTransfer.permissionAtom(environmentId));
  const runTransfer = useAtomCommand(serverEnvironment.openbotTransfer, { reportFailure: false });
  const [summary, setSummary] = useState<{
    bots: number;
    channels: number;
    workflows: number;
  } | null>(null);

  return (
    <SettingsSection title={m(msg("Instance Transfer"))}>
      <View className="gap-2 px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          {m(
            msg(
              "Inspect exportable bots, channels, and workflows. Use desktop or web to download or restore full instance ZIP archives.",
            ),
          )}
        </Text>
        <Button
          size="compact"
          tone="secondary"
          disabled={!canTransfer}
          label={m(msg("Inspect instance"))}
          onPress={() => {
            void runTransfer({ environmentId, input: { _tag: "summary" } }).then((res) => {
              if (res._tag === "Success" && res.value._tag === "summary") {
                setSummary({
                  bots: res.value.agents.length,
                  channels: res.value.channelCount,
                  workflows: res.value.workflowCount,
                });
              } else if (res._tag !== "Success") {
                reportOpenBotFailure(m(msg("Instance Transfer")), res);
              }
            });
          }}
        />
        {summary ? (
          <Text className="text-xs text-foreground">
            {`${summary.bots} · ${summary.channels} · ${summary.workflows}`}
          </Text>
        ) : null}
      </View>
    </SettingsSection>
  );
}
