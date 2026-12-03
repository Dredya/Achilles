import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveAgentActivity } from "./agentActivity";

const NOW = "2026-03-09T12:00:00.000Z";

const runtime = (status: "running" | "failed", lastErrorClass?: "usage_limit") => ({
  status,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  ...(lastErrorClass === undefined ? {} : { lastErrorClass }),
  updatedAt: "2026-03-09T10:00:00.000Z",
});

const thread = (overrides: object = {}) => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  runtime: null,
  latestRun: null,
  archivedAt: null,
  ...overrides,
});

const working = thread({ runtime: runtime("running") });
const approval = thread({ hasPendingApprovals: true });
const failed = thread({
  runtime: runtime("failed"),
  latestRun: {
    runId: "turn-1",
    status: "failed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt: "2026-03-09T10:00:00.000Z",
    completedAt: "2026-03-09T10:05:00.000Z",
  },
});

describe("resolveAgentActivity", () => {
  it.each([
    { why: "nothing runs", threads: [thread()], to: "idle" },
    { why: "an agent works", threads: [thread(), working], to: "working" },
    { why: "an unseen failure outranks work", threads: [working, failed], to: "failed" },
    { why: "a request outranks failures", threads: [working, failed, approval], to: "attention" },
    {
      why: "an opened failure settles",
      threads: [{ ...failed, lastVisitedAt: "2026-03-09T11:00:00.000Z" }],
      to: "idle",
    },
    {
      why: "a usage limit waits quietly",
      threads: [thread({ runtime: runtime("failed", "usage_limit") })],
      to: "idle",
    },
    {
      why: "archived and snoozed threads are left out",
      threads: [
        { ...approval, archivedAt: "2026-03-09T11:00:00.000Z" },
        // A question asked before the snooze waits for it; a new request would wake the thread.
        thread({
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-03-09T10:00:00.000Z",
          snoozedAt: "2026-03-09T11:00:00.000Z",
          snoozedUntil: "2026-03-10T09:00:00.000Z",
        }),
      ],
      to: "idle",
    },
    {
      why: "a subagent adds its work but not its requests",
      threads: [
        { ...approval, underParent: true },
        { ...working, underParent: true },
      ],
      to: "working",
    },
  ])("$why", ({ threads, to }) => {
    expect(resolveAgentActivity(threads as never, NOW)).toBe(to);
  });
});
