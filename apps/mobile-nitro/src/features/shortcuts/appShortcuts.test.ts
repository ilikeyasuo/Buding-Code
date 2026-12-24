import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildAppShortcutItems,
  createRecentThreadShortcuts,
  shortcutHref,
  withRecentThreadShortcut,
  type RecentThreadShortcut,
} from "./appShortcuts.ts";

function thread(env: string, id: string, title: string): RecentThreadShortcut {
  return {
    environmentId: EnvironmentId.make(env),
    threadId: ThreadId.make(id),
    title,
  };
}

describe("appShortcuts", () => {
  it("allowlists /new, /threads/:env/:id, and OpenBot bot/channel destinations", () => {
    expect(shortcutHref("/new")).toBe("/new");
    expect(shortcutHref("/threads/env-1/thread-1")).toBe("/threads/env-1/thread-1");
    expect(shortcutHref("/settings/bots/channel/env-1/ch-9")).toBe(
      "/settings/bots/channel/env-1/ch-9",
    );
    expect(shortcutHref("/settings/bots/bot/env-1/bot-2")).toBe("/settings/bots/bot/env-1/bot-2");
    expect(shortcutHref("/threads/env-1/thread-1?prompt=bad")).toBeNull();
    expect(shortcutHref("/settings/labs")).toBeNull();
    expect(shortcutHref("https://evil.example")).toBeNull();
    expect(shortcutHref(null)).toBeNull();
  });

  it("maintains LRU order up to 3 recent threads and preserves title when reopening", () => {
    let list: ReadonlyArray<RecentThreadShortcut> = [];
    list = withRecentThreadShortcut(list, thread("e1", "t1", "First"));
    list = withRecentThreadShortcut(list, thread("e1", "t2", "Second"));
    list = withRecentThreadShortcut(list, thread("e1", "t3", "Third"));
    list = withRecentThreadShortcut(list, thread("e1", "t4", "Fourth"));
    expect(list.map((t) => t.threadId)).toEqual(["t4", "t3", "t2"]);

    list = withRecentThreadShortcut(list, thread("e1", "t2", ""));
    expect(list[0]).toEqual(thread("e1", "t2", "Second"));
  });

  it("builds shortcut items starting with New task", () => {
    const items = buildAppShortcutItems([thread("env/1", "t 1", "Fix login")]);
    expect(items).toEqual([
      {
        id: "new-task",
        title: "New task",
        subtitle: "",
        href: "/new",
        icon: "square.and.pencil",
      },
      {
        id: "thread:/threads/env%2F1/t%201",
        title: "Fix login",
        subtitle: "",
        href: "/threads/env%2F1/t%201",
        icon: "text.bubble",
      },
    ]);
  });

  it("waits for persisted recents before publishing and prunes removed environments", async () => {
    let resolveLoad!: (items: ReadonlyArray<RecentThreadShortcut>) => void;
    const saved = vi.fn(async () => undefined);
    const published: Array<ReadonlyArray<RecentThreadShortcut>> = [];
    const manager = createRecentThreadShortcuts({
      load: () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
      save: saved,
      publish: (list) => published.push(list),
    });

    manager.recordActiveThread(thread("env-1", "t-new", "Opened early"));
    expect(published).toEqual([]);

    resolveLoad([thread("env-1", "t-old", "Old"), thread("env-2", "t-other", "Other")]);
    await manager.loaded;
    await manager.saved();

    expect(published.at(-1)?.map((t) => t.threadId)).toEqual(["t-new", "t-old", "t-other"]);

    manager.retainEnvironments(new Set(["env-1"]));
    await manager.saved();
    expect(published.at(-1)?.map((t) => t.threadId)).toEqual(["t-new", "t-old"]);
  });

  it("builds shortcut items including OpenBot channels and bots", () => {
    const items = buildAppShortcutItems([thread("env-1", "t-1", "Main")], undefined, [
      {
        kind: "channel",
        environmentId: EnvironmentId.make("env-1"),
        id: "ch-1",
        title: "general",
        subtitle: "Team",
      },
      {
        kind: "bot",
        environmentId: EnvironmentId.make("env-1"),
        id: "bot-1",
        title: "Helper",
      },
    ]);
    expect(items.map((item) => item.href)).toEqual([
      "/new",
      "/threads/env-1/t-1",
      "/settings/bots/channel/env-1/ch-1",
      "/settings/bots/bot/env-1/bot-1",
    ]);
  });
});
