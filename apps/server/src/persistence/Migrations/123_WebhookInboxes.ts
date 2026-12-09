import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE webhook_inboxes (
    thread_id TEXT PRIMARY KEY,
    hook_id TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL,
    forward_to TEXT,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE webhook_inbox_deliveries (
    delivery_id TEXT PRIMARY KEY,
    hook_id TEXT NOT NULL REFERENCES webhook_inboxes(hook_id) ON DELETE CASCADE,
    received_at TEXT NOT NULL,
    method TEXT NOT NULL,
    query TEXT NOT NULL,
    headers_json TEXT NOT NULL,
    body BLOB NOT NULL,
    forward_status INTEGER,
    forward_error TEXT
  )`;
  yield* sql`CREATE INDEX idx_webhook_inbox_deliveries_hook
    ON webhook_inbox_deliveries(hook_id, received_at)`;
});
