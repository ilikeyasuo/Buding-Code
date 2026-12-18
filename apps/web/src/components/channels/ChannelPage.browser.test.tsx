import {
  EnvironmentId,
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  type OpenBotChannelTask,
  type OpenBotBot,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { previewEnvironment } from "../../state/preview";
import { ChannelPage } from "./ChannelPage";
import { clearChannelDraft } from "./channelDraftStore";
import { closeChannelSettings } from "./channelSettingsStore";

const laptop = EnvironmentId.make("laptop");
const bot = (id: string, name: string): OpenBotBot => ({
  id,
  name,
  title: "",
  projectId: ProjectId.make(`project-${id}`),
  workspacePath: `/state/bots/${id}`,
  modelSelection: null,
  runtimeMode: "full-access",
  backupModels: null,
  avatarUrl: null,
  avatarHue: null,
});
const dana = bot("dana", "Dana");
const otto = bot("otto", "Otto");
let sequence = 0;
const entry = (
  id: string,
  author: OpenBotChannelMessage["author"],
  message: Partial<OpenBotChannelMessage["message"]>,
): OpenBotChannelMessage => ({
  id: `entry-${id}`,
  channelId: "launch",
  sequence: ++sequence,
  author,
  taskId: null,
  superseded: false,
  message: {
    id,
    author: author.kind === "member" ? "user" : "assistant",
    text: "",
    createdAt: "2026-12-10T09:00:00.000Z",
    status: "completed",
    ...message,
  },
});
const you = { kind: "member" as const, id: "local", name: "You" };
const task = (
  id: string,
  ownerAgentId: string | null,
  state: OpenBotChannelTask["state"],
  error: string | null = null,
): OpenBotChannelTask => ({
  id,
  channelId: "launch",
  parentTaskId: null,
  rootTaskId: id,
  ownerAgentId,
  requestMessageId: "m-1",
  instruction: `Work for ${ownerAgentId}`,
  expectedResult: "",
  dependencies: [],
  resources: [],
  state,
  revision: 1,
  assignmentCount: 1,
  error,
});
const channelPage: OpenBotChannelPage = {
  channel: {
    id: "launch",
    name: "Launch",
    title: "Ship the release",
    instructions: "",
    members: [{ agentId: dana.id }, { agentId: otto.id }],
    leadAgentId: dana.id,
    archived: false,
    revision: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
  },
  messages: [
    entry("m-1", you, {
      text: "Plan the launch",
      attachments: [
        {
          id: "openbot-launch-brief",
          name: "brief.pdf",
          size: 2048,
          kind: "file",
          mimeType: "application/pdf",
          previewKind: "pdf",
          previewUrl: null,
        },
      ],
    }),
    entry(
      "m-route",
      { kind: "coordinator", id: "coordinator", name: "OpenBot" },
      {
        author: "system",
        itemType: "channel-routing-event:assigned:dana",
      },
    ),
    entry("m-2", { kind: "agent", id: dana.id, name: "Dana" }, { text: "Here is the plan." }),
  ],
  tasks: [
    task("task-dana", dana.id, "running"),
    task("task-otto", otto.id, "paused", OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR),
  ],
  olderCursor: null,
  throughSequence: 3,
};

const state = vi.hoisted(() => ({
  send: vi.fn(),
  act: vi.fn(),
  read: vi.fn(),
  released: vi.fn(),
  context: vi.fn(),
  save: vi.fn(),
  memory: vi.fn(),
  folder: vi.fn(),
  routine: vi.fn(),
  page: null as OpenBotChannelPage | null,
  live: null as Atom.Atom<unknown> | null,
}));
const pageAtom = (page: OpenBotChannelPage) => Atom.make(() => AsyncResult.success(page));
state.page = channelPage;

vi.mock("../../state/botProjects", { spy: true });
vi.mock(import("../../lib/attachmentUploadQueue"), async (original) => ({
  ...(await original()),
  startAttachmentUpload: () => {},
  awaitAttachmentUploads: async () => {},
  refreshExpiredAttachmentUploads: async () => {},
  getUploadedAttachments: ({ images }) =>
    images.map((image) => ({
      type: image.type,
      id: `pending-${image.name}`,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
    })) as never,
  releaseDraftAttachment: state.released,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  state.live = Atom.make(() => AsyncResult.success(state.page!));
  const memories = Atom.make(() =>
    AsyncResult.success({
      memories: [
        {
          id: "memory-1",
          text: "Releases go out on Thursdays.",
          origin: "automatic" as const,
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        },
      ],
    }),
  );
  const canChangeFolders = Atom.make(true);
  const folders = Atom.make(() =>
    AsyncResult.success({
      folders: [{ path: "/work/design-system", found: true }],
    }),
  );
  const routines = Atom.make(() =>
    AsyncResult.success({
      timezone: "UTC",
      routines: [
        {
          id: "routine-1",
          channelId: "launch",
          name: "Daily standup",
          instruction: "Summarize blockers.",
          active: true,
          timezone: "UTC",
          trigger: {
            id: "trigger-1",
            routineId: "routine-1",
            schedule: { kind: "daily" as const, time: "09:00" },
            nextRunAt: "2026-12-11T09:00:00.000Z",
            createdAt: "2026-12-09T09:00:00.000Z",
            updatedAt: "2026-12-09T09:00:00.000Z",
          },
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        },
      ],
    }),
  );
  const routineRuns = Atom.make(() => AsyncResult.success({ runs: [] }));
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      openbotChannelLive: (() => state.live) as never,
      openbotChannelMemoriesLive: (() => memories) as never,
      openbotChannelFolders: (() => folders) as never,
      openbotChannelRoutinesLive: (() => routines) as never,
      openbotChannelRoutineRuns: (() => routineRuns) as never,
      changeOpenBotChannelMemory: {
        ...actual.serverEnvironment.changeOpenBotChannelMemory,
        run: state.memory,
      },
      changeOpenBotChannelFolder: {
        ...actual.serverEnvironment.changeOpenBotChannelFolder,
        permissionAtom: () => canChangeFolders,
        run: state.folder,
      },
      changeOpenBotChannelRoutine: {
        ...actual.serverEnvironment.changeOpenBotChannelRoutine,
        run: state.routine,
      },
      sendOpenBotChannelMessage: {
        ...actual.serverEnvironment.sendOpenBotChannelMessage,
        run: state.send,
      },
      actOnOpenBotChannelTask: {
        ...actual.serverEnvironment.actOnOpenBotChannelTask,
        run: state.act,
      },
      saveOpenBotChannel: {
        ...actual.serverEnvironment.saveOpenBotChannel,
        run: state.save,
      },
      changeOpenBotChannelContext: {
        ...actual.serverEnvironment.changeOpenBotChannelContext,
        run: state.context,
      },
      markOpenBotChannelRead: {
        ...actual.serverEnvironment.markOpenBotChannelRead,
        run: state.read,
      },
    },
  };
});

const mockEnvironment = (unreadCount: number, members = [dana, otto], manualUnreadToken?: string) =>
  vi.mocked(useOpenBotEnvironments).mockReturnValue([
    {
      environmentId: laptop,
      label: "Laptop",
      unreadMarkers: [],
      layout: null,
      canEditLayout: false,
      bots: AsyncResult.success({ bots: members, removed: [] }),
      channels: AsyncResult.success({
        channels: [
          {
            ...channelPage.channel,
            unreadCount,
            manualUnreadToken,
            activeTasks: 1,
            lastMessage: null,
            threads: [{ agentId: dana.id, threadId: "t3-dana" }],
          },
        ],
      }),
    },
  ]);

describe("ChannelPage", () => {
  it("clears the reminder on entry without fabricating an unread message", async () => {
    mockEnvironment(0, [dana, otto], "read-on-entry");
    state.read.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);
    await expect.element(screen.getByText("Plan the launch")).toBeVisible();
    await expect.element(screen.getByText("New messages")).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(state.read).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", throughSequence: 3, manualUnreadToken: "read-on-entry" },
      }),
    );
  });
  it("shows who a request went to and marks the channel read", async () => {
    mockEnvironment(1);
    state.read.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await expect.element(screen.getByText("Plan the launch")).toBeVisible();
    await expect.element(screen.getByText("brief.pdf")).toBeVisible();
    await expect.element(screen.getByText("Here is the plan.")).toBeVisible();
    await expect.element(screen.getByText(/^Assigned to/)).toBeVisible();
    await expect.element(screen.getByText("New messages")).toBeVisible();
    await vi.waitFor(() =>
      expect(state.read).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", throughSequence: 3 },
      }),
    );
  });

  it("opens the requested bot tab and responds only to its browser takeover", async () => {
    mockEnvironment(0);
    const threadId = ThreadId.make("t3-dana");
    const card = {
      threadId,
      requestId: "request-1",
      tabId: "browser-1",
      origin: "https://example.org",
    };
    const other = {
      ...card,
      threadId: ThreadId.make("other"),
      requestId: "unrelated",
      origin: "https://other.example.org",
    };
    const pending = vi
      .spyOn(previewEnvironment, "pendingTakeovers")
      .mockReturnValue(Atom.make(() => [other, card]));
    const respond = vi
      .spyOn(previewEnvironment.respondToTakeover, "run")
      .mockReturnValue(Effect.void);
    onTestFinished(() => {
      pending.mockRestore();
      respond.mockRestore();
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);
    await expect.element(screen.getByText(card.origin)).toBeVisible();
    await expect.element(screen.getByText(other.origin)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Take over" }));
    await expect.element(browserPage.getByRole("dialog")).toBeVisible();
    expect(respond).not.toHaveBeenCalled();
    await userEvent.click(browserPage.getByRole("button", { name: "Done", exact: true }));
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: { threadId, tabId: card.tabId, requestId: card.requestId, decision: "complete" },
      }),
    );
  });

  it("keeps both assignments and the earlier answer when a reply continues one bot's task", async () => {
    mockEnvironment(0);
    const live = state.live;
    const agent = { kind: "agent" as const, id: otto.id, name: otto.name };
    const assigned = entry("otto-route", agent, {
      author: "system",
      itemType: "channel-routing-event:assigned:otto",
    });
    const original = entry("otto-first", agent, { text: "现在是北京时间 **23:40:35**。" });
    state.live = pageAtom({
      ...channelPage,
      messages: [
        ...channelPage.messages.slice(0, 2),
        { ...assigned, superseded: true },
        { ...original, superseded: true },
        channelPage.messages[2]!,
        entry("follow-up", you, { text: "现在呢", replyToMessageId: original.id }),
        entry("otto-next", agent, { text: "现在是北京时间 **23:42:17**。" }),
      ],
      throughSequence: sequence,
    });
    onTestFinished(() => {
      state.live = live;
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);
    await expect.element(screen.getByText("现在呢")).toBeVisible();
    const answer = document.getElementById("channel-row-" + original.id);
    expect(answer?.textContent).toContain("现在是北京时间 23:40:35。");
    const assignment = document.getElementById("channel-row-entry-m-route");
    expect(assignment?.textContent).toContain("Dana");
    expect(assignment?.textContent).toContain("Otto");
    const quote = screen.getByRole("button", { name: /Otto.*23:40:35/ });
    expect(quote.element().querySelector("strong")?.textContent).toBe("23:40:35");
    await userEvent.click(quote);
    expect(document.activeElement).toBe(answer);
    await userEvent.click(
      browserPage.elementLocator(answer!).getByRole("button", { name: "Reply" }),
    );
    await expect.element(screen.getByText(/Replying to/)).toBeVisible();
    const cancel = screen.getByRole("button", { name: "Cancel reply" });
    expect(cancel.element().parentElement?.querySelector("strong")?.textContent).toBe("23:40:35");
    expect(document.body.textContent).not.toContain("**23:40:35**");
    await userEvent.click(cancel);
  });

  it("addresses the selected member by ID even when names match", async () => {
    mockEnvironment(0, [{ ...dana, name: otto.name }, otto]);
    state.read.mockReset();
    state.send.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await userEvent.click(screen.getByRole("button", { name: "Reply" }).last());
    await expect.element(screen.getByText(/Replying to/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Mention a member" }));
    await userEvent.click(browserPage.getByRole("menuitem", { name: /Otto/ }).last());
    await userEvent.type(
      screen.getByRole("combobox", { name: "Message the channel" }),
      "check the dates{Enter}",
    );

    await vi.waitFor(() =>
      expect(state.send).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          text: "@[Otto](agent:otto) check the dates",
          recipientAgentId: otto.id,
          replyToMessageId: "entry-m-2",
          attachments: [],
        },
      }),
    );
    await expect.element(screen.getByText(/Replying to/)).not.toBeInTheDocument();
    expect(state.read).not.toHaveBeenCalled();
  });

  it("opens a working bot's thread and continues a task stopped to avoid a loop", async () => {
    mockEnvironment(0);
    state.act.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await expect
      .element(screen.getByRole("link", { name: "Dana" }))
      .toHaveAttribute("href", "/laptop/t3-dana");
    await expect.element(screen.getByText(/handed this task to each other/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await vi.waitFor(() =>
      expect(state.act).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          taskId: "task-otto",
          action: "resume",
          recipientAgentId: null,
        },
      }),
    );
  });

  it("shows the lead working while it picks who answers, and stops that request", async () => {
    mockEnvironment(0);
    state.act.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    const live = state.live;
    state.live = pageAtom({
      ...channelPage,
      tasks: [{ ...task("task-unaddressed", null, "queued"), instruction: "Who is here?" }],
    });
    onTestFinished(() => {
      state.live = live;
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await expect.element(screen.getByText(/is working/)).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Dana" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    await vi.waitFor(() =>
      expect(state.act).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          taskId: "task-unaddressed",
          action: "stop",
          recipientAgentId: null,
        },
      }),
    );
  });

  it("picks a member from the list that opens while typing @", async () => {
    mockEnvironment(0);
    state.send.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const input = screen.getByRole("combobox", { name: "Message the channel" });
    await userEvent.type(input, "@ot");
    await expect.element(screen.getByRole("option", { name: /Otto/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Dana/ }).query()).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("@Otto ");
    await userEvent.type(input, "ship it{Enter}");

    await vi.waitFor(() =>
      expect(state.send).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({
          input: expect.objectContaining({
            text: "@[Otto](agent:otto) ship it",
            recipientAgentId: otto.id,
          }),
        }),
      ),
    );
  });

  it("sends a picked file with the message and releases it only after send succeeds", async () => {
    mockEnvironment(0);
    state.released.mockReset();
    let resolveSend!: (value: { channelId: string }) => void;
    state.send.mockReset().mockReturnValue(
      Effect.promise(
        () =>
          new Promise<{ channelId: string }>((resolve) => {
            resolveSend = resolve;
          }),
      ),
    );
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await userEvent.upload(
      screen.getByLabelText("Files to attach"),
      new File(["dates"], "notes.txt", { type: "text/plain" }),
    );
    await expect
      .element(screen.getByRole("list", { name: "Attached files" }).getByText("notes.txt"))
      .toBeVisible();
    await userEvent.type(
      screen.getByRole("combobox", { name: "Message the channel" }),
      "read this{Enter}",
    );

    await vi.waitFor(() =>
      expect(state.send).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({
          input: expect.objectContaining({
            text: "read this",
            attachments: [
              {
                type: "file",
                id: "pending-notes.txt",
                name: "notes.txt",
                mimeType: "text/plain",
                sizeBytes: 5,
              },
            ],
          }),
        }),
      ),
    );
    expect(state.released).not.toHaveBeenCalled();

    resolveSend({ channelId: "launch" });
    await vi.waitFor(() => expect(state.released).toHaveBeenCalledOnce());
    await expect
      .element(screen.getByRole("list", { name: "Attached files" }))
      .not.toBeInTheDocument();
  });

  it("restores attached files without releasing uploads when send fails", async () => {
    mockEnvironment(0);
    state.released.mockReset();
    state.send
      .mockReset()
      .mockReturnValue(Effect.fail({ _tag: "ChannelSendError", message: "network failed" }));
    onTestFinished(() => {
      clearChannelDraft(laptop, "launch");
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await userEvent.upload(
      screen.getByLabelText("Files to attach"),
      new File(["png-bytes"], "diagram.png", { type: "image/png" }),
    );
    await expect
      .element(screen.getByRole("list", { name: "Attached files" }).getByAltText("diagram.png"))
      .toBeVisible();
    await userEvent.type(
      screen.getByRole("combobox", { name: "Message the channel" }),
      "check this image{Enter}",
    );

    await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
    await expect
      .element(screen.getByRole("list", { name: "Attached files" }).getByAltText("diagram.png"))
      .toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: "Message the channel" }))
      .toHaveValue("check this image");
    expect(state.released).not.toHaveBeenCalled();
  });

  it("shows live working steps inline and expands failed error details", async () => {
    mockEnvironment(0);
    const live = state.live;
    state.live = pageAtom({
      ...channelPage,
      workingSteps: [
        {
          id: "step-1",
          agentId: dana.id,
          turnId: "turn-1",
          kind: "file_search",
          label: "Search release notes",
          status: "completed",
          startedAt: "2026-12-10T09:01:00.000Z",
        },
        {
          id: "step-2",
          agentId: dana.id,
          turnId: "turn-1",
          kind: "command",
          label: "Run smoke checks",
          status: "failed",
          startedAt: "2026-12-10T09:01:05.000Z",
          error: "Command exited with status 1",
        },
        {
          id: "step-3",
          agentId: dana.id,
          turnId: "turn-1",
          kind: "thinking",
          label: "Inspecting failure logs",
          status: "running",
          startedAt: "2026-12-10T09:01:10.000Z",
        },
      ],
    });
    onTestFinished(() => {
      state.live = live;
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await expect.element(screen.getByText("Inspecting failure logs")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show steps" }));
    const stepsRegion = screen.getByRole("region", { name: "Working steps" });
    await expect.element(stepsRegion.getByText("Search release notes")).toBeVisible();
    await expect.element(stepsRegion.getByText("Run smoke checks")).toBeVisible();
    await userEvent.click(stepsRegion.getByText("Show error"));
    await expect.element(stepsRegion.getByText("Command exited with status 1")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Hide steps" }));
    await expect
      .element(screen.getByRole("region", { name: "Working steps" }))
      .not.toBeInTheDocument();
  });

  it("starts a new conversation from the channel settings after confirming", async () => {
    mockEnvironment(0);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    state.context.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    using _settings = { [Symbol.dispose]: closeChannelSettings };
    await userEvent.click(screen.getByRole("button", { name: "Channel settings" }));
    await userEvent.click(browserPage.getByRole("button", { name: "Start new conversation" }));

    await vi.waitFor(() =>
      expect(state.context).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", action: "new-conversation" },
      }),
    );
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  it("gives the channel an icon from its settings", async () => {
    mockEnvironment(0);
    state.save.mockReset().mockReturnValue(Effect.succeed(channelPage.channel));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    using _settings = { [Symbol.dispose]: closeChannelSettings };
    await userEvent.click(screen.getByRole("button", { name: "Channel settings" }));
    await userEvent.click(browserPage.getByRole("button", { name: "Edit channel picture" }));
    await userEvent.click(browserPage.getByRole("button", { name: "Megaphone" }));

    await vi.waitFor(() =>
      expect(state.save).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          draft: expect.objectContaining({ icon: { name: "megaphone", hue: 215 } }),
        },
      }),
    );
  });

  it("shows the channel's memories and adds one", async () => {
    mockEnvironment(0);
    state.memory.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    using _settings = { [Symbol.dispose]: closeChannelSettings };
    await userEvent.click(screen.getByRole("button", { name: "Channel settings" }));
    await userEvent.click(browserPage.getByRole("button", { name: /Memories/ }));
    await expect.element(browserPage.getByText("Releases go out on Thursdays.")).toBeVisible();
    await userEvent.type(
      browserPage.getByRole("textbox", { name: "New memory" }),
      "Ask Otto first",
    );
    await userEvent.click(browserPage.getByRole("button", { name: "Add memory" }));

    await vi.waitFor(() =>
      expect(state.memory).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", change: { _tag: "create", text: "Ask Otto first" } },
      }),
    );
  });

  it("shows the channel's folders, adds one, and removes one", async () => {
    mockEnvironment(0);
    state.folder
      .mockReset()
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "added",
          path: "/work/web-app",
          replaced: [],
          list: {
            folders: [
              { path: "/work/design-system", found: true },
              { path: "/work/web-app", found: true },
            ],
          },
        }),
      )
      .mockReturnValueOnce(
        Effect.succeed({
          _tag: "removed",
          path: "/work/design-system",
          list: { folders: [{ path: "/work/web-app", found: true }] },
        }),
      );
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    using _settings = { [Symbol.dispose]: closeChannelSettings };
    await userEvent.click(screen.getByRole("button", { name: "Channel settings" }));
    await userEvent.click(browserPage.getByRole("button", { name: /Folders/ }));
    await expect.element(browserPage.getByText("/work/design-system")).toBeVisible();
    await userEvent.click(browserPage.getByRole("button", { name: "Add folder…" }));
    const pathInput = browserPage.getByRole("textbox", { name: "Folder path" });
    await userEvent.clear(pathInput);
    await userEvent.type(pathInput, "/work/web-app");
    await userEvent.click(browserPage.getByRole("button", { name: "Add folder" }));

    await vi.waitFor(() =>
      expect(state.folder).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", change: { _tag: "add", path: "/work/web-app" } },
      }),
    );
    await expect.element(browserPage.getByText("/work/web-app")).toBeVisible();
    await userEvent.click(browserPage.getByRole("button", { name: "Remove design-system" }));
    await vi.waitFor(() =>
      expect(state.folder).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", change: { _tag: "remove", path: "/work/design-system" } },
      }),
    );
  });

  it("shows the channel's routines, runs one now, and creates a new routine", async () => {
    mockEnvironment(0);
    state.routine.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    using _settings = { [Symbol.dispose]: closeChannelSettings };
    await userEvent.click(screen.getByRole("button", { name: "Channel settings" }));
    await userEvent.click(browserPage.getByRole("button", { name: /Routines/ }));
    await expect.element(browserPage.getByText("Daily standup")).toBeVisible();
    await userEvent.click(browserPage.getByRole("button", { name: "Run Daily standup now" }));
    await vi.waitFor(() =>
      expect(state.routine).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { channelId: "launch", change: { _tag: "test", routineId: "routine-1" } },
      }),
    );

    await userEvent.click(browserPage.getByRole("button", { name: "New routine" }));
    await userEvent.type(
      browserPage.getByRole("textbox", { name: "Routine name" }),
      "Weekly retro",
    );
    await userEvent.type(
      browserPage.getByRole("textbox", { name: "Instruction" }),
      "Review the week's releases.",
    );
    await userEvent.click(browserPage.getByRole("button", { name: "Create routine" }));

    await vi.waitFor(() =>
      expect(state.routine).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          change: {
            _tag: "create",
            name: "Weekly retro",
            limitPolicy: "wait",
            missedPolicy: "skip",
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            instruction: "Review the week's releases.",
            active: true,
            schedule: { kind: "daily", time: "09:00" },
          },
        },
      }),
    );
  });
});
