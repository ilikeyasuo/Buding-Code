import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useEffectEvent } from "react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { pinsForHost, useBotsSidebarStore } from "./botsSidebarStore";

export function SidebarPinSync({ environmentId }: { environmentId: EnvironmentId }) {
  const pins = useAtomValue(serverEnvironment.openbotSidebarPins({ environmentId, input: {} }));
  const canPin = useAtomValue(
    serverEnvironment.changeOpenBotSidebarPin.permissionAtom(environmentId),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotSidebarPin);
  const seed = useEffectEvent(() => {
    const store = useBotsSidebarStore.getState();
    const items = pinsForHost(environmentId, store.pinnedKeys);
    const folderItems = pinsForHost(environmentId, store.folderPinnedKeys);
    if (items.length || folderItems.length)
      void change({ environmentId, input: { change: { _tag: "seed", items, folderItems } } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile the host's pin stream with this device's multi-environment sidebar.
  useEffect(() => {
    if (!canPin || pins._tag != "Success" || pins.waiting) return;
    if (pins.value.updatedAt == null) seed();
    else useBotsSidebarStore.getState().syncPins(environmentId, pins.value);
  }, [environmentId, pins, canPin]);
  return null;
}
