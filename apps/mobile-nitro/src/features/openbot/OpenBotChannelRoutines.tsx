import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_ROUTINE_CRON_MAX_LENGTH,
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotChannelRoutine,
  type OpenBotChannelRoutineInput,
  type OpenBotRoutineIntervalUnit,
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
  type OpenBotRoutineSchedule,
} from "@t3tools/contracts";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { Switch } from "../settings/controls.tsx";
import { useRunStatusLabel } from "./OpenBotChannelTimeline.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type RoutineChange = OpenBotChannelRoutineInput["change"];
type RoutineDraft = Omit<Extract<RoutineChange, { _tag: "create" }>, "_tag" | "timezone">;
type ScheduleKind = Exclude<OpenBotRoutineSchedule["kind"], "advanced">;

const SCHEDULE_KINDS: ReadonlyArray<ScheduleKind> = [
  "daily",
  "weekdays",
  "weekly",
  "hourly",
  "monthly",
  "interval",
  "once",
  "custom",
];
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
const INTERVAL_UNITS: ReadonlyArray<OpenBotRoutineIntervalUnit> = ["minutes", "hours", "days"];
const ROW = { paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 } as const;

function todayDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function defaultSchedule(kind: ScheduleKind): OpenBotRoutineSchedule {
  switch (kind) {
    case "hourly":
      return { kind: "hourly", minute: 0 };
    case "daily":
      return { kind: "daily", time: "09:00" };
    case "weekdays":
      return { kind: "weekdays", time: "09:00" };
    case "weekly":
      return { kind: "weekly", weekday: 1, time: "09:00" };
    case "monthly":
      return { kind: "monthly", day: 1, time: "09:00" };
    case "interval":
      return { kind: "interval", amount: 30, unit: "minutes", anchorAt: new Date().toISOString() };
    case "once":
      return { kind: "once", date: todayDate(), time: "09:00" };
    case "custom":
      return { kind: "custom", expression: "0 9 * * 1-5" };
  }
}

function useWeekdayLabel() {
  const m = useMessages();
  return (weekday: number) =>
    [
      m(msg("Sunday")),
      m(msg("Monday")),
      m(msg("Tuesday")),
      m(msg("Wednesday")),
      m(msg("Thursday")),
      m(msg("Friday")),
      m(msg("Saturday")),
    ][weekday] ?? String(weekday);
}

function useScheduleSummary() {
  const m = useMessages();
  const weekdayLabel = useWeekdayLabel();
  return (schedule: OpenBotRoutineSchedule): string => {
    switch (schedule.kind) {
      case "hourly":
        return m(msg`Every hour at :${{ minute: String(schedule.minute).padStart(2, "0") }}`);
      case "daily":
        return m(msg`Every day at ${{ time: schedule.time }}`);
      case "weekdays":
        return m(msg`Weekdays at ${{ time: schedule.time }}`);
      case "weekly":
        return m(msg`${{ weekday: weekdayLabel(schedule.weekday) }} at ${{ time: schedule.time }}`);
      case "monthly":
        return m(msg`Day ${{ day: schedule.day }} of every month at ${{ time: schedule.time }}`);
      case "interval":
        return schedule.unit === "minutes"
          ? m(msg`Every ${{ amount: schedule.amount }} minutes`)
          : schedule.unit === "hours"
            ? m(msg`Every ${{ amount: schedule.amount }} hours`)
            : m(msg`Every ${{ amount: schedule.amount }} days`);
      case "once":
        return m(msg`Once on ${{ date: schedule.date }} at ${{ time: schedule.time }}`);
      case "custom":
        return m(msg`Cron ${{ expression: schedule.expression }}`);
      case "advanced":
        return m(msg("Advanced schedule"));
    }
  };
}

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

const toNumber = (value: string, fallback: number, min: number, max: number) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : Math.min(max, Math.max(min, parsed));
};

function RoutineEditor(props: {
  readonly initial: OpenBotChannelRoutine | null;
  readonly saving: boolean;
  readonly onSave: (draft: RoutineDraft) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
  const m = useMessages();
  const weekdayLabel = useWeekdayLabel();
  const [name, setName] = useState(props.initial?.name ?? "");
  const [instruction, setInstruction] = useState(props.initial?.instruction ?? "");
  const [active, setActive] = useState(props.initial?.active ?? true);
  const [limitPolicy, setLimitPolicy] = useState<OpenBotRoutineLimitPolicy>(
    props.initial?.limitPolicy ?? "wait",
  );
  const [missedPolicy, setMissedPolicy] = useState<OpenBotRoutineMissedPolicy>(
    props.initial?.missedPolicy ?? "skip",
  );
  const [schedule, setSchedule] = useState<OpenBotRoutineSchedule>(
    () => props.initial?.trigger.schedule ?? defaultSchedule("daily"),
  );
  // Switching kinds replaces the fields; their inputs start over from the new defaults.
  const [kindKey, setKindKey] = useState(0);
  const kind: ScheduleKind = schedule.kind === "advanced" ? "custom" : schedule.kind;
  const kindLabel: Record<ScheduleKind, string> = {
    hourly: m(msg("Hourly")),
    daily: m(msg("Daily")),
    weekdays: m(msg("Weekdays")),
    weekly: m(msg("Weekly")),
    monthly: m(msg("Monthly")),
    interval: m(msg("Interval")),
    once: m(msg("Once")),
    custom: m(msg("Custom")),
  };
  const unitLabel: Record<OpenBotRoutineIntervalUnit, string> = {
    minutes: m(msg("Minutes")),
    hours: m(msg("Hours")),
    days: m(msg("Days")),
  };
  const trimmedName = name.trim();
  const trimmedInstruction = instruction.trim();
  const scheduleValid = schedule.kind !== "custom" || schedule.expression.trim().length > 0;
  const canSubmit =
    !props.saving && trimmedName.length > 0 && trimmedInstruction.length > 0 && scheduleValid;
  const timeField =
    schedule.kind === "daily" ||
    schedule.kind === "weekdays" ||
    schedule.kind === "weekly" ||
    schedule.kind === "monthly" ||
    schedule.kind === "once" ? (
      <Field
        value={schedule.time}
        placeholder="09:00"
        width={90}
        onChange={(time) => setSchedule({ ...schedule, time })}
      />
    ) : null;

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
        placeholder={m(msg("What should the channel work on when this runs?"))}
        multiline
        maxLength={OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH}
        onChange={setInstruction}
      />
      <Label>{m(msg("Schedule"))}</Label>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {SCHEDULE_KINDS.map((option) => (
          <Chip
            key={option}
            label={kindLabel[option]}
            selected={kind === option}
            onPress={() => {
              if (option === kind) return;
              setSchedule(defaultSchedule(option));
              setKindKey((key) => key + 1);
            }}
          />
        ))}
      </View>
      <View key={kindKey} layout={{ gap: 8 }}>
        {schedule.kind === "hourly" ? (
          <Field
            value={String(schedule.minute)}
            placeholder={m(msg("Minute"))}
            width={90}
            onChange={(value) => setSchedule({ kind: "hourly", minute: toNumber(value, 0, 0, 59) })}
          />
        ) : schedule.kind === "daily" || schedule.kind === "weekdays" ? (
          timeField
        ) : schedule.kind === "weekly" ? (
          <>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {WEEKDAYS.map((weekday) => (
                <Chip
                  key={weekday}
                  label={weekdayLabel(weekday)}
                  selected={schedule.weekday === weekday}
                  onPress={() => setSchedule({ ...schedule, weekday })}
                />
              ))}
            </View>
            {timeField}
          </>
        ) : schedule.kind === "monthly" ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Field
              value={String(schedule.day)}
              placeholder={m(msg("Day of month"))}
              width={80}
              onChange={(value) => setSchedule({ ...schedule, day: toNumber(value, 1, 1, 31) })}
            />
            {timeField}
          </View>
        ) : schedule.kind === "interval" ? (
          <>
            <Field
              value={String(schedule.amount)}
              placeholder={m(msg("Every"))}
              width={90}
              onChange={(value) =>
                setSchedule({ ...schedule, amount: toNumber(value, 1, 1, 10_000) })
              }
            />
            <View layout={{ flexDirection: "row", gap: 6 }}>
              {INTERVAL_UNITS.map((unit) => (
                <Chip
                  key={unit}
                  label={unitLabel[unit]}
                  selected={schedule.unit === unit}
                  onPress={() => setSchedule({ ...schedule, unit })}
                />
              ))}
            </View>
          </>
        ) : schedule.kind === "once" ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Field
              value={schedule.date}
              placeholder="2026-01-31"
              width={120}
              onChange={(date) => setSchedule({ ...schedule, date })}
            />
            {timeField}
          </View>
        ) : schedule.kind === "custom" ? (
          <Field
            value={schedule.expression}
            placeholder={m(msg("Cron expression"))}
            maxLength={OPENBOT_ROUTINE_CRON_MAX_LENGTH}
            onChange={(expression) => setSchedule({ kind: "custom", expression })}
          />
        ) : null}
      </View>
      <Label>{m(msg("If the account is at its limit"))}</Label>
      <SegmentedControl
        selected={limitPolicy}
        onSelect={setLimitPolicy}
        options={[
          { value: "wait" as const, label: m(msg("Wait and run after the reset")) },
          { value: "skip" as const, label: m(msg("Skip this run")) },
        ]}
      />
      <Label>{m(msg("If the server was offline at the scheduled time"))}</Label>
      <SegmentedControl
        selected={missedPolicy}
        onSelect={setMissedPolicy}
        options={[
          { value: "skip" as const, label: m(msg("Skip this run")) },
          { value: "run-once" as const, label: m(msg("Run once when the server starts")) },
        ]}
      />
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
          onPress={() =>
            void props.onSave({
              name: trimmedName,
              instruction: trimmedInstruction,
              active,
              limitPolicy,
              missedPolicy,
              schedule:
                schedule.kind === "custom"
                  ? { kind: "custom", expression: schedule.expression.trim() }
                  : schedule,
            })
          }
        />
      </View>
    </View>
  );
}

function RoutineRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly routineId: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const statusLabel = useRunStatusLabel();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { channelId: props.channelId, routineId: props.routineId, limit: 10 },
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
      {runs.map((run) => (
        <View key={run.id} layout={{ gap: 2 }}>
          <View
            layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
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
        </View>
      ))}
    </View>
  );
}

/** Scheduled routines that run automatically in this channel. */
export function ChannelRoutinesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, channelId } = props;
  const scheduleSummary = useScheduleSummary();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: { channelId } }),
  );
  const routines = AsyncResult.getOrElse(result, () => null)?.routines ?? [];
  const [editing, setEditing] = useState<"new" | OpenBotChannelRoutine | null>(null);
  const [runsOpenId, setRunsOpenId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const run = async (change: RoutineChange, failure: string) => {
    setSaving(true);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelRoutine,
      { environmentId, input: { channelId, change } },
    ).finally(() => setSaving(false));
    reportOpenBotFailure(failure, outcome, m);
    return outcome._tag === "Success";
  };

  const save = async (draft: RoutineDraft) => {
    const ok =
      editing === "new"
        ? await run(
            {
              _tag: "create",
              ...draft,
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
            m(msg("Could not create the routine.")),
          )
        : editing
          ? await run(
              { _tag: "update", routineId: editing.id, ...draft },
              m(msg("Could not update the routine.")),
            )
          : false;
    if (ok) setEditing(null);
    return ok;
  };

  const testNow = async (routine: OpenBotChannelRoutine) => {
    const ok = await run(
      { _tag: "test", routineId: routine.id },
      m(msg("Could not run the routine.")),
    );
    if (ok) alert(m(msg`Started ${{ routine: routine.name }}`), "");
  };

  const remove = async (routine: OpenBotChannelRoutine) => {
    const confirmed = await confirmAlert({
      title: m(msg`Delete ${{ routine: routine.name }}?`),
      message: m(msg("Its schedule stops running. Existing messages stay in the channel.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (confirmed) {
      await run({ _tag: "delete", routineId: routine.id }, m(msg("Could not delete the routine.")));
    }
  };

  return (
    <GroupedSection title={m(msg("Routines"))}>
      <View layout={ROW}>
        <Label>{m(msg("Scheduled work this channel runs automatically."))}</Label>
      </View>
      {routines.map((routine) =>
        editing !== "new" && editing?.id === routine.id ? (
          <RoutineEditor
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
                <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                  {scheduleSummary(routine.trigger.schedule)}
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
              <Button
                compact
                tone="text"
                label={m(msg("Edit"))}
                onPress={() => setEditing(routine)}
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
            {runsOpenId === routine.id ? (
              <RoutineRuns
                environmentId={environmentId}
                channelId={channelId}
                routineId={routine.id}
              />
            ) : null}
          </View>
        ),
      )}
      {editing === "new" ? (
        <RoutineEditor
          initial={null}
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
