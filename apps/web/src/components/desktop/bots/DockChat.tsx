import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OPENBOT_BACKUP_MODEL_LIMIT, type OpenBotBot } from "@t3tools/contracts/openbot";
import { OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH } from "@t3tools/contracts/openbotChannels";
import type { ServerProvider } from "@t3tools/contracts/server";
import { editOpenBotMentionDraft } from "@t3tools/shared/openbotMentionDraft";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ExternalLinkIcon,
  GaugeIcon,
  PanelsTopLeftIcon,
  PaperclipIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RotateCwIcon,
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
import { useAtomCommand } from "../../../state/use-atom-command";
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
import { BotMobileBridgeCard } from "../../chat/BotMobileBridgeCard";
import { BotNearSignCard } from "../../chat/BotNearSignCard";
import { BotVaultApprovalCard } from "../../chat/BotVaultApprovalCard";
import { BotVoiceButton } from "../../chat/BotVoiceButton";
import { ComposerSpeechControls } from "../../chat/ComposerSpeechButton";
import { splitTransferredFiles } from "../../chat/workspaceFileDrop";
import type { ComposerPromptEditorHandle } from "../../ComposerPromptEditorTiptap";
import { BrowserTakeoverCard } from "../../preview/BrowserTakeoverCard";
import { OpenBotSafeModeBanner } from "../../sidebar/OpenBotSafeModeBanner";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { toastManager } from "../../ui/toast";
import type { BotActivity, DockSeat } from "./activity";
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

interface BackupModelOption {
  readonly key: string;
  readonly selection: ModelSelection;
  readonly modelLabel: string;
  readonly providerLabel: string;
  readonly configured: boolean;
}

function sameModelChoice(a: ModelSelection, b: ModelSelection): boolean {
  return a.instanceId === b.instanceId && a.model === b.model;
}

function buildBackupModelOptions(
  bot: OpenBotBot,
  currentSelection: ModelSelection,
  providers: readonly ServerProvider[],
): readonly BackupModelOption[] {
  const options: BackupModelOption[] = [];
  const seen = new Set<string>([`${currentSelection.instanceId}:${currentSelection.model}`]);
  const providerById = new Map(providers.map((provider) => [provider.instanceId, provider]));

  const pushOption = (selection: ModelSelection, configured: boolean) => {
    const key = `${selection.instanceId}:${selection.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    const provider = providerById.get(selection.instanceId);
    const modelMeta = provider?.models.find((entry) => entry.slug === selection.model);
    options.push({
      key,
      selection,
      modelLabel: modelMeta?.shortName ?? modelMeta?.name ?? selection.model,
      providerLabel: provider?.displayName ?? provider?.driver ?? selection.instanceId,
      configured,
    });
  };

  for (const choice of bot.backupModels?.order ?? []) {
    pushOption(choice, true);
  }

  for (const provider of providers) {
    if (!provider.enabled || provider.auth.status !== "authenticated") continue;
    const preferred =
      provider.models.find((entry) => entry.isDefault && !entry.isLegacy) ??
      provider.models.find((entry) => !entry.isLegacy) ??
      provider.models[0];
    if (!preferred) continue;
    pushOption({ instanceId: provider.instanceId, model: preferred.slug }, false);
    if (options.length >= 6) break;
  }

  return options.slice(0, 6);
}

function DockUsageLimitRecoveryCard({
  seat,
  limitedActivity,
  providers,
  onDismiss,
}: {
  readonly seat: Direct;
  readonly limitedActivity: BotActivity;
  readonly providers: readonly ServerProvider[];
  readonly onDismiss: (key: string) => void;
}) {
  const gt = useGT();
  const { environmentId, bot } = seat;
  const { thread } = limitedActivity;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canUpdateBot = useAtomValue(
    serverEnvironment.updateOpenBotBot.permissionAtom(environmentId),
  );
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [remember, setRemember] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const options = buildBackupModelOptions(bot, thread.modelSelection, providers);
  const canSaveBackup = canUpdateBot && !bot.id.startsWith("code:");

  const handleSwitchAndRetry = async (option: BackupModelOption) => {
    if (!canOperate || busyKey !== null) return;
    setBusyKey(option.key);
    setError(null);
    if (remember && canSaveBackup) {
      const existing = bot.backupModels?.order ?? [];
      const nextOrder = [
        option.selection,
        ...existing.filter((entry) => !sameModelChoice(entry, option.selection)),
      ].slice(0, OPENBOT_BACKUP_MODEL_LIMIT);
      await updateBot({
        environmentId,
        input: {
          botId: bot.id,
          backupModels: {
            automatic: bot.backupModels?.automatic ?? true,
            order: nextOrder,
          },
        },
      });
    }
    const result = await startTurn({
      environmentId,
      input: {
        threadId: thread.id,
        message: {
          messageId: newMessageId(),
          role: "user",
          // oxlint-disable-next-line t3code/no-untranslated-copy -- Agent-facing continuation prompt stays English per docs/internals/14_i18n.md.
          text: "Continue from where you left off.",
          attachments: [],
        },
        modelSelection: option.selection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
      },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      setError(gt`Could not continue on the backup model.`);
      return;
    }
    onDismiss(limitedActivity.key);
    toastManager.add({
      type: "success",
      title: gt`Switched to ${{ model: option.modelLabel }}`,
    });
  };

  return (
    <section
      aria-label={gt`Usage limit reached`}
      className="flex flex-col gap-2 rounded-xl border border-warning/45 bg-warning/10 p-2.5 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <GaugeIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium text-foreground">
              <T>
                Usage limit reached for <Var>{thread.modelSelection.model}</Var>
              </T>
            </p>
            <p className="text-muted-foreground">
              {thread.runtime?.lastError ?? (
                <T>Pick a backup model to continue right away, or wait until the limit resets.</T>
              )}
            </p>
          </div>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busyKey !== null}
          onClick={() => onDismiss(limitedActivity.key)}
        >
          <T>Wait</T>
        </Button>
      </div>

      {options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Button
              key={option.key}
              type="button"
              size="xs"
              variant={option.configured ? "default" : "outline"}
              disabled={!canOperate || busyKey !== null}
              onClick={() => void handleSwitchAndRetry(option)}
            >
              <RotateCwIcon aria-hidden />
              <span className="truncate">{option.modelLabel}</span>
              <Badge size="sm" variant="secondary">
                {option.providerLabel}
              </Badge>
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground">
          <T>No backup models configured. Add another provider or backup model in Settings.</T>
        </p>
      )}

      {canSaveBackup && options.length > 0 ? (
        <label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
          <Checkbox
            checked={remember}
            disabled={busyKey !== null}
            onCheckedChange={(checked) => setRemember(checked === true)}
          />
          <span>
            <T>Remember as preferred backup model</T>
          </span>
        </label>
      ) : null}

      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function DockInlineRequests({
  seat,
  activeThreadId,
  providers,
}: {
  readonly seat: Direct;
  readonly activeThreadId: ThreadId | null;
  readonly providers: readonly ServerProvider[];
}) {
  const { environmentId, bot, threads } = seat;
  const [dismissedLimitKeys, setDismissedLimitKeys] = useState<readonly string[]>([]);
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
  const limitedActivity =
    seat.activities.find(
      (item) =>
        item.mode === "limited" &&
        !dismissedLimitKeys.includes(item.key) &&
        (activeThreadId === null || item.thread.id === activeThreadId),
    ) ?? null;
  const showGlobalBotCards = activeThreadId === null;
  if (!showGlobalBotCards && takeoverThreads.length === 0 && !pendingThread && !limitedActivity)
    return null;
  return (
    <div className="flex max-h-64 shrink-0 flex-col gap-2 overflow-y-auto px-2 pt-2 empty:hidden">
      {limitedActivity ? (
        <DockUsageLimitRecoveryCard
          key={limitedActivity.key}
          seat={seat}
          limitedActivity={limitedActivity}
          providers={providers}
          onDismiss={(key) =>
            setDismissedLimitKeys((current) =>
              current.includes(key) ? current : [...current, key],
            )
          }
        />
      ) : null}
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
      {showGlobalBotCards ? (
        <BotVaultApprovalCard environmentId={environmentId} agentId={bot.id} />
      ) : null}
      {showGlobalBotCards ? (
        <BotNearSignCard environmentId={environmentId} agentId={bot.id} />
      ) : null}
      {showGlobalBotCards ? (
        <BotEmailConfirmCard environmentId={environmentId} agentId={bot.id} />
      ) : null}
      {showGlobalBotCards ? (
        <BotMobileBridgeCard environmentId={environmentId} agentId={bot.id} />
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

      {seat.kind == "bot" ? <OpenBotSafeModeBanner environmentId={environmentId} compact /> : null}

      {seat.kind == "bot" ? (
        <DockInlineRequests seat={seat} activeThreadId={threadId} providers={providers ?? []} />
      ) : null}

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
