import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  INCOGNITO_BROWSER_PROFILE_ID,
  PreviewTeachResult,
  type DesktopBotDisplay,
  type EnvironmentId,
  type OpenBotBot,
  type OpenBotChannelSummary,
  type PreviewSessionSnapshot,
  type PreviewTakeover,
  type PreviewTeachCommand,
  type PreviewTeachStep,
  type RunId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveAddressBarInput, resolveSearchUrlTemplate } from "@t3tools/shared/preview";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import {
  AppWindowIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleIcon,
  CircleStopIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  GlobeIcon,
  GraduationCapIcon,
  GripVerticalIcon,
  HandIcon,
  LinkIcon,
  MailIcon,
  MessageSquareIcon,
  MonitorIcon,
  PauseIcon,
  PencilIcon,
  PictureInPicture2Icon,
  PlayIcon,
  PlusIcon,
  ShieldAlertIcon,
  SquareIcon,
  StickyNoteIcon,
  XIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { previewRuntimeTabId } from "../../../browser/previewRuntimeTabId";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { getClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseAttachmentUpload,
  startAttachmentUpload,
} from "../../../lib/attachmentUploadQueue";
import { observeResize } from "../../../lib/observeResize";
import { OwnerWindowContext } from "../../../lib/ownerWindow";
import { cn, newMessageId, newThreadId, randomUUID } from "../../../lib/utils";
import {
  useOpenBotBrowserWindowState,
  type OpenBotBrowserWindowEvent,
} from "../../../openbotDesktopBridge";
import { usePreviewMiniPlayerStore } from "../../../previewMiniPlayerStore";
import {
  readThreadPreviewState,
  useActivePreviewSessions,
  type ThreadPreviewState,
} from "../../../previewStateStore";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../../rightPanelStore";
import { useEnvironmentSpeechInput } from "../../../speech/useEnvironmentSpeechInput";
import { useQuietThreadProjection, useServerConfigs } from "../../../state/entities";
import { previewEnvironment } from "../../../state/preview";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { preparePopoutDocument, revealThreadPopout } from "../../../threadPopoutStore";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { MemberRequest } from "../../channels/ChannelRequests";
import { BotEmailConfirmCard } from "../../chat/BotEmailConfirmCard";
import { BotVaultApprovalCard } from "../../chat/BotVaultApprovalCard";
import { ComposerSpeechControls } from "../../chat/ComposerSpeechButton";
import { openPreviewSession } from "../../preview/openPreviewSession";
import { previewBridge } from "../../preview/previewBridge";
import { OpenBotClientBrowserHubPanel } from "../../settings/OpenBotClientBrowserHubPanel";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { PortalContainerContext } from "../../ui/portal-container";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { toastManager } from "../../ui/toast";
import type { BotActivity, DockSeat, PanelEnvironment } from "./activity";
import type { BrowserDockPosition, BrowserDockPreference } from "./preferences";

const PreviewViewLazy = lazy(async () => ({
  default: (await import("../../preview/PreviewView")).PreviewView,
}));
const isTeachResult = Schema.is(PreviewTeachResult);
const EMPTY_THREAD_SHELL_ATOM = Atom.make<BotActivity["thread"] | null>(null).pipe(
  Atom.withLabel("browser-dock-empty-thread-shell"),
);
const EMPTY_NULL_ATOM = Atom.make<null>(null).pipe(Atom.withLabel("browser-dock-empty-null"));
const REPLY_AUTO_DISMISS_MS = 6_000;

interface BrowserDockCompletionItem {
  readonly id: string;
  readonly kind: "agent" | "skill";
  readonly insertText: string;
  readonly label: string;
  readonly detail: string | null;
}

interface BrowserDockCompletionMatch {
  readonly kind: "agent" | "skill";
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function detectBrowserDockCompletion(
  text: string,
  caret: number,
): BrowserDockCompletionMatch | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const match = /(?:^|\s)([@/])([^\s@/]*)$/.exec(before);
  if (!match) return null;
  const trigger = match[1];
  const query = match[2] ?? "";
  const tokenLength = 1 + query.length;
  return {
    kind: trigger === "@" ? "agent" : "skill",
    start: safeCaret - tokenLength,
    end: safeCaret,
    query: query.toLowerCase(),
  };
}

const BrowserDockNoteSchema = Schema.Struct({
  id: Schema.String,
  urlKey: Schema.String,
  text: Schema.String,
  createdAt: Schema.String,
});
type BrowserDockNote = typeof BrowserDockNoteSchema.Type;
const BrowserDockNotesSchema = Schema.Array(BrowserDockNoteSchema);

function normalizeBrowserNoteUrlKey(rawUrl: string | null): string {
  if (!rawUrl) return "general";
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl.slice(0, 200);
  }
}

function formatBrowserNotesPrompt(
  prompt: string,
  notes: readonly BrowserDockNote[],
  url: string | null,
  title: string | null,
): string {
  if (notes.length === 0) return prompt;
  const pageHeader = url
    ? title
      ? `[Browser context: ${title} (${url})]`
      : `[Browser context: ${url}]`
    : "[Browser notes]";
  const noteLines = notes.map((note, index) => `${index + 1}. ${note.text}`);
  const block = [pageHeader, ...noteLines].join("\n");
  return prompt ? `${block}\n\n${prompt}` : block;
}

function safeResolveUrl(rawInput: string): string | null {
  try {
    return resolveAddressBarInput(rawInput, resolveSearchUrlTemplate(getClientSettings()));
  } catch {
    return null;
  }
}

function formatDisplayUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname == "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return rawUrl;
  }
}

function snapshotUrl(snapshot: PreviewSessionSnapshot | null): string | null {
  if (!snapshot || snapshot.navStatus._tag == "Idle") return null;
  return snapshot.navStatus.url;
}

function elapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function RecordingTime({ start }: { readonly start: number }) {
  return (
    <span className="tabular-nums">
      {elapsed(Math.max(0, Math.floor((useNowSecond() - start) / 1000)))}
    </span>
  );
}

function teachTaskText(steps: readonly PreviewTeachStep[], gt: ReturnType<typeof useGT>) {
  const lines = steps.map((step, index) => {
    const number = index + 1;
    const page = `\`${step.host}${step.path}\``;
    if (step.kind == "page") {
      return step.title
        ? gt`${{ number }}. Open ${{ page }} (“${{ title: step.title }}”)`
        : gt`${{ number }}. Open ${{ page }}`;
    }
    const role = step.role;
    return step.name
      ? gt`${{ number }}. Press “${{ name: step.name }}” (${{ role }})`
      : gt`${{ number }}. Press a control (${{ role }}) on ${{ page }}`;
  });
  return [gt`The recording has no typed text. Ask me for each value that I typed.`, ...lines].join(
    "\n",
  );
}

export interface BrowserDockTeachSession {
  readonly bot: OpenBotBot | null;
  readonly thread: BotActivity["thread"];
  readonly tabId: string;
}

export interface ActiveBrowserContext {
  readonly hasActiveBrowser: boolean;
  readonly dismissKey: string | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly tabId: string | null;
  readonly serverEpoch: string | null;
  readonly runtime: PreviewSessionSnapshot["runtime"] | null;
  readonly url: string | null;
  readonly title: string | null;
  readonly loading: boolean;
  readonly controller: "human" | "agent" | "none";
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
  readonly channel: OpenBotChannelSummary | null;
  readonly takeoverActivity: BotActivity | null;
  readonly takeover: PreviewTakeover | null;
  readonly workingActivity: BotActivity | null;
}

function findThreadBotMatch(
  environments: readonly PanelEnvironment[],
  threadRef: ScopedThreadRef,
): {
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
  readonly channel: OpenBotChannelSummary | null;
  readonly takeoverActivity: BotActivity | null;
  readonly workingActivity: BotActivity | null;
} {
  const env = environments.find((item) => item.environmentId == threadRef.environmentId);
  if (!env) {
    return {
      bot: null,
      botThread: null,
      channel: null,
      takeoverActivity: null,
      workingActivity: null,
    };
  }
  const matchingActivities = env.activities.filter((item) => item.thread.id == threadRef.threadId);
  const takeoverActivity = matchingActivities.find((item) => item.mode == "takeover") ?? null;
  const workingActivity = matchingActivities.find((item) => item.mode == "working") ?? null;
  const primaryActivity = takeoverActivity ?? workingActivity ?? matchingActivities[0] ?? null;
  if (primaryActivity) {
    return {
      bot: primaryActivity.bot,
      botThread: primaryActivity.thread,
      channel: primaryActivity.channel,
      takeoverActivity,
      workingActivity,
    };
  }
  for (const seat of env.seats) {
    if (seat.kind == "bot") {
      const dm = seat.threads.find((thread) => thread.id == threadRef.threadId);
      if (dm) {
        return {
          bot: seat.bot,
          botThread: dm,
          channel: null,
          takeoverActivity: null,
          workingActivity: null,
        };
      }
    }
  }
  return {
    bot: null,
    botThread: null,
    channel: null,
    takeoverActivity: null,
    workingActivity: null,
  };
}

function findFallbackBotThread(
  environments: readonly PanelEnvironment[],
  activeEnvironmentId: string | undefined,
  activeThreadId: string | undefined,
): {
  readonly threadRef: ScopedThreadRef | null;
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
} {
  if (activeEnvironmentId && activeThreadId) {
    const ref: ScopedThreadRef = {
      environmentId: activeEnvironmentId as EnvironmentId,
      threadId: activeThreadId as ThreadId,
    };
    const match = findThreadBotMatch(environments, ref);
    return { threadRef: ref, bot: match.bot, botThread: match.botThread };
  }
  for (const env of environments) {
    for (const seat of env.seats) {
      if (seat.kind == "bot" && seat.threads[0]) {
        const thread = seat.threads[0];
        return {
          threadRef: { environmentId: thread.environmentId, threadId: thread.id },
          bot: seat.bot,
          botThread: thread,
        };
      }
    }
  }
  return { threadRef: null, bot: null, botThread: null };
}

export function useActiveBrowserContext(
  environments: readonly PanelEnvironment[],
  activeEnvironmentId: string | undefined,
  activeThreadId: string | undefined,
): ActiveBrowserContext {
  const activePreviews = useActivePreviewSessions();
  const allTakeovers = environments.flatMap((env) =>
    env.activities.filter((activity) => activity.mode == "takeover" && activity.takeover != null),
  );

  const previewEntries: Array<{
    readonly threadKey: string;
    readonly threadRef: ScopedThreadRef;
    readonly state: ThreadPreviewState;
    readonly snapshot: PreviewSessionSnapshot;
    readonly match: ReturnType<typeof findThreadBotMatch>;
  }> = [];

  for (const [threadKey, state] of Object.entries(activePreviews)) {
    if (!state.snapshot) continue;
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef) continue;
    previewEntries.push({
      threadKey,
      threadRef,
      state,
      snapshot: state.snapshot,
      match: findThreadBotMatch(environments, threadRef),
    });
  }

  const ranked = previewEntries.toSorted((a, b) => {
    const score = (entry: (typeof previewEntries)[number]) =>
      (entry.match.takeoverActivity ? 100 : 0) +
      (entry.threadRef.environmentId == activeEnvironmentId &&
      entry.threadRef.threadId == activeThreadId
        ? 40
        : 0) +
      (entry.match.workingActivity ? 20 : 0) +
      (entry.snapshot.runtime == "server" ? 10 : 0);
    const diff = score(b) - score(a);
    return diff != 0 ? diff : b.snapshot.updatedAt.localeCompare(a.snapshot.updatedAt);
  });

  const pendingTakeover = allTakeovers[0] ?? null;
  const topPreview = ranked[0] ?? null;

  if (pendingTakeover && (!topPreview || !topPreview.match.takeoverActivity)) {
    const threadRef: ScopedThreadRef = {
      environmentId: pendingTakeover.thread.environmentId,
      threadId: pendingTakeover.thread.id,
    };
    const key = scopedThreadKey(threadRef);
    const state = activePreviews[key];
    const snapshot = state?.sessions[pendingTakeover.takeover!.tabId] ?? state?.snapshot ?? null;
    const url = snapshotUrl(snapshot) ?? pendingTakeover.takeover?.origin ?? null;
    const title =
      snapshot && snapshot.navStatus._tag != "Idle" ? snapshot.navStatus.title || null : null;
    return {
      hasActiveBrowser: true,
      dismissKey: `takeover:${pendingTakeover.key}`,
      threadRef,
      tabId: pendingTakeover.takeover!.tabId,
      serverEpoch: state?.serverEpoch ?? null,
      runtime: snapshot?.runtime ?? "server",
      url,
      title,
      loading: snapshot?.navStatus._tag == "Loading",
      controller: state?.desktopOverlay?.controller ?? "agent",
      bot: pendingTakeover.bot,
      botThread: pendingTakeover.thread,
      channel: pendingTakeover.channel,
      takeoverActivity: pendingTakeover,
      takeover: pendingTakeover.takeover,
      workingActivity: pendingTakeover,
    };
  }

  if (topPreview) {
    const { threadRef, state, snapshot, match } = topPreview;
    const overlay = state.desktopOverlay;
    const nav = overlay?.navStatus ?? snapshot.navStatus;
    const url = nav._tag == "Idle" ? (match.takeoverActivity?.takeover?.origin ?? null) : nav.url;
    const title = nav._tag == "Idle" ? null : nav.title || null;
    const controller =
      overlay?.controller ??
      (snapshot.automationOwner || match.workingActivity ? "agent" : "human");
    return {
      hasActiveBrowser: true,
      dismissKey: match.takeoverActivity
        ? `takeover:${match.takeoverActivity.key}`
        : `tab:${topPreview.threadKey}:${snapshot.tabId}`,
      threadRef,
      tabId: snapshot.tabId,
      serverEpoch: state.serverEpoch,
      runtime: snapshot.runtime ?? "desktop",
      url,
      title,
      loading: overlay?.loading ?? nav._tag == "Loading",
      controller,
      bot: match.bot,
      botThread: match.botThread,
      channel: match.channel,
      takeoverActivity: match.takeoverActivity,
      takeover: match.takeoverActivity?.takeover ?? null,
      workingActivity: match.workingActivity,
    };
  }

  const fallback = findFallbackBotThread(environments, activeEnvironmentId, activeThreadId);
  return {
    hasActiveBrowser: false,
    dismissKey: null,
    threadRef: fallback.threadRef,
    tabId: null,
    serverEpoch: null,
    runtime: null,
    url: null,
    title: null,
    loading: false,
    controller: "none",
    bot: fallback.bot,
    botThread: fallback.botThread,
    channel: null,
    takeoverActivity: null,
    takeover: null,
    workingActivity: null,
  };
}

type DockWindowPanel = {
  readonly name: string;
  readonly child: Window;
  readonly chat: HTMLElement;
  readonly popups: HTMLElement;
};

function BrowserDockWindow({
  displayId,
  edge,
  offset = 0.5,
  keyboard,
  onBlur,
  onClose,
  children,
}: {
  readonly displayId: number;
  readonly edge: BrowserDockPosition;
  readonly offset?: number;
  readonly keyboard: boolean;
  readonly onBlur: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [panel, setPanel] = useState<DockWindowPanel | null>(null);
  const blur = useStableCallback(onBlur);
  const close = useStableCallback(onClose);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The main page owns the floating browser dock window and its lifecycle.
  useEffect(() => {
    const bridge = window.desktopBridge?.botPanels;
    if (!bridge) return;
    const name = `t3-bot-panel:${randomUUID()}`;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const open = async () => {
      await bridge.command({ type: "prepare", name, surface: "browserDock", displayId });
      if (disposed) return await bridge.command({ type: "close", name });
      const child = window.open("about:blank", name, "popup");
      if (!child) {
        await bridge.command({ type: "close", name });
        return;
      }
      const { ready, chat, popups, stopMirroringStyles } = preparePopoutDocument(child, true);
      child.addEventListener("blur", blur);
      child.addEventListener("pagehide", close, { once: true });
      cleanup = () => {
        stopMirroringStyles();
        child.removeEventListener("blur", blur);
        child.removeEventListener("pagehide", close);
      };
      if ((await ready) == "closed" || disposed || child.closed) return;
      setPanel({ name, child, chat, popups });
    };
    void open();
    return () => {
      disposed = true;
      cleanup?.();
      void bridge.command({ type: "close", name });
    };
  }, [displayId, blur, close]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native window bounds must match rendered content so adjacent apps remain interactive.
  useLayoutEffect(() => {
    if (!panel || panel.child.closed) return;
    const content = panel.chat.firstElementChild;
    if (!content) return;
    const x11 = window.desktopBridge?.getClientPlatform() == "linux";
    const position = () => {
      const rect = content.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const regions = x11
        ? [...content.querySelectorAll("[data-dock-region]")]
            .map((node) => {
              const area = node.getBoundingClientRect();
              return {
                x: Math.max(0, Math.floor(area.left - rect.left)),
                y: Math.max(0, Math.floor(area.top - rect.top)),
                width: Math.ceil(area.width),
                height: Math.ceil(area.height),
              };
            })
            .filter((area) => area.width > 0 && area.height > 0)
            .slice(0, 3)
        : [];
      void window.desktopBridge?.botPanels?.command({
        type: "layout",
        name: panel.name,
        edge,
        offset,
        keyboard,
        width: Math.min(1024, Math.ceil(rect.width)),
        height: Math.min(1200, Math.ceil(rect.height)),
        regions,
      });
    };
    position();
    return observeResize(
      x11 ? [content, ...content.querySelectorAll("[data-dock-region]")] : content,
      position,
    );
  }, [panel, edge, offset, keyboard]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Transparent padding around the pill should forward clicks to underlying windows.
  useEffect(() => {
    if (!panel || panel.child.closed || window.desktopBridge?.getClientPlatform() == "linux")
      return;
    let ignoring = false;
    const pointer = (through: boolean) => {
      if (ignoring == through) return;
      ignoring = through;
      void window.desktopBridge?.botPanels?.command({ type: "pointer", name: panel.name, through });
    };
    const move = (event: MouseEvent) => {
      if (event.buttons || !(event.target instanceof Element)) return;
      pointer(!event.target.closest("[data-dock-region]") && !panel.popups.contains(event.target));
    };
    const leave = () => pointer(false);
    const doc = panel.child.document;
    doc.addEventListener("mousemove", move, true);
    doc.addEventListener("mouseleave", leave);
    return () => {
      doc.removeEventListener("mousemove", move, true);
      doc.removeEventListener("mouseleave", leave);
    };
  }, [panel]);

  if (!panel || panel.child.closed) return null;
  return createPortal(
    <div className="flex w-max">
      <OwnerWindowContext value={panel.child}>
        <PortalContainerContext value={panel.popups}>
          <SharedTooltipProvider>{children}</SharedTooltipProvider>
        </PortalContainerContext>
      </OwnerWindowContext>
    </div>,
    panel.chat,
  );
}

export function BrowserDockTeachDialog({
  session,
  onClose,
}: {
  readonly session: BrowserDockTeachSession;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { bot, thread, tabId } = session;
  const targetName = bot?.name ?? gt`Code`;
  const threadRef: ScopedThreadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const canSend = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [control, setControl] = useState<PreviewStreamControl | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [pending, setPending] = useState<"start" | "save" | "discard" | null>(null);
  const send = useRef<((command: PreviewTeachCommand) => boolean) | null>(null);

  const failed = () => {
    setPending(null);
    toastManager.add({
      type: "error",
      title:
        startedAt == null
          ? gt`Could not start the recording of the task.`
          : gt`Could not stop the recording of the task.`,
    });
  };

  const saveSteps = async (steps: readonly PreviewTeachStep[]) => {
    onClose();
    if (steps.length <= 1) {
      toastManager.add({ type: "info", title: gt`The recording has no steps.` });
      return;
    }
    if (!canSend) {
      toastManager.add({
        type: "error",
        title: gt`This connection cannot send messages to the bot.`,
      });
      return;
    }
    const text = gt`I showed you a task in the browser. Learn it from the recording and save it as a skill. Then tell me in a few plain words what you learned.`;
    const instructions = teachTaskText(steps, gt);
    const file = new File([instructions], "recorded-task.txt", { type: "text/plain" });
    const attachment = {
      type: "file" as const,
      id: randomUUID(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
    startAttachmentUpload({ environmentId: thread.environmentId, image: attachment });
    await awaitAttachmentUploads([attachment.id]);
    const attachments = getUploadedAttachments({
      environmentId: thread.environmentId,
      images: [attachment],
    });
    if (!attachments) {
      releaseAttachmentUpload(attachment.id);
      toastManager.add({ type: "error", title: gt`Could not upload the recorded task.` });
      return;
    }
    const result = await sendTurn({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { messageId: newMessageId(), role: "user", text, attachments },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: "default",
        dispatchMode: "queue",
      },
    });
    releaseAttachmentUpload(attachment.id);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not send the recorded task.` });
    }
  };

  const request = (action: "start" | "save" | "discard") => {
    if (pending) return;
    const command: PreviewTeachCommand =
      action == "start" ? { type: "teachStart" } : { type: "teachStop", save: action == "save" };
    if (send.current?.(command)) setPending(action);
    else failed();
  };

  const close = () => {
    if (startedAt == null) onClose();
    else request("discard");
  };

  const recording = startedAt != null;
  const closeLabel = recording ? gt`Discard the recording` : gt`Close`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup
        showCloseButton={false}
        className="h-[90dvh] overflow-hidden sm:max-w-[95vw]"
        onSubmit={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b p-3 sm:px-5">
          <div className="min-w-0 flex-1">
            <DialogTitle>
              <T>Teach a task</T>
            </DialogTitle>
            <p role="status" className="text-sm text-muted-foreground">
              {recording
                ? gt`${{ name: targetName }} records your steps`
                : gt`Show ${{ name: targetName }} a task on this page. ${{ name: targetName }} learns the steps and can do the task again.`}
            </p>
          </div>
          {recording ? (
            <Button
              variant="destructive"
              size="sm"
              aria-label={gt`Stop and save the recording`}
              title={gt`Stop and save the recording`}
              disabled={pending != null}
              onClick={() => request("save")}
            >
              <SquareIcon fill="currentColor" aria-hidden />
              <RecordingTime start={startedAt} />
            </Button>
          ) : (
            <Button
              variant="destructive"
              size="sm"
              disabled={
                pending != null || !control?.canOperate || control.controller == "another-viewer"
              }
              onClick={() => request("start")}
            >
              <CircleIcon fill="currentColor" aria-hidden />
              <T>Start recording</T>
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={closeLabel}
            title={closeLabel}
            disabled={pending != null}
            onClick={close}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <Suspense>
            <PreviewViewLazy
              threadRef={threadRef}
              tabId={tabId}
              visible
              teaching={{
                send,
                onControl: (next) => {
                  setControl(next);
                  if (startedAt != null && next?.controller != "you" && !pending) onClose();
                  if (!next && pending) onClose();
                },
                onResult: (result) => {
                  if (!isTeachResult(result) || result.status == "unavailable") {
                    failed();
                    return;
                  }
                  if (result.status == "recording") {
                    setPending(null);
                    setStartedAt(Date.now());
                  } else if (pending == "save") {
                    void saveSteps(result.steps);
                  } else {
                    onClose();
                  }
                },
              }}
            />
          </Suspense>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function BrowserDockNotes({
  notes,
  onInsert,
  onRemove,
}: {
  readonly notes: readonly BrowserDockNote[];
  readonly onInsert: (note: BrowserDockNote) => void;
  readonly onRemove: (id: string) => void;
}) {
  const gt = useGT();
  if (notes.length === 0) return null;
  return (
    <ul
      aria-label={gt`Browser page notes`}
      className="flex flex-wrap items-center gap-1 border-b border-border/60 pb-1.5"
    >
      {notes.map((note, index) => (
        <li
          key={note.id}
          className="inline-flex max-w-full items-center gap-0.5 rounded-full border border-border/70 bg-muted/50 py-0.5 pr-1 pl-1.5 text-xs"
        >
          <button
            type="button"
            aria-label={gt`Insert note ${{ number: index + 1 }} into prompt`}
            onClick={() => onInsert(note)}
            className="flex min-w-0 cursor-pointer items-center gap-1 text-start hover:text-foreground"
          >
            <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-background text-2xs font-semibold text-muted-foreground tabular-nums">
              {index + 1}
            </span>
            <span className="max-w-44 truncate">{note.text}</span>
          </button>
          <Button
            type="button"
            size="icon-tiny"
            variant="ghost"
            aria-label={gt`Remove note ${{ number: index + 1 }}`}
            title={gt`Remove note`}
            onClick={() => onRemove(note.id)}
          >
            <XIcon aria-hidden />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function BrowserDockQueuePreview({
  threadRef,
  bot,
  canOperate,
  activeRunId,
  onStopActive,
  busyStop,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly bot: OpenBotBot | null;
  readonly canOperate: boolean;
  readonly activeRunId: RunId | null;
  readonly onStopActive: () => void;
  readonly busyStop: boolean;
}) {
  const gt = useGT();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun, { reportFailure: false });
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue, { reportFailure: false });
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, { reportFailure: false });
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun, { reportFailure: false });
  const editQueued = useAtomCommand(threadEnvironment.editQueuedRun, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const [editing, setEditing] = useState<{
    readonly runId: RunId;
    readonly text: string;
  } | null>(null);
  const [draggedRunId, setDraggedRunId] = useState<RunId | null>(null);

  const workflow = projection ? deriveThreadQueueWorkflowState(projection) : null;
  const queued = workflow?.queuedRuns ?? [];
  const activeRun = workflow?.activeRun ?? null;
  const isHeld = workflow?.isHeld === true;
  const effectiveActiveRunId = activeRun?.id ?? activeRunId;

  if (!effectiveActiveRunId && queued.length === 0) return null;

  const handleSteerQueued = async (queuedRunId: RunId) => {
    if (!threadRef || !canOperate || busyRunId) return;
    setBusyRunId(queuedRunId);
    const result = workflow?.canSendNow
      ? await resume({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, runId: queuedRunId },
        })
      : effectiveActiveRunId
        ? await promote({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              queuedRunId,
              targetRunId: effectiveActiveRunId,
            },
          })
        : null;
    setBusyRunId(null);
    if (result?._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not steer queued message` });
    }
  };

  const handleResumeHeld = async () => {
    const head = queued[0];
    if (!threadRef || !canOperate || !head || busyRunId) return;
    setBusyRunId(head.run.id);
    const result = await resume({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId: head.run.id },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not resume queue` });
    }
  };

  const handleSaveEdit = async () => {
    if (!threadRef || !canOperate || !editing || busyRunId) return;
    const entry = queued.find((row) => row.run.id === editing.runId);
    const trimmed = editing.text.trim();
    if (!entry || !trimmed) return;
    setBusyRunId(editing.runId);
    const result = await editQueued({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        runId: editing.runId,
        text: trimmed,
        edit: {
          messageId: entry.messageId,
          attachments: entry.attachments,
        },
      },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not update queued message` });
      return;
    }
    setEditing(null);
  };

  const handleReorderBefore = async (runId: RunId, beforeRunId: RunId | null) => {
    if (!threadRef || !canOperate || busyRunId || runId === beforeRunId) return;
    setBusyRunId(runId);
    const result = await reorder({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId, beforeRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not reorder queued message` });
    }
  };

  const handleMoveStep = async (index: number, delta: -1 | 1) => {
    const entry = queued[index];
    const targetIndex = index + delta;
    if (!entry || targetIndex < 0 || targetIndex >= queued.length) return;
    const beforeRunId =
      delta < 0 ? (queued[targetIndex]?.run.id ?? null) : (queued[targetIndex + 1]?.run.id ?? null);
    await handleReorderBefore(entry.run.id, beforeRunId);
  };

  const handleRunAsTask = async (entry: (typeof queued)[number]) => {
    if (!threadRef || !bot || !canOperate || busyRunId) return;
    const text = entry.text.trim();
    if (!text) return;
    const selection = bot.modelSelection ?? projection?.thread.modelSelection ?? null;
    if (!selection) {
      toastManager.add({
        type: "error",
        title: gt`Choose a model for this bot in Settings first.`,
      });
      return;
    }
    setBusyRunId(entry.run.id);
    const taskThreadId = newThreadId();
    const spawned = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: taskThreadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: entry.attachments,
        },
        modelSelection: selection,
        runtimeMode: bot.runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: bot.projectId,
            title: text.slice(0, 100),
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
    if (spawned._tag === "Failure") {
      setBusyRunId(null);
      toastManager.add({ type: "error", title: gt`Could not run queued item as a separate task` });
      return;
    }
    await cancel({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId: entry.run.id },
    });
    setBusyRunId(null);
    toastManager.add({ type: "success", title: gt`Started queued message as an independent task` });
  };

  const handleCancelQueued = async (queuedRunId: RunId) => {
    if (!threadRef || !canOperate || busyRunId) return;
    setBusyRunId(queuedRunId);
    const result = await cancel({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId: queuedRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not cancel queued message` });
    } else if (editing?.runId === queuedRunId) {
      setEditing(null);
    }
  };

  const visibleQueued = queued.slice(0, 5);
  const hiddenCount = queued.length - visibleQueued.length;

  return (
    <div
      data-dock-region
      className="surface-glass flex w-full flex-col gap-1 rounded-2xl border border-border/70 bg-background/95 px-2.5 py-2 text-xs shadow-md"
    >
      {effectiveActiveRunId ? (
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full bg-info" aria-hidden />
            <span className="truncate font-medium">
              {bot ? gt`${{ name: bot.name }} is working` : gt`Working on browser task`}
            </span>
          </span>
          {canOperate ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-destructive"
              disabled={busyStop}
              onClick={onStopActive}
            >
              <CircleStopIcon aria-hidden />
              <T>Stop</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {isHeld && queued.length > 0 ? (
        <div
          role="status"
          className={cn(
            "flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2 py-1",
            effectiveActiveRunId && "mt-0.5",
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <PauseIcon className="size-3 shrink-0 text-warning" aria-hidden />
            <span className="truncate">
              <T>Queue is held until resumed</T>
            </span>
          </span>
          {canOperate ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busyRunId !== null}
              onClick={() => void handleResumeHeld()}
            >
              <PlayIcon aria-hidden />
              <T>Resume</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {visibleQueued.length > 0 ? (
        <ul
          aria-label={gt`Queued instructions`}
          className={cn(
            "flex flex-col gap-1",
            (effectiveActiveRunId || isHeld) && "border-t border-border/60 pt-1",
          )}
        >
          {visibleQueued.map((entry, index) => {
            const preview = entry.text.trim() || gt`Attachment`;
            const isBusy = busyRunId === entry.run.id;
            const isEditingRow = editing?.runId === entry.run.id;
            return (
              <li
                key={entry.run.id}
                draggable={canOperate && !isEditingRow && busyRunId === null && queued.length > 1}
                onDragStart={(event) => {
                  setDraggedRunId(entry.run.id);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDraggedRunId(null)}
                onDragOver={(event) => {
                  if (draggedRunId && draggedRunId !== entry.run.id) {
                    event.preventDefault();
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const sourceId = draggedRunId;
                  setDraggedRunId(null);
                  if (sourceId && sourceId !== entry.run.id) {
                    void handleReorderBefore(sourceId, entry.run.id);
                  }
                }}
                className={cn(
                  "flex flex-col gap-1 rounded-lg bg-muted/50 px-2 py-1",
                  draggedRunId === entry.run.id && "opacity-60",
                )}
              >
                {isEditingRow ? (
                  <div className="flex items-center gap-1">
                    <div className="min-w-0 flex-1">
                      <Input
                        size="compact"
                        value={editing.text}
                        disabled={isBusy}
                        aria-label={gt`Edit queued instruction`}
                        onChange={(event) =>
                          setEditing((current) =>
                            current ? { ...current, text: event.target.value } : null,
                          )
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            void handleSaveEdit();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            setEditing(null);
                          }
                        }}
                      />
                    </div>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="default"
                      disabled={isBusy || !editing.text.trim()}
                      aria-label={gt`Save queued edit`}
                      title={gt`Save`}
                      onClick={() => void handleSaveEdit()}
                    >
                      <CheckIcon aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost"
                      disabled={isBusy}
                      aria-label={gt`Cancel queued edit`}
                      title={gt`Cancel`}
                      onClick={() => setEditing(null)}
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    {canOperate && queued.length > 1 ? (
                      <GripVerticalIcon
                        className="size-3 shrink-0 cursor-grab text-muted-foreground"
                        aria-hidden
                      />
                    ) : null}
                    <Badge variant="outline" size="sm">
                      <T>Queued</T>
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-foreground">{preview}</span>
                    {canOperate ? (
                      <div className="flex shrink-0 items-center gap-0.5">
                        {queued.length > 1 ? (
                          <>
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost"
                              disabled={isBusy || busyRunId !== null || index === 0}
                              aria-label={gt`Move queued item up`}
                              title={gt`Move up`}
                              onClick={() => void handleMoveStep(index, -1)}
                            >
                              <ChevronUpIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost"
                              disabled={isBusy || busyRunId !== null || index >= queued.length - 1}
                              aria-label={gt`Move queued item down`}
                              title={gt`Move down`}
                              onClick={() => void handleMoveStep(index, 1)}
                            >
                              <ChevronDownIcon aria-hidden />
                            </Button>
                          </>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          disabled={isBusy || busyRunId !== null}
                          aria-label={gt`Edit queued item`}
                          title={gt`Edit`}
                          onClick={() => setEditing({ runId: entry.run.id, text: entry.text })}
                        >
                          <PencilIcon aria-hidden />
                        </Button>
                        {bot ? (
                          <Button
                            type="button"
                            size="icon-micro"
                            variant="ghost"
                            disabled={isBusy || busyRunId !== null || !entry.text.trim()}
                            aria-label={gt`Run queued item as independent task`}
                            title={gt`Run as task`}
                            onClick={() => void handleRunAsTask(entry)}
                          >
                            <PlusIcon aria-hidden />
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          disabled={isBusy || busyRunId !== null}
                          aria-label={gt`Steer now`}
                          title={gt`Steer now`}
                          onClick={() => void handleSteerQueued(entry.run.id)}
                        >
                          <ArrowUpIcon aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          disabled={isBusy || busyRunId !== null}
                          aria-label={gt`Remove queued item`}
                          title={gt`Remove`}
                          onClick={() => void handleCancelQueued(entry.run.id)}
                        >
                          <XIcon aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
          {hiddenCount > 0 ? (
            <li className="px-1 text-2xs text-muted-foreground">
              <T>
                +<Var>{hiddenCount}</Var> more queued
              </T>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

function BrowserDockIslandStrip({
  environmentId,
  bot,
  threadRef,
  thread,
  takeover,
  busyHandback,
  expandedCard,
  onToggleCard,
  onTakeOver,
  onHandBack,
  onOpenChat,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly bot: OpenBotBot | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly thread: BotActivity["thread"] | null;
  readonly takeover: PreviewTakeover | null;
  readonly busyHandback: boolean;
  readonly expandedCard: "vault" | "email" | "request" | null;
  readonly onToggleCard: (card: "vault" | "email" | "request" | null) => void;
  readonly onTakeOver: () => void;
  readonly onHandBack: () => void;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const [dismissedReplyId, setDismissedReplyId] = useState<string | null>(null);
  const [replyHeld, setReplyHeld] = useState(false);
  const vaultResult = useAtomValue(
    environmentId ? serverEnvironment.openbotVault({ environmentId, input: {} }) : EMPTY_NULL_ATOM,
  );
  const emailResult = useAtomValue(
    environmentId ? serverEnvironment.openbotEmail({ environmentId, input: {} }) : EMPTY_NULL_ATOM,
  );

  const pendingVaultCount =
    vaultResult && AsyncResult.isSuccess(vaultResult)
      ? vaultResult.value.pendingSecretRequests.filter((req) => req.status === "pending").length
      : 0;
  const pendingEmailCount =
    emailResult && AsyncResult.isSuccess(emailResult)
      ? (emailResult.value.pendingConfirmations ?? []).filter(
          (item) => !bot || item.agentId === bot.id,
        ).length
      : 0;
  const hasRuntimeRequest = Boolean(
    thread && bot && threadRef && (thread.hasPendingApprovals || thread.hasPendingUserInput),
  );
  const latestMessage = thread?.source.latestVisibleMessage ?? null;
  const showReply =
    latestMessage != null &&
    latestMessage.role === "assistant" &&
    latestMessage.text.trim().length > 0 &&
    latestMessage.id !== dismissedReplyId &&
    !takeover &&
    pendingVaultCount === 0 &&
    pendingEmailCount === 0 &&
    !hasRuntimeRequest;

  const autoDismissMessageId = showReply && latestMessage && !replyHeld ? latestMessage.id : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismiss Browser Dock reply preview after 6 seconds unless hovered or focused.
  useEffect(() => {
    if (!autoDismissMessageId) return;
    const timer = window.setTimeout(() => {
      setDismissedReplyId(autoDismissMessageId);
    }, REPLY_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [autoDismissMessageId]);

  const activeExpanded =
    (expandedCard === "vault" && pendingVaultCount > 0 && environmentId) ||
    (expandedCard === "email" && pendingEmailCount > 0 && environmentId) ||
    (expandedCard === "request" && hasRuntimeRequest && threadRef && bot)
      ? expandedCard
      : null;

  if (
    !takeover &&
    pendingVaultCount === 0 &&
    pendingEmailCount === 0 &&
    !hasRuntimeRequest &&
    !showReply
  ) {
    return null;
  }

  return (
    <div
      data-dock-region
      className="surface-glass flex w-full flex-col gap-1.5 rounded-2xl border border-border/70 bg-background/95 p-2 text-xs shadow-md"
    >
      {takeover ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-2.5 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <HandIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="truncate">
                {takeover.reason === "sign-in-blocked" ? (
                  <T>Sign-in required in browser</T>
                ) : (
                  <T>Browser takeover requested</T>
                )}
              </span>
            </div>
            <p className="truncate text-2xs text-muted-foreground">{takeover.origin}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button type="button" size="xs" variant="warning-outline" onClick={onTakeOver}>
              <T>Take over</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busyHandback}
              onClick={onHandBack}
            >
              <CheckIcon aria-hidden />
              <T>Done</T>
            </Button>
          </div>
        </div>
      ) : null}

      {pendingVaultCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <ShieldAlertIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>Vault approval needed</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingVaultCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "vault" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "vault" ? null : "vault")}
            >
              {activeExpanded === "vault" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "vault" ? (
            <div className="max-h-60 overflow-y-auto">
              <BotVaultApprovalCard environmentId={environmentId} />
            </div>
          ) : null}
        </div>
      ) : null}

      {pendingEmailCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <MailIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>Email send confirmation</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingEmailCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "email" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "email" ? null : "email")}
            >
              {activeExpanded === "email" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "email" ? (
            <div className="max-h-64 overflow-y-auto">
              <BotEmailConfirmCard environmentId={environmentId} agentId={bot?.id ?? null} />
            </div>
          ) : null}
        </div>
      ) : null}

      {hasRuntimeRequest && threadRef && bot ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <MessageSquareIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="truncate">
                {thread?.hasPendingUserInput
                  ? gt`${{ name: bot.name }} has a question`
                  : gt`${{ name: bot.name }} needs approval`}
              </span>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "request" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "request" ? null : "request")}
            >
              {activeExpanded === "request" ? <T>Hide</T> : <T>Answer</T>}
            </Button>
          </div>
          {activeExpanded === "request" ? (
            <div className="max-h-64 overflow-y-auto">
              <MemberRequest threadRef={threadRef} bot={bot} />
            </div>
          ) : null}
        </div>
      ) : null}

      {showReply && latestMessage ? (
        <div
          className="flex items-start gap-2 rounded-xl bg-muted/40 px-2.5 py-1.5"
          onPointerEnter={() => setReplyHeld(true)}
          onPointerLeave={() => setReplyHeld(false)}
          onFocus={() => setReplyHeld(true)}
          onBlur={() => setReplyHeld(false)}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-foreground">{bot?.name ?? gt`Bot`}</span>
              <span className="text-2xs text-muted-foreground">
                <T>replied</T>
              </span>
            </div>
            <p className="line-clamp-2 whitespace-pre-wrap break-words text-muted-foreground">
              {latestMessage.text}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button type="button" size="xs" variant="ghost" onClick={onOpenChat}>
              <ExternalLinkIcon aria-hidden />
              <T>Chat</T>
            </Button>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Dismiss reply`}
              onClick={() => setDismissedReplyId(latestMessage.id)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function BrowserDock({
  display,
  aboveApps,
  preference,
  context,
  environments = [],
  teachingActive,
  onStartTeach,
  onStopTeach,
  onTakeOver,
  onHide,
}: {
  readonly display: DesktopBotDisplay | null;
  readonly aboveApps: boolean;
  readonly preference: BrowserDockPreference;
  readonly context: ActiveBrowserContext;
  readonly environments?: readonly PanelEnvironment[];
  readonly teachingActive: boolean;
  readonly onStartTeach: (session: BrowserDockTeachSession) => void;
  readonly onStopTeach: () => void;
  readonly onTakeOver: (activityKey: string) => void;
  readonly onHide: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const serverConfigs = useServerConfigs();
  const [manualCollapsed, setManualCollapsed] = useState(false);
  const [takeoverOverrideKey, setTakeoverOverrideKey] = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState("");
  const [composerOpen, setComposerOpen] = useState(true);
  const [composerDraft, setComposerDraft] = useState("");
  const [composerCaret, setComposerCaret] = useState(0);
  const [completionIndex, setCompletionIndex] = useState(0);
  const [completionDismissedStart, setCompletionDismissedStart] = useState<number | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [clientBrowsersOpen, setClientBrowsersOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [selectedBotKey, setSelectedBotKey] = useState<string | null>(null);
  const [expandedCard, setExpandedCard] = useState<"vault" | "email" | "request" | null>(null);
  const [busyAction, setBusyAction] = useState<
    "open" | "teach" | "handback" | "stop" | "send" | null
  >(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  const [allNotes, setAllNotes] = useLocalStorage<
    readonly BrowserDockNote[],
    readonly BrowserDockNote[]
  >("t3code:openbot-browser-dock-notes:v1", [], BrowserDockNotesSchema);

  const activeEnvForBots =
    environments.find((env) => env.environmentId === context.threadRef?.environmentId) ??
    environments[0];
  const availableBotSeats = (activeEnvForBots?.seats ?? []).filter(
    (seat): seat is Extract<DockSeat, { kind: "bot" }> => seat.kind === "bot",
  );
  const contextBotSeat = context.bot
    ? (availableBotSeats.find((seat) => seat.bot.id === context.bot?.id) ?? null)
    : null;
  const selectedSeat =
    (selectedBotKey ? availableBotSeats.find((seat) => seat.key === selectedBotKey) : null) ??
    contextBotSeat ??
    availableBotSeats[0] ??
    null;

  const targetEnvId = selectedSeat?.environmentId ?? context.threadRef?.environmentId ?? null;
  const clientBrowserResult = useAtomValue(
    targetEnvId
      ? serverEnvironment.openbotClientBrowser({ environmentId: targetEnvId, input: {} })
      : EMPTY_NULL_ATOM,
  );
  const clientBrowserSessions =
    clientBrowserResult !== null
      ? (AsyncResult.getOrElse(clientBrowserResult, () => null)?.sessions ?? [])
      : [];
  const targetBot = selectedSeat?.bot ?? context.bot;
  const isOverriddenBot = Boolean(
    selectedSeat && context.bot && selectedSeat.bot.id !== context.bot.id,
  );
  const targetThreadRef: ScopedThreadRef | null = isOverriddenBot
    ? selectedSeat?.threads[0]
      ? { environmentId: selectedSeat.environmentId, threadId: selectedSeat.threads[0].id }
      : null
    : (context.threadRef ??
      (selectedSeat?.threads[0]
        ? { environmentId: selectedSeat.environmentId, threadId: selectedSeat.threads[0].id }
        : null));

  const envId = context.threadRef?.environmentId ?? targetEnvId;
  const canOperatePreview = useEnvironmentScope(envId, AuthPreviewOperateScope);
  const canOperateOrchestration = useEnvironmentScope(targetEnvId, AuthOrchestrationOperateScope);
  const browserTeachSupported =
    envId != null && Boolean(serverConfigs.get(envId)?.environment.capabilities.browserTeach);
  const providers = useAtomValue(
    targetEnvId ? serverEnvironment.providersValueAtom(targetEnvId) : EMPTY_NULL_ATOM,
  );
  const settings = useAtomValue(
    targetEnvId ? serverEnvironment.settingsValueAtom(targetEnvId) : EMPTY_NULL_ATOM,
  );
  const serverConfig = useAtomValue(
    targetEnvId ? serverEnvironment.configValueAtom(targetEnvId) : EMPTY_NULL_ATOM,
  );
  const botSkillsResult = useAtomValue(
    targetEnvId && targetBot && !targetBot.id.startsWith("code:")
      ? serverEnvironment.openbotSkillsLive({
          environmentId: targetEnvId,
          input: { botId: targetBot.id },
        })
      : EMPTY_NULL_ATOM,
  );

  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const respondToTakeover = useAtomCommand(previewEnvironment.respondToTakeover, {
    reportFailure: false,
  });
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the quick URL input once the floating window accepts keyboard focus.
  useEffect(() => {
    if (!urlOpen) return;
    const frame = window.requestAnimationFrame(() => {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [urlOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the inline note input when opened.
  useEffect(() => {
    if (!notesOpen) return;
    const frame = window.requestAnimationFrame(() => {
      noteInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [notesOpen]);

  const vertical = preference.browserDockPosition != "bottom";
  const takeoverActive = context.takeover != null;
  const userHoldsPage = takeoverActive || context.controller === "human";
  const takeoverSessionKey = userHoldsPage
    ? (context.takeover?.requestId ?? context.tabId ?? "human")
    : null;
  const autoTucked =
    takeoverSessionKey !== null &&
    takeoverOverrideKey !== takeoverSessionKey &&
    composerDraft.trim().length === 0 &&
    !composerFocused;
  const collapsed = manualCollapsed || autoTucked;
  const setCollapsed = (next: boolean) => {
    if (!next && takeoverSessionKey !== null) {
      setTakeoverOverrideKey(takeoverSessionKey);
    }
    setManualCollapsed(next);
  };
  const resolvedThread = useAtomValue(
    targetThreadRef
      ? environmentThreadShells.quietThreadShellAtom(targetThreadRef)
      : EMPTY_THREAD_SHELL_ATOM,
  );
  const targetThread =
    resolvedThread ??
    (isOverriddenBot ? (selectedSeat?.threads[0] ?? null) : (context.botThread ?? null));
  const teachThread = context.botThread ?? targetThread;
  const canTeach = Boolean(browserTeachSupported && canOperatePreview && teachThread);
  const activeRunId =
    targetThread?.source.activeRunId ??
    (!isOverriddenBot ? (context.workingActivity?.thread.source.activeRunId ?? null) : null);
  const isWorking = Boolean(activeRunId || (!isOverriddenBot && context.workingActivity));
  const canStopBot = Boolean(canOperateOrchestration && targetThreadRef && activeRunId);

  const noteUrlKey = normalizeBrowserNoteUrlKey(context.url);
  const currentPageNotes = allNotes.filter((note) => note.urlKey === noteUrlKey);

  const speech = useEnvironmentSpeechInput({
    environmentId: targetEnvId ?? ("" as EnvironmentId),
    ownerKey: `browser-dock:${targetEnvId ?? "none"}:${targetBot?.id ?? "none"}`,
    disabled: busyAction === "send" || !canOperateOrchestration || !targetEnvId,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => ({
      text: composerDraft,
      selection: { start: composerDraft.length, end: composerDraft.length },
    }),
    commitDraft: (nextText) => {
      setComposerDraft(nextText);
    },
  });

  const revealTargetThread = (tabIdToOpen?: string | null) => {
    const ref = targetThreadRef ?? context.threadRef;
    if (!ref) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    if (tabIdToOpen) {
      useRightPanelStore.getState().openBrowser(ref, tabIdToOpen);
    }
    if (!context.channel && revealThreadPopout(ref)) return;
    void window.desktopBridge?.revealWindow();
    if (context.channel && !isOverriddenBot) {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: ref.environmentId, channelId: context.channel.id },
      });
    } else {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ref.environmentId, threadId: ref.threadId },
      });
    }
  };

  const handleOpenOrFocusBrowser = async () => {
    if (context.tabId) {
      revealTargetThread(context.tabId);
      return;
    }
    const ref = targetThreadRef ?? context.threadRef;
    if (!ref || !canOperatePreview || busyAction) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    setBusyAction("open");
    const result = await openPreviewSession({
      openPreview,
      threadRef: ref,
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Unable to open browser` });
      return;
    }
    revealTargetThread(result.value.tabId);
  };

  const browserWindowDescriptor = () => {
    const ref = targetThreadRef ?? context.threadRef;
    const snapshot = ref ? readThreadPreviewState(ref).snapshot : null;
    const rawProfileId = snapshot?.profileId ?? null;
    const profileId = rawProfileId ?? (targetBot?.id ? `bot-${targetBot.id}` : "shared");
    const profileName =
      rawProfileId === INCOGNITO_BROWSER_PROFILE_ID
        ? gt`Private`
        : (targetBot?.name ?? rawProfileId ?? gt`Shared`);
    return {
      environmentId: ref?.environmentId ?? null,
      tabId: context.tabId,
      botId: targetBot?.id ?? null,
      botName: targetBot?.name ?? null,
      profileId,
      profileName,
      url: context.url,
      title: context.title,
      controller: context.controller,
      takeoverActive: context.takeover != null,
    };
  };

  const handleTogglePip = async () => {
    if (desktopBrowserWindow.supported) {
      if (pipActive) {
        await desktopBrowserWindow.dockPip();
      } else {
        await desktopBrowserWindow.openPip(browserWindowDescriptor());
      }
      return;
    }
    if (context.tabId && context.threadRef && previewBridge) {
      const runtimeTabId = previewRuntimeTabId(
        context.threadRef,
        context.serverEpoch,
        context.tabId,
      );
      void previewBridge.pictureInPicture.open(runtimeTabId);
    }
  };

  const handleToggleDetachedWindow = async () => {
    if (!desktopBrowserWindow.supported) return;
    if (detachedWindowActive) {
      await desktopBrowserWindow.closeWindow();
    } else {
      await desktopBrowserWindow.openWindow(browserWindowDescriptor());
    }
  };

  const handleToggleTeach = async () => {
    if (teachingActive) {
      onStopTeach();
      return;
    }
    if (!canTeach || !teachThread || busyAction) return;
    const ref: ScopedThreadRef = {
      environmentId: teachThread.environmentId,
      threadId: teachThread.id,
    };
    let tab = readThreadPreviewState(ref).snapshot;
    if (tab?.runtime != "server" && tab?.profileId != INCOGNITO_BROWSER_PROFILE_ID) {
      setBusyAction("teach");
      const result = await openPreviewSession({
        openPreview,
        threadRef: ref,
        runtime: "server",
      });
      setBusyAction(null);
      if (result._tag == "Failure") {
        toastManager.add({ type: "error", title: gt`Unable to open browser` });
        return;
      }
      tab = result.value;
    }
    if (!tab) return;
    if (tab.profileId == INCOGNITO_BROWSER_PROFILE_ID) {
      toastManager.add({ type: "error", title: gt`Tasks cannot be recorded in a private tab.` });
      return;
    }
    const mini = usePreviewMiniPlayerStore.getState();
    const floating = mini.byThreadKey[scopedThreadKey(ref)]?.source;
    if (floating?.kind == "browser" && floating.tabId == tab.tabId) mini.close(ref);
    const panels = useRightPanelStore.getState();
    if (selectActiveRightPanelSurface(panels.byThreadKey, ref)?.kind == "preview") {
      panels.close(ref);
    }
    void window.desktopBridge?.revealWindow();
    onStartTeach({ bot: targetBot, thread: teachThread, tabId: tab.tabId });
  };

  const handleTakeoverOrHandback = async () => {
    if (context.takeover && context.takeoverActivity && context.threadRef) {
      void window.desktopBridge?.revealWindow();
      onTakeOver(context.takeoverActivity.key);
      return;
    }
    await handleOpenOrFocusBrowser();
  };

  const handleHandBackControl = async () => {
    if (!context.takeover || !context.threadRef || busyAction) return;
    setBusyAction("handback");
    const result = await respondToTakeover({
      environmentId: context.threadRef.environmentId,
      input: {
        requestId: context.takeover.requestId,
        threadId: context.takeover.threadId,
        tabId: context.takeover.tabId,
        decision: "complete",
      },
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not hand control back to the bot` });
    }
  };

  const handleBrowserWindowEvent = useStableCallback((event: OpenBotBrowserWindowEvent) => {
    if (event.type === "dock") {
      setCollapsed(false);
      revealTargetThread(event.tabId ?? context.tabId);
      return;
    }
    if (event.type === "takeover") {
      void handleTakeoverOrHandback();
      return;
    }
    if (event.type === "handback") {
      void handleHandBackControl();
      return;
    }
    if (event.type === "navigate" && context.tabId && context.threadRef && previewBridge) {
      const runtimeTabId = previewRuntimeTabId(
        context.threadRef,
        context.serverEpoch,
        context.tabId,
      );
      void previewBridge.navigate(runtimeTabId, event.url);
    }
  });
  const desktopBrowserWindow = useOpenBotBrowserWindowState(handleBrowserWindowEvent);
  const browserWindowSupported = desktopBrowserWindow.supported;
  const updateBrowserWindowSession = desktopBrowserWindow.updateSession;
  const pipActive = desktopBrowserWindow.state?.pipOpen === true;
  const detachedWindowActive = desktopBrowserWindow.state?.windowOpen === true;
  const targetBotId = targetBot?.id ?? null;
  const targetBotName = targetBot?.name ?? null;
  const hasTakeover = context.takeover != null;

  const activeRef = targetThreadRef ?? context.threadRef;
  const activeEnvironmentId = activeRef?.environmentId ?? null;
  const activeSnapshot = activeRef ? readThreadPreviewState(activeRef).snapshot : null;
  const activeRawProfileId = activeSnapshot?.profileId ?? null;
  const activeProfileId = activeRawProfileId ?? (targetBotId ? `bot-${targetBotId}` : "shared");
  const activeProfileName =
    activeRawProfileId === INCOGNITO_BROWSER_PROFILE_ID
      ? gt`Private`
      : (targetBotName ?? activeRawProfileId ?? gt`Shared`);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep Electron OpenBot PiP and detached browser windows synchronized with active browser session state.
  useEffect(() => {
    if (!browserWindowSupported || (!pipActive && !detachedWindowActive)) return;
    void updateBrowserWindowSession({
      environmentId: activeEnvironmentId,
      tabId: context.tabId,
      botId: targetBotId,
      botName: targetBotName,
      profileId: activeProfileId,
      profileName: activeProfileName,
      url: context.url,
      title: context.title,
      controller: context.controller,
      takeoverActive: hasTakeover,
    });
  }, [
    browserWindowSupported,
    updateBrowserWindowSession,
    pipActive,
    detachedWindowActive,
    activeEnvironmentId,
    context.tabId,
    context.url,
    context.title,
    context.controller,
    hasTakeover,
    targetBotId,
    targetBotName,
    activeProfileId,
    activeProfileName,
  ]);

  const handleUrlJump = async () => {
    const resolved = safeResolveUrl(urlDraft);
    if (!resolved) {
      toastManager.add({ type: "error", title: gt`Enter a valid web address` });
      return;
    }
    setUrlOpen(false);
    const ref = context.threadRef ?? targetThreadRef;
    if (!ref || !canOperatePreview) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    if (context.tabId && context.runtime != "server" && previewBridge) {
      const runtimeTabId = previewRuntimeTabId(ref, context.serverEpoch, context.tabId);
      void previewBridge.navigate(runtimeTabId, resolved);
      revealTargetThread(context.tabId);
      return;
    }
    setBusyAction("open");
    const result = await openPreviewSession({
      openPreview,
      threadRef: ref,
      url: resolved,
      ...(context.runtime ? { runtime: context.runtime } : {}),
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Unable to open address` });
      return;
    }
    revealTargetThread(result.value.tabId);
  };

  const handleStopBot = async () => {
    if (!canStopBot || !targetThreadRef || !activeRunId || busyAction) return;
    setBusyAction("stop");
    const result = await interruptTurn({
      environmentId: targetThreadRef.environmentId,
      input: { threadId: targetThreadRef.threadId, runId: activeRunId },
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop the bot` });
    }
  };

  const handleAddNote = () => {
    const trimmed = noteDraft.trim();
    if (!trimmed) return;
    const nextNote: BrowserDockNote = {
      id: randomUUID(),
      urlKey: noteUrlKey,
      text: trimmed.slice(0, 500),
      createdAt: new Date().toISOString(),
    };
    setAllNotes((current) => [...current.slice(-39), nextNote]);
    setNoteDraft("");
    setNotesOpen(false);
  };

  const handleRemoveNote = (id: string) => {
    setAllNotes((current) => current.filter((note) => note.id !== id));
  };

  const handleInsertNote = (note: BrowserDockNote) => {
    setComposerOpen(true);
    setComposerDraft((current) => {
      const trimmed = current.trim();
      return trimmed.length > 0 ? `${trimmed}\n${note.text}` : note.text;
    });
    window.requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  const handleSendInstruction = async (modeOverride?: "steer" | "queue") => {
    const rawPrompt = composerDraft.trim();
    const notesToInclude = currentPageNotes;
    if (
      (!rawPrompt && notesToInclude.length === 0) ||
      busyAction ||
      !targetEnvId ||
      !canOperateOrchestration
    ) {
      return;
    }
    const finalText = formatBrowserNotesPrompt(
      rawPrompt,
      notesToInclude,
      context.url,
      context.title,
    );
    const existingRef = targetThreadRef;
    const existingThread = targetThread;
    const modelSelection =
      existingThread?.modelSelection ??
      (targetBot?.modelSelection == null && targetBot && providers && settings
        ? resolveProjectDefaultProviderModelSelection(providers, settings, targetBot.projectId)
        : targetBot?.modelSelection) ??
      null;
    if (!modelSelection) {
      toastManager.add({
        type: "error",
        title: gt`Choose a model for this bot in Settings first.`,
      });
      return;
    }

    const threadId = existingRef?.threadId ?? newThreadId();
    const dispatchMode =
      modeOverride ?? (isWorking && targetBot?.busyMessageMode === "steer" ? "steer" : "queue");

    setBusyAction("send");
    const result = await sendTurn({
      environmentId: targetEnvId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: finalText,
          attachments: [],
        },
        modelSelection,
        runtimeMode: existingThread?.runtimeMode ?? targetBot?.runtimeMode ?? "full-access",
        interactionMode: existingThread?.interactionMode ?? "default",
        ...(existingRef
          ? { dispatchMode }
          : targetBot
            ? {
                bootstrap: {
                  createThread: {
                    projectId: targetBot.projectId,
                    title: finalText.slice(0, 100),
                    modelSelection,
                    runtimeMode: targetBot.runtimeMode,
                    interactionMode: "default",
                    branch: null,
                    worktreePath: null,
                    createdAt: new Date().toISOString(),
                  },
                },
              }
            : { dispatchMode }),
      },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not send instruction to the bot` });
      return;
    }
    setComposerDraft("");
    if (notesToInclude.length > 0) {
      const sentIds = new Set(notesToInclude.map((note) => note.id));
      setAllNotes((current) => current.filter((note) => !sentIds.has(note.id)));
    }
  };

  const openUrlPrompt = () => {
    setCollapsed(false);
    setUrlDraft(context.url ?? "");
    setUrlOpen((open) => !open);
  };

  const statusTone = teachingActive
    ? "bg-destructive"
    : takeoverActive
      ? "bg-warning"
      : isWorking || context.controller == "agent"
        ? "bg-info"
        : context.hasActiveBrowser
          ? "bg-success"
          : "bg-muted-foreground/50";

  const statusHighlight = teachingActive
    ? "border-destructive/60 ring-1 ring-destructive/25"
    : takeoverActive
      ? "border-warning/60 ring-1 ring-warning/25"
      : "border-border/70";

  const displayAddress = context.url
    ? formatDisplayUrl(context.url)
    : context.title
      ? context.title
      : gt`Browser ready`;

  const expandIcon =
    preference.browserDockPosition == "left" ? (
      <ChevronRightIcon className="size-3.5" aria-hidden />
    ) : preference.browserDockPosition == "right" ? (
      <ChevronLeftIcon className="size-3.5" aria-hidden />
    ) : (
      <ChevronUpIcon className="size-3.5" aria-hidden />
    );

  const collapseIcon =
    preference.browserDockPosition == "left" ? (
      <ChevronLeftIcon aria-hidden />
    ) : preference.browserDockPosition == "right" ? (
      <ChevronRightIcon aria-hidden />
    ) : (
      <ChevronDownIcon aria-hidden />
    );

  const botSkills =
    botSkillsResult && AsyncResult.isSuccess(botSkillsResult) ? botSkillsResult.value : null;
  const skillCompletions: BrowserDockCompletionItem[] = [];
  const seenSkills = new Set<string>();
  if (botSkills) {
    for (const skill of botSkills.skills) {
      if (skill.installed && !skill.installed.enabled) continue;
      const name = skill.name.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenSkills.has(key)) continue;
      seenSkills.add(key);
      skillCompletions.push({
        id: `skill:${skill.id}`,
        kind: "skill",
        insertText: `/${name} `,
        label: `/${name}`,
        detail: skill.description.trim() || null,
      });
    }
  }
  if (serverConfig) {
    for (const provider of serverConfig.providers) {
      for (const skill of provider.skills) {
        if (!skill.enabled || skill.userInvocable === false) continue;
        const name = skill.name.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seenSkills.has(key)) continue;
        seenSkills.add(key);
        skillCompletions.push({
          id: `provider-skill:${name}`,
          kind: "skill",
          insertText: `/${name} `,
          label: `/${name}`,
          detail: skill.description?.trim() || null,
        });
      }
    }
  }
  const agentCompletions: BrowserDockCompletionItem[] = availableBotSeats.map((seat) => ({
    id: `agent:${seat.bot.id}`,
    kind: "agent",
    insertText: `@${seat.bot.name} `,
    label: `@${seat.bot.name}`,
    detail: seat.bot.title.trim() || null,
  }));

  const completionMatch = detectBrowserDockCompletion(composerDraft, composerCaret);
  const completionVisible =
    completionMatch !== null && completionMatch.start !== completionDismissedStart;
  const completionItems: readonly BrowserDockCompletionItem[] = completionVisible
    ? (completionMatch.kind === "agent" ? agentCompletions : skillCompletions)
        .filter(
          (item) =>
            completionMatch.query.length === 0 ||
            item.label.toLowerCase().includes(completionMatch.query) ||
            (item.detail?.toLowerCase().includes(completionMatch.query) ?? false),
        )
        .slice(0, 6)
    : [];
  const activeCompletionIndex =
    completionItems.length > 0 ? Math.min(completionIndex, completionItems.length - 1) : 0;

  const applyCompletion = (item: BrowserDockCompletionItem) => {
    if (!completionMatch) return;
    const before = composerDraft.slice(0, completionMatch.start);
    const after = composerDraft.slice(completionMatch.end);
    const nextDraft = `${before}${item.insertText}${after}`;
    const nextCaret = before.length + item.insertText.length;
    setComposerDraft(nextDraft);
    setComposerCaret(nextCaret);
    setCompletionIndex(0);
    setCompletionDismissedStart(null);
    window.requestAnimationFrame(() => {
      const input = composerInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const canPip = desktopBrowserWindow.supported;
  const canDetachWindow = desktopBrowserWindow.supported;

  const canSendNow = Boolean(
    canOperateOrchestration &&
    targetEnvId &&
    (composerDraft.trim().length > 0 || currentPageNotes.length > 0),
  );
  const showStopInComposer = isWorking && !canSendNow && canStopBot;

  const urlForm = urlOpen ? (
    <form
      data-dock-region
      className={cn(
        "flex items-center gap-1.5",
        vertical &&
          "surface-glass rounded-2xl border border-border/70 bg-background/95 p-2 shadow-lg",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        void handleUrlJump();
      }}
    >
      <div className="w-48 sm:w-56">
        <Input
          ref={urlInputRef}
          size="compact"
          value={urlDraft}
          aria-label={gt`Go to URL`}
          placeholder={gt`Enter URL or search…`}
          onChange={(event) => setUrlDraft(event.target.value)}
        />
      </div>
      <Button
        size="icon-xs"
        variant="default"
        type="submit"
        disabled={!urlDraft.trim() || busyAction != null}
        aria-label={gt`Go`}
        title={gt`Go`}
      >
        <ArrowRightIcon aria-hidden />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Cancel URL`}
        title={gt`Cancel`}
        onClick={() => setUrlOpen(false)}
      >
        <XIcon aria-hidden />
      </Button>
    </form>
  ) : null;

  const noteForm = notesOpen ? (
    <form
      data-dock-region
      className="surface-glass flex w-full items-center gap-1.5 rounded-2xl border border-border/70 bg-background/95 px-2.5 py-1.5 shadow-md"
      onSubmit={(event) => {
        event.preventDefault();
        handleAddNote();
      }}
    >
      <StickyNoteIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <Input
          ref={noteInputRef}
          size="compact"
          value={noteDraft}
          aria-label={gt`Add browser note`}
          placeholder={gt`Jot a page note or paste selected text…`}
          onChange={(event) => setNoteDraft(event.target.value)}
        />
      </div>
      <Button type="submit" size="xs" disabled={!noteDraft.trim()}>
        <PlusIcon aria-hidden />
        <T>Pin</T>
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Close notes`}
        onClick={() => setNotesOpen(false)}
      >
        <XIcon aria-hidden />
      </Button>
    </form>
  ) : null;

  const composerStack =
    !collapsed && composerOpen && targetBot && targetEnvId ? (
      <div className="flex w-[min(92vw,34rem)] flex-col gap-1.5">
        <BrowserDockIslandStrip
          environmentId={targetEnvId}
          bot={targetBot}
          threadRef={targetThreadRef}
          thread={targetThread}
          takeover={context.takeover}
          busyHandback={busyAction === "handback"}
          expandedCard={expandedCard}
          onToggleCard={setExpandedCard}
          onTakeOver={() => void handleTakeoverOrHandback()}
          onHandBack={() => void handleHandBackControl()}
          onOpenChat={() => revealTargetThread(null)}
        />
        <BrowserDockQueuePreview
          threadRef={targetThreadRef}
          bot={targetBot}
          canOperate={canOperateOrchestration}
          activeRunId={activeRunId}
          busyStop={busyAction === "stop"}
          onStopActive={() => void handleStopBot()}
        />
        {noteForm}
        {completionItems.length > 0 ? (
          <div
            data-dock-region
            role="listbox"
            aria-label={
              completionMatch?.kind === "agent" ? gt`Mention an agent` : gt`Insert a skill`
            }
            className="surface-glass flex w-full flex-col gap-0.5 rounded-xl border border-border/70 bg-background/95 p-1 text-xs shadow-lg"
          >
            {completionItems.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === activeCompletionIndex}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyCompletion(item);
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-start",
                  index === activeCompletionIndex
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted/70",
                )}
              >
                <span className="shrink-0 font-medium">{item.label}</span>
                {item.detail ? (
                  <span className="min-w-0 truncate text-muted-foreground">{item.detail}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        <form
          data-dock-region
          className={cn(
            "surface-glass flex flex-col gap-1.5 rounded-2xl border bg-background/95 px-2.5 py-2 shadow-lg",
            statusHighlight,
          )}
          onSubmit={(event) => {
            event.preventDefault();
            if (showStopInComposer) {
              void handleStopBot();
            } else {
              speech.submitAfterDictation(() => void handleSendInstruction());
            }
          }}
        >
          <BrowserDockNotes
            notes={currentPageNotes}
            onInsert={handleInsertNote}
            onRemove={handleRemoveNote}
          />
          <div className="flex items-center gap-1.5">
            {availableBotSeats.length > 1 ? (
              <div className="w-32 shrink-0">
                <Select
                  value={selectedSeat?.key ?? ""}
                  onValueChange={(key) => {
                    if (key) setSelectedBotKey(key);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Switch bot`}>
                    <SelectValue>
                      <span className="flex items-center gap-1.5 truncate">
                        <MemberAvatar
                          id={targetBot.id}
                          name={targetBot.name}
                          environmentId={targetEnvId}
                          avatarHue={targetBot.avatarHue}
                          avatarSeed={targetBot.avatarSeed}
                          avatarUrl={targetBot.avatarUrl}
                          className="size-4"
                        />
                        <span className="truncate">{targetBot.name}</span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {availableBotSeats.map((seat) => (
                      <SelectItem key={seat.key} value={seat.key}>
                        <span className="flex items-center gap-1.5">
                          <MemberAvatar
                            id={seat.bot.id}
                            name={seat.bot.name}
                            environmentId={seat.environmentId}
                            avatarHue={seat.bot.avatarHue}
                            avatarSeed={seat.bot.avatarSeed}
                            avatarUrl={seat.bot.avatarUrl}
                            className="size-4"
                          />
                          <span className="truncate">{seat.bot.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : (
              <MemberAvatar
                id={targetBot.id}
                name={targetBot.name}
                environmentId={targetEnvId}
                avatarHue={targetBot.avatarHue}
                avatarSeed={targetBot.avatarSeed}
                avatarUrl={targetBot.avatarUrl}
                className="size-5 shrink-0"
              />
            )}

            <div className="min-w-0 flex-1">
              <Input
                ref={composerInputRef}
                size="compact"
                disabled={!canOperateOrchestration || busyAction === "send"}
                aria-label={gt`Message ${{ name: targetBot.name }}`}
                placeholder={
                  isWorking
                    ? gt`Steer or queue for ${{ name: targetBot.name }}…`
                    : gt`Ask ${{ name: targetBot.name }} about this page (@agent, /skill)…`
                }
                value={composerDraft}
                onFocus={() => setComposerFocused(true)}
                onBlur={() => setComposerFocused(false)}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  const nextCaret = event.target.selectionStart ?? nextValue.length;
                  setComposerDraft(nextValue);
                  setComposerCaret(nextCaret);
                  setCompletionIndex(0);
                  setCompletionDismissedStart(null);
                }}
                onClick={(event) => {
                  setComposerCaret(event.currentTarget.selectionStart ?? composerDraft.length);
                }}
                onKeyUp={(event) => {
                  setComposerCaret(event.currentTarget.selectionStart ?? composerDraft.length);
                }}
                onKeyDown={(event) => {
                  if (completionItems.length === 0) return;
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setCompletionIndex((current) => (current + 1) % completionItems.length);
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setCompletionIndex(
                      (current) => (current - 1 + completionItems.length) % completionItems.length,
                    );
                  } else if (
                    (event.key === "Enter" || event.key === "Tab") &&
                    !event.nativeEvent.isComposing
                  ) {
                    const picked = completionItems[activeCompletionIndex];
                    if (picked) {
                      event.preventDefault();
                      applyCompletion(picked);
                    }
                  } else if (event.key === "Escape" && completionMatch) {
                    event.preventDefault();
                    setCompletionDismissedStart(completionMatch.start);
                  }
                }}
              />
            </div>

            <Button
              type="button"
              size="icon-xs"
              variant={notesOpen || currentPageNotes.length > 0 ? "secondary" : "ghost"}
              aria-label={gt`Page notes`}
              title={gt`Pin a page note`}
              aria-pressed={notesOpen}
              onClick={() => setNotesOpen((value) => !value)}
            >
              <StickyNoteIcon aria-hidden />
            </Button>

            {speech.available ? (
              <ComposerSpeechControls
                size="compact"
                floatingStatus
                state={speech.state}
                rawAudio={speech.rawAudio}
                disabled={!canOperateOrchestration || busyAction === "send"}
                download={speech.download}
                onStart={() => void speech.start()}
                onStop={() => void speech.stop()}
                onCancel={speech.cancel}
                onPrewarm={speech.prewarm}
                onSkipPostProcessing={speech.skipPostProcessing}
              />
            ) : null}

            {isWorking && canSendNow ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={busyAction != null}
                title={gt`Steer active run now`}
                onClick={() => void handleSendInstruction("steer")}
              >
                <T>Steer</T>
              </Button>
            ) : null}

            {showStopInComposer ? (
              <Button
                type="button"
                size="icon-xs"
                variant="destructive"
                disabled={busyAction != null}
                aria-label={gt`Stop active bot`}
                title={gt`Stop active bot`}
                onClick={() => void handleStopBot()}
              >
                <CircleStopIcon aria-hidden />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon-xs"
                variant="default"
                disabled={!canSendNow || busyAction != null}
                aria-label={gt`Send`}
                title={gt`Send`}
              >
                <ArrowUpIcon aria-hidden />
              </Button>
            )}
          </div>
        </form>
      </div>
    ) : null;

  const content = (
    <div
      className={cn(
        "flex w-max items-center gap-2 text-foreground",
        preference.browserDockPosition == "bottom" && "flex-col px-2 pb-3",
        preference.browserDockPosition == "left" && "flex-row-reverse items-center py-2 pl-2",
        preference.browserDockPosition == "right" && "items-center py-2 pr-2",
        !display && "fixed z-40",
        !display &&
          preference.browserDockPosition == "bottom" &&
          "bottom-0 left-1/2 -translate-x-1/2",
        !display && preference.browserDockPosition == "left" && "top-1/2 left-0 -translate-y-1/2",
        !display && preference.browserDockPosition == "right" && "top-1/2 right-0 -translate-y-1/2",
      )}
      onKeyDown={(event) => {
        if (event.key == "Escape") {
          if (urlOpen) {
            event.preventDefault();
            setUrlOpen(false);
          } else if (clientBrowsersOpen) {
            event.preventDefault();
            setClientBrowsersOpen(false);
          } else if (notesOpen) {
            event.preventDefault();
            setNotesOpen(false);
          } else if (expandedCard) {
            event.preventDefault();
            setExpandedCard(null);
          }
        }
      }}
      onContextMenu={async (event) => {
        if (
          event.target instanceof HTMLElement &&
          event.target.closest("input,textarea,[contenteditable]")
        )
          return;
        event.preventDefault();
        const selected = await window.desktopBridge?.showContextMenu([
          ...(desktopBrowserWindow.supported
            ? [
                {
                  id: "pip",
                  label: pipActive
                    ? gt`Return Picture-in-Picture to Dock`
                    : gt`Open in Picture-in-Picture`,
                },
                {
                  id: "window",
                  label: detachedWindowActive
                    ? gt`Close independent browser window`
                    : gt`Open independent browser window`,
                },
              ]
            : []),
          {
            id: "composer",
            label: composerOpen ? gt`Hide inline composer` : gt`Show inline composer`,
          },
          {
            id: "collapse",
            label: collapsed ? gt`Expand Browser Dock` : gt`Collapse Browser Dock`,
          },
          { id: "hide", label: gt`Hide Browser Dock` },
        ]);
        if (selected == "pip") void handleTogglePip();
        if (selected == "window") void handleToggleDetachedWindow();
        if (selected == "composer") setComposerOpen((value) => !value);
        if (selected == "collapse") setCollapsed(!collapsed);
        if (selected == "hide") onHide();
      }}
    >
      {composerStack}
      {!collapsed && clientBrowsersOpen && targetEnvId ? (
        <div
          data-dock-region
          className="surface-glass w-[min(24rem,92vw)] rounded-2xl border bg-background/95 p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              <T>Client browser hub</T>
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Close client browser hub`}
              onClick={() => setClientBrowsersOpen(false)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
          <OpenBotClientBrowserHubPanel
            environmentId={targetEnvId}
            agentId={targetBot?.id ?? "user"}
            agentName={targetBot?.name ?? gt`Operator`}
            compact
          />
        </div>
      ) : null}
      {vertical && urlForm}
      {collapsed ? (
        <div
          data-dock-region
          className={cn(
            "surface-glass flex items-center gap-1 rounded-full border bg-background/95 p-1 text-xs font-medium shadow-md",
            vertical && "flex-col",
            statusHighlight,
          )}
        >
          <button
            type="button"
            aria-label={gt`Expand Browser Dock`}
            onClick={() => {
              setCollapsed(false);
            }}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-full px-1.5 py-0.5 transition-colors hover:bg-muted/70",
              vertical && "flex-col px-0.5 py-1.5",
            )}
          >
            <span className={cn("size-2 shrink-0 rounded-full", statusTone)} aria-hidden />
            {targetBot && targetEnvId ? (
              <MemberAvatar
                id={targetBot.id}
                name={targetBot.name}
                environmentId={targetEnvId}
                avatarHue={targetBot.avatarHue}
                avatarSeed={targetBot.avatarSeed}
                avatarUrl={targetBot.avatarUrl}
                className="size-4"
              />
            ) : (
              <GlobeIcon className="size-3.5 text-muted-foreground" aria-hidden />
            )}
            {!vertical && (teachingActive || takeoverActive) && (
              <Badge variant={teachingActive ? "destructive" : "warning"} size="sm">
                {teachingActive ? <T>Teaching</T> : <T>Takeover</T>}
              </Badge>
            )}
            {!vertical && currentPageNotes.length > 0 && (
              <Badge variant="secondary" size="sm">
                {currentPageNotes.length}
              </Badge>
            )}
            {expandIcon}
          </button>
          {takeoverActive ? (
            <Button
              type="button"
              size={vertical ? "icon-xs" : "xs"}
              variant="default"
              disabled={busyAction != null}
              aria-label={gt`Done taking over browser`}
              title={gt`Hand control back to bot`}
              onClick={() => void handleHandBackControl()}
            >
              <CheckIcon aria-hidden />
              {!vertical ? <T>Done</T> : null}
            </Button>
          ) : null}
        </div>
      ) : (
        <div
          data-dock-region
          role="toolbar"
          aria-label={gt`Browser Dock`}
          aria-orientation={vertical ? "vertical" : "horizontal"}
          className={cn(
            "surface-glass flex items-center gap-1.5 border bg-background/95 shadow-lg",
            vertical ? "flex-col rounded-2xl p-1.5" : "rounded-full px-2.5 py-1.5",
            statusHighlight,
          )}
        >
          <button
            type="button"
            aria-label={gt`Open or focus browser`}
            onClick={() => void handleOpenOrFocusBrowser()}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-full px-1 py-0.5 text-start transition-colors hover:bg-muted/70",
              vertical ? "flex-col px-0.5 py-1" : "max-w-52",
            )}
          >
            <span className="relative flex shrink-0 items-center justify-center">
              {targetBot && targetEnvId ? (
                <MemberAvatar
                  id={targetBot.id}
                  name={targetBot.name}
                  environmentId={targetEnvId}
                  avatarHue={targetBot.avatarHue}
                  avatarSeed={targetBot.avatarSeed}
                  avatarUrl={targetBot.avatarUrl}
                  className="size-5"
                />
              ) : (
                <GlobeIcon className="size-4 text-muted-foreground" aria-hidden />
              )}
              <span
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
                  statusTone,
                )}
                aria-hidden
              />
            </span>
            {!vertical && (
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate text-xs font-medium">
                  {targetBot ? targetBot.name : gt`Browser`}
                </span>
                <span className="truncate text-xs text-muted-foreground">{displayAddress}</span>
              </span>
            )}
          </button>

          {!vertical && teachingActive && (
            <Badge variant="destructive" size="sm">
              <T>Teaching</T>
            </Badge>
          )}
          {!vertical && !teachingActive && takeoverActive && (
            <Badge variant="warning" size="sm">
              <T>Takeover</T>
            </Badge>
          )}

          {!vertical && urlForm}

          {!urlOpen && (
            <div className={cn("flex items-center gap-1", vertical && "flex-col")}>
              {targetBot ? (
                <Button
                  size="icon-xs"
                  variant={composerOpen ? "secondary" : "ghost"}
                  aria-label={composerOpen ? gt`Hide inline composer` : gt`Show inline composer`}
                  title={composerOpen ? gt`Hide inline composer` : gt`Show inline composer`}
                  aria-pressed={composerOpen}
                  onClick={() => setComposerOpen((value) => !value)}
                >
                  <MessageSquareIcon aria-hidden />
                </Button>
              ) : null}

              <Button
                size="icon-xs"
                variant="ghost"
                disabled={busyAction != null}
                aria-label={gt`Open or focus browser`}
                title={gt`Open or focus browser`}
                onClick={() => void handleOpenOrFocusBrowser()}
              >
                <ExternalLinkIcon aria-hidden />
              </Button>

              {canPip ? (
                <Button
                  size="icon-xs"
                  variant={pipActive ? "secondary" : "ghost"}
                  disabled={busyAction != null || (!pipActive && !context.hasActiveBrowser)}
                  aria-label={
                    pipActive
                      ? gt`Return Picture-in-Picture to Dock`
                      : gt`Pop out Picture-in-Picture`
                  }
                  title={
                    pipActive
                      ? gt`Return Picture-in-Picture to Dock`
                      : gt`Pop out Picture-in-Picture`
                  }
                  aria-pressed={pipActive}
                  onClick={() => void handleTogglePip()}
                >
                  <PictureInPicture2Icon aria-hidden />
                </Button>
              ) : null}
              {canDetachWindow ? (
                <Button
                  size="icon-xs"
                  variant={detachedWindowActive ? "secondary" : "ghost"}
                  disabled={busyAction != null}
                  aria-label={
                    detachedWindowActive
                      ? gt`Close independent browser window`
                      : gt`Open independent browser window`
                  }
                  title={
                    detachedWindowActive
                      ? gt`Close independent browser window`
                      : gt`Open independent browser window`
                  }
                  aria-pressed={detachedWindowActive}
                  onClick={() => void handleToggleDetachedWindow()}
                >
                  <AppWindowIcon aria-hidden />
                </Button>
              ) : null}

              <Button
                size="icon-xs"
                variant={urlOpen ? "secondary" : "ghost"}
                disabled={!canOperatePreview || busyAction != null}
                aria-label={gt`Quick URL jump`}
                title={gt`Quick URL jump`}
                onClick={openUrlPrompt}
              >
                <LinkIcon aria-hidden />
              </Button>

              {targetEnvId ? (
                <Button
                  size={clientBrowserSessions.length > 0 && !vertical ? "xs" : "icon-xs"}
                  variant={clientBrowsersOpen ? "secondary" : "ghost"}
                  aria-label={gt`Client browsers`}
                  title={gt`Client browsers`}
                  aria-pressed={clientBrowsersOpen}
                  onClick={() => setClientBrowsersOpen((value) => !value)}
                >
                  <MonitorIcon aria-hidden />
                  {!vertical && clientBrowserSessions.length > 0 ? (
                    <span className="tabular-nums">{clientBrowserSessions.length}</span>
                  ) : null}
                </Button>
              ) : null}

              <Button
                size={vertical ? "icon-xs" : teachingActive ? "xs" : "icon-xs"}
                variant={teachingActive ? "destructive" : "ghost"}
                disabled={!teachingActive && (!canTeach || busyAction != null)}
                aria-label={teachingActive ? gt`Stop browser teaching` : gt`Teach browser task`}
                title={teachingActive ? gt`Stop browser teaching` : gt`Teach browser task`}
                onClick={() => void handleToggleTeach()}
              >
                <GraduationCapIcon aria-hidden />
                {!vertical && teachingActive && <T>Stop</T>}
              </Button>

              {takeoverActive ? (
                <>
                  <Button
                    size={vertical ? "icon-xs" : "xs"}
                    variant="warning-outline"
                    disabled={busyAction != null}
                    aria-label={gt`Take over browser`}
                    title={gt`Take over browser`}
                    onClick={() => void handleTakeoverOrHandback()}
                  >
                    <HandIcon aria-hidden />
                    {!vertical && <T>Take over</T>}
                  </Button>
                  <Button
                    size={vertical ? "icon-xs" : "xs"}
                    variant="default"
                    disabled={busyAction != null}
                    aria-label={gt`Hand back control`}
                    title={gt`Hand back control`}
                    onClick={() => void handleHandBackControl()}
                  >
                    <CheckIcon aria-hidden />
                    {!vertical && <T>Hand back</T>}
                  </Button>
                </>
              ) : (
                context.hasActiveBrowser && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busyAction != null}
                    aria-label={gt`Take over browser`}
                    title={gt`Take over browser`}
                    onClick={() => void handleTakeoverOrHandback()}
                  >
                    <HandIcon aria-hidden />
                  </Button>
                )
              )}

              {canStopBot && (
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  disabled={busyAction != null}
                  aria-label={gt`Stop active bot`}
                  title={gt`Stop active bot`}
                  onClick={() => void handleStopBot()}
                >
                  <CircleStopIcon aria-hidden />
                </Button>
              )}
            </div>
          )}

          <div
            className={cn(
              "flex items-center gap-0.5",
              vertical ? "flex-col border-t pt-1" : "border-l pl-1",
            )}
          >
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Collapse Browser Dock`}
              title={gt`Collapse Browser Dock`}
              onClick={() => {
                setUrlOpen(false);
                setClientBrowsersOpen(false);
                setNotesOpen(false);
                setExpandedCard(null);
                setCollapsed(true);
              }}
            >
              {collapseIcon}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Hide Browser Dock`}
              title={gt`Hide Browser Dock`}
              onClick={onHide}
            >
              <EyeOffIcon aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </div>
  );

  const needsKeyboard =
    urlOpen ||
    clientBrowsersOpen ||
    notesOpen ||
    composerFocused ||
    expandedCard != null ||
    (!collapsed && composerOpen);

  if (aboveApps && display) {
    return (
      <BrowserDockWindow
        displayId={display.id}
        edge={preference.browserDockPosition}
        offset={0.5}
        keyboard={needsKeyboard}
        onBlur={() => {
          setUrlOpen(false);
          setComposerFocused(false);
        }}
        onClose={onHide}
      >
        {content}
      </BrowserDockWindow>
    );
  }
  return createPortal(content, document.body);
}
