import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  PreviewTeachResult,
  type PreviewTeachCommand,
  type PreviewTeachStep,
} from "@t3tools/contracts/preview";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { CircleIcon, SquareIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { finalizePromotedDraftThreadByRef } from "~/composerDraftStore";
import { useNowSecond } from "~/hooks/useNowSecond";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseAttachmentUpload,
  startAttachmentUpload,
} from "~/lib/attachmentUploadQueue";
import { newMessageId, randomUUID } from "~/lib/utils";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { readThreadPreviewState } from "~/previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { useServerConfigs, waitForThreadShell } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ComposerAttachButton } from "../chat/ComposerAttachmentStrip";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { openPreviewSession } from "./openPreviewSession";

const Browser = lazy(async () => ({ default: (await import("./PreviewView")).PreviewView }));
const isTeachResult = Schema.is(PreviewTeachResult);

type Target = {
  readonly name: string;
  readonly thread: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly draft: boolean;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly createdAt: string;
};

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

function taskText(steps: readonly PreviewTeachStep[], gt: ReturnType<typeof useGT>) {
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

export function BotComposerAttachButton({
  target,
  canSend,
  appendText,
  onOpenPicker,
  onPickFolder,
}: {
  readonly target: Target;
  readonly canSend: boolean;
  readonly appendText: (text: string, options: { ensureLeadingBoundary: boolean }) => boolean;
  readonly onOpenPicker: () => void;
  readonly onPickFolder: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { thread, modelSelection, runtimeMode } = target;
  const { environmentId, threadId } = thread;
  const allowed = useAtomValue(previewEnvironment.open.permissionAtom(environmentId));
  const supported = useServerConfigs().get(environmentId)?.environment.capabilities.browserTeach;
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [tabId, setTabId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The scoped composer can disappear during browser setup or an attachment upload.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const open = async () => {
    if (pending || tabId) return;
    let tab = readThreadPreviewState(thread).snapshot;
    if (tab?.runtime != "server" && tab?.profileId != INCOGNITO_BROWSER_PROFILE_ID) {
      setPending(true);
      const result = await openPreviewSession({
        openPreview,
        threadRef: thread,
        runtime: "server",
      });
      if (!mounted.current) return;
      setPending(false);
      if (result._tag == "Failure") {
        toastManager.add({ type: "error", title: gt`Unable to open browser` });
        return;
      }
      tab = result.value;
    }
    if (tab.profileId == INCOGNITO_BROWSER_PROFILE_ID) {
      toastManager.add({ type: "error", title: gt`Tasks cannot be recorded in a private tab.` });
      return;
    }
    // Reattach the existing tab so two viewers cannot compete for control.
    const mini = usePreviewMiniPlayerStore.getState();
    const floating = mini.byThreadKey[scopedThreadKey(thread)]?.source;
    if (floating?.kind == "browser" && floating.tabId == tab.tabId) mini.close(thread);
    const panels = useRightPanelStore.getState();
    if (selectActiveRightPanelSurface(panels.byThreadKey, thread)?.kind == "preview")
      panels.close(thread);
    setTabId(tab.tabId);
  };

  const save = async (steps: readonly PreviewTeachStep[]) => {
    setTabId(null);
    if (steps.length <= 1) {
      toastManager.add({ type: "info", title: gt`The recording has no steps.` });
      return;
    }
    const text = gt`I showed you a task in the browser. Learn it from the recording and save it as a skill. Then tell me in a few plain words what you learned.`;
    const instructions = taskText(steps, gt);
    const addToDraft = () => {
      if (!mounted.current) return;
      appendText(`${text}\n\n${instructions}`, { ensureLeadingBoundary: true });
    };
    if (!canSend) return addToDraft();
    const file = new File([instructions], "recorded-task.txt", { type: "text/plain" });
    const attachment = {
      type: "file" as const,
      id: randomUUID(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
    setPending(true);
    startAttachmentUpload({ environmentId, image: attachment });
    await awaitAttachmentUploads([attachment.id]);
    const attachments = getUploadedAttachments({ environmentId, images: [attachment] });
    if (!mounted.current || !attachments) {
      releaseAttachmentUpload(attachment.id);
      setPending(false);
      return addToDraft();
    }
    const title = gt`Teach a task`;
    const result = await sendTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        dispatchMode: "queue",
        ...(target.draft
          ? {
              bootstrap: {
                createThread: {
                  projectId: target.projectId,
                  title,
                  modelSelection,
                  runtimeMode,
                  interactionMode: "default",
                  branch: target.branch,
                  worktreePath: target.worktreePath,
                  createdAt: target.createdAt,
                },
              },
            }
          : {}),
      },
    });
    releaseAttachmentUpload(attachment.id);
    setPending(false);
    if (result._tag == "Failure") return addToDraft();
    if (target.draft && (await waitForThreadShell(thread))) {
      finalizePromotedDraftThreadByRef(thread);
      if (mounted.current)
        await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(thread) });
    }
  };

  return (
    <>
      <ComposerAttachButton
        onOpenPicker={onOpenPicker}
        onPickFolder={onPickFolder}
        onTeach={allowed && supported ? () => void open() : undefined}
      />
      {allowed && supported && tabId && (
        <TeachDialog target={target} tabId={tabId} onClose={() => setTabId(null)} onSave={save} />
      )}
    </>
  );
}

function TeachDialog({
  target,
  tabId,
  onClose,
  onSave,
}: {
  readonly target: Target;
  readonly tabId: string;
  readonly onClose: () => void;
  readonly onSave: (steps: readonly PreviewTeachStep[]) => Promise<void>;
}) {
  const gt = useGT();
  const { name, thread } = target;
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
                ? gt`${{ name }} records your steps`
                : gt`Show ${{ name }} a task on this page. ${{ name }} learns the steps and can do the task again.`}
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
              <SquareIcon fill="currentColor" />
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
              <CircleIcon fill="currentColor" />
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
            <XIcon />
          </Button>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <Suspense>
            <Browser
              threadRef={thread}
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
                  } else if (pending == "save") void onSave(result.steps);
                  else onClose();
                },
              }}
            />
          </Suspense>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
