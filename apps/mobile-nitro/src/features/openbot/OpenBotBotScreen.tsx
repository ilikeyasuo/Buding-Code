import { BotContextControls } from "./BotContextControls.tsx";
import { BotRoutineFeed } from "./BotRoutineFeed.tsx";
import { BotRoutineFlows } from "./BotRoutineFlows.tsx";
import { BotSharedTables } from "./BotSharedTables.tsx";
import { BotMarketplace } from "./BotMarketplace.tsx";
import { OpenBotShareCardButton } from "./OpenBotShareCard.tsx";
import { ChannelRoutinesSection } from "./OpenBotChannelRoutines.tsx";
import type { OpenBotGithubSkills } from "@t3tools/contracts/openbot";
import { openBotSidebarFolders } from "@t3tools/shared/openbotChannelPresentation";
import {
  emptySkill,
  skillDraftChange,
  skillRows,
  type SkillAction,
  type SkillDraft,
} from "@t3tools/shared/openbotSkills";
import {
  type OpenBotProfileDraft,
  OPENBOT_INSTRUCTIONS_MAX_LENGTH,
} from "@t3tools/contracts/openbot";
import {
  profileAppearance,
  profileDraft,
  profileDuties,
  type ProfileAppearance,
} from "@t3tools/shared/openbotProfile";
import { MemberAvatar } from "./OpenBotAvatars.tsx";
import { ChannelFoldersSection } from "./OpenBotChannelFolders.tsx";
import { OpenBotMemoryText } from "./OpenBotMemoryText.tsx";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OPENBOT_BACKUP_MODEL_LIMIT,
  OPENBOT_BOT_NAME_MAX_LENGTH,
  type OpenBotBackupModels,
  type OpenBotBot,
  OPENBOT_TASK_LIMITS,
  openBotAccountGroups,
  OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL,
  type OpenBotAgentMemoryMode,
  type OpenBotRunSettings,
  type OpenBotBotMemoryInclusion,
} from "@t3tools/contracts/openbot";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { OPENBOT_POOL_STRATEGIES, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { openBotCopyName } from "@t3tools/shared/openbotChannelPresentation";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import {
  rtlRowDirection,
  rtlTextAlign,
  useLayoutDirection,
  useMessages,
} from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes, SettingsRoutes } from "../../routes.ts";
import { beginNewChat, updateNewChat } from "../../state/newChat.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope, serverEnvironment } from "../../state/server.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  sendMessage,
} from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { confirmAlert } from "../../ui/uikit.ts";
import { pendingOpenBotVoiceLaunchAtom } from "../intents/intentsRuntime.ts";
import { openModelPickerForDraft } from "../modelPicker/ModelPicker.tsx";
import { ActionRow, SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { useVoiceConversation, VoiceConversationBar } from "../voice/VoiceConversation.tsx";
import { BotPictureSection } from "./OpenBotPictureEditors.tsx";
import {
  openContextUsageSheet,
  openMemoryChangesSheet,
  openThreadTurnThinkingSheet,
} from "./OpenBotChannelOverlays.tsx";
import { syncOpenBotLiveActivity } from "../notifications/openbotLiveActivity.ts";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes & DetailRoutes>;

export function OpenBotBotScreen() {
  const { environmentId, botId } = useRoute().params as SettingsRoutes["OpenBotBot"];
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const bot = botId !== null ? (bots.find((b) => b.id === botId) ?? null) : null;

  return (
    <BotEditorForm
      key={`${environmentId}:${botId ?? "new"}:${bot?.name ?? ""}`}
      environmentId={environmentId}
      bot={bot}
      bots={bots}
    />
  );
}

const sameModel = (a: ModelSelection, b: ModelSelection) =>
  a.instanceId === b.instanceId && a.model === b.model;

function BotEditorForm({
  environmentId,
  bot,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot | null;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const direction = useLayoutDirection();
  const rowDirection = rtlRowDirection(direction);
  const textAlign = rtlTextAlign(direction);
  const navigation = useNavigation<Navigation>();
  const directThreads = openBotDirectThreads(
    useAtomValue(environmentThreadShells.quietThreadShellsAtom),
  );
  const latestBotThread = bot ? (directThreads(environmentId, bot)[0] ?? null) : null;
  const latestBotRunStatus = latestBotThread?.latestRun?.status ?? null;
  const latestBotNeedsApproval = latestBotThread?.hasPendingApprovals === true;
  const latestBotNeedsInput = latestBotThread?.hasPendingUserInput === true;
  const canManageRoutineFeed = useAtomValue(
    serverEnvironment.changeOpenBotRoutineFeed.permissionAtom(environmentId),
  );

  useEffect(() => {
    if (!bot) return;
    if (latestBotNeedsApproval) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: m(msg`Approval needed · ${{ name: bot.name }}`),
        phase: "waiting_for_approval",
      });
    } else if (latestBotNeedsInput) {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: m(msg`Waiting for input · ${{ name: bot.name }}`),
        phase: "waiting_for_input",
      });
    } else if (latestBotRunStatus === "running" || latestBotRunStatus === "preparing") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: m(msg`${{ name: bot.name }} is working`),
        phase: latestBotRunStatus === "preparing" ? "starting" : "running",
      });
    } else if (latestBotRunStatus === "failed") {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: m(msg("Failed")),
        phase: "failed",
      });
    } else {
      void syncOpenBotLiveActivity({
        environmentId,
        kind: "bot",
        targetId: bot.id,
        targetName: bot.name,
        botName: bot.name,
        statusText: m(msg("Done")),
        phase: "completed",
      });
    }
  }, [bot, environmentId, latestBotRunStatus, latestBotNeedsApproval, latestBotNeedsInput, m]);
  const botVoice = useVoiceConversation(
    environmentId,
    `${environmentId}:openbot-bot:${bot?.id ?? "new"}:`,
    async (text) => {
      if (!bot || !latestBotThread) return null;
      const messageId = MessageId.make(randomUUID());
      const res = await sendMessage({
        environmentId,
        threadId: latestBotThread.id,
        messageId,
        text,
        modelSelection: bot.modelSelection,
      });
      return res?._tag == "Success"
        ? {
            messageId,
            thread: environmentThreadDetails.threadAtom({
              environmentId,
              threadId: latestBotThread.id,
            }),
          }
        : null;
    },
    latestBotThread?.id,
  );
  const pendingVoiceLaunch = useAtomValue(pendingOpenBotVoiceLaunchAtom);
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
        statusText: m(msg("Voice ended")),
        phase: "completed",
      });
      return;
    }
    const statusText =
      botVoice.state.phase === "starting"
        ? m(msg("Connecting voice…"))
        : botVoice.state.phase === "speaking"
          ? m(msg("Speaking"))
          : m(msg("Listening"));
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
  }, [bot, botVoice.open, botVoice.state.phase, environmentId, m]);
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
    if (latestBotThread && botVoice.available && !botVoice.open) {
      void botVoice.start();
    } else if (!latestBotThread && bot.projectId) {
      beginNewChat();
      updateNewChat({ environmentId, projectId: bot.projectId });
      openNewChatWithDraft();
    }
  }, [pendingVoiceLaunch, environmentId, bot, latestBotThread, botVoice]);

  const poolSettings = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (s) => s?.openbotAccountPools,
  );
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const pools = poolSettings && providers ? openBotAccountGroups(providers, poolSettings) : [];
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const savePool = (patch: ServerSettingsPatch) =>
    void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId,
      input: { patch },
    });
  const canManageRoutines = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const canMute = useAtomValue(serverEnvironment.setOpenBotBotMuted.permissionAtom(environmentId));
  const canHide = useAtomValue(serverEnvironment.setOpenBotBotHidden.permissionAtom(environmentId));
  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [runChanges, setRunChanges] = useState<OpenBotRunSettings>({});
  const runSettings = { ...bot, ...runChanges };
  const busyMode = runSettings.busyMessageMode ?? "default";
  const taskLimit = runSettings.taskLimit ?? "default";
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(bot?.runtimeMode ?? "full-access");
  const [selection, setSelection] = useState<ModelSelection | null>(bot?.modelSelection ?? null);
  const [backups, setBackups] = useState<OpenBotBackupModels>(
    bot?.backupModels ?? { automatic: true, order: [] },
  );
  const [backupsChanged, setBackupsChanged] = useState(false);
  const [duties, setDuties] = useState("");
  const [dutiesKey, setDutiesKey] = useState(0);
  const [loadedDuties, setLoadedDuties] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [appearance, setAppearance] = useState<ProfileAppearance | null>(null);
  const [preview, setPreview] = useState<OpenBotProfileDraft | null>(null);
  const [generating, setGenerating] = useState(false);
  const [profileKey, setProfileKey] = useState(0);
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
  const generateProfile = async () => {
    if (!selection) {
      pickModel();
      return;
    }
    if (!prompt.trim() || generating) return;
    setGenerating(true);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.generateOpenBotProfile,
      {
        environmentId,
        input: {
          modelSelection: selection,
          prompt: prompt.trim(),
          sections: folders.map(({ id, name }) => ({ id, name })),
          ...(preview || draft ? { draft: preview ?? draft } : {}),
        },
      },
    );
    setGenerating(false);
    if (outcome._tag != "Success") {
      reportOpenBotFailure(m(msg("Could not generate profile")), outcome, m);
      return;
    }
    setPreview(outcome.value);
    setPrompt("");
    setProfileKey((k) => k + 1);
  };
  const applyProfile = (profile: OpenBotProfileDraft) => {
    setSectionId(profile.sectionId);
    setAppearance(profileAppearance(profile));
    setName(profile.name);
    setTitle(profile.title);
    setDuties(profileDuties(duties, bot != null).replace(profile.description));
    setDutiesKey((k) => k + 1);
    setPreview(null);
  };
  const portrait = preview ?? appearance;
  const [copying, setCopying] = useState(false);

  useEffect(() => {
    if (!bot) return;
    let active = true;
    const load = async () => {
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.readOpenBotInstructions,
        { environmentId, input: { botId: bot.id } },
      );
      if (!active || outcome._tag !== "Success") return;
      setDuties(outcome.value.text);
      setLoadedDuties(outcome.value.text);
      setDutiesKey((k) => k + 1);
    };
    void load();
    return () => {
      active = false;
    };
  }, [bot, environmentId]);

  const changeBackups = (next: OpenBotBackupModels) => {
    setBackups(next);
    setBackupsChanged(true);
  };
  const pickModel = () =>
    openModelPickerForDraft({
      environmentId,
      projectId: bot?.projectId ?? null,
      selection,
      runtimeMode,
      onSelectModel: setSelection,
      onUpdateRuntimeMode: setRuntimeMode,
    });
  const pickBackup = () =>
    openModelPickerForDraft({
      environmentId,
      projectId: bot?.projectId ?? null,
      selection: null,
      runtimeMode,
      onSelectModel: (next) => {
        if (selection && sameModel(selection, next)) return;
        if (backups.order.some((choice) => sameModel(choice, next))) return;
        changeBackups({ ...backups, order: [...backups.order, next] });
      },
      onUpdateRuntimeMode: () => undefined,
    });

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    if (bot === null) {
      const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.createOpenBotBot, {
        environmentId,
        input: {
          name: trimmed,
          ...folderChange,
          ...appearance,
          ...runChanges,
          title: title.trim(),
          runtimeMode,
          ...(selection ? { modelSelection: selection } : {}),
          duties,
        },
      }).finally(() => setSaving(false));
      if (!reportOpenBotFailure(m(msg("Could not create bot")), outcome, m)) navigation.goBack();
      return;
    }
    const modelChanged =
      selection !== null &&
      (bot.modelSelection === null || !sameModel(selection, bot.modelSelection));
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.updateOpenBotBot, {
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
        ...(runtimeMode !== bot.runtimeMode ? { runtimeMode } : {}),
        ...(modelChanged ? { modelSelection: selection } : {}),
        ...(backupsChanged ? { backupModels: backups } : {}),
      },
    });
    if (reportOpenBotFailure(m(msg("Could not update bot")), outcome, m)) {
      setSaving(false);
      return;
    }
    if (!appearance && loadedDuties !== null && duties !== loadedDuties) {
      const saved = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.saveOpenBotInstructions,
        { environmentId, input: { botId: bot.id, text: duties, expected: loadedDuties } },
      ).finally(() => setSaving(false));
      if (reportOpenBotFailure(m(msg("Could not save duties")), saved, m)) return;
    } else {
      setSaving(false);
    }
    navigation.goBack();
  };

  // OpenBot's copy takes the bot's workspace, picture, title, runtime and models.
  const handleCopy = async (source: OpenBotBot) => {
    if (copying) return;
    setCopying(true);
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.createOpenBotBot, {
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
    if (reportOpenBotFailure(m(msg("Could not duplicate the bot.")), outcome, m)) return;
    if (outcome._tag !== "Success") return;
    navigation.replace("OpenBotBot", { environmentId, botId: outcome.value.id });
  };

  const handleRemove = async (target: OpenBotBot) => {
    const confirmed = await confirmAlert({
      title: target.name,
      message: m(msg("Its project, duties and threads stay, and you can restore it later.")),
      confirmTitle: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.removeOpenBotBot, {
      environmentId,
      input: { botId: target.id },
    });
    if (!reportOpenBotFailure(m(msg("Could not remove bot")), outcome, m)) navigation.goBack();
  };

  const ownModel = selection?.model ?? m(msg("the bot's model"));
  const move = (from: number, to: number) => {
    const order = [...backups.order];
    const [moved] = order.splice(from, 1);
    if (moved === undefined) return;
    order.splice(to, 0, moved);
    changeBackups({ ...backups, order });
  };

  return (
    <SettingsPage>
      {bot ? (
        <NavigationBar
          title={{ text: bot.name, ...(bot.title ? { subtitle: bot.title } : {}) }}
          actions={{
            items: [
              ...(latestBotThread
                ? [
                    {
                      id: "turn-thinking",
                      title: m(msg("Turn thinking")),
                      systemImage: "brain",
                    },
                  ]
                : []),
              {
                id: "memory-changes",
                title: m(msg("Memory changes")),
                systemImage: "bookmark",
              },
              {
                id: "context-usage",
                title: m(msg("Context usage")),
                systemImage: "gauge",
              },
            ],
            onSelect: (id) => {
              const agents = [{ id: bot.id, name: bot.name }];
              if (id === "turn-thinking" && latestBotThread) {
                openThreadTurnThinkingSheet({
                  threadRef: { environmentId, threadId: latestBotThread.id },
                  botName: bot.name,
                });
              } else if (id === "memory-changes") {
                openMemoryChangesSheet({ environmentId, agents });
              } else if (id === "context-usage") {
                openContextUsageSheet({ environmentId, agents });
              }
            },
          }}
        />
      ) : null}
      {bot && botVoice.open ? <VoiceConversationBar {...botVoice} /> : null}
      <BotMarketplace
        environmentId={environmentId}
        botId={bot?.id ?? null}
        modelSelection={selection}
        onInstall={() => navigation.goBack()}
      />
      {bot && canManageRoutineFeed ? (
        <BotRoutineFeed environmentId={environmentId} bots={bots} />
      ) : null}
      {bot ? (
        <BotRoutineFlows
          environmentId={environmentId}
          bots={bots}
          initialBotId={bot.id}
          collapsible
        />
      ) : null}
      {bot ? <BotSharedTables environmentId={environmentId} bots={bots} /> : null}
      {bot ? <BotPictureSection environmentId={environmentId} bot={bot} /> : null}
      {bot ? (
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "flex-end",
            paddingLeft: 18,
            paddingRight: 18,
          }}
        >
          <OpenBotShareCardButton
            target={{
              kind: "bot",
              name: bot.name,
              title: bot.title ?? "",
              avatarHue: bot.avatarHue ?? null,
              modelLabel: selection?.model ?? null,
            }}
          />
        </View>
      ) : null}
      <GroupedSection title={m(msg("Profile"))}>
        <View
          layout={{ gap: 10, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
        >
          {!bot || loadedDuties != null ? (
            <View layout={{ gap: 8 }}>
              <TextInput
                key={profileKey}
                defaultValue={prompt}
                onTextChanged={(event) => setPrompt(event.text)}
                layout={{ minHeight: 44 }}
                multiline
                placeholder={m(msg("Describe the bot or a change to its profile"))}
              />
              <Button
                tone="secondary"
                label={generating ? m(msg("Generating…")) : m(msg("Generate profile"))}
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
                <View layout={{ gap: 8 }}>
                  <Text color={theme.primaryText} fontSize={14}>
                    {preview.name}
                  </Text>
                  <Text color={theme.primaryText} fontSize={14}>
                    {preview.title}
                  </Text>
                  <Text color={theme.primaryText} fontSize={14}>
                    {preview.description}
                  </Text>
                  {preview.sectionId ? (
                    <Text fontSize={14} color={theme.secondary}>
                      {folders.find((folder) => folder.id == preview.sectionId)?.path}
                    </Text>
                  ) : null}
                  <Button
                    tone="secondary"
                    disabled={generating}
                    label={m(msg("Apply"))}
                    onPress={() => applyProfile(preview)}
                  />
                  <Button
                    tone="text"
                    disabled={generating}
                    label={m(msg("Discard"))}
                    onPress={() => setPreview(null)}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
          <TextInput
            key={"name" + dutiesKey}
            defaultValue={name}
            placeholder={m(msg("Bot name"))}
            onTextChanged={(change) => setName(change.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            key={"title" + dutiesKey}
            defaultValue={title}
            placeholder={m(msg("Role / title (optional)"))}
            onTextChanged={(change) => setTitle(change.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            key={dutiesKey}
            defaultValue={duties}
            placeholder={m(msg("Duties & rules (AGENTS.md)"))}
            multiline
            onTextChanged={(change) => setDuties(change.text)}
            layout={{ minHeight: 100 }}
          />
        </View>
      </GroupedSection>

      {bot ? (
        <GroupedSection title={m(msg("Live Browser"))}>
          {(() => {
            const latestThread = directThreads(environmentId, bot)[0] ?? null;
            return (
              <View
                layout={{
                  flexDirection: rowDirection,
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 12,
                  paddingBottom: 12,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={15} color={theme.foreground} textAlign={textAlign}>
                    {m(msg("Bot browser session"))}
                  </Text>
                  <Text fontSize={12} color={theme.secondary} textAlign={textAlign}>
                    {latestThread
                      ? m(msg("Watch and control this bot's live browser tabs."))
                      : m(msg("Start a chat with this bot to open its live browser."))}
                  </Text>
                </View>
                <Button
                  compact
                  tone="secondary"
                  disabled={!latestThread}
                  label={m(msg("Live Browser"))}
                  onPress={() => {
                    if (!latestThread) return;
                    navigation.push("ThreadBrowserPreview", {
                      environmentId,
                      threadId: latestThread.id,
                    });
                  }}
                />
              </View>
            );
          })()}
        </GroupedSection>
      ) : null}

      {bot ? <BotContextControls environmentId={environmentId} agentId={bot.id} /> : null}

      <GroupedSection title={m(msg("Model"))}>
        <Pressable onPress={pickModel}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: 48,
              paddingLeft: 18,
              paddingRight: 18,
            }}
          >
            <View layout={{ flex: 1, minWidth: 0 }}>
              <Text fontSize={16} color={theme.foreground} numberOfLines={1}>
                {selection?.model ?? m(msg("Default model"))}
              </Text>
              {selection ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                  {selection.instanceId}
                </Text>
              ) : null}
            </View>
            <Icon name="chevron.right" size={14} color={theme.tertiary} />
          </View>
        </Pressable>
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 4, paddingBottom: 12 }}>
          <SegmentedControl
            selected={runtimeMode}
            onSelect={(value) => setRuntimeMode(value)}
            options={[
              { value: "approval-required" as const, label: m(msg("Supervised")) },
              { value: "auto" as const, label: m(msg("Auto")) },
              { value: "full-access" as const, label: m(msg("Full")) },
            ]}
          />
        </View>
      </GroupedSection>

      <GroupedSection title={m(msg("File access"))}>
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <SegmentedControl
            selected={runSettings.access ?? "full"}
            onSelect={(access) => setRunChanges({ ...runChanges, access })}
            options={[
              { value: "full" as const, label: m(msg("Full")) },
              { value: "workspace" as const, label: m(msg("Workspace only")) },
            ]}
          />
        </View>
      </GroupedSection>
      <GroupedSection title={m(msg("When busy"))}>
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <SegmentedControl
            selected={busyMode}
            onSelect={(mode) =>
              setRunChanges({ ...runChanges, busyMessageMode: mode == "default" ? null : mode })
            }
            options={[
              { value: "default" as const, label: m(msg("Default")) },
              { value: "queue" as const, label: m(msg("Queue")) },
              { value: "steer" as const, label: m(msg("Steer")) },
            ]}
          />
        </View>
      </GroupedSection>
      <GroupedSection title={m(msg("Concurrent tasks"))}>
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <SegmentedControl
            selected={taskLimit}
            onSelect={(limit) =>
              setRunChanges({ ...runChanges, taskLimit: limit == "default" ? null : limit })
            }
            options={[
              { value: "default" as const, label: m(msg("Default")) },
              ...OPENBOT_TASK_LIMITS.map((value) => ({ value, label: String(value) })),
            ]}
          />
        </View>
      </GroupedSection>
      {canConfigure &&
        pools.map((pool) => (
          <GroupedSection key={pool.driver} title={m(msg("Account pool"))}>
            <View layout={{ padding: 16, gap: 8 }}>
              <Text fontSize={14} color={theme.primaryText}>
                {pool.driver}
              </Text>
              <SegmentedControl
                selected={pool.strategy}
                onSelect={(value) => savePool(pool.patch(value))}
                options={OPENBOT_POOL_STRATEGIES.map((value) => ({
                  value,
                  label:
                    value == "off"
                      ? m(msg("Off"))
                      : value == "fillFirst"
                        ? m(msg("Fill first"))
                        : m(msg("Spread")),
                }))}
              />
            </View>
            {pool.strategy != "off" &&
              pool.accounts.map((account) => (
                <ToggleRow
                  key={account.id}
                  title={account.label}
                  value={account.included}
                  onChange={() => savePool(account.toggle())}
                />
              ))}
          </GroupedSection>
        ))}
      {bot ? (
        <GroupedSection title={m(msg("Backup models"))}>
          <View
            layout={{ gap: 6, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 4 }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
              {m(
                msg`When ${{ model: ownModel }} reaches its usage limit, ${{ bot: bot.name }} continues channel work on the first backup that is not limited, and goes back to ${{ model: ownModel }} when the limit ends.`,
              )}
            </Text>
          </View>
          <ToggleRow
            title={m(msg("Switch automatically"))}
            value={backups.automatic}
            onChange={(automatic) => changeBackups({ ...backups, automatic })}
          />
          {backups.order.map((choice, index) => (
            <View
              key={`${choice.instanceId}:${choice.model}`}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingLeft: 18,
                paddingRight: 12,
                paddingTop: 8,
                paddingBottom: 8,
              }}
            >
              <Text fontSize={12} color={theme.secondary} layout={{ width: 16 }}>
                {String(index + 1)}
              </Text>
              <View layout={{ flex: 1, minWidth: 0 }}>
                <Text fontSize={15} color={theme.foreground} numberOfLines={1}>
                  {choice.model}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                  {choice.instanceId}
                </Text>
              </View>
              <IconAction
                icon="chevron.up"
                disabled={index === 0}
                onPress={() => move(index, index - 1)}
              />
              <IconAction
                icon="chevron.down"
                disabled={index === backups.order.length - 1}
                onPress={() => move(index, index + 1)}
              />
              <IconAction
                icon="xmark"
                onPress={() =>
                  changeBackups({
                    ...backups,
                    order: backups.order.filter((_, at) => at !== index),
                  })
                }
              />
            </View>
          ))}
          <ActionRow
            icon="plus"
            title={m(msg("Add backup model"))}
            disabled={backups.order.length >= OPENBOT_BACKUP_MODEL_LIMIT}
            onPress={pickBackup}
          />
        </GroupedSection>
      ) : null}

      <Button
        fullWidth
        tone="primary"
        label={bot ? m(msg("Save bot")) : m(msg("Create bot"))}
        disabled={
          name.trim().length === 0 ||
          saving ||
          preview != null ||
          generating ||
          duties.length > OPENBOT_INSTRUCTIONS_MAX_LENGTH
        }
        onPress={() => void handleSave()}
      />

      {bot ? (
        <>
          {bot.workspacePath ? (
            <BotSkillSection environmentId={environmentId} botId={bot.id} />
          ) : null}
          {canManageRoutines ? (
            <ChannelRoutinesSection environmentId={environmentId} target={{ botId: bot.id }} />
          ) : null}
          <ChannelFoldersSection environmentId={environmentId} bot={bot} />
          {runSettings.access == "workspace" ? (
            <ChannelFoldersSection environmentId={environmentId} bot={bot} exclusions />
          ) : null}
          <BotMemoriesSection environmentId={environmentId} bot={bot} />
          <GroupedSection title={m(msg("Bot"))}>
            <ActionRow
              icon="plus.square.on.square"
              title={m(msg("Duplicate bot"))}
              busy={copying}
              onPress={() => void handleCopy(bot)}
            />
            {canMute ? (
              <ActionRow
                icon={bot.notificationLevel == "nothing" ? "bell" : "bell.slash"}
                title={
                  bot.notificationLevel == "nothing" ? m(msg("Unmute bot")) : m(msg("Mute bot"))
                }
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.setOpenBotBotMuted, {
                    environmentId,
                    input: { botId: bot.id, muted: bot.notificationLevel != "nothing" },
                  })
                }
              />
            ) : null}
            {canHide ? (
              <ActionRow
                icon={bot.hiddenAt == null ? "eye.slash" : "eye"}
                title={bot.hiddenAt == null ? m(msg("Hide bot")) : m(msg("Show bot"))}
                onPress={() =>
                  void runAtomCommand(appAtomRegistry, serverEnvironment.setOpenBotBotHidden, {
                    environmentId,
                    input: { botId: bot.id, hidden: bot.hiddenAt == null },
                  })
                }
              />
            ) : null}
          </GroupedSection>
          <GroupedSection title={m(msg("Danger zone"))}>
            <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
              <Button
                compact
                tone="danger"
                label={m(msg("Remove bot"))}
                onPress={() => void handleRemove(bot)}
              />
            </View>
          </GroupedSection>
        </>
      ) : null}
    </SettingsPage>
  );
}

function IconAction(props: {
  readonly icon: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const disabled = props.disabled === true;
  const glyph = (
    <View layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={14} color={disabled ? theme.tertiary : theme.icon} />
    </View>
  );
  return disabled ? glyph : <Pressable onPress={props.onPress}>{glyph}</Pressable>;
}

function BotMemoriesSection({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const m = useMessages();
  const theme = useTheme();

  const result = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({ environmentId, input: { botId: bot.id } }),
  );
  const [text, setText] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [inclusion, setInclusion] = useState<OpenBotBotMemoryInclusion>("essential");
  const [showArchived, setShowArchived] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsMode, setSettingsMode] = useState<OpenBotAgentMemoryMode | null>(null);
  const [localHindsightUrl, setLocalHindsightUrl] = useState<string | null>(null);
  const [bankId, setBankId] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [settingsRev, setSettingsRev] = useState(0);
  const [savingSettings, setSavingSettings] = useState(false);
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = snapshot?.memories ?? [];
  const archivedMemories = snapshot?.archivedMemories ?? [];
  const archivedCount = snapshot?.archivedCount ?? archivedMemories.length;
  const committedSettings = snapshot?.memorySettings ?? {
    mode: "openbot" as const,
    mcpServerId: null,
    localHindsightUrl: null,
    bankId: null,
    hasApiKey: false,
  };
  const currentMode = settingsMode ?? committedSettings.mode;
  const currentHindsightUrl = localHindsightUrl ?? committedSettings.localHindsightUrl ?? "";
  const currentBankId = bankId ?? committedSettings.bankId ?? "";

  const handleSaveMemorySettings = async () => {
    setSavingSettings(true);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotBotMemory,
      {
        environmentId,
        input: {
          botId: bot.id,
          change: {
            _tag: "update-settings",
            mode: currentMode,
            localHindsightUrl: currentHindsightUrl.trim() || null,
            bankId: currentBankId.trim() || null,
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          },
        },
      },
    ).finally(() => setSavingSettings(false));
    if (!reportOpenBotFailure(m(msg("Could not save memory settings")), outcome, m)) {
      setSettingsMode(null);
      setLocalHindsightUrl(null);
      setBankId(null);
      setApiKey("");
      setSettingsRev((r) => r + 1);
    }
  };

  const changeInclusion = async (
    memoryId: string,
    next: OpenBotBotMemoryInclusion | "automatic",
    expectedRevision?: number,
  ) => {
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotBotMemory,
      {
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
      },
    );
    reportOpenBotFailure(m(msg("Could not update memory")), outcome, m);
  };

  const handleAdd = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotBotMemory,
      {
        environmentId,
        input: { botId: bot.id, change: { _tag: "create", text: trimmed, inclusion } },
      },
    );
    if (!reportOpenBotFailure(m(msg("Could not save memory")), outcome, m)) {
      setText("");
      setResetKey((k) => k + 1);
    }
  };

  return (
    <GroupedSection title={m(msg("Memories"))}>
      {snapshot ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 18,
            paddingRight: 18,
            paddingTop: 10,
            paddingBottom: 6,
          }}
        >
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Always-included budget"))}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {formatEssentialBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
          </Text>
        </View>
      ) : null}
      <View layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 6, paddingBottom: 8 }}>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
            {`${m(msg("Memory backend"))}: ${committedSettings.mode}`}
          </Text>
          <Button
            compact
            tone="secondary"
            label={showSettings ? m(msg("Hide settings")) : m(msg("Memory settings"))}
            onPress={() => setShowSettings((prev) => !prev)}
          />
        </View>
        {showSettings ? (
          <View
            key={`mem-settings-${settingsRev}`}
            layout={{ gap: 8, padding: 10 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <SegmentedControl
              selected={currentMode}
              onSelect={(value) => setSettingsMode(value)}
              options={[
                { value: "openbot" as const, label: m(msg("OpenBot")) },
                { value: "off" as const, label: m(msg("Off")) },
                { value: "hindsight" as const, label: m(msg("Hindsight")) },
                { value: "mem0" as const, label: m(msg("Mem0")) },
              ]}
            />
            {currentMode === "hindsight" ? (
              <View layout={{ gap: 4 }}>
                <Text fontSize={12} color={theme.secondary}>
                  {m(msg("Local Hindsight URL"))}
                </Text>
                <TextInput
                  defaultValue={currentHindsightUrl}
                  placeholder={OPENBOT_HINDSIGHT_LOCAL_DEFAULT_URL}
                  onTextChanged={(change) => setLocalHindsightUrl(change.text)}
                  layout={{ minHeight: 34 }}
                />
              </View>
            ) : null}
            {currentMode === "hindsight" || currentMode === "mem0" ? (
              <>
                <View layout={{ gap: 4 }}>
                  <Text fontSize={12} color={theme.secondary}>
                    {m(msg("Bank ID (optional)"))}
                  </Text>
                  <TextInput
                    defaultValue={currentBankId}
                    placeholder={m(msg("Default bank ID"))}
                    onTextChanged={(change) => setBankId(change.text)}
                    layout={{ minHeight: 34 }}
                  />
                </View>
                <View layout={{ gap: 4 }}>
                  <Text fontSize={12} color={theme.secondary}>
                    {m(msg("API key"))}
                  </Text>
                  <TextInput
                    defaultValue={apiKey}
                    placeholder={
                      committedSettings.hasApiKey
                        ? m(msg("API key saved (enter to replace)"))
                        : m(msg("API key (optional)"))
                    }
                    onTextChanged={(change) => setApiKey(change.text)}
                    layout={{ minHeight: 34 }}
                  />
                </View>
              </>
            ) : null}
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <Button
                compact
                tone="primary"
                disabled={savingSettings}
                label={m(msg("Save settings"))}
                onPress={() => void handleSaveMemorySettings()}
              />
              <Button
                compact
                tone="secondary"
                disabled={savingSettings}
                label={m(msg("Reset"))}
                onPress={() => {
                  setSettingsMode(null);
                  setLocalHindsightUrl(null);
                  setBankId(null);
                  setApiKey("");
                  setSettingsRev((r) => r + 1);
                }}
              />
            </View>
          </View>
        ) : null}
      </View>
      <View
        layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}
      >
        <TextInput
          key={resetKey}
          defaultValue={text}
          placeholder={m(msg("Add a lasting fact or preference…"))}
          onTextChanged={(change) => setText(change.text)}
          layout={{ minHeight: 34 }}
        />
        <SegmentedControl
          selected={inclusion}
          onSelect={(value) => setInclusion(value)}
          options={[
            { value: "essential" as const, label: m(msg("Always included")) },
            { value: "searchable" as const, label: m(msg("Searchable")) },
          ]}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Add memory"))}
          disabled={text.trim().length === 0}
          onPress={() => void handleAdd()}
        />
      </View>
      {memories.map((memory) => {
        const essential = memory.inclusion === "essential";
        return (
          <View
            key={memory.id}
            layout={{
              gap: 6,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 10,
              paddingBottom: 10,
            }}
          >
            <OpenBotMemoryText
              text={memory.text}
              kind="bot"
              onSave={async (text) => {
                const outcome = await runAtomCommand(
                  appAtomRegistry,
                  serverEnvironment.changeOpenBotBotMemory,
                  {
                    environmentId,
                    input: { botId: bot.id, change: { _tag: "update", memoryId: memory.id, text } },
                  },
                );
                return !reportOpenBotFailure(m(msg("Could not update memory")), outcome, m);
              }}
            />
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text fontSize={12} color={theme.secondary}>
                {essential ? m(msg("Always included")) : m(msg("Searchable"))}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="text"
                  label={essential ? m(msg("Make searchable")) : m(msg("Always include"))}
                  onPress={() =>
                    void changeInclusion(
                      memory.id,
                      essential ? "searchable" : "essential",
                      memory.revision,
                    )
                  }
                />
                <Button
                  compact
                  tone="text"
                  label={m(msg("Archive"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotBotMemory, {
                      environmentId,
                      input: { botId: bot.id, change: { _tag: "archive", memoryId: memory.id } },
                    }).then((outcome) => {
                      reportOpenBotFailure(m(msg("Could not archive memory")), outcome, m);
                    })
                  }
                />
                <Button
                  compact
                  tone="text"
                  label={m(msg("Delete"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotBotMemory, {
                      environmentId,
                      input: { botId: bot.id, change: { _tag: "delete", memoryId: memory.id } },
                    })
                  }
                />
              </View>
              {memory.userControlled ? (
                <Button
                  compact
                  tone="text"
                  label={m(msg("Let the bot choose"))}
                  onPress={() => void changeInclusion(memory.id, "automatic", memory.revision)}
                />
              ) : null}
            </View>
          </View>
        );
      })}
      {archivedCount > 0 ? (
        <View
          layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 8, paddingBottom: 8 }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <Text fontSize={13} fontWeight="medium" color={theme.secondary}>
              {m(msg`Archived memories (${{ count: archivedCount }})`)}
            </Text>
            <Button
              compact
              tone="secondary"
              label={showArchived ? m(msg("Hide")) : m(msg("Show"))}
              onPress={() => setShowArchived((prev) => !prev)}
            />
          </View>
          {showArchived
            ? archivedMemories.map((mem) => (
                <View
                  key={mem.id}
                  layout={{ gap: 6, padding: 10 }}
                  style={{ background: theme.subtle, cornerRadius: 8 }}
                >
                  <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
                    {mem.text}
                  </Text>
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Restore"))}
                      onPress={() =>
                        void runAtomCommand(
                          appAtomRegistry,
                          serverEnvironment.changeOpenBotBotMemory,
                          {
                            environmentId,
                            input: { botId: bot.id, change: { _tag: "restore", memoryId: mem.id } },
                          },
                        ).then((outcome) => {
                          reportOpenBotFailure(m(msg("Could not restore memory")), outcome, m);
                        })
                      }
                    />
                    <Button
                      compact
                      tone="danger"
                      label={m(msg("Delete"))}
                      onPress={() =>
                        void runAtomCommand(
                          appAtomRegistry,
                          serverEnvironment.changeOpenBotBotMemory,
                          {
                            environmentId,
                            input: { botId: bot.id, change: { _tag: "delete", memoryId: mem.id } },
                          },
                        ).then((outcome) => {
                          reportOpenBotFailure(m(msg("Could not delete memory")), outcome, m);
                        })
                      }
                    />
                  </View>
                </View>
              ))
            : null}
        </View>
      ) : null}
      {memories.length > 0 ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <Button
            compact
            tone="danger"
            label={m(msg("Clear all memories"))}
            onPress={async () => {
              const confirmed = await confirmAlert({
                title: m(msg("Clear all memories?")),
                message: m(msg("This removes all saved memories for this bot.")),
                confirmTitle: m(msg("Clear")),
                destructive: true,
              });
              if (!confirmed) return;
              void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotBotMemory, {
                environmentId,
                input: { botId: bot.id, change: { _tag: "clear" } },
              });
            }}
          />
        </View>
      ) : null}
    </GroupedSection>
  );
}

type SkillProps = { environmentId: EnvironmentId; botId: string };
function BotSkillSection({ environmentId, botId }: SkillProps) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canEdit = useAtomValue(serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId));
  if (!canRead || !canEdit) return null;
  return (
    <GroupedSection title={m(msg("Local skills"))}>
      <View layout={{ padding: 16, gap: 8 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Manage skills"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <BotSkillList environmentId={environmentId} botId={botId} /> : null}
      </View>
    </GroupedSection>
  );
}
function BotSkillList({ environmentId, botId }: SkillProps) {
  const m = useMessages();
  const theme = useTheme();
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
  const preview = async () => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.previewOpenBotGithubSkills,
      { environmentId, input: { link: link.trim() } },
    );
    if (result._tag == "Success") {
      setSource(result.value);
      setSelected(result.value.skills.length == 1 ? result.value.skills[0]!.id : null);
    } else reportOpenBotFailure(m(msg("Could not load skills")), result, m);
    setBusy(false);
  };

  const [busy, setBusy] = useState(false);
  const labels = {
    accept: m(msg("Accept")),
    reject: m(msg("Reject")),
    install: m(msg("Install")),
    update: m(msg("Update")),
    enable: m(msg("Enable")),
    disable: m(msg("Disable")),
    uninstall: m(msg("Uninstall")),
    edit: m(msg("Edit")),
  };
  const submit = draft && skillDraftChange(draft);
  const apply = async (change: SkillAction) => {
    setBusy(true);
    if (change._tag == "edit") {
      const result = await runAtomCommand(appAtomRegistry, serverEnvironment.readOpenBotSkill, {
        environmentId,
        input: change.source,
      });
      if (result._tag == "Success")
        setDraft({ ...result.value, name: change.name, source: change.source });
      else reportOpenBotFailure(m(msg("Could not update skill")), result, m);
    } else {
      const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotSkill, {
        environmentId,
        input: { botId, change },
      });
      if (result._tag != "Success")
        reportOpenBotFailure(m(msg("Could not update skill")), result, m);
      else if (change._tag == "create" || change._tag == "revise") setDraft(null);
    }
    setBusy(false);
  };
  const data = AsyncResult.getOrElse(resultState, () => null);
  if (!data)
    return (
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {AsyncResult.isFailure(resultState) ? m(msg("Could not load skills")) : m(msg("Loading…"))}
      </Text>
    );
  return (
    <>
      {!draft ? (
        <View layout={{ gap: 6 }}>
          <TextInput
            defaultValue={link}
            onTextChanged={(event) => editLink(event.text)}
            layout={{ minHeight: 34 }}
            placeholder={m(msg("GitHub skill URL"))}
          />
          <Button
            compact
            tone="secondary"
            disabled={busy || !link.trim()}
            label={m(msg("Preview"))}
            onPress={() => void preview()}
          />
          {source ? (
            <>
              <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                {source.owner}/{source.repo} · {source.commit.slice(0, 8)}
              </Text>
              {source.skills.map((skill) => (
                <View key={skill.id} layout={{ gap: 6 }}>
                  <Button
                    compact
                    tone="secondary"
                    label={skill.name}
                    onPress={() => setSelected(selected == skill.id ? null : skill.id)}
                  />
                  {selected == skill.id ? (
                    <>
                      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                        {skill.description}
                      </Text>
                      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                        {skill.instructions}
                      </Text>
                      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                        {skill.files.join(", ")}
                      </Text>
                      <Button
                        compact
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
        <View key={row.id} layout={{ gap: 6 }}>
          <Text fontSize={14} color={theme.primaryText} numberOfLines={0}>
            {row.version == null ? row.name : row.name + " v" + row.version}
          </Text>
          <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
            {row.summary}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {row.actions.map(({ label, change }) => (
              <Button
                key={label}
                compact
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
            <Text fontSize={14} color={theme.primaryText} numberOfLines={0}>
              {draft.name}
            </Text>
          ) : (
            <TextInput
              defaultValue={draft.name}
              onTextChanged={(event) => setDraft({ ...draft, name: event.text })}
              layout={{ minHeight: 34 }}
              placeholder={m(msg("Skill name"))}
            />
          )}
          <TextInput
            defaultValue={draft.description}
            onTextChanged={(event) => setDraft({ ...draft, description: event.text })}
            layout={{ minHeight: 34 }}
            placeholder={m(msg("Description"))}
            multiline
          />
          <TextInput
            defaultValue={draft.instructions}
            onTextChanged={(event) => setDraft({ ...draft, instructions: event.text })}
            layout={{ minHeight: 96 }}
            placeholder={m(msg("Instructions"))}
            multiline
          />
          <Button
            compact
            tone="primary"
            label={m(msg("Save skill"))}
            disabled={!submit || busy}
            onPress={() => {
              if (submit) void apply(submit);
            }}
          />
          <Button
            compact
            tone="secondary"
            label={m(msg("Cancel"))}
            disabled={busy}
            onPress={() => setDraft(null)}
          />
        </>
      ) : (
        <Button
          compact
          tone="secondary"
          label={m(msg("New skill"))}
          disabled={busy}
          onPress={() => setDraft(emptySkill)}
        />
      )}
    </>
  );
}
