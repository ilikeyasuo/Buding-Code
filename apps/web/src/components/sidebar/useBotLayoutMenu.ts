import type { ContextMenuItem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useBotsSidebarStore } from "./botsSidebarStore";

export function useBotLayoutMenu(key: string, hidden = false) {
  const gt = useGT();
  const folders = useBotsSidebarStore((state) => state.folders);
  const assigned = useBotsSidebarStore((state) => state.assignments[key]);
  const pinned = useBotsSidebarStore((state) => state.pinnedKeys.includes(key));
  const folderPinned = useBotsSidebarStore((state) => state.folderPinnedKeys.includes(key));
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
  if (!hidden && folders.length > 0) {
    const children: ContextMenuItem[] = folders.map((folder) => ({
      id: `move:${folder.id}`,
      label: folder.name,
      checked: assigned === folder.id,
    }));
    if (assigned) {
      children.push({ id: "unassign", label: gt`Remove from folder`, separatorBefore: true });
    }
    items.push({ id: "move-to", label: gt`Move to`, icon: "folder", children });
  }
  const select = (choice: string) => {
    const store = useBotsSidebarStore.getState();
    if (choice === "pin") store.togglePin(key, "global");
    if (choice === "folder-pin") store.togglePin(key, "folder");
    if (choice === "unassign") store.assignItem(key, null);
    if (choice.startsWith("move:")) store.assignItem(key, choice.slice("move:".length));
  };
  return { items, select, showFolderPin: !pinned && !!assigned && folderPinned };
}
