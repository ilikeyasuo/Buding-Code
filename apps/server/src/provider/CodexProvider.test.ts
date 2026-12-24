import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Schema from "effect/Schema";
import {
  codexVoiceChatgptRoute,
  makeCodexLiveVoice,
  mapCodexLiveVoiceError,
} from "./CodexLiveVoice.ts";
import { showsNarration } from "../openbot/OpenBotVoice.ts";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  applyPreferredCodexDefaultModel,
  checkCodexProviderStatus,
  codexCustomEndpoint,
  codexRoutesSpendNativeQuota,
  codexSupportedRuntimeModes,
  makeCodexSkillsProbe,
  mapCodexModelCapabilities,
} from "./CodexProvider.ts";

const decodeCodexSettings = Schema.decodeEffect(CodexSettings);
const defaultCodexSettings = Schema.decodeSync(CodexSettings)({});

function makeFakeCodexAppServers(
  optionsOrSound?:
    | boolean
    | {
        readonly sound?: boolean;
        readonly config?: Record<string, unknown>;
        readonly onStart?: (
          threadId: string,
          emit: (message: unknown) => Effect.Effect<boolean>,
        ) => Effect.Effect<void>;
        readonly onAppendSpeech?: (
          threadId: string,
          text: string,
          emit: (message: unknown) => Effect.Effect<boolean>,
        ) => Effect.Effect<void>;
      },
) {
  const sound =
    typeof optionsOrSound === "boolean" ? optionsOrSound : (optionsOrSound?.sound ?? false);
  const options = typeof optionsOrSound === "boolean" ? undefined : optionsOrSound;
  const helpers: Array<{
    readonly codexHome: unknown;
    readonly crash: Effect.Effect<void>;
    readonly requests: Array<unknown>;
    closed: boolean;
  }> = [];
  // `busy` stands in for `pgrep -g`: whether Codex's process group still runs its startup work.
  const startupWork = {
    busy: false,
    loadSound: Deferred.makeUnsafe<Effect.Effect<void>>(),
    polled: Deferred.makeUnsafe<void>(),
    holdAccount: false,
    accountRequested: Deferred.makeUnsafe<void>(),
  };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag === "StandardCommand" && command.command === "pgrep") {
        yield* Deferred.succeed(startupWork.polled, undefined);
        const code = ChildProcessSpawner.ExitCode(startupWork.busy ? 0 : 1);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(code),
          exitStatus: Effect.succeed({ _tag: "Exited", code } as const),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: startupWork.busy ? Stream.make(new TextEncoder().encode("1\n")) : Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const crash = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(1)).pipe(
        Effect.andThen(Queue.end(output)),
        Effect.asVoid,
      );
      const helper = {
        codexHome: command._tag === "StandardCommand" ? command.options.env?.CODEX_HOME : undefined,
        crash,
        requests: [] as Array<unknown>,
        closed: false,
      };
      helpers.push(helper);
      yield* Effect.addFinalizer(() => Effect.sync(() => (helper.closed = true)));
      let soundReady = false;
      const emit = (message: unknown) =>
        Queue.offer(output, new TextEncoder().encode(`${JSON.stringify(message)}\n`));
      const respond = (id: unknown, result: unknown) => emit({ id, result });
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_000 + helpers.length),
        exitCode: Deferred.await(exited),
        exitStatus: Effect.map(Deferred.await(exited), (code) => ({ _tag: "Exited", code })),
        isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
        kill: () => crash,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: string | Uint8Array) =>
          Effect.forEach(
            (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
              .split("\n")
              .filter(Boolean),
            (line) => {
              const frame = JSON.parse(line) as {
                readonly id?: number;
                readonly method: string;
                readonly params?: { readonly cwds: ReadonlyArray<string> };
              };
              if (frame.id === undefined) return Effect.void;
              if (frame.method === "initialize") {
                return respond(frame.id, {
                  codexHome: "/codex-home",
                  platformFamily: "unix",
                  platformOs: "linux",
                  userAgent: "codex/0.0.0",
                });
              }
              const threadId = "voice";
              if (frame.method == "config/read")
                return respond(frame.id, {
                  config: options?.config ?? { mcp_servers: { private: {} } },
                });
              if (frame.method == "thread/start") {
                helper.requests.push(frame);
                return respond(frame.id, { thread: { id: threadId } });
              }
              if (frame.method == "thread/realtime/start") {
                helper.requests.push(frame);
                if (options?.onStart) {
                  return respond(frame.id, {}).pipe(
                    Effect.andThen(options.onStart(threadId, emit)),
                  );
                }
                const handoff = (handoffId: string) => ({
                  method: "thread/realtime/itemAdded",
                  params: {
                    threadId,
                    item: {
                      type: "handoff_request",
                      handoff_id: handoffId,
                      input_transcript: "# AGENTS.md instructions",
                    },
                  },
                });
                return Effect.all(
                  [
                    respond(frame.id, {}),
                    emit({ method: "thread/realtime/sdp", params: { threadId, sdp: "answer" } }),
                    emit({
                      method: "thread/realtime/transcript/done",
                      params: { threadId, role: "user", text: "What changed?" },
                    }),
                    emit(handoff("handoff-1")),
                    emit(handoff("handoff-1")),
                  ],
                  { discard: true },
                );
              }
              if (frame.method == "thread/realtime/appendSpeech") {
                helper.requests.push(frame);
                const rawParams: unknown = frame.params;
                const text =
                  typeof rawParams === "object" &&
                  rawParams !== null &&
                  "text" in rawParams &&
                  typeof rawParams.text === "string"
                    ? rawParams.text
                    : "";
                return respond(frame.id, {}).pipe(
                  Effect.andThen(
                    options?.onAppendSpeech
                      ? options.onAppendSpeech(threadId, text, emit)
                      : emit({ method: "thread/realtime/closed", params: { threadId } }),
                  ),
                );
              }
              if (frame.method == "thread/realtime/stop") {
                helper.requests.push(frame);
                return respond(frame.id, {});
              }
              if (frame.method === "account/read") {
                return startupWork.holdAccount
                  ? Deferred.succeed(startupWork.accountRequested, undefined)
                  : respond(frame.id, { account: null, requiresOpenaiAuth: true });
              }
              if (frame.method === "plugin/installed") {
                const plugin = {
                  id: "audiogen@openai-curated-remote",
                  name: "audiogen",
                  source: { type: "remote" },
                  installed: true,
                  enabled: true,
                  authPolicy: "ON_USE",
                  installPolicy: "AVAILABLE",
                };
                return respond(frame.id, {
                  marketplaces: sound ? [{ name: "openai-curated-remote", plugins: [plugin] }] : [],
                  marketplaceLoadErrors: [],
                }).pipe(
                  Effect.andThen(
                    Deferred.succeed(
                      startupWork.loadSound,
                      Effect.gen(function* () {
                        soundReady = true;
                        yield* Queue.offer(
                          output,
                          new TextEncoder().encode('{"method":"skills/changed","params":{}}\n'),
                        );
                      }),
                    ),
                  ),
                );
              }
              helper.requests.push(frame.params);
              return respond(frame.id, {
                data: (frame.params?.cwds ?? []).map((cwd) => ({
                  cwd,
                  errors: [],
                  skills: [
                    ...(soundReady
                      ? [
                          {
                            name: "audiogen:generate-audio",
                            pluginId: "audiogen@openai-curated-remote",
                            path: "/plugins/audiogen/skills/generate-audio/SKILL.md",
                            enabled: true,
                            description: "Generate audio clips",
                            scope: "user",
                          },
                        ]
                      : []),
                    {
                      name: `skill-in-${cwd}`,
                      path: `${cwd}/SKILL.md`,
                      enabled: true,
                      description: "",
                      scope: "repo",
                    },
                  ],
                })),
              });
            },
            { discard: true },
          ),
        ),
        stdout: Stream.fromQueue(output),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { helpers, spawner, startupWork };
}

it.effect(
  "isolates a Codex voice call, relays the user's transcript once and closes the helper with the stream",
  () =>
    Effect.gen(function* () {
      const { helpers, spawner } = makeFakeCodexAppServers();
      const config = yield* decodeCodexSettings({ homePath: "/voice-home" });
      const live = yield* makeCodexLiveVoice(Effect.succeed({ config, environment: {} })).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const requests: unknown[] = [];
      const events = yield* live({
        name: "Test",
        offer: {
          source: "web",
          threadId: ThreadId.make("dm"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          sdp: "offer",
          voice: null,
        },
        ask: (text, context) =>
          Effect.sync(() => {
            requests.push({ text, context });
            return { success: true, text: "One thing." };
          }),
        progress: Stream.empty,
      }).pipe(Stream.runCollect);
      assert.deepStrictEqual(Array.from(events), [
        { type: "answer", sdp: "answer" },
        { type: "transcript", role: "user", text: "What changed?", final: true },
        { type: "ended", error: null },
      ]);
      assert.deepStrictEqual(requests, [
        {
          text: "What changed?",
          context: { request: "What changed?", transcript: "User: What changed?" },
        },
      ]);
      assert.strictEqual(helpers[0]!.codexHome, "/voice-home");
      assert.strictEqual(helpers[0]!.closed, true);
      const serializedRequests = JSON.stringify(helpers[0]!.requests);
      assert.include(serializedRequests, '"dynamicTools":[]');
      assert.include(serializedRequests, "Reply only with: Sent to the agent.");
      assert.include(serializedRequests, '"thread/realtime/appendSpeech"');
      assert.include(serializedRequests, 'Final answer: \\"One thing.\\"');
      assert.include(serializedRequests, '"thread/realtime/stop"');
      assert.include(serializedRequests, '"private":{"enabled":false}');
    }).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provideService(HostProcess.Platform, "linux"),
    ),
);

it.effect(
  "routes custom ChatGPT Codex providers to openai, redacts secrets, summarizes >4000B answers, and speaks proactive reports",
  () =>
    Effect.gen(function* () {
      const spokenTexts: string[] = [];
      const { helpers, spawner } = makeFakeCodexAppServers({
        config: {
          model_provider: "custom-chatgpt",
          model_providers: {
            "custom-chatgpt": { requires_openai_auth: true },
          },
          mcp_servers: { private: {} },
        },
        onAppendSpeech: (threadId, text, emit) => {
          spokenTexts.push(text);
          return spokenTexts.length >= 2
            ? emit({ method: "thread/realtime/closed", params: { threadId } })
            : Effect.void;
        },
      });
      const config = yield* decodeCodexSettings({ homePath: "/voice-home" });
      const live = yield* makeCodexLiveVoice(Effect.succeed({ config, environment: {} })).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const summarizePrompts: string[] = [];
      const longBody = "Detailed finding. ".repeat(300) + " sk-secret-1234567890abcdef";
      const events = yield* live({
        name: "Agent sk-secret-1234567890abcdef",
        offer: {
          source: "web",
          threadId: ThreadId.make("dm"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          sdp: "offer",
          voice: "ember",
        },
        ask: () => Effect.succeed({ success: true, text: longBody, turnId: "turn-long" }),
        progress: Stream.empty,
        reports: Stream.make(
          { reportId: "rep-1", text: "Background report with sk-secret-1234567890abcdef done." },
          { reportId: "rep-1", text: "Duplicate report must be skipped." },
        ),
        summarize: (prompt) =>
          Effect.sync(() => {
            summarizePrompts.push(prompt);
            return "Two short sentences summarizing the findings. Full answer is in the chat.";
          }),
        redact: (value) => value.replaceAll("sk-secret-1234567890abcdef", "[REDACTED]"),
        redactForAgent: (value) => value.replaceAll("sk-secret-1234567890abcdef", "[REDACTED]"),
      }).pipe(Stream.runCollect);

      assert.strictEqual(events.at(-1)?.type, "ended");
      assert.strictEqual(summarizePrompts.length, 1);
      assert.notInclude(summarizePrompts[0]!, "sk-secret-1234567890abcdef");
      assert.include(summarizePrompts[0]!, "[REDACTED]");
      assert.strictEqual(spokenTexts.length, 2);
      assert.isTrue(spokenTexts.every((line) => !line.includes("sk-secret-1234567890abcdef")));
      assert.isTrue(
        spokenTexts.some((line) => line.includes("Two short sentences summarizing the findings.")),
      );
      assert.isTrue(
        spokenTexts.some((line) => line.includes("Background report with [REDACTED] done.")),
      );

      const startFrame = helpers[0]!.requests.find(
        (frame) => (frame as { method?: string }).method === "thread/start",
      ) as { params?: { config?: Record<string, unknown>; effort?: string } } | undefined;
      assert.strictEqual(startFrame?.params?.config?.model_provider, "openai");
      assert.strictEqual(startFrame?.params?.effort, "low");
      const serialized = JSON.stringify(helpers[0]!.requests);
      assert.notInclude(serialized, "sk-secret-1234567890abcdef");
      assert.include(serialized, '"voice":"ember"');
    }).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provideService(HostProcess.Platform, "linux"),
    ),
);

it("maps Codex live voice routes, 401/403/404/connection errors, and deduplicates narration", () => {
  assert.deepStrictEqual(
    codexVoiceChatgptRoute({
      model_provider: "proxy",
      model_providers: { proxy: { requires_openai_auth: true } },
    }),
    { model_provider: "openai" },
  );
  assert.strictEqual(
    codexVoiceChatgptRoute({
      model_provider: "proxy",
      model_providers: { proxy: { requires_openai_auth: true } },
      experimental_realtime_ws_base_url: "wss://custom.example",
    }),
    null,
  );
  assert.strictEqual(
    mapCodexLiveVoiceError("HTTP status 404 calling /realtime/calls", { redact: (s) => s }),
    "Live voice is not available on this Codex account.",
  );
  assert.strictEqual(
    mapCodexLiveVoiceError("realtime handshake status 403 Forbidden", { redact: (s) => s }),
    "OpenAI refused the live voice call for this account.",
  );
  assert.strictEqual(
    mapCodexLiveVoiceError("status 401 Unauthorized", {
      redact: (s) => s,
      otherAccounts: () => true,
    }),
    "Choose another Codex account for live voice.",
  );
  assert.strictEqual(
    mapCodexLiveVoiceError("stream disconnected before completion", { redact: (s) => s }),
    "Live voice lost its connection to OpenAI.",
  );

  const shown = new Set<string>();
  assert.strictEqual(showsNarration("Checking logs...", shown), true);
  assert.strictEqual(showsNarration("Checking   logs...", shown), false);
  assert.strictEqual(showsNarration("...", shown), false);
});

it.effect(
  "the first Codex workspace scan includes Sound when remote skills load after startup",
  () =>
    Effect.gen(function* () {
      const { spawner, startupWork } = makeFakeCodexAppServers(true);
      const probe = yield* makeCodexSkillsProbe().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const scan = yield* probe({ binaryPath: "codex", cwd: "/project", environment: {} }).pipe(
        Effect.forkChild,
      );
      const loadSound = yield* Deferred.await(startupWork.loadSound);
      yield* TestClock.adjust(0);
      yield* loadSound;
      const skills = yield* Fiber.join(scan);
      assert.deepStrictEqual(
        skills.map(({ name, displayName }) => displayName ?? name),
        ["Sound", "skill-in-/project"],
      );
      assert.strictEqual(skills[0]?.name, "audiogen:generate-audio");
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("reuses one Codex skills helper per launch until it idles out", () =>
  Effect.gen(function* () {
    const { helpers, spawner } = makeFakeCodexAppServers();
    const providerScope = yield* Scope.make();
    const probe = yield* makeCodexSkillsProbe().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Scope.provide(providerScope),
    );
    const read = (cwd: string, homePath = "/home-a") =>
      probe({ binaryPath: "codex", homePath, cwd, environment: {} }).pipe(
        Effect.map((skills) => skills.map((skill) => skill.name)),
      );

    assert.deepStrictEqual(yield* read("/alpha"), ["skill-in-/alpha"]);
    assert.deepStrictEqual(yield* read("/beta"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 1);
    assert.deepStrictEqual(helpers[0]!.requests, [
      { cwds: ["/alpha"], forceReload: true },
      { cwds: ["/beta"], forceReload: true },
    ]);

    // Another home is another launch identity; the previous helper retires at once.
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 2);
    assert.strictEqual(helpers[0]!.closed, true);
    assert.strictEqual(helpers[1]!.codexHome, "/home-b");

    // A helper that exits is replaced within the same read.
    yield* helpers[1]!.crash;
    assert.deepStrictEqual(yield* read("/beta", "/home-b"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 3);

    yield* TestClock.adjust("29 seconds");
    assert.strictEqual(helpers[2]!.closed, false);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(helpers[2]!.closed, true);
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 4);

    yield* Scope.close(providerScope, Exit.void);
    assert.strictEqual(helpers[3]!.closed, true);
  }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("closing the provider stops a probed Codex during or after the probe", () =>
  Effect.gen(function* () {
    const { helpers, spawner, startupWork } = makeFakeCodexAppServers();
    const check = (providerScope: Scope.Scope) =>
      checkCodexProviderStatus(defaultCodexSettings, undefined, {}).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Scope.Scope, providerScope),
      );
    startupWork.busy = true;

    // The snapshot does not wait for Codex's startup work, but shutdown does not either.
    const afterProbe = yield* Scope.make();
    assert.strictEqual((yield* check(afterProbe)).status, "error");
    yield* Deferred.await(startupWork.polled);
    assert.strictEqual(helpers[0]!.closed, false);
    yield* Scope.close(afterProbe, Exit.void);
    assert.strictEqual(helpers[0]!.closed, true);

    // Shutdown can also interrupt a probe in flight, after the provider scope started closing.
    startupWork.holdAccount = true;
    const duringProbe = yield* Scope.make();
    yield* Effect.forkIn(check(duringProbe), duringProbe);
    yield* Deferred.await(startupWork.accountRequested);
    yield* Scope.close(duringProbe, Exit.void);
    assert.strictEqual(helpers[1]!.closed, true);
  }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(HostProcess.Platform, "linux")),
);

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    availableAccessPrograms: { cyber: ["standard", "daybreakBlue"] },
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "super-high", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
    {
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        { id: "daybreakBlue", label: "Daybreak Blue" },
      ],
      currentValue: "standard",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultrafast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("reports native quota only for an OpenAI login on a native route", () => {
  const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
  const hub = {
    model_provider: "hub",
    model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
  };
  const cases = [
    ["default route", chatgpt, true, {}, true],
    ["openai base url", chatgpt, true, { openai_base_url: "https://chatgpt.com/x" }, true],
    ["openai proxy url", chatgpt, true, { openai_base_url: "https://proxy.example.com" }, false],
    ["custom provider", chatgpt, true, hub, false],
    ["unknown provider id", chatgpt, true, { model_provider: "missing" }, false],
    ["unreadable config", chatgpt, true, null, false],
    ["login not required", chatgpt, false, {}, false],
    ["api key", { type: "apiKey" }, true, {}, false],
  ] as const;
  for (const [name, account, requiresOpenaiAuth, config, expected] of cases) {
    assert.strictEqual(
      codexRoutesSpendNativeQuota({ account, requiresOpenaiAuth }, config),
      expected,
      name,
    );
  }
  // The custom endpoint is what a usage-limit hub is matched against.
  assert.strictEqual(codexCustomEndpoint(hub), "https://hub.example.com");
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://127.0.0.1:8317/v1" }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(codexCustomEndpoint({ openai_base_url: "https://chatgpt.com/x" }), undefined);
  assert.strictEqual(codexCustomEndpoint({}), undefined);
});

it("offers only the modes whose sandbox Codex's managed requirements allow", () => {
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({
      requirements: { allowedSandboxModes: ["read-only", "workspace-write"] },
    }),
    ["approval-required", "auto-accept-edits", "auto"],
  );
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({ requirements: { allowedSandboxModes: ["workspace-write"] } }),
    ["auto-accept-edits", "auto"],
  );
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: null }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: {} }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes(undefined), undefined);
});
