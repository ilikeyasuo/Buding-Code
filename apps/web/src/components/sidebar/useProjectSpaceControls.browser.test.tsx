import type { ProjectSpaceId, ProjectSpaceSettings } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  confirm: vi.fn<() => Promise<boolean>>(),
  write: vi.fn<(next: ProjectSpaceSettings) => void>(),
}));

vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({
    contextMenu: { show: async () => "delete" },
    dialogs: { confirm: state.confirm },
  })) as never,
}));
vi.mock(import("~/hooks/useProjectSpaces"), async (original) => ({
  ...(await original()),
  useProjectSpaces: (() => ({
    settings: {
      spaces: [
        {
          id: "work" as ProjectSpaceId,
          name: "Work",
          order: 0,
          updatedAt: "2026-12-08T00:00:00.000Z",
          deletedAt: null,
        },
      ],
      assignments: {},
    },
    write: state.write,
  })) as never,
}));

import { useProjectSpaceControls } from "./useProjectSpaceControls";

function DeleteWork() {
  const controls = useProjectSpaceControls({ onBeforeDialog: () => {} });
  return (
    <button
      type="button"
      onClick={() => void controls.openSpaceMenu("work", { x: 0, y: 0 }, "mouse")}
    >
      Open menu
    </button>
  );
}

describe("useProjectSpaceControls", () => {
  it("keeps the space when the delete is not confirmed", async () => {
    vi.clearAllMocks();
    state.confirm.mockResolvedValue(false);
    await using _screen = await render(<DeleteWork />);
    await userEvent.click(page.getByRole("button", { name: "Open menu" }));
    await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(state.write).not.toHaveBeenCalled();
  });

  it("deletes the space once confirmed", async () => {
    vi.clearAllMocks();
    state.confirm.mockResolvedValue(true);
    await using _screen = await render(<DeleteWork />);
    await userEvent.click(page.getByRole("button", { name: "Open menu" }));
    await vi.waitFor(() => expect(state.write).toHaveBeenCalledOnce());
    expect(state.write.mock.calls[0]![0].spaces[0]?.deletedAt).not.toBeNull();
  });
});
