import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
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
import { useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { ChildApproval } from "../chat/ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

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
  if (!request) return null;
  const member = members.find((bot) => bot.id == request.agentId);
  return member ? (
    <MemberRequest key={request.ref.threadId} threadRef={request.ref} bot={member} />
  ) : null;
}

function MemberRequest({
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
  const scope = { environmentId, activeThreadId: threadId, supportsQuestionAttachments: false };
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
  if (!approval && !question) return null;
  const disabled = !canRespond || requests.activePendingIsResponding;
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
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
