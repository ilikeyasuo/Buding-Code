import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotSharedTable } from "@t3tools/contracts/openbotChannels";
import { msg, type M } from "gt-i18n";

export const tableMessages = {
  title: msg("Shared tables"),
  note: msg("All bots in this environment can read and edit these records."),
  empty: msg("No shared tables yet."),
  failed: msg("Could not load shared tables."),
  confirm: msg("Delete this table for all bots? Its records cannot be recovered."),
};

export function tableDetails(table: OpenBotSharedTable, bots: readonly OpenBotBot[], m: M) {
  const owner =
    table.ownerAgentId == null
      ? m(msg("Created outside OpenBot"))
      : (bots.find((bot) => bot.id == table.ownerAgentId)?.name ?? m(msg("Removed bot")));
  const count =
    table.rowCount == null ? m(msg("Not counted")) : m(msg`Rows: ${{ count: table.rowCount }}`);
  return owner + " · " + count;
}
