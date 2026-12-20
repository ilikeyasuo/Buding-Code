import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { type OpenBotEnvironment, useOpenBotEnvironments } from "../../state/botProjects";
import { readLocalApi } from "../../localApi";
import { useQuietThreadShells } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import { openBotDialog } from "../BotDialog";
import { SidebarProvider } from "../ui/sidebar";
import {
  botItemKey,
  channelItemKey,
  resetBotsSidebarStore,
  useBotsSidebarStore,
} from "./botsSidebarStore";
import { BotsSidebar, useSidebarSection } from "./SidebarBots";
import {
  closeOpenBotWorkspaceModal,
  OpenBotWorkspaceModalsHost,
} from "./OpenBotWorkspaceModalsHost";

const laptop = EnvironmentId.make("laptop");
const vps = EnvironmentId.make("vps");
const bot = (id: string, name: string, title: string): OpenBotBot => ({
  id,
  name,
  title,
  projectId: ProjectId.make(`project-${id}`),
  workspacePath: `/state/bots/${id}`,
  modelSelection: null,
  runtimeMode: "full-access",
  backupModels: null,
  avatarUrl: null,
  avatarHue: null,
});
const dana = bot("dana", "Dana", "Designer");
const otto = bot("otto", "Otto", "Ops");
const environment = (
  environmentId: EnvironmentId,
  label: string,
  bots: ReadonlyArray<OpenBotBot>,
  channels: ReadonlyArray<OpenBotChannelSummary> = [],
): OpenBotEnvironment => ({
  environmentId,
  label,
  unreadMarkers: [],
  layout: { revision: 0, sections: [], order: [], agentAssignments: {}, agentOrder: [] },
  canEditLayout: true,
  bots: AsyncResult.success({ bots, removed: [] }),
  channels: AsyncResult.success({ channels }),
});
const channel = (
  id: string,
  name: string,
  at: string,
  extra: Partial<OpenBotChannelSummary> = {},
): OpenBotChannelSummary => ({
  id,
  name,
  title: "",
  instructions: "",
  members: [{ agentId: dana.id }, { agentId: otto.id }],
  leadAgentId: dana.id,
  archived: false,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  unreadCount: 0,
  activeTasks: 0,
  lastMessage: { authorName: "Dana", text: `last in ${name}`, at },
  ...extra,
});
const dm = (id: string, projectId: ProjectId, title: string, updatedAt: string) =>
  makeThreadFixture({
    environmentId: laptop,
    id: ThreadId.make(id),
    projectId,
    title,
    updatedAt,
  });

const visibility = vi.hoisted(() => ({
  read: vi.fn(),
  layout: vi.fn(),
  dashboard: vi.fn(),
  workflow: vi.fn(),
  routine: vi.fn(),
  run: vi.fn(),
  mute: vi.fn(),
  admin: true,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  const base = { agentId: "dana", cols: 1, rows: 1, updatedAt: "2026-12-01T00:00:00.000Z" };
  const at = minuteTick.getSnapshot() + ":00.000Z";
  const routine = {
    id: "brief",
    name: "Daily brief",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily" as const, time: "09:00" },
  };
  const calendar = Atom.make(
    AsyncResult.success({
      routines: [{ ...routine, owner: { kind: "channel" as const, channelId: "design" } }],
      runs: [{ id: "run", routineId: "brief", at, status: "failed" as const }],
    }),
  );
  const routines = Atom.make(
    AsyncResult.success({
      timezone: "UTC",
      routines: [
        {
          ...routine,
          channelId: "design",
          instruction: "Read the queue.",
          createdAt: at,
          updatedAt: at,
          trigger: {
            id: "tr",
            routineId: "brief",
            nextRunAt: at,
            schedule: routine.schedule,
            createdAt: at,
            updatedAt: at,
          },
        },
      ],
    }),
  );
  const flow = { id: "release", title: "Release notes", updatedAt: at, steps: 2, lastRun: null };
  const catalog = Atom.make(
    AsyncResult.success({
      items: [flow],
      folders: { revision: 1, folders: [], placement: {} },
      notice: null,
    }),
  );
  const detail = Atom.make(
    AsyncResult.success({
      summary: flow,
      revision: 2,
      triggers: [],
      versions: [],
      graph: {
        nodes: [
          {
            id: "input",
            kind: "prompt",
            at: { x: 0, y: 0 },
            fields: { text: "Draft announcement" },
          },
          {
            id: "ask",
            kind: "approval",
            at: { x: 336, y: 0 },
            fields: { question: "Publish the release?" },
          },
        ],
        edges: [{ id: "edge", from: "input", to: "ask", type: "text" }],
        strokes: [],
      },
    } as const),
  );
  const runs = Atom.make(AsyncResult.success({ runs: [], soloSteps: [], nextBefore: null }));
  const dashboard = Atom.make(
    AsyncResult.success({
      revision: 1,
      cards: [
        {
          ...base,
          id: "a",
          title: "Orders",
          body: { kind: "stat" as const, value: "42", caption: "Completed" },
        },
        {
          ...base,
          id: "b",
          title: "Activity",
          cols: 2,
          rows: 2,
          body: { kind: "chart" as const, source: "type: bar\nDay,Orders\nMon,4\nTue,8" },
        },
      ],
    }),
  );
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      changeOpenBotUnread: {
        ...actual.serverEnvironment.changeOpenBotUnread,
        run: visibility.read,
        permissionAtom: () => allowed,
      },
      openbotRoutineCalendar: () => calendar,
      openbotChannelRoutinesLive: () => routines,
      changeOpenBotChannelRoutine: {
        ...actual.serverEnvironment.changeOpenBotChannelRoutine,
        run: visibility.routine,
        permissionAtom: () => allowed,
      },
      openbotWorkflows: () => catalog,
      openbotWorkflowDetail: () => detail,
      openbotWorkflowRuns: () => runs,
      openbotWorkflowAction: {
        ...actual.serverEnvironment.openbotWorkflowAction,
        run: (ctx: unknown, args: { readonly input?: { readonly _tag?: string } }) =>
          args?.input?._tag === "setSpot"
            ? Effect.succeed({ _tag: "done" })
            : visibility.workflow(ctx, args),
        permissionAtom: () => allowed,
      },
      openbotDashboard: () => dashboard,
      changeOpenBotDashboard: {
        ...actual.serverEnvironment.changeOpenBotDashboard,
        run: visibility.dashboard,
        permissionAtom: () => allowed,
      },
      changeOpenBotSidebar: {
        ...actual.serverEnvironment.changeOpenBotSidebar,
        run: visibility.layout,
        permissionAtom: () => allowed,
      },
      setOpenBotBotMuted: {
        ...actual.serverEnvironment.setOpenBotBotMuted,
        run: visibility.mute,
        permissionAtom: () => allowed,
      },
      setOpenBotBotHidden: {
        ...actual.serverEnvironment.setOpenBotBotHidden,
        permissionAtom: () => (visibility.admin ? allowed : denied),
        run: visibility.run,
      },
    },
  };
});
vi.mock("../../state/botProjects", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../BotDialog", () => ({ openBotDialog: vi.fn(), useRemoveBot: () => vi.fn() }));
vi.mock("../../localApi", { spy: true });

const sidebar = () => (
  <SidebarProvider>
    <div className="relative flex min-h-0 flex-1 flex-col">
      <BotsSidebar />
    </div>
    <OpenBotWorkspaceModalsHost />
  </SidebarProvider>
);
const renderSidebar = async () => {
  closeOpenBotWorkspaceModal();
  const screen = await render(sidebar());
  onTestFinished(() => closeOpenBotWorkspaceModal());
  return screen;
};

describe("BotsSidebar", () => {
  it("opens the channel that owns a calendar run and edits it on the correct server", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [dana], [channel("design", "design", "2026-12-01T00:00:00Z")]),
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    visibility.routine.mockReturnValue(Effect.void);
    await using screen = await renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Workspace tools", exact: true }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Schedule", exact: true }));
    await userEvent.click(browserPage.getByRole("button", { name: "Month", exact: true }));
    const mobileWidth = window.innerWidth;
    const mobileHeight = window.innerHeight;
    await browserPage.viewport(1280, 850);
    onTestFinished(() => browserPage.viewport(mobileWidth, mobileHeight));
    const work = browserPage.getByRole("button", { name: /#design · Daily brief · Failed/ });
    await expect.element(work).toBeVisible();
    await userEvent.click(work);
    const input = browserPage.getByRole("textbox", { name: "Routine name" });
    await expect.element(input).toHaveValue("Daily brief");
    await userEvent.fill(input, "Daily report");
    await userEvent.click(browserPage.getByRole("button", { name: "Save routine" }));
    await vi.waitFor(() =>
      expect(visibility.routine.mock.calls[0]?.[1]).toMatchObject({
        environmentId: laptop,
        input: {
          channelId: "design",
          change: { _tag: "update", routineId: "brief", name: "Daily report" },
        },
      }),
    );
  });
  it("keeps a conflicted workflow edit on its host and only runs after a successful save", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([environment(laptop, "Laptop", [dana])]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    visibility.workflow
      .mockReset()
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "conflict",
          revision: 3,
          graph: { nodes: [], edges: [], strokes: [] },
        }),
      )
      .mockReturnValueOnce(Effect.succeed({ _tag: "saved", revision: 4 }))
      .mockReturnValue(Effect.succeed({ _tag: "done" }));
    await using screen = await renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Workspace tools", exact: true }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Workflows", exact: true }));
    await userEvent.click(browserPage.getByRole("button", { name: /Release notes/ }));
    await userEvent.click(browserPage.getByRole("button", { name: "Approval", exact: true }));
    const question = browserPage.getByRole("textbox", { name: "Question", exact: true });
    await userEvent.fill(question, "Ready to publish?");
    await userEvent.click(browserPage.getByRole("button", { name: "Add step" }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Output", exact: true }));
    await expect
      .element(browserPage.getByRole("button", { name: "Output", exact: true }))
      .toBeVisible();
    await userEvent.click(browserPage.getByRole("button", { name: "Undo" }));
    await userEvent.click(browserPage.getByRole("button", { name: "Approval", exact: true }));
    const run = browserPage.getByRole("button", { name: "Run", exact: true });
    await userEvent.click(run);
    await expect
      .element(
        browserPage.getByText("Another device saved this workflow. Your edits are still here."),
      )
      .toBeVisible();
    await expect.element(question).toHaveValue("Ready to publish?");
    await expect.element(run).toBeDisabled();
    expect(visibility.workflow).toHaveBeenCalledTimes(1);
    await userEvent.click(browserPage.getByRole("button", { name: "Overwrite" }));
    await userEvent.click(run);
    await vi.waitFor(() =>
      expect(visibility.workflow.mock.calls.map(([, args]) => args)).toMatchObject([
        {
          environmentId: laptop,
          input: {
            _tag: "save",
            workflowId: "release",
            baseRevision: 2,
            graph: { nodes: [{ id: "input" }, { fields: { question: "Ready to publish?" } }] },
          },
        },
        { environmentId: laptop, input: { _tag: "save", workflowId: "release", baseRevision: 3 } },
        { environmentId: laptop, input: { _tag: "start", workflowId: "release" } },
      ]),
    );
  });
  it("edits the correct host dashboard and drafts an update for the card owner", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([environment(laptop, "Laptop", [dana])]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const start = vi.fn().mockResolvedValue(null);
    vi.mocked(useNewThreadHandler).mockReturnValue(start);
    visibility.dashboard.mockReturnValue(Effect.succeed({ revision: 2, cards: [] }));
    await using screen = await renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: "Workspace tools" }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Dashboard" }));
    await expect.element(browserPage.getByText("Completed", { exact: true })).toBeVisible();
    await expect
      .element(browserPage.getByTitle("Activity", { exact: true }))
      .toHaveAttribute("sandbox", "allow-scripts");
    const menu = browserPage.getByRole("button", { name: "Orders", exact: true });
    await userEvent.click(menu);
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Move down" }));
    expect(visibility.dashboard.mock.calls[0]?.[1]).toEqual({
      environmentId: laptop,
      input: { type: "move", cardId: "a", beforeCardId: null },
    });
    await userEvent.click(menu);
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Ask bot to update" }));
    expect(start).toHaveBeenCalledWith(scopeProjectRef(laptop, dana.projectId), {
      prompt: expect.stringContaining("Orders"),
    });
  });
  it("opens a bot's latest DM, or starts one when it has none", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [dana, otto]),
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      dm("dm-old", dana.projectId, "Old idea", "2026-12-01T00:00:00.000Z"),
      dm("dm-new", dana.projectId, "Logo ideas", "2026-12-09T00:00:00.000Z"),
      // Her thread in a channel is the channel's work, not a DM, though it is newer.
      dm("openbot:5f2c8e", dana.projectId, "Dana · #design", "2026-12-10T00:00:00.000Z"),
      dm("other-1", ProjectId.make("app"), "Fix login", "2026-12-10T00:00:00.000Z"),
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useNewThreadHandler).mockReturnValue(startThread);
    await using screen = await renderSidebar();

    const botsToggle = screen.getByRole("button", { name: /Bots\s*2/ });
    await expect.element(botsToggle).toBeVisible();
    await expect.element(botsToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Designer").query()).toBeNull();

    await userEvent.click(botsToggle);
    await expect.element(botsToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Designer")).toBeVisible();
    // Latest DM shows as the bot's preview; its DM sub-list stays hidden until the bot is open.
    expect(screen.getByRole("link", { name: "Logo ideas" }).query()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }));
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/laptop/dm-new");

    await userEvent.click(screen.getByRole("button", { name: /^Otto/ }));
    expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(laptop, otto.projectId));
  });

  it("opens a pending request before the latest DM and never offers channel work", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([environment(laptop, "Laptop", [dana])]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      {
        ...dm("question", dana.projectId, "Question", "2026-12-01T00:00:00.000Z"),
        hasPendingUserInput: true,
      },
      dm("latest", dana.projectId, "Other DM", "2026-12-02T00:00:00.000Z"),
      {
        ...dm("openbot:work", dana.projectId, "Channel task", "2026-12-03T00:00:00.000Z"),
        hasPendingApprovals: true,
      },
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    await using screen = await renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: /Bots\s*1/ }));
    await userEvent.click(screen.getByRole("button", { name: "Threads with Dana" }));
    await expect.element(screen.getByRole("link", { name: "Other DM" })).toBeVisible();
    expect(screen.getByText("Channel task").query()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/laptop/question"));
  });

  it("lists the open bot's DMs under it", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([environment(laptop, "Laptop", [dana])]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      dm("dm-1", dana.projectId, "Logo ideas", "2026-12-09T00:00:00.000Z"),
      dm("other-1", ProjectId.make("app"), "Fix login", "2026-12-10T00:00:00.000Z"),
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: { environmentId: laptop, threadId: ThreadId.make("dm-1") },
    });
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useNewThreadHandler).mockReturnValue(startThread);
    await using screen = await renderSidebar();

    await userEvent.click(screen.getByRole("button", { name: /Bots\s*1/ }));
    await expect.element(screen.getByRole("link", { name: "Logo ideas" })).toBeVisible();
    expect(screen.getByText("Fix login").query()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "New message to Dana" }));
    expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(laptop, dana.projectId));
  });

  it("filters by environment and creates bots in the one picked", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [dana]),
      environment(vps, "VPS", [otto]),
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    await using screen = await renderSidebar();

    await userEvent.click(screen.getByRole("button", { name: /Bots\s*2/ }));
    await expect.element(screen.getByText("Designer")).toBeVisible();
    await expect.element(screen.getByText("Ops")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "VPS" }));
    expect(screen.getByText("Designer").query()).toBeNull();
    await expect.element(screen.getByText("Ops")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "New" }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: "New bot" }));
    expect(openBotDialog).toHaveBeenCalledExactlyOnceWith({
      kind: "create",
      environmentId: vps,
    });
  });

  it("right-clicking a bot opens its menu", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([environment(laptop, "Laptop", [dana])]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const show = vi.fn().mockResolvedValue("edit");
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as never);
    vi.mocked(openBotDialog).mockClear();
    await using screen = await renderSidebar();

    await userEvent.click(screen.getByRole("button", { name: /Bots\s*1/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }), { button: "right" });
    await vi.waitFor(() =>
      expect(openBotDialog).toHaveBeenCalledExactlyOnceWith({
        kind: "edit",
        environmentId: laptop,
        bot: dana,
      }),
    );
    expect(show.mock.calls[0]![0].map((item: { id: string }) => item.id)).toEqual([
      "message",
      "pin",
      "mute",
      "edit",
      "memories",
      "duplicate",
      "copy-path",
      "settings",
      "hide",
      "remove",
    ]);
  });

  it("marks the latest DM unread and clears only the marker delivered by the host", async () => {
    const current = environment(laptop, "Laptop", [dana]);
    const latest = dm("direct-chat", dana.projectId, "Direct chat", "2026-12-13T00:00:00.000Z");
    const ref = { botId: dana.id, threadId: latest.id };
    vi.mocked(useOpenBotEnvironments).mockReturnValue([current]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      latest,
      dm("openbot:123", dana.projectId, "Work", "2026-12-14T00:00:00.000Z"),
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    visibility.read.mockReset().mockReturnValue(Effect.succeed(ref));
    const show = vi.fn().mockResolvedValueOnce("mark-unread").mockResolvedValueOnce("mark-read");
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as never);
    await using screen = await renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: /Bots\s*1/ }));
    const card = screen.getByRole("button", { name: /^Dana/ });
    await userEvent.click(card, { button: "right" });
    await vi.waitFor(() =>
      expect(visibility.read.mock.calls[0]?.[1]).toEqual({
        environmentId: laptop,
        input: { ...ref, _tag: "unread" },
      }),
    );
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      { ...current, unreadMarkers: [{ ...ref, messageId: MessageId.make("answer"), token: "v1" }] },
    ]);
    await screen.rerender(sidebar());
    await userEvent.click(card, { button: "right" });
    await vi.waitFor(() =>
      expect(visibility.read.mock.calls[1]?.[1]).toEqual({
        environmentId: laptop,
        input: {
          ...ref,
          _tag: "read",
          token: "v1",
          lastReadMessageId: MessageId.make("answer"),
        },
      }),
    );
  });

  it("lets a member mute a bot without changing host visibility", async () => {
    visibility.admin = false;
    onTestFinished(() => {
      visibility.admin = true;
    });
    visibility.mute.mockReset().mockReturnValue(Effect.succeed({ botId: dana.id }));
    vi.mocked(useOpenBotEnvironments).mockReturnValue([environment(laptop, "Laptop", [dana])]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const show = vi.fn().mockResolvedValueOnce("mute").mockResolvedValueOnce("unmute");
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as never);
    await using screen = await renderSidebar();
    await userEvent.click(screen.getByRole("button", { name: /Bots\s*1/ }));
    const open = () =>
      userEvent.click(screen.getByRole("button", { name: /^Dana/ }), { button: "right" });
    await open();
    await vi.waitFor(() => expect(visibility.mute).toHaveBeenCalledTimes(1));
    expect(show.mock.calls[0]![0].map((item: { id: string }) => item.id)).not.toContain("hide");
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [{ ...dana, notificationLevel: "nothing" }]),
    ]);
    await screen.rerender(sidebar());
    await open();
    await vi.waitFor(() => expect(visibility.mute).toHaveBeenCalledTimes(2));
    expect(show.mock.calls[1]![0].map((item: { id: string }) => item.id)).toContain("unmute");
    expect(visibility.mute.mock.calls.map((call) => call[1])).toEqual([
      { environmentId: laptop, input: { botId: dana.id, muted: true } },
      { environmentId: laptop, input: { botId: dana.id, muted: false } },
    ]);
  });

  it("syncs each host's pin order without reordering another host", () => {
    const a = botItemKey(laptop, "a"),
      b = channelItemKey(laptop, "b"),
      c = botItemKey(vps, "a");
    useBotsSidebarStore.setState({ pinnedKeys: [a, c, b], folderPinnedKeys: [c] });
    useBotsSidebarStore.getState().syncPins(laptop, {
      updatedAt: "2026-12-13T01:00:00Z",
      items: [
        { kind: "channel", id: "b" },
        { kind: "agent", id: "a" },
      ],
      folderItems: [],
    });
    expect(useBotsSidebarStore.getState().pinnedKeys).toEqual([b, c, a]);
    expect(useBotsSidebarStore.getState().folderPinnedKeys).toEqual([c]);
  });
  it("keeps pins and unread marks on other servers when a channel disappears", async () => {
    resetBotsSidebarStore();
    using _sidebar = { [Symbol.dispose]: resetBotsSidebarStore };
    const store = useBotsSidebarStore.getState();
    const folder = store.createFolder("Design");
    const deleted = channelItemKey(laptop, "gone");
    const archived = channelItemKey(laptop, "old");
    const remote = channelItemKey(vps, "gone");
    const bot = botItemKey(laptop, dana.id);
    for (const key of [deleted, archived, remote, bot]) {
      store.assignItem(key, folder);
      store.markUnread(key);
      store.togglePin(key, "global");
      store.togglePin(key, "folder");
    }
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(
        laptop,
        "Laptop",
        [dana],
        [channel("old", "Archived", "2026-12-02T00:00:00.000Z", { archived: true })],
      ),
      { ...environment(vps, "VPS", []), channels: AsyncResult.initial() },
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    function Sidebar() {
      useSidebarSection();
      return (
        <SidebarProvider>
          <BotsSidebar />
        </SidebarProvider>
      );
    }
    await using screen = await render(<Sidebar />);
    const expected = [archived, remote, bot];
    await vi.waitFor(() => expect(useBotsSidebarStore.getState().pinnedKeys).toEqual(expected));
    const current = useBotsSidebarStore.getState();
    expect(current.folderPinnedKeys).toEqual(expected);
    expect(Object.keys(current.assignments)).toEqual(expected);
    expect(current.unreadKeys).toEqual(expected);
    await userEvent.click(screen.getByRole("button", { name: "Laptop" }));
    await userEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
    expect(useBotsSidebarStore.getState().unreadKeys).toEqual([archived, remote]);
  });

  it("lists channels by latest activity and folds deleted ones away", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(
        laptop,
        "Laptop",
        [dana, otto],
        [
          channel("launch", "Launch", "2026-12-08T00:00:00.000Z"),
          channel("support", "Support", "2026-12-09T00:00:00.000Z", {
            unreadCount: 3,
            activeTasks: 1,
          }),
          channel("old", "Old plans", "2026-12-02T00:00:00.000Z", { archived: true }),
        ],
      ),
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    await using screen = await renderSidebar();

    const rows = screen.getByRole("button", { name: /^(Launch|Support)/ });
    await expect.element(rows.first()).toHaveAccessibleName(/^Support/);
    await expect.element(screen.getByText("Working · Dana: last in Support")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Channels\s*2/ })).toBeVisible();
    expect(screen.getByText("Old plans").query()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /Deleted channels\s*1/ }));
    await expect.element(screen.getByText("Old plans")).toBeVisible();

    await userEvent.click(rows.first());
    await expect
      .poll(() => screen.router?.state.location.pathname)
      .toBe("/channels/laptop/support");
  });

  it("scopes nested folders and mixed chat moves to the selected host", async () => {
    resetBotsSidebarStore();
    using _sidebar = { [Symbol.dispose]: resetBotsSidebarStore };
    const layout = {
      revision: 1,
      order: ["parent", "child"],
      sections: [
        { id: "parent", name: "Team" },
        { id: "child", parentId: "parent", name: "Core" },
      ],
      agentAssignments: { [dana.id]: "child", launch: "child" },
      agentOrder: ["launch", dana.id],
    };
    const launch = channel("launch", "Launch", "2026-12-08T00:00:00.000Z");
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      { ...environment(laptop, "Laptop", [dana], [launch]), layout },
      {
        ...environment(vps, "VPS", [otto]),
        layout: { ...layout, agentAssignments: { [otto.id]: "child" } },
      },
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const show = vi.fn().mockResolvedValueOnce("chat-up");
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as never);
    visibility.layout.mockReset().mockReturnValue(Effect.succeed(layout));
    await using screen = await renderSidebar();
    const parent = screen.getByRole("button", { name: /Team.*Laptop/ });
    await userEvent.click(parent);
    expect(screen.getByRole("button", { name: /^Dana/ }).query()).toBeNull();
    expect(screen.getByRole("button", { name: /^Launch/ }).query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: /^Otto/ })).toBeVisible();
    await userEvent.click(parent);
    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }), { button: "right" });
    await vi.waitFor(() =>
      expect(visibility.layout.mock.calls[0]?.[1]).toEqual({
        environmentId: laptop,
        input: {
          type: "move-agent",
          agentId: dana.id,
          sectionId: "child",
          beforeAgentId: "launch",
        },
      }),
    );

    const source = screen.getByRole("button", { name: /^Dana/ }).element().closest("li")!;
    const drop = (target: Element) => {
      const dataTransfer = new DataTransfer();
      const { top, height } = target.getBoundingClientRect();
      const event = (type: string) =>
        new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer,
          clientY: top + height / 2,
        });
      source.dispatchEvent(event("dragstart"));
      target.dispatchEvent(event("dragover"));
      target.dispatchEvent(event("drop"));
      source.dispatchEvent(event("dragend"));
    };
    drop(screen.getByRole("button", { name: /Team.*VPS/ }).element());
    drop(parent.element());
    await vi.waitFor(() =>
      expect(visibility.layout.mock.calls[1]?.[1]).toEqual({
        environmentId: laptop,
        input: { type: "move-agent", agentId: dana.id, sectionId: "parent", beforeAgentId: null },
      }),
    );
    expect(visibility.layout).toHaveBeenCalledTimes(2);
  });

  it("creates folders, filters unread and working chats, and hides/restores bots", async () => {
    resetBotsSidebarStore();
    using _sidebar = { [Symbol.dispose]: resetBotsSidebarStore };
    const current = environment(
      laptop,
      "Laptop",
      [dana, otto],
      [
        channel("launch", "Launch", "2026-12-08T00:00:00.000Z"),
        channel("support", "Support", "2026-12-09T00:00:00.000Z", {
          unreadCount: 2,
          activeTasks: 1,
        }),
      ],
    );
    vi.mocked(useOpenBotEnvironments).mockReturnValue([current]);
    vi.mocked(useQuietThreadShells).mockReturnValue([]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const show = vi.fn().mockResolvedValueOnce("hide").mockResolvedValueOnce("unhide");
    vi.mocked(readLocalApi).mockReturnValue({ contextMenu: { show } } as never);
    await using screen = await renderSidebar();

    const layout = {
      revision: 1,
      sections: [{ id: "core", name: "Core team" }],
      order: ["core"],
      agentAssignments: {},
      agentOrder: [],
    };
    visibility.layout.mockReset().mockReturnValue(Effect.succeed(layout));
    // Create a sidebar folder via New menu.
    await userEvent.click(screen.getByRole("button", { name: "New" }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: "New folder" }));
    await userEvent.type(browserPage.getByRole("textbox", { name: "Folder name" }), "Core team");
    await userEvent.click(browserPage.getByRole("button", { name: "Create" }));
    expect(visibility.layout.mock.calls[0]?.[1]).toEqual({
      environmentId: laptop,
      input: { type: "create", name: "Core team" },
    });
    vi.mocked(useOpenBotEnvironments).mockReturnValue([{ ...current, layout }]);
    await screen.rerender(sidebar());
    await expect.element(screen.getByRole("button", { name: /Core team\s*0/ })).toBeVisible();

    // Filter to Working chats: only Support stays visible.
    await userEvent.click(screen.getByRole("button", { name: "Filter chats" }));
    await userEvent.click(browserPage.getByRole("menuitemcheckbox", { name: "Working" }));
    await expect.element(screen.getByRole("button", { name: /^Support/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Launch/ }).query()).toBeNull();
    await userEvent.click(browserPage.getByRole("menuitem", { name: "Clear filters" }));
    await expect.element(screen.getByRole("button", { name: /^Launch/ })).toBeVisible();

    const hidden = { ...dana, hiddenAt: "2026-12-13T00:00:00.000Z" };
    visibility.run
      .mockReset()
      .mockReturnValueOnce(Effect.succeed(hidden))
      .mockReturnValueOnce(Effect.succeed(dana));
    await userEvent.click(screen.getByRole("button", { name: /Bots\s*2/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }), { button: "right" });
    await vi.waitFor(() => expect(visibility.run).toHaveBeenCalledTimes(1));
    expect(visibility.run.mock.calls[0]?.[1]).toEqual({
      environmentId: laptop,
      input: { botId: dana.id, hidden: true },
    });
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [hidden, otto]),
    ]);
    await screen.rerender(sidebar());
    await expect.element(screen.getByRole("button", { name: /Hidden\s*\(1\)/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Hidden\s*\(1\)/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }), { button: "right" });
    await vi.waitFor(() => expect(visibility.run).toHaveBeenCalledTimes(2));
    expect(visibility.run.mock.calls[1]?.[1]).toEqual({
      environmentId: laptop,
      input: { botId: dana.id, hidden: false },
    });
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [{ ...dana, hiddenAt: null }, otto]),
    ]);
    await screen.rerender(sidebar());
    expect(screen.getByRole("button", { name: /Hidden/ }).query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: /^Dana/ })).toBeVisible();
  });
});
