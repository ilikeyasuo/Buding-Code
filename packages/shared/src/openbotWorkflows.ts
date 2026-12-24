import type {
  OpenBotWorkflowGraph,
  OpenBotWorkflowResult,
} from "@t3tools/contracts/openbotWorkflows";
import {
  ADD_KEYS,
  addFields,
  addKind,
  isWorkflowGraph,
  type AddKey,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
  WORKFLOW_MEDIA_MODELS,
  WORKFLOW_VIDEO_VOICES,
  workflowMediaModel,
  workflowMediaKind,
  workflowMediaSpecs,
  workflowMediaResolutions,
  workflowVideoDurations,
  workflowMediaAspects,
} from "@t3tools/openbot-vendor/workflow";
import { msg, type M } from "gt-i18n";

export {
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowEdge,
  type WorkflowNodeKind,
  type WorkflowBranch,
  type WorkflowPoint,
  type GraphPlace,
  type AddKey,
  type WorkflowStroke,
  ADD_KEYS,
  insertAtPlace,
  placeAfter,
  placeKeys,
  linkType,
  flowRows,
  workflowFlowTree,
  workflowGraphProblem,
  WORKFLOW_PORTS,
  isWorkflowGraph,
  isWorkflowStepKind,
  workflowLoopEdges,
  workflowAnswerProblems,
  type WorkflowFile,
  decodeWorkflowFile,
  encodeWorkflowFile,
  matchWorkflowFileReferences,
  workflowFromFile,
  serializeWorkflowFile,
  workflowFileName,
  WORKFLOW_FILE_MAX_BYTES,
} from "@t3tools/openbot-vendor/workflow";

export function workflowGraph(input: OpenBotWorkflowGraph): WorkflowGraph {
  if (!isWorkflowGraph(input)) throw new Error("Invalid workflow graph.");
  return input;
}

export const workflowNodeLabels = {
  text: msg("Text"),
  note: msg("Note"),
  shape: msg("Shape"),
  trigger: msg("Trigger"),
  prompt: msg("Input text"),
  asset: msg("Image input"),
  llm: msg("Model"),
  agent: msg("Bot"),
  image: msg("Generate image"),
  video: msg("Generate video"),
  condition: msg("Condition"),
  approval: msg("Approval"),
  output: msg("Output"),
} satisfies Record<WorkflowNodeKind | "video", unknown>;
const statuses = new Map([
  ["approval", msg("Needs approval")],
  ["running", msg("Running")],
  ["done", msg("Completed")],
  ["stopped", msg("Stopped")],
  ["stopping", msg("Stopping")],
  ["failed", msg("Failed")],
  ["skipped", msg("Skipped")],
  ["waiting", msg("Waiting")],
]);

export function workflowStatus(value: string, m: M) {
  const label = statuses.get(value);
  return label ? m(label) : value;
}
export function workflowStepName(node: WorkflowNode, m: M) {
  const name = node.fields.stepName;
  if (typeof name == "string" && name.trim()) return name;
  return m(
    workflowNodeLabels[node.kind == "image" && node.fields.media == "video" ? "video" : node.kind],
  );
}

const isAddKey = (key: string): key is AddKey => ADD_KEYS.some((kind) => kind == key);
export function newWorkflowNode(
  key: WorkflowNodeKind | "video",
  id: string,
  at: { x: number; y: number },
): WorkflowNode {
  if (isAddKey(key)) return { id, at, kind: addKind(key), fields: addFields(key) };
  return { id, at, kind: key, fields: key == "trigger" ? { trigger: "manual" } : {} };
}
export function removeWorkflowNode(graph: WorkflowGraph, id: string): WorkflowGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((node) => node.id != id),
    edges: graph.edges.filter((edge) => edge.from != id && edge.to != id),
  };
}

type Name = { id: string; name: string };
type FieldOption = { value: string; label: string };
export type WorkflowModels = Extract<OpenBotWorkflowResult, { _tag: "models" }>;

const WORKFLOW_GITHUB_EVENTS = [
  "issue.opened",
  "issue.closed",
  "issue.labeled",
  "pr.opened",
  "pr.updated",
  "pr.reviewRequested",
  "pr.reviewSubmitted",
  "pr.checksFailed",
  "pr.merged",
  "comment",
  "mention",
  "assigned",
] as const;
export const WORKFLOW_GITHUB_FILTERS = ["notBot", "firstTime", "title", "branch"] as const;
const WORKFLOW_GITHUB_ACTIONS = [
  "comment",
  "label.add",
  "label.remove",
  "assign",
  "review.request",
  "review.approve",
  "review.changes",
  "close",
  "reopen",
  "issue.create",
] as const;
const WORKFLOW_CHAT_ACTIONS = ["reply", "post", "react"] as const;
const WORKFLOW_DISCORD_SLACK_EMOJI = ["✅", "👀", "🎉", "❌"] as const;
const WORKFLOW_TELEGRAM_EMOJI = ["👍", "👀", "🎉", "👌"] as const;

const TRIGGER_SPECIFIC_FIELDS = [
  "timezone",
  "answer",
  "connectionId",
  "placeId",
  "repositories",
  "repository",
  "event",
  "filters",
  "labels",
  "titleText",
  "branch",
  "roles",
  "text",
  "folder",
  "from",
  "files",
] as const;

const OUTPUT_SPECIFIC_FIELDS = [
  "channelId",
  "connectionId",
  "placeId",
  "path",
  "repository",
  "item",
  "action",
  "to",
  "mode",
  "labels",
  "labelsFrom",
  "person",
  "reason",
  "title",
  "emoji",
] as const;

const GITHUB_TEXT_ACTIONS = new Set(["comment", "review.changes", "issue.create"]);
const GITHUB_LABEL_ACTIONS = new Set(["label.add", "label.remove", "issue.create"]);
const GITHUB_PERSON_ACTIONS = new Set(["assign", "review.request"]);

function listLines(value: unknown): string[] {
  return typeof value == "string"
    ? value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : [];
}

type Field = {
  key: string;
  label: string;
  multi?: boolean;
  options?: FieldOption[];
  value?: string;
};
export function workflowFields(
  node: WorkflowNode,
  bots: readonly Name[],
  channels: readonly Name[],
  m: M,
  catalog?: WorkflowModels | null,
): Field[] {
  const fields: Field[] = [];
  const field = (key: string, label: string, multi = false) => {
    fields.push({ key, label, multi });
  };
  const select = (key: string, label: string, options: FieldOption[], value?: string) => {
    fields.push({ key, label, options, ...(value != null ? { value } : {}) });
  };
  const automatic = { value: "", label: m(msg("Default")) };
  const names = (items: readonly Name[]) =>
    items.map(({ id, name }) => ({ value: id, label: name }));
  const options = (items: readonly string[]) => items.map((value) => ({ value, label: value }));
  const githubEventLabels: Record<(typeof WORKFLOW_GITHUB_EVENTS)[number], string> = {
    "issue.opened": m(msg("Issue opened")),
    "issue.closed": m(msg("Issue closed")),
    "issue.labeled": m(msg("Issue labeled")),
    "pr.opened": m(msg("Pull request opened")),
    "pr.updated": m(msg("Pull request updated")),
    "pr.reviewRequested": m(msg("Review requested")),
    "pr.reviewSubmitted": m(msg("Review submitted")),
    "pr.checksFailed": m(msg("Checks failed")),
    "pr.merged": m(msg("Pull request merged")),
    comment: m(msg("Comment created")),
    mention: m(msg("Mentioned")),
    assigned: m(msg("Assigned")),
  };
  const githubActionLabels: Record<(typeof WORKFLOW_GITHUB_ACTIONS)[number], string> = {
    comment: m(msg("Comment")),
    "label.add": m(msg("Add labels")),
    "label.remove": m(msg("Remove labels")),
    assign: m(msg("Assign")),
    "review.request": m(msg("Request review")),
    "review.approve": m(msg("Approve pull request")),
    "review.changes": m(msg("Request changes")),
    close: m(msg("Close")),
    reopen: m(msg("Reopen")),
    "issue.create": m(msg("Create issue")),
  };
  const model = () => {
    if (catalog?.text.length) {
      const provider = node.fields.provider;
      const choices = catalog.text.filter((item) => !provider || item.provider == provider);
      const distinct = new Map(choices.map((item) => [item.id, item]));
      const current = choices.find((item) => item.id == node.fields.model);
      select("provider", m(msg("Provider")), [
        automatic,
        ...options([...new Set(catalog.text.map((t) => t.provider))]),
      ]);
      select("model", m(msg("Model")), [automatic, ...names([...distinct.values()])]);
      if (current?.efforts.length)
        select("effort", m(msg("Reasoning effort")), [automatic, ...options(current.efforts)]);
      return;
    }
    field("provider", m(msg("Provider")));
    field("model", m(msg("Model")));
    select("effort", m(msg("Reasoning effort")), [
      automatic,
      ...options(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]),
    ]);
  };
  const answer = () => field("answer", m(msg("Answer fields (one per line)")), true);
  if (node.kind != "note" && node.kind != "text" && node.kind != "shape")
    field("stepName", m(msg("Step name")));
  switch (node.kind) {
    case "trigger": {
      const types = [
        { value: "schedule", label: m(msg("Schedule")) },
        { value: "manual", label: m(msg("Manual")) },
        { value: "webhook", label: m(msg("Webhook")) },
        { value: "message", label: m(msg("Message")) },
        { value: "github", label: m(msg("GitHub")) },
        { value: "discord", label: m(msg("Discord")) },
        { value: "telegram", label: m(msg("Telegram")) },
        { value: "slack", label: m(msg("Slack")) },
        { value: "email", label: m(msg("New email")) },
      ];
      const trigger = typeof node.fields.trigger == "string" ? node.fields.trigger : "manual";
      select("trigger", m(msg("Trigger")), types, trigger);
      switch (trigger) {
        case "schedule":
          field("timezone", m(msg("Time zone")));
          break;
        case "webhook":
          answer();
          break;
        case "message":
          field("connectionId", m(msg("Connection")));
          field("placeId", m(msg("Channel or chat ID")));
          field("text", m(msg("Contains text")));
          break;
        case "github": {
          const filters = listLines(node.fields.filters);
          const event =
            typeof node.fields.event == "string" &&
            WORKFLOW_GITHUB_EVENTS.some((entry) => entry == node.fields.event)
              ? node.fields.event
              : "issue.opened";
          field("repositories", m(msg("Repositories (owner/repo, one per line)")), true);
          select(
            "event",
            m(msg("Event")),
            WORKFLOW_GITHUB_EVENTS.map((value) => ({ value, label: githubEventLabels[value] })),
            event,
          );
          field("labels", m(msg("Labels (one per line)")), true);
          field("filters", m(msg("Filters (one per line)")), true);
          if (filters.includes("title") || node.fields.titleText)
            field("titleText", m(msg("Title contains")));
          if (filters.includes("branch") || node.fields.branch)
            field("branch", m(msg("Base branch")));
          break;
        }
        case "discord":
          field("connectionId", m(msg("Server")));
          select(
            "event",
            m(msg("Event")),
            [{ value: "mention", label: m(msg("Mention")) }],
            "mention",
          );
          field("placeId", m(msg("Channel ID")));
          field("roles", m(msg("Allowed roles (one per line)")), true);
          field("text", m(msg("Contains text")));
          break;
        case "telegram":
          field("connectionId", m(msg("Chat")));
          select(
            "event",
            m(msg("Event")),
            [{ value: "mention", label: m(msg("Mention")) }],
            "mention",
          );
          field("text", m(msg("Contains text")));
          break;
        case "slack":
          field("connectionId", m(msg("Workspace")));
          select(
            "event",
            m(msg("Event")),
            [{ value: "mention", label: m(msg("Mention")) }],
            "mention",
          );
          field("placeId", m(msg("Channel ID")));
          field("text", m(msg("Contains text")));
          break;
        case "email":
          field("connectionId", m(msg("Mailbox")));
          field("folder", m(msg("Folder")));
          field("from", m(msg("From")));
          field("text", m(msg("Subject")));
          select(
            "files",
            m(msg("Files")),
            [
              { value: "any", label: m(msg("Any email")) },
              { value: "only", label: m(msg("Only with files")) },
            ],
            node.fields.files == "only" ? "only" : "any",
          );
          break;
      }
      break;
    }
    case "agent":
      select("agentId", m(msg("Bot")), names(bots));
      field("task", m(msg("Task")), true);
      answer();
      break;
    case "llm":
      model();
      field("system", m(msg("System prompt")), true);
      field("prompt", m(msg("Prompt")), true);
      answer();
      break;
    case "condition":
      field("rule", m(msg("Rule")), true);
      field("check", m(msg("Field check")), true);
      if (!node.fields.check) model();
      break;
    case "approval":
      field("question", m(msg("Question")), true);
      break;
    case "output": {
      const target = typeof node.fields.target == "string" ? node.fields.target : "notify";
      select(
        "target",
        m(msg("Destination")),
        [
          { value: "notify", label: m(msg("Notification")) },
          { value: "chat-channel", label: m(msg("Channel")) },
          { value: "channel", label: m(msg("Messaging channel")) },
          { value: "file", label: m(msg("File")) },
          { value: "github", label: m(msg("GitHub")) },
          { value: "discord", label: m(msg("Discord")) },
          { value: "telegram", label: m(msg("Telegram")) },
          { value: "slack", label: m(msg("Slack")) },
          { value: "email", label: m(msg("Email")) },
        ],
        target,
      );
      switch (target) {
        case "chat-channel":
          select("channelId", m(msg("Channel")), names(channels));
          field("message", m(msg("Message")), true);
          break;
        case "channel":
          field("connectionId", m(msg("Connection")));
          field("placeId", m(msg("Channel or chat ID")));
          field("message", m(msg("Message")), true);
          break;
        case "file":
          field("path", m(msg("File path")));
          break;
        case "github": {
          const action =
            typeof node.fields.action == "string" &&
            WORKFLOW_GITHUB_ACTIONS.some((entry) => entry == node.fields.action)
              ? node.fields.action
              : "comment";
          field("repository", m(msg("Repository")));
          if (action != "issue.create") {
            select(
              "item",
              m(msg("Target item")),
              [
                { value: "event", label: m(msg("Same issue or PR")) },
                { value: "input", label: m(msg("Number in input")) },
              ],
              node.fields.item == "input" ? "input" : "event",
            );
          }
          select(
            "action",
            m(msg("Action")),
            WORKFLOW_GITHUB_ACTIONS.map((value) => ({ value, label: githubActionLabels[value] })),
            action,
          );
          if (action == "issue.create") field("title", m(msg("Title")));
          if (GITHUB_LABEL_ACTIONS.has(action)) {
            select(
              "labelsFrom",
              m(msg("Labels source")),
              [
                { value: "list", label: m(msg("Fixed list")) },
                { value: "agent", label: m(msg("Agent chooses")) },
              ],
              node.fields.labelsFrom == "agent" ? "agent" : "list",
            );
            field("labels", m(msg("Labels (one per line)")), true);
          }
          if (GITHUB_PERSON_ACTIONS.has(action)) field("person", m(msg("Person")));
          if (action == "close") {
            select(
              "reason",
              m(msg("Close reason")),
              [
                { value: "completed", label: m(msg("Completed")) },
                { value: "notPlanned", label: m(msg("Not planned")) },
              ],
              node.fields.reason == "notPlanned" ? "notPlanned" : "completed",
            );
          }
          if (GITHUB_TEXT_ACTIONS.has(action)) field("message", m(msg("Message")), true);
          break;
        }
        case "discord": {
          const action =
            typeof node.fields.action == "string" &&
            WORKFLOW_CHAT_ACTIONS.some((entry) => entry == node.fields.action)
              ? node.fields.action
              : "reply";
          field("connectionId", m(msg("Server")));
          select(
            "action",
            m(msg("Action")),
            [
              { value: "reply", label: m(msg("Reply to message")) },
              { value: "post", label: m(msg("Post to channel")) },
              { value: "react", label: m(msg("Add reaction")) },
            ],
            action,
          );
          if (action == "post") field("placeId", m(msg("Channel ID")));
          if (action == "react") {
            select(
              "emoji",
              m(msg("Emoji")),
              options(WORKFLOW_DISCORD_SLACK_EMOJI),
              typeof node.fields.emoji == "string" &&
                WORKFLOW_DISCORD_SLACK_EMOJI.some((entry) => entry == node.fields.emoji)
                ? node.fields.emoji
                : WORKFLOW_DISCORD_SLACK_EMOJI[0],
            );
          } else {
            field("message", m(msg("Message")), true);
          }
          break;
        }
        case "telegram": {
          const action =
            typeof node.fields.action == "string" &&
            WORKFLOW_CHAT_ACTIONS.some((entry) => entry == node.fields.action)
              ? node.fields.action
              : "reply";
          field("connectionId", m(msg("Chat")));
          select(
            "action",
            m(msg("Action")),
            [
              { value: "reply", label: m(msg("Reply to message")) },
              { value: "post", label: m(msg("Send message")) },
              { value: "react", label: m(msg("Add reaction")) },
            ],
            action,
          );
          if (action == "react") {
            select(
              "emoji",
              m(msg("Emoji")),
              options(WORKFLOW_TELEGRAM_EMOJI),
              typeof node.fields.emoji == "string" &&
                WORKFLOW_TELEGRAM_EMOJI.some((entry) => entry == node.fields.emoji)
                ? node.fields.emoji
                : WORKFLOW_TELEGRAM_EMOJI[0],
            );
          } else {
            field("message", m(msg("Message")), true);
          }
          break;
        }
        case "slack": {
          const action =
            typeof node.fields.action == "string" &&
            WORKFLOW_CHAT_ACTIONS.some((entry) => entry == node.fields.action)
              ? node.fields.action
              : "reply";
          field("connectionId", m(msg("Workspace")));
          select(
            "action",
            m(msg("Action")),
            [
              { value: "reply", label: m(msg("Reply in thread")) },
              { value: "post", label: m(msg("Post to channel")) },
              { value: "react", label: m(msg("Add reaction")) },
            ],
            action,
          );
          if (action == "post") field("placeId", m(msg("Channel ID")));
          if (action == "react") {
            select(
              "emoji",
              m(msg("Emoji")),
              options(WORKFLOW_DISCORD_SLACK_EMOJI),
              typeof node.fields.emoji == "string" &&
                WORKFLOW_DISCORD_SLACK_EMOJI.some((entry) => entry == node.fields.emoji)
                ? node.fields.emoji
                : WORKFLOW_DISCORD_SLACK_EMOJI[0],
            );
          } else {
            field("message", m(msg("Message")), true);
          }
          break;
        }
        case "email": {
          const action = node.fields.action == "send" ? "send" : "reply";
          field("connectionId", m(msg("Mailbox")));
          select(
            "action",
            m(msg("Action")),
            [
              { value: "reply", label: m(msg("Reply to email")) },
              { value: "send", label: m(msg("Send new email")) },
            ],
            action,
          );
          if (action == "send") {
            field("to", m(msg("To")));
            field("title", m(msg("Subject")));
          }
          select(
            "mode",
            m(msg("Delivery")),
            [
              { value: "send", label: m(msg("Send")) },
              { value: "draft", label: m(msg("Save as draft")) },
            ],
            node.fields.mode == "draft" ? "draft" : "send",
          );
          field("message", m(msg("Message")), true);
          break;
        }
        default:
          field("title", m(msg("Title")));
          field("message", m(msg("Message")), true);
          break;
      }
      break;
    }
    case "asset":
      field("fileId", m(msg("Attachment ID")));
      break;
    case "image": {
      const kind = workflowMediaKind(node.fields);
      const models = (catalog?.media ?? WORKFLOW_MEDIA_MODELS).filter((item) =>
        item.kinds.includes(kind),
      );
      const chosen = workflowMediaModel(node.fields, models);
      const specs = workflowMediaSpecs(node.fields, kind, chosen);
      select(
        "media",
        m(msg("Media")),
        [
          { value: "image", label: m(msg("Image")) },
          { value: "video", label: m(msg("Video")) },
        ],
        kind,
      );
      select(
        "model",
        m(msg("Model")),
        models.map((o) => ({ value: o.id, label: o.name + " · " + o.subscription })),
        chosen?.id,
      );
      const accounts = catalog?.accounts.filter((a) => a.provider == chosen?.provider);
      if (accounts?.length)
        select("account", m(msg("Account")), [
          automatic,
          ...accounts.map((a) => ({ value: a.id, label: a.name ?? a.id })),
        ]);
      field("prompt", m(msg("Prompt")), true);
      const aspects = options(workflowMediaAspects(chosen, kind));
      if (kind == "image") aspects.push({ value: "custom", label: m(msg("Custom size")) });
      const custom = kind == "image" && node.fields.aspect == "custom";
      select("aspect", m(msg("Aspect ratio")), aspects, custom ? "custom" : specs.aspect);
      if (custom) {
        field("width", m(msg("Width")));
        field("height", m(msg("Height")));
      }
      const resolutions = workflowMediaResolutions(chosen, kind);
      if (!custom && resolutions.length)
        select("resolution", m(msg("Resolution")), options(resolutions), specs.resolution ?? "");
      if (kind == "image" && chosen?.transparent)
        select("background", m(msg("Background")), [
          automatic,
          { value: "transparent", label: m(msg("Transparent")) },
        ]);
      if (kind == "video") {
        select(
          "duration",
          m(msg("Duration")),
          options(workflowVideoDurations(chosen).map(String)),
          String(specs.duration),
        );
        if (chosen?.voices)
          select("voice", m(msg("Voice")), [automatic, ...names(WORKFLOW_VIDEO_VOICES)]);
      }
      for (const option of chosen?.options ?? []) {
        const current = specs.options.find((o) => o.name == option.name);
        select(
          "options:" + option.name,
          option.name,
          options(option.values),
          current ? current.value : option.default,
        );
      }
      break;
    }
    case "text":
    case "note":
    case "prompt":
    case "shape":
      field("text", m(msg("Text")), true);
      break;
  }
  return fields;
}

function decodeOptions(raw: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value == "object" && !Array.isArray(value))
      return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v == "string"));
  } catch {
    // Earlier drafts can contain incomplete option JSON. The next explicit choice replaces it.
  }
  return {};
}

export function setWorkflowField(node: WorkflowNode, key: string, value: string): WorkflowNode {
  if (String(node.fields[key] ?? "") == value) return node;
  const fields = { ...node.fields };
  if (key.startsWith("options:")) {
    const values = typeof fields.options == "string" ? decodeOptions(fields.options) : {};
    fields.options = JSON.stringify({ ...values, [key.slice("options:".length)]: value });
    return { ...node, fields };
  }
  if (key == "provider") delete fields.model;
  if (key == "provider" || key == "model") delete fields.effort;
  if (node.kind == "image" && (key == "model" || key == "media")) {
    if (key == "media") delete fields.model;
    for (const field of [
      "account",
      "duration",
      "aspect",
      "width",
      "height",
      "background",
      "resolution",
      "voice",
      "options",
    ])
      delete fields[field];
  }
  if (value == "") delete fields[key];
  else if (key == "duration" || key == "width" || key == "height") {
    if (!/^\d{1,6}$/u.test(value)) return node;
    fields[key] = Number(value);
  } else fields[key] = value;
  if (key == "trigger" && node.kind == "trigger") {
    const { schedule, ...rest } = node;
    for (const stale of TRIGGER_SPECIFIC_FIELDS) delete fields[stale];
    if (value == "schedule")
      return { ...rest, fields, schedule: schedule ?? { kind: "daily", time: "09:00" } };
    if (value == "github") {
      fields.event = "issue.opened";
      fields.filters = "notBot";
    } else if (value == "discord" || value == "telegram" || value == "slack") {
      fields.event = "mention";
    } else if (value == "email") {
      fields.files = "any";
    }
    return { ...rest, fields };
  }
  if (node.kind == "trigger" && node.fields.trigger == "github" && key == "repositories") {
    const first = listLines(value)[0];
    if (first) fields.repository = first;
    else delete fields.repository;
  }
  if (key == "target" && node.kind == "output") {
    for (const stale of OUTPUT_SPECIFIC_FIELDS) delete fields[stale];
    if (value == "file") delete fields.message;
    if (value == "github") {
      fields.repository = "trigger";
      fields.item = "event";
      fields.action = "comment";
    } else if (value == "discord" || value == "telegram" || value == "slack") {
      fields.connectionId = "trigger";
      fields.action = "reply";
    } else if (value == "email") {
      fields.connectionId = "trigger";
      fields.action = "reply";
      fields.mode = "send";
    }
    return { ...node, fields };
  }
  if (key == "action" && node.kind == "output") {
    const target = node.fields.target;
    if (target == "discord" || target == "slack") {
      if (value == "react") fields.emoji = WORKFLOW_DISCORD_SLACK_EMOJI[0];
      else delete fields.emoji;
      if (value != "post") delete fields.placeId;
    } else if (target == "telegram") {
      if (value == "react") fields.emoji = WORKFLOW_TELEGRAM_EMOJI[0];
      else delete fields.emoji;
    } else if (target == "github") {
      if (value == "close") fields.reason = "completed";
      else delete fields.reason;
      if (value != "issue.create") {
        delete fields.title;
        if (!fields.item) fields.item = "event";
      } else {
        delete fields.item;
      }
      if (!GITHUB_PERSON_ACTIONS.has(value)) delete fields.person;
      if (!GITHUB_LABEL_ACTIONS.has(value)) {
        delete fields.labels;
        delete fields.labelsFrom;
      }
    } else if (target == "email" && value == "reply") {
      delete fields.to;
      delete fields.title;
    }
  }
  return { ...node, fields };
}

export {
  fillWorkflowFileExport,
  workflowFileAssetBytes,
  workflowAssetClipMedia,
  workflowAssetType,
  WORKFLOW_ASSET_TYPES,
  WORKFLOW_PICTURE_TYPES,
  type WorkflowFileCandidate,
  type WorkflowFileImportProblem,
  type WorkflowFileExportProblem,
  type WorkflowAssetClipMedia,
} from "@t3tools/openbot-vendor/workflow";
