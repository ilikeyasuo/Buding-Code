import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  openBotDirectThreads,
  openBotReadState,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  isOpenBotWorkThreadId,
  type OpenBotBot,
  type OpenBotUnreadMarker,
} from "@t3tools/contracts/openbot";
import {
  openBotChannelIsUnread,
  type OpenBotChannelSummary,
} from "@t3tools/contracts/openbotChannels";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { PreviewTakeover } from "@t3tools/contracts/preview";
import { openBotFolderRows } from "@t3tools/shared/openbotChannelPresentation";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { openBotEnvironmentsAtom } from "../../../state/botProjects";
import { environmentPresentations } from "../../../state/presentation";
import { previewEnvironment } from "../../../state/preview";
import { environmentProjects } from "../../../state/projects";
import { environmentThreadShells } from "../../../state/threads";
import {
  botItemKey,
  channelItemKey,
  pinsForHost,
  useBotsSidebarStore,
} from "../../sidebar/botsSidebarStore";
import { islandVisible, type IslandPreference } from "./preferences";

const priorities = [
  "question",
  "approval",
  "takeover",
  "limited",
  "failed",
  "working",
  "message",
] as const;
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
          : status == "limited"
            ? "limited"
            : status == "failed"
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

function codeProjectBot(
  project: EnvironmentProject | undefined,
  projectId: ProjectId,
  sample: EnvironmentThreadShell,
): OpenBotBot {
  const seed = `code-${projectId.toLowerCase().replace(/[^a-z0-9:-]/g, "-")}`.slice(0, 128);
  return {
    id: TrimmedNonEmptyString.make(`code:${projectId}`),
    name: project?.title ?? TrimmedNonEmptyString.make("Code"),
    title: project?.workspaceRoot ?? "",
    projectId,
    workspacePath: project?.workspaceRoot ?? sample.worktreePath ?? "",
    modelSelection: project?.defaultModelSelection ?? sample.modelSelection,
    runtimeMode: sample.runtimeMode,
    backupModels: null,
    avatarUrl: null,
    avatarHue: null,
    avatarSeed: seed,
    hiddenAt: null,
  };
}

const panelData = Atom.make((get) => {
  const threads = get(environmentThreadShells.quietThreadShellsAtom);
  const direct = openBotDirectThreads(threads);
  const byId = new Map(
    threads.map((thread) => [JSON.stringify([thread.environmentId, thread.id]), thread]),
  );
  const projectsByKey = new Map(
    get(environmentProjects.projectsAtom).map((project) => [
      `${project.environmentId}:${project.id}`,
      project,
    ]),
  );
  const openBotByEnv = new Map(
    get(openBotEnvironmentsAtom).map((environment) => [environment.environmentId, environment]),
  );
  const connected = [...get(environmentPresentations.presentationsAtom)].filter(
    ([, presentation]) => presentation.connection.phase === "connected",
  );
  return connected.map(([environmentId, presentation]) => {
    const openBot = openBotByEnv.get(environmentId);
    const label = openBot?.label ?? presentation.entry.target.label;
    const layout = openBot?.layout ?? null;
    const unreadMarkers = openBot?.unreadMarkers ?? [];
    const bots = openBot ? (AsyncResult.getOrElse(openBot.bots, () => null)?.bots ?? []) : [];
    const channels = openBot
      ? (AsyncResult.getOrElse(openBot.channels, () => null)?.channels.filter(
          (channel) => !channel.archived,
        ) ?? [])
      : [];
    const takeovers = get(previewEnvironment.pendingTakeovers(environmentId));
    const seats = new Map<string, DockSeat>();
    const botProjectIds = new Set<ProjectId>();
    for (const bot of bots) {
      botProjectIds.add(bot.projectId);
      const dms = direct(environmentId, bot);
      const read = openBotReadState(dms, bot.id, unreadMarkers);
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
      const channelUnread = openBotChannelIsUnread(channel);
      const activities = (channel.threads ?? []).flatMap(({ agentId, threadId }) => {
        const bot = members.get(agentId);
        const thread = byId.get(JSON.stringify([environmentId, threadId]));
        if (!thread || !bot) return [];
        const item = activity(
          thread,
          bot,
          channel,
          takeovers.find((card) => card.threadId == threadId) ?? null,
          channelUnread,
        );
        return item ? [item] : [];
      });
      const key = channelItemKey(environmentId, channel.id);
      const unread = channelUnread ? Math.max(channel.unreadCount, 1) : 0;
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
    const codeThreadsByProject = new Map<ProjectId, EnvironmentThreadShell[]>();
    for (const thread of threads) {
      if (
        thread.environmentId !== environmentId ||
        thread.archivedAt != null ||
        !isListedThreadLineage(thread.lineage) ||
        isOpenBotWorkThreadId(thread.id) ||
        botProjectIds.has(thread.projectId)
      ) {
        continue;
      }
      const group = codeThreadsByProject.get(thread.projectId);
      if (group) group.push(thread);
      else codeThreadsByProject.set(thread.projectId, [thread]);
    }
    const codeSeats: Array<{ readonly key: string; readonly updatedAt: string }> = [];
    for (const [projectId, projectThreads] of codeThreadsByProject) {
      projectThreads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const sample = projectThreads[0];
      if (!sample) continue;
      const read = openBotReadState(projectThreads, "code", unreadMarkers);
      const unread = new Set([
        ...read.marked.map((marker) => marker.threadId),
        ...read.unseen.map((thread) => thread.id),
      ]);
      const codeBot = codeProjectBot(
        projectsByKey.get(`${environmentId}:${projectId}`),
        projectId,
        sample,
      );
      const activities = projectThreads.flatMap((thread) => {
        const item = activity(
          thread,
          codeBot,
          null,
          takeovers.find((card) => card.threadId == thread.id) ?? null,
          unread.has(thread.id),
        );
        return item ? [item] : [];
      });
      if (activities.length === 0 && unread.size === 0) continue;
      const key = botItemKey(environmentId, codeBot.id);
      seats.set(key, {
        key,
        environmentId,
        kind: "bot",
        name: codeBot.name,
        bot: codeBot,
        threads: projectThreads,
        markers: read.marked,
        unreadThreads: projectThreads.filter((thread) => unread.has(thread.id)),
        activities,
        unread: unread.size,
      });
      codeSeats.push({ key, updatedAt: sample.updatedAt });
    }
    codeSeats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      environmentId,
      label,
      bots,
      channels,
      seats,
      codeSeatKeys: codeSeats.map((entry) => entry.key),
      layout,
    };
  });
}).pipe(Atom.withLabel("openbot-panel-activity"));

export function usePanelEnvironments(): readonly PanelEnvironment[] {
  const data = useAtomValue(panelData);
  const pinned = useBotsSidebarStore((state) => state.pinnedKeys);
  const folderPinned = useBotsSidebarStore((state) => state.folderPinnedKeys);
  const hidden = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const muted = useBotsSidebarStore((state) => state.mutedBotKeys);
  const unread = useBotsSidebarStore((state) => state.unreadKeys);
  return data.map(({ environmentId, label, bots, channels, seats, codeSeatKeys, layout }) => {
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
      ...codeSeatKeys,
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
