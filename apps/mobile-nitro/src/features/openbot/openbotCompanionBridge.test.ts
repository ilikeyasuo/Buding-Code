import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  buildCompanionCarSnapshot,
  buildCompanionWatchSnapshot,
  decodeWatchBridgeCommand,
  publishCompanionSnapshots,
  registerCompanionTransportAdapter,
} from "./openbotCompanionBridge.ts";

describe("openbotCompanionBridge (mobile-nitro)", () => {
  it("builds deduplicated watch and car snapshots and decodes companion commands", () => {
    const envId = EnvironmentId.make("env-1");
    const watch = buildCompanionWatchSnapshot({
      environmentId: envId,
      serverName: "Home Host",
      online: true,
      language: "en",
      watchKey: "Btestkey",
      bots: [],
      channels: [
        {
          id: "ch-1",
          name: "ops",
          title: "",
          instructions: "",
          members: [],
          leadAgentId: null,
          archived: false,
          revision: 1,
          createdAt: "2026-12-23T00:00:00.000Z",
          unreadCount: 2,
          activeTasks: 1,
          lastMessage: {
            authorName: "Ada",
            text: "Deploy complete",
            at: "2026-12-23T00:00:00.000Z",
          },
        },
      ],
      now: 12345,
    });

    const car = buildCompanionCarSnapshot(watch);
    expect(car.channels).toEqual([{ serverId: "env-1", id: "ch-1", name: "ops", unread: 2 }]);

    const updateWatchContext = vi.fn();
    const updateCarSnapshot = vi.fn();
    registerCompanionTransportAdapter({ updateWatchContext, updateCarSnapshot });
    publishCompanionSnapshots(watch);
    publishCompanionSnapshots({ ...watch, generatedAt: 99999 });
    expect(updateWatchContext).toHaveBeenCalledTimes(1);
    expect(updateCarSnapshot).toHaveBeenCalledTimes(1);
    registerCompanionTransportAdapter(null);

    expect(
      decodeWatchBridgeCommand(
        JSON.stringify({ type: "sendChannel", serverId: "env-1", channelId: "ch-1", text: "Hi" }),
      ),
    ).toEqual({ type: "sendChannel", serverId: "env-1", channelId: "ch-1", text: "Hi" });
    expect(
      decodeWatchBridgeCommand(
        JSON.stringify({ type: "send", serverId: "e", agentId: "a", text: "  " }),
      ),
    ).toBeNull();
  });
});
