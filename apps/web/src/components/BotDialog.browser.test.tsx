import { EnvironmentId, MessageId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type OpenBotBot, OpenBotBotError } from "@t3tools/contracts/openbot";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { openBotMarketLink } from "@t3tools/shared/openbotLinks";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { assert, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { createWebHistory } from "../lib/webHistory";
import { BotDialogHost, openBotDialog } from "./BotDialog";
import { ChannelRoutines } from "./channels/ChannelRoutines";
import { BotMarketplace } from "./settings/BotMarketplace";
import { BotRoutineFeed } from "./settings/BotRoutineFeed";
import { BotSharedTables } from "./settings/BotSharedTables";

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
  marketplace: vi.fn(),
  create: vi.fn(),
  generate: vi.fn(),
  update: vi.fn(),
  folder: vi.fn(),
  routine: vi.fn(),
  webhook: vi.fn(),
  automation: vi.fn(),
  preview: vi.fn(),
  skill: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));

vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const canChangeFolders = Atom.make(true);
  const feed = Atom.make(() =>
    AsyncResult.success({ url: "http://127.0.0.1:54321/routines/test.ics" }),
  );
  const stamp = "2026-12-01T00:00:00.000Z";
  const timestamps = { createdAt: stamp, updatedAt: stamp };
  const routines = Atom.make(() =>
    AsyncResult.success({
      timezone: "UTC",
      allowAutomation: true,
      routines: [
        {
          ...timestamps,
          id: "morning",
          botId: dana.id,
          name: "Morning",
          instruction: "Check for news.",
          active: true,
          timezone: "UTC",
          checkScript: "daily",
          runIn: "chat" as const,
          trigger: {
            ...timestamps,
            id: "trigger",
            routineId: "morning",
            nextRunAt: "2026-12-02T09:00:00.000Z",
            schedule: { kind: "daily" as const, time: "09:00" },
          },
        },
      ],
    }),
  );
  const hooks = Atom.make(() =>
    AsyncResult.success({
      enabled: true,
      domain: null,
      routines: [
        {
          id: "deployed",
          name: "Deploy",
          instruction: "Check the release",
          active: true,
          timezone: "UTC",
          url: "https://hooks.example.com/v1/webhooks/test",
          trigger: { kind: "webhook" as const, eventType: "push", filters: [] },
        },
      ],
    }),
  );
  const tables = Atom.make(() =>
    AsyncResult.success([{ name: "orders", ownerAgentId: dana.id, rowCount: 3 }]),
  );
  const bots = Atom.make(() => AsyncResult.success({ bots: [dana], removed: [] }));
  const skills = Atom.make(() => AsyncResult.success({ skills: [], suggestions: [] }));
  const folderList = Atom.make(() =>
    AsyncResult.success({
      folders: [{ path: "/work/lost", found: false }],
    }),
  );
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      openBotMarketplace: {
        ...actual.serverEnvironment.openBotMarketplace,
        permissionAtom: () => canChangeFolders,
        run: state.marketplace,
      },
      openbotBotsLive: () => bots,
      openbotChannelRoutinesLive: () => routines,
      openbotWebhooks: () => hooks,
      changeOpenBotWebhook: {
        ...actual.serverEnvironment.changeOpenBotWebhook,
        permissionAtom: () => canChangeFolders,
        run: state.webhook,
      },
      openbotRoutineAutomation: {
        ...actual.serverEnvironment.openbotRoutineAutomation,
        permissionAtom: () => canChangeFolders,
        run: state.automation,
      },
      changeOpenBotChannelRoutine: {
        ...actual.serverEnvironment.changeOpenBotChannelRoutine,
        permissionAtom: () => canChangeFolders,
        run: state.routine,
      },
      openbotRoutineFeed: () => feed,
      changeOpenBotRoutineFeed: {
        ...actual.serverEnvironment.changeOpenBotRoutineFeed,
        permissionAtom: () => canChangeFolders,
      },
      openbotSharedTables: () => tables,
      openbotSkillsLive: (() => skills) as never,
      previewOpenBotGithubSkills: {
        ...actual.serverEnvironment.previewOpenBotGithubSkills,
        run: state.preview,
      },
      changeOpenBotSkill: {
        ...actual.serverEnvironment.changeOpenBotSkill,
        permissionAtom: () => canChangeFolders,
        run: state.skill,
      },
      openbotChannelFolders: (() => folderList) as never,
      changeOpenBotChannelFolder: {
        ...actual.serverEnvironment.changeOpenBotChannelFolder,
        permissionAtom: () => canChangeFolders,
        run: state.folder,
      },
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
  it("installs a reviewed OpenBot template with the selected provider only after confirmation", async () => {
    const link = "https://openbot.run/agents/AAAAAAAAAAAAAAAAAAAAAA";
    const id = "A".repeat(22);
    const updatedAt = "2026-01-02T00:00:00Z";
    state.marketplace
      .mockReset()
      .mockReturnValueOnce(Effect.succeed({ _tag: "account", email: "author@example.org" }))
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "template",
          id,
          updatedAt,
          name: "Reporter",
          title: "Writer",
          creatorName: "Dana",
          description: "Prepare a summary.",
          skills: [],
          routines: [
            {
              name: "News",
              active: true,
              instruction: "Read the news.",
              schedule: { kind: "daily", time: "09:00" },
            },
          ],
        }),
      )
      .mockReturnValueOnce(Effect.succeed({ _tag: "installed", botId: "bot-reporter" }));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "create", environmentId });
    await userEvent.click(screen.getByRole("radio", { name: "Claude" }));
    await userEvent.click(screen.getByRole("button", { name: "OpenBot marketplace" }));
    await userEvent.fill(screen.getByPlaceholder("OpenBot template link"), link);
    await userEvent.click(screen.getByRole("button", { name: "Preview", exact: true }));
    await expect.element(screen.getByText("Read the news.")).toBeVisible();
    expect(state.marketplace).toHaveBeenCalledTimes(2);
    expect(state.marketplace.mock.calls[1]?.[1].input).toEqual({ _tag: "template", link });
    await userEvent.click(screen.getByRole("button", { name: "Install", exact: true }));
    expect(state.marketplace.mock.calls[2]?.[1].input).toMatchObject({
      _tag: "installTemplate",
      templateId: id,
      expectedUpdatedAt: updatedAt,
      modelSelection: { instanceId: "claudeAgent" },
    });
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  });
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

  it("previews a GitHub skill before installing the reviewed revision", async () => {
    const link = "https://github.com/example/team";
    const commit = "a".repeat(40);
    const id = "github:example/team@" + commit + ":";
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana")));
    state.preview.mockReset().mockReturnValue(
      Effect.succeed({
        owner: "example",
        repo: "team",
        commit,
        skills: [
          {
            id,
            name: "review",
            description: "Review notes",
            instructions: "Check the notes first.",
            files: ["SKILL.md"],
          },
        ],
      }),
    );
    state.skill.mockReset().mockReturnValue(Effect.succeed({ botId: dana.id }));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await userEvent.click(screen.getByText("Local skills"));
    await userEvent.fill(screen.getByPlaceholder("GitHub skill URL"), link);
    await userEvent.click(screen.getByRole("button", { name: "Preview", exact: true }));
    await expect.element(screen.getByText("Check the notes first.")).toBeVisible();
    expect(state.skill).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Install", exact: true }));
    expect(state.skill).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId,
      input: { botId: dana.id, change: { _tag: "github", skillId: id } },
    });
  });

  it("keeps a missing folder until a new location is confirmed", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    const path = "/new/location";
    state.folder.mockReset().mockReturnValue(
      Effect.succeed({
        _tag: "replaced",
        path,
        list: { folders: [{ path, found: true }] },
      }),
    );
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await userEvent.click(screen.getByRole("button", { name: /Folders/ }));
    const locate = page.getByRole("button", { name: "Locate folder" });
    await userEvent.click(locate);
    await userEvent.click(
      page.getByRole("dialog", { name: "Locate folder" }).getByRole("button", { name: "Cancel" }),
    );
    await expect.element(page.getByText("/work/lost")).toBeVisible();
    expect(state.folder).not.toHaveBeenCalled();
    await userEvent.click(locate);
    await userEvent.fill(page.getByRole("textbox", { name: "Folder path" }), path);
    await userEvent.click(
      page
        .getByRole("dialog", { name: "Locate folder" })
        .getByRole("button", { name: "Locate folder" }),
    );
    await expect.element(page.getByText(path, { exact: true })).toBeVisible();
    expect(state.folder).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      environmentId,
      input: { botId: dana.id, change: { _tag: "add", path, replace: "/work/lost" } },
    });
  });

  it("grants and removes a host folder for just the edited bot", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    const path = "/work/design";
    state.folder
      .mockReset()
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "added",
          path,
          replaced: [],
          list: { folders: [{ path, found: true }] },
        }),
      )
      .mockReturnValueOnce(Effect.succeed({ _tag: "removed", path, list: { folders: [] } }));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await userEvent.click(screen.getByRole("button", { name: /Folders/ }));
    await userEvent.click(page.getByRole("button", { name: "Add folder…" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Folder path" }), path);
    await userEvent.click(page.getByRole("button", { name: "Add folder" }));
    await expect.element(page.getByText(path, { exact: true })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Remove design" }));
    await expect.element(page.getByText(path, { exact: true })).not.toBeInTheDocument();
    expect(state.folder.mock.calls.map(([, request]) => request)).toEqual([
      { environmentId, input: { botId: dana.id, change: { _tag: "add", path } } },
      { environmentId, input: { botId: dana.id, change: { _tag: "remove", path } } },
    ]);
  });

  it("saves independent concurrency and follow-up choices without changing the bot model", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.update.mockReset().mockReturnValue(Effect.succeed(dana));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await expect.element(screen.getByRole("textbox", { name: "Duties" })).toHaveValue("# Dana\n");
    await userEvent.click(screen.getByText("Workspace only", { exact: true }));
    await expect.element(screen.getByText("Excluded folders", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByText("Queue", { exact: true }));
    await userEvent.click(screen.getByText("2", { exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(state.update).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { botId: dana.id, taskLimit: 2, busyMessageMode: "queue", access: "workspace" },
      }),
    );
  });

  it("previews an incoming skill and installs its displayed version only on the chosen bot", async () => {
    using cleanup = new DisposableStack();
    const { href } = window.location;
    const previous = window.history.state;
    cleanup.defer(() => window.history.replaceState(previous, "", href));
    window.history.replaceState(null, "", "/app?marketplaceSkill=summary&machine=laptop#details");
    const history = createWebHistory();
    cleanup.defer(() => history.destroy());
    expect(history.location.href).toBe("/settings/bots?machine=laptop#details");
    const preview = openBotMarketLink(history.location.state.openBotMarketLink);
    expect(preview).toEqual({
      _tag: "listingLink",
      kind: "skill",
      link: "https://openbot.run/marketplace/skills/summary",
    });
    assert.isNotNull(preview);
    state.marketplace
      .mockReset()
      .mockReturnValueOnce(Effect.succeed({ _tag: "account", email: "author@example.org" }))
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "skill",
          name: "Summarize",
          id: "summary",
          creatorName: "Team",
          version: "2",
          versionId: "v2",
          shareUrl: preview.link,
          description: "Summarize reports.",
          files: [],
          instructions: "Read the file.",
        }),
      )
      .mockReturnValueOnce(Effect.succeed({ _tag: "installed", botId: dana.id }));
    await using screen = await render(
      <BotMarketplace
        environmentId={environmentId}
        botId={null}
        modelSelection={null}
        incoming={{ preview, bots: [dana], autoOpen: true }}
      />,
    );
    await expect.element(screen.getByText("Summarize reports.")).toBeVisible();
    expect(state.marketplace.mock.calls.map(([, request]) => request.input)).toEqual([
      { _tag: "account" },
      preview,
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Install · Dana" }));
    await expect.element(screen.getByText("Installed")).toBeVisible();
    expect(state.marketplace.mock.calls[2]?.[1].input).toEqual({
      _tag: "installSkill",
      skillId: "summary",
      versionId: "v2",
      botId: dana.id,
    });
  });

  it("keeps the chat card scoped to the referenced routine and its live webhook controls", async () => {
    state.webhook.mockReset().mockReturnValue(Effect.succeed({ _tag: "activity", receipts: [] }));
    await using screen = await render(
      <ChannelRoutines
        environmentId={environmentId}
        target={{ botId: dana.id }}
        card={{ messageId: MessageId.make("request"), routineId: "deployed", action: "created" }}
      />,
    );
    await expect.element(screen.getByText("Routine created")).toBeVisible();
    await expect.element(screen.getByText("Morning")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "New routine" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByLabelText("Webhook URL"))
      .toHaveValue("https://hooks.example.com/v1/webhooks/test");
    await expect.element(screen.getByText("Webhook domain")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit Deploy" }));
    await expect.element(screen.getByLabelText("Event type")).toHaveValue("push");
  });

  it("saves typed filters, shows the one-time signing action and sends test events", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.webhook
      .mockReset()
      .mockReturnValueOnce(
        Effect.succeed({ _tag: "saved", routineId: "job", secret: "test-secret-do-not-display" }),
      )
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "tested",
          eventType: "push",
          reason: null,
          status: "started",
          runId: "r1",
        }),
      );
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await userEvent.click(screen.getByRole("button", { name: /^Routines / }));
    await userEvent.click(page.getByRole("button", { name: "New routine" }));
    await userEvent.fill(page.getByLabelText("Routine name"), "Job");
    await userEvent.fill(page.getByLabelText("Instruction"), "Summarize job results");
    await userEvent.click(page.getByRole("button", { name: "Webhook", exact: true }));
    await userEvent.fill(page.getByLabelText("Event type"), "job.completed");
    await userEvent.click(page.getByRole("button", { name: "Add filter" }));
    await userEvent.fill(page.getByLabelText("JSON Pointer"), "bad");
    const create = page.getByRole("button", { name: "Create routine" });
    await expect.element(create).toBeDisabled();
    await userEvent.fill(page.getByLabelText("JSON Pointer"), "/success");
    await userEvent.fill(page.getByLabelText("Expected value"), "true");
    await userEvent.click(create);
    await expect.element(page.getByRole("button", { name: "Copy signing secret" })).toBeVisible();
    await expect.element(page.getByText("test-secret-do-not-display")).not.toBeInTheDocument();
    expect(state.webhook.mock.calls[0]?.[1].input).toMatchObject({
      target: { botId: dana.id },
      change: {
        _tag: "save",
        name: "Job",
        trigger: {
          kind: "webhook",
          eventType: "job.completed",
          filters: [{ pointer: "/success", value: true }],
        },
      },
    });
    await userEvent.click(page.getByText("Webhook settings"));
    await userEvent.click(page.getByRole("button", { name: "Send test event" }));
    await expect.element(page.getByText("Test event started a run.")).toBeVisible();
    expect(state.webhook.mock.calls[1]?.[1].input.change).toEqual({
      _tag: "sendTest",
      routineId: "deployed",
    });
  });

  it("removes a check script and changes the conversation without resetting the schedule", async () => {
    state.read.mockReset().mockReturnValue(Effect.succeed(rules("# Dana\n")));
    state.update.mockClear();
    state.automation.mockReset().mockReturnValue(Effect.succeed(null));
    state.routine.mockReset().mockReturnValue(Effect.void);
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "edit", environmentId, bot: dana });
    await userEvent.click(screen.getByRole("button", { name: /^Routines / }));
    const morning = page.elementLocator(
      page.getByRole("button", { name: "Edit Morning" }).element().closest("li")!,
    );
    await userEvent.click(morning.getByRole("button", { name: "Copy run command" }));
    await userEvent.click(page.getByRole("switch", { name: "Allow local scripts" }));
    await vi.waitFor(() => expect(state.automation).toHaveBeenCalledTimes(2));
    expect(state.automation.mock.calls.map(([, request]) => request.input)).toEqual([
      { _tag: "command", botId: dana.id, routineId: "morning" },
      { _tag: "configure", botId: dana.id, enabled: false },
    ]);
    await userEvent.click(page.getByRole("button", { name: "Edit Morning" }));
    const script = page.getByText("scripts/daily");
    await expect.element(script).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Remove script" }));
    await expect.element(script).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("switch", { name: "Run in a separate thread" }));
    await userEvent.click(page.getByRole("button", { name: "Save routine" }));
    await vi.waitFor(() => expect(state.routine).toHaveBeenCalledTimes(2));
    const changes = state.routine.mock.calls.map(([, request]) => request.input);
    expect(changes[0]).toEqual({
      botId: dana.id,
      change: { _tag: "update", routineId: "morning", checkScript: null },
    });
    expect(changes[1]).toMatchObject({
      botId: dana.id,
      change: { _tag: "update", routineId: "morning", runIn: "thread" },
    });
    expect(changes[1].change).not.toHaveProperty("schedule");
    expect(changes[1].change).not.toHaveProperty("checkScript");
    expect(state.update).not.toHaveBeenCalled();
  });

  it("filters the local calendar link to a single bot without saving changes", async () => {
    state.update.mockClear();
    await using screen = await render(<BotRoutineFeed environmentId={environmentId} />);
    await userEvent.click(screen.getByRole("button", { name: "Calendar feed" }));
    const url = screen.getByRole("textbox", { name: "Feed URL" });
    await expect.element(url).toHaveValue("http://127.0.0.1:54321/routines/test.ics");
    await userEvent.click(screen.getByRole("combobox", { name: "Agent filter" }));
    await userEvent.click(page.getByRole("option", { name: "Dana" }));
    await expect
      .element(url)
      .toHaveValue("http://127.0.0.1:54321/routines/test.ics?agent=bot-dana");
    expect(state.update).not.toHaveBeenCalled();
  });

  it("loads shared tables on demand without submitting the bot form", async () => {
    state.update.mockClear();
    await using screen = await render(<BotSharedTables environmentId={environmentId} />);
    const open = screen.getByRole("button", { name: "Shared tables" });
    await userEvent.click(open);
    await expect.element(screen.getByText("orders", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(/Dana · Rows: 3/)).toBeVisible();
    await userEvent.click(open);
    expect(screen.getByText("orders", { exact: true }).query()).toBeNull();
    expect(state.update).not.toHaveBeenCalled();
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

  it("fills Boss A engineering preset in one click and creates the bot", async () => {
    state.create.mockReset().mockReturnValue(Effect.succeed({ ...dana, name: "Boss A" }));
    await using screen = await render(<BotDialogHost />);
    openBotDialog({ kind: "create", environmentId });

    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await userEvent.click(screen.getByRole("button", { name: "Boss A" }));

    await expect.element(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Boss A");
    await expect
      .element(screen.getByRole("textbox", { name: "Duties (optional)" }))
      .toHaveValue(expect.stringContaining("openbot_create_agent"));

    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await vi.waitFor(() =>
      expect(state.create).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({
          environmentId,
          input: expect.objectContaining({
            name: "Boss A",
            avatarSeed: "role-boss-a",
            avatarHue: 30,
          }),
        }),
      ),
    );
  });
});
