import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { isMacPlatform } from "../../lib/utils";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { useBotDirectMessages } from "./botDirectMessages";
import { botItemKey, channelItemKey, useBotsSidebarStore } from "./botsSidebarStore";
import { openOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";
import { WORKSPACE_RAIL_ITEMS } from "./SidebarBots";

type SidebarNavEntry =
  | {
      readonly kind: "bot";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly bot: OpenBotBot;
      readonly pinnedRank: number;
    }
  | {
      readonly kind: "channel";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly channel: OpenBotChannelSummary;
      readonly pinnedRank: number;
    };

function isModalBlockingNavigation(doc: Document): boolean {
  return (
    doc.querySelector('[role="dialog"]:not([inert]),[data-slot="sheet-popup"]:not([inert])') !==
    null
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!isElementOfAnyWindow(target)) return false;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") {
    return true;
  }
  return (
    ("isContentEditable" in target && Boolean(target.isContentEditable)) ||
    target.closest("[contenteditable]") !== null
  );
}

function isPrimaryModPressed(event: KeyboardEvent): boolean {
  const mac = isMacPlatform(navigator.platform);
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function isPrevNextAgentShortcut(event: KeyboardEvent): -1 | 1 | null {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return null;
  if (event.shiftKey) return null;
  const mac = isMacPlatform(navigator.platform);
  if (mac) {
    if (!event.metaKey || !event.altKey || event.ctrlKey) return null;
  } else {
    if (!event.ctrlKey || !event.altKey || event.metaKey) return null;
  }
  return event.key === "ArrowUp" ? -1 : 1;
}

function digitShortcutIndex(event: KeyboardEvent): number | null {
  if (event.altKey || event.shiftKey || !isPrimaryModPressed(event)) return null;
  if (!/^[1-9]$/u.test(event.key)) return null;
  return Number.parseInt(event.key, 10) - 1;
}

function isStopAllAgentsShortcut(event: KeyboardEvent): boolean {
  if (event.altKey || event.shiftKey || !isPrimaryModPressed(event)) return false;
  return event.key === ".";
}

function historyDirectionForShortcut(event: KeyboardEvent): -1 | 1 | null {
  const mac = isMacPlatform(navigator.platform);
  if (mac) {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
    if (event.key === "[") return -1;
    if (event.key === "]") return 1;
    return null;
  }
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key === "ArrowLeft") return -1;
  if (event.key === "ArrowRight") return 1;
  return null;
}

/** Global OpenBot navigation, Cmd+1..9 switcher, Stop All Agents, and history shortcuts. */
export function OpenBotNavigationShortcuts() {
  const gt = useGT();
  const view = useOwnerWindow();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const environments = useOpenBotEnvironments();
  const threads = useQuietThreadShells();
  const botDms = useBotDirectMessages();
  const hiddenBotKeys = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const pinnedKeys = useBotsSidebarStore((state) => state.pinnedKeys);
  const workspaceRailPinned = useBotsSidebarStore((state) => state.workspaceRailPinned);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const computerUseAction = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
  });

  const buildOrderedEntries = (): readonly SidebarNavEntry[] => {
    const pinnedIndex = new Map<string, number>(pinnedKeys.map((key, index) => [key, index]));
    const hiddenSet = new Set(hiddenBotKeys);
    const items: SidebarNavEntry[] = [];

    for (const environment of environments) {
      const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
      for (const bot of bots) {
        const key = botItemKey(environment.environmentId, bot.id);
        const hidden = bot.hiddenAt === undefined ? hiddenSet.has(key) : bot.hiddenAt != null;
        if (hidden) continue;
        items.push({
          kind: "bot",
          key,
          environmentId: environment.environmentId,
          bot,
          pinnedRank: pinnedIndex.get(key) ?? Number.POSITIVE_INFINITY,
        });
      }
      const channels = sortChannels(
        (AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? []).filter(
          (ch) => !ch.archived,
        ),
      );
      for (const channel of channels.live) {
        const key = channelItemKey(environment.environmentId, channel.id);
        items.push({
          kind: "channel",
          key,
          environmentId: environment.environmentId,
          channel,
          pinnedRank: pinnedIndex.get(key) ?? Number.POSITIVE_INFINITY,
        });
      }
    }

    const pinned = items
      .filter((item) => Number.isFinite(item.pinnedRank))
      .toSorted((left, right) => left.pinnedRank - right.pinnedRank);
    const unpinned = items.filter((item) => !Number.isFinite(item.pinnedRank));
    return [...pinned, ...unpinned];
  };

  const openEntry = (target: SidebarNavEntry) => {
    if (target.kind === "bot") {
      void botDms.open(target.environmentId, target.bot);
      return;
    }
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId: target.environmentId, channelId: target.channel.id },
    });
  };

  const switchItem = useEffectEvent((direction: -1 | 1) => {
    const ordered = buildOrderedEntries();
    if (ordered.length === 0) return;

    let activeIndex = -1;
    const channelMatch = /^\/channels\/([^/]+)\/([^/]+)/.exec(pathname);
    if (channelMatch) {
      const envId = decodeURIComponent(channelMatch[1]!);
      const chId = decodeURIComponent(channelMatch[2]!);
      activeIndex = ordered.findIndex(
        (item) =>
          item.kind === "channel" && item.environmentId === envId && item.channel.id === chId,
      );
    } else {
      const threadMatch = /^\/([^/]+)\/([^/]+)/.exec(pathname);
      if (threadMatch) {
        const envId = decodeURIComponent(threadMatch[1]!);
        const threadId = decodeURIComponent(threadMatch[2]!);
        const activeThread = threads.find(
          (thread) => thread.environmentId === envId && thread.id === threadId,
        );
        if (activeThread) {
          activeIndex = ordered.findIndex(
            (item) =>
              item.kind === "bot" &&
              item.environmentId === envId &&
              item.bot.projectId === activeThread.projectId,
          );
        }
      }
    }

    const targetIndex =
      activeIndex === -1
        ? direction > 0
          ? 0
          : ordered.length - 1
        : (activeIndex + direction + ordered.length) % ordered.length;
    const target = ordered[targetIndex];
    if (target) openEntry(target);
  });

  const switchByDigit = useEffectEvent((index: number) => {
    if (workspaceRailPinned) {
      const railItem = WORKSPACE_RAIL_ITEMS[index];
      if (railItem) {
        openOpenBotWorkspaceModal(railItem.modal);
        return;
      }
    }
    const ordered = buildOrderedEntries();
    const target = ordered[index];
    if (target) {
      openEntry(target);
      return;
    }
    const fallbackRail = WORKSPACE_RAIL_ITEMS[index];
    if (fallbackRail && environments.length > 0) {
      openOpenBotWorkspaceModal(fallbackRail.modal);
    }
  });

  const stopAllAgents = useEffectEvent(async () => {
    const runningThreads = threads.filter(
      (thread) => resolveThreadWorkingStartedAt(thread) !== null,
    );
    let stoppedCount = 0;
    await Promise.all([
      ...runningThreads.map(async (thread) => {
        const res = await interruptTurn({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
        if (res._tag === "Success") stoppedCount += 1;
      }),
      ...environments.map((env) =>
        computerUseAction({
          environmentId: env.environmentId,
          input: { _tag: "emergencyStop", stopped: true },
        }),
      ),
    ]);
    toastManager.add({
      type: "info",
      title:
        stoppedCount > 0
          ? gt`Stopped ${{ count: stoppedCount }} running agents`
          : gt`Sent stop signal to all active agents`,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens to global keyboard shortcuts and Electron menu events for cycling bots/channels, Cmd+1..9 switching, Stop All Agents, and history navigation.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (isCommandPaletteOpen(view)) return;
      if (isElementOfAnyWindow(event.target) && event.target.closest("[data-keybinding-capture]")) {
        return;
      }

      if (isStopAllAgentsShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        void stopAllAgents();
        return;
      }

      const historyDir = historyDirectionForShortcut(event);
      if (historyDir !== null && !isEditableTarget(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        if (historyDir < 0) view.history.back();
        else view.history.forward();
        return;
      }

      const digitIndex = digitShortcutIndex(event);
      if (digitIndex !== null) {
        event.preventDefault();
        event.stopPropagation();
        switchByDigit(digitIndex);
        return;
      }

      if (isModalBlockingNavigation(view.document)) return;
      const direction = isPrevNextAgentShortcut(event);
      if (direction === null) return;
      event.preventDefault();
      event.stopPropagation();
      switchItem(direction);
    };

    const onMenuSwitch = (event: Event) => {
      const detail = (event as CustomEvent<{ direction?: unknown }>).detail;
      if (detail?.direction === -1 || detail?.direction === 1) {
        switchItem(detail.direction);
      }
    };

    const onStopAllEvent = () => {
      void stopAllAgents();
    };

    view.addEventListener("keydown", onKeyDown, true);
    view.addEventListener("bud:openbot-switch-agent", onMenuSwitch);
    view.addEventListener("bud:openbot-stop-all-agents", onStopAllEvent);
    return () => {
      view.removeEventListener("keydown", onKeyDown, true);
      view.removeEventListener("bud:openbot-switch-agent", onMenuSwitch);
      view.removeEventListener("bud:openbot-stop-all-agents", onStopAllEvent);
    };
  }, [view]);

  return null;
}
