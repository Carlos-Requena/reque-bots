import { MAX_HANDOFF_DEPTH, type BotProfile } from "@requena-bots/shared";

type MentionableBot = Pick<BotProfile, "id" | "name">;

const WORD_CHAR_RE = /[\p{L}\p{N}_-]/u;

function isBoundary(text: string, index: number): boolean {
  const next = text.charAt(index);
  if (next === "." || next === "@") {
    return !WORD_CHAR_RE.test(text.charAt(index + 1));
  }
  return !WORD_CHAR_RE.test(next);
}

/**
 * Returns the bots that a text mentions as `@<id>` or `@<name>`, ignoring case, in text order and
 * with repeats. The longest label wins, then an id over a name. Mentions of anyone else are
 * ignored, and so is an `@` inside a word, such as an email address.
 */
export function findMentions(text: string, bots: readonly MentionableBot[]): readonly string[] {
  const labels = [
    ...bots.map(({ id }) => ({ label: id, botId: id })),
    ...bots.map(({ id, name }) => ({ label: name, botId: id }))
  ].toSorted((a, b) => b.label.length - a.label.length);
  const mentions: string[] = [];
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (at > 0 && WORD_CHAR_RE.test(text.charAt(at - 1))) {
      continue;
    }
    const match = labels.find(({ label }) => {
      const end = at + 1 + label.length;
      return (
        text.slice(at + 1, end).toLowerCase() === label.toLowerCase() && isBoundary(text, end)
      );
    });
    if (match !== undefined) {
      mentions.push(match.botId);
    }
  }
  return mentions;
}

/** What a paused turn keeps of its chain: who spoke, in order, and whom the user mentioned. */
export interface HandoffSnapshot {
  readonly spokenBotIds: string[];
  readonly mentions: string[];
}

/**
 * Who may still speak after one user message. Each bot speaks once, or as many times as the user
 * mentioned it, so a chain of handoffs always ends, even before it reaches the depth limit.
 * `resolve` splits the other bots that a reply mentions into the next speaker and the refused ones.
 * `snapshot` and the `spokenBotIds` of the constructor carry a chain across a paused turn.
 */
export class HandoffChain {
  private readonly spoken = new Map<string, number>();
  private readonly order: string[] = [];

  constructor(
    private readonly bots: readonly MentionableBot[],
    private readonly userMentions: readonly string[],
    spokenBotIds: readonly string[] = []
  ) {
    for (const botId of spokenBotIds) {
      this.recordTurn(botId);
    }
  }

  snapshot(): HandoffSnapshot {
    const counts = new Map<string, number>();
    const mentions = this.userMentions.filter((botId) => {
      const count = (counts.get(botId) ?? 0) + 1;
      counts.set(botId, count);
      return count <= MAX_HANDOFF_DEPTH + 1;
    });
    return { spokenBotIds: [...this.order], mentions };
  }

  private canSpeak(botId: string): boolean {
    const allowed = Math.max(1, this.userMentions.filter((id) => id === botId).length);
    return (this.spoken.get(botId) ?? 0) < allowed;
  }

  recordTurn(botId: string): void {
    this.spoken.set(botId, (this.spoken.get(botId) ?? 0) + 1);
    this.order.push(botId);
  }

  resolve(
    fromBotId: string,
    reply: string
  ): { readonly target: string | undefined; readonly refused: readonly string[] } {
    const mentioned = [...new Set(findMentions(reply, this.bots))].filter((id) => id !== fromBotId);
    return {
      target: mentioned.find((id) => this.canSpeak(id)),
      refused: mentioned.filter((id) => !this.canSpeak(id))
    };
  }
}
