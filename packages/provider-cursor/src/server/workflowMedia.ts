import type { SDKModel } from "@cursor/sdk";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { ProviderWorkflowMedia } from "@t3tools/provider-core/server/driver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { CursorAuth } from "./auth.ts";
import { type CursorAgentSdkRunner, isCursorUsageLimitError } from "./CursorAgentSdk.ts";
import { cursorSdkModelSelection } from "./sdkModel.ts";

const failed = (cause: unknown) => ({
  message: isCursorUsageLimitError(cause)
    ? "The selected Grok Build account has reached its usage limit."
    : "Grok Build could not generate the workflow image.",
});

export const makeCursorWorkflowMedia = Effect.fn("CursorWorkflowMedia.make")(function* (
  auth: Pick<CursorAuth, "requireApiKey" | "withAccess">,
  runner: Pick<CursorAgentSdkRunner["Service"], "open">,
  getModels: () => ReadonlyArray<ServerProviderModel>,
  getSdkModels: () => ReadonlyArray<SDKModel>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const generate: ProviderWorkflowMedia["generate"] = Effect.fn("CursorWorkflowMedia.generate")(
    function* ({ cwd, instructions, prompt, images, modelSelection }) {
      const apiKey = yield* auth.requireApiKey;
      // A user sandbox.json can expand the workspace even when settingSources is empty.
      if (yield* fs.exists(path.join(yield* HostProcess.HomeDirectory, ".cursor", "sandbox.json")))
        return yield* Effect.fail({
          message: "Grok Build cannot isolate generation with a custom sandbox configuration.",
        });
      const stateRoot = yield* fs.makeTempDirectoryScoped({ prefix: "openbot-media-state-" });
      const id = path.basename(cwd);
      const session = yield* Effect.acquireRelease(
        runner.open({
          operation: "create",
          threadId: ThreadId.make(id),
          providerSessionId: ProviderSessionId.make(id),
          stateRoot,
          options: {
            apiKey,
            mode: "agent",
            model: cursorSdkModelSelection(modelSelection, getModels(), getSdkModels()),
            tools: ["generateImage"],
            local: {
              cwd,
              autoReview: false,
              sandboxOptions: { enabled: true },
              settingSources: [],
            },
          },
        }),
        (opened) => opened.close.pipe(Effect.ignore),
      );
      const text = [instructions.base, instructions.developer, prompt].join("\n\n");
      const references = yield* Effect.forEach(images, ({ path, mimeType }) =>
        fs
          .readFile(path)
          .pipe(Effect.map((bytes) => ({ data: Buffer.from(bytes).toString("base64"), mimeType }))),
      );
      const made: { path: string | null; encoded: string | null } = { path: null, encoded: null };
      const run = yield* session.send({
        message: references.length ? { text, images: references } : text,
        onDelta: (update) =>
          Effect.sync(() => {
            if (update.type != "tool-call-completed") return;
            const call = update.toolCall;
            if (call.type != "generateImage" || call.result?.status != "success") return;
            const { filePath, imageData } = call.result.value;
            made.encoded = imageData.length ? imageData : null;
            made.path = !made.encoded && filePath.length ? path.resolve(cwd, filePath) : null;
          }),
      });
      const result = yield* run.wait.pipe(Effect.onInterrupt(() => run.cancel.pipe(Effect.ignore)));
      if (result.status != "finished" || (!made.path && !made.encoded))
        return yield* Effect.fail(result.error);
      return made;
    },
    auth.withAccess,
    Effect.mapError(failed),
  );
  return { provider: "grok", video: false, generate } satisfies ProviderWorkflowMedia;
});
