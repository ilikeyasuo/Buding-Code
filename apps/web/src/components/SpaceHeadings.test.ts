import { describe, expect, it } from "vite-plus/test";

import { withSpaceHeadings } from "./SpaceHeadings";

const work = { key: "work", label: "Work" };
const none = { key: "none", label: "Unassigned" };
const items = [
  { value: "all" },
  { value: "a", space: work },
  { value: "b", space: work },
  { value: "c", space: none },
];
const shape = (list: ReturnType<typeof withSpaceHeadings<(typeof items)[number]>>) =>
  list.map((item) => ("kind" in item ? `heading:${item.spaceKey}:${item.count}` : item.value));

describe("withSpaceHeadings", () => {
  it("heads each space and drops a folded space's items", () => {
    expect(shape(withSpaceHeadings(items, (item) => item.space, ["work"], false))).toEqual([
      "all",
      "heading:work:2",
      "heading:none:1",
      "c",
    ]);
  });

  it("stays flat while searching", () => {
    expect(shape(withSpaceHeadings(items, (item) => item.space, ["work"], true))).toEqual([
      "all",
      "a",
      "b",
      "c",
    ]);
  });
});
