import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  type OrchestrationV2ConversationMessage,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ComputerUse from "../../../computerUse/ComputerUse.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("desktop-thread");
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const context = (provider: string): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("desktop-host"),
  requestNamespace: "provider-session",
  thread: {
    threadId,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make(provider),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
});

const call = (scope: McpInvocationContext.McpInvocationScope, args: Record<string, string>) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "computer_use", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

const registration = (
  provider: string,
  execute: ComputerUse.ComputerUse["Service"]["execute"],
  modes: Parameters<typeof liveThreadShell>[1] = {},
  messages: ReadonlyArray<OrchestrationV2ConversationMessage> = [],
) =>
  McpHttpServer.layerComputerUseToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(Layer.succeed(ComputerUse.ComputerUse, { execute })),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) =>
          Effect.succeed({
            ...liveThreadShell(id, modes),
            providerInstanceId: ProviderInstanceId.make(provider),
            modelSelection: { instanceId: ProviderInstanceId.make(provider), model: "vision" },
          }),
        getThreadRecords: (id, _fields, filter) =>
          Effect.succeed({
            ...idleThreadProjection(liveThreadShell(id)),
            messages: messages.filter(({ runId }) => filter?.messageRunIds?.includes(runId!)),
          }),
      }),
    ),
  );

it.effect.each(["codex", "claudeAgent", "gemini", "custom-acp"])(
  "returns a native MCP image and binds the caller for %s",
  (provider) =>
    Effect.gen(function* () {
      const observed = yield* call(context(provider), { action: "observe" });
      expect(observed.isError).toBe(false);
      expect(observed.content[1]).toMatchObject({
        type: "image",
        mimeType: "image/png",
        data: new Uint8Array([1, 2, 3]),
      });
      expect(observed.structuredContent).toMatchObject({
        frame: "frame",
        screenshot: { width: 12, height: 10 },
      });
      expect(observed.structuredContent).not.toHaveProperty("screenshot.data");
      const stopped = yield* call(context(provider), { action: "stop" });
      expect(stopped.content).toHaveLength(1);
      expect(stopped.structuredContent).toEqual({ result: "Stopped" });
    }).pipe(
      Effect.provide(
        registration(provider, (owner, input) => {
          expect(owner).toMatchObject({
            threadId,
            providerSessionId: "provider-session",
            provider: `${provider} · vision`,
          });
          return input.action === "stop"
            ? Effect.succeed({ result: "Stopped" as const })
            : Effect.succeed({
                result: "Inspect",
                frame: "frame",
                monitor: "DP-1",
                monitors: ["DP-1"],
                active: "",
                windows: {},
                screenshot: { mimeType: "image/png" as const, width: 12, height: 10, data: "AQID" },
              });
        }),
      ),
    ),
);

it.effect("refuses outside, child, policy-limited and malformed calls before activation", () =>
  Effect.gen(function* () {
    const scope = context("codex");
    const outside = yield* call(
      {
        ...scope,
        thread: undefined,
        client: { sessionId: "oauth", label: "outside", access: "full-access" },
      },
      { action: "observe" },
    ).pipe(Effect.flip);
    expect(outside.message).toMatch(/not found/);
    for (const denied of [
      { ...scope, thread: { ...scope.thread!, subagent: true } },
      { ...scope, runtimeModeCeiling: "auto" as const },
      { ...scope, capabilities: new Set<never>() },
    ])
      expect((yield* call(denied, { action: "observe" })).isError).toBe(true);
    expect((yield* call(scope, { action: "exec" })).isError).toBe(true);
    expect((yield* call(scope, { action: "click", command: "bad" })).isError).toBe(true);
  }).pipe(Effect.provide(registration("codex", () => Effect.die("must not start")))),
);

it.effect.each([
  { runtimeMode: "approval-required" },
  { interactionMode: "plan" },
  { activeRunId: null },
] as const)("refuses an ineligible caller %o", (modes) =>
  call(context("codex"), { action: "observe" }).pipe(
    Effect.tap((result) => Effect.sync(() => expect(result.isError).toBe(true))),
    Effect.provide(registration("codex", () => Effect.die("must not start"), modes)),
  ),
);

it.effect.each([
  { run: "run:mcp-test", requested: true },
  { run: "run:earlier", requested: false },
])("reads the user's request from the current turn only: $run", ({ run, requested }) => {
  const calls: Array<readonly [string, boolean]> = [];
  const at = DateTime.makeUnsafe(0);
  return Effect.gen(function* () {
    yield* call(context("codex"), { action: "observe" });
    yield* call(context("codex"), { action: "stop" });
    expect(calls).toEqual([
      ["observe", requested],
      ["stop", false],
    ]);
  }).pipe(
    Effect.provide(
      registration(
        "codex",
        (_, input, asked) =>
          Effect.sync(() => {
            calls.push([input.action, asked]);
            return { result: "Stopped" as const };
          }),
        {},
        [
          {
            id: MessageId.make("message"),
            threadId,
            runId: RunId.make(run),
            nodeId: null,
            role: "user",
            text: "Use computer use to open the calculator",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at,
            updatedAt: at,
          },
        ],
      ),
    ),
  );
});
