import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import type { CalendarSelection, CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotRoutineTarget,
  type OpenBotChannelRoutine,
  type OpenBotChannelRoutineInput,
  type OpenBotRoutineLimitPolicy,
  type OpenBotRoutineMissedPolicy,
} from "@t3tools/contracts";
import {
  ROUTINE_KINDS,
  ROUTINE_DRAFT_KINDS,
  ROUTINE_TIMEZONE_PLACEHOLDER,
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
import { T, useGT, useMessages } from "gt-react-native";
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

const INPUT =
  "min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground";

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
  const [timezone, setTimezone] = useState(
    () => props.initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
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
    timezone.trim().length > 0 &&
    fields.every((field) => field.type == "choices" || field.valid);

  const save = () =>
    props.onSave(
      routineSave(
        props.initial,
        { name: trimmedName, instruction: trimmedInstruction, active, limitPolicy, missedPolicy },
        edited,
        timezone,
        props.forBot ? separate : undefined,
      ),
    );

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
        placeholder={
          props.forBot
            ? gt`What should the bot work on when this runs?`
            : gt`What should the channel work on when this runs?`
        }
        multiline
        className={cn(INPUT, "min-h-20")}
      />
      <Text className="text-xs text-foreground-muted">
        <T>Schedule</T>
      </Text>
      <View className="flex-row flex-wrap gap-1.5">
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
        <View key={field.label} className="gap-1.5">
          <Text className="text-xs text-foreground-muted">{field.label}</Text>
          {field.type == "choices" ? (
            <View className="flex-row flex-wrap gap-1.5">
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
            <TextInput
              accessibilityLabel={field.label}
              keyboardType={field.type == "number" ? "number-pad" : "default"}
              value={field.value}
              onChangeText={(text) => setSchedule(field.change(text))}
              maxLength={field.maxLength}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={
                field.type == "time"
                  ? "09:00"
                  : field.type == "date"
                    ? "2026-01-31"
                    : field.type == "text"
                      ? "0 9 * * 1-5"
                      : undefined
              }
              className={cn(INPUT, field.type == "text" ? "font-mono" : "w-32")}
            />
          )}
        </View>
      ))}
      {hint ? <Text className="text-xs text-foreground-muted">{hint}</Text> : null}
      {!props.initial ? (
        <View className="gap-1.5">
          <Text className="text-xs text-foreground-muted">
            <T>Time zone</T>
          </Text>
          <TextInput
            accessibilityLabel={gt`Time zone`}
            value={timezone}
            onChangeText={setTimezone}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={ROUTINE_TIMEZONE_PLACEHOLDER}
            className={INPUT}
          />
        </View>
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
      {props.forBot ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="flex-1 text-sm text-foreground">{m(botLabels.separate)}</Text>
          <ThemedSwitch value={separate} onValueChange={setSeparate} />
        </View>
      ) : null}
      {!removed && savedBot?.checkScript ? (
        <View className="gap-2">
          <Text className="text-sm text-foreground">
            {m(botLabels.script) + " · scripts/" + savedBot.checkScript}
          </Text>
          <Text className="text-xs text-foreground-muted">{m(botLabels.help)}</Text>
          <Button
            size="compact"
            tone="secondary"
            label={m(botLabels.remove)}
            disabled={props.saving}
            onPress={() => void removeScript()}
          />
        </View>
      ) : null}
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
          onPress={() => void save()}
        />
      </View>
    </View>
  );
}

function RoutineRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly routineId: string;
}) {
  const statusLabel = useRunStatusLabel();
  const formatTime = useMessageTimeFormatter();
  const query = useEnvironmentQuery(
    serverEnvironment.openbotChannelRoutineRuns({
      environmentId: props.environmentId,
      input: { ...props.target, routineId: props.routineId, limit: 10 },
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

export function ChannelRoutinesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly selection?: CalendarSelection;
  readonly target: OpenBotRoutineTarget;
}) {
  const gt = useGT();
  const { environmentId, target } = props;
  const forBot = "botId" in target;
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: target }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const routines = data?.routines ?? [];
  const changeRoutine = useAtomCommand(serverEnvironment.changeOpenBotChannelRoutine, {
    reportFailure: false,
  });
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
  const showAutomation = forBot && canManageScripts && data?.allowAutomation != null;
  const automation = useAtomCommand(serverEnvironment.openbotRoutineAutomation, {
    reportFailure: false,
  });
  const scriptAction = async (
    action: { _tag: "configure"; enabled: boolean } | { _tag: "command"; routineId: string },
  ) => {
    if (!("botId" in target) || !canManageScripts) return;
    const input = { ...action, botId: target.botId };
    setSaving(true);
    const response = await automation({ environmentId, input }).finally(() => setSaving(false));
    reportOpenBotFailure(
      m(action._tag == "command" ? botLabels.commandError : botLabels.automationError),
      response,
    );
    if (response._tag == "Success" && response.value != null)
      await copyTextWithHaptic(response.value);
  };

  const run = async (change: RoutineChange, failure: string) => {
    setSaving(true);
    const outcome = await changeRoutine({
      environmentId,
      input: { ...target, change },
    }).finally(() => setSaving(false));
    reportOpenBotFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const removeScript = (routineId: string) =>
    run({ _tag: "update", routineId, checkScript: null }, m(botLabels.failed));

  const save = async (change: RoutineSave) => {
    const ok = await run(
      change,
      change._tag == "create"
        ? gt`Could not create the routine.`
        : gt`Could not update the routine.`,
    );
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
      message: forBot
        ? gt`Its schedule stops running. Existing chats stay with the bot.`
        : gt`Its schedule stops running. Existing messages stay in the channel.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () =>
        void run({ _tag: "delete", routineId: routine.id }, gt`Could not delete the routine.`),
    });

  return (
    <SettingsSection title={gt`Routines`}>
      <View className="border-b border-border-subtle px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          {forBot ? (
            <T>Scheduled work this bot runs automatically.</T>
          ) : (
            <T>Scheduled work this channel runs automatically.</T>
          )}
        </Text>
      </View>
      {showAutomation ? (
        <View className="flex-row items-center gap-3 border-b border-border-subtle px-4 py-3">
          <View className="min-w-0 flex-1">
            <Text className="font-t3-medium text-sm text-foreground">
              {m(botLabels.allowAutomation)}
            </Text>
            <Text className="text-xs text-foreground-muted">{m(botLabels.automationHelp)}</Text>
          </View>
          <ThemedSwitch
            accessibilityLabel={m(botLabels.allowAutomation)}
            disabled={saving}
            value={data.allowAutomation}
            onValueChange={(enabled) => void scriptAction({ _tag: "configure", enabled })}
          />
        </View>
      ) : null}
      {routines.map((routine) =>
        editing !== "new" && editing?.id === routine.id ? (
          <RoutineEditor
            forBot={forBot}
            onRemoveScript={removeScript}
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
                <Text className="text-xs text-foreground-muted" numberOfLines={3}>
                  {routineScheduleSummary(routine.trigger.schedule, m)}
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
              {showAutomation && data.allowAutomation ? (
                <Button
                  size="compact"
                  tone="text"
                  label={m(botLabels.copyCommand)}
                  disabled={saving}
                  onPress={() => void scriptAction({ _tag: "command", routineId: routine.id })}
                />
              ) : null}
              <Button
                size="compact"
                tone="text"
                label={gt`Edit`}
                onPress={() => setEditing(routine.id)}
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
              <RoutineRuns environmentId={environmentId} target={target} routineId={routine.id} />
            ) : null}
          </View>
        ),
      )}
      {editing === "new" ? (
        <RoutineEditor
          forBot={forBot}
          onRemoveScript={removeScript}
          initial={null}
          slot={editingId == "slot" ? props.selection?.slot : undefined}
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
