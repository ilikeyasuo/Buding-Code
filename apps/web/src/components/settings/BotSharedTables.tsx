import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { tableDetails, tableMessages as labels } from "@t3tools/shared/openbotTables";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useMessages } from "gt-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

type Props = { environmentId: EnvironmentId; defaultExpanded?: boolean };
export function BotSharedTables(props: Props) {
  const m = useMessages();
  const [open, setOpen] = useState(props.defaultExpanded ?? false);
  return (
    <section className="grid min-w-0 gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {m(labels.title)}
      </Button>
      {open ? <TableRows {...props} /> : null}
    </section>
  );
}

function TableRows({ environmentId }: Props) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.openbotSharedTables({ environmentId, input: {} }));
  const bots =
    AsyncResult.getOrElse(
      useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      () => null,
    )?.bots ?? [];
  const canDelete = useAtomValue(
    serverEnvironment.deleteOpenBotSharedTable.permissionAtom(environmentId),
  );
  const remove = useAtomCommand(serverEnvironment.deleteOpenBotSharedTable);
  if (AsyncResult.isFailure(result)) return <p role="alert">{m(labels.failed)}</p>;
  if (!AsyncResult.isSuccess(result)) return <T>Loading…</T>;
  const confirm = async (name: string) => {
    if (await requestConfirmDialog(name + "\n" + m(labels.confirm), { variant: "destructive" }))
      await remove({ environmentId, input: { name } });
  };
  return (
    <div className="grid max-h-80 gap-2 overflow-auto rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">{m(labels.note)}</p>
      {!result.value.length ? <p>{m(labels.empty)}</p> : null}
      {result.value.map((table) => (
        <div key={table.name} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="font-medium wrap-anywhere">{table.name}</div>
            <p className="text-xs text-muted-foreground">{tableDetails(table, bots, m)}</p>
          </div>
          {canDelete ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void confirm(table.name)}
            >
              <T>Delete</T>
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
