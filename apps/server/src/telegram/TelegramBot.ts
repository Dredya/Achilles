// @effect-diagnostics nodeBuiltinImport:off -- a button key is one short synchronous hash.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  type MilestoneEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2UserInputQuestion,
  type RunId,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";

const API_URL = "https://api.telegram.org";
const POLL_SECONDS = 50;
// Telegram refuses messages over 4096 UTF-16 units; the rest is the title and project.
const BODY_LIMIT = 3_500;
const TOKEN = /^(\d+):[\w-]+$/;

/** Carries no cause: the failed request's URL holds the bot token. */
export class TelegramApiError extends Schema.TaggedError<TelegramApiError>()("TelegramApiError", {
  method: Schema.String,
  status: Schema.optional(Schema.Int),
}) {
  override get message(): string {
    return `Telegram did not accept ${this.method}${this.status === undefined ? "" : ` (${this.status})`}.`;
  }
}

const Entity = Schema.Struct({ type: Schema.String, url: Schema.optional(Schema.String) });
const Sender = Schema.Struct({ id: Schema.Int });
const Message = Schema.Struct({
  message_id: Schema.Int,
  chat: Schema.Struct({ id: Schema.Int, type: Schema.String }),
  from: Schema.optional(Sender),
  text: Schema.optional(Schema.String),
  entities: Schema.optional(Schema.Array(Entity)),
  reply_to_message: Schema.optional(
    Schema.Struct({ entities: Schema.optional(Schema.Array(Entity)) }),
  ),
});
type Message = typeof Message.Type;
const Update = Schema.Struct({
  update_id: Schema.Int,
  message: Schema.optional(Message),
  callback_query: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      from: Sender,
      data: Schema.optional(Schema.String),
      message: Schema.optional(Message),
    }),
  ),
});
type Update = typeof Update.Type;

/** The chat a bot message is about: its title links to `t.me/<bot>?start=<thread id>`. */
export function linkedThreadId(entities: ReadonlyArray<typeof Entity.Type> = []): ThreadId | null {
  const url = entities.find((entity) => entity.type === "text_link")?.url;
  const id = url !== undefined && URL.canParse(url) ? new URL(url).searchParams.get("start") : null;
  return id ? ThreadId.make(id) : null;
}

// Request ids are longer than the 64 bytes a button may carry.
const requestKey = (id: RuntimeRequestId) =>
  NodeCrypto.createHash("sha256").update(id).digest("base64url").slice(0, 22);

const optionValue = (option: OrchestrationV2UserInputQuestion["options"][number]) =>
  option.value ?? option.label;

function parseAnswer(question: OrchestrationV2UserInputQuestion, text: string) {
  const numbered = /^\d+(?:[\s,]+\d+)*$/.test(text)
    ? text.split(/[\s,]+/).map((number) => question.options[Number(number) - 1])
    : question.options.filter((option) => option.label.toLowerCase() === text.toLowerCase());
  const chosen = numbered.flatMap((option) => (option === undefined ? [] : [optionValue(option)]));
  if (chosen.length > 0 && chosen.length === numbered.length) {
    if (question.multiSelect) return [...new Set(chosen)];
    if (chosen.length === 1) return chosen[0]!;
  }
  return question.allowCustomAnswer === false ? null : text;
}

/** Answers by question id: the whole text for one question, a line each for several. */
export function parseAnswers(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  text: string,
): Record<string, string | ReadonlyArray<string>> | null {
  const lines =
    questions.length === 1
      ? [text.trim()]
      : text
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
  if (lines.length !== questions.length) return null;
  const answers: Record<string, string | ReadonlyArray<string>> = {};
  for (const [index, question] of questions.entries()) {
    const answer = parseAnswer(question, lines[index]!);
    if (answer === null) return null;
    answers[question.id] = answer;
  }
  return answers;
}

const questionText = (questions: ReadonlyArray<OrchestrationV2UserInputQuestion>) =>
  [
    ...questions.map((question) =>
      [
        question.question,
        ...question.options.map(
          (option, index) => `${index + 1}. ${option.label}: ${option.description}`,
        ),
      ].join("\n"),
    ),
    questions.length > 1
      ? `Reply to this message with ${questions.length} lines, one answer per question.`
      : questions[0]?.multiSelect
        ? "Reply to this message with numbers, like 1, 3, or your own answer."
        : "Reply to this message with a number or your own answer.",
  ].join("\n\n");

const HELP = [
  "I tell you when an agent finishes, fails or asks you something.",
  "Reply to one of my messages to write to that chat.",
  "Any other message goes to a chat without a project. /new starts a fresh one.",
].join("\n");

const backoff = Schedule.exponential("2 seconds").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);

/** Tells one Telegram user about agents, and passes on what they write back. */
export class TelegramBot extends Context.Service<
  TelegramBot,
  {
    /** Runs the bot with these settings until interrupted. */
    readonly run: (config: TelegramBotConfig) => Effect.Effect<never>;
  }
>()("t3/telegram/TelegramBot") {}

export interface TelegramBotConfig {
  readonly botToken: string;
  readonly userId: string;
  /** Says hello once connected, after the settings changed. */
  readonly greet: boolean;
}

export const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const hub = yield* MilestoneHub.MilestoneHub;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const projects = yield* ProjectService.ProjectService;
  const settings = yield* ServerSettings.ServerSettingsService;

  const pendingQuestion = Effect.fn("TelegramBot.pendingQuestion")(function* (
    threadId: ThreadId,
    matches: (id: RuntimeRequestId) => boolean = () => true,
  ) {
    const records = yield* threads.getThreadRecords(threadId, ["runtimeRequests", "turnItems"]);
    const request = records.runtimeRequests.findLast(
      ({ id, kind, status }) => kind === "user_input" && status === "pending" && matches(id),
    );
    const item = records.turnItems.find(
      (item) => item.type === "user_input_request" && item.requestId === request?.id,
    );
    return request === undefined || item?.type !== "user_input_request"
      ? null
      : { requestId: request.id, questions: item.questions };
  });

  /** The model a new chat gets: the project's default, else the one used last. */
  const modelFor = Effect.fn("TelegramBot.modelFor")(function* (
    projectDefault: OrchestrationV2ThreadShell["modelSelection"] | null,
  ) {
    if (projectDefault !== null) return projectDefault;
    const latest = (yield* threads.listProjectThreads({ includeSubagents: false })).reduce<{
      readonly id: ThreadId;
      readonly at: number;
    } | null>((best, thread) => {
      const at = thread.updatedAt.epochMilliseconds;
      return best === null || at > best.at ? { id: thread.id, at } : best;
    }, null);
    if (latest === null) return null;
    return (yield* threads.getThreadShell(latest.id))?.modelSelection ?? null;
  });

  const run: TelegramBot["Service"]["run"] = Effect.fn("TelegramBot.run")(function* (config) {
    const botId = TOKEN.exec(config.botToken)?.[1];
    if (botId === undefined) {
      yield* Effect.logWarning("the Telegram bot token is not a bot token; the bot stays off");
      return yield* Effect.never;
    }

    const call = Effect.fn("TelegramBot.call")(function* <A>(
      method: string,
      body: Readonly<Record<string, unknown>>,
      result: Schema.Decoder<A>,
    ) {
      yield* Effect.annotateCurrentSpan({ "telegram.method": method });
      return yield* Effect.gen(function* () {
        const answer = yield* http.execute(
          HttpClientRequest.post(`${API_URL}/bot${config.botToken}/${method}`).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        );
        if (answer.status !== 200) {
          return yield* new TelegramApiError({ method, status: answer.status });
        }
        const decoded = yield* HttpClientResponse.schemaBodyJson(
          Schema.Struct({ result: Schema.Unknown }),
        )(answer);
        return yield* Schema.decodeUnknownEffect(result)(decoded.result);
      }).pipe(
        // The client span would record the URL, and with it the token.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout(`${POLL_SECONDS + 15} seconds`),
        Effect.mapError((error) =>
          error._tag === "TelegramApiError" ? error : new TelegramApiError({ method }),
        ),
      );
    });
    const me = yield* call("getMe", {}, Schema.Struct({ username: Schema.String })).pipe(
      Effect.tapError((error) => Effect.logWarning(error.message)),
      Effect.retry(backoff),
      Effect.orDie,
    );

    const send = Effect.fn("TelegramBot.send")(function* (
      chatId: number | string,
      input: {
        readonly text: string;
        /** Heads the message with this chat, so a reply to it reaches the chat. */
        readonly thread?: {
          readonly icon: string;
          readonly shell: Pick<OrchestrationV2ThreadShell, "id" | "title" | "projectId">;
        };
        readonly buttons?: ReadonlyArray<{ readonly text: string; readonly data: string }>;
      },
    ) {
      let text = input.text.slice(0, BODY_LIMIT);
      if (text.length < input.text.length) text += "…";
      const entities = [];
      if (input.thread !== undefined) {
        const { icon, shell } = input.thread;
        const project = yield* projects.getById(shell.projectId).pipe(
          Effect.map(Option.map(({ title }) => title.slice(0, 100))),
          Effect.orElseSucceed(() => Option.none<string>()),
        );
        const title = shell.title.trim().slice(0, 200) || "Chat";
        entities.push({
          type: "text_link",
          offset: icon.length + 1,
          length: title.length,
          url: `https://t.me/${me.username}?start=${encodeURIComponent(shell.id)}`,
        });
        const heading = [`${icon} ${title}`, ...Option.toArray(project)].join("\n");
        text = text.length === 0 ? heading : `${heading}\n\n${text}`;
      }
      yield* call(
        "sendMessage",
        {
          chat_id: chatId,
          // Cutting may split a surrogate pair, which Telegram refuses.
          text: text.toWellFormed(),
          entities,
          link_preview_options: { is_disabled: true },
          ...(input.buttons === undefined
            ? {}
            : {
                reply_markup: {
                  inline_keyboard: input.buttons.map(({ text, data }) => [
                    { text: text.slice(0, 60).toWellFormed(), callback_data: data },
                  ]),
                },
              }),
        },
        Schema.Unknown,
      ).pipe(
        Effect.retry({
          schedule: backoff,
          times: 6,
          // A refused message stays refused; a dead network or a rate limit passes.
          while: ({ status }) => status === undefined || status === 429 || status >= 500,
        }),
      );
    });

    const settledText = Effect.fn("TelegramBot.settledText")(function* (
      shell: OrchestrationV2ThreadShell,
      runId: RunId,
      outcome: "completed" | "failed",
    ) {
      if (outcome === "failed") return shell.lastError ?? "The agent stopped with an error.";
      const { messages } = yield* threads.getThreadRecords(shell.id, ["messages"], {
        messageRunIds: [runId],
        messageRoles: ["assistant"],
      });
      return messages.findLast(({ text }) => text.trim().length > 0)?.text.trim() ?? "Done.";
    });

    const notify = Effect.fn("TelegramBot.notify")(function* (event: MilestoneEvent) {
      if (event.type !== "thread.run_settled" && event.type !== "thread.needs_input") return;
      if (event.threadId === null) return;
      const shell = yield* threads.getThreadShell(event.threadId);
      if (shell === null) return;
      if (event.type === "thread.run_settled") {
        // Whoever stopped a run knows it stopped.
        if (event.outcome !== "completed" && event.outcome !== "failed") return;
        const text = yield* settledText(shell, event.runId, event.outcome);
        const icon = event.outcome === "completed" ? "✅" : "❌";
        return yield* send(config.userId, { text, thread: { icon, shell } });
      }
      const question = yield* pendingQuestion(shell.id, (id) => id === event.requestId);
      if (question === null) {
        return yield* send(config.userId, {
          text: "This chat waits for you. Open Achilles to answer.",
          thread: { icon: "✋", shell },
        });
      }
      const [only, ...others] = question.questions;
      yield* send(config.userId, {
        text: questionText(question.questions),
        thread: { icon: "❓", shell },
        ...(only === undefined || others.length > 0 || only.multiSelect
          ? {}
          : {
              buttons: only.options.map((option, index) => ({
                text: option.label,
                data: `${requestKey(question.requestId)}:${index}`,
              })),
            }),
      });
    });

    /** The chat without a project that plain messages go to, until /new or a restart. */
    let current: ThreadId | null = null;

    // Telegram repeats an update the server did not confirm before it stopped. The update's id
    // makes the repeat the same command, which the orchestrator runs once.
    const idsFor = (update: Update) => ({
      commandId: CommandId.make(`telegram:${botId}:${update.update_id}`),
      messageId: MessageId.make(`message:telegram:${botId}:${update.update_id}`),
    });

    const startChat = Effect.fn("TelegramBot.startChat")(function* (update: Update, text: string) {
      const { projectId } = yield* folders.ensureScratchProject;
      const project = Option.getOrUndefined(yield* projects.getById(projectId));
      const defaults = resolveProjectSettings(
        yield* settings.getSettings,
        projectId,
        project,
      ).settings;
      const modelSelection = yield* modelFor(defaults.defaultModelSelection);
      if (modelSelection === null) {
        return yield* send(config.userId, {
          text: "Start one chat in Achilles first, so I know which model to use.",
        });
      }
      const { commandId, messageId } = idsFor(update);
      const launched = yield* launches.launch({
        commandId,
        projectId,
        title: text.slice(0, 50).toWellFormed(),
        generateTitle: true,
        modelSelection,
        runtimeMode: defaults.defaultRuntimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId, text, attachments: [] },
        createdBy: "user",
        creationSource: "server",
      });
      current = launched.threadId;
      yield* send(config.userId, {
        text: "",
        thread: { icon: "🆕", shell: launched.projection.thread },
      });
    });

    const writeToChat = Effect.fn("TelegramBot.writeToChat")(function* (
      update: Update,
      message: Message,
      shell: OrchestrationV2ThreadShell,
      text: string,
    ) {
      const { commandId, messageId } = idsFor(update);
      const question = yield* pendingQuestion(shell.id);
      if (question === null) {
        yield* threads.sendToThread({
          projectId: shell.projectId,
          commandId,
          threadId: shell.id,
          messageId,
          text,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "server",
        });
      } else {
        const answers = parseAnswers(question.questions, text);
        if (answers === null) {
          return yield* send(config.userId, {
            text: questionText(question.questions),
            thread: { icon: "❓", shell },
          });
        }
        yield* threads.dispatch({
          type: "runtime-request.respond",
          commandId,
          threadId: shell.id,
          requestId: question.requestId,
          answers,
        });
      }
      yield* call(
        "setMessageReaction",
        {
          chat_id: message.chat.id,
          message_id: message.message_id,
          reaction: [{ type: "emoji", emoji: "👀" }],
        },
        Schema.Unknown,
      ).pipe(Effect.ignore);
    });

    const openShell = Effect.fn("TelegramBot.openShell")(function* (threadId: ThreadId) {
      const shell = yield* threads.getThreadShell(threadId);
      return shell === null || shell.archivedAt !== null || shell.deletedAt !== null ? null : shell;
    });

    const onMessage = Effect.fn("TelegramBot.onMessage")(function* (
      update: Update,
      message: Message,
    ) {
      if (message.chat.type !== "private" || message.from === undefined) return;
      if (config.userId === "") {
        return yield* send(message.chat.id, {
          text: `Your Telegram ID is ${message.from.id}. If this is your bot, enter the ID in Achilles: Settings → General → Telegram bot.`,
        });
      }
      if (String(message.from.id) !== config.userId) return;
      const text = message.text?.trim() ?? "";
      if (text === "") return yield* send(config.userId, { text: "I can read only text." });

      const [, command, rest = ""] = /^\/(start|new|help)\b\s*([^]*)$/.exec(text) ?? [];
      if (command === "help" || (command === "start" && rest === "")) {
        return yield* send(config.userId, { text: HELP });
      }
      if (command === "new") {
        current = null;
        return yield* rest === ""
          ? send(config.userId, { text: "Your next message starts a new chat." })
          : startChat(update, rest);
      }
      const target =
        command === "start"
          ? ThreadId.make(rest)
          : linkedThreadId(message.reply_to_message?.entities);
      if (target !== null) {
        const shell = yield* openShell(target);
        if (shell === null) {
          return yield* send(config.userId, { text: "That chat is archived or deleted." });
        }
        return yield* command === "start"
          ? send(config.userId, {
              text: "Reply to this message to write to the chat.",
              thread: { icon: "💬", shell },
            })
          : writeToChat(update, message, shell, text);
      }
      const open = current === null ? null : yield* openShell(current);
      return yield* open === null
        ? startChat(update, text)
        : writeToChat(update, message, open, text);
    });

    const onButton = Effect.fn("TelegramBot.onButton")(function* (
      update: Update,
      query: NonNullable<Update["callback_query"]>,
    ) {
      if (config.userId === "" || String(query.from.id) !== config.userId) return;
      const threadId = linkedThreadId(query.message?.entities);
      const [key, index] = query.data?.split(":") ?? [];
      const question =
        threadId === null ? null : yield* pendingQuestion(threadId, (id) => requestKey(id) === key);
      const asked = question?.questions[0];
      const option = asked?.options[Number(index)];
      const answer = (text: string) =>
        call("answerCallbackQuery", { callback_query_id: query.id, text }, Schema.Unknown).pipe(
          Effect.ignore,
        );
      if (threadId === null || !question || !asked || !option) {
        return yield* answer("This question is no longer open.");
      }
      yield* threads.dispatch({
        type: "runtime-request.respond",
        commandId: idsFor(update).commandId,
        threadId,
        requestId: question.requestId,
        answers: { [asked.id]: optionValue(option) },
      });
      yield* answer("Sent");
      yield* call(
        "editMessageReplyMarkup",
        {
          chat_id: query.message?.chat.id,
          message_id: query.message?.message_id,
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: `✅ ${option.label.slice(0, 60)}`.toWellFormed(),
                  callback_data: query.data,
                },
              ],
            ],
          },
        },
        Schema.Unknown,
      ).pipe(Effect.ignore);
    });

    const onUpdate = Effect.fn("TelegramBot.onUpdate")(
      function* (update: Update) {
        if (update.message !== undefined) yield* onMessage(update, update.message);
        if (update.callback_query !== undefined) yield* onButton(update, update.callback_query);
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("handling a Telegram message failed", { cause }).pipe(
          Effect.andThen(
            config.userId === ""
              ? Effect.void
              : send(config.userId, {
                  text: "That did not work. Check the chat in Achilles.",
                }).pipe(Effect.ignore),
          ),
        ),
      ),
    );

    let offset: number | undefined;
    const poll = Effect.gen(function* () {
      const updates = yield* call(
        "getUpdates",
        { offset, timeout: POLL_SECONDS, allowed_updates: ["message", "callback_query"] },
        Schema.Array(Update),
      );
      for (const update of updates) {
        yield* onUpdate(update);
        offset = update.update_id + 1;
      }
    }).pipe(
      Effect.tapError((error) => Effect.logWarning(error.message)),
      Effect.retry(backoff),
      Effect.orDie,
      Effect.forever,
    );
    if (config.userId === "") return yield* poll;

    const milestones = yield* hub.subscribe({
      types: ["thread.run_settled", "thread.needs_input"],
    });
    if (config.greet) {
      yield* send(config.userId, { text: `Connected.\n\n${HELP}` }).pipe(
        // Telegram refuses a first message to someone who never wrote to the bot.
        Effect.catch((error) => Effect.logWarning(error.message)),
      );
    }
    const notifications = Stream.runForEach(milestones, (event) =>
      notify(event).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("sending a Telegram notification failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
    );
    return yield* Effect.andThen(
      Effect.all([notifications, poll], { concurrency: "unbounded", discard: true }),
      Effect.never,
    );
  }, Effect.scoped);

  return TelegramBot.of({ run });
});

/** Follows the settings: a change replaces the running bot, an empty token stops it. */
const follow = Effect.gen(function* () {
  const bot = yield* TelegramBot;
  const settings = yield* ServerSettings.ServerSettingsService;
  const changes = yield* settings.subscribeChanges;
  const initial = yield* settings.getSettings.pipe(Effect.option);
  let first = true;
  yield* Stream.concat(Stream.fromIterable(Option.toArray(initial)), changes).pipe(
    Stream.map(({ telegramBot }) => telegramBot),
    Stream.changesWith((a, b) => a.botToken === b.botToken && a.userId === b.userId),
    Stream.switchMap(({ botToken, userId }) => {
      const greet = !first;
      first = false;
      return botToken === ""
        ? Stream.empty
        : Stream.fromEffect(bot.run({ botToken, userId, greet }));
    }),
    Stream.runDrain,
  );
}).pipe(Effect.scoped);

export const layer = Layer.effectDiscard(forkParked(follow)).pipe(
  Layer.provide(Layer.effect(TelegramBot, make)),
);
