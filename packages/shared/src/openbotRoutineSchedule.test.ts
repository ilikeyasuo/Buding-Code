import { describe, expect, it } from "vite-plus/test";

import { calendarWindow, calendarSlot } from "./openbotRoutineCalendar.ts";
import {
  routineSave,
  routineScheduleFields,
  routineScheduleFromDraft,
  routineScheduleToDraft,
  toggleRoutineDay,
} from "./openbotRoutineSchedule.ts";

describe("channel routine schedules", () => {
  it("fits a six-week month and both local offsets into the 44-day host window", () => {
    const range = calendarWindow("2026-03-15", "month", "en");
    expect(range.days).toHaveLength(42);
    expect(range.input).toEqual({
      from: "2026-02-22T00:00:00.000Z",
      to: "2026-04-07T00:00:00.000Z",
    });
    expect(range.move(1)).toBe("2026-04-01");
    expect(calendarSlot("2026-03-17", "2026-03-15T10:00")).toEqual({
      kind: "once",
      date: "2026-03-17",
      time: "09:00",
    });
    expect(calendarSlot("2026-03-13", "2026-03-15T10:00")).toBeNull();
  });
  it("reopens overnight hourly windows without shifting the step at midnight", () => {
    const draft = {
      kind: "hourly",
      days: [1, 3, 5],
      everyHours: 3,
      window: { start: "22:25", end: "07:25" },
    } as const;
    const schedule = routineScheduleFromDraft(draft);
    expect(schedule).toEqual({ kind: "custom", expression: "25 22-23/3,1-7/3 * * 1,3,5" });
    expect(routineScheduleToDraft(schedule)).toEqual(draft);
    const unrelated = { kind: "custom", expression: "25 22-23/3,0-7/3 * * 1,3,5" } as const;
    expect(routineScheduleToDraft(unrelated)).toEqual(unrelated);
  });

  it("keeps multi-month and month-day restrictions when changing the interval", () => {
    const schedule = {
      kind: "advanced",
      months: [2, 5, 8, 11],
      days: { kind: "days-of-month", days: [1, 10] },
      time: { kind: "every", amount: 15, unit: "minutes" },
    } as const;
    const draft = routineScheduleToDraft(schedule);
    const amount = routineScheduleFields(draft).find((field) => field.type == "number");
    if (amount?.type != "number") throw new Error("Expected an interval amount");
    expect(routineScheduleFromDraft(amount.change("20"))).toEqual({
      ...schedule,
      time: { ...schedule.time, amount: 20 },
    });
    const interval = {
      kind: "interval",
      amount: 7,
      unit: "hours",
      anchorAt: "2026-01-02T01:02:00Z",
    } as const;
    expect(routineScheduleFromDraft(routineScheduleToDraft(interval))).toEqual(interval);
    const at = interval.anchorAt;
    const fields = { name: "Reports", instruction: "Review the backlog", active: true };
    const initial = {
      ...fields,
      id: "reports",
      channelId: "release",
      timezone: "UTC",
      trigger: {
        id: "trigger",
        routineId: "reports",
        schedule: interval,
        nextRunAt: at,
        createdAt: at,
        updatedAt: at,
      },
      createdAt: at,
      updatedAt: at,
    };
    expect(routineSave(initial, { ...fields, name: "Renamed" }, null, "UTC")).not.toHaveProperty(
      "schedule",
    );
    const changed = routineSave(initial, fields, { ...interval, amount: 5 }, "UTC");
    expect(changed.schedule).toEqual({ ...interval, amount: 5 });
  });

  it("preserves selected weekdays and leap-day yearly triggers", () => {
    const daily = { kind: "daily", days: [1, 4], time: "09:15" } as const;
    const weekdays = routineScheduleFromDraft(daily);
    expect(weekdays).toEqual({
      kind: "advanced",
      months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      days: { kind: "days-of-week", days: [1, 4] },
      time: { kind: "at-time", time: "09:15" },
    });
    expect(routineScheduleToDraft(weekdays)).toEqual(daily);
    expect(toggleRoutineDay([4], 4)).toEqual([4]);
    const yearly = { kind: "yearly", month: 2, day: 29, time: "09:15" } as const;
    const schedule = routineScheduleFromDraft(yearly);
    expect(schedule).toEqual({
      kind: "advanced",
      months: [2],
      days: { kind: "days-of-month", days: [29] },
      time: { kind: "at-time", time: "09:15" },
    });
    expect(routineScheduleToDraft(schedule)).toEqual(yearly);
  });
});
