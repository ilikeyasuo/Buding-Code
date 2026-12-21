import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { readAloudController } from "../../speech/readAloud";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { openBotDialog } from "../BotDialog";
import { openChannelDialog } from "../channels/ChannelDialog";
import { toastReadAloudError } from "../chat/ReadAloudButton";
import { openBotDashboard } from "../sidebar/BotDashboard";
import {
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
  const environments = useOpenBotEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [island, updateIsland] = useIslandPreference();
  const [dock, updateDock] = useDockPreference();
  const [browserDock, updateBrowserDock] = useBrowserDockPreference();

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
    if (
      action === "openbot.stop-all-agents" ||
      action === "openbot.computer-use.emergency-stop" ||
      action === "openbot.remote-desktop.stop-all"
    ) {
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reveals the main window when the user clicks an OpenBot native desktop notification.
  useEffect(() => {
    const bridge = readOpenBotDesktopBridge();
    const notifications = bridge?.desktopNotifications ?? bridge?.notifications;
    if (!notifications?.onClick) return;
    return notifications.onClick(() => {
      void window.desktopBridge?.revealWindow?.();
    });
  }, []);

  return null;
}
