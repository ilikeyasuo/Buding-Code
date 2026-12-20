import { useEffect, useEffectEvent } from "react";

import { useOpenBotEnvironments } from "../../state/botProjects";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { openBotDialog } from "../BotDialog";
import { openChannelDialog } from "../channels/ChannelDialog";
import { openBotDashboard } from "../sidebar/BotDashboard";
import {
  openOpenBotWorkspaceModal,
  type OpenBotWorkspaceModal,
} from "../sidebar/OpenBotWorkspaceModalsHost";
import { useDockPreference, useIslandPreference } from "./bots/preferences";
import { openScreenAsk } from "./bots/screenAskStore";

const WORKSPACE_ACTION_PREFIX = "openbot.workspace.";

const WORKSPACE_TOOLS = new Set<OpenBotWorkspaceModal>([
  "tasks",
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
  const environments = useOpenBotEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [island, updateIsland] = useIslandPreference();
  const [dock, updateDock] = useDockPreference();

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
      const anyVisible = island.enabled || dock.enabled;
      if (anyVisible) {
        updateIsland({ enabled: false });
        updateDock({ enabled: false });
      } else {
        updateDock({ enabled: true });
      }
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

  return null;
}
