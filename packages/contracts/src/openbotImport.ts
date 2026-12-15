import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Keep a base64-encoded part below a 1 MiB WebSocket frame, including the RPC envelope.
export const OPENBOT_IMPORT_PART_BYTES = 512 * 1024;
const id = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const key = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u),
);
// Hermes profiles allow underscores and trailing separators, unlike exported ZIP keys.
const hermesKey = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u));
const hermesItemId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(144));
export const OpenBotApplyHermes = Schema.TaggedStruct("applyHermes", {
  /** Single-use token for the profiles read by this session. */
  token: id,
  /** The included profiles and the explicit approvals for each of them. */
  profiles: Schema.Array(
    Schema.Struct({
      /** Key from the corresponding preview. */
      key: hermesKey,
      /** Only reviewed script-bearing skills and MCP servers may appear here. */
      allow: Schema.Array(hermesItemId).check(Schema.isMaxLength(96)),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
export const OpenBotImportInput = Schema.Union([
  Schema.TaggedStruct("readHermes", {
    /** Native desktop selection. Remote clients may read only the host's Hermes home. */
    directory: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
  }),
  Schema.TaggedStruct("discardHermes", {
    /** Token of the preview being closed. */
    token: id,
  }),
  OpenBotApplyHermes,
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
const skipped = Schema.Array(
  Schema.Struct({
    key: Schema.Union([key, hermesKey]),
    name: Schema.String,
    reason: Schema.String,
  }),
);
const hermesItem = Schema.Struct({
  /** Per-profile key used when approving an item. */
  id: hermesItemId,
  /** Kind of source data represented by this row. */
  kind: Schema.Literals([
    "instructions",
    "memories",
    "skills",
    "skill",
    "builtInSkills",
    "mcpServer",
    "routines",
    "routine",
    "terminal",
    "gateway",
    "secrets",
    "history",
  ]),
  /** The host imports ready items automatically and requires consent for approve items. */
  status: Schema.Literals(["ready", "approve", "skipped"]),
  /** Display names only, never secret values. */
  names: Schema.Array(Schema.String.check(Schema.isMaxLength(128))).check(Schema.isMaxLength(64)),
  /** Number of entries, or character count for instructions. */
  count: NonNegativeInt,
  /** Why this item needs approval or cannot be imported. */
  reason: Schema.NullOr(
    Schema.Literals([
      "defaultSoul",
      "scripts",
      "unsafeFile",
      "invalidSkill",
      "duplicateSkill",
      "builtIn",
      "mcpOff",
      "mcpNameTaken",
      "routineSchedule",
      "routineScript",
      "terminalBackend",
      "gateway",
      "secrets",
      "history",
    ]),
  ),
});
const hermesPreview = Schema.TaggedStruct("hermesPreview", {
  /** Identifies this host-side snapshot. */
  token: id,
  /** Display path of the Hermes home on the host. */
  home: Schema.String,
  /** Review data for the default and named profiles, without their contents. */
  profiles: Schema.Array(
    Schema.Struct({
      /** Profile directory key within the Hermes home. */
      key: hermesKey,
      /** Name for a newly created bot. */
      name: Schema.String,
      /** Display path for this profile. */
      path: Schema.String,
      /** Hermes model label for review only. */
      model: Schema.NullOr(Schema.String),
      /** Prior import target in this environment, if it still exists. */
      agent: Schema.NullOr(Schema.Struct({ id, name: Schema.String })),
      /** Items and their consent requirements. */
      items: Schema.Array(hermesItem).check(Schema.isMaxLength(96)),
    }),
  ).check(Schema.isMaxLength(64)),
});
export const OpenBotImportResult = Schema.Union([
  hermesPreview,
  Schema.TaggedStruct("hermesMissing", {
    /** Initial folder for the local desktop picker. Remote clients cannot select a path. */
    home: Schema.NullOr(Schema.String),
  }),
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
