import { EnvironmentId, type OpenBotBot, OpenBotBotError, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { BotDialogHost, openBotDialog } from "./BotDialog";

const environmentId = EnvironmentId.make("laptop");
const dana: OpenBotBot = {
  id: "bot-dana",
  name: "Dana",
  title: "Designer",
  projectId: ProjectId.make("project-dana"),
  workspacePath: "/state/bots/bot-dana",
  modelSelection: null,
  runtimeMode: "full-access",
};
const rules = (text: string) => ({ fileName: "AGENTS.md" as const, exists: true, text });

const state = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      createOpenBotBot: { ...actual.serverEnvironment.createOpenBotBot, run: state.create },
      updateOpenBotBot: { ...actual.serverEnvironment.updateOpenBotBot, run: state.update },
      readOpenBotInstructions: {
        ...actual.serverEnvironment.readOpenBotInstructions,
        run: state.read,
      },
      saveOpenBotInstructions: {
        ...actual.serverEnvironment.saveOpenBotInstructions,
        run: state.save,
      },
    },
  };
});

describe("BotDialog", () => {
  it("creates a bot with its title and duties", async () => {
    state.create.mockReset().mockReturnValue(Effect.succeed(dana));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "create", environmentId });

    await userEvent.fill(screen.getByRole("textbox", { name: "Name" }), " Commander ");
    await userEvent.fill(screen.getByRole("textbox", { name: "Title (optional)" }), "Lead");
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Duties (optional)" }),
      "Split the work and hand it to the team.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Create" }));

    await vi.waitFor(() =>
      expect(state.create).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: {
          name: "Commander",
          title: "Lead",
          duties: "Split the work and hand it to the team.",
        },
      }),
    );
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("edits a bot's title and duties", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.update.mockReset().mockReturnValue(Effect.succeed({ ...dana, title: "Lead" }));
    state.save.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\nBe brief.\n")));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });

    const duties = screen.getByRole("textbox", { name: "Duties" });
    await expect.element(duties).toHaveValue("# Dana\n");
    await userEvent.fill(screen.getByRole("textbox", { name: "Title (optional)" }), "Lead");
    await userEvent.fill(duties, "# Dana\nBe brief.\n");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(state.save).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { botId: dana.id, text: "# Dana\nBe brief.\n", expected: "# Dana\n" },
      }),
    );
    expect(state.update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId,
      input: { botId: dana.id, title: "Lead" },
    });
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("a stale duties save says so and reloads", async () => {
    state.read
      .mockReset()
      .mockReturnValueOnce(Effect.succeed(rules("# Dana\n")))
      .mockReturnValueOnce(Effect.succeed(rules("# Dana\nEdited elsewhere.\n")));
    state.save
      .mockReset()
      .mockReturnValue(Effect.fail(new OpenBotBotError({ reason: "changed", message: "changed" })));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });

    const duties = screen.getByRole("textbox", { name: "Duties" });
    await expect.element(duties).toHaveValue("# Dana\n");
    await userEvent.fill(duties, "# Dana\nMine.\n");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await expect.element(screen.getByText(/changed on disk/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    await expect.element(duties).toHaveValue("# Dana\nEdited elsewhere.\n");
    await expect.element(screen.getByText(/changed on disk/)).not.toBeInTheDocument();
  });
});
