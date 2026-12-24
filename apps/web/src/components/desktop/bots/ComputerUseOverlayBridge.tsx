import { useAtomValue } from "@effect/atom-react";
import {
  COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION,
  type DesktopBotDisplay,
} from "@t3tools/contracts/ipc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { openBotEnvironmentsAtom } from "../../../state/botProjects";
import { usePrimaryEnvironmentId } from "../../../state/environments";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { toastManager } from "../../ui/toast";

const EMERGENCY_STOP_AGENT_PREFIX = `${COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION}:`;

const openBotComputerUseStatesAtom = Atom.make((get) =>
  get(openBotEnvironmentsAtom).map((env) => ({
    environmentId: env.environmentId,
    snapshot: AsyncResult.getOrElse(
      get(serverEnvironment.openbotComputerUse({ environmentId: env.environmentId, input: {} })),
      () => null,
    ),
    clientComputer: AsyncResult.getOrElse(
      get(serverEnvironment.openbotClientComputer({ environmentId: env.environmentId, input: {} })),
      () => null,
    ),
    remoteDesktop:
      AsyncResult.getOrElse(
        get(serverEnvironment.openbotExtensions({ environmentId: env.environmentId, input: {} })),
        () => null,
      )?.remoteDesktop ?? null,
    bots: AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [],
  })),
).pipe(Atom.withLabel("web-openbot-computer-use-states"));

function resolveActiveDisplayBounds(
  displays: readonly DesktopBotDisplay[],
  selectedDisplayId: string | null,
  fallbackDisplaySize: { readonly width: number; readonly height: number } | null,
): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
} | null {
  if (displays.length > 0) {
    const matched =
      (selectedDisplayId !== null
        ? displays.find((display) => String(display.id) === selectedDisplayId)
        : undefined) ??
      displays.find((display) => display.main) ??
      displays.find((display) => display.primary) ??
      displays[0];
    if (matched && matched.bounds.width > 0 && matched.bounds.height > 0) {
      return {
        x: matched.bounds.x,
        y: matched.bounds.y,
        width: matched.bounds.width,
        height: matched.bounds.height,
      };
    }
  }
  if (fallbackDisplaySize && fallbackDisplaySize.width > 0 && fallbackDisplaySize.height > 0) {
    return {
      x: 0,
      y: 0,
      width: fallbackDisplaySize.width,
      height: fallbackDisplaySize.height,
    };
  }
  return null;
}

function DesktopComputerUseOverlayBridge() {
  const gt = useGT();
  const entries = useAtomValue(openBotComputerUseStatesAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const runComputerUseAction = useAtomCommand(serverEnvironment.openbotComputerUseAction);
  const runClientComputerAction = useAtomCommand(serverEnvironment.openbotClientComputerAction);
  const [displays, setDisplays] = useState<readonly DesktopBotDisplay[]>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track live Electron display geometry from botPanels so the CUA overlay targets real active display bounds.
  useEffect(() => {
    const botPanels = window.desktopBridge?.botPanels;
    if (!botPanels) return;
    let active = true;
    const refresh = () => {
      void botPanels.displays().then(
        (screens) => {
          if (active) setDisplays(screens.displays);
        },
        () => undefined,
      );
    };
    refresh();
    const unsubscribe = botPanels.onDisplaysChanged(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const activeHostEntry =
    entries.find(
      (entry) =>
        entry.environmentId === primaryEnvironmentId &&
        entry.snapshot?.enabled &&
        !entry.snapshot.emergencyStopped,
    ) ??
    entries.find((entry) => entry.snapshot?.enabled && !entry.snapshot.emergencyStopped) ??
    null;

  const activeRemoteSessions = entries.flatMap((entry) =>
    (entry.clientComputer?.sessions ?? [])
      .filter((session) => session.active && !session.stopped)
      .map((session) => ({
        environmentId: entry.environmentId,
        tapId: session.tapId,
        serverId: session.serverId,
        agentId: session.agentId,
        name: session.agentName,
      })),
  );

  // Build deduplicated list of active Computer Use bot sessions for per-bot Emergency Stop.
  const sessionMap = new Map<string, { readonly agentId: string; readonly name: string }>();
  for (const session of activeRemoteSessions) {
    if (!sessionMap.has(session.agentId)) {
      sessionMap.set(session.agentId, { agentId: session.agentId, name: session.name });
    }
  }
  if (activeHostEntry) {
    for (const bot of activeHostEntry.bots) {
      if (!sessionMap.has(bot.id)) {
        sessionMap.set(bot.id, { agentId: bot.id, name: bot.name });
      }
    }
  }
  const overlaySessions = [...sessionMap.values()].slice(0, 32);
  const overlaySessionsKey = overlaySessions
    .map((session) => `${session.agentId}\u0000${session.name}`)
    .join("\u0001");

  const hasAnySnapshot = entries.some(
    (entry) => entry.snapshot !== null || entry.clientComputer !== null,
  );
  const overlayActive = activeHostEntry !== null || activeRemoteSessions.length > 0;
  const overlayTargetApp = activeHostEntry?.snapshot?.targetApp ?? null;
  const selectedDisplayId = activeHostEntry?.remoteDesktop?.selectedDisplayId ?? null;
  const clientDeviceDisplays = entries.flatMap((entry) =>
    (entry.clientComputer?.devices ?? []).flatMap((device) => device.displays ?? []),
  );
  const fallbackClientDisplay =
    clientDeviceDisplays.find((display) => display.primary) ?? clientDeviceDisplays[0] ?? null;
  // Pass real active display bounds for full-screen CUA; leave bounds null when locked to a targetApp so main tracks the live moving window.
  const activeBounds =
    overlayActive && !overlayTargetApp
      ? resolveActiveDisplayBounds(displays, selectedDisplayId, fallbackClientDisplay)
      : null;
  const activeBoundsKey = activeBounds
    ? `${activeBounds.x},${activeBounds.y},${activeBounds.width},${activeBounds.height}`
    : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize native Electron highlight overlay and single system tray menu with global Computer Use state and active sessions.
  useEffect(() => {
    const botPanels = window.desktopBridge?.botPanels;
    if (!botPanels || !hasAnySnapshot) return;
    const sessions = overlaySessionsKey
      ? overlaySessionsKey.split("\u0001").map((entry) => {
          const sep = entry.indexOf("\u0000");
          return {
            agentId: sep >= 0 ? entry.slice(0, sep) : entry,
            name: sep >= 0 ? entry.slice(sep + 1) : entry,
          };
        })
      : [];
    const bounds = activeBoundsKey
      ? (() => {
          const [x, y, width, height] = activeBoundsKey.split(",").map(Number);
          return Number.isFinite(x) &&
            Number.isFinite(y) &&
            Number.isFinite(width) &&
            Number.isFinite(height)
            ? { x: x!, y: y!, width: width!, height: height! }
            : null;
        })()
      : null;
    void botPanels.command({
      type: "computerUseOverlay",
      active: overlayActive,
      targetApp: overlayTargetApp,
      bounds,
      sessions,
    });
  }, [hasAnySnapshot, overlayActive, overlayTargetApp, overlaySessionsKey, activeBoundsKey]);

  const handleEmergencyStop = useEffectEvent((agentId?: string) => {
    const targetAgentId = agentId?.trim() || null;
    if (targetAgentId) {
      const matchingRemoteSessions = activeRemoteSessions.filter(
        (session) => session.agentId === targetAgentId,
      );
      const stopRemotePromises = matchingRemoteSessions.map((session) =>
        runClientComputerAction({
          environmentId: session.environmentId,
          input: {
            _tag: "stopSession",
            tapId: session.tapId,
            serverId: session.serverId,
            agentId: session.agentId,
          },
        }),
      );
      const matchingHostEnvIds = entries
        .filter(
          (entry) =>
            entry.snapshot?.enabled &&
            !entry.snapshot.emergencyStopped &&
            entry.bots.some((bot) => bot.id === targetAgentId),
        )
        .map((entry) => entry.environmentId);
      const shouldStopHost = matchingRemoteSessions.length === 0 || matchingHostEnvIds.length > 0;
      const hostTargets = shouldStopHost
        ? matchingHostEnvIds.length > 0
          ? matchingHostEnvIds
          : activeHostEntry
            ? [activeHostEntry.environmentId]
            : []
        : [];
      const stopHostPromises = hostTargets.map((environmentId) =>
        runComputerUseAction({
          environmentId,
          input: { _tag: "emergencyStop", stopped: true },
        }),
      );
      const targetName =
        overlaySessions.find((session) => session.agentId === targetAgentId)?.name ?? targetAgentId;
      void Promise.all([...stopRemotePromises, ...stopHostPromises]).then((results) => {
        if (results.some((res) => res._tag === "Success")) {
          toastManager.add({
            type: "info",
            title: gt`Emergency Stop activated for ${{ name: targetName }}`,
          });
        }
      });
      return;
    }

    const activeTargets = entries
      .filter((entry) => entry.snapshot?.enabled && !entry.snapshot.emergencyStopped)
      .map((entry) => entry.environmentId);
    const targets =
      activeTargets.length > 0 ? activeTargets : primaryEnvironmentId ? [primaryEnvironmentId] : [];
    const stopAllRemotePromises = activeRemoteSessions.map((session) =>
      runClientComputerAction({
        environmentId: session.environmentId,
        input: {
          _tag: "stopSession",
          tapId: session.tapId,
          serverId: session.serverId,
          agentId: session.agentId,
        },
      }),
    );
    const stopAllHostPromises = targets.map((environmentId) =>
      runComputerUseAction({
        environmentId,
        input: { _tag: "emergencyStop", stopped: true },
      }),
    );
    if (stopAllRemotePromises.length === 0 && stopAllHostPromises.length === 0) return;
    void Promise.all([...stopAllRemotePromises, ...stopAllHostPromises]).then((results) => {
      if (results.some((res) => res._tag === "Success")) {
        toastManager.add({ type: "info", title: gt`Emergency Stop activated` });
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe globally to Electron system tray Emergency Stop menu actions (both global and per-bot).
  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (!onMenuAction) return;
    return onMenuAction((menuAction) => {
      if (menuAction === COMPUTER_USE_EMERGENCY_STOP_MENU_ACTION) {
        handleEmergencyStop();
        return;
      }
      if (menuAction.startsWith(EMERGENCY_STOP_AGENT_PREFIX)) {
        const agentId = menuAction.slice(EMERGENCY_STOP_AGENT_PREFIX.length);
        handleEmergencyStop(agentId);
      }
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
