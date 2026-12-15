import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  openBotDirectThreads,
  openBotReadState,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  openBotChannelIsUnread,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type OpenBotUnreadMarker,
  type PreviewTakeover,
} from "@t3tools/contracts";
import { openBotFolderRows } from "@t3tools/shared/openbotChannelPresentation";
import { AsyncResult, Atom } from "effect/reactivity";
import { openBotEnvironmentsAtom } from "../../../state/botProjects";
import { previewEnvironment } from "../../../state/preview";
import { environmentThreadShells } from "../../../state/threads";
import {
  botItemKey,
  channelItemKey,
  pinsForHost,
  useBotsSidebarStore,
} from "../../sidebar/botsSidebarStore";
import { islandVisible, type IslandPreference } from "./preferences";

const priorities = ["question", "approval", "takeover", "failed", "working", "message"] as const;
export type ActivityMode = (typeof priorities)[number];
export type BotActivity = {
  readonly key: string;
  readonly mode: ActivityMode;
  readonly thread: EnvironmentThreadShell;
  readonly bot: OpenBotBot;
  readonly channel: OpenBotChannelSummary | null;
  readonly takeover: PreviewTakeover | null;
};

export type DockSeat = {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly activities: readonly BotActivity[];
  readonly unread: number;
} & (
  | {
      readonly kind: "bot";
      readonly bot: OpenBotBot;
      readonly threads: readonly EnvironmentThreadShell[];
      readonly markers: readonly OpenBotUnreadMarker[];
      readonly unreadThreads: readonly EnvironmentThreadShell[];
    }
  | { readonly kind: "channel"; readonly channel: OpenBotChannelSummary }
);

export type PanelEnvironment = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly bots: readonly OpenBotBot[];
  readonly seats: readonly DockSeat[];
  readonly activities: readonly BotActivity[];
};

function activity(
  thread: EnvironmentThreadShell,
  bot: OpenBotBot,
  channel: OpenBotChannelSummary | null,
  takeover: PreviewTakeover | null,
  unread: boolean,
): BotActivity | null {
  const status = resolveThreadListRowStatus(thread);
  const mode =
    status == "input"
      ? "question"
      : status == "approval"
        ? "approval"
        : takeover
          ? "takeover"
          : status == "failed" || status == "limited"
            ? "failed"
            : status == "working" || status == "preparing"
              ? "working"
              : unread && thread.source.latestVisibleMessage?.role == "assistant"
                ? "message"
                : null;
  if (!mode) return null;
  const event =
    mode == "takeover"
      ? takeover?.requestId
      : mode == "approval" || mode == "question"
        ? thread.source.pendingRuntimeRequest?.id
        : mode == "message"
          ? thread.source.latestVisibleMessage?.id
          : thread.latestRun?.runId;
  return {
    key: JSON.stringify([thread.environmentId, thread.id, mode, event]),
    mode,
    bot,
    thread,
    channel,
    takeover,
  };
}

const panelData = Atom.make((get) => {
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  const direct = openBotDirectThreads(threads);
  const byId = new Map(
    threads.map((thread) => [JSON.stringify([thread.environmentId, thread.id]), thread]),
  );
  return get(openBotEnvironmentsAtom).map((environment) => {
    const { environmentId, label, layout } = environment;
    const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
    const channels =
      AsyncResult.getOrElse(environment.channels, () => null)?.channels.filter(
        (channel) => !channel.archived,
      ) ?? [];
    const takeovers = get(previewEnvironment.pendingTakeovers(environmentId));
    const seats = new Map<string, DockSeat>();
    for (const bot of bots) {
      const dms = direct(environmentId, bot);
      const read = openBotReadState(dms, bot.id, environment.unreadMarkers);
      const unread = new Set([
        ...read.marked.map((marker) => marker.threadId),
        ...read.unseen.map((dm) => dm.id),
      ]);
      const activities = dms.flatMap((dm) => {
        const item = activity(
          dm,
          bot,
          null,
          takeovers.find((card) => card.threadId == dm.id) ?? null,
          unread.has(dm.id),
        );
        return item ? [item] : [];
      });
      const key = botItemKey(environmentId, bot.id);
      seats.set(key, {
        key,
        environmentId,
        kind: "bot",
        name: bot.name,
        bot,
        threads: dms,
        markers: read.marked,
        unreadThreads: dms.filter((dm) => unread.has(dm.id)),
        activities,
        unread: unread.size,
      });
    }
    const members = new Map(bots.map((bot) => [bot.id, bot]));
    for (const channel of channels) {
      const activities = (channel.threads ?? []).flatMap(({ agentId, threadId }) => {
        const bot = members.get(agentId);
        const thread = byId.get(JSON.stringify([environmentId, threadId]));
        if (!thread || !bot) return [];
        const item = activity(
          thread,
          bot,
          channel,
          takeovers.find((card) => card.threadId == threadId) ?? null,
          false,
        );
        return item ? [item] : [];
      });
      const key = channelItemKey(environmentId, channel.id);
      const unread = openBotChannelIsUnread(channel) ? Math.max(channel.unreadCount, 1) : 0;
      seats.set(key, {
        key,
        environmentId,
        kind: "channel",
        name: channel.name,
        channel,
        activities,
        unread,
      });
    }
    return { environmentId, label, bots, channels, seats, layout };
  });
}).pipe(Atom.withLabel("openbot-panel-activity"));

export function usePanelEnvironments(): readonly PanelEnvironment[] {
  const data = useAtomValue(panelData);
  const pinned = useBotsSidebarStore((state) => state.pinnedKeys);
  const folderPinned = useBotsSidebarStore((state) => state.folderPinnedKeys);
  const hidden = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const muted = useBotsSidebarStore((state) => state.mutedBotKeys);
  const unread = useBotsSidebarStore((state) => state.unreadKeys);
  return data.map(({ environmentId, label, bots, channels, seats, layout }) => {
    const hiddenBot = (bot: OpenBotBot) =>
      bot.hiddenAt === undefined
        ? hidden.includes(botItemKey(environmentId, bot.id))
        : bot.hiddenAt != null;
    const ordered = openBotFolderRows(
      layout,
      {
        updatedAt: null,
        items: pinsForHost(environmentId, pinned),
        folderItems: pinsForHost(environmentId, folderPinned),
      },
      bots.filter((bot) => !hiddenBot(bot)),
      channels,
    );
    const keys = [
      ...ordered.bots.map((bot) => botItemKey(environmentId, bot.id)),
      ...ordered.channels.map((channel) => channelItemKey(environmentId, channel.id)),
      ...ordered.groups.flatMap((group) =>
        group.rows.map((row) =>
          row.kind == "agent"
            ? botItemKey(environmentId, row.id)
            : channelItemKey(environmentId, row.id),
        ),
      ),
    ];
    const shown = keys.flatMap((key) => {
      const seat = seats.get(key);
      if (!seat) return [];
      return unread.includes(key) && !seat.unread ? [{ ...seat, unread: 1 }] : [seat];
    });
    const activities = [...seats.values()].flatMap((seat) =>
      seat.activities.filter(({ bot, mode }) => {
        if (bot.notificationLevel == "nothing" || muted.includes(botItemKey(environmentId, bot.id)))
          return false;
        if (
          bot.notificationLevel == "needs-me" ||
          (bot.notificationLevel == null && hiddenBot(bot))
        ) {
          return mode == "question" || mode == "approval" || mode == "takeover";
        }
        return true;
      }),
    );
    return { environmentId, label, bots, seats: shown, activities };
  });
}

export function islandActivities(
  environments: readonly PanelEnvironment[],
  preference: IslandPreference,
  dismissed: readonly string[],
) {
  const visible = environments.filter((env) => islandVisible(preference, env.environmentId));
  return visible
    .flatMap((env) =>
      env.activities
        .filter((item) => !dismissed.includes(item.key))
        .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt)),
    )
    .sort((a, b) => priorities.indexOf(a.mode) - priorities.indexOf(b.mode));
}
