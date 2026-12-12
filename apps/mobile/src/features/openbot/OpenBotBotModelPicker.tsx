import { useAtomValue } from "@effect/atom-react";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import {
  DEFAULT_RUNTIME_MODE,
  type EnvironmentId,
  type ModelSelection,
  type OpenBotBackupModels,
  type OpenBotBot,
  type RuntimeMode,
} from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";

import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";

/** What the bot editor changed and has not saved: its model, permissions and backups. */
export interface BotRuntimePicks {
  readonly selection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly backups?: OpenBotBackupModels;
}

const botRuntimePicksAtom = Atom.make<Readonly<Record<string, BotRuntimePicks>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:openbot-bot-runtime-picks"),
);

export const botEditorKey = (environmentId: EnvironmentId, botId: string | null) =>
  `${environmentId}:${botId ?? "new"}`;

export function setBotRuntimePicks(key: string, patch: BotRuntimePicks) {
  const current = appAtomRegistry.get(botRuntimePicksAtom);
  appAtomRegistry.set(botRuntimePicksAtom, { ...current, [key]: { ...current[key], ...patch } });
}

export function clearBotRuntimePicks(key: string) {
  const { [key]: _cleared, ...rest } = appAtomRegistry.get(botRuntimePicksAtom);
  appAtomRegistry.set(botRuntimePicksAtom, rest);
}

const sameModel = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId && left.model === right.model;

/** The bot's model, permissions and backups as the editor shows them: picks over saved values. */
export function useBotRuntime(environmentId: EnvironmentId, bot: OpenBotBot | null) {
  const key = botEditorKey(environmentId, bot?.id ?? null);
  const picks = useAtomValue(botRuntimePicksAtom)[key] ?? {};
  const selection = picks.selection ?? bot?.modelSelection ?? null;
  const runtimeMode = picks.runtimeMode ?? bot?.runtimeMode ?? DEFAULT_RUNTIME_MODE;
  const backups = picks.backups ?? bot?.backupModels ?? { automatic: true, order: [] };
  return {
    key,
    selection,
    runtimeMode,
    backups,
    modelChanged: picks.selection !== undefined,
    modeChanged: picks.runtimeMode !== undefined && picks.runtimeMode !== bot?.runtimeMode,
    backupsChanged: picks.backups !== undefined,
    setRuntimeMode: (mode: RuntimeMode) => setBotRuntimePicks(key, { runtimeMode: mode }),
    setBackups: (next: OpenBotBackupModels) => setBotRuntimePicks(key, { backups: next }),
  };
}

export interface OpenBotBotModelParams {
  readonly environmentId: EnvironmentId;
  readonly botId: string | null;
  /** The bot's own model, or a backup to add after the others. */
  readonly purpose: "model" | "backup";
}

export function OpenBotBotModelPickerRouteScreen() {
  const navigation = useNavigation();
  const route =
    useRoute<RouteProp<Record<string, OpenBotBotModelParams>, "SettingsOpenBotBotModel">>();
  const { environmentId, botId, purpose } = route.params;
  const bots =
    AsyncResult.getOrElse(
      useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      () => null,
    )?.bots ?? [];
  const bot = botId === null ? null : (bots.find((entry) => entry.id === botId) ?? null);
  const runtime = useBotRuntime(environmentId, bot);
  const config = useEnvironmentServerConfig(environmentId);
  const own = runtime.selection;
  const selectedModel = purpose === "model" ? own : null;
  const projectId = bot?.projectId ?? null;
  const models = buildModelOptions(config, selectedModel, undefined, projectId).filter(
    (option) =>
      purpose === "model" ||
      // A backup runs on another provider than the bot's own model, as OpenBot requires.
      (option.selection.instanceId !== own?.instanceId &&
        !runtime.backups.order.some((choice) => sameModel(choice, option.selection))),
  );
  const selectedOption = models.find(
    (option) => selectedModel !== null && sameModel(option.selection, selectedModel),
  );
  const optionDescriptors = resolveProviderOptionDescriptors({
    capabilities: selectedOption?.capabilities,
    selections: selectedModel?.options,
  });

  return (
    <ThreadSettingsPickerScreen
      environmentId={environmentId}
      projectId={projectId}
      cwd={bot?.workspacePath ?? null}
      providerGroups={groupByProvider(models)}
      selectedModel={selectedModel}
      prompt=""
      onPromptChange={() => undefined}
      onSelectModel={(option) => {
        if (purpose === "model") {
          setBotRuntimePicks(runtime.key, { selection: option.selection });
          return;
        }
        runtime.setBackups({
          ...runtime.backups,
          order: [...runtime.backups.order, option.selection],
        });
        navigation.goBack();
      }}
      optionDescriptors={optionDescriptors}
      onUpdateOptionSelections={(options) => {
        if (purpose === "model" && own)
          setBotRuntimePicks(runtime.key, { selection: { ...own, options } });
      }}
      runtimeMode={runtime.runtimeMode}
      onUpdateRuntimeMode={runtime.setRuntimeMode}
      onClose={() => navigation.goBack()}
    />
  );
}
