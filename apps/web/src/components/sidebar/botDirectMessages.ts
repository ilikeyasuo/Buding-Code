import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  hasUnseenCompletion,
  openBotDirectThreads,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { useNavigate } from "@tanstack/react-router";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useQuietThreadShells } from "../../state/entities";
import { botItemKey, useBotsSidebarStore } from "./botsSidebarStore";

export function useBotDirectMessages() {
  const threads = useQuietThreadShells();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const list = openBotDirectThreads(threads);
  const open = async (
    environmentId: EnvironmentId,
    bot: OpenBotBot,
    startNew = false,
    markedThread?: ThreadId,
  ) => {
    useBotsSidebarStore.getState().clearUnread(botItemKey(environmentId, bot.id));
    const dms = startNew ? [] : list(environmentId, bot);
    if (!dms.length) {
      await newThread(scopeProjectRef(environmentId, bot.projectId));
      return;
    }
    // OpenBot prioritizes a pending question or approval, then an unread reply.
    const pending = dms.find((thread) => {
      const status = resolveThreadListStatus(thread);
      return status === "approval" || status === "input";
    });
    const target =
      pending ??
      dms.find((dm) => dm.id == markedThread) ??
      dms.find(hasUnseenCompletion) ??
      dms[0]!;
    await navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: target.id },
    });
  };
  return { list, open };
}
