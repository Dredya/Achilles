import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as WebhookInbox from "../../../webhookInbox/WebhookInbox.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { WebhookInboxToolkit } from "./tools.ts";

const toFailure = (error: WebhookInbox.WebhookInboxError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "invalid_forward_target" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

const callerThread = (tool: string) =>
  Effect.flatMap(McpInvocationContext.McpInvocationContext, (scope) =>
    McpInvocationContext.requireThreadScope(scope, tool),
  ).pipe(Effect.map(({ thread }) => thread.threadId));

const handlers = {
  webhook_inbox_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("webhook_inbox_open");
      const inbox = yield* WebhookInbox.WebhookInbox;
      return yield* inbox
        .open({ threadId, forwardTo: input.forwardTo })
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  webhook_inbox_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("webhook_inbox_read");
      const inbox = yield* WebhookInbox.WebhookInbox;
      const current = yield* inbox.get(threadId).pipe(Effect.mapError(toFailure));
      if (Option.isNone(current)) return { inbox: null };
      if (input.deliveryId === undefined) {
        const deliveries = yield* inbox.list(threadId).pipe(Effect.mapError(toFailure));
        return { inbox: current.value, deliveries };
      }
      const delivery = yield* inbox
        .read({ threadId, deliveryId: input.deliveryId })
        .pipe(Effect.mapError(toFailure));
      if (Option.isNone(delivery)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `No delivery ${input.deliveryId}; only the last ${WebhookInbox.KEPT_DELIVERIES} are kept.`,
        });
      }
      return { inbox: current.value, delivery: delivery.value };
    }),
  ),
  webhook_inbox_close: McpToolAccess.actsAsCaller(() =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("webhook_inbox_close");
      const inbox = yield* WebhookInbox.WebhookInbox;
      return { closed: yield* inbox.close(threadId).pipe(Effect.mapError(toFailure)) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof WebhookInboxToolkit.tools>;

export const layer = McpToolAccess.toLayer(WebhookInboxToolkit, handlers);
