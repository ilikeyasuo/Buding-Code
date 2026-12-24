import type { Action } from "expo-quick-actions";
import { type M, msg } from "gt-react-native";
import type { NavigationState } from "@react-navigation/native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { QuickActionKind } from "../../persistence/mobile-preferences";
import type { RecentThreadShortcut } from "../../persistence/imperative";

export const QUICK_ACTION_KINDS: ReadonlyArray<QuickActionKind> = [
  "latestChat",
  "secondChat",
  "schedule",
  "search",
  "share",
  "support",
];
export const QUICK_ACTION_LIMIT = 4;
export const DEFAULT_QUICK_ACTION_KINDS: ReadonlyArray<QuickActionKind> = [
  "latestChat",
  "schedule",
  "search",
  "support",
];

const MAX_RECENT_THREAD_SHORTCUTS = 3;
const MAX_OPENBOT_SHORTCUTS = 2;

const NEW_TASK_SHORTCUT_ID = "new-task";
const NEW_TASK_SHORTCUT_HREF = "/new";
const STATIC_SHORTCUT_HREFS = new Set([
  NEW_TASK_SHORTCUT_HREF,
  "/settings/scheduled-tasks",
  "/settings/support-log",
  "/settings/rate-app",
]);

const SHORTCUT_ICON = "shortcut_icon";

const THREAD_SHORTCUT_HREF_PATTERN = /^\/threads\/[^/?#]+\/[^/?#]+$/;
const OPENBOT_SHORTCUT_HREF_PATTERN =
  /^\/settings\/bots\/(?:channel|bot|section)\/[^/?#]+\/[^/?#]+$/;

export interface OpenBotShortcutTarget {
  readonly kind: "channel" | "bot";
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly title: string;
}

function threadShortcutHref(thread: RecentThreadShortcut): string {
  return `/threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

export function openbotShortcutHref(target: OpenBotShortcutTarget): string {
  const segment = target.kind === "channel" ? "channel" : "bot";
  return `/settings/bots/${segment}/${encodeURIComponent(target.environmentId)}/${encodeURIComponent(target.id)}`;
}

function firstRouteParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

/** Never throw: malformed deep-link or restored ids can fail schema constructors during root-stack render. */
export function activeThreadRef(state: NavigationState): ScopedThreadRef | null {
  const route = state.routes[state.index];
  if (route?.name !== "Thread") {
    return null;
  }

  try {
    const params = route.params as
      | {
          readonly environmentId?: string | string[];
          readonly threadId?: string | string[];
        }
      | undefined;
    const environmentId = firstRouteParam(params?.environmentId)?.trim();
    const threadId = firstRouteParam(params?.threadId)?.trim();
    if (!environmentId || !threadId) {
      return null;
    }

    return {
      environmentId: EnvironmentId.make(environmentId),
      threadId: ThreadId.make(threadId),
    };
  } catch {
    return null;
  }
}

function threadShortcutLabel(thread: RecentThreadShortcut, m: M): string {
  const title = thread.title.trim();
  return title.length > 0
    ? title
    : m(msg({ context: "fallback name for an untitled thread" })`Thread`);
}

/** Launcher shortcuts survive updates; allowlist destinations so malformed or stale paths cannot navigate. */
export function shortcutHref(action: Action): string | null {
  const href = action.params?.href;
  if (typeof href !== "string") {
    return null;
  }

  return STATIC_SHORTCUT_HREFS.has(href) ||
    THREAD_SHORTCUT_HREF_PATTERN.test(href) ||
    OPENBOT_SHORTCUT_HREF_PATTERN.test(href)
    ? href
    : null;
}

export function withRecentThreadShortcut(
  current: ReadonlyArray<RecentThreadShortcut>,
  opened: RecentThreadShortcut,
): ReadonlyArray<RecentThreadShortcut> {
  const existing = current.find(
    (thread) =>
      thread.environmentId === opened.environmentId && thread.threadId === opened.threadId,
  );
  const title = opened.title.trim().length > 0 ? opened.title : (existing?.title ?? opened.title);
  if (current[0] === existing && existing !== undefined && existing.title === title) {
    return current;
  }

  return [
    { environmentId: opened.environmentId, threadId: opened.threadId, title },
    ...current.filter((thread) => thread !== existing),
  ].slice(0, MAX_RECENT_THREAD_SHORTCUTS);
}

export function buildShortcutActions(
  recents: ReadonlyArray<RecentThreadShortcut>,
  m: M,
  openbotTargets: ReadonlyArray<OpenBotShortcutTarget> = [],
  kinds?: ReadonlyArray<QuickActionKind>,
): Action[] {
  if (kinds !== undefined) {
    const actions: Action[] = [];
    const chatCandidates: Action[] = [
      ...openbotTargets.map((target): Action => ({
        id: `openbot:${openbotShortcutHref(target)}`,
        title: target.kind === "channel" ? `#${target.title}` : target.title,
        icon: SHORTCUT_ICON,
        params: { href: openbotShortcutHref(target) },
      })),
      ...recents.map((thread): Action => ({
        id: `thread:${threadShortcutHref(thread)}`,
        title: threadShortcutLabel(thread, m),
        icon: SHORTCUT_ICON,
        params: { href: threadShortcutHref(thread) },
      })),
    ];
    for (const kind of kinds) {
      if (actions.length >= QUICK_ACTION_LIMIT) break;
      switch (kind) {
        case "latestChat": {
          const first = chatCandidates[0];
          if (first) {
            actions.push(first);
          } else {
            actions.push({
              id: NEW_TASK_SHORTCUT_ID,
              title: m(msg("New task")),
              icon: SHORTCUT_ICON,
              params: { href: NEW_TASK_SHORTCUT_HREF },
            });
          }
          break;
        }
        case "secondChat": {
          const second = chatCandidates[1];
          if (second) actions.push(second);
          break;
        }
        case "schedule":
          actions.push({
            id: "quick:schedule",
            title: m(msg("Schedule")),
            icon: SHORTCUT_ICON,
            params: { href: "/settings/scheduled-tasks" },
          });
          break;
        case "search":
          actions.push({
            id: "quick:search",
            title: m(msg("New task")),
            icon: SHORTCUT_ICON,
            params: { href: NEW_TASK_SHORTCUT_HREF },
          });
          break;
        case "share":
          actions.push({
            id: "quick:share",
            title: m(msg("Rate app")),
            icon: SHORTCUT_ICON,
            params: { href: "/settings/rate-app" },
          });
          break;
        case "support":
          actions.push({
            id: "quick:support",
            title: m(msg("Support log")),
            subtitle: m(msg("Tell us what to make better")),
            icon: SHORTCUT_ICON,
            params: { href: "/settings/support-log" },
          });
          break;
      }
    }
    return actions;
  }

  const openbotActions = openbotTargets.slice(0, MAX_OPENBOT_SHORTCUTS).map((target): Action => ({
    id: `openbot:${openbotShortcutHref(target)}`,
    title: target.kind === "channel" ? `#${target.title}` : target.title,
    icon: SHORTCUT_ICON,
    params: { href: openbotShortcutHref(target) },
  }));
  const maxThreads = Math.max(1, MAX_RECENT_THREAD_SHORTCUTS - openbotActions.length);
  return [
    {
      id: NEW_TASK_SHORTCUT_ID,
      title: m(msg("New task")),
      icon: SHORTCUT_ICON,
      params: { href: NEW_TASK_SHORTCUT_HREF },
    },
    ...recents.slice(0, maxThreads).map((thread): Action => ({
      // URI-encoded hrefs avoid env/thread id collisions that plain hyphen joins allow.
      id: `thread:${threadShortcutHref(thread)}`,
      title: threadShortcutLabel(thread, m),
      icon: SHORTCUT_ICON,
      params: { href: threadShortcutHref(thread) },
    })),
    ...openbotActions,
  ];
}
