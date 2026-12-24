import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot, OpenBotBotMemories } from "@t3tools/contracts/openbot";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
  archive: vi.fn(),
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
      openBotImport: {
        ...actual.serverEnvironment.openBotImport,
        permissionAtom: () => allowed,
        run: state.archive,
      },
      restoreOpenBotBot: {
        ...actual.serverEnvironment.restoreOpenBotBot,
        run: state.restore,
      },
      purgeOpenBotBot: {
        ...actual.serverEnvironment.purgeOpenBotBot,
        permissionAtom: () => allowed,
      },
      openbotBotMemoriesLive: (() => Atom.make(AsyncResult.success(state.memories))) as never,
      changeOpenBotBotMemory: {
        ...actual.serverEnvironment.changeOpenBotBotMemory,
        permissionAtom: () => allowed,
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

  it("reviews a ZIP before creating copies and omits channels with no selected bot", async () => {
    const bot = {
      name: "Dana",
      key: "dana",
      title: "",
      description: "Read notes.",
      skillCount: 1,
      fileCount: 0,
      fileBytes: 0,
      memoryCount: 1,
      routineCount: 0,
      nameExists: true,
    };
    const preview = {
      _tag: "preview",
      sourceApp: "Grok",
      token: "review",
      exportedAt: null,
      warnings: [],
      agents: [bot, { ...bot, key: "eli", name: "Eli", nameExists: false }],
      channels: [
        {
          key: "weekly",
          name: "Weekly",
          title: "",
          memberKeys: ["eli"],
          leadKey: "eli",
          memoryCount: 0,
          routineCount: 0,
        },
      ],
    };
    state.archive
      .mockReset()
      .mockReturnValueOnce(Effect.succeed({ _tag: "opened", uploadId: "zip" }))
      .mockReturnValueOnce(Effect.succeed({ _tag: "received", received: 3 }))
      .mockReturnValueOnce(Effect.succeed(preview))
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "imported",
          agents: [{ id: "new", name: "Dana" }],
          channels: [],
          skipped: [],
          skippedChannels: [],
          warnings: [],
        }),
      );
    await using screen = await render(<BotsSettingsPanel />);
    const input = document.querySelector<HTMLInputElement>('input[accept=".zip,application/zip"]')!;
    await userEvent.upload(input, new File(["zip"], "team.zip", { type: "application/zip" }));
    const eli = screen.getByRole("checkbox", { name: "Eli" });
    await expect.element(eli).toBeChecked();
    await userEvent.click(eli);
    await expect.element(screen.getByRole("checkbox", { name: "Weekly" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Import", exact: true }));
    expect(state.archive).toHaveBeenCalledTimes(3);
    await userEvent.click(screen.getByRole("button", { name: "Import copies" }));
    await expect.element(screen.getByText("Imported · Dana")).toBeVisible();
    expect(state.archive.mock.calls[3]?.[1]).toMatchObject({
      environmentId,
      input: { _tag: "apply", token: "review", keys: ["dana"], channelKeys: [] },
    });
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
