import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotWorkflowDetail,
  OpenBotWorkflowResult,
} from "@t3tools/contracts/openbotWorkflows";
import {
  ROUTINE_DRAFT_KINDS,
  ROUTINE_KINDS,
  routineScheduleFields,
  routineScheduleFromDraft,
  routineScheduleHint,
  routineScheduleToDraft,
  switchDraftKind,
  type RoutineScheduleDraft,
} from "@t3tools/shared/openbotRoutineSchedule";
import {
  deleteWorkflowStep,
  duplicateWorkflowStep,
  type WorkflowCommand,
} from "@t3tools/shared/openbotWorkflowDraft";
import {
  WORKFLOW_GITHUB_FILTERS,
  WORKFLOW_PORTS,
  isWorkflowGraph,
  isWorkflowStepKind,
  linkType,
  setWorkflowField,
  workflowFields,
  workflowStepName,
  type WorkflowBranch,
  type WorkflowGraph,
  type WorkflowNode,
} from "@t3tools/shared/openbotWorkflows";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  LockIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  UnlockIcon,
  UnplugIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { randomUUID } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { WorkflowAnswerRows } from "./WorkflowAnswerRows";
import { WorkflowAssetPicker } from "./WorkflowFiles";
import { WorkflowMediaComposer } from "./WorkflowMediaComposer";

const conditionSyntax = "score >= 80";
const FILTER_TEXT_LIMIT = 200;
const MEDIA_BATCH_SIZES = [1, 2, 3, 4] as const;
const GITHUB_PR_EVENTS = new Set([
  "pr.opened",
  "pr.updated",
  "pr.reviewRequested",
  "pr.reviewSubmitted",
  "pr.checksFailed",
  "pr.merged",
]);

function readWorkflowOptionsJson(raw: unknown): Record<string, string> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function copyText(value: string): Promise<boolean> {
  if (!navigator.clipboard) return Promise.resolve(false);
  return navigator.clipboard.writeText(value).then(
    () => true,
    () => false,
  );
}

function splitLines(value: unknown): string[] {
  return typeof value == "string"
    ? value
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : [];
}

function withCurrentOption(
  options: { value: string; label: string }[],
  current: string,
): { value: string; label: string }[] {
  if (!current || options.some((option) => option.value == current)) return options;
  return [...options, { value: current, label: current }];
}

export function WorkflowSelect({
  label,
  value,
  options,
  change,
  placeholder,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next != null) change(next);
      }}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue>
          {options.find((o) => o.value == value)?.label ?? (value == "" ? placeholder : value)}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function CopyableReadOnlyField({
  label,
  value,
  copyLabel,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copyLabel: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 items-center gap-1">
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            readOnly
            value={value}
            aria-label={label}
            onFocus={(e) => e.target.select()}
          />
        </div>
        <Button
          size="icon-sm"
          variant="outline"
          type="button"
          aria-label={copyLabel}
          onClick={onCopy}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </div>
  );
}

function TriggerSchedule({
  node,
  update,
}: {
  node: WorkflowNode;
  update: (node: WorkflowNode) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const [draft, setDraft] = useState(() => routineScheduleToDraft(node.schedule));
  const apply = (value: RoutineScheduleDraft) => {
    setDraft(value);
    const next = { ...node, schedule: routineScheduleFromDraft(value) };
    const graph = { nodes: [next], edges: [], strokes: [] };
    if (isWorkflowGraph(graph) && graph.nodes[0]) update(graph.nodes[0]);
  };
  const hint = routineScheduleHint(draft, m);
  return (
    <>
      <WorkflowSelect
        label={gt`Frequency`}
        value={draft.kind}
        options={ROUTINE_DRAFT_KINDS.map((kind) => ({
          value: kind,
          label: m(ROUTINE_KINDS[kind]),
        }))}
        change={(v) => {
          const kind = ROUTINE_DRAFT_KINDS.find((k) => k == v);
          if (kind) apply(switchDraftKind(draft, kind, new Date()));
        }}
      />
      {routineScheduleFields(draft, m).map((field) => (
        <div className="grid gap-1" key={field.label}>
          <span className="text-xs text-muted-foreground">{field.label}</span>
          {field.type != "choices" ? (
            <Input
              type={field.type}
              value={field.value}
              aria-label={field.label}
              aria-invalid={!field.valid}
              min={field.min}
              max={field.max}
              maxLength={field.maxLength}
              onChange={(e) => apply(field.change(e.target.value))}
            />
          ) : field.multiple ? (
            <div className="flex flex-wrap gap-1">
              {field.options.map((o) => (
                <Button
                  key={o.value}
                  size="xs"
                  variant={o.selected ? "default" : "outline"}
                  aria-pressed={o.selected}
                  onClick={() => apply(o.select())}
                >
                  {o.label}
                </Button>
              ))}
            </div>
          ) : (
            <WorkflowSelect
              value={field.options.find((o) => o.selected)?.value ?? ""}
              options={field.options}
              label={field.label}
              change={(v) => {
                const opt = field.options.find((o) => o.value == v);
                if (opt) apply(opt.select());
              }}
            />
          )}
        </div>
      ))}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </>
  );
}

type Choice = { id: string; name: string };
type EmailAccountChoice = { readonly id: string; readonly address: string };
type EmailFolderChoice = {
  readonly accountId: string;
  readonly path: string;
  readonly name: string;
};
type InspectorProps = {
  environmentId: EnvironmentId;
  node: WorkflowNode;
  graph: WorkflowGraph;
  detail: OpenBotWorkflowDetail;
  bots: readonly Choice[];
  channels: readonly Choice[];
  emailAccounts?: readonly EmailAccountChoice[];
  emailFolders?: readonly EmailFolderChoice[];
  dirty: boolean;
  change: (graph: WorkflowGraph) => void;
  select: (id: string | null) => void;
  run: (only: boolean) => void;
  act: WorkflowCommand;
  link: (to: string, branch?: WorkflowBranch) => void;
};
export function WorkflowInspector({
  environmentId,
  node,
  graph,
  detail,
  bots,
  channels,
  emailAccounts = [],
  emailFolders = [],
  dirty,
  change,
  select,
  run,
  act,
  link,
}: InspectorProps) {
  const gt = useGT();
  const m = useMessages();
  const [rotated, setRotated] = useState<{ secret: string; urlToken?: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [models, setModels] = useState<Extract<OpenBotWorkflowResult, { _tag: "models" }>>();
  const [estimate, setEstimate] = useState<{
    fields: WorkflowNode["fields"];
    quote: Extract<OpenBotWorkflowResult, { _tag: "quote" }>;
  }>();
  const [githubCatalog, setGithubCatalog] = useState<Extract<
    OpenBotWorkflowResult,
    { _tag: "githubCatalog" }
  > | null>(null);
  const [githubOptionsState, setGithubOptionsState] = useState<{
    readonly repo: string;
    readonly data: Extract<OpenBotWorkflowResult, { _tag: "githubOptions" }>;
  } | null>(null);
  const [githubHistory, setGithubHistory] = useState<Extract<
    OpenBotWorkflowResult,
    { _tag: "githubHistory" }
  > | null>(null);
  const [githubRefreshing, setGithubRefreshing] = useState(false);
  const [replayingLastEvent, setReplayingLastEvent] = useState(false);
  const messagingSnapshot = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotMessaging({ environmentId, input: {} })),
    () => null,
  );
  const githubSnapshot = AsyncResult.getOrElse(
    useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} })),
    () => null,
  );
  const messagingConnections = messagingSnapshot?.connections ?? [];
  const githubRepositories =
    githubCatalog && githubCatalog.repositories.length > 0
      ? githubCatalog.repositories
      : (githubSnapshot?.repositories ?? []).map((repo) => ({
          fullName: repo.fullName,
          private: false,
          canWrite: true,
          events: [] as readonly string[],
        }));
  const update = (next: WorkflowNode) =>
    change({ ...graph, nodes: graph.nodes.map((n) => (n.id == node.id ? next : n)) });
  const fields = workflowFields(node, bots, channels, m, models);
  const triggerType =
    node.kind == "trigger" && typeof node.fields.trigger == "string" ? node.fields.trigger : null;
  const outputTarget =
    node.kind == "output" && typeof node.fields.target == "string"
      ? node.fields.target
      : node.kind == "output"
        ? "notify"
        : null;
  const isGithubNode = triggerType == "github" || outputTarget == "github";
  const activeGithubRepo =
    triggerType == "github"
      ? (splitLines(node.fields.repositories)[0] ?? "")
      : outputTarget == "github" &&
          typeof node.fields.repository == "string" &&
          node.fields.repository !== "trigger"
        ? node.fields.repository.trim()
        : "";

  const githubOptions =
    activeGithubRepo && githubOptionsState?.repo === activeGithubRepo
      ? githubOptionsState.data
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch live GitHub repository catalog and recent trigger events when inspecting a GitHub workflow node.
  useEffect(() => {
    if (!isGithubNode) return;
    let cancelled = false;
    const catalogPromise = act({ _tag: "githubCatalog" });
    const historyPromise =
      triggerType == "github"
        ? act({ _tag: "githubHistory", workflowId: detail.summary.id, limit: 10 })
        : Promise.resolve(undefined);
    void Promise.all([catalogPromise, historyPromise]).then(([catalogRes, historyRes]) => {
      if (cancelled) return;
      if (catalogRes?._tag == "githubCatalog") {
        setGithubCatalog(catalogRes);
      }
      if (historyRes?._tag == "githubHistory") {
        setGithubHistory(historyRes);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [act, detail.summary.id, isGithubNode, triggerType]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch repository label and assignee hints when the selected GitHub repository changes.
  useEffect(() => {
    if (!isGithubNode || !activeGithubRepo) return;
    let cancelled = false;
    void act({ _tag: "githubOptions", repo: activeGithubRepo }).then((res) => {
      if (cancelled) return;
      if (res?._tag == "githubOptions") {
        setGithubOptionsState({ repo: activeGithubRepo, data: res });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [act, activeGithubRepo, isGithubNode]);

  async function refreshGithubHistory() {
    setGithubRefreshing(true);
    const res = await act({ _tag: "githubHistory", workflowId: detail.summary.id, limit: 10 });
    setGithubRefreshing(false);
    if (res?._tag == "githubHistory") {
      setGithubHistory(res);
    }
  }

  async function replayLastGithubEvent() {
    if (replayingLastEvent || dirty) return;
    setReplayingLastEvent(true);
    const res = await act({
      _tag: "githubRunLastEvent",
      workflowId: detail.summary.id,
      nodeId: node.id,
      requestId: randomUUID(),
    });
    setReplayingLastEvent(false);
    if (res) {
      toastManager.add({ type: "success", title: gt`Replayed last GitHub event.` });
      void refreshGithubHistory();
    }
  }
  const connectionId = typeof node.fields.connectionId == "string" ? node.fields.connectionId : "";
  const selectedConnection = messagingConnections.find((conn) => conn.id == connectionId);
  const emailFolder = typeof node.fields.folder == "string" ? node.fields.folder : "";
  const mailboxFolders = emailFolders
    .filter((folder) => folder.accountId == connectionId)
    .map((folder) => ({ value: folder.path, label: folder.name }));
  const folderOptions = withCurrentOption(
    [{ value: "", label: gt`Any folder` }, ...mailboxFolders],
    emailFolder,
  );
  function setField(key: string, next: string) {
    if (node.kind == "trigger" && key == "trigger") {
      const switched = setWorkflowField(node, "trigger", next);
      if (next == "email" && emailAccounts.length == 1 && emailAccounts[0]) {
        update({
          ...switched,
          fields: { ...switched.fields, connectionId: emailAccounts[0].id },
        });
        return;
      }
      update(switched);
      return;
    }
    if (node.kind == "trigger" && triggerType == "email" && key == "connectionId") {
      const nextFields = { ...node.fields };
      if (next) nextFields.connectionId = next;
      else delete nextFields.connectionId;
      delete nextFields.folder;
      update({ ...node, fields: nextFields });
      return;
    }
    update(setWorkflowField(node, key, next));
  }
  function toggleListValue(key: string, item: string) {
    const currentValues = splitLines(node.fields[key]);
    const nextValues = currentValues.includes(item)
      ? currentValues.filter((entry) => entry != item)
      : [...currentValues, item];
    setField(key, nextValues.join("\n"));
  }
  async function copyFieldValue(key: string, value: string) {
    const ok = await copyText(value);
    if (ok) setCopiedKey(key);
  }
  async function loadModels() {
    setEstimate(undefined);
    const result = await act({ _tag: "models", media: node.kind == "image" });
    if (result?._tag == "models") setModels(result);
  }
  async function quote() {
    const result = await act({ _tag: "quote", fields: node.fields });
    if (result?._tag == "quote") setEstimate({ fields: node.fields, quote: result });
  }
  const credits = (value: number | null) =>
    value == null ? gt`Unavailable` : value.toLocaleString();
  const showModels =
    node.kind == "llm" || node.kind == "image" || (node.kind == "condition" && !node.fields.check);
  const links = graph.edges.filter((e) => e.from == node.id || e.to == node.id);
  const choices = graph.nodes.flatMap((n, i) =>
    n.id != node.id && linkType(node, n)
      ? [{ value: n.id, label: i + 1 + ". " + workflowStepName(n, m) }]
      : [],
  );
  const current = detail.triggers.find((t) => t.nodeId == node.id);
  const secretUrl =
    current?.webhookUrl && rotated?.urlToken
      ? `${current.webhookUrl.replace(/\/+$/u, "")}/${rotated.urlToken}`
      : null;
  const rotate = async () => {
    if (
      current?.webhookUrl &&
      !(await requestConfirmDialog(gt`Replace the webhook secret?`, { variant: "destructive" }))
    )
      return;
    const result = await act({ _tag: "rotate", workflowId: detail.summary.id, nodeId: node.id });
    if (result?._tag == "rotated") {
      setCopiedKey(null);
      setRotated({
        secret: result.secret,
        ...(result.urlToken ? { urlToken: result.urlToken } : {}),
      });
    }
  };
  function connectionOptionsForNode(): {
    options: { value: string; label: string }[];
    placeholder: string;
    emptyHint?: string;
  } | null {
    if (triggerType == "email") {
      const items = withCurrentOption(
        emailAccounts.map((account) => ({ value: account.id, label: account.address })),
        connectionId,
      );
      return {
        options: items,
        placeholder: gt`Choose mailbox`,
        ...(emailAccounts.length == 0 ? { emptyHint: gt`No mailbox configured yet.` } : {}),
      };
    }
    if (outputTarget == "email") {
      const items = withCurrentOption(
        [
          { value: "trigger", label: gt`Same mailbox` },
          ...emailAccounts.map((account) => ({ value: account.id, label: account.address })),
        ],
        connectionId,
      );
      return {
        options: items,
        placeholder: gt`Choose mailbox`,
        ...(emailAccounts.length == 0 ? { emptyHint: gt`No mailbox configured yet.` } : {}),
      };
    }
    if (triggerType == "message" || outputTarget == "channel") {
      const base = messagingConnections.map((conn) => ({
        value: conn.id,
        label: `${conn.name} (${conn.platform})`,
      }));
      const items = withCurrentOption(
        triggerType == "message" ? [{ value: "", label: gt`Any connection` }, ...base] : base,
        connectionId,
      );
      return {
        options: items,
        placeholder: gt`Choose connection`,
        ...(messagingConnections.length == 0
          ? { emptyHint: gt`No messaging connections configured yet.` }
          : {}),
      };
    }
    if (triggerType == "discord" || outputTarget == "discord") {
      const discord = messagingConnections
        .filter((conn) => conn.platform == "discord")
        .map((conn) => ({ value: conn.id, label: conn.name }));
      const base =
        outputTarget == "discord" && node.fields.action != "post"
          ? [{ value: "trigger", label: gt`Same server` }, ...discord]
          : discord;
      return {
        options: withCurrentOption(base, connectionId),
        placeholder: gt`Choose server`,
        ...(discord.length == 0 ? { emptyHint: gt`No Discord server connected yet.` } : {}),
      };
    }
    if (triggerType == "telegram" || outputTarget == "telegram") {
      const telegram = messagingConnections
        .filter((conn) => conn.platform == "telegram")
        .map((conn) => ({ value: conn.id, label: conn.name }));
      const base =
        triggerType == "telegram"
          ? [{ value: "", label: gt`Any chat` }, ...telegram]
          : [{ value: "trigger", label: gt`Same chat` }, ...telegram];
      return {
        options: withCurrentOption(base, connectionId),
        placeholder: gt`Choose chat`,
        ...(telegram.length == 0 ? { emptyHint: gt`No Telegram chat connected yet.` } : {}),
      };
    }
    if (triggerType == "slack" || outputTarget == "slack") {
      const slack = messagingConnections
        .filter((conn) => conn.platform == "slack")
        .map((conn) => ({ value: conn.id, label: conn.name }));
      const base =
        outputTarget == "slack" && node.fields.action != "post"
          ? [{ value: "trigger", label: gt`Same workspace` }, ...slack]
          : slack;
      return {
        options: withCurrentOption(base, connectionId),
        placeholder: gt`Choose workspace`,
        ...(slack.length == 0 ? { emptyHint: gt`No Slack workspace connected yet.` } : {}),
      };
    }
    return null;
  }
  const connectionChoice = connectionOptionsForNode();
  const githubFilterLabels: Record<(typeof WORKFLOW_GITHUB_FILTERS)[number], string> = {
    notBot: gt`Ignore bots`,
    firstTime: gt`First-time contributor`,
    title: gt`Title contains`,
    branch: gt`Base branch`,
  };
  const githubEventIsPr =
    typeof node.fields.event == "string" && GITHUB_PR_EVENTS.has(node.fields.event);
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-1">
        <h4 className="mr-auto max-w-36 truncate text-sm font-medium">
          {workflowStepName(node, m)}
        </h4>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={node.locked ? gt`Unlock` : gt`Lock`}
          onClick={() => update({ ...node, locked: !node.locked })}
        >
          {node.locked ? <UnlockIcon /> : <LockIcon />}
        </Button>
        {node.kind != "trigger" && node.kind != "condition" ? (
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={node.locked}
            aria-label={gt`Duplicate step`}
            onClick={() => {
              const copied = duplicateWorkflowStep(graph, node, () => randomUUID());
              if (copied) {
                change(copied.graph);
                select(copied.id);
              }
            }}
          >
            <CopyIcon />
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={node.locked}
          aria-label={gt`Remove step`}
          onClick={() => {
            change(deleteWorkflowStep(graph, node));
            select(null);
          }}
        >
          <Trash2Icon />
        </Button>
      </div>
      {isWorkflowStepKind(node.kind) ? (
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="xs" onClick={() => run(true)}>
            <PlayIcon />
            <T>Run step</T>
          </Button>
          <Button variant="outline" size="xs" onClick={() => run(false)}>
            <T>Run from here</T>
          </Button>
        </div>
      ) : null}
      <fieldset disabled={node.locked} className="grid min-w-0 gap-2.5">
        {showModels ? (
          <div className="flex flex-wrap gap-1">
            <Button size="xs" variant="outline" onClick={() => void loadModels()}>
              <T>Load models</T>
            </Button>
            {node.kind == "image" && node.fields.model ? (
              <Button size="xs" variant="outline" onClick={() => void quote()}>
                <T>Estimate cost</T>
              </Button>
            ) : null}
            {estimate?.fields == node.fields ? (
              <div className="w-full text-xs text-muted-foreground">
                <T>Credits</T> · {credits(estimate.quote.credits)}
                <br />
                <T>Available credits</T> · {credits(estimate.quote.available)}
              </div>
            ) : null}
          </div>
        ) : null}
        {fields.map((f) => {
          const value = f.value ?? String(node.fields[f.key] ?? "");
          const set = (next: string) => setField(f.key, next);
          if (f.key == "fileId")
            return (
              <div className="grid gap-1" key={f.key}>
                <span className="truncate text-xs text-muted-foreground">
                  {String(node.fields.file ?? f.label)}
                </span>
                <WorkflowAssetPicker
                  environmentId={environmentId}
                  selected={node.fields}
                  onClear={() => {
                    const { fileId: _id, file: _name, media: _media, ...others } = node.fields;
                    update({ ...node, fields: others });
                  }}
                  onPicked={(id, name, media) => {
                    const next = setWorkflowField(node, "media", media ?? "");
                    update({ ...next, fields: { ...next.fields, fileId: id, file: name } });
                  }}
                />
              </div>
            );
          if (f.key == "connectionId" && connectionChoice) {
            return (
              <div key={f.key} className="grid min-w-0 gap-1">
                <span className="text-xs text-muted-foreground">{f.label}</span>
                {connectionChoice.options.length > 0 ? (
                  <WorkflowSelect
                    label={f.label}
                    value={value}
                    placeholder={connectionChoice.placeholder}
                    options={connectionChoice.options}
                    change={set}
                  />
                ) : (
                  <Input
                    size="sm"
                    aria-label={f.label}
                    placeholder={connectionChoice.placeholder}
                    value={value}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
                {connectionChoice.emptyHint ? (
                  <p className="text-xs text-muted-foreground">{connectionChoice.emptyHint}</p>
                ) : null}
              </div>
            );
          }
          if (f.key == "folder" && triggerType == "email") {
            return (
              <div key={f.key} className="grid min-w-0 gap-1">
                <span className="text-xs text-muted-foreground">{f.label}</span>
                {mailboxFolders.length > 0 ? (
                  <WorkflowSelect
                    label={f.label}
                    value={emailFolder}
                    options={folderOptions}
                    change={set}
                  />
                ) : (
                  <Input
                    size="sm"
                    aria-label={f.label}
                    placeholder={gt`Any folder`}
                    maxLength={FILTER_TEXT_LIMIT}
                    value={value}
                    onChange={(e) => set(e.target.value.slice(0, FILTER_TEXT_LIMIT))}
                  />
                )}
              </div>
            );
          }
          if (f.key == "repositories" && triggerType == "github") {
            const selectedRepos = splitLines(value);
            return (
              <div key={f.key} className="grid min-w-0 gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">{f.label}</span>
                  {githubCatalog?.connected && githubCatalog.login ? (
                    <Badge size="sm" variant="secondary">
                      @{githubCatalog.login}
                    </Badge>
                  ) : null}
                </div>
                {githubRepositories.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {githubRepositories.map((repo) => {
                      const active = selectedRepos.includes(repo.fullName);
                      return (
                        <Button
                          key={repo.fullName}
                          size="xs"
                          variant={active ? "default" : "outline"}
                          aria-pressed={active}
                          title={
                            repo.events.length > 0
                              ? `${repo.fullName} (${repo.canWrite ? gt`write` : gt`read-only`}) · ${repo.events.join(", ")}`
                              : repo.fullName
                          }
                          onClick={() => toggleListValue("repositories", repo.fullName)}
                        >
                          {repo.fullName}
                          {!repo.canWrite ? ` (${gt`RO`})` : ""}
                        </Button>
                      );
                    })}
                  </div>
                ) : null}
                <Textarea
                  aria-label={f.label}
                  value={value}
                  rows={2}
                  placeholder="owner/repo"
                  onChange={(e) => set(e.target.value)}
                />
              </div>
            );
          }
          if (f.key == "filters" && triggerType == "github") {
            const selectedFilters = splitLines(value);
            const available = WORKFLOW_GITHUB_FILTERS.filter(
              (entry) => entry != "branch" || githubEventIsPr || selectedFilters.includes("branch"),
            );
            return (
              <div key={f.key} className="grid min-w-0 gap-1">
                <span className="text-xs text-muted-foreground">
                  <T>Only when</T>
                </span>
                <div className="flex flex-wrap gap-1">
                  {available.map((entry) => {
                    const active = selectedFilters.includes(entry);
                    return (
                      <Button
                        key={entry}
                        size="xs"
                        variant={active ? "default" : "outline"}
                        aria-pressed={active}
                        onClick={() => toggleListValue("filters", entry)}
                      >
                        {githubFilterLabels[entry]}
                      </Button>
                    );
                  })}
                </div>
              </div>
            );
          }
          if (f.key == "repository" && outputTarget == "github") {
            const repoOptions = withCurrentOption(
              [
                { value: "trigger", label: gt`Same repository` },
                ...githubRepositories.map((repo) => ({
                  value: repo.fullName,
                  label: repo.fullName,
                })),
              ],
              value || "trigger",
            );
            return (
              <div key={f.key} className="grid min-w-0 gap-1">
                <span className="text-xs text-muted-foreground">{f.label}</span>
                {githubRepositories.length > 0 ? (
                  <WorkflowSelect
                    label={f.label}
                    value={value || "trigger"}
                    options={repoOptions}
                    change={set}
                  />
                ) : (
                  <Input
                    size="sm"
                    aria-label={f.label}
                    placeholder={gt`Same repository or owner/repo`}
                    value={value}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
              </div>
            );
          }
          if (f.key == "roles" && triggerType == "discord") {
            const allowedRoles = selectedConnection?.discordAllowedRoles ?? [];
            const selectedRoles = splitLines(value);
            return (
              <div key={f.key} className="grid min-w-0 gap-1.5">
                <span className="text-xs text-muted-foreground">{f.label}</span>
                {allowedRoles.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {allowedRoles.map((role) => {
                      const active = selectedRoles.includes(role.id);
                      return (
                        <Button
                          key={role.id}
                          size="xs"
                          variant={active ? "default" : "outline"}
                          aria-pressed={active}
                          onClick={() => toggleListValue("roles", role.id)}
                        >
                          {role.name}
                        </Button>
                      );
                    })}
                  </div>
                ) : null}
                <Textarea
                  aria-label={f.label}
                  value={value}
                  rows={2}
                  placeholder={gt`Any role`}
                  onChange={(e) => set(e.target.value)}
                />
              </div>
            );
          }
          const filterLimited =
            triggerType != null &&
            (f.key == "from" || f.key == "text") &&
            (triggerType == "email" ||
              triggerType == "discord" ||
              triggerType == "telegram" ||
              triggerType == "slack" ||
              triggerType == "message");
          const inputPlaceholder =
            f.key == "path"
              ? "reports/summary.md"
              : f.key == "placeId"
                ? (selectedConnection?.defaultChatId ?? gt`Any channel`)
                : f.key == "from"
                  ? gt`Any sender`
                  : f.key == "text" && triggerType == "email"
                    ? gt`Any subject`
                    : f.key == "text" && triggerType != null
                      ? gt`Any text`
                      : f.key == "to" && outputTarget == "email"
                        ? "name@example.com"
                        : f.key == "person" && outputTarget == "github"
                          ? gt`Username or agent`
                          : f.key == "branch" && triggerType == "github"
                            ? "main"
                            : undefined;
          return (
            <div key={f.key} className="grid min-w-0 gap-1">
              <span className="text-xs text-muted-foreground">{f.label}</span>
              {f.key == "answer" ? (
                <WorkflowAnswerRows value={value} locked={Boolean(node.locked)} onChange={set} />
              ) : f.options ? (
                <WorkflowSelect
                  label={f.label}
                  value={value}
                  placeholder={gt`Choose…`}
                  options={f.options}
                  change={set}
                />
              ) : f.multi ? (
                <Textarea
                  aria-label={f.label}
                  value={value}
                  rows={3}
                  placeholder={f.key == "check" ? conditionSyntax : undefined}
                  onChange={(e) => set(e.target.value)}
                />
              ) : (
                <Input
                  size="sm"
                  aria-label={f.label}
                  placeholder={inputPlaceholder}
                  maxLength={filterLimited ? FILTER_TEXT_LIMIT : undefined}
                  value={value}
                  onChange={(e) =>
                    set(filterLimited ? e.target.value.slice(0, FILTER_TEXT_LIMIT) : e.target.value)
                  }
                />
              )}
            </div>
          );
        })}
        {node.kind == "image" ? (
          <>
            <WorkflowMediaComposer
              environmentId={environmentId}
              node={node}
              graph={graph}
              onUpdateNode={update}
              onRunStep={() => run(true)}
              act={act}
              models={models}
              onModelsLoaded={setModels}
              disabled={Boolean(node.locked)}
              compact
            />
            {node.fields.media == "video" &&
            !fields.some((entry) => entry.key == "options:mode") ? (
              <div className="grid min-w-0 gap-1">
                <span className="text-xs text-muted-foreground">
                  <T>Mode</T>
                </span>
                <WorkflowSelect
                  label={gt`Video mode`}
                  value={readWorkflowOptionsJson(node.fields.options).mode ?? "auto"}
                  options={[
                    { value: "auto", label: gt`Auto` },
                    { value: "t2v", label: gt`Text to video` },
                    { value: "i2v", label: gt`Image to video` },
                    { value: "r2v", label: gt`Reference to video` },
                  ]}
                  change={(nextMode) => {
                    const currentOptions = readWorkflowOptionsJson(node.fields.options);
                    const nextFields = { ...node.fields };
                    if (nextMode === "auto") {
                      const { mode: _removed, ...rest } = currentOptions;
                      if (Object.keys(rest).length === 0) delete nextFields.options;
                      else nextFields.options = JSON.stringify(rest);
                    } else {
                      nextFields.options = JSON.stringify({ ...currentOptions, mode: nextMode });
                    }
                    update({ ...node, fields: nextFields });
                  }}
                />
              </div>
            ) : null}
            <div className="grid min-w-0 gap-1">
              <span className="text-xs text-muted-foreground">
                <T>Takes</T>
              </span>
              <WorkflowSelect
                label={gt`Takes`}
                value={
                  typeof node.fields.batch === "number" &&
                  MEDIA_BATCH_SIZES.some((size) => size === node.fields.batch)
                    ? String(node.fields.batch)
                    : "1"
                }
                options={MEDIA_BATCH_SIZES.map((count) => ({
                  value: String(count),
                  label:
                    node.fields.media == "video"
                      ? gt`${{ count }} video takes`
                      : gt`${{ count }} image takes`,
                }))}
                change={(nextBatch) => {
                  const parsed = Number(nextBatch);
                  const nextFields = { ...node.fields };
                  if (!Number.isInteger(parsed) || parsed <= 1) delete nextFields.batch;
                  else nextFields.batch = parsed;
                  update({ ...node, fields: nextFields });
                }}
              />
            </div>
            {node.fields.media == "video" ? (
              <div className="grid min-w-0 gap-1.5 rounded-lg border bg-muted/25 p-2 text-xs">
                <span className="font-medium text-foreground">
                  <T>Video input ports</T>
                </span>
                <div className="flex flex-wrap gap-1">
                  <Badge size="sm" variant="outline">
                    <T>Text prompt</T>
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <T>First frame</T>
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <T>Last frame</T>
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <T>Reference image</T>
                  </Badge>
                  <Badge size="sm" variant="outline">
                    <T>Video / audio clips</T>
                  </Badge>
                </div>
                {(() => {
                  const incomingImageNodes = graph.edges
                    .filter((edge) => edge.to == node.id && edge.type == "image")
                    .flatMap((edge) => {
                      const sourceNode = graph.nodes.find((candidate) => candidate.id == edge.from);
                      return sourceNode
                        ? [{ value: sourceNode.id, label: workflowStepName(sourceNode, m) }]
                        : [];
                    });
                  if (incomingImageNodes.length === 0) return null;
                  const frameOptions = [{ value: "", label: gt`Reference` }, ...incomingImageNodes];
                  const firstFrameValue =
                    typeof node.fields.firstFrame == "string" ? node.fields.firstFrame : "";
                  const lastFrameValue =
                    typeof node.fields.lastFrame == "string" ? node.fields.lastFrame : "";
                  return (
                    <div className="grid gap-1.5 pt-1">
                      <div className="grid gap-1">
                        <span className="text-muted-foreground">
                          <T>First frame</T>
                        </span>
                        <WorkflowSelect
                          label={gt`First frame`}
                          value={firstFrameValue}
                          options={withCurrentOption(frameOptions, firstFrameValue)}
                          change={(nextId) => setField("firstFrame", nextId)}
                        />
                      </div>
                      <div className="grid gap-1">
                        <span className="text-muted-foreground">
                          <T>Last frame</T>
                        </span>
                        <WorkflowSelect
                          label={gt`Last frame`}
                          value={lastFrameValue}
                          options={withCurrentOption(frameOptions, lastFrameValue)}
                          change={(nextId) => setField("lastFrame", nextId)}
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : null}
          </>
        ) : null}
        {node.fields.trigger == "schedule" ? <TriggerSchedule node={node} update={update} /> : null}
        {triggerType == "github" ? (
          <div className="grid gap-2 rounded-lg border bg-muted/25 p-2.5 text-xs">
            {githubOptions &&
            (githubOptions.labels.length > 0 || githubOptions.assignees.length > 0) ? (
              <div className="grid gap-1.5">
                {githubOptions.labels.length > 0 ? (
                  <div className="grid gap-1">
                    <span className="text-muted-foreground">
                      <T>
                        Labels in <Var>{activeGithubRepo}</Var>
                      </T>
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {githubOptions.labels.slice(0, 12).map((label) => (
                        <Badge key={label} size="sm" variant="outline">
                          {label}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}
                {githubOptions.assignees.length > 0 ? (
                  <div className="grid gap-1">
                    <span className="text-muted-foreground">
                      <T>Assignees</T>
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {githubOptions.assignees.slice(0, 10).map((assignee) => (
                        <Badge key={assignee} size="sm" variant="secondary">
                          @{assignee}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-medium text-foreground">
                <T>Recent GitHub events</T>
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={githubRefreshing}
                  onClick={() => void refreshGithubHistory()}
                >
                  <RefreshCwIcon className="size-3" aria-hidden />
                  <T>Refresh</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={
                    replayingLastEvent ||
                    dirty ||
                    !githubHistory ||
                    githubHistory.events.length === 0
                  }
                  onClick={() => void replayLastGithubEvent()}
                >
                  <RotateCcwIcon className="size-3" aria-hidden />
                  {replayingLastEvent ? <T>Replaying…</T> : <T>Replay last event</T>}
                </Button>
              </div>
            </div>

            {!githubHistory || githubHistory.events.length === 0 ? (
              <p className="text-muted-foreground">
                {githubRefreshing ? (
                  <T>Loading recent events…</T>
                ) : (
                  <T>No GitHub events received yet.</T>
                )}
              </p>
            ) : (
              <ul className="grid gap-1.5">
                {githubHistory.events.slice(0, 6).map((evt) => (
                  <li
                    key={evt.id}
                    className="rounded-md border border-border/70 bg-background/80 p-2 space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-medium text-foreground">
                        {evt.event}
                        {evt.action ? `.${evt.action}` : ""}
                      </span>
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        {new Date(evt.receivedAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="truncate text-muted-foreground">{evt.repo}</p>
                    <p className="line-clamp-2 text-foreground/90">{evt.summary}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {node.fields.trigger == "webhook" ? (
          <div className="grid gap-2">
            {current?.webhookUrl ? (
              <CopyableReadOnlyField
                label={gt`Webhook URL`}
                value={current.webhookUrl}
                copyLabel={gt`Copy webhook URL`}
                copied={copiedKey == "url"}
                onCopy={() => void copyFieldValue("url", current.webhookUrl ?? "")}
              />
            ) : null}
            <Button size="xs" variant="outline" disabled={dirty} onClick={() => void rotate()}>
              {current?.webhookUrl ? gt`Rotate secret` : gt`Generate webhook URL`}
            </Button>
            {rotated ? (
              <div className="grid gap-2 rounded-lg border bg-muted/40 p-2">
                <p className="text-xs text-muted-foreground">
                  <T>Copy this secret now. It is only shown once.</T>
                </p>
                <CopyableReadOnlyField
                  label={gt`Webhook secret`}
                  value={rotated.secret}
                  copyLabel={gt`Copy webhook secret`}
                  copied={copiedKey == "secret"}
                  onCopy={() => void copyFieldValue("secret", rotated.secret)}
                />
                {secretUrl ? (
                  <>
                    <CopyableReadOnlyField
                      label={gt`Webhook URL with secret`}
                      value={secretUrl}
                      copyLabel={gt`Copy webhook URL with secret`}
                      copied={copiedKey == "secretUrl"}
                      onCopy={() => void copyFieldValue("secretUrl", secretUrl)}
                    />
                    <p className="text-xs text-muted-foreground">
                      <T>Senders that cannot sign requests can post to this URL instead.</T>
                    </p>
                  </>
                ) : null}
                <Button size="xs" variant="ghost" onClick={() => setRotated(null)}>
                  <T>Done</T>
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
        {current?.nextDueAt ? (
          <p className="text-xs text-muted-foreground">
            <T>Next run</T> · {new Date(current.nextDueAt).toLocaleString()}
          </p>
        ) : null}
      </fieldset>
      {links.length || WORKFLOW_PORTS[node.kind].out.length ? (
        <section className="grid gap-2 border-t pt-3">
          <h5 className="text-xs font-medium">
            <T>Connections</T>
          </h5>
          {links.map((edge) => {
            const from = graph.nodes.find((n) => n.id == edge.from);
            const to = graph.nodes.find((n) => n.id == edge.to);
            if (!from || !to) return null;
            const videoRole =
              to.id == node.id && node.kind == "image" && node.fields.media == "video"
                ? node.fields.firstFrame == from.id && node.fields.lastFrame == from.id
                  ? gt`First & last`
                  : node.fields.firstFrame == from.id
                    ? gt`First frame`
                    : node.fields.lastFrame == from.id
                      ? gt`Last frame`
                      : edge.type == "file"
                        ? gt`Clip`
                        : edge.type == "image"
                          ? gt`Reference`
                          : gt`Text`
                : null;
            return (
              <div key={edge.id} className="flex items-center gap-1 text-xs">
                <button
                  className="flex-1 truncate text-left hover:underline"
                  type="button"
                  onClick={() => select(from == node ? to.id : from.id)}
                >
                  {workflowStepName(from, m)}{" "}
                  {edge.branch == "yes" ? gt`Yes` : edge.branch == "no" ? gt`No` : null} →{" "}
                  {workflowStepName(to, m)}
                </button>
                {videoRole ? (
                  <Badge size="sm" variant="secondary">
                    {videoRole}
                  </Badge>
                ) : null}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={node.locked}
                  aria-label={gt`Disconnect`}
                  onClick={() =>
                    change({ ...graph, edges: graph.edges.filter((e) => e.id != edge.id) })
                  }
                >
                  <UnplugIcon />
                </Button>
              </div>
            );
          })}
          {choices.length && !node.locked
            ? (node.kind == "condition" ? (["yes", "no"] as const) : [undefined]).map((branch) => {
                const label =
                  branch == "yes"
                    ? gt`Connect yes branch`
                    : branch == "no"
                      ? gt`Connect no branch`
                      : gt`Connect to…`;
                return (
                  <WorkflowSelect
                    key={branch ?? "next"}
                    label={label}
                    placeholder={label}
                    value=""
                    options={choices}
                    change={(id) => link(id, branch)}
                  />
                );
              })
            : null}
        </section>
      ) : null}
    </div>
  );
}
