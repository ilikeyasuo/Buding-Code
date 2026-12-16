import {
  grokMediaItem,
  grokMediaKind,
  grokMediaToolKind,
  redactSecrets,
} from "@t3tools/openbot-vendor";
import { AcpRegistryDriver } from "@t3tools/provider-acp-registry/server/driver";
import { AcpRegistryCatalog } from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import { flattenSelectChoices } from "@t3tools/provider-acp/server/sessionConfig";
import type { ProviderWorkflowMedia } from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

type Request = Parameters<ProviderWorkflowMedia["generate"]>[0];
const failed = () => ({ message: "Grok could not generate the workflow media." });

// Keep the dedicated media profile in sync with OpenBot's grok-client.ts.
const GROK_NON_MEDIA_TOOLS = [
  "run_terminal_command",
  "read_file",
  "search_replace",
  "write",
  "list_dir",
  "grep",
  "kill_command_or_subagent",
  "get_command_or_subagent_output",
  "todo_write",
  "scheduler_create",
  "scheduler_delete",
  "scheduler_list",
  "monitor",
  "search_tool",
  "use_tool",
  "workflow",
  "enter_plan_mode",
  "exit_plan_mode",
  "ask_user_question",
  "send_feedback",
  "web_search",
  "web_fetch",
] as const;

const generateGrokWorkflowMedia = Effect.fn("GrokWorkflowMedia.generate")(function* (
  runtime: AcpSessionRuntime.AcpSessionRuntime["Service"],
  input: Request,
) {
  const fs = yield* FileSystem.FileSystem;
  const calls = new Map<string, { kind: "image" | "video"; arguments: unknown; result: unknown }>();
  const made: { path: string | null; error: string | null } = { path: null, error: null };
  yield* runtime.handleRequestPermission(({ toolCall, options }) => {
    const allow = options.find((candidate) => candidate.kind == "allow_once");
    return allow && grokMediaToolKind(toolCall)
      ? Effect.succeed({ outcome: { outcome: "selected", optionId: allow.optionId } } as const)
      : Effect.succeed({ outcome: { outcome: "cancelled" } } as const);
  });
  yield* runtime.handleSessionUpdate(({ update }) =>
    Effect.sync(() => {
      if (update.sessionUpdate != "tool_call" && update.sessionUpdate != "tool_call_update") return;
      const id = update.toolCallId;
      const previous = calls.get(id);
      // ACP may send the tool's name, inputs, result and final status in four separate messages.
      const kind = grokMediaKind(update) ?? previous?.kind;
      if (!kind) return;
      const call = {
        kind,
        arguments: update.rawInput ?? previous?.arguments,
        result: update.rawOutput ?? previous?.result,
      };
      if (update.status != "completed" && update.status != "failed") {
        calls.set(id, call);
        return;
      }
      calls.delete(id);
      if (kind != input.kind) return;
      const item = grokMediaItem(
        kind,
        { ...call, id, type: "toolCall", status: update.status },
        update.content,
      );
      made.path =
        item.status == "completed" && typeof item.saved_path == "string" ? item.saved_path : null;
      made.error = typeof item.error == "string" ? redactSecrets(item.error) : null;
    }),
  );
  const started = yield* runtime.start().pipe(Effect.mapError(failed));
  yield* Effect.addFinalizer(() =>
    runtime
      .deleteSession(started.sessionId)
      .pipe(Effect.interruptible, Effect.timeout("5 seconds"), Effect.ignore),
  );
  const { model, options } = input.modelSelection;
  const available = yield* runtime.getConfigOptions;
  const modelOption = findModelConfigOption(available);
  if (model != "default" && modelOption?.currentValue != model) {
    if (modelOption) {
      yield* runtime.setConfigOption(modelOption.id, model).pipe(Effect.mapError(failed));
    } else if (
      started.sessionSetupResult.models &&
      started.sessionSetupResult.models.currentModelId != model
    ) {
      yield* runtime.setSessionModel(model).pipe(Effect.mapError(failed));
    }
  }
  for (const option of options ?? []) {
    const entry = (yield* runtime.getConfigOptions).find((item) => item.id == option.id);
    if (
      entry?.type == "select" &&
      entry.currentValue != option.value &&
      flattenSelectChoices(entry.options).some((item) => item.value == option.value)
    ) {
      yield* runtime.setConfigOption(entry.id, String(option.value)).pipe(Effect.mapError(failed));
    }
  }
  const text = [input.instructions.base, input.instructions.developer, input.prompt].join("\n\n");
  const pictures = started.initializeResult.agentCapabilities?.promptCapabilities?.image
    ? yield* Effect.forEach(input.images, ({ path, mimeType }) =>
        fs.readFile(path).pipe(
          Effect.map((bytes) => ({
            type: "image" as const,
            data: Buffer.from(bytes).toString("base64"),
            mimeType,
          })),
          Effect.mapError(failed),
        ),
      )
    : [];
  const response = yield* runtime.prompt({ prompt: [{ type: "text", text }, ...pictures] }).pipe(
    Effect.onInterrupt(() => runtime.cancel.pipe(Effect.ignore)),
    Effect.mapError(failed),
  );
  if (response.stopReason == "cancelled" || !made.path)
    return yield* Effect.fail(made.error ? { message: made.error } : failed());
  return { path: made.path, encoded: null };
});

export const AcpDriverWithGrokMedia: typeof AcpRegistryDriver = {
  ...AcpRegistryDriver,
  create: Effect.fn("GrokWorkflowMedia.attach")(function* (
    input: Parameters<(typeof AcpRegistryDriver)["create"]>[0],
  ) {
    const instance = yield* AcpRegistryDriver.create(input);
    const { config } = input;
    const path = yield* Path.Path;
    const grok =
      config.source == "registry"
        ? config.agentId == "grok" || config.agentId == "grok-build"
        : /^grok(?:\.exe|\.cmd)?$/i.test(path.basename(config.commandPath));
    if (!grok) return instance;
    const catalog = yield* AcpRegistryCatalog;
    const environment = yield* mergeProviderInstanceEnvironment(input.environment);
    const context = yield* Effect.context<
      SecureRandom.SecureRandom | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
    >();
    const generate: ProviderWorkflowMedia["generate"] = Effect.fn("GrokWorkflowMedia.run")(
      function* (request) {
        const { cwd } = request;
        const { spawn, distribution } = yield* catalog
          .resolve(config, cwd, environment)
          .pipe(Effect.mapError(failed));
        const runner = distribution != "binary" && distribution != "local";
        if (runner && spawn.args.slice(-2).join(" ") != "agent stdio")
          return yield* Effect.fail(failed());
        const layer = AcpSessionRuntime.layer({
          cwd,
          spawn: {
            ...spawn,
            args: [
              ...(runner ? spawn.args.slice(0, -2) : []),
              "--no-auto-update",
              "--no-subagents",
              "--disable-web-search",
              ...GROK_NON_MEDIA_TOOLS.flatMap((tool) => ["--deny", tool]),
              "--deny",
              "mcp__*",
              "agent",
              "stdio",
            ],
          },
          clientInfo: { name: "t3-code-workflow", version: "1" },
          clientCapabilities: {
            auth: { terminal: false },
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          mcpServers: [],
          authenticateOnAuthRequired: false,
          ...(config.authMethodId ? { authMethodId: config.authMethodId } : {}),
        });
        return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
          Effect.flatMap((runtime) => generateGrokWorkflowMedia(runtime, request)),
          Effect.provide(layer),
          Effect.provide(context),
          Effect.mapError((error) => ("_tag" in error ? failed() : error)),
        );
      },
    );
    return { ...instance, workflowMedia: { provider: "grok", video: true, generate } } as const;
  }),
};
