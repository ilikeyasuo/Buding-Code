import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotQueueAttachment,
  OpenBotQueueItem,
  OpenBotQueueSnapshot,
} from "@t3tools/contracts/openbotRuntime";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CornerUpRightIcon,
  ListOrderedIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import type { ComposerFileAttachment } from "../../../composerDraftStore";
import { requestConfirmDialog } from "../../../confirmDialog";
import { useStableCallback } from "../../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../../lib/attachmentUploadQueue";
import { useOwnerWindow } from "../../../lib/ownerWindow";
import { cn, randomUUID } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";
import {
  activeQueueTurnId,
  cancelQueueEdit,
  editTextQueueEdit,
  isChannelQueueItem,
  type OpenBotQueueEdit,
  presentQueueDeliveries,
  queueWithEdit,
  reorderQueueEdit,
  reorderableDmDeliveryIds,
  steerQueueEdit,
} from "./openbotQueueOptimistic";
import { isQuietSteerRefusal } from "./quietSteerRefusal";

const QUEUE_POLL_INTERVAL_MS = 4_000;

interface ShownQueueEdit {
  readonly agentId: string;
  readonly edit: OpenBotQueueEdit;
  readonly version: number;
}

interface ActiveQueueEdit {
  readonly environmentId: EnvironmentId;
  readonly agentId: string;
  readonly deliveryId: string;
  readonly editId: string;
  readonly text: string;
  readonly existingAttachments: readonly OpenBotQueueAttachment[];
  readonly removedAttachmentIds: readonly string[];
  readonly addedFiles: readonly ComposerFileAttachment[];
}

export type OpenBotChannelTaskActionHandler = (
  taskId: string,
  action: "stop" | "cancel",
) => Promise<boolean>;

function useOpenBotQueueState({
  environmentId,
  effectiveAgentId,
  enabled,
  pollActive,
  liveSignal,
}: {
  readonly environmentId: EnvironmentId;
  readonly effectiveAgentId: string;
  readonly enabled: boolean;
  readonly pollActive: boolean;
  readonly liveSignal?: unknown;
}) {
  const ownerWindow = useOwnerWindow();
  const agentTasksResult = useAtomValue(
    serverEnvironment.openbotAgentTasks({ environmentId, input: {} }),
  );
  const runQueueQuiet = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const [deliveries, setDeliveries] = useState<readonly OpenBotQueueItem[]>([]);
  const [snapshotActiveTurnId, setSnapshotActiveTurnId] = useState<string | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyDeliveryId, setBusyDeliveryId] = useState<string | null>(null);

  const deliveriesRef = useRef<readonly OpenBotQueueItem[]>(deliveries);
  const snapshotVersionsRef = useRef<Map<string, number>>(new Map());

  const bumpVersion = (agentId: string): number => {
    const next = (snapshotVersionsRef.current.get(agentId) ?? 0) + 1;
    snapshotVersionsRef.current.set(agentId, next);
    return next;
  };

  const commitSnapshot = (agentId: string, snapshot: OpenBotQueueSnapshot) => {
    bumpVersion(agentId);
    deliveriesRef.current = snapshot.deliveries;
    setDeliveries(snapshot.deliveries);
    setSnapshotActiveTurnId(snapshot.activeTurnId ?? null);
    setLoadedOnce(true);
  };

  const applyOptimisticEdit = (
    agentId: string,
    edit: OpenBotQueueEdit | null,
  ): ShownQueueEdit | null => {
    if (edit === null) return null;
    const version = bumpVersion(agentId);
    setDeliveries((prev) => {
      const next = queueWithEdit({ agentId, deliveries: [...prev] }, edit, "apply").deliveries;
      deliveriesRef.current = next;
      return next;
    });
    return { agentId, edit, version };
  };

  const syncQueue = async (
    targetEnvironmentId: EnvironmentId,
    agentId: string,
    _liveSignal?: unknown,
    _agentTasks?: unknown,
  ) => {
    if (!agentId) return;
    const version = bumpVersion(agentId);
    const result = await runQueueQuiet({
      environmentId: targetEnvironmentId,
      input: { _tag: "list", agentId },
    });
    if (snapshotVersionsRef.current.get(agentId) !== version) return;
    if (result._tag === "Success") {
      deliveriesRef.current = result.value.snapshot.deliveries;
      setDeliveries(result.value.snapshot.deliveries);
      setSnapshotActiveTurnId(result.value.snapshot.activeTurnId ?? null);
      setLoadedOnce(true);
    }
  };
  const syncQueueStable = useStableCallback(syncQueue);

  const rollBackOptimisticEdit = (shown: ShownQueueEdit | null) => {
    if (shown === null) return;
    if (snapshotVersionsRef.current.get(shown.agentId) !== shown.version) {
      void syncQueueStable(environmentId, shown.agentId);
      return;
    }
    setDeliveries((prev) => {
      const next = queueWithEdit(
        { agentId: shown.agentId, deliveries: [...prev] },
        shown.edit,
        "roll-back",
      ).deliveries;
      deliveriesRef.current = next;
      return next;
    });
  };

  const refreshQueue = async (agentId: string) => {
    if (!agentId) return;
    setLoading(true);
    await syncQueue(environmentId, agentId);
    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh mailbox queue snapshot when agent, channel page stream, or agent tasks stream updates.
  useEffect(() => {
    if (!enabled || !effectiveAgentId) return;
    void syncQueueStable(environmentId, effectiveAgentId, liveSignal, agentTasksResult);
  }, [enabled, environmentId, effectiveAgentId, liveSignal, agentTasksResult, syncQueueStable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep queue synchronized while visible and active until a dedicated queue subscription RPC exists.
  useEffect(() => {
    if (!enabled || !effectiveAgentId || !pollActive) return;
    const onVisibilityChange = () => {
      if (ownerWindow.document.visibilityState === "visible") {
        void syncQueueStable(environmentId, effectiveAgentId);
      }
    };
    ownerWindow.document.addEventListener("visibilitychange", onVisibilityChange);
    const timer = ownerWindow.setInterval(() => {
      if (ownerWindow.document.visibilityState === "visible") {
        void syncQueueStable(environmentId, effectiveAgentId);
      }
    }, QUEUE_POLL_INTERVAL_MS);
    return () => {
      ownerWindow.document.removeEventListener("visibilitychange", onVisibilityChange);
      ownerWindow.clearInterval(timer);
    };
  }, [enabled, environmentId, effectiveAgentId, pollActive, ownerWindow, syncQueueStable]);

  return {
    deliveries,
    deliveriesRef,
    snapshotActiveTurnId,
    loadedOnce,
    loading,
    busyDeliveryId,
    setBusyDeliveryId,
    commitSnapshot,
    applyOptimisticEdit,
    rollBackOptimisticEdit,
    syncQueue,
    refreshQueue,
  };
}

function QueueControlsContent({
  environmentId,
  bots,
  defaultAgentId,
  deliveries,
  deliveriesRef,
  snapshotActiveTurnId,
  selectedAgentId,
  loading,
  busyDeliveryId,
  channelId,
  activeTurnId,
  onSelectAgent,
  onRefresh,
  onCommitSnapshot,
  onApplyOptimisticEdit,
  onRollBackOptimisticEdit,
  onSetBusyDeliveryId,
  onInterruptActiveTurn,
  onChannelTaskAction,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId: string;
  readonly deliveries: readonly OpenBotQueueItem[];
  readonly deliveriesRef: RefObject<readonly OpenBotQueueItem[]>;
  readonly snapshotActiveTurnId?: string | null | undefined;
  readonly selectedAgentId: string;
  readonly loading: boolean;
  readonly busyDeliveryId: string | null;
  readonly channelId?: string | null | undefined;
  readonly activeTurnId?: string | null | undefined;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onRefresh: (agentId: string) => Promise<void>;
  readonly onCommitSnapshot: (agentId: string, snapshot: OpenBotQueueSnapshot) => void;
  readonly onApplyOptimisticEdit: (
    agentId: string,
    edit: OpenBotQueueEdit | null,
  ) => ShownQueueEdit | null;
  readonly onRollBackOptimisticEdit: (shown: ShownQueueEdit | null) => void;
  readonly onSetBusyDeliveryId: (id: string | null) => void;
  readonly onInterruptActiveTurn?: (() => Promise<void>) | undefined;
  readonly onChannelTaskAction?: OpenBotChannelTaskActionHandler | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canOperate = useAtomValue(
    serverEnvironment.openbotQueueAction.permissionAtom(environmentId),
  );
  const runQueue = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
  });
  const runQueueRelease = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
    reportDefect: false,
  });
  const [editing, setEditing] = useState<ActiveQueueEdit | null>(null);
  const activeEditRef = useRef<ActiveQueueEdit | null>(null);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveAgentId = selectedAgentId || defaultAgentId;
  const activeDeliveries = presentQueueDeliveries(deliveries);
  const reorderableIds = reorderableDmDeliveryIds(activeDeliveries, editing?.deliveryId ?? null);
  const resolvedActiveTurnId =
    snapshotActiveTurnId ??
    activeQueueTurnId(
      deliveries,
      effectiveAgentId,
      effectiveAgentId === defaultAgentId ? activeTurnId : null,
    );
  const resolvedActiveTurnIdRef = useRef<string | null>(resolvedActiveTurnId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep latest active turn id available to in-flight async steer/send-now race checks.
  useEffect(() => {
    resolvedActiveTurnIdRef.current = resolvedActiveTurnId;
  }, [resolvedActiveTurnId]);

  const firstDmQueued = activeDeliveries.find(
    (item) => !isChannelQueueItem(item) && item.status === "queued",
  );
  const isHeadEditedElsewhere =
    firstDmQueued !== undefined &&
    firstDmQueued.editing &&
    editing?.deliveryId !== firstDmQueued.deliveryId;

  const reportFailureToast = (
    fallbackTitle: string,
    result: AtomCommandResult<unknown, unknown>,
  ) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const detail = thrownErrorMessage(squashAtomCommandFailure(result), messages);
    toastManager.add({
      type: "error",
      title: fallbackTitle,
      ...(detail ? { description: detail } : {}),
    });
  };

  const releaseActiveEdit = (target?: ActiveQueueEdit | null) => {
    const current = target ?? activeEditRef.current;
    if (!current) return Promise.resolve(null);
    if (current.addedFiles.length > 0) {
      releaseDraftAttachments(current.addedFiles);
    }
    if (activeEditRef.current?.editId === current.editId) {
      activeEditRef.current = null;
    }
    return runQueueRelease({
      environmentId: current.environmentId,
      input: {
        _tag: "cancelEdit",
        agentId: current.agentId,
        deliveryId: current.deliveryId,
        editId: current.editId,
      },
    });
  };
  const releaseActiveEditStable = useStableCallback(releaseActiveEdit);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release held 60s server edit lock on unmount, collapse, sheet close, or bot switch.
  useEffect(() => {
    return () => {
      void releaseActiveEditStable();
    };
  }, [releaseActiveEditStable]);

  const handleBeginEdit = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId || isChannelQueueItem(item)) return;
    if (activeEditRef.current && activeEditRef.current.deliveryId !== item.deliveryId) {
      await releaseActiveEdit();
      setEditing(null);
    }
    const editId = randomUUID();
    onSetBusyDeliveryId(item.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "beginEdit",
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
        editId,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      const updatedItem =
        result.value.snapshot.deliveries.find((entry) => entry.deliveryId === item.deliveryId) ??
        item;
      const nextEdit: ActiveQueueEdit = {
        environmentId,
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
        editId,
        text: updatedItem.text,
        existingAttachments: updatedItem.attachments ?? [],
        removedAttachmentIds: [],
        addedFiles: [],
      };
      activeEditRef.current = nextEdit;
      onCommitSnapshot(effectiveAgentId, result.value.snapshot);
      setEditing(nextEdit);
      return;
    }
    reportFailureToast(gt`Could not start editing queued message`, result);
  };

  const handleAddEditFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !editing) return;
    const picked = Array.from(fileList);
    const nextStaged: ComposerFileAttachment[] = picked.map((file) => {
      const staged: ComposerFileAttachment = {
        type: "file",
        id: randomUUID(),
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        sizeBytes: file.size,
        file,
      };
      startAttachmentUpload({ environmentId, image: staged });
      return staged;
    });
    setEditing((prev) => {
      if (!prev) return null;
      const next = { ...prev, addedFiles: [...prev.addedFiles, ...nextStaged] };
      activeEditRef.current = next;
      return next;
    });
  };

  const handleSaveEdit = async () => {
    if (!editing || !effectiveAgentId) return;
    const currentEdit = editing;
    const snapshot = { agentId: currentEdit.agentId, deliveries: [...deliveriesRef.current] };
    const shown = onApplyOptimisticEdit(
      currentEdit.agentId,
      editTextQueueEdit(snapshot, currentEdit.deliveryId, currentEdit.text),
    );
    onSetBusyDeliveryId(currentEdit.deliveryId);
    let attachmentDraftIds: string[] | undefined;
    if (currentEdit.addedFiles.length > 0) {
      await awaitAttachmentUploads(currentEdit.addedFiles.map((file) => file.id));
      const uploaded = getUploadedAttachments({
        environmentId,
        images: currentEdit.addedFiles,
      });
      if (!uploaded) {
        onSetBusyDeliveryId(null);
        onRollBackOptimisticEdit(shown);
        toastManager.add({
          type: "error",
          title: gt`One or more attachments failed to upload`,
        });
        return;
      }
      attachmentDraftIds = uploaded.map((att) => att.id);
    }
    const removedSet = new Set(currentEdit.removedAttachmentIds);
    const hasAttachmentChanges =
      currentEdit.removedAttachmentIds.length > 0 ||
      (attachmentDraftIds !== undefined && attachmentDraftIds.length > 0);
    const keepAttachmentIds = hasAttachmentChanges
      ? currentEdit.existingAttachments
          .filter((att) => !removedSet.has(att.id))
          .map((att) => att.id)
      : undefined;
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "saveEdit",
        agentId: currentEdit.agentId,
        deliveryId: currentEdit.deliveryId,
        editId: currentEdit.editId,
        text: currentEdit.text,
        ...(keepAttachmentIds !== undefined ? { keepAttachmentIds } : {}),
        ...(currentEdit.removedAttachmentIds.length > 0
          ? { removeAttachmentIds: [...currentEdit.removedAttachmentIds] }
          : {}),
        ...(attachmentDraftIds && attachmentDraftIds.length > 0 ? { attachmentDraftIds } : {}),
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      if (activeEditRef.current?.editId === currentEdit.editId) {
        activeEditRef.current = null;
      }
      onCommitSnapshot(currentEdit.agentId, result.value.snapshot);
      setEditing(null);
      toastManager.add({ type: "success", title: gt`Queued message updated` });
      return;
    }
    onRollBackOptimisticEdit(shown);
    reportFailureToast(gt`Could not save queued message`, result);
  };

  const handleCancelEdit = async () => {
    if (!editing) return;
    const currentEdit = editing;
    onSetBusyDeliveryId(currentEdit.deliveryId);
    const result = await releaseActiveEdit(currentEdit);
    onSetBusyDeliveryId(null);
    if (result && result._tag === "Success") {
      onCommitSnapshot(currentEdit.agentId, result.value.snapshot);
    }
    setEditing(null);
  };

  const handleMove = async (deliveryId: string, delta: -1 | 1) => {
    if (!canOperate || !effectiveAgentId) return;
    const ids = [...reorderableIds];
    const index = ids.indexOf(deliveryId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const moved = ids[index]!;
    ids[index] = ids[target]!;
    ids[target] = moved;
    const snapshot = { agentId: effectiveAgentId, deliveries: [...deliveriesRef.current] };
    const shown = onApplyOptimisticEdit(effectiveAgentId, reorderQueueEdit(snapshot, ids));
    onSetBusyDeliveryId(deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "reorder",
        agentId: effectiveAgentId,
        deliveryIds: ids,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      onCommitSnapshot(effectiveAgentId, result.value.snapshot);
      return;
    }
    onRollBackOptimisticEdit(shown);
    reportFailureToast(gt`Could not reorder queued messages`, result);
  };

  const handlePromoteToTask = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId || isChannelQueueItem(item)) return;
    onSetBusyDeliveryId(item.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "promoteToTask",
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      onCommitSnapshot(effectiveAgentId, result.value.snapshot);
      if (result.value._tag === "promoted") {
        toastManager.add({
          type: "success",
          title: gt`Promoted queued message to independent task`,
        });
      }
      return;
    }
    reportFailureToast(gt`Could not promote queued message`, result);
  };

  const handleSteer = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId || isChannelQueueItem(item)) return;
    const expectedTurnId = resolvedActiveTurnIdRef.current;
    if (!expectedTurnId) return;
    const snapshot = { agentId: effectiveAgentId, deliveries: [...deliveriesRef.current] };
    const shown = onApplyOptimisticEdit(
      effectiveAgentId,
      steerQueueEdit(snapshot, item.deliveryId, expectedTurnId),
    );
    onSetBusyDeliveryId(item.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "steer",
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
        expectedTurnId,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      onCommitSnapshot(effectiveAgentId, result.value.snapshot);
      if (result.value._tag === "steered") {
        if (result.value.quiet) {
          return;
        }
        if (
          result.value.outcome === "rejected" &&
          resolvedActiveTurnIdRef.current !== expectedTurnId
        ) {
          return;
        }
        toastManager.add({
          type: result.value.outcome === "accepted" ? "success" : "info",
          title:
            result.value.outcome === "accepted"
              ? gt`Queued message steered into active turn`
              : result.value.outcome === "rejected"
                ? gt`Active turn could not be steered; message remains queued`
                : gt`Steer request sent`,
        });
      }
      return;
    }
    onRollBackOptimisticEdit(shown);
    if (isAtomCommandInterrupted(result)) return;
    if (resolvedActiveTurnIdRef.current !== expectedTurnId) return;
    const currentItem = deliveriesRef.current.find((entry) => entry.deliveryId === item.deliveryId);
    if (currentItem && currentItem.status !== "queued") return;
    if (isQuietSteerRefusal(squashAtomCommandFailure(result))) return;
    reportFailureToast(gt`Could not steer queued message`, result);
  };

  const handleSendNow = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId || isChannelQueueItem(item) || isHeadEditedElsewhere) {
      return;
    }
    const expectedTurnId = resolvedActiveTurnIdRef.current;
    onSetBusyDeliveryId(item.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "sendNow",
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
        ...(expectedTurnId ? { expectedTurnId } : {}),
      },
    });
    if (result._tag !== "Success") {
      onSetBusyDeliveryId(null);
      reportFailureToast(gt`Could not send queued message now`, result);
      return;
    }
    onCommitSnapshot(effectiveAgentId, result.value.snapshot);
    if (
      result.value._tag === "sentNow" &&
      !result.value.interrupted &&
      expectedTurnId &&
      onInterruptActiveTurn
    ) {
      await onInterruptActiveTurn();
      await onRefresh(effectiveAgentId);
    }
    onSetBusyDeliveryId(null);
  };

  const handleCancel = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId || isChannelQueueItem(item)) return;
    if (item.editing && editing?.deliveryId !== item.deliveryId) {
      const confirmed = await Promise.resolve(
        requestConfirmDialog(
          gt`This queued message is currently being edited elsewhere. Cancel it anyway?`,
          { variant: "destructive" },
        ),
      );
      if (!confirmed) return;
    }
    const snapshot = { agentId: effectiveAgentId, deliveries: [...deliveriesRef.current] };
    const shown = onApplyOptimisticEdit(
      effectiveAgentId,
      cancelQueueEdit(snapshot, item.deliveryId),
    );
    onSetBusyDeliveryId(item.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "cancel",
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      if (activeEditRef.current?.deliveryId === item.deliveryId) {
        activeEditRef.current = null;
      }
      onCommitSnapshot(effectiveAgentId, result.value.snapshot);
      if (editing?.deliveryId === item.deliveryId) setEditing(null);
      toastManager.add({ type: "info", title: gt`Queued message cancelled` });
      return;
    }
    onRollBackOptimisticEdit(shown);
    reportFailureToast(gt`Could not cancel queued message`, result);
  };

  const handleChannelTaskControl = async (item: OpenBotQueueItem, action: "stop" | "cancel") => {
    if (!item.taskId || !onChannelTaskAction) return;
    onSetBusyDeliveryId(item.deliveryId);
    const ok = await onChannelTaskAction(item.taskId, action);
    onSetBusyDeliveryId(null);
    if (ok && effectiveAgentId) {
      await onRefresh(effectiveAgentId);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {bots.length > 1 ? (
            <Select
              value={effectiveAgentId}
              disabled={loading}
              onValueChange={(value) => {
                if (value && value !== effectiveAgentId) {
                  void releaseActiveEdit();
                  setEditing(null);
                  onSelectAgent(value);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Bot queue`}>
                <SelectValue>
                  {(value: string) => bots.find((bot) => bot.id === value)?.name ?? value}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {bots.map((bot) => (
                  <SelectItem key={bot.id} value={bot.id}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Badge size="sm" variant="secondary">
            <T>
              <Var>{activeDeliveries.length}</Var> queued
            </T>
          </Badge>
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={loading || !effectiveAgentId}
          aria-label={gt`Refresh queued messages`}
          onClick={() => void onRefresh(effectiveAgentId)}
        >
          <RefreshCwIcon className="size-3" aria-hidden />
          <T>Refresh</T>
        </Button>
      </div>

      {activeDeliveries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {loading ? (
            <T>Loading queued messages…</T>
          ) : (
            <T>No queued messages waiting for this bot.</T>
          )}
        </p>
      ) : (
        <div className="space-y-1.5">
          {activeDeliveries.map((item) => {
            const isChannelItem = isChannelQueueItem(item);
            const isEditingHere = !isChannelItem && editing?.deliveryId === item.deliveryId;
            const isEditedElsewhere = !isChannelItem && item.editing && !isEditingHere;
            const isBusy = busyDeliveryId === item.deliveryId;
            const actionable =
              !isChannelItem && item.status === "queued" && !isEditedElsewhere && !isBusy;
            const canSteerNow = actionable && resolvedActiveTurnId !== null;
            const canSendNow = actionable && !isHeadEditedElsewhere;
            const reorderIndex = reorderableIds.indexOf(item.deliveryId);
            const canActOnChannelTask =
              isChannelItem &&
              item.taskId !== null &&
              channelId != null &&
              item.channelId === channelId &&
              onChannelTaskAction !== undefined;
            return (
              <div
                key={item.deliveryId}
                className="space-y-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 text-xs"
                onKeyDown={(event) => {
                  if (!actionable || !event.altKey) return;
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    void handleMove(item.deliveryId, -1);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    void handleMove(item.deliveryId, 1);
                  }
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge size="sm" variant={item.status === "starting" ? "info" : "secondary"}>
                        {item.status === "starting" ? <T>Steering</T> : <T>Queued</T>}
                      </Badge>
                      {isChannelItem ? (
                        <Badge size="sm" variant="outline">
                          <T>Channel task</T>
                        </Badge>
                      ) : null}
                      {isEditedElsewhere ? (
                        <Badge size="sm" variant="warning">
                          <T>Editing</T>
                        </Badge>
                      ) : null}
                      {item.attachmentCount > 0 ? (
                        <Badge size="sm" variant="outline">
                          <T>
                            <Var>{item.attachmentCount}</Var> files
                          </T>
                        </Badge>
                      ) : null}
                    </div>
                    {!isEditingHere ? (
                      <p className="line-clamp-2 whitespace-pre-wrap text-foreground">
                        {item.text || gt`(attachment only)`}
                      </p>
                    ) : null}
                  </div>
                  {isChannelItem ? (
                    canActOnChannelTask ? (
                      <div className="flex shrink-0 items-center gap-0.5">
                        {item.status === "starting" ? (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={isBusy}
                            aria-label={gt`Stop channel task`}
                            title={gt`Stop channel task`}
                            onClick={() => void handleChannelTaskControl(item, "stop")}
                          >
                            <SquareIcon aria-hidden />
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost-destructive"
                            disabled={isBusy}
                            aria-label={gt`Cancel channel task`}
                            title={gt`Cancel channel task`}
                            onClick={() => void handleChannelTaskControl(item, "cancel")}
                          >
                            <Trash2Icon aria-hidden />
                          </Button>
                        )}
                      </div>
                    ) : (
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        <T>Managed in channel</T>
                      </span>
                    )
                  ) : canOperate && !isEditingHere ? (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={!actionable || reorderIndex <= 0}
                        aria-label={gt`Move queued message up`}
                        title={gt`Move up`}
                        onClick={() => void handleMove(item.deliveryId, -1)}
                      >
                        <ArrowUpIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={
                          !actionable ||
                          reorderIndex < 0 ||
                          reorderIndex >= reorderableIds.length - 1
                        }
                        aria-label={gt`Move queued message down`}
                        title={gt`Move down`}
                        onClick={() => void handleMove(item.deliveryId, 1)}
                      >
                        <ArrowDownIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={!canSteerNow}
                        aria-label={gt`Steer active turn with queued message`}
                        title={gt`Steer now`}
                        onClick={() => void handleSteer(item)}
                      >
                        <CornerUpRightIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={!canSendNow}
                        aria-label={gt`Send queued message now`}
                        title={gt`Send now`}
                        onClick={() => void handleSendNow(item)}
                      >
                        <ZapIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={!actionable}
                        aria-label={gt`Promote queued message to task`}
                        title={gt`Promote to task`}
                        onClick={() => void handlePromoteToTask(item)}
                      >
                        <PlusIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={!actionable}
                        aria-label={gt`Edit queued message`}
                        title={gt`Edit`}
                        onClick={() => void handleBeginEdit(item)}
                      >
                        <PencilIcon aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-destructive"
                        disabled={item.status !== "queued" || isBusy}
                        aria-label={gt`Cancel queued message`}
                        title={gt`Cancel`}
                        onClick={() => void handleCancel(item)}
                      >
                        <Trash2Icon aria-hidden />
                      </Button>
                    </div>
                  ) : null}
                </div>

                {isEditingHere ? (
                  <div className="space-y-1.5">
                    <Textarea
                      rows={2}
                      value={editing.text}
                      disabled={isBusy}
                      aria-label={gt`Edit queued message text`}
                      onChange={(event) =>
                        setEditing((prev) => {
                          if (!prev) return null;
                          const next = { ...prev, text: event.target.value };
                          activeEditRef.current = next;
                          return next;
                        })
                      }
                    />
                    {editing.existingAttachments.length > 0 || editing.addedFiles.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {editing.existingAttachments.map((att) => {
                          const removed = editing.removedAttachmentIds.includes(att.id);
                          return (
                            <span key={att.id} className={removed ? "opacity-60" : undefined}>
                              <Badge size="sm" variant={removed ? "outline" : "secondary"}>
                                <PaperclipIcon className="size-3" aria-hidden />
                                <span
                                  className={cn("max-w-36 truncate", removed && "line-through")}
                                >
                                  {att.name}
                                </span>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  aria-label={
                                    removed
                                      ? gt`Restore ${{ name: att.name }}`
                                      : gt`Remove ${{ name: att.name }}`
                                  }
                                  onClick={() =>
                                    setEditing((prev) => {
                                      if (!prev) return null;
                                      const nextRemoved = removed
                                        ? prev.removedAttachmentIds.filter((id) => id !== att.id)
                                        : [...prev.removedAttachmentIds, att.id];
                                      const next = { ...prev, removedAttachmentIds: nextRemoved };
                                      activeEditRef.current = next;
                                      return next;
                                    })
                                  }
                                >
                                  {removed ? (
                                    <RotateCcwIcon className="size-3" aria-hidden />
                                  ) : (
                                    <XIcon className="size-3" aria-hidden />
                                  )}
                                </button>
                              </Badge>
                            </span>
                          );
                        })}
                        {editing.addedFiles.map((file) => (
                          <Badge key={file.id} size="sm" variant="info">
                            <PaperclipIcon className="size-3" aria-hidden />
                            <span className="max-w-36 truncate">{file.name}</span>
                            <button
                              type="button"
                              disabled={isBusy}
                              aria-label={gt`Remove ${{ name: file.name }}`}
                              onClick={() => {
                                releaseDraftAttachments([file]);
                                setEditing((prev) => {
                                  if (!prev) return null;
                                  const next = {
                                    ...prev,
                                    addedFiles: prev.addedFiles.filter(
                                      (candidate) => candidate.id !== file.id,
                                    ),
                                  };
                                  activeEditRef.current = next;
                                  return next;
                                });
                              }}
                            >
                              <XIcon className="size-3" aria-hidden />
                            </button>
                          </Badge>
                        ))}
                      </div>
                    ) : null}
                    <div className="flex items-center justify-between gap-1.5">
                      <div>
                        <input
                          ref={editFileInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={(event) => {
                            handleAddEditFiles(event.target.files);
                            event.target.value = "";
                          }}
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => editFileInputRef.current?.click()}
                        >
                          <PaperclipIcon className="size-3" aria-hidden />
                          <T>Attach</T>
                        </Button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => void handleCancelEdit()}
                        >
                          <XIcon className="size-3" aria-hidden />
                          <T>Cancel</T>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          disabled={isBusy}
                          onClick={() => void handleSaveEdit()}
                        >
                          <CheckIcon className="size-3" aria-hidden />
                          <T>Save</T>
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function OpenBotQueueBar({
  environmentId,
  bots,
  defaultAgentId,
  queuedCountHint = 0,
  channelId,
  activeTurnId,
  liveSignal,
  onInterruptActiveTurn,
  onChannelTaskAction,
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId?: string | null | undefined;
  readonly queuedCountHint?: number | undefined;
  readonly channelId?: string | null | undefined;
  readonly activeTurnId?: string | null | undefined;
  readonly liveSignal?: unknown;
  readonly onInterruptActiveTurn?: (() => Promise<void>) | undefined;
  readonly onChannelTaskAction?: OpenBotChannelTaskActionHandler | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState("");

  const fallbackAgentId =
    defaultAgentId && bots.some((bot) => bot.id === defaultAgentId)
      ? defaultAgentId
      : (bots[0]?.id ?? "");
  const effectiveAgentId = bots.some((bot) => bot.id === selectedAgentId)
    ? selectedAgentId
    : fallbackAgentId;

  const [lastCount, setLastCount] = useState(queuedCountHint);
  const queue = useOpenBotQueueState({
    environmentId,
    effectiveAgentId,
    enabled: Boolean(effectiveAgentId),
    pollActive: expanded || activeTurnId != null || lastCount > 0 || queuedCountHint > 0,
    liveSignal,
  });

  const activeCount = presentQueueDeliveries(queue.deliveries).length;
  if (queue.loadedOnce && activeCount !== lastCount) {
    setLastCount(activeCount);
  }

  if (!effectiveAgentId) return null;

  const displayCount = queue.loadedOnce ? activeCount : Math.max(activeCount, queuedCountHint);

  if (!expanded && displayCount === 0) return null;

  const handleToggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) {
      void queue.refreshQueue(effectiveAgentId);
    }
  };

  return (
    <section
      aria-label={gt`Queued messages`}
      className={cn("rounded-xl border border-border/70 bg-muted/25 px-3 py-1.5", className)}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={handleToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ListOrderedIcon className="size-3.5 shrink-0" aria-hidden />
          <span>
            <T>Queued messages</T>
          </span>
          {displayCount > 0 ? (
            <Badge size="sm" variant="secondary">
              {displayCount}
            </Badge>
          ) : null}
          {expanded ? (
            <ChevronUpIcon className="ms-auto size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronDownIcon className="ms-auto size-3.5 shrink-0" aria-hidden />
          )}
        </button>
      </div>

      {expanded ? (
        <div className="mt-2 border-t border-border/60 pt-2">
          <QueueControlsContent
            key={`${environmentId}:${effectiveAgentId}`}
            environmentId={environmentId}
            bots={bots}
            defaultAgentId={fallbackAgentId}
            deliveries={queue.deliveries}
            deliveriesRef={queue.deliveriesRef}
            snapshotActiveTurnId={queue.snapshotActiveTurnId}
            selectedAgentId={effectiveAgentId}
            loading={queue.loading}
            busyDeliveryId={queue.busyDeliveryId}
            channelId={channelId}
            activeTurnId={activeTurnId}
            onSelectAgent={(agentId) => {
              setSelectedAgentId(agentId);
              void queue.refreshQueue(agentId);
            }}
            onRefresh={queue.refreshQueue}
            onCommitSnapshot={queue.commitSnapshot}
            onApplyOptimisticEdit={queue.applyOptimisticEdit}
            onRollBackOptimisticEdit={queue.rollBackOptimisticEdit}
            onSetBusyDeliveryId={queue.setBusyDeliveryId}
            onInterruptActiveTurn={onInterruptActiveTurn}
            onChannelTaskAction={onChannelTaskAction}
          />
        </div>
      ) : null}
    </section>
  );
}

export function OpenBotQueueHeaderButton({
  environmentId,
  bot,
  bots,
  defaultAgentId,
  channelId,
  activeTurnId,
  liveSignal,
  onInterruptActiveTurn,
  onChannelTaskAction,
  size = "icon-xs",
}: {
  readonly environmentId: EnvironmentId;
  readonly bot?: Pick<OpenBotBot, "id" | "name"> | undefined;
  readonly bots?: ReadonlyArray<Pick<OpenBotBot, "id" | "name">> | undefined;
  readonly defaultAgentId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
  readonly activeTurnId?: string | null | undefined;
  readonly liveSignal?: unknown;
  readonly onInterruptActiveTurn?: (() => Promise<void>) | undefined;
  readonly onChannelTaskAction?: OpenBotChannelTaskActionHandler | undefined;
  readonly size?: "icon-xs" | "icon-sm" | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState("");

  const resolvedBots = bots && bots.length > 0 ? bots : bot ? [bot] : [];
  const fallbackAgentId =
    defaultAgentId && resolvedBots.some((item) => item.id === defaultAgentId)
      ? defaultAgentId
      : (resolvedBots[0]?.id ?? "");
  const effectiveAgentId = resolvedBots.some((item) => item.id === selectedAgentId)
    ? selectedAgentId
    : fallbackAgentId;
  const activeBot = resolvedBots.find((item) => item.id === effectiveAgentId) ?? resolvedBots[0];

  const queue = useOpenBotQueueState({
    environmentId,
    effectiveAgentId,
    enabled: open && Boolean(effectiveAgentId),
    pollActive: open,
    liveSignal,
  });

  if (!effectiveAgentId || !activeBot) return null;

  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size={size}
            variant="ghost"
            aria-label={
              resolvedBots.length === 1
                ? gt`Queued messages for ${{ name: activeBot.name }}`
                : gt`Queued messages`
            }
            onClick={() => {
              setOpen(true);
              void queue.refreshQueue(effectiveAgentId);
            }}
          />
        }
        label={
          <>
            <T>Queued messages</T>
          </>
        }
      >
        <ListOrderedIcon aria-hidden />
      </SharedTooltipTrigger>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup side="right" className="w-[min(90vw,28rem)]">
          <SheetHeader>
            <SheetTitle>
              <T>Queued messages</T>
            </SheetTitle>
            <SheetDescription>
              <T>
                Edit, reorder, steer, promote to task, or cancel pending messages for{" "}
                <Var>{activeBot.name}</Var>.
              </T>
            </SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
            {open ? (
              <QueueControlsContent
                key={`${environmentId}:${effectiveAgentId}`}
                environmentId={environmentId}
                bots={resolvedBots}
                defaultAgentId={fallbackAgentId}
                deliveries={queue.deliveries}
                deliveriesRef={queue.deliveriesRef}
                selectedAgentId={effectiveAgentId}
                loading={queue.loading}
                busyDeliveryId={queue.busyDeliveryId}
                channelId={channelId}
                activeTurnId={activeTurnId}
                onSelectAgent={(agentId) => {
                  setSelectedAgentId(agentId);
                  void queue.refreshQueue(agentId);
                }}
                onRefresh={queue.refreshQueue}
                onCommitSnapshot={queue.commitSnapshot}
                onApplyOptimisticEdit={queue.applyOptimisticEdit}
                onRollBackOptimisticEdit={queue.rollBackOptimisticEdit}
                onSetBusyDeliveryId={queue.setBusyDeliveryId}
                onInterruptActiveTurn={onInterruptActiveTurn}
                onChannelTaskAction={onChannelTaskAction}
              />
            ) : null}
          </div>
        </SheetPopup>
      </Sheet>
    </>
  );
}
