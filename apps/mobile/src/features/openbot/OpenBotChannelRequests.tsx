import { useAtomValue } from "@effect/atom-react";
import type { SecretRequestItem } from "@t3tools/client-runtime/secret-request";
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { PendingUserInputCard } from "../threads/PendingUserInputCard";
import { SecretRequestCard } from "../threads/SecretRequestCard";

import { BrowserTakeoverCard } from "../browser/BrowserTakeoverCard";
import { BotEmailConfirmCard } from "./BotEmailConfirmCard";
import { BotAskUiCard } from "./BotAskUiCard";
import { BotMobileBridgeCard } from "./BotMobileBridgeCard";
import { BotNearSignCard } from "./BotNearSignCard";
import { BotVaultApprovalCard } from "./BotVaultApprovalCard";
import { reportOpenBotFailure } from "./openbotHelpers";

type Member = Pick<OpenBotBot, "id" | "name" | "workspacePath">;
type RetryingChannelTask = OpenBotChannelTask & {
  readonly retry: OpenBotChannelRetry & { readonly at: number };
};

function formatRetryCountdown(retryAt: number, now: number): string {
  const totalSeconds = Math.max(0, Math.ceil((retryAt - now) / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

/** Channel request cards: scheduled retries, browser takeovers, vault/email confirmations, and member prompts. */
export function OpenBotChannelRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId?: string;
  readonly tasks?: readonly OpenBotChannelTask[];
  readonly threads: readonly OpenBotChannelThread[];
  readonly members: readonly Member[];
}) {
  const { environmentId, channelId, tasks, threads } = props;
  // Read only shells until a request needs its conversation. One card owns the keyboard at a time.
  const pending = Atom.make((get) => {
    for (const { agentId, threadId } of threads) {
      const ref = { environmentId, threadId: ThreadId.make(threadId) };
      const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
      if (shell?.hasPendingApprovals || shell?.hasPendingUserInput) return { agentId, ref };
    }
    return null;
  });
  const request = useAtomValue(pending);
  const member = request && props.members.find((bot) => bot.id == request.agentId);
  return (
    <>
      {tasks !== undefined ? (
        <ChannelRetryCards environmentId={environmentId} tasks={tasks} members={props.members} />
      ) : channelId !== undefined ? (
        <LiveChannelRetryCards
          environmentId={environmentId}
          channelId={channelId}
          members={props.members}
        />
      ) : null}
      <BrowserTakeoverCard target={{ environmentId, threads, members: props.members }} />
      <BotAskUiCard
        environmentId={environmentId}
        channelId={channelId ?? null}
        threadIds={threads.map((thread) => thread.threadId)}
        agentIds={props.members.map((bot) => bot.id)}
      />
      <BotVaultApprovalCard environmentId={environmentId} />
      <BotNearSignCard
        environmentId={environmentId}
        agentIds={props.members.map((bot) => bot.id)}
      />
      <BotEmailConfirmCard environmentId={environmentId} />
      <BotMobileBridgeCard
        environmentId={environmentId}
        threadIds={threads.map((thread) => thread.threadId)}
        agentIds={props.members.map((bot) => bot.id)}
      />
      {request && member ? (
        <MemberRequest key={request.ref.threadId} threadRef={request.ref} bot={member} />
      ) : null}
    </>
  );
}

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
    (task): task is RetryingChannelTask => task.state === "waiting" && task.retry?.at != null,
  );
  if (retryingTasks.length === 0) return null;
  return (
    <RetryingTaskCardsList
      environmentId={environmentId}
      retryingTasks={retryingTasks}
      members={members}
    />
  );
}

function RetryingTaskCardsList({
  environmentId,
  retryingTasks,
  members,
}: {
  readonly environmentId: EnvironmentId;
  readonly retryingTasks: readonly RetryingChannelTask[];
  readonly members: readonly Member[];
}) {
  const m = useMessages();
  const canOperate = useAtomValue(
    serverEnvironment.actOnOpenBotChannelTask.permissionAtom(environmentId),
  );
  const actOnTask = useAtomCommand(serverEnvironment.actOnOpenBotChannelTask, {
    reportFailure: false,
  });
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ticks a live 1s countdown while scheduled retries are mounted.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const ownerNameOf = (agentId: string | null) =>
    agentId === null
      ? m(msg("A member"))
      : (members.find((member) => member.id === agentId)?.name ?? agentId);

  const runRetryAction = async (
    task: RetryingChannelTask,
    action: "retry-now" | "pause-retry" | "cancel",
  ) => {
    if (!canOperate || busyTaskId !== null) return;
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
    reportOpenBotFailure(
      action === "retry-now"
        ? m(msg("Could not retry the task right now."))
        : action === "pause-retry"
          ? m(msg("Could not pause automatic retries."))
          : m(msg("Could not cancel the task.")),
      result,
    );
  };

  return (
    <View className="gap-2 px-4 py-2">
      {retryingTasks.map((task) => {
        const { retry } = task;
        const ownerName = ownerNameOf(task.ownerAgentId);
        const countdown = formatRetryCountdown(retry.at, now);
        const busy = busyTaskId !== null;
        return (
          <View
            key={task.id}
            className="gap-1.5 rounded-xl border border-border-subtle bg-sheet px-3 py-2"
          >
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text className="font-t3-semibold text-xs text-foreground">{ownerName}</Text>
              <Text className="text-xs text-foreground-muted">
                {m(msg`Attempt ${{ attempt: retry.attempt }} / ${{ limit: retry.limit }}`)}
              </Text>
              <Text className="text-xs tabular-nums text-foreground-muted">
                {m(msg`Retrying in ${{ time: countdown }}`)}
              </Text>
              {retry.fallback === "backup" ? (
                <Text className="text-xs text-foreground-muted">{m(msg("Backup model"))}</Text>
              ) : retry.fallback === "lead" ? (
                <Text className="text-xs text-foreground-muted">{m(msg("Channel lead"))}</Text>
              ) : null}
            </View>
            {(() => {
              const instructionText = task.instruction
                ? channelTaskInlineInstruction(task.instruction, task.ownerAgentId, ownerName)
                : "";
              return instructionText ? (
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {instructionText}
                </Text>
              ) : null;
            })()}
            {task.error ? (
              <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                {task.error}
              </Text>
            ) : null}
            {canOperate ? (
              <View className="flex-row flex-wrap items-center justify-end gap-1.5">
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Retry now"))}
                  disabled={busy}
                  onPress={() => void runRetryAction(task, "retry-now")}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Pause"))}
                  disabled={busy}
                  onPress={() => void runRetryAction(task, "pause-retry")}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={m(msg("Cancel"))}
                  disabled={busy}
                  onPress={() => void runRetryAction(task, "cancel")}
                />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function MemberRequest(props: { readonly threadRef: ScopedThreadRef; readonly bot: Member }) {
  const { environmentId, threadId } = props.threadRef;
  const iconColor = useUniwindTheme()["--color-icon-subtle"];
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const pendingRequests = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom(props.threadRef),
  );
  const items = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(props.threadRef));
  const requests = useThreadRequests({ environmentId, id: threadId }, pendingRequests);
  const [collapsed, setCollapsed] = useState(false);
  const maxHeight = useDerivedValue(() => 420);
  const cardProgress = useSharedValue(0);
  const cardCoverage = useSharedValue(0);
  // OpenBot asks for a secret in the channel; T3's request_secret card is its equivalent.
  const secret = items.findLast(
    (entry): entry is typeof entry & { readonly item: SecretRequestItem } =>
      entry.item.type === "secret_request" && entry.item.secretStatus === "pending",
  );
  const approval = requests.activePendingApproval;
  const question = requests.activePendingUserInput;
  if (!approval && !question && !secret) return null;
  return (
    <View className="gap-1.5 px-4 pb-2">
      <Text className="font-t3-semibold text-xs text-foreground">{props.bot.name}</Text>
      {approval ? (
        <PendingApprovalCard
          environmentId={environmentId}
          canOperateThread={canOperate}
          approval={approval}
          respondingApprovalId={requests.respondingApprovalId}
          onRespond={requests.onRespondToApproval}
        />
      ) : question ? (
        <PendingUserInputCard
          environmentId={environmentId}
          threadId={threadId}
          workspaceRoot={props.bot.workspacePath}
          canOperateThread={canOperate}
          pendingUserInput={question}
          maxHeight={maxHeight}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((value) => !value)}
          cardProgress={cardProgress}
          cardCoverage={cardCoverage}
          drafts={requests.activePendingUserInputDrafts}
          answers={requests.activePendingUserInputAnswers}
          respondingUserInputId={requests.respondingUserInputId}
          onSelectOption={requests.onSelectUserInputOption}
          onChangeCustomAnswer={requests.onChangeUserInputCustomAnswer}
          onSubmit={requests.onSubmitUserInput}
          onDismiss={requests.onDismissUserInput}
        />
      ) : secret ? (
        <SecretRequestCard
          environmentId={environmentId}
          projectedItem={secret}
          iconColor={iconColor}
        />
      ) : null}
    </View>
  );
}
