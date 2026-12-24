import { getMessages, msg, mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOpenBotWorkThreadId, type OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { ClientSettings } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { resolveThreadOpenRoute } from "../lib/sideChatPane";
import { isWindowsPlatform } from "../lib/utils";
import { openBotEnvironmentsAtom } from "../state/botProjects";
import {
  getBotNotificationLevel,
  getChannelNotificationLevel,
  getNotificationSoundPreset,
  getShowMessagePreview,
  isBotOtherMember,
  isBotTimedMuted,
  isChannelTimedMuted,
  isOnlyMyAgentsEnabled,
  matchCustomNotificationRule,
  useBotNotificationMatrixStore,
} from "../botNotificationMatrixStore";
import { readOpenBotDesktopNotificationsBridge } from "../openbotDesktopBridge";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { agentAskedHere } from "./chat/openbot/agentRequests";
import { useBotsSidebarStore, botItemKey } from "./sidebar/botsSidebarStore";
import { environmentSummaries } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import {
  channelNotificationTag,
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  shouldNotifyChannelReply,
  toChannelNotificationSnapshot,
  type ChannelNotificationSnapshot,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { isThreadPoppedOut, isThreadPopoutFocused, revealThreadPopout } from "../threadPopoutStore";
import { toastManager } from "./ui/toast";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { environmentProjects } from "../state/projects";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadListStatus;
}

type ToastId = ReturnType<typeof toastManager.add>;

const RESTING_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** No run is working or queued, and no background work holds the last run's completion. */
const isAtRest = (thread: OrchestrationV2ThreadShell) =>
  RESTING_STATUSES.has(thread.status) && (thread.pendingBackgroundTasks ?? []).length === 0;

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  reconnecting: boolean;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

interface WatchedChannelEnvironment {
  readonly snapshots: Map<string, ChannelNotificationSnapshot>;
  readonly notifiedAt: Map<string, string>;
}

type PendingNotificationHandle = Pick<Notification, "close"> &
  Partial<Pick<Notification, "addEventListener">>;

const NOOP_NOTIFICATION_HANDLE: PendingNotificationHandle = {
  close: () => {},
};

type PendingNotification =
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly notification: PendingNotificationHandle;
      readonly visitedAtMs: number;
    }
  | {
      readonly kind: "channel";
      readonly environmentId: EnvironmentId;
      readonly channelId: string;
      readonly notificationKind: ThreadNotificationKind;
      readonly notification: PendingNotificationHandle;
    };

type ToastTarget =
  | {
      readonly kind: "thread";
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }
  | {
      readonly kind: "channel";
      readonly environmentId: EnvironmentId;
      readonly channelId: string;
    };

interface OpenToastEntry {
  readonly target: ToastTarget;
  readonly toasts: Array<{ readonly id: ToastId; readonly kind: ThreadNotificationKind }>;
}

const channelToastKey = (environmentId: EnvironmentId, channelId: string) =>
  `channel:${environmentId}:${channelId}`;

function isBotSilencedForNotification(
  environmentId: EnvironmentId,
  bot: OpenBotBot,
  kind: ThreadNotificationKind,
  status: ThreadListStatus,
): boolean {
  const { mutedBotKeys, hiddenBotKeys } = useBotsSidebarStore.getState();
  const key = botItemKey(environmentId, bot.id);
  const localLevel = getBotNotificationLevel(environmentId, bot.id);
  const effectiveLevel = localLevel ?? bot.notificationLevel;
  if (
    effectiveLevel === "nothing" ||
    mutedBotKeys.includes(key) ||
    isBotTimedMuted(environmentId, bot.id)
  ) {
    return true;
  }
  const hidden = bot.hiddenAt === undefined ? hiddenBotKeys.includes(key) : bot.hiddenAt != null;
  // When "Only my agents" is enabled, silence all direct notifications (including questions and approvals) from other members' or hidden bots (unless explicitly marked "My agent" or asked from this window).
  if (
    isOnlyMyAgentsEnabled() &&
    isBotOtherMember(environmentId, bot.id, hidden) &&
    !agentAskedHere(environmentId, bot.id)
  ) {
    return true;
  }
  if (
    (kind === "completion" || status === "failed") &&
    (effectiveLevel === "needs-me" || (effectiveLevel == null && hidden))
  ) {
    return true;
  }
  return false;
}

function notificationLeadingIcon(kind: ThreadNotificationKind, status: ThreadListStatus) {
  if (kind === "completion") {
    return <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />;
  }
  if (status === "approval") {
    return <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />;
  }
  if (status === "limited") {
    return <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />;
  }
  if (status === "failed") {
    return <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />;
  }
  return <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />;
}

/**
 * Turns thread, bot, and channel status transitions in every connected environment into sounds,
 * in-app toasts, and desktop notifications, and keeps the dock badge in step with unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<string, PendingNotification>();
  const badged = new Set<string>();
  const macDesktop = window.desktopBridge?.getClientPlatform() === "darwin";
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  const watchedChannels = new Map<EnvironmentId, WatchedChannelEnvironment>();
  let notificationSequence = 0;
  let scopedProjectKeys: ReadonlySet<string> | null = null;

  const findOpenBotEnvironment = (environmentId: EnvironmentId) =>
    registry.get(openBotEnvironmentsAtom).find((entry) => entry.environmentId === environmentId);

  const findBotForProject = (
    environmentId: EnvironmentId,
    projectId: EnvironmentThreadShell["projectId"],
  ): OpenBotBot | undefined => {
    const environment = findOpenBotEnvironment(environmentId);
    if (!environment) return undefined;
    return AsyncResult.getOrElse(environment.bots, () => null)?.bots.find(
      (entry) => entry.projectId === projectId,
    );
  };

  const findChannelForWorkThread = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ): { readonly channel: OpenBotChannelSummary; readonly bot: OpenBotBot | undefined } | null => {
    const environment = findOpenBotEnvironment(environmentId);
    if (!environment?.channels) return null;
    const channels = AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? [];
    const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
    for (const channel of channels) {
      if (channel.archived) continue;
      const workThread = (channel.threads ?? []).find((entry) => entry.threadId === threadId);
      if (!workThread) continue;
      const bot = bots.find((entry) => entry.id === workThread.agentId);
      return { channel, bot };
    }
    return null;
  };

  const inProjectScope = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) =>
    scopedProjectKeys === null ||
    isOpenBotWorkThreadId(thread.id) ||
    findBotForProject(environmentId, thread.projectId) !== undefined ||
    scopedProjectKeys.has(`${environmentId}:${thread.projectId}`);

  const activeThread = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
  /** Whether the main window shows the thread: on its own route, or a side chat as the open panel tab. */
  const isOnScreen = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const active = activeThread();
    if (active.environmentId !== environmentId || active.threadId === undefined) return false;
    if (active.threadId === thread.id) return true;
    if (thread.lineage.sideChat !== true) return false;
    const activeRef = { environmentId, threadId: active.threadId };
    if (isThreadPoppedOut(activeRef)) return false;
    const surface = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      activeRef,
    );
    return surface?.kind === "thread" && surface.threadId === thread.id;
  };
  const visitedAtMs = (thread: EnvironmentThreadShell) =>
    thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : Number.NEGATIVE_INFINITY;
  const forgetNotification = (tag: string, notification: PendingNotificationHandle) => {
    if (pending.get(tag)?.notification !== notification) return;
    pending.delete(tag);
    if (badged.delete(tag)) setNotificationBadge(badged.size);
  };
  const trackThreadNotification = (
    environmentId: EnvironmentId,
    thread: EnvironmentThreadShell,
    notification: PendingNotificationHandle,
  ) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    pending.get(tag)?.notification.close();
    pending.set(tag, {
      kind: "thread",
      environmentId,
      threadId: thread.id,
      notification,
      visitedAtMs: visitedAtMs(thread),
    });
    badged.add(tag);
    setNotificationBadge(badged.size);
    if (macDesktop && typeof notification.addEventListener === "function") {
      notification.addEventListener("close", () => forgetNotification(tag, notification));
    }
  };
  const trackChannelNotification = (
    environmentId: EnvironmentId,
    channelId: string,
    notificationKind: ThreadNotificationKind,
    notification: PendingNotificationHandle,
  ) => {
    const tag = channelNotificationTag(environmentId, channelId);
    pending.get(tag)?.notification.close();
    pending.set(tag, {
      kind: "channel",
      environmentId,
      channelId,
      notificationKind,
      notification,
    });
    badged.add(tag);
    setNotificationBadge(badged.size);
    if (macDesktop && typeof notification.addEventListener === "function") {
      notification.addEventListener("close", () => forgetNotification(tag, notification));
    }
  };
  // Visits are only recorded while a window is focused, so a later visit means another client read it.
  const closeVisitedPending = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    const entry = pending.get(tag);
    if (
      entry === undefined ||
      entry.kind !== "thread" ||
      !(visitedAtMs(thread) > entry.visitedAtMs)
    ) {
      return;
    }
    // Refocusing the already-open thread also marks it visited.
    if (macDesktop) {
      if (
        (document.hasFocus() && isOnScreen(environmentId, thread)) ||
        isThreadPopoutFocused(entry)
      )
        return;
    }
    entry.notification.close();
    forgetNotification(tag, entry.notification);
  };
  // Toast ids by target key, so hiding or opening a thread/channel, or removing its environment, closes them.
  const openToasts = new Map<string, OpenToastEntry>();
  const addTrackedToast = (
    key: string,
    target: ToastTarget,
    kind: ThreadNotificationKind,
    toastId: ToastId,
  ) => {
    const existing = openToasts.get(key);
    openToasts.set(key, {
      target,
      toasts: [...(existing?.toasts ?? []), { id: toastId, kind }],
    });
  };
  const forgetToast = (key: string, toastId: ToastId) => {
    const existing = openToasts.get(key);
    if (!existing) return;
    const remaining = existing.toasts.filter((toast) => toast.id !== toastId);
    if (remaining.length === 0) openToasts.delete(key);
    else openToasts.set(key, { target: existing.target, toasts: remaining });
  };
  const closeToasts = (
    shouldClose: (entry: OpenToastEntry, kind: ThreadNotificationKind) => boolean,
  ) => {
    for (const [key, entry] of openToasts) {
      const remaining: Array<{ readonly id: ToastId; readonly kind: ThreadNotificationKind }> = [];
      for (const toast of entry.toasts) {
        if (shouldClose(entry, toast.kind)) toastManager.close(toast.id);
        else remaining.push(toast);
      }
      if (remaining.length === 0) openToasts.delete(key);
      else if (remaining.length !== entry.toasts.length) {
        openToasts.set(key, { target: entry.target, toasts: remaining });
      }
    }
  };
  const closeChannelNotifications = (
    environmentId: EnvironmentId,
    channelId: string,
    onlyCompletion: boolean,
  ) => {
    closeToasts(
      (entry, kind) =>
        entry.target.kind === "channel" &&
        entry.target.environmentId === environmentId &&
        entry.target.channelId === channelId &&
        (!onlyCompletion || kind === "completion"),
    );
    const tag = channelNotificationTag(environmentId, channelId);
    const entry = pending.get(tag);
    if (
      entry !== undefined &&
      entry.kind === "channel" &&
      (!onlyCompletion || entry.notificationKind === "completion")
    ) {
      entry.notification.close();
      forgetNotification(tag, entry.notification);
    }
  };
  const activeRoute = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
      channelId?: string;
    };
  const closeOpenedRouteNotifications = () => {
    const { environmentId, threadId, channelId } = activeRoute();
    if (environmentId !== undefined && threadId !== undefined) {
      closeToasts(
        (entry) =>
          entry.target.kind === "thread" &&
          entry.target.environmentId === environmentId &&
          entry.target.threadId === threadId,
      );
      if (macDesktop) {
        const tag = threadNotificationTag(environmentId, threadId);
        const entry = pending.get(tag);
        if (entry && !badged.has(tag)) {
          entry.notification.close();
          forgetNotification(tag, entry.notification);
        }
      }
    }
    if (environmentId !== undefined && channelId !== undefined) {
      closeChannelNotifications(environmentId, channelId, false);
    }
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left the live list (archived) cannot be judged, so it closes too.
  const closeHiddenPending = () => {
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldCloseThreadKey = (key: string) => {
      const ref = parseThreadKey(key);
      const state = watched.get(ref.environmentId)?.previous.get(ref.threadId);
      return (
        hidden.has(key) ||
        (live !== null && !live.has(key)) ||
        (scopedProjectKeys !== null && (!state || !inProjectScope(ref.environmentId, state.thread)))
      );
    };
    closeToasts((entry) =>
      entry.target.kind === "thread" ? shouldCloseThreadKey(threadKey(entry.target)) : false,
    );
    const count = badged.size;
    for (const [tag, entry] of pending) {
      if (entry.kind !== "thread") continue;
      if (!shouldCloseThreadKey(threadKey(entry))) continue;
      entry.notification.close();
      pending.delete(tag);
      badged.delete(tag);
    }
    if (count !== badged.size) setNotificationBadge(badged.size);
  };
  const clearBadge = () => {
    badged.clear();
    setNotificationBadge(0);
  };
  const clearPending = () => {
    for (const { notification } of pending.values()) notification.close();
    pending.clear();
    clearBadge();
  };
  // macOS can focus T3 before Notification Center finishes delivery. Withdrawing then
  // leaves an empty banner with no click target. Let the user open or dismiss it.
  const clearOnFocus = macDesktop ? clearBadge : clearPending;

  const presentChannelNotification = (input: {
    readonly environmentId: EnvironmentId;
    readonly channelId: string;
    readonly kind: ThreadNotificationKind;
    readonly status: ThreadListStatus;
    readonly title: string;
    readonly description: string;
    readonly m: MessageResolver;
    readonly matchedRule?: ReturnType<typeof matchCustomNotificationRule>;
  }) => {
    const { environmentId, channelId, kind, status, title, description, m } = input;
    const matchedRule =
      input.matchedRule !== undefined
        ? input.matchedRule
        : matchCustomNotificationRule(`${title} ${description}`);
    if (matchedRule) {
      if (matchedRule.level === "nothing") return;
      if (matchedRule.level === "needs-me" && kind === "completion") return;
    }

    const active = activeRoute();
    const focusedOnChannel =
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      active.environmentId === environmentId &&
      active.channelId === channelId;
    if (focusedOnChannel) return;

    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
    const showPreview = getShowMessagePreview();
    const visibleBody = showPreview ? description : "";
    const allowSound =
      getNotificationSoundPreset() !== "silent" &&
      (matchedRule ? matchedRule.sound : hasNotificationSound(mode));
    if (allowSound) {
      void playNotificationSound(kind, () =>
        matchedRule
          ? matchedRule.sound
          : hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    const openChannel = () => {
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      void router.navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId, channelId },
      });
    };
    if (
      inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus()
    ) {
      const toastKey = channelToastKey(environmentId, channelId);
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        ...(visibleBody ? { description: visibleBody } : {}),
        data: {
          hideCopyButton: true,
          leadingIcon: notificationLeadingIcon(kind, status),
        },
        actionProps: {
          children: m(msg("Open channel")),
          onClick: () => {
            toastManager.close(toastId);
            openChannel();
          },
        },
      });
      addTrackedToast(toastKey, { kind: "channel", environmentId, channelId }, kind, toastId);
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      (document.visibilityState === "visible" && document.hasFocus())
    ) {
      return;
    }
    const windows = isWindowsPlatform(navigator.platform);
    const tag = channelNotificationTag(environmentId, channelId);
    const desktopBridge = readOpenBotDesktopNotificationsBridge();
    if (desktopBridge) {
      void desktopBridge
        .send({
          title,
          body: visibleBody,
          silent: true,
          tag,
          data: { kind: "channel", environmentId, channelId },
        })
        .then((sent) => {
          if (
            !sent ||
            !hasDesktopNotifications(getClientSettings().notificationMode) ||
            (document.visibilityState === "visible" && document.hasFocus())
          ) {
            return;
          }
          trackChannelNotification(environmentId, channelId, kind, NOOP_NOTIFICATION_HANDLE);
        })
        .catch(() => undefined);
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") {
      return;
    }
    try {
      const notification = new Notification(title, {
        body: visibleBody,
        tag: windows || macDesktop ? `${tag}-${(notificationSequence += 1)}` : tag,
        silent: true,
        requireInteraction: kind === "completion" && windows,
      });
      trackChannelNotification(environmentId, channelId, kind, notification);
      notification.addEventListener("click", () => {
        notification.close();
        forgetNotification(tag, notification);
        openChannel();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
    m: MessageResolver,
  ) => {
    const { thread, status } = state;
    if (isOpenBotWorkThreadId(thread.id)) {
      if (kind !== "input") return;
      const workChannel = findChannelForWorkThread(environmentId, thread.id);
      if (!workChannel) return;
      const { channel, bot } = workChannel;
      if (bot && isBotSilencedForNotification(environmentId, bot, kind, status)) return;
      const title =
        status === "approval"
          ? m(msg`Approval needed in #${{ channel: channel.name }}`)
          : status === "limited"
            ? bot
              ? m(msg`${{ bot: bot.name }} reached usage limit in #${{ channel: channel.name }}`)
              : m(msg`Usage limit reached in #${{ channel: channel.name }}`)
            : status === "failed"
              ? bot
                ? m(msg`${{ bot: bot.name }} failed in #${{ channel: channel.name }}`)
                : m(msg`Task failed in #${{ channel: channel.name }}`)
              : bot
                ? m(msg`${{ bot: bot.name }} in #${{ channel: channel.name }} needs input`)
                : m(msg`Input needed in #${{ channel: channel.name }}`);
      const description = channel.title.trim().length > 0 ? channel.title : thread.title;
      presentChannelNotification({
        environmentId,
        channelId: channel.id,
        kind,
        status,
        title,
        description,
        m,
      });
      return;
    }

    const { notificationMode, inAppNotificationsEnabled, notificationsOnlyWhenNeeded } =
      getClientSettings();
    // Only when needed quiets sounds and system notifications for finished turns; toasts are their own setting.
    const mode =
      kind === "completion" &&
      !resolveThreadAlertKinds(notificationsOnlyWhenNeeded).notifyOnCompletion
        ? "off"
        : notificationMode;
    const bot = findBotForProject(environmentId, thread.projectId);
    const botName = bot?.name?.trim() ? bot.name : null;
    const title = botName
      ? kind === "completion"
        ? m(msg`${{ bot: botName }} replied`)
        : status === "approval"
          ? m(msg`${{ bot: botName }} needs approval`)
          : status === "limited"
            ? m(msg`${{ bot: botName }} reached usage limit`)
            : status === "failed"
              ? m(msg`${{ bot: botName }} failed`)
              : status === "request"
                ? m(msg`Guest request for ${{ bot: botName }}`)
                : m(msg`${{ bot: botName }} needs input`)
      : kind === "completion"
        ? m(msg("Thread completed"))
        : status === "approval"
          ? m(msg("Approval needed"))
          : status === "limited"
            ? m(msg("Usage limit reached"))
            : status === "failed"
              ? m(msg("Thread failed"))
              : status === "request"
                ? m(msg("Guest request"))
                : m(msg("Input needed"));
    const matchedRule = matchCustomNotificationRule(`${title} ${thread.title}`);
    if (matchedRule) {
      if (matchedRule.level === "nothing") return;
      if (matchedRule.level === "needs-me" && kind === "completion") return;
    } else if (bot && isBotSilencedForNotification(environmentId, bot, kind, status)) {
      return;
    }
    if (
      !inProjectScope(environmentId, thread) ||
      registry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId: thread.id }))
    ) {
      return;
    }
    const showPreview = getShowMessagePreview();
    const visibleBody = showPreview ? thread.title : "";
    const allowSound =
      getNotificationSoundPreset() !== "silent" &&
      (matchedRule ? matchedRule.sound : hasNotificationSound(mode));
    if (allowSound) {
      void playNotificationSound(kind, () =>
        matchedRule
          ? matchedRule.sound
          : hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    const threadRef = { environmentId, threadId: thread.id };
    // A thread watched in its own focused window needs no toast or OS notification.
    if (isThreadPopoutFocused(threadRef)) return;
    const openThread = () =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: resolveThreadOpenRoute(threadRef, thread, false),
      });
    if (
      inAppNotificationsEnabled &&
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      // The main window has only a placeholder for a popped-out thread.
      (!isOnScreen(environmentId, thread) || isThreadPoppedOut(threadRef))
    ) {
      const toastKey = threadKey({ environmentId, threadId: thread.id });
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        ...(visibleBody ? { description: visibleBody } : {}),
        data: {
          hideCopyButton: true,
          leadingIcon: notificationLeadingIcon(kind, status),
        },
        actionProps: {
          children: botName ? m(msg("Open chat")) : m(msg("Open thread")),
          onClick: () => {
            toastManager.close(toastId);
            if (revealThreadPopout(threadRef)) return;
            openThread();
          },
        },
      });
      addTrackedToast(
        toastKey,
        { kind: "thread", environmentId, threadId: thread.id },
        kind,
        toastId,
      );
      return;
    }
    if (
      !hasDesktopNotifications(mode) ||
      (document.visibilityState === "visible" && document.hasFocus())
    ) {
      return;
    }
    const windows = isWindowsPlatform(navigator.platform);
    const tag = threadNotificationTag(environmentId, thread.id);
    const desktopBridge = readOpenBotDesktopNotificationsBridge();
    if (desktopBridge) {
      void desktopBridge
        .send({
          title,
          body: visibleBody,
          silent: true,
          tag,
          data: { kind: "thread", environmentId, threadId: thread.id },
        })
        .then((sent) => {
          if (
            !sent ||
            !hasDesktopNotifications(getClientSettings().notificationMode) ||
            (document.visibilityState === "visible" && document.hasFocus())
          ) {
            return;
          }
          trackThreadNotification(environmentId, thread, NOOP_NOTIFICATION_HANDLE);
        })
        .catch(() => undefined);
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") {
      return;
    }
    try {
      const notification = new Notification(title, {
        body: visibleBody,
        // Closing the previous banner must not withdraw its replacement with the same native ID.
        tag: windows || macDesktop ? `${tag}-${(notificationSequence += 1)}` : tag,
        silent: true,
        // Windows drops clicks after a toast moves into Notification Center.
        requireInteraction: kind === "completion" && windows,
      });
      trackThreadNotification(environmentId, thread, notification);
      notification.addEventListener("click", () => {
        notification.close();
        forgetNotification(tag, notification);
        if (revealThreadPopout(threadRef)) return;
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        openThread();
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const changed: Array<[NotificationState | undefined, NotificationState]> = [];
    for (const rawThread of threads) {
      const sideChat = rawThread.lineage.sideChat === true;
      if (
        !sideChat &&
        !isOpenBotWorkThreadId(rawThread.id) &&
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        )
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      // A side chat first seen at rest has nothing to announce, so it is tracked from its next run.
      if (sideChat && prior === undefined && isAtRest(rawThread)) continue;
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.subagentRequest === subagentRequest
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      let status = resolveThreadListStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      // A side chat's requests notify through its parent.
      const needsAttention =
        status === "failed" ||
        status === "limited" ||
        (!sideChat &&
          (status === "input" ||
            status === "action" ||
            status === "request" ||
            status === "approval"));
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled = completed && !monitorHoldsWakeCompletion(rawThread);
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        subagentRequest,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([prior, state]);
      closeVisitedPending(environmentId, thread);
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet:
          state.raw.latestRunStopRequested === true ||
          state.raw.latestRunQuiet === true ||
          !inProjectScope(environmentId, state.thread),
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        void getMessages().then((m) => {
          if (watched.get(environmentId) !== entry) return;
          const current = entry.previous.get(threadId);
          if (current && visitedAtMs(current.thread) <= visitedAtMs(state.thread)) {
            present(environmentId, state, kind, m);
          }
        });
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        const nextThreads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (nextThreads !== null) {
          // Cursor and project events keep the thread snapshot. Requests and delegated
          // visibility are subscribed separately, so changes there still get observed.
          if (threads === nextThreads) return;
          threads = nextThreads;
          observeThreads(environmentId, entry, threads);
          return;
        }
        // Clear the comparison on disconnect so a reconnect observes even the same rows.
        threads = null;
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    entry.unsubscribe = () => {
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
    };
    return entry;
  };

  const observeOpenBotChannels = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    if (!enabled) {
      watchedChannels.clear();
      return;
    }
    const environments = registry.get(openBotEnvironmentsAtom);
    const activeEnvIds = new Set(environments.map((entry) => entry.environmentId));
    for (const environmentId of watchedChannels.keys()) {
      if (!activeEnvIds.has(environmentId)) watchedChannels.delete(environmentId);
    }
    for (const environment of environments) {
      const { environmentId } = environment;
      if (!environment.channels || !AsyncResult.isSuccess(environment.channels)) {
        watchedChannels.delete(environmentId);
        continue;
      }
      const channels = environment.channels.value.channels;
      const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
      const existing = watchedChannels.get(environmentId);
      if (!existing) {
        const snapshots = new Map<string, ChannelNotificationSnapshot>();
        const notifiedAt = new Map<string, string>();
        for (const channel of channels) {
          const snapshot = toChannelNotificationSnapshot(channel);
          snapshots.set(channel.id, snapshot);
          if (snapshot.lastMessageAt !== null && snapshot.lastMessageStatus !== "streaming") {
            notifiedAt.set(channel.id, snapshot.lastMessageAt);
          }
        }
        watchedChannels.set(environmentId, { snapshots, notifiedAt });
        continue;
      }
      const seenChannelIds = new Set<string>();
      for (const channel of channels) {
        seenChannelIds.add(channel.id);
        if (channel.unreadCount === 0) {
          closeChannelNotifications(environmentId, channel.id, true);
        }
        const prior = existing.snapshots.get(channel.id);
        const next = toChannelNotificationSnapshot(channel);
        existing.snapshots.set(channel.id, next);
        if (!prior) {
          if (next.lastMessageAt !== null && next.lastMessageStatus !== "streaming") {
            existing.notifiedAt.set(channel.id, next.lastMessageAt);
          }
          continue;
        }
        const lastNotifiedAt = existing.notifiedAt.get(channel.id);
        if (
          !shouldNotifyChannelReply(prior, next, { archived: channel.archived, lastNotifiedAt })
        ) {
          continue;
        }
        const lastMessage = channel.lastMessage;
        if (!lastMessage) continue;
        existing.notifiedAt.set(channel.id, lastMessage.at);
        const description = expandChatTagReferences(lastMessage.text).trim().slice(0, 140);
        const matchedRule = matchCustomNotificationRule(
          `${lastMessage.authorName} #${channel.name} ${description}`,
        );
        if (matchedRule) {
          if (matchedRule.level === "nothing" || matchedRule.level === "needs-me") {
            continue;
          }
        } else {
          const channelLevel = getChannelNotificationLevel(environmentId, channel.id);
          if (
            isChannelTimedMuted(environmentId, channel.id) ||
            channelLevel === "nothing" ||
            channelLevel === "needs-me"
          ) {
            continue;
          }
          if (lastMessage.author?.kind === "agent") {
            const authorBot = bots.find((entry) => entry.id === lastMessage.author?.id);
            if (
              authorBot &&
              isBotSilencedForNotification(environmentId, authorBot, "completion", "ready")
            ) {
              continue;
            }
          }
        }
        const wasUnread = channel.unreadCount > 0;
        const authorName = lastMessage.authorName;
        const channelName = channel.name;
        const channelId = channel.id;
        void getMessages().then((m) => {
          const envState = watchedChannels.get(environmentId);
          if (envState !== existing) return;
          const latest = envState.snapshots.get(channelId);
          if (!latest || (wasUnread && latest.unreadCount === 0)) return;
          presentChannelNotification({
            environmentId,
            channelId,
            kind: "completion",
            status: "ready",
            title: m(msg`${{ author: authorName }} in #${{ channel: channelName }}`),
            description,
            m,
            matchedRule,
          });
        });
      }
      for (const channelId of existing.snapshots.keys()) {
        if (seenChannelIds.has(channelId)) continue;
        existing.snapshots.delete(channelId);
        existing.notifiedAt.delete(channelId);
        closeChannelNotifications(environmentId, channelId, false);
      }
    }
  };

  const syncEnvironments = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    if (!enabled) closeToasts(() => true);
    const environmentIds = enabled ? registry.get(environmentSummaries.environmentIdsAtom) : [];
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
    observeOpenBotChannels();
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    closeToasts((entry) => !activeIds.has(entry.target.environmentId));
    const count = badged.size;
    for (const [tag, entry] of pending) {
      if (activeIds.has(entry.environmentId)) continue;
      entry.notification.close();
      pending.delete(tag);
      badged.delete(tag);
    }
    if (count !== badged.size) setNotificationBadge(badged.size);
  };

  // Listeners that only exist for some notification modes, rebuilt when the mode changes.
  let appliedMode: ClientSettings["notificationMode"] | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const nextMode = getClientSettings().notificationMode;
    if (nextMode === appliedMode) return;
    appliedMode = nextMode;
    stopModeListeners();
    clearPending();
    const stops: Array<() => void> = [];
    if (hasDesktopNotifications(nextMode)) {
      const unsubscribeBadgeClear = window.desktopBridge?.onNotificationBadgeClear(clearOnFocus);
      window.addEventListener("focus", clearOnFocus);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", clearOnFocus);
        clearPending();
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  let appliedSoundUnlock: boolean | null = null;
  let stopSoundListeners = () => {};
  const applySoundUnlock = () => {
    const { notificationMode, inAppNotificationsEnabled } = getClientSettings();
    const hasCustomSoundRule = (useBotNotificationMatrixStore.getState().customRules ?? []).some(
      (rule) => rule.sound,
    );
    const nextSoundUnlock =
      hasNotificationSound(notificationMode) ||
      ((notificationMode !== "off" || inAppNotificationsEnabled) && hasCustomSoundRule);
    if (nextSoundUnlock === appliedSoundUnlock) return;
    appliedSoundUnlock = nextSoundUnlock;
    stopSoundListeners();
    if (!nextSoundUnlock) {
      stopSoundListeners = () => {};
      return;
    }
    // Electron's default autoplay policy needs no gesture, unlike browsers.
    if (window.desktopBridge) unlockNotificationAudio();
    document.addEventListener("pointerdown", unlockNotificationAudio);
    document.addEventListener("keydown", unlockNotificationAudio);
    stopSoundListeners = () => {
      document.removeEventListener("pointerdown", unlockNotificationAudio);
      document.removeEventListener("keydown", unlockNotificationAudio);
    };
  };

  const syncProjectScope = () => {
    const settings = selectProjectGroupingSettings(getClientSettings());
    const groups = buildSidebarProjectSnapshots(
      {
        projects: registry.get(environmentProjects.projectsAtom),
        settings,
        groupScratchProjects: true,
        primaryEnvironmentId: registry.get(primaryEnvironmentIdAtom),
        resolveEnvironmentLabel: () => null,
      },
      mSource,
    );
    const scope = resolveSidebarProjectScope({
      groups,
      keys: useUiStateStore.getState().sidebarProjectScopeKeys,
      settings,
    });
    scopedProjectKeys = scope.scopedProjectKeys;
    closeHiddenPending();
  };
  const unsubscribeProjectScope = useUiStateStore.subscribe((state, previous) => {
    if (state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys) syncProjectScope();
  });
  const unsubscribeProjects = [
    registry.subscribe(environmentProjects.projectsAtom, syncProjectScope),
    registry.subscribe(primaryEnvironmentIdAtom, syncProjectScope),
  ];
  const onSettings = () => {
    syncProjectScope();
    applyMode();
    applySoundUnlock();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeNotificationMatrix = useBotNotificationMatrixStore.subscribe(
    (state, previous) => {
      if (state.customRules !== previous.customRules) applySoundUnlock();
    },
  );
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncEnvironments();
    },
  );
  const unsubscribeOpenBotEnvironments = registry.subscribe(
    openBotEnvironmentsAtom,
    observeOpenBotChannels,
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedRouteNotifications);
  onSettings();

  return () => {
    unsubscribeSettings();
    unsubscribeNotificationMatrix();
    unsubscribeProjectScope();
    for (const unsubscribe of unsubscribeProjects) unsubscribe();
    unsubscribeEnvironmentIds();
    unsubscribeOpenBotEnvironments();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    watchedChannels.clear();
    stopModeListeners();
    stopSoundListeners();
    closeToasts(() => true);
  };
}
