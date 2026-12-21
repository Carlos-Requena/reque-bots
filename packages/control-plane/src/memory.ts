import {
  AccountMemoryKeySchema,
  CreateBotMemoryRequestSchema,
  CreateMemoryProposalRequestSchema,
  DistillMemoryRequestSchema,
  MAX_MEMORY_CONTENT_CHARS,
  MemorySearchRequestSchema,
  PatchBotMemoryRequestSchema,
  PutAccountMemoryRequestSchema,
  type AccountMemoryFact,
  type BotMemoryEntry,
  type CreateBotMemoryRequest,
  type CreateMemoryProposalRequest,
  type DistillMemoryRequest,
  type DistillMemoryResult,
  type MemoryProposalRecord,
  type MemoryProposalStatus,
  type MemorySearchRequest,
  type MemorySearchResult,
  type PatchBotMemoryRequest,
  type PutAccountMemoryRequest
} from "@requena-bots/shared";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import type { NotificationCenter } from "./notifications.js";
import { redactSecrets } from "./observability.js";
import { cutChars } from "./text.js";

const MAX_QUERY_TERMS = 16;
const QUERY_TERM_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const QUERY_OPERATORS: ReadonlySet<string> = new Set(["AND", "OR", "NOT", "NEAR"]);

export interface LivingMemoryDeps {
  readonly context: GovernanceContext;
  readonly notifications: NotificationCenter;
  readonly assertBot: (botId: string) => void;
}

/**
 * Turns any text into an FTS5 query that cannot fail to parse: each word becomes a quoted prefix, and
 * all of them must match. Punctuation and uppercase operators are dropped. Without a word, there is no
 * query.
 */
export function toMemoryQuery(text: string): string | undefined {
  const terms = (text.normalize("NFC").match(QUERY_TERM_RE) ?? [])
    .filter((term) => !QUERY_OPERATORS.has(term))
    .slice(0, MAX_QUERY_TERMS);
  return terms.length === 0 ? undefined : terms.map((term) => `"${term}"*`).join(" AND ");
}

function toConciseNote(content: string): string {
  return cutChars(redactSecrets(content).replace(/\s+/g, " ").trim(), MAX_MEMORY_CONTENT_CHARS);
}

function noteKey(content: string): string {
  return toConciseNote(content)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[-*•\s]+|[\s.,;:!¡]+$/gu, "");
}

/**
 * What the assistant remembers: account facts, and per-bot entries in a `daily` and a `long_term`
 * layer. SQLite triggers keep the full-text index in step with every write.
 *
 * - `search` covers the account facts and the entries that are valid now. With a `botId`, it leaves out
 *   the entries of the other bots.
 * - A proposal is remembered only once the owner accepts it, and can be resolved once.
 * - `distill` is deterministic and calls no model. It scrubs the valid daily notes of a bot, drops
 *   repeated and already known ones, and turns up to `maxEntries` into long-term entries or proposals.
 *   The notes that it used expire, and the rest wait for the next check-in. Everything happens in one
 *   transaction. Without a daily note it changes and notifies nothing.
 */
export class LivingMemory {
  constructor(private readonly deps: LivingMemoryDeps) {}

  putAccountFact(key: string, input: PutAccountMemoryRequest): AccountMemoryFact {
    const { value } = parseInput(PutAccountMemoryRequestSchema, input);
    const fact: AccountMemoryFact = {
      key: parseInput(AccountMemoryKeySchema, key),
      value,
      updatedAtIso: this.nowIso()
    };
    return this.store.transaction(() => {
      this.store.upsertAccountFact(fact);
      this.audit(`Saved account fact '${fact.key}'.`);
      return fact;
    });
  }

  deleteAccountFact(key: string): void {
    this.store.transaction(() => {
      if (!this.store.deleteAccountFact(key)) {
        throw new ControlPlaneError("not_found", `Unknown account fact: ${key}`);
      }
      this.audit(`Deleted account fact '${key}'.`);
    });
  }

  addBotMemory(botId: string, input: CreateBotMemoryRequest): BotMemoryEntry {
    const request = parseInput(CreateBotMemoryRequestSchema, input);
    this.deps.assertBot(botId);
    const createdAtIso = this.nowIso();
    const entry: BotMemoryEntry = {
      id: newId("memory"),
      botId,
      category: request.category,
      layer: request.layer ?? "long_term",
      content: request.content,
      validFromIso: request.validFromIso ?? createdAtIso,
      validUntilIso: request.validUntilIso,
      createdAtIso
    };
    this.assertValidity(entry);
    return this.store.transaction(() => {
      this.store.insertBotMemory(entry);
      this.audit(`Added ${entry.category} memory to bot '${botId}'.`);
      return entry;
    });
  }

  updateBotMemory(botId: string, id: string, input: PatchBotMemoryRequest): BotMemoryEntry {
    const patch = parseInput(PatchBotMemoryRequestSchema, input);
    return this.store.transaction(() => {
      const { validUntilIso: currentEnd, ...current } = this.requireBotMemory(botId, id);
      const validUntilIso =
        patch.validUntilIso === undefined ? currentEnd : (patch.validUntilIso ?? undefined);
      const next: BotMemoryEntry = {
        ...current,
        content: patch.content ?? current.content,
        category: patch.category ?? current.category,
        layer: patch.layer ?? current.layer,
        ...(validUntilIso === undefined ? {} : { validUntilIso })
      };
      if (patch.validUntilIso !== undefined) {
        this.assertValidity(next);
      }
      this.store.updateBotMemory(next);
      this.audit(`Updated memory '${id}' of bot '${botId}': ${Object.keys(patch).join(", ")}.`);
      return next;
    });
  }

  deleteBotMemory(botId: string, id: string): void {
    this.store.transaction(() => {
      this.requireBotMemory(botId, id);
      this.store.deleteBotMemory(id);
      this.audit(`Deleted memory '${id}' of bot '${botId}'.`);
    });
  }

  search(input: MemorySearchRequest): readonly MemorySearchResult[] {
    const { query, botId, limit } = parseInput(MemorySearchRequestSchema, input);
    if (botId !== undefined) {
      this.deps.assertBot(botId);
    }
    const match = toMemoryQuery(query);
    return match === undefined
      ? []
      : this.store.searchMemory(match, { botId, atIso: this.nowIso(), limit });
  }

  listProposals(status?: MemoryProposalStatus): readonly MemoryProposalRecord[] {
    return this.store.listMemoryProposals(status);
  }

  propose(input: CreateMemoryProposalRequest): MemoryProposalRecord {
    const request = parseInput(CreateMemoryProposalRequestSchema, input);
    if (request.botId !== undefined) {
      this.deps.assertBot(request.botId);
    }
    return this.store.transaction(() => {
      const proposal = this.insertProposal({
        ...request,
        content: cutChars(redactSecrets(request.content), MAX_MEMORY_CONTENT_CHARS)
      });
      this.deps.notifications.publish({
        kind: "memory_proposal",
        title: "Something to remember?",
        body: proposal.content,
        ...(proposal.botId === undefined ? {} : { botId: proposal.botId }),
        ...(proposal.sourceSessionId === undefined ? {} : { sessionId: proposal.sourceSessionId })
      });
      this.audit(`Memory proposal '${proposal.id}' awaits the owner.`);
      return proposal;
    });
  }

  accept(id: string): MemoryProposalRecord {
    return this.store.transaction(() => {
      const accepted = this.resolve(id, "accepted");
      const { botId, key, category, layer, content } = accepted;
      if (key !== undefined) {
        this.putAccountFact(key, { value: content });
      } else if (botId !== undefined) {
        this.addBotMemory(botId, { category, layer, content });
      }
      return accepted;
    });
  }

  dismiss(id: string): MemoryProposalRecord {
    return this.store.transaction(() => this.resolve(id, "dismissed"));
  }

  distill(input: DistillMemoryRequest): DistillMemoryResult {
    const { botId, mode, maxEntries } = parseInput(DistillMemoryRequestSchema, input);
    this.deps.assertBot(botId);
    return this.store.transaction(() => {
      const nowIso = this.nowIso();
      const valid = this.store.listBotMemoryValidAt(botId, nowIso);
      const known = new Set([
        ...valid.filter(({ layer }) => layer !== "daily"),
        ...this.listProposals("pending").filter((proposal) => proposal.botId === botId)
      ].map(({ content }) => noteKey(content)));
      const fresh = new Map<string, Pick<BotMemoryEntry, "category" | "content">>();
      const used: BotMemoryEntry[] = [];
      for (const note of valid.filter(({ layer }) => layer === "daily")) {
        const key = noteKey(note.content);
        const isRepeated = known.has(key) || fresh.has(key);
        if (!isRepeated && fresh.size >= maxEntries) {
          continue;
        }
        if (!isRepeated) {
          fresh.set(key, { category: note.category, content: toConciseNote(note.content) });
        }
        used.push(note);
      }
      if (used.length === 0) {
        return {
          botId,
          distilledDailyCount: 0,
          createdMemoryIds: [],
          createdProposalIds: [],
          summary: "There are no daily notes to distill."
        };
      }

      const entries = [...fresh.values()];
      const createdMemoryIds =
        mode === "commit" ? entries.map((entry) => this.addBotMemory(botId, entry).id) : [];
      const createdProposalIds =
        mode === "propose"
          ? entries.map(
              (entry) =>
                this.insertProposal({ scope: "bot", botId, layer: "long_term", ...entry }).id
            )
          : [];
      for (const note of used) {
        this.store.updateBotMemory({ ...note, validUntilIso: nowIso });
      }
      const outcome = mode === "commit" ? "long-term memories" : "proposals to review";
      const summary = `Distilled ${used.length} daily notes into ${entries.length} ${outcome}.`;
      const { id: notificationId } = this.deps.notifications.publish({
        kind: "evening_checkin",
        title: "Evening check-in",
        body: [summary, ...entries.map(({ content }) => `- ${content}`)].join("\n"),
        botId
      });
      this.audit(`Evening check-in of bot '${botId}': ${summary}`);
      return {
        botId,
        distilledDailyCount: used.length,
        createdMemoryIds,
        createdProposalIds,
        summary,
        notificationId
      };
    });
  }

  private get store(): GovernanceContext["store"] {
    return this.deps.context.store;
  }

  private insertProposal(
    input: Omit<MemoryProposalRecord, "id" | "status" | "createdAtIso" | "resolvedAtIso">
  ): MemoryProposalRecord {
    const proposal: MemoryProposalRecord = {
      ...input,
      id: newId("proposal"),
      status: "pending",
      createdAtIso: this.nowIso()
    };
    this.store.insertMemoryProposal(proposal);
    return proposal;
  }

  private resolve(id: string, status: "accepted" | "dismissed"): MemoryProposalRecord {
    const proposal = this.store.getMemoryProposal(id);
    if (proposal === undefined) {
      throw new ControlPlaneError("not_found", `Unknown memory proposal: ${id}`);
    }
    const resolvedAtIso = this.nowIso();
    if (!this.store.resolveMemoryProposal(id, status, resolvedAtIso)) {
      throw new ControlPlaneError("conflict", `Memory proposal '${id}' is already ${proposal.status}.`);
    }
    this.audit(`Memory proposal '${id}' was ${status}.`);
    return { ...proposal, status, resolvedAtIso };
  }

  private requireBotMemory(botId: string, id: string): BotMemoryEntry {
    const entry = this.store.getBotMemory(id);
    if (entry?.botId !== botId) {
      throw new ControlPlaneError("not_found", `Bot '${botId}' has no memory '${id}'.`);
    }
    return entry;
  }

  private assertValidity({ validFromIso, validUntilIso }: BotMemoryEntry): void {
    if (validUntilIso !== undefined && validUntilIso <= validFromIso) {
      throw new ControlPlaneError("invalid", "validUntilIso must be later than validFromIso.");
    }
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private audit(summary: string): void {
    this.deps.context.audit("memory_change", controlPlaneCorrelation(), summary);
  }
}
