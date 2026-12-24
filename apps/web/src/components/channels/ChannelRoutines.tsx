import type { CalendarSelection, CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotRoutineCard } from "@t3tools/contracts/openbot";
import {
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type OpenBotRoutineTarget,
  type OpenBotWebhook,
  type OpenBotWebhookResult,
  type OpenBotWebhooks,
  type OpenBotChannelRoutineInput,
  type OpenBotChannelRoutineRunStatus,
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
} from "@t3tools/contracts/openbotChannels";
import {
  ROUTINE_KINDS,
  ROUTINE_DRAFT_KINDS,
  routineScheduleFields,
  botRoutineMessages as botLabels,
  submitRoutine,
  type RoutineSubmit,
  type RoutineRow,
  type WebhookChange,
  type WebhookAction,
  webhookMessages as wh,
  webhookDraft,
  eventFilterDraftsValid,
  webhookReceiptLabel,
  webhookCommand,
  type WebhookSecret,
  webhookSecretAfter,
  routineScheduleHint,
  routineScheduleSummary,
  routineScheduleToDraft,
  switchDraftKind,
  type RoutineScheduleDraft,
} from "@t3tools/shared/openbotRoutineSchedule";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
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
import {
  RoutineDeliveryRow,
  RoutineResultDestinationField,
  RoutineResultDestinationSection,
  useRoutineDeliveries,
} from "./ChannelRoutineResults";

const noWebhooks = Atom.make(AsyncResult.initial<OpenBotWebhooks>());
type RoutineChange = OpenBotChannelRoutineInput["change"];

interface WebhookSecretUrlMeta {
  readonly routineId: string;
  readonly urlToken?: string;
  readonly urlWithSecret?: string;
}

function savedWebhookSecretUrlMeta(result: OpenBotWebhookResult): WebhookSecretUrlMeta | null {
  if (result._tag !== "saved" || !result.secret) return null;
  const record: Readonly<Record<string, unknown>> = result;
  const urlToken = typeof record.urlToken === "string" ? record.urlToken : undefined;
  const urlWithSecret = typeof record.urlWithSecret === "string" ? record.urlWithSecret : undefined;
  if (urlToken === undefined && urlWithSecret === undefined) return null;
  return {
    routineId: result.routineId,
    ...(urlToken !== undefined ? { urlToken } : {}),
    ...(urlWithSecret !== undefined ? { urlWithSecret } : {}),
  };
}

function resolveWebhookSecretUrl(
  meta: WebhookSecretUrlMeta | null,
  routineId: string,
  routineUrl: string | null | undefined,
): string | null {
  if (!meta || meta.routineId !== routineId) return null;
  if (meta.urlWithSecret) return meta.urlWithSecret;
  return routineUrl && meta.urlToken ? `${routineUrl}/${meta.urlToken}` : null;
}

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
  readonly canManageResultDestinations: boolean;
}) {
  const settings = useClientSettings();
  const statusLabel = useRunStatusLabel();
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { ...props.target, routineId: props.routineId, limit: 10 },
    }),
  );
  const deliveries = useRoutineDeliveries({
    enabled: props.canManageResultDestinations && "botId" in props.target,
    environmentId: props.environmentId,
    agentId: "botId" in props.target ? props.target.botId : null,
    routineId: props.routineId,
  });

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
      {runs.map((run) => {
        const delivery = deliveries.byRunId.get(run.id);
        return (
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
            {delivery ? (
              <RoutineDeliveryRow
                delivery={delivery}
                resending={deliveries.resendingRunId === run.id}
                onResend={(runId) => void deliveries.resend(runId)}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function RoutineEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly canManageResultDestinations: boolean;
  readonly slot?: CalendarSlot | undefined;
  readonly forBot: boolean;
  readonly onRemoveScript: (routineId: string) => Promise<boolean>;
  readonly initial: RoutineRow | null;
  readonly allowWebhook: boolean;
  readonly saving: boolean;
  readonly onSave: (change: RoutineSubmit) => Promise<boolean>;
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
  const [separate, setSeparate] = useState(
    props.initial && "runIn" in props.initial ? props.initial.runIn == "thread" : false,
  );
  const [hook, setHook] = useState(() => webhookDraft(props.initial));
  const adjustFilter = (index: number, value: Partial<(typeof hook.filters)[number]>) =>
    setHook({
      ...hook,
      filters: hook.filters.map((row, i) => (i == index ? { ...row, ...value } : row)),
    });
  const validFilters = eventFilterDraftsValid(hook.filters);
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
  const schedule =
    edited ??
    routineScheduleToDraft(
      props.initial && !("url" in props.initial) ? props.initial.trigger.schedule : undefined,
    );
  const fields = routineScheduleFields(schedule, m);
  const hint = routineScheduleHint(schedule, m);
  const trimmedName = name.trim();
  const trimmedInstruction = instruction.trim();
  const canSubmit =
    !props.saving &&
    trimmedName.length > 0 &&
    trimmedInstruction.length > 0 &&
    (hook.enabled ? validFilters : fields.every((field) => field.type == "choices" || field.valid));

  const save = () =>
    props.onSave(
      submitRoutine(
        props.initial,
        { name: trimmedName, instruction: trimmedInstruction, active, limitPolicy, missedPolicy },
        edited,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
        props.forBot ? separate : undefined,
        hook,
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
      {props.allowWebhook ? (
        <div className="grid gap-1.5">
          <Label>{m(wh.trigger)}</Label>
          <div role="group" aria-label={m(wh.trigger)} className="flex gap-1">
            {[false, true].map((enabled) => (
              <Button
                key={String(enabled)}
                type="button"
                size="sm"
                variant={hook.enabled == enabled ? "default" : "ghost"}
                aria-pressed={hook.enabled == enabled}
                onClick={() => setHook({ ...hook, enabled })}
              >
                {enabled ? m(wh.webhook) : m(wh.schedule)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {hook.enabled ? (
        <div className="grid gap-2">
          <p className="text-xs text-muted-foreground">{m(wh.help)}</p>
          <Label htmlFor={nameId + "-event-type"}>{m(wh.type)}</Label>
          <Input
            id={nameId + "-event-type"}
            placeholder={m(wh.any)}
            value={hook.eventType}
            maxLength={256}
            onChange={(event) => setHook({ ...hook, eventType: event.target.value })}
          />
          {hook.filters.length ? <Label>{m(wh.filters)}</Label> : null}
          {hook.filters.map((row, index) => (
            <div className="flex items-center gap-2" key={row.id}>
              <Input
                size="sm"
                font="mono"
                aria-label={m(wh.pointer)}
                placeholder="/repository/name"
                value={row.pointer}
                maxLength={2048}
                onChange={(event) => adjustFilter(index, { pointer: event.target.value })}
              />
              <Input
                size="sm"
                aria-label={m(wh.value)}
                placeholder={m(wh.value)}
                value={row.value}
                onChange={(event) => adjustFilter(index, { value: event.target.value })}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={m(wh.remove)}
                onClick={() =>
                  setHook({ ...hook, filters: hook.filters.filter((_, i) => i != index) })
                }
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
          ))}
          {!validFilters ? (
            <p role="alert" className="text-xs text-destructive">
              {m(wh.invalid)}
            </p>
          ) : null}
          <div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={hook.filters.length >= 128}
              onClick={() =>
                setHook({
                  ...hook,
                  nextId: hook.nextId + 1,
                  filters: [...hook.filters, { id: hook.nextId, pointer: "", value: "" }],
                })
              }
            >
              <PlusIcon aria-hidden />
              {m(wh.add)}
            </Button>
          </div>
        </div>
      ) : (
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
      )}
      {hook.enabled || schedule.kind != "once" ? (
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
      {!hook.enabled ? (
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
      ) : null}
      {props.forBot ? (
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={separateId}>{m(botLabels.separate)}</Label>
          <Switch id={separateId} checked={separate} onCheckedChange={setSeparate} />
        </div>
      ) : null}
      {!hook.enabled && !removed && savedBot?.checkScript ? (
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
      {"botId" in props.target && props.initial && props.canManageResultDestinations ? (
        <RoutineResultDestinationField
          environmentId={props.environmentId}
          agentId={props.target.botId}
          routineId={props.initial.id}
          disabled={props.saving}
        />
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
  readonly card?: OpenBotRoutineCard;
  readonly onClose?: () => void;
  readonly target: OpenBotRoutineTarget;
  readonly name?: string;
}) {
  const { target } = props;
  const { card } = props;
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
  const canManageWebhooks = useAtomValue(
    serverEnvironment.changeOpenBotWebhook.permissionAtom(props.environmentId),
  );
  const hookResult = useAtomValue(
    canManageWebhooks
      ? serverEnvironment.openbotWebhooks({ environmentId: props.environmentId, input: { target } })
      : noWebhooks,
  );
  const hooks = AsyncResult.getOrElse(hookResult, () => null);
  const [secret, setSecret] = useState<WebhookSecret | null>(null);
  const [secretUrlMeta, setSecretUrlMeta] = useState<WebhookSecretUrlMeta | null>(null);
  const activeSecretUrl = secret
    ? resolveWebhookSecretUrl(
        secretUrlMeta,
        secret.routineId,
        hooks?.routines.find((item) => item.id == secret.routineId)?.url,
      )
    : null;
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(props.environmentId),
  );
  const canManageResultDestinations = useAtomValue(
    serverEnvironment.openbotRoutineResultsAction.permissionAtom(props.environmentId),
  );
  const rows: readonly RoutineRow[] | null = data
    ? [...data.routines, ...(hooks?.routines ?? [])]
    : null;
  const routines = card && rows ? rows.filter((row) => row.id == card.routineId) : rows;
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
  const showAutomation = !card && forBot && canManageScripts && data?.allowAutomation != null;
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

  const changeWebhook = useAtomCommand(serverEnvironment.changeOpenBotWebhook, {
    reportFailure: false,
  });
  const webhookAction: WebhookAction = async (change) => {
    if (!canManageWebhooks) return null;
    setSaving(true);
    const input = { target, change };
    const response = await changeWebhook({ environmentId: props.environmentId, input }).finally(
      () => setSaving(false),
    );
    reportChannelFailure(m(wh.error), response);
    if (response._tag != "Success") return null;
    const result = response.value;
    const nextSecret = webhookSecretAfter(secret, change, result, hooks?.routines ?? []);
    setSecret(nextSecret);
    if (result._tag == "saved" && result.secret) {
      setSecretUrlMeta(savedWebhookSecretUrlMeta(result));
    } else if (nextSecret === null) {
      setSecretUrlMeta(null);
    }
    return result;
  };

  const run = async (
    change: RoutineChange | Extract<WebhookChange, { _tag: "save" }>,
    failure: string,
  ) => {
    if (change._tag == "save") return (await webhookAction(change)) != null;
    const command = webhookCommand(change, hooks?.routines);
    if (command) return (await webhookAction(command)) != null;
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

  const remove = async (routine: RoutineRow) => {
    const message = `${gt`Delete ${{ routine: routine.name }}?`}\n${"url" in routine ? m(wh.delete) : forBot ? gt`Its schedule stops running. Existing chats stay with the bot.` : gt`Its schedule stops running. Existing messages stay in the channel.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    await run({ _tag: "delete", routineId: routine.id }, gt`Could not delete the routine.`);
  };

  const testNow = async (routine: RoutineRow) => {
    const ok = await run({ _tag: "test", routineId: routine.id }, gt`Could not run the routine.`);
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Started ${{ routine: routine.name }}`,
      });
    }
  };

  const count = routines?.length ?? 0;
  if (card && (!count || !canEdit)) return null;
  const content = (
    <div className="grid gap-4">
      {showAutomation && !editing ? (
        <div className="flex items-center justify-between gap-4">
          <span className="grid gap-0.5">
            <span className="text-sm font-medium">{m(botLabels.allowAutomation)}</span>
            <span className="text-xs text-muted-foreground">{m(botLabels.automationHelp)}</span>
          </span>
          <Switch
            aria-label={m(botLabels.allowAutomation)}
            disabled={saving}
            checked={data.allowAutomation}
            onCheckedChange={(enabled) => void scriptAction({ _tag: "configure", enabled })}
          />
        </div>
      ) : null}
      {secret && canManageWebhooks ? (
        <div role="status" className="grid gap-2 rounded-lg border p-3">
          <Label>{m(wh.secret)}</Label>
          <p className="text-xs text-muted-foreground">{secret.name + " · " + m(wh.once)}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={() => copyToClipboard(secret.value)}>
              {m(wh.copySecret)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setSecret(null);
                setSecretUrlMeta(null);
              }}
            >
              {m(wh.close)}
            </Button>
          </div>
          {activeSecretUrl ? (
            <div className="grid gap-1.5 border-t pt-2">
              <Label>
                <T>URL with secret</T>
              </Label>
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  aria-label={gt`URL with secret`}
                  value={activeSecretUrl}
                  readOnly
                  size="sm"
                  font="mono"
                  onFocus={(event) => event.target.select()}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => copyToClipboard(activeSecretUrl)}
                >
                  <T>Copy URL with secret</T>
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                <T>
                  Give this URL to a sender that cannot make the OpenBot signature, such as Tally or
                  Gumroad. It accepts any JSON body or a form body.
                </T>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
      {editing !== null ? (
        <RoutineEditor
          environmentId={props.environmentId}
          target={target}
          canManageResultDestinations={canManageResultDestinations}
          allowWebhook={hooks?.enabled == true}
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
      ) : card || !canEdit ? null : (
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

      {card && editing ? null : routines === null ? (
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
                      {"url" in routine
                        ? m(wh.webhook) + " · " + (routine.trigger.eventType ?? m(wh.any))
                        : routineScheduleSummary(routine.trigger.schedule, m)}
                    </p>
                    {!("url" in routine) && routine.active ? (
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
                    {canEdit ? (
                      <>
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
                      </>
                    ) : null}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Runs for ${{ routine: routine.name }}`}
                      onClick={() => setExpandedRunsId(runsOpen ? null : routine.id)}
                    >
                      <HistoryIcon aria-hidden />
                    </Button>
                    {canEdit ? (
                      <>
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
                      </>
                    ) : null}
                  </div>
                </div>
                {"url" in routine && hooks?.enabled ? (
                  <WebhookSettings
                    inChat={!!card}
                    key={routine.id}
                    routine={routine}
                    secretUrl={
                      secret?.routineId == routine.id
                        ? resolveWebhookSecretUrl(secretUrlMeta, routine.id, routine.url)
                        : null
                    }
                    domain={hooks.domain}
                    forBot={forBot}
                    saving={saving}
                    act={webhookAction}
                    copy={copyToClipboard}
                  />
                ) : null}
                {showAutomation && data.allowAutomation ? (
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={saving}
                      onClick={() => void scriptAction({ _tag: "command", routineId: routine.id })}
                    >
                      {m(botLabels.copyCommand)}
                    </Button>
                  </div>
                ) : null}
                {"botId" in target && canManageResultDestinations ? (
                  <RoutineResultDestinationSection
                    environmentId={props.environmentId}
                    agentId={target.botId}
                    routineId={routine.id}
                    disabled={saving}
                  />
                ) : null}
                {runsOpen ? (
                  <RoutineRunsList
                    environmentId={props.environmentId}
                    target={target}
                    routineId={routine.id}
                    canManageResultDestinations={canManageResultDestinations}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
  if (card) {
    return (
      <section className="mt-3 w-full max-w-lg rounded-xl border border-border bg-card p-3">
        <p className="text-xs font-medium text-muted-foreground">{m(botLabels[card.action])}</p>
        {content}
      </section>
    );
  }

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
              {hooks?.enabled ? (
                m(wh.description)
              ) : forBot ? (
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
            setSecret(null);
            setSecretUrlMeta(null);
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
              {hooks?.enabled ? (
                m(wh.description)
              ) : (
                <T>
                  Routines post their instruction to <Var>{props.name}</Var> on a schedule.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>{content}</DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function WebhookSettings(props: {
  readonly routine: OpenBotWebhook;
  readonly secretUrl: string | null;
  readonly inChat: boolean;
  readonly domain: string | null;
  readonly forBot: boolean;
  readonly saving: boolean;
  readonly act: WebhookAction;
  readonly copy: (text: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { routine, saving, act } = props;
  const routineId = routine.id;
  const [sender, setSender] = useState("");
  const [domain, setDomain] = useState<string | null>(null);
  const [last, setLast] = useState<OpenBotWebhookResult | null>(null);
  const [showSender, setShowSender] = useState(false);
  const invoke = async (change: WebhookChange) => {
    if (change._tag == "give" || change._tag == "rotate" || change._tag == "setSecret") {
      const confirmed =
        (await requestConfirmDialog(m(wh.changed), { variant: "destructive" })) ??
        window.confirm(m(wh.changed));
      if (!confirmed) return;
    }
    const result = await act(change);
    if (!result) return;
    setLast(result._tag == "saved" ? null : result);
    if (change._tag == "setSecret") {
      setSender("");
      setShowSender(false);
      toastManager.add({ type: "success", title: m(wh.saved) });
    }
    if (change._tag == "domain") setDomain(null);
  };
  return (
    <details
      open={props.inChat ? true : undefined}
      className="text-xs"
      onToggle={(event) => {
        if (!event.currentTarget.open) {
          setSender("");
          setShowSender(false);
          setLast(null);
        }
      }}
    >
      <summary className="cursor-pointer font-medium">{m(wh.details)}</summary>
      <div className="mt-2 grid min-w-0 gap-2 rounded-lg bg-muted/40 p-3">
        <p className="text-muted-foreground">{m(wh.help)}</p>
        {routine.url ? (
          <div className="flex min-w-0 items-center gap-2">
            <Input
              aria-label={m(wh.endpoint)}
              value={routine.url}
              readOnly
              size="sm"
              font="mono"
              onFocus={(event) => event.target.select()}
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                if (routine.url) props.copy(routine.url);
              }}
            >
              {m(wh.copyUrl)}
            </Button>
          </div>
        ) : (
          <span>{m(wh.pending)}</span>
        )}
        {props.secretUrl ? (
          <div className="grid gap-1">
            <Label>
              <T>URL with secret</T>
            </Label>
            <div className="flex min-w-0 items-center gap-2">
              <Input
                aria-label={gt`URL with secret`}
                value={props.secretUrl}
                readOnly
                size="sm"
                font="mono"
                onFocus={(event) => event.target.select()}
              />
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  if (props.secretUrl) props.copy(props.secretUrl);
                }}
              >
                <T>Copy URL with secret</T>
              </Button>
            </div>
            <p className="text-muted-foreground">
              <T>
                Give this URL to a sender that cannot make the OpenBot signature, such as Tally or
                Gumroad. It accepts any JSON body or a form body.
              </T>
            </p>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={saving}
            onClick={() => void invoke({ _tag: "sendTest", routineId })}
          >
            {m(wh.test)}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={saving}
            onClick={() => void invoke({ _tag: "activity", routineId })}
          >
            {m(wh.history)}
          </Button>
        </div>
        {last?._tag == "tested" ? (
          <p role="status">
            {m(last.status == "started" ? wh.success : webhookReceiptLabel(last.reason))}
          </p>
        ) : null}
        {last?._tag == "activity" ? (
          last.receipts.length ? (
            <ul className="max-h-48 divide-y overflow-y-auto">
              {last.receipts.map((receipt) => (
                <li key={receipt.deliveryId} className="grid gap-1 py-2">
                  <span className="wrap-anywhere">
                    {receipt.eventType} · {m(webhookReceiptLabel(receipt.reason))}
                  </span>
                  <span className="text-muted-foreground wrap-anywhere">
                    {new Date(receipt.occurredAt).toLocaleString()} · {receipt.deliveryId}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">{m(wh.empty)}</p>
          )
        ) : null}
        <Label>{m(wh.secret)}</Label>
        <div className="flex flex-wrap gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={saving}
            onClick={() => void invoke({ _tag: "rotate", routineId })}
          >
            {m(wh.rotate)}
          </Button>
          {props.forBot ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={saving}
              onClick={() => void invoke({ _tag: "give", routineId })}
            >
              {m(wh.give)}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-expanded={showSender}
            onClick={() => {
              setShowSender(!showSender);
              setSender("");
            }}
          >
            {m(wh.sender)}
          </Button>
        </div>
        {showSender ? (
          <div className="flex items-center gap-2">
            <Input
              type="password"
              autoComplete="new-password"
              aria-label={m(wh.secret)}
              size="sm"
              value={sender}
              maxLength={1024}
              onChange={(event) => setSender(event.target.value)}
            />
            <Button
              type="button"
              size="xs"
              disabled={saving || !/^[!-~]{16,1024}$/.test(sender.trim())}
              onClick={() => void invoke({ _tag: "setSecret", routineId, secret: sender.trim() })}
            >
              {m(wh.save)}
            </Button>
          </div>
        ) : null}
        {last?._tag == "given" ? (
          <p role="status" className="wrap-anywhere">
            {m(wh.given)} {last.name}
          </p>
        ) : null}
        {!props.inChat ? (
          <details>
            <summary className="cursor-pointer font-medium">{m(wh.domain)}</summary>
            <p className="my-2 text-muted-foreground">{m(wh.domainHelp)}</p>
            <div className="flex items-center gap-2">
              <Input
                aria-label={m(wh.domain)}
                size="sm"
                placeholder="hooks.example.com"
                value={domain ?? props.domain ?? ""}
                onChange={(event) => setDomain(event.target.value)}
              />
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving || domain == null || domain.trim() == (props.domain ?? "")}
                onClick={() =>
                  void invoke({ _tag: "domain", domain: domain?.trim() ? domain.trim() : null })
                }
              >
                {m(wh.domainSave)}
              </Button>
            </div>
          </details>
        ) : null}
      </div>
    </details>
  );
}
