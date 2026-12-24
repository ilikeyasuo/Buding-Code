// oxlint-disable effecttsgo/node-builtin-import -- ChannelImages subclass methods are synchronous or context-free and read attachments via Node fs/path.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX } from "@t3tools/contracts/openbotChannels";
import { ChannelImages, channelFailure, isValidAvatarImage } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";

import {
  createAttachmentId,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
type PictureMimeType = keyof typeof EXTENSIONS;
const UUID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z]+$/u;

const segmentOf = (key: string) => toSafeThreadAttachmentSegment(`openbot-${key}`);

/** Saves a picture as a T3 attachment under `key`, returning its file and its prefixed url. */
export const writePicture = (attachmentsDir: string) =>
  Effect.fn("ChannelPictures.write")(function* (
    key: string,
    image: Parameters<ChannelImages["write"]>[1],
  ) {
    if (!isValidAvatarImage(image.mimeType, image.bytes))
      return yield* channelFailure("The picture is not a PNG, JPEG or WebP image.");
    const id = createAttachmentId(`openbot-${key}`);
    if (id === null) return yield* channelFailure(`No picture for ${key}.`);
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

/** The file and type of a picture `writePicture` saved, or null for any other url. */
export const resolvePicture = (attachmentsDir: string, url: string | null | undefined) => {
  if (!url?.startsWith(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX)) return null;
  const id = url.slice(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX.length);
  const path = resolveAttachmentPathById({ attachmentsDir, attachmentId: id });
  if (path === null) return null;
  const extension = NodePath.extname(path).slice(1);
  const mimeType =
    (Object.keys(EXTENSIONS) as PictureMimeType[]).find((type) => EXTENSIONS[type] === extension) ??
    "image/png";
  return { path, mimeType, version: id };
};

/** Deletes every picture saved under `key`. */
export const removePictures = Effect.fn("ChannelPictures.remove")(function* (
  attachmentsDir: string,
  key: string,
) {
  const segment = segmentOf(key);
  if (segment === null || !NodeFS.existsSync(attachmentsDir)) return;
  const files = yield* Effect.promise(() => NodeFSP.readdir(attachmentsDir));
  const matching = files.filter(
    // The uuid must follow at once, so bot-a never claims bot-a-2's pictures.
    (file) => file.startsWith(`${segment}-`) && UUID_FILE.test(file.slice(segment.length + 1)),
  );
  yield* Effect.forEach(
    matching,
    (file) =>
      Effect.promise(() => NodeFSP.rm(NodePath.join(attachmentsDir, file), { force: true })),
    { concurrency: 8, discard: true },
  );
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
    if (!channel.imageUrl?.startsWith(OPENBOT_CHANNEL_IMAGE_ATTACHMENT_PREFIX))
      return super.resolve(channel);
    return resolvePicture(this.#attachmentsDir, channel.imageUrl);
  }

  override removeAll(channelId: string): Effect.Effect<void> {
    return super
      .removeAll(channelId)
      .pipe(Effect.andThen(removePictures(this.#attachmentsDir, channelId)));
  }
}
