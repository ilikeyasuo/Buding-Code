import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotSidebarPins, OpenBotSidebarPin } from "@t3tools/contracts/openbotChannels";
import { openBotCopyName } from "@t3tools/shared/openbotChannelPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { create } from "zustand";

const STORAGE_KEY = "t3code:openbot-sidebar:v1";
const FOLDER_NAME_MAX_LENGTH = 60;

export const SidebarFolderSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  collapsed: Schema.Boolean,
});
export type SidebarFolder = typeof SidebarFolderSchema.Type;

export const SidebarChatSortOrderSchema = Schema.Literals(["recent", "unread", "manual"]);
export type SidebarChatSortOrder = typeof SidebarChatSortOrderSchema.Type;

const PersistedStateSchema = Schema.Struct({
  collapsedFolderKeys: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  folders: Schema.Array(SidebarFolderSchema),
  assignments: Schema.Record(Schema.String, Schema.String),
  unreadKeys: Schema.Array(Schema.String),
  pinnedKeys: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  folderPinnedKeys: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  mutedBotKeys: Schema.Array(Schema.String),
  hiddenBotKeys: Schema.Array(Schema.String),
  chatSortOrder: SidebarChatSortOrderSchema.pipe(
    Schema.withDecodingDefault(Effect.succeed("manual" as const)),
  ),
  workspaceRailPinned: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  botsExpanded: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
type PersistedState = typeof PersistedStateSchema.Type;

const EMPTY_PERSISTED: PersistedState = {
  collapsedFolderKeys: [],
  folders: [],
  assignments: {},
  unreadKeys: [],
  pinnedKeys: [],
  folderPinnedKeys: [],
  mutedBotKeys: [],
  hiddenBotKeys: [],
  chatSortOrder: "manual",
  workspaceRailPinned: false,
  botsExpanded: true,
};

const decodePersisted = Schema.decodeUnknownSync(PersistedStateSchema);

function readPersisted(): PersistedState {
  if (typeof window === "undefined") return EMPTY_PERSISTED;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_PERSISTED;
    return decodePersisted(JSON.parse(raw));
  } catch {
    return EMPTY_PERSISTED;
  }
}

function writePersisted(state: PersistedState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable in private browsing or quota-limited contexts.
  }
}

export const botItemKey = (environmentId: EnvironmentId, botId: string) =>
  `bot:${environmentId}:${botId}`;

export const channelItemKey = (environmentId: EnvironmentId, channelId: string) =>
  `channel:${environmentId}:${channelId}`;

export function pinForHost(environmentId: EnvironmentId, key: string): OpenBotSidebarPin | null {
  const agentPrefix = botItemKey(environmentId, "");
  if (key.startsWith(agentPrefix)) return { kind: "agent", id: key.slice(agentPrefix.length) };
  const channelPrefix = channelItemKey(environmentId, "");
  if (key.startsWith(channelPrefix))
    return { kind: "channel", id: key.slice(channelPrefix.length) };
  return null;
}

export function pinsForHost(environmentId: EnvironmentId, keys: readonly string[]) {
  return keys.flatMap((key) => pinForHost(environmentId, key) ?? []);
}

// Interleave hosts locally. A remote reorder can only replace slots belonging to that host.
function mergePins(
  environmentId: EnvironmentId,
  keys: readonly string[],
  pins: readonly OpenBotSidebarPin[],
) {
  const next = pins.map((pin) =>
    pin.kind == "agent" ? botItemKey(environmentId, pin.id) : channelItemKey(environmentId, pin.id),
  );
  let index = 0;
  const merged: string[] = [];
  for (const key of keys) {
    if (!pinForHost(environmentId, key)) merged.push(key);
    else if (index < next.length) merged.push(next[index++]!);
  }
  return [...merged, ...next.slice(index)];
}
export function duplicateFolderName(sourceName: string, existingNames: Iterable<string>): string {
  return openBotCopyName(sourceName, existingNames, FOLDER_NAME_MAX_LENGTH);
}

let nextFolderNumber = 0;

function makeFolderId(existingIds: ReadonlySet<string>): string {
  for (;;) {
    nextFolderNumber += 1;
    const candidate = `folder-${Date.now().toString(36)}-${nextFolderNumber}`;
    if (!existingIds.has(candidate)) return candidate;
  }
}

interface BotsSidebarStoreState extends PersistedState {
  readonly createFolder: (name: string) => string;
  readonly renameFolder: (id: string, name: string) => void;
  readonly toggleFolderCollapsed: (id: string) => void;
  readonly moveFolder: (id: string, direction: "up" | "down") => void;
  readonly duplicateFolder: (id: string) => { readonly id: string; readonly name: string } | null;
  readonly deleteFolder: (id: string) => void;
  readonly assignItem: (key: string, folderId: string | null) => void;
  readonly markUnread: (key: string) => void;
  readonly clearUnread: (key: string) => void;
  readonly clearUnreadItems: (keys: ReadonlySet<string>) => void;
  readonly removeChannels: (matches: (key: string) => boolean) => void;
  readonly syncFolders: (
    environmentId: EnvironmentId,
    assigned: Readonly<Record<string, string>>,
    ids: ReadonlySet<string>,
  ) => void;
  readonly syncPins: (environmentId: EnvironmentId, pins: OpenBotSidebarPins) => void;
  readonly togglePin: (key: string, scope: "global" | "folder") => void;
  readonly movePin: (key: string, before: string) => void;
  readonly clearLegacyMute: (key: string) => void;
  readonly unhideBot: (key: string) => void;
  readonly setChatSortOrder: (order: SidebarChatSortOrder) => void;
  readonly setWorkspaceRailPinned: (pinned: boolean) => void;
  readonly setBotsExpanded: (expanded: boolean) => void;
}

function persistPatch(
  set: (partial: Partial<PersistedState>) => void,
  get: () => BotsSidebarStoreState,
  patch: Partial<PersistedState>,
): void {
  set(patch);
  const next = get();
  writePersisted({
    collapsedFolderKeys: next.collapsedFolderKeys,
    folders: next.folders,
    assignments: next.assignments,
    unreadKeys: next.unreadKeys,
    pinnedKeys: next.pinnedKeys,
    folderPinnedKeys: next.folderPinnedKeys,
    mutedBotKeys: next.mutedBotKeys,
    hiddenBotKeys: next.hiddenBotKeys,
    chatSortOrder: next.chatSortOrder,
    workspaceRailPinned: next.workspaceRailPinned,
    botsExpanded: next.botsExpanded,
  });
}

export const useBotsSidebarStore = create<BotsSidebarStoreState>((set, get) => ({
  ...readPersisted(),
  createFolder: (name) => {
    const id = makeFolderId(new Set(get().folders.map((folder) => folder.id)));
    const trimmed = name.trim().slice(0, FOLDER_NAME_MAX_LENGTH);
    persistPatch(set, get, {
      folders: [...get().folders, { id, name: trimmed, collapsed: false }],
    });
    return id;
  },
  renameFolder: (id, name) => {
    const trimmed = name.trim().slice(0, FOLDER_NAME_MAX_LENGTH);
    if (trimmed.length === 0) return;
    persistPatch(set, get, {
      folders: get().folders.map((folder) =>
        folder.id === id ? { ...folder, name: trimmed } : folder,
      ),
    });
  },
  toggleFolderCollapsed: (id) => {
    if (!get().folders.some((folder) => folder.id == id)) {
      const keys = get().collapsedFolderKeys;
      return persistPatch(set, get, {
        collapsedFolderKeys: keys.includes(id) ? keys.filter((key) => key != id) : [...keys, id],
      });
    }
    persistPatch(set, get, {
      folders: get().folders.map((folder) =>
        folder.id === id ? { ...folder, collapsed: !folder.collapsed } : folder,
      ),
    });
  },
  moveFolder: (id, direction) => {
    const folders = [...get().folders];
    const index = folders.findIndex((folder) => folder.id === id);
    if (index < 0) return;
    const target = direction === "up" ? index - 1 : index + 1;
    if (target < 0 || target >= folders.length) return;
    const [moved] = folders.splice(index, 1);
    if (!moved) return;
    folders.splice(target, 0, moved);
    persistPatch(set, get, { folders });
  },
  duplicateFolder: (id) => {
    const folders = [...get().folders];
    const index = folders.findIndex((folder) => folder.id === id);
    const source = index >= 0 ? folders[index] : undefined;
    if (!source) return null;
    const name = duplicateFolderName(
      source.name,
      folders.map((folder) => folder.name),
    );
    const nextId = makeFolderId(new Set(folders.map((folder) => folder.id)));
    folders.splice(index + 1, 0, { id: nextId, name, collapsed: false });
    persistPatch(set, get, { folders });
    return { id: nextId, name };
  },
  deleteFolder: (id) => {
    const nextAssignments: Record<string, string> = {};
    for (const [key, assignedId] of Object.entries(get().assignments)) {
      if (assignedId !== id) nextAssignments[key] = assignedId;
    }
    persistPatch(set, get, {
      folders: get().folders.filter((folder) => folder.id !== id),
      assignments: nextAssignments,
    });
  },
  assignItem: (key, folderId) => {
    const nextAssignments = { ...get().assignments };
    if (folderId === null) delete nextAssignments[key];
    else nextAssignments[key] = folderId;
    persistPatch(set, get, { assignments: nextAssignments });
  },
  markUnread: (key) => {
    const current = get().unreadKeys;
    if (current.includes(key)) return;
    persistPatch(set, get, { unreadKeys: [...current, key] });
  },
  clearUnread: (key) => {
    const current = get().unreadKeys;
    if (!current.includes(key)) return;
    persistPatch(set, get, { unreadKeys: current.filter((item) => item !== key) });
  },
  clearUnreadItems: (keys) => {
    const current = get().unreadKeys;
    const unreadKeys = current.filter((key) => !keys.has(key));
    if (current.length !== unreadKeys.length) persistPatch(set, get, { unreadKeys });
  },
  removeChannels: (matches) => {
    const { assignments, unreadKeys, pinnedKeys, folderPinnedKeys } = get();
    const removed = new Set(
      [...Object.keys(assignments), ...unreadKeys, ...pinnedKeys, ...folderPinnedKeys].filter(
        (key) => key.startsWith("channel:") && matches(key),
      ),
    );
    if (!removed.size) return;
    const remaining = { ...assignments };
    for (const key of removed) delete remaining[key];
    const keep = (key: string) => !removed.has(key);
    persistPatch(set, get, {
      assignments: remaining,
      unreadKeys: unreadKeys.filter(keep),
      pinnedKeys: pinnedKeys.filter(keep),
      folderPinnedKeys: folderPinnedKeys.filter(keep),
    });
  },
  syncFolders: (environmentId, assigned, ids) => {
    const { assignments, collapsedFolderKeys } = get();
    const local = Object.entries(assignments).filter(([key]) => {
      const chat = pinForHost(environmentId, key);
      return !chat || !Object.hasOwn(assigned, chat.id);
    });
    const prefix = `${environmentId}:`;
    const keep = collapsedFolderKeys.filter(
      (key) => !key.startsWith(prefix) || ids.has(key.slice(prefix.length)),
    );
    if (
      local.length != Object.keys(assignments).length ||
      keep.length != collapsedFolderKeys.length
    ) {
      persistPatch(set, get, { assignments: Object.fromEntries(local), collapsedFolderKeys: keep });
    }
  },
  syncPins: (environmentId, pins) => {
    const current = get();
    const pinnedKeys = mergePins(environmentId, current.pinnedKeys, pins.items);
    const folderPinnedKeys = mergePins(environmentId, current.folderPinnedKeys, pins.folderItems);
    persistPatch(set, get, { pinnedKeys, folderPinnedKeys });
  },
  togglePin: (key, scope) => {
    const field = scope === "global" ? "pinnedKeys" : "folderPinnedKeys";
    const current = get()[field];
    persistPatch(set, get, {
      [field]: current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    });
  },
  movePin: (key, before) => {
    const pinnedKeys = [...get().pinnedKeys];
    const source = pinnedKeys.indexOf(key);
    const target = pinnedKeys.indexOf(before);
    if (source < 0 || target < 0 || source === target) return;
    pinnedKeys.splice(source, 1);
    pinnedKeys.splice(target, 0, key);
    persistPatch(set, get, { pinnedKeys });
  },
  clearLegacyMute: (key) => {
    const current = get().mutedBotKeys;
    if (current.includes(key))
      persistPatch(set, get, { mutedBotKeys: current.filter((item) => item !== key) });
  },
  unhideBot: (key) => {
    const current = get().hiddenBotKeys;
    if (!current.includes(key)) return;
    persistPatch(set, get, { hiddenBotKeys: current.filter((item) => item !== key) });
  },
  setChatSortOrder: (order) => {
    if (get().chatSortOrder === order) return;
    persistPatch(set, get, { chatSortOrder: order });
  },
  setWorkspaceRailPinned: (pinned) => {
    if (get().workspaceRailPinned === pinned) return;
    persistPatch(set, get, { workspaceRailPinned: pinned });
  },
  setBotsExpanded: (expanded) => {
    if (get().botsExpanded === expanded) return;
    persistPatch(set, get, { botsExpanded: expanded });
  },
}));

export function resetBotsSidebarStore(): void {
  useBotsSidebarStore.setState(EMPTY_PERSISTED);
  writePersisted(EMPTY_PERSISTED);
}
