import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ChatAttachment,
  type OpenBotBot,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, PanelsTopLeftIcon, PlusIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { newMessageId, newThreadId } from "../../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { followDictatedBotReply } from "../../../speech/dictatedBotReply";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { threadEnvironment } from "../../../state/threads";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { popOutThread } from "../../../threadPopoutActions";
import { revealThreadPopout } from "../../../threadPopoutStore";
import { ChannelComposer } from "../../channels/ChannelComposer";
import type { ComposerPromptEditorHandle } from "../../ComposerPromptEditorTiptap";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import type { DockSeat } from "./activity";

const Thread = lazy(() => import("../../chat/EmbeddedThreadPane"));
const Channel = lazy(async () => ({
  default: (await import("../../channels/ChannelPage")).ChannelPage,
}));
type Direct = Extract<DockSeat, { kind: "bot" }>;

function NewConversation({
  bot,
  environmentId,
  started,
}: {
  readonly bot: OpenBotBot;
  readonly environmentId: Direct["environmentId"];
  readonly started: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const input = useRef<ComposerPromptEditorHandle>(null);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canSend = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const send = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [error, setError] = useState(false);
  const [threadId] = useState(newThreadId);
  const retry = useRef<{ key: string; messageId: ReturnType<typeof newMessageId> } | null>(null);
  const selection =
    bot.modelSelection == null && providers && settings
      ? resolveProjectDefaultProviderModelSelection(providers, settings, bot.projectId)
      : bot.modelSelection;
  const start = async (text: string, attachments: readonly ChatAttachment[], dictated: boolean) => {
    if (!selection || !canSend) return false;
    const key = JSON.stringify([text, attachments.map((file) => file.id)]);
    const messageId = retry.current?.key == key ? retry.current.messageId : newMessageId();
    retry.current = { key, messageId };
    const result = await send({
      environmentId,
      input: {
        threadId,
        message: { role: "user", text, messageId, attachments },
        modelSelection: selection,
        runtimeMode: bot.runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: bot.projectId,
            title: text.trim() ? text.slice(0, 100) : bot.name,
            modelSelection: selection,
            runtimeMode: bot.runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
        },
      },
    });
    setError(result._tag == "Failure");
    if (result._tag == "Failure") return false;
    if (dictated) followDictatedBotReply({ environmentId, threadId }, messageId);
    started(threadId);
    return true;
  };
  return (
    <>
      <div className="grid flex-1 place-content-center gap-1 p-4 text-center text-sm">
        <p className="font-medium">{bot.name}</p>
        <p className="text-muted-foreground">{bot.title}</p>
        {!canSend && <p>{gt`This connection cannot change threads or projects.`}</p>}
        {!selection && <p>{gt`Choose a model for this bot in Settings.`}</p>}
        {error && (
          <p className="text-destructive" role="alert">{gt`Could not send the message.`}</p>
        )}
      </div>
      {canSend && selection && (
        <ChannelComposer
          environmentId={environmentId}
          draftKey={JSON.stringify(["dock-new", environmentId, bot.id])}
          directTo={bot.name}
          inputRef={input}
          members={[]}
          lead={undefined}
          reply={null}
          onSend={start}
        />
      )}
    </>
  );
}

export default function DockChat({
  seat,
  initialThread,
  close,
}: {
  readonly seat: DockSeat;
  readonly initialThread: ThreadId | null;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const startDraft = useNewThreadHandler();
  const [threadId, setThreadId] = useState(initialThread);
  const { environmentId } = seat;
  const thread = seat.kind == "bot" ? seat.threads.find((row) => row.id == threadId) : null;
  const openFull = () => {
    close();
    if (threadId && revealThreadPopout({ environmentId, threadId })) return;
    void window.desktopBridge?.revealWindow();
    if (seat.kind == "channel") {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId, channelId: seat.channel.id },
      });
    } else if (threadId) {
      void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    } else {
      void startDraft(scopeProjectRef(environmentId, seat.bot.projectId));
    }
  };
  return (
    <>
      <header className="flex min-w-0 shrink-0 items-center gap-1 border-b p-2">
        {seat.kind == "bot" ? (
          <>
            <div className="min-w-0 flex-1">
              <Select value={threadId} onValueChange={(id) => setThreadId(id)}>
                <SelectTrigger size="xs" aria-label={gt`Threads`}>
                  <SelectValue>{thread ? thread.title : gt`New thread`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {seat.threads.slice(0, 50).map((row) => (
                    <SelectItem key={row.id} value={row.id}>
                      <span className="truncate">{row.title}</span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`New thread`}
              onClick={() => setThreadId(null)}
            >
              <PlusIcon aria-hidden />
            </Button>
            {threadId && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Open in a new window`}
                onClick={() => {
                  close();
                  popOutThread({ environmentId, threadId }, m);
                }}
              >
                <PanelsTopLeftIcon aria-hidden />
              </Button>
            )}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate px-2 text-sm font-medium">{seat.name}</span>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Open in main window`}
          onClick={openFull}
        >
          <ExternalLinkIcon aria-hidden />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={close}>
          <XIcon aria-hidden />
        </Button>
      </header>
      <Suspense
        fallback={
          <p className="p-3 text-xs" role="status">
            <T>Loading chat…</T>
          </p>
        }
      >
        {seat.kind == "channel" ? (
          <Channel environmentId={environmentId} channelId={seat.channel.id} embedded />
        ) : threadId ? (
          <Thread key={threadId} threadRef={{ environmentId, threadId }} openFull={openFull} />
        ) : (
          <NewConversation bot={seat.bot} environmentId={environmentId} started={setThreadId} />
        )}
      </Suspense>
    </>
  );
}
