import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import type { CalendarSelection, CalendarSlot } from "@t3tools/shared/openbotRoutineCalendar";
import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ROUTINE_INSTRUCTION_MAX_LENGTH,
  OPENBOT_ROUTINE_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotRoutineCard,
  type OpenBotRoutineTarget,
  type OpenBotWebhook,
  type OpenBotWebhookResult,
  type OpenBotWebhooks,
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
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SecretTextInput } from "../../components/ui/SecretTextInput";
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

const noWebhooks = Atom.make(AsyncResult.initial<OpenBotWebhooks>());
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
  readonly initial: RoutineRow | null;
  readonly allowWebhook: boolean;
  readonly saving: boolean;
  readonly onSave: (change: RoutineSubmit) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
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
        <View className="gap-2">
          <Text className="text-xs text-foreground-muted">{m(wh.help)}</Text>
          <Text className="text-xs text-foreground-muted">{m(wh.type)}</Text>
          <TextInput
            className={INPUT}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={m(wh.any)}
            maxLength={256}
            value={hook.eventType}
            onChangeText={(value) => setHook({ ...hook, eventType: value })}
          />
          {hook.filters.length > 0 ? (
            <Text className="text-xs text-foreground-muted">{m(wh.filters)}</Text>
          ) : null}
          {hook.filters.map((row, index) => (
            <View key={row.id} className="gap-2">
              <TextInput
                className={INPUT}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={m(wh.pointer)}
                maxLength={2048}
                value={row.pointer}
                onChangeText={(value) => adjustFilter(index, { pointer: value })}
              />
              <TextInput
                className={INPUT}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={m(wh.value)}
                value={row.value}
                onChangeText={(value) => adjustFilter(index, { value })}
              />
              <Button
                size="compact"
                tone="text"
                label={m(wh.remove)}
                onPress={() =>
                  setHook({ ...hook, filters: hook.filters.filter((_, i) => index != i) })
                }
              />
            </View>
          ))}
          {validFilters ? null : (
            <Text className="text-xs text-foreground-muted">{m(wh.invalid)}</Text>
          )}
          <Button
            size="compact"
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
        </>
      )}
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
      {!hook.enabled ? (
        <>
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
        </>
      ) : null}
      {props.forBot ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="flex-1 text-sm text-foreground">{m(botLabels.separate)}</Text>
          <ThemedSwitch value={separate} onValueChange={setSeparate} />
        </View>
      ) : null}
      {!hook.enabled && !removed && savedBot?.checkScript ? (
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
  readonly card?: OpenBotRoutineCard;
  readonly target: OpenBotRoutineTarget;
}) {
  const gt = useGT();
  const { environmentId, target } = props;
  const { card } = props;
  const forBot = "botId" in target;
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: target }),
  );
  const data = AsyncResult.getOrElse(result, () => null);
  const canManageWebhooks = useAtomValue(
    serverEnvironment.changeOpenBotWebhook.permissionAtom(environmentId),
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
  const showAutomation = !card && forBot && canManageScripts && data?.allowAutomation != null;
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

  const changeWebhook = useAtomCommand(serverEnvironment.changeOpenBotWebhook, {
    reportFailure: false,
  });
  const webhookAction: WebhookAction = async (change) => {
    if (!canManageWebhooks) return null;
    setSaving(true);
    const input = { target, change };
    const response = await changeWebhook({ environmentId, input }).finally(() => setSaving(false));
    reportOpenBotFailure(m(wh.error), response);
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
    const outcome = await changeRoutine({
      environmentId,
      input: { ...target, change },
    }).finally(() => setSaving(false));
    reportOpenBotFailure(failure, outcome);
    return outcome._tag === "Success";
  };

  const removeScript = (routineId: string) =>
    run({ _tag: "update", routineId, checkScript: null }, m(botLabels.failed));

  const save = async (change: RoutineSubmit) => {
    const ok = await run(
      change,
      change._tag == "create"
        ? gt`Could not create the routine.`
        : gt`Could not update the routine.`,
    );
    if (ok) setEditing(null);
    return ok;
  };

  const testNow = async (routine: RoutineRow) => {
    const ok = await run({ _tag: "test", routineId: routine.id }, gt`Could not run the routine.`);
    if (ok) Dialog.alert(gt`Started ${{ routine: routine.name }}`);
  };

  const remove = (routine: RoutineRow) =>
    Dialog.confirm({
      title: gt`Delete ${{ routine: routine.name }}?`,
      message:
        "url" in routine
          ? m(wh.delete)
          : forBot
            ? gt`Its schedule stops running. Existing chats stay with the bot.`
            : gt`Its schedule stops running. Existing messages stay in the channel.`,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () =>
        void run({ _tag: "delete", routineId: routine.id }, gt`Could not delete the routine.`),
    });

  const current = routines[0];
  if (card && (!current || !canEdit)) return null;
  const title = card && current ? m(botLabels[card.action]) + " · " + current.name : gt`Routines`;
  const toggle = card ? (
    <View className="px-4 py-3">
      <Button
        size="compact"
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
    <SettingsSection title={card ? undefined : title}>
      {card ? (
        toggle
      ) : (
        <View className="border-b border-border-subtle px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {hooks?.enabled ? (
              m(wh.description)
            ) : forBot ? (
              <T>Scheduled work this bot runs automatically.</T>
            ) : (
              <T>Scheduled work this channel runs automatically.</T>
            )}
          </Text>
        </View>
      )}
      {secret && canManageWebhooks ? (
        <View className="gap-2 border-b border-border-subtle px-4 py-3">
          <Text className="text-xs text-foreground-muted">{secret.name + " · " + m(wh.once)}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={m(wh.copySecret)}
              onPress={() => void copyTextWithHaptic(secret.value)}
            />
            <Button
              size="compact"
              tone="text"
              label={m(wh.close)}
              onPress={() => setSecret(null)}
            />
          </View>
        </View>
      ) : null}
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
          <View key={routine.id} className="gap-2 border-b border-border-subtle px-4 py-3">
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1">
                <Text className="font-t3-medium text-sm text-foreground">{routine.name}</Text>
                <Text className="text-xs text-foreground-muted" numberOfLines={3}>
                  {"url" in routine
                    ? m(wh.webhook) + " · " + (routine.trigger.eventType ?? m(wh.any))
                    : routineScheduleSummary(routine.trigger.schedule, m)}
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
            {runsOpenId === routine.id ? (
              <RoutineRuns environmentId={environmentId} target={target} routineId={routine.id} />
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
    Dialog.confirm({
      title,
      message: m(wh.changed),
      confirmText: title,
      destructive: true,
      onConfirm: () => void invoke({ _tag: tag, routineId }),
    });
  };
  const [sender, setSender] = useState("");
  const [inputOpen, setInputOpen] = useState(false);
  const enterSenderSecret = () => {
    setInputOpen(!inputOpen);
    setSender("");
  };
  const saveSender = async (text: string) => {
    if (saving || !/^[!-~]{16,1024}$/.test(text.trim())) return;
    if (await invoke({ _tag: "setSecret", routineId, secret: text.trim() })) {
      setSender("");
      setInputOpen(false);
    }
  };
  return (
    <View className="gap-2">
      <Button
        size="compact"
        tone="text"
        label={m(open ? wh.close : wh.details)}
        onPress={() => {
          setOpen(!open);
          setLast(null);
          setSender("");
          setInputOpen(false);
        }}
      />
      {open ? (
        <>
          <Text className="text-xs text-foreground-muted">{m(wh.help)}</Text>
          <Text className="text-xs text-foreground-muted">{routine.url ?? m(wh.pending)}</Text>
          <View className="flex-row flex-wrap gap-2">
            {routine.url ? (
              <Button
                size="compact"
                tone="secondary"
                label={m(wh.copyUrl)}
                onPress={() => {
                  if (routine.url) void copyTextWithHaptic(routine.url);
                }}
              />
            ) : null}
            <Button
              size="compact"
              tone="secondary"
              label={m(wh.test)}
              disabled={saving}
              onPress={() => void invoke({ _tag: "sendTest", routineId })}
            />
            <Button
              size="compact"
              tone="secondary"
              label={m(wh.history)}
              disabled={saving}
              onPress={() => void invoke({ _tag: "activity", routineId })}
            />
          </View>
          {last?._tag == "tested" ? (
            <Text className="text-xs text-foreground-muted">
              {m(last.status == "started" ? wh.success : webhookReceiptLabel(last.reason))}
            </Text>
          ) : null}
          {last?._tag == "activity" ? (
            last.receipts.length ? (
              last.receipts.map((row) => (
                <View key={row.deliveryId} className="gap-2">
                  <Text className="text-xs text-foreground-muted">
                    {row.eventType + " · " + m(webhookReceiptLabel(row.reason))}
                  </Text>
                  <Text className="text-xs text-foreground-muted">
                    {new Date(row.occurredAt).toLocaleString() + " · " + row.deliveryId}
                  </Text>
                </View>
              ))
            ) : (
              <Text className="text-xs text-foreground-muted">{m(wh.empty)}</Text>
            )
          ) : null}
          <Text className="text-xs text-foreground-muted">{m(wh.secret)}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={m(wh.rotate)}
              disabled={saving}
              onPress={() => void replace("rotate")}
            />
            {forBot ? (
              <Button
                size="compact"
                tone="secondary"
                label={m(wh.give)}
                disabled={saving}
                onPress={() => void replace("give")}
              />
            ) : null}
            <Button
              size="compact"
              tone="text"
              label={m(wh.sender)}
              disabled={saving}
              onPress={() => void enterSenderSecret()}
            />
          </View>
          {inputOpen ? (
            <View className="gap-2">
              <Text className="text-xs text-foreground-muted">{m(wh.changed)}</Text>
              <SecretTextInput
                accessibilityLabel={m(wh.secret)}
                value={sender}
                onChangeText={setSender}
                placeholder={m(wh.secret)}
                editable={!saving}
                onSubmitEditing={(value) => void saveSender(value)}
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(wh.save)}
                disabled={saving || !/^[!-~]{16,1024}$/.test(sender.trim())}
                onPress={() => void saveSender(sender)}
              />
            </View>
          ) : null}
          {last?._tag == "given" ? (
            <Text className="text-xs text-foreground-muted">{m(wh.given) + " " + last.name}</Text>
          ) : null}
          {!props.inChat ? (
            <>
              <Text className="text-xs text-foreground-muted">{m(wh.domain)}</Text>
              <Text className="text-xs text-foreground-muted">{m(wh.domainHelp)}</Text>
              <TextInput
                className={INPUT}
                autoCapitalize="none"
                autoCorrect={false}
                key={props.domain}
                placeholder="hooks.example.com"
                value={domain ?? props.domain ?? ""}
                onChangeText={setDomain}
              />
              <Button
                size="compact"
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
