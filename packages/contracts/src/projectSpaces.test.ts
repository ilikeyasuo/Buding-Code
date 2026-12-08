import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ProjectSpace } from "./projectSpaces.ts";
import { ServerSettings } from "./settings.ts";

const decodeServerSettings = Schema.decodeSync(ServerSettings);
const decodeProjectSpace = Schema.decodeSync(ProjectSpace);

describe("projectSpaces", () => {
  it("decodes settings without projectSpaces to the default", () => {
    expect(decodeServerSettings({}).projectSpaces).toEqual({ spaces: [], assignments: {} });
  });

  it("decodes a stored setting whose default-valued inner field was stripped", () => {
    const decoded = decodeServerSettings({
      projectSpaces: {
        spaces: [
          {
            id: "a",
            name: "Work",
            order: 0,
            updatedAt: "2026-12-08T00:00:00.000Z",
            deletedAt: null,
          },
        ],
      },
    });
    expect(decoded.projectSpaces.assignments).toEqual({});
    expect(
      decodeServerSettings({ projectSpaces: { assignments: {} } }).projectSpaces.spaces,
    ).toEqual([]);
  });

  it("accepts more than 100 spaces when most are deleted", () => {
    const spaces = Array.from({ length: 150 }, (_, index) => ({
      id: `s${index}`,
      name: `Space ${index}`,
      order: index,
      updatedAt: "2026-12-08T00:00:00.000Z",
      deletedAt: index < 140 ? "2026-12-08T00:00:00.000Z" : null,
    }));
    expect(
      decodeServerSettings({ projectSpaces: { spaces, assignments: {} } }).projectSpaces.spaces,
    ).toHaveLength(150);
  });

  it("rejects a space with an empty name", () => {
    expect(() =>
      decodeProjectSpace({
        id: "a",
        name: "  ",
        order: 0,
        updatedAt: "2026-12-08T00:00:00.000Z",
        deletedAt: null,
      }),
    ).toThrow();
  });
});
