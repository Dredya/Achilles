import {
  effectiveSnoozed,
  type ThreadSnoozeShell,
} from "@t3tools/client-runtime/state/thread-settled";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { AtomRegistry } from "effect/reactivity";

import { resolveSidebarRowStatus } from "./components/Sidebar.logic";
import { environmentThreadShells } from "./state/threads";

/** What every agent together is doing. The taskbar icon and the live wallpaper show it. */
export type AgentActivity = "idle" | "working" | "failed" | "attention";

const URGENCY: Record<AgentActivity, number> = { idle: 0, working: 1, failed: 2, attention: 3 };

type ActivityThread = Parameters<typeof resolveSidebarRowStatus>[0] &
  ThreadSnoozeShell & {
    readonly archivedAt: string | null;
    /** A subagent listed under its parent. */
    readonly underParent?: boolean;
  };

function threadAgentActivity(thread: ActivityThread): AgentActivity {
  switch (resolveSidebarRowStatus(thread)) {
    case "approval":
    case "input":
    case "request":
      return "attention";
    // A failure the user has opened already settles to ready.
    case "failed":
      return "failed";
    case "preparing":
    case "working":
      return "working";
    case "waiting":
      // Waiting on a child thread is still this turn; an idle background wait is not.
      return thread.runtime?.status === "running" ? "working" : "idle";
    // A usage limit has nothing to answer until it resets, and its notification announces it.
    default:
      return "idle";
  }
}

export function resolveAgentActivity(
  threads: Iterable<ActivityThread>,
  now: string,
): AgentActivity {
  let activity: AgentActivity = "idle";
  for (const thread of threads) {
    if (thread.archivedAt !== null || effectiveSnoozed(thread, { now })) continue;
    let next = threadAgentActivity(thread);
    // A subagent's requests and failures already show on its parent; only its work adds anything.
    if (thread.underParent === true && next !== "working") next = "idle";
    if (URGENCY[next] > URGENCY[activity]) activity = next;
    if (activity === "attention") break;
  }
  return activity;
}

/** Calls `onChange` with the combined activity now, then each time it changes. */
export function subscribeAgentActivity(
  registry: AtomRegistry.AtomRegistry,
  onChange: (activity: AgentActivity) => void,
): () => void {
  let current: AgentActivity | null = null;
  const update = () => {
    const underParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    // Quiet shells skip streaming ticks, so this runs when a status changes, not per token.
    const threads = registry
      .get(environmentThreadShells.quietThreadShellsAtom)
      .map((thread) =>
        isShownUnderParent(
          { environmentId: thread.environmentId, threadId: thread.id },
          thread.lineage,
          underParent,
        )
          ? { ...thread, underParent: true }
          : thread,
      );
    const next = resolveAgentActivity(threads, new Date().toISOString());
    if (next === current) return;
    current = next;
    onChange(next);
  };
  const unsubscribes = [
    registry.subscribe(environmentThreadShells.quietThreadShellsAtom, update),
    registry.subscribe(environmentThreadShells.delegatedUnderParentAtom, update),
  ];
  update();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
