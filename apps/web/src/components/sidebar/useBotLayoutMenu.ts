import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { openBotChatMove, openBotSidebarFolders } from "@t3tools/shared/openbotChannelPresentation";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { pinForHost, useBotsSidebarStore } from "./botsSidebarStore";

export function useBotLayoutMenu(
  environment: OpenBotEnvironment,
  key: string,
  hidden = false,
  siblings?: readonly string[],
) {
  const { environmentId, layout, canEditLayout } = environment;
  const changeLayout = useAtomCommand(serverEnvironment.changeOpenBotSidebar);
  const item = pinForHost(environmentId, key);
  const change = useAtomCommand(serverEnvironment.changeOpenBotSidebarPin);
  const canPin = useAtomValue(
    serverEnvironment.changeOpenBotSidebarPin.permissionAtom(environmentId),
  );
  const gt = useGT();
  const legacy = useBotsSidebarStore((state) => state.assignments[key]);
  const section = item ? layout?.agentAssignments[item.id] : undefined;
  const assigned = section ?? legacy;
  const move = (direction: "up" | "down") =>
    item && siblings && (section || !legacy) && canEditLayout
      ? openBotChatMove(siblings, item.id, section ?? null, direction)
      : null;
  const pinned = useBotsSidebarStore((state) => state.pinnedKeys.includes(key));
  const folderPinned = useBotsSidebarStore((state) => state.folderPinnedKeys.includes(key));
  const menuItems = () => {
    const folders = canEditLayout ? openBotSidebarFolders(layout) : [];
    const items: ContextMenuItem[] = [
      { id: "pin", label: pinned ? gt`Unpin` : gt`Pin`, icon: pinned ? "pin-off" : "pin" },
    ];
    if (!pinned && !hidden && assigned) {
      items.push({
        id: "folder-pin",
        label: folderPinned ? gt`Unpin from folder` : gt`Pin in folder`,
        icon: folderPinned ? "pin-off" : "pin",
      });
    }
    if (!hidden && !pinned && (move("up") || move("down"))) {
      items.push(
        { id: "chat-up", label: gt`Move up`, icon: "arrow-up", disabled: !move("up") },
        { id: "chat-down", label: gt`Move down`, icon: "arrow-down", disabled: !move("down") },
      );
    }
    if (!hidden && (folders.length > 0 || (legacy && !section))) {
      const children: ContextMenuItem[] = folders.map((folder) => ({
        id: `move:${folder.id}`,
        label: folder.path,
        checked: assigned === folder.id,
      }));
      if (assigned) {
        children.push({ id: "unassign", label: gt`Remove from folder`, separatorBefore: true });
      }
      items.push({ id: "move-to", label: gt`Move to`, icon: "folder", children });
    }
    return items;
  };
  const select = async (choice: string) => {
    const store = useBotsSidebarStore.getState();
    if (choice == "pin" || choice == "folder-pin") {
      const folder = choice == "folder-pin";
      if (!canPin || !item) return store.togglePin(key, folder ? "folder" : "global");
      void change({
        environmentId,
        input: {
          change: { _tag: "set", item, folder, pinned: folder ? !folderPinned : !pinned },
        },
      });
    }
    if (choice == "unassign" && !section) return store.assignItem(key, null);
    if (!canEditLayout || !item) return;
    if (choice == "chat-up" || choice == "chat-down") {
      const input = move(choice == "chat-up" ? "up" : "down");
      if (input) await changeLayout({ environmentId, input });
    }
    if (choice == "unassign" || choice.startsWith("move:")) {
      const result = await changeLayout({
        environmentId,
        input: {
          type: "assign",
          agentId: item.id,
          sectionId: choice == "unassign" ? null : choice.slice(5),
        },
      });
      if (legacy && result._tag == "Success") store.assignItem(key, null);
    }
  };
  return { menuItems, select, showFolderPin: !pinned && !!assigned && folderPinned };
}
