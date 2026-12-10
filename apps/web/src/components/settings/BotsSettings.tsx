import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OpenBotBot } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  BrainIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { openBotDialog, useRemoveBot } from "../BotDialog";
import { openBotMemoriesDialog } from "./BotMemoriesDialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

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
  const bots = query.data?.bots ?? [];
  const removed = query.data?.removed ?? [];
  return (
    <SettingsSection
      {...setting("bots")}
      headerAction={
        canOperate ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => openBotDialog({ kind: "create", environmentId })}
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
          description={gt`A bot has its own name, duties, model, permissions and project.`}
        />
      ) : (
        bots.map((bot) => (
          <BotRow key={bot.id} environmentId={environmentId} bot={bot} canOperate={canOperate} />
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
          description={gt`Removed. Its project, duties and threads are kept.`}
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
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const handleNewThread = useNewThreadHandler();
  const removeBot = useRemoveBot();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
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
            disabled={!canOperate}
            onClick={() => openBotMemoriesDialog({ environmentId, bot })}
          >
            <BrainIcon className="size-3" aria-hidden />
            <T>Memories</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!canOperate}
            onClick={() => openBotDialog({ kind: "edit", environmentId, bot })}
          >
            <PencilIcon className="size-3" aria-hidden />
            <T context="verb, change the bot's name, title, model, permissions or duties">Edit</T>
          </Button>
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
              <MenuItem onClick={() => void removeBot(environmentId, bot)}>
                <Trash2Icon />
                <T context="verb, remove the bot">Remove</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      }
    ></SettingsRow>
  );
}
