import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { followDictatedReply } from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OpenBotBot,
  type ThreadId,
} from "@t3tools/contracts";
import type { WorkflowCommand } from "@t3tools/shared/openbotWorkflowDraft";
import {
  workflowNodeLabels,
  workflowStepName,
  type WorkflowGraph,
  type WorkflowNodeKind,
} from "@t3tools/shared/openbotWorkflows";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  BotIcon,
  PlusIcon,
  Redo2Icon,
  RotateCcwIcon,
  SquareIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn, newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import { resolveDefaultProviderModelSelection } from "../../providerInstances";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { WorkflowSelect } from "./WorkflowInspector";
import {
  buildWorkflowBuilderPrompt,
  onCanvas,
  parseWorkflowBuilderReply,
  patchGraph,
  workflowFieldLabel,
  type BuilderChangeItem,
  type WorkflowGraphDiff,
} from "./workflowBuilderChanges";

interface StepChip {
  readonly id: string;
  readonly kind: WorkflowNodeKind;
  readonly name: string;
}

interface BuilderChangeCard {
  readonly id: string;
  readonly before: WorkflowGraph;
  readonly after: WorkflowGraph;
  readonly diff: WorkflowGraphDiff;
  readonly undone: boolean;
}

type BuilderEntry =
  | {
      readonly id: string;
      readonly role: "user";
      readonly text: string;
      readonly steps: readonly StepChip[];
    }
  | {
      readonly id: string;
      readonly role: "assistant";
      readonly text: string;
      readonly streaming: boolean;
      readonly error?: string;
      readonly appliedRevision?: number | null;
      readonly changeCard?: BuilderChangeCard;
    };

export interface WorkflowBuilderPanelProps {
  readonly environmentId: EnvironmentId;
  readonly workflowId?: string;
  readonly workflowTitle: string;
  readonly graph: WorkflowGraph;
  readonly bots: readonly OpenBotBot[];
  readonly channels: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly emailAccounts: ReadonlyArray<{ readonly id: string; readonly address: string }>;
  readonly referencedStepIds: readonly string[];
  readonly onAddReferencedStep: (nodeId: string) => void;
  readonly onRemoveReferencedStep: (nodeId: string) => void;
  readonly onClearReferencedSteps: () => void;
  readonly onApplyGraph: (nextGraph: WorkflowGraph, highlightedNodeIds: readonly string[]) => void;
  readonly onServerRevisionApplied?: (revision: number) => void;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onClose: () => void;
  readonly act?: WorkflowCommand;
  readonly disabled?: boolean;
}

function defaultBotIdForGraph(graph: WorkflowGraph, bots: readonly OpenBotBot[]): string | null {
  for (const node of graph.nodes) {
    if (node.kind !== "agent") continue;
    const agentId = typeof node.fields.agentId === "string" ? node.fields.agentId : "";
    if (agentId && bots.some((bot) => bot.id === agentId)) return agentId;
  }
  return bots[0]?.id ?? null;
}

function stripFencedBlocksForPreview(text: string): string {
  const fenceStart = text.indexOf("```");
  const visible = fenceStart >= 0 ? text.slice(0, fenceStart) : text;
  return visible.trim();
}

function ChangeSummaryCard({
  card,
  working,
  disabled,
  onSelectNode,
  onToggleUndo,
}: {
  readonly card: BuilderChangeCard;
  readonly working: boolean;
  readonly disabled: boolean;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onToggleUndo: (cardId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { diff } = card;

  const summaryParts: string[] = [];
  if (diff.addedNodes.length > 0) {
    summaryParts.push(
      gt`+${plural(
        { count: diff.addedNodes.length },
        {
          one: part`${{ count: diff.addedNodes.length }} step`,
          other: part`${{ count: diff.addedNodes.length }} steps`,
        },
      )}`,
    );
  }
  if (diff.modifiedNodes.length > 0) {
    summaryParts.push(
      gt`~${plural(
        { count: diff.modifiedNodes.length },
        {
          one: part`${{ count: diff.modifiedNodes.length }} step edited`,
          other: part`${{ count: diff.modifiedNodes.length }} steps edited`,
        },
      )}`,
    );
  }
  if (diff.removedNodes.length > 0) {
    summaryParts.push(
      gt`-${plural(
        { count: diff.removedNodes.length },
        {
          one: part`${{ count: diff.removedNodes.length }} step removed`,
          other: part`${{ count: diff.removedNodes.length }} steps removed`,
        },
      )}`,
    );
  }
  if (diff.addedEdges.length > 0) {
    summaryParts.push(
      gt`+${plural(
        { count: diff.addedEdges.length },
        {
          one: part`${{ count: diff.addedEdges.length }} connection`,
          other: part`${{ count: diff.addedEdges.length }} connections`,
        },
      )}`,
    );
  }
  if (diff.removedEdges.length > 0) {
    summaryParts.push(
      gt`-${plural(
        { count: diff.removedEdges.length },
        {
          one: part`${{ count: diff.removedEdges.length }} connection removed`,
          other: part`${{ count: diff.removedEdges.length }} connections removed`,
        },
      )}`,
    );
  }

  const badgeForChange = (change: BuilderChangeItem["change"]) => {
    switch (change) {
      case "added":
        return { variant: "success" as const, label: gt`Added` };
      case "changed":
        return { variant: "info" as const, label: gt`Edited` };
      case "removed":
        return { variant: "error" as const, label: gt`Removed` };
      case "linked":
        return { variant: "secondary" as const, label: gt`Connected` };
    }
  };

  return (
    <div
      className={cn(
        "mt-2 grid gap-2 rounded-lg border bg-background/80 p-2.5 text-xs",
        card.undone && "opacity-70",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {summaryParts.length > 0 ? summaryParts.join(", ") : gt`Workflow updated`}
        </span>
        {card.undone ? (
          <Badge size="sm" variant="secondary">
            <T>Undone</T>
          </Badge>
        ) : null}
      </div>
      {diff.items.length > 0 ? (
        <ul className="grid gap-1" aria-label={gt`Workflow changes`}>
          {diff.items.map((item) => {
            const available = onCanvas(card, item);
            const badge = badgeForChange(item.change);
            const label = item.name ?? m(workflowNodeLabels[item.kind]);
            const fieldsSummary =
              item.changedFields.length > 0
                ? item.changedFields
                    .slice(0, 3)
                    .map((key) => workflowFieldLabel(key, m))
                    .join(", ")
                : null;
            return (
              <li key={`${item.id}:${item.change}`}>
                <button
                  type="button"
                  disabled={!available}
                  onClick={() => onSelectNode(item.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors",
                    available
                      ? "hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
                      : "cursor-default opacity-60",
                  )}
                >
                  <Badge size="sm" variant={badge.variant}>
                    {badge.label}
                  </Badge>
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {label}
                  </span>
                  {fieldsSummary ? (
                    <span className="max-w-28 truncate text-2xs text-muted-foreground">
                      {fieldsSummary}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex items-center justify-end border-t pt-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={working || disabled}
          onClick={() => onToggleUndo(card.id)}
        >
          {card.undone ? (
            <>
              <Redo2Icon aria-hidden />
              <T>Redo changes</T>
            </>
          ) : (
            <>
              <Undo2Icon aria-hidden />
              <T>Undo these changes</T>
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

export function WorkflowBuilderPanel({
  environmentId,
  workflowId,
  workflowTitle,
  graph,
  bots,
  channels,
  emailAccounts,
  referencedStepIds,
  onAddReferencedStep,
  onRemoveReferencedStep,
  onClearReferencedSteps,
  onApplyGraph,
  onServerRevisionApplied,
  onSelectNode,
  onClose,
  act,
  disabled = false,
}: WorkflowBuilderPanelProps) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const [pickedBotId, setPickedBotId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [entries, setEntries] = useState<BuilderEntry[]>([]);
  const [activeTurn, setActiveTurn] = useState<{
    readonly threadId: ThreadId;
    readonly assistantEntryId: string;
  } | null>(null);
  const [sessionThread, setSessionThread] = useState<{
    readonly botId: string;
    readonly threadId: ThreadId;
  } | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const subscriptionRef = useRef<(() => void) | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const lastServerRevisionRef = useRef<number | null>(null);

  const resolvedBotId =
    pickedBotId && bots.some((bot) => bot.id === pickedBotId)
      ? pickedBotId
      : defaultBotIdForGraph(graph, bots);
  const selectedBot = bots.find((bot) => bot.id === resolvedBotId) ?? null;
  const modelSelection =
    selectedBot?.modelSelection ??
    resolveDefaultProviderModelSelection(providers, settings.defaultModelSelection);
  const runtimeMode = selectedBot?.runtimeMode ?? settings.defaultRuntimeMode;

  const working = activeTurn !== null || serverBusy;

  const applyServerBuilderState = useStableCallback(
    (state: {
      readonly messages: ReadonlyArray<{
        readonly id: string;
        readonly role: "user" | "assistant";
        readonly text: string;
        readonly appliedRevision: number | null;
      }>;
      readonly running: boolean;
      readonly error: string | null;
    }) => {
      setServerBusy(state.running);
      setServerError(state.error);
      setEntries(
        state.messages.map((item) =>
          item.role === "user"
            ? { id: item.id, role: "user", text: item.text, steps: [] }
            : {
                id: item.id,
                role: "assistant",
                text: item.text,
                streaming: false,
                appliedRevision: item.appliedRevision,
              },
        ),
      );
      const latestRevision = state.messages.reduce<number | null>(
        (max, item) =>
          item.appliedRevision !== null
            ? max === null
              ? item.appliedRevision
              : Math.max(max, item.appliedRevision)
            : max,
        null,
      );
      if (latestRevision !== null && latestRevision !== lastServerRevisionRef.current) {
        lastServerRevisionRef.current = latestRevision;
        onServerRevisionApplied?.(latestRevision);
      }
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrate server-backed AI Builder session state whenever the builder drawer opens for a workflow.
  useEffect(() => {
    if (!workflowId || !act) return;
    let cancelled = false;
    void act({ _tag: "builderOpen", workflowId }).then((result) => {
      if (cancelled || !result || result._tag !== "builderState") return;
      applyServerBuilderState(result);
    });
    return () => {
      cancelled = true;
    };
  }, [act, applyServerBuilderState, workflowId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clean up the active thread reply subscription if the builder unmounts mid-turn.
  useEffect(() => {
    return () => {
      subscriptionRef.current?.();
      subscriptionRef.current = null;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the builder chat log scrolled to the newest message or status update via DOM observation.
  useEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const observer = new MutationObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  const referencedSteps: StepChip[] = [];
  for (const id of referencedStepIds) {
    const node = graph.nodes.find((entry) => entry.id === id);
    if (!node) continue;
    referencedSteps.push({
      id: node.id,
      kind: node.kind,
      name: workflowStepName(node, m),
    });
  }

  const unreferencedNodes = graph.nodes.filter((node) => !referencedStepIds.includes(node.id));

  const settleReply = useStableCallback(
    (
      assistantEntryId: string,
      beforeGraph: WorkflowGraph,
      reply: { readonly id: string; readonly text: string } | null,
    ) => {
      subscriptionRef.current = null;
      setActiveTurn(null);
      if (!reply || !reply.text.trim()) {
        setEntries((current) =>
          current.map((entry) =>
            entry.id === assistantEntryId && entry.role === "assistant"
              ? {
                  ...entry,
                  streaming: false,
                  error: gt`No workflow update was returned. Try rephrasing your request.`,
                }
              : entry,
          ),
        );
        return;
      }

      const parsed = parseWorkflowBuilderReply(reply.text, beforeGraph, randomUUID);
      if (parsed.kind === "invalid") {
        setEntries((current) =>
          current.map((entry) =>
            entry.id === assistantEntryId && entry.role === "assistant"
              ? {
                  ...entry,
                  text: parsed.displayText,
                  streaming: false,
                  error: gt`Could not apply the generated workflow update because its structure was invalid. Your canvas was left unchanged.`,
                }
              : entry,
          ),
        );
        return;
      }

      if (parsed.kind === "message" || !parsed.diff.hasChanges) {
        setEntries((current) =>
          current.map((entry) =>
            entry.id === assistantEntryId && entry.role === "assistant"
              ? {
                  ...entry,
                  text: parsed.displayText || gt`No changes were needed.`,
                  streaming: false,
                }
              : entry,
          ),
        );
        return;
      }

      const card: BuilderChangeCard = {
        id: randomUUID(),
        before: beforeGraph,
        after: parsed.graph,
        diff: parsed.diff,
        undone: false,
      };
      onApplyGraph(parsed.graph, parsed.diff.touchedNodeIds);
      setEntries((current) =>
        current.map((entry) =>
          entry.id === assistantEntryId && entry.role === "assistant"
            ? {
                ...entry,
                text: parsed.displayText || gt`Updated the workflow on the canvas.`,
                streaming: false,
                changeCard: card,
              }
            : entry,
        ),
      );
    },
  );

  const updateStreamPreview = useStableCallback((assistantEntryId: string, rawText: string) => {
    const preview = stripFencedBlocksForPreview(rawText);
    setEntries((current) =>
      current.map((entry) =>
        entry.id === assistantEntryId && entry.role === "assistant"
          ? { ...entry, text: preview }
          : entry,
      ),
    );
  });

  const hasServerBuilder = Boolean(workflowId && act);
  const canSend =
    !disabled &&
    !working &&
    draft.trim().length > 0 &&
    (hasServerBuilder || (canOperate && selectedBot !== null && modelSelection !== null));

  async function sendPrompt(overrideText?: string) {
    const text = (overrideText ?? draft).trim();
    if (!text || disabled || working) return;

    if (workflowId && act) {
      const attachedSteps = referencedSteps;
      const stepContext =
        attachedSteps.length > 0
          ? `[Steps: ${attachedSteps.map((step) => `${step.name} (${step.id})`).join(", ")}]\n${text}`
          : text;
      if (overrideText === undefined) setDraft("");
      onClearReferencedSteps();
      setServerError(null);
      setServerBusy(true);
      const userEntryId = randomUUID();
      const assistantEntryId = randomUUID();
      setEntries((current) => [
        ...current,
        { id: userEntryId, role: "user", text, steps: attachedSteps },
        { id: assistantEntryId, role: "assistant", text: "", streaming: true },
      ]);
      const result = await act({
        _tag: "builderSend",
        workflowId,
        text: stepContext,
        ...(selectedBot ? { agentId: selectedBot.id } : {}),
      });
      setServerBusy(false);
      if (result && result._tag === "builderState") {
        applyServerBuilderState(result);
        return;
      }
      setEntries((current) =>
        current.map((entry) =>
          entry.id === assistantEntryId && entry.role === "assistant"
            ? {
                ...entry,
                streaming: false,
                error: gt`Could not apply workflow builder request.`,
              }
            : entry,
        ),
      );
      return;
    }

    if (!canOperate || !selectedBot || !modelSelection) return;

    const beforeGraph = graph;
    const attachedSteps = referencedSteps;
    const prompt = buildWorkflowBuilderPrompt({
      workflowTitle,
      graph: beforeGraph,
      userPrompt: text,
      referencedStepIds: attachedSteps.map((step) => step.id),
      bots: bots.map((bot) => ({ id: bot.id, name: bot.name, title: bot.title })),
      channels,
      emailAccounts,
    });

    const needsNewThread = sessionThread === null || sessionThread.botId !== selectedBot.id;
    const targetThreadId = needsNewThread ? newThreadId() : sessionThread.threadId;
    const messageId = newMessageId();
    const userEntryId = randomUUID();
    const assistantEntryId = randomUUID();

    if (overrideText === undefined) setDraft("");
    onClearReferencedSteps();
    setEntries((current) => [
      ...current,
      { id: userEntryId, role: "user", text, steps: attachedSteps },
      { id: assistantEntryId, role: "assistant", text: "", streaming: true },
    ]);
    setActiveTurn({ threadId: targetThreadId, assistantEntryId });

    const result = await startTurn({
      environmentId,
      input: {
        threadId: targetThreadId,
        message: {
          messageId,
          role: "user",
          text: prompt,
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        dispatchMode: "queue",
        ...(needsNewThread
          ? {
              bootstrap: {
                createThread: {
                  projectId: selectedBot.projectId,
                  title: `${gt`Workflow Builder`} · ${workflowTitle}`,
                  modelSelection,
                  runtimeMode,
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdAt: new Date().toISOString(),
                },
              },
            }
          : {}),
      },
    });

    if (result._tag === "Failure") {
      setActiveTurn(null);
      const failure = squashAtomCommandFailure(result);
      const message =
        failure instanceof Error
          ? (thrownErrorMessage(failure, m) ?? failure.message)
          : gt`Could not reach the bot to update this workflow.`;
      setEntries((current) =>
        current.map((entry) =>
          entry.id === assistantEntryId && entry.role === "assistant"
            ? { ...entry, streaming: false, error: message }
            : entry,
        ),
      );
      return;
    }

    if (needsNewThread) {
      setSessionThread({ botId: selectedBot.id, threadId: targetThreadId });
    }

    subscriptionRef.current?.();
    subscriptionRef.current = followDictatedReply({
      registry: appAtomRegistry,
      source: {
        thread: environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, targetThreadId)),
        messageId,
      },
      update(progress) {
        updateStreamPreview(assistantEntryId, progress.text);
      },
      done(reply) {
        settleReply(assistantEntryId, beforeGraph, reply);
      },
    });
  }

  async function stopTurn() {
    if (!activeTurn) return;
    const { threadId, assistantEntryId } = activeTurn;
    subscriptionRef.current?.();
    subscriptionRef.current = null;
    setActiveTurn(null);
    setEntries((current) =>
      current.map((entry) =>
        entry.id === assistantEntryId && entry.role === "assistant"
          ? {
              ...entry,
              streaming: false,
              text: entry.text || gt`Stopped.`,
            }
          : entry,
      ),
    );
    await interruptTurn({ environmentId, input: { threadId } });
  }

  function toggleUndoCard(cardId: string) {
    if (working || disabled) return;
    const targetEntry = entries.find(
      (entry) => entry.role === "assistant" && entry.changeCard?.id === cardId,
    );
    if (!targetEntry || targetEntry.role !== "assistant" || !targetEntry.changeCard) return;
    const card = targetEntry.changeCard;

    if (!card.undone) {
      const restored =
        JSON.stringify(graph) === JSON.stringify(card.after)
          ? card.before
          : (patchGraph(graph, card.after, card.before) ?? card.before);
      onApplyGraph(restored, []);
      setEntries((current) =>
        current.map((entry) =>
          entry.id === targetEntry.id && entry.role === "assistant" && entry.changeCard
            ? { ...entry, changeCard: { ...entry.changeCard, undone: true } }
            : entry,
        ),
      );
      return;
    }

    const reapplied = patchGraph(graph, card.before, card.after) ?? card.after;
    onApplyGraph(reapplied, card.diff.touchedNodeIds);
    setEntries((current) =>
      current.map((entry) =>
        entry.id === targetEntry.id && entry.role === "assistant" && entry.changeCard
          ? { ...entry, changeCard: { ...entry.changeCard, undone: false } }
          : entry,
      ),
    );
  }

  function resetChat() {
    if (working) return;
    subscriptionRef.current?.();
    subscriptionRef.current = null;
    setEntries([]);
    setSessionThread(null);
    setServerError(null);
    if (workflowId && act) {
      void act({ _tag: "builderReset", workflowId }).then((result) => {
        if (result && result._tag === "builderState") {
          applyServerBuilderState(result);
        }
      });
    }
  }

  const starterPrompts =
    graph.nodes.length === 0
      ? [
          {
            label: gt`Daily summary routine`,
            prompt: gt`Create a daily 9am scheduled workflow where a bot summarizes today's key updates and sends a notification.`,
          },
          {
            label: gt`PR review with approval`,
            prompt: gt`When a GitHub pull request is opened, have a bot review it, pause for my approval, and then comment on the PR.`,
          },
          {
            label: gt`Email triage branch`,
            prompt: gt`When a new email arrives, check if it is urgent. If yes, notify me right away; otherwise draft a polite reply.`,
          },
        ]
      : [
          {
            label: gt`Add approval gate`,
            prompt: gt`Add a human approval step right before the final output step.`,
          },
          {
            label: gt`Add condition branch`,
            prompt: gt`Add a condition step to check the result before sending output, with a notification on the no branch.`,
          },
          {
            label: gt`Polish step names & prompts`,
            prompt: gt`Improve the step names and make each step's instructions clearer and more specific.`,
          },
        ];

  const readyToSendStarter =
    !disabled &&
    !working &&
    (hasServerBuilder || (canOperate && selectedBot !== null && modelSelection !== null));

  return (
    <section
      aria-label={gt`AI Workflow Builder`}
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex items-center gap-1.5 border-b px-3 py-2">
        <BotIcon aria-hidden className="size-4 shrink-0 text-primary" />
        <h4 className="min-w-0 flex-1 truncate text-sm font-medium">
          <T>AI Builder</T>
        </h4>
        {entries.length > 0 && !working ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Start new builder chat`}
            onClick={resetChat}
          >
            <RotateCcwIcon aria-hidden />
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Close AI Builder`}
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </header>

      <div className="flex items-center gap-2 border-b bg-muted/25 px-3 py-2">
        <BotIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="text-xs text-muted-foreground">
          <T>Bot</T>
        </span>
        <div className="min-w-0 flex-1">
          {bots.length > 0 ? (
            <fieldset disabled={working || disabled} className="min-w-0">
              <WorkflowSelect
                label={gt`Builder bot`}
                value={resolvedBotId ?? ""}
                options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
                change={(nextBotId) => {
                  setPickedBotId(nextBotId);
                  if (sessionThread && sessionThread.botId !== nextBotId) {
                    setSessionThread(null);
                  }
                }}
              />
            </fieldset>
          ) : (
            <span className="text-xs text-muted-foreground">
              <T>No bots available</T>
            </span>
          )}
        </div>
      </div>

      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3"
      >
        {!hasServerBuilder && bots.length === 0 ? (
          <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            <T>Create a bot on this environment to use the AI Workflow Builder.</T>
          </p>
        ) : !hasServerBuilder && !canOperate ? (
          <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            <T>You need permission to run bot turns on this environment.</T>
          </p>
        ) : !hasServerBuilder && !modelSelection ? (
          <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            <T>Configure a ready model provider on this environment to use the AI Builder.</T>
          </p>
        ) : null}

        {serverError ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
          >
            {serverError}
          </p>
        ) : null}

        {entries.length === 0 ? (
          <div className="my-auto grid gap-3 py-2">
            <div className="grid gap-1">
              <p className="text-xs font-medium text-foreground">
                {graph.nodes.length === 0 ? (
                  <T>Describe the workflow you want to build.</T>
                ) : (
                  <T>Ask the AI to add, edit, or connect steps.</T>
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                <T>
                  Click a step on the canvas or use Reference step below to focus edits on specific
                  steps.
                </T>
              </p>
            </div>
            <div className="grid gap-1.5">
              {starterPrompts.map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  disabled={working || disabled}
                  onClick={() => {
                    if (readyToSendStarter) {
                      void sendPrompt(starter.prompt);
                    } else {
                      setDraft(starter.prompt);
                    }
                  }}
                  className="rounded-lg border bg-background px-2.5 py-2 text-left text-xs transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                >
                  <span className="block font-medium text-foreground">{starter.label}</span>
                  <span className="mt-0.5 block line-clamp-2 text-muted-foreground">
                    {starter.prompt}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          entries.map((entry) =>
            entry.role === "user" ? (
              <div key={entry.id} className="ml-6 flex flex-col items-end gap-1">
                {entry.steps.length > 0 ? (
                  <div className="flex flex-wrap justify-end gap-1">
                    {entry.steps.map((step) => (
                      <Badge key={step.id} size="sm" variant="outline">
                        {step.name}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                <div className="max-w-full rounded-xl bg-primary px-3 py-2 text-xs whitespace-pre-wrap text-primary-foreground wrap-anywhere">
                  {entry.text}
                </div>
              </div>
            ) : (
              <div key={entry.id} className="mr-3 grid gap-1">
                <div className="rounded-xl border bg-muted/35 px-3 py-2 text-xs text-foreground">
                  {entry.streaming ? (
                    <div className="grid gap-1.5">
                      <span className="font-medium text-muted-foreground" role="status">
                        <T>Updating workflow…</T>
                      </span>
                      {entry.text ? (
                        <p className="whitespace-pre-wrap wrap-anywhere">{entry.text}</p>
                      ) : null}
                      {entry.appliedRevision != null ? (
                        <div className="mt-1.5">
                          <Badge size="sm" variant="success">
                            <T>
                              Applied revision <Var>{entry.appliedRevision}</Var>
                            </T>
                          </Badge>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      {entry.text ? (
                        <p className="whitespace-pre-wrap wrap-anywhere">{entry.text}</p>
                      ) : null}
                      {entry.appliedRevision != null ? (
                        <div className="mt-1.5">
                          <Badge size="sm" variant="success">
                            <T>
                              Applied revision <Var>{entry.appliedRevision}</Var>
                            </T>
                          </Badge>
                        </div>
                      ) : null}
                      {entry.error ? (
                        <p role="alert" className="mt-1 text-destructive">
                          {entry.error}
                        </p>
                      ) : null}
                      {entry.changeCard ? (
                        <ChangeSummaryCard
                          card={entry.changeCard}
                          working={working}
                          disabled={disabled}
                          onSelectNode={onSelectNode}
                          onToggleUndo={toggleUndoCard}
                        />
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            ),
          )
        )}
      </div>

      <form
        className="grid gap-2 border-t bg-muted/15 p-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          void sendPrompt();
        }}
      >
        <div className="flex flex-wrap items-center gap-1">
          {referencedSteps.map((step) => (
            <span
              key={step.id}
              className="inline-flex max-w-full items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-xs"
            >
              <span className="max-w-32 truncate font-medium">{step.name}</span>
              <button
                type="button"
                aria-label={gt`Remove ${{ step: step.name }}`}
                onClick={() => onRemoveReferencedStep(step.id)}
                className="rounded-sm p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </span>
          ))}
          {unreferencedNodes.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={working || disabled}
                  />
                }
              >
                <PlusIcon aria-hidden />
                <T>Reference step</T>
              </MenuTrigger>
              <MenuPopup align="start">
                {unreferencedNodes.map((node) => (
                  <MenuItem key={node.id} onClick={() => onAddReferencedStep(node.id)}>
                    {workflowStepName(node, m)}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>

        <div className="flex items-end gap-1.5">
          <div className="min-w-0 flex-1">
            <Textarea
              size="sm"
              rows={2}
              aria-label={gt`Ask AI to edit this workflow`}
              placeholder={
                graph.nodes.length === 0
                  ? gt`Describe a workflow to create…`
                  : gt`Describe changes to this workflow…`
              }
              disabled={disabled || !canOperate || !selectedBot || !modelSelection}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void sendPrompt();
                }
              }}
            />
          </div>
          {working ? (
            <Button
              type="button"
              size="icon-sm"
              variant="destructive"
              aria-label={gt`Stop AI Builder`}
              onClick={() => void stopTurn()}
            >
              <SquareIcon aria-hidden />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon-sm"
              disabled={!canSend}
              aria-label={gt`Send to AI Builder`}
            >
              <ArrowUpIcon aria-hidden />
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
