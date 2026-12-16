import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import {
  AccountMemoryFactSchema,
  ActionRecordingEventSchema,
  ApprovalRuleSchema,
  AuditLogRecordSchema,
  BotMemoryEntrySchema,
  BotProfileSchema,
  CheckpointRecordSchema,
  MessageRecordSchema,
  PendingApprovalRecordSchema,
  SessionRecordSchema,
  TeamKnowledgeProposalSchema,
  type AccountMemoryFact,
  type ActionRecordingEvent,
  type ApprovalRule,
  type AuditLogRecord,
  type BotMemoryEntry,
  type BotProfile,
  type CheckpointRecord,
  type MessageRecord,
  type PendingApprovalRecord,
  type PendingApprovalStatus,
  type SessionRecord,
  type TeamKnowledgeProposal
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";

type Row = Record<string, SQLOutputValue>;

const INITIAL_SCHEMA_SQL = `
CREATE TABLE bots (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role_title TEXT NOT NULL,
  provider TEXT NOT NULL,
  model_hint TEXT,
  security_zone_id TEXT NOT NULL,
  appearance_json TEXT NOT NULL,
  auto_compact_at_tokens INTEGER NOT NULL CHECK (auto_compact_at_tokens BETWEEN 55000 AND 60000),
  proactivity_enabled INTEGER NOT NULL DEFAULT 0 CHECK (proactivity_enabled IN (0, 1))
) STRICT;

CREATE TABLE sessions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  bot_ids_json TEXT NOT NULL,
  is_group_chat INTEGER NOT NULL CHECK (is_group_chat IN (0, 1)),
  title TEXT NOT NULL,
  active_tokens INTEGER NOT NULL CHECK (active_tokens >= 0),
  compaction_count INTEGER NOT NULL CHECK (compaction_count >= 0),
  compacted_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_id TEXT NOT NULL,
  role TEXT NOT NULL,
  author_bot_id TEXT,
  content TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL,
  in_active_window INTEGER NOT NULL DEFAULT 1 CHECK (in_active_window IN (0, 1)),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX messages_by_session ON messages (session_id, in_active_window, seq);

CREATE TABLE account_memory (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE bot_memory (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_memory_by_bot ON bot_memory (bot_id, valid_from);

CREATE TABLE team_knowledge (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  proposed_by TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
) STRICT;

CREATE TABLE approval_rules (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  action_pattern TEXT NOT NULL,
  bound_skill_hash TEXT,
  locked_by_owner INTEGER NOT NULL CHECK (locked_by_owner IN (0, 1))
) STRICT;

CREATE TABLE approvals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  decision_id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  action_key TEXT NOT NULL,
  parameters_json TEXT NOT NULL,
  read_only_hint INTEGER NOT NULL CHECK (read_only_hint IN (0, 1)),
  is_group_chat INTEGER NOT NULL CHECK (is_group_chat IN (0, 1)),
  originating_user TEXT NOT NULL,
  is_background_routine INTEGER NOT NULL CHECK (is_background_routine IN (0, 1)),
  expires_at TEXT,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
) STRICT;
CREATE INDEX approvals_by_status ON approvals (status, expires_at);

CREATE TABLE checkpoints (
  turn_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  bot_id TEXT NOT NULL REFERENCES bots(id),
  status TEXT NOT NULL,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (turn_id, step_index, idempotency_key)
) STRICT;

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  timestamp TEXT NOT NULL,
  event_type TEXT NOT NULL,
  correlation_json TEXT NOT NULL,
  summary TEXT NOT NULL
) STRICT;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE TABLE action_recordings (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  timestamp TEXT NOT NULL,
  event_kind TEXT NOT NULL,
  correlation_json TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  shell_excerpt TEXT
) STRICT;
CREATE TRIGGER action_recordings_no_update BEFORE UPDATE ON action_recordings
BEGIN SELECT RAISE(ABORT, 'action_recordings is append-only'); END;
CREATE TRIGGER action_recordings_no_delete BEFORE DELETE ON action_recordings
BEGIN SELECT RAISE(ABORT, 'action_recordings is append-only'); END;
`;

const BINDING_SCHEMA_SQL = `
CREATE UNIQUE INDEX approvals_by_tool_call
  ON approvals (session_id, turn_id, bot_id, tool_call_id);
CREATE TRIGGER approvals_binding_is_immutable
BEFORE UPDATE OF session_id, turn_id, tool_call_id, bot_id, action_key, parameters_json,
  read_only_hint, originating_user ON approvals
BEGIN SELECT RAISE(ABORT, 'approval bindings are immutable'); END;

ALTER TABLE checkpoints ADD COLUMN action_descriptor TEXT;
ALTER TABLE checkpoints ADD COLUMN claim_owner TEXT;
CREATE UNIQUE INDEX checkpoints_by_step ON checkpoints (turn_id, step_index);
CREATE TRIGGER checkpoints_binding_is_immutable
BEFORE UPDATE OF session_id, bot_id, action_descriptor ON checkpoints
WHEN OLD.session_id IS NOT NEW.session_id OR OLD.bot_id IS NOT NEW.bot_id
  OR OLD.action_descriptor IS NOT NEW.action_descriptor
BEGIN SELECT RAISE(ABORT, 'checkpoint bindings are immutable'); END;
`;

const HARDEN_SCHEMA_SQL = `
ALTER TABLE approvals ADD COLUMN is_proactive_background INTEGER NOT NULL DEFAULT 0 CHECK (is_proactive_background IN (0, 1));
DROP TRIGGER IF EXISTS approvals_binding_is_immutable;
CREATE TRIGGER approvals_binding_is_immutable
BEFORE UPDATE OF session_id, turn_id, tool_call_id, bot_id, action_key, parameters_json,
  read_only_hint, originating_user, is_background_routine, is_proactive_background ON approvals
BEGIN SELECT RAISE(ABORT, 'approval bindings are immutable'); END;
`;

const MIGRATIONS: readonly string[] = [INITIAL_SCHEMA_SQL, BINDING_SCHEMA_SQL, HARDEN_SCHEMA_SQL];

function parseJson(value: SQLOutputValue | undefined): unknown {
  return JSON.parse(String(value));
}

function optional(value: SQLOutputValue | undefined): SQLOutputValue | undefined {
  return value === null ? undefined : value;
}

function toBot(row: Row): BotProfile {
  return BotProfileSchema.parse({
    id: row["id"],
    name: row["name"],
    roleTitle: row["role_title"],
    provider: row["provider"],
    modelHint: optional(row["model_hint"]),
    securityZoneId: row["security_zone_id"],
    appearance: parseJson(row["appearance_json"]),
    compaction: { autoCompactAtTokens: row["auto_compact_at_tokens"] },
    proactivity: { enabled: row["proactivity_enabled"] === 1 }
  });
}

function toSession(row: Row): SessionRecord {
  return SessionRecordSchema.parse({
    id: row["id"],
    botIds: parseJson(row["bot_ids_json"]),
    isGroupChat: row["is_group_chat"] === 1,
    title: row["title"],
    activeTokens: row["active_tokens"],
    compactionCount: row["compaction_count"],
    compactedSummary: row["compacted_summary"],
    createdAtIso: row["created_at"],
    updatedAtIso: row["updated_at"]
  });
}

function toMessage(row: Row): MessageRecord {
  return MessageRecordSchema.parse({
    id: row["id"],
    sessionId: row["session_id"],
    turnId: row["turn_id"],
    role: row["role"],
    authorBotId: optional(row["author_bot_id"]),
    content: row["content"],
    estimatedTokens: row["estimated_tokens"],
    createdAtIso: row["created_at"]
  });
}

function toAccountFact(row: Row): AccountMemoryFact {
  return AccountMemoryFactSchema.parse({
    key: row["key"],
    value: row["value"],
    updatedAtIso: row["updated_at"]
  });
}

function toBotMemory(row: Row): BotMemoryEntry {
  return BotMemoryEntrySchema.parse({
    id: row["id"],
    botId: row["bot_id"],
    category: row["category"],
    content: row["content"],
    validFromIso: row["valid_from"],
    validUntilIso: optional(row["valid_until"]),
    createdAtIso: row["created_at"]
  });
}

function toKnowledge(row: Row): TeamKnowledgeProposal {
  return TeamKnowledgeProposalSchema.parse({
    id: row["id"],
    botId: row["bot_id"],
    proposedBy: row["proposed_by"],
    content: row["content"],
    status: row["status"],
    createdAtIso: row["created_at"],
    reviewedAtIso: optional(row["reviewed_at"])
  });
}

function toRule(row: Row): ApprovalRule {
  const boundSkillHash = optional(row["bound_skill_hash"]);
  return ApprovalRuleSchema.parse({
    id: row["id"],
    kind: row["kind"],
    actionPattern: row["action_pattern"],
    ...(boundSkillHash === undefined ? {} : { boundSkillHash }),
    lockedByOwner: row["locked_by_owner"] === 1
  });
}

function toApproval(row: Row): PendingApprovalRecord {
  return PendingApprovalRecordSchema.parse({
    id: row["id"],
    decisionId: row["decision_id"],
    sessionId: row["session_id"],
    turnId: row["turn_id"],
    toolCallId: row["tool_call_id"],
    botId: row["bot_id"],
    actionKey: row["action_key"],
    parameters: parseJson(row["parameters_json"]),
    readOnlyHint: row["read_only_hint"] === 1,
    isGroupChat: row["is_group_chat"] === 1,
    originatingUser: row["originating_user"],
    isBackgroundRoutine: row["is_background_routine"] === 1,
    isProactiveBackground: row["is_proactive_background"] === 1,
    expiresAtIso: optional(row["expires_at"]),
    status: row["status"],
    reason: row["reason"],
    createdAtIso: row["created_at"],
    resolvedAtIso: optional(row["resolved_at"])
  });
}

function toCheckpoint(row: Row): CheckpointRecord {
  return CheckpointRecordSchema.parse({
    turnId: row["turn_id"],
    sessionId: row["session_id"],
    botId: row["bot_id"],
    stepIndex: row["step_index"],
    status: row["status"],
    idempotencyKey: row["idempotency_key"],
    stateJson: row["state_json"],
    updatedAtIso: row["updated_at"],
    actionDescriptor: optional(row["action_descriptor"]),
    claimOwner: optional(row["claim_owner"])
  });
}

function toAuditRecord(row: Row): AuditLogRecord {
  return AuditLogRecordSchema.parse({
    id: row["id"],
    timestampIso: row["timestamp"],
    eventType: row["event_type"],
    correlation: parseJson(row["correlation_json"]),
    summary: row["summary"]
  });
}

function toActionRecording(row: Row): ActionRecordingEvent {
  return ActionRecordingEventSchema.parse({
    id: row["id"],
    timestampIso: row["timestamp"],
    surface: "requena_bots",
    eventKind: row["event_kind"],
    correlation: parseJson(row["correlation_json"]),
    metadata: parseJson(row["metadata_json"]),
    sanitizedShellExcerpt: optional(row["shell_excerpt"])
  });
}

function flag(value: boolean): number {
  return value ? 1 : 0;
}

/**
 * Durable storage over `node:sqlite`. Every value is bound as a parameter, every row is validated
 * on read, and the audit and telemetry tables reject UPDATE and DELETE at the database level.
 * Several stores may share one file: token counts are always derived inside the write transaction.
 *
 * - `appendMessage` stores a message and adds its tokens to the session atomically.
 * - `applyCompaction` swaps messages for a summary and recounts the window. It returns undefined,
 *   without writing, if the window changed since `base` was read.
 */
export class SqliteStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
      if (!existsSync(databasePath)) {
        closeSync(openSync(databasePath, "a", 0o600));
      }
    }
    this.db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true, timeout: 5_000 });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    this.migrate();
  }

  private migrate(): void {
    this.transaction(() => {
      const version = Number(this.row("PRAGMA user_version")?.["user_version"]);
      if (version > MIGRATIONS.length) {
        throw new Error(
          `Database schema v${version} is newer than this build supports (v${MIGRATIONS.length}).`
        );
      }
      for (const migration of MIGRATIONS.slice(version)) {
        this.db.exec(migration);
      }
      this.db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
  }

  private row(sql: string, ...parameters: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...parameters);
  }

  private rows(sql: string, ...parameters: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...parameters);
  }

  private run(sql: string, ...parameters: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...parameters).changes);
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) {
      return work();
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec("ROLLBACK");
      }
      throw error;
    }
  }

  insertBot(bot: BotProfile): void {
    this.run(
      `INSERT INTO bots (id, name, role_title, provider, model_hint, security_zone_id,
         appearance_json, auto_compact_at_tokens, proactivity_enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      bot.id,
      bot.name,
      bot.roleTitle,
      bot.provider,
      bot.modelHint ?? null,
      bot.securityZoneId,
      JSON.stringify(bot.appearance),
      bot.compaction.autoCompactAtTokens,
      flag(bot.proactivity.enabled)
    );
  }

  updateBot(bot: BotProfile): void {
    this.run(
      `UPDATE bots SET role_title = ?, provider = ?, model_hint = ?, appearance_json = ?,
         auto_compact_at_tokens = ?, proactivity_enabled = ? WHERE id = ?`,
      bot.roleTitle,
      bot.provider,
      bot.modelHint ?? null,
      JSON.stringify(bot.appearance),
      bot.compaction.autoCompactAtTokens,
      flag(bot.proactivity.enabled),
      bot.id
    );
  }

  getBot(id: string): BotProfile | undefined {
    const row = this.row("SELECT * FROM bots WHERE id = ?", id);
    return row === undefined ? undefined : toBot(row);
  }

  listBots(): readonly BotProfile[] {
    return this.rows("SELECT * FROM bots ORDER BY seq").map(toBot);
  }

  insertSession(session: SessionRecord): void {
    this.run(
      `INSERT INTO sessions (id, bot_ids_json, is_group_chat, title, active_tokens,
         compaction_count, compacted_summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      session.id,
      JSON.stringify(session.botIds),
      flag(session.isGroupChat),
      session.title,
      session.activeTokens,
      session.compactionCount,
      session.compactedSummary,
      session.createdAtIso,
      session.updatedAtIso
    );
  }

  getSession(id: string): SessionRecord | undefined {
    const row = this.row("SELECT * FROM sessions WHERE id = ?", id);
    return row === undefined ? undefined : toSession(row);
  }

  listSessions(): readonly SessionRecord[] {
    return this.rows("SELECT * FROM sessions ORDER BY updated_at DESC, seq DESC").map(toSession);
  }

  appendMessage(message: MessageRecord): SessionRecord {
    return this.transaction(() => {
      this.run(
        `INSERT INTO messages (id, session_id, turn_id, role, author_bot_id, content,
           estimated_tokens, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        message.id,
        message.sessionId,
        message.turnId,
        message.role,
        message.authorBotId ?? null,
        message.content,
        message.estimatedTokens,
        message.createdAtIso
      );
      return this.updatedSession(
        `UPDATE sessions SET active_tokens = active_tokens + ?, updated_at = ?
         WHERE id = ? RETURNING *`,
        message.estimatedTokens,
        message.createdAtIso,
        message.sessionId
      );
    });
  }

  private updatedSession(sql: string, ...parameters: SQLInputValue[]): SessionRecord {
    const row = this.row(sql, ...parameters);
    if (row === undefined) {
      throw new Error("The session to update no longer exists.");
    }
    return toSession(row);
  }

  listMessages(sessionId: string): readonly MessageRecord[] {
    return this.rows("SELECT * FROM messages WHERE session_id = ? ORDER BY seq", sessionId).map(
      toMessage
    );
  }

  listActiveMessages(sessionId: string): readonly MessageRecord[] {
    return this.rows(
      "SELECT * FROM messages WHERE session_id = ? AND in_active_window = 1 ORDER BY seq",
      sessionId
    ).map(toMessage);
  }

  applyCompaction(compaction: {
    readonly base: SessionRecord;
    readonly trimmedIds: readonly string[];
    readonly summary: string;
    readonly summaryTokens: number;
    readonly atIso: string;
  }): SessionRecord | undefined {
    const { base, trimmedIds } = compaction;
    return this.transaction(() => {
      const current = this.getSession(base.id);
      const activeIds = new Set(this.listActiveMessages(base.id).map((message) => message.id));
      const isStale =
        current?.compactionCount !== base.compactionCount ||
        current.compactedSummary !== base.compactedSummary ||
        trimmedIds.some((id) => !activeIds.has(id));
      if (isStale) {
        return undefined;
      }
      for (const id of trimmedIds) {
        this.run("UPDATE messages SET in_active_window = 0 WHERE id = ?", id);
      }
      return this.updatedSession(
        `UPDATE sessions SET compaction_count = compaction_count + 1, compacted_summary = ?,
           updated_at = ?, active_tokens = ? + (
             SELECT COALESCE(SUM(estimated_tokens), 0) FROM messages
             WHERE session_id = sessions.id AND in_active_window = 1
           )
         WHERE id = ? RETURNING *`,
        compaction.summary,
        compaction.atIso,
        compaction.summaryTokens,
        base.id
      );
    });
  }

  resetContext(sessionId: string, atIso: string): SessionRecord {
    return this.transaction(() => {
      this.run(
        "UPDATE messages SET in_active_window = 0 WHERE session_id = ? AND in_active_window = 1",
        sessionId
      );
      return this.updatedSession(
        `UPDATE sessions SET active_tokens = 0, compacted_summary = NULL, updated_at = ?
         WHERE id = ? RETURNING *`,
        atIso,
        sessionId
      );
    });
  }

  upsertAccountFact(fact: AccountMemoryFact): void {
    this.run(
      `INSERT INTO account_memory (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      fact.key,
      fact.value,
      fact.updatedAtIso
    );
  }

  listAccountFacts(): readonly AccountMemoryFact[] {
    return this.rows("SELECT * FROM account_memory ORDER BY updated_at DESC, key").map(
      toAccountFact
    );
  }

  insertBotMemory(entry: BotMemoryEntry): void {
    this.run(
      `INSERT INTO bot_memory (id, bot_id, category, content, valid_from, valid_until, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      entry.id,
      entry.botId,
      entry.category,
      entry.content,
      entry.validFromIso,
      entry.validUntilIso ?? null,
      entry.createdAtIso
    );
  }

  listBotMemoryValidAt(botId: string, atIso: string): readonly BotMemoryEntry[] {
    return this.rows(
      `SELECT * FROM bot_memory
       WHERE bot_id = ? AND valid_from <= ? AND (valid_until IS NULL OR valid_until > ?)
       ORDER BY seq`,
      botId,
      atIso,
      atIso
    ).map(toBotMemory);
  }

  insertKnowledge(proposal: TeamKnowledgeProposal): void {
    this.run(
      `INSERT INTO team_knowledge (id, bot_id, proposed_by, content, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      proposal.id,
      proposal.botId,
      proposal.proposedBy,
      proposal.content,
      proposal.status,
      proposal.createdAtIso
    );
  }

  getKnowledge(id: string): TeamKnowledgeProposal | undefined {
    const row = this.row("SELECT * FROM team_knowledge WHERE id = ?", id);
    return row === undefined ? undefined : toKnowledge(row);
  }

  listKnowledge(): readonly TeamKnowledgeProposal[] {
    return this.rows("SELECT * FROM team_knowledge ORDER BY seq").map(toKnowledge);
  }

  reviewKnowledge(id: string, status: "approved" | "rejected", reviewedAtIso: string): boolean {
    return (
      this.run(
        `UPDATE team_knowledge SET status = ?, reviewed_at = ?
         WHERE id = ? AND status = 'pending_review'`,
        status,
        reviewedAtIso,
        id
      ) === 1
    );
  }

  insertRule(rule: ApprovalRule): void {
    this.run(
      `INSERT INTO approval_rules (id, kind, action_pattern, bound_skill_hash, locked_by_owner)
       VALUES (?, ?, ?, ?, ?)`,
      rule.id,
      rule.kind,
      rule.actionPattern,
      rule.kind === "allow_automatically" ? (rule.boundSkillHash ?? null) : null,
      flag(rule.lockedByOwner)
    );
  }

  deleteRule(id: string): void {
    this.run("DELETE FROM approval_rules WHERE id = ?", id);
  }

  listRules(): readonly ApprovalRule[] {
    return this.rows("SELECT * FROM approval_rules ORDER BY seq").map(toRule);
  }

  insertApproval(approval: PendingApprovalRecord): void {
    this.run(
      `INSERT INTO approvals (id, decision_id, session_id, turn_id, tool_call_id, bot_id,
         action_key, parameters_json, read_only_hint, is_group_chat, originating_user,
         is_background_routine, is_proactive_background, expires_at, status, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      approval.id,
      approval.decisionId,
      approval.sessionId,
      approval.turnId,
      approval.toolCallId,
      approval.botId,
      approval.actionKey,
      canonicalJson(approval.parameters),
      flag(approval.readOnlyHint),
      flag(approval.isGroupChat),
      approval.originatingUser,
      flag(approval.isBackgroundRoutine),
      flag(approval.isProactiveBackground),
      approval.expiresAtIso ?? null,
      approval.status,
      approval.reason,
      approval.createdAtIso
    );
  }

  getApproval(id: string): PendingApprovalRecord | undefined {
    const row = this.row("SELECT * FROM approvals WHERE id = ?", id);
    return row === undefined ? undefined : toApproval(row);
  }

  findApprovalByToolCall(
    call: Pick<PendingApprovalRecord, "sessionId" | "turnId" | "botId" | "toolCallId">
  ): PendingApprovalRecord | undefined {
    const row = this.row(
      `SELECT * FROM approvals
       WHERE session_id = ? AND turn_id = ? AND bot_id = ? AND tool_call_id = ?`,
      call.sessionId,
      call.turnId,
      call.botId,
      call.toolCallId
    );
    return row === undefined ? undefined : toApproval(row);
  }

  listApprovals(status?: PendingApprovalStatus): readonly PendingApprovalRecord[] {
    const rows =
      status === undefined
        ? this.rows("SELECT * FROM approvals ORDER BY seq")
        : this.rows("SELECT * FROM approvals WHERE status = ? ORDER BY seq", status);
    return rows.map(toApproval);
  }

  resolvePendingApproval(
    id: string,
    status: Exclude<PendingApprovalStatus, "pending">,
    resolvedAtIso: string
  ): boolean {
    return (
      this.run(
        "UPDATE approvals SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'",
        status,
        resolvedAtIso,
        id
      ) === 1
    );
  }

  expireApprovals(atIso: string): readonly PendingApprovalRecord[] {
    return this.rows(
      `UPDATE approvals SET status = 'expired', resolved_at = ?
       WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? RETURNING *`,
      atIso,
      atIso
    ).map(toApproval);
  }

  saveCheckpoint(checkpoint: CheckpointRecord): void {
    const changed = this.run(
      `INSERT INTO checkpoints (turn_id, step_index, idempotency_key, session_id, bot_id, status,
         state_json, updated_at, action_descriptor, claim_owner)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (turn_id, step_index, idempotency_key) DO UPDATE SET
         status = excluded.status, state_json = excluded.state_json,
         updated_at = excluded.updated_at, action_descriptor = excluded.action_descriptor,
         claim_owner = excluded.claim_owner
       WHERE checkpoints.status != 'completed'`,
      checkpoint.turnId,
      checkpoint.stepIndex,
      checkpoint.idempotencyKey,
      checkpoint.sessionId,
      checkpoint.botId,
      checkpoint.status,
      checkpoint.stateJson,
      checkpoint.updatedAtIso,
      checkpoint.actionDescriptor ?? null,
      checkpoint.claimOwner ?? null
    );
    if (changed === 0) {
      throw new Error(
        `Completed checkpoint (${checkpoint.turnId}:${checkpoint.stepIndex}) cannot be overwritten.`
      );
    }
  }

  getCheckpoint(turnId: string, stepIndex: number): CheckpointRecord | undefined {
    const row = this.row(
      "SELECT * FROM checkpoints WHERE turn_id = ? AND step_index = ?",
      turnId,
      stepIndex
    );
    return row === undefined ? undefined : toCheckpoint(row);
  }

  listCheckpoints(turnId: string): readonly CheckpointRecord[] {
    return this.rows(
      "SELECT * FROM checkpoints WHERE turn_id = ? ORDER BY step_index",
      turnId
    ).map(toCheckpoint);
  }

  listRunningCheckpointsAtStep(stepIndex: number): readonly CheckpointRecord[] {
    return this.rows(
      "SELECT * FROM checkpoints WHERE step_index = ? AND status = 'running'",
      stepIndex
    ).map(toCheckpoint);
  }

  appendAudit(record: AuditLogRecord): void {
    this.run(
      `INSERT INTO audit_log (id, timestamp, event_type, correlation_json, summary)
       VALUES (?, ?, ?, ?, ?)`,
      record.id,
      record.timestampIso,
      record.eventType,
      JSON.stringify(record.correlation),
      record.summary
    );
  }

  listAudit(): readonly AuditLogRecord[] {
    return this.rows("SELECT * FROM audit_log ORDER BY seq").map(toAuditRecord);
  }

  appendActionRecording(event: ActionRecordingEvent): void {
    this.run(
      `INSERT INTO action_recordings (id, timestamp, event_kind, correlation_json, metadata_json,
         shell_excerpt)
       VALUES (?, ?, ?, ?, ?, ?)`,
      event.id,
      event.timestampIso,
      event.eventKind,
      JSON.stringify(event.correlation),
      JSON.stringify(event.metadata),
      event.sanitizedShellExcerpt ?? null
    );
  }

  listActionRecordings(): readonly ActionRecordingEvent[] {
    return this.rows("SELECT * FROM action_recordings ORDER BY seq").map(toActionRecording);
  }
}
