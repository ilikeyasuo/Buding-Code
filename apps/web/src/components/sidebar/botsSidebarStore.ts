import type { EnvironmentId } from "@t3tools/contracts";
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

const PersistedStateSchema = Schema.Struct({
  folders: Schema.Array(SidebarFolderSchema),
  assignments: Schema.Record(Schema.String, Schema.String),
  unreadKeys: Schema.Array(Schema.String),
  mutedBotKeys: Schema.Array(Schema.String),
  hiddenBotKeys: Schema.Array(Schema.String),
});
type PersistedState = typeof PersistedStateSchema.Type;

const EMPTY_PERSISTED: PersistedState = {
  folders: [],
  assignments: {},
  unreadKeys: [],
  mutedBotKeys: [],
  hiddenBotKeys: [],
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

export function duplicateFolderName(sourceName: string, existingNames: Iterable<string>): string {
  const taken = new Set([...existingNames].map((name) => name.toLocaleLowerCase()));
  const sourceBase =
    /^(.*?)(?: copy(?: \d+)?)$/iu.exec(sourceName)?.[1]?.trim() || sourceName.trim();
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? " copy" : ` copy ${index}`;
    const base = sourceBase.slice(0, Math.max(1, FOLDER_NAME_MAX_LENGTH - suffix.length)).trimEnd();
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  }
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
  readonly clearAllUnread: () => void;
  readonly toggleMuteBot: (key: string) => void;
  readonly hideBot: (key: string) => void;
  readonly unhideBot: (key: string) => void;
}

function persistPatch(
  set: (partial: Partial<PersistedState>) => void,
  get: () => BotsSidebarStoreState,
  patch: Partial<PersistedState>,
): void {
  set(patch);
  const next = get();
  writePersisted({
    folders: next.folders,
    assignments: next.assignments,
    unreadKeys: next.unreadKeys,
    mutedBotKeys: next.mutedBotKeys,
    hiddenBotKeys: next.hiddenBotKeys,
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
  clearAllUnread: () => {
    if (get().unreadKeys.length === 0) return;
    persistPatch(set, get, { unreadKeys: [] });
  },
  toggleMuteBot: (key) => {
    const current = get().mutedBotKeys;
    const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
    persistPatch(set, get, { mutedBotKeys: next });
  },
  hideBot: (key) => {
    const current = get().hiddenBotKeys;
    if (current.includes(key)) return;
    persistPatch(set, get, { hiddenBotKeys: [...current, key] });
  },
  unhideBot: (key) => {
    const current = get().hiddenBotKeys;
    if (!current.includes(key)) return;
    persistPatch(set, get, { hiddenBotKeys: current.filter((item) => item !== key) });
  },
}));

export function resetBotsSidebarStore(): void {
  useBotsSidebarStore.setState(EMPTY_PERSISTED);
  writePersisted(EMPTY_PERSISTED);
}
