import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { EnvironmentId, type OpenBotBot, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { BotDialogHost } from "../BotDialog";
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
  it("lists bots and edits one in the bot form", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    await using screen = await render(
      <>
        <BotsSettingsPanel />
        <BotDialogHost />
      </>,
    );
    await expect.element(screen.getByText("Dana", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Designer")).toBeVisible();
    await expect.element(screen.getByText("claude-haiku · Full access")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await expect.element(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Dana");
    await expect.element(screen.getByRole("textbox", { name: "Duties" })).toHaveValue("# Dana\n");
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
