import { DesktopTaskbarProgress } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_TASKBAR_PROGRESS_CHANNEL } from "../channels.ts";

/** Windows colors the bar by mode: green while working, yellow when paused, red on error. */
const PROGRESS_BAR: Record<
  DesktopTaskbarProgress,
  { readonly progress: number; readonly mode: Electron.ProgressBarOptions["mode"] }
> = {
  idle: { progress: -1, mode: "none" },
  working: { progress: 2, mode: "indeterminate" },
  attention: { progress: 1, mode: "paused" },
  failed: { progress: 1, mode: "error" },
};

function applyTaskbarProgress(state: DesktopTaskbarProgress): void {
  const { progress, mode } = PROGRESS_BAR[state];
  try {
    for (const window of Electron.BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.setProgressBar(progress, { mode });
    }
  } catch (error) {
    Effect.runSync(Effect.logWarning("Could not update the taskbar progress", error));
  }
}

export const installTaskbarProgress = Effect.fn("desktop.ipc.installTaskbarProgress")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  // Only the Windows taskbar has the colored modes.
  const supported = (yield* HostProcess.Platform) === "win32";
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: SET_TASKBAR_PROGRESS_CHANNEL,
      payload: DesktopTaskbarProgress,
      result: Schema.Void,
      handler: (state) => Effect.sync(() => supported && applyTaskbarProgress(state)),
    }),
  );
  if (supported) yield* Effect.addFinalizer(() => Effect.sync(() => applyTaskbarProgress("idle")));
});
