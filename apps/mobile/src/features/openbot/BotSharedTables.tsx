import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { tableDetails, tableMessages as labels } from "@t3tools/shared/openbotTables";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

type Props = { environmentId: EnvironmentId; bots: readonly OpenBotBot[] };
export function BotSharedTables(props: Props) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(labels.title)}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <TableRows {...props} /> : null}
      </View>
    </SettingsSection>
  );
}
function TableRows({ environmentId, bots }: Props) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.openbotSharedTables({ environmentId, input: {} }));
  const canDelete = useAtomValue(
    serverEnvironment.deleteOpenBotSharedTable.permissionAtom(environmentId),
  );
  const remove = useAtomCommand(serverEnvironment.deleteOpenBotSharedTable);
  const confirm = (name: string) =>
    Dialog.confirm({
      title: name,
      message: m(labels.confirm),
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => void remove({ environmentId, input: { name } }),
    });

  if (AsyncResult.isFailure(result))
    return <Text className="text-xs text-foreground-muted">{m(labels.failed)}</Text>;
  if (!AsyncResult.isSuccess(result))
    return <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>;
  return (
    <>
      <Text className="text-xs text-foreground-muted">{m(labels.note)}</Text>
      {!result.value.length ? (
        <Text className="text-sm text-foreground">{m(labels.empty)}</Text>
      ) : null}
      {result.value.map((table) => (
        <View className="flex-row items-center gap-2" key={table.name}>
          <View className="flex-1 gap-1">
            <Text className="text-sm text-foreground">{table.name}</Text>
            <Text className="text-xs text-foreground-muted">{tableDetails(table, bots, m)}</Text>
          </View>
          {canDelete ? (
            <Button
              size="compact"
              tone="danger"
              label={m(msg("Delete"))}
              onPress={() => void confirm(table.name)}
            />
          ) : null}
        </View>
      ))}
    </>
  );
}
