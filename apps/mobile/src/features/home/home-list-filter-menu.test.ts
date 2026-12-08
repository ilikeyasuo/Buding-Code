import { describe, expect, it } from "vite-plus/test";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { buildHomeListFilterMenuItems } from "./home-list-filter-menu";

const noop = () => {};
const baseProps = {
  environments: [],
  selectedEnvironmentId: null,
  selectedProjectKey: null,
  onEnvironmentChange: noop,
  onProjectChange: noop,
};
const projectSection = (items: AppBarMenuItem[]) => {
  const section = items.find((item) => item.id === "project");
  return section && "items" in section ? section.items : [];
};
const ids = (items: ReadonlyArray<AppBarMenuItem>) => items.map((item) => item.id);

describe("buildHomeListFilterMenuItems", () => {
  it("filter menu nests projects under spaces", () => {
    const items = projectSection(
      buildHomeListFilterMenuItems({
        ...baseProps,
        projects: [
          { key: "p1", label: "P1", spaceKey: "b" },
          { key: "p2", label: "P2", spaceKey: "a" },
          { key: "p3", label: "P3", spaceKey: "none" },
        ],
        spaces: [
          { key: "a", label: "Work" },
          { key: "b", label: "Personal" },
        ],
      }),
    );
    expect(ids(items)).toEqual(["project:all", "space-menu:a", "space-menu:b", "space-menu:none"]);
    const work = items[1]!;
    expect("items" in work ? ids(work.items) : []).toEqual(["project:space:a", "project:p2"]);
  });

  it("filter menu is unchanged without spaces", () => {
    const items = projectSection(
      buildHomeListFilterMenuItems({
        ...baseProps,
        projects: [
          { key: "p1", label: "P1" },
          { key: "p2", label: "P2" },
        ],
      }),
    );
    expect(ids(items)).toEqual(["project:all", "project:p1", "project:p2"]);
  });

  it("selecting a whole space reports its scope key", () => {
    let chosen: string | null = null;
    const items = projectSection(
      buildHomeListFilterMenuItems({
        ...baseProps,
        onProjectChange: (key) => {
          chosen = key;
        },
        projects: [{ key: "p1", label: "P1", spaceKey: "a" }],
        spaces: [{ key: "a", label: "Work" }],
      }),
    );
    const work = items[1]!;
    const whole = "items" in work ? work.items[0]! : null;
    if (whole && "onPress" in whole) whole.onPress();
    expect(chosen).toBe("space:a");
  });
});
