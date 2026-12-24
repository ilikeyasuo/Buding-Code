import type { OpenBotDashboardPageSummary } from "@t3tools/contracts/openbotDashboardPages";
import { describe, expect, it } from "vite-plus/test";

import {
  activeDashboardPageId,
  closeDashboardTab,
  closeLeftDashboardTabs,
  closeOtherDashboardTabs,
  closeRightDashboardTabs,
  DASHBOARD_CARDS_VIEW,
  moveDashboardTab,
  readPersistedDashboardTabs,
  readPersistedDashboardView,
  reconcileDashboardTabs,
  writePersistedDashboardTabs,
  writePersistedDashboardView,
} from "./DashboardTabs";

function makePage(id: string, title = id): OpenBotDashboardPageSummary {
  return {
    id,
    agentId: "bot-1",
    title,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("DashboardTabs state logic", () => {
  const pages = [makePage("p1", "Overview"), makePage("p2", "Metrics"), makePage("p3", "Alerts")];

  it("resolves activeDashboardPageId matching OpenBot precedence", () => {
    expect(activeDashboardPageId(pages, true, "p2", "p1")).toBe("p2");
    expect(activeDashboardPageId(pages, true, DASHBOARD_CARDS_VIEW, "p1")).toBeNull();
    expect(activeDashboardPageId(pages, false, DASHBOARD_CARDS_VIEW, "p1")).toBe("p1");
    expect(activeDashboardPageId(pages, true, "deleted", "p1")).toBe("p1");
    expect(activeDashboardPageId(pages, true, null, null)).toBeNull();
    expect(activeDashboardPageId(pages, false, null, null)).toBe("p1");
    expect(activeDashboardPageId([], false, null, null)).toBeNull();
  });

  it("reconciles stored tabs against known views and appends active view", () => {
    expect(
      reconcileDashboardTabs(
        ["p2", "gone", "p2", DASHBOARD_CARDS_VIEW],
        ["p1", "p2", DASHBOARD_CARDS_VIEW],
        "p1",
      ),
    ).toEqual(["p2", DASHBOARD_CARDS_VIEW, "p1"]);
  });

  it("handles close tab, refusing the last remaining tab and picking neighbor on active close", () => {
    expect(closeDashboardTab(["p1"], "p1", "p1")).toBeNull();
    expect(closeDashboardTab(["p1", "p2", "p3"], "p2", "p2")).toEqual({
      views: ["p1", "p3"],
      nextActive: "p3",
    });
    expect(closeDashboardTab(["p1", "p2"], "p2", "p2")).toEqual({
      views: ["p1"],
      nextActive: "p1",
    });
    expect(closeDashboardTab(["p1", "p2", "p3"], "p3", "p1")).toEqual({
      views: ["p1", "p2"],
      nextActive: "p1",
    });
  });

  it("handles close others, close left, and close right with active fallback", () => {
    expect(closeOtherDashboardTabs(["p1", "p2", "p3"], "p2")).toEqual({
      views: ["p2"],
      nextActive: "p2",
    });
    expect(closeLeftDashboardTabs(["p1", "p2", "p3"], "p1", "p1")).toBeNull();
    expect(closeLeftDashboardTabs(["p1", "p2", "p3"], "p2", "p1")).toEqual({
      views: ["p2", "p3"],
      nextActive: "p2",
    });
    expect(closeLeftDashboardTabs(["p1", "p2", "p3"], "p2", "p3")).toEqual({
      views: ["p2", "p3"],
      nextActive: "p3",
    });
    expect(closeRightDashboardTabs(["p1", "p2", "p3"], "p3", "p3")).toBeNull();
    expect(closeRightDashboardTabs(["p1", "p2", "p3"], "p2", "p3")).toEqual({
      views: ["p1", "p2"],
      nextActive: "p2",
    });
  });

  it("reorders tabs and clamps out-of-bounds indices", () => {
    expect(moveDashboardTab(["p1", "p2", "p3"], "p3", 0)).toEqual(["p3", "p1", "p2"]);
    expect(moveDashboardTab(["p1", "p2", "p3"], "p1", 99)).toEqual(["p2", "p3", "p1"]);
    expect(moveDashboardTab(["p1", "p2"], "missing", 0)).toEqual(["p1", "p2"]);
  });

  it("persists open tabs and selected view per scope in localStorage", () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      },
    });
    try {
      writePersistedDashboardTabs("env-a", ["p2", DASHBOARD_CARDS_VIEW, "p1"]);
      writePersistedDashboardTabs("env-b", ["p3"]);
      writePersistedDashboardView("env-a", "p2");

      expect(readPersistedDashboardTabs("env-a")).toEqual(["p2", DASHBOARD_CARDS_VIEW, "p1"]);
      expect(readPersistedDashboardTabs("env-b")).toEqual(["p3"]);
      expect(readPersistedDashboardView("env-a")).toBe("p2");
      expect(readPersistedDashboardView("env-b")).toBeNull();

      writePersistedDashboardView("env-a", null);
      expect(readPersistedDashboardView("env-a")).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevStorage,
      });
    }
  });
});
