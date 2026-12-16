import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelThread,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useEnvironmentScope } from "../../state/server.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { useTheme } from "../../ui/theme.ts";
import { AgentRequestCard } from "../thread/AgentRequestCards.tsx";
import { PendingApprovalCard, PendingUserInputCard } from "../thread/RequestCards.tsx";

import { BrowserTakeoverCard } from "../browser/BrowserTakeoverCard.tsx";
import { BotVaultApprovalCard } from "./BotVaultApprovalCard.tsx";

type Member = Pick<OpenBotBot, "id" | "name">;

/** The first member asking something in its channel thread: an approval, a question or a secret. */
export function OpenBotChannelRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: readonly OpenBotChannelThread[];
  readonly members: readonly Member[];
}) {
  const { environmentId, threads } = props;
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
      <BrowserTakeoverCard target={{ environmentId, threads, members: props.members }} />
      <BotVaultApprovalCard environmentId={environmentId} />
      {request && member ? (
        <MemberRequest key={request.ref.threadId} threadRef={request.ref} bot={member} />
      ) : null}
    </>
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
