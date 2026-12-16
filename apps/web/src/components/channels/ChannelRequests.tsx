import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SecretRequestItem } from "@t3tools/client-runtime/secret-request";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelThread,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { PaperclipIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { releaseDraftAttachment, startAttachmentUpload } from "../../lib/attachmentUploadQueue";
import { questionAttachmentDraftId } from "../../questionAttachments";
import { useEnvironments } from "../../state/environments";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { SecretRequestCard } from "../chat/SecretRequestCard";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { StagedAttachmentList } from "./ChannelComposer";
import { stageAttachment, type StagedAttachment } from "./channelDraftStore";

import { BrowserTakeoverCard } from "../preview/BrowserTakeoverCard";
import { BotVaultApprovalCard } from "../chat/BotVaultApprovalCard";

type Member = Pick<OpenBotBot, "id" | "name" | "workspacePath">;

export function ChannelRequests({
  environmentId,
  threads,
  members,
}: {
  readonly environmentId: EnvironmentId;
  readonly threads: readonly OpenBotChannelThread[];
  readonly members: readonly Member[];
}) {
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
  return (
    <>
      <BrowserTakeoverCard target={{ environmentId, threads, members }} />
      <BotVaultApprovalCard environmentId={environmentId} />
      {request && member ? (
        <MemberRequest key={request.ref.threadId} threadRef={request.ref} bot={member} />
      ) : null}
    </>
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
