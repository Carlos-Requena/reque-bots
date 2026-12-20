import {
  DEFAULT_OWNER_USER,
  CreateSessionRequestSchema,
  type BotHandoffEvent,
  type BotVisualMood,
  type ChatStreamEvent,
  type MessageRecord,
  type PendingApprovalRecord,
  type ToolResultEvent,
  type ToolApprovalRequiredEvent,
  type SessionRecord
} from "@requena-bots/shared";
import { initialTokens, research } from "./preview.js";

export interface Conversation {
  session: SessionRecord;
  usage?: { input: number; output: number };
  messages: (MessageRecord & { handoff?: BotHandoffEvent | undefined; result?: ToolResultEvent })[];
  requests: Map<string, ToolApprovalRequiredEvent>;
  speaker?: string | undefined;
  mood: BotVisualMood;
  delta: string;
  status: string;
  notice: string;
  error: string;
}

export function conversation(session: SessionRecord, messages: MessageRecord[] = []): Conversation {
  return {
    session,
    messages,
    requests: new Map(),
    speaker: messages.findLast((m) => m.role === "assistant")?.authorBotId,
    mood: "idle",
    delta: "",
    status: "",
    notice: "",
    error: ""
  };
}

export function applyEvent(current: Conversation, event: ChatStreamEvent): Conversation {
  const { session, messages } = current;
  switch (event.type) {
    case "bot_handoff":
      return {
        ...current,
        speaker: event.toBotId,
        mood: "thinking",
        messages: [
          ...messages,
          {
            id: "handoff-" + event.turnId,
            turnId: event.turnId,
            sessionId: session.id,
            role: "handoff",
            authorBotId: event.fromBotId,
            content: event.fromBotId + " → " + event.toBotId,
            createdAtIso: session.updatedAtIso,
            estimatedTokens: 0,
            handoff: event
          }
        ]
      };
    case "turn_started": {
      const handoff = current.mood === "thinking" ? messages.at(-1)?.handoff : undefined;
      const transcript = handoff
        ? [
            ...messages.slice(0, -1),
            {
              ...event.userMessage,
              role: "handoff" as const,
              authorBotId: handoff.fromBotId,
              handoff,
              id: event.userMessage.role === "handoff" ? event.userMessage.id : "handoff-" + handoff.turnId
            }
          ]
        : [...messages, event.userMessage];
      return {
        ...current,
        session: { ...session, activeTokens: event.activeTokens },
        messages: transcript,
        status: "",
        error: "",
        delta: "",
        speaker: event.botId,
        notice: handoff ? current.notice : "",
        mood: "thinking"
      };
    }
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
    case "tool_result":
      return {
        ...current,
        messages: [...messages, { ...event.message, result: event }],
        mood: "working",
        status: "Reviewing tool output",
        delta: ""
      };
    case "tool_approval_required":
      return {
        ...current,
        requests: new Map(current.requests).set(event.approval.id, event),
        mood: "waiting_approval",
        delta: "",
        status: ""
      };
    case "approval_required":
      return { ...current, mood: "waiting_approval" };
    case "turn_completed":
      return {
        ...current,
        usage: { input: event.providerInputTokens, output: event.providerOutputTokens },
        session: { ...session, activeTokens: event.activeTokens, updatedAtIso: event.message.createdAtIso },
        messages: [
          ...messages,
          { ...event.message, authorBotId: event.message.authorBotId ?? current.speaker }
        ],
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
        error:
          event.message +
          (event.code === "provider_error" ? " Check your provider in Settings and try again." : "")
      };
  }
}

export function localSession(botId: string, title: string): SessionRecord {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    botIds: [botId],
    sessionKind: "chat",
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

export function groupRequest(botIds: string[], title: string) {
  return CreateSessionRequestSchema.parse({ botIds, isGroupChat: true, title: title.trim() || undefined });
}

export function previewGroup() {
  const session = {
    ...localSession(research.id, "Launch room"),
    botIds: [research.id, "copy", "design"],
    isGroupChat: true
  };
  const last = localMessage(session.id, "Here’s the new headline. “A full day on one charge.”", "copy");
  return conversation(session, [
    localMessage(session.id, "What should we lead with?"),
    localMessage(
      session.id,
      "Battery life came up in 28 replies. @Copy Bot, can you take the headline?",
      research.id
    ),
    {
      ...localMessage(session.id, "@Copy Bot, Research Bot handed this conversation to you.", research.id),
      role: "handoff",
      turnId: last.turnId
    },
    last
  ]);
}
