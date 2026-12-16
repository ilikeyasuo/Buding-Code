import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentScope } from "../../state/session";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  AuthSettingsWriteScope,
  OPENBOT_SKILL_LEARNING_MODES,
  OPENBOT_POOL_STRATEGIES,
  openBotAccountGroups,
  type ServerSettingsPatch,
  OPENBOT_MEMORY_REVIEW_INTERVALS,
  type EnvironmentId,
  type OpenBotBot,
} from "@t3tools/contracts";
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

import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import BotPanelSettings from "../desktop/bots/BotPanelSettings";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import type { OpenBotMarketLink } from "@t3tools/shared/openbotLinks";
import { BotImport } from "./BotImport";
import { BotMarketplace } from "./BotMarketplace";
import { BotVaultPanel } from "../sidebar/BotVault";
import { BotCrmPanel } from "../sidebar/BotCrm";
import { BotIntegrationsPanel } from "../sidebar/BotIntegrations";
import { BotEmailPanel } from "../sidebar/BotEmail";
import { BotTransferPanel } from "./BotTransfer";
import { BotComputerUsePanel } from "./BotComputerUse";
import { BotExtensionsPanel } from "./BotExtensions";
import { openBotDialog, useRemoveBot } from "../BotDialog";
import { openBotMemoriesDialog } from "./BotMemoriesDialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

export function BotsSettingsPanel({
  preview = null,
}: {
  readonly preview?: OpenBotMarketLink | null;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <EnvironmentBots
            key={environment.environmentId}
            environment={environment}
            preview={preview}
          />
          <SettingsSection
            title={gt`Vault`}
            description={
              <T>Encrypted logins, cards, contacts, API keys, and Bitwarden connection.</T>
            }
          >
            <div className="p-4">
              <BotVaultPanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`CRM`}
            description={<T>Customers, plans, payments, Stripe sync, and bot proposals.</T>}
          >
            <div className="p-4">
              <BotCrmPanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`Connectors & External Channels`}
            description={
              <T>GitHub workflow integration and Telegram, Discord, Slack, and WhatsApp bots.</T>
            }
          >
            <div className="p-4">
              <BotIntegrationsPanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`Email Center`}
            description={
              <T>
                Connect IMAP/SMTP mailboxes, sync folders, organize tags and rules, and manage
                templates.
              </T>
            }
          >
            <div className="p-4">
              <BotEmailPanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`Instance Transfer`}
            description={
              <T>
                Export or restore a complete OpenBot instance archive including bots, workspace
                files, memories, routines, channels, and workflows.
              </T>
            }
          >
            <div className="p-4">
              <BotTransferPanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`Host Computer Use`}
            description={
              <T>
                Optionally allow bots to inspect host windows, capture screenshots, or automate
                desktop applications.
              </T>
            }
          >
            <div className="p-4">
              <BotComputerUsePanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`Extensions & Platform`}
            description={
              <T>
                Manage plugins, hosted sites, NEAR wallet signing, remote desktop streaming,
                background processes, and organizations.
              </T>
            }
          >
            <div className="p-4">
              <BotExtensionsPanel environmentId={environment.environmentId} />
            </div>
          </SettingsSection>
        </>
      ) : (
        <SettingsSection {...setting("bots")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to manage its bots.</T>
          </p>
        </SettingsSection>
      )}
      {window.desktopBridge?.botPanels && (
        <BotPanelSettings environmentId={environment?.environmentId} />
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentBots({
  environment,
  preview,
}: {
  readonly environment: EnvironmentPresentation;
  readonly preview: OpenBotMarketLink | null;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const environmentId = environment.environmentId;
  const query = useEnvironmentQuery(
    serverEnvironment.openbotBotsLive({ environmentId, input: {} }),
    messages,
  );
  const canOperate = useAtomValue(serverEnvironment.createOpenBotBot.permissionAtom(environmentId));
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const interval = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotMemoryReviewInterval,
  );
  const learning = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotSkillLearning,
  );
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const poolSettings = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotAccountPools,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const pools = poolSettings && providers ? openBotAccountGroups(providers, poolSettings) : [];
  const savePool = (patch: ServerSettingsPatch) => void update({ environmentId, input: { patch } });
  const restoreBot = useAtomCommand(serverEnvironment.restoreOpenBotBot);
  const { open } = useBotDirectMessages();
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
      {preview ? (
        <BotMarketplace
          key={preview.link}
          environmentId={environmentId}
          botId={null}
          modelSelection={null}
          incoming={{ preview, bots, autoOpen: true }}
        />
      ) : null}
      <BotImport
        key={environmentId}
        environment={environment}
        openBot={(id) => {
          const bot = bots.find((row) => row.id == id);
          if (bot) void open(environmentId, bot);
        }}
      />
      {canConfigure &&
        pools.map((pool) => (
          <div key={pool.driver}>
            <SettingsRow
              title={gt`Account pool`}
              description={pool.driver}
              control={
                <ToggleGroup
                  aria-label={gt`Account pool`}
                  value={[pool.strategy]}
                  onValueChange={([id]) => {
                    const strategy = OPENBOT_POOL_STRATEGIES.find((item) => item == id);
                    if (strategy && strategy != pool.strategy) savePool(pool.patch(strategy));
                  }}
                >
                  {OPENBOT_POOL_STRATEGIES.map((value) => (
                    <ToggleGroupItem key={value} value={value}>
                      {value == "off"
                        ? gt`Off`
                        : value == "fillFirst"
                          ? gt`Fill first`
                          : gt`Spread`}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              }
            />
            {pool.strategy != "off" &&
              pool.accounts.map((account) => (
                <SettingsRow
                  key={account.id}
                  title={account.label}
                  control={
                    <Switch
                      aria-label={account.label}
                      checked={account.included}
                      onCheckedChange={() => savePool(account.toggle())}
                    />
                  }
                />
              ))}
          </div>
        ))}
      {canConfigure && interval != null ? (
        <SettingsRow
          title={gt`Memory review interval (turns)`}
          description={gt`Applies to all bots on this server. After three turns, an idle chat is also reviewed after 15 minutes.`}
          control={
            <ToggleGroup
              aria-label={gt`Memory review interval (turns)`}
              value={[String(interval)]}
              onValueChange={([id]) => {
                const value = OPENBOT_MEMORY_REVIEW_INTERVALS.find(
                  (choice) => String(choice) == id,
                );
                if (value != null && value != interval)
                  void update({
                    environmentId,
                    input: { patch: { openbotMemoryReviewInterval: value } },
                  });
              }}
            >
              {OPENBOT_MEMORY_REVIEW_INTERVALS.map((value) => (
                <ToggleGroupItem key={value} value={String(value)}>
                  {value == 0 ? gt`Off` : value}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />
      ) : null}
      {canConfigure && learning != null ? (
        <SettingsRow
          title={gt`Skill learning`}
          description={gt`During memory reviews, bots can learn reusable skills from private chats.`}
          control={
            <ToggleGroup
              aria-label={gt`Skill learning`}
              value={[learning]}
              onValueChange={([id]) => {
                const mode = OPENBOT_SKILL_LEARNING_MODES.find((value) => value == id);
                if (mode && mode != learning)
                  void update({ environmentId, input: { patch: { openbotSkillLearning: mode } } });
              }}
            >
              {OPENBOT_SKILL_LEARNING_MODES.map((value) => (
                <ToggleGroupItem key={value} value={value}>
                  {value == "automatic" ? gt`Automatic` : value == "ask" ? gt`Ask first` : gt`Off`}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />
      ) : null}
      {query.error !== null && query.data === null ? (
        <p className="px-4 py-3 text-sm text-destructive">{query.error}</p>
      ) : bots.length === 0 ? (
        <SettingsRow
          title={query.isPending ? gt`Loading bots…` : gt`No bots yet.`}
          description={gt`A bot has its own name, duties, model, permissions and project.`}
        />
      ) : (
        bots.map((bot) => (
          <BotRow
            key={bot.id}
            environmentId={environmentId}
            bot={bot}
            canOperate={canOperate}
            onMessage={() => void open(environmentId, bot)}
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
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly canOperate: boolean;
  readonly onMessage: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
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
          <Button size="xs" variant="ghost" onClick={onMessage}>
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
