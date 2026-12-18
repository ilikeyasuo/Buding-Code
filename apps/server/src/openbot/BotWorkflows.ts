import {
  OpenBotChannelError,
  type McpServers,
  type OpenBotWorkflowAction,
  type OpenBotWorkflowDetail,
  type OpenBotWorkflowResult,
  type OpenBotWorkflows,
} from "@t3tools/contracts";
import {
  channelFailure,
  createWorkflows,
  localWorkflowCalendar,
  parseWorkflowFolderAction,
  WORKFLOW_FOLDERS_FILE,
  WorkflowFoldersStore,
  WorkflowGitHubStore,
  WorkflowInputs as inputs,
  WorkflowRunStore,
  WorkflowStore,
  WorkflowStoreError,
  WorkflowTriggers,
  workflowScheduleDueAt,
  type ChannelService,
  type MailboxStore,
  type OpenBotDatabase,
  type WorkflowGitHubApi,
  type WorkflowsDependencies,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { makeWorkflowServices } from "./WorkflowServices.ts";
import { toChatAttachment } from "./BotMessages.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import type { BotRoutines } from "./BotRoutines.ts";
import type { makeBotWebhooks } from "./BotWebhooks.ts";
import { ANSWER_FRAME, type DeliveryPort } from "./channelHooks.ts";

const isWorkflowStoreError = Schema.is(WorkflowStoreError);
const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
function failure({ cause }: { cause: unknown }) {
  if (isWorkflowStoreError(cause))
    return new OpenBotChannelError({
      reason: cause.code == "missing" ? "not-found" : "refused",
      message: cause.message,
    });
  return refused("This workflow operation could not be completed.");
}
const parse = <A>(read: () => A) =>
  Effect.try({
    try: read,
    catch: () => refused("The workflow input is invalid."),
  });
type Webhooks = Effect.Success<ReturnType<typeof makeBotWebhooks>>;

export interface BotWorkflowIntegrations {
  readonly githubApp: () => string | null;
  readonly githubApi?: WorkflowGitHubApi;
  readonly connectionOn: WorkflowsDependencies["connectionOn"];
  readonly post: WorkflowsDependencies["post"];
  readonly telegramSend?: WorkflowsDependencies["telegramSend"];
  readonly discordSend?: WorkflowsDependencies["discordSend"];
  readonly slackSend?: WorkflowsDependencies["slackSend"];
  readonly emailSend?: WorkflowsDependencies["emailSend"];
  readonly timezone?: () => string;
}

export const makeBotWorkflows = Effect.fn("OpenBot.workflows")(function* (
  database: OpenBotDatabase,
  service: ChannelService,
  routines: BotRoutines,
  mailbox: MailboxStore,
  bots: BotRegistry,
  delivery: () => DeliveryPort,
  stopDelivery: WorkflowsDependencies["stopDelivery"],
  changed: (id: string | null) => void,
  servers: () => McpServers,
  integrations?: BotWorkflowIntegrations,
) {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const generation = yield* TextGeneration;
  const media = yield* makeWorkflowServices(mailbox, servers);
  const timezone =
    integrations?.timezone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const store = new WorkflowStore({ database, nextDueAt: workflowScheduleDueAt(timezone) });
  const runs = new WorkflowRunStore({ database });
  const folders = new WorkflowFoldersStore(path.join(config.stateDir, WORKFLOW_FOLDERS_FILE));
  yield* folders.initialize();
  const folderContext = () => ({ workflowIds: new Set(store.list().map((w) => w.id)) });
  const db = database.connection;
  // A provider turn may finish before OpenBot's step reconciler sees the delivery.
  db.exec(`CREATE TABLE IF NOT EXISTS t3_workflow_answers (
    step_id TEXT PRIMARY KEY REFERENCES workflow_steps(step_id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL, turn_id TEXT NOT NULL, answer TEXT NOT NULL,
    UNIQUE(agent_id, turn_id)
  )`);
  const put =
    db.prepare(`INSERT OR REPLACE INTO t3_workflow_answers(step_id, agent_id, turn_id, answer)
    SELECT step_id, agent_id, ?, ? FROM workflow_steps
    WHERE delivery_id = ? AND agent_id = ? AND status = 'running'`);
  const answer = db.prepare(
    "SELECT answer FROM t3_workflow_answers WHERE agent_id=? AND turn_id=?",
  );
  const clear = db.prepare(`DELETE FROM t3_workflow_answers WHERE EXISTS (
    SELECT 1 FROM workflow_steps WHERE step_id=t3_workflow_answers.step_id AND status <> 'running')`);
  let notice: OpenBotWorkflows["notice"] = null;
  let sequence = 0;
  const runtime = yield* Effect.acquireRelease(
    createWorkflows({
      ...media.ports,
      store,
      runs,
      github: new WorkflowGitHubStore({ database }),
      githubApp: () => integrations?.githubApp() ?? null,
      ...(integrations?.githubApi ? { githubApi: integrations.githubApi } : {}),
      delivery: (id) => mailbox.getDelivery(id)?.delivery ?? null,
      turnAnswer: (id, turnId) => {
        const row = answer.get(id, turnId);
        return row ? String(row.answer) : null;
      },
      sendHandoff: Effect.fn("OpenBot.workflowHandoff")(function* ({
        run,
        agentId,
        text,
        sourcePaths,
        idempotencyKey,
      }) {
        if (!bots.get(agentId)) return yield* channelFailure("Unknown workflow recipient.");
        const id = yield* routines.enqueue(
          run,
          agentId,
          text,
          idempotencyKey,
          undefined,
          sourcePaths,
        );
        delivery().schedule(agentId);
        return id;
      }, Effect.uninterruptible),
      filePath: (attachmentId) =>
        mailbox.resolveAttachment(attachmentId).pipe(Effect.map((file) => file?.path ?? null)),
      stopDelivery,
      generateText: Effect.fn("OpenBot.workflowText")(function* (request) {
        const modelSelection = bots.workflowSelection(request);
        if (!modelSelection)
          return yield* Effect.fail({ message: "The selected workflow model is unavailable." });
        const attachments = mailbox.attachmentsForPaths(request.images).map(toChatAttachment);
        if (
          attachments.length != request.images.length ||
          attachments.some((file) => file.type != "image")
        )
          return yield* Effect.fail({ message: "The workflow image is unavailable." });
        const response = yield* generation
          .generateTranscriptionPostProcessing({
            cwd: config.stateDir,
            modelSelection,
            prompt: ANSWER_FRAME + request.prompt,
            ...(attachments.length ? { attachments } : {}),
          })
          .pipe(
            Effect.mapError(() => ({
              message: "The workflow model could not generate a response.",
            })),
          );
        return response.transcription;
      }),
      channelPost: (input) => service.postNote(input),
      connectionOn: (id) => integrations?.connectionOn(id) ?? false,
      post: (connectionId, placeId, markdown) =>
        integrations
          ? integrations.post(connectionId, placeId, markdown)
          : Effect.succeed({ failure: "not-running" as const }),
      ...(integrations?.telegramSend ? { telegramSend: integrations.telegramSend } : {}),
      ...(integrations?.discordSend ? { discordSend: integrations.discordSend } : {}),
      ...(integrations?.slackSend ? { slackSend: integrations.slackSend } : {}),
      ...(integrations?.emailSend ? { emailSend: integrations.emailSend } : {}),
      notify: (event) => {
        notice = { ...event, id: String(++sequence) };
        changed(event.workflowId);
      },
      changed,
      // The host scheduler already checks all due sources on the same clock.
      rearm: () => {},
      timezone,
    }),
    (handle) => handle.close(),
  );

  const triggers = new WorkflowTriggers({
    store,
    timezone,
    changed,
    start: runtime.startScheduled,
  });
  const list = Effect.gen(function* () {
    const items = yield* runtime.list().pipe(Effect.mapError(failure));
    const workflowIds = new Set(items.map((w) => w.id));
    return {
      items,
      folders: folders.getSnapshot({ workflowIds }),
      notice: notice && workflowIds.has(notice.workflowId) ? notice : null,
    };
  });
  const detail = Effect.fn("OpenBot.workflowDetail")(function* (workflowId: string) {
    const info = yield* runtime.get(workflowId);
    const versions = yield* runtime.versions(workflowId);
    return { ...info, versions } satisfies OpenBotWorkflowDetail;
  }, Effect.mapError(failure));
  const page = (workflowId: string, before?: string) =>
    runtime
      .runs({ workflowId, limit: 10, ...(before ? { before } : {}) })
      .pipe(Effect.mapError(failure));
  const scheduledCalendar = (input: { from: string; to: string }) =>
    localWorkflowCalendar(runtime, input).pipe(Effect.mapError(failure));

  const action = (webhooks: Webhooks) =>
    Effect.fn("OpenBot.workflowAction")(function* (
      input: Exclude<OpenBotWorkflowAction, { _tag: "file" }>,
    ): Effect.fn.Return<OpenBotWorkflowResult, OpenBotChannelError> {
      switch (input._tag) {
        case "models":
          return {
            _tag: "models",
            text: input.media ? [] : bots.workflowModels(),
            media: input.media ? yield* media.models() : [],
            accounts: input.media ? (media.mediaProviders().accounts ?? []) : [],
          };
        case "quote":
          return { _tag: "quote", ...(yield* media.quote(input.fields)) };
        case "create": {
          const request = yield* parse(() => inputs.parseCreateWorkflow(input));
          const { summary } = yield* runtime.create(request).pipe(Effect.mapError(failure));
          return { _tag: "created", workflowId: summary.id };
        }
        case "copy": {
          const original = yield* runtime.get(input.workflowId).pipe(Effect.mapError(failure));
          if (original.needsNewerApp)
            return yield* refused("Update the host before copying this workflow.");
          const request = yield* parse(() =>
            inputs.parseCreateWorkflow({ title: input.title, graph: original.graph, paused: true }),
          );
          const { summary } = yield* runtime.createCopy(request).pipe(Effect.mapError(failure));
          return { _tag: "created", workflowId: summary.id };
        }
        case "rename":
          yield* runtime
            .rename(yield* parse(() => inputs.parseRenameWorkflow(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "pause":
          yield* runtime
            .setPaused(yield* parse(() => inputs.parseSetWorkflowPaused(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "delete":
          yield* runtime.remove(input.workflowId).pipe(Effect.mapError(failure));
          break;
        case "folder": {
          const { _tag, ...fields } = input.action;
          const op = yield* parse(() => parseWorkflowFolderAction({ type: _tag, ...fields }));
          yield* folders.mutate(op, folderContext()).pipe(Effect.mapError(failure));
          changed(null);
          break;
        }
        case "save": {
          const saved = yield* runtime
            .saveGraph(yield* parse(() => inputs.parseSaveWorkflowGraph(input)))
            .pipe(Effect.mapError(failure));
          if (!saved.ok)
            return {
              _tag: "conflict",
              revision: saved.conflict.revision,
              graph: saved.conflict.graph,
            };
          return { _tag: "saved", revision: saved.revision };
        }
        case "version":
          return {
            _tag: "version",
            graph: yield* runtime.versionGraph(input).pipe(Effect.mapError(failure)),
          };
        case "restore":
          yield* runtime.restoreVersion(input).pipe(Effect.mapError(failure));
          break;
        case "start":
          yield* runtime
            .startRun(yield* parse(() => inputs.parseStartWorkflowRun(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "step":
          yield* runtime
            .runStep(yield* parse(() => inputs.parseRunWorkflowStep(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "stopRun":
          yield* runtime.stopRun(input.runId).pipe(Effect.mapError(failure));
          break;
        case "stopStep":
          yield* runtime.stopStep(input.stepId).pipe(Effect.mapError(failure));
          break;
        case "decide":
          yield* runtime.decide(input).pipe(Effect.mapError(failure));
          break;
        case "retry":
          yield* runtime
            .retryStep(yield* parse(() => inputs.parseRetryWorkflowStep(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "settings":
          return {
            _tag: "settings",
            ...(yield* runtime.stepSettings(input.stepId).pipe(Effect.mapError(failure))),
          };
        case "older":
          return { _tag: "older", page: yield* page(input.workflowId, input.before) };
        case "rotate": {
          if (!webhooks.enabled) return yield* refused("Webhooks are disabled on this host.");
          const events = yield* webhooks.open.pipe(
            Effect.mapError(() => refused("Could not open the webhook key store.")),
          );
          return {
            _tag: "rotated",
            ...(yield* events.rotateWorkflowSecret(input).pipe(Effect.mapError(failure))),
          };
        }
        case "setConcurrency": {
          const summary = yield* runtime
            .setConcurrency(yield* parse(() => inputs.parseSetWorkflowConcurrency(input)))
            .pipe(Effect.mapError(failure));
          return {
            _tag: "concurrency",
            concurrency: summary.concurrency ?? { mode: "skip" },
          };
        }
        case "stopAllRuns": {
          const { stopped } = yield* runtime
            .stopAllRuns(input.workflowId)
            .pipe(Effect.mapError(failure));
          return { _tag: "stoppedAll", stopped };
        }
        case "queue": {
          const queuePage = yield* runtime
            .queue(yield* parse(() => inputs.parseWorkflowQueue(input)))
            .pipe(Effect.mapError(failure));
          return { _tag: "queue", page: queuePage };
        }
        case "runQueued":
          yield* runtime
            .runQueued(yield* parse(() => inputs.parseRunWorkflowQueued(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "removeQueued":
          yield* runtime
            .removeQueued(yield* parse(() => inputs.parseRemoveWorkflowQueued(input)))
            .pipe(Effect.mapError(failure));
          break;
        case "clearQueue": {
          const { cleared } = yield* runtime
            .clearQueue(input.workflowId)
            .pipe(Effect.mapError(failure));
          return { _tag: "clearedQueue", cleared };
        }
      }
      return { _tag: "done" };
    });
  return {
    list,
    detail,
    action,
    runs: page,
    scheduledCalendar,
    runtime,
    triggers,
    saveAnswer(deliveryId: string, botId: string, turnId: string, text: string) {
      put.run(turnId, text, deliveryId, botId);
    },
    sweep: Effect.fn("OpenBot.sweepWorkflows")(function* () {
      yield* runtime.sweep();
      clear.run();
    }),
  };
});
