import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Keep a base64-encoded part below a 1 MiB WebSocket frame, including the RPC envelope.
export const OPENBOT_IMPORT_PART_BYTES = 512 * 1024;
const id = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const key = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u),
);
export const OpenBotImportInput = Schema.Union([
  Schema.TaggedStruct("open", {
    /** Total byte length of the selected ZIP, used to reserve disk space. */
    size: PositiveInt,
  }),
  Schema.TaggedStruct("part", {
    /** The host binds each upload to the authenticated session. */
    uploadId: id,
    /** Exact number of bytes acknowledged by the host. */
    offset: NonNegativeInt,
    /** One contiguous part of the ZIP. */
    bytes: Schema.Uint8ArrayFromBase64.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(OPENBOT_IMPORT_PART_BYTES),
    ),
  }),
  Schema.TaggedStruct("preview", { uploadId: id }),
  Schema.TaggedStruct("discard", { token: id }),
  Schema.TaggedStruct("apply", {
    /** Single-use token for the reviewed archive. */
    token: id,
    /** Manifest keys of the bots to create as new projects. */
    keys: Schema.Array(key).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    /** Channels to create from the selected members. */
    channelKeys: Schema.Array(key).check(Schema.isMaxLength(100)),
    /** Local time zone for schedules without a valid zone in the archive. */
    timezone: id,
  }),
]);
export type OpenBotImportInput = typeof OpenBotImportInput.Type;

const counts = {
  /** Stable key within the archive. */
  key,
  name: Schema.String,
  title: Schema.String,
  memoryCount: NonNegativeInt,
  routineCount: NonNegativeInt,
};
const preview = Schema.TaggedStruct("preview", {
  token: id,
  sourceApp: Schema.String,
  exportedAt: Schema.NullOr(Schema.String),
  agents: Schema.Array(
    Schema.Struct({
      ...counts,
      description: Schema.String,
      skillCount: NonNegativeInt,
      fileCount: NonNegativeInt,
      fileBytes: NonNegativeInt,
      /** Importing this name creates a separate bot, without replacing an existing one. */
      nameExists: Schema.Boolean,
    }),
  ),
  channels: Schema.Array(
    Schema.Struct({
      ...counts,
      /** References to agent keys in this manifest. */
      memberKeys: Schema.Array(key),
      leadKey: Schema.NullOr(key),
    }),
  ),
  warnings: Schema.Array(Schema.String),
});
const imported = Schema.Array(Schema.Struct({ id, name: Schema.String }));
const skipped = Schema.Array(Schema.Struct({ key, name: Schema.String, reason: Schema.String }));
export const OpenBotImportResult = Schema.Union([
  Schema.TaggedStruct("opened", { uploadId: id }),
  Schema.TaggedStruct("received", { received: PositiveInt }),
  preview,
  Schema.TaggedStruct("discarded", {}),
  Schema.TaggedStruct("imported", {
    agents: imported,
    channels: imported,
    /** Failures are isolated per bot or channel. */
    skipped,
    skippedChannels: skipped,
    warnings: Schema.Array(Schema.String),
  }),
]);
export type OpenBotImportResult = typeof OpenBotImportResult.Type;
