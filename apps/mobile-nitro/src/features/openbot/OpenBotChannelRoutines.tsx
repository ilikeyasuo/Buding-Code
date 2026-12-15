import type { CalendarSelection, CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { alert, confirmAlert, copyText } from "../../ui/uikit.ts";
import { Switch } from "../settings/controls.tsx";
import { useRunStatusLabel } from "./OpenBotChannelTimeline.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  readonly initial: OpenBotChannelRoutine | null;
  readonly saving: boolean;
  readonly onSave: (change: RoutineSave) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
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
      <Label>{m(msg("If the server was offline at the scheduled time"))}</Label>
      <SegmentedControl
        selected={missedPolicy}
        onSelect={setMissedPolicy}
        options={[
          { value: "skip" as const, label: m(msg("Skip this run")) },
          { value: "run-once" as const, label: m(msg("Run once when the server starts")) },
        ]}
      />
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
      {!removed && savedBot?.checkScript ? (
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

function RoutineRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly target: OpenBotRoutineTarget;
  readonly routineId: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const statusLabel = useRunStatusLabel();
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

export function ChannelRoutinesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly selection?: CalendarSelection;
  readonly target: OpenBotRoutineTarget;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, target } = props;
  const forBot = "botId" in target;
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: target }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const routines = data?.routines ?? [];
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

  const run = async (change: RoutineChange, failure: string) => {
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

  const save = async (change: RoutineSave) => {
    const ok = await run(
      change,
      change._tag == "create"
        ? m(msg("Could not create the routine."))
        : m(msg("Could not update the routine.")),
    );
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
      message: forBot
        ? m(msg("Its schedule stops running. Existing chats stay with the bot."))
        : m(msg("Its schedule stops running. Existing messages stay in the channel.")),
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
        <Label>
          {forBot
            ? m(msg("Scheduled work this bot runs automatically."))
            : m(msg("Scheduled work this channel runs automatically."))}
        </Label>
      </View>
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
                  {routineScheduleSummary(routine.trigger.schedule, m)}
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
