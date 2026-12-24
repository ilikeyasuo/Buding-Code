import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useLayoutEffect, useState } from "react";
import { Platform } from "nitro-ui-core";
import {
  createBottomTabNavigator,
  createStackNavigator,
  NavigationContainer,
} from "nitro-ui-navigation";

import pullRequestIcon from "./assets/pull-request.png";
import barChartFillIcon from "./ui/icons/pierre/bar-chart-fill.svg";
import barChartIcon from "./ui/icons/pierre/bar-chart.svg";
import commentFillIcon from "./ui/icons/pierre/comment-fill.svg";
import commentIcon from "./ui/icons/pierre/comment.svg";
import gearFillIcon from "./ui/icons/pierre/gear-fill.svg";
import gearIcon from "./ui/icons/pierre/gear.svg";
import pierrePullRequestFillIcon from "./ui/icons/pierre/pull-request-fill.svg";
import pierrePullRequestIcon from "./ui/icons/pierre/pull-request.svg";
import squircleDotFillIcon from "./ui/icons/pierre/squircle-dot-fill.svg";
import squircleDotIcon from "./ui/icons/pierre/squircle-dot.svg";
import { installStoreUpdateChecks } from "./features/appStore/storeUpdate.ts";
import { ConnectDeviceApprovalCoordinator } from "./features/connection/ConnectDeviceApprovalCoordinator.tsx";
import { WelcomeCoordinator } from "./features/connection/WelcomeCoordinator.tsx";
import { HomeScreen } from "./features/home/HomeScreen.tsx";
import { IssuesScreen } from "./features/issues/IssuesScreen.tsx";
import { HardwareKeyboardCommandProvider } from "./features/keyboard/HardwareKeyboardCommandProvider.tsx";
import { ForgeListScreen } from "./features/forge/forgeList.tsx";
import { OpenBotAppLockCoordinator } from "./features/openbot/OpenBotAppLock.tsx";
import { isRatingAskDue, withRecordedRatingUse } from "./features/rating-ask/ratingAsk.ts";
import { installSupportLogCapture } from "./features/support/supportLogCapture.ts";
import { OpenBotBotScreen } from "./features/openbot/OpenBotBotScreen.tsx";
import { OpenBotChannelScreen } from "./features/openbot/OpenBotChannelScreen.tsx";
import { OpenBotChannelSettingsScreen } from "./features/openbot/OpenBotChannelSettingsScreen.tsx";
import { OpenBotScreen } from "./features/openbot/OpenBotScreen.tsx";
import {
  OpenBotSectionScreen,
  openBotSectionTitle,
} from "./features/openbot/OpenBotSectionScreen.tsx";
import { useOpenBotUnreadBadge } from "./features/openbot/useOpenBotUnreadBadge.ts";
import { SettingsTab } from "./features/settings/SettingsTab.tsx";
import { installIncomingShareRuntime } from "./features/sharing/incomingShareRuntime.ts";
import { installAgentThreadRowLayout } from "./features/home/agentThreadRowLayout.ts";
import { installAppShortcuts } from "./features/shortcuts/appShortcutsRuntime.ts";
import { installAppIntents } from "./features/intents/intentsRuntime.ts";
import { GlobalVoiceInputControl } from "./features/voice/GlobalVoiceInputControl.tsx";
import { UsageAccountScreen } from "./features/usage/UsageAccountScreen.tsx";
import { UsageScreen } from "./features/usage/UsageScreen.tsx";
import { WidgetSyncCoordinator } from "./widgets/WidgetSyncCoordinator.tsx";
import { useMessages } from "./i18n/messages.ts";
import { createSheetSplitNavigator } from "./navigation/createSheetSplitNavigator.tsx";
import { detailScreens } from "./navigation/detailScreens.tsx";
import {
  NAVIGATION_TAB_LABELS,
  type NavigationTab,
  visibleNavigationTabs,
} from "./navigation/navigationTabs.ts";
import { routePresentation } from "./navigation/routePresentations.ts";
import {
  attachRootNavigation,
  flushRootNavigation,
  installAppLinks,
  openAppLink,
  openNewChatWithDraft,
  recordRootNavigationState,
  syncComposeTabVisibility,
} from "./navigation/rootNavigation.ts";
import { SplitEmptyDetail } from "./navigation/SplitEmptyDetail.tsx";
import { subscribeTabSplitLayout } from "./navigation/splitView.ts";
import type {
  BotsStackRoutes,
  RootRoutes,
  TabRoutes,
  TabStackRoutes,
  UsageRoutes,
} from "./routes.ts";
import { beginNewChat, restoreUnsentNewChats } from "./state/newChat.ts";
import { preferencesAtom, preferencesLoadedAtom, savePreferences } from "./state/preferences.ts";
import { installIdleThreadPages } from "./state/threads.ts";
import { appAtomRegistry } from "./state/registry.ts";
import { workspaceConnections } from "./state/threadList.ts";
import { installMovedThreadDrafts } from "./state/threadRun.ts";
import { onAppStateChange } from "./platform/deviceSignals.ts";
import { flushComposerDrafts } from "./state/composerDrafts.ts";
import { useAppearanceTypography } from "./ui/fonts.ts";
import { buildAndroidChromeConfigJson, useTheme } from "./ui/theme.ts";
import { installComposeTab, setAlertButtonTitles, setAndroidNavigationStyle } from "./ui/uikit.ts";

const Tabs = createBottomTabNavigator<TabRoutes>();
const RootStack = createStackNavigator<RootRoutes>();
const UsageStack = createStackNavigator<UsageRoutes>();
// Tab roots sit in native split navigators (collapsing to a single stack on phones and expanding
// to sidebar + detail columns on iPad, iPhone Duo, foldables, and tablets).
const TabStack = createSheetSplitNavigator<TabStackRoutes>();
const BotsStack = createSheetSplitNavigator<BotsStackRoutes>();

/** Selector-scoped visible tab list so unrelated preference changes never re-render TabsScreen. */
const visibleTabsKeyAtom = Atom.map(preferencesAtom, (prefs) =>
  visibleNavigationTabs(prefs.navigationTabOrder, prefs.hiddenNavigationTabs).join(","),
).pipe(Atom.keepAlive);

function ChatsTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="Chats"
      initialRouteName="Chats"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="chats" />}
    >
      <TabStack.Screen
        name="Chats"
        component={HomeScreen}
        options={{ title: m(msg({ context: "navigation tab, list of chat threads" })`Chats`) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function PullRequestsTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="PullRequests"
      initialRouteName="PullRequestList"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="forge" />}
    >
      <TabStack.Screen
        name="PullRequestList"
        component={ForgeListScreen}
        options={{ title: m(msg("Pull requests")) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function IssuesTab() {
  const m = useMessages();
  return (
    <TabStack.Navigator
      tabName="IssuesTab"
      initialRouteName="IssueList"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="issues" />}
    >
      <TabStack.Screen
        name="IssueList"
        component={IssuesScreen}
        options={{ title: m(msg({ context: "screen title, list of issues" })`Issues`) }}
      />
      {detailScreens(m)}
    </TabStack.Navigator>
  );
}

function UsageTab() {
  const m = useMessages();
  return (
    <UsageStack.Navigator initialRouteName="Usage">
      <UsageStack.Screen
        name="Usage"
        component={UsageScreen}
        options={{ title: m(msg({ context: "navigation tab, provider usage limits" })`Usage`) }}
      />
      <UsageStack.Screen
        name="UsageAccount"
        component={UsageAccountScreen}
        options={{ title: m(msg({ context: "screen title" })`Account`) }}
      />
    </UsageStack.Navigator>
  );
}

function BotsTab() {
  const m = useMessages();
  return (
    <BotsStack.Navigator
      tabName="BotsTab"
      initialRouteName="OpenBot"
      screenOptions={routePresentation}
      placeholder={<SplitEmptyDetail kind="bots" />}
    >
      <BotsStack.Screen
        name="OpenBot"
        component={OpenBotScreen}
        options={{ title: m(msg("Bots & channels")) }}
      />
      <BotsStack.Screen
        name="OpenBotSection"
        component={OpenBotSectionScreen}
        options={({ route }) => ({
          title: openBotSectionTitle(m, route.params.section),
        })}
      />
      <BotsStack.Screen
        name="OpenBotChannel"
        component={OpenBotChannelScreen}
        options={{ title: m(msg("Channel")) }}
      />
      <BotsStack.Screen
        name="OpenBotChannelSettings"
        component={OpenBotChannelSettingsScreen}
        options={({ route }) => ({
          title:
            route.params.channelId === null ? m(msg("New channel")) : m(msg("Channel settings")),
        })}
      />
      <BotsStack.Screen
        name="OpenBotBot"
        component={OpenBotBotScreen}
        options={({ route }) => ({
          title: route.params.botId === null ? m(msg("New bot")) : m(msg("Bot")),
        })}
      />
      {detailScreens(m)}
    </BotsStack.Navigator>
  );
}

const ROUTE_FOR_TAB: Readonly<Record<NavigationTab, keyof TabRoutes>> = {
  threads: "Chats",
  bots: "BotsTab",
  pullRequests: "PullRequests",
  issues: "IssuesTab",
  usage: "UsageTab",
};

export function App() {
  // Restore unsent threads once navigation mounts.
  useEffect(() => {
    installAppLinks();
    void restoreUnsentNewChats();
    // iOS can suspend the app before a debounced draft save runs.
    const stopDraftFlush = onAppStateChange((state) => {
      if (state === "active") void restoreUnsentNewChats();
      else void flushComposerDrafts();
    });
    const stopShortcuts = installAppShortcuts();
    const stopSupportLog = installSupportLogCapture();
    const stopIntents = installAppIntents();
    const stopShares = installIncomingShareRuntime();
    const stopSplitSync = subscribeTabSplitLayout(syncComposeTabVisibility);
    const stopAgentRowLayout = installAgentThreadRowLayout();
    const stopMovedThreadDrafts = installMovedThreadDrafts();
    const stopIdleThreadPages = installIdleThreadPages();
    const stopStoreUpdateChecks = installStoreUpdateChecks();
    return () => {
      stopMovedThreadDrafts();
      stopIdleThreadPages();
      stopStoreUpdateChecks();
      stopDraftFlush();
      stopAgentRowLayout();
      stopShortcuts();
      stopSupportLog();
      stopIntents();
      stopShares();
      stopSplitSync();
    };
  }, []);

  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ConnectDeviceApprovalCoordinator />
      <RatingAskGateCoordinator />
      <WidgetSyncCoordinator />
      <NavigationContainer
        ref={attachRootNavigation}
        onReady={flushRootNavigation}
        // Compact stacks hide the tab bar over pushed screens; expanded split views keep it beside
        // the sidebar (hiding on iOS only when the user collapses the sidebar into detail-only).
        onStateChange={() => {
          syncComposeTabVisibility();
          recordRootNavigationState();
        }}
      >
        <RootStack.Navigator initialRouteName="Tabs">
          <RootStack.Screen name="Tabs" component={TabsScreen} options={{ headerShown: false }} />
        </RootStack.Navigator>
      </NavigationContainer>
      <OpenBotAppLockCoordinator />
      <WelcomeCoordinator />
      <GlobalVoiceInputControl />
      <HardwareKeyboardCommandProvider />
    </RegistryContext.Provider>
  );
}

let ratingAskPromptedThisLaunch = false;

function RatingAskGateCoordinator() {
  const loaded = useAtomValue(preferencesLoadedAtom);
  const ratingAsk = useAtomValue(preferencesAtom, (prefs) => prefs.ratingAsk);

  useEffect(() => {
    if (!loaded) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const visit = () => {
      const updated = withRecordedRatingUse(ratingAsk);
      const effective = updated ?? ratingAsk;
      if (updated) void savePreferences({ ratingAsk: updated });
      if (timer || ratingAskPromptedThisLaunch || !isRatingAskDue(effective)) return;
      timer = setTimeout(() => {
        if (ratingAskPromptedThisLaunch) return;
        ratingAskPromptedThisLaunch = true;
        void savePreferences({ ratingAsk: { ...effective, lastAsked: Date.now() } });
        openAppLink({ kind: "settings", screen: { name: "RateApp" } });
      }, 1_500);
    };
    visit();
    const stop = onAppStateChange((state) => {
      if (state === "active") visit();
    });
    return () => {
      if (timer) clearTimeout(timer);
      stop();
    };
  }, [loaded, ratingAsk]);

  return null;
}

function NativeChromeSync() {
  const theme = useTheme();
  const { uiFonts } = useAppearanceTypography();
  const hasConnections = useAtomValue(
    workspaceConnections.environmentsAtom,
    (envs) => envs.length > 0,
  );
  useEffect(() => {
    try {
      setAndroidNavigationStyle(
        buildAndroidChromeConfigJson({
          theme,
          hasConnections,
          uiFont: uiFonts.regular,
          uiFontMedium: uiFonts.medium,
        }),
      );
    } catch {
      // Non-fatal on stub runtimes.
    }
  }, [theme, hasConnections, uiFonts]);
  return null;
}

function TabsScreen() {
  const m = useMessages();
  const botsBadge = useOpenBotUnreadBadge();
  const visibleTabsKey = useAtomValue(visibleTabsKeyAtom);
  const visibleTabs = (
    visibleTabsKey ? visibleTabsKey.split(",") : []
  ) as ReadonlyArray<NavigationTab>;
  // Saved tabs arrive after the first render and remount the navigator. Only a change after that,
  // which the user makes in Settings, keeps them on Settings.
  const preferencesLoaded = useAtomValue(preferencesLoadedAtom);
  const [launchTabsKey, setLaunchTabsKey] = useState<string>();
  const [tabsEdited, setTabsEdited] = useState(false);
  if (preferencesLoaded && launchTabsKey === undefined) setLaunchTabsKey(visibleTabsKey);
  else if (launchTabsKey !== undefined && launchTabsKey !== visibleTabsKey && !tabsEdited)
    setTabsEdited(true);
  const homeTab = visibleTabs.includes("threads") ? "threads" : visibleTabs[0];
  const initialRouteName: keyof TabRoutes =
    tabsEdited || !homeTab ? "SettingsTab" : ROUTE_FOR_TAB[homeTab];

  const composeTitle = m(msg("New chat"));
  const cancelTitle = m(msg("Cancel"));
  const okTitle = m(msg("OK"));

  // The compose button floats beside the native tab bar (T3UIKit), like apps/mobile's. Installing
  // it decides whether the system tab bar shows, which has to be settled before UIKit first lays
  // the tabs out: decided later, the iPhone Duo's rail comes up without its tabs. A layout effect
  // is queued before that first pass; a passive effect lands on either side of it.
  useLayoutEffect(() => {
    const activeTabs = (
      visibleTabsKey ? visibleTabsKey.split(",") : []
    ) as ReadonlyArray<NavigationTab>;
    // Selected-state symbols per tab, in active tab order: Chats and Bots fill their bubbles like apps/mobile.
    const selectedSymbols = activeTabs.map((tab) =>
      tab === "threads"
        ? "text.bubble.fill"
        : tab === "bots"
          ? "bubble.left.and.bubble.right.fill"
          : "",
    );
    installComposeTab(composeTitle, "square.and.pencil", selectedSymbols, () => {
      beginNewChat();
      openNewChatWithDraft();
    });
  }, [composeTitle, visibleTabsKey]);

  useEffect(() => setAlertButtonTitles(cancelTitle, okTitle), [cancelTitle, okTitle]);

  return (
    <>
      {Platform.OS === "android" ? <NativeChromeSync /> : null}
      <Tabs.Navigator key={visibleTabsKey} initialRouteName={initialRouteName}>
        {visibleTabs.map((tab) => {
          switch (tab) {
            case "threads":
              return (
                <Tabs.Screen
                  key="Chats"
                  name="Chats"
                  component={ChatsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.threads),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "text.bubble" },
                      android: commentIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: commentFillIcon,
                    }),
                  }}
                />
              );
            case "bots":
              return (
                <Tabs.Screen
                  key="BotsTab"
                  name="BotsTab"
                  component={BotsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.bots),
                    ...(botsBadge !== undefined ? { tabBarBadge: botsBadge } : {}),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "bubble.left.and.bubble.right" },
                      android: commentIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: commentFillIcon,
                    }),
                  }}
                />
              );
            case "pullRequests":
              return (
                <Tabs.Screen
                  key="PullRequests"
                  name="PullRequests"
                  component={PullRequestsTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.pullRequests),
                    tabBarIcon: Platform.select({
                      ios: pullRequestIcon,
                      android: pierrePullRequestIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: pierrePullRequestFillIcon,
                    }),
                  }}
                />
              );
            case "issues":
              return (
                <Tabs.Screen
                  key="IssuesTab"
                  name="IssuesTab"
                  component={IssuesTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.issues),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "smallcircle.filled.circle" },
                      android: squircleDotIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: squircleDotFillIcon,
                    }),
                  }}
                />
              );
            case "usage":
              return (
                <Tabs.Screen
                  key="UsageTab"
                  name="UsageTab"
                  component={UsageTab}
                  options={{
                    title: m(NAVIGATION_TAB_LABELS.usage),
                    tabBarIcon: Platform.select({
                      ios: { sfSymbol: "chart.bar.xaxis" },
                      android: barChartIcon,
                    }),
                    tabBarSelectedIcon: Platform.select({
                      ios: undefined,
                      android: barChartFillIcon,
                    }),
                  }}
                />
              );
          }
        })}
        <Tabs.Screen
          key="SettingsTab"
          name="SettingsTab"
          component={SettingsTab}
          options={{
            title: m(msg("Settings")),
            tabBarIcon: Platform.select({
              ios: { sfSymbol: "gearshape" },
              android: gearIcon,
            }),
            tabBarSelectedIcon: Platform.select({
              ios: undefined,
              android: gearFillIcon,
            }),
          }}
        />
      </Tabs.Navigator>
    </>
  );
}
