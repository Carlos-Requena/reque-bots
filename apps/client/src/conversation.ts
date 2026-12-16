import {
  DEFAULT_OWNER_USER,
  type BotVisualMood,
  type DaemonSseEvent,
  type MessageRecord,
  type PendingApprovalRecord,
  type SessionRecord
} from "@requena-bots/shared";
import { initialTokens, research } from "./preview.js";

export interface Conversation {
  session: SessionRecord;
  messages: MessageRecord[];
  mood: BotVisualMood;
  delta: string;
  status: string;
  notice: string;
  error: string;
}

export function conversation(session: SessionRecord, messages: MessageRecord[] = []): Conversation {
  return { session, messages, mood: "idle", delta: "", status: "", notice: "", error: "" };
}

export function applyEvent(current: Conversation, event: DaemonSseEvent): Conversation {
  const { session, messages } = current;
  switch (event.type) {
    case "turn_started":
      return {
        ...conversation({ ...session, activeTokens: event.activeTokens }, [...messages, event.userMessage]),
        mood: "thinking"
      };
    case "status":
      return { ...current, mood: "working", status: event.message };
    case "text_delta":
      return { ...current, mood: "working", delta: current.delta + event.text };
    case "compaction_triggered":
      return {
        ...current,
        session: { ...session, activeTokens: event.tokensAfter, compactionCount: event.compactionCount },
        notice:
          (current.notice ? current.notice + " · " : "") +
          "Context compacted · " +
          event.tokensBefore.toLocaleString() +
          " → " +
          event.tokensAfter.toLocaleString() +
          " tokens"
      };
    case "approval_required":
      return { ...current, mood: "waiting_approval" };
    case "turn_completed":
      return {
        ...current,
        session: { ...session, activeTokens: event.activeTokens, updatedAtIso: event.message.createdAtIso },
        messages: [...messages, event.message],
        delta: "",
        status: "",
        mood: "happy"
      };
    case "error":
      return {
        ...current,
        mood: "error",
        status: "",
        delta: "",
        error: event.message + " Check your provider in Settings and try again."
      };
  }
}

export function localSession(botId: string, title: string): SessionRecord {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    botIds: [botId],
    title,
    isGroupChat: false,
    activeTokens: 0,
    compactionCount: 0,
    compactedSummary: null,
    createdAtIso: now,
    updatedAtIso: now
  };
}

export function localMessage(sessionId: string, content: string, authorBotId?: string): MessageRecord {
  const id = crypto.randomUUID();
  return {
    sessionId,
    id,
    turnId: id,
    content,
    createdAtIso: new Date().toISOString(),
    estimatedTokens: Math.ceil(content.length / 4),
    role: authorBotId ? "assistant" : "user",
    authorBotId
  };
}

export function sampleConversation() {
  const session = { ...localSession(research.id, research.name), activeTokens: initialTokens };
  const reply = (content: string) => localMessage(session.id, content, research.id);
  const ask = (content: string) => localMessage(session.id, content);
  const messages = [
    ask("How did the launch go?"),
    reply("I reviewed the first 42 replies. @Copy Bot is working on a short update for the team."),
    ask("What are people asking about?"),
    reply(
      "Mostly battery life and shipping dates. Three reviewers asked for a comparison with last year’s model."
    ),
    reply("Want a one-page recap with the most common questions?"),
    ask("Yes, send it to me first."),
    reply("The launch brief is ready. I put the top questions and a summary on the first page.")
  ];
  const approval: PendingApprovalRecord = {
    id: "sample",
    sessionId: session.id,
    turnId: "sample-turn",
    toolCallId: "sample-tool",
    decisionId: "sample-decision",
    botId: research.id,
    actionKey: "files.write",
    parameters: { path: "./launch.md" },
    readOnlyHint: false,
    originatingUser: DEFAULT_OWNER_USER,
    isBackgroundRoutine: false,
    isProactiveBackground: false,
    isGroupChat: false,
    status: "pending",
    reason: "Save the launch brief",
    createdAtIso: session.createdAtIso
  };
  return { thread: conversation(session, messages), approval };
}
