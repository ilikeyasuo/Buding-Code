import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { fileAttachmentTooLargeMessage } from "@t3tools/client-runtime/state/attachments";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { openBotDirectThreads } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotChannelSummary,
  OpenBotChannelTask,
  OpenBotChannelTaskAction,
} from "@t3tools/contracts/openbotChannels";
import { channelTaskInstructionPreview } from "@t3tools/shared/openbotChannelPresentation";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  ClockIcon,
  HashIcon,
  ListTodoIcon,
  PaperclipIcon,
  PauseCircleIcon,
  PlayIcon,
  RotateCcwIcon,
  RotateCwIcon,
  SearchIcon,
  SendIcon,
  SquareIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachment,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { isHeicImageFile, prepareImageForAttachment } from "../../lib/imageCompression";
import { cn, randomUUID } from "../../lib/utils";
import { readAloudController } from "../../speech/readAloud";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { resolveThreadAttentionKind } from "../../state/botActivitySummary";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { AgentTasksPanel } from "../channels/AgentTasksPanel";
import { botLook, MemberAvatar } from "../channels/ChannelAvatar";
import { StagedAttachmentList } from "../channels/ChannelComposer";
import { stageAttachment, type StagedAttachment } from "../channels/channelDraftStore";
import { ComposerDictationLevelPill, ComposerSpeechControls } from "../chat/ComposerSpeechButton";
import { VoiceInputSetup } from "../chat/VoiceInputSetup";
import { classifyComposerAttachmentFile } from "../chat/composerAttachmentFiles";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

const UNDO_MS = 6_000;
const COUNTDOWN_TICK_MS = 250;

type TaskFilterBucket = "all" | "working" | "waiting" | "stopped" | "done";
type TaskBucket = Exclude<TaskFilterBucket, "all">;
type TaskDisplayStatus =
  | "running"
  | "queued"
  | "waiting"
  | "retrying"
  | "approval"
  | "input"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

interface WorkspaceChannelTaskItem {
  readonly kind: "channel";
  readonly key: string;
  readonly bucket: TaskBucket;
  readonly displayStatus: TaskDisplayStatus;
  readonly title: string;
  readonly channel: OpenBotChannelSummary;
  readonly task: OpenBotChannelTask;
  readonly ownerBot: OpenBotBot | null;
  readonly ownerName: string | null;
  readonly error: string | null;
  readonly retryAttempt: number | null;
  readonly retryLimit: number | null;
  readonly updatedAt: string;
}

interface WorkspaceThreadTaskItem {
  readonly kind: "thread";
  readonly key: string;
  readonly bucket: TaskBucket;
  readonly displayStatus: TaskDisplayStatus;
  readonly title: string;
  readonly threadId: ThreadId;
  readonly ownerBot: OpenBotBot;
  readonly ownerName: string;
  readonly error: null;
  readonly retryAttempt: null;
  readonly retryLimit: null;
  readonly updatedAt: string;
}

type WorkspaceTaskItem = WorkspaceChannelTaskItem | WorkspaceThreadTaskItem;

type DispatchTarget =
  | {
      readonly key: string;
      readonly kind: "bot";
      readonly id: string;
      readonly label: string;
      readonly bot: OpenBotBot;
    }
  | {
      readonly key: string;
      readonly kind: "channel";
      readonly id: string;
      readonly label: string;
      readonly channel: OpenBotChannelSummary;
    };

interface PendingDispatch {
  readonly id: string;
  readonly clientMessageId: string;
  readonly targetKey: string;
  readonly text: string;
  readonly rawText: string;
  readonly title: string;
  readonly attachments: readonly StagedAttachment[];
  readonly createdAt: string;
  readonly expiresAt: number;
}

type CommittedTaskTarget =
  | { readonly kind: "channel"; readonly channelId: string }
  | { readonly kind: "bot-task"; readonly taskId: string | null }
  | { readonly kind: "bot-thread"; readonly threadId: ThreadId };

interface TaskTookState {
  readonly id: string;
  readonly targetKey: string;
  readonly title: string;
  readonly pending: boolean;
  readonly expiresAt: number;
  readonly committedTarget: CommittedTaskTarget | null;
}

const BUCKET_PRIORITY: Readonly<Record<TaskBucket, number>> = {
  working: 0,
  waiting: 1,
  stopped: 2,
  done: 3,
};

function deriveDispatchTitle(text: string, files: readonly StagedAttachment[]): string {
  const firstLine =
    text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+/gu, " ").trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine.length > 0) return firstLine.slice(0, 240);
  return files
    .map((file) => file.name)
    .join(", ")
    .slice(0, 240);
}

async function prepareDispatchPickedFiles(input: {
  readonly environmentId: EnvironmentId;
  readonly existingCount: number;
  readonly picked: ReadonlyArray<File>;
  readonly limitReachedTitle: string;
  readonly messages: M;
}): Promise<StagedAttachment[]> {
  const { environmentId, existingCount, picked, limitReachedTitle, messages } = input;
  if (picked.length === 0) return [];
  const remainingSlots = Math.max(0, PROVIDER_SEND_TURN_MAX_ATTACHMENTS - existingCount);
  if (remainingSlots === 0) {
    toastManager.add({ type: "error", title: limitReachedTitle });
    return [];
  }
  const candidates = picked.slice(0, remainingSlots);
  if (picked.length > remainingSlots) {
    toastManager.add({ type: "error", title: limitReachedTitle });
  }
  const shouldResize = readResizeImageAttachments();
  const added: StagedAttachment[] = [];
  for (const rawFile of candidates) {
    const kind = classifyComposerAttachmentFile(rawFile);
    let fileToStage = rawFile;
    if (kind === "image") {
      if (
        shouldResize ||
        isHeicImageFile(rawFile) ||
        rawFile.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      ) {
        const prepared = await prepareImageForAttachment(
          rawFile,
          PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
          { resize: shouldResize },
        );
        if (prepared.ok) {
          fileToStage = prepared.file;
        } else if (rawFile.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
          toastManager.add({
            type: "error",
            title: fileAttachmentTooLargeMessage(
              rawFile.name,
              PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
              messages,
            ),
          });
          continue;
        }
      }
    } else if (rawFile.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
      toastManager.add({
        type: "error",
        title: fileAttachmentTooLargeMessage(
          rawFile.name,
          PROVIDER_SEND_TURN_MAX_FILE_BYTES,
          messages,
        ),
      });
      continue;
    }
    const stagedItem = stageAttachment(fileToStage);
    startAttachmentUpload({ environmentId, image: stagedItem });
    added.push(stagedItem);
  }
  return added;
}

async function resolveUploadedDispatchAttachments(
  environmentId: EnvironmentId,
  staged: ReadonlyArray<StagedAttachment>,
): Promise<readonly ChatAttachment[] | null> {
  if (staged.length === 0) return [];
  await awaitAttachmentUploads(staged.map((attachment) => attachment.id));
  await refreshExpiredAttachmentUploads({ environmentId, images: staged });
  return getUploadedAttachments({ environmentId, images: staged });
}

function releaseDispatchAttachments(attachments: ReadonlyArray<StagedAttachment>): void {
  for (const attachment of attachments) {
    releaseDraftAttachment(attachment);
    if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
  }
}

function classifyChannelTask(task: OpenBotChannelTask): {
  readonly bucket: TaskBucket;
  readonly displayStatus: TaskDisplayStatus;
} {
  switch (task.state) {
    case "running":
      return { bucket: "working", displayStatus: "running" };
    case "queued":
      return { bucket: "working", displayStatus: "queued" };
    case "waiting":
      return {
        bucket: "waiting",
        displayStatus: task.retry?.at != null ? "retrying" : "waiting",
      };
    case "paused":
      return { bucket: "stopped", displayStatus: "paused" };
    case "completed":
      return { bucket: "done", displayStatus: "completed" };
    case "failed":
      return { bucket: "done", displayStatus: "failed" };
    case "cancelled":
      return { bucket: "done", displayStatus: "cancelled" };
  }
}

const environmentTasksAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const botsResult = get(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
    const channelsResult = get(serverEnvironment.openbotChannelsLive({ environmentId, input: {} }));
    const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
    const channels = AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? [];
    const botsById = new Map(bots.map((bot) => [bot.id, bot]));
    const liveChannels = channels.filter((channel) => !channel.archived);

    const items: WorkspaceTaskItem[] = [];
    let channelsLoading = channelsResult._tag === "Initial";

    for (const channel of liveChannels) {
      const pageResult = get(
        serverEnvironment.openbotChannelLive({ environmentId, input: { channelId: channel.id } }),
      );
      if (pageResult._tag === "Initial") {
        channelsLoading = true;
        continue;
      }
      const page = AsyncResult.getOrElse(pageResult, () => null);
      if (!page) continue;

      const messageAtById = new Map(
        page.messages.map((entry) => [entry.id, entry.message.createdAt]),
      );

      for (const task of page.tasks) {
        const ownerBot = task.ownerAgentId ? (botsById.get(task.ownerAgentId) ?? null) : null;
        const ownerName = ownerBot?.name ?? task.ownerAgentId;
        const { bucket, displayStatus } = classifyChannelTask(task);
        const title = channelTaskInstructionPreview(
          task.instruction,
          task.ownerAgentId,
          ownerName ?? "",
        );
        const updatedAt =
          messageAtById.get(task.requestMessageId) ?? channel.lastMessage?.at ?? channel.createdAt;
        items.push({
          kind: "channel",
          key: `channel:${channel.id}:${task.id}`,
          bucket,
          displayStatus,
          title,
          channel,
          task,
          ownerBot,
          ownerName,
          error: task.error,
          retryAttempt: task.retry ? task.retry.attempt : null,
          retryLimit: task.retry ? task.retry.limit : null,
          updatedAt,
        });
      }
    }

    const threads = get(environmentThreadShells.quietThreadShellsAtom);
    const direct = openBotDirectThreads(threads);
    for (const bot of bots) {
      if (bot.hiddenAt != null) continue;
      const dms = direct(environmentId, bot);
      let recentDoneAdded = 0;
      for (const dm of dms) {
        const working = resolveThreadWorkingStartedAt(dm) !== null;
        const attention = resolveThreadAttentionKind(dm);
        let bucket: TaskBucket;
        let displayStatus: TaskDisplayStatus;
        if (working) {
          bucket = "working";
          displayStatus = "running";
        } else if (attention === "approval") {
          bucket = "waiting";
          displayStatus = "approval";
        } else if (attention === "input") {
          bucket = "waiting";
          displayStatus = "input";
        } else if (attention === "failed") {
          bucket = "done";
          displayStatus = "failed";
        } else {
          if (recentDoneAdded >= 3) continue;
          recentDoneAdded += 1;
          bucket = "done";
          displayStatus = "completed";
        }
        items.push({
          kind: "thread",
          key: `thread:${dm.id}`,
          bucket,
          displayStatus,
          title: dm.title,
          threadId: dm.id,
          ownerBot: bot,
          ownerName: bot.name,
          error: null,
          retryAttempt: null,
          retryLimit: null,
          updatedAt: dm.updatedAt,
        });
      }
    }

    items.sort(
      (left, right) =>
        BUCKET_PRIORITY[left.bucket] - BUCKET_PRIORITY[right.bucket] ||
        right.updatedAt.localeCompare(left.updatedAt),
    );

    return { bots, liveChannels, items, loading: channelsLoading };
  }),
);

function TaskStatusBadge({ status }: { readonly status: TaskDisplayStatus }) {
  switch (status) {
    case "running":
      return (
        <Badge variant="success" size="sm">
          <T>Running</T>
        </Badge>
      );
    case "queued":
      return (
        <Badge variant="info" size="sm">
          <T>Queued</T>
        </Badge>
      );
    case "retrying":
      return (
        <Badge variant="warning" size="sm">
          <T>Retrying</T>
        </Badge>
      );
    case "waiting":
      return (
        <Badge variant="warning" size="sm">
          <T>Waiting</T>
        </Badge>
      );
    case "approval":
      return (
        <Badge variant="warning" size="sm">
          <T>Needs approval</T>
        </Badge>
      );
    case "input":
      return (
        <Badge variant="warning" size="sm">
          <T>Needs input</T>
        </Badge>
      );
    case "paused":
      return (
        <Badge variant="secondary" size="sm">
          <T>Paused</T>
        </Badge>
      );
    case "completed":
      return (
        <Badge variant="outline" size="sm">
          <T>Completed</T>
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="error" size="sm">
          <T>Failed</T>
        </Badge>
      );
    case "cancelled":
      return (
        <Badge variant="secondary" size="sm">
          <T>Canceled</T>
        </Badge>
      );
  }
}

function TaskStatusIcon({ status }: { readonly status: TaskDisplayStatus }) {
  switch (status) {
    case "running":
    case "queued":
      return <span aria-hidden className="size-2 shrink-0 rounded-full bg-success" />;
    case "waiting":
    case "retrying":
    case "approval":
    case "input":
      return <ClockIcon className="size-3.5 shrink-0 text-warning-foreground" aria-hidden />;
    case "paused":
      return <PauseCircleIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "completed":
      return <CheckCircle2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "failed":
      return <AlertCircleIcon className="size-3.5 shrink-0 text-destructive" aria-hidden />;
    case "cancelled":
      return <XCircleIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }
}

function TaskTookLine({
  environmentId,
  bots,
  targets,
  took,
  nowMs,
  onReassign,
  onUndo,
  onOpen,
  onDismiss,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly targets: readonly DispatchTarget[];
  readonly took: TaskTookState;
  readonly nowMs: number;
  readonly onReassign: (nextTargetKey: string) => void;
  readonly onUndo: () => void;
  readonly onOpen: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const target = targets.find((candidate) => candidate.key === took.targetKey) ?? null;
  const remainingMs = took.pending ? Math.max(0, took.expiresAt - nowMs) : 0;
  const remainingSeconds = Math.max(1, Math.ceil(remainingMs / 1000));
  const progressPercent = took.pending
    ? Math.max(0, Math.min(100, (remainingMs / UNDO_MS) * 100))
    : 0;

  return (
    <div
      role="status"
      aria-live="polite"
      className="relative overflow-hidden rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        {took.pending && targets.length > 1 ? (
          <div className="min-w-36">
            <Select
              value={took.targetKey}
              onValueChange={(value) => {
                if (value) onReassign(value);
              }}
            >
              <SelectTrigger
                size="xs"
                aria-label={gt`Reassign "${{ title: took.title }}" from ${{ name: target?.label ?? took.targetKey }}`}
              >
                <SelectValue>
                  {(value: string) =>
                    targets.find((candidate) => candidate.key === value)?.label ?? value
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="start">
                {targets.map((candidate) => (
                  <SelectItem key={candidate.key} value={candidate.key}>
                    <span className="inline-flex items-center gap-1.5">
                      {candidate.kind === "channel" ? (
                        <HashIcon className="size-3.5 text-muted-foreground" aria-hidden />
                      ) : (
                        <MemberAvatar
                          id={candidate.bot.id}
                          name={candidate.bot.name}
                          {...botLook(environmentId, bots, candidate.bot.id)}
                          className="size-4 text-3xs"
                        />
                      )}
                      <span>{candidate.label}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground">
            {target?.kind === "bot" ? (
              <MemberAvatar
                id={target.bot.id}
                name={target.bot.name}
                {...botLook(environmentId, bots, target.bot.id)}
                className="size-4 text-3xs"
              />
            ) : target?.kind === "channel" ? (
              <HashIcon className="size-3.5 text-muted-foreground" aria-hidden />
            ) : (
              <BotIcon className="size-3.5 text-muted-foreground" aria-hidden />
            )}
            <span>{target?.label ?? took.targetKey}</span>
          </span>
        )}

        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          <T>
            took “
            <span className="font-medium text-foreground">
              <Var>{took.title}</Var>
            </span>
            ”
          </T>
        </span>

        {took.pending ? (
          <span className="shrink-0 tabular-nums text-muted-foreground">
            <T>
              <Var>{remainingSeconds}</Var>s
            </T>
          </span>
        ) : null}

        <div className="flex shrink-0 items-center gap-1">
          {took.pending ? (
            <Button type="button" size="xs" variant="outline" onClick={onUndo}>
              <RotateCcwIcon className="size-3" aria-hidden />
              <T>Undo</T>
            </Button>
          ) : null}
          <Button type="button" size="xs" variant="ghost" onClick={onOpen}>
            <T>Open</T>
            <ArrowUpRightIcon className="size-3" aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Dismiss task notice`}
            onClick={onDismiss}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        </div>
      </div>

      {took.pending ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-border/50"
        >
          <div
            className="h-full bg-primary transition-[width] duration-200 ease-linear"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function EnvironmentTasksPanel({
  environment,
  showLabel,
  close,
  initialTab = "live",
  focusTaskId = null,
}: {
  readonly environment: OpenBotEnvironment;
  readonly showLabel: boolean;
  readonly close: () => void;
  readonly initialTab?: "live" | "agent-threads" | undefined;
  readonly focusTaskId?: string | null | undefined;
}) {
  const { environmentId } = environment;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const createThread = useNewThreadHandler();
  const promptId = useId();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const data = useAtomValue(environmentTasksAtom(environmentId));
  const agentTasksResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const agentTaskCount = AsyncResult.isSuccess(agentTasksResult)
    ? agentTasksResult.value.tasks.length
    : 0;
  const [sectionTab, setSectionTab] = useState<"live" | "agent-threads">(initialTab);
  const [activeFocusTaskId, setActiveFocusTaskId] = useState<string | null>(focusTaskId);

  const canOperateTasks = useAtomValue(
    serverEnvironment.actOnOpenBotChannelTask.permissionAtom(environmentId),
  );
  const canOperateAgentTasks = useAtomValue(
    serverEnvironment.openbotAgentTaskAction.permissionAtom(environmentId),
  );
  const canSendChannel = useAtomValue(
    serverEnvironment.sendOpenBotChannelMessage.permissionAtom(environmentId),
  );
  const actOnTask = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, {
    reportFailure: false,
  });
  const sendChannelMessage = useAtomCommand(serverEnvironment.sendOpenBotChannelMessage, {
    reportFailure: false,
  });
  const runAgentTaskAction = useAtomCommand(serverEnvironment.openbotAgentTaskAction, {
    reportFailure: false,
  });

  const [targetKey, setTargetKey] = useState<string>("");
  const [instruction, setInstruction] = useState("");
  const [stagedFiles, setStagedFiles] = useState<readonly StagedAttachment[]>([]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [pendingDispatch, setPendingDispatch] = useState<PendingDispatch | null>(null);
  const [tookState, setTookState] = useState<TaskTookState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [filter, setFilter] = useState<TaskFilterBucket>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [busyTaskKey, setBusyTaskKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragDepthRef = useRef(0);
  const instructionRef = useRef(instruction);
  const stagedFilesRef = useRef<readonly StagedAttachment[]>(stagedFiles);
  const pendingRef = useRef<PendingDispatch | null>(null);
  const pendingTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const visibleBots = data.bots.filter((bot) => bot.hiddenAt == null);
  const dispatchTargets: DispatchTarget[] = [
    ...visibleBots.map((bot) => ({
      key: `bot:${bot.id}`,
      kind: "bot" as const,
      id: bot.id,
      label: bot.name,
      bot,
    })),
    ...(canSendChannel
      ? data.liveChannels.map((channel) => ({
          key: `channel:${channel.id}`,
          kind: "channel" as const,
          id: channel.id,
          label: `#${channel.name}`,
          channel,
        }))
      : []),
  ];

  const dispatchTargetsRef = useRef<readonly DispatchTarget[]>(dispatchTargets);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest composer text, attachments, and dispatch targets accessible to timers, dictation callbacks, and unmount cleanup.
  useEffect(() => {
    instructionRef.current = instruction;
    stagedFilesRef.current = stagedFiles;
    dispatchTargetsRef.current = dispatchTargets;
  }, [instruction, stagedFiles, dispatchTargets]);

  const effectiveTarget =
    dispatchTargets.find((target) => target.key === targetKey) ?? dispatchTargets[0] ?? null;

  const speechOwnerKey = JSON.stringify(["openbot-tasks-dispatch", environmentId]);
  const speech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: speechOwnerKey,
    projectId: effectiveTarget?.kind === "bot" ? effectiveTarget.bot.projectId : null,
    projectName: effectiveTarget?.kind === "bot" ? effectiveTarget.bot.name : null,
    disabled: dispatching || effectiveTarget === null,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => {
      const el = textareaRef.current;
      const text = instructionRef.current;
      return {
        text,
        selection: el
          ? { start: el.selectionStart ?? text.length, end: el.selectionEnd ?? text.length }
          : { start: text.length, end: text.length },
      };
    },
    commitDraft: (nextText, selection) => {
      instructionRef.current = nextText;
      setInstruction(nextText);
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        const start = Math.min(selection.start, nextText.length);
        const end = Math.min(selection.end, nextText.length);
        el.setSelectionRange(start, end);
      });
    },
  });
  const dictationShortcutLabel = useDictationShortcut({
    keybindings,
    speech,
    disabled: dispatching || effectiveTarget === null,
    terminalOpen: false,
    modelPickerOpen: false,
  });
  const recording = speech.state.phase === "recording";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop active read-aloud playback when dictation begins in the task composer.
  useEffect(() => {
    if (recording) readAloudController.stop();
  }, [recording]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tick countdown indicator only while a delayed-commit task is pending undo.
  useEffect(() => {
    if (pendingDispatch === null) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), COUNTDOWN_TICK_MS);
    return () => window.clearInterval(timer);
  }, [pendingDispatch]);

  const targetLabelOf = (key: string) =>
    dispatchTargets.find((target) => target.key === key)?.label ?? key;

  const commitPending = async (
    entry: PendingDispatch,
    unmounting: boolean,
  ): Promise<CommittedTaskTarget | null> => {
    if (pendingRef.current?.id !== entry.id) return null;
    const latestEntry = pendingRef.current;
    pendingRef.current = null;
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    if (!unmounting && mountedRef.current) {
      setPendingDispatch(null);
      setDispatching(true);
    }

    const restoreAfterFailure = (errorMessage: string) => {
      toastManager.add({
        type: "error",
        title: gt`Could not dispatch task`,
        description: errorMessage || undefined,
      });
      if (unmounting || !mountedRef.current) {
        releaseDispatchAttachments(latestEntry.attachments);
        return;
      }
      setDispatching(false);
      setTookState((current) => (current?.id === latestEntry.id ? null : current));
      setStartError(errorMessage || gt`Could not dispatch task`);
      setInstruction((current) => (current.trim() ? current : latestEntry.rawText));
      setTargetKey(latestEntry.targetKey);
      if (latestEntry.attachments.length > 0) {
        setStagedFiles((current) => [...latestEntry.attachments, ...current]);
      }
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    };

    const resolvedTarget =
      dispatchTargetsRef.current.find((candidate) => candidate.key === latestEntry.targetKey) ??
      null;
    if (!resolvedTarget) {
      restoreAfterFailure(gt`The selected bot or channel is no longer available.`);
      return null;
    }

    const uploadedAttachments = await resolveUploadedDispatchAttachments(
      environmentId,
      latestEntry.attachments,
    );
    if (uploadedAttachments === null) {
      restoreAfterFailure(gt`Some files did not upload. Remove them or try again.`);
      return null;
    }

    if (resolvedTarget.kind === "channel") {
      const result = await sendChannelMessage({
        environmentId,
        input: {
          channelId: resolvedTarget.id,
          text: latestEntry.rawText,
          recipientAgentId: null,
          replyToMessageId: null,
          attachments: [...uploadedAttachments],
        },
      });
      if (result._tag === "Failure") {
        restoreAfterFailure(formatEnvironmentQueryError(result.cause, m) ?? "");
        return null;
      }
      releaseDispatchAttachments(latestEntry.attachments);
      const committedTarget: CommittedTaskTarget = {
        kind: "channel",
        channelId: resolvedTarget.id,
      };
      if (!unmounting && mountedRef.current) {
        setDispatching(false);
        setTookState((current) =>
          current?.id === latestEntry.id
            ? { ...current, pending: false, committedTarget }
            : current,
        );
      }
      return committedTarget;
    }

    if (canOperateAgentTasks) {
      const result = await runAgentTaskAction({
        environmentId,
        input: {
          _tag: "start",
          agentId: resolvedTarget.id,
          brief: latestEntry.text,
          origin: "user",
          clientMessageId: latestEntry.clientMessageId,
          ...(uploadedAttachments.length > 0 ? { attachments: [...uploadedAttachments] } : {}),
        },
      });
      if (result._tag === "Failure") {
        restoreAfterFailure(formatEnvironmentQueryError(result.cause, m) ?? "");
        return null;
      }
      releaseDispatchAttachments(latestEntry.attachments);
      const taskId = result.value._tag === "task" ? result.value.task.id : null;
      const committedTarget: CommittedTaskTarget = {
        kind: "bot-task",
        taskId,
      };
      if (!unmounting && mountedRef.current) {
        setDispatching(false);
        setTookState((current) =>
          current?.id === latestEntry.id
            ? { ...current, pending: false, committedTarget }
            : current,
        );
      }
      return committedTarget;
    }

    const draft = await createThread(scopeProjectRef(environmentId, resolvedTarget.bot.projectId), {
      prompt: latestEntry.text,
    }).catch(() => null);
    if (!draft) {
      restoreAfterFailure(gt`Could not open a thread for this bot.`);
      return null;
    }
    releaseDispatchAttachments(latestEntry.attachments);
    const committedTarget: CommittedTaskTarget = {
      kind: "bot-thread",
      threadId: draft.threadId,
    };
    if (!unmounting && mountedRef.current) {
      setDispatching(false);
      setTookState((current) =>
        current?.id === latestEntry.id ? { ...current, pending: false, committedTarget } : current,
      );
    }
    return committedTarget;
  };

  const commitOnUnmount = useEffectEvent(() => {
    mountedRef.current = false;
    const currentPending = pendingRef.current;
    if (currentPending) {
      void commitPending(currentPending, true);
    }
    if (stagedFilesRef.current.length > 0) {
      releaseDispatchAttachments(stagedFilesRef.current);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Commit any delayed-commit pending dispatch and release unsent composer files on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      commitOnUnmount();
    };
  }, []);

  const handleAttachFiles = async (picked: ReadonlyArray<File>) => {
    if (dispatching || effectiveTarget === null) return;
    const added = await prepareDispatchPickedFiles({
      environmentId,
      existingCount: stagedFilesRef.current.length,
      picked,
      limitReachedTitle: gt`The attachment limit has been reached.`,
      messages: m,
    });
    if (added.length > 0) {
      setStagedFiles((current) => [...current, ...added]);
    }
  };

  const handleRemoveFile = (attachment: StagedAttachment) => {
    releaseDispatchAttachments([attachment]);
    setStagedFiles((current) => current.filter((item) => item.id !== attachment.id));
  };

  const handleDispatch = (textOverride?: string) => {
    const rawText = (textOverride ?? instructionRef.current).trim();
    const files = stagedFilesRef.current;
    if ((!rawText && files.length === 0) || !effectiveTarget || dispatching) return;
    const briefText = rawText || files.map((file) => file.name).join(", ");
    const title = deriveDispatchTitle(rawText, files);
    if (!title) return;

    if (pendingRef.current) {
      void commitPending(pendingRef.current, false);
    }

    const clientMessageId = randomUUID();
    const now = Date.now();
    const nextPending: PendingDispatch = {
      id: `pending:${clientMessageId}`,
      clientMessageId,
      targetKey: effectiveTarget.key,
      text: briefText,
      rawText,
      title,
      attachments: files,
      createdAt: new Date(now).toISOString(),
      expiresAt: now + UNDO_MS,
    };

    pendingRef.current = nextPending;
    pendingTimerRef.current = window.setTimeout(() => {
      void commitPending(nextPending, false);
    }, UNDO_MS);

    setPendingDispatch(nextPending);
    setTookState({
      id: nextPending.id,
      targetKey: nextPending.targetKey,
      title: nextPending.title,
      pending: true,
      expiresAt: nextPending.expiresAt,
      committedTarget: null,
    });
    setNowMs(now);
    setInstruction("");
    setStagedFiles([]);
    setStartError(null);
  };

  const handleReassignPending = (nextKey: string) => {
    const current = pendingRef.current;
    if (!current) return;
    const updated: PendingDispatch = { ...current, targetKey: nextKey };
    pendingRef.current = updated;
    setPendingDispatch(updated);
    setTargetKey(nextKey);
    setTookState((prev) => (prev?.id === updated.id ? { ...prev, targetKey: nextKey } : prev));
  };

  const handleUndoPending = () => {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = null;
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    setPendingDispatch(null);
    setTookState(null);
    setInstruction((draft) => (draft.trim() ? `${current.rawText}\n\n${draft}` : current.rawText));
    if (current.attachments.length > 0) {
      setStagedFiles((files) => [...current.attachments, ...files]);
    }
    setTargetKey(current.targetKey);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const navigateCommittedTarget = (target: CommittedTaskTarget) => {
    if (target.kind === "channel") {
      close();
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId, channelId: target.channelId },
      });
      return;
    }
    if (target.kind === "bot-task") {
      if (target.taskId) setActiveFocusTaskId(target.taskId);
      setSectionTab("agent-threads");
      return;
    }
    close();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: target.threadId },
    });
  };

  const handleOpenTook = async () => {
    const currentTook = tookState;
    if (!currentTook) return;
    const currentPending = pendingRef.current;
    if (currentPending && currentPending.id === currentTook.id) {
      const committed = await commitPending(currentPending, false);
      if (committed) navigateCommittedTarget(committed);
      return;
    }
    if (currentTook.committedTarget) {
      navigateCommittedTarget(currentTook.committedTarget);
    }
  };

  const runTaskAction = async (
    item: WorkspaceChannelTaskItem,
    action: OpenBotChannelTaskAction,
  ) => {
    if (!canOperateTasks || busyTaskKey !== null) return;
    if (action === "cancel") {
      const confirmed = await requestConfirmDialog(
        `${gt`Cancel task?`}\n${item.title}: ${gt`You cannot continue canceled tasks.`}`,
        { variant: "destructive" },
      );
      if (!confirmed) return;
    }
    setBusyTaskKey(item.key);
    const result = await actOnTask({
      environmentId,
      input: {
        channelId: item.channel.id,
        taskId: item.task.id,
        action,
        recipientAgentId: null,
      },
    });
    setBusyTaskKey(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update task`,
        description: formatEnvironmentQueryError(result.cause, m) ?? undefined,
      });
    }
  };

  const openTaskTarget = (item: WorkspaceTaskItem) => {
    close();
    if (item.kind === "channel") {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId, channelId: item.channel.id },
      });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: item.threadId },
    });
  };

  const pendingTarget = pendingDispatch
    ? (dispatchTargets.find((candidate) => candidate.key === pendingDispatch.targetKey) ?? null)
    : null;
  const pendingCountBoost = pendingDispatch ? 1 : 0;

  const counts = {
    all: data.items.length + pendingCountBoost,
    working: data.items.filter((item) => item.bucket === "working").length + pendingCountBoost,
    waiting: data.items.filter((item) => item.bucket === "waiting").length,
    stopped: data.items.filter((item) => item.bucket === "stopped").length,
    done: data.items.filter((item) => item.bucket === "done").length,
  };

  const needle = searchQuery.trim().toLowerCase();
  const showPendingInList =
    pendingDispatch !== null &&
    (filter === "all" || filter === "working") &&
    (!needle ||
      `${pendingDispatch.title} ${pendingTarget?.label ?? ""}`.toLowerCase().includes(needle));

  const filteredItems = data.items.filter((item) => {
    if (filter !== "all" && item.bucket !== filter) return false;
    if (!needle) return true;
    const channelText =
      item.kind === "channel" ? `#${item.channel.name} ${item.channel.title}` : "";
    const haystack =
      `${item.title} ${item.ownerName ?? ""} ${channelText} ${item.error ?? ""}`.toLowerCase();
    return haystack.includes(needle);
  });

  const canDispatch =
    !dispatching &&
    effectiveTarget !== null &&
    !speech.preparing &&
    (instruction.trim().length > 0 || stagedFiles.length > 0 || speech.blocksSubmission);

  return (
    <section className="space-y-4">
      {showLabel ? <h3 className="text-sm font-semibold">{environment.label}</h3> : null}

      <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2.5">
        <Button
          type="button"
          size="xs"
          variant={sectionTab === "live" ? "secondary" : "ghost"}
          onClick={() => setSectionTab("live")}
        >
          <T>Live &amp; channel tasks</T>
          <Badge size="sm" variant="outline">
            {counts.all}
          </Badge>
        </Button>
        <Button
          type="button"
          size="xs"
          variant={sectionTab === "agent-threads" ? "secondary" : "ghost"}
          onClick={() => setSectionTab("agent-threads")}
        >
          <T>Agent task threads</T>
          <Badge size="sm" variant="outline">
            {agentTaskCount}
          </Badge>
        </Button>
      </div>

      {sectionTab === "agent-threads" ? (
        <AgentTasksPanel
          environmentId={environmentId}
          bots={data.bots}
          showHeading={false}
          focusTaskId={activeFocusTaskId ?? focusTaskId}
          onClose={close}
        />
      ) : (
        <>
          <form
            className={cn(
              "grid gap-3 rounded-xl border bg-card p-3.5 transition-colors",
              isDragOver && "border-primary/70 ring-2 ring-primary/25",
            )}
            onDragEnter={(event) => {
              if (dispatching || !event.dataTransfer.types.includes("Files")) return;
              dragDepthRef.current += 1;
              setIsDragOver(true);
            }}
            onDragOver={(event) => {
              if (dispatching) return;
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDragLeave={(event) => {
              if (dispatching || !event.dataTransfer.types.includes("Files")) return;
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) setIsDragOver(false);
            }}
            onDrop={(event) => {
              dragDepthRef.current = 0;
              setIsDragOver(false);
              if (dispatching || event.dataTransfer.files.length === 0) return;
              event.preventDefault();
              void handleAttachFiles(Array.from(event.dataTransfer.files));
            }}
            onSubmit={(event) => {
              event.preventDefault();
              speech.submitAfterDictation((text) => handleDispatch(text));
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={promptId}>
                <T>Dispatch a new task</T>
              </Label>
              {dispatchTargets.length > 0 && effectiveTarget ? (
                <div className="min-w-44">
                  <Select
                    value={effectiveTarget.key}
                    onValueChange={(value) => {
                      if (value) setTargetKey(value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Target bot or channel`}>
                      <SelectValue>{(value: string) => targetLabelOf(value)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      {dispatchTargets.map((target) => (
                        <SelectItem key={target.key} value={target.key}>
                          <span className="inline-flex items-center gap-1.5">
                            {target.kind === "channel" ? (
                              <HashIcon className="size-3.5 text-muted-foreground" aria-hidden />
                            ) : (
                              <BotIcon className="size-3.5 text-muted-foreground" aria-hidden />
                            )}
                            <span>{target.label}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
            </div>

            {startError ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
              >
                <span className="min-w-0 flex-1 wrap-anywhere">{startError}</span>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Dismiss error`}
                  onClick={() => setStartError(null)}
                >
                  <XIcon className="size-3" aria-hidden />
                </Button>
              </div>
            ) : null}

            <StagedAttachmentList
              environmentId={environmentId}
              attachments={stagedFiles}
              disabled={dispatching}
              onRemove={handleRemoveFile}
            />

            <div className="relative">
              {speech.state.phase === "recording" || speech.state.phase === "transcribing" ? (
                <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-1 flex justify-center">
                  <ComposerDictationLevelPill ownerKey={speechOwnerKey} live={recording} />
                </div>
              ) : null}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex items-end gap-1.5 sm:min-w-0 sm:flex-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    aria-label={gt`Files to attach`}
                    onChange={(event) => {
                      const picked = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      void handleAttachFiles(picked);
                    }}
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={dispatching || effectiveTarget === null}
                    aria-label={gt`Attach files`}
                    title={gt`Attach files`}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <PaperclipIcon aria-hidden />
                  </Button>
                  <div className="min-w-0 flex-1">
                    <Textarea
                      ref={textareaRef}
                      id={promptId}
                      rows={2}
                      value={instruction}
                      disabled={dispatching || effectiveTarget === null || speech.freezesEditor}
                      placeholder={
                        effectiveTarget
                          ? gt`Ask ${{ target: effectiveTarget.label }} to run a task…`
                          : gt`Create a bot or channel to dispatch tasks…`
                      }
                      onPaste={(event) => {
                        const files = Array.from(event.clipboardData.files);
                        if (files.length === 0) return;
                        event.preventDefault();
                        void handleAttachFiles(files);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                          event.preventDefault();
                          speech.submitAfterDictation((text) => handleDispatch(text));
                        }
                      }}
                      onChange={(event) => setInstruction(event.target.value)}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  {speech.available || speech.state.phase !== "idle" ? (
                    <ComposerSpeechControls
                      size="compact"
                      state={speech.state}
                      shortcutLabel={dictationShortcutLabel}
                      disabled={dispatching || effectiveTarget === null}
                      onStart={() => void speech.start()}
                      onPrewarm={speech.prewarm}
                      onStop={() => void speech.stop()}
                      onCancel={speech.cancel}
                      onSkipPostProcessing={speech.skipPostProcessing}
                    />
                  ) : null}
                  <Button type="submit" size="sm" disabled={!canDispatch}>
                    <SendIcon className="size-3.5" aria-hidden />
                    {dispatching ? <T>Dispatching…</T> : <T>Dispatch</T>}
                  </Button>
                </div>
              </div>
            </div>

            <VoiceInputSetup
              environmentId={speech.transcriptionEnvironmentId}
              open={speech.setup.open}
              step={speech.setup.step}
              status={speech.status}
              model={speech.setup.model}
              language={speech.setup.language}
              downloading={speech.setup.downloading}
              error={speech.setup.error}
              onOpenChange={speech.setup.setOpen}
              onRetryCatalog={speech.setup.retryCatalog}
              onDownload={() => void speech.setup.download()}
              onCancelDownload={() => void speech.setup.cancelDownload()}
              onStartRecording={() => void speech.setup.startRecording()}
            />
          </form>

          {tookState ? (
            <TaskTookLine
              environmentId={environmentId}
              bots={data.bots}
              targets={dispatchTargets}
              took={tookState}
              nowMs={nowMs}
              onReassign={handleReassignPending}
              onUndo={handleUndoPending}
              onOpen={() => void handleOpenTook()}
              onDismiss={() => setTookState(null)}
            />
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: gt`All`, count: counts.all },
                  { id: "working", label: gt`Working`, count: counts.working },
                  { id: "waiting", label: gt`Waiting`, count: counts.waiting },
                  { id: "stopped", label: gt`Stopped`, count: counts.stopped },
                  { id: "done", label: gt`Done`, count: counts.done },
                ] as const
              ).map((pill) => (
                <Button
                  key={pill.id}
                  type="button"
                  size="xs-pill"
                  variant={filter === pill.id ? "default" : "outline"}
                  aria-pressed={filter === pill.id}
                  onClick={() => setFilter(pill.id)}
                >
                  <span>{pill.label}</span>
                  <span className="tabular-nums opacity-75">{pill.count}</span>
                </Button>
              ))}
            </div>

            <div className="w-full sm:w-64">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={searchQuery}
                  aria-label={gt`Search tasks`}
                  placeholder={gt`Search tasks…`}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
                {searchQuery.length > 0 ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost"
                      aria-label={gt`Clear search`}
                      onClick={() => setSearchQuery("")}
                    >
                      <XIcon className="size-3" aria-hidden />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
            </div>
          </div>

          {data.loading && data.items.length === 0 && !showPendingInList ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              <T>Loading tasks…</T>
            </p>
          ) : filteredItems.length === 0 && !showPendingInList ? (
            <div className="rounded-xl border border-dashed px-4 py-10 text-center">
              <p className="text-sm font-medium text-foreground">
                {data.items.length === 0 ? (
                  <T>No workspace tasks yet</T>
                ) : (
                  <T>No tasks match this filter</T>
                )}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.items.length === 0 ? (
                  <T>
                    Dispatch a task above or message any bot or channel to see live activity here.
                  </T>
                ) : (
                  <T>Try clearing your search or switching status filters.</T>
                )}
              </p>
            </div>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {showPendingInList && pendingDispatch ? (
                <li
                  key={pendingDispatch.id}
                  className="flex flex-wrap items-start justify-between gap-3 bg-primary/5 p-3"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <TaskStatusIcon status="queued" />
                      <button
                        type="button"
                        onClick={() => void handleOpenTook()}
                        className="min-w-0 flex-1 truncate text-start text-sm font-medium text-foreground underline-offset-2 hover:underline"
                      >
                        {pendingDispatch.title}
                      </button>
                      <TaskStatusBadge status="queued" />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {pendingTarget?.kind === "bot" ? (
                        <span className="inline-flex items-center gap-1.5">
                          <MemberAvatar
                            id={pendingTarget.bot.id}
                            name={pendingTarget.bot.name}
                            {...botLook(environmentId, data.bots, pendingTarget.bot.id)}
                            className="size-4 text-3xs"
                          />
                          <span className="font-medium text-foreground">
                            {pendingTarget.bot.name}
                          </span>
                        </span>
                      ) : pendingTarget?.kind === "channel" ? (
                        <span className="inline-flex items-center gap-0.5 rounded-md bg-muted/60 px-1.5 py-0.5 text-foreground">
                          <HashIcon className="size-3 text-muted-foreground" aria-hidden />
                          <span>{pendingTarget.channel.name}</span>
                        </span>
                      ) : null}
                      <span>
                        <T>Sending shortly…</T>
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button type="button" size="xs" variant="outline" onClick={handleUndoPending}>
                      <RotateCcwIcon className="size-3" aria-hidden />
                      <T>Undo</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleOpenTook()}
                    >
                      <span>
                        <T>Open</T>
                      </span>
                      <ArrowUpRightIcon className="size-3" aria-hidden />
                    </Button>
                  </div>
                </li>
              ) : null}

              {filteredItems.map((item) => {
                const busy = busyTaskKey === item.key;
                const channelTask = item.kind === "channel" ? item : null;
                const canContinue =
                  channelTask !== null &&
                  canOperateTasks &&
                  (channelTask.task.state === "paused" || channelTask.task.state === "failed");
                const canRetryNow =
                  channelTask !== null &&
                  canOperateTasks &&
                  channelTask.task.state === "waiting" &&
                  channelTask.task.retry !== undefined;
                const canStop =
                  channelTask !== null &&
                  canOperateTasks &&
                  (channelTask.task.state === "running" || channelTask.task.state === "queued");
                const canCancel =
                  channelTask !== null &&
                  canOperateTasks &&
                  (channelTask.task.state === "queued" ||
                    channelTask.task.state === "running" ||
                    channelTask.task.state === "waiting" ||
                    channelTask.task.state === "paused");

                return (
                  <li
                    key={item.key}
                    className="flex flex-wrap items-start justify-between gap-3 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <TaskStatusIcon status={item.displayStatus} />
                        <button
                          type="button"
                          onClick={() => openTaskTarget(item)}
                          className="min-w-0 flex-1 truncate text-start text-sm font-medium text-foreground underline-offset-2 hover:underline"
                        >
                          {item.title}
                        </button>
                        <TaskStatusBadge status={item.displayStatus} />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {item.ownerBot ? (
                          <span className="inline-flex items-center gap-1.5">
                            <MemberAvatar
                              id={item.ownerBot.id}
                              name={item.ownerBot.name}
                              {...botLook(environmentId, data.bots, item.ownerBot.id)}
                              className="size-4 text-3xs"
                            />
                            <span className="font-medium text-foreground">
                              {item.ownerBot.name}
                            </span>
                          </span>
                        ) : item.ownerName ? (
                          <span>{item.ownerName}</span>
                        ) : null}
                        {item.kind === "channel" ? (
                          <span className="inline-flex items-center gap-0.5 rounded-md bg-muted/60 px-1.5 py-0.5 text-foreground">
                            <HashIcon className="size-3 text-muted-foreground" aria-hidden />
                            <span>{item.channel.name}</span>
                          </span>
                        ) : (
                          <span>
                            <T>Direct message</T>
                          </span>
                        )}
                        {item.retryAttempt !== null && item.retryLimit !== null ? (
                          <span className="tabular-nums">
                            <T>
                              Retry <Var>{item.retryAttempt}</Var>/<Var>{item.retryLimit}</Var>
                            </T>
                          </span>
                        ) : null}
                        {item.updatedAt ? (
                          <>
                            <span aria-hidden>·</span>
                            <span>{formatRelativeTimeLabel(item.updatedAt, m)}</span>
                          </>
                        ) : null}
                      </div>

                      {item.error ? (
                        <p className="line-clamp-2 text-xs text-destructive wrap-anywhere">
                          {item.error}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {canContinue && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "resume")}
                        >
                          <PlayIcon className="size-3" aria-hidden />
                          <T>Continue</T>
                        </Button>
                      ) : null}
                      {canRetryNow && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "retry-now")}
                        >
                          <RotateCwIcon className="size-3" aria-hidden />
                          <T>Retry</T>
                        </Button>
                      ) : null}
                      {canStop && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "stop")}
                        >
                          <SquareIcon className="size-3" aria-hidden />
                          <T>Stop</T>
                        </Button>
                      ) : null}
                      {canCancel && channelTask ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive-outline"
                          disabled={busy}
                          onClick={() => void runTaskAction(channelTask, "cancel")}
                        >
                          <XIcon className="size-3" aria-hidden />
                          <T>Cancel</T>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => openTaskTarget(item)}
                      >
                        <span>
                          <T>Open</T>
                        </span>
                        <ArrowUpRightIcon className="size-3" aria-hidden />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export default function BotTasksPage({
  environments,
  close,
  initialTab,
  focusTaskId = null,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
  readonly initialTab?: "live" | "agent-threads" | undefined;
  readonly focusTaskId?: string | null | undefined;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <ListTodoIcon className="size-4" aria-hidden />
              <T>Tasks</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>Dispatch tasks and triage live work across all bots and channels.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <EnvironmentTasksPanel
                key={environment.environmentId}
                environment={environment}
                showLabel={environments.length > 1}
                close={close}
                initialTab={initialTab}
                focusTaskId={focusTaskId}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
