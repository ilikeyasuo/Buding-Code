import "~/index.css";

import type { ProjectSpaceId, ProjectSpaceSettings } from "@t3tools/contracts/projectSpaces";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { resetConfirmDialogForTests } from "~/confirmDialog";

import { render } from "../../../test/render";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { ProjectSpaceMenuButton } from "./SidebarSpaceHeaderRow";
import { useProjectSpaceControls } from "./useProjectSpaceControls";

const initialSettings: ProjectSpaceSettings = {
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
};

function DeleteWork(props: { readonly write: (next: ProjectSpaceSettings) => void }) {
  const controls = useProjectSpaceControls({
    closePicker: () => {},
    spaces: { settings: initialSettings, write: props.write },
  });
  return (
    <>
      <button type="button" onClick={() => void controls.spaceActions("work")?.remove()}>
        Delete Work
      </button>
      <ConfirmDialogHost />
    </>
  );
}

describe("useProjectSpaceControls", () => {
  it("keeps the space when the delete is not confirmed", async () => {
    resetConfirmDialogForTests();
    const write = vi.fn<(next: ProjectSpaceSettings) => void>();
    await using _screen = await render(<DeleteWork write={write} />);
    await userEvent.click(page.getByRole("button", { name: "Delete Work" }));
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    await vi.waitFor(() => expect(page.getByRole("alertdialog").elements()).toHaveLength(0));
    expect(write).not.toHaveBeenCalled();
  });

  it("deletes the space once confirmed", async () => {
    resetConfirmDialogForTests();
    const write = vi.fn<(next: ProjectSpaceSettings) => void>();
    await using _screen = await render(<DeleteWork write={write} />);
    await userEvent.click(page.getByRole("button", { name: "Delete Work" }));
    await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write.mock.calls[0]![0].spaces[0]?.deletedAt).not.toBeNull();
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
