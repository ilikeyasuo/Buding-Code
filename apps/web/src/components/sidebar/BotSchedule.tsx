import { useAtomValue } from "@effect/atom-react";
import {
  calendarEntries,
  calendarLabels as labels,
  calendarSlot,
  calendarToday,
  calendarWindow,
  type CalendarEntry,
  type CalendarSelection,
  type CalendarView,
} from "@t3tools/shared/openbotRoutineCalendar";
import { routineScheduleSummary } from "@t3tools/shared/openbotRoutineSchedule";
import { AsyncResult } from "effect/reactivity";
import { useLocale, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ChannelRoutines } from "../channels/ChannelRoutines";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

export default function BotSchedule({
  environments,
  close,
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
}) {
  const m = useMessages();
  const locale = useLocale();
  const minute = useNowMinute();
  const today = calendarToday(minute);
  const [anchor, setAnchor] = useState(today);
  const [view, setView] = useState<CalendarView>("week");
  const range = calendarWindow(anchor, view, locale);
  const showDay = (day: string) => {
    setAnchor(day);
    setView("day");
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{m(labels.title)}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3">
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" onClick={() => setAnchor(today)}>
                {m(labels.today)}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={m(labels.previous)}
                onClick={() => setAnchor(range.move(-1))}
              >
                <ChevronLeftIcon aria-hidden />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={m(labels.next)}
                onClick={() => setAnchor(range.move(1))}
              >
                <ChevronRightIcon aria-hidden />
              </Button>
            </div>
            <div className="mr-auto">
              <h3 className="text-sm font-medium">{range.title}</h3>
              <p className="text-xs text-muted-foreground">{range.zone.replaceAll("_", " ")}</p>
            </div>
            <div className="flex gap-1">
              {(["day", "week", "month"] as const).map((mode) => (
                <Button
                  key={mode}
                  size="sm"
                  variant={view == mode ? "secondary" : "ghost"}
                  aria-pressed={view == mode}
                  onClick={() => setView(mode)}
                >
                  {m(labels[mode])}
                </Button>
              ))}
            </div>
          </div>
          {range.changeDay ? (
            <p className="mb-2 text-xs text-muted-foreground">
              {m(labels.clock)} · {range.date(range.changeDay)}
            </p>
          ) : null}
          <div className="space-y-6">
            {environments.map((environment) => (
              <ScheduleGrid
                key={environment.environmentId}
                environment={environment}
                showLabel={environments.length > 1}
                range={range}
                view={view}
                minute={minute}
                today={today}
                showDay={showDay}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const dots = {
  active: "bg-primary",
  paused: "bg-muted-foreground/45",
  completed: "bg-success",
  failed: "bg-destructive",
};

function ScheduleGrid({
  environment,
  showLabel,
  range,
  view,
  minute,
  today,
  showDay,
}: {
  environment: OpenBotEnvironment;
  showLabel: boolean;
  range: ReturnType<typeof calendarWindow>;
  view: CalendarView;
  minute: string;
  today: string;
  showDay: (day: string) => void;
}) {
  const m = useMessages();
  const locale = useLocale();
  const { environmentId } = environment;
  const result = useAtomValue(
    serverEnvironment.openbotRoutineCalendar({ environmentId, input: range.input }),
  );
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotChannelRoutine.permissionAtom(environmentId),
  );
  const [selection, select] = useState<CalendarSelection | null>(null);
  if (AsyncResult.isFailure(result))
    return <p role="alert">{formatEnvironmentQueryError(result.cause, m)}</p>;
  if (!AsyncResult.isSuccess(result)) return <p>{m(labels.loading)}</p>;
  const bots = AsyncResult.getOrElse(environment.bots, () => null)?.bots ?? [];
  const channels = AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? [];
  const { byDay, upcoming } = calendarEntries(result.value, bots, channels, minute, locale);
  const entry = (item: CalendarEntry, compact: boolean, withDay = false) => {
    const { routine, status, selection } = item;
    const time = withDay ? range.date(item.day) + " · " + item.time : item.time;
    const description = [
      time,
      selection.name,
      routine.name,
      m(labels[status]),
      routineScheduleSummary(routine.schedule, m),
      routine.timezone,
    ].join(" · ");
    return (
      <Tooltip key={item.id}>
        <TooltipTrigger
          render={<button type="button" />}
          className="flex w-full min-w-0 items-start gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
          disabled={!allowed}
          aria-label={description}
          onClick={() => select(selection)}
        >
          <span aria-hidden className={"mt-1 size-2 shrink-0 rounded-full " + dots[status]} />
          <span className="min-w-0 flex-1">
            <span className="block truncate tabular-nums text-muted-foreground">
              {time}
              {" · " + selection.name}
              {compact ? "" : " · " + m(labels[status])}
            </span>
            <span className="block truncate font-medium">{routine.name}</span>
          </span>
        </TooltipTrigger>
        <TooltipPopup>{description}</TooltipPopup>
      </Tooltip>
    );
  };
  const limit = view == "month" ? 3 : view == "week" ? 4 : Infinity;
  return (
    <section className="@container">
      {showLabel ? <h3 className="mb-2 text-sm font-medium">{environment.label}</h3> : null}
      {view == "month" ? (
        <div className="grid grid-cols-7 gap-1 @3xl:hidden">
          {range.days.slice(0, 7).map((day) => (
            <div className="truncate text-center text-xs text-muted-foreground" key={day}>
              {range.weekday(day)}
            </div>
          ))}
          {range.days.map((day) => {
            const entries = byDay.get(day) ?? [];
            return (
              <button
                type="button"
                key={day}
                aria-label={range.date(day) + " · " + entries.length}
                aria-current={day == today ? "date" : undefined}
                className={
                  "flex min-h-11 flex-col items-center justify-center gap-1 rounded-md text-sm tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring " +
                  (range.outside(day)
                    ? "text-muted-foreground/60"
                    : day == today
                      ? "bg-primary/10 font-medium text-primary"
                      : "")
                }
                onClick={() => showDay(day)}
              >
                {Number(day.slice(-2))}
                <span aria-hidden className="flex h-1.5 gap-0.5">
                  {entries.slice(0, 3).map((item) => (
                    <span key={item.id} className={"size-1.5 rounded-full " + dots[item.status]} />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div
        className={
          view == "day"
            ? "grid"
            : view == "month"
              ? "hidden @3xl:grid @3xl:grid-cols-7"
              : "grid grid-cols-1 @md:grid-cols-2 @3xl:grid-cols-7"
        }
      >
        {range.days.map((day) => {
          const outside = range.outside(day);
          const slot = allowed && bots.length && !outside ? calendarSlot(day, minute) : null;
          const entries = byDay.get(day) ?? [];
          return (
            <div
              key={day}
              className={
                "min-w-0 border p-1 @3xl:min-h-20 " +
                (outside ? "opacity-55" : day == today ? "bg-primary/5" : "")
              }
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  className={
                    "min-w-0 truncate rounded-md px-1.5 py-1 text-xs font-medium hover:bg-accent " +
                    (day == today ? "text-primary" : "")
                  }
                  aria-current={day == today ? "date" : undefined}
                  onClick={() => showDay(day)}
                >
                  {range.date(day)}
                </button>
                {slot ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={m(labels.add) + " · " + range.date(day)}
                        />
                      }
                    >
                      <PlusIcon aria-hidden />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {bots.map((bot) => (
                        <MenuItem
                          key={bot.id}
                          onClick={() =>
                            select({ target: { botId: bot.id }, name: bot.name, slot })
                          }
                        >
                          {bot.name}
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </div>
              {entries.slice(0, limit).map((item) => entry(item, view != "day"))}
              {entries.length > limit ? (
                <Button variant="ghost" size="sm" onClick={() => showDay(day)}>
                  +{entries.length - limit}
                </Button>
              ) : null}
              {!entries.length && view == "day" ? (
                <p className="p-4 text-center text-sm text-muted-foreground">{m(labels.empty)}</p>
              ) : null}
            </div>
          );
        })}
      </div>
      <h4 className="mt-4 mb-1 text-sm font-medium">{m(labels.upcoming)}</h4>
      {upcoming.length ? (
        <div className="grid grid-cols-1 gap-1 @md:grid-cols-2 @3xl:grid-cols-3">
          {upcoming.map((item) => entry(item, false, true))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{m(labels.none)}</p>
      )}
      {selection && allowed ? (
        <ChannelRoutines
          environmentId={environmentId}
          target={selection.target}
          name={selection.name}
          selection={selection}
          onClose={() => select(null)}
        />
      ) : null}
    </section>
  );
}
