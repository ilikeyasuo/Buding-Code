import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotChannel,
  OpenBotChannelContextAction,
} from "@t3tools/contracts/openbotChannels";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { OpenBotContextControls } from "../chat/openbot/OpenBotContextMenuButton";
import { Button } from "../ui/button";
import { reportChannelFailure } from "./ChannelDialog";

function ContextRow(props: {
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="grid min-w-0 gap-0.5">
        <span className="text-sm font-medium">{props.title}</span>
        <p className="text-xs text-muted-foreground">{props.description}</p>
      </div>
      {props.children}
    </div>
  );
}

/** What the members remember of the channel: start over, compact, or erase it. */
export function ChannelContextActions(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly memberBots?: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
}) {
  const gt = useGT();
  const canChange = useAtomValue(
    serverEnvironment.changeOpenBotChannelContext.permissionAtom(props.environmentId),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotChannelContext, {
    reportFailure: false,
  });
  const [running, setRunning] = useState<OpenBotChannelContextAction | null>(null);
  const run = async (action: OpenBotChannelContextAction, failure: string, confirm?: string) => {
    if (!canChange) return;
    if (confirm !== undefined) {
      const confirmed =
        (await requestConfirmDialog(confirm, {
          variant: action === "delete-history" ? "destructive" : "default",
        })) ?? window.confirm(confirm);
      if (!confirmed) return;
    }
    setRunning(action);
    const result = await change({
      environmentId: props.environmentId,
      input: { channelId: props.channel.id, action },
    }).finally(() => setRunning(null));
    reportChannelFailure(failure, result);
  };
  const name = props.channel.name;

  return (
    <div className="grid gap-4 border-t pt-5">
      <ContextRow
        title={<T>New conversation</T>}
        description={<T>The members forget the earlier messages. The channel setup stays.</T>}
      >
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={gt`Start new conversation`}
          disabled={!canChange || running !== null}
          onClick={() =>
            void run(
              "new-conversation",
              gt`Could not start a new conversation.`,
              `${gt`Start a new conversation in ${{ name }}?`}\n${gt`The members forget the earlier messages of this channel. The messages stay visible above a divider. The members, instructions, memories, and routines do not change.`}`,
            )
          }
        >
          <T>Start</T>
        </Button>
      </ContextRow>
      <ContextRow
        title={<T>Compact context</T>}
        description={
          <T>The members keep a short summary of their channel session and use fewer tokens.</T>
        }
      >
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canChange || running !== null}
          onClick={() => void run("compact", gt`Could not compact the channel context.`)}
        >
          <T context="verb, compacts the context">Compact</T>
        </Button>
      </ContextRow>
      <ContextRow
        title={<T>Delete history</T>}
        description={<T>The messages go, and the members forget them. The channel setup stays.</T>}
      >
        <Button
          type="button"
          size="sm"
          variant="destructive-outline"
          aria-label={gt`Delete history`}
          disabled={!canChange || running !== null}
          onClick={() =>
            void run(
              "delete-history",
              gt`Could not delete the history.`,
              `${gt`Delete the history of ${{ name }}?`}\n${gt`All messages and files of this channel go, and the members forget them. You cannot undo this. The members, instructions, memories, routines, and tasks do not change.`}`,
            )
          }
        >
          <T>Delete</T>
        </Button>
      </ContextRow>
      {props.memberBots && props.memberBots.length > 0 ? (
        <div className="border-t pt-4">
          <OpenBotContextControls
            environmentId={props.environmentId}
            bots={props.memberBots}
            defaultAgentId={props.channel.leadAgentId ?? props.memberBots[0]?.id ?? null}
            channelId={props.channel.id}
          />
        </div>
      ) : null}
    </div>
  );
}
