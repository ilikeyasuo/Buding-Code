import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { openBotMarketLink } from "@t3tools/shared/openbotLinks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { serverEnvironment } from "../../state/server";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { OpenBotNotificationSoundSection } from "./OpenBotNotificationSoundSection";
import {
  botNotificationFilterKey,
  isBotMarkedOtherMember,
  setBotMarkedOtherMember,
  setOnlyMyAgents,
  useOpenBotNotificationFilter,
} from "./openbotNotificationFilter";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { BotAdminPolicies } from "./BotAdminPolicies";
import { BotAgentTasks } from "./BotAgentTasks";
import { BotArchivedThreads } from "./BotArchivedThreads";
import { BotBrowserProfiles } from "./BotBrowserProfiles";
import { BotComputerUse } from "./BotComputerUse";
import { BotConversationSearch } from "./BotConversationSearch";
import { BotCrm } from "./BotCrm";
import { BotDashboard } from "./BotDashboard";
import { BotEmail } from "./BotEmail";
import { BotExtensions } from "./BotExtensions";
import { BotFollowUps } from "./BotFollowUps";
import { BotImport } from "./BotImport";
import { BotIntegrations } from "./BotIntegrations";
import { BotLibrary } from "./BotLibrary";
import { BotMarketplace } from "./BotMarketplace";
import { BotRemoteDesktop } from "./BotRemoteDesktop";
import { BotRoutineFlows } from "./BotRoutineFlows";
import { BotSchedule } from "./BotSchedule";
import { BotTransfer } from "./BotTransfer";
import { BotVault } from "./BotVault";
import { BotWorkflows } from "./BotWorkflows";
import { BotWrapped } from "./BotWrapped";

export type OpenBotHubSection =
  | "search"
  | "followUps"
  | "tasks"
  | "dashboard"
  | "workflows"
  | "routineFlows"
  | "schedule"
  | "library"
  | "crm"
  | "remoteDesktop"
  | "computerUse"
  | "browserProfiles"
  | "vault"
  | "email"
  | "extensions"
  | "integrations"
  | "marketplace"
  | "notifications"
  | "policies"
  | "archivedThreads"
  | "transfer"
  | "wrapped";

export interface OpenBotHubSectionItem {
  readonly id: OpenBotHubSection;
  readonly icon: AppSymbolName;
  readonly label: string | Msg;
}

export interface OpenBotHubSectionGroup {
  readonly id: string;
  readonly title: string | Msg;
  readonly items: readonly OpenBotHubSectionItem[];
}

export const OPENBOT_WORKSPACE_ITEMS: readonly OpenBotHubSectionItem[] = [
  { id: "search", icon: "magnifyingglass", label: msg("Search conversations") },
  { id: "followUps", icon: "bell.badge", label: msg("Follow-ups") },
  { id: "tasks", icon: "checkmark.circle", label: msg("Agent tasks") },
  { id: "dashboard", icon: "chart.bar.xaxis", label: msg("Dashboard") },
  {
    id: "workflows",
    icon: "point.3.connected.trianglepath.dotted",
    label: msg("Workflows"),
  },
  { id: "routineFlows", icon: "arrow.triangle.branch", label: msg("Routine flows") },
  { id: "schedule", icon: "calendar.badge.clock", label: msg("Schedule & routines") },
  { id: "library", icon: "folder", label: msg("Library") },
  { id: "crm", icon: "person.2", label: msg("CRM") },
  { id: "marketplace", icon: "square.grid.2x2", label: msg("Marketplace") },
  { id: "remoteDesktop", icon: "desktopcomputer", label: msg("Remote desktop") },
  { id: "email", icon: "envelope.badge", label: msg("Email") },
  { id: "wrapped", icon: "star.fill", label: msg("Wrapped recap") },
];

export const OPENBOT_SERVER_SETTINGS_ITEMS: readonly OpenBotHubSectionItem[] = [
  { id: "notifications", icon: "bell.badge", label: msg("Bot notifications") },
  { id: "policies", icon: "slider.horizontal.3", label: msg("Admin policies") },
  { id: "archivedThreads", icon: "archivebox", label: msg("Archived threads") },
  { id: "integrations", icon: "cable.connector", label: msg("Integrations") },
  { id: "vault", icon: "exclamationmark.shield", label: msg("Vault") },
  { id: "browserProfiles", icon: "safari", label: msg("Browser profiles") },
  { id: "computerUse", icon: "laptopcomputer", label: msg("Computer use") },
  { id: "extensions", icon: "cube", label: msg("Extensions & MCP") },
  { id: "transfer", icon: "arrow.left.arrow.right", label: msg("Import & transfer") },
];

const OPENBOT_HUB_SECTION_GROUPS: readonly OpenBotHubSectionGroup[] = [
  {
    id: "workspace",
    title: msg("Workspace"),
    items: OPENBOT_WORKSPACE_ITEMS,
  },
  {
    id: "server",
    title: msg("Server settings"),
    items: OPENBOT_SERVER_SETTINGS_ITEMS,
  },
];

const OPENBOT_SECTION_LABELS: Readonly<Record<OpenBotHubSection, string | Msg>> =
  Object.fromEntries(
    OPENBOT_HUB_SECTION_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item.label])),
  ) as Readonly<Record<OpenBotHubSection, string | Msg>>;

export interface OpenBotSectionRouteParams {
  readonly environmentId: EnvironmentId;
  readonly section: OpenBotHubSection;
  readonly focusTaskId?: string;
  readonly openbot?: string;
}

type Action = { title: string; run: () => void; destructive?: boolean };

function sectionMenu(title: string, actions: Action[]) {
  return actions.length ? (
    <Menu
      accessibilityLabel={title}
      accessibilityRole="button"
      actions={actions.map(({ title: actionTitle, destructive }, i) => ({
        id: String(i),
        title: actionTitle,
        attributes: { destructive: !!destructive },
      }))}
      onPressAction={({ nativeEvent }) => actions[Number(nativeEvent.event)]?.run()}
    >
      <View className="size-11 items-center justify-center">
        <SymbolView name="ellipsis" size={18} tintColorClassName="accent-foreground-muted" />
      </View>
    </Menu>
  ) : null;
}

export function OpenBotSectionRouteScreen() {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const route =
    useRoute<RouteProp<Record<string, OpenBotSectionRouteParams>, "SettingsOpenBotSection">>();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const rawEnvironmentId = route.params.environmentId;
  const environmentId =
    rawEnvironmentId && rawEnvironmentId !== "default"
      ? rawEnvironmentId
      : (availableTargets[0]?.environmentId ?? rawEnvironmentId);
  const { section, focusTaskId, openbot } = route.params;
  const title = m(OPENBOT_SECTION_LABELS[section] ?? msg("Bots & channels"));

  const push = (name: string, params: Record<string, unknown>) => {
    navigation.dispatch(StackActions.push(name, params));
  };

  return (
    <SettingsScreen title={title}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        contentContainerClassName="gap-5 px-4 py-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {environmentId && environmentId !== "default" ? (
          <OpenBotSectionContent
            environmentId={environmentId}
            section={section}
            focusTaskId={focusTaskId}
            openbot={openbot}
            push={push}
          />
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}

function OpenBotSectionContent({
  environmentId,
  section,
  focusTaskId,
  openbot,
  push,
}: {
  readonly environmentId: EnvironmentId;
  readonly section: OpenBotHubSection;
  readonly focusTaskId: string | undefined;
  readonly openbot: string | undefined;
  readonly push: (name: string, params: Record<string, unknown>) => void;
}) {
  switch (section) {
    case "followUps":
      return <BotFollowUps environmentId={environmentId} />;
    case "archivedThreads":
      return <BotArchivedThreads environmentId={environmentId} />;
    case "vault":
      return <BotVault environmentId={environmentId} />;
    case "crm":
      return <BotCrm environmentId={environmentId} />;
    case "integrations":
      return <BotIntegrations environmentId={environmentId} />;
    case "email":
      return <BotEmail environmentId={environmentId} />;
    case "computerUse":
      return <BotComputerUse environmentId={environmentId} />;
    case "library":
      return <BotLibrary environmentId={environmentId} />;
    case "extensions":
      return <BotExtensions environmentId={environmentId} openbot={openbot} />;
    case "remoteDesktop":
      return <BotRemoteDesktop environmentId={environmentId} />;
    case "wrapped":
      return <BotWrapped environmentId={environmentId} />;
    case "transfer":
      return (
        <View className="gap-5">
          <BotImport
            key={environmentId}
            environmentId={environmentId}
            openBot={(botId) => push("SettingsOpenBotBot", { environmentId, botId })}
          />
          <BotTransfer environmentId={environmentId} />
        </View>
      );
    default:
      return (
        <OpenBotContextSectionContent
          environmentId={environmentId}
          section={section}
          focusTaskId={focusTaskId}
          openbot={openbot}
          push={push}
        />
      );
  }
}

function OpenBotContextSectionContent({
  environmentId,
  section,
  focusTaskId,
  openbot,
  push,
}: {
  readonly environmentId: EnvironmentId;
  readonly section: Exclude<
    OpenBotHubSection,
    | "followUps"
    | "archivedThreads"
    | "vault"
    | "crm"
    | "integrations"
    | "email"
    | "computerUse"
    | "library"
    | "extensions"
    | "remoteDesktop"
    | "wrapped"
    | "transfer"
  >;
  readonly focusTaskId: string | undefined;
  readonly openbot: string | undefined;
  readonly push: (name: string, params: Record<string, unknown>) => void;
}) {
  const channelsResult = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const channelList = AsyncResult.getOrElse(channelsResult, () => null);
  const botList = AsyncResult.getOrElse(botsResult, () => null);
  const channels = channelList?.channels ?? [];
  const { live: activeChannels } = sortChannels(channels);
  const bots = botList?.bots ?? [];
  const [focusNonce] = useState(() => (focusTaskId ? 1 : 0));
  const preview = openBotMarketLink(openbot);

  switch (section) {
    case "dashboard":
      return <BotDashboard environmentId={environmentId} bots={bots} menu={sectionMenu} />;
    case "workflows":
      return (
        <BotWorkflows
          environmentId={environmentId}
          bots={bots}
          channels={activeChannels}
          menu={sectionMenu}
        />
      );
    case "routineFlows":
      return <BotRoutineFlows environmentId={environmentId} bots={bots} />;
    case "schedule":
      return (
        <BotSchedule
          environmentId={environmentId}
          bots={bots}
          channels={channels}
          menu={sectionMenu}
        />
      );
    case "policies":
      return <BotAdminPolicies environmentId={environmentId} bots={bots} channels={channels} />;
    case "notifications":
      return <OpenBotNotificationsSection environmentId={environmentId} bots={bots} />;
    case "browserProfiles":
      return <BotBrowserProfiles environmentId={environmentId} bots={bots} />;
    case "tasks":
      return (
        <BotAgentTasks
          environmentId={environmentId}
          bots={bots}
          focusTaskId={focusTaskId ?? null}
          focusNonce={focusNonce}
        />
      );
    case "search":
      return (
        <BotConversationSearch
          environmentId={environmentId}
          bots={bots}
          openChannel={(channelId) => push("SettingsOpenBotChannel", { environmentId, channelId })}
          openDm={(hit) => {
            const threadId = ThreadId.make(hit.conversationId);
            if (hit.messageId) {
              requestThreadMessageJump(
                scopedThreadKey({ environmentId, threadId }),
                MessageId.make(hit.messageId),
              );
            }
            push("Thread", { environmentId, threadId });
          }}
          openTask={(taskId) => {
            push("SettingsOpenBotSection", {
              environmentId,
              section: "tasks",
              focusTaskId: taskId,
            });
          }}
        />
      );
    case "marketplace":
      return (
        <BotMarketplace
          key={preview?.link ?? "marketplace"}
          environmentId={environmentId}
          botId={null}
          modelSelection={null}
          {...(preview ? { incoming: { preview, bots, autoOpen: true } } : {})}
        />
      );
  }
}

function OpenBotNotificationsSection({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const gt = useGT();
  const filter = useOpenBotNotificationFilter();

  return (
    <View className="gap-5">
      <SettingsSection title={gt`Bot notifications`}>
        <SettingsSwitchRow
          icon="robot"
          label={gt`Only my agents`}
          subtitle={gt`Silence direct notifications, questions, and approvals from agents belonging to other members or hidden bots.`}
          value={filter.onlyMyAgents}
          onValueChange={setOnlyMyAgents}
        />
        {filter.onlyMyAgents
          ? bots.map((bot) => {
              const key = botNotificationFilterKey(environmentId, bot.id);
              const isOther = isBotMarkedOtherMember(
                environmentId,
                bot.id,
                bot.hiddenAt != null,
                filter,
              );
              return (
                <SettingsSwitchRow
                  key={key}
                  label={bot.name}
                  subtitle={isOther ? gt`Other member (silenced)` : gt`My agent`}
                  value={!isOther}
                  onValueChange={(isMine) =>
                    setBotMarkedOtherMember(environmentId, bot.id, !isMine)
                  }
                />
              );
            })
          : null}
      </SettingsSection>
      <OpenBotNotificationSoundSection />
    </View>
  );
}
