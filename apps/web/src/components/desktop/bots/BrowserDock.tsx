import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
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
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveAddressBarInput, resolveSearchUrlTemplate } from "@t3tools/shared/preview";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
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
  HandIcon,
  LinkIcon,
  SquareIcon,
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
import { cn, newMessageId, randomUUID } from "../../../lib/utils";
import { usePreviewMiniPlayerStore } from "../../../previewMiniPlayerStore";
import {
  readThreadPreviewState,
  useActivePreviewSessions,
  type ThreadPreviewState,
} from "../../../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../../rightPanelStore";
import { useServerConfigs } from "../../../state/entities";
import { previewEnvironment } from "../../../state/preview";
import { useEnvironmentScope } from "../../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { preparePopoutDocument, revealThreadPopout } from "../../../threadPopoutStore";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { openPreviewSession } from "../../preview/openPreviewSession";
import { previewBridge } from "../../preview/previewBridge";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { PortalContainerContext } from "../../ui/portal-container";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { toastManager } from "../../ui/toast";
import type { BotActivity, PanelEnvironment } from "./activity";
import type { BrowserDockPosition, BrowserDockPreference } from "./preferences";

const PreviewViewLazy = lazy(async () => ({
  default: (await import("../../preview/PreviewView")).PreviewView,
}));
const isTeachResult = Schema.is(PreviewTeachResult);
const EMPTY_THREAD_SHELL_ATOM = Atom.make<BotActivity["thread"] | null>(null).pipe(
  Atom.withLabel("browser-dock-empty-thread-shell"),
);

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

export function BrowserDock({
  display,
  aboveApps,
  preference,
  context,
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
  readonly teachingActive: boolean;
  readonly onStartTeach: (session: BrowserDockTeachSession) => void;
  readonly onStopTeach: () => void;
  readonly onTakeOver: (activityKey: string) => void;
  readonly onHide: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const serverConfigs = useServerConfigs();
  const [collapsed, setCollapsed] = useState(false);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState("");
  const [busyAction, setBusyAction] = useState<"open" | "teach" | "handback" | "stop" | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  const envId = context.threadRef?.environmentId ?? null;
  const canOperatePreview = useEnvironmentScope(envId, AuthPreviewOperateScope);
  const canOperateOrchestration = useEnvironmentScope(envId, AuthOrchestrationOperateScope);
  const browserTeachSupported =
    envId != null && Boolean(serverConfigs.get(envId)?.environment.capabilities.browserTeach);

  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const respondToTakeover = useAtomCommand(previewEnvironment.respondToTakeover, {
    reportFailure: false,
  });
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

  const vertical = preference.browserDockPosition != "bottom";
  const takeoverActive = context.takeover != null;
  const workingRunId = context.workingActivity?.thread.source.activeRunId ?? null;
  const canStopBot = Boolean(canOperateOrchestration && context.workingActivity && workingRunId);
  const resolvedThread = useAtomValue(
    context.threadRef
      ? environmentThreadShells.quietThreadShellAtom(context.threadRef)
      : EMPTY_THREAD_SHELL_ATOM,
  );
  const teachThread = context.botThread ?? resolvedThread;
  const canTeach = Boolean(browserTeachSupported && canOperatePreview && teachThread);

  const revealTargetThread = (tabIdToOpen?: string | null) => {
    const ref = context.threadRef;
    if (!ref) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    if (tabIdToOpen) {
      useRightPanelStore.getState().openBrowser(ref, tabIdToOpen);
    }
    if (!context.channel && revealThreadPopout(ref)) return;
    void window.desktopBridge?.revealWindow();
    if (context.channel) {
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
    if (!context.threadRef || !canOperatePreview || busyAction) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    setBusyAction("open");
    const result = await openPreviewSession({
      openPreview,
      threadRef: context.threadRef,
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Unable to open browser` });
      return;
    }
    revealTargetThread(result.value.tabId);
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
    onStartTeach({ bot: context.bot, thread: teachThread, tabId: tab.tabId });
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

  const handleUrlJump = async () => {
    const resolved = safeResolveUrl(urlDraft);
    if (!resolved) {
      toastManager.add({ type: "error", title: gt`Enter a valid web address` });
      return;
    }
    setUrlOpen(false);
    const ref = context.threadRef;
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
    if (!canStopBot || !context.workingActivity || !workingRunId || busyAction) return;
    const { thread } = context.workingActivity;
    setBusyAction("stop");
    const result = await interruptTurn({
      environmentId: thread.environmentId,
      input: { threadId: thread.id, runId: workingRunId },
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop the bot` });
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
      : context.workingActivity || context.controller == "agent"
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

  const urlForm = urlOpen ? (
    <form
      data-dock-region
      className={cn(
        "flex items-center gap-1.5",
        vertical &&
          "surface-glass rounded-2xl border border-border/70 bg-background/90 p-2 shadow-lg",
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

  const content = (
    <div
      className={cn(
        "flex w-max items-center gap-2 text-foreground",
        preference.browserDockPosition == "bottom" && "px-2 pb-3",
        preference.browserDockPosition == "left" && "flex-row-reverse py-2 pl-2",
        preference.browserDockPosition == "right" && "py-2 pr-2",
        !display && "fixed z-40",
        !display &&
          preference.browserDockPosition == "bottom" &&
          "bottom-0 left-1/2 -translate-x-1/2",
        !display && preference.browserDockPosition == "left" && "top-1/2 left-0 -translate-y-1/2",
        !display && preference.browserDockPosition == "right" && "top-1/2 right-0 -translate-y-1/2",
      )}
      onKeyDown={(event) => {
        if (event.key == "Escape" && urlOpen) {
          event.preventDefault();
          setUrlOpen(false);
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
          {
            id: "collapse",
            label: collapsed ? gt`Expand Browser Dock` : gt`Collapse Browser Dock`,
          },
          { id: "hide", label: gt`Hide Browser Dock` },
        ]);
        if (selected == "collapse") setCollapsed((value) => !value);
        if (selected == "hide") onHide();
      }}
    >
      {vertical && urlForm}
      {collapsed ? (
        <button
          data-dock-region
          type="button"
          aria-label={gt`Expand Browser Dock`}
          onClick={() => setCollapsed(false)}
          className={cn(
            "surface-glass flex cursor-pointer items-center gap-1.5 rounded-full border bg-background/90 px-2.5 py-1.5 text-xs font-medium shadow-md",
            vertical && "flex-col px-1.5 py-2.5",
            statusHighlight,
          )}
        >
          <span className={cn("size-2 shrink-0 rounded-full", statusTone)} aria-hidden />
          {context.bot && context.threadRef ? (
            <MemberAvatar
              id={context.bot.id}
              name={context.bot.name}
              environmentId={context.threadRef.environmentId}
              avatarHue={context.bot.avatarHue}
              avatarSeed={context.bot.avatarSeed}
              avatarUrl={context.bot.avatarUrl}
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
          {expandIcon}
        </button>
      ) : (
        <div
          data-dock-region
          role="toolbar"
          aria-label={gt`Browser Dock`}
          aria-orientation={vertical ? "vertical" : "horizontal"}
          className={cn(
            "surface-glass flex items-center gap-1.5 border bg-background/90 shadow-lg",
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
              {context.bot && context.threadRef ? (
                <MemberAvatar
                  id={context.bot.id}
                  name={context.bot.name}
                  environmentId={context.threadRef.environmentId}
                  avatarHue={context.bot.avatarHue}
                  avatarSeed={context.bot.avatarSeed}
                  avatarUrl={context.bot.avatarUrl}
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
                  {context.bot ? context.bot.name : gt`Browser`}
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

  if (aboveApps && display) {
    return (
      <BrowserDockWindow
        displayId={display.id}
        edge={preference.browserDockPosition}
        offset={0.5}
        keyboard={urlOpen}
        onBlur={() => setUrlOpen(false)}
        onClose={onHide}
      >
        {content}
      </BrowserDockWindow>
    );
  }
  return createPortal(content, document.body);
}
