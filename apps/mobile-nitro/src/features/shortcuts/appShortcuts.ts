import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AppShortcutItem } from "app-t3platform";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";
import type { QuickActionKind } from "../../state/preferences.logic.ts";

export const QUICK_ACTION_KINDS: ReadonlyArray<QuickActionKind> = [
  "latestChat",
  "secondChat",
  "schedule",
  "search",
  "share",
  "support",
];
export const QUICK_ACTION_LIMIT = 4;

export interface RecentThreadShortcut {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
}

export interface OpenBotShortcutTarget {
  readonly kind: "channel" | "bot";
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
}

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
const THREAD_SHORTCUT_HREF_PATTERN = /^\/threads\/[^/?#]+\/[^/?#]+$/;
const OPENBOT_SHORTCUT_HREF_PATTERN =
  /^\/settings\/bots\/(?:channel|bot|section)\/[^/?#]+\/[^/?#]+$/;

function threadShortcutHref(thread: RecentThreadShortcut): string {
  return `/threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

function openbotShortcutHref(target: OpenBotShortcutTarget): string {
  const segment = target.kind === "channel" ? "channel" : "bot";
  return `/settings/bots/${segment}/${encodeURIComponent(target.environmentId)}/${encodeURIComponent(target.id)}`;
}

function threadShortcutLabel(thread: RecentThreadShortcut, resolve: MessageResolver): string {
  const title = thread.title.trim();
  return title.length > 0
    ? title
    : resolve(msg({ context: "fallback name for an untitled thread" })`Thread`);
}

/** Launcher shortcuts survive updates; allowlist destinations so malformed or stale paths cannot navigate. */
export function shortcutHref(href: string | null | undefined): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim();
  return STATIC_SHORTCUT_HREFS.has(trimmed) ||
    THREAD_SHORTCUT_HREF_PATTERN.test(trimmed) ||
    OPENBOT_SHORTCUT_HREF_PATTERN.test(trimmed)
    ? trimmed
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

export function buildAppShortcutItems(
  recents: ReadonlyArray<RecentThreadShortcut>,
  resolve: MessageResolver = m,
  openbotTargets: ReadonlyArray<OpenBotShortcutTarget> = [],
  kinds?: ReadonlyArray<QuickActionKind>,
): AppShortcutItem[] {
  if (kinds !== undefined) {
    const items: AppShortcutItem[] = [];
    const chatCandidates: AppShortcutItem[] = [
      ...openbotTargets.map((target): AppShortcutItem => {
        const href = openbotShortcutHref(target);
        const label = target.kind === "channel" ? `#${target.title}` : target.title;
        return {
          id: `openbot:${href}`,
          title: label,
          subtitle: target.subtitle ?? "",
          href,
          icon: target.kind === "channel" ? "bubble.left.and.bubble.right" : "cpu",
        };
      }),
      ...recents.map((thread): AppShortcutItem => {
        const href = threadShortcutHref(thread);
        return {
          id: `thread:${href}`,
          title: threadShortcutLabel(thread, resolve),
          subtitle: "",
          href,
          icon: "text.bubble",
        };
      }),
    ];
    for (const kind of kinds) {
      if (items.length >= QUICK_ACTION_LIMIT) break;
      switch (kind) {
        case "latestChat": {
          const first = chatCandidates[0];
          if (first) {
            items.push(first);
          } else {
            items.push({
              id: NEW_TASK_SHORTCUT_ID,
              title: resolve(msg("New task")),
              subtitle: "",
              href: NEW_TASK_SHORTCUT_HREF,
              icon: "square.and.pencil",
            });
          }
          break;
        }
        case "secondChat": {
          const second = chatCandidates[1];
          if (second) items.push(second);
          break;
        }
        case "schedule":
          items.push({
            id: "quick:schedule",
            title: resolve(msg("Schedule")),
            subtitle: "",
            href: "/settings/scheduled-tasks",
            icon: "clock",
          });
          break;
        case "search":
          items.push({
            id: "quick:search",
            title: resolve(msg("New task")),
            subtitle: "",
            href: NEW_TASK_SHORTCUT_HREF,
            icon: "magnifyingglass",
          });
          break;
        case "share":
          items.push({
            id: "quick:share",
            title: resolve(msg("Rate app")),
            subtitle: "",
            href: "/settings/rate-app",
            icon: "star",
          });
          break;
        case "support":
          items.push({
            id: "quick:support",
            title: resolve(msg("Support log")),
            subtitle: resolve(msg("Tell us what to make better")),
            href: "/settings/support-log",
            icon: "stethoscope",
          });
          break;
      }
    }
    return items;
  }

  const openbotItems = openbotTargets
    .slice(0, MAX_OPENBOT_SHORTCUTS)
    .map((target): AppShortcutItem => {
      const href = openbotShortcutHref(target);
      const label = target.kind === "channel" ? `#${target.title}` : target.title;
      return {
        id: `openbot:${href}`,
        title: label,
        subtitle: target.subtitle ?? "",
        href,
        icon: target.kind === "channel" ? "bubble.left.and.bubble.right" : "cpu",
      };
    });
  const maxThreads = Math.max(1, MAX_RECENT_THREAD_SHORTCUTS - openbotItems.length);
  return [
    {
      id: NEW_TASK_SHORTCUT_ID,
      title: resolve(msg("New task")),
      subtitle: "",
      href: NEW_TASK_SHORTCUT_HREF,
      icon: "square.and.pencil",
    },
    ...recents.slice(0, maxThreads).map((thread): AppShortcutItem => {
      const href = threadShortcutHref(thread);
      return {
        id: `thread:${href}`,
        title: threadShortcutLabel(thread, resolve),
        subtitle: "",
        href,
        icon: "text.bubble",
      };
    }),
    ...openbotItems,
  ];
}

export interface RecentThreadShortcutsDependencies {
  readonly load: () => Promise<ReadonlyArray<RecentThreadShortcut>>;
  readonly save: (recents: ReadonlyArray<RecentThreadShortcut>) => Promise<void>;
  readonly publish: (recents: ReadonlyArray<RecentThreadShortcut>) => void;
}

/**
 * Keeps the OS launcher's recent-thread shortcuts in sync (iOS `UIApplicationShortcutItem` and
 * Android `ShortcutManagerCompat`), waiting for persisted history before writing so cold start
 * cannot overwrite existing entries.
 */
export function createRecentThreadShortcuts(dependencies: RecentThreadShortcutsDependencies) {
  let recents: ReadonlyArray<RecentThreadShortcut> | null = null;
  let persistable = false;
  let active: RecentThreadShortcut | null = null;
  let savedEnvironmentIds: ReadonlySet<string> | null = null;
  let saveQueue: Promise<unknown> = Promise.resolve();

  const publish = (list: ReadonlyArray<RecentThreadShortcut>) => {
    try {
      dependencies.publish(list);
    } catch {}
  };

  const commit = (next: ReadonlyArray<RecentThreadShortcut>) => {
    recents = next;
    if (persistable) {
      saveQueue = saveQueue.then(
        () => dependencies.save(next).catch(() => undefined),
        () => undefined,
      );
    }
    publish(next);
  };

  const isSaved = (thread: RecentThreadShortcut) =>
    savedEnvironmentIds?.has(thread.environmentId) ?? true;

  const withActive = (list: ReadonlyArray<RecentThreadShortcut>) => {
    if (active === null || !isSaved(active)) return list;
    const next = withRecentThreadShortcut(list, active);
    if (next !== list) persistable = true;
    return next;
  };

  const loaded = dependencies.load().then(
    (threads) => {
      persistable = true;
      commit(withActive(threads.filter(isSaved)));
    },
    () => {
      commit(withActive([]));
    },
  );

  return {
    loaded,
    saved: () => saveQueue,
    recordActiveThread(next: RecentThreadShortcut | null): void {
      active = next;
      if (recents === null || next === null) return;
      const updated = withActive(recents);
      if (updated !== recents) commit(updated);
    },
    retainEnvironments(next: ReadonlySet<string>): void {
      savedEnvironmentIds = next;
      if (recents === null) return;
      const kept = recents.filter(isSaved);
      if (kept.length !== recents.length) commit(kept);
    },
    republish(): void {
      if (recents !== null) publish(recents);
    },
  };
}
