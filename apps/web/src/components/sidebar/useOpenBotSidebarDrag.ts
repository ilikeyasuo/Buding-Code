import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotSidebarAction } from "@t3tools/contracts/openbotChannels";
import {
  openBotFolderTargets,
  openBotSidebarFolders,
  type OpenBotFolder,
} from "@t3tools/shared/openbotChannelPresentation";
import { useRef, type DragEvent, type HTMLAttributes } from "react";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export const sidebarDropIndicator =
  "relative data-[bot-drop=into]:bg-accent before:pointer-events-none before:absolute before:inset-x-0 before:z-10 before:bg-primary data-[bot-drop=before]:before:top-0 data-[bot-drop=before]:before:h-0.5 data-[bot-drop=after]:before:bottom-0 data-[bot-drop=after]:before:h-0.5";

type Chat = {
  kind: "chat";
  id: string;
  chatType: "bot" | "channel";
  siblings: readonly string[];
  sectionId: string | null;
};
type Folder = { kind: "folder"; section: OpenBotFolder };
type Source = (Chat | Folder) & { environmentId: EnvironmentId };
type Target = Chat | Folder | { kind: "root"; chatType: "bot" | "channel" };
type Drop = { placement: "before" | "after" | "into"; input: OpenBotSidebarAction };

function resolveDrop(
  source: Source,
  target: Target,
  ratio: number,
  folders: readonly OpenBotFolder[],
): Drop | null {
  if (source.kind == "chat") {
    if (target.kind == "root" && target.chatType != source.chatType) return null;
    if (target.kind != "chat") {
      const sectionId = target.kind == "folder" ? target.section.id : null;
      if (sectionId == source.sectionId) return null;
      return {
        placement: "into",
        input: { type: "move-agent", agentId: source.id, sectionId, beforeAgentId: null },
      };
    }
    if (source.id == target.id || (!target.sectionId && target.chatType != source.chatType))
      return null;
    const ids = target.siblings.filter((id) => id != source.id);
    const index = ids.indexOf(target.id);
    if (index < 0) return null;
    const before = ratio < 0.5;
    return {
      placement: before ? "before" : "after",
      input: {
        type: "move-agent",
        agentId: source.id,
        sectionId: target.sectionId,
        beforeAgentId: ids[index + (before ? 0 : 1)] ?? null,
      },
    };
  }
  if (target.kind != "folder") return null;
  const section = folders.find((item) => item.id == source.section.id);
  if (!section || section.id == target.section.id || target.section.ancestors.includes(section.id))
    return null;
  const targets = openBotFolderTargets(folders, section);
  const into = targets.some((item) => item.id == target.section.id);
  const parentId = target.section.parentId ?? null;
  const beside =
    !parentId || parentId == section.parentId || targets.some((item) => item.id == parentId);
  if (into && (!beside || (ratio >= 0.25 && ratio <= 0.75))) {
    return {
      placement: "into",
      input: {
        type: "nest",
        sectionId: section.id,
        parentId: target.section.id,
        beforeSectionId: null,
      },
    };
  }
  if (!beside) return null;
  const siblings = folders.filter((item) => item.id != section.id && item.parentId == parentId);
  const index = siblings.findIndex((item) => item.id == target.section.id);
  if (index < 0) return null;
  const before = ratio < 0.5;
  return {
    placement: before ? "before" : "after",
    input: {
      type: "nest",
      sectionId: section.id,
      parentId,
      beforeSectionId: siblings[index + (before ? 0 : 1)]?.id ?? null,
    },
  };
}

export function useOpenBotSidebarDrag(
  environments: readonly OpenBotEnvironment[],
  filtered: boolean,
) {
  const change = useAtomCommand(serverEnvironment.changeOpenBotSidebar);
  const dragging = useRef<Source | null>(null);
  const indicator = useRef<HTMLElement | null>(null);
  const clear = () => {
    if (indicator.current) delete indicator.current.dataset.botDrop;
    indicator.current = null;
  };
  const end = () => {
    clear();
    dragging.current = null;
  };
  return (target: Target, environment?: OpenBotEnvironment): HTMLAttributes<HTMLElement> => {
    if (filtered || (environment && (!environment.layout || !environment.canEditLayout))) return {};
    const resolve = (event: DragEvent<HTMLElement>) => {
      const source = dragging.current;
      if (!source || (environment && source.environmentId != environment.environmentId)) return;
      const host = environments.find((item) => item.environmentId == source.environmentId);
      if (!host?.layout || !host.canEditLayout) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const drop = resolveDrop(
        source,
        target,
        (event.clientY - rect.top) / rect.height,
        source.kind == "folder" ? openBotSidebarFolders(host.layout) : [],
      );
      if (!drop) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      return { ...drop, environmentId: source.environmentId };
    };
    return {
      draggable: target.kind != "root",
      onDragStart(event) {
        if (!environment || target.kind == "root" || event.target != event.currentTarget) return;
        dragging.current = { ...target, environmentId: environment.environmentId };
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-t3-openbot-layout", target.kind);
      },
      onDragOver(event) {
        const drop = resolve(event);
        if (!drop) return clear();
        if (indicator.current != event.currentTarget) clear();
        indicator.current = event.currentTarget;
        if (indicator.current.dataset.botDrop != drop.placement)
          indicator.current.dataset.botDrop = drop.placement;
      },
      onDragLeave(event) {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        clear();
      },
      onDrop(event) {
        const drop = resolve(event);
        end();
        if (drop) void change({ environmentId: drop.environmentId, input: drop.input });
      },
      onDragEnd: end,
    };
  };
}
