import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  OPENBOT_INSTRUCTIONS_MAX_LENGTH,
  type OpenBotBot,
  OpenBotBotError,
  type OpenBotInstructions,
  type ProjectId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { openBotNamePalette } from "../../commandPaletteBus";
import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { m } from "../../i18n/messages";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsProjectGroups } from "./useSettingsProjectGroups";

const isOpenBotBotError = Schema.is(OpenBotBotError);

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title,
    description:
      error instanceof Error
        ? (thrownErrorMessage(error, m) ?? error.message)
        : m(msg("The bot request failed.")),
  });
}

export function BotsSettingsPanel() {
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  return (
    <SettingsPageContainer>
      {connected ? (
        <EnvironmentBots key={environment.environmentId} environment={environment} />
      ) : (
        <SettingsSection {...setting("bots")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to manage its bots.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentBots({ environment }: { readonly environment: EnvironmentPresentation }) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const environmentId = environment.environmentId;
  const query = useEnvironmentQuery(
    serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    messages,
  );
  const canOperate = useAtomValue(serverEnvironment.createOpenBotBot.permissionAtom(environmentId));
  const restoreBot = useAtomCommand(serverEnvironment.restoreOpenBotBot);
  const projectGroups = useSettingsProjectGroups();
  const bots = query.data?.bots ?? [];
  const removed = query.data?.removed ?? [];
  // The project settings scope that edits a bot's model and permissions.
  const projectSettingsOf = (projectId: ProjectId) => {
    for (const group of projectGroups) {
      const member = group.memberProjects.find(
        (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
      );
      if (member) {
        return {
          project: group.projectKey,
          machine: environmentId,
          checkout: member.physicalProjectKey,
        };
      }
    }
    return null;
  };
  return (
    <SettingsSection
      {...setting("bots")}
      headerAction={
        canOperate ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => openBotNamePalette({ kind: "create", environmentId })}
          >
            <PlusIcon className="size-3" aria-hidden />
            <T>New bot</T>
          </Button>
        ) : null
      }
    >
      {query.error !== null && query.data === null ? (
        <p className="px-4 py-3 text-sm text-destructive">{query.error}</p>
      ) : bots.length === 0 ? (
        <SettingsRow
          title={query.isPending ? gt`Loading bots…` : gt`No bots yet.`}
          description={gt`A bot has its own name, rules and project. Its model and permissions are its project's settings.`}
        />
      ) : (
        bots.map((bot) => (
          <BotRow
            key={bot.id}
            environmentId={environmentId}
            bot={bot}
            canOperate={canOperate}
            projectSettings={projectSettingsOf(bot.projectId)}
          />
        ))
      )}
      {removed.map((bot) => (
        <SettingsRow
          key={bot.id}
          title={
            <span className="flex min-w-0 items-baseline gap-2 text-muted-foreground">
              <span className="min-w-0 wrap-anywhere">{bot.name}</span>
              {bot.title.length > 0 ? (
                <span className="min-w-0 truncate text-xs font-normal">{bot.title}</span>
              ) : null}
            </span>
          }
          description={gt`Removed. Its project, rules file and threads are kept.`}
          control={
            canOperate ? (
              <Button
                size="xs"
                variant="ghost"
                aria-label={gt`Restore ${{ bot: bot.name }}`}
                onClick={() => void restoreBot({ environmentId, input: { botId: bot.id } })}
              >
                <RotateCcwIcon className="size-3" aria-hidden />
                <T context="bring back a removed bot">Restore</T>
              </Button>
            ) : null
          }
        />
      ))}
    </SettingsSection>
  );
}

function BotRow({
  environmentId,
  bot,
  canOperate,
  projectSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly canOperate: boolean;
  readonly projectSettings: {
    readonly project: string;
    readonly machine: EnvironmentId;
    readonly checkout: string;
  } | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const handleNewThread = useNewThreadHandler();
  const removeBot = useAtomCommand(serverEnvironment.removeOpenBotBot);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const readInstructions = useAtomCommand(serverEnvironment.readOpenBotInstructions);
  const [rules, setRules] = useState<OpenBotInstructions | "loading" | null>(null);
  const selection = bot.modelSelection;
  const provider = selection
    ? providers.find((candidate) => candidate.instanceId === selection.instanceId)
    : undefined;
  const model = selection
    ? provider?.models.find((candidate) => candidate.slug === selection.model)
    : undefined;
  const modelName = selection
    ? model
      ? getTriggerDisplayModelName(model, provider?.driver)
      : selection.model
    : gt`No model set`;

  const toggleRules = async () => {
    if (rules !== null) {
      setRules(null);
      return;
    }
    setRules("loading");
    const result = await readInstructions({ environmentId, input: { botId: bot.id } });
    setRules(result._tag === "Success" ? result.value : null);
  };

  const remove = async () => {
    const message = `${gt`Remove ${{ bot: bot.name }}?`}\n${gt`Its project, rules file and threads stay, and you can restore it here.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await removeBot({ environmentId, input: { botId: bot.id } });
  };

  return (
    <SettingsRow
      data-testid={`bot-row-${bot.id}`}
      title={
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 wrap-anywhere">{bot.name}</span>
          {bot.title.length > 0 ? (
            <span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
              {bot.title}
            </span>
          ) : null}
        </span>
      }
      description={`${modelName} · ${messages(runtimeModeConfig[bot.runtimeMode].label)}`}
      control={
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void handleNewThread(scopeProjectRef(environmentId, bot.projectId))}
          >
            <MessageSquareIcon className="size-3" aria-hidden />
            <T context="start a direct conversation with the bot">Message</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={rules !== null}
            onClick={() => void toggleRules()}
          >
            <T>Rules</T>
          </Button>
          {projectSettings ? (
            <Button
              size="xs"
              variant="ghost"
              render={<Link to="/settings/threads" search={projectSettings} />}
            >
              <T>Model & permissions</T>
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={!canOperate}
                  aria-label={gt`Actions for ${{ bot: bot.name }}`}
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                onClick={() =>
                  openBotNamePalette({
                    kind: "name",
                    environmentId,
                    botId: bot.id,
                    botName: bot.name,
                    value: bot.name,
                  })
                }
              >
                <PencilIcon />
                <T>Rename</T>
              </MenuItem>
              <MenuItem
                onClick={() =>
                  openBotNamePalette({
                    kind: "title",
                    environmentId,
                    botId: bot.id,
                    botName: bot.name,
                    value: bot.title,
                  })
                }
              >
                <TagIcon />
                <T>Change title</T>
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => void remove()}>
                <Trash2Icon />
                <T context="verb, remove the bot">Remove</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      }
    >
      {rules === "loading" ? (
        <p className="pt-2 text-xs text-muted-foreground">
          <T>Loading rules…</T>
        </p>
      ) : rules !== null ? (
        <BotRulesEditor
          environmentId={environmentId}
          bot={bot}
          initial={rules}
          canOperate={canOperate}
        />
      ) : null}
    </SettingsRow>
  );
}

function BotRulesEditor({
  environmentId,
  bot,
  initial,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly initial: OpenBotInstructions;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const readInstructions = useAtomCommand(serverEnvironment.readOpenBotInstructions);
  const saveInstructions = useAtomCommand(serverEnvironment.saveOpenBotInstructions, {
    reportFailure: false,
  });
  const [loaded, setLoaded] = useState(initial);
  const [draft, setDraft] = useState(initial.text);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    setBusy(true);
    const result = await readInstructions({ environmentId, input: { botId: bot.id } });
    setBusy(false);
    if (result._tag !== "Success") return;
    setLoaded(result.value);
    setDraft(result.value.text);
    setStale(false);
  };
  const save = async () => {
    setBusy(true);
    const result = await saveInstructions({
      environmentId,
      input: { botId: bot.id, text: draft, expected: loaded.text },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setLoaded(result.value);
      setDraft(result.value.text);
      return;
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      if (isOpenBotBotError(error) && error.reason == "changed") {
        setStale(true);
        return;
      }
    }
    reportFailure(gt`Could not save the rules of ${{ bot: bot.name }}`, result);
  };

  return (
    <div className="flex flex-col gap-2 pt-2">
      <p className="text-xs text-muted-foreground">
        <T>
          <Var>{loaded.fileName}</Var> in the bot's folder. Every thread with this bot reads it.
        </T>
      </p>
      <Textarea
        aria-label={gt`Rules of ${{ bot: bot.name }}`}
        value={draft}
        maxLength={OPENBOT_INSTRUCTIONS_MAX_LENGTH}
        readOnly={!canOperate}
        rows={12}
        onChange={(event) => setDraft(event.target.value)}
      />
      {stale ? (
        <p role="alert" className="text-xs text-destructive">
          <T>
            The rules changed on disk after you opened them. Reload to see the new version; your
            edits here will be replaced.
          </T>
        </p>
      ) : null}
      {canOperate ? (
        <div className="flex justify-end gap-2">
          {stale ? (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void reload()}>
              <T>Reload</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            disabled={busy || stale || draft === loaded.text}
            onClick={() => void save()}
          >
            <T>Save rules</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
