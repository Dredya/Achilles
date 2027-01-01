import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts";

const COMPUTER_USE = "computer[ _-]use";
const OPENERS = [
  "please",
  "ok",
  "okay",
  "yes",
  "hey",
  "now",
  "then",
  "just",
  "go ahead and",
  "(?:can|could|would|will) you",
  "I (?:want|need) you to",
  "I(?:'d| would) like you to",
].join("|");

/** A sentence that opens with "use computer use", followed by its end or the task. */
const REQUEST = new RegExp(
  `(?:^|[.!?]\\s+)(?:(?:${OPENERS}),?\\s+)*use (?:the |your )?${COMPUTER_USE}(?: tool)?` +
    "(?=\\s*(?:[.!,:;]|$)|\\s+(?:to|and|on|for|in|with|now|please|again|then)\\b)",
  "i",
);

/** Refuses control, or asks to check the actions. Either one keeps the host panel's prompts. */
const DECLINE = new RegExp(
  `\\b(?:don't|do not|never|not|stop|avoid|without)\\b[^.!?\\n]{0,80}\\b${COMPUTER_USE}\\b` +
    "|(?<!\\b(?:without|don't|do not|never|no need to) )\\bask(?:ing)? (?:me|first|before)\\b" +
    "|\\b(?:let me|I'll|I will|I want to) (?:approve|review|confirm)\\b" +
    "|(?<!\\b(?:without|don't|do not|never|no need to) )\\b(?:review|approve|confirm)(?:ing)? (?:each|every)\\b" +
    "|\\b(?:with|after|need|require|wait for|get) my (?:approval|permission|confirmation|review|ok)\\b",
  "i",
);

const normalize = (text: string) => text.replaceAll("’", "'");

/** Only the opening line counts: pasted text, quotes and code below it are not the user's request. */
const requestLine = (text: string) => {
  const line = text.trimStart().split("\n", 1)[0]!.slice(0, 2_000);
  if (line.startsWith(">")) return "";
  return line
    .replace(new RegExp(`\`(${COMPUTER_USE})\``, "gi"), "$1")
    .replace(/`[^`]*(?:`|$)/g, "code")
    .replace(/\[[^\]]*\]\([^)]*\)/g, "link")
    .replace(/["“][^"”]*(?:["”]|$)/g, "quote")
    .replace(/(^|\s)'[^']*'/g, "$1quote")
    .replace(/\b(e\.g|i\.e)\./gi, "eg");
};

/** Whether the person typed this in the chat, rather than an agent, guest, schedule or the server. */
const isTypedByUser = (message: OrchestrationV2ConversationMessage) =>
  message.role === "user" &&
  message.createdBy === "user" &&
  (message.creationSource === "web" || message.creationSource === "mobile") &&
  message.context?.guest === undefined &&
  message.scheduledTaskId === undefined &&
  message.senderThreadId === undefined &&
  message.linkedSender === undefined &&
  message.notification === undefined &&
  message.delegatedCompletion === undefined;

/**
 * Whether the user's own words in this turn ask the agent to use Computer Use. The newest message
 * that asks or declines decides. A miss only means the host panel prompts as usual.
 */
export const requestsDesktop = (messages: ReadonlyArray<OrchestrationV2ConversationMessage>) => {
  for (const message of messages.filter(isTypedByUser).toReversed()) {
    const text = normalize(message.text);
    if (DECLINE.test(text)) return false;
    if (REQUEST.test(requestLine(text))) return true;
  }
  return false;
};
