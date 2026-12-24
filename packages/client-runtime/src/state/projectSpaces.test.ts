import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type {
  ProjectSpace,
  ProjectSpaceId,
  ProjectSpaceSettings,
} from "@t3tools/contracts/projectSpaces";
import { describe, expect, it } from "vite-plus/test";

import {
  assignProjectsToSpace,
  createProjectSpace,
  deleteProjectSpace,
  isProjectSpaceNameTaken,
  liveProjectSpaces,
  moveProjectSpace,
  projectSpaceMemberKey,
  renameProjectSpace,
  resolveGroupSpaceId,
  resolveProjectSpaceSettings,
  resolveSpaceHomeProjectScope,
  sectionProjectsBySpace,
} from "./projectSpaces.ts";
import type { HomeProjectScope } from "./homeProjectScopes.ts";

const T1 = "2026-12-08T01:00:00.000Z";
const T2 = "2026-12-08T02:00:00.000Z";
const NOW = "2026-12-08T03:00:00.000Z";

const id = (value: string) => value as ProjectSpaceId;
const space = (spaceId: string, name: string, order: number, deletedAt: string | null = null) =>
  ({ id: id(spaceId), name, order, updatedAt: T1, deletedAt }) satisfies ProjectSpace;
const ref = (environmentId: string, projectId: string): ScopedProjectRef => ({
  environmentId: EnvironmentId.make(environmentId),
  projectId: ProjectId.make(projectId),
});
const settings = (
  spaces: ProjectSpace[],
  assignments: ProjectSpaceSettings["assignments"] = {},
): ProjectSpaceSettings => ({ spaces, assignments });

describe("resolveGroupSpaceId", () => {
  it("treats deleted space as unassigned", () => {
    const state = settings([space("s1", "公司", 0, T2)], {
      "env1:p1": { spaceId: id("s1"), updatedAt: T1 },
    });
    expect(resolveGroupSpaceId([ref("env1", "p1")], state)).toBeNull();
  });

  it("picks the newest member assignment", () => {
    const state = settings([space("s1", "公司", 0), space("s2", "个人", 1)], {
      "env1:p1": { spaceId: id("s1"), updatedAt: T1 },
      "env2:p1": { spaceId: id("s2"), updatedAt: T2 },
    });
    expect(resolveGroupSpaceId([ref("env1", "p1"), ref("env2", "p1")], state)).toBe("s2");
  });

  it("treats an unknown space as unassigned", () => {
    const state = settings([], { "env1:p1": { spaceId: id("gone"), updatedAt: T1 } });
    expect(resolveGroupSpaceId([ref("env1", "p1")], state)).toBeNull();
  });
});

describe("resolveProjectSpaceSettings", () => {
  it("skips unsupported hosts", () => {
    const state = settings([space("s1", "公司", 0)]);
    expect(resolveProjectSpaceSettings([undefined, state])).toEqual(state);
  });
});

describe("liveProjectSpaces", () => {
  it("drops tombstones and sorts by order", () => {
    const state = settings([space("b", "B", 1), space("a", "A", 0), space("c", "C", 2, T2)]);
    expect(liveProjectSpaces(state).map((entry) => entry.id)).toEqual(["a", "b"]);
  });
});

describe("space edits", () => {
  it("moveProjectSpace swaps order with its neighbour", () => {
    const state = settings([space("a", "A", 0), space("b", "B", 1), space("c", "C", 2)]);
    const moved = moveProjectSpace(state, { id: id("b"), direction: "up", now: NOW });
    const byId = new Map(moved.spaces.map((entry) => [entry.id, entry]));
    expect(byId.get(id("b"))).toMatchObject({ order: 0, updatedAt: NOW });
    expect(byId.get(id("a"))).toMatchObject({ order: 1, updatedAt: NOW });
    expect(byId.get(id("c"))).toMatchObject({ order: 2, updatedAt: T1 });
  });

  it("moveProjectSpace reorders spaces whose order ties", () => {
    const state = settings([space("a", "A", 0), space("b", "B", 0)]);
    const moved = moveProjectSpace(state, { id: id("b"), direction: "up", now: NOW });
    expect(liveProjectSpaces(moved).map((entry) => entry.id)).toEqual(["b", "a"]);
  });

  it("moveProjectSpace leaves the first space in place when moved up", () => {
    const state = settings([space("a", "A", 0), space("b", "B", 1)]);
    expect(moveProjectSpace(state, { id: id("a"), direction: "up", now: NOW })).toEqual(state);
  });

  it("createProjectSpace appends after the highest order", () => {
    const state = settings([space("a", "A", 0), space("b", "B", 5)]);
    const created = createProjectSpace(state, { id: id("n"), name: "  新的 ", now: NOW });
    expect(created.spaces.find((entry) => entry.id === "n")).toEqual({
      id: "n",
      name: "新的",
      order: 6,
      updatedAt: NOW,
      deletedAt: null,
    });
  });

  it("renameProjectSpace trims the name and bumps updatedAt", () => {
    const renamed = renameProjectSpace(settings([space("a", "A", 0)]), {
      id: id("a"),
      name: " 工作 ",
      now: NOW,
    });
    expect(renamed.spaces[0]).toMatchObject({ name: "工作", updatedAt: NOW });
  });

  it("deleteProjectSpace leaves a tombstone and keeps assignments", () => {
    const state = settings([space("a", "A", 0)], {
      "env1:p1": { spaceId: id("a"), updatedAt: T1 },
    });
    const deleted = deleteProjectSpace(state, { id: id("a"), now: NOW });
    expect(deleted.spaces[0]).toMatchObject({ deletedAt: NOW, updatedAt: NOW });
    expect(deleted.assignments).toEqual(state.assignments);
  });

  it("assignProjectsToSpace writes every member key", () => {
    const assigned = assignProjectsToSpace(settings([space("s1", "公司", 0)]), {
      memberRefs: [ref("env1", "p1"), ref("env2", "p1")],
      spaceId: id("s1"),
      now: NOW,
    });
    expect(assigned.assignments).toEqual({
      "env1:p1": { spaceId: "s1", updatedAt: NOW },
      "env2:p1": { spaceId: "s1", updatedAt: NOW },
    });
  });

  it("isProjectSpaceNameTaken ignores case and tombstones", () => {
    const state = settings([space("a", "Work", 0), space("b", "Old", 1, T2)]);
    expect(isProjectSpaceNameTaken(state, " work ")).toBe(true);
    expect(isProjectSpaceNameTaken(state, "work", id("a"))).toBe(false);
    expect(isProjectSpaceNameTaken(state, "old")).toBe(false);
  });

  it("projectSpaceMemberKey joins environment and project", () => {
    expect(projectSpaceMemberKey(ref("env1", "p1"))).toBe("env1:p1");
  });
});

describe("resolveSpaceHomeProjectScope", () => {
  const scope = (key: string, environmentId: string, projectId: string) =>
    ({
      key,
      title: key,
      representative: { id: projectId } as never,
      projects: [{ id: projectId } as never],
      projectRefs: [ref(environmentId, projectId)],
      pinned: false,
      archived: false,
    }) satisfies HomeProjectScope;
  const state = settings([space("s1", "公司", 0)], {
    "env1:p1": { spaceId: id("s1"), updatedAt: T1 },
    "env1:p2": { spaceId: id("s1"), updatedAt: T1 },
  });
  const scopes = [scope("a", "env1", "p1"), scope("b", "env1", "p2"), scope("c", "env1", "p3")];

  it("unions the space's projects", () => {
    const resolved = resolveSpaceHomeProjectScope(scopes, "space:s1", state, "Unassigned");
    expect(resolved?.key).toBe("space:s1");
    expect(resolved?.title).toBe("公司");
    expect(resolved?.projectRefs.map(projectSpaceMemberKey)).toEqual(["env1:p1", "env1:p2"]);
  });

  it("resolves the unassigned bucket", () => {
    const resolved = resolveSpaceHomeProjectScope(scopes, "space:none", state, "Unassigned");
    expect(resolved?.title).toBe("Unassigned");
    expect(resolved?.projectRefs.map(projectSpaceMemberKey)).toEqual(["env1:p3"]);
  });

  it("ignores project keys", () => {
    expect(resolveSpaceHomeProjectScope(scopes, "a", state, "Unassigned")).toBeNull();
  });
});

describe("sectionProjectsBySpace", () => {
  const items = ["a", "b", "c"];
  const refsOf = (item: string) => [ref("env", item)];

  it("leaves the list ungrouped with no live spaces", () => {
    const result = sectionProjectsBySpace(items, refsOf, settings([space("s1", "Work", 0, T2)]));
    expect(result).toEqual({
      grouped: false,
      sections: [{ spaceKey: "none", spaceName: null, items }],
    });
  });

  it("orders spaces, keeps item order, drops empty spaces, and ends with unassigned", () => {
    const state = settings(
      [space("s2", "Personal", 1), space("s1", "Work", 0), space("s3", "Empty", 2)],
      {
        "env:a": { spaceId: id("s2"), updatedAt: T1 },
        "env:c": { spaceId: id("s1"), updatedAt: T1 },
      },
    );
    expect(sectionProjectsBySpace(items, refsOf, state)).toEqual({
      grouped: true,
      sections: [
        { spaceKey: "s1", spaceName: "Work", items: ["c"] },
        { spaceKey: "s2", spaceName: "Personal", items: ["a"] },
        { spaceKey: "none", spaceName: null, items: ["b"] },
      ],
    });
  });
});
