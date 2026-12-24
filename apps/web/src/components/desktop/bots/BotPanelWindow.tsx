import type { DesktopBotScreens } from "@t3tools/contracts/ipc";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { observeResize } from "../../../lib/observeResize";
import { randomUUID } from "../../../lib/utils";
import { OwnerWindowContext } from "../../../lib/ownerWindow";
import { preparePopoutDocument } from "../../../threadPopoutStore";
import { PortalContainerContext } from "../../ui/portal-container";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";

export function useBotDisplays(enabled = true) {
  const [displays, setDisplays] = useState<DesktopBotScreens | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Monitor changes, resume and moving the main window can all change the target screens.
  useEffect(() => {
    const bridge = window.desktopBridge?.botPanels;
    if (!bridge || !enabled) return;
    let version = 0;
    const refresh = async () => {
      version = version + 1;
      const ticket = version;
      const current = await bridge.displays();
      if (version == ticket) setDisplays(current);
    };
    const unsubscribe = bridge.onDisplaysChanged(() => void refresh());
    void refresh();
    return () => {
      version = version + 1;
      unsubscribe();
    };
  }, [enabled]);
  return displays;
}

type Panel = {
  name: string;
  child: Window;
  chat: HTMLElement;
  popups: HTMLElement;
};

export function BotPanelWindow({
  surface,
  displayId,
  edge = "right",
  offset = 0.5,
  keyboard,
  haptics = false,
  onBlur,
  onClose,
  children,
}: {
  readonly surface: "island" | "dock";
  readonly displayId: number;
  readonly edge?: "left" | "right";
  readonly offset?: number;
  readonly keyboard: boolean;
  readonly haptics?: boolean;
  readonly onBlur: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const blur = useStableCallback(onBlur);
  const close = useStableCallback(onClose);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The main page owns the child window and all its event listeners.
  useEffect(() => {
    const bridge = window.desktopBridge?.botPanels;
    if (!bridge) return;
    const name = `t3-bot-panel:${randomUUID()}`;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const open = async () => {
      await bridge.command({ type: "prepare", name, surface, displayId });
      if (disposed) return await bridge.command({ type: "close", name });
      const child = window.open("about:blank", name, "popup");
      if (!child) {
        await bridge.command({ type: "close", name });
        return;
      }
      const { ready, chat, popups, stopMirroringStyles } = preparePopoutDocument(child, true);
      child.addEventListener("blur", blur);
      child.addEventListener("pagehide", close, { once: true });
      cleanup = () => {
        stopMirroringStyles();
        child.removeEventListener("blur", blur);
        child.removeEventListener("pagehide", close);
      };
      if ((await ready) == "closed" || disposed || child.closed) return;
      setPanel({ name, child, chat, popups });
    };
    void open();
    return () => {
      disposed = true;
      cleanup?.();
      void bridge.command({ type: "close", name });
    };
  }, [surface, displayId, blur, close]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native hit area must shrink to the rendered surface so adjacent apps still receive clicks.
  useLayoutEffect(() => {
    if (!panel || panel.child.closed) return;
    const content = panel.chat.firstElementChild;
    if (!content) return;
    const x11 = surface == "dock" && window.desktopBridge?.getClientPlatform() == "linux";
    let lastLayoutKey = "";
    const position = () => {
      const rect = content.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const width = Math.min(1024, Math.ceil(rect.width));
      const height = Math.min(1200, Math.ceil(rect.height));
      const regions = x11
        ? [...content.querySelectorAll("[data-dock-region]")]
            .map((node) => {
              const area = node.getBoundingClientRect();
              return {
                x: Math.max(0, Math.floor(area.left - rect.left)),
                y: Math.max(0, Math.floor(area.top - rect.top)),
                width: Math.ceil(area.width),
                height: Math.ceil(area.height),
              };
            })
            .filter((area) => area.width > 0 && area.height > 0)
        : [];
      const nextLayoutKey = `${edge}:${offset}:${keyboard}:${width}:${height}:${JSON.stringify(regions)}`;
      if (nextLayoutKey == lastLayoutKey) return;
      lastLayoutKey = nextLayoutKey;
      void window.desktopBridge?.botPanels?.command({
        type: "layout",
        name: panel.name,
        edge,
        offset,
        keyboard,
        width,
        height,
        regions,
      });
    };
    position();
    return observeResize(
      x11 ? [content, ...content.querySelectorAll("[data-dock-region]")] : content,
      position,
    );
  }, [panel, edge, offset, keyboard, surface]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Transparent space next to a short Dock should let clicks reach the app beneath it.
  useEffect(() => {
    if (
      !panel ||
      panel.child.closed ||
      surface != "dock" ||
      window.desktopBridge?.getClientPlatform() == "linux"
    )
      return;
    let ignoring = false;
    const pointer = (through: boolean) => {
      if (ignoring == through) return;
      ignoring = through;
      void window.desktopBridge?.botPanels?.command({ type: "pointer", name: panel.name, through });
    };
    const move = (event: MouseEvent) => {
      if (event.buttons || !(event.target instanceof Element)) return;
      pointer(!event.target.closest("[data-dock-region]") && !panel.popups.contains(event.target));
    };
    const leave = () => pointer(false);
    const doc = panel.child.document;
    doc.addEventListener("mousemove", move, true);
    doc.addEventListener("mouseleave", leave);
    return () => {
      doc.removeEventListener("mousemove", move, true);
      doc.removeEventListener("mouseleave", leave);
    };
  }, [panel, surface]);

  if (!panel || panel.child.closed) return null;
  const haptic = () => {
    if (haptics)
      void window.desktopBridge?.botPanels?.command({ type: "haptic", name: panel.name });
  };
  return createPortal(
    <div className="flex w-max" onMouseEnter={haptic} onPointerDownCapture={haptic}>
      <OwnerWindowContext value={panel.child}>
        <PortalContainerContext value={panel.popups}>
          <SharedTooltipProvider>{children}</SharedTooltipProvider>
        </PortalContainerContext>
      </OwnerWindowContext>
    </div>,
    panel.chat,
  );
}
