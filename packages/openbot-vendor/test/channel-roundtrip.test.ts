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

  it.effect(
    "prepareImportedAttachments persists inline and path files and discardDraft removes them",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { mailbox, directory } = yield* channelService;
          const sourceFile = NodePath.join(directory, "report.txt");
          NodeFS.writeFileSync(sourceFile, "quarterly metrics");
          const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

          const drafts = yield* mailbox.prepareImportedAttachments(
            [sourceFile],
            [{ name: "screen.png", bytes: pngBytes, mimeType: "image/png" }],
          );
          expect(drafts).toHaveLength(2);
          expect(drafts[0]).toMatchObject({
            name: "report.txt",
            mimeType: "text/plain",
            kind: "file",
            previewKind: "text",
          });
          expect(drafts[1]).toMatchObject({
            name: "screen.png",
            mimeType: "image/png",
            size: pngBytes.byteLength,
            kind: "image",
            previewKind: "image",
          });

          const resolvedReport = yield* mailbox.resolveAttachment(drafts[0]!.id);
          const resolvedScreen = yield* mailbox.resolveAttachment(drafts[1]!.id);
          expect(resolvedReport).not.toBeNull();
          expect(resolvedScreen).not.toBeNull();
          expect(NodeFS.readFileSync(resolvedReport!.path, "utf8")).toBe("quarterly metrics");
          expect(NodeFS.readFileSync(resolvedScreen!.path).equals(pngBytes)).toBe(true);

          const receipt = yield* mailbox.enqueue({
            sender: { kind: "user" },
            recipientAgentIds: ["bot-a"],
            text: "Review attached files",
            draftIds: drafts.map((draft) => draft.id),
          });
          const deliveryId = receipt.deliveries[0]!.id;
          const delivery = mailbox.getDelivery(deliveryId);
          expect(delivery?.managedAttachments.map((item) => item.id)).toEqual(
            drafts.map((draft) => draft.id),
          );
          expect(mailbox.deliveryAttachments(deliveryId).map((item) => item.id)).toEqual(
            drafts.map((draft) => draft.id),
          );

          yield* mailbox.discardDraft(drafts[1]!.id);
          expect(yield* mailbox.resolveAttachment(drafts[1]!.id)).toBeNull();
          expect(NodeFS.existsSync(resolvedScreen!.path)).toBe(false);
          expect(NodeFS.existsSync(resolvedReport!.path)).toBe(true);
        }),
      ),
  );
});
