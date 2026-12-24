import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotWorkflowFileAction,
  OpenBotWorkflowFileResult,
} from "@t3tools/contracts/openbotWorkflowFiles";
import {
  ATTACHMENT_LIMITS,
  createWorkflowFileExporter,
  redactSecrets,
} from "@t3tools/openbot-vendor";
import { WORKFLOW_ASSET_TYPES } from "@t3tools/openbot-vendor/workflow";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import packageJson from "../../package.json" with { type: "json" };
import { resolveAttachmentPath } from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import {
  attachmentIsPendingUpload,
  claimPendingAttachments,
  releaseClaimedAttachments,
} from "../orchestration-v2/AttachmentClaims.ts";
import type { DocumentText } from "../provider/DocumentText.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

export const makeWorkflowFiles = Effect.fn("OpenBot.makeWorkflowFiles")(function* (
  channels: OpenBotChannels["Service"],
) {
  const { service, bots, mailbox, workflows } = channels;
  const fs = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig;
  const claiming = yield* Effect.context<ServerConfig | FileSystem.FileSystem | DocumentText>();
  const exporter = createWorkflowFileExporter({
    agents: () => bots.list(),
    channelName: (id) => (service.store.exists(id) ? service.store.get(id).name : null),
    attachment: (id) => mailbox.resolveAttachment(id).pipe(Effect.orElseSucceed(() => null)),
    timezone: () => channels.adminPolicies.effectiveTimezone(),
    appVersion: packageJson.version,
  });

  const run = Effect.fn("OpenBot.workflowFile")(function* (
    input: OpenBotWorkflowFileAction,
  ): Effect.fn.Return<OpenBotWorkflowFileResult, OpenBotChannelError> {
    switch (input._tag) {
      case "asset": {
        const { attachment } = input;
        if (!attachmentIsPendingUpload(attachment))
          return yield* refused("Choose a new upload for this workflow.");
        if (!WORKFLOW_ASSET_TYPES.has(attachment.mimeType.toLowerCase()))
          return yield* refused("Choose a supported picture, video or audio file.");
        if (attachment.sizeBytes > ATTACHMENT_LIMITS.fileBytes)
          return yield* refused("The file exceeds the workflow attachment limit.");
        const upload = yield* claimPendingAttachments({
          threadId: "openbot-workflow",
          attachments: [attachment],
        }).pipe(
          Effect.provide(claiming),
          Effect.mapError((error) => refused(error.message)),
        );
        const keep = Effect.gen(function* () {
          const file = upload.attachments[0];
          if (!file) return yield* refused("The workflow upload is unavailable.");
          const path = resolveAttachmentPath({ attachmentsDir, attachment: file });
          if (!path) return yield* refused("Invalid workflow attachment.");
          const { id, name, mimeType } = file;
          const image = mimeType.startsWith("image/");
          yield* mailbox
            .keepWorkflowAsset({
              id,
              name,
              mimeType,
              path,
              size: file.sizeBytes,
              kind: image ? "image" : "file",
              previewKind: image ? "image" : "none",
              previewUrl: null,
            })
            .pipe(Effect.mapError(() => refused("Could not save the workflow attachment.")));
          return { _tag: "asset", id, name, mimeType } as const;
        });
        return yield* keep.pipe(
          Effect.onError(() =>
            releaseClaimedAttachments(upload.claimedPaths).pipe(Effect.provide(claiming)),
          ),
          Effect.uninterruptible,
        );
      }
      case "gallery": {
        const uploads = yield* mailbox
          .workflowAssets()
          .pipe(Effect.mapError(() => refused("Could not open the workflow library.")));
        const available = yield* Effect.forEach(
          uploads,
          ({ id, name, mimeType, path }) =>
            fs.exists(path).pipe(
              Effect.orElseSucceed(() => false),
              Effect.map((found) => (found ? [{ id, name, mimeType }] : [])),
            ),
          { concurrency: 12 },
        );
        return { _tag: "gallery", files: available.flat() };
      }
      case "export": {
        const detail = yield* workflows.runtime
          .get(input.workflowId)
          .pipe(Effect.mapError(() => refused("Could not open the workflow.")));
        if (detail.needsNewerApp)
          return yield* refused("Update the host before exporting this workflow.");
        const source = yield* exporter.source(detail);
        // A step's custom name may itself be the field that blocked export.
        if (source.problem?.kind == "secret")
          for (const field of source.problem.fields) field.step = redactSecrets(field.step);
        return { _tag: "export", ...source };
      }
    }
  });
  return (input: OpenBotWorkflowFileAction) =>
    run(input).pipe(Effect.map((result) => ({ _tag: "file", result }) as const));
});
