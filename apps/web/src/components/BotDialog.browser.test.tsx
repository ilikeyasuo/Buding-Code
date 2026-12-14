import {
  EnvironmentId,
  type OpenBotBot,
  OpenBotBotError,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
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
  backupModels: null,
  avatarUrl: null,
  avatarHue: null,
};
const readyProvider = (driver: string, model: string, name: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-01T00:00:00.000Z",
  models: [{ slug: model, name, isCustom: false, capabilities: null }],
  skills: [],
  slashCommands: [],
});
const providers = Atom.make<ReadonlyArray<ServerProvider>>([
  readyProvider("codex", "gpt-5.5", "GPT-5.5"),
  readyProvider("claudeAgent", "claude-sonnet-5-5", "Sonnet 5.5"),
]);
const rules = (text: string) => ({ fileName: "AGENTS.md" as const, exists: true, text });

const state = vi.hoisted(() => ({
  create: vi.fn(),
  generate: vi.fn(),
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
      providersValueAtom: (() => providers) as never,
      generateOpenBotProfile: {
        ...actual.serverEnvironment.generateOpenBotProfile,
        run: state.generate,
      },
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
  it("reviews and revises a generated profile without creating a bot before submission", async () => {
    const profile = {
      name: "Dana",
      title: "Designer",
      description: "Review every logo.",
      avatarSeed: "dana:designer",
      avatarHue: 150,
      sectionId: null,
    };
    state.generate
      .mockReset()
      .mockReturnValueOnce(Effect.succeed(profile))
      .mockReturnValueOnce(Effect.succeed({ ...profile, title: "Lead" }));
    state.create.mockReset().mockReturnValue(Effect.succeed(dana));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "create", environmentId });
    await userEvent.click(screen.getByRole("radio", { name: "Claude" }));
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByText("Generate profile"));
    const prompt = screen.getByPlaceholder("Describe the bot or a change to its profile");
    await userEvent.fill(prompt, "Design reviewer");
    await userEvent.click(screen.getByRole("button", { name: "Generate", exact: true }));
    await expect.element(screen.getByText("Designer", { exact: true })).toBeVisible();
    await userEvent.fill(prompt, "Change the title to Lead");
    await userEvent.click(screen.getByRole("button", { name: "Generate", exact: true }));
    await expect.element(screen.getByText("Lead", { exact: true })).toBeVisible();
    expect(state.generate.mock.calls[1]?.[1].input.draft).toEqual(profile);
    await userEvent.click(screen.getByRole("button", { name: "Apply", exact: true }));
    expect(state.create).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await vi.waitFor(() =>
      expect(state.create.mock.calls[0]?.[1].input).toMatchObject({
        name: "Dana",
        title: "Lead",
        avatarHue: 150,
        avatarSeed: "dana:designer",
        duties: "Review every logo.",
      }),
    );
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });
  it("creates a bot on the provider picked first, with its title and duties", async () => {
    state.create.mockReset().mockReturnValue(Effect.succeed(dana));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "create", environmentId });

    await userEvent.click(screen.getByRole("radio", { name: "Claude" }));
    await expect.element(screen.getByRole("radio", { name: "Claude" })).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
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
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-sonnet-5-5",
          },
          runtimeMode: "full-access",
        },
      }),
    );
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("saves independent concurrency and follow-up choices without changing the bot model", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.update.mockReset().mockReturnValue(Effect.succeed(dana));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await expect.element(screen.getByRole("textbox", { name: "Duties" })).toHaveValue("# Dana\n");
    await userEvent.click(screen.getByText("Queue", { exact: true }));
    await userEvent.click(screen.getByText("2", { exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(state.update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { botId: dana.id, taskLimit: 2, busyMessageMode: "queue" },
      }),
    );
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

  it("edits the permissions a bot runs on", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.update.mockReset().mockReturnValue(Effect.succeed({ ...dana, runtimeMode: "auto" }));
    state.save.mockReset();
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });

    await expect.element(screen.getByRole("textbox", { name: "Duties" })).toHaveValue("# Dana\n");
    await userEvent.click(screen.getByRole("combobox", { name: "Bot permissions" }));
    await userEvent.click(screen.getByRole("option", { name: /^Auto Supported/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(state.update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { botId: dana.id, runtimeMode: "auto" },
      }),
    );
    expect(state.save).not.toHaveBeenCalled();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps backup models for when the bot's own model reaches its usage limit", async () => {
    const onSonnet: OpenBotBot = {
      ...dana,
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-5-5",
      },
    };
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.update.mockReset().mockReturnValue(Effect.succeed(onSonnet));
    state.save.mockReset();
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: onSonnet });

    await expect.element(screen.getByRole("textbox", { name: "Duties" })).toHaveValue("# Dana\n");
    await userEvent.click(screen.getByRole("button", { name: "Add backup model" }));
    await userEvent.click(screen.getByRole("option", { name: /GPT-5.5/ }));
    await expect
      .element(screen.getByRole("list", { name: "Backup models, in order" }).getByText("GPT-5.5"))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await vi.waitFor(() =>
      expect(state.update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: {
          botId: dana.id,
          backupModels: {
            automatic: true,
            order: [{ instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" }],
          },
        },
      }),
    );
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
