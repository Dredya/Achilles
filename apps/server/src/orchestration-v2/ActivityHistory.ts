import {
  ActivityReadError,
  UsageDay,
  type ActivityDay,
  type ActivityHistory as ActivityHistoryResult,
  type ActivityHistoryInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

const DAY_MS = 86_400_000;
// A year of weeks plus slack; bounds the scan to what the heatmap shows.
const MAX_WINDOW_DAYS = 400;

const UserMessageRow = Schema.Struct({
  createdAt: Schema.String,
  threadId: Schema.String,
});

export class ActivityHistory extends Context.Service<
  ActivityHistory,
  {
    readonly read: (
      input: ActivityHistoryInput,
    ) => Effect.Effect<ActivityHistoryResult, ActivityReadError>;
  }
>()("t3/orchestration-v2/ActivityHistory") {}

function dayFormatter(timeZone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return null;
  }
}

function bucketActivityDays(
  rows: ReadonlyArray<{ readonly createdAt: string; readonly threadId: string }>,
  input: ActivityHistoryInput,
  format: Intl.DateTimeFormat,
): ReadonlyArray<ActivityDay> {
  const buckets = new Map<string, { messages: number; threads: Set<string> }>();
  for (const row of rows) {
    const ms = Date.parse(row.createdAt);
    if (Number.isNaN(ms)) continue;
    const day = format.format(ms);
    if (day < input.sinceDay || day > input.untilDay) continue;
    let bucket = buckets.get(day);
    if (bucket === undefined) {
      bucket = { messages: 0, threads: new Set() };
      buckets.set(day, bucket);
    }
    bucket.messages += 1;
    bucket.threads.add(row.threadId);
  }
  return [...buckets]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, bucket]) => ({
      day: UsageDay.make(day),
      messages: bucket.messages,
      threads: bucket.threads.size,
    }));
}

// A day earlier covers every zone ahead of UTC; bucketing drops what falls outside.
function scanStart(sinceMs: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(sinceMs - DAY_MS));
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Agent notices and delegated prompts arrive in the user role; only what the user wrote counts.
  const userMessagesSince = SqlSchema.findAll({
    Request: Schema.String,
    Result: UserMessageRow,
    execute: (since) => sql`
      SELECT created_at AS "createdAt", thread_id AS "threadId"
      FROM orchestration_v2_projection_messages
      WHERE role = 'user'
        AND created_at >= ${since}
        AND COALESCE(json_extract(payload_json, '$.createdBy'), 'user') = 'user'
    `,
  });

  const read = Effect.fn("ActivityHistory.read")(function* (input: ActivityHistoryInput) {
    const sinceMs = Date.parse(`${input.sinceDay}T00:00:00Z`);
    const untilMs = Date.parse(`${input.untilDay}T00:00:00Z`);
    const format = dayFormatter(input.timeZone);
    if (
      format === null ||
      Number.isNaN(sinceMs) ||
      Number.isNaN(untilMs) ||
      untilMs < sinceMs ||
      (untilMs - sinceMs) / DAY_MS > MAX_WINDOW_DAYS
    ) {
      return yield* new ActivityReadError({ reason: "invalidWindow" });
    }
    const rows = yield* userMessagesSince(scanStart(sinceMs)).pipe(
      Effect.mapError((cause) => new ActivityReadError({ reason: "queryFailed", cause })),
    );
    return { days: bucketActivityDays(rows, input, format) };
  });

  return ActivityHistory.of({ read });
});

export const layer = Layer.effect(ActivityHistory, make);
