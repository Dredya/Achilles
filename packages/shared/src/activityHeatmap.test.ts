// @effect-diagnostics globalDate:off -- A fixed instant keeps calendar-window assertions deterministic.
import { describe, expect, it } from "vite-plus/test";
import { UsageDay } from "@t3tools/contracts";

import {
  ACTIVITY_WEEKS,
  activityLevel,
  activityStats,
  activityWeeks,
  activityWindow,
  mergeActivityDays,
} from "./activityHeatmap.ts";

const day = (value: string) => UsageDay.make(value);

describe("activityWindow", () => {
  it("starts on a Sunday 53 weeks back and ends today in the viewer's zone", () => {
    // Noon UTC on Wednesday 2026-12-09 is the same day in every zone CI runs in.
    const window = activityWindow(new Date("2026-12-09T12:00:00Z"));
    expect(window.untilDay).toBe("2026-12-09");
    expect(new Date(`${window.sinceDay}T00:00:00Z`).getUTCDay()).toBe(0);
    const weeks = activityWeeks(window);
    expect(weeks).toHaveLength(ACTIVITY_WEEKS);
    expect(weeks.at(-1)).toEqual([
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      null,
      null,
      null,
    ]);
  });
});

describe("mergeActivityDays", () => {
  it("adds the same day across environments", () => {
    const merged = mergeActivityDays([
      [{ day: day("2026-12-03"), messages: 2, threads: 1 }],
      [
        { day: day("2026-12-03"), messages: 5, threads: 2 },
        { day: day("2026-12-04"), messages: 1, threads: 1 },
      ],
    ]);
    expect(merged.get("2026-12-03")).toEqual({ messages: 7, threads: 3 });
    expect(merged.get("2026-12-04")).toEqual({ messages: 1, threads: 1 });
  });
});

describe("activityStats", () => {
  const window = { sinceDay: day("2026-11-01"), untilDay: day("2026-12-09") };
  const days = mergeActivityDays([
    [
      { day: day("2026-11-10"), messages: 4, threads: 1 },
      { day: day("2026-11-11"), messages: 9, threads: 2 },
      { day: day("2026-11-12"), messages: 1, threads: 1 },
      { day: day("2026-12-07"), messages: 2, threads: 1 },
      { day: day("2026-12-08"), messages: 3, threads: 1 },
    ],
  ]);

  it("keeps the current streak alive while today is still empty", () => {
    expect(activityStats(days, window)).toEqual({
      activeDays: 5,
      messages: 19,
      currentStreak: 2,
      longestStreak: 3,
      busiestDay: { day: "2026-11-11", messages: 9 },
      peak: 9,
    });
  });

  it("ends the current streak after a whole empty day", () => {
    expect(activityStats(days, { ...window, untilDay: day("2026-12-10") }).currentStreak).toBe(0);
  });

  it("is empty with no activity", () => {
    expect(activityStats(new Map(), window)).toMatchObject({
      activeDays: 0,
      currentStreak: 0,
      longestStreak: 0,
      busiestDay: null,
    });
  });
});

describe("activityLevel", () => {
  it("scales four steps to the busiest day", () => {
    expect([0, 1, 3, 6, 8, 12].map((count) => activityLevel(count, 12))).toEqual([
      0, 1, 1, 2, 3, 4,
    ]);
    expect(activityLevel(3, 0)).toBe(0);
  });
});
