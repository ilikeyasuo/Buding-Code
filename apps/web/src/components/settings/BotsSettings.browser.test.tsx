import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import {
  EnvironmentId,
  type OpenBotBot,
  OpenBotBotError,
  ProjectId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { BotsSettingsPanel } from "./BotsSettings";

const environmentId = EnvironmentId.make("laptop");
const dana: OpenBotBot = {
  id: "bot-dana",
  name: "Dana",
  title: "Designer",
  projectId: ProjectId.make("project-dana"),
  workspacePath: "/state/bots/bot-dana",
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku" },
  runtimeMode: "full-access",
};
const rules = (text: string) => ({ fileName: "AGENTS.md" as const, exists: true, text });

const state = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  removed: [] as Array<{ id: string; name: string; title: string; projectId: string }>,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    environment: {
      environmentId,
      label: "Laptop",
      connection: { phase: "connected" },
      serverConfig: {},
    },
  })) as never,
}));
vi.mock(import("./useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: () => [],
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { bots: [dana], removed: state.removed },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const allowed = Atom.make(true);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => Atom.make([])) as never,
      createOpenBotBot: {
        ...actual.serverEnvironment.createOpenBotBot,
        permissionAtom: () => allowed,
      },
      readOpenBotInstructions: {
        ...actual.serverEnvironment.readOpenBotInstructions,
        run: state.read,
      },
      saveOpenBotInstructions: {
        ...actual.serverEnvironment.saveOpenBotInstructions,
        run: state.save,
      },
      restoreOpenBotBot: {
        ...actual.serverEnvironment.restoreOpenBotBot,
        run: state.restore,
      },
    },
  };
});

describe("BotsSettings", () => {
  it("lists bots and saves rules", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.save.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\nBe brief.\n")));
    await using screen = await render(<BotsSettingsPanel />);
    await expect.element(screen.getByText("Dana", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Designer")).toBeVisible();
    await expect.element(screen.getByText("claude-haiku · Full access")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Rules" }));
    const editor = screen.getByRole("textbox", { name: "Rules of Dana" });
    await expect.element(editor).toHaveValue("# Dana\n");
    await userEvent.fill(editor, "# Dana\nBe brief.\n");
    await userEvent.click(screen.getByRole("button", { name: "Save rules" }));
    await vi.waitFor(() =>
      expect(state.save).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { botId: dana.id, text: "# Dana\nBe brief.\n", expected: "# Dana\n" },
      }),
    );
  });

  it("a stale rules save shows the changed message", async () => {
    state.read
      .mockReset()
      .mockReturnValueOnce(Effect.succeed(rules("# Dana\n")))
      .mockReturnValueOnce(Effect.succeed(rules("# Dana\nEdited elsewhere.\n")));
    state.save
      .mockReset()
      .mockReturnValue(Effect.fail(new OpenBotBotError({ reason: "changed", message: "changed" })));
    await using screen = await render(<BotsSettingsPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Rules" }));
    const editor = screen.getByRole("textbox", { name: "Rules of Dana" });
    await userEvent.fill(editor, "# Dana\nMine.\n");
    await userEvent.click(screen.getByRole("button", { name: "Save rules" }));
    await expect.element(screen.getByText(/changed on disk/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    await expect.element(editor).toHaveValue("# Dana\nEdited elsewhere.\n");
    await expect.element(screen.getByText(/changed on disk/)).not.toBeInTheDocument();
  });

  it("lists removed bots apart and restores one", async () => {
    state.removed = [{ id: "bot-eli", name: "Eli", title: "Writer", projectId: "project-eli" }];
    state.restore.mockReset().mockReturnValue(Effect.succeed({ ...dana, id: "bot-eli" }));
    await using screen = await render(<BotsSettingsPanel />);
    await expect.element(screen.getByText("Eli", { exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Actions for Eli" }).query()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Restore Eli" }));
    await vi.waitFor(() =>
      expect(state.restore).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { botId: "bot-eli" },
      }),
    );
    state.removed = [];
  });
});
