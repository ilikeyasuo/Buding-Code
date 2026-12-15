import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ChatAttachment, ChatAttachmentId } from "./chatAttachment.ts";

export const OpenBotWorkflowFileAction = Schema.Union([
  Schema.TaggedStruct("asset", {
    /** A pending upload. The host claims a durable copy for the workflow library. */
    attachment: ChatAttachment,
  }),
  Schema.TaggedStruct("gallery", {}),
  Schema.TaggedStruct("export", {
    /** The host reads the saved graph and checks it for secrets before returning any file data. */
    workflowId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  }),
]);
export type OpenBotWorkflowFileAction = typeof OpenBotWorkflowFileAction.Type;

const asset = {
  /** Committed attachment ID on this environment. */
  id: ChatAttachmentId,
  /** Display name used by the asset node. */
  name: Schema.String,
  /** Determines whether the asset supplies a picture, video or audio. */
  mimeType: Schema.String,
};
const location = {
  /** ID of the step whose file or field prevented export. */
  node: Schema.String,
  /** Step label at the time of export. */
  step: Schema.String,
};
const problem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("secret"),
    /** Names of suspected secret fields, without their contents. */
    fields: Schema.mutable(Schema.Array(Schema.Struct({ ...location, field: Schema.String }))),
  }),
  Schema.Struct({ kind: Schema.Literal("asset-missing"), ...location }),
  Schema.Struct({ kind: Schema.Literal("asset-too-large"), ...location }),
  Schema.Struct({ kind: Schema.Literal("too-large") }),
]);

export const OpenBotWorkflowFileResult = Schema.Union([
  Schema.TaggedStruct("asset", asset),
  Schema.TaggedStruct("gallery", {
    /** Available images and clips on the host, newest first. */
    files: Schema.Array(Schema.Struct(asset)),
  }),
  Schema.TaggedStruct("export", {
    /** Portable JSON without embedded bytes, or null when a problem blocks export. */
    text: Schema.NullOr(Schema.String),
    /** The client downloads these through the environment's authorized attachment URLs. */
    assets: Schema.mutable(
      Schema.Array(
        Schema.Struct({
          ...location,
          /** Portable reference inside the exported file. */
          key: Schema.String,
          /** Attachment ID on the exporting host. */
          fileId: ChatAttachmentId,
        }),
      ),
    ),
    /** Failure reported by OpenBot's portable workflow codec. */
    problem: Schema.NullOr(problem),
  }),
]);
export type OpenBotWorkflowFileResult = typeof OpenBotWorkflowFileResult.Type;
