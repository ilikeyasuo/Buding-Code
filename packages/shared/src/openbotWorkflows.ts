import type { OpenBotWorkflowGraph, OpenBotWorkflowResult } from "@t3tools/contracts";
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
        { value: "manual", label: m(msg("Manual")) },
        { value: "schedule", label: m(msg("Schedule")) },
        { value: "webhook", label: m(msg("Webhook")) },
      ];
      select("trigger", m(msg("Trigger")), types);
      if (node.fields.trigger == "schedule") field("timezone", m(msg("Time zone")));
      if (node.fields.trigger == "webhook") answer();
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
    case "output":
      select("target", m(msg("Destination")), [
        { value: "notify", label: m(msg("Notification")) },
        { value: "chat-channel", label: m(msg("Channel")) },
      ]);
      if (node.fields.target == "chat-channel")
        select("channelId", m(msg("Channel")), names(channels));
      else field("title", m(msg("Title")));
      field("message", m(msg("Message")), true);
      break;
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
  if (key == "trigger") {
    const { schedule, ...rest } = node;
    if (value == "schedule")
      return { ...rest, fields, schedule: schedule ?? { kind: "daily", time: "09:00" } };
    delete fields.timezone;
    return { ...rest, fields };
  }
  if (key == "target" && value != "chat-channel") delete fields.channelId;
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
