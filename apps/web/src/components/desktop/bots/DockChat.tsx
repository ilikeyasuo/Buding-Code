import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ChatAttachment,
  type EnvironmentId,
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotBot,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { editOpenBotMentionDraft } from "@t3tools/shared/openbotMentionDraft";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ExternalLinkIcon,
  PanelsTopLeftIcon,
  PaperclipIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  ScanIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useComposerDraftStore } from "../../../composerDraftStore";
import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { startAttachmentUpload } from "../../../lib/attachmentUploadQueue";
import { cn, newMessageId, newThreadId } from "../../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { followDictatedBotReply } from "../../../speech/dictatedBotReply";
import { useEnvironmentSpeechInput } from "../../../speech/useEnvironmentSpeechInput";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { threadEnvironment } from "../../../state/threads";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { popOutThread } from "../../../threadPopoutActions";
import { revealThreadPopout } from "../../../threadPopoutStore";
import { ChannelComposer, stageAndUploadChannelFiles } from "../../channels/ChannelComposer";
import {
  readChannelDraft,
  stageAttachment,
  updateChannelDraft,
} from "../../channels/channelDraftStore";
import { MemberRequest } from "../../channels/ChannelRequests";
import { BotEmailConfirmCard } from "../../chat/BotEmailConfirmCard";
import { BotAskUiCard } from "../../chat/BotAskUiCard";
import { BotNearSignCard } from "../../chat/BotNearSignCard";
import { BotVaultApprovalCard } from "../../chat/BotVaultApprovalCard";
import { BotVoiceButton } from "../../chat/BotVoiceButton";
import { ComposerSpeechControls } from "../../chat/ComposerSpeechButton";
import { splitTransferredFiles } from "../../chat/workspaceFileDrop";
import type { ComposerPromptEditorHandle } from "../../ComposerPromptEditorTiptap";
import { BrowserTakeoverCard } from "../../preview/BrowserTakeoverCard";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { toastManager } from "../../ui/toast";
import type { DockSeat } from "./activity";
import { openScreenAsk } from "./screenAskStore";

const Thread = lazy(() => import("../../chat/EmbeddedThreadPane"));
const Channel = lazy(async () => ({
  default: (await import("../../channels/ChannelPage")).ChannelPage,
}));
type Direct = Extract<DockSeat, { kind: "bot" }>;

const NEW_THREAD_VALUE = "__new__";

function dockNewDraftKey(environmentId: EnvironmentId, botId: string) {
  return JSON.stringify(["dock-new", environmentId, botId]);
}

function DockInlineRequests({
  seat,
  activeThreadId,
}: {
  readonly seat: Direct;
  readonly activeThreadId: ThreadId | null;
}) {
  const { environmentId, bot, threads } = seat;
  const targetThreads = activeThreadId
    ? threads.filter((thread) => thread.id !== activeThreadId)
    : threads;
  const takeoverThreads = targetThreads.map((thread) => ({
    agentId: bot.id,
    threadId: thread.id,
  }));
  const pendingThread = targetThreads.find(
    (thread) => thread.hasPendingApprovals || thread.hasPendingUserInput,
  );
  const showGlobalBotCards = activeThreadId === null;
  if (!showGlobalBotCards && takeoverThreads.length === 0 && !pendingThread) return null;
  return (
    <div className="flex max-h-56 shrink-0 flex-col gap-2 overflow-y-auto px-2 pt-2 empty:hidden">
      {takeoverThreads.length > 0 ? (
        <BrowserTakeoverCard target={{ environmentId, threads: takeoverThreads, members: [bot] }} />
      ) : null}
      {showGlobalBotCards ? (
        <BotAskUiCard
          environmentId={environmentId}
          threadIds={threads.map((thread) => thread.id)}
          agentIds={[bot.id]}
        />
      ) : null}
      {showGlobalBotCards ? <BotVaultApprovalCard environmentId={environmentId} /> : null}
      {showGlobalBotCards ? (
        <BotNearSignCard environmentId={environmentId} agentId={bot.id} />
      ) : null}
      {showGlobalBotCards ? (
        <BotEmailConfirmCard environmentId={environmentId} agentId={bot.id} />
      ) : null}
      {pendingThread ? (
        <MemberRequest
          key={pendingThread.id}
          threadRef={{ environmentId, threadId: pendingThread.id }}
          bot={bot}
        />
      ) : null}
    </div>
  );
}

function DockHeaderDictationButton({
  environmentId,
  botId,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly disabled: boolean;
}) {
  const draftKey = dockNewDraftKey(environmentId, botId);
  const speech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: JSON.stringify(["dock-header-voice", environmentId, botId]),
    disabled,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => {
      const text = readChannelDraft(draftKey).body.text;
      return { text, selection: { start: text.length, end: text.length } };
    },
    commitDraft: (nextText) => {
      const clamped =
        nextText.length > OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH
          ? nextText.slice(0, OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH)
          : nextText;
      updateChannelDraft(draftKey, (current) => ({
        body: editOpenBotMentionDraft(current.body, clamped),
        dictated: true,
      }));
    },
  });
  if (!speech.available) return null;
  return (
    <ComposerSpeechControls
      size="compact"
      floatingStatus
      state={speech.state}
      rawAudio={speech.rawAudio}
      disabled={disabled}
      download={speech.download}
      onStart={() => void speech.start()}
      onStop={() => void speech.stop()}
      onCancel={speech.cancel}
      onPrewarm={speech.prewarm}
      onSkipPostProcessing={speech.skipPostProcessing}
    />
  );
}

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
  const draftKey = dockNewDraftKey(environmentId, bot.id);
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
          draftKey={draftKey}
          directTo={bot.name}
          inputRef={input}
          members={[]}
          lead={undefined}
          suppressDragDrop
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
  pinned = false,
  onTogglePin,
  close,
}: {
  readonly seat: DockSeat;
  readonly initialThread: ThreadId | null;
  readonly pinned?: boolean;
  readonly onTogglePin?: () => void;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const startDraft = useNewThreadHandler();
  const [threadId, setThreadId] = useState(initialThread);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const { environmentId } = seat;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const thread = seat.kind == "bot" ? seat.threads.find((row) => row.id == threadId) : null;
  const unreadThreadIds =
    seat.kind == "bot" ? new Set(seat.unreadThreads.map((entry) => entry.id)) : null;

  const attachFilesToDirectChat = async (files: ReadonlyArray<File>) => {
    if (seat.kind != "bot" || !canOperate || files.length === 0) return;
    if (!threadId) {
      await stageAndUploadChannelFiles({
        environmentId,
        draftKey: dockNewDraftKey(environmentId, seat.bot.id),
        picked: files,
        limitReachedTitle: gt`The attachment limit has been reached.`,
        messages: m,
      });
      return;
    }
    const target: ScopedThreadRef = { environmentId, threadId };
    const staged = files.map(stageAttachment);
    const store = useComposerDraftStore.getState();
    const images = staged.filter((attachment) => attachment.type === "image");
    const nonImages = staged.filter((attachment) => attachment.type === "file");
    const added = new Set([
      ...(images.length > 0 ? store.addImages(target, images) : []),
      ...(nonImages.length > 0 ? store.addFiles(target, nonImages).addedIds : []),
    ]);
    for (const attachment of staged) {
      if (added.has(attachment.id)) {
        startAttachmentUpload({ environmentId, image: attachment, draftTarget: target });
      } else if (attachment.type === "image") {
        URL.revokeObjectURL(attachment.previewUrl);
      }
    }
    if (added.size < staged.length) {
      toastManager.add({ type: "error", title: gt`The attachment limit has been reached.` });
    }
  };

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
              <Select
                value={threadId ?? NEW_THREAD_VALUE}
                onValueChange={(id) => {
                  if (id === NEW_THREAD_VALUE) setThreadId(null);
                  else if (id) setThreadId(id as ThreadId);
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Threads`}>
                  <SelectValue>{thread ? thread.title : gt`New thread`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={NEW_THREAD_VALUE}>
                    <span className="truncate font-medium">
                      <T>New thread</T>
                    </span>
                  </SelectItem>
                  {seat.threads.slice(0, 50).map((row) => (
                    <SelectItem key={row.id} value={row.id}>
                      <span className="flex min-w-0 items-center gap-1.5">
                        {unreadThreadIds?.has(row.id) ? (
                          <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
                        ) : null}
                        <span className="truncate">{row.title}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`New thread`}
              title={gt`New thread`}
              onClick={() => setThreadId(null)}
            >
              <PlusIcon aria-hidden />
            </Button>
            {thread ? (
              <BotVoiceButton
                disabled={!canOperate}
                target={{
                  thread: { environmentId, threadId: thread.id },
                  projectId: thread.projectId,
                  modelSelection: thread.modelSelection,
                  runtimeMode: thread.runtimeMode,
                  draft: false,
                  branch: thread.branch,
                  worktreePath: thread.worktreePath,
                  providers: providers ?? [],
                }}
              />
            ) : (
              <DockHeaderDictationButton
                environmentId={environmentId}
                botId={seat.bot.id}
                disabled={!canOperate}
              />
            )}
            {threadId && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Open in a new window`}
                title={gt`Open in a new window`}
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
          aria-label={gt`Screen Ask`}
          title={gt`Screen Ask`}
          onClick={() =>
            openScreenAsk({
              environmentId,
              agentId: seat.kind == "bot" ? seat.bot.id : null,
            })
          }
        >
          <ScanIcon aria-hidden />
        </Button>
        {onTogglePin ? (
          <Button
            size="icon-xs"
            variant={pinned ? "secondary" : "ghost"}
            aria-label={pinned ? gt`Unpin Dock` : gt`Pin Dock open`}
            title={pinned ? gt`Unpin Dock` : gt`Pin Dock open`}
            aria-pressed={pinned}
            onClick={onTogglePin}
          >
            {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Open in main window`}
          title={gt`Open in main window`}
          onClick={openFull}
        >
          <ExternalLinkIcon aria-hidden />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={close}>
          <XIcon aria-hidden />
        </Button>
      </header>

      {seat.kind == "bot" ? <DockInlineRequests seat={seat} activeThreadId={threadId} /> : null}

      <div
        className={cn(
          "relative flex min-h-0 flex-1 flex-col",
          isDragOver && "ring-2 ring-primary/50 ring-inset",
        )}
        onDragEnter={(event) => {
          if (seat.kind != "bot" || !canOperate || !event.dataTransfer.types.includes("Files"))
            return;
          dragDepthRef.current += 1;
          setIsDragOver(true);
        }}
        onDragOver={(event) => {
          if (seat.kind != "bot" || !canOperate) return;
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (seat.kind != "bot" || !canOperate || !event.dataTransfer.types.includes("Files"))
            return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragOver(false);
        }}
        onDrop={(event) => {
          dragDepthRef.current = 0;
          setIsDragOver(false);
          if (seat.kind != "bot" || !canOperate || event.defaultPrevented) return;
          if (event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          void attachFilesToDirectChat(Array.from(event.dataTransfer.files));
        }}
        onPaste={(event) => {
          if (seat.kind != "bot" || !canOperate || event.defaultPrevented) return;
          const { files } = splitTransferredFiles(event.clipboardData);
          if (files.length === 0) return;
          const plainText = event.clipboardData.getData("text/plain");
          if (plainText.length > 0 && !files.some((file) => file.type.startsWith("image/"))) return;
          event.preventDefault();
          void attachFilesToDirectChat(files);
        }}
      >
        {isDragOver ? (
          <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-primary/60 bg-background/85 text-xs font-medium text-foreground">
            <span className="inline-flex items-center gap-1.5">
              <PaperclipIcon className="size-4 text-primary" aria-hidden />
              <T>Drop files to attach</T>
            </span>
          </div>
        ) : null}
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
      </div>
    </>
  );
}
