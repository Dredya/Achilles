// @effect-diagnostics globalDate:off -- Heatmap days are calendar days in the viewer's zone, derived from wall-clock "now" via Intl.
import { UsageDay, type ActivityDay, type ActivityHistoryInput } from "@t3tools/contracts";

const DAY_MS = 86_400_000;
export const ACTIVITY_WEEKS = 53;

export interface ActivityTotals {
  readonly messages: number;
  readonly threads: number;
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function dayFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Today in the viewer's zone, and the Sunday 52 weeks before this week's Sunday. */
export function activityWindow(now = new Date()): ActivityHistoryInput {
  let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const dayFormat = (zone: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  let format: Intl.DateTimeFormat;
  try {
    format = dayFormat(timeZone);
  } catch {
    timeZone = "UTC";
    format = dayFormat(timeZone);
  }
  const untilDay = format.format(now);
  const untilMs = dayMs(untilDay);
  const weekStartMs = untilMs - new Date(untilMs).getUTCDay() * DAY_MS;
  const sinceMs = weekStartMs - (ACTIVITY_WEEKS - 1) * 7 * DAY_MS;
  return {
    sinceDay: UsageDay.make(dayFromMs(sinceMs)),
    untilDay: UsageDay.make(untilDay),
    timeZone,
  };
}

/** Sums the same day across environments; a thread lives in one environment, so threads add up too. */
export function mergeActivityDays(
  lists: ReadonlyArray<ReadonlyArray<ActivityDay>>,
): ReadonlyMap<string, ActivityTotals> {
  const merged = new Map<string, ActivityTotals>();
  for (const days of lists) {
    for (const { day, messages, threads } of days) {
      const previous = merged.get(day);
      merged.set(day, {
        messages: (previous?.messages ?? 0) + messages,
        threads: (previous?.threads ?? 0) + threads,
      });
    }
  }
  return merged;
}

/** Columns of seven days, Sunday first; days after `untilDay` are null. */
export function activityWeeks(
  window: ActivityHistoryInput,
): ReadonlyArray<ReadonlyArray<string | null>> {
  const sinceMs = dayMs(window.sinceDay);
  const untilMs = dayMs(window.untilDay);
  const weeks: Array<Array<string | null>> = [];
  for (let weekMs = sinceMs; weekMs <= untilMs; weekMs += 7 * DAY_MS) {
    const week: Array<string | null> = [];
    for (let offset = 0; offset < 7; offset++) {
      const ms = weekMs + offset * DAY_MS;
      week.push(ms <= untilMs ? dayFromMs(ms) : null);
    }
    weeks.push(week);
  }
  return weeks;
}

/** 0 for none, then four steps relative to the busiest day, like a contribution graph. */
export function activityLevel(count: number, peak: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || peak <= 0) return 0;
  const share = count / peak;
  if (share > 0.75) return 4;
  if (share > 0.5) return 3;
  if (share > 0.25) return 2;
  return 1;
}

export interface ActivityStats {
  readonly activeDays: number;
  readonly messages: number;
  /** Days in a row up to today, or up to yesterday while today is still empty. */
  readonly currentStreak: number;
  readonly longestStreak: number;
  readonly busiestDay: { readonly day: string; readonly messages: number } | null;
  readonly peak: number;
}

export function activityStats(
  days: ReadonlyMap<string, ActivityTotals>,
  window: Pick<ActivityHistoryInput, "sinceDay" | "untilDay">,
): ActivityStats {
  let messages = 0;
  let activeDays = 0;
  let busiestDay: ActivityStats["busiestDay"] = null;
  let longestStreak = 0;
  let run = 0;
  const sinceMs = dayMs(window.sinceDay);
  const untilMs = dayMs(window.untilDay);
  for (let ms = sinceMs; ms <= untilMs; ms += DAY_MS) {
    const day = dayFromMs(ms);
    const count = days.get(day)?.messages ?? 0;
    if (count === 0) {
      run = 0;
      continue;
    }
    activeDays += 1;
    messages += count;
    run += 1;
    longestStreak = Math.max(longestStreak, run);
    if (busiestDay === null || count > busiestDay.messages) busiestDay = { day, messages: count };
  }
  let currentStreak = 0;
  let cursor = untilMs;
  if ((days.get(dayFromMs(cursor))?.messages ?? 0) === 0) cursor -= DAY_MS;
  while (cursor >= sinceMs && (days.get(dayFromMs(cursor))?.messages ?? 0) > 0) {
    currentStreak += 1;
    cursor -= DAY_MS;
  }
  return {
    activeDays,
    messages,
    currentStreak,
    longestStreak,
    busiestDay,
    peak: busiestDay?.messages ?? 0,
  };
}
