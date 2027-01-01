import type { RunId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

declare const __ACHILLES_LIVE_HELPER__: string;

export const Action = Schema.Struct({
  action: Schema.Literals([
    "observe",
    "move",
    "click",
    "drag",
    "scroll",
    "type",
    "key",
    "launch",
    "focus",
    "maximize",
    "close",
    "stop",
  ]),
  frame: Schema.optional(Schema.String.check(Schema.isMaxLength(32))),
  verification: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
  ),
  monitor: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  x: Schema.optional(Schema.Int),
  y: Schema.optional(Schema.Int),
  toX: Schema.optional(Schema.Int),
  toY: Schema.optional(Schema.Int),
  button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
  steps: Schema.optional(Schema.Int),
  value: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
});

const Observation = Schema.Struct({
  frame: Schema.String,
  monitor: Schema.String,
  monitors: Schema.Array(Schema.String),
  active: Schema.String,
  windows: Schema.Record(Schema.String, Schema.String),
  result: Schema.String,
  screenshot: Schema.Struct({
    mimeType: Schema.Literal("image/png"),
    data: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
  }),
});
export const Result = Schema.Union([
  Observation,
  Schema.Struct({ result: Schema.Literal("Stopped") }),
]);
const encodeMessage = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ provider: Schema.String, requested: Schema.Boolean, action: Action }),
  ),
);
const decodeReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      Observation,
      Schema.Struct({ error: Schema.String.check(Schema.isMaxLength(256)) }),
    ]),
  ),
);

interface Owner {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerSessionId: string;
  readonly provider: string;
}

export class DesktopError extends Schema.TaggedError<
  DesktopError,
  { readonly brand: unique symbol }
>()("DesktopError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.reason;
  }
}

export class ComputerUse extends Context.Service<
  ComputerUse,
  {
    readonly execute: (
      owner: Owner,
      action: typeof Action.Type,
      /** The user's own message in this turn asked for control, so the host panel need not prompt. */
      requested: boolean,
    ) => Effect.Effect<typeof Result.Type, DesktopError>;
  }
>()("t3/computerUse/ComputerUse") {}

const stopped = new DesktopError({ reason: "Live desktop stopped. Do not retry in this turn." });
const unavailable =
  "Live desktop needs a local Hyprland Lua session, GTK4 layer shell, grim and wtype.";

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const gate = yield* Semaphore.make(1);
  const ended = new Set<RunId>();
  const endTurn = (runId: RunId) => {
    ended.add(runId);
    if (ended.size > 256) ended.delete(ended.values().next().value!);
  };
  let current:
    | {
        owner: Owner;
        input: Queue.Queue<Uint8Array>;
        output: Queue.Queue<string, DesktopError>;
        worker: Fiber.Fiber<void>;
        busy: boolean;
      }
    | undefined;

  const start = Effect.fn("ComputerUse.start")(function* (owner: Owner) {
    const input = yield* Queue.unbounded<Uint8Array>();
    const output = yield* Queue.unbounded<string, DesktopError>();
    const run = Effect.gen(function* () {
      const script =
        typeof __ACHILLES_LIVE_HELPER__ === "string"
          ? __ACHILLES_LIVE_HELPER__
          : yield* fs.readFileString(`${import.meta.dirname}/live.py`);
      const child = yield* spawner.spawn(
        ChildProcess.make("/usr/bin/python", ["-I", "-c", script], {
          stdin: Stream.fromQueue(input),
          stderr: "ignore",
          extendEnv: true,
          env: { GDK_BACKEND: "wayland", LD_PRELOAD: "libgtk4-layer-shell.so" },
          forceKillAfter: "2 seconds",
        }),
      );
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) => Queue.offer(output, line)),
      );
    });
    const revoked = threads.streamDomainEvents.pipe(
      Stream.filter(
        (e) =>
          e.threadId === owner.threadId &&
          ((e.type === "turn-item.updated" &&
            e.payload.type === "run_interrupt_request" &&
            e.payload.runId === owner.runId) ||
            (e.type === "run.updated" &&
              e.payload.id === owner.runId &&
              !["running", "starting", "preparing"].includes(e.payload.status)) ||
            [
              "thread.deleted",
              "thread.archived",
              "thread.provider-switched",
              "thread.runtime-mode-updated",
              "thread.interaction-mode-updated",
              "thread.model-selection-updated",
            ].includes(e.type)),
      ),
      Stream.runHead,
      Effect.asVoid,
    );
    const worker = yield* Effect.raceFirst(revoked, run).pipe(
      Effect.scoped,
      Effect.catchCause((cause) =>
        Queue.fail(output, new DesktopError({ reason: unavailable, cause })).pipe(Effect.asVoid),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          endTurn(owner.runId);
          if (current?.owner === owner) current = undefined;
          yield* Queue.fail(output, stopped);
          yield* Queue.shutdown(input);
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
    return { owner, worker, input, output, busy: false };
  });

  const claim = Effect.fn("ComputerUse.claim")(function* (
    owner: Owner,
    action: typeof Action.Type,
  ) {
    if (
      current &&
      (current.owner.runId !== owner.runId ||
        current.owner.threadId !== owner.threadId ||
        current.owner.providerSessionId !== owner.providerSessionId ||
        current.owner.provider !== owner.provider)
    ) {
      return yield* new DesktopError({ reason: "Another session owns the desktop." });
    }
    if (action.action === "stop") {
      endTurn(owner.runId);
      if (current) yield* Fiber.interrupt(current.worker);
      return undefined;
    }
    if (ended.has(owner.runId)) return yield* stopped;
    if (!current) {
      if (action.action !== "observe")
        return yield* new DesktopError({ reason: "Observe before acting." });
      current = yield* start(owner);
    }
    const session = current;
    if (session.busy)
      return yield* new DesktopError({ reason: "Wait for the current desktop action." });
    session.busy = true;
    return session;
  });

  const execute = Effect.fn("ComputerUse.execute")(function* (
    owner: Owner,
    action: typeof Action.Type,
    requested: boolean,
  ) {
    const session = yield* claim(owner, action).pipe(gate.withPermits(1));
    if (!session) return { result: "Stopped" } as const;
    const reply = yield* encodeMessage({ provider: owner.provider, requested, action }).pipe(
      Effect.flatMap((message) =>
        Queue.offer(session.input, new TextEncoder().encode(message + "\n")),
      ),
      Effect.andThen(Queue.take(session.output)),
      Effect.flatMap(decodeReply),
      Effect.catchTags({
        SchemaError: (cause) => Effect.fail(new DesktopError({ reason: unavailable, cause })),
      }),
      Effect.timeoutOrElse({ duration: "95 seconds", orElse: () => Effect.fail(stopped) }),
      Effect.onError(() => Fiber.interrupt(session.worker)),
      Effect.ensuring(
        Effect.sync(() => {
          session.busy = false;
        }),
      ),
    );
    if ("error" in reply) return yield* new DesktopError({ reason: reply.error });
    return reply;
  });

  return ComputerUse.of({ execute });
});

export const layer = Layer.effect(ComputerUse, make);
