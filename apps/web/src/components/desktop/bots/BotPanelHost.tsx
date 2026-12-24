import { useParams } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";
import type { DesktopBotScreens } from "@t3tools/contracts/ipc";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import AgentDock from "./AgentDock";
import { BrowserTakeoverCard } from "../../preview/BrowserTakeoverCard";
import { islandActivities, usePanelEnvironments } from "./activity";
import { useBotDisplays } from "./BotPanelWindow";
import {
  BrowserDock,
  BrowserDockTeachDialog,
  useActiveBrowserContext,
  type BrowserDockTeachSession,
} from "./BrowserDock";
import { DynamicIsland } from "./DynamicIsland";
import { useBrowserDockPreference, useDockPreference, useIslandPreference } from "./preferences";

const DISMISSED_ISLAND_KEYS_STORAGE = "t3code:openbot-island-dismissed-keys:v1";
const DismissedIslandKeysSchema = Schema.Array(Schema.String);

function Panels({
  island,
  dock,
  browserDock,
  screens,
}: {
  readonly island: ReturnType<typeof useIslandPreference>;
  readonly dock: ReturnType<typeof useDockPreference>;
  readonly browserDock: ReturnType<typeof useBrowserDockPreference>;
  readonly screens: DesktopBotScreens;
}) {
  const [preference, update] = island;
  const [dockPreference, updateDock] = dock;
  const [browserDockPreference, updateBrowserDock] = browserDock;
  const { displays, support } = screens;
  const aboveApps = support == "native" || support == "xwayland";
  const environments = usePanelEnvironments();
  const activeId = useParams({ strict: false, select: (params) => params.environmentId });
  const activeThreadId = useParams({ strict: false, select: (params) => params.threadId });
  const [dismissed, setDismissed] = useLocalStorage<readonly string[], readonly string[]>(
    DISMISSED_ISLAND_KEYS_STORAGE,
    [],
    DismissedIslandKeysSchema,
  );
  const [takeover, setTakeover] = useState<string | null>(null);
  const [teachSession, setTeachSession] = useState<BrowserDockTeachSession | null>(null);
  const [dismissedBrowserKey, setDismissedBrowserKey] = useState<string | null>(null);
  const ordered = [...environments].sort(
    (a, b) => Number(b.environmentId == activeId) - Number(a.environmentId == activeId),
  );
  const browserContext = useActiveBrowserContext(ordered, activeId, activeThreadId);
  const activities = islandActivities(ordered, preference, dismissed);
  const request = activities.find((activity) => activity.key == takeover);
  const primary =
    displays.find((display) => display.internal) ??
    displays.find((display) => display.primary) ??
    displays[0];
  const browserDisplay = displays.find((display) => display.main) ?? primary ?? displays[0] ?? null;
  const autoShown =
    browserDockPreference.browserDockAutoShow &&
    (browserContext.hasActiveBrowser || teachSession != null) &&
    (browserContext.dismissKey == null || browserContext.dismissKey != dismissedBrowserKey);
  const showBrowserDock = browserDockPreference.browserDockEnabled || autoShown;
  const hideBrowserDock = () => {
    if (browserDockPreference.browserDockEnabled) {
      updateBrowserDock({ browserDockEnabled: false });
    }
    if (browserContext.dismissKey) {
      setDismissedBrowserKey(browserContext.dismissKey);
    }
  };
  return (
    <>
      {ordered.length > 0 &&
        preference.enabled &&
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
              dismiss={(item) =>
                setDismissed((previous) =>
                  previous.includes(item.key) ? previous : [...previous.slice(-63), item.key],
                )
              }
              onToggleInlineReply={(inlineReply) => update({ inlineReply })}
            />
          ))}
      {request?.takeover && (
        <BrowserTakeoverCard
          key={request.key}
          target={{ environmentId: request.thread.environmentId, threadId: request.thread.id }}
          dialog={{ requestId: request.takeover.requestId, close: () => setTakeover(null) }}
        />
      )}
      {teachSession && (
        <BrowserDockTeachDialog session={teachSession} onClose={() => setTeachSession(null)} />
      )}
      {ordered.length > 0 && dockPreference.enabled && (
        <AgentDock
          displays={displays}
          environments={ordered}
          preference={aboveApps ? dockPreference : { ...dockPreference, placement: "window" }}
          update={updateDock}
        />
      )}
      {showBrowserDock && (
        <BrowserDock
          display={browserDisplay}
          aboveApps={aboveApps}
          preference={browserDockPreference}
          context={browserContext}
          environments={ordered}
          teachingActive={teachSession != null}
          onStartTeach={setTeachSession}
          onStopTeach={() => setTeachSession(null)}
          onTakeOver={setTakeover}
          onHide={hideBrowserDock}
        />
      )}
    </>
  );
}

const WEB_IN_WINDOW_SCREENS: DesktopBotScreens = {
  displays: [],
  support: "unsupported",
};

export default function BotPanelHost() {
  const hasDesktopPanels =
    typeof window !== "undefined" && Boolean(window.desktopBridge?.botPanels);
  const island = useIslandPreference();
  const dock = useDockPreference();
  const browserDock = useBrowserDockPreference();
  const enabled =
    (hasDesktopPanels && island[0].enabled) ||
    dock[0].enabled ||
    browserDock[0].browserDockEnabled ||
    browserDock[0].browserDockAutoShow;
  const desktopScreens = useBotDisplays(hasDesktopPanels && enabled);
  const screens = hasDesktopPanels ? desktopScreens : WEB_IN_WINDOW_SCREENS;
  const native =
    hasDesktopPanels &&
    (island[0].enabled ||
      (dock[0].enabled && dock[0].placement == "screen") ||
      browserDock[0].browserDockEnabled ||
      browserDock[0].browserDockAutoShow);
  const previous = useRef(native);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Return to Wayland on next launch when neither surface needs X11.
  useEffect(() => {
    if (previous.current != native && screens?.support == "xwayland") {
      void window.desktopBridge?.botPanels?.setXWayland(native);
    }
    previous.current = native;
  }, [native, screens?.support]);
  return screens && enabled ? (
    <Panels island={island} dock={dock} browserDock={browserDock} screens={screens} />
  ) : null;
}
