import { useAtomValue } from "@effect/atom-react";
import {
  openBotDirectThreads,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  StackActions,
  useNavigation,
  usePreventRemove,
  useRoute,
  type RouteProp,
} from "@react-navigation/native";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_BACKUP_MODEL_LIMIT,
  OPENBOT_BOT_NAME_MAX_LENGTH,
  OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL,
  OPENBOT_INSTRUCTIONS_MAX_LENGTH,
  OPENBOT_TASK_LIMITS,
  openBotAccountGroups,
  type OpenBotAgentMemoryMode,
  type OpenBotBackupModels,
  type OpenBotBot,
  type OpenBotBotMemoryInclusion,
  type OpenBotGithubSkills,
  type OpenBotProfileDraft,
  type OpenBotRunSettings,
} from "@t3tools/contracts/openbot";
import { OPENBOT_POOL_STRATEGIES, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { openBotCopyName, openBotSidebarFolders } from "@t3tools/shared/openbotChannelPresentation";
import {
  profileAppearance,
  profileDraft,
  profileDuties,
  type ProfileAppearance,
} from "@t3tools/shared/openbotProfile";
import {
  emptySkill,
  skillDraftChange,
  skillRows,
  type SkillAction,
  type SkillDraft,
} from "@t3tools/shared/openbotSkills";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, type ScrollViewInstance, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { syncOpenBotLiveActivity } from "../agent-awareness/openbotLiveActivity";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { pendingOpenBotVoiceLaunchAtom } from "../shortcuts/openbotShortcutsRuntime";
import { useVoiceConversation, VoiceConversationBar } from "../voice-input/VoiceConversation";
import { BotContextControls } from "./BotContextControls";
import { BotMarketplace } from "./BotMarketplace";
import { BotRoutineFeed } from "./BotRoutineFeed";
import { BotRoutineFlows } from "./BotRoutineFlows";
import { BotSharedTables } from "./BotSharedTables";
import { MemberAvatar } from "./OpenBotAvatars";
import { clearBotRuntimePicks, useBotRuntime } from "./OpenBotBotModelPicker";
import { ChannelFoldersSection } from "./OpenBotChannelFolders";
import { ChannelRoutinesSection } from "./OpenBotChannelRoutines";
import {
  OpenBotContextUsageSheet,
  OpenBotMemoryChangesSheet,
  OpenBotThreadTurnThinkingSheet,
} from "./OpenBotInspectionSheets";
import { OpenBotMemoryText } from "./OpenBotMemoryText";
import { BotPictureSection } from "./OpenBotPictureEditors";
import { OpenBotShareCardButton } from "./OpenBotShareCard";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers";

export interface OpenBotBotRouteParams {
  readonly environmentId: EnvironmentId;
  readonly botId: string | null;
}

type BotSubPage =
  | "runtime"
  | "backups"
  | "pools"
  | "memories"
  | "skills"
  | "tables"
  | "routines"
  | "routineFlows"
  | "routineFeed"
  | "fileAccess"
  | "folders"
  | "concurrency"
  | "context";

export function OpenBotBotRouteScreen() {
  const route = useRoute<RouteProp<Record<string, OpenBotBotRouteParams>, "SettingsOpenBotBot">>();
  const { environmentId, botId } = route.params;
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bot =
    botId !== null
      ? (AsyncResult.getOrElse(botsResult, () => null)?.bots.find((b) => b.id === botId) ?? null)
      : null;

  return (
    <BotEditorForm
      key={`${environmentId}:${botId ?? "new"}:${bot?.name ?? ""}`}
      environmentId={environmentId}
      bot={bot}
      bots={AsyncResult.getOrElse(botsResult, () => null)?.bots ?? []}
    />
  );
}

function BotEditorForm({
  environmentId,
  bot,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot | null;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const leavingRef = useRef(false);

  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot, { reportFailure: false });
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const poolSettings = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotAccountPools,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const pools = poolSettings && providers ? openBotAccountGroups(providers, poolSettings) : [];
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canReadFilesystem = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canEditSkills = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const savePool = (patch: ServerSettingsPatch) =>
    void updateSettings({ environmentId, input: { patch } });
  const canManageRoutines = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const canManageRoutineFeed = useAtomValue(
    serverEnvironment.changeOpenBotRoutineFeed.permissionAtom(environmentId),
  );
  const canMute = useAtomValue(serverEnvironment.setOpenBotBotMuted.permissionAtom(environmentId));
  const setMuted = useAtomCommand(serverEnvironment.setOpenBotBotMuted);
  const canHide = useAtomValue(serverEnvironment.setOpenBotBotHidden.permissionAtom(environmentId));
  const setHidden = useAtomCommand(serverEnvironment.setOpenBotBotHidden);
  const removeBot = useAtomCommand(serverEnvironment.removeOpenBotBot, { reportFailure: false });
  const readInstructions = useAtomCommand(serverEnvironment.readOpenBotInstructions, {
    reportFailure: false,
  });
  const saveInstructions = useAtomCommand(serverEnvironment.saveOpenBotInstructions, {
    reportFailure: false,
  });
  const runtime = useBotRuntime(environmentId, bot);
  const runtimeKey = runtime.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unsaved model picks live in a shared atom for the picker route; leaving the editor drops them
  useEffect(() => () => clearBotRuntimePicks(runtimeKey), [runtimeKey]);

  const [subPage, setSubPage] = useState<BotSubPage | null>(null);
  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [runChanges, setRunChanges] = useState<OpenBotRunSettings>({});
  const runSettings = { ...bot, ...runChanges };
  const busyMode = runSettings.busyMessageMode ?? "default";
  const taskLimit = runSettings.taskLimit ?? "default";
  const [duties, setDuties] = useState("");
  const [loadedDuties, setLoadedDuties] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAiGenerator, setShowAiGenerator] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [appearance, setAppearance] = useState<ProfileAppearance | null>(null);
  const [preview, setPreview] = useState<OpenBotProfileDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const generate = useAtomCommand(serverEnvironment.generateOpenBotProfile, {
    reportFailure: false,
  });
  const layout = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotSidebarLayout({ environmentId, input: {} })),
    () => null,
  );
  const folders = openBotSidebarFolders(layout);
  const [sectionId, setSectionId] = useState<string | null | undefined>(undefined);
  const currentSection = bot ? (layout?.agentAssignments[bot.id] ?? null) : null;
  const folderChange = sectionId !== undefined && sectionId != currentSection ? { sectionId } : {};
  const draft = profileDraft({
    bot,
    name,
    title,
    duties,
    appearance,
    sectionId: sectionId === undefined ? currentSection : sectionId,
  });
  const portrait = preview ?? appearance;
  const [copying, setCopying] = useState(false);

  const openSubPage = (next: BotSubPage) => {
    setSubPage(next);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  usePreventRemove(subPage !== null, ({ data }) => {
    if (leavingRef.current) {
      navigation.dispatch(data.action);
      return;
    }
    setSubPage(null);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads AGENTS.md from the server when opening an existing bot editor
  useEffect(() => {
    if (!bot) return;
    let active = true;
    const load = async () => {
      const outcome = await readInstructions({ environmentId, input: { botId: bot.id } });
      if (!active || outcome._tag !== "Success") return;
      setDuties(outcome.value.text);
      setLoadedDuties(outcome.value.text);
    };
    void load();
    return () => {
      active = false;
    };
  }, [bot, environmentId, readInstructions]);

  const pickModel = (purpose: "model" | "backup") =>
    navigation.dispatch(
      StackActions.push("SettingsOpenBotBotModel", {
        environmentId,
        botId: bot?.id ?? null,
        purpose,
      }),
    );

  const generateProfile = async () => {
    if (!runtime.selection) {
      pickModel("model");
      return;
    }
    if (!prompt.trim() || generating) return;
    setGenerating(true);
    const outcome = await generate({
      environmentId,
      input: {
        modelSelection: runtime.selection,
        prompt: prompt.trim(),
        sections: folders.map(({ id, name: folderName }) => ({ id, name: folderName })),
        ...(preview || draft ? { draft: preview ?? draft } : {}),
      },
    });
    setGenerating(false);
    if (outcome._tag != "Success") {
      reportOpenBotFailure(gt`Could not generate profile`, outcome);
      return;
    }
    setPreview(outcome.value);
    setPrompt("");
  };

  const applyProfile = (profile: OpenBotProfileDraft) => {
    setSectionId(profile.sectionId);
    setAppearance(profileAppearance(profile));
    setName(profile.name);
    setTitle(profile.title);
    setDuties(profileDuties(duties, bot != null).replace(profile.description));
    setPreview(null);
    setShowAiGenerator(false);
  };

  const canSave =
    name.trim().length > 0 &&
    !saving &&
    preview === null &&
    !generating &&
    duties.length <= OPENBOT_INSTRUCTIONS_MAX_LENGTH;

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    if (bot === null) {
      const outcome = await createBot({
        environmentId,
        input: {
          name: trimmed,
          ...folderChange,
          ...appearance,
          ...runChanges,
          title: title.trim(),
          runtimeMode: runtime.runtimeMode,
          ...(runtime.selection ? { modelSelection: runtime.selection } : {}),
          duties,
        },
      }).finally(() => setSaving(false));
      if (!reportOpenBotFailure(gt`Could not create bot`, outcome)) {
        clearBotRuntimePicks(runtime.key);
        leavingRef.current = true;
        navigation.goBack();
      }
      return;
    }
    const outcome = await updateBot({
      environmentId,
      input: {
        botId: bot.id,
        ...(appearance && loadedDuties != null
          ? { reviewedRules: { expected: loadedDuties, text: duties }, avatarImage: null }
          : {}),
        ...folderChange,
        ...appearance,
        ...runChanges,
        name: trimmed,
        title: title.trim(),
        ...(runtime.modeChanged ? { runtimeMode: runtime.runtimeMode } : {}),
        ...(runtime.modelChanged && runtime.selection ? { modelSelection: runtime.selection } : {}),
        ...(runtime.backupsChanged ? { backupModels: runtime.backups } : {}),
      },
    });
    if (reportOpenBotFailure(gt`Could not update bot`, outcome)) {
      setSaving(false);
      return;
    }
    clearBotRuntimePicks(runtime.key);
    if (!appearance && loadedDuties !== null && duties !== loadedDuties) {
      const saved = await saveInstructions({
        environmentId,
        input: { botId: bot.id, text: duties, expected: loadedDuties },
      }).finally(() => setSaving(false));
      if (reportOpenBotFailure(gt`Could not save duties`, saved)) return;
    } else {
      setSaving(false);
    }
    leavingRef.current = true;
    navigation.goBack();
  };

  // OpenBot's copy takes the bot's workspace, picture, title, runtime and models.
  const handleCopy = async (source: OpenBotBot) => {
    if (copying) return;
    setCopying(true);
    const outcome = await createBot({
      environmentId,
      input: {
        name: openBotCopyName(
          source.name,
          bots.map((entry) => entry.name),
          OPENBOT_BOT_NAME_MAX_LENGTH,
        ),
        copyFromBotId: source.id,
      },
    }).finally(() => setCopying(false));
    if (reportOpenBotFailure(gt`Could not duplicate ${{ bot: source.name }}`, outcome)) return;
    if (outcome._tag === "Success") {
      leavingRef.current = true;
      navigation.dispatch(
        StackActions.replace("SettingsOpenBotBot", { environmentId, botId: outcome.value.id }),
      );
    }
  };

  const handleRemove = async (target: OpenBotBot) => {
    const outcome = await removeBot({ environmentId, input: { botId: target.id } });
    if (!reportOpenBotFailure(gt`Could not remove bot`, outcome)) {
      leavingRef.current = true;
      navigation.goBack();
    }
  };

  const runtimeModeLabel =
    runtime.runtimeMode === "approval-required"
      ? gt`Supervised`
      : runtime.runtimeMode === "auto"
        ? gt`Auto`
        : gt`Full`;

  const fileAccessLabel =
    (runSettings.access ?? "full") === "workspace" ? gt`Workspace only` : gt`Full`;

  const busyLabel =
    busyMode === "default" ? gt`Default` : busyMode === "queue" ? gt`Queue` : gt`Steer`;
  const taskLimitLabel = taskLimit === "default" ? gt`Default` : String(taskLimit);
  const concurrencySummary = `${busyLabel} · ${taskLimitLabel}`;

  const screenTitle = (() => {
    switch (subPage) {
      case "runtime":
        return gt`Runtime mode`;
      case "backups":
        return gt`Backup models`;
      case "pools":
        return gt`Account pools`;
      case "memories":
        return gt`Memories`;
      case "skills":
        return gt`Local skills`;
      case "tables":
        return gt`Shared tables`;
      case "routines":
        return gt`Routines`;
      case "routineFlows":
        return gt`Routine flows`;
      case "routineFeed":
        return gt`Routine feed`;
      case "fileAccess":
        return gt`File access`;
      case "folders":
        return gt`Folders & exclusions`;
      case "concurrency":
        return gt`When busy & concurrency`;
      case "context":
        return gt`Context & compaction`;
      case null:
        return bot ? bot.name : gt`New bot`;
    }
  })();

  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const activeBotThread = bot ? (directThreads(environmentId, bot)[0] ?? null) : null;
  const activeBotThreadStatus = activeBotThread ? resolveThreadListStatus(activeBotThread) : null;
  const startVoiceTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const botVoice = useVoiceConversation(
    environmentId,
    `${environmentId}:openbot-bot:${bot?.id ?? "new"}:`,
    async (text) => {
      if (!bot || !activeBotThread) return null;
      const messageId = MessageId.make(uuidv4());
      const res = await startVoiceTurn({
        environmentId,
        input: {
          threadId: activeBotThread.id,
          message: {
            messageId,
            role: "user",
            text,
            attachments: [],
          },
          ...(bot.modelSelection ? { modelSelection: bot.modelSelection } : {}),
          runtimeMode: bot.runtimeMode,
          interactionMode: "default",
          dispatchMode: "queue",
        },
      });
      return res._tag === "Success"
        ? {
            messageId,
            thread: environmentThreadDetails.threadAtom({
              environmentId,
              threadId: activeBotThread.id,
            }),
          }
        : null;
    },
    activeBotThread?.id,
  );
  const pendingVoiceLaunch = useAtomValue(pendingOpenBotVoiceLaunchAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fulfills pending Siri/Shortcut OpenBot voice launch for this bot
  useEffect(() => {
    if (
      !bot ||
      !pendingVoiceLaunch ||
      pendingVoiceLaunch.environmentId !== environmentId ||
      pendingVoiceLaunch.botId !== bot.id ||
      Date.now() - pendingVoiceLaunch.requestedAt > 15_000
    ) {
      return;
    }
    appAtomRegistry.set(pendingOpenBotVoiceLaunchAtom, null);
    if (activeBotThread && botVoice.available && !botVoice.open) {
      botVoice.start();
    } else if (!activeBotThread && bot.projectId) {
      navigation.dispatch(
        StackActions.push("Thread", {
          draft: {
            requestId: uuidv4(),
            environmentId: String(environmentId),
            projectId: String(bot.projectId),
            title: bot.name,
          },
        }),
      );
    }
  }, [pendingVoiceLaunch, environmentId, bot, activeBotThread, botVoice, navigation]);

  const [thinkingSheetOpen, setThinkingSheetOpen] = useState(false);
  const [memorySheetOpen, setMemorySheetOpen] = useState(false);
  const [contextSheetOpen, setContextSheetOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs active Bot DM voice session to iOS Live Activities
  useEffect(() => {
    if (!bot) return;
    if (!botVoice.open) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "voice",
        targetKind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Voice ended`,
        phase: "completed",
      });
      return;
    }
    const statusText =
      botVoice.state.phase === "starting"
        ? gt`Connecting voice…`
        : botVoice.state.phase === "speaking"
          ? gt`Speaking`
          : gt`Listening`;
    void syncOpenBotLiveActivity({
      environmentId,
      kind: "voice",
      targetKind: "bot",
      targetId: bot.id,
      targetName: bot.name,
      botName: bot.name,
      statusText,
      phase: botVoice.state.phase === "starting" ? "starting" : "running",
    });
  }, [bot, botVoice.open, botVoice.state.phase, environmentId, gt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes Bot DM thread execution status to iOS Live Activities
  useEffect(() => {
    if (!bot || !activeBotThreadStatus) return;
    if (activeBotThreadStatus === "approval") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Waiting for approval`,
        phase: "waiting_for_approval",
      });
    } else if (
      activeBotThreadStatus === "input" ||
      activeBotThreadStatus === "action" ||
      activeBotThreadStatus === "request"
    ) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Waiting for input`,
        phase: "waiting_for_input",
      });
    } else if (activeBotThreadStatus === "preparing") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Starting…`,
        phase: "starting",
      });
    } else if (activeBotThreadStatus === "working" || activeBotThreadStatus === "waiting") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Working…`,
        phase: "running",
      });
    } else if (activeBotThreadStatus === "failed" || activeBotThreadStatus === "limited") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Failed`,
        phase: "failed",
      });
    } else if (activeBotThreadStatus === "ready") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: gt`Done`,
        phase: "completed",
      });
    }
  }, [bot, activeBotThreadStatus, environmentId, gt]);

  const showSkillsRow = Boolean(bot?.workspacePath && canReadFilesystem && canEditSkills);
  const showAutomationSection = Boolean(bot);

  return (
    <SettingsScreen
      title={screenTitle}
      // Native Back pops before removal guards; a bar action lets the guard return to overview first.
      guardBack={subPage !== null}
      actions={[
        ...(bot && subPage === null
          ? [
              ...(activeBotThread
                ? [
                    {
                      accessibilityLabel: gt`Turn thinking`,
                      icon: "brain" as AppSymbolName,
                      onPress: () => setThinkingSheetOpen(true),
                    },
                  ]
                : []),
              {
                accessibilityLabel: gt`Memory changes`,
                icon: "doc.text" as AppSymbolName,
                onPress: () => setMemorySheetOpen(true),
              },
              {
                accessibilityLabel: gt`Context usage`,
                icon: "chart.bar.xaxis" as AppSymbolName,
                onPress: () => setContextSheetOpen(true),
              },
            ]
          : []),
        {
          accessibilityLabel: bot ? gt`Save bot` : gt`Create bot`,
          icon: "checkmark",
          disabled: !canSave,
          loading: saving,
          onPress: () => void handleSave(),
        },
      ]}
    >
      <ScrollView
        ref={scrollRef}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {subPage === null ? (
          <>
            {bot && botVoice.open ? <VoiceConversationBar {...botVoice} /> : null}
            <BotMarketplace
              environmentId={environmentId}
              botId={bot?.id ?? null}
              modelSelection={runtime.selection}
              onInstall={() => {
                leavingRef.current = true;
                navigation.goBack();
              }}
            />
            {bot ? (
              <>
                <BotPictureSection environmentId={environmentId} bot={bot} />
                <View className="flex-row justify-end">
                  <OpenBotShareCardButton
                    target={{
                      kind: "bot",
                      name: bot.name,
                      title: bot.title ?? "",
                      avatarHue: bot.avatarHue ?? null,
                      modelLabel: runtime.selection?.model ?? null,
                    }}
                  />
                </View>
              </>
            ) : null}

            <SettingsSection title={gt`Profile`}>
              <View className="gap-3 px-4 py-3">
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={gt`Bot name`}
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
                <TextInput
                  value={title}
                  onChangeText={setTitle}
                  placeholder={gt`Role / title (optional)`}
                  className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
                <TextInput
                  value={duties}
                  onChangeText={setDuties}
                  placeholder={gt`Duties & instructions (AGENTS.md)`}
                  multiline
                  className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
              </View>

              {!bot || loadedDuties != null ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showAiGenerator }}
                    onPress={() => setShowAiGenerator((prev) => !prev)}
                    className="flex-row items-center justify-between px-4 py-3 active:opacity-70"
                  >
                    <Text className="text-sm font-t3-medium text-primary-text">
                      {showAiGenerator ? gt`Hide AI generator` : gt`Generate profile with AI`}
                    </Text>
                    <SymbolView
                      name={showAiGenerator ? "chevron.up" : "chevron.down"}
                      size={14}
                      tintColorClassName="accent-primary-text"
                    />
                  </Pressable>
                  {showAiGenerator ? (
                    <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
                      <TextInput
                        value={prompt}
                        onChangeText={setPrompt}
                        editable={!generating}
                        className="min-h-12 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                        multiline
                        placeholder={gt`Describe the bot or a change to its profile`}
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        label={generating ? gt`Generating…` : gt`Generate profile`}
                        disabled={
                          generating ||
                          saving ||
                          !prompt.trim() ||
                          (draft != null && draft.description.length > 2000)
                        }
                        onPress={() => void generateProfile()}
                      />
                      {portrait ? (
                        <MemberAvatar
                          environmentId={environmentId}
                          bots={[{ id: portrait.avatarSeed, avatarUrl: null, ...portrait }]}
                          id={portrait.avatarSeed}
                          name={preview ? preview.name : name}
                          size={42}
                        />
                      ) : null}
                      {preview ? (
                        <View className="gap-2 rounded-xl border border-border-subtle p-3">
                          <Text className="text-sm font-t3-medium text-foreground">
                            {preview.name}
                          </Text>
                          {preview.title ? (
                            <Text className="text-xs text-foreground-muted">{preview.title}</Text>
                          ) : null}
                          <Text className="text-xs text-foreground">{preview.description}</Text>
                          {preview.sectionId ? (
                            <Text className="text-xs text-foreground-muted">
                              {folders.find((folder) => folder.id == preview.sectionId)?.path}
                            </Text>
                          ) : null}
                          <View className="flex-row gap-2">
                            <Button
                              size="compact"
                              tone="primary"
                              disabled={generating}
                              label={gt`Apply`}
                              onPress={() => applyProfile(preview)}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={generating}
                              label={gt`Discard`}
                              onPress={() => setPreview(null)}
                            />
                          </View>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : null}
            </SettingsSection>

            <SettingsSection title={gt`Model & runtime`}>
              <ListRow
                icon="brain"
                label={gt`Model`}
                detail={runtime.selection?.model ?? gt`Default model`}
                onPress={() => pickModel("model")}
              />
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="slider.horizontal.3"
                label={gt`Runtime mode`}
                detail={runtimeModeLabel}
                onPress={() => openSubPage("runtime")}
              />
              {bot && runtime.selection ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListRow
                    icon="arrow.left.arrow.right"
                    label={gt`Backup models`}
                    detail={String(runtime.backups.order.length)}
                    onPress={() => openSubPage("backups")}
                  />
                </>
              ) : null}
              {canConfigure && pools.length > 0 ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListRow
                    icon="person.2"
                    label={gt`Account pools`}
                    detail={String(pools.length)}
                    onPress={() => openSubPage("pools")}
                  />
                </>
              ) : null}
            </SettingsSection>

            {bot ? (
              <SettingsSection title={gt`Knowledge`}>
                <ListRow
                  icon="safari"
                  label={gt`Live Browser`}
                  detail={activeBotThread ? gt`Open` : gt`No active session`}
                  disabled={!activeBotThread}
                  onPress={() => {
                    if (!activeBotThread) return;
                    navigation.dispatch(
                      StackActions.push("ThreadBrowserPreview", {
                        environmentId,
                        threadId: activeBotThread.id,
                      }),
                    );
                  }}
                />
                <View className="ml-4 h-px bg-border-subtle" />
                <ListRow
                  icon="brain"
                  label={gt`Memories`}
                  onPress={() => openSubPage("memories")}
                />
                {showSkillsRow ? (
                  <>
                    <View className="ml-4 h-px bg-border-subtle" />
                    <ListRow
                      icon="wrench.and.screwdriver"
                      label={gt`Local skills`}
                      onPress={() => openSubPage("skills")}
                    />
                  </>
                ) : null}
                <View className="ml-4 h-px bg-border-subtle" />
                <ListRow
                  icon="square.grid.2x2"
                  label={gt`Shared tables`}
                  onPress={() => openSubPage("tables")}
                />
              </SettingsSection>
            ) : null}

            {showAutomationSection ? (
              <SettingsSection title={gt`Automation`}>
                {canManageRoutines ? (
                  <>
                    <ListRow
                      icon="calendar.badge.clock"
                      label={gt`Routines`}
                      onPress={() => openSubPage("routines")}
                    />
                    <View className="ml-4 h-px bg-border-subtle" />
                  </>
                ) : null}
                <ListRow
                  icon="arrow.triangle.branch"
                  label={gt`Routine flows`}
                  onPress={() => openSubPage("routineFlows")}
                />
                {canManageRoutineFeed ? (
                  <>
                    <View className="ml-4 h-px bg-border-subtle" />
                    <ListRow
                      icon="link"
                      label={gt`Routine feed`}
                      onPress={() => openSubPage("routineFeed")}
                    />
                  </>
                ) : null}
              </SettingsSection>
            ) : null}

            <SettingsSection title={gt`Access & workspace`}>
              <ListRow
                icon="folder"
                label={gt`File access`}
                detail={fileAccessLabel}
                onPress={() => openSubPage("fileAccess")}
              />
              {bot ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListRow
                    icon="folder.badge.plus"
                    label={gt`Folders & exclusions`}
                    onPress={() => openSubPage("folders")}
                  />
                </>
              ) : null}
              <View className="ml-4 h-px bg-border-subtle" />
              <ListRow
                icon="clock"
                label={gt`When busy & concurrency`}
                detail={concurrencySummary}
                onPress={() => openSubPage("concurrency")}
              />
              {bot ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListRow
                    icon="arrow.down.right.and.arrow.up.left"
                    label={gt`Context & compaction`}
                    onPress={() => openSubPage("context")}
                  />
                </>
              ) : null}
              {bot && canMute ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <SettingsSwitchRow
                    label={gt`Mute notifications`}
                    value={bot.notificationLevel === "nothing"}
                    onValueChange={(muted) =>
                      void setMuted({
                        environmentId,
                        input: { botId: bot.id, muted },
                      })
                    }
                  />
                </>
              ) : null}
              {bot && canHide ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <SettingsSwitchRow
                    label={gt`Hide bot`}
                    value={bot.hiddenAt != null}
                    onValueChange={(hidden) =>
                      void setHidden({
                        environmentId,
                        input: { botId: bot.id, hidden },
                      })
                    }
                  />
                </>
              ) : null}
              {bot ? (
                <>
                  <View className="ml-4 h-px bg-border-subtle" />
                  <ListActionRow
                    icon="doc.on.doc"
                    label={gt`Duplicate bot`}
                    loading={copying}
                    disabled={copying}
                    onPress={() => void handleCopy(bot)}
                  />
                </>
              ) : null}
            </SettingsSection>

            {bot ? (
              <SettingsSection title={gt`Danger zone`}>
                <ListActionRow
                  icon="trash"
                  tone="danger"
                  label={gt`Delete bot`}
                  onPress={() =>
                    Dialog.confirm({
                      title: gt`Remove ${{ name: bot.name }}?`,
                      message: gt`Its project, duties and threads stay, and you can restore it later.`,
                      confirmText: gt`Remove`,
                      destructive: true,
                      onConfirm: () => void handleRemove(bot),
                    })
                  }
                />
              </SettingsSection>
            ) : null}
          </>
        ) : null}

        {subPage === "runtime" ? (
          <SettingsSection title={gt`Runtime mode`}>
            <ListChoiceRow
              label={gt`Supervised`}
              description={gt`Ask for approval before running tools or editing files.`}
              selected={runtime.runtimeMode === "approval-required"}
              onPress={() => runtime.setRuntimeMode("approval-required")}
            />
            <ListChoiceRow
              separated
              label={gt`Auto`}
              description={gt`Run routine work automatically within workspace boundaries.`}
              selected={runtime.runtimeMode === "auto"}
              onPress={() => runtime.setRuntimeMode("auto")}
            />
            <ListChoiceRow
              separated
              label={gt`Full`}
              description={gt`Full access to run commands and tools without prompts.`}
              selected={runtime.runtimeMode === "full-access"}
              onPress={() => runtime.setRuntimeMode("full-access")}
            />
          </SettingsSection>
        ) : null}

        {subPage === "backups" && bot && runtime.selection ? (
          <BackupModelsSection
            botName={name.trim() || bot.name}
            ownModel={runtime.selection.model}
            value={runtime.backups}
            onChange={runtime.setBackups}
            onAdd={() => pickModel("backup")}
          />
        ) : null}

        {subPage === "pools" && canConfigure ? (
          <>
            {pools.map((pool) => (
              <SettingsSection key={pool.driver} title={pool.driver}>
                <View className="gap-3 px-4 py-3">
                  <SegmentedControl
                    selected={pool.strategy}
                    onSelect={(value) => savePool(pool.patch(value))}
                    options={OPENBOT_POOL_STRATEGIES.map((value) => ({
                      value,
                      label:
                        value == "off"
                          ? gt`Off`
                          : value == "fillFirst"
                            ? gt`Fill first`
                            : gt`Spread`,
                    }))}
                  />
                </View>
                {pool.strategy != "off"
                  ? pool.accounts.map((account) => (
                      <View key={account.id}>
                        <View className="ml-4 h-px bg-border-subtle" />
                        <SettingsSwitchRow
                          label={account.label}
                          value={account.included}
                          onValueChange={() => savePool(account.toggle())}
                        />
                      </View>
                    ))
                  : null}
              </SettingsSection>
            ))}
          </>
        ) : null}

        {subPage === "memories" && bot ? (
          <BotMemoriesSection environmentId={environmentId} bot={bot} />
        ) : null}

        {subPage === "skills" && bot && showSkillsRow ? (
          <SettingsSection title={gt`Local skills`}>
            <View className="gap-3 px-4 py-3">
              <BotSkillList environmentId={environmentId} botId={bot.id} />
            </View>
          </SettingsSection>
        ) : null}

        {subPage === "tables" && bot ? (
          <BotSharedTables environmentId={environmentId} bots={bots} />
        ) : null}

        {subPage === "routines" && bot && canManageRoutines ? (
          <ChannelRoutinesSection environmentId={environmentId} target={{ botId: bot.id }} />
        ) : null}

        {subPage === "routineFlows" && bot ? (
          <BotRoutineFlows environmentId={environmentId} bots={bots} initialBotId={bot.id} />
        ) : null}

        {subPage === "routineFeed" && bot && canManageRoutineFeed ? (
          <BotRoutineFeed environmentId={environmentId} bots={bots} />
        ) : null}

        {subPage === "fileAccess" ? (
          <SettingsSection title={gt`File access`}>
            <ListChoiceRow
              label={gt`Full`}
              description={gt`Allow reading and editing files outside the bot workspace.`}
              selected={(runSettings.access ?? "full") === "full"}
              onPress={() => setRunChanges({ ...runChanges, access: "full" })}
            />
            <ListChoiceRow
              separated
              label={gt`Workspace only`}
              description={gt`Restrict file access to the bot's workspace and allowed folders.`}
              selected={(runSettings.access ?? "full") === "workspace"}
              onPress={() => setRunChanges({ ...runChanges, access: "workspace" })}
            />
          </SettingsSection>
        ) : null}

        {subPage === "folders" && bot ? (
          <>
            <ChannelFoldersSection environmentId={environmentId} bot={bot} />
            {runSettings.access == "workspace" ? (
              <ChannelFoldersSection environmentId={environmentId} bot={bot} exclusions />
            ) : null}
          </>
        ) : null}

        {subPage === "context" && bot ? (
          <BotContextControls environmentId={environmentId} agentId={bot.id} />
        ) : null}

        {subPage === "concurrency" ? (
          <>
            <SettingsSection title={gt`When busy`}>
              <View className="px-4 py-3">
                <SegmentedControl
                  selected={busyMode}
                  onSelect={(mode) =>
                    setRunChanges({
                      ...runChanges,
                      busyMessageMode: mode == "default" ? null : mode,
                    })
                  }
                  options={[
                    { value: "default" as const, label: gt`Default` },
                    { value: "queue" as const, label: gt`Queue` },
                    { value: "steer" as const, label: gt`Steer` },
                  ]}
                />
              </View>
            </SettingsSection>

            <SettingsSection title={gt`Concurrent tasks`}>
              <View className="px-4 py-3">
                <SegmentedControl
                  selected={taskLimit}
                  onSelect={(limit) =>
                    setRunChanges({
                      ...runChanges,
                      taskLimit: limit == "default" ? null : limit,
                    })
                  }
                  options={[
                    { value: "default" as const, label: gt`Default` },
                    ...OPENBOT_TASK_LIMITS.map((value) => ({ value, label: String(value) })),
                  ]}
                />
              </View>
            </SettingsSection>
          </>
        ) : null}
      </ScrollView>
      {bot ? (
        <>
          <OpenBotThreadTurnThinkingSheet
            visible={thinkingSheetOpen}
            onClose={() => setThinkingSheetOpen(false)}
            threadRef={activeBotThread ? { environmentId, threadId: activeBotThread.id } : null}
            botName={bot.name}
          />
          <OpenBotMemoryChangesSheet
            visible={memorySheetOpen}
            onClose={() => setMemorySheetOpen(false)}
            environmentId={environmentId}
            target={{ kind: "bot", botId: bot.id, botName: bot.name }}
          />
          <OpenBotContextUsageSheet
            visible={contextSheetOpen}
            onClose={() => setContextSheetOpen(false)}
            environmentId={environmentId}
            agents={[{ id: bot.id, name: bot.name }]}
          />
        </>
      ) : null}
    </SettingsScreen>
  );
}

/** OpenBot's backup models: where channel work moves while the bot's own model is limited. */
function BackupModelsSection(props: {
  readonly botName: string;
  readonly ownModel: string;
  readonly value: OpenBotBackupModels;
  readonly onChange: (next: OpenBotBackupModels) => void;
  readonly onAdd: () => void;
}) {
  const gt = useGT();
  const { value } = props;
  const move = (from: number, to: number) => {
    const order = [...value.order];
    const [moved] = order.splice(from, 1);
    if (moved === undefined) return;
    order.splice(to, 0, moved);
    props.onChange({ ...value, order });
  };
  return (
    <SettingsSection title={gt`Backup models`}>
      <View className="gap-2 border-b border-border-subtle px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          <T>
            When <Var>{props.ownModel}</Var> reaches its usage limit, <Var>{props.botName}</Var>{" "}
            continues channel work on the first backup that is not limited, and goes back to{" "}
            <Var>{props.ownModel}</Var> when the limit ends.
          </T>
        </Text>
        <View className="flex-row items-center justify-between">
          <Text className="text-sm text-foreground">
            <T>Switch automatically</T>
          </Text>
          <ThemedSwitch
            value={value.automatic}
            onValueChange={(automatic) => props.onChange({ ...value, automatic })}
          />
        </View>
      </View>
      {value.order.map((choice, index) => (
        <View
          key={`${choice.instanceId}:${choice.model}`}
          className="flex-row items-center gap-2 border-b border-border-subtle px-4 py-2.5"
        >
          <Text className="w-4 text-xs tabular-nums text-foreground-muted">{index + 1}</Text>
          <View className="min-w-0 flex-1">
            <Text className="text-sm text-foreground" numberOfLines={1}>
              {choice.model}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {choice.instanceId}
            </Text>
          </View>
          <IconAction
            label={gt`Move ${{ model: choice.model }} up`}
            icon="chevron.up"
            disabled={index === 0}
            onPress={() => move(index, index - 1)}
          />
          <IconAction
            label={gt`Move ${{ model: choice.model }} down`}
            icon="chevron.down"
            disabled={index === value.order.length - 1}
            onPress={() => move(index, index + 1)}
          />
          <IconAction
            label={gt`Remove ${{ model: choice.model }}`}
            icon="xmark"
            onPress={() =>
              props.onChange({ ...value, order: value.order.filter((_, at) => at !== index) })
            }
          />
        </View>
      ))}
      <View className="px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          icon="plus"
          label={gt`Add backup model`}
          disabled={value.order.length >= OPENBOT_BACKUP_MODEL_LIMIT}
          onPress={props.onAdd}
        />
      </View>
    </SettingsSection>
  );
}

function IconAction(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="size-8 items-center justify-center disabled:opacity-40"
    >
      <SymbolView name={props.icon} size={14} tintColorClassName="accent-icon" />
    </Pressable>
  );
}

function BotMemoriesSection({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const gt = useGT();
  const result = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({ environmentId, input: { botId: bot.id } }),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotBotMemory, {
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const [inclusion, setInclusion] = useState<OpenBotBotMemoryInclusion>("essential");
  const [showArchived, setShowArchived] = useState(false);
  const [modeDraft, setModeDraft] = useState<OpenBotAgentMemoryMode | null>(null);
  const [localUrlDraft, setLocalUrlDraft] = useState<string | null>(null);
  const [bankIdDraft, setBankIdDraft] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = snapshot?.memories ?? [];
  const archivedMemories = snapshot?.archivedMemories ?? [];
  const archivedCount = snapshot?.archivedCount ?? archivedMemories.length;
  const memorySettings = snapshot?.memorySettings;
  const effectiveMode: OpenBotAgentMemoryMode = modeDraft ?? memorySettings?.mode ?? "openbot";
  const effectiveLocalUrl = localUrlDraft ?? memorySettings?.localHindsightUrl ?? "";
  const effectiveBankId = bankIdDraft ?? memorySettings?.bankId ?? "";

  const handleSaveMemorySettings = async () => {
    const outcome = await change({
      environmentId,
      input: {
        botId: bot.id,
        change: {
          _tag: "update-settings",
          mode: effectiveMode,
          localHindsightUrl: effectiveLocalUrl.trim() || null,
          bankId: effectiveBankId.trim() || null,
          ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
        },
      },
    });
    if (!reportOpenBotFailure(gt`Could not save memory settings`, outcome)) {
      setModeDraft(null);
      setLocalUrlDraft(null);
      setBankIdDraft(null);
      setApiKeyDraft("");
    }
  };

  const changeInclusion = async (
    memoryId: string,
    next: OpenBotBotMemoryInclusion | "automatic",
    expectedRevision?: number,
  ) => {
    const outcome = await change({
      environmentId,
      input: {
        botId: bot.id,
        change: {
          _tag: "set-inclusion",
          memoryId,
          inclusion: next,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        },
      },
    });
    reportOpenBotFailure(gt`Could not update memory`, outcome);
  };

  const handleAdd = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const outcome = await change({
      environmentId,
      input: { botId: bot.id, change: { _tag: "create", text: trimmed, inclusion } },
    });
    if (!reportOpenBotFailure(gt`Could not save memory`, outcome)) setText("");
  };

  return (
    <View className="gap-4">
      <SettingsSection title={gt`Memory backend`}>
        <View className="gap-2.5 px-4 py-3">
          <SegmentedControl<OpenBotAgentMemoryMode>
            selected={effectiveMode}
            onSelect={setModeDraft}
            options={[
              { value: "openbot", label: gt`Built-in` },
              { value: "hindsight", label: gt`Hindsight` },
              { value: "mem0", label: gt`Mem0` },
              { value: "off", label: gt`Off` },
            ]}
          />
          {effectiveMode === "hindsight" ? (
            <>
              <Text className="text-xs text-foreground-muted">{gt`Local Hindsight URL`}</Text>
              <TextInput
                value={effectiveLocalUrl}
                onChangeText={setLocalUrlDraft}
                placeholder={OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
              <Text className="text-xs text-foreground-muted">{gt`Bank ID (optional)`}</Text>
              <TextInput
                value={effectiveBankId}
                onChangeText={setBankIdDraft}
                placeholder={gt`Default bank`}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
              />
            </>
          ) : null}
          {effectiveMode === "hindsight" || effectiveMode === "mem0" ? (
            <TextInput
              value={apiKeyDraft}
              onChangeText={setApiKeyDraft}
              secureTextEntry
              autoCapitalize="none"
              placeholder={
                memorySettings?.hasApiKey
                  ? gt`API key saved (enter to replace)`
                  : gt`API key (optional)`
              }
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-xs text-foreground"
            />
          ) : null}
          <Button
            size="compact"
            tone="primary"
            label={gt`Save memory settings`}
            onPress={() => void handleSaveMemorySettings()}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={gt`Memories`}>
        {snapshot ? (
          <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-2.5">
            <Text className="text-xs text-foreground-muted">
              <T>Always-included budget</T>
            </Text>
            <Text className="text-xs text-foreground-muted">
              {formatEssentialBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
            </Text>
          </View>
        ) : null}
        <View className="gap-2 border-b border-border-subtle px-4 py-3">
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={gt`Add a lasting fact or preference…`}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
          />
          <SegmentedControl
            selected={inclusion}
            onSelect={(value) => setInclusion(value)}
            options={[
              { value: "essential" as const, label: gt`Always included` },
              { value: "searchable" as const, label: gt`Searchable` },
            ]}
          />
          <Button
            size="compact"
            tone="secondary"
            label={gt`Add memory`}
            disabled={text.trim().length === 0}
            onPress={() => void handleAdd()}
          />
        </View>
        {memories.map((memory) => {
          const essential = memory.inclusion === "essential";
          return (
            <View key={memory.id} className="gap-1.5 border-b border-border-subtle px-4 py-3">
              <OpenBotMemoryText
                text={memory.text}
                kind="bot"
                onSave={async (nextText) => {
                  const outcome = await change({
                    environmentId,
                    input: {
                      botId: bot.id,
                      change: { _tag: "update", memoryId: memory.id, text: nextText },
                    },
                  });
                  return !reportOpenBotFailure(gt`Could not update memory`, outcome);
                }}
              />
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-xs text-foreground-muted">
                  {essential ? gt`Always included` : gt`Searchable`}
                </Text>
                <View className="flex-row gap-2">
                  <Button
                    size="compact"
                    tone="text"
                    label={essential ? gt`Make searchable` : gt`Always include`}
                    onPress={() =>
                      void changeInclusion(
                        memory.id,
                        essential ? "searchable" : "essential",
                        memory.revision,
                      )
                    }
                  />
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Archive`}
                    onPress={() =>
                      void change({
                        environmentId,
                        input: { botId: bot.id, change: { _tag: "archive", memoryId: memory.id } },
                      }).then((outcome) =>
                        reportOpenBotFailure(gt`Could not archive memory`, outcome),
                      )
                    }
                  />
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Delete`}
                    onPress={() =>
                      void change({
                        environmentId,
                        input: { botId: bot.id, change: { _tag: "delete", memoryId: memory.id } },
                      })
                    }
                  />
                </View>
                {memory.userControlled ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={gt`Let the bot choose`}
                    onPress={() => void changeInclusion(memory.id, "automatic", memory.revision)}
                  />
                ) : null}
              </View>
            </View>
          );
        })}
        {memories.length > 0 ? (
          <View className="px-4 py-3">
            <Button
              size="compact"
              tone="danger"
              label={gt`Clear all memories`}
              onPress={() =>
                Dialog.confirm({
                  title: gt`Clear all memories?`,
                  message: gt`This removes all ${{ count: memories.length }} memories saved for ${{ name: bot.name }}.`,
                  confirmText: gt`Clear`,
                  destructive: true,
                  onConfirm: () => {
                    void change({
                      environmentId,
                      input: { botId: bot.id, change: { _tag: "clear" } },
                    });
                  },
                })
              }
            />
          </View>
        ) : null}
      </SettingsSection>

      <SettingsSection title={gt`Archived memories (${{ count: archivedCount }})`}>
        <View className="gap-2.5 px-4 py-3">
          <Button
            size="compact"
            tone="secondary"
            label={showArchived ? gt`Hide archived` : gt`Show archived`}
            onPress={() => setShowArchived((prev) => !prev)}
          />
          {showArchived ? (
            archivedMemories.length === 0 ? (
              <Text className="text-xs text-foreground-muted">
                <T>No archived memories.</T>
              </Text>
            ) : (
              archivedMemories.map((entry) => (
                <View
                  key={entry.id}
                  className="gap-1.5 rounded-xl border border-border-subtle bg-card p-3"
                >
                  <Text className="text-sm text-foreground">{entry.text}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {new Date(entry.archivedAt).toLocaleDateString()}
                  </Text>
                  <View className="flex-row gap-2">
                    <Button
                      size="compact"
                      tone="primary"
                      label={gt`Restore`}
                      onPress={() =>
                        void change({
                          environmentId,
                          input: {
                            botId: bot.id,
                            change: { _tag: "restore", memoryId: entry.id },
                          },
                        }).then((outcome) =>
                          reportOpenBotFailure(gt`Could not restore memory`, outcome),
                        )
                      }
                    />
                    <Button
                      size="compact"
                      tone="danger"
                      label={gt`Delete`}
                      onPress={() =>
                        void change({
                          environmentId,
                          input: {
                            botId: bot.id,
                            change: { _tag: "delete", memoryId: entry.id },
                          },
                        })
                      }
                    />
                  </View>
                </View>
              ))
            )
          ) : null}
        </View>
      </SettingsSection>
    </View>
  );
}

type SkillProps = { readonly environmentId: EnvironmentId; readonly botId: string };

function BotSkillList({ environmentId, botId }: SkillProps) {
  const gt = useGT();
  const changeSkill = useAtomCommand(serverEnvironment.changeOpenBotSkill, {
    reportFailure: false,
  });
  const readSkill = useAtomCommand(serverEnvironment.readOpenBotSkill, { reportFailure: false });
  const resultState = useAtomValue(
    serverEnvironment.openbotSkillsLive({ environmentId, input: { botId } }),
  );
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [link, setLink] = useState("");
  const [source, setSource] = useState<OpenBotGithubSkills | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const editLink = (url: string) => {
    setLink(url);
    setSource(null);
    setSelected(null);
  };
  const readGithub = useAtomCommand(serverEnvironment.previewOpenBotGithubSkills);
  const preview = async () => {
    setBusy(true);
    const result = await readGithub({ environmentId, input: { link: link.trim() } });
    if (result._tag == "Success") {
      setSource(result.value);
      setSelected(result.value.skills.length == 1 ? result.value.skills[0]!.id : null);
    }
    setBusy(false);
  };

  const [busy, setBusy] = useState(false);
  const labels = {
    accept: gt`Accept`,
    reject: gt`Reject`,
    install: gt`Install`,
    update: gt`Update`,
    enable: gt`Enable`,
    disable: gt`Disable`,
    uninstall: gt`Uninstall`,
    edit: gt`Edit`,
  };
  const submit = draft && skillDraftChange(draft);
  const apply = async (change: SkillAction) => {
    setBusy(true);
    if (change._tag == "edit") {
      const result = await readSkill({ environmentId, input: change.source });
      if (result._tag == "Success")
        setDraft({ ...result.value, name: change.name, source: change.source });
      else reportOpenBotFailure(gt`Could not update skill`, result);
    } else {
      const result = await changeSkill({ environmentId, input: { botId, change } });
      if (result._tag != "Success") reportOpenBotFailure(gt`Could not update skill`, result);
      else if (change._tag == "create" || change._tag == "revise") setDraft(null);
    }
    setBusy(false);
  };
  const data = AsyncResult.getOrElse(resultState, () => null);
  if (!data)
    return (
      <Text className="text-xs text-foreground-muted">
        {AsyncResult.isFailure(resultState) ? gt`Could not load skills` : gt`Loading…`}
      </Text>
    );
  return (
    <>
      {!draft ? (
        <View className="gap-2">
          <TextInput
            value={link}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
            maxLength={2048}
            onChangeText={editLink}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            placeholder={gt`GitHub skill URL`}
          />
          <Button
            size="compact"
            tone="secondary"
            disabled={busy || !link.trim()}
            label={gt`Preview`}
            onPress={() => void preview()}
          />
          {source ? (
            <>
              <Text className="text-xs text-foreground-muted">
                {source.owner}/{source.repo} · {source.commit.slice(0, 8)}
              </Text>
              {source.skills.map((skill) => (
                <View key={skill.id} className="gap-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    label={skill.name}
                    onPress={() => setSelected(selected == skill.id ? null : skill.id)}
                  />
                  {selected == skill.id ? (
                    <>
                      <Text className="text-xs text-foreground-muted">{skill.description}</Text>
                      <Text className="text-xs text-foreground-muted">{skill.instructions}</Text>
                      <Text className="text-xs text-foreground-muted">
                        {skill.files.join(", ")}
                      </Text>
                      <Button
                        size="compact"
                        tone="secondary"
                        label={labels.install}
                        disabled={busy || data.skills.some((item) => item.id == skill.id)}
                        onPress={() => void apply({ _tag: "github", skillId: skill.id })}
                      />
                    </>
                  ) : null}
                </View>
              ))}
            </>
          ) : null}
        </View>
      ) : null}
      {skillRows(data).map((row) => (
        <View key={row.id} className="gap-1.5">
          <Text className="text-sm text-foreground">
            {row.version == null ? row.name : row.name + " v" + row.version}
          </Text>
          <Text className="text-xs text-foreground-muted">{row.summary}</Text>
          <View className="flex-row flex-wrap gap-2">
            {row.actions.map(({ label, change }) => (
              <Button
                key={label}
                size="compact"
                tone="secondary"
                label={labels[label]}
                disabled={busy || draft != null}
                onPress={() => void apply(change)}
              />
            ))}
          </View>
        </View>
      ))}
      {draft ? (
        <>
          {draft.source ? (
            <Text className="text-sm text-foreground">{draft.name}</Text>
          ) : (
            <TextInput
              value={draft.name}
              onChangeText={(value) => setDraft({ ...draft, name: value })}
              maxLength={80}
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
              placeholder={gt`Skill name`}
            />
          )}
          <TextInput
            value={draft.description}
            onChangeText={(value) => setDraft({ ...draft, description: value })}
            maxLength={500}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            placeholder={gt`Description`}
            multiline
          />
          <TextInput
            value={draft.instructions}
            onChangeText={(value) => setDraft({ ...draft, instructions: value })}
            maxLength={20000}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            placeholder={gt`Instructions`}
            multiline
          />
          <Button
            size="compact"
            tone="primary"
            label={gt`Save skill`}
            disabled={!submit || busy}
            onPress={() => {
              if (submit) void apply(submit);
            }}
          />
          <Button
            size="compact"
            tone="secondary"
            label={gt`Cancel`}
            disabled={busy}
            onPress={() => setDraft(null)}
          />
        </>
      ) : (
        <Button
          size="compact"
          tone="secondary"
          label={gt`New skill`}
          disabled={busy}
          onPress={() => setDraft(emptySkill)}
        />
      )}
    </>
  );
}
