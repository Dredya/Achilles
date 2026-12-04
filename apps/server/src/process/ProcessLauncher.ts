import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as NonBlockingSpawner from "./NonBlockingSpawner.ts";

/**
 * Exposes the active Linux process-launcher helper PID so callers such as port discovery can
 * recognize direct children spawned through the helper instead of directly from the server.
 */
export class ProcessLauncher extends Context.Reference<{
  readonly currentPid: Effect.Effect<number | undefined>;
}>("t3/process/ProcessLauncher", {
  defaultValue: () => ({ currentPid: Effect.undefined }),
}) {}

const NATIVE_LAUNCHER = "t3-process-launcher";

/**
 * The Rust launcher (native/process-launcher), when this build has one: packaged desktop builds
 * ship it in resources/, source checkouts in its cargo output. An empty or missing
 * T3CODE_PROCESS_LAUNCHER_PATH selects the Node launcher.
 */
const findNativeLauncher = Effect.fn("ProcessLauncher.findNativeLauncher")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const override = (yield* HostProcess.Environment).T3CODE_PROCESS_LAUNCHER_PATH;
  const candidates =
    override !== undefined
      ? [override]
      : [
          path.join(
            path.dirname(yield* HostProcess.ExecutablePath),
            "resources",
            "process-launcher",
            NATIVE_LAUNCHER,
          ),
          // From src/process in a checkout, and from the bundled dist/.
          ...["../../../..", "../../.."].map((root) =>
            path.resolve(
              import.meta.dirname,
              root,
              "native/process-launcher/target/release",
              NATIVE_LAUNCHER,
            ),
          ),
        ];
  for (const candidate of candidates) {
    if (
      candidate !== "" &&
      (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return candidate;
    }
  }
  return undefined;
});

// On Linux, libuv forks the whole server for every spawn and blocks the event loop while the
// kernel copies its page tables, so commands are launched by a small long-lived helper instead.
export const make = Effect.fn("ProcessLauncher.make")(function* (responseTimeout?: Duration.Input) {
  const fallback = Context.make(
    ChildProcessSpawner.ChildProcessSpawner,
    yield* ChildProcessSpawner.ChildProcessSpawner,
  ).pipe(Context.add(ProcessLauncher, { currentPid: Effect.undefined }));
  if ((yield* HostProcess.Platform) !== "linux") return fallback;
  const environment = yield* HostProcess.Environment;

  const start = (options: {
    readonly executable: string;
    readonly args: ReadonlyArray<string> | undefined;
    readonly env: Record<string, string | undefined>;
  }) => {
    const helper = NodeChildProcessSpawner.layerProxyProcess({ ...options, responseTimeout });
    // The trampoline keeps a hung cwd or PATH entry from stalling the helper, and with it every command.
    // Fresh: the server has already built this layer around the forking spawner.
    const launched = Layer.fresh(NonBlockingSpawner.layer).pipe(Layer.provideMerge(helper));
    return Layer.build(launched).pipe(
      Effect.map((context) => {
        const proxy = Context.get(context, NodeChildProcessSpawner.ProxyProcess);
        return Context.make(
          ChildProcessSpawner.ChildProcessSpawner,
          Context.get(context, ChildProcessSpawner.ChildProcessSpawner),
        ).pipe(
          Context.add(ProcessLauncher, {
            currentPid: Effect.map(proxy.currentPid, Option.getOrUndefined),
          }),
        );
      }),
    );
  };

  const node = start({
    executable: yield* HostProcess.ExecutablePath,
    // A single executable cannot run `-e`, so it hosts the helper as a hidden subcommand of bin.ts.
    args: (yield* HostProcess.IsExecutable) ? ["__process-launcher"] : undefined,
    env: {
      ...environment,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: undefined,
      // `node --watch` children would report their imports over the helper's IPC channel.
      WATCH_REPORT_DEPENDENCIES: undefined,
    },
  });
  // The Rust launcher speaks the Node one's protocol in about 1 MB instead of a whole Node runtime.
  const native = yield* findNativeLauncher();
  const launcher =
    native === undefined
      ? node
      : start({ executable: native, args: [], env: environment }).pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "The native process launcher did not start; using the Node one.",
              error,
            ).pipe(Effect.andThen(node)),
          ),
        );
  return yield* launcher.pipe(
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("The process launcher did not start; commands fork the server.", error),
        fallback,
      ),
    ),
  );
});

/**
 * The server's one spawner: memoized, so every build site shares a single launcher. The provided
 * spawner stays the fallback when the launcher cannot start.
 */
export const layerServer = Layer.effectContext(make()).pipe(
  Layer.provide(NonBlockingSpawner.layer),
);
