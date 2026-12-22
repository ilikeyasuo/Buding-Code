import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { fileAttachmentTooLargeMessage } from "@t3tools/client-runtime/state/attachments";
import {
  type ChatAttachment,
  type EnvironmentId,
  MessageId,
  OPENBOT_ID_PREFIX,
  type OpenBotAgentTask,
  type OpenBotAgentTaskMessage,
  type OpenBotBot,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { type M, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  GitBranchIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SendIcon,
  SquareIcon,
  Trash2Icon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { readResizeImageAttachments } from "../../hooks/useResizeImageAttachments";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachment,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { isHeicImageFile, prepareImageForAttachment } from "../../lib/imageCompression";
import { cn } from "../../lib/utils";
import { readAloudController } from "../../speech/readAloud";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { BotAskUiCard } from "../chat/BotAskUiCard";
import { BotEmailConfirmCard } from "../chat/BotEmailConfirmCard";
import { BotMobileBridgeCard } from "../chat/BotMobileBridgeCard";
import { BotNearSignCard } from "../chat/BotNearSignCard";
import { BotVaultApprovalCard } from "../chat/BotVaultApprovalCard";
import { ComposerDictationLevelPill, ComposerSpeechControls } from "../chat/ComposerSpeechButton";
import { VoiceInputSetup } from "../chat/VoiceInputSetup";
import { classifyComposerAttachmentFile } from "../chat/composerAttachmentFiles";
import { OpenBotQueueBar } from "../chat/openbot/OpenBotQueueBar";
import { useBotDirectMessages } from "../sidebar/botDirectMessages";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { MemberAvatar } from "./ChannelAvatar";
import { StagedAttachmentList } from "./ChannelComposer";
import { MemberRequest } from "./ChannelRequests";
import { stageAttachment, type StagedAttachment } from "./channelDraftStore";

interface ThreadMessageCacheEntry {
  readonly loading: boolean;
  readonly error: string | null;
  readonly messages: readonly OpenBotAgentTaskMessage[];
}

const NULL_SHELL_ATOM = Atom.make(null);

async function deriveOpenBotWorkThreadId(threadKey: string): Promise<ThreadId | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(threadKey))
    .catch(() => null);
  if (!digest) return null;
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  return ThreadId.make(`${OPENBOT_ID_PREFIX}${hex}`);
}

async function prepareTaskPickedFiles(input: {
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

async function resolveUploadedTaskAttachments(
  environmentId: EnvironmentId,
  staged: ReadonlyArray<StagedAttachment>,
): Promise<readonly ChatAttachment[] | null> {
  if (staged.length === 0) return [];
  await awaitAttachmentUploads(staged.map((attachment) => attachment.id));
  await refreshExpiredAttachmentUploads({ environmentId, images: staged });
  return getUploadedAttachments({ environmentId, images: staged });
}

function releaseTaskAttachments(attachments: ReadonlyArray<StagedAttachment>): void {
  for (const attachment of attachments) {
    releaseDraftAttachment(attachment);
    if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
  }
}

function stateBadgeVariant(
  state: OpenBotAgentTask["state"],
  outcome: OpenBotAgentTask["outcome"],
): "info" | "warning" | "success" | "error" | "secondary" | "outline" {
  if (state === "running") return "info";
  if (state === "queued") return "warning";
  if (state === "closed") {
    if (outcome === "failed") return "error";
    if (outcome === "completed") return "success";
    return "outline";
  }
  if (outcome === "failed") return "error";
  if (outcome === "completed") return "success";
  return "secondary";
}

function stateLabel(task: OpenBotAgentTask, gt: ReturnType<typeof useGT>): string {
  switch (task.state) {
    case "queued":
      return gt`Queued`;
    case "running":
      return gt`Running`;
    case "idle":
      return gt`Idle`;
    case "closed":
      return gt`Closed`;
  }
}

function outcomeLabel(
  outcome: OpenBotAgentTask["outcome"],
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (outcome) {
    case "completed":
      return gt`Completed`;
    case "failed":
      return gt`Failed`;
    case "interrupted":
      return gt`Stopped`;
    case null:
      return null;
  }
}

function originLabel(origin: OpenBotAgentTask["origin"], gt: ReturnType<typeof useGT>): string {
  switch (origin) {
    case "user":
      return gt`User`;
    case "agent":
      return gt`Bot`;
    case "branch":
      return gt`Branch`;
  }
}

function roleLabel(role: OpenBotAgentTaskMessage["role"], gt: ReturnType<typeof useGT>): string {
  switch (role) {
    case "user":
      return gt`You`;
    case "assistant":
      return gt`Bot`;
    case "system":
      return gt`System`;
  }
}

function TaskThreadExpanded({
  environmentId,
  task,
  bot,
  canOperate,
  busy,
  threadEntry,
  replyDraft,
  branchingMessageId,
  onReplyDraftChange,
  onLoadMessages,
  onSendMessage,
  onBranchMessage,
  onMessageDeleted,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: OpenBotAgentTask;
  readonly bot: OpenBotBot | null;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly threadEntry: ThreadMessageCacheEntry | undefined;
  readonly replyDraft: string;
  readonly branchingMessageId: string | null;
  readonly onReplyDraftChange: (text: string) => void;
  readonly onLoadMessages: (task: OpenBotAgentTask, silent?: boolean) => Promise<void>;
  readonly onSendMessage: (
    task: OpenBotAgentTask,
    textOverride: string,
    stagedFiles: readonly StagedAttachment[],
  ) => Promise<boolean>;
  readonly onBranchMessage: (
    task: OpenBotAgentTask,
    message: OpenBotAgentTaskMessage,
  ) => Promise<void>;
  readonly onMessageDeleted: (taskId: string, messageId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const changeMessage = useAtomCommand(serverEnvironment.changeOpenBotMessage, {
    reportFailure: false,
  });

  const [derivedWorkThreadId, setDerivedWorkThreadId] = useState<ThreadId | null>(null);
  const [stagedFiles, setStagedFiles] = useState<readonly StagedAttachment[]>([]);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  const [locallyDeletedIds, setLocallyDeletedIds] = useState<readonly string[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const draftRef = useRef(replyDraft);
  const stagedFilesRef = useRef<readonly StagedAttachment[]>(stagedFiles);
  const lastSyncedSignatureRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest draft and staged files refs synchronized for dictation callbacks and unmount cleanup.
  useEffect(() => {
    draftRef.current = replyDraft;
    stagedFilesRef.current = stagedFiles;
  }, [replyDraft, stagedFiles]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release unsent staged attachments when collapsing or unmounting the task thread.
  useEffect(() => {
    return () => {
      if (stagedFilesRef.current.length > 0) {
        releaseTaskAttachments(stagedFilesRef.current);
      }
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Derive the server's hashed work thread ID for live approval and message-state lookup.
  useEffect(() => {
    let active = true;
    void deriveOpenBotWorkThreadId(task.threadId).then((derived) => {
      if (active) setDerivedWorkThreadId(derived);
    });
    return () => {
      active = false;
    };
  }, [task.threadId]);

  const directThreadRef = scopeThreadRef(environmentId, ThreadId.make(task.threadId));
  const derivedThreadRef = derivedWorkThreadId
    ? scopeThreadRef(environmentId, derivedWorkThreadId)
    : null;
  const directShell = useAtomValue(environmentThreadShells.quietThreadShellAtom(directThreadRef));
  const derivedShell = useAtomValue(
    derivedThreadRef
      ? environmentThreadShells.quietThreadShellAtom(derivedThreadRef)
      : NULL_SHELL_ATOM,
  );
  const resolvedThreadRef = derivedShell ? derivedThreadRef : directShell ? directThreadRef : null;
  const resolvedThreadId = resolvedThreadRef?.threadId ?? ThreadId.make(task.threadId);

  const messageStateResult = useAtomValue(
    serverEnvironment.openbotMessageState({
      environmentId,
      input: { botId: task.agentId, threadId: resolvedThreadId },
    }),
  );
  const deletedMessageIds = new Set<string>([
    ...(AsyncResult.getOrElse(messageStateResult, () => null)?.deletedMessageIds ?? []),
    ...locallyDeletedIds,
  ]);

  const syncLiveMessages = useEffectEvent((signature: string) => {
    if (lastSyncedSignatureRef.current === null) {
      lastSyncedSignatureRef.current = signature;
      return;
    }
    if (lastSyncedSignatureRef.current === signature) return;
    lastSyncedSignatureRef.current = signature;
    void onLoadMessages(task, true);
  });

  const liveSignature = `${task.updatedAt}|${task.state}|${task.activeTurnId ?? ""}|${task.progress ?? ""}|${task.queuedCount}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Live-sync expanded task thread messages whenever the subscribed task snapshot streams updates.
  useEffect(() => {
    syncLiveMessages(liveSignature);
  }, [liveSignature]);

  const speechOwnerKey = JSON.stringify(["openbot-agent-task-reply", environmentId, task.id]);
  const speech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: speechOwnerKey,
    projectId: bot?.projectId ?? null,
    projectName: bot?.name ?? null,
    disabled: !canOperate || busy,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => {
      const el = textareaRef.current;
      const text = draftRef.current;
      return {
        text,
        selection: el
          ? { start: el.selectionStart ?? text.length, end: el.selectionEnd ?? text.length }
          : { start: text.length, end: text.length },
      };
    },
    commitDraft: (nextText, selection) => {
      draftRef.current = nextText;
      onReplyDraftChange(nextText);
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        const start = Math.min(selection.start, nextText.length);
        const end = Math.min(selection.end, nextText.length);
        el.setSelectionRange(start, end);
      });
    },
  });

  const recording = speech.state.phase === "recording";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop active read-aloud playback when user starts dictating into a task thread.
  useEffect(() => {
    if (recording) readAloudController.stop();
  }, [recording]);

  const visibleMessages = (threadEntry?.messages ?? []).filter(
    (message) => !deletedMessageIds.has(message.id),
  );
  const lastMessageId = visibleMessages.at(-1)?.id ?? "";
  const lastMessageLength = visibleMessages.at(-1)?.text.length ?? 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the message scroll pinned to the bottom during live streaming when already near bottom.
  useEffect(() => {
    const el = listRef.current;
    if (!el || (!lastMessageId && lastMessageLength === 0)) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [lastMessageId, lastMessageLength]);

  const handleAttachFiles = async (picked: ReadonlyArray<File>) => {
    if (!canOperate || busy) return;
    const added = await prepareTaskPickedFiles({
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
    releaseTaskAttachments([attachment]);
    setStagedFiles((current) => current.filter((item) => item.id !== attachment.id));
  };

  const submitReply = async (textFromSpeech?: string) => {
    const rawText = textFromSpeech ?? draftRef.current;
    const files = stagedFilesRef.current;
    if (!canOperate || busy || (!rawText.trim() && files.length === 0)) return;
    const sent = await onSendMessage(task, rawText, files);
    if (sent && files.length > 0) {
      releaseTaskAttachments(files);
      setStagedFiles([]);
    }
  };

  const handleDeleteMessage = async (message: OpenBotAgentTaskMessage) => {
    if (!canOperate || deletingMessageId !== null) return;
    const confirmText = `${gt`Delete this message?`}\n${gt`This removes the message for everyone in this chat. Bots can still remember it.`}`;
    const confirmed = await requestConfirmDialog(confirmText, {
      variant: "destructive",
      initialFocus: "cancel",
    });
    if (!confirmed) return;
    setDeletingMessageId(message.id);
    const result = await changeMessage({
      environmentId,
      input: {
        botId: task.agentId,
        threadId: resolvedThreadId,
        messageId: MessageId.make(message.id),
        change: { _tag: "delete" },
      },
    });
    setDeletingMessageId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not delete message`,
        description: formatEnvironmentQueryError(result.cause, m) ?? undefined,
      });
      return;
    }
    setLocallyDeletedIds((current) =>
      current.includes(message.id) ? current : [...current, message.id],
    );
    onMessageDeleted(task.id, message.id);
  };

  const isClosed = task.state === "closed";
  const isActive = task.state === "running" || task.state === "queued";
  const canSendReply =
    canOperate &&
    !busy &&
    !speech.preparing &&
    (replyDraft.trim().length > 0 || stagedFiles.length > 0 || speech.blocksSubmission);

  const taskThreadIds = derivedWorkThreadId
    ? [task.threadId, derivedWorkThreadId]
    : [task.threadId];

  return (
    <div className="space-y-3 border-t border-border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            <T>Task thread</T>
          </span>
          {task.state === "running" ? (
            <span className="inline-flex items-center gap-1 text-2xs text-info-foreground">
              <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
              <T>Live</T>
            </span>
          ) : null}
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={threadEntry?.loading}
          onClick={() => void onLoadMessages(task)}
        >
          <RefreshCwIcon className="size-3" aria-hidden />
          <T>Refresh</T>
        </Button>
      </div>

      {threadEntry?.loading && visibleMessages.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading messages…</T>
        </p>
      ) : threadEntry?.error ? (
        <p className="text-xs text-destructive">{threadEntry.error}</p>
      ) : !threadEntry || visibleMessages.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No messages yet.</T>
        </p>
      ) : (
        <ol ref={listRef} className="max-h-64 space-y-2 overflow-y-auto pr-1">
          {visibleMessages.map((message, index) => {
            const isStreamingAssistant =
              task.state === "running" &&
              message.role === "assistant" &&
              index === visibleMessages.length - 1;
            return (
              <li
                key={message.id}
                className="space-y-1.5 rounded-md border border-border/70 bg-background/80 p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2 text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <span>{roleLabel(message.role, gt)}</span>
                    {isStreamingAssistant ? (
                      <Badge size="sm" variant="info">
                        <T>Streaming</T>
                      </Badge>
                    ) : null}
                  </span>
                  <div className="flex items-center gap-1">
                    <span>{formatRelativeTimeLabel(message.createdAt, undefined, m)}</span>
                    {canOperate ? (
                      <>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={branchingMessageId !== null}
                          onClick={() => void onBranchMessage(task, message)}
                        >
                          <GitBranchIcon className="size-3" aria-hidden />
                          <T>Branch</T>
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost-destructive"
                          disabled={deletingMessageId !== null || isStreamingAssistant}
                          aria-label={gt`Delete message`}
                          title={gt`Delete message`}
                          onClick={() => void handleDeleteMessage(message)}
                        >
                          <Trash2Icon className="size-3" aria-hidden />
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
                {message.role === "user" ? (
                  <p className="whitespace-pre-wrap text-foreground/90 wrap-anywhere">
                    {message.text}
                  </p>
                ) : (
                  <div className="min-w-0 text-xs text-foreground/90">
                    <ChatMarkdown
                      text={message.text}
                      cwd={bot?.workspacePath}
                      environmentId={environmentId}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {bot ? (
        <div className="space-y-2">
          {resolvedThreadRef ? <MemberRequest threadRef={resolvedThreadRef} bot={bot} /> : null}
          <BotAskUiCard
            environmentId={environmentId}
            channelId={null}
            threadIds={taskThreadIds}
            agentIds={[task.agentId]}
          />
          <BotVaultApprovalCard environmentId={environmentId} agentIds={[task.agentId]} />
          <BotNearSignCard environmentId={environmentId} agentIds={[task.agentId]} />
          <BotEmailConfirmCard environmentId={environmentId} agentIds={[task.agentId]} />
          <BotMobileBridgeCard environmentId={environmentId} agentIds={[task.agentId]} />
        </div>
      ) : null}

      {isActive || task.queuedCount > 0 ? (
        <OpenBotQueueBar
          environmentId={environmentId}
          bots={bot ? [bot] : [{ id: task.agentId, name: task.agentId }]}
          defaultAgentId={task.agentId}
        />
      ) : null}

      {canOperate ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            speech.submitAfterDictation((text) => void submitReply(text));
          }}
        >
          <StagedAttachmentList
            environmentId={environmentId}
            attachments={stagedFiles}
            disabled={busy}
            onRemove={handleRemoveFile}
          />
          <div className="relative">
            {speech.state.phase === "recording" || speech.state.phase === "transcribing" ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-1 flex justify-center">
                <ComposerDictationLevelPill ownerKey={speechOwnerKey} live={recording} />
              </div>
            ) : null}
            <div className="flex items-end gap-1.5">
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
                disabled={busy}
                aria-label={gt`Attach files`}
                title={gt`Attach files`}
                onClick={() => fileInputRef.current?.click()}
              >
                <PaperclipIcon aria-hidden />
              </Button>
              <div className="min-w-0 flex-1">
                <Textarea
                  ref={textareaRef}
                  rows={2}
                  disabled={busy || speech.freezesEditor}
                  aria-label={gt`Send follow-up message`}
                  placeholder={
                    isClosed
                      ? gt`Send a message to reopen this task thread…`
                      : gt`Send a follow-up to this task thread…`
                  }
                  value={replyDraft}
                  onChange={(event) => onReplyDraftChange(event.target.value)}
                  onPaste={(event) => {
                    const files = Array.from(event.clipboardData.files);
                    if (files.length === 0) return;
                    event.preventDefault();
                    void handleAttachFiles(files);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      speech.submitAfterDictation((text) => void submitReply(text));
                    }
                  }}
                />
              </div>
              {speech.available || speech.state.phase !== "idle" ? (
                <ComposerSpeechControls
                  size="compact"
                  state={speech.state}
                  disabled={busy}
                  onStart={() => void speech.start()}
                  onPrewarm={speech.prewarm}
                  onStop={() => void speech.stop()}
                  onCancel={speech.cancel}
                  onSkipPostProcessing={speech.skipPostProcessing}
                />
              ) : null}
              <Button type="submit" size="sm" disabled={!canSendReply}>
                <SendIcon className="size-3.5" aria-hidden />
                <T>Send</T>
              </Button>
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
      ) : null}
    </div>
  );
}

export function AgentTasksPanel({
  environmentId,
  bots,
  showHeading = true,
  focusTaskId = null,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly showHeading?: boolean;
  readonly focusTaskId?: string | null | undefined;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { open: openBotDirect } = useBotDirectMessages();
  const botSelectId = useId();
  const titleInputId = useId();
  const briefInputId = useId();

  const snapshotResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const allThreadShells = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const canOperate = useAtomValue(
    serverEnvironment.openbotAgentTaskAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAgentTaskAction, {
    reportFailure: false,
  });

  const activeBots = bots.filter((bot) => !bot.hiddenAt);
  const botsById = new Map(bots.map((bot) => [bot.id, bot]));

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState<string>("");
  const [newTitle, setNewTitle] = useState("");
  const [newBrief, setNewBrief] = useState("");
  const [createFiles, setCreateFiles] = useState<readonly StagedAttachment[]>([]);
  const [starting, setStarting] = useState(false);

  const [busyTaskIds, setBusyTaskIds] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedTaskIds, setExpandedTaskIds] = useState<Readonly<Record<string, boolean>>>({});
  const [messagesByTask, setMessagesByTask] = useState<
    Readonly<Record<string, ThreadMessageCacheEntry>>
  >({});
  const [replyDrafts, setReplyDrafts] = useState<Readonly<Record<string, string>>>({});
  const [branchingMessageId, setBranchingMessageId] = useState<string | null>(null);
  const [renamingTaskId, setRenamingTaskId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const [showArchived, setShowArchived] = useState(false);
  const [archivedTasks, setArchivedTasks] = useState<readonly OpenBotAgentTask[]>([]);
  const [archivedNextCursor, setArchivedNextCursor] = useState<string | null>(null);
  const [archivedTotal, setArchivedTotal] = useState<number | null>(null);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [archivedLoaded, setArchivedLoaded] = useState(false);
  const [highlightedTaskId, setHighlightedTaskId] = useState<string | null>(null);

  const focusedKeyRef = useRef<string | null>(null);
  const createFileInputRef = useRef<HTMLInputElement>(null);
  const createBriefRef = useRef<HTMLTextAreaElement>(null);
  const newBriefRef = useRef(newBrief);
  const createFilesRef = useRef<readonly StagedAttachment[]>(createFiles);
  const inFlightMessageLoadsRef = useRef<Set<string>>(new Set());
  const pendingMessageReloadsRef = useRef<Map<string, OpenBotAgentTask>>(new Map());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest brief and staged create-form files accessible to dictation callbacks and unmount cleanup.
  useEffect(() => {
    newBriefRef.current = newBrief;
    createFilesRef.current = createFiles;
  }, [newBrief, createFiles]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release unsent create-form attachments on unmount.
  useEffect(() => {
    return () => {
      if (createFilesRef.current.length > 0) {
        releaseTaskAttachments(createFilesRef.current);
      }
    };
  }, []);

  const effectiveBotId =
    selectedBotId && activeBots.some((bot) => bot.id === selectedBotId)
      ? selectedBotId
      : (activeBots[0]?.id ?? "");
  const effectiveBot = botsById.get(effectiveBotId) ?? null;

  const createSpeechOwnerKey = JSON.stringify(["openbot-agent-task-create", environmentId]);
  const createSpeech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: createSpeechOwnerKey,
    projectId: effectiveBot?.projectId ?? null,
    projectName: effectiveBot?.name ?? null,
    disabled: !canOperate || starting || !showCreateForm,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => {
      const el = createBriefRef.current;
      const text = newBriefRef.current;
      return {
        text,
        selection: el
          ? { start: el.selectionStart ?? text.length, end: el.selectionEnd ?? text.length }
          : { start: text.length, end: text.length },
      };
    },
    commitDraft: (nextText, selection) => {
      newBriefRef.current = nextText;
      setNewBrief(nextText);
      window.requestAnimationFrame(() => {
        const el = createBriefRef.current;
        if (!el) return;
        const start = Math.min(selection.start, nextText.length);
        const end = Math.min(selection.end, nextText.length);
        el.setSelectionRange(start, end);
      });
    },
  });

  const createRecording = createSpeech.state.phase === "recording";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Stop active read-aloud playback when user starts dictating a new task brief.
  useEffect(() => {
    if (createRecording) readAloudController.stop();
  }, [createRecording]);

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const tasks = snapshot?.tasks ?? [];
  const archivedCount = archivedTotal ?? snapshot?.archivedCount ?? 0;

  const setTaskBusy = (taskId: string, busy: boolean) => {
    setBusyTaskIds((current) => {
      if (busy) return { ...current, [taskId]: true };
      const next = { ...current };
      delete next[taskId];
      return next;
    });
  };

  const loadThreadMessages = async (task: OpenBotAgentTask, silent = false) => {
    if (inFlightMessageLoadsRef.current.has(task.id)) {
      pendingMessageReloadsRef.current.set(task.id, task);
      return;
    }
    inFlightMessageLoadsRef.current.add(task.id);
    if (!silent) {
      setMessagesByTask((current) => ({
        ...current,
        [task.id]: {
          loading: true,
          error: null,
          messages: current[task.id]?.messages ?? [],
        },
      }));
    }
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "threadMessages",
        agentId: task.agentId,
        taskId: task.id,
      },
    });
    inFlightMessageLoadsRef.current.delete(task.id);
    if (outcome._tag === "Failure") {
      if (!silent) {
        setMessagesByTask((current) => ({
          ...current,
          [task.id]: {
            loading: false,
            error:
              formatEnvironmentQueryError(outcome.cause, m) ?? gt`Could not load task messages.`,
            messages: current[task.id]?.messages ?? [],
          },
        }));
      }
    } else {
      const messages = outcome.value._tag === "messages" ? outcome.value.messages : [];
      setMessagesByTask((current) => ({
        ...current,
        [task.id]: {
          loading: false,
          error: null,
          messages,
        },
      }));
    }
    const queuedReload = pendingMessageReloadsRef.current.get(task.id);
    if (queuedReload) {
      pendingMessageReloadsRef.current.delete(task.id);
      void loadThreadMessages(queuedReload, true);
    }
  };

  const toggleExpandTask = (task: OpenBotAgentTask) => {
    const nextExpanded = !expandedTaskIds[task.id];
    setExpandedTaskIds((current) => ({ ...current, [task.id]: nextExpanded }));
    if (nextExpanded) {
      void loadThreadMessages(task);
    }
  };

  const handleCreateAttachFiles = async (picked: ReadonlyArray<File>) => {
    if (!canOperate || starting) return;
    const added = await prepareTaskPickedFiles({
      environmentId,
      existingCount: createFilesRef.current.length,
      picked,
      limitReachedTitle: gt`The attachment limit has been reached.`,
      messages: m,
    });
    if (added.length > 0) {
      setCreateFiles((current) => [...current, ...added]);
    }
  };

  const handleRemoveCreateFile = (attachment: StagedAttachment) => {
    releaseTaskAttachments([attachment]);
    setCreateFiles((current) => current.filter((item) => item.id !== attachment.id));
  };

  const handleStartTask = async (briefOverride?: string) => {
    if (!canOperate || starting) return;
    const title = newTitle.trim();
    const rawBrief = (briefOverride ?? newBriefRef.current).trim();
    const files = createFilesRef.current;
    const brief = rawBrief || files.map((file) => file.name).join(", ");
    if (!effectiveBotId || !brief) return;
    setStarting(true);
    const uploadedAttachments = await resolveUploadedTaskAttachments(environmentId, files);
    if (uploadedAttachments === null) {
      setStarting(false);
      toastManager.add({
        type: "error",
        title: gt`Some files did not upload. Remove them or try again.`,
      });
      return;
    }
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "start",
        agentId: effectiveBotId,
        ...(title ? { title } : {}),
        brief,
        origin: "user",
        ...(uploadedAttachments.length > 0 ? { attachments: [...uploadedAttachments] } : {}),
      },
    });
    setStarting(false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not start task thread`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    releaseTaskAttachments(files);
    setCreateFiles([]);
    setNewTitle("");
    setNewBrief("");
    setShowCreateForm(false);
    toastManager.add({
      type: "success",
      title: gt`Task thread started`,
    });
  };

  const handleSendMessage = async (
    task: OpenBotAgentTask,
    textOverride: string,
    stagedFiles: readonly StagedAttachment[],
  ): Promise<boolean> => {
    const trimmed = textOverride.trim();
    const text = trimmed || stagedFiles.map((file) => file.name).join(", ");
    if (!canOperate || !text || busyTaskIds[task.id]) return false;
    setTaskBusy(task.id, true);

    const uploadedAttachments = await resolveUploadedTaskAttachments(environmentId, stagedFiles);
    if (uploadedAttachments === null) {
      setTaskBusy(task.id, false);
      toastManager.add({
        type: "error",
        title: gt`Some files did not upload. Remove them or try again.`,
      });
      return false;
    }

    if (task.state === "closed") {
      const reopened = await runAction({
        environmentId,
        input: {
          _tag: "reopen",
          agentId: task.agentId,
          taskId: task.id,
        },
      });
      if (reopened._tag === "Failure") {
        setTaskBusy(task.id, false);
        toastManager.add({
          type: "error",
          title: gt`Could not reopen task thread`,
          description: formatEnvironmentQueryError(reopened.cause, m) ?? undefined,
        });
        return false;
      }
      if (archivedLoaded) {
        setArchivedTasks((current) => current.filter((item) => item.id !== task.id));
        setArchivedTotal((current) => (current !== null ? Math.max(0, current - 1) : null));
      }
    }

    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "message",
        agentId: task.agentId,
        taskId: task.id,
        text,
        ...(uploadedAttachments.length > 0 ? { attachments: [...uploadedAttachments] } : {}),
      },
    });
    setTaskBusy(task.id, false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not send message`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return false;
    }
    setReplyDrafts((current) => ({ ...current, [task.id]: "" }));
    await loadThreadMessages(task);
    return true;
  };

  const handleLifecycleAction = async (
    task: OpenBotAgentTask,
    action: "stop" | "close" | "reopen",
  ) => {
    if (!canOperate || busyTaskIds[task.id]) return;
    if (action === "close" && (task.state === "running" || task.state === "queued")) {
      const confirmPromise = requestConfirmDialog(
        `${gt`Close active task?`}\n${gt`"${{ title: task.title }}" is still active. Closing it will stop the current run.`}`,
        { variant: "destructive", initialFocus: "cancel" },
      );
      if (confirmPromise !== undefined && !(await confirmPromise)) return;
    }
    setTaskBusy(task.id, true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: action,
        agentId: task.agentId,
        taskId: task.id,
      },
    });
    setTaskBusy(task.id, false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not update task thread`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    if (action === "reopen" && archivedLoaded) {
      setArchivedTasks((current) => current.filter((item) => item.id !== task.id));
      setArchivedTotal((current) => (current !== null ? Math.max(0, current - 1) : null));
    }
    if (action === "close" && archivedLoaded && outcome.value._tag === "task") {
      const closedTask = outcome.value.task;
      setArchivedTasks((current) => [
        closedTask,
        ...current.filter((item) => item.id !== closedTask.id),
      ]);
      setArchivedTotal((current) => (current !== null ? current + 1 : null));
    }
  };

  const handleBeginRename = (task: OpenBotAgentTask) => {
    setRenamingTaskId(task.id);
    setRenameDraft(task.title);
  };

  const handleSubmitRename = async (task: OpenBotAgentTask) => {
    const trimmed = renameDraft.trim();
    if (!canOperate || !trimmed || busyTaskIds[task.id]) return;
    if (trimmed === task.title) {
      setRenamingTaskId(null);
      return;
    }
    setTaskBusy(task.id, true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "rename",
        agentId: task.agentId,
        taskId: task.id,
        title: trimmed,
      },
    });
    setTaskBusy(task.id, false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not rename task`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    if (outcome.value._tag === "task") {
      const renamed = outcome.value.task;
      setArchivedTasks((current) =>
        current.map((item) => (item.id === renamed.id ? renamed : item)),
      );
    }
    setRenamingTaskId(null);
    toastManager.add({
      type: "success",
      title: gt`Task renamed`,
    });
  };

  const handleDeleteTask = async (task: OpenBotAgentTask) => {
    if (!canOperate || busyTaskIds[task.id]) return;
    const confirmText = `${gt`Delete task "${{ title: task.title }}"?`}\n${gt`This permanently removes the task thread and its messages.`}`;
    const confirmed = await requestConfirmDialog(confirmText, {
      variant: "destructive",
      initialFocus: "cancel",
    });
    if (!confirmed) return;
    setTaskBusy(task.id, true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "delete",
        agentId: task.agentId,
        taskId: task.id,
      },
    });
    setTaskBusy(task.id, false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not delete task`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    setExpandedTaskIds((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    setMessagesByTask((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    setReplyDrafts((current) => {
      const next = { ...current };
      delete next[task.id];
      return next;
    });
    if (renamingTaskId === task.id) setRenamingTaskId(null);
    if (task.state === "closed" && archivedLoaded) {
      setArchivedTasks((current) => current.filter((item) => item.id !== task.id));
      setArchivedTotal((current) => (current !== null ? Math.max(0, current - 1) : null));
    }
    toastManager.add({
      type: "info",
      title: gt`Task deleted`,
    });
  };

  const handleOpenInChat = async (task: OpenBotAgentTask) => {
    if (task.state === "closed" && canOperate) {
      setTaskBusy(task.id, true);
      const reopened = await runAction({
        environmentId,
        input: {
          _tag: "reopen",
          agentId: task.agentId,
          taskId: task.id,
        },
      });
      setTaskBusy(task.id, false);
      if (reopened._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not reopen task thread`,
          description: formatEnvironmentQueryError(reopened.cause, m) ?? undefined,
        });
        return;
      }
      if (archivedLoaded) {
        setArchivedTasks((current) => current.filter((item) => item.id !== task.id));
        setArchivedTotal((current) => (current !== null ? Math.max(0, current - 1) : null));
      }
    }

    const derivedId = await deriveOpenBotWorkThreadId(task.threadId);
    const envShells = allThreadShells.filter((shell) => shell.environmentId === environmentId);
    const derivedMatch = derivedId ? envShells.find((shell) => shell.id === derivedId) : undefined;
    const directMatch = envShells.find((shell) => shell.id === task.threadId);

    onClose?.();
    if (derivedMatch) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: derivedMatch.id },
      });
      return;
    }
    if (directMatch) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: directMatch.id },
      });
      return;
    }
    const bot = botsById.get(task.agentId);
    if (bot) {
      void openBotDirect(environmentId, bot);
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: ThreadId.make(task.threadId) },
    });
  };

  const handleBranchMessage = async (task: OpenBotAgentTask, message: OpenBotAgentTaskMessage) => {
    if (!canOperate || branchingMessageId !== null) return;
    setBranchingMessageId(message.id);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "branch",
        agentId: task.agentId,
        sourceThreadId: task.threadId,
        messageId: message.id,
        title: gt`Branch: ${{ title: task.title }}`,
      },
    });
    setBranchingMessageId(null);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not branch task thread`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Branched task thread created`,
    });
    if (outcome.value._tag === "task") {
      const branched = outcome.value.task;
      setExpandedTaskIds((current) => ({ ...current, [branched.id]: true }));
      void loadThreadMessages(branched);
    }
  };

  const handleMessageDeleted = (taskId: string, messageId: string) => {
    setMessagesByTask((current) => {
      const entry = current[taskId];
      if (!entry) return current;
      return {
        ...current,
        [taskId]: {
          ...entry,
          messages: entry.messages.filter((item) => item.id !== messageId),
        },
      };
    });
  };

  const loadArchivedPage = async (cursor: string | null, append: boolean) => {
    if (archivedLoading) return;
    setArchivedLoading(true);
    const outcome = await runAction({
      environmentId,
      input: {
        _tag: "listArchived",
        ...(cursor !== null ? { cursor } : {}),
        limit: 20,
      },
    });
    setArchivedLoading(false);
    if (outcome._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not load archived tasks`,
        description: formatEnvironmentQueryError(outcome.cause, m) ?? undefined,
      });
      return;
    }
    if (outcome.value._tag === "archivedPage") {
      const page = outcome.value;
      setArchivedLoaded(true);
      setArchivedNextCursor(page.nextCursor);
      setArchivedTotal(page.total);
      setArchivedTasks((current) => {
        if (!append) return page.tasks;
        const existing = new Set(current.map((item) => item.id));
        return [...current, ...page.tasks.filter((item) => !existing.has(item.id))];
      });
    }
  };

  const toggleArchivedSection = () => {
    const nextOpen = !showArchived;
    setShowArchived(nextOpen);
    if (nextOpen && !archivedLoaded) {
      void loadArchivedPage(null, false);
    }
  };

  const applyFocusedTask = useEffectEvent(() => {
    if (!focusTaskId) return;
    const matchedActive = tasks.find(
      (task) => task.id === focusTaskId || task.threadId === focusTaskId,
    );
    const matchedArchived = archivedTasks.find(
      (task) => task.id === focusTaskId || task.threadId === focusTaskId,
    );
    const target = matchedActive ?? matchedArchived;
    if (target) {
      if (focusedKeyRef.current === `${focusTaskId}:${target.id}`) return;
      focusedKeyRef.current = `${focusTaskId}:${target.id}`;
      setExpandedTaskIds((current) => ({ ...current, [target.id]: true }));
      setHighlightedTaskId(target.id);
      void loadThreadMessages(target);
      window.requestAnimationFrame(() => {
        document
          .getElementById(`agent-task-card-${target.id}`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      return;
    }
    if (!archivedLoaded && !archivedLoading && archivedCount > 0) {
      setShowArchived(true);
      void loadArchivedPage(null, false);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-expand, load, and scroll to the targeted agent task when opened from global search.
  useEffect(() => {
    if (!focusTaskId) return;
    if (tasks.length < 0 && archivedTasks.length < 0 && archivedLoaded) return;
    queueMicrotask(() => {
      applyFocusedTask();
    });
  }, [focusTaskId, tasks.length, archivedTasks.length, archivedLoaded]);

  const canStartTask =
    canOperate &&
    !starting &&
    !createSpeech.preparing &&
    Boolean(effectiveBotId) &&
    (newBrief.trim().length > 0 || createFiles.length > 0 || createSpeech.blocksSubmission);

  const renderTaskCard = (task: OpenBotAgentTask) => {
    const bot = botsById.get(task.agentId) ?? null;
    const busy = Boolean(busyTaskIds[task.id]);
    const expanded = Boolean(expandedTaskIds[task.id]);
    const threadEntry = messagesByTask[task.id];
    const replyDraft = replyDrafts[task.id] ?? "";
    const outcomeText = outcomeLabel(task.outcome, gt);
    const isRunningOrQueued = task.state === "running" || task.state === "queued";
    const isClosed = task.state === "closed";
    const isRenaming = renamingTaskId === task.id;

    return (
      <li
        key={task.id}
        id={`agent-task-card-${task.id}`}
        className={cn(
          "scroll-mt-4 rounded-lg border border-border bg-background/70 transition-colors",
          highlightedTaskId === task.id &&
            "border-primary/60 bg-primary/5 ring-2 ring-inset ring-primary/40",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 p-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant={stateBadgeVariant(task.state, task.outcome)}>
                {task.state === "running" ? (
                  <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
                ) : task.state === "queued" ? (
                  <ClockIcon className="size-3" aria-hidden />
                ) : task.outcome === "completed" ? (
                  <CheckCircle2Icon className="size-3" aria-hidden />
                ) : task.outcome === "failed" ? (
                  <XCircleIcon className="size-3" aria-hidden />
                ) : null}
                <span>{stateLabel(task, gt)}</span>
              </Badge>
              {outcomeText ? (
                <Badge size="sm" variant="outline">
                  {outcomeText}
                </Badge>
              ) : null}
              <Badge size="sm" variant="secondary">
                {task.origin === "branch" ? <GitBranchIcon className="size-3" aria-hidden /> : null}
                <span>{originLabel(task.origin, gt)}</span>
              </Badge>
              {task.queuedCount > 0 ? (
                <Badge size="sm" variant="warning">
                  <T>
                    <Var>{task.queuedCount}</Var> queued
                  </T>
                </Badge>
              ) : null}
            </div>

            {isRenaming ? (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSubmitRename(task);
                }}
              >
                <div className="min-w-0 flex-1">
                  <Input
                    size="sm"
                    autoFocus
                    disabled={busy}
                    aria-label={gt`Task title`}
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setRenamingTaskId(null);
                      }
                    }}
                  />
                </div>
                <Button
                  type="submit"
                  size="icon-xs"
                  variant="default"
                  disabled={busy || !renameDraft.trim()}
                  aria-label={gt`Save task name`}
                >
                  <CheckIcon className="size-3" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={busy}
                  aria-label={gt`Cancel rename`}
                  onClick={() => setRenamingTaskId(null)}
                >
                  <XIcon className="size-3" aria-hidden />
                </Button>
              </form>
            ) : (
              <div className="text-sm font-medium text-foreground wrap-anywhere">{task.title}</div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {bot ? (
                <span className="inline-flex items-center gap-1.5">
                  <MemberAvatar
                    environmentId={environmentId}
                    id={bot.id}
                    name={bot.name}
                    avatarUrl={bot.avatarUrl}
                    avatarSeed={bot.avatarSeed}
                    avatarHue={bot.avatarHue}
                    className="size-4"
                  />
                  <span>{bot.name}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <BotIcon className="size-3.5" aria-hidden />
                  <span>{task.agentId}</span>
                </span>
              )}
              {task.updatedAt ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{formatRelativeTimeLabel(task.updatedAt, undefined, m)}</span>
                </>
              ) : null}
            </div>

            {task.progress ? (
              <p className="text-xs text-muted-foreground wrap-anywhere">{task.progress}</p>
            ) : null}
            {task.error ? (
              <p className="text-xs text-destructive wrap-anywhere">{task.error}</p>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={expanded ? "secondary" : "outline"}
              onClick={() => toggleExpandTask(task)}
            >
              <MessageSquareIcon className="size-3" aria-hidden />
              <T>Messages</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void handleOpenInChat(task)}
            >
              <T>Open in chat</T>
              <ArrowUpRightIcon className="size-3" aria-hidden />
            </Button>
            {canOperate && !isRenaming ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={busy}
                aria-label={gt`Rename task`}
                title={gt`Rename`}
                onClick={() => handleBeginRename(task)}
              >
                <PencilIcon className="size-3" aria-hidden />
              </Button>
            ) : null}
            {canOperate && isRunningOrQueued ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLifecycleAction(task, "stop")}
              >
                <SquareIcon className="size-3" aria-hidden />
                <T>Stop</T>
              </Button>
            ) : null}
            {canOperate && !isClosed ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLifecycleAction(task, "close")}
              >
                <ArchiveIcon className="size-3" aria-hidden />
                <T>Close</T>
              </Button>
            ) : null}
            {canOperate && isClosed ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void handleLifecycleAction(task, "reopen")}
              >
                <RotateCcwIcon className="size-3" aria-hidden />
                <T>Reopen</T>
              </Button>
            ) : null}
            {canOperate ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-destructive"
                disabled={busy}
                aria-label={gt`Delete task`}
                title={gt`Delete`}
                onClick={() => void handleDeleteTask(task)}
              >
                <Trash2Icon className="size-3" aria-hidden />
              </Button>
            ) : null}
          </div>
        </div>

        {expanded ? (
          <TaskThreadExpanded
            environmentId={environmentId}
            task={task}
            bot={bot}
            canOperate={canOperate}
            busy={busy}
            threadEntry={threadEntry}
            replyDraft={replyDraft}
            branchingMessageId={branchingMessageId}
            onReplyDraftChange={(text) =>
              setReplyDrafts((current) => ({ ...current, [task.id]: text }))
            }
            onLoadMessages={loadThreadMessages}
            onSendMessage={handleSendMessage}
            onBranchMessage={handleBranchMessage}
            onMessageDeleted={handleMessageDeleted}
          />
        ) : null}
      </li>
    );
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {showHeading ? (
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-foreground">
              <T>Agent task threads</T>
            </h3>
            <p className="text-xs text-muted-foreground">
              <T>Isolated task threads that bots can run, branch, close, and reopen.</T>
            </p>
          </div>
        ) : (
          <div />
        )}
        {canOperate ? (
          <Button
            type="button"
            size="xs"
            variant={showCreateForm ? "secondary" : "default"}
            disabled={activeBots.length === 0}
            onClick={() => setShowCreateForm((open) => !open)}
          >
            <PlusIcon className="size-3.5" aria-hidden />
            <T>New task thread</T>
          </Button>
        ) : null}
      </div>

      {showCreateForm && canOperate ? (
        <form
          className="space-y-3 rounded-lg border border-border bg-muted/30 p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            createSpeech.submitAfterDictation((text) => void handleStartTask(text));
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={botSelectId}>
                <T>Bot</T>
              </Label>
              <Select
                value={effectiveBotId}
                onValueChange={(value) => {
                  if (value !== null) setSelectedBotId(value);
                }}
              >
                <SelectTrigger id={botSelectId} size="sm">
                  <SelectValue placeholder={gt`Select a bot`} />
                </SelectTrigger>
                <SelectPopup>
                  {activeBots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={titleInputId}>
                <T>Title</T>
              </Label>
              <Input
                id={titleInputId}
                size="sm"
                placeholder={gt`Optional short summary (auto-named if blank)`}
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </div>
          </div>

          <StagedAttachmentList
            environmentId={environmentId}
            attachments={createFiles}
            disabled={starting}
            onRemove={handleRemoveCreateFile}
          />

          <div className="relative space-y-1">
            <Label htmlFor={briefInputId}>
              <T>Brief</T>
            </Label>
            {createSpeech.state.phase === "recording" ||
            createSpeech.state.phase === "transcribing" ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-1 flex justify-center">
                <ComposerDictationLevelPill
                  ownerKey={createSpeechOwnerKey}
                  live={createRecording}
                />
              </div>
            ) : null}
            <Textarea
              ref={createBriefRef}
              id={briefInputId}
              rows={3}
              disabled={starting || createSpeech.freezesEditor}
              placeholder={gt`Describe the goal, constraints, and expected output…`}
              value={newBrief}
              onChange={(event) => setNewBrief(event.target.value)}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData.files);
                if (files.length === 0) return;
                event.preventDefault();
                void handleCreateAttachFiles(files);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  createSpeech.submitAfterDictation((text) => void handleStartTask(text));
                }
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <input
                ref={createFileInputRef}
                type="file"
                multiple
                hidden
                aria-label={gt`Files to attach`}
                onChange={(event) => {
                  const picked = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void handleCreateAttachFiles(picked);
                }}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={starting}
                aria-label={gt`Attach files`}
                title={gt`Attach files`}
                onClick={() => createFileInputRef.current?.click()}
              >
                <PaperclipIcon aria-hidden />
              </Button>
              {createSpeech.available || createSpeech.state.phase !== "idle" ? (
                <ComposerSpeechControls
                  size="compact"
                  state={createSpeech.state}
                  disabled={starting}
                  onStart={() => void createSpeech.start()}
                  onPrewarm={createSpeech.prewarm}
                  onStop={() => void createSpeech.stop()}
                  onCancel={createSpeech.cancel}
                  onSkipPostProcessing={createSpeech.skipPostProcessing}
                />
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={starting}
                onClick={() => setShowCreateForm(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button type="submit" size="xs" disabled={!canStartTask}>
                <SendIcon className="size-3" aria-hidden />
                {starting ? <T>Starting…</T> : <T>Start task</T>}
              </Button>
            </div>
          </div>
          <VoiceInputSetup
            environmentId={createSpeech.transcriptionEnvironmentId}
            open={createSpeech.setup.open}
            step={createSpeech.setup.step}
            status={createSpeech.status}
            model={createSpeech.setup.model}
            language={createSpeech.setup.language}
            downloading={createSpeech.setup.downloading}
            error={createSpeech.setup.error}
            onOpenChange={createSpeech.setup.setOpen}
            onRetryCatalog={createSpeech.setup.retryCatalog}
            onDownload={() => void createSpeech.setup.download()}
            onCancelDownload={() => void createSpeech.setup.cancelDownload()}
            onStartRecording={() => void createSpeech.setup.startRecording()}
          />
        </form>
      ) : null}

      {AsyncResult.isFailure(snapshotResult) ? (
        <p className="text-xs text-destructive">
          {formatEnvironmentQueryError(snapshotResult.cause, m) ?? gt`Could not load agent tasks.`}
        </p>
      ) : snapshot === null ? (
        <p className="text-xs text-muted-foreground">
          <T>Loading task threads…</T>
        </p>
      ) : tasks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
          <T>No active agent task threads.</T>
        </div>
      ) : (
        <ul className="space-y-2">{tasks.map(renderTaskCard)}</ul>
      )}

      {archivedCount > 0 || archivedTasks.length > 0 ? (
        <div className="space-y-2 border-t border-border pt-3">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={toggleArchivedSection}
          >
            {showArchived ? (
              <ChevronDownIcon className="size-3.5" aria-hidden />
            ) : (
              <ChevronRightIcon className="size-3.5" aria-hidden />
            )}
            <T>
              Archived task threads (<Var>{archivedCount}</Var>)
            </T>
          </button>

          {showArchived ? (
            <div className="space-y-2">
              {archivedLoading && archivedTasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Loading archived task threads…</T>
                </p>
              ) : archivedTasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No archived task threads.</T>
                </p>
              ) : (
                <ul className="space-y-2">{archivedTasks.map(renderTaskCard)}</ul>
              )}
              {archivedNextCursor !== null ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={archivedLoading}
                  onClick={() => void loadArchivedPage(archivedNextCursor, true)}
                >
                  {archivedLoading ? <T>Loading…</T> : <T>Load more</T>}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
