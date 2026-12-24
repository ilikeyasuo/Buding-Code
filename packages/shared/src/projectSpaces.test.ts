import type {
  ProjectSpace,
  ProjectSpaceId,
  ProjectSpaceSettings,
} from "@t3tools/contracts/projectSpaces";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { mergeProjectSpaceSettings } from "./projectSpaces.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const T1 = "2026-12-08T01:00:00.000Z";
const T2 = "2026-12-08T02:00:00.000Z";

const space = (id: string, name: string, updatedAt: string, order = 0): ProjectSpace => ({
  id: id as ProjectSpaceId,
  name,
  order,
  updatedAt,
  deletedAt: null,
});

const settings = (
  spaces: ProjectSpace[],
  assignments: ProjectSpaceSettings["assignments"] = {},
): ProjectSpaceSettings => ({ spaces, assignments });

describe("mergeProjectSpaceSettings", () => {
  it("keeps the newer rename", () => {
    const older = settings([space("s1", "公司", T1)]);
    const newer = settings([space("s1", "工作", T2)]);
    expect(mergeProjectSpaceSettings(older, newer).spaces.map((entry) => entry.name)).toEqual([
      "工作",
    ]);
    expect(mergeProjectSpaceSettings(newer, older).spaces.map((entry) => entry.name)).toEqual([
      "工作",
    ]);
  });

  it("keeps spaces created concurrently on both sides", () => {
    const merged = mergeProjectSpaceSettings(
      settings([space("s1", "公司", T1, 0)]),
      settings([space("s2", "个人", T1, 1)]),
    );
    expect(merged.spaces.map((entry) => entry.id)).toEqual(["s1", "s2"]);
  });

  it("a newer tombstone wins over an older live space", () => {
    const merged = mergeProjectSpaceSettings(
      settings([space("s1", "公司", T1)]),
      settings([{ ...space("s1", "公司", T2), deletedAt: T2 }]),
    );
    expect(merged.spaces).toHaveLength(1);
    expect(merged.spaces[0]?.deletedAt).toBe(T2);
  });

  it("keeps the existing entry when timestamps tie", () => {
    const merged = mergeProjectSpaceSettings(
      settings([space("s1", "公司", T1)]),
      settings([space("s1", "工作", T1)]),
    );
    expect(merged.spaces[0]?.name).toBe("公司");
  });

  it("merges assignments per key by updatedAt", () => {
    const merged = mergeProjectSpaceSettings(
      settings([], {
        "env1:p1": { spaceId: "s1" as ProjectSpaceId, updatedAt: T1 },
        "env1:p2": { spaceId: "s1" as ProjectSpaceId, updatedAt: T1 },
      }),
      settings([], {
        "env1:p1": { spaceId: "s2" as ProjectSpaceId, updatedAt: T2 },
        "env2:p3": { spaceId: null, updatedAt: T1 },
      }),
    );
    expect(merged.assignments).toEqual({
      "env1:p1": { spaceId: "s2", updatedAt: T2 },
      "env1:p2": { spaceId: "s1", updatedAt: T1 },
      "env2:p3": { spaceId: null, updatedAt: T1 },
    });
  });
});

describe("applyServerSettingsPatch projectSpaces", () => {
  it("merges projectSpaces instead of replacing", () => {
    const first = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      projectSpaces: settings([space("s1", "公司", T1, 0)]),
    });
    const second = applyServerSettingsPatch(first, {
      projectSpaces: settings([space("s2", "个人", T1, 1)]),
    });
    expect(second.projectSpaces.spaces.map((entry) => entry.id)).toEqual(["s1", "s2"]);
  });
});
