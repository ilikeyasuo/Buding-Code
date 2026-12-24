import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { tableDetails, tableMessages as labels } from "@t3tools/shared/openbotTables";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Props = { environmentId: EnvironmentId; bots: readonly OpenBotBot[] };
export function BotSharedTables(props: Props) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <GroupedSection title={m(labels.title)}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <TableRows {...props} /> : null}
      </View>
    </GroupedSection>
  );
}
function TableRows({ environmentId, bots }: Props) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.openbotSharedTables({ environmentId, input: {} }));
  const canDelete = useAtomValue(
    serverEnvironment.deleteOpenBotSharedTable.permissionAtom(environmentId),
  );
  const theme = useTheme();
  const confirm = async (name: string) => {
    if (
      !(await confirmAlert({
        title: name,
        message: m(labels.confirm),
        confirmTitle: m(msg("Delete")),
        destructive: true,
      }))
    )
      return;
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.deleteOpenBotSharedTable,
      { environmentId, input: { name } },
    );
    reportOpenBotFailure(m(labels.title), result, m);
  };

  if (AsyncResult.isFailure(result))
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(labels.failed)}
      </Text>
    );
  if (!AsyncResult.isSuccess(result))
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
  return (
    <>
      <Text color={theme.secondary} fontSize={13}>
        {m(labels.note)}
      </Text>
      {!result.value.length ? (
        <Text color={theme.foreground} fontSize={15}>
          {m(labels.empty)}
        </Text>
      ) : null}
      {result.value.map((table) => (
        <View layout={{ flexDirection: "row", gap: 8, alignItems: "center" }} key={table.name}>
          <View layout={{ flex: 1, gap: 3 }}>
            <Text color={theme.foreground} fontSize={15}>
              {table.name}
            </Text>
            <Text color={theme.secondary} fontSize={13}>
              {tableDetails(table, bots, m)}
            </Text>
          </View>
          {canDelete ? (
            <Button
              compact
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
