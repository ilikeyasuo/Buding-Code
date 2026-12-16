// oxlint-disable effecttsgo/node-builtin-import -- vendor roundtrip test verifies Node fs/path mailbox persistence
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";

import {
  type AgentSummary,
  type ChannelHooks,
  ChannelImages,
  ChannelService,
  MailboxStore,
  OpenBotDatabase,
} from "../index";

const bot = (id: string, name: string): AgentSummary => ({
  id,
  name,
  title: "",
  description: "",
  notifications: false,
  provider: "claude",
  model: "claude-haiku-5-5",
  reasoningEffort: "medium",
  threadId: null,
  workspacePath: "/tmp",
  preview: "",
  updatedAt: null,
  avatarSeed: id,
  avatarHue: null,
  avatarUrl: null,
});

const channelService = Effect.acquireRelease(
  Effect.gen(function* () {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "openbot-channel-"));
    const database = new OpenBotDatabase(directory);
    yield* database.initialize();
    const mailbox = new MailboxStore(database);
    const changes = new Set<() => void>();
    const hooks: ChannelHooks = {
      agents: () => [bot("bot-a", "Ana")],
      generate: () => Effect.die(new Error("No routing model in this test.")),
      schedule: () => {},
      interrupt: () => Effect.void,
      busy: () => false,
      changed: () => changes.forEach((listener) => listener()),
      error: (error) => {
        throw error;
      },
    };
    const images = new ChannelImages(NodePath.join(directory, "images"));
    const service = new ChannelService(database, mailbox, images, hooks);
    return { service, mailbox, database, directory, changes };
  }),
  ({ service, database, directory }) =>
    service.stop().pipe(
      Effect.ignore,
      Effect.andThen(
        Effect.sync(() => {
          database.close();
          NodeFS.rmSync(directory, { recursive: true, force: true });
        }),
      ),
    ),
);

const actor = { id: "local", name: "Me" };

describe("vendored channel service on T3 seams", () => {
  it.effect("a user mention queues a delivery and prepares a packet", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { service, mailbox, changes } = yield* channelService;
        const delivered = yield* Deferred.make<void>();
        changes.add(() => {
          const linked = service.store.assignments("channel-1").some((item) => item.deliveryId);
          if (linked) Deferred.doneUnsafe(delivered, Effect.void);
        });

        yield* service.command(
          {
            type: "save",
            operationId: "save-1",
            channelId: "channel-1",
            draft: {
              name: "new-page",
              title: "New page",
              instructions: "",
              members: [{ agentId: "bot-a" }],
              leadAgentId: "bot-a",
            },
          },
          actor,
        );
        yield* service.command(
          {
            type: "send",
            operationId: "send-1",
            channelId: "channel-1",
            text: "@Ana hello",
            recipientAgentId: null,
            replyToMessageId: null,
            attachmentDraftIds: [],
          },
          actor,
        );
        yield* Deferred.await(delivered);

        const queued = mailbox.queued();
        expect(queued).toHaveLength(1);
        expect(queued[0]?.channelId).toBe("channel-1");
        expect(queued[0]?.delivery.recipientAgentId).toBe("bot-a");
        const packet = yield* service.prepare(queued[0]!);
        expect(packet?.threadId).toBeTruthy();
        expect(packet?.text).toContain("hello");
      }),
    ),
  );
});
