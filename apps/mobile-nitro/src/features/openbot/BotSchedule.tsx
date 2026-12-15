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
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMessages, useLocale } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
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
      <GroupedSection title={m(labels.title)}>
        <View layout={{ gap: 9, padding: 16 }}>
          <Button
            compact
            tone="secondary"
            label={open ? m(msg("Collapse")) : m(msg("Open"))}
            onPress={() => setOpen(!open)}
          />
        </View>
      </GroupedSection>
      {open ? <ScheduleDays {...props} /> : null}
    </>
  );
}

function ScheduleDays({ environmentId, bots, channels, menu }: Props) {
  const m = useMessages();
  const locale = useLocale();
  const theme = useTheme();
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
        <Button compact tone="secondary" label={m(msg("Back"))} onPress={() => select(null)} />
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
      <View layout={{ gap: 9, padding: 16 }}>
        <Text fontSize={15} color={theme.foreground}>
          {item.routine.name}
        </Text>
        <Text fontSize={13} color={theme.secondary}>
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
      <Pressable key={item.id} onPress={() => select(item.selection)}>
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
      <GroupedSection title={range.title}>
        <View layout={{ gap: 9, padding: 16 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Button
              compact
              tone="secondary"
              label={m(labels.previous)}
              onPress={() => setAnchor(range.move(-1))}
            />
            <Button
              compact
              tone="secondary"
              label={m(labels.today)}
              onPress={() => setAnchor(today)}
            />
            <Button
              compact
              tone="secondary"
              label={m(labels.next)}
              onPress={() => setAnchor(range.move(1))}
            />
          </View>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Button
              compact
              tone={week ? "primary" : "secondary"}
              label={m(labels.week)}
              onPress={() => setWeek(true)}
            />
            <Button
              compact
              tone={week ? "secondary" : "primary"}
              label={m(labels.day)}
              onPress={() => setWeek(false)}
            />
            <Text fontSize={13} color={theme.secondary}>
              {range.zone.replaceAll("_", " ")}
            </Text>
          </View>
          <View layout={{ flexDirection: "row", justifyContent: "space-between" }}>
            {range.days.map((day) => (
              <Pressable
                key={day}
                layout={{ flex: 1, alignItems: "center", paddingTop: 8, paddingBottom: 8 }}
                onPress={() => openDay(day)}
              >
                <Text
                  fontSize={15}
                  fontWeight="medium"
                  color={anchor == day ? theme.primary : theme.foreground}
                >
                  {String(Number(day.slice(-2)))}
                </Text>
                <Text fontSize={13} color={theme.secondary}>
                  {String(agenda?.byDay.get(day)?.length ?? "·")}
                </Text>
              </Pressable>
            ))}
          </View>
          {range.changeDay ? (
            <Text fontSize={13} color={theme.secondary}>
              {m(labels.clock) + " · " + range.date(range.changeDay)}
            </Text>
          ) : null}
          {!agenda ? (
            <Text fontSize={13} color={theme.secondary}>
              {m(AsyncResult.isFailure(result) ? labels.error : labels.loading)}
            </Text>
          ) : null}
        </View>
      </GroupedSection>
      {agenda
        ? (week ? range.days : [anchor]).map((day) => {
            const entries = agenda.byDay.get(day) ?? [];
            const slot = allowed && bots.length ? calendarSlot(day, minute) : null;
            return (
              <GroupedSection
                key={day}
                title={(day == today ? m(labels.today) + " · " : "") + range.date(day)}
              >
                {entries.slice(0, limit).map((item) => entry(item))}
                {entries.length > limit ? (
                  <Button
                    compact
                    tone="text"
                    label={"+" + (entries.length - limit)}
                    onPress={() => openDay(day)}
                  />
                ) : null}
                {!entries.length || slot ? (
                  <View
                    layout={{
                      paddingLeft: 16,
                      paddingRight: 16,
                      paddingTop: 6,
                      paddingBottom: 6,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <Text fontSize={13} color={theme.secondary}>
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
              </GroupedSection>
            );
          })
        : null}
      {agenda ? (
        <GroupedSection title={m(labels.upcoming)}>
          {agenda.upcoming.length ? (
            agenda.upcoming.map((item) => entry(item, true))
          ) : (
            <View layout={{ gap: 9, padding: 16 }}>
              <Text fontSize={13} color={theme.secondary}>
                {m(labels.none)}
              </Text>
            </View>
          )}
        </GroupedSection>
      ) : null}
    </>
  );
}
