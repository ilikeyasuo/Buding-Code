import type { ProjectSpaceId, ProjectSpaceSettings } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { ProjectSpaceMenuButton } from "./SidebarSpaceHeaderRow";

const state = vi.hoisted(() => ({
  confirm: vi.fn<() => Promise<boolean>>(),
  write: vi.fn<(next: ProjectSpaceSettings) => void>(),
}));

vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ dialogs: { confirm: state.confirm } })) as never,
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
  const controls = useProjectSpaceControls({ onBeforePalette: () => {} });
  return (
    <button type="button" onClick={() => void controls.spaceActions("work")?.remove()}>
      Delete Work
    </button>
  );
}

describe("useProjectSpaceControls", () => {
  it("keeps the space when the delete is not confirmed", async () => {
    vi.clearAllMocks();
    state.confirm.mockResolvedValue(false);
    await using _screen = await render(<DeleteWork />);
    await userEvent.click(page.getByRole("button", { name: "Delete Work" }));
    await vi.waitFor(() => expect(state.confirm).toHaveBeenCalledOnce());
    expect(state.write).not.toHaveBeenCalled();
  });

  it("deletes the space once confirmed", async () => {
    vi.clearAllMocks();
    state.confirm.mockResolvedValue(true);
    await using _screen = await render(<DeleteWork />);
    await userEvent.click(page.getByRole("button", { name: "Delete Work" }));
    await vi.waitFor(() => expect(state.write).toHaveBeenCalledOnce());
    expect(state.write.mock.calls[0]![0].spaces[0]?.deletedAt).not.toBeNull();
  });
});

function PickerWithMoveMenu(props: { readonly onChoose: (spaceKey: string) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <Combobox items={["alpha"]} open={open} onOpenChange={setOpen}>
      <ComboboxTrigger>Projects</ComboboxTrigger>
      <ComboboxPopup>
        <ComboboxSearchInput aria-label="Search projects" />
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item}
              <ProjectSpaceMenuButton
                projectName={item}
                spaces={[{ id: "work", name: "Work" }]}
                currentKey="none"
                unassignedKey="none"
                unassignedLabel="Unassigned"
                onChoose={props.onChoose}
                onNewSpace={() => {}}
              />
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

describe("ProjectSpaceMenuButton", () => {
  it("moves a project without closing the project picker", async () => {
    const onChoose = vi.fn<(spaceKey: string) => void>();
    await using _screen = await render(<PickerWithMoveMenu onChoose={onChoose} />);
    const moveButton = page.getByRole("button", { name: "Move alpha to a space" });
    await userEvent.click(moveButton);
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(page.getByRole("menu").elements()).toHaveLength(0));
    await expect.element(page.getByRole("option", { name: /alpha/ })).toBeVisible();
    await userEvent.click(moveButton);
    await userEvent.click(page.getByRole("menuitemradio", { name: "Work" }));
    expect(onChoose).toHaveBeenCalledWith("work");
    await vi.waitFor(() => expect(page.getByRole("menu").elements()).toHaveLength(0));
    await expect.element(page.getByRole("option", { name: /alpha/ })).toBeVisible();
  });
});
