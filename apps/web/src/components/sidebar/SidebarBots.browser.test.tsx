import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type OpenBotBot, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
import { BotsSidebar } from "./SidebarBots";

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
});
const dana = bot("dana", "Dana", "Designer");
const otto = bot("otto", "Otto", "Ops");
const environment = (
  environmentId: EnvironmentId,
  label: string,
  bots: ReadonlyArray<OpenBotBot>,
): OpenBotEnvironment => ({
  environmentId,
  label,
  bots: AsyncResult.success({ bots, removed: [] }),
});
const dm = (id: string, projectId: ProjectId, title: string, updatedAt: string) =>
  makeThreadFixture({
    environmentId: laptop,
    id: ThreadId.make(id),
    projectId,
    title,
    updatedAt,
  });

vi.mock("../../state/botProjects", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../BotDialog", () => ({ openBotDialog: vi.fn(), useRemoveBot: () => vi.fn() }));
vi.mock("../../localApi", { spy: true });

const renderSidebar = () =>
  render(
    <SidebarProvider>
      <BotsSidebar />
    </SidebarProvider>,
  );

describe("BotsSidebar", () => {
  it("opens a bot's latest DM, or starts one when it has none", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([
      environment(laptop, "Laptop", [dana, otto]),
    ]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      dm("dm-old", dana.projectId, "Old idea", "2026-12-01T00:00:00.000Z"),
      dm("dm-new", dana.projectId, "Logo ideas", "2026-12-09T00:00:00.000Z"),
      dm("other-1", ProjectId.make("app"), "Fix login", "2026-12-10T00:00:00.000Z"),
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useNewThreadHandler).mockReturnValue(startThread);
    await using screen = await renderSidebar();

    await expect.element(screen.getByText("Designer")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: /Bots\s*2/ })).toBeVisible();
    expect(screen.getByText("Logo ideas").query()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /^Dana/ }));
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/laptop/dm-new");

    await userEvent.click(screen.getByRole("button", { name: /^Otto/ }));
    expect(startThread).toHaveBeenCalledExactlyOnceWith(scopeProjectRef(laptop, otto.projectId));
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

    await expect.element(screen.getByText("Designer")).toBeVisible();
    await expect.element(screen.getByText("Ops")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "VPS" }));
    expect(screen.getByText("Designer").query()).toBeNull();
    await expect.element(screen.getByText("Ops")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "New bot" }));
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
      "edit",
      "copy-path",
      "settings",
      "remove",
    ]);
  });
});
