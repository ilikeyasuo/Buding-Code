import { useAtomValue } from "@effect/atom-react";
import {
  openBotDirectThreads,
  openBotReadState,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotUnreadMarker } from "@t3tools/contracts/openbot";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  openbotAgentFilterKey,
  openbotNotificationFilterAtom,
  shouldNotifyForOpenBotAgent,
  syncKnownHiddenOpenBotAgents,
} from "./openbotNotificationFilter.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadShells } from "../../state/threads.ts";

const emptyMarkers: readonly OpenBotUnreadMarker[] = [];

function formatOpenBotUnreadBadge(
  unreadCount: number,
  hasManualUnread: boolean,
): string | undefined {
  if (unreadCount > 99) return "99+";
  if (unreadCount > 0) return String(unreadCount);
  return hasManualUnread ? "" : undefined;
}

const openBotUnreadBadgeAtom = Atom.make((get): string | undefined => {
  const connectedIds: EnvironmentId[] = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    if (
      presentation.connection.phase === "connected" &&
      presentation.serverConfig?.environment.capabilities.openbotBots === true
    ) {
      connectedIds.push(environmentId);
    }
  }
  if (connectedIds.length === 0) return undefined;

  const directThreads = openBotDirectThreads(get(environmentThreadShells.quietThreadShellsAtom));
  const notificationFilter = get(openbotNotificationFilterAtom);
  let unreadCount = 0;
  let hasManualUnread = false;

  for (const environmentId of connectedIds) {
    const channelList = AsyncResult.getOrElse(
      get(serverEnvironment.openbotChannelsLive({ environmentId, input: {} })),
      () => null,
    );
    for (const channel of channelList?.channels ?? []) {
      if (channel.archived) continue;
      if (channel.unreadCount > 0) {
        unreadCount += channel.unreadCount;
      } else if (channel.manualUnreadToken !== undefined) {
        hasManualUnread = true;
      }
    }

    const botList = AsyncResult.getOrElse(
      get(serverEnvironment.openbotBotsLive({ environmentId, input: {} })),
      () => null,
    );
    if (botList !== null) {
      syncKnownHiddenOpenBotAgents(
        environmentId,
        botList.bots.filter((bot) => bot.hiddenAt != null).map((bot) => bot.id),
        notificationFilter,
      );
    }
    const markers = AsyncResult.getOrElse(
      get(serverEnvironment.openbotUnread({ environmentId, input: {} })),
      () => emptyMarkers,
    );
    for (const bot of botList?.bots ?? []) {
      if (bot.notificationLevel === "nothing") continue;
      if (
        !shouldNotifyForOpenBotAgent(
          notificationFilter,
          environmentId,
          bot.id,
          bot.hiddenAt != null,
        )
      ) {
        continue;
      }
      if (
        bot.hiddenAt != null &&
        !notificationFilter.myAgentKeys.includes(openbotAgentFilterKey(environmentId, bot.id))
      ) {
        continue;
      }
      const readState = openBotReadState(directThreads(environmentId, bot), bot.id, markers);
      if (readState.unseen.length > 0) {
        unreadCount += readState.unseen.length;
      } else if (readState.marked.length > 0) {
        hasManualUnread = true;
      }
    }
  }

  return formatOpenBotUnreadBadge(unreadCount, hasManualUnread);
}).pipe(Atom.keepAlive, Atom.withLabel("nitro-openbot-unread-badge"));

export function useOpenBotUnreadBadge(): string | undefined {
  return useAtomValue(openBotUnreadBadgeAtom);
}
