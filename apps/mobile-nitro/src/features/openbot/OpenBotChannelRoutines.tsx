import type { CalendarSelection, CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotRoutineResultConnectionOption,
  OpenBotRoutineResultDelivery,
  OpenBotRoutineResultDeliveryReason,
  OpenBotRoutineResultDeliveryStatus,
  OpenBotRoutineResultDestination,
  OpenBotRoutineResultDestinationInput,
} from "@t3tools/contracts/openbotRoutineResults";
import {
  ROUTINE_KINDS,
  ROUTINE_DRAFT_KINDS,
  ROUTINE_TIMEZONE_PLACEHOLDER,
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
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, copyText, promptSecret } from "../../ui/uikit.ts";
import { Switch } from "../settings/controls.tsx";
import { useRunStatusLabel } from "./OpenBotChannelTimeline.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const noWebhooks = Atom.make(AsyncResult.initial<OpenBotWebhooks>());
type RoutineChange = OpenBotChannelRoutineInput["change"];

const ROW = { paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 } as const;

function Chip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable onPress={props.onPress}>
      <View
        layout={{ paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 }}
        style={{ background: props.selected ? theme.primary : theme.subtle, cornerRadius: 14 }}
      >
        <Text
          fontSize={12}
          fontWeight={props.selected ? "medium" : "regular"}
          color={props.selected ? theme.primaryForeground : theme.secondary}
        >
          {props.label}
        </Text>
      </View>
    </Pressable>
  );
}

function Label(props: { readonly children: string }) {
  const theme = useTheme();
  return (
    <Text fontSize={12} color={theme.secondary}>
      {props.children}
    </Text>
  );
}

function Field(props: {
  readonly value: string;
  readonly placeholder: string;
  readonly width?: number;
  readonly multiline?: boolean;
  readonly maxLength?: number;
  readonly onChange: (value: string) => void;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        ...(props.width === undefined ? {} : { width: props.width }),
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 6,
        paddingBottom: 6,
      }}
      style={{ background: theme.screen, cornerRadius: 10 }}
    >
      <TextInput
        defaultValue={props.value}
        placeholder={props.placeholder}
        {...(props.multiline ? { multiline: true } : {})}
        {...(props.maxLength === undefined ? {} : { maxLength: props.maxLength })}
        onTextChanged={(change) => props.onChange(change.text)}
        layout={{ minHeight: props.multiline ? 64 : 28 }}
      />
    </View>
  );
}

function RoutineEditor(props: {
  readonly slot?: CalendarSlot | undefined;
  readonly forBot: boolean;
  readonly onRemoveScript: (routineId: string) => Promise<boolean>;
  readonly initial: RoutineRow | null;
  readonly allowWebhook: boolean;
  readonly saving: boolean;
  readonly onSave: (change: RoutineSubmit) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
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
  const [timezone, setTimezone] = useState(
    () => props.initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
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
    timezone.trim().length > 0 &&
    (hook.enabled ? validFilters : fields.every((field) => field.type == "choices" || field.valid));

  const save = () =>
    props.onSave(
      submitRoutine(
        props.initial,
        { name: trimmedName, instruction: trimmedInstruction, active, limitPolicy, missedPolicy },
        edited,
        timezone,
        props.forBot ? separate : undefined,
        hook,
      ),
    );

  return (
    <View layout={{ ...ROW, gap: 10 }}>
      <Field
        value={name}
        placeholder={m(msg("Such as Daily standup"))}
        maxLength={OPENBOT_ROUTINE_NAME_MAX_LENGTH}
        onChange={setName}
      />
      <Field
        value={instruction}
        placeholder={
          props.forBot
            ? m(msg("What should the bot work on when this runs?"))
            : m(msg("What should the channel work on when this runs?"))
        }
        multiline
        maxLength={OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH}
        onChange={setInstruction}
      />
      {props.allowWebhook ? (
        <SegmentedControl
          selected={hook.enabled ? ("webhook" as const) : ("schedule" as const)}
          onSelect={(value) => setHook({ ...hook, enabled: value == "webhook" })}
          options={[
            { value: "schedule" as const, label: m(wh.schedule) },
            { value: "webhook" as const, label: m(wh.webhook) },
          ]}
        />
      ) : null}
      {hook.enabled ? (
        <View layout={{ gap: 8 }}>
          <Label>{m(wh.help)}</Label>
          <Label>{m(wh.type)}</Label>
          <Field
            placeholder={m(wh.any)}
            maxLength={256}
            value={hook.eventType}
            onChange={(value) => setHook({ ...hook, eventType: value })}
          />
          {hook.filters.length > 0 ? <Label>{m(wh.filters)}</Label> : null}
          {hook.filters.map((row, index) => (
            <View key={row.id} layout={{ gap: 8 }}>
              <Field
                placeholder={m(wh.pointer)}
                maxLength={2048}
                value={row.pointer}
                onChange={(value) => adjustFilter(index, { pointer: value })}
              />
              <Field
                placeholder={m(wh.value)}
                value={row.value}
                onChange={(value) => adjustFilter(index, { value })}
              />
              <Button
                compact
                tone="text"
                label={m(wh.remove)}
                onPress={() =>
                  setHook({ ...hook, filters: hook.filters.filter((_, i) => index != i) })
                }
              />
            </View>
          ))}
          {validFilters ? null : <Label>{m(wh.invalid)}</Label>}
          <Button
            compact
            tone="secondary"
            label={m(wh.add)}
            disabled={hook.filters.length >= 128}
            onPress={() =>
              setHook({
                ...hook,
                nextId: hook.nextId + 1,
                filters: [...hook.filters, { id: hook.nextId, pointer: "", value: "" }],
              })
            }
          />
        </View>
      ) : (
        <>
          <Label>{m(msg("Schedule"))}</Label>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {ROUTINE_DRAFT_KINDS.map((kind) => (
              <Chip
                key={kind}
                label={m(ROUTINE_KINDS[kind])}
                selected={schedule.kind == kind}
                onPress={() => {
                  if (kind == schedule.kind) return;
                  if (kind == "once") setMissedPolicy("run-once");
                  setSchedule(switchDraftKind(schedule, kind, new Date()));
                }}
              />
            ))}
          </View>
          {fields.map((field) => (
            <View key={`${schedule.kind}:${field.label}`} layout={{ gap: 6 }}>
              <Label>{field.label}</Label>
              {field.type == "choices" ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {field.options.map((option) => (
                    <Chip
                      key={option.value}
                      label={option.label}
                      selected={option.selected}
                      onPress={() => {
                        if (field.multiple || !option.selected) setSchedule(option.select());
                      }}
                    />
                  ))}
                </View>
              ) : (
                <Field
                  key={`${field.min}:${field.max}`}
                  value={field.value}
                  placeholder={
                    field.type == "time"
                      ? "09:00"
                      : field.type == "date"
                        ? "2026-01-31"
                        : field.type == "text"
                          ? "0 9 * * 1-5"
                          : field.label
                  }
                  {...(field.maxLength == null ? {} : { maxLength: field.maxLength })}
                  {...(field.type == "text" ? {} : { width: 120 })}
                  onChange={(text) => setSchedule(field.change(text))}
                />
              )}
            </View>
          ))}
          {hint ? <Label>{hint}</Label> : null}
        </>
      )}
      {!props.initial ? (
        <View layout={{ gap: 6 }}>
          <Label>{m(msg("Time zone"))}</Label>
          <Field
            value={timezone}
            placeholder={ROUTINE_TIMEZONE_PLACEHOLDER}
            onChange={setTimezone}
          />
        </View>
      ) : null}
      <Label>{m(msg("If the account is at its limit"))}</Label>
      <SegmentedControl
        selected={limitPolicy}
        onSelect={setLimitPolicy}
        options={[
          { value: "wait" as const, label: m(msg("Wait and run after the reset")) },
          { value: "skip" as const, label: m(msg("Skip this run")) },
        ]}
      />
      {!hook.enabled ? (
        <>
          <Label>{m(msg("If the server was offline at the scheduled time"))}</Label>
          <SegmentedControl
            selected={missedPolicy}
            onSelect={setMissedPolicy}
            options={[
              { value: "skip" as const, label: m(msg("Skip this run")) },
              { value: "run-once" as const, label: m(msg("Run once when the server starts")) },
            ]}
          />
        </>
      ) : null}
      {props.forBot ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View layout={{ flex: 1 }}>
            <Label>{m(botLabels.separate)}</Label>
          </View>
          <Switch value={separate} onChange={setSeparate} />
        </View>
      ) : null}
      {!hook.enabled && !removed && savedBot?.checkScript ? (
        <View layout={{ gap: 8 }}>
          <Label>{m(botLabels.script) + " · scripts/" + savedBot.checkScript}</Label>
          <Label>{m(botLabels.help)}</Label>
          <Button
            compact
            tone="secondary"
            label={m(botLabels.remove)}
            disabled={props.saving}
            onPress={() => void removeScript()}
          />
        </View>
      ) : null}
      <View
        layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
      >
        <Label>{m(msg("Active"))}</Label>
        <Switch value={active} onChange={setActive} />
      </View>
      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button compact tone="text" label={m(msg("Cancel"))} onPress={props.onCancel} />
        <Button
          compact
          tone="primary"
          label={props.initial ? m(msg("Save routine")) : m(msg("Create routine"))}
          disabled={!canSubmit}
          onPress={() => void save()}
        />
      </View>
    </View>
  );
}

function deliveryStatusLabel(
  m: ReturnType<typeof useMessages>,
  status: OpenBotRoutineResultDeliveryStatus,
  place: string,
): string {
  switch (status) {
    case "pending":
      return `${m(msg("Waiting to send to"))} ${place}`;
    case "sending":
      return `${m(msg("Sending to"))} ${place}`;
    case "sent":
      return `${m(msg("Sent to"))} ${place}`;
    case "failed":
      return `${m(msg("Not sent to"))} ${place}`;
    case "uncertain":
      return `${m(msg("May be incomplete in"))} ${place}`;
  }
}

function deliveryReasonLabel(
  m: ReturnType<typeof useMessages>,
  reason: OpenBotRoutineResultDeliveryReason,
): string {
  switch (reason) {
    case "expired":
      return m(msg("the connection was off for a day"));
    case "connection-gone":
      return m(msg("the connection is off or removed"));
    case "refused":
      return m(msg("cannot post in this place"));
    case "send-failed":
      return m(msg("the platform did not accept it"));
    case "restart":
      return m(msg("the server stopped during the send"));
    case "stopped":
      return m(msg("sending to this place was turned off"));
  }
}

function RoutineResultDestinationSection(props: {
  readonly environmentId: EnvironmentId;
  readonly agentId: string;
  readonly routineId: string;
  readonly disabled: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [options, setOptions] = useState<readonly OpenBotRoutineResultConnectionOption[]>([]);
  const [saved, setSaved] = useState<OpenBotRoutineResultDestination | null | undefined>(undefined);

  const load = async () => {
    setLoading(true);
    setLoadFailed(false);
    const [optionsResult, destinationResult] = await Promise.all([
      runAtomCommand(appAtomRegistry, serverEnvironment.openbotRoutineResultsAction, {
        environmentId: props.environmentId,
        input: { _tag: "options" },
      }),
      runAtomCommand(appAtomRegistry, serverEnvironment.openbotRoutineResultsAction, {
        environmentId: props.environmentId,
        input: { _tag: "destination", agentId: props.agentId, routineId: props.routineId },
      }),
    ]);
    setLoading(false);
    if (
      optionsResult._tag === "Success" &&
      optionsResult.value._tag === "options" &&
      destinationResult._tag === "Success" &&
      destinationResult.value._tag === "destination"
    ) {
      setOptions(optionsResult.value.connections);
      setSaved(destinationResult.value.destination);
    } else {
      setLoadFailed(true);
    }
  };

  const toggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next && saved === undefined && !loading) {
      void load();
    }
  };

  const persist = async (destination: OpenBotRoutineResultDestinationInput | null) => {
    if (props.disabled || saving) return;
    setSaving(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotRoutineResultsAction,
      {
        environmentId: props.environmentId,
        input: {
          _tag: "setDestination",
          agentId: props.agentId,
          routineId: props.routineId,
          destination,
        },
      },
    );
    setSaving(false);
    if (result._tag !== "Success" || result.value._tag !== "destination") {
      reportOpenBotFailure(m(msg("Could not update the routine result destination.")), result, m);
      return;
    }
    setSaved(result.value.destination);
  };

  const places = options.flatMap((connection) =>
    connection.places.map((place) => ({
      key: `${connection.connectionId}/${place.id}`,
      label: `${connection.connectionName} · ${place.name}`,
      input: {
        connectionId: connection.connectionId,
        placeId: place.id,
        placeName: place.name,
      } satisfies OpenBotRoutineResultDestinationInput,
    })),
  );
  const failedConnections = options.filter((connection) => connection.placesFailed);

  return (
    <View layout={{ gap: 6 }}>
      <View layout={{ flexDirection: "row", alignItems: "center" }}>
        <Button
          compact
          tone="text"
          label={
            saved
              ? `${m(msg("Result destination"))}: ${saved.connectionName} · ${saved.placeName}`
              : open
                ? m(msg("Hide result destination"))
                : m(msg("Result destination"))
          }
          onPress={toggleOpen}
        />
      </View>
      {open ? (
        <View
          layout={{ gap: 8, paddingLeft: 10, paddingRight: 10, paddingTop: 10, paddingBottom: 10 }}
          style={{ background: theme.subtle, cornerRadius: 8 }}
        >
          {loading ? (
            <Label>{m(msg("Loading result destinations…"))}</Label>
          ) : loadFailed ? (
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Label>{m(msg("Could not load the messaging places."))}</Label>
              <Button
                compact
                tone="secondary"
                label={m(msg("Retry"))}
                onPress={() => void load()}
              />
            </View>
          ) : (
            <>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                  {m(msg("Send answers to"))}
                </Text>
                {saved ? (
                  <Button
                    compact
                    tone="text"
                    disabled={props.disabled || saving}
                    label={m(msg("Remove"))}
                    onPress={() => void persist(null)}
                  />
                ) : null}
              </View>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Chip
                  label={m(msg("Only this chat"))}
                  selected={saved === null}
                  onPress={() => void persist(null)}
                />
                {places.map((place) => {
                  const selected =
                    saved !== null &&
                    saved !== undefined &&
                    saved.connectionId === place.input.connectionId &&
                    saved.placeId === place.input.placeId;
                  return (
                    <Chip
                      key={place.key}
                      label={place.label}
                      selected={selected}
                      onPress={() => void persist(place.input)}
                    />
                  );
                })}
              </View>
              {places.length === 0 ? (
                <Label>
                  {m(
                    msg(
                      "Connect Telegram, Discord, Slack, or WhatsApp in Integrations to deliver routine answers outside this chat.",
                    ),
                  )}
                </Label>
              ) : null}
              {failedConnections.map((connection) => (
                <Label key={connection.connectionId}>
                  {`${m(msg("Could not load the places of"))} ${connection.connectionName}.`}
                </Label>
              ))}
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

function RoutineRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly routineId: string;
  readonly canManageResultDestinations: boolean;
}) {
  const m = useMessages();
  const theme = useTheme();
  const statusLabel = useRunStatusLabel();
  const agentId = "botId" in props.target ? props.target.botId : null;
  const [deliveries, setDeliveries] = useState<readonly OpenBotRoutineResultDelivery[]>([]);
  const [resendingRunId, setResendingRunId] = useState<string | null>(null);

  useEffect(() => {
    if (!props.canManageResultDestinations || !agentId) return;
    let active = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotRoutineResultsAction, {
      environmentId: props.environmentId,
      input: { _tag: "deliveries", agentId, routineId: props.routineId },
    }).then((result) => {
      if (!active) return;
      if (result._tag === "Success" && result.value._tag === "deliveries") {
        setDeliveries(result.value.deliveries);
      }
    });
    return () => {
      active = false;
    };
  }, [props.canManageResultDestinations, agentId, props.environmentId, props.routineId]);

  const resend = async (runId: string) => {
    if (!agentId || resendingRunId !== null) return;
    setResendingRunId(runId);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotRoutineResultsAction,
      {
        environmentId: props.environmentId,
        input: { _tag: "resend", agentId, runId },
      },
    );
    setResendingRunId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not send the answer again.")), result, m);
      return;
    }
    const refreshed = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotRoutineResultsAction,
      {
        environmentId: props.environmentId,
        input: { _tag: "deliveries", agentId, routineId: props.routineId },
      },
    );
    if (refreshed._tag === "Success" && refreshed.value._tag === "deliveries") {
      setDeliveries(refreshed.value.deliveries);
    }
  };

  const deliveryByRunId = new Map(deliveries.map((item) => [item.runId, item]));
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { ...props.target, routineId: props.routineId, limit: 10 },
    }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  if (data === null && result.waiting) return <Label>{m(msg("Loading runs…"))}</Label>;
  const runs = data?.runs ?? [];
  if (runs.length === 0) return <Label>{m(msg("No runs yet."))}</Label>;
  return (
    <View
      layout={{ gap: 6, paddingLeft: 8, paddingRight: 8, paddingTop: 8, paddingBottom: 8 }}
      style={{ background: theme.subtle, cornerRadius: 8 }}
    >
      {runs.map((run) => {
        const delivery = deliveryByRunId.get(run.id);
        const deliveryText = delivery
          ? delivery.reason
            ? `${deliveryStatusLabel(m, delivery.status, delivery.destination.placeName)}: ${deliveryReasonLabel(m, delivery.reason)}`
            : deliveryStatusLabel(m, delivery.status, delivery.destination.placeName)
          : null;
        const canResend =
          delivery !== undefined &&
          (delivery.status === "failed" || delivery.status === "uncertain");
        return (
          <View key={run.id} layout={{ gap: 2 }}>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                {statusLabel(run.status)}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {formatMessageTimestamp(run.createdAt)}
              </Text>
            </View>
            {run.error ? (
              <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                {run.error}
              </Text>
            ) : null}
            {deliveryText ? (
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <Text
                  fontSize={12}
                  color={delivery?.status === "failed" ? theme.danger : theme.secondary}
                  numberOfLines={0}
                >
                  {deliveryText}
                </Text>
                {canResend ? (
                  <Button
                    compact
                    tone="text"
                    disabled={resendingRunId === run.id}
                    label={resendingRunId === run.id ? m(msg("Sending…")) : m(msg("Send again"))}
                    onPress={() => void resend(run.id)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export function ChannelRoutinesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly selection?: CalendarSelection;
  readonly card?: OpenBotRoutineCard;
  readonly target: OpenBotRoutineTarget;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, target } = props;
  const { card } = props;
  const forBot = "botId" in target;
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: target }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const canManageWebhooks = useAtomValue(
    serverEnvironment.changeOpenBotWebhook.permissionAtom(environmentId),
  );
  const canManageResultDestinations = useAtomValue(
    serverEnvironment.openbotRoutineResultsAction.permissionAtom(environmentId),
  );
  const hookResult = useAtomValue(
    canManageWebhooks
      ? serverEnvironment.openbotWebhooks({ environmentId: environmentId, input: { target } })
      : noWebhooks,
  );
  const hooks = AsyncResult.getOrElse(hookResult, () => null);
  const [secret, setSecret] = useState<WebhookSecret | null>(null);
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(props.environmentId),
  );
  const rows: readonly RoutineRow[] = [...(data?.routines ?? []), ...(hooks?.routines ?? [])];
  const routines = card ? rows.filter((row) => row.id == card.routineId) : rows;
  const [expanded, setExpanded] = useState(false);
  const [editingId, setEditing] = useState<string | null>(
    props.selection?.slot ? "slot" : (props.selection?.routineId ?? null),
  );
  const editing =
    editingId == "new" || editingId == "slot"
      ? "new"
      : (routines?.find((row) => row.id == editingId) ?? null);
  const [runsOpenId, setRunsOpenId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const canManageScripts = useAtomValue(
    serverEnvironment.openbotRoutineAutomation.permissionAtom(environmentId),
  );
  const showAutomation = !card && forBot && canManageScripts && data?.allowAutomation != null;
  const scriptAction = async (
    action: { _tag: "configure"; enabled: boolean } | { _tag: "command"; routineId: string },
  ) => {
    if (!("botId" in target) || !canManageScripts) return;
    const input = { ...action, botId: target.botId };
    setSaving(true);
    const response = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotRoutineAutomation,
      { environmentId, input },
    ).finally(() => setSaving(false));
    reportOpenBotFailure(
      m(action._tag == "command" ? botLabels.commandError : botLabels.automationError),
      response,
      m,
    );
    if (response._tag == "Success" && response.value != null) copyText(response.value);
  };

  const webhookAction: WebhookAction = async (change) => {
    if (!canManageWebhooks) return null;
    setSaving(true);
    const input = { target, change };
    const response = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotWebhook, {
      environmentId,
      input,
    }).finally(() => setSaving(false));
    reportOpenBotFailure(m(wh.error), response, m);
    if (response._tag != "Success") return null;
    const result = response.value;
    setSecret((previous) => webhookSecretAfter(previous, change, result, hooks?.routines ?? []));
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
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelRoutine,
      { environmentId, input: { ...target, change } },
    ).finally(() => setSaving(false));
    reportOpenBotFailure(failure, outcome, m);
    return outcome._tag === "Success";
  };

  const removeScript = (routineId: string) =>
    run({ _tag: "update", routineId, checkScript: null }, m(botLabels.failed));

  const save = async (change: RoutineSubmit) => {
    const ok = await run(
      change,
      change._tag == "create"
        ? m(msg("Could not create the routine."))
        : m(msg("Could not update the routine.")),
    );
    if (ok) setEditing(null);
    return ok;
  };

  const testNow = async (routine: RoutineRow) => {
    const ok = await run(
      { _tag: "test", routineId: routine.id },
      m(msg("Could not run the routine.")),
    );
    if (ok) alert(m(msg`Started ${{ routine: routine.name }}`), "");
  };

  const remove = async (routine: RoutineRow) => {
    const confirmed = await confirmAlert({
      title: m(msg`Delete ${{ routine: routine.name }}?`),
      message:
        "url" in routine
          ? m(wh.delete)
          : forBot
            ? m(msg("Its schedule stops running. Existing chats stay with the bot."))
            : m(msg("Its schedule stops running. Existing messages stay in the channel.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (confirmed) {
      await run({ _tag: "delete", routineId: routine.id }, m(msg("Could not delete the routine.")));
    }
  };

  const current = routines[0];
  if (card && (!current || !canEdit)) return null;
  const title =
    card && current ? m(botLabels[card.action]) + " · " + current.name : m(msg("Routines"));
  const toggle = card ? (
    <View layout={ROW}>
      <Button
        compact
        tone="secondary"
        label={title}
        disabled={saving}
        onPress={() => {
          if (expanded) {
            setSecret(null);
            setEditing(null);
            setRunsOpenId(null);
          }
          setExpanded(!expanded);
        }}
      />
    </View>
  ) : null;
  if (card && !expanded) return toggle;
  return (
    <GroupedSection title={card ? undefined : title}>
      {card ? (
        toggle
      ) : (
        <View layout={ROW}>
          <Label>
            {hooks?.enabled
              ? m(wh.description)
              : forBot
                ? m(msg("Scheduled work this bot runs automatically."))
                : m(msg("Scheduled work this channel runs automatically."))}
          </Label>
        </View>
      )}
      {secret && canManageWebhooks ? (
        <View layout={{ ...ROW, gap: 8 }}>
          <Label>{secret.name + " · " + m(wh.once)}</Label>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={m(wh.copySecret)}
              onPress={() => void copyText(secret.value)}
            />
            <Button compact tone="text" label={m(wh.close)} onPress={() => setSecret(null)} />
          </View>
        </View>
      ) : null}
      {showAutomation ? (
        <View layout={{ ...ROW, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View layout={{ flex: 1, minWidth: 0 }}>
            <Text fontSize={15} color={theme.foreground}>
              {m(botLabels.allowAutomation)}
            </Text>
            <Text fontSize={12} color={theme.secondary}>
              {m(botLabels.automationHelp)}
            </Text>
          </View>
          <Switch
            value={data.allowAutomation}
            onChange={(enabled) => void scriptAction({ _tag: "configure", enabled })}
          />
        </View>
      ) : null}
      {routines.map((routine) =>
        editing !== "new" && editing?.id === routine.id ? (
          <RoutineEditor
            allowWebhook={hooks?.enabled == true}
            forBot={forBot}
            onRemoveScript={removeScript}
            key={routine.id}
            initial={routine}
            saving={saving}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <View key={routine.id} layout={{ ...ROW, gap: 8 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View layout={{ flex: 1, minWidth: 0 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                  {routine.name}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={3}>
                  {"url" in routine
                    ? m(wh.webhook) + " · " + (routine.trigger.eventType ?? m(wh.any))
                    : routineScheduleSummary(routine.trigger.schedule, m)}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
                  {routine.instruction}
                </Text>
              </View>
              <Switch
                value={routine.active}
                onChange={(active) =>
                  void run(
                    { _tag: "update", routineId: routine.id, active },
                    m(msg("Could not update the routine.")),
                  )
                }
              />
            </View>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone="secondary"
                label={m(msg("Run now"))}
                disabled={saving}
                onPress={() => void testNow(routine)}
              />
              {showAutomation && data.allowAutomation ? (
                <Button
                  compact
                  tone="text"
                  label={m(botLabels.copyCommand)}
                  disabled={saving}
                  onPress={() => void scriptAction({ _tag: "command", routineId: routine.id })}
                />
              ) : null}
              <Button
                compact
                tone="text"
                label={m(msg("Edit"))}
                onPress={() => setEditing(routine.id)}
              />
              <Button
                compact
                tone="text"
                label={runsOpenId === routine.id ? m(msg("Hide runs")) : m(msg("Show runs"))}
                onPress={() => setRunsOpenId(runsOpenId === routine.id ? null : routine.id)}
              />
              <Button
                compact
                tone="text"
                label={m(msg("Delete"))}
                onPress={() => void remove(routine)}
              />
            </View>
            {"url" in routine && hooks?.enabled ? (
              <WebhookSettings
                inChat={!!card}
                routine={routine}
                domain={hooks.domain}
                forBot={forBot}
                saving={saving}
                act={webhookAction}
              />
            ) : null}
            {"botId" in target && canManageResultDestinations ? (
              <RoutineResultDestinationSection
                environmentId={environmentId}
                agentId={target.botId}
                routineId={routine.id}
                disabled={saving}
              />
            ) : null}
            {runsOpenId === routine.id ? (
              <RoutineRuns
                environmentId={environmentId}
                target={target}
                routineId={routine.id}
                canManageResultDestinations={canManageResultDestinations}
              />
            ) : null}
          </View>
        ),
      )}
      {card ? null : editing === "new" ? (
        <RoutineEditor
          allowWebhook={hooks?.enabled == true}
          forBot={forBot}
          onRemoveScript={removeScript}
          initial={null}
          slot={editingId == "slot" ? props.selection?.slot : undefined}
          saving={saving}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <View layout={ROW}>
          <Button
            compact
            tone="secondary"
            icon="plus"
            label={m(msg("Add routine"))}
            onPress={() => setEditing("new")}
          />
        </View>
      )}
    </GroupedSection>
  );
}

function WebhookSettings(props: {
  readonly routine: OpenBotWebhook;
  readonly inChat: boolean;
  readonly domain: string | null;
  readonly forBot: boolean;
  readonly saving: boolean;
  readonly act: WebhookAction;
}) {
  const m = useMessages();
  const { forBot, saving, act, routine } = props;
  const routineId = routine.id;
  const [open, setOpen] = useState(props.inChat);
  const [domain, setDomain] = useState<string | null>(null);
  const [last, setLast] = useState<OpenBotWebhookResult | null>(null);
  const invoke = async (change: WebhookChange) => {
    const result = await act(change);
    if (result) {
      setLast(result._tag == "saved" ? null : result);
      if (change._tag == "domain") setDomain(null);
    }
    return result != null;
  };
  const replace = async (tag: "give" | "rotate") => {
    const title = m(tag == "give" ? wh.give : wh.rotate);
    const confirmed = await confirmAlert({
      title,
      message: m(wh.changed),
      confirmTitle: title,
      destructive: true,
    });
    if (confirmed) await invoke({ _tag: tag, routineId });
  };
  const enterSenderSecret = async () => {
    const text = await promptSecret({
      title: m(wh.sender),
      message: m(wh.changed),
      placeholder: m(wh.secret),
      confirmText: m(wh.save),
    });
    if (text?.trim()) await invoke({ _tag: "setSecret", routineId, secret: text.trim() });
  };
  return (
    <View layout={{ gap: 8 }}>
      <Button
        compact
        tone="text"
        label={m(open ? wh.close : wh.details)}
        onPress={() => {
          setOpen(!open);
          setLast(null);
        }}
      />
      {open ? (
        <>
          <Label>{m(wh.help)}</Label>
          <Label>{routine.url ?? m(wh.pending)}</Label>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {routine.url ? (
              <Button
                compact
                tone="secondary"
                label={m(wh.copyUrl)}
                onPress={() => {
                  if (routine.url) void copyText(routine.url);
                }}
              />
            ) : null}
            <Button
              compact
              tone="secondary"
              label={m(wh.test)}
              disabled={saving}
              onPress={() => void invoke({ _tag: "sendTest", routineId })}
            />
            <Button
              compact
              tone="secondary"
              label={m(wh.history)}
              disabled={saving}
              onPress={() => void invoke({ _tag: "activity", routineId })}
            />
          </View>
          {last?._tag == "tested" ? (
            <Label>
              {m(last.status == "started" ? wh.success : webhookReceiptLabel(last.reason))}
            </Label>
          ) : null}
          {last?._tag == "activity" ? (
            last.receipts.length ? (
              last.receipts.map((row) => (
                <View key={row.deliveryId} layout={{ gap: 8 }}>
                  <Label>{row.eventType + " · " + m(webhookReceiptLabel(row.reason))}</Label>
                  <Label>
                    {new Date(row.occurredAt).toLocaleString() + " · " + row.deliveryId}
                  </Label>
                </View>
              ))
            ) : (
              <Label>{m(wh.empty)}</Label>
            )
          ) : null}
          <Label>{m(wh.secret)}</Label>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={m(wh.rotate)}
              disabled={saving}
              onPress={() => void replace("rotate")}
            />
            {forBot ? (
              <Button
                compact
                tone="secondary"
                label={m(wh.give)}
                disabled={saving}
                onPress={() => void replace("give")}
              />
            ) : null}
            <Button
              compact
              tone="text"
              label={m(wh.sender)}
              disabled={saving}
              onPress={() => void enterSenderSecret()}
            />
          </View>

          {last?._tag == "given" ? <Label>{m(wh.given) + " " + last.name}</Label> : null}
          {!props.inChat ? (
            <>
              <Label>{m(wh.domain)}</Label>
              <Label>{m(wh.domainHelp)}</Label>
              <Field
                key={props.domain}
                placeholder="hooks.example.com"
                value={domain ?? props.domain ?? ""}
                onChange={setDomain}
              />
              <Button
                compact
                tone="secondary"
                label={m(wh.domainSave)}
                disabled={saving || domain == null || domain.trim() == (props.domain ?? "")}
                onPress={() =>
                  void invoke({ _tag: "domain", domain: domain?.trim() ? domain.trim() : null })
                }
              />
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
