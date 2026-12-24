import type { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { CodexSettings } from "@t3tools/contracts/settings";
import type { ProviderWorkflowMedia } from "@t3tools/provider-core/server/driver";
import { redactSecrets } from "@t3tools/openbot-vendor";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import { resolveCodexLaunchArgs } from "./codexLaunchArgs.ts";
import { withCodexAppServerClient } from "./CodexProvider.ts";
import { NO_AGENTS, TOOLLESS_FEATURES } from "./CodexToolless.ts";

type Request = Parameters<ProviderWorkflowMedia["generate"]>[0];
type Image = Extract<CodexSchema.V2ThreadItem, { type: "imageGeneration" }>;
const Thread = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) });
const Config = Schema.Struct({
  config: Schema.Struct({
    mcp_servers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
});
const failed = () => ({ message: "Codex could not generate the workflow image." });
const limited = () => ({ message: "The selected Codex account has reached its usage limit." });

const generateCodexWorkflowImage = Effect.fn("CodexWorkflowMedia.generate")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
  input: Request,
) {
  const { cwd, instructions, modelSelection, images, prompt } = input;
  const { model } = modelSelection;
  const effort = modelSelection.options?.some((option) => option.value == "low")
    ? { effort: "low" }
    : {};
  const { config } = yield* client.raw
    .request("config/read", { includeLayers: false })
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Config)), Effect.mapError(failed));
  const { thread } = yield* client.raw
    .request("thread/start", {
      cwd,
      model,
      ...effort,
      ephemeral: true,
      persistSession: false,
      profileGeneration: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      dynamicTools: [],
      runtimeWorkspaceRoots: [],
      environments: [],
      baseInstructions: instructions.base,
      developerInstructions: instructions.developer,
      config: {
        web_search: "disabled",
        mcp_servers: Object.fromEntries(
          Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
        ),
        features: { ...TOOLLESS_FEATURES, image_generation: true },
        agents: NO_AGENTS,
      },
    })
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Thread)), Effect.mapError(failed));
  const completed = yield* Deferred.make<Image, { message: string }>();
  let output: Image | undefined;
  let answer = "";
  yield* client.handleServerNotification("item/completed", ({ threadId, item }) =>
    Effect.sync(() => {
      if (threadId != thread.id) return;
      if (item.type == "imageGeneration") output = item;
      if (item.type == "agentMessage" && item.phase != "commentary") answer = item.text;
    }),
  );
  yield* client.handleServerNotification("turn/completed", ({ threadId, turn }) => {
    if (threadId != thread.id) return Effect.void;
    if (
      turn.error?.codexErrorInfo == "usageLimitExceeded" ||
      output?.failure?.type == "usageLimitExceeded"
    )
      return Deferred.fail(completed, limited()).pipe(Effect.asVoid);
    if (
      turn.status != "completed" ||
      !output ||
      output.status == "failed" ||
      output.status == "cancelled"
    ) {
      const reason = redactSecrets(answer).replace(/\s+/gu, " ").trim().slice(0, 500);
      return Deferred.fail(
        completed,
        reason ? { message: "Codex did not make an image. " + reason } : failed(),
      ).pipe(Effect.asVoid);
    }
    return Deferred.succeed(completed, output).pipe(Effect.asVoid);
  });
  yield* client.raw
    .request("turn/start", {
      threadId: thread.id,
      model,
      ...effort,
      input: [
        { type: "text", text: prompt },
        ...images.map(({ path }) => ({ type: "localImage", path })),
      ],
    })
    .pipe(Effect.mapError(failed));
  const image = yield* Effect.raceFirst(
    Deferred.await(completed),
    client.awaitTermination.pipe(Effect.mapError(failed)),
  );
  return { path: image.savedPath ?? null, encoded: image.result ?? null };
});

export const makeCodexWorkflowMedia = Effect.fn("CodexWorkflowMedia.make")(function* (
  runtime: Effect.Effect<
    { readonly config: CodexSettings; readonly environment: NodeJS.ProcessEnv },
    ProviderSetupError,
    Scope.Scope
  >,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const generate: ProviderWorkflowMedia["generate"] = Effect.fn("CodexWorkflowMedia.run")(
    function* (input) {
      const { config, environment } = yield* runtime.pipe(Effect.mapError(failed));
      const { client } = yield* withCodexAppServerClient({
        cwd: input.cwd,
        binaryPath: config.binaryPath,
        homePath: config.homePath,
        launchArgs: resolveCodexLaunchArgs(config.launchArgs, environment),
        environment,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError(failed),
      );
      return yield* generateCodexWorkflowImage(client, input);
    },
  );
  return { provider: "codex", video: false, generate } satisfies ProviderWorkflowMedia;
});
