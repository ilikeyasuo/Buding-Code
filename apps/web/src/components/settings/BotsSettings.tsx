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
import { BotArchivedThreadsPanel } from "../sidebar/BotArchivedThreads";
import { BotFollowUpsPanel } from "../sidebar/BotFollowUps";
import BotPanelSettings from "../desktop/bots/BotPanelSettings";
import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { useEffect, useState } from "react";
import { openBotMarketLink, type OpenBotMarketLink } from "@t3tools/shared/openbotLinks";
import { subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import { BotImport } from "./BotImport";
import { BotMarketplace } from "./BotMarketplace";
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
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const [queuedPreview, setQueuedPreview] = useState<OpenBotMarketLink | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to queued openbot:// agent-template or marketplace deep links from the external OS deep-link store.
  useEffect(() => {
    const handleMarketUrl = (url: string) => {
      const parsed = openBotMarketLink(url);
      if (parsed) setQueuedPreview(parsed);
    };
    const unsubTemplate = subscribeOpenBotDeepLink("agent-template", (entry) =>
      handleMarketUrl(entry.url),
    );
    const unsubMarketplace = subscribeOpenBotDeepLink("marketplace", (entry) =>
      handleMarketUrl(entry.url),
    );
    return () => {
      unsubTemplate();
      unsubMarketplace();
    };
  }, []);

  const effectivePreview = preview ?? queuedPreview;
  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <EnvironmentBots
            key={environment.environmentId}
            environment={environment}
            preview={effectivePreview}
          />
          <SettingsSection
            {...setting("follow-ups")}
            description={
              <T>
                Review commitments, watched pull requests, proactive assistance offers, and
                follow-up preferences.
              </T>
            }
          >
            <div className="p-4">
              <BotFollowUpsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <SettingsSection
            {...setting("bot-archived-threads")}
            description={
              <T>
                Configure idle thread auto-archiving, run manual sweeps, and restore or delete
                archived bot threads.
              </T>
            }
          >
            <div className="p-4">
              <BotArchivedThreadsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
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
      <BotPanelSettings environmentId={environment?.environmentId} />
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
  const commitCoAuthor = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotCommitCoAuthor,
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
      {canConfigure && commitCoAuthor != null ? (
        <SettingsRow
          title={gt`Git commit co-author`}
          description={gt`Add a Co-authored-by trailer when bots author git commits on this server.`}
          control={
            <Switch
              aria-label={gt`Git commit co-author`}
              checked={commitCoAuthor}
              onCheckedChange={(checked) =>
                void update({
                  environmentId,
                  input: { patch: { openbotCommitCoAuthor: Boolean(checked) } },
                })
              }
            />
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
