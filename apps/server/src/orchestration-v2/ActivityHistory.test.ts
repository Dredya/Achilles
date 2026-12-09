import { assert, it } from "@effect/vitest";
import { UsageDay } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ActivityHistory from "./ActivityHistory.ts";

const layerTest = ActivityHistory.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const window = {
  sinceDay: UsageDay.make("2026-12-01"),
  untilDay: UsageDay.make("2026-12-09"),
  timeZone: "Asia/Baku",
};

it.layer(layerTest)("ActivityHistory", (it) => {
  it.effect("counts the user's own messages per day in the viewer's zone", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const insert = (id: string, thread: string, role: string, at: string, createdBy?: string) =>
        sql`
          INSERT INTO orchestration_v2_projection_messages
            (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
          VALUES (${id}, ${thread}, ${role}, 0, ${at}, ${at},
            ${createdBy === undefined ? "{}" : JSON.stringify({ createdBy })})
        `;
      // 21:30 UTC is 01:30 the next day in Baku (UTC+4).
      yield* insert("a", "t1", "user", "2026-12-02T21:30:00.000Z", "user");
      yield* insert("b", "t1", "user", "2026-12-03T08:00:00.000Z");
      yield* insert("c", "t2", "user", "2026-12-03T09:00:00.000Z", "user");
      yield* insert("d", "t2", "user", "2026-12-03T10:00:00.000Z", "agent");
      yield* insert("e", "t2", "assistant", "2026-12-03T10:00:00.000Z");
      yield* insert("f", "t3", "user", "2026-12-08T12:00:00.000Z", "user");
      // Before the window, and on its first day only in UTC.
      yield* insert("g", "t3", "user", "2026-11-20T12:00:00.000Z", "user");
      yield* insert("h", "t3", "user", "2026-11-30T19:00:00.000Z", "user");

      const history = yield* (yield* ActivityHistory.ActivityHistory).read(window);
      assert.deepStrictEqual(history.days, [
        { day: UsageDay.make("2026-12-03"), messages: 3, threads: 2 },
        { day: UsageDay.make("2026-12-08"), messages: 1, threads: 1 },
      ]);
    }),
  );

  it.effect("rejects an unknown zone and an oversized window", () =>
    Effect.gen(function* () {
      const activity = yield* ActivityHistory.ActivityHistory;
      const badZone = yield* activity
        .read({ ...window, timeZone: "Mars/Olympus" })
        .pipe(Effect.flip);
      assert.strictEqual(badZone.reason, "invalidWindow");
      const tooLong = yield* activity
        .read({ ...window, sinceDay: UsageDay.make("2020-01-01") })
        .pipe(Effect.flip);
      assert.strictEqual(tooLong.reason, "invalidWindow");
    }),
  );
});
