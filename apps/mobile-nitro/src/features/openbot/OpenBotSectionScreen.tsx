import { useAtomValue } from "@effect/atom-react";
import { MessageId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { openBotMarketLink } from "@t3tools/shared/openbotLinks";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, type Msg } from "gt-i18n";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { useTheme } from "../../ui/theme.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { OpenBotNotificationSoundSection } from "./OpenBotNotificationSoundSection.tsx";
import {
  isMyOpenBotAgent,
  openbotNotificationFilterAtom,
  setOpenBotOnlyMyAgents,
  toggleOpenBotAgentOwnership,
} from "./openbotNotificationFilter.ts";
import { BotAdminPolicies } from "./BotAdminPolicies.tsx";
import { BotAgentTasks } from "./BotAgentTasks.tsx";
import { BotArchivedThreads } from "./BotArchivedThreads.tsx";
import { BotBrowserProfiles } from "./BotBrowserProfiles.tsx";
import { BotComputerUse } from "./BotComputerUse.tsx";
import { BotConversationSearch } from "./BotConversationSearch.tsx";
import { BotCrm } from "./BotCrm.tsx";
import { BotDashboard } from "./BotDashboard.tsx";
import { BotEmail } from "./BotEmail.tsx";
import { BotExtensions } from "./BotExtensions.tsx";
import { BotFollowUps } from "./BotFollowUps.tsx";
import { BotImport } from "./BotImport.tsx";
import { BotIntegrations } from "./BotIntegrations.tsx";
import { BotLibrary } from "./BotLibrary.tsx";
import { BotMarketplace } from "./BotMarketplace.tsx";
import { requestBotPinJump } from "./BotMessageActions.tsx";
import { BotRemoteDesktop } from "./BotRemoteDesktop.tsx";
import { BotRoutineFlows } from "./BotRoutineFlows.tsx";
import { BotSchedule } from "./BotSchedule.tsx";
import { BotTransfer } from "./BotTransfer.tsx";
import { BotVault } from "./BotVault.tsx";
import { BotWorkflows } from "./BotWorkflows.tsx";
import { BotWrapped } from "./BotWrapped.tsx";

export type OpenBotHubSection =
  | "search"
  | "tasks"
  | "followUps"
  | "archivedThreads"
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
  | "transfer"
  | "wrapped";

export interface OpenBotHubSectionItem {
  readonly id: OpenBotHubSection;
  readonly icon: string;
  readonly label: string | Msg;
}

export interface OpenBotHubSectionGroup {
  readonly id: string;
  readonly title: string | Msg;
  readonly items: readonly OpenBotHubSectionItem[];
}

const OPENBOT_WORKSPACE_ITEMS: readonly OpenBotHubSectionItem[] = [
  { id: "search", icon: "magnifyingglass", label: msg("Search conversations") },
  { id: "tasks", icon: "checkmark.circle", label: msg("Agent tasks") },
  { id: "followUps", icon: "bell.badge", label: msg("Follow-ups") },
  { id: "archivedThreads", icon: "archivebox", label: msg("Archived threads") },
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

const OPENBOT_SERVER_SETTINGS_ITEMS: readonly OpenBotHubSectionItem[] = [
  { id: "notifications", icon: "bell.badge", label: msg("Bot notifications") },
  { id: "policies", icon: "slider.horizontal.3", label: msg("Admin policies") },
  { id: "integrations", icon: "cable.connector", label: msg("Integrations") },
  { id: "vault", icon: "exclamationmark.shield", label: msg("Vault") },
  { id: "browserProfiles", icon: "safari", label: msg("Browser profiles") },
  { id: "computerUse", icon: "laptopcomputer", label: msg("Computer use") },
  { id: "extensions", icon: "cube", label: msg("Extensions & MCP") },
  { id: "transfer", icon: "arrow.left.arrow.right", label: msg("Import & transfer") },
];

export const OPENBOT_HUB_SECTION_GROUPS: readonly OpenBotHubSectionGroup[] = [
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

type Navigation = StackNavigationProp<SettingsRoutes>;
type Action = { title: string; run: () => void; destructive?: boolean };

export function OpenBotSectionScreen() {
  const params = useRoute().params as SettingsRoutes["OpenBotSection"];
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  let resolvedEnv: EnvironmentId = params.environmentId;
  if (params.environmentId === "default") {
    const entries = [...presentations.values()];
    const openbotCapable = entries.find(
      (entry) =>
        entry.connection.phase === "connected" &&
        entry.serverConfig?.environment.capabilities.openbotBots === true,
    );
    const connected = entries.find(
      (entry) => entry.connection.phase === "connected" && entry.serverConfig !== null,
    );
    resolvedEnv =
      openbotCapable?.entry.target.environmentId ??
      connected?.entry.target.environmentId ??
      entries[0]?.entry.target.environmentId ??
      params.environmentId;
  }
  return (
    <SettingsPage>
      <OpenBotSectionContent
        environmentId={resolvedEnv}
        section={params.section}
        focusTaskId={params.focusTaskId}
        openbot={params.openbot}
      />
    </SettingsPage>
  );
}

function OpenBotSectionContent({
  environmentId,
  section,
  focusTaskId,
  openbot,
}: {
  readonly environmentId: EnvironmentId;
  readonly section: OpenBotHubSection;
  readonly focusTaskId: string | undefined;
  readonly openbot: string | undefined;
}) {
  const navigation = useNavigation<Navigation>();
  switch (section) {
    case "followUps":
      return <BotFollowUps environmentId={environmentId} />;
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
        <View layout={{ gap: 20 }}>
          <BotImport
            key={environmentId}
            environmentId={environmentId}
            openBot={(botId) => navigation.push("OpenBotBot", { environmentId, botId })}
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
        />
      );
  }
}

function OpenBotContextSectionContent({
  environmentId,
  section,
  focusTaskId,
  openbot,
}: {
  readonly environmentId: EnvironmentId;
  readonly section: Exclude<
    OpenBotHubSection,
    | "followUps"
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
}) {
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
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

  const menu = (title: string, actions: Action[]) =>
    actions.length ? (
      <View layout={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <Text fontSize={19} color={theme.secondary}>
          •••
        </Text>
        <MenuOverlay
          accessibilityTitle={title}
          items={actions.map(({ title: actionTitle, destructive }, i) => ({
            id: String(i),
            title: actionTitle,
            on: false,
            group: "actions",
            destructive: !!destructive,
          }))}
          onSelect={(id) => actions[Number(id)]?.run()}
        />
      </View>
    ) : null;

  switch (section) {
    case "dashboard":
      return <BotDashboard environmentId={environmentId} bots={bots} menu={menu} />;
    case "workflows":
      return (
        <BotWorkflows
          environmentId={environmentId}
          bots={bots}
          channels={activeChannels}
          menu={menu}
        />
      );
    case "routineFlows":
      return <BotRoutineFlows environmentId={environmentId} bots={bots} />;
    case "schedule":
      return (
        <BotSchedule environmentId={environmentId} bots={bots} channels={channels} menu={menu} />
      );
    case "policies":
      return <BotAdminPolicies environmentId={environmentId} bots={bots} channels={channels} />;
    case "notifications":
      return <OpenBotNotificationsSection environmentId={environmentId} bots={bots} />;
    case "archivedThreads":
      return <BotArchivedThreads environmentId={environmentId} bots={bots} />;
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
          openChannel={(channelId) =>
            navigation.push("OpenBotChannel", { environmentId, channelId })
          }
          openDm={(hit) => {
            const threadId = ThreadId.make(hit.conversationId);
            if (hit.messageId) {
              requestBotPinJump(environmentId, threadId, MessageId.make(hit.messageId));
            }
            openAppLink({
              kind: "thread",
              environmentId,
              threadId,
            });
          }}
          openTask={(taskId) => {
            navigation.push("OpenBotSection", {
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

export function openBotSectionTitle(
  m: ReturnType<typeof useMessages>,
  section: OpenBotHubSection,
): string {
  return m(OPENBOT_SECTION_LABELS[section] ?? msg("Bots & channels"));
}

function OpenBotNotificationsSection({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const m = useMessages();
  const theme = useTheme();
  const agentFilter = useAtomValue(openbotNotificationFilterAtom);

  return (
    <View layout={{ gap: 20 }}>
      <GroupedSection title={m(msg("Bot notifications"))}>
        <ToggleRow
          title={m(msg("Only my agents"))}
          description={m(
            msg("Silence alerts from bots marked as belonging to other members on shared servers."),
          )}
          value={agentFilter.onlyMyAgents}
          onChange={(value) => setOpenBotOnlyMyAgents(appAtomRegistry, value)}
        />
        {agentFilter.onlyMyAgents && bots.length > 0 ? (
          <View
            layout={{
              gap: 6,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 8,
              paddingBottom: 10,
            }}
          >
            {bots.map((bot) => {
              const hidden = bot.hiddenAt != null;
              const mine = isMyOpenBotAgent(agentFilter, environmentId, bot.id, hidden);
              return (
                <View
                  key={bot.id}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    paddingTop: 4,
                    paddingBottom: 4,
                  }}
                >
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
                      {bot.name}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {mine ? m(msg("My agent")) : m(msg("Other member"))}
                    </Text>
                  </View>
                  <Button
                    compact
                    tone={mine ? "primary" : "secondary"}
                    label={mine ? m(msg("My agent")) : m(msg("Other member"))}
                    onPress={() =>
                      toggleOpenBotAgentOwnership(appAtomRegistry, environmentId, bot.id, hidden)
                    }
                  />
                </View>
              );
            })}
          </View>
        ) : null}
      </GroupedSection>
      <OpenBotNotificationSoundSection />
    </View>
  );
}
