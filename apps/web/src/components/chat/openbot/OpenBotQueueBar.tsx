import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotBot, OpenBotQueueItem } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CornerUpRightIcon,
  ListOrderedIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { randomUUID } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";

function QueueControlsContent({
  environmentId,
  bots,
  defaultAgentId,
  deliveries,
  selectedAgentId,
  loading,
  busyDeliveryId,
  onSelectAgent,
  onRefresh,
  onSetDeliveries,
  onSetBusyDeliveryId,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId: string;
  readonly deliveries: readonly OpenBotQueueItem[];
  readonly selectedAgentId: string;
  readonly loading: boolean;
  readonly busyDeliveryId: string | null;
  readonly onSelectAgent: (agentId: string) => void;
  readonly onRefresh: (agentId: string) => Promise<void>;
  readonly onSetDeliveries: (items: readonly OpenBotQueueItem[]) => void;
  readonly onSetBusyDeliveryId: (id: string | null) => void;
}) {
  const gt = useGT();
  const canOperate = useAtomValue(
    serverEnvironment.openbotQueueAction.permissionAtom(environmentId),
  );
  const runQueue = useAtomCommand(serverEnvironment.openbotQueueAction);
  const [editing, setEditing] = useState<{
    readonly deliveryId: string;
    readonly editId: string;
    readonly text: string;
  } | null>(null);

  const effectiveAgentId = selectedAgentId || defaultAgentId;
  const activeDeliveries = deliveries.filter(
    (item) => item.status === "queued" || item.status === "starting",
  );
  const reorderableIds = activeDeliveries
    .filter(
      (item) =>
        item.status === "queued" && (!item.editing || editing?.deliveryId === item.deliveryId),
    )
    .map((item) => item.deliveryId);

  const handleBeginEdit = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId) return;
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
      onSetDeliveries(result.value.snapshot.deliveries);
      setEditing({ deliveryId: item.deliveryId, editId, text: item.text });
    }
  };

  const handleSaveEdit = async () => {
    if (!editing || !effectiveAgentId) return;
    onSetBusyDeliveryId(editing.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "saveEdit",
        agentId: effectiveAgentId,
        deliveryId: editing.deliveryId,
        editId: editing.editId,
        text: editing.text,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      onSetDeliveries(result.value.snapshot.deliveries);
      setEditing(null);
      toastManager.add({ type: "success", title: gt`Queued message updated` });
    }
  };

  const handleCancelEdit = async () => {
    if (!editing || !effectiveAgentId) return;
    onSetBusyDeliveryId(editing.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "cancelEdit",
        agentId: effectiveAgentId,
        deliveryId: editing.deliveryId,
        editId: editing.editId,
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      onSetDeliveries(result.value.snapshot.deliveries);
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
      onSetDeliveries(result.value.snapshot.deliveries);
    }
  };

  const handlePromoteToTask = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId) return;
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
      onSetDeliveries(result.value.snapshot.deliveries);
      if (result.value._tag === "promoted") {
        toastManager.add({
          type: "success",
          title: gt`Promoted queued message to independent task`,
        });
      }
    }
  };

  const handleSteer = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId) return;
    onSetBusyDeliveryId(item.deliveryId);
    const result = await runQueue({
      environmentId,
      input: {
        _tag: "steer",
        agentId: effectiveAgentId,
        deliveryId: item.deliveryId,
        ...(item.turnId ? { expectedTurnId: item.turnId } : {}),
      },
    });
    onSetBusyDeliveryId(null);
    if (result._tag === "Success") {
      onSetDeliveries(result.value.snapshot.deliveries);
      if (result.value._tag === "steered") {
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
    }
  };

  const handleCancel = async (item: OpenBotQueueItem) => {
    if (!canOperate || !effectiveAgentId) return;
    if (item.editing && editing?.deliveryId !== item.deliveryId) {
      const confirmed = await Promise.resolve(
        requestConfirmDialog(
          gt`This queued message is currently being edited elsewhere. Cancel it anyway?`,
          { variant: "destructive" },
        ),
      );
      if (!confirmed) return;
    }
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
      onSetDeliveries(result.value.snapshot.deliveries);
      if (editing?.deliveryId === item.deliveryId) setEditing(null);
      toastManager.add({ type: "info", title: gt`Queued message cancelled` });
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
                if (value) {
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
            const isEditingHere = editing?.deliveryId === item.deliveryId;
            const isEditedElsewhere = item.editing && !isEditingHere;
            const isBusy = busyDeliveryId === item.deliveryId;
            const actionable = item.status === "queued" && !isEditedElsewhere && !isBusy;
            const reorderIndex = reorderableIds.indexOf(item.deliveryId);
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
                  {canOperate && !isEditingHere ? (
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
                        disabled={!actionable}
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
                        setEditing((prev) => (prev ? { ...prev, text: event.target.value } : null))
                      }
                    />
                    <div className="flex items-center justify-end gap-1.5">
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
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId?: string | null | undefined;
  readonly queuedCountHint?: number | undefined;
}) {
  const gt = useGT();
  const runQueue = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
  });
  const [expanded, setExpanded] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [deliveries, setDeliveries] = useState<readonly OpenBotQueueItem[]>([]);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyDeliveryId, setBusyDeliveryId] = useState<string | null>(null);

  const fallbackAgentId =
    defaultAgentId && bots.some((bot) => bot.id === defaultAgentId)
      ? defaultAgentId
      : (bots[0]?.id ?? "");
  const effectiveAgentId = bots.some((bot) => bot.id === selectedAgentId)
    ? selectedAgentId
    : fallbackAgentId;

  if (!effectiveAgentId) return null;

  const loadQueue = async (agentId: string) => {
    if (!agentId) return;
    setLoading(true);
    const result = await runQueue({
      environmentId,
      input: { _tag: "list", agentId },
    });
    setLoading(false);
    setLoadedOnce(true);
    if (result._tag === "Success") {
      setDeliveries(result.value.snapshot.deliveries);
    }
  };

  const activeCount = deliveries.filter(
    (item) => item.status === "queued" || item.status === "starting",
  ).length;
  const displayCount = loadedOnce ? activeCount : Math.max(activeCount, queuedCountHint);

  if (!expanded && displayCount === 0) return null;

  const handleToggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) {
      void loadQueue(effectiveAgentId);
    }
  };

  return (
    <section
      aria-label={gt`Queued messages`}
      className="rounded-xl border border-border/70 bg-muted/25 px-3 py-1.5"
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
            environmentId={environmentId}
            bots={bots}
            defaultAgentId={fallbackAgentId}
            deliveries={deliveries}
            selectedAgentId={effectiveAgentId}
            loading={loading}
            busyDeliveryId={busyDeliveryId}
            onSelectAgent={(agentId) => {
              setSelectedAgentId(agentId);
              void loadQueue(agentId);
            }}
            onRefresh={loadQueue}
            onSetDeliveries={setDeliveries}
            onSetBusyDeliveryId={setBusyDeliveryId}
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
  size = "icon-xs",
}: {
  readonly environmentId: EnvironmentId;
  readonly bot?: Pick<OpenBotBot, "id" | "name"> | undefined;
  readonly bots?: ReadonlyArray<Pick<OpenBotBot, "id" | "name">> | undefined;
  readonly defaultAgentId?: string | null | undefined;
  readonly size?: "icon-xs" | "icon-sm" | undefined;
}) {
  const gt = useGT();
  const runQueue = useAtomCommand(serverEnvironment.openbotQueueAction, {
    reportFailure: false,
  });
  const [open, setOpen] = useState(false);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [deliveries, setDeliveries] = useState<readonly OpenBotQueueItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyDeliveryId, setBusyDeliveryId] = useState<string | null>(null);

  const resolvedBots = bots && bots.length > 0 ? bots : bot ? [bot] : [];
  const fallbackAgentId =
    defaultAgentId && resolvedBots.some((item) => item.id === defaultAgentId)
      ? defaultAgentId
      : (resolvedBots[0]?.id ?? "");
  const effectiveAgentId = resolvedBots.some((item) => item.id === selectedAgentId)
    ? selectedAgentId
    : fallbackAgentId;
  const activeBot = resolvedBots.find((item) => item.id === effectiveAgentId) ?? resolvedBots[0];

  if (!effectiveAgentId || !activeBot) return null;

  const loadQueue = async (agentId: string) => {
    setLoading(true);
    const result = await runQueue({
      environmentId,
      input: { _tag: "list", agentId },
    });
    setLoading(false);
    if (result._tag === "Success") {
      setDeliveries(result.value.snapshot.deliveries);
    }
  };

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
              void loadQueue(effectiveAgentId);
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
            <QueueControlsContent
              environmentId={environmentId}
              bots={resolvedBots}
              defaultAgentId={fallbackAgentId}
              deliveries={deliveries}
              selectedAgentId={effectiveAgentId}
              loading={loading}
              busyDeliveryId={busyDeliveryId}
              onSelectAgent={(agentId) => {
                setSelectedAgentId(agentId);
                void loadQueue(agentId);
              }}
              onRefresh={loadQueue}
              onSetDeliveries={setDeliveries}
              onSetBusyDeliveryId={setBusyDeliveryId}
            />
          </div>
        </SheetPopup>
      </Sheet>
    </>
  );
}
