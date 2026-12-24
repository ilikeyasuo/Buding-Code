import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type OpenBotChannelRoutineInput,
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
  type OpenBotRoutineTarget,
  type OpenBotWebhook,
  type OpenBotWebhookResult,
  type OpenBotWebhooks,
} from "@t3tools/contracts/openbotChannels";
import type { CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import {
  ROUTINE_DRAFT_KINDS,
  ROUTINE_KINDS,
  botRoutineMessages as botLabels,
  eventFilterDraftsValid,
  routineScheduleFields,
  routineScheduleHint,
  routineScheduleSummary,
  routineScheduleToDraft,
  submitRoutine,
  switchDraftKind,
  webhookCommand,
  webhookDraft,
  webhookMessages as wh,
  webhookReceiptLabel,
  webhookSecretAfter,
  type RoutineRow,
  type RoutineScheduleDraft,
  type RoutineSubmit,
  type WebhookAction,
  type WebhookChange,
  type WebhookSecret,
} from "@t3tools/shared/openbotRoutineSchedule";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, Var, useGT, useMessages } from "gt-react";
import {
  ExternalLinkIcon,
  HistoryIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
  Trash2Icon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { reportChannelFailure } from "../channels/ChannelDialog";
import {
  RoutineDeliveryRow,
  RoutineResultDestinationField,
  useRoutineDeliveries,
} from "../channels/ChannelRoutineResults";
import { runStatusVariant, useRunStatusLabel } from "../channels/ChannelRoutines";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

const noWebhooks = Atom.make(AsyncResult.initial<OpenBotWebhooks>());

export type ScheduleDrawerTab = "details" | "edit" | "history";

export type ScheduleDrawerRequest =
  | {
      readonly mode: "routine";
      readonly target: OpenBotRoutineTarget;
      readonly targetName: string;
      readonly routineId: string;
      readonly highlightRunId?: string | null;
      readonly initialTab?: ScheduleDrawerTab;
    }
  | {
      readonly mode: "create";
      readonly target: OpenBotRoutineTarget;
      readonly targetName: string;
      readonly slot?: CalendarSlot;
      readonly initialWebhook?: boolean;
    };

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

function ScheduleRoutineRunsView(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly routineId: string;
  readonly canEdit: boolean;
  readonly canManageResultDestinations: boolean;
  readonly highlightRunId?: string | null | undefined;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const settings = useClientSettings();
  const statusLabel = useRunStatusLabel();
  const listRef = useRef<HTMLUListElement | null>(null);
  const lastScrolledRunRef = useRef<string | null>(null);
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });
  const runsQuery = useEnvironmentQuery(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { ...props.target, routineId: props.routineId, limit: 20 },
    }),
  );
  const deliveries = useRoutineDeliveries({
    enabled: props.canManageResultDestinations && "botId" in props.target,
    environmentId: props.environmentId,
    agentId: "botId" in props.target ? props.target.botId : null,
    routineId: props.routineId,
  });

  const runs = runsQuery.data?.runs ?? [];
  const highlightRunId = props.highlightRunId ?? null;
  const hasHighlightedRun =
    highlightRunId !== null && runs.some((run) => run.id === highlightRunId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll a deep-linked routine run into view once runs load.
  useEffect(() => {
    if (!highlightRunId || !hasHighlightedRun || lastScrolledRunRef.current === highlightRunId) {
      return;
    }
    const container = listRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>("[data-schedule-run-id]");
    for (const node of nodes) {
      if (node.dataset.scheduleRunId === highlightRunId) {
        lastScrolledRunRef.current = highlightRunId;
        node.scrollIntoView?.({ block: "center", behavior: "smooth" });
        return;
      }
    }
  }, [hasHighlightedRun, highlightRunId]);

  const stopRun = async (runId: string) => {
    if (!props.canEdit || stoppingRunId !== null) return;
    setStoppingRunId(runId);
    const outcome = await changeRoutine({
      environmentId: props.environmentId,
      input: { ...props.target, change: { _tag: "stopRun", routineId: props.routineId, runId } },
    });
    setStoppingRunId(null);
    reportChannelFailure(gt`Could not stop the routine run.`, outcome);
    if (outcome._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Stopped routine run` });
      props.onChanged();
    }
  };

  if (runsQuery.isPending && runsQuery.data === null) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        <T>Loading runs…</T>
      </p>
    );
  }
  if (runs.length === 0) {
    return (
      <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
        <T>No runs yet.</T>
      </p>
    );
  }
  return (
    <ul ref={listRef} className="grid max-h-96 gap-2 overflow-y-auto pr-0.5">
      {runs.map((run) => {
        const delivery = deliveries.byRunId.get(run.id);
        const isHighlighted = highlightRunId === run.id;
        const canStop = props.canEdit && (run.status === "queued" || run.status === "running");
        return (
          <li
            key={run.id}
            data-schedule-run-id={run.id}
            data-active={isHighlighted ? "true" : undefined}
            className={cn(
              "grid gap-1 rounded-md border p-2.5 text-xs",
              isHighlighted ? "border-primary bg-primary/5 ring-2 ring-primary/30" : "bg-muted/30",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge size="sm" variant={runStatusVariant(run.status)}>
                  {statusLabel(run.status)}
                </Badge>
                <Badge size="sm" variant="outline">
                  {run.source === "webhook" ? (
                    <T>Webhook</T>
                  ) : run.source === "script" ? (
                    <T>Script</T>
                  ) : run.source === "test" || run.kind === "manual" ? (
                    <T>Manual</T>
                  ) : (
                    <T>Scheduled</T>
                  )}
                </Badge>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground tabular-nums">
                  {formatDateTimeTimestamp(run.createdAt, settings.timestampFormat)}
                </span>
                {canStop ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={stoppingRunId === run.id}
                    onClick={() => void stopRun(run.id)}
                  >
                    <SquareIcon aria-hidden className="size-3" />
                    <T>Stop</T>
                  </Button>
                ) : null}
              </div>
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

function ScheduleWebhookConfig(props: {
  readonly routine: OpenBotWebhook;
  readonly secretUrl: string | null;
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
      const confirmed = await Promise.resolve(
        requestConfirmDialog(m(wh.changed), { variant: "destructive" }),
      );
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
    <div className="grid min-w-0 gap-2.5 rounded-lg border bg-muted/30 p-3 text-xs">
      <div className="flex items-center gap-1.5 font-medium">
        <WebhookIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <span>{m(wh.details)}</span>
      </div>
      <p className="text-muted-foreground">{m(wh.help)}</p>
      {routine.url ? (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              aria-label={m(wh.endpoint)}
              value={routine.url}
              readOnly
              size="sm"
              font="mono"
              onFocus={(event) => event.target.select()}
            />
          </div>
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
        <span className="text-muted-foreground">{m(wh.pending)}</span>
      )}
      {props.secretUrl ? (
        <div className="grid gap-1">
          <Label>
            <T>URL with secret</T>
          </Label>
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <Input
                aria-label={gt`URL with secret`}
                value={props.secretUrl}
                readOnly
                size="sm"
                font="mono"
                onFocus={(event) => event.target.select()}
              />
            </div>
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
      <div className="flex flex-wrap gap-1.5">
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
          <ul className="max-h-40 divide-y overflow-y-auto rounded border bg-background/70 px-2">
            {last.receipts.map((receipt) => (
              <li key={receipt.deliveryId} className="grid gap-0.5 py-1.5">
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
      <div className="flex flex-wrap gap-1.5">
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
          <div className="min-w-0 flex-1">
            <Input
              type="password"
              autoComplete="new-password"
              aria-label={m(wh.secret)}
              size="sm"
              value={sender}
              maxLength={1024}
              onChange={(event) => setSender(event.target.value)}
            />
          </div>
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
      <details>
        <summary className="cursor-pointer font-medium">{m(wh.domain)}</summary>
        <p className="my-2 text-muted-foreground">{m(wh.domainHelp)}</p>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              aria-label={m(wh.domain)}
              size="sm"
              placeholder="hooks.example.com"
              value={domain ?? props.domain ?? ""}
              onChange={(event) => setDomain(event.target.value)}
            />
          </div>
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
    </div>
  );
}

function ScheduleRoutineForm(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly canManageResultDestinations: boolean;
  readonly slot?: CalendarSlot | undefined;
  readonly initialWebhook?: boolean | undefined;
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
  const [hook, setHook] = useState(() => {
    const base = webhookDraft(props.initial);
    if (props.initialWebhook && props.allowWebhook && !base.enabled) {
      return { ...base, enabled: true };
    }
    return base;
  });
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
      className="grid gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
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
                size="xs"
                variant={hook.enabled == enabled ? "secondary" : "outline"}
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
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  font="mono"
                  aria-label={m(wh.pointer)}
                  placeholder="/repository/name"
                  value={row.pointer}
                  maxLength={2048}
                  onChange={(event) => adjustFilter(index, { pointer: event.target.value })}
                />
              </div>
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  aria-label={m(wh.value)}
                  placeholder={m(wh.value)}
                  value={row.value}
                  onChange={(event) => adjustFilter(index, { value: event.target.value })}
                />
              </div>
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

export function BotScheduleRoutineDrawer(props: {
  readonly environmentId: EnvironmentId;
  readonly request: ScheduleDrawerRequest;
  readonly onChanged: () => void;
  readonly onSelectRoutine: (routineId: string) => void;
  readonly onOpenTarget?: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useClientSettings();
  const { environmentId, request } = props;
  const { target } = request;
  const forBot = "botId" in target;
  const drawerRef = useRef<HTMLElement | null>(null);
  const lastScrolledDrawerKeyRef = useRef<string | null>(null);

  const routinesResult = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: target }),
  );
  const data = AsyncResult.getOrElse(routinesResult, () => null);
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const canManageWebhooks = useAtomValue(
    serverEnvironment.changeOpenBotWebhook.permissionAtom(environmentId),
  );
  const hookResult = useAtomValue(
    canManageWebhooks
      ? serverEnvironment.openbotWebhooks({ environmentId, input: { target } })
      : noWebhooks,
  );
  const hooks = AsyncResult.getOrElse(hookResult, () => null);
  const canManageResultDestinations = useAtomValue(
    serverEnvironment.openbotRoutineResultsAction.permissionAtom(environmentId),
  );
  const canManageScripts = useAtomValue(
    serverEnvironment.openbotRoutineAutomation.permissionAtom(environmentId),
  );

  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });
  const changeWebhook = useAtomCommand(serverEnvironment.changeOpenBotWebhook, {
    reportFailure: false,
  });
  const automation = useAtomCommand(serverEnvironment.openbotRoutineAutomation, {
    reportFailure: false,
  });
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied` }),
  });

  const requestKey =
    request.mode === "create"
      ? `create:${"botId" in target ? target.botId : target.channelId}:${request.slot?.date ?? ""}:${request.initialWebhook ? "wh" : "sc"}`
      : `routine:${request.routineId}:${request.initialTab ?? "details"}:${request.highlightRunId ?? ""}`;
  const [seenRequestKey, setSeenRequestKey] = useState(requestKey);
  const [tab, setTab] = useState<ScheduleDrawerTab>(
    request.mode === "create" ? "edit" : (request.initialTab ?? "details"),
  );
  const [forceWebhookOnEdit, setForceWebhookOnEdit] = useState(
    request.mode === "create" && request.initialWebhook === true,
  );
  if (seenRequestKey !== requestKey) {
    setSeenRequestKey(requestKey);
    setTab(request.mode === "create" ? "edit" : (request.initialTab ?? "details"));
    setForceWebhookOnEdit(request.mode === "create" && request.initialWebhook === true);
  }

  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<WebhookSecret | null>(null);
  const [secretUrlMeta, setSecretUrlMeta] = useState<WebhookSecretUrlMeta | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bring the inline routine drawer into view when a routine is selected.
  useEffect(() => {
    if (lastScrolledDrawerKeyRef.current === requestKey) return;
    lastScrolledDrawerKeyRef.current = requestKey;
    drawerRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [requestKey]);

  const rows: readonly RoutineRow[] | null = data
    ? [...data.routines, ...(hooks?.routines ?? [])]
    : null;
  const activeRoutine =
    request.mode === "routine" ? (rows?.find((row) => row.id === request.routineId) ?? null) : null;
  const webhookRoutines = hooks?.routines ?? [];
  const activeSecretUrl = secret
    ? resolveWebhookSecretUrl(
        secretUrlMeta,
        secret.routineId,
        webhookRoutines.find((item) => item.id === secret.routineId)?.url,
      )
    : null;
  const showAutomation = forBot && canManageScripts && data?.allowAutomation != null;

  const webhookAction: WebhookAction = async (change) => {
    if (!canManageWebhooks) return null;
    setSaving(true);
    const response = await changeWebhook({ environmentId, input: { target, change } });
    setSaving(false);
    reportChannelFailure(m(wh.error), response);
    if (response._tag !== "Success") return null;
    const result = response.value;
    const nextSecret = webhookSecretAfter(secret, change, result, webhookRoutines);
    setSecret(nextSecret);
    if (result._tag === "saved" && result.secret) {
      setSecretUrlMeta(savedWebhookSecretUrlMeta(result));
    } else if (nextSecret === null) {
      setSecretUrlMeta(null);
    }
    props.onChanged();
    return result;
  };

  const runChange = async (
    change: OpenBotChannelRoutineInput["change"] | Extract<WebhookChange, { _tag: "save" }>,
    failure: string,
  ): Promise<boolean> => {
    if (change._tag === "save") {
      const saved = await webhookAction(change);
      if (saved?._tag === "saved") {
        props.onSelectRoutine(saved.routineId);
      }
      return saved !== null;
    }
    const command = webhookCommand(change, webhookRoutines);
    if (command) {
      return (await webhookAction(command)) !== null;
    }
    setSaving(true);
    const outcome = await changeRoutine({
      environmentId,
      input: { ...target, change },
    });
    setSaving(false);
    reportChannelFailure(failure, outcome);
    if (outcome._tag === "Success") {
      props.onChanged();
      return true;
    }
    return false;
  };

  const scriptAction = async (
    action: { _tag: "configure"; enabled: boolean } | { _tag: "command"; routineId: string },
  ) => {
    if (!("botId" in target) || !canManageScripts) return;
    setSaving(true);
    const response = await automation({
      environmentId,
      input: { ...action, botId: target.botId },
    });
    setSaving(false);
    reportChannelFailure(
      m(action._tag === "command" ? botLabels.commandError : botLabels.automationError),
      response,
    );
    if (response._tag === "Success" && response.value != null) {
      copyToClipboard(response.value);
    }
  };

  const handleToggleActive = async (routine: RoutineRow) => {
    const ok = await runChange(
      { _tag: "update", routineId: routine.id, active: !routine.active },
      gt`Could not update the routine.`,
    );
    if (ok) {
      toastManager.add({
        type: "success",
        title: routine.active
          ? gt`Paused ${{ routine: routine.name }}`
          : gt`Resumed ${{ routine: routine.name }}`,
      });
    }
  };

  const handleRunNow = async (routine: RoutineRow) => {
    const ok = await runChange(
      { _tag: "test", routineId: routine.id },
      gt`Could not run the routine.`,
    );
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Started ${{ routine: routine.name }}`,
      });
      setTab("history");
    }
  };

  const handleDelete = async (routine: RoutineRow) => {
    const message = `${gt`Delete ${{ routine: routine.name }}?`}\n${"url" in routine ? m(wh.delete) : forBot ? gt`Its schedule stops running. Existing chats stay with the bot.` : gt`Its schedule stops running. Existing messages stay in the channel.`}`;
    const confirmed = await Promise.resolve(
      requestConfirmDialog(message, { variant: "destructive" }),
    );
    if (!confirmed) return;
    const ok = await runChange(
      { _tag: "delete", routineId: routine.id },
      gt`Could not delete the routine.`,
    );
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Deleted ${{ routine: routine.name }}`,
      });
      props.onClose();
    }
  };

  const handleRemoveScript = (routineId: string) =>
    runChange({ _tag: "update", routineId, checkScript: null }, m(botLabels.failed));

  const effectiveTab: ScheduleDrawerTab =
    request.mode === "create" ? "edit" : tab === "edit" && !canEdit ? "details" : tab;

  return (
    <aside
      ref={drawerRef}
      data-schedule-drawer="true"
      aria-label={
        request.mode === "create" ? gt`New routine` : (activeRoutine?.name ?? gt`Routine details`)
      }
      className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-3.5 shadow-xs"
    >
      <div className="flex items-start justify-between gap-2 border-b pb-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="truncate text-sm font-semibold">
              {request.mode === "create" ? (
                <T>New routine</T>
              ) : (
                (activeRoutine?.name ?? <T>Routine</T>)
              )}
            </h4>
            {activeRoutine ? (
              <Badge size="sm" variant={activeRoutine.active ? "success" : "outline"}>
                {activeRoutine.active ? <T>Active</T> : <T>Paused</T>}
              </Badge>
            ) : null}
            {activeRoutine && "url" in activeRoutine ? (
              <Badge size="sm" variant="secondary">
                {m(wh.webhook)}
              </Badge>
            ) : null}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate">{request.targetName}</span>
            {props.onOpenTarget ? (
              <Button type="button" size="xs" variant="ghost" onClick={props.onOpenTarget}>
                <ExternalLinkIcon aria-hidden className="size-3" />
                <T>Open</T>
              </Button>
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Close routine drawer`}
          onClick={props.onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>

      {secret && canManageWebhooks ? (
        <div
          role="status"
          className="grid gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3"
        >
          <Label>{m(wh.secret)}</Label>
          <p className="text-xs text-muted-foreground">{secret.name + " · " + m(wh.once)}</p>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="xs" onClick={() => copyToClipboard(secret.value)}>
              {m(wh.copySecret)}
            </Button>
            <Button
              type="button"
              size="xs"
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
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={gt`URL with secret`}
                    value={activeSecretUrl}
                    readOnly
                    size="sm"
                    font="mono"
                    onFocus={(event) => event.target.select()}
                  />
                </div>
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

      {request.mode === "create" ? (
        <ScheduleRoutineForm
          key={requestKey}
          environmentId={environmentId}
          target={target}
          canManageResultDestinations={canManageResultDestinations}
          allowWebhook={hooks?.enabled === true}
          forBot={forBot}
          onRemoveScript={handleRemoveScript}
          initial={null}
          slot={request.slot}
          initialWebhook={request.initialWebhook}
          saving={saving}
          onCancel={props.onClose}
          onSave={async (change) => {
            const ok = await runChange(change, gt`Could not create the routine.`);
            if (ok) {
              toastManager.add({ type: "success", title: gt`Routine created` });
              if (change._tag !== "save") {
                props.onClose();
              } else {
                setTab("details");
              }
            }
            return ok;
          }}
        />
      ) : rows === null ? (
        <p className="text-xs text-muted-foreground" role="status">
          <T>Loading routine…</T>
        </p>
      ) : activeRoutine === null ? (
        <p className="text-xs text-muted-foreground">
          <T>This routine could not be found. It may have been deleted.</T>
        </p>
      ) : (
        <>
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => void handleRunNow(activeRoutine)}
              >
                <PlayIcon aria-hidden className="size-3" />
                <T>Run now</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => void handleToggleActive(activeRoutine)}
              >
                {activeRoutine.active ? (
                  <>
                    <PauseIcon aria-hidden className="size-3" />
                    <T>Pause</T>
                  </>
                ) : (
                  <>
                    <PlayIcon aria-hidden className="size-3" />
                    <T>Resume</T>
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="xs"
                variant={effectiveTab === "edit" ? "secondary" : "outline"}
                disabled={saving}
                onClick={() => {
                  setForceWebhookOnEdit(false);
                  setTab(effectiveTab === "edit" ? "details" : "edit");
                }}
              >
                <PencilIcon aria-hidden className="size-3" />
                <T>Edit</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost-destructive"
                disabled={saving}
                onClick={() => void handleDelete(activeRoutine)}
              >
                <Trash2Icon aria-hidden className="size-3" />
                <T>Delete</T>
              </Button>
            </div>
          ) : null}

          <div
            className="flex items-center gap-1 border-b pb-2"
            role="tablist"
            aria-label={gt`Routine sections`}
          >
            <Button
              type="button"
              role="tab"
              size="xs"
              variant={effectiveTab === "details" ? "secondary" : "ghost"}
              aria-selected={effectiveTab === "details"}
              onClick={() => setTab("details")}
            >
              <T>Details</T>
            </Button>
            <Button
              type="button"
              role="tab"
              size="xs"
              variant={effectiveTab === "history" ? "secondary" : "ghost"}
              aria-selected={effectiveTab === "history"}
              onClick={() => setTab("history")}
            >
              <HistoryIcon aria-hidden className="size-3" />
              <T>Run history</T>
            </Button>
            {canEdit ? (
              <Button
                type="button"
                role="tab"
                size="xs"
                variant={effectiveTab === "edit" ? "secondary" : "ghost"}
                aria-selected={effectiveTab === "edit"}
                onClick={() => {
                  setForceWebhookOnEdit(false);
                  setTab("edit");
                }}
              >
                <PencilIcon aria-hidden className="size-3" />
                <T>Edit</T>
              </Button>
            ) : null}
          </div>

          {effectiveTab === "edit" && canEdit ? (
            <ScheduleRoutineForm
              key={`${activeRoutine.id}:${forceWebhookOnEdit ? "wh" : "std"}`}
              environmentId={environmentId}
              target={target}
              canManageResultDestinations={canManageResultDestinations}
              allowWebhook={hooks?.enabled === true}
              forBot={forBot}
              onRemoveScript={handleRemoveScript}
              initial={activeRoutine}
              initialWebhook={forceWebhookOnEdit}
              saving={saving}
              onCancel={() => {
                setForceWebhookOnEdit(false);
                setTab("details");
              }}
              onSave={async (change) => {
                const ok = await runChange(change, gt`Could not update the routine.`);
                if (ok) {
                  toastManager.add({ type: "success", title: gt`Routine updated` });
                  setForceWebhookOnEdit(false);
                  setTab("details");
                }
                return ok;
              }}
            />
          ) : effectiveTab === "history" ? (
            <ScheduleRoutineRunsView
              environmentId={environmentId}
              target={target}
              routineId={activeRoutine.id}
              canEdit={canEdit}
              canManageResultDestinations={canManageResultDestinations}
              highlightRunId={request.highlightRunId}
              onChanged={props.onChanged}
            />
          ) : (
            <div className="grid gap-3 text-xs">
              <div className="grid gap-1 rounded-md border bg-muted/20 p-2.5">
                <span className="font-medium text-foreground">
                  {"url" in activeRoutine
                    ? m(wh.webhook) + " · " + (activeRoutine.trigger.eventType ?? m(wh.any))
                    : routineScheduleSummary(activeRoutine.trigger.schedule, m)}
                </span>
                {!("url" in activeRoutine) && activeRoutine.active ? (
                  <span className="text-muted-foreground">
                    <T>
                      Next run:{" "}
                      <Var>
                        {formatDateTimeTimestamp(
                          activeRoutine.trigger.nextRunAt,
                          settings.timestampFormat,
                        )}
                      </Var>
                    </T>
                  </span>
                ) : null}
                <span className="text-muted-foreground">
                  <T>
                    Time zone: <Var>{activeRoutine.timezone.replaceAll("_", " ")}</Var>
                  </T>
                </span>
              </div>

              <div className="grid gap-1">
                <span className="font-medium text-muted-foreground">
                  <T>Instruction</T>
                </span>
                <p className="whitespace-pre-wrap rounded-md border bg-muted/20 p-2.5 text-foreground">
                  {activeRoutine.instruction}
                </p>
              </div>

              {"botId" in target && canManageResultDestinations ? (
                <div className="rounded-md border p-2.5">
                  <RoutineResultDestinationField
                    environmentId={environmentId}
                    agentId={target.botId}
                    routineId={activeRoutine.id}
                    disabled={saving}
                  />
                </div>
              ) : null}

              {"url" in activeRoutine && hooks?.enabled ? (
                <ScheduleWebhookConfig
                  key={activeRoutine.id}
                  routine={activeRoutine}
                  secretUrl={
                    secret?.routineId === activeRoutine.id
                      ? resolveWebhookSecretUrl(secretUrlMeta, activeRoutine.id, activeRoutine.url)
                      : null
                  }
                  domain={hooks.domain}
                  forBot={forBot}
                  saving={saving}
                  act={webhookAction}
                  copy={copyToClipboard}
                />
              ) : hooks?.enabled && canEdit ? (
                <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 p-2.5">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{m(wh.webhook)}</div>
                    <p className="text-muted-foreground">
                      <T>Trigger this routine from an external webhook instead of a schedule.</T>
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setForceWebhookOnEdit(true);
                      setTab("edit");
                    }}
                  >
                    <WebhookIcon aria-hidden className="size-3" />
                    <T>Configure</T>
                  </Button>
                </div>
              ) : null}

              {showAutomation ? (
                <div className="grid gap-2 rounded-md border p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{m(botLabels.allowAutomation)}</span>
                    <Switch
                      aria-label={m(botLabels.allowAutomation)}
                      disabled={saving}
                      checked={data.allowAutomation}
                      onCheckedChange={(enabled) =>
                        void scriptAction({ _tag: "configure", enabled })
                      }
                    />
                  </div>
                  {data.allowAutomation ? (
                    <div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={saving}
                        onClick={() =>
                          void scriptAction({ _tag: "command", routineId: activeRoutine.id })
                        }
                      >
                        {m(botLabels.copyCommand)}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}

          {webhookRoutines.length > 0 ? (
            <div className="grid gap-1.5 border-t pt-2.5 text-xs">
              <span className="font-medium text-muted-foreground">
                <T>
                  Webhook routines for <Var>{request.targetName}</Var>
                </T>
              </span>
              <div className="grid gap-1">
                {webhookRoutines.map((hookRoutine) => (
                  <button
                    key={hookRoutine.id}
                    type="button"
                    onClick={() => props.onSelectRoutine(hookRoutine.id)}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left transition-colors",
                      hookRoutine.id === activeRoutine.id
                        ? "border-primary bg-primary/5 font-medium"
                        : "hover:bg-accent",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <WebhookIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <span className="truncate">{hookRoutine.name}</span>
                    </span>
                    <Badge size="sm" variant={hookRoutine.active ? "success" : "outline"}>
                      {hookRoutine.active ? <T>Active</T> : <T>Paused</T>}
                    </Badge>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </aside>
  );
}
