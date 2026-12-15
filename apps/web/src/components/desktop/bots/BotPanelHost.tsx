import { useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { DesktopBotScreens } from "@t3tools/contracts";
import AgentDock from "./AgentDock";
import { BrowserTakeoverCard } from "../../preview/BrowserTakeoverCard";
import { islandActivities, usePanelEnvironments } from "./activity";
import { useBotDisplays } from "./BotPanelWindow";
import { DynamicIsland } from "./DynamicIsland";
import { useDockPreference, useIslandPreference } from "./preferences";

function Panels({
  island,
  dock,
  screens,
}: {
  readonly island: ReturnType<typeof useIslandPreference>;
  readonly dock: ReturnType<typeof useDockPreference>;
  readonly screens: DesktopBotScreens;
}) {
  const [preference, update] = island;
  const [dockPreference, updateDock] = dock;
  const { displays, support } = screens;
  const aboveApps = support == "native" || support == "xwayland";
  const environments = usePanelEnvironments();
  const activeId = useParams({ strict: false, select: (params) => params.environmentId });
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const [takeover, setTakeover] = useState<string | null>(null);
  if (!environments.length) return null;
  const ordered = [...environments].sort(
    (a, b) => Number(b.environmentId == activeId) - Number(a.environmentId == activeId),
  );
  const activities = islandActivities(ordered, preference, dismissed);
  const request = activities.find((activity) => activity.key == takeover);
  const primary =
    displays.find((display) => display.internal) ?? displays.find((display) => display.primary);
  return (
    <>
      {preference.enabled &&
        aboveApps &&
        displays
          .filter((display) => preference.additionalDisplays || display == primary)
          .map((display) => (
            <DynamicIsland
              key={display.id}
              display={display}
              preference={preference}
              activities={activities}
              takeOver={setTakeover}
              hide={() => update({ enabled: false })}
              dismiss={(item) => setDismissed((previous) => [...previous.slice(-63), item.key])}
            />
          ))}
      {request?.takeover && (
        <BrowserTakeoverCard
          key={request.key}
          target={{ environmentId: request.thread.environmentId, threadId: request.thread.id }}
          dialog={{ requestId: request.takeover.requestId, close: () => setTakeover(null) }}
        />
      )}
      {dockPreference.enabled && (
        <AgentDock
          displays={displays}
          environments={ordered}
          preference={aboveApps ? dockPreference : { ...dockPreference, placement: "window" }}
          update={updateDock}
        />
      )}
    </>
  );
}

export default function BotPanelHost() {
  const island = useIslandPreference();
  const dock = useDockPreference();
  const enabled = island[0].enabled || dock[0].enabled;
  const screens = useBotDisplays(enabled);
  const native = island[0].enabled || (dock[0].enabled && dock[0].placement == "screen");
  const previous = useRef(native);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Return to Wayland on next launch when neither surface needs X11.
  useEffect(() => {
    if (previous.current != native && screens?.support == "xwayland") {
      void window.desktopBridge?.botPanels?.setXWayland(native);
    }
    previous.current = native;
  }, [native, screens?.support]);
  return screens && enabled ? <Panels island={island} dock={dock} screens={screens} /> : null;
}
