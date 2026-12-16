import { useAtomValue } from "@effect/atom-react";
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
import { useState } from "react";
import { View } from "react-native";
import { useDerivedValue, useSharedValue } from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { useThreadRequests } from "../../state/use-selected-thread-requests";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { PendingUserInputCard } from "../threads/PendingUserInputCard";
import { SecretRequestCard } from "../threads/SecretRequestCard";

import { BrowserTakeoverCard } from "../browser/BrowserTakeoverCard";
import { BotVaultApprovalCard } from "./BotVaultApprovalCard";

type Member = Pick<OpenBotBot, "id" | "name" | "workspacePath">;

/** The first member asking something in its channel thread: an approval, a question or a secret. */
export function OpenBotChannelRequests(props: {
  readonly environmentId: EnvironmentId;
  readonly threads: readonly OpenBotChannelThread[];
  readonly members: readonly Member[];
}) {
  const { environmentId, threads } = props;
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
      <BrowserTakeoverCard target={{ environmentId, threads, members: props.members }} />
      <BotVaultApprovalCard environmentId={environmentId} />
      {request && member ? (
        <MemberRequest key={request.ref.threadId} threadRef={request.ref} bot={member} />
      ) : null}
    </>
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
