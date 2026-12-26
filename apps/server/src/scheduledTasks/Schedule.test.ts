import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  isSameSchedule,
  makeSlotCorrections,
  nextScheduledRunAt,
  rezonedFixedTimeSlot,
} from "./Schedule.ts";

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it("does not lose a Saturday run when a clock change skips the starting wall hour", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [6] },
      // Friday at 23:30. The following Saturday has no 23:30 because the clock jumps to Sunday.
      DateTime.makeZonedUnsafe("2026-03-28T01:30:00.000Z", { timeZone: "America/Nuuk" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-03-28T11:00:00.000Z");
  });

  it.each([
    // Weekdays at 09:00 London, across both 2026 daylight-saving changes.
    ["0 9 * * 1-5", "2026-03-26T09:00:00.000Z", "2026-03-27T09:00:00.000Z"],
    ["0 9 * * 1-5", "2026-03-27T09:00:00.000Z", "2026-03-30T08:00:00.000Z"],
    ["0 9 * * 1-5", "2026-03-30T08:00:00.000Z", "2026-03-31T08:00:00.000Z"],
    ["0 9 * * 1-5", "2026-10-23T08:00:00.000Z", "2026-10-26T09:00:00.000Z"],
    ["0 9 * * 1-5", "2026-10-26T09:00:00.000Z", "2026-10-27T09:00:00.000Z"],
    // 01:30 does not exist on the spring change, so it runs an hour later, at 02:30.
    ["30 1 * * *", "2026-03-28T23:00:00.000Z", "2026-03-29T01:30:00.000Z"],
    ["30 1 * * *", "2026-03-29T01:30:00.000Z", "2026-03-30T00:30:00.000Z"],
    // 01:30 happens twice on the autumn change; it runs once.
    ["30 1 * * *", "2026-10-24T23:00:00.000Z", "2026-10-25T00:30:00.000Z"],
    ["30 1 * * *", "2026-10-25T00:30:00.000Z", "2026-10-26T01:30:00.000Z"],
    // Both day fields restricted: either matches. Names and Sunday as 7.
    ["0 12 13 * fri", "2026-11-01T00:00:00.000Z", "2026-11-06T12:00:00.000Z"],
    ["0 12 10 * 5", "2026-11-06T12:00:00.000Z", "2026-11-10T12:00:00.000Z"],
    ["*/15 * * * 7", "2026-11-28T23:59:00.000Z", "2026-11-29T00:00:00.000Z"],
    ["0 0 29 feb *", "2026-03-01T00:00:00.000Z", "2028-02-29T00:00:00.000Z"],
  ])("runs %s after %s at %s", (expression, from, expected) => {
    const timeZone = expression === "0 0 29 feb *" ? "UTC" : "Europe/London";
    const next = nextScheduledRunAt(
      { type: "cron", expression, timeZone },
      DateTime.makeUnsafe(from),
    );
    expect(next === null ? null : DateTime.formatIso(DateTime.toUtc(next))).toBe(expected);
  });

  it("reads a cron schedule without a zone on the clock it is given", () => {
    const from = DateTime.makeZonedUnsafe("2026-07-01T10:00:00.000Z", {
      timeZone: "America/New_York",
    });
    const next = nextScheduledRunAt({ type: "cron", expression: "0 9 * * *" }, from);
    expect(next === null ? null : DateTime.formatIso(DateTime.toUtc(next))).toBe(
      "2026-07-01T13:00:00.000Z",
    );
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it("keeps an interval on the cadence of the slot that was due", () => {
    const hourly = { type: "interval", everyMs: 3_600_000 } as const;
    const dueAt = DateTime.makeUnsafe("2026-07-01T09:00:00.000Z");
    const at = (iso: string) =>
      DateTime.formatIso(
        nextScheduledRunAt(hourly, DateTime.makeUnsafe(iso), dueAt) ?? DateTime.makeUnsafe(0),
      );
    // A run that started late still leads to the next whole slot.
    expect(at("2026-07-01T09:00:02.000Z")).toBe("2026-07-01T10:00:00.000Z");
    // After a long delay, slots that already passed are skipped, not run back to back.
    expect(at("2026-07-01T11:30:00.000Z")).toBe("2026-07-01T12:00:00.000Z");
    // A slot still ahead, such as one saved by an edit during the run, is kept.
    expect(at("2026-07-01T08:59:00.000Z")).toBe("2026-07-01T09:00:00.000Z");
  });

  it.each([
    // The next Monday slot, saved in UTC+8, moves an hour later for UTC+7 instead of adding a run.
    { saved: "2026-12-13T23:30:00.000Z", zone: "Asia/Bangkok", moved: "2026-12-14T00:30:00.000Z" },
    { saved: "2026-12-14T00:30:00.000Z", zone: "Asia/Shanghai", moved: "2026-12-13T23:30:00.000Z" },
    // No Monday 07:30 is near a slot saved in UTC-8, so the saved slot stands.
    { saved: "2026-12-14T15:30:00.000Z", zone: "Asia/Tokyo", moved: null },
    { saved: "2026-12-13T23:30:00.000Z", zone: "Asia/Shanghai", moved: null },
  ])("moves a slot saved at $saved to the nearest one in $zone", ({ saved, zone, moved }) => {
    const slot = rezonedFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "07:30", weekdays: [1] },
      DateTime.makeUnsafe(saved),
      DateTime.makeZonedUnsafe("2026-12-12T00:00:00.000Z", { timeZone: zone }),
    );
    expect(slot ? DateTime.formatIso(slot) : null).toBe(moved);
  });

  it("does not schedule a day again when the zone moves west after that day's run", () => {
    // Monday's 07:30 ran in UTC+8; at 06:45 Monday in UTC+7 the saved slot is Tuesday's.
    const slot = rezonedFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "07:30" },
      DateTime.makeUnsafe("2026-12-14T23:30:00.000Z"),
      DateTime.makeZonedUnsafe("2026-12-13T23:45:00.000Z", { timeZone: "Asia/Bangkok" }),
    );
    expect(slot ? DateTime.formatIso(slot) : null).toBe("2026-12-15T00:30:00.000Z");
  });

  it.each([
    // A day ahead, the clock passed over the next day's run.
    { savedAt: "2026-12-25T23:13:00.000Z", now: "2026-12-24T23:13:10.000Z", slot: 26, moved: 25 },
    // Seconds ahead, today's 22:13 has just run and must not run again.
    { savedAt: "2026-12-24T22:13:02.000Z", now: "2026-12-24T22:12:58.000Z", slot: 25, moved: null },
  ])("a daily slot saved at $savedAt moves to $moved at $now", ({ savedAt, now, slot, moved }) => {
    const corrected = makeSlotCorrections().correct(
      "daily",
      { type: "fixed_time", timeOfDay: "22:13" },
      DateTime.makeUnsafe(`2026-12-${slot}T22:13:00.000Z`),
      DateTime.makeZonedUnsafe(now, { timeZone: "UTC" }),
      DateTime.makeUnsafe(savedAt),
    );
    expect(corrected ? DateTime.formatIso(corrected) : null).toBe(
      moved === null ? null : `2026-12-${moved}T22:13:00.000Z`,
    );
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
  });
});
