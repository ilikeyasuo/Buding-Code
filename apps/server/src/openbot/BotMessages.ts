import {
  type ChatAttachment,
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { type AttachmentSummary, type MailboxStore, folderInside } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import type { BotRegistry } from "./BotRegistry.ts";

type FileCopy = AttachmentSummary & { path: string };

export const toChatAttachment = (summary: AttachmentSummary): ChatAttachment => ({
  type: summary.kind,
  id: ChatAttachmentId.make(summary.id),
  name: summary.name,
  mimeType: summary.mimeType,
  sizeBytes: summary.size,
});

export const replyKey = (deliveryId: string) => `teammate-reply:${deliveryId}`;

/** Snapshot attachments before publishing a delivery so later edits cannot change the message. */
export const makeBotMessages = Effect.fn("BotMessages.make")(function* (
  bots: BotRegistry,
  mailbox: MailboxStore,
  attachmentsDir: string,
  schedule: (agentId: string) => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const copy = Effect.fn("BotMessages.copy")(function* (
    workspace: string,
    source: string,
    threadId: string,
  ) {
    if (!workspace) return yield* Effect.fail("The sender has no workspace.");
    const root = yield* fs.realPath(workspace);
    const file = yield* fs.realPath(path.resolve(workspace, source));
    if (!folderInside(root, file)) return yield* Effect.fail("Share files inside your workspace.");
    const info = yield* fs.stat(file);
    const mimeType = Option.getOrElse(Mime.getType(file), () => "application/octet-stream");
    const image = mimeType.startsWith("image/");
    if (
      info.type != "File" ||
      info.size > (image ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES : PROVIDER_SEND_TURN_MAX_FILE_BYTES)
    )
      return yield* Effect.fail("Only regular files within the attachment size limit can be sent.");
    const id = createAttachmentId(threadId);
    if (!id) return yield* Effect.fail("Invalid sender thread.");
    const attachment = {
      type: image ? ("image" as const) : ("file" as const),
      id: ChatAttachmentId.make(id),
      name: path.basename(file),
      mimeType,
      sizeBytes: Number(info.size),
    };
    const target = resolveAttachmentPath({ attachmentsDir, attachment });
    if (!target) return yield* Effect.fail("Invalid attachment name.");
    yield* fs.makeDirectory(attachmentsDir, { recursive: true });
    yield* fs
      .copyFile(file, target)
      .pipe(Effect.onError(() => fs.remove(target, { force: true }).pipe(Effect.ignore)));
    return {
      id,
      name: attachment.name,
      size: attachment.sizeBytes,
      mimeType,
      path: target,
      kind: attachment.type,
      previewKind: image
        ? "image"
        : mimeType == "application/pdf"
          ? "pdf"
          : mimeType.startsWith("text/")
            ? "text"
            : "none",
      previewUrl: null,
    } satisfies FileCopy;
  });
  return Effect.fn("BotMessages.send")(function* (
    senderId: string,
    threadId: string,
    input: {
      readonly recipientAgentIds: readonly string[];
      readonly text: string;
      readonly paths?: readonly string[] | undefined;
      readonly replyToMessageId?: string | null | undefined;
      readonly expectsReply?: boolean | undefined;
    },
  ) {
    const sender = bots.get(senderId);
    const recipients = [...input.recipientAgentIds];
    if (new Set(recipients).size != recipients.length)
      return yield* Effect.fail("Duplicate recipients are not allowed.");
    const selfNote = recipients.length == 1 && recipients[0] == senderId;
    if (
      !sender ||
      !recipients.length ||
      (!selfNote && recipients.some((id) => id == senderId || !bots.has(id)))
    )
      return yield* Effect.fail("Choose one or more other active bots.");
    const reference = input.replyToMessageId
      ?.trim()
      .replace(/^"(.*)"$/s, "$1")
      .trim();
    const original = selfNote
      ? undefined
      : reference
        ? mailbox.receivedMessage(senderId, reference)
        : recipients.length == 1
          ? mailbox.activeRequest(senderId, threadId, recipients[0]!)
          : undefined;
    if (
      reference &&
      (!original?.senderTaskId ||
        original.delivery.sender.kind != "agent" ||
        recipients.length != 1 ||
        recipients[0] != original.delivery.sender.agentId)
    )
      return yield* Effect.fail("A reply must go to the sender of a message you received.");
    const key = original && replyKey(original.delivery.id);
    if (key && mailbox.deliveryForKey(key))
      return yield* Effect.fail("This message already has a reply.");
    const managedAttachments: FileCopy[] = [];
    return yield* Effect.gen(function* () {
      for (const source of input.paths ?? [])
        managedAttachments.push(yield* copy(sender.workspacePath, source, threadId));
      if (key && mailbox.deliveryForKey(key))
        return yield* Effect.fail("This message already has a reply.");
      const receipt = yield* mailbox.enqueue({
        sender: { kind: "agent", agentId: senderId },
        ...(selfNote ? {} : { senderTaskId: threadId }),
        recipientAgentIds: recipients,
        text: input.text,
        managedAttachments,
        expectsReply: selfNote || original ? false : input.expectsReply !== false,
        ...(original && original.senderTaskId && key
          ? {
              taskId: original.senderTaskId,
              replyToMessageId: original.delivery.messageId,
              idempotencyKey: key,
            }
          : {}),
      });
      for (const item of receipt.deliveries) schedule(item.recipientAgentId);
      return receipt;
    }).pipe(
      Effect.onError(() =>
        Effect.forEach(
          managedAttachments,
          (file) => fs.remove(file.path, { force: true }).pipe(Effect.ignore),
          { discard: true },
        ),
      ),
    );
  });
});
