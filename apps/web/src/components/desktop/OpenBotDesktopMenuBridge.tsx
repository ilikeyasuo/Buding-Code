import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { DesktopNotificationClickEvent, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { readAloudController } from "../../speech/readAloud";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { revealThreadPopout } from "../../threadPopoutStore";
import { openBotDialog } from "../BotDialog";
import { openChannelDialog } from "../channels/ChannelDialog";
import { toastReadAloudError } from "../chat/ReadAloudButton";
import {
  openBotDashboard,
  openOpenBotWorkspaceModal,
  type OpenBotWorkspaceModal,
} from "../sidebar/OpenBotWorkspaceModalsHost";
import { toastManager } from "../ui/toast";
import {
  useBrowserDockPreference,
  useDockPreference,
  useIslandPreference,
} from "./bots/preferences";
import { openScreenAsk } from "./bots/screenAskStore";

const SELECTION_SPEECH_ID = "openbot:selection-speech";

const WORKSPACE_ACTION_PREFIX = "openbot.workspace.";
const CUA_EMERGENCY_STOP_PREFIX = "openbot.computer-use.emergency-stop:";

const WORKSPACE_TOOLS = new Set<OpenBotWorkspaceModal>([
  "tasks",
  "followUps",
  "archivedThreads",
  "spreadsheet",
  "meet",
  "search",
  "schedule",
  "workflows",
  "email",
  "crm",
  "vault",
  "integrations",
  "tables",
  "routineFeed",
  "marketplace",
  "library",
]);

export function OpenBotDesktopMenuBridge() {
  const gt = useGT();
  const navigate = useNavigate();
  const environments = useOpenBotEnvironments();
  const threads = useQuietThreadShells();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [island, updateIsland] = useIslandPreference();
  const [dock, updateDock] = useDockPreference();
  const [browserDock, updateBrowserDock] = useBrowserDockPreference();
  const runRemoteDesktop = useAtomCommand(serverEnvironment.remoteDesktopAction, {
    reportFailure: false,
  });
  const runComputerUse = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
  });
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const stopAllRemoteDesktopSessions = useEffectEvent(async () => {
    let disconnected = 0;
    await Promise.all(
      environments.map(async (env) => {
        const statusResult = await runRemoteDesktop({
          environmentId: env.environmentId,
          input: { _tag: "refreshStatus" },
        });
        const sessions =
          statusResult._tag === "Success" && statusResult.value._tag === "snapshot"
            ? statusResult.value.snapshot.activeSessions
            : [];
        await Promise.all(
          sessions.map(async (session) => {
            const res = await runRemoteDesktop({
              environmentId: env.environmentId,
              input: { _tag: "disconnectSession", sessionId: session.sessionId },
            });
            if (res._tag === "Success") disconnected += 1;
          }),
        );
      }),
    );
    void window.desktopBridge?.remoteDesktopCapturer
      ?.setActiveSessions?.([])
      .catch(() => undefined);
    toastManager.add({
      type: "info",
      title:
        disconnected > 0
          ? gt`Stopped ${{ count: disconnected }} remote desktop sessions`
          : gt`Stopped all remote desktop sessions`,
    });
  });

  const emergencyStopAgentComputerUse = useEffectEvent(async (agentId: string) => {
    const matchingEnvs = environments.filter((env) => {
      const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
      return bots.some((bot) => bot.id === agentId);
    });
    const targetEnvs = matchingEnvs.length > 0 ? matchingEnvs : environments;
    const matchingProjectKeys = new Set<string>();
    let targetName = agentId;
    for (const env of matchingEnvs) {
      const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
      const bot = bots.find((entry) => entry.id === agentId);
      if (bot) {
        targetName = bot.name;
        matchingProjectKeys.add(`${env.environmentId}:${bot.projectId}`);
      }
    }
    const agentRunningThreads = threads.filter(
      (thread) =>
        matchingProjectKeys.has(`${thread.environmentId}:${thread.projectId}`) &&
        resolveThreadWorkingStartedAt(thread) !== null,
    );
    await Promise.all([
      ...targetEnvs.map((env) =>
        runComputerUse({
          environmentId: env.environmentId,
          input: { _tag: "emergencyStop", stopped: true },
        }),
      ),
      ...agentRunningThreads.map((thread) =>
        interruptTurn({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        }),
      ),
    ]);
    toastManager.add({
      type: "info",
      title: gt`Emergency stop triggered for ${{ name: targetName }}`,
    });
  });

  const targetEnvironmentId =
    (primaryEnvironmentId && environments.some((env) => env.environmentId === primaryEnvironmentId)
      ? primaryEnvironmentId
      : environments[0]?.environmentId) ?? null;

  const handleAction = useEffectEvent((action: string) => {
    if (action === "openbot.new-bot") {
      if (targetEnvironmentId) {
        openBotDialog({ kind: "create", environmentId: targetEnvironmentId });
      }
      return;
    }
    if (action === "openbot.new-channel") {
      if (targetEnvironmentId) {
        openChannelDialog(targetEnvironmentId);
      }
      return;
    }
    if (action === "openbot.screen-ask") {
      const desktopScreenAsk = window.desktopBridge?.screenAsk;
      if (desktopScreenAsk) {
        void desktopScreenAsk.openOverlay();
      } else {
        openScreenAsk({ environmentId: targetEnvironmentId });
      }
      return;
    }
    if (action === "openbot.toggle-bot-panels") {
      const anyVisible = island.enabled || dock.enabled || browserDock.browserDockEnabled;
      if (anyVisible) {
        updateIsland({ enabled: false });
        updateDock({ enabled: false });
        updateBrowserDock({ browserDockEnabled: false });
      } else {
        updateDock({ enabled: true });
      }
      return;
    }
    if (action === "openbot.toggle-browser-dock") {
      updateBrowserDock({ browserDockEnabled: !browserDock.browserDockEnabled });
      return;
    }
    if (action === "openbot.remote-desktop.stop-all") {
      void stopAllRemoteDesktopSessions();
      return;
    }
    if (action.startsWith(CUA_EMERGENCY_STOP_PREFIX)) {
      const agentId = action.slice(CUA_EMERGENCY_STOP_PREFIX.length).trim();
      if (agentId) {
        void emergencyStopAgentComputerUse(agentId);
      } else {
        window.dispatchEvent(new CustomEvent("bud:openbot-stop-all-agents"));
      }
      return;
    }
    if (action === "openbot.stop-all-agents" || action === "openbot.computer-use.emergency-stop") {
      window.dispatchEvent(new CustomEvent("bud:openbot-stop-all-agents"));
      return;
    }
    if (action === "openbot.previous-agent") {
      window.dispatchEvent(
        new CustomEvent("bud:openbot-switch-agent", { detail: { direction: -1 } }),
      );
      return;
    }
    if (action === "openbot.next-agent") {
      window.dispatchEvent(
        new CustomEvent("bud:openbot-switch-agent", { detail: { direction: 1 } }),
      );
      return;
    }
    if (action === "openbot.toggle-dictation") {
      window.dispatchEvent(new CustomEvent("bud:toggle-dictation"));
      return;
    }
    if (action === "openbot.workspace.dashboard") {
      openBotDashboard("cards");
      return;
    }
    if (action.startsWith(WORKSPACE_ACTION_PREFIX)) {
      const tool = action.slice(WORKSPACE_ACTION_PREFIX.length);
      if (WORKSPACE_TOOLS.has(tool as OpenBotWorkspaceModal)) {
        openOpenBotWorkspaceModal(tool as OpenBotWorkspaceModal);
      }
    }
  });

  const handleSelectionSpeechTrigger = useEffectEvent(
    async (payload: { readonly text: string; readonly fromFocusedApp: boolean }) => {
      const current = readAloudController.getSnapshot();
      if (
        current.id === SELECTION_SPEECH_ID &&
        current.status !== "idle" &&
        current.status !== "error"
      ) {
        readAloudController.stop();
        return;
      }
      const inAppSelection = payload.fromFocusedApp
        ? (window.getSelection()?.toString().trim() ?? "")
        : "";
      const text = payload.text.trim() || inAppSelection;
      if (!text) {
        toastManager.add({
          type: "info",
          title: gt`No selected text found to read aloud`,
        });
        return;
      }
      const readAloud = getClientSettings().readAloud;
      const effectiveSettings =
        readAloud.provider === "off" ? { ...readAloud, provider: "system" as const } : readAloud;
      await readAloudController.start(SELECTION_SPEECH_ID, text, effectiveSettings);
      toastReadAloudError(SELECTION_SPEECH_ID, gt`Could not read selected text aloud`);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to native Electron application menu actions for OpenBot shortcuts.
  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (!onMenuAction) return;
    return onMenuAction((action) => {
      if (action.startsWith("openbot.")) {
        handleAction(action);
      }
    });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to Electron global selection read-aloud shortcut triggers.
  useEffect(() => {
    const selectionSpeech = readOpenBotDesktopBridge()?.selectionSpeech;
    if (!selectionSpeech) return;
    return selectionSpeech.onTrigger((payload) => {
      void handleSelectionSpeechTrigger(payload);
    });
  }, []);

  const handleNotificationClick = useEffectEvent((event: DesktopNotificationClickEvent) => {
    const kind = event.data.kind;
    const environmentId = event.data.environmentId as EnvironmentId | undefined;
    const threadId = event.data.threadId as ThreadId | undefined;
    const channelId = event.data.channelId;

    if (kind === "thread" && environmentId && threadId) {
      const threadRef = { environmentId, threadId };
      if (revealThreadPopout(threadRef)) return;
      window.focus();
      void window.desktopBridge?.revealWindow?.().catch(() => undefined);
      void navigate({
        to: "/$environmentId/$threadId",
        params: threadRef,
      });
      return;
    }

    if (kind === "channel" && environmentId && channelId) {
      window.focus();
      void window.desktopBridge?.revealWindow?.().catch(() => undefined);
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId, channelId },
      });
      return;
    }

    window.focus();
    void window.desktopBridge?.revealWindow?.().catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reveals the window and navigates to the target thread or channel when the user clicks an OpenBot native desktop notification.
  useEffect(() => {
    const bridge = readOpenBotDesktopBridge();
    const notifications = bridge?.desktopNotifications ?? bridge?.notifications;
    if (!notifications?.onClick) return;
    return notifications.onClick((event) => {
      handleNotificationClick(event);
    });
  }, []);

  return null;
}
