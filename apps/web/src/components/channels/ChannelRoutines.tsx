import type { CalendarSelection, CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotRoutineTarget,
  type OpenBotChannelRoutine,
  type OpenBotChannelRoutineInput,
  type OpenBotChannelRoutineRunStatus,
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
} from "@t3tools/contracts";
import {
  ROUTINE_KINDS,
  ROUTINE_DRAFT_KINDS,
  routineScheduleFields,
  botRoutineMessages as botLabels,
  routineSave,
  type RoutineSave,
  routineScheduleHint,
  routineScheduleSummary,
  routineScheduleToDraft,
  switchDraftKind,
  type RoutineScheduleDraft,
} from "@t3tools/shared/openbotRoutineSchedule";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronRightIcon,
  HistoryIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { reportChannelFailure } from "./ChannelDialog";

type RoutineChange = OpenBotChannelRoutineInput["change"];

export function useRunStatusLabel() {
  const gt = useGT();
  return (status: OpenBotChannelRoutineRunStatus) => {
    switch (status) {
      case "queued":
        return gt`Queued`;
      case "running":
        return gt`Running`;
      case "needs-attention":
        return gt`Needs attention`;
      case "succeeded":
        return gt`Succeeded`;
      case "failed":
        return gt`Failed`;
      case "interrupted":
        return gt`Interrupted`;
      case "cancelled":
        return gt`Cancelled`;
    }
  };
}

export function runStatusVariant(
  status: OpenBotChannelRoutineRunStatus,
): "default" | "outline" | "secondary" | "success" | "warning" | "error" {
  switch (status) {
    case "succeeded":
      return "success";
    case "failed":
      return "error";
    case "needs-attention":
      return "warning";
    case "running":
      return "default";
    case "queued":
    case "interrupted":
    case "cancelled":
      return "outline";
  }
}

function RoutineRunsList(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly routineId: string;
}) {
  const settings = useClientSettings();
  const statusLabel = useRunStatusLabel();
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { ...props.target, routineId: props.routineId, limit: 10 },
    }),
  );

  if (runsQuery.isPending && runsQuery.data === null) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        <T>Loading runs…</T>
      </p>
    );
  }
  const runs = runsQuery.data?.runs ?? [];
  if (runs.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No runs yet.</T>
      </p>
    );
  }
  return (
    <ul className="grid gap-1.5 rounded-md bg-muted/40 p-2">
      {runs.map((run) => (
        <li key={run.id} className="grid gap-0.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <Badge size="sm" variant={runStatusVariant(run.status)}>
              {statusLabel(run.status)}
            </Badge>
            <span className="text-muted-foreground">
              {formatDateTimeTimestamp(run.createdAt, settings.timestampFormat)}
            </span>
          </div>
          {run.error ? <p className="text-destructive">{run.error}</p> : null}
        </li>
      ))}
    </ul>
  );
}

function RoutineEditor(props: {
  readonly slot?: CalendarSlot | undefined;
  readonly forBot: boolean;
  readonly onRemoveScript: (routineId: string) => Promise<boolean>;
  readonly initial: OpenBotChannelRoutine | null;
  readonly saving: boolean;
  readonly onSave: (change: RoutineSave) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nameId = useId();
  const instructionId = useId();
  const activeId = useId();
  const separateId = useId();
  const limitPolicyId = useId();
  const missedPolicyId = useId();

  const [name, setName] = useState(props.initial?.name ?? "");
  const [instruction, setInstruction] = useState(props.initial?.instruction ?? "");
  const savedBot = props.initial && "botId" in props.initial ? props.initial : null;
  const [separate, setSeparate] = useState(savedBot?.runIn == "thread");
  const [removed, setRemoved] = useState(false);
  const removeScript = async () => {
    if (savedBot && (await props.onRemoveScript(savedBot.id))) setRemoved(true);
  };
  const [active, setActive] = useState(props.initial?.active ?? true);
  const [limitPolicy, setLimitPolicy] = useState<OpenBotRoutineLimitPolicy>(
    props.initial?.limitPolicy ?? "wait",
  );
  const [missedPolicy, setMissedPolicy] = useState<OpenBotRoutineMissedPolicy>(
    props.initial?.missedPolicy ?? (props.slot ? "run-once" : "skip"),
  );
  const [edited, setSchedule] = useState<RoutineScheduleDraft | null>(props.slot ?? null);
  const schedule = edited ?? routineScheduleToDraft(props.initial?.trigger.schedule);
  const fields = routineScheduleFields(schedule, m);
  const hint = routineScheduleHint(schedule, m);
  const trimmedName = name.trim();
  const trimmedInstruction = instruction.trim();
  const canSubmit =
    !props.saving &&
    trimmedName.length > 0 &&
    trimmedInstruction.length > 0 &&
    fields.every((field) => field.type == "choices" || field.valid);

  const save = () =>
    props.onSave(
      routineSave(
        props.initial,
        { name: trimmedName, instruction: trimmedInstruction, active, limitPolicy, missedPolicy },
        edited,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        props.forBot ? separate : undefined,
      ),
    );

  return (
    <form
      className="grid gap-3 rounded-lg border p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        // The dialog renders through a portal, so its submit still bubbles into the outer form.
        event.stopPropagation();
        if (!canSubmit) return;
        await save();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={nameId}>
          <T>Routine name</T>
        </Label>
        <Input
          id={nameId}
          autoFocus
          placeholder={gt`Such as Daily standup`}
          maxLength={OPENBOT_ROUTINE_NAME_MAX_LENGTH}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={instructionId}>
          <T>Instruction</T>
        </Label>
        <Textarea
          id={instructionId}
          rows={3}
          placeholder={
            props.forBot
              ? gt`What should the bot work on when this runs?`
              : gt`What should the channel work on when this runs?`
          }
          maxLength={OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH}
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <span className="text-sm font-medium">
          <T>Schedule</T>
        </span>
        <Select
          value={schedule.kind}
          onValueChange={(next) => {
            if (!next || next == schedule.kind) return;
            if (next == "once") setMissedPolicy("run-once");
            setSchedule(switchDraftKind(schedule, next, new Date()));
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Frequency`}>
            <SelectValue>{m(ROUTINE_KINDS[schedule.kind])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            {ROUTINE_DRAFT_KINDS.map((kind) => (
              <SelectItem key={kind} value={kind}>
                {m(ROUTINE_KINDS[kind])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <div className="flex flex-wrap gap-2">
          {fields.map((field) => (
            <div
              className={
                field.type == "text" || (field.type == "choices" && field.multiple)
                  ? "grid w-full gap-1"
                  : "grid gap-1"
              }
              key={field.label}
            >
              <span className="text-xs text-muted-foreground">{field.label}</span>
              {field.type != "choices" ? (
                <Input
                  type={field.type}
                  size="sm"
                  font={field.type == "text" ? "mono" : "default"}
                  aria-label={field.label}
                  min={field.min}
                  max={field.max}
                  maxLength={field.maxLength}
                  value={field.value}
                  placeholder={field.type == "text" ? "0 9 * * 1-5" : undefined}
                  onChange={(event) => setSchedule(field.change(event.target.value))}
                />
              ) : field.multiple ? (
                <div className="flex flex-wrap gap-1">
                  {field.options.map((option) => (
                    <Button
                      key={option.value}
                      type="button"
                      size="xs"
                      variant={option.selected ? "default" : "outline"}
                      aria-pressed={option.selected}
                      onClick={() => setSchedule(option.select())}
                    >
                      {option.label}
                    </Button>
                  ))}
                </div>
              ) : (
                <Select
                  value={field.options.find((option) => option.selected)?.value}
                  onValueChange={(value) => {
                    const option = field.options.find((option) => option.value == value);
                    if (option) setSchedule(option.select());
                  }}
                >
                  <SelectTrigger size="sm" aria-label={field.label}>
                    <SelectValue>
                      {field.options.find((option) => option.selected)?.label}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {field.options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              )}
            </div>
          ))}
        </div>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      {schedule.kind != "once" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={limitPolicyId}>
            <T>If the account is at its limit</T>
          </Label>
          <Select
            value={limitPolicy}
            onValueChange={(value) => {
              if (value) setLimitPolicy(value);
            }}
          >
            <SelectTrigger id={limitPolicyId} size="sm">
              <SelectValue>
                {(value: string) =>
                  value == "wait" ? gt`Wait and run after the reset` : gt`Skip this run`
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="wait">{gt`Wait and run after the reset`}</SelectItem>
              <SelectItem value="skip">{gt`Skip this run`}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={missedPolicyId}>
          <T>If the server was offline at the scheduled time</T>
        </Label>
        <Select
          value={missedPolicy}
          onValueChange={(value) => {
            if (value) setMissedPolicy(value);
          }}
        >
          <SelectTrigger id={missedPolicyId} size="sm">
            <SelectValue>
              {(value: string) =>
                value == "skip" ? gt`Skip this run` : gt`Run once when the server starts`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            <SelectItem value="skip">{gt`Skip this run`}</SelectItem>
            <SelectItem value="run-once">{gt`Run once when the server starts`}</SelectItem>
          </SelectPopup>
        </Select>
      </div>
      {props.forBot ? (
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={separateId}>{m(botLabels.separate)}</Label>
          <Switch id={separateId} checked={separate} onCheckedChange={setSeparate} />
        </div>
      ) : null}
      {!removed && savedBot?.checkScript ? (
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">{m(botLabels.script)}</span>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 text-xs wrap-anywhere" dir="ltr">
              scripts/{savedBot.checkScript}
            </code>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={props.saving}
              onClick={() => void removeScript()}
            >
              {m(botLabels.remove)}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{m(botLabels.help)}</p>
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={activeId}>
          <T>Active</T>
        </Label>
        <Switch id={activeId} checked={active} onCheckedChange={setActive} />
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.saving}
          onClick={props.onCancel}
        >
          <T>Cancel</T>
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {props.initial ? <T>Save routine</T> : <T>Create routine</T>}
        </Button>
      </div>
    </form>
  );
}

export function ChannelRoutines(props: {
  readonly environmentId: EnvironmentId;
  readonly selection?: CalendarSelection;
  readonly onClose?: () => void;
  readonly target: OpenBotRoutineTarget;
  readonly name: string;
}) {
  const { target } = props;
  const forBot = "botId" in target;
  const gt = useGT();
  const settings = useClientSettings();
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({
      environmentId: props.environmentId,
      input: target,
    }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const routines = data?.routines ?? null;
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });

  const [open, setOpen] = useState(!!props.selection);
  const [editingId, setEditing] = useState<string | null>(
    props.selection?.slot ? "slot" : (props.selection?.routineId ?? null),
  );
  const editing =
    editingId == "new" || editingId == "slot"
      ? "new"
      : (routines?.find((row) => row.id == editingId) ?? null);
  const [expandedRunsId, setExpandedRunsId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const canManageScripts = useAtomValue(
    serverEnvironment.openbotRoutineAutomation.permissionAtom(props.environmentId),
  );
  const showAutomation = forBot && canManageScripts && data?.allowAutomation != null;
  const automation = useAtomCommand(serverEnvironment.openbotRoutineAutomation, {
    reportFailure: false,
  });
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied` }),
  });
  const scriptAction = async (
    action: { _tag: "configure"; enabled: boolean } | { _tag: "command"; routineId: string },
  ) => {
    if (!("botId" in target) || !canManageScripts) return;
    const input = { ...action, botId: target.botId };
    setSaving(true);
    const response = await automation({ environmentId: props.environmentId, input }).finally(() =>
      setSaving(false),
    );
    reportChannelFailure(
      m(action._tag == "command" ? botLabels.commandError : botLabels.automationError),
      response,
    );
    if (response._tag == "Success" && response.value != null) copyToClipboard(response.value);
  };

  const run = async (change: RoutineChange, failure: string) => {
    setSaving(true);
    const outcome = await changeRoutine({
      environmentId: props.environmentId,
      input: { ...target, change },
    }).finally(() => setSaving(false));
    reportChannelFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const removeScript = (routineId: string) =>
    run({ _tag: "update", routineId, checkScript: null }, m(botLabels.failed));

  const remove = async (routine: OpenBotChannelRoutine) => {
    const message = `${gt`Delete ${{ routine: routine.name }}?`}\n${forBot ? gt`Its schedule stops running. Existing chats stay with the bot.` : gt`Its schedule stops running. Existing messages stay in the channel.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await run({ _tag: "delete", routineId: routine.id }, gt`Could not delete the routine.`);
  };

  const testNow = async (routine: OpenBotChannelRoutine) => {
    const ok = await run({ _tag: "test", routineId: routine.id }, gt`Could not run the routine.`);
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Started ${{ routine: routine.name }}`,
      });
    }
  };

  const count = routines?.length ?? 0;

  return (
    <>
      {props.selection ? null : (
        <button
          type="button"
          className="-mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
          onClick={() => setOpen(true)}
        >
          <span className="grid gap-0.5">
            <span className="text-sm font-medium">
              <T>Routines</T>
            </span>
            <span className="text-xs text-muted-foreground">
              {forBot ? (
                <T>Scheduled work this bot runs automatically.</T>
              ) : (
                <T>Scheduled work this channel runs automatically.</T>
              )}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
            {routines === null ? null : (
              <T>
                <Var>{count}</Var> configured
              </T>
            )}
            <ChevronRightIcon aria-hidden className="size-4" />
          </span>
        </button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setEditing(null);
            setExpandedRunsId(null);
            props.onClose?.();
          }
        }}
      >
        <DialogPopup className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Routines</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Routines post their instruction to <Var>{props.name}</Var> on a schedule.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              {showAutomation && !editing ? (
                <div className="flex items-center justify-between gap-4">
                  <span className="grid gap-0.5">
                    <span className="text-sm font-medium">{m(botLabels.allowAutomation)}</span>
                    <span className="text-xs text-muted-foreground">
                      {m(botLabels.automationHelp)}
                    </span>
                  </span>
                  <Switch
                    aria-label={m(botLabels.allowAutomation)}
                    disabled={saving}
                    checked={data.allowAutomation}
                    onCheckedChange={(enabled) => void scriptAction({ _tag: "configure", enabled })}
                  />
                </div>
              ) : null}
              {editing !== null ? (
                <RoutineEditor
                  forBot={forBot}
                  onRemoveScript={removeScript}
                  key={editing === "new" ? "new" : editing.id}
                  initial={editing === "new" ? null : editing}
                  slot={editingId == "slot" ? props.selection?.slot : undefined}
                  saving={saving}
                  onCancel={() => setEditing(null)}
                  onSave={async (change) => {
                    const ok = await run(
                      change,
                      change._tag == "create"
                        ? gt`Could not create the routine.`
                        : gt`Could not update the routine.`,
                    );
                    if (ok) setEditing(null);
                    return ok;
                  }}
                />
              ) : (
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => setEditing("new")}
                  >
                    <PlusIcon aria-hidden />
                    <T>New routine</T>
                  </Button>
                </div>
              )}

              {routines === null ? (
                <p className="text-sm text-muted-foreground" role="status">
                  <T>Loading routines…</T>
                </p>
              ) : routines.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {forBot ? (
                    <T>No routines yet.</T>
                  ) : (
                    <T>No routines yet. Create one to run recurring work in this channel.</T>
                  )}
                </p>
              ) : (
                <ul className="divide-y">
                  {routines.map((routine) => {
                    const runsOpen = expandedRunsId === routine.id;
                    return (
                      <li key={routine.id} className="grid gap-2 py-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">{routine.name}</span>
                              {routine.active ? null : (
                                <Badge size="sm" variant="outline">
                                  <T>Paused</T>
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {routineScheduleSummary(routine.trigger.schedule, m)}
                            </p>
                            {routine.active ? (
                              <p className="text-xs text-muted-foreground">
                                <T>
                                  Next run:{" "}
                                  <Var>
                                    {formatDateTimeTimestamp(
                                      routine.trigger.nextRunAt,
                                      settings.timestampFormat,
                                    )}
                                  </Var>
                                </T>
                              </p>
                            ) : null}
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                              {routine.instruction}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Switch
                              aria-label={gt`Toggle ${{ routine: routine.name }}`}
                              checked={routine.active}
                              disabled={saving}
                              onCheckedChange={(active) =>
                                void run(
                                  { _tag: "update", routineId: routine.id, active },
                                  gt`Could not update the routine.`,
                                )
                              }
                            />
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={saving}
                              aria-label={gt`Run ${{ routine: routine.name }} now`}
                              onClick={() => void testNow(routine)}
                            >
                              <PlayIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Runs for ${{ routine: routine.name }}`}
                              onClick={() => setExpandedRunsId(runsOpen ? null : routine.id)}
                            >
                              <HistoryIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={saving}
                              aria-label={gt`Edit ${{ routine: routine.name }}`}
                              onClick={() => setEditing(routine.id)}
                            >
                              <PencilIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={saving}
                              aria-label={gt`Delete ${{ routine: routine.name }}`}
                              onClick={() => void remove(routine)}
                            >
                              <Trash2Icon aria-hidden />
                            </Button>
                          </div>
                        </div>
                        {showAutomation && data.allowAutomation ? (
                          <div>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={saving}
                              onClick={() =>
                                void scriptAction({ _tag: "command", routineId: routine.id })
                              }
                            >
                              {m(botLabels.copyCommand)}
                            </Button>
                          </div>
                        ) : null}
                        {runsOpen ? (
                          <RoutineRunsList
                            environmentId={props.environmentId}
                            target={target}
                            routineId={routine.id}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
