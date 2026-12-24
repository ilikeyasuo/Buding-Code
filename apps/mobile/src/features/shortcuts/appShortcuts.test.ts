import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { mSource } from "gt-react-native";

import type { RecentThreadShortcut } from "../../persistence/imperative";
import {
  buildShortcutActions,
  openbotShortcutHref,
  shortcutHref,
  withRecentThreadShortcut,
} from "./appShortcuts";

function thread(suffix: string, title = `Thread ${suffix}`): RecentThreadShortcut {
  return { environmentId: `env-${suffix}`, threadId: `thread-${suffix}`, title };
}

describe("withRecentThreadShortcut", () => {
  it("moves a reopened thread to the front without duplicating it", () => {
    const next = withRecentThreadShortcut([thread("a"), thread("b")], thread("b"));
    expect(next.map((entry) => entry.threadId)).toEqual(["thread-b", "thread-a"]);
  });
});

describe("shortcutHref", () => {
  it("accepts exactly the destinations shortcuts can produce", () => {
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/new" } })).toBe("/new");
    expect(shortcutHref({ id: "x", title: "x", params: { href: "/threads/env-1/thread-2" } })).toBe(
      "/threads/env-1/thread-2",
    );
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/threads/env%201/thread%2F2" } }),
    ).toBe("/threads/env%201/thread%2F2");
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/settings/bots/channel/env-1/ch-9" } }),
    ).toBe("/settings/bots/channel/env-1/ch-9");
    expect(
      shortcutHref({ id: "x", title: "x", params: { href: "/settings/bots/bot/env-1/bot-2" } }),
    ).toBe("/settings/bots/bot/env-1/bot-2");
  });

  it("includes OpenBot channel and bot targets in launcher shortcut actions", () => {
    const actions = buildShortcutActions([thread("a"), thread("b")], mSource, [
      {
        kind: "channel",
        environmentId: EnvironmentId.make("env-1"),
        id: "ch-1",
        title: "ops",
      },
      {
        kind: "bot",
        environmentId: EnvironmentId.make("env-1"),
        id: "bot-1",
        title: "Research",
      },
    ]);
    expect(actions.map((action) => action.params?.href)).toEqual([
      "/new",
      "/threads/env-a/thread-a",
      openbotShortcutHref({
        kind: "channel",
        environmentId: EnvironmentId.make("env-1"),
        id: "ch-1",
        title: "ops",
      }),
      openbotShortcutHref({
        kind: "bot",
        environmentId: EnvironmentId.make("env-1"),
        id: "bot-1",
        title: "Research",
      }),
    ]);
  });
});
