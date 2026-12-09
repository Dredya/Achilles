import * as Schema from "effect/Schema";

/** Only loopback targets: the inbox relays outside requests into this machine. */
export const WebhookInboxForwardTo = Schema.String.check(Schema.isMaxLength(2048)).annotate({
  description:
    "Loopback URL to forward each delivery to, e.g. http://localhost:3000/api/stripe. The sender gets its response.",
});

export const WebhookInbox = Schema.Struct({
  /** Public URL through T3 Connect; null when this server is not linked. */
  url: Schema.NullOr(Schema.String),
  /** Path on this server, for a LAN, Tailscale, or your own tunnel. */
  path: Schema.String,
  forwardTo: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type WebhookInbox = typeof WebhookInbox.Type;

export const WebhookInboxDeliverySummary = Schema.Struct({
  deliveryId: Schema.String,
  receivedAt: Schema.String,
  method: Schema.String,
  query: Schema.String,
  contentType: Schema.optional(Schema.String),
  sizeBytes: Schema.Int,
  /** The forward target's response status; absent without a forward target. */
  forwardStatus: Schema.optional(Schema.Int),
  forwardError: Schema.optional(Schema.String),
});
export type WebhookInboxDeliverySummary = typeof WebhookInboxDeliverySummary.Type;

export const WebhookInboxDelivery = Schema.Struct({
  ...WebhookInboxDeliverySummary.fields,
  headers: Schema.Record(Schema.String, Schema.String),
  /** Absent when the body is not UTF-8 text. */
  body: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
});
export type WebhookInboxDelivery = typeof WebhookInboxDelivery.Type;
