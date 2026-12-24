import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  DEFAULT_OPENBOT_MCP_SERVER_ACCESS,
  OPENBOT_MCP_SERVER_ACCESS_LEVELS,
  openbotMcpServerAccessRank,
  type OpenBotMcpServerAccess,
  type OpenBotMcpServerAccessLevel,
} from "@t3tools/contracts/openbotMcpAccess";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { SearchIcon, ShieldCheckIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";

export interface AppAccessRow {
  readonly id: string;
  readonly name: string;
}

export type MarketplaceSelectableBot = Pick<OpenBotBot, "id" | "name"> &
  Partial<Pick<OpenBotBot, "title" | "avatarUrl" | "avatarHue" | "avatarSeed">>;

const LEVEL_LABELS = {
  none: msg("No access"),
  use: msg("Can use"),
  manage: msg("Can manage"),
} as const satisfies Record<OpenBotMcpServerAccessLevel, string>;

const LEVEL_BADGE_VARIANT = {
  none: "outline",
  use: "secondary",
  manage: "success",
} as const satisfies Record<OpenBotMcpServerAccessLevel, "outline" | "secondary" | "success">;

function allowsAgent(access: OpenBotMcpServerAccess, agentId: string): boolean {
  return access.agents === null || access.agents.includes(agentId);
}

function higherLevel(
  left: OpenBotMcpServerAccessLevel,
  right: OpenBotMcpServerAccessLevel,
): OpenBotMcpServerAccessLevel {
  return openbotMcpServerAccessRank(right) > openbotMcpServerAccessRank(left) ? right : left;
}

function AccessAgentsDialog({
  environmentId,
  row,
  bots,
  access,
  busy,
  onSave,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: AppAccessRow;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly access: OpenBotMcpServerAccess;
  readonly busy: boolean;
  readonly onSave: (agents: readonly string[] | null) => Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Readonly<Record<string, boolean>>>({});

  const checkedOf = (botId: string) => draft[botId] ?? allowsAgent(access, botId);
  const unchanged = bots.every((bot) => checkedOf(bot.id) === allowsAgent(access, bot.id));
  const needle = search.trim().toLowerCase();
  const shown = needle
    ? bots.filter((bot) => `${bot.name} ${bot.title ?? ""}`.toLowerCase().includes(needle))
    : bots;
  const allShownChecked = shown.length > 0 && shown.every((bot) => checkedOf(bot.id));
  const selectedCount = bots.filter((bot) => checkedOf(bot.id)).length;

  const setMany = (targets: readonly MarketplaceSelectableBot[], next: boolean) => {
    setDraft((current) => {
      const copy: Record<string, boolean> = { ...current };
      for (const target of targets) copy[target.id] = next;
      return copy;
    });
  };

  const handleSave = async () => {
    const shownIds = new Set(bots.map((bot) => bot.id));
    const enabledIds = bots.filter((bot) => checkedOf(bot.id)).map((bot) => bot.id);
    const kept = (access.agents ?? []).filter((agentId) => !shownIds.has(agentId));
    const nextAgents = enabledIds.length === bots.length ? null : [...kept, ...enabledIds];
    await onSave(nextAgents);
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{row.name}</DialogTitle>
          <DialogDescription>
            <T>
              Choose which bots can access <Var>{row.name}</Var>.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {bots.length > 4 ? (
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={search}
                  disabled={busy}
                  aria-label={gt`Search bots`}
                  placeholder={gt`Search bots…`}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
            ) : null}

            {shown.length > 1 ? (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                <span className="flex items-center gap-2 font-medium">
                  <Checkbox
                    checked={allShownChecked}
                    disabled={busy}
                    onCheckedChange={(checked) => setMany(shown, checked === true)}
                  />
                  <span>
                    {needle ? (
                      <T>
                        Select all matches (<Var>{shown.length}</Var>)
                      </T>
                    ) : (
                      <T>
                        Select all bots (<Var>{bots.length}</Var>)
                      </T>
                    )}
                  </span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {selectedCount}/{bots.length}
                </span>
              </label>
            ) : null}

            {shown.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                <T>No bots match your search.</T>
              </p>
            ) : (
              <ul
                aria-label={gt`Bots with access to ${{ name: row.name }}`}
                className="max-h-64 divide-y overflow-y-auto rounded-lg border"
              >
                {shown.map((bot) => {
                  const isChecked = checkedOf(bot.id);
                  return (
                    <li key={bot.id}>
                      <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-accent/40">
                        <Checkbox
                          checked={isChecked}
                          disabled={busy}
                          onCheckedChange={(checked) => setMany([bot], checked === true)}
                        />
                        <MemberAvatar
                          id={bot.id}
                          name={bot.name}
                          environmentId={environmentId}
                          avatarUrl={bot.avatarUrl ?? null}
                          {...(bot.avatarSeed ? { avatarSeed: bot.avatarSeed } : {})}
                          avatarHue={bot.avatarHue ?? null}
                          className="size-5 shrink-0"
                        />
                        <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                        {bot.title?.trim() ? (
                          <Badge variant="outline" size="sm">
                            {bot.title.trim()}
                          </Badge>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="button" disabled={busy || unchanged} onClick={() => void handleSave()}>
            {busy ? <T>Saving…</T> : <T>Save</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AccessAgentsButton({
  environmentId,
  row,
  bots,
  access,
  disabled,
  busy,
  onSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: AppAccessRow;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly access: OpenBotMcpServerAccess;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onSave: (agents: readonly string[] | null) => Promise<void>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const allowedBots = bots.filter((bot) => allowsAgent(access, bot.id));
  const summary =
    bots.length === 0
      ? gt`No bots`
      : access.agents === null || allowedBots.length === bots.length
        ? gt`All bots`
        : allowedBots.length === 0
          ? gt`No bots`
          : gt`${{ checked: allowedBots.length }} of ${{ total: bots.length }}`;

  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled || busy || bots.length === 0}
        aria-label={gt`Choose bots for ${{ name: row.name }} (${{ summary }})`}
        onClick={() => setOpen(true)}
      >
        {allowedBots.length > 0 ? (
          <span className="flex items-center -space-x-1" aria-hidden>
            {allowedBots.slice(0, 3).map((bot) => (
              <MemberAvatar
                key={bot.id}
                id={bot.id}
                name={bot.name}
                environmentId={environmentId}
                avatarUrl={bot.avatarUrl ?? null}
                {...(bot.avatarSeed ? { avatarSeed: bot.avatarSeed } : {})}
                avatarHue={bot.avatarHue ?? null}
                className="size-4 ring-1 ring-background"
              />
            ))}
          </span>
        ) : null}
        <span>{summary}</span>
      </Button>
      {open ? (
        <AccessAgentsDialog
          environmentId={environmentId}
          row={row}
          bots={bots}
          access={access}
          busy={busy}
          onSave={onSave}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function AccessLevelSelect({
  label,
  level,
  everyone,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly level: OpenBotMcpServerAccessLevel;
  readonly everyone?: OpenBotMcpServerAccessLevel | undefined;
  readonly disabled: boolean;
  readonly onChange: (level: OpenBotMcpServerAccessLevel) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const fromEveryone = everyone !== undefined && everyone !== "none" && level === everyone;
  const isBelowEveryone = (option: OpenBotMcpServerAccessLevel) =>
    everyone !== undefined &&
    openbotMcpServerAccessRank(option) < openbotMcpServerAccessRank(everyone);

  return (
    <Select
      value={level}
      disabled={disabled}
      onValueChange={(value) => {
        if (
          value &&
          (value === "none" || value === "use" || value === "manage") &&
          value !== level &&
          !isBelowEveryone(value)
        ) {
          onChange(value);
        }
      }}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue>
          {(value: string) => {
            const resolved =
              value === "none" || value === "use" || value === "manage"
                ? m(LEVEL_LABELS[value])
                : value;
            return fromEveryone ? gt`${{ level: resolved }} · Everyone` : resolved;
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end">
        {OPENBOT_MCP_SERVER_ACCESS_LEVELS.map((option) => (
          <SelectItem key={option} value={option} disabled={isBelowEveryone(option)}>
            {m(LEVEL_LABELS[option])}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function AppAccessSections({
  environmentId,
  bots,
  rows,
  name,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly rows: readonly AppAccessRow[];
  readonly name: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const mcpStateResult = useAtomValue(
    serverEnvironment.openbotMcpAccess({ environmentId, input: {} }),
  );
  const accessResult = useAtomValue(serverEnvironment.openbotAccess({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotMcpAccessAction.permissionAtom(environmentId),
  );
  const runMcpAction = useAtomCommand(serverEnvironment.openbotMcpAccessAction, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);

  if (rows.length === 0) return null;

  const mcpState = AsyncResult.getOrElse(mcpStateResult, () => null);
  const serverAccess = mcpState?.serverAccess ?? null;
  const roles = AsyncResult.getOrElse(accessResult, () => null)?.roles ?? [];

  const entryOf = (id: string): OpenBotMcpServerAccess =>
    serverAccess?.servers?.[id] ?? DEFAULT_OPENBOT_MCP_SERVER_ACCESS;

  const entries = rows.map((row) => entryOf(row.id));
  const everyoneLevel = entries
    .map((entry) => entry.everyone)
    .reduce<OpenBotMcpServerAccessLevel>(higherLevel, "none");

  const roleLevelOf = (roleId: string): OpenBotMcpServerAccessLevel =>
    entries
      .map((entry) => entry.roles[roleId] ?? "none")
      .reduce<OpenBotMcpServerAccessLevel>(higherLevel, everyoneLevel);

  const applyChanges = async (
    changes: readonly { readonly id: string; readonly access: OpenBotMcpServerAccess }[],
  ) => {
    if (!canManage || busy || changes.length === 0) return;
    setBusy(true);
    let currentRevision = serverAccess?.revision ?? 0;
    let failedError: string | null = null;
    for (const change of changes) {
      const result = await runMcpAction({
        environmentId,
        input: {
          _tag: "setServerAccess",
          mcpServerId: change.id,
          revision: currentRevision,
          access: {
            agents: change.access.agents === null ? null : [...change.access.agents],
            everyone: change.access.everyone,
            roles: { ...change.access.roles },
          },
        },
      });
      if (result._tag === "Failure") {
        failedError = formatEnvironmentQueryError(result.cause, m);
        break;
      }
      if (result.value._tag === "serverAccess") {
        currentRevision = result.value.serverAccess.revision;
      } else if (result.value.state.serverAccess) {
        currentRevision = result.value.state.serverAccess.revision;
      } else {
        currentRevision += 1;
      }
    }
    setBusy(false);
    if (failedError) {
      toastManager.add({
        type: "error",
        title: gt`Could not update access for ${{ name }}`,
        description: failedError,
      });
    } else {
      toastManager.add({
        type: "success",
        title: gt`Updated access for ${{ name }}`,
      });
    }
  };

  const handleSetAgents = (rowId: string, nextAgents: readonly string[] | null) => {
    const current = entryOf(rowId);
    return applyChanges([
      {
        id: rowId,
        access: {
          agents: nextAgents === null ? null : [...nextAgents],
          everyone: current.everyone,
          roles: { ...current.roles },
        },
      },
    ]);
  };

  const handleSetEveryone = (level: OpenBotMcpServerAccessLevel) => {
    const nextRank = openbotMcpServerAccessRank(level);
    return applyChanges(
      rows.map((row) => {
        const current = entryOf(row.id);
        const filteredRoles = Object.fromEntries(
          Object.entries(current.roles).filter(
            ([, own]) => openbotMcpServerAccessRank(own) > nextRank,
          ),
        );
        return {
          id: row.id,
          access: {
            agents: current.agents,
            everyone: level,
            roles: filteredRoles,
          },
        };
      }),
    );
  };

  const handleSetRole = (roleId: string, level: OpenBotMcpServerAccessLevel) =>
    applyChanges(
      rows.map((row) => {
        const current = entryOf(row.id);
        const remaining = Object.fromEntries(
          Object.entries(current.roles).filter(([id]) => id !== roleId),
        );
        return {
          id: row.id,
          access: {
            agents: current.agents,
            everyone: current.everyone,
            roles: level === current.everyone ? remaining : { ...remaining, [roleId]: level },
          },
        };
      }),
    );

  return (
    <div className="space-y-3">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            <T>Bot access</T>
          </h4>
          {bots.length > 0 ? (
            <span className="text-2xs text-muted-foreground">
              {gt`${plural(
                { count: bots.length },
                {
                  one: part`${{ count: bots.length }} bot on server`,
                  other: part`${{ count: bots.length }} bots on server`,
                },
              )}`}
            </span>
          ) : null}
        </div>
        <div className="divide-y rounded-lg border bg-card">
          {rows.map((row) => {
            const access = entryOf(row.id);
            const myLevel = serverAccess?.mine?.[row.id];
            return (
              <div
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      <T>
                        Bots with access to <Var>{row.name}</Var>
                      </T>
                    </span>
                    {myLevel ? (
                      <Badge variant={LEVEL_BADGE_VARIANT[myLevel]} size="sm">
                        {m(LEVEL_LABELS[myLevel])}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                <AccessAgentsButton
                  environmentId={environmentId}
                  row={row}
                  bots={bots}
                  access={access}
                  disabled={!canManage}
                  busy={busy}
                  onSave={(nextAgents) => handleSetAgents(row.id, nextAgents)}
                />
              </div>
            );
          })}
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            <T>Member &amp; role access</T>
          </h4>
          {!canManage ? (
            <Badge variant="outline" size="sm">
              <T>Read only</T>
            </Badge>
          ) : null}
        </div>
        <div className="divide-y rounded-lg border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <UsersRoundIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>
                <T>Everyone</T>
              </span>
            </div>
            <AccessLevelSelect
              label={gt`Access level for Everyone on ${{ name }}`}
              level={everyoneLevel}
              disabled={!canManage || busy}
              onChange={(level) => void handleSetEveryone(level)}
            />
          </div>
          {roles.map((role) => (
            <div
              key={role.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span className="truncate">{role.name}</span>
              </div>
              <AccessLevelSelect
                label={gt`Access level for ${{ role: role.name }} on ${{ name }}`}
                level={roleLevelOf(role.id)}
                everyone={everyoneLevel}
                disabled={!canManage || busy}
                onChange={(level) => void handleSetRole(role.id, level)}
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
