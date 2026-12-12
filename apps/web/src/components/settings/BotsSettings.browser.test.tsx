import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  EnvironmentId,
  type OpenBotBot,
  type OpenBotBotMemories,
  ProjectId,
  ProviderInstanceId,
} from "@t3tools/contracts";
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
  backupModels: null,
  avatarUrl: null,
  avatarHue: null,
};
const rules = (text: string) => ({ fileName: "AGENTS.md" as const, exists: true, text });

const state = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
  changeMemory: vi.fn(),
  memories: {
    memories: [
      {
        id: "mem-1",
        text: "Prefer tabs over spaces.",
        origin: "manual",
        inclusion: "essential",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    essentialBytes: 80,
    essentialBudgetBytes: 8192,
  } as OpenBotBotMemories,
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
      openbotBotMemoriesLive: (() => Atom.make(AsyncResult.success(state.memories))) as never,
      changeOpenBotBotMemory: {
        ...actual.serverEnvironment.changeOpenBotBotMemory,
        run: state.changeMemory,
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
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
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

  it("opens bot memories, adds a memory, and toggles inclusion", async () => {
    state.changeMemory.mockReset().mockReturnValue(Effect.void);
    await using screen = await render(
      <>
        <BotsSettingsPanel />
        <BotDialogHost />
      </>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Memories" }));
    await expect.element(screen.getByText("Prefer tabs over spaces.")).toBeVisible();
    await expect.element(screen.getByText("0.1 KB / 8.0 KB")).toBeVisible();

    await userEvent.fill(screen.getByRole("textbox", { name: "New memory" }), "Use strict mode.");
    await userEvent.click(screen.getByRole("button", { name: "Searchable" }));
    await userEvent.click(screen.getByRole("button", { name: "Add memory" }));
    await vi.waitFor(() =>
      expect(state.changeMemory).toHaveBeenCalledWith(expect.anything(), {
        environmentId,
        input: {
          botId: "bot-dana",
          change: { _tag: "create", text: "Use strict mode.", inclusion: "searchable" },
        },
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Make searchable only" }));
    await vi.waitFor(() =>
      expect(state.changeMemory).toHaveBeenCalledWith(expect.anything(), {
        environmentId,
        input: {
          botId: "bot-dana",
          change: { _tag: "set-inclusion", memoryId: "mem-1", inclusion: "searchable" },
        },
      }),
    );
    await userEvent.keyboard("{Escape}");
  });
});
