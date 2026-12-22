import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MilestoneId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2UserInputQuestion,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TelegramBot from "./TelegramBot.ts";

const OWNER = 42;
const projectId = ProjectId.make("project-1");
const scratchId = ProjectId.make("scratch");
const threadId = ThreadId.make("5b0c0a52-0000-4000-8000-000000000001");
const runId = RunId.make("run-1");
const requestId = RuntimeRequestId.make(`request:${"x".repeat(320)}`);
const modelSelection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };

const question: OrchestrationV2UserInputQuestion = {
  id: "q1",
  header: "Database",
  question: "Which database?",
  options: [
    { label: "SQLite", description: "One file", value: "sqlite" },
    { label: "Postgres", description: "A server" },
  ],
};

const shellOf = (id: ThreadId, project: ProjectId) =>
  ({
    id,
    projectId: project,
    title: "Fix the login",
    modelSelection,
    archivedAt: null,
    deletedAt: null,
  }) as unknown as OrchestrationV2ThreadShell;

interface Call {
  readonly method: string;
  readonly body: Record<string, any>;
}

/** A bot against a fake Telegram: `updates` arrive by long poll, `calls` are what the bot sent. */
const startBot = Effect.fnUntraced(function* (options: { userId?: string; asking?: boolean } = {}) {
  const updates = yield* Queue.unbounded<object>();
  const calls = yield* Queue.unbounded<Call>();
  const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const shells = new Map([[threadId, shellOf(threadId, projectId)]]);
  let asking = options.asking ?? false;

  const telegram = HttpClient.make((request) =>
    Effect.gen(function* () {
      const method = request.url.split("/").at(-1)!;
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : {};
      if (method !== "getUpdates" && method !== "getMe")
        yield* Queue.offer(calls, { method, body });
      const result =
        method === "getUpdates"
          ? [yield* Queue.take(updates)]
          : method === "getMe"
            ? { username: "achilles_bot" }
            : true;
      return HttpClientResponse.fromWeb(request, Response.json({ ok: true, result }));
    }),
  );

  const context = yield* Layer.build(
    Layer.effect(TelegramBot.TelegramBot, TelegramBot.make).pipe(
      Layer.provideMerge(MilestoneHub.layer),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, telegram),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
            listProjectThreads: () =>
              Effect.succeed([
                { id: threadId, updatedAt: DateTime.makeUnsafe(0) },
              ] as unknown as ReadonlyArray<any>),
            getThreadRecords: () =>
              Effect.succeed({
                messages: [{ text: "Looking…" }, { text: "Login works now." }],
                runtimeRequests: asking
                  ? [{ id: requestId, kind: "user_input", status: "pending" }]
                  : [],
                turnItems: [{ type: "user_input_request", requestId, questions: [question] }],
              } as any),
            sendToThread: (input) => {
              sent.push(input);
              return Effect.succeed({} as ThreadManagement.ThreadManagementSendResult);
            },
            dispatch: (command) => {
              dispatched.push(command);
              asking = false;
              return Effect.succeed({} as any);
            },
          }),
          Layer.mock(ThreadLaunch.ThreadLaunchService)({
            launch: (input) => {
              launched.push(input);
              const id = ThreadId.make(`launched-${launched.length}`);
              shells.set(id, shellOf(id, input.projectId));
              return Effect.succeed({
                threadId: id,
                projection: { thread: shells.get(id) },
              } as any);
            },
          }),
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
            ensureScratchProject: Effect.succeed({ projectId: scratchId }),
          }),
          Layer.mock(ProjectService.ProjectService)({
            getById: (id) => Effect.succeedSome({ id, title: "Shop" } as any),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          }),
        ),
      ),
    ),
  );
  const bot = yield* Effect.service(TelegramBot.TelegramBot).pipe(Effect.provide(context));
  const hub = yield* Effect.service(MilestoneHub.MilestoneHub).pipe(Effect.provide(context));
  yield* Effect.forkScoped(
    bot.run({
      botToken: "123:secret",
      userId: options.userId ?? String(OWNER),
      greet: options.userId !== "",
    }),
  );
  // The greeting follows the milestone subscription, so nothing published after it is missed.
  if (options.userId !== "") yield* Queue.take(calls);

  let updateId = 0;
  const write = (text: string, extra: object = {}, from = OWNER) =>
    Queue.offer(updates, {
      update_id: ++updateId,
      message: {
        message_id: updateId,
        chat: { id: from, type: "private" },
        from: { id: from },
        text,
        ...extra,
      },
    });
  return { updates, calls, hub, write, launched, sent, dispatched };
});

const link = (id: string) => ({
  entities: [{ type: "text_link", url: `https://t.me/achilles_bot?start=${id}` }],
});
const milestone = {
  occurredAt: "2026-12-22T10:00:00.000Z",
  projectId,
  threadId,
  parentThreadId: null,
  actor: { type: "agent" as const },
  isSubagentChild: false,
};

it.effect("sends a finished chat's last answer under a link back to the chat", () =>
  Effect.gen(function* () {
    const { calls, hub } = yield* startBot();
    yield* hub.publish({
      ...milestone,
      id: MilestoneId.make("settled"),
      type: "thread.run_settled",
      runId,
      outcome: "completed",
    });
    const { method, body } = yield* Queue.take(calls);
    expect(method).toBe("sendMessage");
    expect(body.chat_id).toBe(String(OWNER));
    expect(body.text).toBe("✅ Fix the login\nShop\n\nLogin works now.");
    const [entity] = body.entities;
    expect(body.text.slice(entity.offset, entity.offset + entity.length)).toBe("Fix the login");
    expect(TelegramBot.linkedThreadId(body.entities)).toBe(threadId);
  }),
);

it.effect("answers a question from its button, once", () =>
  Effect.gen(function* () {
    const { calls, hub, updates, dispatched } = yield* startBot({ asking: true });
    yield* hub.publish({
      ...milestone,
      id: MilestoneId.make("asked"),
      type: "thread.needs_input",
      requestId,
      kind: "user_input",
    });
    const { body } = yield* Queue.take(calls);
    const button = body.reply_markup.inline_keyboard[0][0];
    expect(button.text).toBe("SQLite");
    expect(Buffer.byteLength(button.callback_data)).toBeLessThanOrEqual(64);

    const press = (update_id: number, from: number) => ({
      update_id,
      callback_query: {
        id: "press",
        from: { id: from },
        data: button.callback_data,
        message: { message_id: 7, chat: { id: OWNER, type: "private" }, ...body },
      },
    });
    yield* Queue.offer(updates, press(1, 666));
    yield* Queue.offer(updates, press(2, OWNER));
    expect((yield* Queue.take(calls)).body.text).toBe("Sent");
    expect((yield* Queue.take(calls)).method).toBe("editMessageReplyMarkup");
    yield* Queue.offer(updates, press(3, OWNER));
    expect((yield* Queue.take(calls)).body.text).toBe("This question is no longer open.");
    expect(dispatched).toMatchObject([
      { type: "runtime-request.respond", threadId, requestId, answers: { q1: "sqlite" } },
    ]);
  }),
);

it.effect("starts a chat without a project, continues it, and /new starts another", () =>
  Effect.gen(function* () {
    const { calls, write, launched, sent } = yield* startBot();
    yield* write("What is a monad?");
    expect((yield* Queue.take(calls)).body.text).toContain("🆕");
    yield* write("Shorter please");
    expect((yield* Queue.take(calls)).method).toBe("setMessageReaction");
    yield* write("/new Tell me about Rust");
    yield* Queue.take(calls);

    expect(launched.map((input) => [input.projectId, input.initialMessage?.text])).toEqual([
      [scratchId, "What is a monad?"],
      [scratchId, "Tell me about Rust"],
    ]);
    expect(launched[0]!.modelSelection).toEqual(modelSelection);
    expect(sent).toMatchObject([{ threadId: "launched-1", text: "Shorter please" }]);
  }),
);

it.effect("passes a reply to the chat it answers", () =>
  Effect.gen(function* () {
    const { calls, write, launched, sent } = yield* startBot();
    yield* write("Now add tests", { reply_to_message: link(threadId) });
    yield* Queue.take(calls);
    expect(sent).toMatchObject([{ projectId, threadId, text: "Now add tests" }]);
    expect(launched).toEqual([]);
  }),
);

it.effect("obeys nobody but its owner", () =>
  Effect.gen(function* () {
    const { calls, write, launched, sent } = yield* startBot();
    yield* write("Delete everything", { reply_to_message: link(threadId) }, 666);
    yield* write("Delete everything", { chat: { id: -5, type: "group" } });
    yield* write("/help");
    // The help answer is the first call, so both messages before it were ignored.
    expect((yield* Queue.take(calls)).body.text).toContain("/new");
    expect([...launched, ...sent]).toEqual([]);
  }),
);

it.effect("keeps polling after Telegram was out of reach", () =>
  Effect.gen(function* () {
    const { calls, updates, write } = yield* startBot();
    // Not an update, so the poll that receives it fails like a broken answer.
    yield* Queue.offer(updates, {});
    yield* write("/help");
    yield* TestClock.adjust("1 minute");
    expect((yield* Queue.take(calls)).body.text).toContain("/new");
  }),
);

it.effect("only tells a sender their id until an owner is set", () =>
  Effect.gen(function* () {
    const { calls, write, launched, sent } = yield* startBot({ userId: "" });
    yield* write("Delete everything", { reply_to_message: link(threadId) });
    expect((yield* Queue.take(calls)).body.text).toContain(`Your Telegram ID is ${OWNER}.`);
    expect([...launched, ...sent]).toEqual([]);
  }),
);

it("reads typed answers as option numbers, option names or own words", () => {
  const several = { ...question, id: "q2", multiSelect: true };
  const closed = { ...question, allowCustomAnswer: false };
  expect(TelegramBot.parseAnswers([question], "2")).toEqual({ q1: "Postgres" });
  expect(TelegramBot.parseAnswers([question], "sqlite")).toEqual({ q1: "sqlite" });
  expect(TelegramBot.parseAnswers([question], "Use DuckDB")).toEqual({ q1: "Use DuckDB" });
  expect(TelegramBot.parseAnswers([closed], "9")).toBeNull();
  expect(TelegramBot.parseAnswers([question, several], "1\n1, 2")).toEqual({
    q1: "sqlite",
    q2: ["sqlite", "Postgres"],
  });
  expect(TelegramBot.parseAnswers([question, several], "1")).toBeNull();
});
