import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type OrchestrationV2DomainEvent, RunId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- a real loopback server is the forward target.
import * as NodeHttp from "node:http";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as WebhookInbox from "./WebhookInbox.ts";

const threadId = ThreadId.make("thread-inbox");
const SERVER_PORT = 3773;

const testLayer = (written: Array<OrchestrationV2DomainEvent>, threadExists = true) =>
  WebhookInbox.layerWithoutRuntime.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadShell: () =>
            Effect.succeed(threadExists ? ({ latestRunId: RunId.make("run-1") } as never) : null),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: ({ events }) =>
            Effect.sync(() => {
              written.push(...events);
              return [];
            }),
        }),
        IdAllocator.layer,
        Layer.succeed(ServerConfig.ServerConfig, {
          port: SERVER_PORT,
        } as ServerConfig.ServerConfig["Service"]),
        FetchHttpClient.layer,
        NodeCrypto.layer,
        NodeCrypto.layerDigest,
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeServices.layer),
  );

const delivery = (inbox: { readonly path: string }, body: string, servedPort = SERVER_PORT) => {
  const [, , , hookId, token] = inbox.path.split("/");
  return {
    hookId: hookId!,
    token: token!,
    method: "POST",
    query: "a=1",
    headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=x" },
    body: new TextEncoder().encode(body),
    servedPort,
  };
};

describe("WebhookInbox", () => {
  it.effect("stores deliveries for the thread, notes each in it, and keeps only the newest", () => {
    const written: Array<OrchestrationV2DomainEvent> = [];
    return Effect.gen(function* () {
      const inboxes = yield* WebhookInbox.WebhookInbox;
      const inbox = yield* inboxes.open({ threadId });
      expect(inbox.path).toMatch(/^\/api\/hooks\/inbox-[\w-]+\/[\w-]{43}$/);
      expect((yield* inboxes.open({ threadId })).path).toBe(inbox.path);

      const wrongToken = yield* inboxes.deliver({ ...delivery(inbox, "{}"), token: "nope" });
      expect(wrongToken._tag).toBe("not_found");

      for (let index = 0; index <= WebhookInbox.KEPT_DELIVERIES; index++) {
        const result = yield* inboxes.deliver(delivery(inbox, `{"n":${index}}`));
        expect(result).toMatchObject({ _tag: "received", response: null, forwardError: null });
      }
      const listed = yield* inboxes.list(threadId);
      expect(listed).toHaveLength(WebhookInbox.KEPT_DELIVERIES);
      const newest = yield* inboxes.read({ threadId, deliveryId: listed[0]!.deliveryId });
      expect(Option.getOrThrow(newest)).toMatchObject({
        method: "POST",
        query: "a=1",
        contentType: "application/json",
        headers: { "stripe-signature": "t=1,v1=x" },
        body: `{"n":${WebhookInbox.KEPT_DELIVERIES}}`,
      });

      expect(written).toHaveLength(WebhookInbox.KEPT_DELIVERIES + 1);
      expect(written[0]).toMatchObject({
        type: "turn-item.updated",
        runId: "run-1",
        payload: { type: "system_notice", level: "info", title: "Webhook received" },
      });

      expect(yield* inboxes.close(threadId)).toBe(true);
      expect((yield* inboxes.deliver(delivery(inbox, "{}")))._tag).toBe("not_found");
      expect(yield* inboxes.list(threadId)).toEqual([]);
    }).pipe(Effect.provide(testLayer(written)));
  });

  it.effect("refuses forward targets off this machine or on this server's port", () =>
    Effect.gen(function* () {
      const inboxes = yield* WebhookInbox.WebhookInbox;
      for (const forwardTo of [
        "http://example.com/hook",
        "file:///etc/passwd",
        `http://localhost:${SERVER_PORT}/api`,
        "http://user:pass@localhost:3000/",
      ]) {
        const error = yield* inboxes.open({ threadId, forwardTo }).pipe(Effect.flip);
        expect(error.reason).toBe("invalid_forward_target");
      }
      const inbox = yield* inboxes.open({ threadId, forwardTo: "http://127.0.0.1:3000/hook" });
      expect(inbox.forwardTo).toBe("http://127.0.0.1:3000/hook");
      expect((yield* inboxes.open({ threadId, forwardTo: null })).forwardTo).toBeNull();
    }).pipe(Effect.provide(testLayer([]))),
  );

  it.effect("drops the inbox of a deleted thread", () =>
    Effect.gen(function* () {
      const inboxes = yield* WebhookInbox.WebhookInbox;
      const inbox = yield* inboxes.open({ threadId });
      expect((yield* inboxes.deliver(delivery(inbox, "{}")))._tag).toBe("not_found");
      expect(Option.isNone(yield* inboxes.get(threadId))).toBe(true);
    }).pipe(Effect.provide(testLayer([], false))),
  );

  it.live("forwards to the loopback target and hands its answer back", () => {
    const written: Array<OrchestrationV2DomainEvent> = [];
    return Effect.gen(function* () {
      const received: Array<{ url: string; body: string; signature: unknown }> = [];
      const server = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<NodeHttp.Server>((resolve) => {
              const listening = NodeHttp.createServer((request, response) => {
                const chunks: Array<Buffer> = [];
                request.on("data", (chunk: Buffer) => chunks.push(chunk));
                request.on("end", () => {
                  received.push({
                    url: request.url ?? "",
                    body: Buffer.concat(chunks).toString("utf8"),
                    signature: request.headers["stripe-signature"],
                  });
                  response.writeHead(409, { "content-type": "text/plain" });
                  response.end("duplicate");
                });
              });
              listening.listen(0, "127.0.0.1", () => resolve(listening));
            }),
        ),
        (listening) => Effect.promise(() => new Promise((done) => listening.close(done))),
      );
      const { port } = server.address() as { port: number };
      const inboxes = yield* WebhookInbox.WebhookInbox;
      const inbox = yield* inboxes.open({
        threadId,
        forwardTo: `http://localhost:${port}/api/stripe`,
      });

      const result = yield* inboxes.deliver(delivery(inbox, '{"type":"charge"}'));
      expect(received).toEqual([
        { url: "/api/stripe?a=1", body: '{"type":"charge"}', signature: "t=1,v1=x" },
      ]);
      expect(result._tag === "received" && result.response?.status).toBe(409);
      expect(result._tag === "received" && new TextDecoder().decode(result.response?.body)).toBe(
        "duplicate",
      );
      const [listed] = yield* inboxes.list(threadId);
      expect(listed?.forwardStatus).toBe(409);

      // The request arrived on the target's own port, so forwarding there would loop.
      const looped = yield* inboxes.deliver(delivery(inbox, "{}", port));
      expect(looped).toMatchObject({ _tag: "received", response: null });
      expect(received).toHaveLength(1);
    }).pipe(Effect.provide(testLayer(written)), Effect.scoped);
  });
});
