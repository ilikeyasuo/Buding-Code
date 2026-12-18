import { useAtomValue } from "@effect/atom-react";
import { COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { openBotEnvironmentsAtom } from "../../../state/botProjects";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { toastManager } from "../../ui/toast";

const openBotComputerUseStatesAtom = Atom.make((get) =>
  get(openBotEnvironmentsAtom).map((env) => ({
    environmentId: env.environmentId,
    snapshot: AsyncResult.getOrElse(
      get(serverEnvironment.openbotComputerUse({ environmentId: env.environmentId, input: {} })),
      () => null,
    ),
  })),
).pipe(Atom.withLabel("web-openbot-computer-use-states"));

function DesktopComputerUseOverlayBridge() {
  const gt = useGT();
  const entries = useAtomValue(openBotComputerUseStatesAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const runAction = useAtomCommand(serverEnvironment.openbotComputerUseAction);

  const activeEntry =
    entries.find(
      (entry) =>
        entry.environmentId === primaryEnvironmentId &&
        entry.snapshot?.enabled &&
        !entry.snapshot.emergencyStopped,
    ) ??
    entries.find((entry) => entry.snapshot?.enabled && !entry.snapshot.emergencyStopped) ??
    null;
  const hasAnySnapshot = entries.some((entry) => entry.snapshot !== null);
  const overlayActive = activeEntry !== null;
  const overlayTargetApp = activeEntry?.snapshot?.targetApp ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize native Electron highlight overlay and tray menu with global Computer Use active state.
  useEffect(() => {
    const botPanels = window.desktopBridge?.botPanels;
    if (!botPanels || !hasAnySnapshot) return;
    void botPanels.command({
      type: "computerUseOverlay",
      active: overlayActive,
      targetApp: overlayTargetApp,
    });
  }, [hasAnySnapshot, overlayActive, overlayTargetApp]);

  const handleEmergencyStop = useEffectEvent(() => {
    const activeTargets = entries
      .filter((entry) => entry.snapshot?.enabled && !entry.snapshot.emergencyStopped)
      .map((entry) => entry.environmentId);
    const targets =
      activeTargets.length > 0 ? activeTargets : primaryEnvironmentId ? [primaryEnvironmentId] : [];
    if (targets.length === 0) return;
    void Promise.all(
      targets.map((environmentId) =>
        runAction({
          environmentId,
          input: { _tag: "emergencyStop", stopped: true },
        }),
      ),
    ).then((results) => {
      if (results.some((res) => res._tag === "Success")) {
        toastManager.add({ type: "info", title: gt`Emergency Stop activated` });
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe globally to Electron system tray Emergency Stop menu action.
  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (!onMenuAction) return;
    return onMenuAction((menuAction) => {
      if (menuAction !== COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION) return;
      handleEmergencyStop();
    });
  }, []);

  return null;
}

export function ComputerUseOverlayBridge() {
  if (!window.desktopBridge?.botPanels && !window.desktopBridge?.onMenuAction) {
    return null;
  }
  return <DesktopComputerUseOverlayBridge />;
}
