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
