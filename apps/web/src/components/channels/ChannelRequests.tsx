import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SecretRequestItem } from "@t3tools/client-runtime/secret-request";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotChannelRetry,
  OpenBotChannelTask,
  OpenBotChannelThread,
} from "@t3tools/contracts/openbotChannels";
import { channelTaskInlineInstruction } from "@t3tools/shared/openbotChannelPresentation";
import { useParams } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useLocale, Var } from "gt-react";
import { PaperclipIcon, PauseIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { releaseDraftAttachment, startAttachmentUpload } from "../../lib/attachmentUploadQueue";
import { questionAttachmentDraftId } from "../../questionAttachments";
import { useEnvironments } from "../../state/environments";
import { useQuietThreadProjection } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { BotEmailConfirmCard } from "../chat/BotEmailConfirmCard";
import { BotAskUiCard } from "../chat/BotAskUiCard";
import { BotMobileBridgeCard } from "../chat/BotMobileBridgeCard";
import { BotNearSignCard } from "../chat/BotNearSignCard";
import { BotVaultApprovalCard } from "../chat/BotVaultApprovalCard";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { SecretRequestCard } from "../chat/SecretRequestCard";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { BrowserTakeoverCard } from "../preview/BrowserTakeoverCard";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { StagedAttachmentList } from "./ChannelComposer";
import { reportChannelFailure } from "./ChannelDialog";
import { stageAttachment, type StagedAttachment } from "./channelDraftStore";

type Member = Pick<OpenBotBot, "id" | "name" | "workspacePath">;

export function ChannelRequests({
  environmentId,
  channelId,
  tasks,
  threads,
  members,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId?: string;
  readonly tasks?: readonly OpenBotChannelTask[];
  readonly threads: readonly OpenBotChannelThread[];
  readonly members: readonly Member[];
}) {
  const routeChannelId = useParams({
    strict: false,
    select: (params) =>
      "channelId" in params && typeof params.channelId === "string" ? params.channelId : undefined,
  });
  const resolvedChannelId = channelId ?? routeChannelId;
  // Read only shells until a request needs its conversation. One card owns the keyboard at a time.
  const pending = Atom.make((get) => {
    for (const { agentId, threadId } of threads) {
      const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
      const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
      if (shell?.hasPendingApprovals || shell?.hasPendingUserInput) return { agentId, ref };
    }
    return null;
  });
  const request = useAtomValue(pending);
  const member = request && members.find((bot) => bot.id == request.agentId);
  const memberIds = members.map((bot) => bot.id);
  return (
    <>
      {tasks !== undefined ? (
        <ChannelRetryCards environmentId={environmentId} tasks={tasks} members={members} />
      ) : resolvedChannelId !== undefined ? (
        <LiveChannelRetryCards
          environmentId={environmentId}
          channelId={resolvedChannelId}
          members={members}
        />
      ) : null}
      <BrowserTakeoverCard target={{ environmentId, threads, members }} />
      <BotAskUiCard
        environmentId={environmentId}
        channelId={resolvedChannelId ?? null}
        threadIds={threads.map((thread) => thread.threadId)}
        agentIds={memberIds}
      />
      <BotVaultApprovalCard environmentId={environmentId} agentIds={memberIds} />
      <BotNearSignCard environmentId={environmentId} agentIds={memberIds} />
      <BotEmailConfirmCard environmentId={environmentId} agentIds={memberIds} />
      <BotMobileBridgeCard environmentId={environmentId} agentIds={memberIds} />
      {request && member ? (
        <MemberRequest key={request.ref.threadId} threadRef={request.ref} bot={member} />
      ) : null}
    </>
  );
}

function formatRetryAt(timestamp: number, locale: string): string {
  if (!Number.isFinite(timestamp)) return "";
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(timestamp));
}

function formatRetryCountdown(timestamp: number, now: number, locale: string): string {
  if (!Number.isFinite(timestamp)) return "";
  const seconds = Math.max(0, Math.ceil((timestamp - now) / 1000));
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "second",
    unitDisplay: "narrow",
  }).format(seconds);
}

type ScheduledRetryTask = OpenBotChannelTask & {
  readonly retry: OpenBotChannelRetry & { readonly at: number };
};

function LiveChannelRetryCards({
  environmentId,
  channelId,
  members,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly members: readonly Member[];
}) {
  const result = useAtomValue(
    serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
  );
  const page = AsyncResult.getOrElse(result, () => null);
  if (!page || page.channel.archived) return null;
  return <ChannelRetryCards environmentId={environmentId} tasks={page.tasks} members={members} />;
}

function ChannelRetryCards({
  environmentId,
  tasks,
  members,
}: {
  readonly environmentId: EnvironmentId;
  readonly tasks: readonly OpenBotChannelTask[];
  readonly members: readonly Member[];
}) {
  const retryingTasks = tasks.filter(
    (task): task is ScheduledRetryTask => task.state === "waiting" && task.retry?.at != null,
  );
  if (retryingTasks.length === 0) return null;
  return (
    <ScheduledRetryCardList environmentId={environmentId} tasks={retryingTasks} members={members} />
  );
}

function ScheduledRetryCardList({
  environmentId,
  tasks,
  members,
}: {
  readonly environmentId: EnvironmentId;
  readonly tasks: readonly ScheduledRetryTask[];
  readonly members: readonly Member[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const canOperate = useAtomValue(
    serverEnvironment.actOnOpenBotChannelTask.permissionAtom(environmentId),
  );
  const actOnTask = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, {
    reportFailure: false,
  });
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [pausingAll, setPausingAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tick every second while scheduled retries are active so countdown badges stay live.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const ownerNameOf = (agentId: string | null) =>
    agentId === null
      ? gt`A member`
      : (members.find((member) => member.id === agentId)?.name ?? agentId);

  const runRetryAction = async (task: ScheduledRetryTask, action: "retry-now" | "pause-retry") => {
    if (!canOperate || busyTaskId !== null || pausingAll) return;
    setBusyTaskId(task.id);
    const result = await actOnTask({
      environmentId,
      input: {
        channelId: task.channelId,
        taskId: task.id,
        action,
        recipientAgentId: null,
        revision: task.revision,
      },
    });
    setBusyTaskId(null);
    reportChannelFailure(
      action === "retry-now"
        ? gt`Could not retry the task right now.`
        : gt`Could not pause automatic retries.`,
      result,
    );
  };

  const pauseAllRetries = async () => {
    if (!canOperate || busyTaskId !== null || pausingAll || tasks.length === 0) return;
    setPausingAll(true);
    for (const task of tasks) {
      const result = await actOnTask({
        environmentId,
        input: {
          channelId: task.channelId,
          taskId: task.id,
          action: "pause-retry",
          recipientAgentId: null,
          revision: task.revision,
        },
      });
      if (result._tag !== "Success") {
        reportChannelFailure(gt`Could not pause automatic retries.`, result);
        break;
      }
    }
    setPausingAll(false);
  };

  return (
    <div className="mx-auto grid w-full max-w-3xl shrink-0 gap-2 px-4 py-2">
      {canOperate && tasks.length > 1 ? (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            <T>
              <Var>{tasks.length}</Var> scheduled retries
            </T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busyTaskId !== null || pausingAll}
            onClick={() => void pauseAllRetries()}
          >
            <PauseIcon aria-hidden />
            <T>Pause all retries</T>
          </Button>
        </div>
      ) : null}
      {tasks.map((task) => {
        const { retry } = task;
        const ownerName = ownerNameOf(task.ownerAgentId);
        const instructionText = task.instruction
          ? channelTaskInlineInstruction(task.instruction, task.ownerAgentId, ownerName)
          : "";
        const canControlRetry = canOperate && busyTaskId === null && !pausingAll;
        return (
          <section
            key={task.id}
            aria-label={gt`Automatic retry status for ${{ name: ownerName }}`}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2"
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold">{ownerName}</span>
                <Badge variant="warning" size="sm">
                  <RotateCwIcon aria-hidden />
                  <T>
                    Attempt <Var>{retry.attempt}</Var> / <Var>{retry.limit}</Var>
                  </T>
                </Badge>
                <Badge variant="outline" size="sm" title={formatRetryAt(retry.at, locale)}>
                  <T>
                    Retrying in <Var>{formatRetryCountdown(retry.at, now, locale)}</Var>
                  </T>
                </Badge>
                {retry.fallback === "backup" ? (
                  <Badge variant="info" size="sm">
                    <T>Backup model</T>
                  </Badge>
                ) : retry.fallback === "lead" ? (
                  <Badge variant="info" size="sm">
                    <T>Channel lead</T>
                  </Badge>
                ) : null}
              </div>
              {instructionText ? (
                <p className="truncate text-xs text-muted-foreground">{instructionText}</p>
              ) : null}
              {task.error ? (
                <p className="truncate text-xs text-muted-foreground">{task.error}</p>
              ) : null}
            </div>
            {canOperate ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={!canControlRetry}
                  onClick={() => void runRetryAction(task, "retry-now")}
                >
                  <RotateCwIcon aria-hidden />
                  <T>Retry now</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!canControlRetry}
                  onClick={() => void runRetryAction(task, "pause-retry")}
                >
                  <PauseIcon aria-hidden />
                  <T>Pause retry</T>
                </Button>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

export function MemberRequest({
  threadRef,
  bot,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly bot: Member;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const projection = useQuietThreadProjection(threadRef);
  const canRespond = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [error, setError] = useState<string | null>(null);
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const supportsQuestionAttachments =
    useEnvironments().environments.find((entry) => entry.environmentId === environmentId)
      ?.serverConfig != null;
  const scope = { environmentId, activeThreadId: threadId, supportsQuestionAttachments };
  const requests = usePendingThreadRequests({
    ...scope,
    serverProjection: projection?.projection ?? null,
    pendingRequests: projection ? derivePendingThreadRequests(projection.projection) : null,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt: (target, prompt) =>
      useComposerDraftStore.getState().setPrompt(target, prompt),
    promptRef,
    composerRef,
    setThreadError: (_id, message) => setError(message),
  });
  const { activePendingDraftAnswers, activePendingProgress: progress } = usePendingUserInputDraft({
    ...scope,
    activePendingUserInput: requests.activePendingUserInput,
  });
  const approval = requests.activePendingApproval;
  const question = progress?.activeQuestion;
  const pendingInput = requests.activePendingUserInput;
  // T3 sends what is in the question's own draft with the answer, as the chat composer does.
  const attachTarget =
    pendingInput && question
      ? questionAttachmentDraftId(environmentId, threadId, pendingInput.requestId, question.id)
      : null;
  const attachDraft = useComposerDraftStore((store) =>
    attachTarget === null ? undefined : store.draftsByThreadKey[attachTarget],
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  // OpenBot asks for a secret in the channel; T3's request_secret card is its equivalent.
  const secret = projection?.projection.visibleTurnItems.findLast(
    (entry): entry is typeof entry & { readonly item: SecretRequestItem } =>
      entry.item.type === "secret_request" && entry.item.secretStatus === "pending",
  );
  if (!approval && !question && !secret) return null;
  const disabled = !canRespond || requests.activePendingIsResponding;
  const attachments = attachDraft ? [...attachDraft.images, ...attachDraft.files] : [];
  const canAttach =
    attachTarget !== null && supportsQuestionAttachments && question?.allowCustomAnswer !== false;
  const attach = (picked: ReadonlyArray<File>) => {
    if (attachTarget === null) return;
    const staged = picked.map(stageAttachment);
    const store = useComposerDraftStore.getState();
    const images = staged.filter((attachment) => attachment.type === "image");
    const files = staged.filter((attachment) => attachment.type === "file");
    const added = new Set([
      ...(images.length > 0 ? store.addImages(attachTarget, images) : []),
      ...(files.length > 0 ? store.addFiles(attachTarget, files).addedIds : []),
    ]);
    for (const attachment of staged) {
      if (added.has(attachment.id)) {
        startAttachmentUpload({ environmentId, image: attachment, draftTarget: attachTarget });
      } else if (attachment.type === "image") {
        URL.revokeObjectURL(attachment.previewUrl);
      }
    }
    if (added.size < staged.length) {
      toastManager.add({ type: "error", title: gt`The attachment limit has been reached.` });
    }
  };
  const detach = (attachment: StagedAttachment) => {
    if (attachTarget === null) return;
    releaseDraftAttachment(attachment);
    const store = useComposerDraftStore.getState();
    if (attachment.type === "image") store.removeImage(attachTarget, attachment.id);
    else store.removeFile(attachTarget, attachment.id);
  };
  return (
    <div className="mx-auto max-h-[45vh] w-full max-w-3xl shrink-0 overflow-y-auto px-4 py-2">
      {approval ? (
        <ChildApproval
          key={approval.requestId}
          entry={{ thread: threadRef, title: bot.name, approval }}
        />
      ) : progress && question ? (
        <>
          <div className="mb-1 text-xs font-medium">{bot.name}</div>
          <ComposerPendingUserInputPanel
            pendingUserInputs={requests.pendingUserInputs}
            cwd={bot.workspacePath}
            threadRef={threadRef}
            disabled={disabled}
            respondingRequestIds={requests.respondingRequestIds}
            answers={activePendingDraftAnswers}
            questionIndex={progress.questionIndex}
            onToggleOption={requests.onSelectActivePendingUserInputOption}
            onAdvance={requests.onAdvanceActivePendingUserInput}
            onDismiss={requests.onDismissUserInput}
          />
          {canAttach ? (
            <StagedAttachmentList
              environmentId={environmentId}
              attachments={attachments}
              disabled={disabled}
              onRemove={detach}
              className="mt-2"
            />
          ) : null}
          <form
            className="mt-2 flex items-center justify-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!disabled && progress.canAdvance) requests.onAdvanceActivePendingUserInput();
            }}
          >
            {question.allowCustomAnswer !== false ? (
              <Input
                disabled={disabled}
                aria-label={gt`Type your answer`}
                placeholder={gt`Type your answer`}
                value={progress.customAnswer}
                onChange={(event) =>
                  requests.onChangeActivePendingUserInputCustomAnswer(
                    question.id,
                    event.target.value,
                  )
                }
              />
            ) : null}
            {canAttach ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  aria-label={gt`Files to attach`}
                  onChange={(event) => {
                    const picked = [...(event.target.files ?? [])];
                    event.target.value = "";
                    attach(picked);
                  }}
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={gt`Attach files`}
                  disabled={disabled}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <PaperclipIcon aria-hidden />
                </Button>
              </>
            ) : null}
            {progress.questionIndex > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={requests.onPreviousActivePendingUserInputQuestion}
              >
                {gt({ context: "button that goes to the previous question" })`Previous`}
              </Button>
            ) : null}
            <Button
              type="submit"
              size="sm"
              disabled={
                disabled ||
                !progress.canAdvance ||
                (progress.isLastQuestion && !progress.isComplete)
              }
            >
              {progress.isLastQuestion
                ? gt({ context: "verb, submits answers" })`Submit`
                : gt({ context: "button that goes to the next question" })`Next`}
            </Button>
          </form>
        </>
      ) : secret ? (
        <>
          <div className="mb-1 text-xs font-medium">{bot.name}</div>
          <SecretRequestCard
            environmentId={environmentId}
            item={secret.item}
            visibility={secret.visibility}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
