import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  isListedThreadLineage,
  isOpenBotWorkThreadId,
  type EnvironmentId,
  type OpenBotBot,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useQuietThreadShells } from "../../state/entities";
import { botItemKey, useBotsSidebarStore } from "./botsSidebarStore";

type ThreadShell = ReturnType<typeof useQuietThreadShells>[number];

export function useBotDirectMessages() {
  const threads = useQuietThreadShells();
  const navigate = useNavigate();
  const newThread = useNewThreadHandler();
  const byProject = new Map<string, ThreadShell[]>();
  for (const thread of threads) {
    if (
      thread.archivedAt != null ||
      !isListedThreadLineage(thread.lineage) ||
      isOpenBotWorkThreadId(thread.id)
    )
      continue;
    const key = `${thread.environmentId}:${thread.projectId}`;
    const group = byProject.get(key);
    if (group) group.push(thread);
    else byProject.set(key, [thread]);
  }

  const list = (environmentId: EnvironmentId, bot: OpenBotBot) =>
    (byProject.get(`${environmentId}:${bot.projectId}`) ?? []).toSorted((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt),
    );

  const open = async (environmentId: EnvironmentId, bot: OpenBotBot, startNew = false) => {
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
    const target = pending ?? dms.find(hasUnseenCompletion) ?? dms[0]!;
    await navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: target.id },
    });
  };
  return { list, open };
}
