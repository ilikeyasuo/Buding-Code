// T3 adapter for OpenBot's local automation server. Chat deliveries and routine endpoints use
// the original request, authorization, rate-limit and lifecycle implementation.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { ContextResetBusyError } from "@openbot/contracts/team-protocol/context-reset-v1";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type QueuedMessageReceipt,
  type QueueDelivery,
  type AgentDefaults,
  type UpdateAgentInput,
  isAgentModel,
  isAgentProvider,
  isProviderAccountId,
  isReasoningEffort,
  type AgentApproval,
  type AgentPromptQuestion,
  type AgentSummary,
  agentAutomationAllowed,
  type Routine,
  type RoutineRun,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import {
  createOpenBotLogger,
  type LogValue,
  registerSecretValue,
  redactText,
  toLogValue,
} from "@openbot/logging";
import { RoutineInputError } from "@openbot/team-client/routine-schedule";
import { Effect, Exit, Schema, Scope, Semaphore } from "effect";
import type { ModelRequest } from "../backend/agent/model-tools";
import { AgentSettingsRefused } from "../backend/agent/agent-settings-refused";
import type { AgentLifecycleFailed } from "../backend/agent-service";
import { writeFileAtomically } from "../backend/atomic-json-file";
import {
  AUTOMATION_HEADERS_FILE,
  AUTOMATION_TOKEN_FILE,
  AUTOMATION_URL_FILE,
} from "../backend/automation-command";
import { causeHelpers, runCauseEffect } from "../backend/effect-boundary";
import { readBodyWithin } from "./http-body";
import { listenLoopback } from "./listen-loopback";
import { HttpError } from "./team-api/http-error";
const logger = createOpenBotLogger("automation");

const HOUR_MS = 60 * 60 * 1000;
const BODY_LIMIT_BYTES = 32 * 1024;
const RUN_PATH = /^\/v1\/agents\/([^/]+)\/routines\/([^/]+)\/run$/;
const AGENT_PATH =
  /^\/v1\/agents\/([^/]+)\/(messages|pending|settings|context\/clear|deliveries\/([^/]+)|prompts\/([^/]+)\/answer|approvals\/([^/]+)\/respond)$/;
const ENDED_DELIVERY_STATUSES: ReadonlySet<QueueDelivery["status"]> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);

class AutomationServerFailed extends Schema.TaggedError<AutomationServerFailed>()(
  "AutomationServerFailed",
  {
    cause: Schema.Defect(),
  },
) {}

const { io: automationIO, rewrap: toAutomationServerFailed } = causeHelpers(AutomationServerFailed);

export type LocalAttentionRequest = { threadId: string; id: string } & (
  | {
      kind: "prompt";
      questions: AgentPromptQuestion[];
      answer: (answers: Record<string, string[]>) => Effect.Effect<void, AgentLifecycleFailed>;
    }
  | {
      kind: "approval";
      approval: Omit<AgentApproval, "requestId" | "agentId" | "threadId">;
      respond: (decision: "accept" | "decline") => Effect.Effect<void, AgentLifecycleFailed>;
    }
  | { kind: "secret" | "takeover" }
);

export type LocalRuntime = Pick<
  AgentSummary,
  "provider" | "model" | "reasoningEffort" | "providerAccountId"
>;
export type AutomationSettings = ReturnType<typeof settingsRequest>;
export interface AutomationServerOptions {
  clearAgentContext: (agentId: string) => Effect.Effect<boolean, AgentLifecycleFailed>;
  knownAccount: (id: string) => boolean;
  updateRuntime: (
    agentId: string,
    input: AutomationSettings,
  ) => Effect.Effect<LocalRuntime, AgentLifecycleFailed>;
  localAttention: (
    agentId: string,
  ) => Effect.Effect<readonly LocalAttentionRequest[], AgentLifecycleFailed>;
  root: string;
  listAgents: () => readonly Pick<AgentSummary, "id" | "name" | "allowAutomation">[];
  agentDefaults: () => AgentDefaults;
  sendMessage: (input: {
    agentId: string;
    text: string;
    clientMessageId: string;
  }) => Effect.Effect<QueuedMessageReceipt, AgentLifecycleFailed>;
  delivery: (deliveryId: string) => QueueDelivery | null;
  turnAnswer: (
    deliveryId: string,
    turnId: string,
  ) => Effect.Effect<string | null, AgentLifecycleFailed>;
  listRoutines: (agentId: string) => readonly Pick<Routine, "id" | "name" | "active">[];
  runRoutine: (input: {
    agentId: string;
    routineId: string;
    payload: string;
    waitId?: string;
  }) => Effect.Effect<Pick<RoutineRun, "id" | "deliveryId">, AgentLifecycleFailed>;
  now?: () => number;
}

export class AutomationServer {
  readonly #options: AutomationServerOptions;
  readonly #now: () => number;
  readonly #localHandles = new Map<string, Map<string, string>>();
  readonly #runs = new Map<string, number[]>();
  #server: Server | null = null;
  #port = 0;
  #token: Buffer = Buffer.alloc(0);
  readonly #lock = Semaphore.makeUnsafe(1);
  readonly #scope = Scope.makeUnsafe();
  #stopped = false;
  #filesClean = false;

  constructor(options: AutomationServerOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  get running(): boolean {
    return this.#server !== null && this.#token.length > 0;
  }

  readonly sync = Effect.fn("AutomationServer.sync")(function* (this: AutomationServer) {
    yield* this.#step(
      Effect.suspend(() => {
        const allowed = this.#options
          .listAgents()
          .filter((agent) => agentAutomationAllowed(agent, this.#options.agentDefaults()));
        for (const id of this.#localHandles.keys()) {
          if (!allowed.some((agent) => agent.id === id)) this.#localHandles.delete(id);
        }
        const wanted = !this.#stopped && allowed.length > 0;
        if (wanted && !this.#server) return this.#start();
        if (!wanted) return this.#close();
        return Effect.void;
      }),
    );
  }).bind(this);

  readonly requestSync = Effect.fn("AutomationServer.requestSync")(function* (
    this: AutomationServer,
  ) {
    yield* Effect.forkIn(this.sync(), this.#scope, { startImmediately: true });
  }).bind(this);

  readonly removeStaleFiles = Effect.fn("AutomationServer.removeStaleFiles")(function* (
    this: AutomationServer,
  ) {
    yield* this.#step(this.#close());
  }).bind(this);

  readonly stop = Effect.fn("AutomationServer.stop")(function* (this: AutomationServer) {
    this.#stopped = true;
    yield* Scope.close(this.#scope, Exit.void);
    yield* this.#step(this.#close());
  }).bind(this);

  #step(step: Effect.Effect<void, AutomationServerFailed>): Effect.Effect<void> {
    return this.#lock.withPermit(
      step.pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            logger.warn("The automation server could not change state.", error.cause),
          ),
        ),
        Effect.uninterruptible,
      ),
    );
  }

  readonly #start = Effect.fn("AutomationServer.start")(function* (this: AutomationServer) {
    const token = randomBytes(32).toString("base64url");
    registerSecretValue(token);
    const server = createServer((request, response) => void this.#handle(request, response));
    const port = yield* automationIO(() =>
      listenLoopback(server, () => new Error("Unable to bind the automation server.")),
    );
    this.#server = server;
    this.#port = port;
    this.#token = Buffer.from(token);
    this.#filesClean = false;
    const { root } = this.#options;
    yield* Effect.gen(function* () {
      yield* automationIO(() => mkdir(root, { recursive: true, mode: 0o700 }));
      if (process.platform !== "win32") yield* automationIO(() => chmod(root, 0o700));
      yield* writeAutomationFile(join(root, AUTOMATION_TOKEN_FILE), token);
      yield* writeAutomationFile(
        join(root, AUTOMATION_HEADERS_FILE),
        `Authorization: Bearer ${token}\n`,
      );
      yield* writeAutomationFile(join(root, AUTOMATION_URL_FILE), `http://127.0.0.1:${port}`);
    }).pipe(Effect.catch((error) => Effect.andThen(this.#close(), Effect.fail(error))));
    logger.info(`The automation server listens on port ${this.#port}.`);
  }).bind(this);

  readonly #close = Effect.fn("AutomationServer.close")(function* (this: AutomationServer) {
    const server = this.#server;
    if (!server && this.#filesClean) return;
    this.#server = null;
    this.#token = Buffer.alloc(0);
    this.#runs.clear();
    this.#localHandles.clear();
    const { root } = this.#options;
    yield* automationIO(() =>
      Promise.all(
        [AUTOMATION_URL_FILE, AUTOMATION_TOKEN_FILE, AUTOMATION_HEADERS_FILE].map((name) =>
          rm(join(root, name), { force: true }),
        ),
      ),
    );
    this.#filesClean = true;
    if (!server) return;
    server.closeAllConnections();
    yield* Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    });
    logger.info("The automation server stopped.");
  }).bind(this);

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (
        request.headers.host !== `127.0.0.1:${this.#port}` ||
        request.headers.origin !== undefined
      ) {
        return send(response, 403, { error: "forbidden" });
      }
      if (!this.#authorized(request.headers.authorization))
        return send(response, 401, { error: "unauthorized" });
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/v1/agents") {
        if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
        return send(response, 200, this.#listAgents());
      }
      const agentMatch = AGENT_PATH.exec(path);
      if (agentMatch?.[1] && agentMatch[2]) {
        const agentId = decodePathPart(agentMatch[1]);
        if (agentId === null) return send(response, 404, { error: "not found" });
        return await this.#agentRequest(
          request,
          response,
          agentId,
          agentMatch[2],
          agentMatch[3] ?? agentMatch[4] ?? agentMatch[5],
        );
      }
      const match = RUN_PATH.exec(path);
      if (!match?.[1] || !match[2]) return send(response, 404, { error: "not found" });
      if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
      const agentId = decodePathPart(match[1]);
      const routineId = decodePathPart(match[2]);
      if (agentId === null || routineId === null)
        return send(response, 404, { error: "not found" });
      await this.#run(request, response, agentId, routineId);
    } catch (error) {
      if (error instanceof HttpError) return send(response, error.status, { error: error.message });
      if (error instanceof AgentSettingsRefused || error instanceof ContextResetBusyError)
        return send(response, 409, { error: error.message });
      logger.warn("An automation request failed.", error);
      if (!response.headersSent) send(response, 500, { error: "internal error" });
    }
  }

  async #agentRequest(
    request: IncomingMessage,
    response: ServerResponse,
    agentId: string,
    route: string,
    encodedRequestId: string | undefined,
  ): Promise<void> {
    this.#requireAgent(agentId);
    if (route.startsWith("deliveries/")) {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      const deliveryId = encodedRequestId === undefined ? null : decodePathPart(encodedRequestId);
      if (!deliveryId) return send(response, 404, { error: "not found" });
      const result = await this.#deliveryResult(agentId, deliveryId);
      this.#requireAgent(agentId);
      return send(response, 200, result);
    }
    if (route === "pending") {
      if (request.method !== "GET") return send(response, 405, { error: "method not allowed" });
      const pending = await runCauseEffect(this.#options.localAttention(agentId));
      this.#requireAgent(agentId);
      return send(response, 200, this.#pending(agentId, pending));
    }
    if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
    if (route === "context/clear") {
      if (!(await runCauseEffect(this.#options.clearAgentContext(agentId)))) {
        throw new ContextResetBusyError(sourceText("error.agent.waitBeforeClearContext"));
      }
      return send(response, 200, { ok: true });
    }
    const value = await readJson(request);
    this.#requireAgent(agentId);
    if (route === "settings") {
      const input = settingsRequest(value, this.#options.knownAccount);
      const updated = await runCauseEffect(this.#options.updateRuntime(agentId, input));
      const agent = this.#requireAgent(agentId);
      return send(response, 200, {
        id: agent.id,
        name: agent.name,
        provider: updated.provider,
        model: updated.model,
        reasoningEffort: updated.reasoningEffort,
        providerAccountId: updated.providerAccountId ?? null,
      });
    }
    if (route === "messages") {
      const text = requiredString(value, "text", INPUT_LIMITS.messageText);
      const clientMessageId = requiredString(value, "clientMessageId", INPUT_LIMITS.identifier);
      const now = this.#takeSlot(agentId);
      try {
        const receipt = await runCauseEffect(
          this.#options.sendMessage({
            agentId,
            text,
            clientMessageId: `automation:${clientMessageId}`,
          }),
        );
        return send(response, 202, receipt);
      } catch (error) {
        this.#releaseSlot(agentId, now);
        throw error;
      }
    }
    const requestId = encodedRequestId === undefined ? null : decodePathPart(encodedRequestId);
    if (!requestId || requestId.length > INPUT_LIMITS.identifier)
      throw new HttpError(400, "requestId is invalid.");
    const prompt = route.startsWith("prompts/");
    const input = prompt
      ? { kind: "prompt" as const, answers: promptAnswers(value.answers) }
      : { kind: "approval" as const, decision: approvalDecision(value.decision) };
    const current = await runCauseEffect(this.#options.localAttention(agentId));
    this.#requireAgent(agentId);
    const handles = this.#localHandles.get(agentId);
    const target = current.find((item) => handles?.get(attentionKey(item)) === requestId);
    if (
      input.kind === "prompt" &&
      target?.kind === "prompt" &&
      !target.questions.some(localQuestionNeedsOpenBot)
    ) {
      await runCauseEffect(target.answer(input.answers));
    } else if (input.kind === "approval" && target?.kind === "approval") {
      await runCauseEffect(target.respond(input.decision));
    } else {
      throw new HttpError(
        409,
        sourceText(prompt ? "error.backend.promptInactive" : "error.backend.approvalInactive"),
      );
    }
    handles?.delete(attentionKey(target));
    send(response, 200, { ok: true });
  }

  #pending(agentId: string, requests: readonly LocalAttentionRequest[]) {
    const previous = this.#localHandles.get(agentId);
    const handles = new Map<string, string>();
    const prompts = [],
      approvals = [],
      browserTakeovers = [];
    for (const item of requests) {
      const key = attentionKey(item);
      const requestId = previous?.get(key) ?? randomUUID();
      handles.set(key, requestId);
      if (item.kind === "takeover") {
        browserTakeovers.push({ requestId, requiresOpenBot: true });
      } else if (item.kind === "approval") {
        approvals.push({ ...item.approval, threadId: item.threadId, agentId, requestId });
      } else {
        const questions = item.kind === "prompt" ? item.questions : [];
        const requiresOpenBot = item.kind === "secret" || questions.some(localQuestionNeedsOpenBot);
        prompts.push({
          requestId,
          requiresOpenBot,
          questions: requiresOpenBot
            ? []
            : questions.map(({ id, header, question, options }) => ({
                id,
                header,
                question,
                options,
              })),
        });
      }
    }
    this.#localHandles.set(agentId, handles);
    return { prompts, approvals, browserTakeovers };
  }

  async #deliveryResult(agentId: string, deliveryId: string) {
    const delivery = this.#options.delivery(deliveryId);
    if (!delivery || delivery.recipientAgentId !== agentId) throw new HttpError(404, "not found");
    const ended = ENDED_DELIVERY_STATUSES.has(delivery.status);
    return {
      id: deliveryId,
      status: delivery.status,
      turnId: delivery.turnId,
      error: delivery.error,
      answer:
        ended && delivery.turnId
          ? await runCauseEffect(this.#options.turnAnswer(deliveryId, delivery.turnId))
          : null,
    };
  }

  #requireAgent(agentId: string, routine = false) {
    const agent = this.#options.listAgents().find((candidate) => candidate.id === agentId);
    if (!agent) throw new HttpError(404, "not found");
    if (!agentAutomationAllowed(agent, this.#options.agentDefaults()))
      throw new HttpError(
        403,
        routine
          ? sourceText("error.agent.automationOff")
          : sourceText("error.agent.localScriptsOff"),
      );
    return agent;
  }

  async #run(
    request: IncomingMessage,
    response: ServerResponse,
    agentId: string,
    routineId: string,
  ): Promise<void> {
    const value = await readJson(request);
    const payload = value.payload ?? "";
    if (!isString(payload)) return send(response, 400, { error: "payload must be a string." });
    const waitId = value.waitId;
    if (
      waitId !== undefined &&
      (!isString(waitId) || !waitId || waitId.length > INPUT_LIMITS.identifier)
    )
      return send(response, 400, { error: "waitId must be a wait id." });
    if (payload.length > INPUT_LIMITS.automationPayload) {
      const error = sourceText("error.agent.automationPayloadTooLong", {
        limit: INPUT_LIMITS.automationPayload,
      });
      return send(response, 413, { error });
    }
    this.#requireAgent(agentId, true);
    if (!this.#options.listRoutines(agentId).some((routine) => routine.id === routineId)) {
      return send(response, 404, { error: sourceText("error.backend.routineGone") });
    }
    const now = this.#takeSlot(agentId, true);
    let run: Pick<RoutineRun, "id" | "deliveryId">;
    try {
      run = await runCauseEffect(
        this.#options.runRoutine({
          agentId,
          routineId,
          payload,
          ...(waitId === undefined ? {} : { waitId }),
        }),
      );
    } catch (error) {
      this.#releaseSlot(agentId, now);
      if (error instanceof RoutineInputError) return send(response, 409, { error: error.message });
      throw error;
    }
    logger.info(`A local script ran routine ${routineId} of agent ${agentId}.`);
    send(response, 202, { runId: run.id, deliveryId: run.deliveryId });
  }

  #takeSlot(agentId: string, routine = false): number {
    const now = this.#now();
    const recent = (this.#runs.get(agentId) ?? []).filter((time) => now - time < HOUR_MS);
    this.#runs.set(agentId, recent);
    const limit = this.#options.agentDefaults().automationRunsPerHour;
    if (recent.length >= limit) {
      const params = { limit };
      throw new HttpError(
        429,
        routine
          ? sourceText("error.agent.automationRateLimited", params)
          : sourceText("error.agent.localScriptsRateLimited", params),
      );
    }
    recent.push(now);
    return now;
  }

  #listAgents() {
    return this.#options
      .listAgents()
      .filter((agent) => agentAutomationAllowed(agent, this.#options.agentDefaults()))
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        routines: this.#options
          .listRoutines(agent.id)
          .map((routine) => ({ id: routine.id, name: routine.name, active: routine.active })),
      }));
  }

  #releaseSlot(agentId: string, time: number): void {
    const runs = this.#runs.get(agentId);
    const index = runs?.indexOf(time) ?? -1;
    if (runs && index >= 0) runs.splice(index, 1);
  }

  #authorized(header: string | undefined): boolean {
    if (!header?.startsWith("Bearer ") || this.#token.length === 0) return false;
    const candidate = Buffer.from(header.slice(7));
    return candidate.length === this.#token.length && timingSafeEqual(candidate, this.#token);
  }
}

function writeAutomationFile(
  path: string,
  content: string,
): Effect.Effect<void, AutomationServerFailed> {
  return writeFileAtomically(path, content).pipe(toAutomationServerFailed);
}

function decodePathPart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  const body = await readBodyWithin(request, BODY_LIMIT_BYTES);
  return body === null ? null : body.toString("utf8");
}

const ROUTING_ID_KEYS: ReadonlySet<string> = new Set([
  "id",
  "agentId",
  "recipientAgentId",
  "threadId",
  "turnId",
  "requestId",
  "messageId",
  "deliveryId",
  "runId",
  "providerAccountId",
]);

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(responseValue(body)));
}

function responseValue(value: unknown, key?: string): LogValue {
  if (key !== undefined && ROUTING_ID_KEYS.has(key) && isString(value)) return value;
  if (Array.isArray(value)) return value.map((entry) => responseValue(entry));
  if (isDynamicRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, responseValue(entry, name)]),
    );
  return toLogValue(value);
}

async function readJson(request: IncomingMessage): Promise<DynamicRecord> {
  if (request.headers["content-type"]?.split(";", 1)[0]?.trim() !== "application/json") {
    throw new HttpError(415, "Content-Type must be application/json.");
  }
  const body = await readBody(request);
  if (body === null) throw new HttpError(413, "The request body is too large.");
  let value: unknown;
  try {
    value = body.length === 0 ? {} : JSON.parse(body);
  } catch {
    throw new HttpError(400, "The request body is not JSON.");
  }
  if (!isDynamicRecord(value)) throw new HttpError(400, "The request body must be an object.");
  return value;
}

function attentionKey(item: LocalAttentionRequest) {
  return JSON.stringify([item.threadId, item.kind, item.id]);
}

function promptAnswers(value: unknown): Record<string, string[]> {
  if (!isDynamicRecord(value)) {
    throw new HttpError(400, "answers is required.");
  }
  const entries = Object.entries(value);
  if (entries.length > INPUT_LIMITS.promptQuestions) {
    throw new HttpError(400, "Too many prompt answers.");
  }
  const answers: Record<string, string[]> = Object.create(null);
  let totalTextLength = 0;
  for (const [key, answer] of entries) {
    if (
      key.length > INPUT_LIMITS.identifier ||
      !Array.isArray(answer) ||
      answer.length > INPUT_LIMITS.promptAnswersPerQuestion ||
      !answer.every((item) => isString(item) && item.length <= INPUT_LIMITS.promptAnswerText)
    ) {
      throw new HttpError(400, "A prompt answer is invalid.");
    }
    totalTextLength += answer.reduce((length, item) => length + item.length, 0);
    if (totalTextLength > INPUT_LIMITS.promptAnswersTotalText) {
      throw new HttpError(400, sourceText("error.agent.promptAnswersTooLong"));
    }
    answers[key] = answer;
  }
  return answers;
}

function approvalDecision(value: unknown): "accept" | "decline" {
  if (value === "accept" || value === "decline") return value;
  throw new HttpError(400, "approval decision is invalid.");
}

function localQuestionNeedsOpenBot(question: AgentPromptQuestion): boolean {
  return (
    question.isSecret ||
    redactText(question.id) !== question.id ||
    (question.options?.some((option) => redactText(option.label) !== option.label) ?? false)
  );
}

function settingsRequest(
  value: DynamicRecord,
  knownAccount: (id: string) => boolean,
): {
  runtime: ModelRequest;
  providerAccountId: UpdateAgentInput["providerAccountId"];
} {
  const { provider, model, reasoningEffort, providerAccountId, ...rest } = value;
  if (Object.keys(rest).length > 0)
    throw new HttpError(400, `${Object.keys(rest)[0]} cannot be changed here.`);
  if (provider !== undefined && !isAgentProvider(provider))
    throw new HttpError(400, "provider is invalid.");
  if (model !== undefined && !isAgentModel(model)) throw new HttpError(400, "model is invalid.");
  if (reasoningEffort !== undefined && !isReasoningEffort(reasoningEffort))
    throw new HttpError(400, "reasoningEffort is invalid.");
  if (
    providerAccountId !== undefined &&
    providerAccountId !== null &&
    !isProviderAccountId(providerAccountId) &&
    !(isString(providerAccountId) && knownAccount(providerAccountId))
  )
    throw new HttpError(400, "providerAccountId is invalid.");
  if (
    provider === undefined &&
    model === undefined &&
    reasoningEffort === undefined &&
    providerAccountId === undefined
  )
    throw new HttpError(400, "Send provider, model, reasoningEffort or providerAccountId.");
  return { runtime: { provider, model, reasoningEffort }, providerAccountId };
}

function requiredString(value: DynamicRecord, key: string, limit: number): string {
  const text = value[key];
  if (!isString(text) || !text.trim() || text.length > limit)
    throw new HttpError(400, `${key} is invalid.`);
  return text;
}
