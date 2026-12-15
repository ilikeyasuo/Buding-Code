import { useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import type { EnvironmentId, OpenBotBot, OpenBotChannelSummary } from "@t3tools/contracts";
import {
  calendarEntries,
  calendarLabels as labels,
  calendarSlot,
  calendarToday,
  calendarWindow,
  type CalendarEntry,
  type CalendarSelection,
} from "@t3tools/shared/openbotRoutineCalendar";
import { AsyncResult } from "effect/reactivity";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { msg, useMessages, useLocale } from "gt-react-native";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ChannelRoutinesSection } from "./OpenBotChannelRoutines.tsx";

type Props = {
  environmentId: EnvironmentId;
  bots: readonly OpenBotBot[];
  channels: readonly OpenBotChannelSummary[];
  menu: (title: string, actions: { title: string; run: () => void }[]) => ReactNode;
};

export function BotSchedule(props: Props) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsSection title={m(labels.title)}>
        <View className="gap-2.5 px-4 py-3">
          <Button
            size="compact"
            tone="secondary"
            label={open ? m(msg("Collapse")) : m(msg("Open"))}
            onPress={() => setOpen(!open)}
          />
        </View>
      </SettingsSection>
      {open ? <ScheduleDays {...props} /> : null}
    </>
  );
}

function ScheduleDays({ environmentId, bots, channels, menu }: Props) {
  const m = useMessages();
  const locale = useLocale();

  const minute = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  const today = calendarToday(minute);
  const [anchor, setAnchor] = useState(today);
  const [week, setWeek] = useState(true);
  const range = calendarWindow(anchor, "week", locale);
  const result = useAtomValue(
    serverEnvironment.openbotRoutineCalendar({ environmentId, input: range.input }),
  );
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const [selection, select] = useState<CalendarSelection | null>(null);
  if (selection && allowed)
    return (
      <>
        <Button
          size="compact"
          tone="secondary"
          label={m(msg("Back"))}
          onPress={() => select(null)}
        />
        <ChannelRoutinesSection
          environmentId={environmentId}
          target={selection.target}
          selection={selection}
        />
      </>
    );
  const openDay = (day: string) => {
    setAnchor(day);
    setWeek(false);
  };
  const entry = (item: CalendarEntry, upcoming = false) => {
    const detail = (
      <View className="gap-2.5 px-4 py-3">
        <Text className="text-sm text-foreground">{item.routine.name}</Text>
        <Text className="text-xs text-foreground-muted">
          {[
            upcoming ? range.date(item.day) : null,
            item.time,
            item.selection.name,
            m(labels[item.status]),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
    );
    return allowed ? (
      <Pressable key={item.id} accessibilityRole="button" onPress={() => select(item.selection)}>
        {detail}
      </Pressable>
    ) : (
      <View key={item.id}>{detail}</View>
    );
  };
  const agenda = AsyncResult.isSuccess(result)
    ? calendarEntries(result.value, bots, channels, minute, locale)
    : null;
  const limit = week ? 4 : Infinity;
  return (
    <>
      <SettingsSection title={range.title}>
        <View className="gap-2.5 px-4 py-3">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Button
              size="compact"
              tone="secondary"
              label={m(labels.previous)}
              onPress={() => setAnchor(range.move(-1))}
            />
            <Button
              size="compact"
              tone="secondary"
              label={m(labels.today)}
              onPress={() => setAnchor(today)}
            />
            <Button
              size="compact"
              tone="secondary"
              label={m(labels.next)}
              onPress={() => setAnchor(range.move(1))}
            />
          </View>
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Button
              size="compact"
              tone={week ? "primary" : "secondary"}
              label={m(labels.week)}
              onPress={() => setWeek(true)}
            />
            <Button
              size="compact"
              tone={week ? "secondary" : "primary"}
              label={m(labels.day)}
              onPress={() => setWeek(false)}
            />
            <Text className="text-xs text-foreground-muted">{range.zone.replaceAll("_", " ")}</Text>
          </View>
          <View className="flex-row justify-between">
            {range.days.map((day) => (
              <Pressable
                key={day}
                accessibilityRole="button"
                accessibilityLabel={range.date(day)}
                className="flex-1 items-center py-2"
                onPress={() => openDay(day)}
              >
                <Text className={anchor == day ? "font-t3-medium text-primary" : "text-foreground"}>
                  {Number(day.slice(-2))}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {String(agenda?.byDay.get(day)?.length ?? "·")}
                </Text>
              </Pressable>
            ))}
          </View>
          {range.changeDay ? (
            <Text className="text-xs text-foreground-muted">
              {m(labels.clock) + " · " + range.date(range.changeDay)}
            </Text>
          ) : null}
          {!agenda ? (
            <Text className="text-xs text-foreground-muted">
              {m(AsyncResult.isFailure(result) ? labels.error : labels.loading)}
            </Text>
          ) : null}
        </View>
      </SettingsSection>
      {agenda
        ? (week ? range.days : [anchor]).map((day) => {
            const entries = agenda.byDay.get(day) ?? [];
            const slot = allowed && bots.length ? calendarSlot(day, minute) : null;
            return (
              <SettingsSection
                key={day}
                title={(day == today ? m(labels.today) + " · " : "") + range.date(day)}
              >
                {entries.slice(0, limit).map((item) => entry(item))}
                {entries.length > limit ? (
                  <Button
                    size="compact"
                    tone="text"
                    label={"+" + (entries.length - limit)}
                    onPress={() => openDay(day)}
                  />
                ) : null}
                {!entries.length || slot ? (
                  <View className="flex-row items-center justify-between px-4 py-2">
                    <Text className="text-xs text-foreground-muted">
                      {m(entries.length ? labels.add : labels.empty)}
                    </Text>
                    {slot
                      ? menu(
                          m(labels.add),
                          bots.map((bot) => ({
                            title: bot.name,
                            run: () => select({ name: bot.name, target: { botId: bot.id }, slot }),
                          })),
                        )
                      : null}
                  </View>
                ) : null}
              </SettingsSection>
            );
          })
        : null}
      {agenda ? (
        <SettingsSection title={m(labels.upcoming)}>
          {agenda.upcoming.length ? (
            agenda.upcoming.map((item) => entry(item, true))
          ) : (
            <View className="gap-2.5 px-4 py-3">
              <Text className="text-xs text-foreground-muted">{m(labels.none)}</Text>
            </View>
          )}
        </SettingsSection>
      ) : null}
    </>
  );
}
