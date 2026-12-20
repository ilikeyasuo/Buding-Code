import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { isMacPlatform } from "../../lib/utils";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { useBotDirectMessages } from "./botDirectMessages";
import { botItemKey, channelItemKey, useBotsSidebarStore } from "./botsSidebarStore";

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

/**
 * Keyboard shortcuts to switch to the previous or next visible Bot or Channel in the Bots sidebar
 * (Cmd+Option+Up/Down on macOS, Ctrl+Alt+Up/Down on Windows/Linux), wrapping at the ends.
 */
export function OpenBotNavigationShortcuts() {
  const view = useOwnerWindow();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const environments = useOpenBotEnvironments();
  const threads = useQuietThreadShells();
  const botDms = useBotDirectMessages();
  const hiddenBotKeys = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const pinnedKeys = useBotsSidebarStore((state) => state.pinnedKeys);

  const switchItem = useEffectEvent((direction: -1 | 1) => {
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

    if (items.length === 0) return;

    // Pinned items come first in their pin order, followed by unpinned items in sidebar order.
    const pinned = items
      .filter((item) => Number.isFinite(item.pinnedRank))
      .toSorted((left, right) => left.pinnedRank - right.pinnedRank);
    const unpinned = items.filter((item) => !Number.isFinite(item.pinnedRank));
    const ordered = [...pinned, ...unpinned];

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
    if (!target) return;

    if (target.kind === "bot") {
      void botDms.open(target.environmentId, target.bot);
      return;
    }
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId: target.environmentId, channelId: target.channel.id },
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens to global keyboard shortcuts and Electron menu events for cycling bots and channels.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (isCommandPaletteOpen(view)) return;
      if (isElementOfAnyWindow(event.target) && event.target.closest("[data-keybinding-capture]")) {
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

    view.addEventListener("keydown", onKeyDown, true);
    view.addEventListener("bud:openbot-switch-agent", onMenuSwitch);
    return () => {
      view.removeEventListener("keydown", onKeyDown, true);
      view.removeEventListener("bud:openbot-switch-agent", onMenuSwitch);
    };
  }, [view]);

  return null;
}
