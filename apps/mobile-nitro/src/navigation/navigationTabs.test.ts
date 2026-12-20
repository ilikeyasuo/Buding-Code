import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_NAVIGATION_TAB_CAPACITY,
  enabledNavigationTabs,
  NAVIGATION_TAB_ORDER,
  overflowNavigationTabs,
  resolveHiddenNavigationTabs,
  resolveNavigationTabOrder,
  toggleNavigationTabVisibility,
  visibleNavigationTabs,
} from "./navigationTabs.ts";

describe("navigationTabs", () => {
  it("defaults to Chats, Bots, PRs in the bar and Usage, Issues in Settings overflow", () => {
    expect(resolveNavigationTabOrder(undefined)).toEqual(NAVIGATION_TAB_ORDER);
    expect(visibleNavigationTabs(undefined, undefined, DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual([
      "threads",
      "bots",
      "pullRequests",
    ]);
    expect(overflowNavigationTabs(undefined, undefined, DEFAULT_NAVIGATION_TAB_CAPACITY)).toEqual([
      "usage",
      "issues",
    ]);
  });

  it("completes partial or unknown saved orders without duplicates", () => {
    expect(resolveNavigationTabOrder(["issues", "unknown", "threads", "issues"])).toEqual([
      "issues",
      "threads",
      "bots",
      "pullRequests",
      "usage",
    ]);
  });

  it("toggles visibility and promotes overflow tabs into the bar", () => {
    const hidden = toggleNavigationTabVisibility([], "bots");
    expect(resolveHiddenNavigationTabs(hidden)).toEqual(["bots"]);
    expect(enabledNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual([
      "threads",
      "pullRequests",
      "usage",
      "issues",
    ]);
    expect(visibleNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
    expect(overflowNavigationTabs(NAVIGATION_TAB_ORDER, hidden)).toEqual(["issues"]);
    expect(toggleNavigationTabVisibility(hidden, "bots")).toEqual([]);
  });
});
