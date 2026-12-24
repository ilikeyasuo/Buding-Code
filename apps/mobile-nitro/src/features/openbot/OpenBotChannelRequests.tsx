import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { AgentRequestCard } from "../thread/AgentRequestCards.tsx";
import { PendingApprovalCard, PendingUserInputCard } from "../thread/RequestCards.tsx";

import { BrowserTakeoverCard } from "../browser/BrowserTakeoverCard.tsx";
import { BotEmailConfirmCard } from "./BotEmailConfirmCard.tsx";
import { BotAskUiCard } from "./BotAskUiCard.tsx";
import { BotMobileBridgeCard } from "./BotMobileBridgeCard.tsx";
import { BotNearSignCard } from "./BotNearSignCard.tsx";
import { BotVaultApprovalCard } from "./BotVaultApprovalCard.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Member = Pick<OpenBotBot, "id" | "name">;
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
  // Read only shells until a request needs its conversation. One card shows at a time.
  const pending = useMemo(
    () =>
      Atom.make((get) => {
        for (const { agentId, threadId } of threads) {
          const ref = { environmentId, threadId: ThreadId.make(threadId) };
          const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
          if (shell?.hasPendingApprovals || shell?.hasPendingUserInput) return { agentId, ref };
        }
        return null;
      }),
    [environmentId, threads],
  );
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
  const theme = useTheme();
  const canOperate = useAtomValue(
    serverEnvironment.actOnOpenBotChannelTask.permissionAtom(environmentId),
  );
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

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
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.actOnOpenBotChannelTask,
      {
        environmentId,
        input: {
          channelId: task.channelId,
          taskId: task.id,
          action,
          recipientAgentId: null,
          revision: task.revision,
        },
      },
      { reportFailure: false },
    );
    setBusyTaskId(null);
    reportOpenBotFailure(
      action === "retry-now"
        ? m(msg("Could not retry the task right now."))
        : action === "pause-retry"
          ? m(msg("Could not pause automatic retries."))
          : m(msg("Could not cancel the task.")),
      result,
      m,
    );
  };

  return (
    <View layout={{ gap: 8, paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 8 }}>
      {retryingTasks.map((task) => {
        const { retry } = task;
        const ownerName = ownerNameOf(task.ownerAgentId);
        const countdown = formatRetryCountdown(retry.at, now);
        const busy = busyTaskId !== null;
        return (
          <View
            key={task.id}
            layout={{
              gap: 6,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 8,
              paddingBottom: 8,
              borderWidth: 1,
            }}
            style={{
              background: theme.card,
              borderColor: theme.border,
              cornerRadius: 12,
            }}
          >
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                {ownerName}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg`Attempt ${{ attempt: retry.attempt }} / ${{ limit: retry.limit }}`)}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg`Retrying in ${{ time: countdown }}`)}
              </Text>
              {retry.fallback === "backup" ? (
                <Text fontSize={12} color={theme.secondary}>
                  {m(msg("Backup model"))}
                </Text>
              ) : retry.fallback === "lead" ? (
                <Text fontSize={12} color={theme.secondary}>
                  {m(msg("Channel lead"))}
                </Text>
              ) : null}
            </View>
            {(() => {
              const instructionText = task.instruction
                ? channelTaskInlineInstruction(task.instruction, task.ownerAgentId, ownerName)
                : "";
              return instructionText ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                  {instructionText}
                </Text>
              ) : null;
            })()}
            {task.error ? (
              <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                {task.error}
              </Text>
            ) : null}
            {canOperate ? (
              <View
                layout={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  justifyContent: "flex-end",
                  gap: 6,
                }}
              >
                <Button
                  compact
                  tone="primary"
                  label={m(msg("Retry now"))}
                  disabled={busy}
                  onPress={() => void runRetryAction(task, "retry-now")}
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Pause"))}
                  disabled={busy}
                  onPress={() => void runRetryAction(task, "pause-retry")}
                />
                <Button
                  compact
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
  const theme = useTheme();
  const canOperate = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(props.threadRef));
  const items = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(props.threadRef));
  // OpenBot asks for a secret in the channel; T3's request_secret card is its equivalent.
  const secret = items.findLast(
    (entry) => entry.item.type === "secret_request" && entry.item.secretStatus === "pending",
  );
  const approval = requests?.approvals[0] ?? null;
  const question = requests?.userInputs[0] ?? null;
  if (!approval && !question && !secret) return null;
  return (
    <View layout={{ gap: 6, paddingLeft: 16, paddingRight: 16, paddingBottom: 8 }}>
      <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
        {props.bot.name}
      </Text>
      {approval ? (
        <PendingApprovalCard
          key={approval.requestId}
          threadRef={props.threadRef}
          approval={approval}
          canOperate={canOperate}
        />
      ) : question ? (
        <PendingUserInputCard
          key={question.requestId}
          threadRef={props.threadRef}
          request={question}
          canOperate={canOperate}
          onStop={null}
          composerShowsStop={false}
        />
      ) : secret ? (
        <AgentRequestCard environmentId={props.threadRef.environmentId} projectedItem={secret} />
      ) : null}
    </View>
  );
}
