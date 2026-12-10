// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX } from "@t3tools/contracts";
import { ChannelImages, channelFailure } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";

import {
  createAttachmentId,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type PictureMimeType = keyof typeof EXTENSIONS;

const segmentOf = (channelId: string) => toSafeThreadAttachmentSegment(`openbot-${channelId}`);

const writePicture = (attachmentsDir: string) =>
  Effect.fn("ChannelPictures.write")(function* (
    channelId: string,
    image: Parameters<ChannelImages["write"]>[1],
  ) {
    const id = createAttachmentId(`openbot-${channelId}`);
    if (id === null) return yield* channelFailure(`No picture for channel ${channelId}.`);
    const path = NodePath.join(attachmentsDir, `${id}.${EXTENSIONS[image.mimeType]}`);
    yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(attachmentsDir, { recursive: true });
        await NodeFSP.writeFile(path, image.bytes);
      },
      catch: channelFailure,
    });
    return { path, url: `${OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX}${id}` };
  });

/**
 * OpenBot's channel pictures, kept as T3 attachments: T3 serves an attachment by id to every
 * client, local or remote, so the picture needs no route of its own.
 */
export class ChannelPictures extends ChannelImages {
  readonly #attachmentsDir: string;
  override readonly write: ChannelImages["write"];

  constructor(attachmentsDir: string, root: string) {
    super(root);
    this.#attachmentsDir = attachmentsDir;
    this.write = writePicture(attachmentsDir);
  }

  override resolve(channel: Parameters<ChannelImages["resolve"]>[0]) {
    const url = channel.imageUrl;
    if (!url?.startsWith(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX)) return super.resolve(channel);
    const id = url.slice(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX.length);
    const path = resolveAttachmentPathById({
      attachmentsDir: this.#attachmentsDir,
      attachmentId: id,
    });
    if (path === null) return null;
    const extension = NodePath.extname(path).slice(1);
    const mimeType =
      (Object.keys(EXTENSIONS) as PictureMimeType[]).find(
        (type) => EXTENSIONS[type] === extension,
      ) ?? "image/png";
    return { path, mimeType, version: id };
  }

  override removeAll(channelId: string): Effect.Effect<void> {
    const segment = segmentOf(channelId);
    const directory = this.#attachmentsDir;
    return super.removeAll(channelId).pipe(
      Effect.andThen(
        Effect.promise(async () => {
          if (segment === null || !NodeFS.existsSync(directory)) return;
          const files = await NodeFSP.readdir(directory);
          await Promise.all(
            files
              .filter((file) => file.startsWith(`${segment}-`))
              .map((file) => NodeFSP.rm(NodePath.join(directory, file), { force: true })),
          );
        }),
      ),
    );
  }
}
