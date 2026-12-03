import * as Schema from "effect/Schema";

import type { AgentActivity } from "./agentActivity";
import { readLocalStorageValue, subscribeLocalStorageKey } from "./hooks/useLocalStorage";

export const TASKBAR_PROGRESS_STORAGE_KEY = "achilles:taskbar-progress:v1";
export const TaskbarProgressEnabled = Schema.Boolean;

/** Only the Windows desktop app colors its taskbar icon. */
export function supportsTaskbarProgress(): boolean {
  return (
    typeof window !== "undefined" &&
    window.desktopBridge?.setTaskbarProgress !== undefined &&
    window.desktopBridge.getClientPlatform() === "win32"
  );
}

/** Returns the function that shows the agents' activity on the taskbar icon while the setting is on. */
export function startTaskbarProgress(): (activity: AgentActivity) => void {
  if (!supportsTaskbarProgress()) return () => {};
  let activity: AgentActivity = "idle";
  const sync = () => {
    const enabled = readLocalStorageValue(
      TASKBAR_PROGRESS_STORAGE_KEY,
      true,
      TaskbarProgressEnabled,
    );
    void window.desktopBridge
      ?.setTaskbarProgress?.(enabled ? activity : "idle")
      .catch(() => undefined);
  };
  subscribeLocalStorageKey(TASKBAR_PROGRESS_STORAGE_KEY, sync);
  return (next) => {
    activity = next;
    sync();
  };
}
