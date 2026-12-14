// @effect-diagnostics globalDate:off -- Day separators group messages by the viewer's local calendar day.
import type {
  OpenBotAvatarHue,
  OpenBotSidebarPin,
  OpenBotChannelBrowser,
  OpenBotChannelMessage,
  OpenBotChannelSummary,
  OpenBotChannelTask,
  OpenBotChannelRoutineRunStatus,
  OpenBotConversationMessage,
} from "@t3tools/contracts";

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
      rows.push({ kind: "commentary", key: entry.id, entry });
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
