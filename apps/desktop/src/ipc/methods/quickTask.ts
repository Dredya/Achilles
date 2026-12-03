import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopQuickTask from "../../window/DesktopQuickTask.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const closeQuickTask = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.CLOSE_QUICK_TASK_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.quickTask.close")(function* () {
    yield* (yield* DesktopQuickTask.DesktopQuickTask).close;
  }),
});

export const getQuickTaskShortcutRegistered = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_QUICK_TASK_SHORTCUT_REGISTERED_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.quickTask.shortcutRegistered")(function* () {
    return yield* (yield* DesktopQuickTask.DesktopQuickTask).shortcutRegistered;
  }),
});
