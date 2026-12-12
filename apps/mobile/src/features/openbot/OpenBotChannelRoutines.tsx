import { useAtomValue } from "@effect/atom-react";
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
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { cn } from "../../lib/cn";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { useRunStatusLabel } from "./OpenBotChannelTimeline";
import { reportOpenBotFailure } from "./openbotHelpers";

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
const INPUT =
  "min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground";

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
  const gt = useGT();
  return (weekday: number) =>
    [gt`Sunday`, gt`Monday`, gt`Tuesday`, gt`Wednesday`, gt`Thursday`, gt`Friday`, gt`Saturday`][
      weekday
    ] ?? String(weekday);
}

function useScheduleSummary() {
  const gt = useGT();
  const weekdayLabel = useWeekdayLabel();
  return (schedule: OpenBotRoutineSchedule): string => {
    switch (schedule.kind) {
      case "hourly":
        return gt`Every hour at :${{ minute: String(schedule.minute).padStart(2, "0") }}`;
      case "daily":
        return gt`Every day at ${{ time: schedule.time }}`;
      case "weekdays":
        return gt`Weekdays at ${{ time: schedule.time }}`;
      case "weekly":
        return gt`${{ weekday: weekdayLabel(schedule.weekday) }} at ${{ time: schedule.time }}`;
      case "monthly":
        return gt`Day ${{ day: schedule.day }} of every month at ${{ time: schedule.time }}`;
      case "interval":
        return schedule.unit === "minutes"
          ? gt`Every ${{ amount: schedule.amount }} minutes`
          : schedule.unit === "hours"
            ? gt`Every ${{ amount: schedule.amount }} hours`
            : gt`Every ${{ amount: schedule.amount }} days`;
      case "once":
        return gt`Once on ${{ date: schedule.date }} at ${{ time: schedule.time }}`;
      case "custom":
        return gt`Cron ${{ expression: schedule.expression }}`;
      case "advanced":
        return gt`Advanced schedule`;
    }
  };
}

function Chip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={cn("rounded-full px-3 py-1.5", props.selected ? "bg-primary/20" : "bg-subtle")}
    >
      <Text
        className={cn(
          "text-xs",
          props.selected ? "font-t3-medium text-primary-text" : "text-foreground-muted",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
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
  const gt = useGT();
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
  const kind: ScheduleKind = schedule.kind === "advanced" ? "custom" : schedule.kind;
  const kindLabel: Record<ScheduleKind, string> = {
    hourly: gt`Hourly`,
    daily: gt`Daily`,
    weekdays: gt`Weekdays`,
    weekly: gt`Weekly`,
    monthly: gt`Monthly`,
    interval: gt`Interval`,
    once: gt`Once`,
    custom: gt`Custom`,
  };
  const unitLabel: Record<OpenBotRoutineIntervalUnit, string> = {
    minutes: gt`Minutes`,
    hours: gt`Hours`,
    days: gt`Days`,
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
      <TextInput
        accessibilityLabel={gt`Time`}
        value={schedule.time}
        onChangeText={(time) => setSchedule({ ...schedule, time })}
        placeholder="09:00"
        className={cn(INPUT, "w-24")}
      />
    ) : null;

  return (
    <View className="gap-3 border-b border-border-subtle px-4 py-3">
      <TextInput
        accessibilityLabel={gt`Routine name`}
        value={name}
        onChangeText={setName}
        maxLength={OPENBOT_ROUTINE_NAME_MAX_LENGTH}
        placeholder={gt`Such as Daily standup`}
        className={INPUT}
      />
      <TextInput
        accessibilityLabel={gt`Instruction`}
        value={instruction}
        onChangeText={setInstruction}
        maxLength={OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH}
        placeholder={gt`What should the channel work on when this runs?`}
        multiline
        className={cn(INPUT, "min-h-20")}
      />
      <Text className="text-xs text-foreground-muted">
        <T>Schedule</T>
      </Text>
      <View className="flex-row flex-wrap gap-1.5">
        {SCHEDULE_KINDS.map((option) => (
          <Chip
            key={option}
            label={kindLabel[option]}
            selected={kind === option}
            onPress={() => {
              if (option !== kind) setSchedule(defaultSchedule(option));
            }}
          />
        ))}
      </View>
      {schedule.kind === "hourly" ? (
        <TextInput
          accessibilityLabel={gt`Minute`}
          keyboardType="number-pad"
          value={String(schedule.minute)}
          onChangeText={(value) =>
            setSchedule({ kind: "hourly", minute: toNumber(value, 0, 0, 59) })
          }
          className={cn(INPUT, "w-24")}
        />
      ) : schedule.kind === "daily" || schedule.kind === "weekdays" ? (
        timeField
      ) : schedule.kind === "weekly" ? (
        <View className="gap-2">
          <View className="flex-row flex-wrap gap-1.5">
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
        </View>
      ) : schedule.kind === "monthly" ? (
        <View className="flex-row items-center gap-2">
          <TextInput
            accessibilityLabel={gt`Day of month`}
            keyboardType="number-pad"
            value={String(schedule.day)}
            onChangeText={(value) => setSchedule({ ...schedule, day: toNumber(value, 1, 1, 31) })}
            className={cn(INPUT, "w-20")}
          />
          {timeField}
        </View>
      ) : schedule.kind === "interval" ? (
        <View className="gap-2">
          <TextInput
            accessibilityLabel={gt`Every`}
            keyboardType="number-pad"
            value={String(schedule.amount)}
            onChangeText={(value) =>
              setSchedule({ ...schedule, amount: toNumber(value, 1, 1, 10_000) })
            }
            className={cn(INPUT, "w-24")}
          />
          <View className="flex-row gap-1.5">
            {INTERVAL_UNITS.map((unit) => (
              <Chip
                key={unit}
                label={unitLabel[unit]}
                selected={schedule.unit === unit}
                onPress={() => setSchedule({ ...schedule, unit })}
              />
            ))}
          </View>
        </View>
      ) : schedule.kind === "once" ? (
        <View className="flex-row items-center gap-2">
          <TextInput
            accessibilityLabel={gt`Date`}
            value={schedule.date}
            onChangeText={(date) => setSchedule({ ...schedule, date })}
            placeholder="2026-01-31"
            className={cn(INPUT, "w-32")}
          />
          {timeField}
        </View>
      ) : schedule.kind === "custom" ? (
        <TextInput
          accessibilityLabel={gt`Cron expression`}
          value={schedule.expression}
          onChangeText={(expression) => setSchedule({ kind: "custom", expression })}
          maxLength={OPENBOT_ROUTINE_CRON_MAX_LENGTH}
          autoCapitalize="none"
          autoCorrect={false}
          className={cn(INPUT, "font-mono")}
        />
      ) : null}
      <Text className="text-xs text-foreground-muted">
        <T>If the account is at its limit</T>
      </Text>
      <SegmentedControl
        selected={limitPolicy}
        onSelect={setLimitPolicy}
        options={[
          { value: "wait" as const, label: gt`Wait and run after the reset` },
          { value: "skip" as const, label: gt`Skip this run` },
        ]}
      />
      <Text className="text-xs text-foreground-muted">
        <T>If the server was offline at the scheduled time</T>
      </Text>
      <SegmentedControl
        selected={missedPolicy}
        onSelect={setMissedPolicy}
        options={[
          { value: "skip" as const, label: gt`Skip this run` },
          { value: "run-once" as const, label: gt`Run once when the server starts` },
        ]}
      />
      <View className="flex-row items-center justify-between">
        <Text className="text-sm text-foreground">
          <T>Active</T>
        </Text>
        <ThemedSwitch value={active} onValueChange={setActive} />
      </View>
      <View className="flex-row justify-end gap-2">
        <Button size="compact" tone="text" label={gt`Cancel`} onPress={props.onCancel} />
        <Button
          size="compact"
          tone="primary"
          label={props.initial ? gt`Save routine` : gt`Create routine`}
          disabled={!canSubmit}
          loading={props.saving}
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
  const statusLabel = useRunStatusLabel();
  const formatTime = useMessageTimeFormatter();
  const query = useEnvironmentQuery(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { channelId: props.channelId, routineId: props.routineId, limit: 10 },
    }),
  );
  if (query.isPending && query.data === null) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Loading runs…</T>
      </Text>
    );
  }
  const runs = query.data?.runs ?? [];
  if (runs.length === 0) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>No runs yet.</T>
      </Text>
    );
  }
  return (
    <View className="gap-1.5 rounded-lg bg-subtle p-2">
      {runs.map((run) => (
        <View key={run.id} className="gap-0.5">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="font-t3-medium text-xs text-foreground">
              {statusLabel(run.status)}
            </Text>
            <Text className="text-xs text-foreground-muted">{formatTime(run.createdAt)}</Text>
          </View>
          {run.error ? <Text className="text-xs text-danger-foreground">{run.error}</Text> : null}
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
  const gt = useGT();
  const { environmentId, channelId } = props;
  const scheduleSummary = useScheduleSummary();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: { channelId } }),
  );
  const routines = AsyncResult.getOrElse(result, () => null)?.routines ?? [];
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });
  const [editing, setEditing] = useState<"new" | OpenBotChannelRoutine | null>(null);
  const [runsOpenId, setRunsOpenId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const run = async (change: RoutineChange, failure: string) => {
    setSaving(true);
    const outcome = await changeRoutine({
      environmentId,
      input: { channelId, change },
    }).finally(() => setSaving(false));
    reportOpenBotFailure(failure, outcome);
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
            gt`Could not create the routine.`,
          )
        : editing
          ? await run(
              { _tag: "update", routineId: editing.id, ...draft },
              gt`Could not update the routine.`,
            )
          : false;
    if (ok) setEditing(null);
    return ok;
  };

  const testNow = async (routine: OpenBotChannelRoutine) => {
    const ok = await run({ _tag: "test", routineId: routine.id }, gt`Could not run the routine.`);
    if (ok) Dialog.alert(gt`Started ${{ routine: routine.name }}`);
  };

  const remove = (routine: OpenBotChannelRoutine) =>
    Dialog.confirm({
      title: gt`Delete ${{ routine: routine.name }}?`,
      message: gt`Its schedule stops running. Existing messages stay in the channel.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () =>
        void run({ _tag: "delete", routineId: routine.id }, gt`Could not delete the routine.`),
    });

  return (
    <SettingsSection title={gt`Routines`}>
      <View className="border-b border-border-subtle px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          <T>Scheduled work this channel runs automatically.</T>
        </Text>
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
          <View key={routine.id} className="gap-2 border-b border-border-subtle px-4 py-3">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1">
                <Text className="font-t3-medium text-sm text-foreground">{routine.name}</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                  {scheduleSummary(routine.trigger.schedule)}
                </Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                  {routine.instruction}
                </Text>
              </View>
              <ThemedSwitch
                value={routine.active}
                onValueChange={(active) =>
                  void run(
                    { _tag: "update", routineId: routine.id, active },
                    gt`Could not update the routine.`,
                  )
                }
              />
            </View>
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={gt`Run now`}
                disabled={saving}
                onPress={() => void testNow(routine)}
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Edit`}
                onPress={() => setEditing(routine)}
              />
              <Button
                size="compact"
                tone="text"
                label={runsOpenId === routine.id ? gt`Hide runs` : gt`Show runs`}
                onPress={() => setRunsOpenId(runsOpenId === routine.id ? null : routine.id)}
              />
              <Button
                size="compact"
                tone="text"
                label={gt`Delete`}
                onPress={() => remove(routine)}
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
        <View className="px-4 py-3">
          <Button
            size="compact"
            tone="secondary"
            icon="plus"
            label={gt`Add routine`}
            onPress={() => setEditing("new")}
          />
        </View>
      )}
    </SettingsSection>
  );
}
