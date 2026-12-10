import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type OpenBotBot, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { openBotNamePalette } from "../../commandPaletteBus";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarProvider } from "../ui/sidebar";
import { ChannelsSidebar } from "./SidebarChannels";

const environmentId = EnvironmentId.make("laptop");
const dana: OpenBotBot = {
  id: "bot-dana",
  name: "Dana",
  title: "Designer",
  projectId: ProjectId.make("project-dana"),
  workspacePath: "/state/bots/bot-dana",
  modelSelection: null,
  runtimeMode: "full-access",
};

vi.mock("../../state/botProjects", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../commandPaletteBus", () => ({ openBotNamePalette: vi.fn() }));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { bots: [dana], removed: [] },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

describe("ChannelsSidebar", () => {
  it("lists bots and opens one's DMs", async () => {
    vi.mocked(useOpenBotEnvironments).mockReturnValue([{ environmentId, label: "Laptop" }]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId,
        id: ThreadId.make("dm-1"),
        projectId: dana.projectId,
        title: "Logo ideas",
      }),
      makeThreadFixture({
        environmentId,
        id: ThreadId.make("other-1"),
        projectId: ProjectId.make("app"),
        title: "Fix login",
      }),
    ]);
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useNewThreadHandler).mockReturnValue(startThread);
    await using screen = await render(
      <SidebarProvider>
        <ChannelsSidebar />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Designer")).toBeVisible();
    expect(screen.getByText("Logo ideas").query()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Dana/ }));
    await expect.element(screen.getByRole("link", { name: "Logo ideas" })).toBeVisible();
    expect(screen.getByText("Fix login").query()).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "New message to Dana" }));
    expect(startThread).toHaveBeenCalledExactlyOnceWith(
      scopeProjectRef(environmentId, dana.projectId),
    );
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));
    expect(openBotNamePalette).toHaveBeenCalledExactlyOnceWith({ kind: "create", environmentId });
  });
});
