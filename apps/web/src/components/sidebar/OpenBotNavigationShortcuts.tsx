import { useAtomValue } from "@effect/atom-react";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { sortChannels } from "@t3tools/shared/openbotChannelPresentation";
import { useLocation, useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isConfirmDialogActive, requestConfirmDialog } from "../../confirmDialog";
import {
  isOpenBotFocusComposerShortcut,
  isOpenBotNewBotShortcut,
  isOpenBotShowShortcutsShortcut,
  isOpenBotStopAllAgentsShortcut,
  openBotDigitShortcutIndex,
  openBotHistoryDirectionFromShortcut,
  openBotNeighborDirectionFromShortcut,
  openBotServerSwitchShortcutIndex,
} from "../../keybindings";
import { isElementOfAnyWindow, useOwnerWindow } from "../../lib/ownerWindow";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { openBotDialog } from "../BotDialog";
import { toastManager } from "../ui/toast";
import { useBotDirectMessages } from "./botDirectMessages";
import { botItemKey, channelItemKey, useBotsSidebarStore } from "./botsSidebarStore";
import {
  findOpenBotHistoryBot,
  isOpenBotHistoryEntryValid,
  nearestOpenBotHistoryIndex,
  openBotHistoryEntryKey,
  resolveOpenBotChatEntryFromPathname,
  useOpenBotChatHistoryStore,
  type OpenBotChatHistoryEntry,
} from "./openbotChatHistory";
import {
  readSavedOpenBotWorkspace,
  useRestoreLastWorkspacePreference,
  writeSavedOpenBotWorkspace,
} from "./openbotRestoreWorkspace";
import {
  closeOpenBotWorkspaceModal,
  openOpenBotWorkspaceModal,
  useActiveOpenBotWorkspaceModal,
  useActiveOpenBotWorkspaceModalItemId,
  type OpenBotWorkspaceModal,
} from "./OpenBotWorkspaceModalsHost";
import { useSidebarSection, WORKSPACE_RAIL_ITEMS } from "./SidebarBots";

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

function isModalBlockingNavigation(
  doc: Document,
  activeWorkspaceModal: OpenBotWorkspaceModal | null,
): boolean {
  if (isConfirmDialogActive()) return true;
  if (doc.querySelector('[role="alertdialog"]:not([inert]),[role="menu"]:not([inert])') !== null) {
    return true;
  }
  const openDialogs = doc.querySelectorAll(
    '[role="dialog"]:not([inert]),[data-slot="sheet-popup"]:not([inert])',
  ).length;
  // OpenBot workspace modals are full-window pages hosted in a single Dialog; allow workspace
  // shortcuts while one is open unless Global Search or a nested dialog is layered on top.
  if (activeWorkspaceModal !== null && activeWorkspaceModal !== "search") {
    return openDialogs > 1;
  }
  return openDialogs > 0;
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

function focusVisibleComposer(doc: Document): boolean {
  const candidates = [
    '[data-workspace-area="composer"] [contenteditable="true"]',
    '[data-workspace-area="composer"] textarea',
    "[data-channel-composer] textarea",
    'main [contenteditable="true"]',
    "main textarea",
  ];
  for (const selector of candidates) {
    const el = doc.querySelector<HTMLElement>(selector);
    if (el && el.offsetParent !== null) {
      el.focus();
      return true;
    }
  }
  return false;
}

function routeEnvironmentIdFromPathname(pathname: string): EnvironmentId | null {
  const channelMatch = /^\/channels\/([^/]+)\/([^/]+)/u.exec(pathname);
  if (channelMatch) return decodeURIComponent(channelMatch[1]!) as EnvironmentId;
  const threadMatch = /^\/([^/]+)\/([^/]+)/u.exec(pathname);
  if (!threadMatch) return null;
  const firstSegment = decodeURIComponent(threadMatch[1]!);
  if (firstSegment === "settings" || firstSegment === "channels" || firstSegment === "usage") {
    return null;
  }
  return firstSegment as EnvironmentId;
}

/** Global OpenBot navigation, Cmd+1..9 switcher, Stop All Agents, and history shortcuts. */
export function OpenBotNavigationShortcuts() {
  const gt = useGT();
  const view = useOwnerWindow();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const { section: sidebarSection } = useSidebarSection();
  const activeWorkspaceModal = useActiveOpenBotWorkspaceModal();
  const activeWorkspaceModalItemId = useActiveOpenBotWorkspaceModalItemId();
  const environments = useOpenBotEnvironments();
  const threads = useQuietThreadShells();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const botDms = useBotDirectMessages();
  const hiddenBotKeys = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const pinnedKeys = useBotsSidebarStore((state) => state.pinnedKeys);
  const workspaceRailPinned = useBotsSidebarStore((state) => state.workspaceRailPinned);
  const restoreLastWorkspace = useRestoreLastWorkspacePreference();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const computerUseAction = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
  });
  const restoreAttemptedRef = useRef(false);

  const isBotThread = (environmentId: EnvironmentId, projectId: string): boolean => {
    const env = environments.find((candidate) => candidate.environmentId === environmentId);
    if (!env) return false;
    const bots = AsyncResult.getOrElse(env.bots, () => null)?.bots ?? [];
    return bots.some((bot) => bot.projectId === projectId);
  };

  const isBotsSurface = useEffectEvent((): boolean => {
    if (activeWorkspaceModal !== null) return true;
    if (pathname.startsWith("/channels/")) return true;
    const threadMatch = /^\/([^/]+)\/([^/]+)/u.exec(pathname);
    if (threadMatch) {
      const firstSegment = decodeURIComponent(threadMatch[1]!);
      if (firstSegment === "settings" || firstSegment === "usage") return false;
      const envId = firstSegment as EnvironmentId;
      const threadId = decodeURIComponent(threadMatch[2]!);
      const activeThread = threads.find(
        (thread) => thread.environmentId === envId && thread.id === threadId,
      );
      if (activeThread) {
        return isBotThread(envId, activeThread.projectId);
      }
      // Unloaded or non-bot thread route: never hijack Code thread shortcuts.
      return false;
    }
    if (pathname.startsWith("/settings") || pathname.startsWith("/usage")) return false;
    return sidebarSection === "bots";
  });

  const isHistoryEntryValid = useEffectEvent((entry: OpenBotChatHistoryEntry): boolean =>
    isOpenBotHistoryEntryValid(entry, { environments, threads, hiddenBotKeys }),
  );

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
    if (activeWorkspaceModal !== null) closeOpenBotWorkspaceModal();
    if (target.kind === "bot") {
      void botDms.open(target.environmentId, target.bot);
      return;
    }
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId: target.environmentId, channelId: target.channel.id },
    });
  };

  const openHistoryEntry = useEffectEvent((entry: OpenBotChatHistoryEntry) => {
    if (activeWorkspaceModal !== null) closeOpenBotWorkspaceModal();
    if (entry.kind === "channel") {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: entry.environmentId, channelId: entry.channelId },
      });
      return;
    }
    if (entry.threadId) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: entry.environmentId, threadId: ThreadId.make(entry.threadId) },
      });
      return;
    }
    const bot = findOpenBotHistoryBot(environments, entry.environmentId, entry.botId);
    if (bot) {
      void botDms.open(entry.environmentId, bot);
    }
  });

  const goInHistory = useEffectEvent((offset: 1 | -1): boolean => {
    const store = useOpenBotChatHistoryStore.getState();
    const targetIndex = nearestOpenBotHistoryIndex(
      { entries: store.entries, index: store.index },
      offset,
      isHistoryEntryValid,
    );
    const target = targetIndex >= 0 ? store.entries[targetIndex] : undefined;
    if (!target) return false;
    store.setPendingTarget(targetIndex);
    openHistoryEntry(target);
    return true;
  });

  const goBack = useEffectEvent((): boolean => {
    if (activeWorkspaceModal !== null) {
      closeOpenBotWorkspaceModal();
      return true;
    }
    return goInHistory(-1);
  });

  const goForward = useEffectEvent((): boolean => goInHistory(1));

  const switchItem = useEffectEvent((direction: -1 | 1) => {
    const ordered = buildOrderedEntries();
    if (ordered.length === 0) return;

    let activeIndex = -1;
    const channelMatch = /^\/channels\/([^/]+)\/([^/]+)/u.exec(pathname);
    if (channelMatch) {
      const envId = decodeURIComponent(channelMatch[1]!);
      const chId = decodeURIComponent(channelMatch[2]!);
      activeIndex = ordered.findIndex(
        (item) =>
          item.kind === "channel" && item.environmentId === envId && item.channel.id === chId,
      );
    } else {
      const threadMatch = /^\/([^/]+)\/([^/]+)/u.exec(pathname);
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

  const switchByDigit = useEffectEvent((index: number): boolean => {
    if (workspaceRailPinned) {
      const railItem = WORKSPACE_RAIL_ITEMS[index];
      if (railItem) {
        openOpenBotWorkspaceModal(railItem.modal);
        return true;
      }
      return false;
    }
    const ordered = buildOrderedEntries();
    const target = ordered[index];
    if (target) {
      openEntry(target);
      return true;
    }
    return false;
  });

  const switchServerByDigit = useEffectEvent((index: number): boolean => {
    const targetEnv = environments[index];
    if (!targetEnv) return false;
    useOpenBotChatHistoryStore.getState().setActiveEnvironmentId(targetEnv.environmentId);
    const ordered = buildOrderedEntries();
    const firstForEnv = ordered.find((item) => item.environmentId === targetEnv.environmentId);
    if (firstForEnv) {
      openEntry(firstForEnv);
      return true;
    }
    toastManager.add({
      type: "info",
      title: gt`Switched to ${{ environment: targetEnv.label }}`,
    });
    return true;
  });

  const openNewBot = useEffectEvent((): boolean => {
    const routeEnvId = routeEnvironmentIdFromPathname(pathname);
    const storedEnvId = useOpenBotChatHistoryStore.getState().activeEnvironmentId;
    const targetEnv =
      (routeEnvId ? environments.find((env) => env.environmentId === routeEnvId) : undefined) ??
      (storedEnvId ? environments.find((env) => env.environmentId === storedEnvId) : undefined) ??
      environments[0];
    if (!targetEnv) return false;
    openBotDialog({ kind: "create", environmentId: targetEnv.environmentId });
    return true;
  });

  const openShortcutsSettings = useEffectEvent(() => {
    if (activeWorkspaceModal !== null) closeOpenBotWorkspaceModal();
    void navigate({ to: "/settings/keybindings" });
  });

  const stopAllAgents = useEffectEvent(async () => {
    if (environments.length === 0) return;
    const confirmPromise = requestConfirmDialog(
      gt`Stop all running bots and activate computer-use emergency stop?`,
      { variant: "destructive", initialFocus: "cancel" },
      view,
    );
    if (confirmPromise !== undefined) {
      const confirmed = await confirmPromise;
      if (!confirmed) return;
    }

    const runningBotThreads = threads.filter(
      (thread) =>
        resolveThreadWorkingStartedAt(thread) !== null &&
        isBotThread(thread.environmentId, thread.projectId),
    );
    const targetEnvironmentIds = environments.map((env) => env.environmentId);
    let stoppedCount = 0;
    await Promise.all([
      ...runningBotThreads.map(async (thread) => {
        const res = await interruptTurn({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        });
        if (res._tag === "Success") stoppedCount += 1;
      }),
      ...targetEnvironmentIds.map((environmentId) =>
        computerUseAction({
          environmentId,
          input: { _tag: "emergencyStop", stopped: true },
        }),
      ),
    ]);

    const toastId = toastManager.add({
      type: "info",
      title:
        stoppedCount > 0
          ? gt`Stopped ${{ count: stoppedCount }} running bots`
          : gt`Emergency stop enabled for all bots`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          void Promise.all(
            targetEnvironmentIds.map((environmentId) =>
              computerUseAction({
                environmentId,
                input: { _tag: "emergencyStop", stopped: false },
              }),
            ),
          );
        },
      },
    });
  });

  const currentChat = resolveOpenBotChatEntryFromPathname(pathname, environments, threads);
  const openChatKey = activeWorkspaceModal === null ? openBotHistoryEntryKey(currentChat) : null;
  const savedModal =
    activeWorkspaceModal !== null && activeWorkspaceModal !== "search"
      ? activeWorkspaceModal
      : null;

  const recordActiveChat = useEffectEvent(() => {
    if (!currentChat || activeWorkspaceModal !== null) return;
    if (!isHistoryEntryValid(currentChat)) return;
    useOpenBotChatHistoryStore.getState().record(currentChat, isHistoryEntryValid);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Record active OpenBot bot/channel visits into the validated 50-entry chat history stack.
  useEffect(() => {
    if (!openChatKey || activeWorkspaceModal !== null) return;
    recordActiveChat();
  }, [openChatKey, activeWorkspaceModal]);

  const persistActiveWorkspace = useEffectEvent((itemId: string | null) => {
    if (!currentChat && !savedModal) return;
    writeSavedOpenBotWorkspace({
      entry: currentChat,
      modal: savedModal,
      itemId,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist the latest OpenBot workspace location so it can be restored on next launch when restoreLastWorkspace is enabled.
  useEffect(() => {
    if (!restoreLastWorkspace) return;
    if (!openChatKey && !savedModal) return;
    persistActiveWorkspace(savedModal ? activeWorkspaceModalItemId : null);
  }, [restoreLastWorkspace, openChatKey, savedModal, activeWorkspaceModalItemId]);

  const environmentsLoaded =
    environments.length > 0 &&
    environments.every(
      (env) => !AsyncResult.isInitial(env.bots) && !AsyncResult.isInitial(env.channels),
    );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore the last OpenBot workspace once on initial launch when landing on the Bots home screen.
  useEffect(() => {
    if (restoreAttemptedRef.current) return;
    if (!restoreLastWorkspace) {
      restoreAttemptedRef.current = true;
      return;
    }
    if (pathname !== "/" || searchStr.includes("tool=")) {
      restoreAttemptedRef.current = true;
      return;
    }
    if (sidebarSection !== "bots" || activeWorkspaceModal !== null) return;
    if (!environmentsLoaded) return;
    restoreAttemptedRef.current = true;

    const saved = readSavedOpenBotWorkspace();
    if (!saved) return;
    if (saved.entry && isHistoryEntryValid(saved.entry)) {
      openHistoryEntry(saved.entry);
    }
    if (saved.modal) {
      openOpenBotWorkspaceModal(saved.modal, saved.itemId ? { itemId: saved.itemId } : undefined);
    }
  }, [
    restoreLastWorkspace,
    pathname,
    searchStr,
    sidebarSection,
    activeWorkspaceModal,
    environmentsLoaded,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register Back/Forward handlers for SidebarBots header history buttons.
  useEffect(() => {
    return useOpenBotChatHistoryStore.getState().registerNavigationHandlers({
      goBack: () => {
        goBack();
      },
      goForward: () => {
        goForward();
      },
    });
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Listens to global keyboard shortcuts, mouse back/forward buttons, and Electron menu events for OpenBot navigation.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (isCommandPaletteOpen(view)) return;
      if (isElementOfAnyWindow(event.target) && event.target.closest("[data-keybinding-capture]")) {
        return;
      }

      const onBotsSurface = isBotsSurface();
      if (!onBotsSurface) return;
      if (isModalBlockingNavigation(view.document, activeWorkspaceModal)) return;
      if (isTerminalFocused(view.document)) return;

      const editable = isEditableTarget(event.target);

      if (isOpenBotStopAllAgentsShortcut(event, keybindings)) {
        if (editable) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void stopAllAgents();
        return;
      }

      if (isOpenBotFocusComposerShortcut(event, keybindings)) {
        if (focusVisibleComposer(view.document)) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }

      const serverIndex = openBotServerSwitchShortcutIndex(event);
      if (serverIndex !== null) {
        if (switchServerByDigit(serverIndex)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      if (isOpenBotNewBotShortcut(event, keybindings) && !editable) {
        if (openNewBot()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      if (isOpenBotShowShortcutsShortcut(event, keybindings) && !editable) {
        event.preventDefault();
        event.stopImmediatePropagation();
        openShortcutsSettings();
        return;
      }

      const historyDir = openBotHistoryDirectionFromShortcut(event, keybindings);
      if (historyDir !== null && !editable) {
        const handled = historyDir < 0 ? goBack() : goForward();
        if (handled) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      const digitIndex = openBotDigitShortcutIndex(event);
      if (digitIndex !== null) {
        if (switchByDigit(digitIndex)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      const direction = openBotNeighborDirectionFromShortcut(event, keybindings);
      if (direction === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      switchItem(direction);
    };

    const onMouseUp = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.button !== 3 && event.button !== 4) return;
      if (!isBotsSurface()) return;
      if (isModalBlockingNavigation(view.document, activeWorkspaceModal)) return;
      const handled = event.button === 3 ? goBack() : goForward();
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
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
    view.addEventListener("mouseup", onMouseUp);
    view.addEventListener("bud:openbot-switch-agent", onMenuSwitch);
    view.addEventListener("bud:openbot-stop-all-agents", onStopAllEvent);
    return () => {
      view.removeEventListener("keydown", onKeyDown, true);
      view.removeEventListener("mouseup", onMouseUp);
      view.removeEventListener("bud:openbot-switch-agent", onMenuSwitch);
      view.removeEventListener("bud:openbot-stop-all-agents", onStopAllEvent);
    };
  }, [view, activeWorkspaceModal, keybindings]);

  return null;
}
