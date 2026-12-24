import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectSpace,
  ProjectSpaceId,
  ProjectSpaceSettings,
} from "@t3tools/contracts/projectSpaces";
import { describe, expect, it } from "vite-plus/test";

import { buildSpacedProjectScopeItems, isSpaceItemSelected } from "./projectScopeSpaces.logic";

const T1 = "2026-12-08T01:00:00.000Z";
const id = (value: string) => value as ProjectSpaceId;
const space = (spaceId: string, name: string, order: number): ProjectSpace => ({
  id: id(spaceId),
  name,
  order,
  updatedAt: T1,
  deletedAt: null,
});
const project = (key: string) => ({
  value: key,
  label: key.toUpperCase(),
  memberRefs: [{ environmentId: EnvironmentId.make("env"), projectId: ProjectId.make(key) }],
});
const assigned = (entries: Record<string, string>): ProjectSpaceSettings["assignments"] =>
  Object.fromEntries(
    Object.entries(entries).map(([key, spaceId]) => [
      `env:${key}`,
      { spaceId: id(spaceId), updatedAt: T1 },
    ]),
  );

const actions = [
  { value: "add", label: "Add project" },
  { value: "all", label: "All projects" },
];
const baseInput = {
  actions,
  projects: [project("p1"), project("p2"), project("p3")],
  collapsedSpaceKeys: new Set<string>(),
  unassignedLabel: "Unassigned",
  newSpaceLabel: "New space",
  searching: false,
};
const shape = (items: ReturnType<typeof buildSpacedProjectScopeItems>) =>
  items.map((item) => `${item.kind}:${item.value}`);

describe("buildSpacedProjectScopeItems", () => {
  it("no spaces yields the flat list plus the new-space action", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      settings: { spaces: [], assignments: {} },
    });
    expect(shape(items)).toEqual([
      "action:add",
      "action:new-space",
      "action:all",
      "project:p1",
      "project:p2",
      "project:p3",
    ]);
  });

  it("groups projects under their space then unassigned", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      settings: {
        spaces: [space("b", "Personal", 1), space("a", "Work", 0)],
        assignments: assigned({ p1: "b", p2: "a" }),
      },
    });
    expect(shape(items)).toEqual([
      "action:add",
      "action:new-space",
      "action:all",
      "space:space:a",
      "project:p2",
      "space:space:b",
      "project:p1",
      "space:space:none",
      "project:p3",
    ]);
    expect(items.find((item) => item.value === "space:a")).toMatchObject({
      label: "Work",
      projectKeys: ["p2"],
    });
  });

  it("omits the unassigned header when every project has a space", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      settings: {
        spaces: [space("a", "Work", 0)],
        assignments: assigned({ p1: "a", p2: "a", p3: "a" }),
      },
    });
    expect(shape(items)).not.toContain("space:space:none");
  });

  it("drops headers while searching", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      searching: true,
      settings: { spaces: [space("a", "Work", 0)], assignments: assigned({ p1: "a" }) },
    });
    expect(shape(items)).toEqual([
      "action:add",
      "action:all",
      "project:p1",
      "project:p2",
      "project:p3",
    ]);
  });

  it("collapsed space hides its projects but keeps its header", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      collapsedSpaceKeys: new Set(["a"]),
      settings: { spaces: [space("a", "Work", 0)], assignments: assigned({ p1: "a", p2: "a" }) },
    });
    expect(shape(items)).toEqual([
      "action:add",
      "action:new-space",
      "action:all",
      "space:space:a",
      "space:space:none",
      "project:p3",
    ]);
    expect(items.find((item) => item.value === "space:a")).toMatchObject({
      collapsed: true,
      projectKeys: ["p1", "p2"],
    });
  });
});

describe("new space action", () => {
  it("follows the leading action even before any space exists", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      settings: { spaces: [], assignments: {} },
    });
    expect(shape(items).slice(0, 3)).toEqual(["action:add", "action:new-space", "action:all"]);
  });

  it("is hidden while searching", () => {
    const items = buildSpacedProjectScopeItems({
      ...baseInput,
      searching: true,
      settings: { spaces: [], assignments: {} },
    });
    expect(shape(items)).not.toContain("action:new-space");
  });
});

describe("isSpaceItemSelected", () => {
  it("collapsed space keeps selected state", () => {
    expect(isSpaceItemSelected({ projectKeys: ["p1", "p2"] }, ["p2", "p1"])).toBe(true);
    expect(isSpaceItemSelected({ projectKeys: ["p1", "p2"] }, ["p1"])).toBe(false);
    expect(isSpaceItemSelected({ projectKeys: [] }, [])).toBe(false);
  });
});
