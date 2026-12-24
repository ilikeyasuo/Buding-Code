import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR,
  type OpenBotChannelTask,
  type OpenBotChannelMessage,
  type OpenBotChannelPage,
} from "@t3tools/contracts/openbotChannels";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { previewEnvironment } from "../../state/preview";
import { AgentTasksPanel } from "./AgentTasksPanel";
import { ChannelPage } from "./ChannelPage";
import { OpenBotGlobalSearchContent } from "./OpenBotGlobalSearchModal";
import { ChannelRoutines } from "./ChannelRoutines";
import { channelCitationThreadId } from "./channelCitations";
import { clearChannelDraft } from "./channelDraftStore";
import { clearChannelMessageJump, peekChannelMessageJump } from "./channelMessageJumpStore";
import { closeChannelSettings } from "./channelSettingsStore";
import { resolveAssistantCitationRange } from "../../lib/assistantTextSelection";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";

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
  retryRule: vi.fn(),
  image: vi.fn(),
  memory: vi.fn(),
  folder: vi.fn(),
  routine: vi.fn(),
  routineResults: vi.fn(),
  deleteMessage: vi.fn(),
  askUiAction: vi.fn(),
  askUi: null as Atom.Atom<unknown> | null,
  agentTaskAction: vi.fn(),
  agentTasks: null as Atom.Atom<unknown> | null,
  conversationSearch: vi.fn(),
  page: null as OpenBotChannelPage | null,
  live: null as Atom.Atom<unknown> | null,
}));
const pageAtom = (page: OpenBotChannelPage) => Atom.make(() => AsyncResult.success(page));
const askUiAtom = (pendingRequests: ReadonlyArray<Record<string, unknown>>) =>
  Atom.make(() => AsyncResult.success({ pendingRequests }));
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
  state.askUi = Atom.make(() => AsyncResult.success({ pendingRequests: [] }));
  state.agentTasks = Atom.make(() => AsyncResult.success({ tasks: [], archivedCount: 0 }));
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
  const canOperate = Atom.make(true);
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
  const agentExtras = Atom.make(() =>
    AsyncResult.success({
      backgroundCompaction: { enabled: false },
      promptSuggestions: { enabled: false },
      voiceAudio: {
        available: [],
        enabled: [],
        spokenReplies: false,
        readRepliesAloud: false,
      },
      geminiLive: {
        configured: false,
        activeSessionId: null,
        activeAgentId: null,
      },
      apiReference: { enabled: true },
    }),
  );
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      openbotAgentExtras: (() => agentExtras) as never,
      openbotAskUi: (() => state.askUi) as never,
      openbotAskUiAction: {
        ...actual.serverEnvironment.openbotAskUiAction,
        permissionAtom: () => canOperate,
        run: state.askUiAction,
      },
      openbotAgentTasks: (() => state.agentTasks) as never,
      openbotAgentTaskAction: {
        ...actual.serverEnvironment.openbotAgentTaskAction,
        permissionAtom: () => canOperate,
        run: state.agentTaskAction,
      },
      openbotConversationSearch: {
        ...actual.serverEnvironment.openbotConversationSearch,
        permissionAtom: () => canOperate,
        run: state.conversationSearch,
      },
      openbotChannelLive: (() => state.live) as never,
      openbotChannelMemoriesLive: (() => memories) as never,
      openbotChannelFolders: (() => folders) as never,
      openbotChannelRoutinesLive: (() => routines) as never,
      openbotChannelRoutineRuns: (() => routineRuns) as never,
      changeOpenBotChannelMemory: {
        ...actual.serverEnvironment.changeOpenBotChannelMemory,
        permissionAtom: () => canOperate,
        run: state.memory,
      },
      changeOpenBotChannelFolder: {
        ...actual.serverEnvironment.changeOpenBotChannelFolder,
        permissionAtom: () => canOperate,
        run: state.folder,
      },
      changeOpenBotChannelRoutine: {
        ...actual.serverEnvironment.changeOpenBotChannelRoutine,
        permissionAtom: () => canOperate,
        run: state.routine,
      },
      openbotRoutineResultsAction: {
        ...actual.serverEnvironment.openbotRoutineResultsAction,
        permissionAtom: () => canOperate,
        run: state.routineResults,
      },
      sendOpenBotChannelMessage: {
        ...actual.serverEnvironment.sendOpenBotChannelMessage,
        permissionAtom: () => canOperate,
        run: state.send,
      },
      actOnOpenBotChannelTask: {
        ...actual.serverEnvironment.actOnOpenBotChannelTask,
        permissionAtom: () => canOperate,
        run: state.act,
      },
      saveOpenBotChannel: {
        ...actual.serverEnvironment.saveOpenBotChannel,
        permissionAtom: () => canOperate,
        run: state.save,
      },
      setOpenBotChannelRetry: {
        ...actual.serverEnvironment.setOpenBotChannelRetry,
        permissionAtom: () => canOperate,
        run: state.retryRule,
      },
      setOpenBotChannelImage: {
        ...actual.serverEnvironment.setOpenBotChannelImage,
        permissionAtom: () => canOperate,
        run: state.image,
      },
      changeOpenBotChannelContext: {
        ...actual.serverEnvironment.changeOpenBotChannelContext,
        permissionAtom: () => canOperate,
        run: state.context,
      },
      deleteOpenBotChannelMessage: {
        ...actual.serverEnvironment.deleteOpenBotChannelMessage,
        permissionAtom: () => canOperate,
        run: state.deleteMessage,
      },
      markOpenBotChannelRead: {
        ...actual.serverEnvironment.markOpenBotChannelRead,
        run: state.read,
      },
      openbotChannelMessageMarks: {
        ...actual.serverEnvironment.openbotChannelMessageMarks,
        run: () =>
          Effect.succeed({
            channelId: "launch",
            pins: [],
            reactions: {},
            reactionsByMessage: {},
          }),
      },
      openbotChannelMessageMark: {
        ...actual.serverEnvironment.openbotChannelMessageMark,
        permissionAtom: () => canOperate,
        run: () =>
          Effect.succeed({
            channelId: "launch",
            pins: [],
            reactions: {},
            reactionsByMessage: {},
          }),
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
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => hasFocus.mockRestore());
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
  it("shows who a request went to and marks the channel read only when focused", async () => {
    let focused = false;
    const hasFocus = vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    onTestFinished(() => hasFocus.mockRestore());
    mockEnvironment(1);
    state.read.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await expect.element(screen.getByText("Plan the launch")).toBeVisible();
    await expect.element(screen.getByText("brief.pdf")).toBeVisible();
    await expect.element(screen.getByText("Here is the plan.")).toBeVisible();
    await expect.element(screen.getByText(/^Assigned to/)).toBeVisible();
    await expect.element(screen.getByText("New messages")).toBeVisible();
    await expect.element(screen.getByText("1 new message")).toBeVisible();
    expect(state.read).not.toHaveBeenCalled();

    focused = true;
    window.dispatchEvent(new Event("focus"));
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
    await expect
      .element(browserPage.elementLocator(answer!))
      .toHaveAttribute("data-citation-highlighted", "true");
    expect(answer?.hasAttribute("data-jump-highlighted")).toBe(false);
    expect(
      answer?.getAnimations().some((animation) => animation.id === "t3-assistant-citation-pulse"),
    ).toBe(true);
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
      screen.getByRole("textbox", { name: "Message the channel" }),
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
    const live = state.live;
    state.live = pageAtom({
      ...channelPage,
      tasks: [
        task("task-dana", dana.id, "running"),
        {
          ...task("task-otto", otto.id, "paused", OPENBOT_CHANNEL_ASSIGNMENT_LIMIT_ERROR),
          instruction: "@[Otto](agent:otto) Check the launch checklist",
        },
      ],
    });
    onTestFinished(() => {
      state.live = live;
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await expect
      .element(screen.getByRole("link", { name: "Dana" }))
      .toHaveAttribute("href", "/laptop/t3-dana");
    const stoppedSection = screen.getByRole("region", { name: "Otto's task stopped" });
    await expect.element(stoppedSection.getByText(/Check the launch checklist/)).toBeVisible();
    expect(stoppedSection.element().textContent).toContain("Otto Check the launch checklist");
    expect(stoppedSection.element().textContent).not.toContain("@Otto");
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

    const input = screen.getByRole("textbox", { name: "Message the channel" });
    await userEvent.type(input, "@ot");
    await expect.element(screen.getByRole("option", { name: /Otto/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Dana/ }).query()).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveTextContent("@Otto");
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
      screen.getByRole("textbox", { name: "Message the channel" }),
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
      .element(
        screen
          .getByRole("list", { name: "Attached files" })
          .getByRole("button", { name: "Preview diagram.png" }),
      )
      .toBeVisible();
    await userEvent.type(
      screen.getByRole("textbox", { name: "Message the channel" }),
      "check this image{Enter}",
    );

    await vi.waitFor(() => expect(state.send).toHaveBeenCalledOnce());
    await expect
      .element(
        screen
          .getByRole("list", { name: "Attached files" })
          .getByRole("button", { name: "Preview diagram.png" }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Message the channel" }))
      .toHaveTextContent("check this image");
    expect(state.released).not.toHaveBeenCalled();
  });

  it("renders rich Markdown in the channel composer and previews staged images and files", async () => {
    mockEnvironment(0);
    onTestFinished(() => {
      clearChannelDraft(laptop, "launch");
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const input = screen.getByRole("textbox", { name: "Message the channel" });
    await userEvent.type(input, "**bold**");
    await vi.waitFor(() =>
      expect(input.element().querySelector("strong")?.textContent).toBe("bold"),
    );

    await userEvent.upload(screen.getByLabelText("Files to attach"), [
      new File(["png-bytes"], "shot.png", { type: "image/png" }),
      new File(["hello preview world"], "spec.txt", { type: "text/plain" }),
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Preview shot.png" }));
    await expect.element(browserPage.getByRole("dialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(browserPage.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Preview spec.txt" }));
    await expect.element(browserPage.getByRole("dialog")).toBeVisible();
    await expect.element(browserPage.getByText("hello preview world")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(browserPage.getByRole("dialog")).not.toBeInTheDocument();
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

  it("auto-mentions bot members on reply without duplicating and skips user messages", async () => {
    mockEnvironment(0);
    state.send.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    const live = state.live;
    const ottoMsg = entry(
      "m-otto",
      { kind: "agent", id: otto.id, name: otto.name },
      { text: "Otto update" },
    );
    state.live = pageAtom({
      ...channelPage,
      messages: [...channelPage.messages, ottoMsg],
      throughSequence: sequence,
    });
    onTestFinished(() => {
      state.live = live;
      clearChannelDraft(laptop, "launch");
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const input = screen.getByRole("textbox", { name: "Message the channel" });
    const danaRow = document.getElementById("channel-row-entry-m-2")!;
    const ottoRow = document.getElementById(`channel-row-${ottoMsg.id}`)!;
    const userRow = document.getElementById("channel-row-entry-m-1")!;

    // Replying to a user message does not insert any @mention.
    await userEvent.click(
      browserPage.elementLocator(userRow).getByRole("button", { name: "Reply" }),
    );
    expect(input.element().textContent?.trim() ?? "").toBe("");

    // Replying to Dana auto-inserts @Dana; clicking again does not duplicate it.
    await userEvent.click(
      browserPage.elementLocator(danaRow).getByRole("button", { name: "Reply" }),
    );
    await expect.element(input).toHaveTextContent("@Dana");
    await userEvent.click(
      browserPage.elementLocator(danaRow).getByRole("button", { name: "Reply" }),
    );
    expect(input.element().textContent?.match(/@Dana/g)?.length).toBe(1);

    // Switching reply target to Otto replaces the untouched auto-inserted @Dana with @Otto.
    await userEvent.click(
      browserPage.elementLocator(ottoRow).getByRole("button", { name: "Reply" }),
    );
    await expect.element(input).toHaveTextContent("@Otto");
    expect(input.element().textContent).not.toContain("@Dana");

    await userEvent.type(input, "looks good{Enter}");
    await vi.waitFor(() =>
      expect(state.send).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          text: "@[Otto](agent:otto) looks good",
          recipientAgentId: otto.id,
          replyToMessageId: ottoMsg.id,
          attachments: [],
        },
      }),
    );

    // Does not duplicate when @everyone is already leading the draft.
    await userEvent.type(input, "@everyone ");
    await userEvent.click(
      browserPage.elementLocator(danaRow).getByRole("button", { name: "Reply" }),
    );
    expect(input.element().textContent).toContain("@everyone");
    expect(input.element().textContent).not.toContain("@Dana");
  });

  it("cites selected message text with auto-@mention and jumps with Code-chat pulse highlight", async () => {
    mockEnvironment(0);
    state.send.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    const live = state.live;
    const channelCitation = {
      version: 1 as const,
      environmentId: laptop,
      threadId: channelCitationThreadId("launch"),
      messageId: MessageId.make("entry-m-2"),
      text: "Here is the plan.",
      start: 0,
      end: 17,
      prefix: "",
      suffix: "",
    };
    const citedMessage = entry("m-cited", you, {
      text: `[Here is the plan.](${serializeAssistantCitation(channelCitation).slice("[Assistant quote](".length, -1)}) Please double-check`,
    });
    state.live = pageAtom({
      ...channelPage,
      messages: [...channelPage.messages, citedMessage],
      throughSequence: sequence,
    });
    onTestFinished(() => {
      state.live = live;
      clearChannelDraft(laptop, "launch");
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const viewport = document.querySelector<HTMLElement>("[data-assistant-citation-viewport]")!;
    const danaRow = document.getElementById("channel-row-entry-m-2")!;
    const danaSource = danaRow.querySelector<HTMLElement>("[data-assistant-citation-source]")!;
    const scrollToSpy = vi.spyOn(viewport, "scrollTo");
    const scrollIntoViewSpy = vi.spyOn(danaRow, "scrollIntoView");
    onTestFinished(() => {
      scrollToSpy.mockRestore();
      scrollIntoViewSpy.mockRestore();
    });

    // Clicking the rendered citation card scrolls the viewport with the Code-chat top breathing inset
    // and runs the shared Code-chat citation highlight pulse on the cited passage.
    const citationCard = screen.getByRole("link", { name: /Go to quoted response/ });
    const citationRange = resolveAssistantCitationRange(danaSource, channelCitation)!;
    const expectedTopInset = Math.min(120, viewport.clientHeight / 3);
    const expectedTop =
      viewport.scrollTop +
      citationRange.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top -
      expectedTopInset;
    await userEvent.click(citationCard);
    expect(scrollIntoViewSpy).not.toHaveBeenCalled();
    expect(scrollToSpy).toHaveBeenCalledOnce();
    const scrollArg = scrollToSpy.mock.calls[0]?.[0] as ScrollToOptions;
    expect(scrollArg.top).toBeCloseTo(expectedTop, 1);
    await expect
      .element(browserPage.elementLocator(danaSource))
      .toHaveAttribute("data-citation-highlighted", "true");
    expect(danaRow.hasAttribute("data-jump-highlighted")).toBe(false);
    expect(
      danaSource
        .getAnimations()
        .some((animation) => animation.id === "t3-assistant-citation-pulse"),
    ).toBe(true);

    // Selecting partial text in Dana's message shows the floating Cite toolbar.
    const sourceTextNode = Array.from(
      danaRow.querySelectorAll("[data-assistant-citation-source] p"),
    )[0]?.firstChild;
    expect(sourceTextNode).toBeTruthy();
    const range = document.createRange();
    range.setStart(sourceTextNode!, 0);
    range.setEnd(sourceTextNode!, 16);
    const nativeSelection = window.getSelection()!;
    nativeSelection.removeAllRanges();
    nativeSelection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));

    const citeButton = browserPage.getByRole("button", { name: "Cite selection in composer" });
    await expect.element(citeButton).toBeVisible();
    await userEvent.click(citeButton);

    const input = screen.getByRole("textbox", { name: "Message the channel" });
    await expect.element(input).toHaveTextContent("@Dana Here is the plan");
    const commentBox = browserPage.getByLabelText("Comment on selected text");
    await expect.element(commentBox).toBeVisible();
    await userEvent.type(commentBox, "check step 2{Enter}");
    await userEvent.type(input, "please verify{Enter}");

    await vi.waitFor(() => expect(state.send).toHaveBeenCalledTimes(1));
    const sentInput = state.send.mock.calls[0]?.[1]?.input as {
      text: string;
      recipientAgentId: string | null;
    };
    expect(sentInput.recipientAgentId).toBe(dana.id);
    expect(sentInput.text).toContain("@[Dana](agent:dana)");
    expect(sentInput.text).toContain("[Here is the plan](t3-citation://v1/");
    expect(sentInput.text).toContain("check step 2");
    expect(sentInput.text).toContain("please verify");
  });

  it("folds agent handoff messages to one line by default and renders Markdown when expanded", async () => {
    mockEnvironment(0);
    const live = state.live;
    const handoff = entry(
      "m-handoff",
      { kind: "agent", id: dana.id, name: dana.name },
      {
        author: "system",
        text: "Otto: ### Deployment Plan\nCheck `ChannelTimeline.tsx` and **verify**.",
      },
    );
    state.live = pageAtom({
      ...channelPage,
      messages: [...channelPage.messages, handoff],
      throughSequence: sequence,
    });
    onTestFinished(() => {
      state.live = live;
    });
    await using _screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const handoffRow = document.getElementById(`channel-row-${handoff.id}`)!;
    const toggle = browserPage.elementLocator(handoffRow).getByRole("button");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(handoffRow.querySelector("h3")).toBeNull();
    expect(handoffRow.textContent).toContain("Otto: Deployment Plan");

    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await vi.waitFor(() => {
      expect(handoffRow.querySelector("h3")?.textContent).toBe("Deployment Plan");
      expect(handoffRow.querySelector("code")?.textContent).toBe("ChannelTimeline.tsx");
      expect(handoffRow.querySelector("strong")?.textContent).toBe("verify");
    });
  });

  it("folds long completed bot messages and auto-expands them when jumping to a citation", async () => {
    mockEnvironment(0);
    const live = state.live;
    const sections = Array.from(
      { length: 24 },
      (_, index) => `Section ${index + 1}: detailed launch verification notes.`,
    );
    const citedPassage = "Final rollback verification checkpoint.";
    const longMarkdown = [...sections, citedPassage].join("\n\n");
    const renderedText = [...sections, citedPassage].join("\n");
    const citedStart = renderedText.indexOf(citedPassage);
    const longMessage = entry(
      "m-long-bot",
      { kind: "agent", id: dana.id, name: dana.name },
      { text: longMarkdown },
    );
    const streamingLongMessage = entry(
      "m-streaming-bot",
      { kind: "agent", id: otto.id, name: otto.name },
      { text: longMarkdown, status: "streaming" },
    );
    const citation = {
      version: 1 as const,
      environmentId: laptop,
      threadId: channelCitationThreadId("launch"),
      messageId: MessageId.make(longMessage.id),
      text: citedPassage,
      start: citedStart,
      end: citedStart + citedPassage.length,
      prefix: renderedText.slice(Math.max(0, citedStart - 32), citedStart),
      suffix: "",
    };
    const citingMessage = entry("m-cite-long", you, {
      text: `[${citedPassage}](${serializeAssistantCitation(citation).slice("[Assistant quote](".length, -1)}) check this`,
    });
    state.live = pageAtom({
      ...channelPage,
      messages: [...channelPage.messages, longMessage, streamingLongMessage, citingMessage],
      throughSequence: sequence,
    });
    onTestFinished(() => {
      state.live = live;
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const longRow = document.getElementById(`channel-row-${longMessage.id}`)!;
    const streamingRow = document.getElementById(`channel-row-${streamingLongMessage.id}`)!;
    const shortRow = document.getElementById("channel-row-entry-m-2")!;
    const longSource = longRow.querySelector<HTMLElement>("[data-assistant-citation-source]")!;
    const clipBox = longSource.parentElement!;

    // Short and streaming messages do not render a fold toggle.
    expect(shortRow.querySelector("button[aria-expanded]:not([aria-haspopup])")).toBeNull();
    expect(streamingRow.querySelector("button[aria-expanded]:not([aria-haspopup])")).toBeNull();

    // Long completed bot message starts expanded with "Show less" and an unclipped body.
    const showLess = browserPage.elementLocator(longRow).getByRole("button", { name: "Show less" });
    await expect.element(showLess).toBeVisible();
    await expect.element(showLess).toHaveAttribute("aria-expanded", "true");
    expect(clipBox.className).not.toContain("overflow-hidden");

    // Clicking "Show less" collapses it; clicking "Show more" expands it again.
    await userEvent.click(showLess);
    const showMore = browserPage.elementLocator(longRow).getByRole("button", { name: "Show more" });
    await expect.element(showMore).toBeVisible();
    await expect.element(showMore).toHaveAttribute("aria-expanded", "false");
    expect(clipBox.className).toContain("overflow-hidden");

    await userEvent.click(showMore);
    await expect
      .element(browserPage.elementLocator(longRow).getByRole("button", { name: "Show less" }))
      .toHaveAttribute("aria-expanded", "true");
    expect(clipBox.className).not.toContain("overflow-hidden");

    // Collapse manually, then click a citation targeting text near the bottom to verify auto-expansion.
    await userEvent.click(
      browserPage.elementLocator(longRow).getByRole("button", { name: "Show less" }),
    );
    await expect
      .element(browserPage.elementLocator(longRow).getByRole("button", { name: "Show more" }))
      .toHaveAttribute("aria-expanded", "false");
    expect(clipBox.className).toContain("overflow-hidden");

    const citationCard = screen.getByRole("link", { name: /Go to quoted response/ });
    await userEvent.click(citationCard);

    await expect
      .element(browserPage.elementLocator(longRow).getByRole("button", { name: "Show less" }))
      .toHaveAttribute("aria-expanded", "true");
    expect(clipBox.className).not.toContain("overflow-hidden");
    await expect
      .element(browserPage.elementLocator(longSource))
      .toHaveAttribute("data-citation-highlighted", "true");
    expect(
      longSource
        .getAnimations()
        .some((animation) => animation.id === "t3-assistant-citation-pulse"),
    ).toBe(true);

    // Users can still collapse a message after citation auto-expansion.
    await userEvent.click(
      browserPage.elementLocator(longRow).getByRole("button", { name: "Show less" }),
    );
    await expect
      .element(browserPage.elementLocator(longRow).getByRole("button", { name: "Show more" }))
      .toHaveAttribute("aria-expanded", "false");
  });

  it("filters loaded messages with in-channel search, cycles matches, and closes on Escape", async () => {
    mockEnvironment(0);
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    await userEvent.click(screen.getByRole("button", { name: "Search messages" }));
    const searchInput = screen.getByRole("searchbox", { name: "Search messages" });
    await expect.element(searchInput).toBeVisible();
    await userEvent.type(searchInput, "plan");

    await expect.element(screen.getByText("1 / 2")).toBeVisible();
    expect(document.getElementById("channel-row-entry-m-1")?.dataset.searchMatch).toBe("active");
    expect(document.getElementById("channel-row-entry-m-2")?.dataset.searchMatch).toBe("match");

    await userEvent.click(screen.getByRole("button", { name: "Next match" }));
    await expect.element(screen.getByText("2 / 2")).toBeVisible();
    expect(document.getElementById("channel-row-entry-m-2")?.dataset.searchMatch).toBe("active");

    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("searchbox", { name: "Search messages" }))
      .not.toBeInTheDocument();
  });

  it("confirms before cancelling a stopped task and supports bulk Continue all and Pause all retries", async () => {
    mockEnvironment(0);
    state.act.mockReset().mockReturnValue(Effect.succeed({ channelId: "launch" }));
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const live = state.live;
    const futureAt = Date.parse("2099-01-01T00:00:00.000Z");
    state.live = pageAtom({
      ...channelPage,
      tasks: [
        task("task-otto", otto.id, "paused", "Stopped for review"),
        task("task-dana-paused", dana.id, "paused", "Also paused"),
        {
          ...task("task-retry-1", dana.id, "waiting"),
          retry: { attempt: 1, limit: 3, at: futureAt },
        },
        {
          ...task("task-retry-2", otto.id, "waiting"),
          retry: { attempt: 2, limit: 3, at: futureAt + 5_000 },
        },
      ],
    });
    onTestFinished(() => {
      state.live = live;
      confirm.mockRestore();
    });
    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const cancelButtons = screen.getByRole("button", { name: "Cancel task" });
    await userEvent.click(cancelButtons.first());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(state.act).not.toHaveBeenCalled();

    await userEvent.click(cancelButtons.first());
    await vi.waitFor(() =>
      expect(state.act).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          channelId: "launch",
          taskId: "task-otto",
          action: "cancel",
          recipientAgentId: null,
        },
      }),
    );

    state.act.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Continue all" }));
    await vi.waitFor(() => expect(state.act).toHaveBeenCalledTimes(2));

    state.act.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Pause all retries" }));
    await vi.waitFor(() => expect(state.act).toHaveBeenCalledTimes(2));
  });

  it("shows and updates bot routine result destinations", async () => {
    state.routineResults.mockReset().mockImplementation((_ctx, payload) => {
      const action = (payload as { readonly input: { readonly _tag: string } }).input;
      if (action._tag === "options") {
        return Effect.succeed({
          _tag: "options",
          connections: [
            {
              connectionId: "slack-1",
              platform: "slack",
              connectionName: "Acme Slack",
              places: [{ id: "C123", name: "#releases" }],
              placesFailed: false,
            },
          ],
        });
      }
      if (action._tag === "destination") {
        return Effect.succeed({ _tag: "destination", destination: null });
      }
      if (action._tag === "setDestination") {
        return Effect.succeed({
          _tag: "destination",
          destination: {
            connectionId: "slack-1",
            platform: "slack",
            connectionName: "Acme Slack",
            placeId: "C123",
            placeName: "#releases",
          },
        });
      }
      return Effect.succeed({ _tag: "deliveries", deliveries: [] });
    });

    await using screen = await render(
      <ChannelRoutines environmentId={laptop} target={{ botId: dana.id }} name="Dana" />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Routines/ }));
    await userEvent.click(browserPage.getByText("Result destinations"));
    await expect.element(browserPage.getByLabelText("Send answers to")).toBeVisible();
    await userEvent.click(
      browserPage.getByRole("switch", { name: "Deliver routine results externally" }),
    );
    await vi.waitFor(() =>
      expect(state.routineResults).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          _tag: "setDestination",
          agentId: dana.id,
          routineId: "routine-1",
          destination: {
            connectionId: "slack-1",
            placeId: "C123",
            placeName: "#releases",
          },
        },
      }),
    );
  });

  it("avoids repeating the owner mention on stopped and retrying task cards", async () => {
    mockEnvironment(0);
    const live = state.live;
    const futureAt = Date.parse("2099-01-01T00:00:00.000Z");
    state.live = pageAtom({
      ...channelPage,
      tasks: [
        {
          ...task("t-stopped-mention", dana.id, "paused", "Stopped for review"),
          instruction: `@[Dana](agent:${dana.id}) Check the homepage copy`,
        },
        {
          ...task("t-stopped-bare", otto.id, "paused", "Stopped for review"),
          instruction: `@[Otto](agent:${otto.id})`,
        },
        {
          ...task("t-retrying", dana.id, "waiting", "Temporary failure"),
          instruction: `@[Dana](agent:${dana.id}) Retry the build`,
          retry: { attempt: 1, limit: 3, at: futureAt },
        },
      ],
    });
    onTestFinished(() => {
      state.live = live;
    });

    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const danaStopped = screen.getByRole("region", { name: "Dana's task stopped" });
    await expect.element(danaStopped).toBeVisible();
    expect(danaStopped.element().textContent).toContain("Dana Check the homepage copy");
    expect(danaStopped.element().textContent).not.toContain("@Dana");

    const ottoStopped = screen.getByRole("region", { name: "Otto's task stopped" });
    await expect.element(ottoStopped).toBeVisible();
    expect(ottoStopped.element().textContent).toContain("Otto");
    expect(ottoStopped.element().textContent).not.toContain("@Otto");

    const danaRetry = screen.getByRole("region", { name: "Automatic retry status for Dana" });
    await expect.element(danaRetry).toBeVisible();
    expect(danaRetry.element().textContent).toContain("Retry the build");
    expect(danaRetry.element().textContent).not.toContain("@Dana");
  });

  it("validates and submits blocking ask_ui form requests, plan confirmations, and skips", async () => {
    mockEnvironment(0);
    const prevAskUi = state.askUi;
    state.askUiAction
      .mockReset()
      .mockReturnValue(Effect.succeed({ _tag: "snapshot", snapshot: { pendingRequests: [] } }));
    state.askUi = askUiAtom([
      {
        requestId: "req-ask-1",
        kind: "ask_ui",
        agentId: dana.id,
        agentName: "Dana",
        threadId: "t3-dana",
        title: "Confirm production deploy",
        message: "This will publish to production.",
        danger: true,
        steps: [],
        fields: [
          { id: "target", label: "Target environment", kind: "text", required: true },
          {
            id: "region",
            label: "Region",
            kind: "select",
            options: ["us-east", "eu-west"],
            required: true,
          },
        ],
        actions: [
          { id: "deploy", label: "Deploy now", style: "danger" },
          { id: "cancel", label: "Cancel", style: "secondary" },
        ],
        createdAt: "2026-12-19T00:00:00.000Z",
        expiresAt: "2026-12-19T00:03:00.000Z",
        status: "pending",
      },
      {
        requestId: "req-plan-1",
        kind: "acknowledge_request",
        agentId: otto.id,
        agentName: "Otto",
        threadId: null,
        title: "Migration plan",
        message: "Ready to execute database migration.",
        danger: false,
        steps: ["Back up tables", "Apply schema patch"],
        estimatedMinutes: 5,
        fields: [],
        actions: [
          { id: "start", label: "Start", style: "primary" },
          { id: "cancel", label: "Cancel", style: "secondary" },
        ],
        createdAt: "2026-12-19T00:00:00.000Z",
        expiresAt: "2026-12-19T00:03:00.000Z",
        status: "pending",
      },
      {
        requestId: "req-hold-1",
        kind: "ask_ui",
        agentId: otto.id,
        agentName: "Otto",
        threadId: null,
        title: "Reset staging",
        message: "Confirm hold action and ghost button.",
        danger: false,
        steps: [],
        fields: [],
        preview: "DROP SCHEMA staging;",
        confirmHold: 1500,
        allowText: false,
        actions: [
          { id: "reset", label: "Reset now", style: "primary", confirm: true },
          { id: "dismiss", label: "Not now", style: "ghost" },
        ],
        createdAt: "2026-12-19T00:00:00.000Z",
        expiresAt: "2026-12-19T00:03:00.000Z",
        status: "pending",
      },
    ]);
    onTestFinished(() => {
      state.askUi = prevAskUi;
    });

    await using screen = await render(<ChannelPage environmentId={laptop} channelId="launch" />);

    const askSection = screen.getByRole("region", { name: "Confirm production deploy" });
    await expect.element(askSection).toBeVisible();
    await expect.element(screen.getByText("High risk")).toBeVisible();

    // Clicking a non-cancel action without required fields shows validation error and does not submit.
    await userEvent.click(screen.getByRole("button", { name: "Deploy now" }));
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(state.askUiAction).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText(/Target environment/), "prod-a");
    await userEvent.click(screen.getByRole("combobox", { name: "Region" }));
    await userEvent.click(browserPage.getByRole("option", { name: "eu-west" }));
    await userEvent.type(screen.getByLabelText("Additional note"), "Verified checksum");
    await userEvent.click(screen.getByRole("button", { name: "Deploy now" }));

    await vi.waitFor(() =>
      expect(state.askUiAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          _tag: "respond",
          requestId: "req-ask-1",
          actionId: "deploy",
          values: { target: "prod-a", region: "eu-west" },
          text: "Verified checksum",
        },
      }),
    );

    const planSection = screen.getByRole("region", { name: "Migration plan" });
    await expect.element(planSection).toBeVisible();
    expect(planSection.element().textContent).toContain("Back up tables");
    expect(planSection.element().textContent).toContain("Apply schema patch");
    expect(planSection.element().textContent).toContain("~5 min");

    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await vi.waitFor(() =>
      expect(state.askUiAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          _tag: "respond",
          requestId: "req-plan-1",
          actionId: "start",
        },
      }),
    );

    await userEvent.click(
      browserPage
        .elementLocator(planSection.element())
        .getByRole("button", { name: "Skip" })
        .first(),
    );
    await vi.waitFor(() =>
      expect(state.askUiAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          _tag: "skip",
          requestId: "req-plan-1",
        },
      }),
    );

    // [CT-6] Honors preview, allowText: false, action.confirm hold confirmation, confirmHold, and ghost button.
    const holdSection = screen.getByRole("region", { name: "Reset staging" });
    await expect.element(holdSection).toBeVisible();
    expect(holdSection.element().textContent).toContain("DROP SCHEMA staging;");
    expect(holdSection.element().querySelector("input")).toBeNull();
    expect(holdSection.element().textContent).toContain("Press and hold to confirm immediately");
    const resetBtn = browserPage
      .elementLocator(holdSection.element())
      .getByRole("button", { name: "Reset now" });
    await userEvent.click(resetBtn);
    await expect
      .element(browserPage.elementLocator(holdSection.element()).getByText("Confirm Reset now?"))
      .toBeVisible();
  });

  it("renders AgentTasksPanel and supports start, messages, follow-up, branch, stop, close, archived pagination, and reopen", async () => {
    const activeTask = {
      id: "atask-1",
      agentId: dana.id,
      threadId: "thread-atask-1",
      origin: "user" as const,
      title: "Audit API latency",
      state: "running" as const,
      outcome: null,
      activeTurnId: "turn-1",
      progress: "Profiling endpoints",
      error: null,
      queuedCount: 1,
      parentThreadId: null,
      branchedFromMessageId: null,
      createdAt: "2026-12-19T08:00:00.000Z",
      updatedAt: "2026-12-19T08:05:00.000Z",
      closedAt: null,
    };
    const archivedTask = {
      ...activeTask,
      id: "atask-old",
      threadId: "thread-atask-old",
      title: "Old release notes",
      state: "closed" as const,
      outcome: "completed" as const,
      progress: null,
      queuedCount: 0,
      closedAt: "2026-12-18T12:00:00.000Z",
    };

    const prevAgentTasks = state.agentTasks;
    state.agentTasks = Atom.make(() =>
      AsyncResult.success({
        tasks: [activeTask],
        archivedCount: 1,
      }),
    );
    state.agentTaskAction.mockReset();
    state.agentTaskAction.mockImplementation(
      (_registry: unknown, payload: { input: { _tag: string } }) => {
        if (payload.input._tag === "threadMessages") {
          return Effect.succeed({
            _tag: "messages" as const,
            taskId: activeTask.id,
            threadId: activeTask.threadId,
            messages: [
              {
                id: "msg-at-1",
                role: "assistant" as const,
                text: "P95 latency is 120ms.",
                createdAt: "2026-12-19T08:04:00.000Z",
              },
            ],
          });
        }
        if (payload.input._tag === "listArchived") {
          return Effect.succeed({
            _tag: "archivedPage" as const,
            tasks: [archivedTask],
            nextCursor: null,
            total: 1,
          });
        }
        if (payload.input._tag === "branch") {
          return Effect.succeed({
            _tag: "task" as const,
            task: { ...activeTask, id: "atask-branch", origin: "branch" as const },
          });
        }
        return Effect.succeed({ _tag: "task" as const, task: activeTask });
      },
    );
    onTestFinished(() => {
      state.agentTasks = prevAgentTasks;
    });

    await using screen = await render(
      <AgentTasksPanel environmentId={laptop} bots={[dana, otto]} />,
    );

    await expect.element(screen.getByText("Audit API latency")).toBeVisible();
    await expect.element(screen.getByText("Profiling endpoints")).toBeVisible();

    // Open thread messages, branch a message, and send a follow-up.
    await userEvent.click(screen.getByRole("button", { name: "Messages" }));
    await expect.element(screen.getByText("P95 latency is 120ms.")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Branch" }));
    await vi.waitFor(() =>
      expect(state.agentTaskAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          _tag: "branch",
          agentId: dana.id,
          sourceThreadId: activeTask.threadId,
          messageId: "msg-at-1",
          title: "Branch: Audit API latency",
        },
      }),
    );

    await userEvent.type(screen.getByLabelText("Send follow-up message"), "Check DB pool next");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() =>
      expect(state.agentTaskAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: {
          _tag: "message",
          agentId: dana.id,
          taskId: activeTask.id,
          text: "Check DB pool next",
        },
      }),
    );

    // Stop and close active task.
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    await vi.waitFor(() =>
      expect(state.agentTaskAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { _tag: "stop", agentId: dana.id, taskId: activeTask.id },
      }),
    );

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      await userEvent.click(screen.getByRole("button", { name: "Close" }));
      await vi.waitFor(() =>
        expect(state.agentTaskAction).toHaveBeenCalledWith(expect.anything(), {
          environmentId: laptop,
          input: { _tag: "close", agentId: dana.id, taskId: activeTask.id },
        }),
      );
      expect(confirmSpy).toHaveBeenCalledOnce();
    } finally {
      confirmSpy.mockRestore();
    }

    // Expand archived tasks and reopen one.
    await userEvent.click(screen.getByRole("button", { name: /Archived task threads/ }));
    await expect.element(screen.getByText("Old release notes")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await vi.waitFor(() =>
      expect(state.agentTaskAction).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { _tag: "reopen", agentId: dana.id, taskId: archivedTask.id },
      }),
    );
  });

  it("searches conversations across channels, DMs, and tasks with pagination and jumps on click", async () => {
    state.conversationSearch.mockReset();
    state.conversationSearch.mockImplementation(
      (_registry: unknown, payload: { input: { query: string; cursor?: string | null } }) => {
        if (payload.input.cursor === "page-2") {
          return Effect.succeed({
            results: [
              {
                kind: "dm" as const,
                conversationId: "thread-dm-1",
                conversationTitle: "Dana DM",
                agentId: dana.id,
                messageId: "msg-dm-1",
                authorName: "Dana",
                text: "Deployment checklist ready",
                snippet: "Deployment checklist ready",
                createdAt: "2026-12-19T08:10:00.000Z",
              },
            ],
            nextCursor: null,
            total: 2,
          });
        }
        return Effect.succeed({
          results: [
            {
              kind: "channel" as const,
              conversationId: "launch",
              conversationTitle: "#Launch",
              agentId: otto.id,
              messageId: "msg-ch-1",
              authorName: "Otto",
              text: "Deployment window starts at 9am",
              snippet: "Deployment window starts at 9am",
              createdAt: "2026-12-19T09:00:00.000Z",
            },
          ],
          nextCursor: "page-2",
          total: 2,
        });
      },
    );

    const onClose = vi.fn();
    const env = {
      environmentId: laptop,
      label: "Laptop",
      bots: AsyncResult.success({ bots: [dana, otto], removed: [] }),
      channels: AsyncResult.success({ channels: [] }),
    } as never;

    await using screen = await render(
      <OpenBotGlobalSearchContent environments={[env]} close={onClose} />,
    );

    await userEvent.type(
      screen.getByLabelText("Search all bot and channel conversations"),
      "Deployment",
    );
    await userEvent.click(screen.getByRole("button", { name: "Search" }));

    await vi.waitFor(() =>
      expect(state.conversationSearch).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { query: "Deployment", limit: 20 },
      }),
    );

    await expect.element(screen.getByText("#Launch")).toBeVisible();
    await expect.element(screen.getByText("2 results")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await vi.waitFor(() =>
      expect(state.conversationSearch).toHaveBeenCalledWith(expect.anything(), {
        environmentId: laptop,
        input: { query: "Deployment", cursor: "page-2", limit: 20 },
      }),
    );
    await expect.element(screen.getByText("Dana DM")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /#Launch/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.router?.state.location.pathname).toBe(`/channels/${laptop}/launch`);
    expect(peekChannelMessageJump(laptop, "launch")?.messageId).toBe("msg-ch-1");
    clearChannelMessageJump(laptop, "launch", "msg-ch-1");
  });

  it("auto-expands and loads messages when AgentTasksPanel receives focusTaskId", async () => {
    const prevAgentTasks = state.agentTasks;
    const focusedTask = {
      id: "atask-focus-1",
      agentId: dana.id,
      threadId: ThreadId.make("thread-at-focus"),
      title: "Focused migration task",
      brief: "Check migration status",
      origin: "user" as const,
      sourceThreadId: null,
      sourceMessageId: null,
      state: "idle" as const,
      outcome: null,
      progress: null,
      queuedCount: 0,
      createdAt: "2026-12-19T08:00:00.000Z",
      updatedAt: "2026-12-19T08:05:00.000Z",
      closedAt: null,
    };
    state.agentTasks = Atom.make(AsyncResult.success({ tasks: [focusedTask], archivedCount: 0 }));
    state.agentTaskAction.mockReset();
    state.agentTaskAction.mockImplementation(
      (_registry: unknown, payload: { input: { _tag: string } }) => {
        if (payload.input._tag === "threadMessages") {
          return Effect.succeed({
            _tag: "messages" as const,
            messages: [
              {
                id: "msg-focus-1",
                taskId: focusedTask.id,
                role: "assistant" as const,
                text: "Migration verified cleanly.",
                createdAt: "2026-12-19T08:04:00.000Z",
              },
            ],
          });
        }
        return Effect.succeed({ _tag: "task" as const, task: focusedTask });
      },
    );
    onTestFinished(() => {
      state.agentTasks = prevAgentTasks;
    });

    await using screen = await render(
      <AgentTasksPanel environmentId={laptop} bots={[dana, otto]} focusTaskId={focusedTask.id} />,
    );

    await expect.element(screen.getByText("Migration verified cleanly.")).toBeVisible();
  });
});
