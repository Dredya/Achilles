import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ComputerUse from "./ComputerUse.ts";

const owner = {
  threadId: ThreadId.make("desktop"),
  runId: RunId.make("run1"),
  providerSessionId: "session",
  provider: "test",
};

it.effect.each(["tool", "helper", "run"] as const)(
  "a %s stop interrupts an in-flight call and forbids replay",
  (source) =>
    Effect.gen(function* () {
      const connected = yield* Deferred.make<void>();
      const exit = yield* Deferred.make<void>();
      const revoked = yield* Deferred.make<void>();
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.fromEffect(
              Deferred.succeed(connected, undefined).pipe(Effect.andThen(Deferred.await(exit))),
            ).pipe(Stream.drain),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const layer = ComputerUse.layer.pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            streamDomainEvents: Stream.fromEffect(Deferred.await(revoked)).pipe(Stream.drain),
          }),
        ),
        Layer.provide(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        const service = yield* ComputerUse.ComputerUse;
        const early = { ...owner, runId: RunId.make("stopped-before-observe") };
        yield* service.execute(early, { action: "stop" }, false);
        expect(
          (yield* Effect.flip(service.execute(early, { action: "observe" }, false))).message,
        ).toContain("stopped");
        const observe = service.execute(owner, { action: "observe" }, false);
        const pending = yield* Effect.forkChild(Effect.flip(observe));
        yield* Deferred.await(connected);
        expect((yield* Effect.flip(observe)).message).toContain("Wait");
        const other = { ...owner, providerSessionId: "other" };
        expect(
          (yield* Effect.flip(service.execute(other, { action: "stop" }, false))).message,
        ).toContain("Another");
        if (source === "tool") yield* service.execute(owner, { action: "stop" }, false);
        else yield* Deferred.succeed(source === "run" ? revoked : exit, undefined);
        expect((yield* Fiber.join(pending)).message).toContain("stopped");
        expect((yield* Effect.flip(observe)).message).toContain("stopped");
      }).pipe(Effect.provide(layer));
    }),
);
