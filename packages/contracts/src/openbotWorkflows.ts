import { OpenBotWorkflowFileAction, OpenBotWorkflowFileResult } from "./openbotWorkflowFiles.ts";
import * as Schema from "effect/Schema";
import { OpenBotRoutineSchedule } from "./openbotChannels.ts";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
const Port = Schema.Literals(["text", "image", "file"]);
const Branch = Schema.Literals(["yes", "no"]);
const Fields = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]),
);
const RunStatus = Schema.Literals(["running", "approval", "stopping", "done", "failed", "stopped"]);
const ConcurrencyLimit = Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 10 }));
export const OpenBotWorkflowConcurrencyMode = Schema.Literals(["skip", "queue", "parallel"]);
export type OpenBotWorkflowConcurrencyMode = typeof OpenBotWorkflowConcurrencyMode.Type;
export const OpenBotWorkflowConcurrency = Schema.Struct({
  mode: OpenBotWorkflowConcurrencyMode,
  limit: Schema.optionalKey(ConcurrencyLimit),
});
export type OpenBotWorkflowConcurrency = typeof OpenBotWorkflowConcurrency.Type;
export const OpenBotWorkflowRunSource = Schema.Literals([
  "manual",
  "schedule",
  "webhook",
  "email",
  "github",
  "discord",
  "telegram",
  "slack",
]);
export type OpenBotWorkflowRunSource = typeof OpenBotWorkflowRunSource.Type;
export const OpenBotWorkflowQueuedEvent = Schema.Struct({
  id: Id,
  nodeId: Id,
  source: OpenBotWorkflowRunSource,
  item: Schema.String,
  receivedAt: Schema.String,
});
export type OpenBotWorkflowQueuedEvent = typeof OpenBotWorkflowQueuedEvent.Type;
export const OpenBotWorkflowQueuePage = Schema.Struct({
  items: Schema.Array(OpenBotWorkflowQueuedEvent),
  total: Schema.Int,
});
export type OpenBotWorkflowQueuePage = typeof OpenBotWorkflowQueuePage.Type;

export const OpenBotWorkflowGraph = Schema.Struct({
  /** Executable steps and canvas annotations, in creation order. */
  nodes: Schema.Array(
    Schema.Struct({
      id: Id,
      kind: Schema.Literals([
        "text",
        "prompt",
        "asset",
        "llm",
        "agent",
        "image",
        "trigger",
        "condition",
        "approval",
        "output",
        "note",
        "shape",
      ]),
      at: Point,
      size: Schema.optionalKey(
        Schema.Struct({
          width: Schema.optionalKey(Schema.Finite),
          height: Schema.optionalKey(Schema.Finite),
          font: Schema.optionalKey(Schema.Finite),
        }),
      ),
      locked: Schema.optionalKey(Schema.Boolean),
      /** Persist the native OpenBot field names, including templates and answer specifications. */
      fields: Fields,
      schedule: Schema.optionalKey(OpenBotRoutineSchedule),
    }),
  ),
  /** A condition's outgoing connections have an explicit yes or no branch. */
  edges: Schema.Array(
    Schema.Struct({
      id: Id,
      from: Id,
      to: Id,
      type: Port,
      branch: Schema.optionalKey(Branch),
    }),
  ),
  /** Freehand annotations use graph coordinates, independent of zoom. */
  strokes: Schema.Array(
    Schema.Struct({
      id: Id,
      brush: Schema.String,
      color: Schema.String,
      width: Schema.Finite,
      points: Schema.Array(Point),
    }),
  ),
});
export type OpenBotWorkflowGraph = typeof OpenBotWorkflowGraph.Type;

const Summary = Schema.Struct({
  id: Id,
  title: Schema.String,
  steps: Schema.Int,
  updatedAt: Schema.String,
  /** Last attempted run, including a run awaiting a decision. */
  lastRun: Schema.NullOr(Schema.Struct({ status: RunStatus, at: Schema.String })),
  paused: Schema.optionalKey(Schema.Literal(true)),
  concurrency: Schema.optionalKey(OpenBotWorkflowConcurrency),
});
export const OpenBotWorkflows = Schema.Struct({
  /** Only summaries are sent while no canvas is open. */
  items: Schema.Array(Summary),
  /** Folder placement shared between devices on this environment. */
  folders: Schema.Struct({
    revision: Schema.Int,
    folders: Schema.Array(Schema.Struct({ id: Id, name: Schema.String })),
    placement: Schema.Record(Id, Id),
  }),
  /** The latest approval or output directed to connected viewers. */
  notice: Schema.NullOr(
    Schema.Struct({
      id: Id,
      kind: Schema.Literals(["approval", "output"]),
      workflowId: Id,
      workflowTitle: Schema.String,
      text: Schema.String,
    }),
  ),
});
export type OpenBotWorkflows = typeof OpenBotWorkflows.Type;

export const OpenBotWorkflowRef = Schema.Struct({ workflowId: Id });
export const OpenBotWorkflowDetail = Schema.Struct({
  summary: Summary,
  graph: OpenBotWorkflowGraph,
  /** Saving requires the revision on which the draft was based. */
  revision: Schema.Int,
  triggers: Schema.Array(
    Schema.Struct({
      nodeId: Id,
      type: Schema.Literals([
        "manual",
        "schedule",
        "webhook",
        "email",
        "message",
        "github",
        "discord",
        "telegram",
        "slack",
      ]),
      nextDueAt: Schema.NullOr(Schema.String),
      webhookUrl: Schema.NullOr(Schema.String),
    }),
  ),
  /** Never write a graph whose format this host cannot understand. */
  needsNewerApp: Schema.optionalKey(Schema.Literal(true)),
  format: Schema.optionalKey(Schema.Int),
  hostFormat: Schema.optionalKey(Schema.Int),
  versions: Schema.Array(
    Schema.Struct({
      id: Id,
      at: Schema.String,
      kind: Schema.Literals(["auto", "restore", "run"]),
      revision: Schema.Int,
    }),
  ),
  /** Live collaborative client spots (clientId -> selected nodeId). */
  spots: Schema.optionalKey(Schema.Record(Id, Id)),
  /** Detailed collaborative presence spots with cursor coordinates & freshness timestamp. */
  spotDetails: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        clientId: Id,
        nodeId: Schema.NullOr(Id),
        x: Schema.optionalKey(Schema.Finite),
        y: Schema.optionalKey(Schema.Finite),
        updatedAt: Schema.String,
        memberId: Schema.optionalKey(Schema.NullOr(Id)),
      }),
    ),
  ),
});
export type OpenBotWorkflowDetail = typeof OpenBotWorkflowDetail.Type;

const Step = Schema.Struct({
  id: Id,
  workflowId: Id,
  runId: Schema.NullOr(Id),
  nodeId: Id,
  attempt: Schema.Int,
  agentId: Schema.NullOr(Id),
  status: Schema.Literals(["running", "approval", "done", "failed", "stopped", "skipped"]),
  /** Last response or branch chosen by this attempt. */
  output: Schema.NullOr(Schema.String),
  branch: Schema.NullOr(Branch),
  error: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  endedAt: Schema.NullOr(Schema.String),
  waiting: Schema.optionalKey(Schema.Boolean),
});
export const OpenBotWorkflowRuns = Schema.Struct({
  /** Ordered runs with every step attempt, newest runs first. */
  runs: Schema.Array(
    Schema.Struct({
      run: Schema.Struct({
        id: Id,
        workflowId: Id,
        number: Schema.Int,
        triggerNodeId: Schema.NullOr(Id),
        source: OpenBotWorkflowRunSource,
        status: RunStatus,
        error: Schema.NullOr(Schema.String),
        startedAt: Schema.String,
        endedAt: Schema.NullOr(Schema.String),
        item: Schema.optionalKey(Schema.String),
      }),
      steps: Schema.Array(Step),
    }),
  ),
  /** Steps explicitly run outside a full workflow. */
  soloSteps: Schema.Array(Step),
  nextBefore: Schema.NullOr(Schema.String),
  queued: Schema.optionalKey(Schema.Array(OpenBotWorkflowQueuedEvent)),
  queuedTotal: Schema.optionalKey(Schema.Int),
});
export type OpenBotWorkflowRuns = typeof OpenBotWorkflowRuns.Type;

const Folder = Schema.Union([
  Schema.TaggedStruct("create", {
    id: Id,
    name: Schema.String,
    workflowIds: Schema.optionalKey(Schema.Array(Id)),
  }),
  Schema.TaggedStruct("rename", { folderId: Id, name: Schema.String }),
  Schema.TaggedStruct("delete", { folderId: Id }),
  Schema.TaggedStruct("place", { folderId: Schema.NullOr(Id), workflowIds: Schema.Array(Id) }),
]);
const version = { workflowId: Id, versionId: Id };
export const OpenBotWorkflowAction = Schema.Union([
  /** Load host model choices, including signed-in media services only on request. */
  Schema.TaggedStruct("models", { media: Schema.Boolean }),
  /** Compute a quote from the same settings used at execution time. */
  Schema.TaggedStruct("quote", { fields: Fields }),
  Schema.TaggedStruct("file", { input: OpenBotWorkflowFileAction }),
  Schema.TaggedStruct("create", {
    title: Schema.String,
    graph: Schema.optionalKey(OpenBotWorkflowGraph),
    paused: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.TaggedStruct("copy", { workflowId: Id, title: Schema.String }),
  Schema.TaggedStruct("rename", { workflowId: Id, title: Schema.String }),
  Schema.TaggedStruct("pause", { workflowId: Id, paused: Schema.Boolean }),
  Schema.TaggedStruct("delete", { workflowId: Id }),
  Schema.TaggedStruct("folder", { action: Folder }),
  Schema.TaggedStruct("save", {
    workflowId: Id,
    baseRevision: Schema.Int,
    graph: OpenBotWorkflowGraph,
  }),
  Schema.TaggedStruct("version", version),
  Schema.TaggedStruct("restore", version),
  /** Request IDs make retries after network interruptions safe. */
  Schema.TaggedStruct("start", {
    workflowId: Id,
    requestId: Id,
    fromNodeId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("step", { workflowId: Id, requestId: Id, nodeId: Id }),
  Schema.TaggedStruct("stopStep", { stepId: Id }),
  Schema.TaggedStruct("stopRun", { runId: Id }),
  Schema.TaggedStruct("retry", { stepId: Id, requestId: Id }),
  Schema.TaggedStruct("decide", { stepId: Id, approved: Schema.Boolean }),
  Schema.TaggedStruct("settings", { stepId: Id }),
  Schema.TaggedStruct("older", { workflowId: Id, before: Schema.String }),
  Schema.TaggedStruct("rotate", { workflowId: Id, nodeId: Id }),
  Schema.TaggedStruct("setConcurrency", {
    workflowId: Id,
    mode: OpenBotWorkflowConcurrencyMode,
    limit: Schema.optionalKey(ConcurrencyLimit),
  }),
  Schema.TaggedStruct("stopAllRuns", { workflowId: Id }),
  Schema.TaggedStruct("queue", {
    workflowId: Id,
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  }),
  Schema.TaggedStruct("runQueued", { workflowId: Id, queueId: Id }),
  Schema.TaggedStruct("removeQueued", { workflowId: Id, queueId: Id }),
  Schema.TaggedStruct("clearQueue", { workflowId: Id }),
  Schema.TaggedStruct("githubCatalog", {}),
  Schema.TaggedStruct("githubOptions", { repo: Schema.String.check(Schema.isMaxLength(200)) }),
  Schema.TaggedStruct("githubHistory", {
    workflowId: Id,
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  }),
  Schema.TaggedStruct("githubRunLastEvent", {
    workflowId: Id,
    nodeId: Id,
    requestId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("builderOpen", { workflowId: Id }),
  Schema.TaggedStruct("builderSend", {
    workflowId: Id,
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
    agentId: Schema.optionalKey(Id),
    attachmentDraftIds: Schema.optionalKey(Schema.Array(Id)),
  }),
  Schema.TaggedStruct("builderRuntime", {
    workflowId: Id,
    provider: Schema.optionalKey(Id),
    model: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    reasoningEffort: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))),
  }),
  Schema.TaggedStruct("builderReset", { workflowId: Id }),
  Schema.TaggedStruct("builderStop", { workflowId: Id }),
  Schema.TaggedStruct("setSpot", {
    workflowId: Id,
    nodeId: Schema.NullOr(Id),
    clientId: Id,
    x: Schema.optionalKey(Schema.Finite),
    y: Schema.optionalKey(Schema.Finite),
  }),
]);
export type OpenBotWorkflowAction = typeof OpenBotWorkflowAction.Type;
export const OpenBotWorkflowResult = Schema.Union([
  Schema.TaggedStruct("models", {
    /** Model and reasoning choices reported by the enabled providers. */
    text: Schema.Array(
      Schema.Struct({
        provider: Id,
        id: Schema.String,
        name: Schema.String,
        efforts: Schema.Array(Schema.String),
      }),
    ),
    /** Available subscriptions and live imagery catalogs, without credentials or endpoints. */
    media: Schema.Array(
      Schema.Struct({
        id: Id,
        provider: Schema.Literals(["codex", "grok", "sunra", "higgsfield", "openbot"]),
        name: Schema.String,
        maker: Schema.String,
        subscription: Schema.String,
        kinds: Schema.Array(Schema.Literals(["image", "video"])),
        voices: Schema.Boolean,
        aspects: Schema.optionalKey(
          Schema.Array(
            Schema.Literals(["1:1", "4:3", "16:9", "9:16", "4:5", "5:4", "21:9", "3:4"]),
          ),
        ),
        durations: Schema.optionalKey(Schema.Array(Schema.Number)),
        defaultDuration: Schema.optionalKey(Schema.Number),
        resolutions: Schema.optionalKey(Schema.Array(Schema.String)),
        transparent: Schema.optionalKey(Schema.Boolean),
        options: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              name: Id,
              kind: Schema.Literals(["switch", "choice"]),
              values: Schema.Array(Schema.String),
              default: Schema.String,
            }),
          ),
        ),
      }),
    ),
    /** Names are scoped to the selected service on the active host. */
    accounts: Schema.Array(
      Schema.Struct({ provider: Id, id: Id, name: Schema.NullOr(Schema.String) }),
    ),
  }),
  Schema.TaggedStruct("quote", {
    /** Null means that the service did not report an estimate or balance. */
    credits: Schema.NullOr(Schema.Finite),
    available: Schema.NullOr(Schema.Finite),
  }),
  Schema.TaggedStruct("file", { result: OpenBotWorkflowFileResult }),
  Schema.TaggedStruct("done", {}),
  Schema.TaggedStruct("created", { workflowId: Id }),
  Schema.TaggedStruct("saved", { revision: Schema.Int }),
  Schema.TaggedStruct("conflict", { revision: Schema.Int, graph: OpenBotWorkflowGraph }),
  Schema.TaggedStruct("version", { graph: OpenBotWorkflowGraph }),
  Schema.TaggedStruct("older", { page: OpenBotWorkflowRuns }),
  Schema.TaggedStruct("settings", {
    /** Inputs captured when this specific step ran, even if the canvas changed later. */
    settings: Schema.NullOr(Fields),
    sources: Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          from: Id,
          type: Port,
          stepId: Schema.NullOr(Id),
          attachmentId: Schema.NullOr(Id),
        }),
      ),
    ),
  }),
  /** Secrets are returned only by the explicit rotation command. */
  Schema.TaggedStruct("rotated", {
    secret: Schema.String,
    urlToken: Schema.optional(Schema.String),
  }),
  Schema.TaggedStruct("concurrency", { concurrency: OpenBotWorkflowConcurrency }),
  Schema.TaggedStruct("stoppedAll", { stopped: Schema.Int }),
  Schema.TaggedStruct("queue", { page: OpenBotWorkflowQueuePage }),
  Schema.TaggedStruct("clearedQueue", { cleared: Schema.Int }),
  Schema.TaggedStruct("githubCatalog", {
    connected: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    repositories: Schema.Array(
      Schema.Struct({
        fullName: Schema.String,
        private: Schema.Boolean,
        canWrite: Schema.Boolean,
        events: Schema.Array(Schema.String),
      }),
    ),
  }),
  Schema.TaggedStruct("githubOptions", {
    labels: Schema.Array(Schema.String),
    assignees: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("githubHistory", {
    events: Schema.Array(
      Schema.Struct({
        id: Id,
        event: Schema.String,
        action: Schema.NullOr(Schema.String),
        repo: Schema.String,
        summary: Schema.String,
        receivedAt: Schema.String,
        runId: Schema.NullOr(Id),
      }),
    ),
  }),
  Schema.TaggedStruct("builderState", {
    workflowId: Id,
    messages: Schema.Array(
      Schema.Struct({
        id: Id,
        role: Schema.Literals(["user", "assistant"]),
        text: Schema.String,
        createdAt: Schema.String,
        appliedRevision: Schema.NullOr(Schema.Int),
        attachmentDraftIds: Schema.optionalKey(Schema.Array(Id)),
      }),
    ),
    running: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    conflict: Schema.optionalKey(Schema.Boolean),
    threadId: Schema.optionalKey(Schema.NullOr(Id)),
    runtime: Schema.optionalKey(
      Schema.Struct({
        provider: Schema.NullOr(Schema.String),
        model: Schema.NullOr(Schema.String),
        reasoningEffort: Schema.NullOr(Schema.String),
      }),
    ),
  }),
]);
export type OpenBotWorkflowResult = typeof OpenBotWorkflowResult.Type;
