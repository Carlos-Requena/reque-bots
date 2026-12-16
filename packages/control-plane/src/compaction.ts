import type { BotProfile, MessageRecord, SessionRecord } from "@requena-bots/shared";
import { BYTES_PER_TOKEN, estimateTokens, truncateUtf8 } from "./text.js";

export interface CompactionInput {
  readonly session: SessionRecord;
  readonly bot: BotProfile;
  readonly messages: readonly MessageRecord[];
  readonly previousSummary: string | null;
  readonly maxSummaryTokens: number;
}

/** Optional summarizer. Its output is cut to `maxSummaryTokens`; failures use the built-in summary. */
export type ConversationCompactor = (input: CompactionInput) => Promise<string>;

const RECENT_WINDOW_RATIO = 0.25;
const MAX_SUMMARY_TOKENS = 4_000;
const MIN_SUMMARY_TOKENS = 64;
const EXCERPT_BYTES = 320;

export function recentWindowTokens(bot: BotProfile): number {
  return Math.floor(bot.compaction.autoCompactAtTokens * RECENT_WINDOW_RATIO);
}

export function summaryBudget(replacedTokens: number): number {
  return Math.min(MAX_SUMMARY_TOKENS, Math.max(MIN_SUMMARY_TOKENS, Math.floor(replacedTokens / 2)));
}

/**
 * Splits the active window into messages to summarize and messages to keep: the newest contiguous
 * run within `keepTokens`, plus the protected message wherever it sits.
 */
export function splitActiveWindow(
  messages: readonly MessageRecord[],
  keepTokens: number,
  protectedMessageId?: string
): { readonly trimmed: readonly MessageRecord[]; readonly kept: readonly MessageRecord[] } {
  let used = 0;
  let isRunOpen = true;
  const trimmed: MessageRecord[] = [];
  const kept: MessageRecord[] = [];
  for (const message of messages.toReversed()) {
    const isProtected = message.id === protectedMessageId;
    isRunOpen &&= isProtected || used + message.estimatedTokens <= keepTokens;
    used += message.estimatedTokens;
    (isProtected || isRunOpen ? kept : trimmed).unshift(message);
  }
  return { trimmed, kept };
}

function excerptLine(message: MessageRecord): string {
  const speaker = message.authorBotId ?? message.role;
  const excerpt = truncateUtf8(message.content.replace(/\s+/g, " ").trim(), EXCERPT_BYTES);
  return `- ${speaker}: ${excerpt}`;
}

/** Builds the same structured summary for the same input, newest excerpts winning when space runs out. */
export function buildDeterministicSummary(input: CompactionInput): string {
  const { messages, previousSummary, maxSummaryTokens } = input;
  const header = `Summary of ${messages.length} earlier messages`;
  const first = messages[0];
  const last = messages.at(-1);
  const period =
    first === undefined || last === undefined
      ? ""
      : ` (${first.createdAtIso} to ${last.createdAtIso})`;
  const earlier =
    previousSummary === null
      ? []
      : [
          "Earlier context:",
          truncateUtf8(previousSummary, Math.floor((maxSummaryTokens * BYTES_PER_TOKEN) / 3))
        ];

  let remaining =
    maxSummaryTokens - estimateTokens([`${header}${period}:`, ...earlier, ""].join("\n")) - 12;
  const lines: string[] = [];
  for (const message of messages.toReversed()) {
    const line = excerptLine(message);
    const cost = estimateTokens(`${line}\n`);
    if (cost > remaining) {
      break;
    }
    remaining -= cost;
    lines.unshift(line);
  }
  const omitted = messages.length - lines.length;
  return [
    `${header}${period}:`,
    ...earlier,
    ...(omitted === 0 ? [] : [`(${omitted} oldest messages without excerpt)`]),
    ...lines
  ].join("\n");
}

export async function summarizeConversation(
  input: CompactionInput,
  compactor: ConversationCompactor | undefined
): Promise<{ readonly summary: string; readonly source: "hook" | "deterministic" }> {
  const custom = await compactor?.(input).catch(() => "");
  const source = custom === undefined || custom.trim().length === 0 ? "deterministic" : "hook";
  const summary =
    source === "hook" && custom !== undefined ? custom.trim() : buildDeterministicSummary(input);
  return { summary: truncateUtf8(summary, input.maxSummaryTokens * BYTES_PER_TOKEN), source };
}
