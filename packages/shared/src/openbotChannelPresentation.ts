// oxlint-disable effecttsgo/global-date -- Day separators group messages by the viewer's local calendar day.
import { OPENBOT_BOT_NAME_MAX_LENGTH } from "@t3tools/contracts/openbot";
import {
  OPENBOT_FOLDER_NAME_MAX_LENGTH,
  OPENBOT_FOLDER_LEVELS,
} from "@t3tools/contracts/openbotChannels";
import type { OpenBotBot, OpenBotAvatarHue } from "@t3tools/contracts/openbot";
import type {
  OpenBotSidebarAction,
  OpenBotSidebarLayout,
  OpenBotSidebarPins,
  OpenBotSidebarPin,
  OpenBotChannelBrowser,
  OpenBotChannelMessage,
  OpenBotChannelSummary,
  OpenBotChannelTask,
  OpenBotChannelRoutineRunStatus,
  OpenBotConversationMessage,
} from "@t3tools/contracts/openbotChannels";
import { expandChatTagReferences, leadingAddress } from "./chat-tag-references.ts";

export const channelBrowserKey = (browser: OpenBotChannelBrowser | undefined) =>
  browser === undefined || browser.kind === "members"
    ? "members"
    : browser.kind === "none"
      ? "none"
      : `member:${browser.agentId}`;

export const channelBrowserOf = (key: string): OpenBotChannelBrowser =>
  key === "none"
    ? { kind: "none" }
    : key.startsWith("member:")
      ? { kind: "member", agentId: key.slice("member:".length) }
      : { kind: "members" };

const ROUTING_PREFIX = "channel-routing-event:";
/** Bookkeeping rows OpenBot keeps in the transcript but never shows as messages. */
const HIDDEN_ITEM_TYPES = new Set(["plan", "subagents"]);

/** OpenBot uses separate seeds so changing the head color never changes the face. */
export function avatarIndex(seed: string, length: number): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index++) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0) % length;
}

const automaticHues = [0, 30, 55, 150, 185, 215, 280, 320] as const;
export function memberHue(id: string): OpenBotAvatarHue {
  return automaticHues[avatarIndex(`${id}:color`, automaticHues.length)]!;
}

export interface ChannelRouting {
  readonly action: "assigned" | "continued";
  readonly agentIds: string[];
}

/** OpenBot marks who a request went to with a system row named `channel-routing-event:<action>:<agent>`. */
function channelRouting(message: OpenBotConversationMessage): ChannelRouting | null {
  if (message.author !== "system" || !message.itemType?.startsWith(ROUTING_PREFIX)) return null;
  const [action, agentId, ...extra] = message.itemType.slice(ROUTING_PREFIX.length).split(":");
  if (extra.length > 0 || !agentId || (action !== "assigned" && action !== "continued")) {
    return null;
  }
  return { action, agentIds: [agentId] };
}

export type ChannelRow =
  | { readonly kind: "day"; readonly key: string; readonly at: string }
  | { readonly kind: "routing"; readonly key: string; readonly routing: ChannelRouting }
  | {
      readonly kind: "routine";
      readonly key: string;
      readonly entry: OpenBotChannelMessage;
      readonly status: OpenBotChannelRoutineRunStatus;
    }
  | { readonly kind: "notice"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | { readonly kind: "handoff"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | { readonly kind: "reset"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | { readonly kind: "commentary"; readonly key: string; readonly entry: OpenBotChannelMessage }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly entry: OpenBotChannelMessage;
      /** Same author as the row above, so the name and avatar are not repeated. */
      readonly continued: boolean;
    };

const dayOf = (iso: string) => {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

/** The transcript as rows: day separators, routing markers, notices and grouped messages. */
export function channelRows(
  messages: ReadonlyArray<OpenBotChannelMessage>,
  tasks: ReadonlyArray<OpenBotChannelTask>,
): ChannelRow[] {
  const rows: ChannelRow[] = [];
  let day: string | null = null;
  let previousAuthor: string | null = null;
  for (const entry of messages) {
    const message = entry.message;
    // A follow-up supersedes a task's result, but its messages and assignments stay in the transcript.
    if (HIDDEN_ITEM_TYPES.has(message.itemType ?? "")) continue;
    const routing = channelRouting(message);
    if (
      !routing &&
      !message.text.trim() &&
      !message.attachments?.length &&
      message.itemType != "context-reset"
    )
      continue;
    const entryDay = dayOf(message.createdAt);
    if (entryDay !== day) {
      day = entryDay;
      previousAuthor = null;
      rows.push({ kind: "day", key: `day:${entry.id}`, at: message.createdAt });
    }
    if (routing != null) {
      const last = rows.at(-1);
      if (last?.kind == "routing" && last.routing.action == routing.action) {
        const id = routing.agentIds[0]!;
        if (!last.routing.agentIds.includes(id)) last.routing.agentIds.push(id);
      } else {
        rows.push({ kind: "routing", key: entry.id, routing });
      }
      continue;
    }
    if (entry.author.kind == "member" && entry.author.id.startsWith("routine:")) {
      previousAuthor = null;
      rows.push({ kind: "routine", key: entry.id, entry, status: routineStatus(entry, tasks) });
      continue;
    }
    if (message.itemType === "context-reset") {
      previousAuthor = null;
      rows.push({ kind: "reset", key: entry.id, entry });
      continue;
    }
    if (message.itemType === "commentary") {
      const commentaryRow: ChannelRow = { kind: "commentary", key: entry.id, entry };
      // Parallel bots can finish turns out of order; keep each bot's wrap-up note under its own reply.
      if (entry.taskId !== null) {
        let insertAfter = -1;
        for (let index = rows.length - 1; index >= 0; index -= 1) {
          const candidate = rows[index]!;
          if (
            candidate.kind === "day" ||
            candidate.kind === "reset" ||
            candidate.kind === "notice" ||
            candidate.kind === "routine" ||
            (candidate.kind === "message" && candidate.entry.author.kind === "member")
          ) {
            break;
          }
          if (
            (candidate.kind === "message" || candidate.kind === "commentary") &&
            candidate.entry.author.id === entry.author.id &&
            candidate.entry.taskId === entry.taskId
          ) {
            insertAfter = index;
            break;
          }
        }
        if (insertAfter !== -1 && insertAfter < rows.length - 1) {
          rows.splice(insertAfter + 1, 0, commentaryRow);
          continue;
        }
      }
      rows.push(commentaryRow);
      continue;
    }
    if (entry.author.kind === "agent" && message.author === "system") {
      previousAuthor = null;
      rows.push({ kind: "handoff", key: entry.id, entry });
      continue;
    }
    if (message.author === "system" || entry.author.kind === "coordinator") {
      previousAuthor = null;
      rows.push({ kind: "notice", key: entry.id, entry });
      continue;
    }
    const author = `${entry.author.kind}:${entry.author.id}`;
    rows.push({ kind: "message", key: entry.id, entry, continued: author === previousAuthor });
    previousAuthor = author;
  }
  return rows;
}

function routineStatus(
  entry: OpenBotChannelMessage,
  tasks: ReadonlyArray<OpenBotChannelTask>,
): OpenBotChannelRoutineRunStatus {
  const owned = tasks.filter((task) => task.requestMessageId == entry.id);
  if (!owned.length) return tasks.some((task) => task.id == entry.taskId) ? "cancelled" : "queued";
  if (owned.some((task) => task.state == "running")) return "running";
  function stoppedBlocker(
    task: OpenBotChannelTask,
    seen = new Set<string>(),
  ): "failed" | "paused" | null {
    for (const id of task.dependencies) {
      if (seen.has(id)) continue;
      seen.add(id);
      const dependency = owned.find((candidate) => candidate.id == id);
      if (!dependency) continue;
      if (dependency.state == "failed" || dependency.state == "paused") return dependency.state;
      const blocked = stoppedBlocker(dependency, seen);
      if (blocked) return blocked;
    }
    return null;
  }
  const open = owned.filter((task) => task.state == "queued" || task.state == "waiting");
  if (open.length) {
    const blocked = open.map((task) => stoppedBlocker(task));
    if (blocked.includes(null)) return "queued";
    return blocked.includes("failed") ? "failed" : "needs-attention";
  }
  if (owned.some((task) => task.state == "failed")) return "failed";
  if (owned.some((task) => task.state == "paused")) return "needs-attention";
  if (owned.some((task) => task.parentTaskId == null && task.state == "cancelled"))
    return "cancelled";
  return owned.some((task) => task.state == "completed" && task.error) ? "failed" : "succeeded";
}

export function stoppedChannelTasks(tasks: ReadonlyArray<OpenBotChannelTask>) {
  const roots = new Map<string, OpenBotChannelTask>();
  for (const task of tasks) {
    if (!task.error || (task.state != "paused" && task.state != "failed")) continue;
    if (!roots.has(task.rootTaskId) || task.id == task.rootTaskId) roots.set(task.rootTaskId, task);
  }
  return [...roots.values()];
}

export function awaitingChannelReplies(tasks: ReadonlyArray<OpenBotChannelTask>) {
  const waiting = new Map(
    tasks.filter((task) => task.state == "waiting").map((task) => [task.id, task]),
  );
  return tasks.flatMap((task) => {
    const parent = task.parentTaskId ? waiting.get(task.parentTaskId) : undefined;
    if (!parent || task.state == "paused") return [];
    const finished =
      task.state == "completed" || task.state == "failed" || task.state == "cancelled";
    if (finished && parent.seenDependencies?.includes(task.id)) return [];
    return [{ task, parent, finished }];
  });
}

/** Live channels first, most recent activity on top; deleted ones in their own list. */
export function sortChannels(channels: ReadonlyArray<OpenBotChannelSummary>) {
  const at = (channel: OpenBotChannelSummary) => channel.lastMessage?.at ?? channel.createdAt;
  const sorted = [...channels].sort((left, right) => at(right).localeCompare(at(left)));
  return {
    live: sorted.filter((channel) => !channel.archived),
    archived: sorted.filter((channel) => channel.archived),
  };
}

const LONG_CHANNEL_MESSAGE_CHARS = 1200;
const LONG_CHANNEL_MESSAGE_LINES = 18;

export function isLongChannelMessage(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.length > LONG_CHANNEL_MESSAGE_CHARS ||
    trimmed.split(/\r?\n/u).length > LONG_CHANNEL_MESSAGE_LINES
  );
}

/**
 * `channel_assign` / `channel_transfer` prefixes `<recipient>: ` onto Markdown instructions,
 * which prevents leading headings/lists/fences on line 1 from parsing as Markdown blocks.
 */
export function formatHandoffMarkdown(text: string): string {
  return text.replace(/^([^:\n]{1,40}:)[ \t]+(?=(?:#{1,6}\s|[-*+]\s|\d+\.\s|```|>))/u, "$1\n\n");
}

const escapeTaskMentionRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Formats a task instruction shown right after its owner's name, stripping a redundant leading
 * mention or handoff prefix of that owner while keeping the expanded mention if nothing follows.
 */
export function channelTaskInstructionPreview(
  instruction: string,
  ownerAgentId: string | null,
  ownerName: string,
): string {
  const expandedFull = expandChatTagReferences(instruction).trim();
  if (ownerAgentId === null) return expandedFull;
  const trimmedStart = instruction.trimStart();
  const firstMention = leadingAddress(trimmedStart).mentions[0];
  if (firstMention?.start === 0) {
    if (firstMention.id !== ownerAgentId) return expandedFull;
    const rest = expandChatTagReferences(
      trimmedStart.slice(firstMention.end).replace(/^[\s,，:：]+/u, ""),
    ).trim();
    return rest.length > 0 ? rest : expandedFull;
  }
  const trimmedOwner = ownerName.trim();
  if (trimmedOwner.length > 0) {
    const escapedOwner = escapeTaskMentionRegExp(trimmedOwner);
    const plainMatch = new RegExp(`^@${escapedOwner}(?:[\\s,，:：]+|$)`, "iu").exec(trimmedStart);
    if (plainMatch) {
      const rest = expandChatTagReferences(trimmedStart.slice(plainMatch[0].length)).trim();
      return rest.length > 0 ? rest : expandedFull;
    }
    const handoffMatch = new RegExp(`^${escapedOwner}[:：]\\s*`, "iu").exec(trimmedStart);
    if (handoffMatch) {
      const rest = expandChatTagReferences(trimmedStart.slice(handoffMatch[0].length)).trim();
      return rest.length > 0 ? rest : expandedFull;
    }
  }
  return expandedFull;
}

/**
 * Returns the instruction preview for a row that already shows the owner's name inline,
 * returning an empty string when the entire instruction was just a bare `@owner` mention.
 */
export function channelTaskInlineInstruction(
  instruction: string,
  ownerAgentId: string | null,
  ownerName: string,
): string {
  const preview = channelTaskInstructionPreview(instruction, ownerAgentId, ownerName);
  const trimmedOwner = ownerName.trim();
  if (
    ownerAgentId !== null &&
    trimmedOwner.length > 0 &&
    preview.toLocaleLowerCase() === `@${trimmedOwner.toLocaleLowerCase()}`
  ) {
    return "";
  }
  return preview;
}

/** One id per channel message for read-aloud, shared by its button and a reply read on its own. */
export const channelReadAloudId = (entry: Pick<OpenBotChannelMessage, "channelId" | "id">) =>
  `openbot-channel:${entry.channelId}:${entry.id}`;

/** OpenBot names a copy "X copy", then "X copy 2" and on, never taking a name in use. */
export function openBotCopyName(
  sourceName: string,
  existingNames: Iterable<string>,
  maxLength: number,
): string {
  const taken = new Set([...existingNames].map((name) => name.toLocaleLowerCase()));
  const sourceBase =
    /^(.*?)(?: copy(?: \d+)?)$/iu.exec(sourceName)?.[1]?.trim() || sourceName.trim();
  for (let index = 1; ; index += 1) {
    const suffix = index === 1 ? " copy" : ` copy ${index}`;
    const base = sourceBase.slice(0, Math.max(1, maxLength - suffix.length)).trimEnd();
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

/** OpenBot lists hidden agents oldest first, with the agent id breaking ties. */
export function compareHiddenBots(
  a: { id: string; hiddenAt?: string | null | undefined },
  b: { id: string; hiddenAt?: string | null | undefined },
) {
  const time = (a.hiddenAt ?? "").localeCompare(b.hiddenAt ?? "");
  return time === 0 ? a.id.localeCompare(b.id) : time;
}

/** The phone keeps separate channel and bot sections, each in the member's pin order. */
export function openBotPinOrder(items: readonly OpenBotSidebarPin[]) {
  const ranks = new Map(items.map((item, index) => [item.kind + ":" + item.id, index]));
  const rank = (kind: OpenBotSidebarPin["kind"], id: string) =>
    ranks.get(kind + ":" + id) ?? items.length;
  return {
    has: (kind: OpenBotSidebarPin["kind"], id: string) => ranks.has(kind + ":" + id),
    ordered: <T extends { readonly id: string }>(
      kind: OpenBotSidebarPin["kind"],
      rows: readonly T[],
    ) => (items.length ? [...rows].sort((a, b) => rank(kind, a.id) - rank(kind, b.id)) : rows),
  };
}

export type OpenBotFolder = OpenBotSidebarLayout["sections"][number] & {
  readonly ancestors: readonly string[];
  readonly path: string;
};

export function openBotSidebarFolders(layout: OpenBotSidebarLayout | null): OpenBotFolder[] {
  if (!layout) return [];
  const sections = new Map(layout.sections.map((section) => [section.id, section]));
  const tree = new Map<string, OpenBotFolder>();
  // OpenBot publishes parents before their descendants, alongside built-in sections.
  for (const id of layout.order) {
    const section = sections.get(id);
    if (!section) continue;
    const parent = section.parentId == null ? undefined : tree.get(section.parentId);
    tree.set(id, {
      ...section,
      ancestors: parent ? [...parent.ancestors, parent.id] : [],
      path: parent ? `${parent.path} / ${section.name}` : section.name,
    });
  }
  return [...tree.values()];
}

export function openBotFolderTargets(folders: readonly OpenBotFolder[], folder: OpenBotFolder) {
  const children = folders.filter((item) => item.ancestors.includes(folder.id));
  const height = Math.max(
    0,
    ...children.map((item) => item.ancestors.length - folder.ancestors.length),
  );
  return folders.filter(
    (item) =>
      item.id != folder.id &&
      item.id != folder.parentId &&
      !item.ancestors.includes(folder.id) &&
      item.ancestors.length + 1 + height < OPENBOT_FOLDER_LEVELS,
  );
}

export function openBotFolderMove(
  folders: readonly OpenBotFolder[],
  folder: OpenBotFolder,
  direction: "up" | "down",
): OpenBotSidebarAction | null {
  const siblings = folders.filter((item) => item.parentId == folder.parentId);
  const index = siblings.findIndex((item) => item.id == folder.id);
  const delta = direction == "up" ? -1 : 1;
  if (index < 0 || !siblings[index + delta]) return null;
  return {
    type: "nest",
    sectionId: folder.id,
    parentId: folder.parentId ?? null,
    beforeSectionId: siblings[index + (direction == "up" ? -1 : 2)]?.id ?? null,
  };
}

export function openBotChatMove(
  ids: readonly string[],
  agentId: string,
  sectionId: string | null,
  direction: "up" | "down",
): OpenBotSidebarAction | null {
  const index = ids.indexOf(agentId);
  const delta = direction == "up" ? -1 : 1;
  if (index < 0 || !ids[index + delta]) return null;
  return {
    type: "move-agent",
    agentId,
    sectionId,
    beforeAgentId: ids[index + (direction == "up" ? -1 : 2)] ?? null,
  };
}

export function openBotChatRanks(layout: OpenBotSidebarLayout | null) {
  const ranks = new Map(layout?.agentOrder.map((id, i) => [id, i]));
  return (id: string) => ranks.get(id) ?? ranks.size;
}

export async function duplicateOpenBotFolder(
  section: OpenBotFolder,
  layout: OpenBotSidebarLayout,
  bots: readonly OpenBotBot[],
  mutate: (action: OpenBotSidebarAction) => Promise<OpenBotSidebarLayout | null>,
  copyBot: (bot: OpenBotBot, name: string, sectionId: string) => Promise<OpenBotBot | null>,
) {
  const rank = openBotChatRanks(layout);
  const sources = bots
    .filter((bot) => layout.agentAssignments[bot.id] == section.id)
    .sort((a, b) => rank(a.id) - rank(b.id));
  const name = openBotCopyName(
    section.name,
    layout.sections.map((item) => item.name),
    OPENBOT_FOLDER_NAME_MAX_LENGTH,
  );
  const next = await mutate({
    type: "create",
    name,
    ...(section.parentId ? { parentId: section.parentId } : {}),
  });
  const copy = next?.sections.find((item) => item.name == name);
  if (!copy) return;
  const names = bots.map((bot) => bot.name);
  for (const source of sources) {
    const bot = await copyBot(
      source,
      openBotCopyName(source.name, names, OPENBOT_BOT_NAME_MAX_LENGTH),
      copy.id,
    );
    if (!bot) return;
    names.push(bot.name);
    if (
      !(await mutate({
        type: "move-agent",
        agentId: bot.id,
        sectionId: copy.id,
        beforeAgentId: null,
      }))
    )
      return;
  }
  const siblings = openBotSidebarFolders(layout).filter(
    (item) => item.parentId == section.parentId,
  );
  const after = siblings[siblings.findIndex((item) => item.id == section.id) + 1];
  if (after)
    await mutate({
      type: "nest",
      sectionId: copy.id,
      parentId: section.parentId ?? null,
      beforeSectionId: after.id,
    });
}

export function openBotFolderRows(
  layout: OpenBotSidebarLayout | null,
  pins: OpenBotSidebarPins | null,
  bots: readonly OpenBotBot[],
  channels: readonly OpenBotChannelSummary[],
) {
  const folders = openBotSidebarFolders(layout);
  const globalPins = openBotPinOrder(pins?.items ?? []);
  const localPins = openBotPinOrder(pins?.folderItems ?? []);
  const rank = openBotChatRanks(layout);
  const main = (kind: OpenBotSidebarPin["kind"], id: string) =>
    !layout?.agentAssignments[id] || globalPins.has(kind, id);
  const chats = [
    ...bots.map((bot) => ({ kind: "agent" as const, id: bot.id, bot })),
    ...channels.map((channel) => ({ kind: "channel" as const, id: channel.id, channel })),
  ]
    .filter((item) => !main(item.kind, item.id))
    .sort((a, b) => rank(a.id) - rank(b.id));
  const sections = new Map<string, typeof chats>();
  for (const item of chats) {
    const key = layout?.agentAssignments[item.id];
    if (!key) continue;
    const rows = sections.get(key);
    if (rows) rows.push(item);
    else sections.set(key, [item]);
  }
  const byOrder = (a: { id: string }, b: { id: string }) => rank(a.id) - rank(b.id);
  return {
    bots: globalPins.ordered("agent", bots.filter((bot) => main("agent", bot.id)).sort(byOrder)),
    channels: globalPins.ordered(
      "channel",
      channels.filter((channel) => main("channel", channel.id)).sort(byOrder),
    ),
    folders,
    groups: folders.map((folder) => {
      const rows = sections.get(folder.id) ?? [];
      const pinned = rows.filter((item) => localPins.has(item.kind, item.id));
      const rest = rows.filter((item) => !localPins.has(item.kind, item.id));
      const pinnedIds = pinned.map((item) => item.id);
      const ids = rest.map((item) => item.id);
      return {
        folder,
        rows: [...pinned, ...rest].map((item) => ({
          ...item,
          siblings: localPins.has(item.kind, item.id) ? pinnedIds : ids,
        })),
      };
    }),
  };
}
