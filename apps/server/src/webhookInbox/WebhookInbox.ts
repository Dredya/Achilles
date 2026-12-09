import {
  type ThreadId,
  type WebhookInbox as WebhookInboxInfo,
  type WebhookInboxDelivery,
  type WebhookInboxDeliverySummary,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import {
  ScheduledTaskWebhookOrigin,
  WEBHOOK_ROUTE_PREFIX,
} from "../scheduledTasks/ScheduledTaskService.ts";
import { constantTimeEquals } from "../scheduledTasks/webhookVerification.ts";

export const HOOK_PREFIX = "inbox-";
/** Older deliveries are dropped; bodies can each be up to the webhook cap. */
export const KEPT_DELIVERIES = 50;
const MAX_BODY_TEXT_CHARS = 48_000;
// The thread row carries a preview only; events stay small and agents read the full body.
const NOTICE_PREVIEW_CHARS = 1_500;
const FORWARD_TIMEOUT = Duration.seconds(10);
const FORWARD_MAX_RESPONSE_BYTES = 1024 * 1024;
// Tunnel hostnames are public, so an inbox is rate limited like a webhook task.
const RATE_LIMIT_PER_MINUTE = 60;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Hop-by-hop and routing headers describe the hop into this server, not the forward.
const UNFORWARDED_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "upgrade",
  "content-length",
  "cookie",
  "x-real-ip",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "cf-connecting-ip",
]);
const RETURNED_HEADERS = ["content-type", "retry-after"];

export class WebhookInboxError extends Schema.TaggedError<WebhookInboxError>()(
  "WebhookInboxError",
  {
    reason: Schema.Literals(["invalid_forward_target", "storage"]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type WebhookInboxDeliveryResult =
  | { readonly _tag: "not_found" }
  | { readonly _tag: "rate_limited" }
  | {
      readonly _tag: "received";
      readonly deliveryId: string;
      /** The forward target's answer, passed back to the sender. */
      readonly response: {
        readonly status: number;
        readonly headers: Record<string, string>;
        readonly body: Uint8Array;
      } | null;
      readonly forwardError: string | null;
    };

export interface WebhookInboxDeliveryInput {
  readonly hookId: string;
  readonly token: string;
  readonly method: string;
  readonly query: string;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array;
  /** The port the request arrived on; a forward back to it is refused. */
  readonly servedPort: number | undefined;
}

export class WebhookInbox extends Context.Service<
  WebhookInbox,
  {
    /** Opens the thread's inbox, or changes its forward target; the URL stays the same. */
    readonly open: (input: {
      readonly threadId: ThreadId;
      readonly forwardTo?: string | null | undefined;
    }) => Effect.Effect<WebhookInboxInfo, WebhookInboxError>;
    /** Deletes the inbox and its deliveries; its URL stops answering. */
    readonly close: (threadId: ThreadId) => Effect.Effect<boolean, WebhookInboxError>;
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<WebhookInboxInfo>, WebhookInboxError>;
    readonly list: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<WebhookInboxDeliverySummary>, WebhookInboxError>;
    readonly read: (input: {
      readonly threadId: ThreadId;
      readonly deliveryId: string;
    }) => Effect.Effect<Option.Option<WebhookInboxDelivery>, WebhookInboxError>;
    readonly deliver: (
      input: WebhookInboxDeliveryInput,
    ) => Effect.Effect<WebhookInboxDeliveryResult, WebhookInboxError>;
  }
>()("t3/webhookInbox/WebhookInbox") {}

/** Accepts only http(s) URLs on a loopback host, other than this server's own port. */
const parseForwardTo = (forwardTo: string, ownPort: number | undefined): Option.Option<URL> => {
  let url: URL;
  try {
    url = new URL(forwardTo);
  } catch {
    return Option.none();
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return Option.none();
  if (!LOOPBACK_HOSTS.has(url.hostname)) return Option.none();
  if (url.username !== "" || url.password !== "") return Option.none();
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (ownPort !== undefined && ownPort !== 0 && port === ownPort) return Option.none();
  return Option.some(url);
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

const bodyText = (body: Uint8Array) => {
  try {
    const text = utf8.decode(body);
    return text.includes("\u0000") ? undefined : text;
  } catch {
    return undefined;
  }
};

const InboxRow = Schema.Struct({
  thread_id: Schema.String,
  hook_id: Schema.String,
  token: Schema.String,
  forward_to: Schema.NullOr(Schema.String),
  created_at: Schema.String,
});
type InboxRow = typeof InboxRow.Type;

const DeliveryRow = Schema.Struct({
  delivery_id: Schema.String,
  received_at: Schema.String,
  method: Schema.String,
  query: Schema.String,
  headers_json: Schema.String,
  size_bytes: Schema.Number,
  forward_status: Schema.NullOr(Schema.Number),
  forward_error: Schema.NullOr(Schema.String),
});
type DeliveryRow = typeof DeliveryRow.Type;

const decodeInboxRows = Schema.decodeUnknownEffect(Schema.Array(InboxRow));
const decodeDeliveryRows = Schema.decodeUnknownEffect(Schema.Array(DeliveryRow));
const HeadersJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeHeaders = Schema.decodeUnknownEffect(HeadersJson);
const encodeHeaders = Schema.encodeEffect(HeadersJson);

const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;

/** One summary line, then the start of a text body. */
const noticeMessage = (input: {
  readonly method: string;
  readonly contentType: string | undefined;
  readonly body: Uint8Array;
  readonly forwardTo: string | null;
  readonly forwardStatus: number | null;
  readonly forwardError: string | null;
  readonly deliveryId: string;
}) => {
  const parts = [`Webhook ${input.method} received`];
  if (input.contentType) parts.push(input.contentType.split(";")[0]!.trim());
  parts.push(formatSize(input.body.byteLength));
  if (input.forwardStatus !== null)
    parts.push(`${input.forwardTo} answered ${input.forwardStatus}`);
  if (input.forwardError !== null) parts.push(input.forwardError);
  parts.push(input.deliveryId);
  const text = bodyText(input.body)?.trim();
  if (!text) return parts.join(" · ");
  const preview =
    text.length > NOTICE_PREVIEW_CHARS
      ? `${text.slice(0, NOTICE_PREVIEW_CHARS).replace(/[\uD800-\uDBFF]$/, "")}…`
      : text;
  return `${parts.join(" · ")}\n\n${preview}`;
};

const summary = (row: DeliveryRow, headers: Record<string, string>) =>
  ({
    deliveryId: row.delivery_id,
    receivedAt: row.received_at,
    method: row.method,
    query: row.query,
    ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
    sizeBytes: row.size_bytes,
    ...(row.forward_status === null ? {} : { forwardStatus: row.forward_status }),
    ...(row.forward_error === null ? {} : { forwardError: row.forward_error }),
  }) satisfies WebhookInboxDeliverySummary;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const config = yield* ServerConfig.ServerConfig;
  const httpClient = yield* HttpClient.HttpClient;
  const readOrigin = yield* ScheduledTaskWebhookOrigin;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const rateWindows = new Map<string, Array<number>>();

  const storage = (detail: string) => (cause: unknown) =>
    new WebhookInboxError({ reason: "storage", detail, cause });

  const randomId = (bytes: number) =>
    random.randomBytes(bytes).pipe(
      Effect.map((value) => Buffer.from(value).toString("base64url")),
      Effect.mapError(storage("Could not generate an inbox id.")),
    );

  const info = Effect.fnUntraced(function* (row: InboxRow) {
    const origin = yield* readOrigin;
    return {
      url:
        origin.relayHookBaseUrl === null
          ? null
          : `${origin.relayHookBaseUrl}/${row.hook_id}/${row.token}`,
      path: `${WEBHOOK_ROUTE_PREFIX}/${row.hook_id}/${row.token}`,
      forwardTo: row.forward_to,
      createdAt: row.created_at,
    } satisfies WebhookInboxInfo;
  });

  const findByThread = (threadId: ThreadId) =>
    sql`SELECT thread_id, hook_id, token, forward_to, created_at
        FROM webhook_inboxes WHERE thread_id = ${threadId}`.pipe(
      Effect.flatMap(decodeInboxRows),
      Effect.map((rows) => Option.fromNullishOr(rows[0])),
      Effect.mapError(storage("Could not read the webhook inbox.")),
    );

  const findByHook = (hookId: string) =>
    sql`SELECT thread_id, hook_id, token, forward_to, created_at
        FROM webhook_inboxes WHERE hook_id = ${hookId}`.pipe(
      Effect.flatMap(decodeInboxRows),
      Effect.map((rows) => Option.fromNullishOr(rows[0])),
      Effect.mapError(storage("Could not read the webhook inbox.")),
    );

  const checkForwardTo = (forwardTo: string | null | undefined) => {
    if (forwardTo === undefined || forwardTo === null || forwardTo === "") {
      return Effect.succeed(null);
    }
    return Option.match(parseForwardTo(forwardTo, config.port), {
      onNone: () =>
        Effect.fail(
          new WebhookInboxError({
            reason: "invalid_forward_target",
            detail:
              "forwardTo must be an http(s) URL on localhost, 127.0.0.1 or [::1], not this server's own port.",
          }),
        ),
      onSome: (url) => Effect.succeed(url.href),
    });
  };

  const open: WebhookInbox["Service"]["open"] = Effect.fn("WebhookInbox.open")(function* (input) {
    yield* Effect.annotateCurrentSpan({ threadId: input.threadId });
    const existing = yield* findByThread(input.threadId);
    if (Option.isSome(existing)) {
      if (input.forwardTo === undefined) return yield* info(existing.value);
      const forwardTo = yield* checkForwardTo(input.forwardTo);
      yield* sql`UPDATE webhook_inboxes SET forward_to = ${forwardTo}
                 WHERE thread_id = ${input.threadId}`.pipe(
        Effect.mapError(storage("Could not update the webhook inbox.")),
      );
      return yield* info({ ...existing.value, forward_to: forwardTo });
    }
    const forwardTo = yield* checkForwardTo(input.forwardTo);
    const row: InboxRow = {
      thread_id: input.threadId,
      hook_id: `${HOOK_PREFIX}${yield* randomId(9)}`,
      token: yield* randomId(32),
      forward_to: forwardTo,
      created_at: DateTime.formatIso(yield* DateTime.now),
    };
    yield* sql`INSERT INTO webhook_inboxes ${sql.insert(row)}`.pipe(
      Effect.mapError(storage("Could not open the webhook inbox.")),
    );
    return yield* info(row);
  });

  const close: WebhookInbox["Service"]["close"] = Effect.fn("WebhookInbox.close")(
    function* (threadId) {
      const existing = yield* findByThread(threadId);
      if (Option.isNone(existing)) return false;
      yield* sql
        .withTransaction(
          Effect.all([
            sql`DELETE FROM webhook_inbox_deliveries WHERE hook_id = ${existing.value.hook_id}`,
            sql`DELETE FROM webhook_inboxes WHERE thread_id = ${threadId}`,
          ]),
        )
        .pipe(Effect.mapError(storage("Could not close the webhook inbox.")));
      rateWindows.delete(existing.value.hook_id);
      return true;
    },
  );

  const get: WebhookInbox["Service"]["get"] = Effect.fn("WebhookInbox.get")(function* (threadId) {
    const existing = yield* findByThread(threadId);
    return Option.isNone(existing) ? Option.none() : Option.some(yield* info(existing.value));
  });

  const list: WebhookInbox["Service"]["list"] = Effect.fn("WebhookInbox.list")(
    function* (threadId) {
      const existing = yield* findByThread(threadId);
      if (Option.isNone(existing)) return [];
      const rows = yield* sql`
        SELECT delivery_id, received_at, method, query, headers_json,
               length(body) AS size_bytes, forward_status, forward_error
        FROM webhook_inbox_deliveries
        WHERE hook_id = ${existing.value.hook_id}
        ORDER BY received_at DESC, rowid DESC`.pipe(
        Effect.flatMap(decodeDeliveryRows),
        Effect.mapError(storage("Could not read webhook deliveries.")),
      );
      return yield* Effect.forEach(rows, (row) =>
        decodeHeaders(row.headers_json).pipe(
          Effect.map((headers) => summary(row, headers)),
          Effect.mapError(storage("Could not read webhook deliveries.")),
        ),
      );
    },
  );

  const read: WebhookInbox["Service"]["read"] = Effect.fn("WebhookInbox.read")(function* (input) {
    const existing = yield* findByThread(input.threadId);
    if (Option.isNone(existing)) return Option.none();
    const rows = yield* sql<{ readonly body: Uint8Array }>`
      SELECT delivery_id, received_at, method, query, headers_json,
             length(body) AS size_bytes, forward_status, forward_error, body
      FROM webhook_inbox_deliveries
      WHERE hook_id = ${existing.value.hook_id} AND delivery_id = ${input.deliveryId}`.pipe(
      Effect.mapError(storage("Could not read the webhook delivery.")),
    );
    const raw = rows[0];
    if (raw === undefined) return Option.none();
    const [row] = yield* decodeDeliveryRows([raw]).pipe(
      Effect.mapError(storage("Could not read the webhook delivery.")),
    );
    const headers = yield* decodeHeaders(row!.headers_json).pipe(
      Effect.mapError(storage("Could not read the webhook delivery.")),
    );
    const text = bodyText(raw.body);
    const truncated = text !== undefined && text.length > MAX_BODY_TEXT_CHARS;
    return Option.some({
      ...summary(row!, headers),
      headers,
      ...(text === undefined
        ? {}
        : {
            body: truncated
              ? text.slice(0, MAX_BODY_TEXT_CHARS).replace(/[\uD800-\uDBFF]$/, "")
              : text,
          }),
      ...(truncated ? { truncated } : {}),
    } satisfies WebhookInboxDelivery);
  });

  const withinRateLimit = Effect.fnUntraced(function* (hookId: string) {
    const now = yield* Clock.currentTimeMillis;
    const recent = (rateWindows.get(hookId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= RATE_LIMIT_PER_MINUTE) {
      rateWindows.set(hookId, recent);
      return false;
    }
    recent.push(now);
    rateWindows.set(hookId, recent);
    return true;
  });

  const forward = Effect.fn("WebhookInbox.forward")(function* (
    target: URL,
    input: WebhookInboxDeliveryInput,
  ) {
    const headers = Object.fromEntries(
      Object.entries(input.headers).filter(
        // The relay's own delivery headers are for this server, not the app behind it.
        ([name]) => !UNFORWARDED_HEADERS.has(name) && !name.startsWith("x-t3-relay-"),
      ),
    );
    const url = new URL(target.href);
    if (input.query !== "") {
      for (const [name, value] of new URLSearchParams(input.query)) {
        url.searchParams.append(name, value);
      }
    }
    const bare = HttpClientRequest.make(input.method as "POST")(url.href, { headers });
    const request =
      input.method === "GET"
        ? bare
        : HttpClientRequest.bodyUint8Array(bare, input.body, input.headers["content-type"]);
    return yield* httpClient.execute(request).pipe(
      Effect.flatMap((response) =>
        response.arrayBuffer.pipe(
          Effect.map((body) => ({
            status: response.status,
            headers: Object.fromEntries(
              RETURNED_HEADERS.flatMap((name) => {
                const value = response.headers[name];
                return value === undefined ? [] : [[name, value] as const];
              }),
            ),
            body: new Uint8Array(body).slice(0, FORWARD_MAX_RESPONSE_BYTES),
          })),
        ),
      ),
      Effect.scoped,
      Effect.timeout(FORWARD_TIMEOUT),
      Effect.result,
    );
  });

  const threadExists = (threadId: ThreadId) =>
    projections.getThreadShell(threadId).pipe(
      Effect.map((shell) => shell !== null),
      Effect.orElseSucceed(() => true),
    );

  // Placed after the thread's latest run, so the row shows where the conversation is now.
  const recordNotice = Effect.fn("WebhookInbox.recordNotice")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly message: string;
      readonly deliveryId: string;
    }) {
      const shell = yield* projections.getThreadShell(input.threadId);
      const runId = shell?.latestRunId ?? null;
      if (runId === null) return;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId: input.threadId }),
            type: "turn-item.updated",
            threadId: input.threadId,
            runId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId, signal: `webhook-${input.deliveryId}` }),
              threadId: input.threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position, after the run's existing items.
              ordinal: 0,
              status: "completed",
              title: "Webhook received",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "info",
              message: input.message,
            },
          },
        ],
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not record the webhook delivery in its thread", { cause }),
    ),
  );

  const deliver: WebhookInbox["Service"]["deliver"] = Effect.fn("WebhookInbox.deliver")(
    function* (input) {
      const inbox = yield* findByHook(input.hookId);
      if (Option.isNone(inbox)) return { _tag: "not_found" } as const;
      const tokenMatches = yield* constantTimeEquals(input.token, inbox.value.token).pipe(
        Effect.provideService(Digest.Digest, digest),
      );
      if (!tokenMatches) {
        return { _tag: "not_found" } as const;
      }
      // A deleted thread takes its inbox with it.
      if (!(yield* threadExists(inbox.value.thread_id as ThreadId))) {
        yield* close(inbox.value.thread_id as ThreadId);
        return { _tag: "not_found" } as const;
      }
      if (!(yield* withinRateLimit(input.hookId))) return { _tag: "rate_limited" } as const;

      // Checked again here: the forward target may have been saved while another port served it.
      const target =
        inbox.value.forward_to === null
          ? Option.none<URL>()
          : parseForwardTo(inbox.value.forward_to, input.servedPort);
      const forwarded = Option.isSome(target)
        ? Option.some(yield* forward(target.value, input))
        : Option.none();
      const response =
        Option.isSome(forwarded) && forwarded.value._tag === "Success"
          ? forwarded.value.success
          : null;
      const forwardError =
        inbox.value.forward_to !== null && Option.isNone(target)
          ? "The forward target is not a loopback URL this server may reach."
          : Option.isSome(forwarded) && forwarded.value._tag === "Failure"
            ? forwardFailureMessage(forwarded.value.failure)
            : null;

      const deliveryId = `wd_${yield* randomId(12)}`;
      const receivedAt = DateTime.formatIso(yield* DateTime.now);
      const headersJson = yield* encodeHeaders(input.headers).pipe(
        Effect.mapError(storage("Could not store the webhook delivery.")),
      );
      yield* sql
        .withTransaction(
          Effect.all([
            sql`INSERT INTO webhook_inbox_deliveries ${sql.insert({
              delivery_id: deliveryId,
              hook_id: input.hookId,
              received_at: receivedAt,
              method: input.method,
              query: input.query,
              headers_json: headersJson,
              body: input.body,
              forward_status: response?.status ?? null,
              forward_error: forwardError,
            })}`,
            sql`DELETE FROM webhook_inbox_deliveries
                WHERE hook_id = ${input.hookId} AND delivery_id NOT IN (
                  SELECT delivery_id FROM webhook_inbox_deliveries
                  WHERE hook_id = ${input.hookId}
                  ORDER BY received_at DESC, rowid DESC
                  LIMIT ${KEPT_DELIVERIES}
                )`,
          ]),
        )
        .pipe(Effect.mapError(storage("Could not store the webhook delivery.")));

      yield* recordNotice({
        threadId: inbox.value.thread_id as ThreadId,
        message: noticeMessage({
          method: input.method,
          contentType: input.headers["content-type"],
          body: input.body,
          forwardTo: inbox.value.forward_to,
          forwardStatus: response?.status ?? null,
          forwardError,
          deliveryId,
        }),
        deliveryId,
      });

      return { _tag: "received", deliveryId, response, forwardError } as const;
    },
  );

  return { open, close, get, list, read, deliver } satisfies WebhookInbox["Service"];
});

const forwardFailureMessage = (failure: unknown) => {
  if (typeof failure === "object" && failure !== null && "_tag" in failure) {
    if (failure._tag === "TimeoutError") return "The forward target did not answer in 10 seconds.";
  }
  return "Nothing answered at the forward target.";
};

/** Takes the orchestration services from its context; tests provide their own. */
export const layerWithoutRuntime = Layer.effect(WebhookInbox, make);

export const layer = layerWithoutRuntime.pipe(
  // The runtime's own event sink, so live thread viewers see the notice.
  Layer.provide(
    Layer.mergeAll(RuntimeLayer.layerEventSink, ProjectionStore.layer, IdAllocator.layer),
  ),
);
