import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ProjectGitConfigDialogView } from "./ProjectGitConfigDialog";

describe("ProjectGitConfigDialogView", () => {
  it("never displays plaintext secrets and sends null when clearing user identity and stored credential", async () => {
    const onSave = vi.fn(async () => ({ _tag: "Success" as const }));
    await using _screen = await render(
      <ProjectGitConfigDialogView
        open
        onOpenChange={() => undefined}
        projectName="demo-repo"
        status={{
          userName: "Alice",
          userEmail: "alice@example.com",
          credentialKind: "https-token",
          hasStoredCredential: true,
        }}
        canSet
        onSave={onSave}
      />,
    );

    await expect.element(page.getByText("HTTPS Token")).toBeVisible();
    await expect.element(page.getByText(/Alice/)).toBeVisible();
    await expect.element(page.getByText(/alice@example\.com/)).toBeVisible();
    await expect.element(page.getByText(/Stored secrets are never shown again/i)).toBeVisible();
    // Password field starts empty so stored secrets are never rendered back.
    expect(document.querySelector('input[type="password"]')).toBeNull();

    const clearButtons = page.getByRole("button", { name: "Clear" });
    await userEvent.click(clearButtons.nth(0));
    await userEvent.click(clearButtons.nth(0));

    await userEvent.click(page.getByRole("combobox", { name: "Repository credential" }));
    await userEvent.click(page.getByRole("option", { name: "Clear stored credential" }));
    await userEvent.click(page.getByRole("button", { name: "Save" }));

    expect(onSave).toHaveBeenCalledWith({
      userName: null,
      userEmail: null,
      credential: null,
    });
  });
});
