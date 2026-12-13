import {
  OpenBotBotError,
  type OpenBotVoiceEvent,
  type CodexSettings,
  type ProviderSetupError,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { readAloudText } from "@t3tools/shared/read-aloud";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import { resolveCodexLaunchArgs } from "./codexLaunchArgs.ts";
import { withCodexAppServerClient } from "./CodexProvider.ts";

type LiveVoice = NonNullable<ProviderInstance["liveVoice"]>;
type Relay = Parameters<LiveVoice>[0];
const Thread = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) });
const Config = Schema.Struct({
  config: Schema.Struct({
    mcp_servers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
});
const isAsk = Schema.is(Schema.Struct({ request: Schema.String }));
const NO_TOOL_FEATURES = {
  shell_tool: false,
  unified_exec: false,
  apply_patch_freeform: false,
  apps: false,
  plugins: false,
  hooks: false,
  codex_hooks: false,
  multi_agent: false,
  js_repl: false,
  browser_use: false,
  computer_use: false,
  image_generation: false,
  memories: false,
  memory_tool: false,
  view_image: false,
  code_mode: false,
  code_mode_host: false,
  in_app_browser: false,
  in_app_local_automation: false,
  remote_plugin: false,
  collab: false,
  multi_agent_v2: false,
  goals: false,
  tool_search: false,
  tool_suggest: false,
  search_tool: false,
  sleep_tool: false,
};

const TOOLLESS_FEATURES = { ...NO_TOOL_FEATURES, web_search: false, standalone_web_search: false };

const NO_AGENTS = { enabled: false };

const ASK_TOOL = "ask_agent";
const ASK_NAMESPACE = "openbot";
const RELAY_VERBATIM_BYTES = 600;
const RELAY_SUMMARY_WORDS = 150;
const LONG_ANSWER_MARK = "[long answer]";
const SUMMARY_RULES =
  `its most important facts in ${RELAY_SUMMARY_WORDS} words or fewer, in the language of the answer. ` +
  "Use only facts from the answer, and never add or change one. " +
  "Write plain sentences without links, lists, formatting or code. " +
  "End with one sentence that says that the full answer is in the chat. ";
const RELAY_INSTRUCTIONS =
  "You relay requests. For every user request, call ask_agent exactly once with the user's complete request " +
  "in the user's own words, as the transcript gives them. Do not shorten or summarize it, and add no question of your own. " +
  "Never answer on your own. The tool result is the agent's answer, and a voice says your reply aloud. " +
  `If the first line of the result is ${LONG_ANSWER_MARK}, the answer is too long for the voice: reply with ` +
  SUMMARY_RULES +
  "If the result has no such first line, your reply is the complete result, word for word and nothing else: " +
  "do not shorten it, and do not change its form.";
const RELAY_DELEGATION =
  /<realtime_delegation>\s*(?:<source>[^<]*<\/source>\s*)?<input>([^<]*)<\/input>/g;
const RELAY_CONTEXT = /^(?:# AGENTS\.md instructions|<[A-Za-z_]+(?: [A-Za-z_]+)?>)/;

function relayRequest(text: string): string {
  const inputs = [...text.matchAll(RELAY_DELEGATION)]
    .map((match) =>
      (match[1] ?? "")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&")
        .trim(),
    )
    .filter(Boolean);
  return inputs.length ? inputs.at(-1)! : RELAY_CONTEXT.test(text) ? "" : text;
}

type Heard = { role: "user" | "assistant"; text: string };
function recentCall(lines: Heard[]) {
  const call: string[] = [];
  let length = 0;
  for (const line of lines.toReversed()) {
    const entry = `${line.role == "user" ? "User" : "Voice assistant"}: ${line.text}`;
    const clipped = entry.length > 1_000 ? `${entry.slice(0, 999)}…` : entry;
    length += clipped.length + 1;
    if (length > 4_000) break;
    call.unshift(clipped);
  }
  return call.join("\n");
}
const HEARD_LINE_LIMIT = 20;
const USER_LINE_WAIT_MS = 2_000;
const requestWords = (text: string) =>
  text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function openBotVoicePersonality(name: string): string {
  const agentName = name
    .replace(/["<>\s]+/gu, " ")
    .trim()
    .slice(0, 80);
  return (
    (agentName
      ? `You are the voice of OpenBot agent "${agentName}". When asked who you are, you are ${agentName}, an OpenBot agent. `
      : "You are the voice of OpenBot. ") +
    "Never say you are ChatGPT, Codex, Claude, Gemini, or another provider assistant. " +
    "Pass every user request to the agent, including simple questions and small talk. " +
    "You and the agent are one: speak as the agent; never say you forward or hand over a request. " +
    "Do not speak first; wait silently if the user pauses mid-sentence, then pass the full request once. " +
    "Never answer from your own knowledge; wait for the agent's result and add no extra facts. " +
    "Match the user's spoken language and regional variety (e.g., European or Brazilian Portuguese), also for short words. " +
    "Keep that language when a short or unclear phrase sounds like a different one. " +
    "If the user asks you to speak a different language or variety, use it."
  );
}

const disconnected = "Live voice disconnected.";
const result = ({
  success,
  text,
}: {
  success: boolean;
  text: string;
}): CodexSchema.DynamicToolCallResponse => ({
  success,
  contentItems: [
    {
      type: "inputText",
      text:
        success && Buffer.byteLength(text) > RELAY_VERBATIM_BYTES
          ? `${LONG_ANSWER_MARK}\n${text}`
          : readAloudText(text, true),
    },
  ],
});

const relay = Effect.fn("CodexLiveVoice.relay")(function* (
  client: CodexClient.CodexAppServerClient["Service"],
  cwd: string,
  input: Relay,
) {
  const { offer, ask } = input;
  // The generated Codex request schemas drop experimental options, including dynamicTools.
  const { config } = yield* client.raw
    .request("config/read", { includeLayers: false })
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Config)));
  const { thread } = yield* client.raw
    .request("thread/start", {
      cwd,
      ephemeral: true,
      persistSession: false,
      sandbox: "read-only",
      approvalPolicy: "never",
      dynamicTools: [
        {
          type: "namespace",
          name: ASK_NAMESPACE,
          description: "OpenBot, which runs the agent.",
          tools: [
            {
              type: "function",
              name: ASK_TOOL,
              description: "Pass the user's spoken request to the agent and return its answer.",
              inputSchema: {
                type: "object",
                properties: {
                  request: { type: "string", description: "The user's request, verbatim." },
                },
                required: ["request"],
                additionalProperties: false,
              },
            },
          ],
        },
      ] satisfies ReadonlyArray<CodexSchema.V2ThreadStartParams__DynamicToolSpec>,
      baseInstructions: RELAY_INSTRUCTIONS,
      config: {
        include_environment_context: false,
        web_search: "disabled",
        mcp_servers: Object.fromEntries(
          Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
        ),
        features: {
          ...TOOLLESS_FEATURES,
          code_mode: { enabled: false, direct_only_tool_namespaces: [ASK_NAMESPACE] },
        },
        agents: NO_AGENTS,
      },
    })
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Thread)));
  const threadId = thread.id;
  const events = yield* Queue.bounded<OpenBotVoiceEvent>(128);
  const connected = yield* Deferred.make<void>();
  const emit = (event: OpenBotVoiceEvent) => Queue.offer(events, event).pipe(Effect.asVoid);
  const end = (error: string | null) =>
    emit({ type: "ended", error }).pipe(
      Effect.andThen(Deferred.succeed(connected, undefined)),
      Effect.asVoid,
    );
  yield* client.handleServerNotification("thread/realtime/sdp", (message) =>
    message.threadId != threadId
      ? Effect.void
      : emit({ type: "answer", sdp: message.sdp }).pipe(
          Effect.andThen(Deferred.succeed(connected, undefined)),
          Effect.asVoid,
        ),
  );
  yield* client.handleServerNotification("thread/realtime/error", (message) =>
    message.threadId != threadId
      ? Effect.void
      : end(/\b401\b/.test(message.message) ? "Sign in to Codex to use live voice." : disconnected),
  );
  yield* client.handleServerNotification("thread/realtime/closed", (message) =>
    message.threadId != threadId ? Effect.void : end(message.reason ? disconnected : null),
  );

  const heard: Heard[] = [];
  let partial = "";
  let lines = 0;
  let pending: Deferred.Deferred<void> | undefined;
  let partialGiven = false;
  const transcript = (id: string, role: string, text: string, final: boolean) => {
    if (id != threadId || (role != "user" && role != "assistant")) return Effect.void;
    if (final && text.trim() && (role == "assistant" || !partialGiven)) {
      heard.push({ role, text: text.trim() });
      if (heard.length > HEARD_LINE_LIMIT) heard.shift();
    }
    if (role == "user") {
      if (!pending && !partialGiven) lines++;
      if (final) {
        if (pending) Deferred.doneUnsafe(pending, Effect.void);
        partialGiven = false;
        partial = "";
        pending = undefined;
      } else {
        pending ??= Deferred.makeUnsafe<void>();
        partial += text;
      }
    }
    return emit({ type: "transcript", role, text, final });
  };
  yield* client.handleServerNotification("thread/realtime/transcript/delta", (message) =>
    transcript(message.threadId, message.role, message.delta, false),
  );
  yield* client.handleServerNotification("thread/realtime/transcript/done", (message) =>
    transcript(message.threadId, message.role, message.text, true),
  );

  let last:
    | {
        lines: number;
        words: string[];
        response: Effect.Effect<CodexSchema.DynamicToolCallResponse>;
      }
    | undefined;
  yield* client.handleServerRequest(
    "item/tool/call",
    Effect.fn("CodexLiveVoice.ask")(function* (call) {
      if (
        call.threadId != threadId ||
        call.namespace != ASK_NAMESPACE ||
        call.tool != ASK_TOOL ||
        !isAsk(call.arguments)
      ) {
        return result({ success: false, text: "Live voice answers only ask_agent." });
      }
      const request = relayRequest(call.arguments.request.trim());
      const waiting = pending;
      if (waiting) yield* Deferred.await(waiting).pipe(Effect.timeoutOption(USER_LINE_WAIT_MS));
      const repeated = last?.words.includes(requestWords(request));
      if (repeated && last?.lines == lines) return yield* last.response;
      if (waiting && pending == waiting) {
        if (partial.trim()) heard.push({ role: "user", text: partial.trim() });
        partialGiven = true;
        pending = undefined;
      }
      const speech = heard.splice(0);
      const said = speech
        .filter((line) => line.role == "user")
        .map((line) => line.text)
        .join("\n");
      const text = !request || (repeated && said) ? said : request;
      if (!text) return result({ success: false, text: "The request is empty." });
      const shown = said.length ? said : text;
      const response = yield* Effect.cached(
        ask(shown, { request: text, transcript: recentCall(speech) }).pipe(Effect.map(result)),
      );
      const sent = { lines, words: [requestWords(request), requestWords(text)], response };
      last = sent;
      const answer = yield* response;
      if (!answer.success && last == sent) last = undefined;
      return answer;
    }),
  );
  yield* Effect.addFinalizer(() =>
    client.raw
      .request("thread/realtime/stop", { threadId })
      .pipe(Effect.timeout("3 seconds"), Effect.ignore),
  );
  yield* client.raw.request("thread/realtime/start", {
    threadId,
    outputModality: "audio",
    transport: { type: "webrtc", sdp: offer.sdp },
    version: "v3",
    includeStartupContext: false,
    initialItems: [{ role: "developer", text: openBotVoicePersonality(input.name) }],
    delegationAckFiller: false,
    ...(offer.voice == null ? {} : { voice: offer.voice }),
  });
  yield* Deferred.await(connected);
  yield* input.progress.pipe(
    Stream.runForEach((text) =>
      client.raw
        .request("thread/realtime/appendSpeech", { threadId, text: readAloudText(text, true) })
        .pipe(Effect.ignore),
    ),
    Effect.forkScoped,
  );
  return Stream.fromQueue(events).pipe(
    Stream.takeUntil((event) => event.type == "ended"),
    Stream.interruptWhen(client.awaitTermination),
  );
});

export const makeCodexLiveVoice = Effect.fn("CodexLiveVoice.make")(function* (
  runtime: Effect.Effect<
    { readonly config: CodexSettings; readonly environment: NodeJS.ProcessEnv },
    ProviderSetupError,
    Scope.Scope
  >,
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const call: LiveVoice = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const { config, environment } = yield* runtime;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "openbot-live-" });
        const { client } = yield* withCodexAppServerClient({
          cwd,
          binaryPath: config.binaryPath,
          homePath: config.homePath,
          launchArgs: resolveCodexLaunchArgs(config.launchArgs, environment),
          environment,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        return yield* relay(client, cwd, input);
      }).pipe(Effect.timeout("20 seconds")),
    ).pipe(
      Stream.mapError(
        () =>
          new OpenBotBotError({
            reason: "failed",
            message:
              "Could not connect to live voice. Check the selected Codex account and CLI version.",
          }),
      ),
    );
  return call;
});
