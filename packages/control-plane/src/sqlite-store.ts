import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import {
  AccountMemoryFactSchema,
  ActionRecordingEventSchema,
  ApprovalRuleSchema,
  asSecurityZoneId,
  AuditLogRecordSchema,
  BotMemoryEntrySchema,
  BotActionSchema,
  BotProfileSchema,
  CheckpointRecordSchema,
  ExpenseRecordSchema,
  ExpenseSettingsSchema,
  GeneratedFileRecordSchema,
  InferenceHookRecordSchema,
  MessageAttachmentSchema,
  McpServerRecordSchema,
  MemoryProposalRecordSchema,
  MemorySearchResultSchema,
  NotificationRecordSchema,
  WebWatchRecordSchema,
  MAX_RUN_HISTORY_PER_ROUTINE,
  MessageRecordSchema,
  PageCommentRecordSchema,
  PageRecordSchema,
  PendingApprovalRecordSchema,
  ProactivityStateSchema,
  ProviderEndpointRecordSchema,
  RoutineRunRecordSchema,
  RoutineTriggerRecordSchema,
  SandboxZoneSpecSchema,
  SessionRecordSchema,
  SkillRecordSchema,
  StoredRoutineRecordSchema,
  TeamKnowledgeProposalSchema,
  VaultSecretMetadataSchema,
  type AccountMemoryFact,
  type ActionRecordingEvent,
  type ApprovalRule,
  type AuditLogRecord,
  type BotAction,
  type BotMemoryEntry,
  type BotProfile,
  type CheckpointRecord,
  type ExpenseRecord,
  type ExpenseSettings,
  type InferenceHookRecord,
  type InferenceHookStage,
  type McpServerRecord,
  type MemoryProposalRecord,
  type MemoryProposalStatus,
  type MemorySearchResult,
  type NotificationRecord,
  type WebWatchRecord,
  type GeneratedFileRecord,
  type MessageAttachment,
  type MessageRecord,
  type PageCommentRecord,
  type PageRecord,
  type PendingApprovalRecord,
  type PendingApprovalStatus,
  type ProactivityState,
  type ProviderEndpointRecord,
  type RoutineRunRecord,
  type RoutineTriggerRecord,
  type SandboxZoneSpec,
  type SessionRecord,
  type SkillFilter,
  type SkillRecord,
  type StoredRoutineRecord,
  type TeamKnowledgeProposal,
  type VaultSecretMetadata
} from "@requena-bots/shared";
import type { StoredAttachment } from "./attachments.js";
import type { StoredExpense } from "./expenses.js";
import type { StoredGeneratedFile } from "./generated-files.js";
import { canonicalJson } from "./canonical.js";
import { ControlPlaneError } from "./errors.js";
import { DEFAULT_FLEET_SEED_AUDIT } from "./legacy-fleet.js";

type Row = Record<string, SQLOutputValue>;

const MAX_UTC_OFFSET_MS = 24 * 60 * 60 * 1_000;

const OWNER_DATA_TABLES = [
  "sessions",
  "checkpoints",
  "approvals",
  "approval_rules",
  "account_memory",
  "bot_memory",
  "team_knowledge",
  "skills",
  "routines",
  "pages",
  "inference_hooks",
  "mcp_servers",
  "vault_secrets",
  "provider_endpoints",
  "paired_devices",
  "google_oauth",
  "action_recordings",
  "attachments",
  "generated_files",
  "web_watches",
  "notifications",
  "memory_proposals",
  "expenses",
  "expense_settings"
] as const;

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

const GOVERNED_EGRESS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS mcp_servers (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  transport TEXT NOT NULL CHECK (transport IN ('streamable_http', 'stdio')),
  endpoint_url TEXT,
  command TEXT,
  args_json TEXT,
  network_policy TEXT NOT NULL CHECK (network_policy IN ('allow_all', 'allowlist', 'deny_all')),
  allowed_hosts_json TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  tools_json TEXT NOT NULL,
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS capability_tokens (
  token_hash TEXT PRIMARY KEY,
  approval_id TEXT NOT NULL UNIQUE REFERENCES approvals(id),
  bot_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  action_key TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  target_host TEXT NOT NULL,
  target_path TEXT NOT NULL,
  http_method TEXT NOT NULL,
  skill_hash TEXT NOT NULL,
  expires_at_iso TEXT NOT NULL,
  consumed_at_iso TEXT
) STRICT;
CREATE TRIGGER IF NOT EXISTS capability_tokens_binding_is_immutable
BEFORE UPDATE OF token_hash, approval_id, bot_id, tool_call_id, action_key, params_hash,
  target_host, target_path, http_method, skill_hash, expires_at_iso ON capability_tokens
BEGIN SELECT RAISE(ABORT, 'capability bindings are immutable'); END;
CREATE TRIGGER IF NOT EXISTS capability_tokens_single_use
BEFORE UPDATE OF consumed_at_iso ON capability_tokens WHEN OLD.consumed_at_iso IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'capability tokens are single-use'); END;
CREATE TRIGGER IF NOT EXISTS capability_tokens_no_delete BEFORE DELETE ON capability_tokens
BEGIN SELECT RAISE(ABORT, 'capability_tokens is append-only'); END;

CREATE TABLE IF NOT EXISTS vault_secrets (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  sealed_value TEXT NOT NULL,
  allowed_hosts_json TEXT NOT NULL,
  injection_header TEXT NOT NULL,
  injection_prefix TEXT NOT NULL,
  created_at_iso TEXT NOT NULL,
  rotated_at_iso TEXT,
  last_used_at_iso TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS inference_hooks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('pre_model', 'pre_tool', 'post_response')),
  endpoint_url TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  timeout_ms INTEGER NOT NULL CHECK (timeout_ms BETWEEN 2000 AND 5000),
  shadow_mode INTEGER NOT NULL CHECK (shadow_mode IN (0, 1)),
  failure_policy TEXT NOT NULL CHECK (failure_policy IN ('fail_open', 'fail_closed')),
  kill_switch INTEGER NOT NULL CHECK (kill_switch IN (0, 1)),
  failure_threshold INTEGER NOT NULL DEFAULT 3 CHECK (failure_threshold >= 1),
  cooldown_seconds INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_seconds >= 1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  circuit_opened_at_iso TEXT,
  last_probe_status TEXT,
  last_probe_at_iso TEXT,
  last_probe_latency_ms INTEGER,
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
) STRICT;
`;

const SANDBOX_ZONES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sandbox_zones (
  zone_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  network_policy TEXT NOT NULL CHECK (network_policy IN ('deny_all', 'allowlist_only')),
  allowed_hosts_json TEXT NOT NULL,
  idle_hibernate_seconds INTEGER NOT NULL CHECK (idle_hibernate_seconds BETWEEN 60 AND 86400),
  updated_at_iso TEXT NOT NULL
) STRICT;

UPDATE bots SET security_zone_id = 'zone-research' WHERE id = 'research' AND security_zone_id = 'Web';
UPDATE bots SET security_zone_id = 'zone-copy' WHERE id = 'copy' AND security_zone_id = 'Docs';
UPDATE bots SET security_zone_id = 'zone-code'
  WHERE id = 'code' AND security_zone_id IN ('Dev', 'Repo');
UPDATE bots SET security_zone_id = 'zone-design' WHERE id = 'design' AND security_zone_id = 'Studio';
UPDATE bots SET security_zone_id = 'zone-ops' WHERE id = 'ops' AND security_zone_id IN ('Local', 'Ops');
`;

const AUTOMATION_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS skills (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('private', 'bot', 'team')),
  bot_id TEXT REFERENCES bots(id),
  when_to_apply TEXT NOT NULL,
  inputs_and_access TEXT NOT NULL,
  steps_and_decision_rules TEXT NOT NULL,
  validation TEXT NOT NULL,
  delivery_format TEXT NOT NULL,
  approval_actions TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  synced_from_skill_id TEXT,
  synced_version INTEGER,
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL,
  CHECK ((scope = 'bot') = (bot_id IS NOT NULL)),
  CHECK (is_published = 0 OR scope = 'team')
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS skills_by_sync_source
  ON skills (bot_id, synced_from_skill_id) WHERE synced_from_skill_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS routines (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  skill_id TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS routines_by_bot ON routines (bot_id);

CREATE TABLE IF NOT EXISTS routine_triggers (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('schedule', 'webhook', 'event')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  source TEXT CHECK (source IN ('github', 'mail', 'watch')),
  filter TEXT,
  watch_url TEXT,
  interval_minutes INTEGER,
  next_run_at_iso TEXT,
  sealed_secret TEXT,
  secret_rotated_at_iso TEXT,
  created_at_iso TEXT NOT NULL,
  CHECK ((kind = 'webhook') = (sealed_secret IS NOT NULL)),
  CHECK ((kind = 'event') = (source IS NOT NULL)),
  CHECK (kind != 'schedule' OR (interval_minutes >= 5 AND next_run_at_iso IS NOT NULL)),
  CHECK (source IS NOT 'watch' OR
    (interval_minutes >= 15 AND next_run_at_iso IS NOT NULL AND watch_url IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS routine_triggers_by_routine ON routine_triggers (routine_id);
CREATE INDEX IF NOT EXISTS routine_triggers_by_due_time ON routine_triggers (next_run_at_iso);

CREATE TABLE IF NOT EXISTS routine_runs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  trigger_id TEXT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  error TEXT,
  claim_owner TEXT NOT NULL,
  started_at_iso TEXT NOT NULL,
  finished_at_iso TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS routine_runs_by_routine ON routine_runs (routine_id, seq);

CREATE TABLE IF NOT EXISTS routine_run_ledger (
  run_id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL,
  reserved_at_iso TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS routine_run_ledger_by_time ON routine_run_ledger (reserved_at_iso);

CREATE TABLE IF NOT EXISTS pages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  blocks_json TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL,
  last_refreshed_at_iso TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS page_comments (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  block_id TEXT NOT NULL,
  author TEXT NOT NULL,
  comment TEXT NOT NULL,
  replaced_block INTEGER NOT NULL CHECK (replaced_block IN (0, 1)),
  created_at_iso TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS page_comments_by_page ON page_comments (page_id, seq);

CREATE TABLE IF NOT EXISTS automation_sessions (
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('routine', 'proactivity', 'page')),
  owner_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  PRIMARY KEY (owner_kind, owner_id)
) STRICT;
`;

const BACKFILL_SESSION_KIND_SQL = `
UPDATE sessions SET session_kind = automation_sessions.owner_kind
FROM automation_sessions WHERE automation_sessions.session_id = sessions.id;
`;

const AUDIT_FIX_COLUMNS = [
  ["approval_rules", "bound_destination"],
  ["mcp_servers", "vault_secret_id"],
  ["inference_hooks", "trial_leased_until_iso"]
] as const;

function applySql(sql: string): (database: DatabaseSync) => void {
  return (database) => database.exec(sql);
}

function addColumn(
  database: DatabaseSync,
  table: string,
  column: string,
  definition: string
): void {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((info) => info["name"] === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function addTextColumn(
  database: DatabaseSync,
  table: string,
  column: string,
  constraint = ""
): void {
  addColumn(database, table, column, `TEXT ${constraint}`);
}

function applyAuditFixes(database: DatabaseSync): void {
  for (const [table, column] of AUDIT_FIX_COLUMNS) {
    addTextColumn(database, table, column);
  }
  database.exec(SANDBOX_ZONES_SCHEMA_SQL);
}

function applyAutomation(database: DatabaseSync): void {
  addTextColumn(database, "bots", "proactivity_rejected_at");
  database.exec(AUTOMATION_SCHEMA_SQL);
}

function applyCodeMode(database: DatabaseSync): void {
  addTextColumn(
    database,
    "sessions",
    "session_kind",
    "NOT NULL DEFAULT 'chat' CHECK (session_kind IN ('chat', 'routine', 'proactivity', 'page'))"
  );
  database.exec(BACKFILL_SESSION_KIND_SQL);
  addTextColumn(database, "routines", "code_script_json");
  addTextColumn(
    database,
    "routines",
    "execution_mode",
    `NOT NULL DEFAULT 'llm' CHECK (execution_mode = 'llm'
      OR (execution_mode = 'code' AND code_script_json IS NOT NULL))`
  );
}

const PROVIDER_ENDPOINTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS provider_endpoints (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  preset TEXT NOT NULL CHECK (preset IN ('ollama', 'lmstudio', 'openai', 'anthropic', 'gemini', 'grok', 'openrouter', 'deepseek', 'custom')),
  kind TEXT NOT NULL CHECK (kind IN ('openai_compatible', 'anthropic_api')),
  base_url TEXT NOT NULL,
  default_model TEXT NOT NULL,
  vault_secret_id TEXT,
  allow_loopback INTEGER NOT NULL DEFAULT 0 CHECK (allow_loopback IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
) STRICT;
`;

function applyProviderEndpoints(database: DatabaseSync): void {
  database.exec(PROVIDER_ENDPOINTS_SCHEMA_SQL);
  addTextColumn(database, "bots", "provider_endpoint_id");
  addTextColumn(database, "bots", "fallback_chain_json");
}

const GOOGLE_OAUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS google_oauth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sealed_client TEXT NOT NULL,
  sealed_connection TEXT
) STRICT;
`;

const ATTACHMENTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  message_id TEXT NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  text_excerpt TEXT,
  created_at_iso TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS attachments_by_message ON attachments (message_id);
`;

function applyAttachments(database: DatabaseSync): void {
  database.exec(ATTACHMENTS_SCHEMA_SQL);
  addTextColumn(database, "messages", "attachments_json");
}

const GENERATED_FILES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS generated_files (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  message_id TEXT,
  turn_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('md', 'csv', 'txt', 'json', 'pdf')),
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 2097152),
  storage_path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS generated_files_by_session ON generated_files (session_id, created_at);
CREATE INDEX IF NOT EXISTS generated_files_by_turn ON generated_files (turn_id);
`;

const DAILY_APP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS web_watches (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  allowed_hosts_json TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL CHECK (interval_minutes BETWEEN 5 AND 10080),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  last_checked_at_iso TEXT,
  last_changed_at_iso TEXT,
  last_hash TEXT,
  last_excerpt TEXT,
  last_diff TEXT,
  last_error TEXT,
  created_at_iso TEXT NOT NULL,
  updated_at_iso TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS notifications (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN
    ('approval', 'routine', 'proactive', 'web_watch', 'memory_proposal', 'evening_checkin')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  bot_id TEXT,
  session_id TEXT,
  page_id TEXT,
  watch_id TEXT,
  approval_id TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at_iso TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS notifications_by_read ON notifications (is_read, seq);

CREATE TABLE IF NOT EXISTS memory_proposals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('account', 'bot')),
  bot_id TEXT REFERENCES bots(id),
  key TEXT,
  category TEXT NOT NULL,
  layer TEXT NOT NULL CHECK (layer IN ('daily', 'long_term')),
  content TEXT NOT NULL,
  source_session_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'dismissed')),
  created_at_iso TEXT NOT NULL,
  resolved_at_iso TEXT,
  CHECK ((scope = 'account') = (key IS NOT NULL)),
  CHECK ((scope = 'bot') = (bot_id IS NOT NULL))
) STRICT;
CREATE INDEX IF NOT EXISTS memory_proposals_by_status ON memory_proposals (status, seq);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  entry_id UNINDEXED, scope UNINDEXED, bot_id UNINDEXED, title, content, tokenize = 'unicode61'
);
DELETE FROM memory_fts;
INSERT INTO memory_fts (entry_id, scope, bot_id, title, content)
  SELECT key, 'account', NULL, key, value FROM account_memory;
INSERT INTO memory_fts (entry_id, scope, bot_id, title, content)
  SELECT id, 'bot', bot_id, category, content FROM bot_memory;

CREATE TRIGGER IF NOT EXISTS account_memory_fts_insert AFTER INSERT ON account_memory BEGIN
  INSERT INTO memory_fts (entry_id, scope, bot_id, title, content)
    VALUES (NEW.key, 'account', NULL, NEW.key, NEW.value);
END;
CREATE TRIGGER IF NOT EXISTS account_memory_fts_update AFTER UPDATE ON account_memory BEGIN
  DELETE FROM memory_fts WHERE scope = 'account' AND entry_id = OLD.key;
  INSERT INTO memory_fts (entry_id, scope, bot_id, title, content)
    VALUES (NEW.key, 'account', NULL, NEW.key, NEW.value);
END;
CREATE TRIGGER IF NOT EXISTS account_memory_fts_delete AFTER DELETE ON account_memory BEGIN
  DELETE FROM memory_fts WHERE scope = 'account' AND entry_id = OLD.key;
END;
CREATE TRIGGER IF NOT EXISTS bot_memory_fts_insert AFTER INSERT ON bot_memory BEGIN
  INSERT INTO memory_fts (entry_id, scope, bot_id, title, content)
    VALUES (NEW.id, 'bot', NEW.bot_id, NEW.category, NEW.content);
END;
CREATE TRIGGER IF NOT EXISTS bot_memory_fts_update AFTER UPDATE ON bot_memory BEGIN
  DELETE FROM memory_fts WHERE scope = 'bot' AND entry_id = OLD.id;
  INSERT INTO memory_fts (entry_id, scope, bot_id, title, content)
    VALUES (NEW.id, 'bot', NEW.bot_id, NEW.category, NEW.content);
END;
CREATE TRIGGER IF NOT EXISTS bot_memory_fts_delete AFTER DELETE ON bot_memory BEGIN
  DELETE FROM memory_fts WHERE scope = 'bot' AND entry_id = OLD.id;
END;
`;

function applyDailyApp(database: DatabaseSync): void {
  addColumn(
    database,
    "pages",
    "pinned_to_today",
    "INTEGER NOT NULL DEFAULT 0 CHECK (pinned_to_today IN (0, 1))"
  );
  addTextColumn(database, "pages", "icon");
  addTextColumn(database, "pages", "data_binding_json");
  addTextColumn(
    database,
    "bot_memory",
    "layer",
    "NOT NULL DEFAULT 'long_term' CHECK (layer IN ('daily', 'long_term'))"
  );
  database.exec(DAILY_APP_SCHEMA_SQL);
}

const CLOCK_TRIGGERS_SCHEMA_SQL = `
CREATE TABLE clock_routine_triggers (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('schedule', 'clock', 'webhook', 'event')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  source TEXT CHECK (source IN ('github', 'mail', 'watch')),
  filter TEXT,
  watch_url TEXT,
  interval_minutes INTEGER,
  local_time TEXT,
  repeat TEXT CHECK (repeat IN ('daily', 'weekdays', 'weekly', 'once')),
  week_days_json TEXT,
  local_date TEXT,
  time_zone TEXT,
  next_run_at_iso TEXT,
  sealed_secret TEXT,
  secret_rotated_at_iso TEXT,
  created_at_iso TEXT NOT NULL,
  CHECK ((kind = 'webhook') = (sealed_secret IS NOT NULL)),
  CHECK ((kind = 'event') = (source IS NOT NULL)),
  CHECK (kind != 'schedule' OR (interval_minutes >= 5 AND next_run_at_iso IS NOT NULL)),
  CHECK ((kind = 'clock') =
    (local_time IS NOT NULL AND repeat IS NOT NULL AND time_zone IS NOT NULL)),
  CHECK ((repeat IS 'once') = (local_date IS NOT NULL)),
  CHECK ((repeat IS 'weekly') = (week_days_json IS NOT NULL)),
  CHECK (source IS NOT 'watch' OR
    (interval_minutes >= 15 AND next_run_at_iso IS NOT NULL AND watch_url IS NOT NULL))
) STRICT;
INSERT INTO clock_routine_triggers (seq, id, routine_id, kind, enabled, source, filter, watch_url,
    interval_minutes, next_run_at_iso, sealed_secret, secret_rotated_at_iso, created_at_iso)
  SELECT seq, id, routine_id, kind, enabled, source, filter, watch_url,
    interval_minutes, next_run_at_iso, sealed_secret, secret_rotated_at_iso, created_at_iso
  FROM routine_triggers;
DROP TABLE routine_triggers;
ALTER TABLE clock_routine_triggers RENAME TO routine_triggers;
CREATE INDEX routine_triggers_by_routine ON routine_triggers (routine_id);
CREATE INDEX routine_triggers_by_due_time ON routine_triggers (next_run_at_iso);
`;

const PROPOSED_ACTIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS proposed_actions (
  approval_id TEXT PRIMARY KEY REFERENCES approvals(id),
  routine_name TEXT NOT NULL,
  action_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'allowed', 'running')),
  claim_owner TEXT,
  CHECK ((state = 'waiting') = (claim_owner IS NULL))
) STRICT;
CREATE TABLE IF NOT EXISTS shared_messages (
  message_id TEXT PRIMARY KEY,
  links_json TEXT NOT NULL
) STRICT;
`;

function applyClockRoutines(database: DatabaseSync): void {
  addTextColumn(database, "routines", "reads_json");
  const columns = database.prepare("PRAGMA table_info(routine_triggers)").all();
  if (!columns.some((info) => info["name"] === "local_time")) {
    database.exec(CLOCK_TRIGGERS_SCHEMA_SQL);
  }
  database.exec(PROPOSED_ACTIONS_SCHEMA_SQL);
}

function applyProposalStates(database: DatabaseSync): void {
  addTextColumn(
    database,
    "proposed_actions",
    "state",
    "NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'allowed', 'running'))"
  );
  addTextColumn(database, "proposed_actions", "claim_owner");
  database.exec(PROPOSED_ACTIONS_SCHEMA_SQL);
}

const EXPENSES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS expenses (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  external_id TEXT UNIQUE,
  spent_on TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  merchant TEXT NOT NULL,
  category TEXT NOT NULL,
  note TEXT,
  source TEXT NOT NULL CHECK (source IN ('chat', 'manual', 'revolut')),
  created_at_iso TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS expenses_by_day ON expenses (spent_on);
CREATE TABLE IF NOT EXISTS expense_merchants (
  merchant_key TEXT PRIMARY KEY,
  category TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS expense_deletions (external_id TEXT PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS expense_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL
) STRICT;
`;

const EXPENSE_PAIRS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS expense_distinct_pairs (
  own_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  imported_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  PRIMARY KEY (own_id, imported_id)
) STRICT;
CREATE INDEX IF NOT EXISTS manual_expenses_by_amount ON expenses (currency, amount_cents, spent_on)
  WHERE external_id IS NULL;
CREATE INDEX IF NOT EXISTS imported_expenses_by_amount ON expenses (currency, amount_cents, spent_on)
  WHERE external_id IS NOT NULL AND source = 'revolut';
`;

/** One step per schema version. Released steps never change; add a new one instead. */
export const MIGRATIONS: readonly ((database: DatabaseSync) => void)[] = [
  applySql(INITIAL_SCHEMA_SQL),
  applySql(BINDING_SCHEMA_SQL),
  applySql(HARDEN_SCHEMA_SQL),
  applySql(GOVERNED_EGRESS_SCHEMA_SQL),
  applyAuditFixes,
  applyAutomation,
  applyCodeMode,
  applyProviderEndpoints,
  (database) => addTextColumn(database, "messages", "action_kind"),
  applyAttachments,
  applySql(GENERATED_FILES_SCHEMA_SQL),
  applyDailyApp,
  applyClockRoutines,
  applyProposalStates,
  applySql(EXPENSES_SCHEMA_SQL),
  applySql(EXPENSE_PAIRS_SCHEMA_SQL)
];

function parseJson(value: SQLOutputValue | undefined): unknown {
  return JSON.parse(String(value));
}

function optional(value: SQLOutputValue | undefined): SQLOutputValue | undefined {
  return value === null ? undefined : value;
}

function toBot(row: Row): BotProfile {
  const rejectedAtIso = optional(row["proactivity_rejected_at"]);
  const providerEndpointId = optional(row["provider_endpoint_id"]);
  const fallbackChainRaw = optional(row["fallback_chain_json"]);
  const fallbackChain =
    fallbackChainRaw === undefined ? undefined : parseJson(fallbackChainRaw);
  return BotProfileSchema.parse({
    id: row["id"],
    name: row["name"],
    roleTitle: row["role_title"],
    provider: row["provider"],
    ...(providerEndpointId === undefined ? {} : { providerEndpointId }),
    modelHint: optional(row["model_hint"]),
    ...(Array.isArray(fallbackChain) && fallbackChain.length > 0 ? { fallbackChain } : {}),
    securityZoneId: row["security_zone_id"],
    appearance: parseJson(row["appearance_json"]),
    compaction: { autoCompactAtTokens: row["auto_compact_at_tokens"] },
    proactivity: {
      enabled: row["proactivity_enabled"] === 1,
      ...(rejectedAtIso === undefined ? {} : { rejectedAtIso })
    }
  });
}

function toProviderEndpoint(row: Row): ProviderEndpointRecord {
  const vaultSecretId = optional(row["vault_secret_id"]);
  return ProviderEndpointRecordSchema.parse({
    id: row["id"],
    name: row["name"],
    preset: row["preset"],
    kind: row["kind"],
    baseUrl: row["base_url"],
    defaultModel: row["default_model"],
    ...(vaultSecretId === undefined ? {} : { vaultSecretId }),
    allowLoopback: row["allow_loopback"] === 1,
    enabled: row["enabled"] === 1,
    createdAtIso: row["created_at_iso"],
    updatedAtIso: row["updated_at_iso"]
  });
}

function toSession(row: Row): SessionRecord {
  return SessionRecordSchema.parse({
    id: row["id"],
    sessionKind: row["session_kind"],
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
  const actionKind = optional(row["action_kind"]);
  const attachmentsJson = optional(row["attachments_json"]);
  const attachments = attachmentsJson === undefined ? [] : parseJson(attachmentsJson);
  return MessageRecordSchema.parse({
    id: row["id"],
    sessionId: row["session_id"],
    turnId: row["turn_id"],
    role: row["role"],
    authorBotId: optional(row["author_bot_id"]),
    content: row["content"],
    estimatedTokens: row["estimated_tokens"],
    createdAtIso: row["created_at"],
    ...(actionKind === undefined ? {} : { actionKind }),
    ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {})
  });
}

function toStoredAttachment(row: Row): StoredAttachment {
  const textExcerpt = optional(row["text_excerpt"]);
  const record: MessageAttachment = MessageAttachmentSchema.parse({
    id: row["id"],
    name: row["name"],
    mimeType: row["mime_type"],
    sizeBytes: row["size_bytes"],
    sha256: row["sha256"],
    ...(textExcerpt === undefined ? {} : { textExcerpt })
  });
  return {
    record,
    sessionId: String(row["session_id"]),
    messageId: String(row["message_id"]),
    storagePath: String(row["storage_path"])
  };
}

function toGeneratedFile(row: Row): StoredGeneratedFile {
  const messageId = optional(row["message_id"]);
  return {
    record: GeneratedFileRecordSchema.parse({
      id: row["id"],
      sessionId: row["session_id"],
      ...(messageId === undefined ? {} : { messageId }),
      turnId: row["turn_id"],
      botId: row["bot_id"],
      filename: row["filename"],
      title: row["title"],
      format: row["format"],
      mimeType: row["mime_type"],
      sizeBytes: row["size_bytes"],
      createdAtIso: row["created_at"]
    }),
    storagePath: String(row["storage_path"])
  };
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
    layer: row["layer"],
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
  const boundDestination = optional(row["bound_destination"]);
  return ApprovalRuleSchema.parse({
    id: row["id"],
    kind: row["kind"],
    actionPattern: row["action_pattern"],
    ...(boundSkillHash === undefined ? {} : { boundSkillHash }),
    ...(boundDestination === undefined ? {} : { boundDestination }),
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

function toMcpServer(row: Row): McpServerRecord {
  return McpServerRecordSchema.parse({
    id: row["id"],
    name: row["name"],
    transport: row["transport"],
    endpointUrl: optional(row["endpoint_url"]),
    command: optional(row["command"]),
    args: row["args_json"] === null ? undefined : parseJson(row["args_json"]),
    vaultSecretId: optional(row["vault_secret_id"]),
    networkPolicy: row["network_policy"],
    allowedHosts: parseJson(row["allowed_hosts_json"]),
    enabled: row["enabled"] === 1,
    tools: parseJson(row["tools_json"]),
    createdAtIso: row["created_at_iso"],
    updatedAtIso: row["updated_at_iso"]
  });
}

function toVaultSecret(row: Row): SealedVaultSecret {
  return {
    sealedValue: String(row["sealed_value"]),
    metadata: VaultSecretMetadataSchema.parse({
      id: row["id"],
      name: row["name"],
      allowedHosts: parseJson(row["allowed_hosts_json"]),
      injectionHeader: row["injection_header"],
      injectionPrefix: row["injection_prefix"],
      createdAtIso: row["created_at_iso"],
      rotatedAtIso: optional(row["rotated_at_iso"]),
      lastUsedAtIso: optional(row["last_used_at_iso"])
    })
  };
}

function toHook(row: Row): SealedInferenceHook {
  return {
    encryptedSecret: String(row["encrypted_secret"]),
    record: InferenceHookRecordSchema.parse({
      id: row["id"],
      name: row["name"],
      stage: row["stage"],
      endpointUrl: row["endpoint_url"],
      timeoutMs: row["timeout_ms"],
      shadowMode: row["shadow_mode"] === 1,
      failurePolicy: row["failure_policy"],
      killSwitch: row["kill_switch"] === 1,
      failureThreshold: row["failure_threshold"],
      cooldownSeconds: row["cooldown_seconds"],
      enabled: row["enabled"] === 1,
      consecutiveFailures: row["consecutive_failures"],
      circuitOpenedAtIso: optional(row["circuit_opened_at_iso"]),
      lastProbeStatus: optional(row["last_probe_status"]),
      lastProbeAtIso: optional(row["last_probe_at_iso"]),
      lastProbeLatencyMs: optional(row["last_probe_latency_ms"]),
      createdAtIso: row["created_at_iso"],
      updatedAtIso: row["updated_at_iso"]
    })
  };
}

function toSandboxZone(row: Row): SandboxZoneSpec {
  const spec = SandboxZoneSpecSchema.parse({
    zoneId: row["zone_id"],
    label: row["label"],
    networkPolicy: row["network_policy"],
    allowedHosts: parseJson(row["allowed_hosts_json"]),
    idleHibernateSeconds: row["idle_hibernate_seconds"]
  });
  return { ...spec, zoneId: asSecurityZoneId(spec.zoneId) };
}

function toSkill(row: Row): SkillRecord {
  return SkillRecordSchema.parse({
    id: row["id"],
    title: row["title"],
    scope: row["scope"],
    botId: optional(row["bot_id"]),
    whenToApply: row["when_to_apply"],
    inputsAndAccess: row["inputs_and_access"],
    stepsAndDecisionRules: row["steps_and_decision_rules"],
    validation: row["validation"],
    deliveryFormat: row["delivery_format"],
    approvalActions: row["approval_actions"],
    contentHash: row["content_hash"],
    version: row["version"],
    isPublished: row["is_published"] === 1,
    syncedFromSkillId: optional(row["synced_from_skill_id"]),
    syncedVersion: optional(row["synced_version"]),
    createdAtIso: row["created_at_iso"],
    updatedAtIso: row["updated_at_iso"]
  });
}

function toRoutineTrigger(row: Row): RoutineTriggerRecord {
  const base = {
    id: row["id"],
    routineId: row["routine_id"],
    kind: row["kind"],
    enabled: row["enabled"] === 1,
    createdAtIso: row["created_at_iso"]
  };
  switch (row["kind"]) {
    case "schedule":
      return RoutineTriggerRecordSchema.parse({
        ...base,
        intervalMinutes: row["interval_minutes"],
        nextRunAtIso: row["next_run_at_iso"]
      });
    case "clock":
      return RoutineTriggerRecordSchema.parse({
        ...base,
        time: row["local_time"],
        repeat: row["repeat"],
        date: optional(row["local_date"]),
        ...(row["week_days_json"] === null ? {} : { days: parseJson(row["week_days_json"]) }),
        timeZone: row["time_zone"],
        nextRunAtIso: optional(row["next_run_at_iso"])
      });
    case "webhook":
      return RoutineTriggerRecordSchema.parse({
        ...base,
        secretRotatedAtIso: optional(row["secret_rotated_at_iso"])
      });
    default:
      return RoutineTriggerRecordSchema.parse({
        ...base,
        source: row["source"],
        filter: optional(row["filter"]),
        watchUrl: optional(row["watch_url"]),
        intervalMinutes: optional(row["interval_minutes"]),
        nextRunAtIso: optional(row["next_run_at_iso"])
      });
  }
}

function toRoutine(row: Row, triggers: readonly RoutineTriggerRecord[]): StoredRoutineRecord {
  const codeScript = optional(row["code_script_json"]);
  const reads = optional(row["reads_json"]);
  return StoredRoutineRecordSchema.parse({
    id: row["id"],
    botId: row["bot_id"],
    name: row["name"],
    instructions: row["instructions"],
    skillId: optional(row["skill_id"]),
    executionMode: row["execution_mode"],
    ...(codeScript === undefined ? {} : { codeScript: parseJson(codeScript) }),
    ...(reads === undefined ? {} : { reads: parseJson(reads) }),
    enabled: row["enabled"] === 1,
    triggers,
    createdAtIso: row["created_at_iso"],
    updatedAtIso: row["updated_at_iso"]
  });
}

function toRoutineRun(row: Row): RoutineRunRecord {
  return RoutineRunRecordSchema.parse({
    id: row["id"],
    routineId: row["routine_id"],
    origin: row["origin"],
    triggerId: optional(row["trigger_id"]),
    sessionId: row["session_id"],
    turnId: optional(row["turn_id"]),
    status: row["status"],
    error: optional(row["error"]),
    startedAtIso: row["started_at_iso"],
    finishedAtIso: optional(row["finished_at_iso"])
  });
}

function toPageComment(row: Row): PageCommentRecord {
  return PageCommentRecordSchema.parse({
    id: row["id"],
    blockId: row["block_id"],
    author: row["author"],
    comment: row["comment"],
    replacedBlock: row["replaced_block"] === 1,
    createdAtIso: row["created_at_iso"]
  });
}

function toStoredExpense(row: Row): StoredExpense {
  const note = optional(row["note"]);
  const externalId = optional(row["external_id"]);
  return {
    record: ExpenseRecordSchema.parse({
      id: row["id"],
      date: row["spent_on"],
      amountCents: row["amount_cents"],
      currency: row["currency"],
      merchant: row["merchant"],
      category: row["category"],
      ...(note === undefined ? {} : { note }),
      source: row["source"],
      createdAtIso: row["created_at_iso"]
    }),
    ...(externalId === undefined ? {} : { externalId: String(externalId) })
  };
}

function toWebWatch(row: Row): WebWatchRecord {
  return WebWatchRecordSchema.parse({
    id: row["id"],
    botId: row["bot_id"],
    title: row["title"],
    url: row["url"],
    allowedHosts: parseJson(row["allowed_hosts_json"]),
    intervalMinutes: row["interval_minutes"],
    enabled: row["enabled"] === 1,
    lastCheckedAtIso: optional(row["last_checked_at_iso"]),
    lastChangedAtIso: optional(row["last_changed_at_iso"]),
    lastHash: optional(row["last_hash"]),
    lastExcerpt: optional(row["last_excerpt"]),
    lastDiff: optional(row["last_diff"]),
    lastError: optional(row["last_error"]),
    createdAtIso: row["created_at_iso"],
    updatedAtIso: row["updated_at_iso"]
  });
}

function toNotification(row: Row): NotificationRecord {
  return NotificationRecordSchema.parse({
    id: row["id"],
    kind: row["kind"],
    title: row["title"],
    body: row["body"],
    botId: optional(row["bot_id"]),
    sessionId: optional(row["session_id"]),
    pageId: optional(row["page_id"]),
    watchId: optional(row["watch_id"]),
    approvalId: optional(row["approval_id"]),
    read: row["is_read"] === 1,
    createdAtIso: row["created_at_iso"]
  });
}

function toMemoryProposal(row: Row): MemoryProposalRecord {
  return MemoryProposalRecordSchema.parse({
    id: row["id"],
    scope: row["scope"],
    botId: optional(row["bot_id"]),
    key: optional(row["key"]),
    category: row["category"],
    layer: row["layer"],
    content: row["content"],
    sourceSessionId: optional(row["source_session_id"]),
    status: row["status"],
    createdAtIso: row["created_at_iso"],
    resolvedAtIso: optional(row["resolved_at_iso"])
  });
}

function toMemorySearchResult(row: Row): MemorySearchResult {
  const isAccount = row["scope"] === "account";
  return MemorySearchResultSchema.parse({
    scope: row["scope"],
    id: row["entry_id"],
    ...(isAccount
      ? { key: row["entry_id"] }
      : { botId: row["bot_id"], category: row["category"], layer: row["layer"] }),
    content: row["content"],
    snippet: row["snippet"]
  });
}

function toPage(row: Row, comments: readonly PageCommentRecord[]): PageRecord {
  const dataBinding = optional(row["data_binding_json"]);
  return PageRecordSchema.parse({
    id: row["id"],
    botId: row["bot_id"],
    title: row["title"],
    summary: row["summary"],
    blocks: parseJson(row["blocks_json"]),
    pinnedToToday: row["pinned_to_today"] === 1,
    icon: optional(row["icon"]),
    ...(dataBinding === undefined ? {} : { dataBinding: parseJson(dataBinding) }),
    version: row["version"],
    createdAtIso: row["created_at_iso"],
    updatedAtIso: row["updated_at_iso"],
    lastRefreshedAtIso: row["last_refreshed_at_iso"],
    comments
  });
}

function flag(value: boolean): number {
  return value ? 1 : 0;
}

function dataBindingJson({ dataBinding }: PageRecord): string | null {
  return dataBinding === undefined ? null : JSON.stringify(dataBinding);
}

/** A proposed action that the owner allowed, and how far the daemon that took it got. */
export interface AllowedAction extends ProposedAction {
  readonly approvalId: string;
  readonly isStarted: boolean;
  readonly claimOwner: string;
}

/** An action that a routine proposed. It runs once, after the owner allows its approval. */
export interface ProposedAction {
  readonly routineName: string;
  readonly action: BotAction;
}

function toProposedAction(row: Row): ProposedAction {
  return {
    routineName: String(row["routine_name"]),
    action: BotActionSchema.parse(parseJson(row["action_json"]))
  };
}

function readsJson({ reads }: StoredRoutineRecord): string | null {
  return reads === undefined ? null : JSON.stringify(reads);
}

function scriptJson({ codeScript }: StoredRoutineRecord): string | null {
  return codeScript === undefined ? null : JSON.stringify(codeScript);
}

export interface SealedVaultSecret {
  readonly metadata: VaultSecretMetadata;
  readonly sealedValue: string;
}

export interface SealedInferenceHook {
  readonly record: InferenceHookRecord;
  readonly encryptedSecret: string;
}

export interface SealedWebhookTrigger {
  readonly triggerId: string;
  readonly enabled: boolean;
  readonly sealedSecret: string;
}

/** What owns a background session. Each owner keeps one session for all of its runs. */
export type AutomationSessionOwner = "routine" | "proactivity" | "page";

/**
 * The single trial call of an open circuit breaker. `leasedUntilIso` identifies the trial: only its
 * holder may close or reopen the circuit, and no other trial starts until it expires.
 */
export interface HookTrial {
  readonly id: string;
  readonly leasedUntilIso: string;
}

/** The Google OAuth client and its connection, each sealed on its own by the vault cipher. */
export interface SealedGoogleOAuth {
  readonly sealedClient: string;
  readonly sealedConnection?: string;
}

/** Everything a capability token authorizes. An absent skill hash is stored as an empty string. */
export interface CapabilityBinding {
  readonly approvalId: string;
  readonly botId: string;
  readonly toolCallId: string;
  readonly actionKey: string;
  readonly paramsHash: string;
  readonly targetHost: string;
  readonly targetPath: string;
  readonly httpMethod: string;
  readonly skillHash: string;
}

/**
 * Durable storage over `node:sqlite`. Every value is bound as a parameter, every row is validated
 * on read, and the audit and telemetry tables reject UPDATE and DELETE at the database level.
 * Several stores may share one file: token counts are always derived inside the write transaction.
 *
 * - `appendMessage` stores a message and adds its tokens to the session atomically.
 * - `listOpenApprovals` returns the approvals of an action that are pending, or allowed once and not
 *   spent, newest first. `spendApproval` spends an approval and returns false if it was spent before.
 * - `applyCompaction` swaps messages for a summary and recounts the window. It returns undefined,
 *   without writing, if the window changed since `base` was read.
 * - `hasOwnerData` tells whether the owner has used the database: a row in any owner table, or an
 *   audit entry other than the first-start seed of the default fleet. A missing table is empty.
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
        migration(this.db);
      }
      this.db.exec(GOOGLE_OAUTH_SCHEMA_SQL);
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
      `INSERT INTO bots (id, name, role_title, provider, provider_endpoint_id, model_hint,
         fallback_chain_json, security_zone_id, appearance_json, auto_compact_at_tokens,
         proactivity_enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      bot.id,
      bot.name,
      bot.roleTitle,
      bot.provider,
      bot.providerEndpointId ?? null,
      bot.modelHint ?? null,
      bot.fallbackChain !== undefined && bot.fallbackChain.length > 0
        ? JSON.stringify(bot.fallbackChain)
        : null,
      bot.securityZoneId,
      JSON.stringify(bot.appearance),
      bot.compaction.autoCompactAtTokens,
      flag(bot.proactivity.enabled)
    );
  }

  updateBot(bot: BotProfile): void {
    this.run(
      `UPDATE bots SET role_title = ?, provider = ?, provider_endpoint_id = ?, model_hint = ?,
         fallback_chain_json = ?, appearance_json = ?, auto_compact_at_tokens = ?,
         proactivity_enabled = ? WHERE id = ?`,
      bot.roleTitle,
      bot.provider,
      bot.providerEndpointId ?? null,
      bot.modelHint ?? null,
      bot.fallbackChain !== undefined && bot.fallbackChain.length > 0
        ? JSON.stringify(bot.fallbackChain)
        : null,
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

  deleteBot(id: string): boolean {
    return this.run("DELETE FROM bots WHERE id = ?", id) > 0;
  }

  hasOwnerData(): boolean {
    const tables = new Set(
      this.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row["name"])
    );
    const hasOwnerRows = OWNER_DATA_TABLES.some(
      (table) =>
        tables.has(table) && this.row(`SELECT 1 AS found FROM ${table} LIMIT 1`) !== undefined
    );
    return (
      hasOwnerRows ||
      this.row(
        `SELECT 1 AS found FROM audit_log
         WHERE NOT (event_type = 'bot_lifecycle' AND summary = ?) LIMIT 1`,
        DEFAULT_FLEET_SEED_AUDIT
      ) !== undefined
    );
  }

  insertSession(session: SessionRecord): void {
    this.run(
      `INSERT INTO sessions (id, session_kind, bot_ids_json, is_group_chat, title, active_tokens,
         compaction_count, compacted_summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      session.id,
      session.sessionKind ?? "chat",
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
           estimated_tokens, created_at, action_kind, attachments_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        message.id,
        message.sessionId,
        message.turnId,
        message.role,
        message.authorBotId ?? null,
        message.content,
        message.estimatedTokens,
        message.createdAtIso,
        message.actionKind ?? null,
        message.attachments === undefined ? null : JSON.stringify(message.attachments)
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

  insertAttachment(attachment: StoredAttachment, createdAtIso: string): void {
    const { record } = attachment;
    this.run(
      `INSERT INTO attachments (id, session_id, message_id, name, mime_type, size_bytes, sha256,
         storage_path, text_excerpt, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.id,
      attachment.sessionId,
      attachment.messageId,
      record.name,
      record.mimeType,
      record.sizeBytes,
      record.sha256,
      attachment.storagePath,
      record.textExcerpt ?? null,
      createdAtIso
    );
  }

  getAttachment(id: string): StoredAttachment | undefined {
    const row = this.row("SELECT * FROM attachments WHERE id = ?", id);
    return row === undefined ? undefined : toStoredAttachment(row);
  }

  listSessionAttachments(sessionId: string): readonly StoredAttachment[] {
    return this.rows(
      `SELECT attachments.* FROM attachments
       JOIN messages ON messages.id = attachments.message_id
       WHERE messages.session_id = ? AND messages.role = 'user'
       ORDER BY messages.seq, attachments.rowid`,
      sessionId
    ).map(toStoredAttachment);
  }

  insertGeneratedFile({ record, storagePath }: StoredGeneratedFile): void {
    this.run(
      `INSERT INTO generated_files (id, session_id, message_id, turn_id, bot_id, filename, title,
         format, mime_type, size_bytes, storage_path, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.id,
      record.sessionId,
      record.messageId ?? null,
      record.turnId,
      record.botId,
      record.filename,
      record.title,
      record.format,
      record.mimeType,
      record.sizeBytes,
      storagePath,
      record.createdAtIso
    );
  }

  getGeneratedFile(id: string): StoredGeneratedFile | undefined {
    const row = this.row("SELECT * FROM generated_files WHERE id = ?", id);
    return row === undefined ? undefined : toGeneratedFile(row);
  }

  listGeneratedFiles(sessionId?: string): readonly GeneratedFileRecord[] {
    const rows =
      sessionId === undefined
        ? this.rows("SELECT * FROM generated_files ORDER BY created_at DESC, rowid DESC")
        : this.rows(
            `SELECT * FROM generated_files WHERE session_id = ?
             ORDER BY created_at DESC, rowid DESC`,
            sessionId
          );
    return rows.map((row) => toGeneratedFile(row).record);
  }

  deleteGeneratedFile(id: string): boolean {
    return this.run("DELETE FROM generated_files WHERE id = ?", id) > 0;
  }

  getMessage(id: string): MessageRecord | undefined {
    const row = this.row("SELECT * FROM messages WHERE id = ?", id);
    return row === undefined ? undefined : toMessage(row);
  }

  updateMessageContent(id: string, content: string): void {
    this.run("UPDATE messages SET content = ? WHERE id = ?", content, id);
  }

  listMessages(sessionId: string): readonly MessageRecord[] {
    return this.rows("SELECT * FROM messages WHERE session_id = ? ORDER BY seq", sessionId).map(
      toMessage
    );
  }

  listDailyMessageCounts(
    sinceIso: string
  ): readonly { readonly day: string; readonly sent: number; readonly received: number }[] {
    const sinceMs = Date.parse(sinceIso);
    if (Number.isNaN(sinceMs)) {
      throw new ControlPlaneError("invalid", "The start of the message counts is not a valid date.");
    }
    const earliestLocalDay = new Date(sinceMs - MAX_UTC_OFFSET_MS).toISOString().slice(0, 10);
    const countsByDay = new Map<string, { sent: number; received: number }>();
    for (const row of this.rows(
      `SELECT role, created_at FROM messages
       WHERE role IN ('user', 'assistant') AND created_at >= ?`,
      earliestLocalDay
    )) {
      const createdMs = Date.parse(String(row["created_at"]));
      if (createdMs >= sinceMs) {
        const day = new Date(createdMs).toISOString().slice(0, 10);
        const counts = countsByDay.get(day) ?? { sent: 0, received: 0 };
        counts[row["role"] === "assistant" ? "sent" : "received"] += 1;
        countsByDay.set(day, counts);
      }
    }
    return [...countsByDay]
      .map(([day, counts]) => ({ day, ...counts }))
      .toSorted((a, b) => a.day.localeCompare(b.day));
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
      `INSERT INTO bot_memory (id, bot_id, category, layer, content, valid_from, valid_until,
         created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.id,
      entry.botId,
      entry.category,
      entry.layer ?? "long_term",
      entry.content,
      entry.validFromIso,
      entry.validUntilIso ?? null,
      entry.createdAtIso
    );
  }

  deleteAccountFact(key: string): boolean {
    return this.run("DELETE FROM account_memory WHERE key = ?", key) === 1;
  }

  getBotMemory(id: string): BotMemoryEntry | undefined {
    const row = this.row("SELECT * FROM bot_memory WHERE id = ?", id);
    return row === undefined ? undefined : toBotMemory(row);
  }

  updateBotMemory(entry: BotMemoryEntry): void {
    this.run(
      "UPDATE bot_memory SET category = ?, layer = ?, content = ?, valid_until = ? WHERE id = ?",
      entry.category,
      entry.layer ?? "long_term",
      entry.content,
      entry.validUntilIso ?? null,
      entry.id
    );
  }

  deleteBotMemory(id: string): boolean {
    return this.run("DELETE FROM bot_memory WHERE id = ?", id) === 1;
  }

  searchMemory(
    match: string,
    options: {
      readonly botId?: string | undefined;
      readonly atIso: string;
      readonly limit: number;
    }
  ): readonly MemorySearchResult[] {
    const { botId, atIso, limit } = options;
    return this.rows(
      `SELECT memory_fts.entry_id, memory_fts.scope, memory_fts.bot_id, memory_fts.content,
         bot_memory.category, bot_memory.layer, snippet(memory_fts, 4, '', '', '…', 24) AS snippet
       FROM memory_fts
       LEFT JOIN bot_memory ON memory_fts.scope = 'bot' AND bot_memory.id = memory_fts.entry_id
       WHERE memory_fts MATCH ? AND (memory_fts.scope = 'account' OR (
         bot_memory.bot_id = COALESCE(?, bot_memory.bot_id) AND bot_memory.valid_from <= ?
         AND (bot_memory.valid_until IS NULL OR bot_memory.valid_until > ?)))
       ORDER BY memory_fts.rank, memory_fts.rowid DESC LIMIT ?`,
      match,
      botId ?? null,
      atIso,
      atIso,
      limit
    ).map(toMemorySearchResult);
  }

  insertMemoryProposal(proposal: MemoryProposalRecord): void {
    this.run(
      `INSERT INTO memory_proposals (id, scope, bot_id, key, category, layer, content,
         source_session_id, status, created_at_iso, resolved_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      proposal.id,
      proposal.scope,
      proposal.botId ?? null,
      proposal.key ?? null,
      proposal.category,
      proposal.layer,
      proposal.content,
      proposal.sourceSessionId ?? null,
      proposal.status,
      proposal.createdAtIso,
      proposal.resolvedAtIso ?? null
    );
  }

  getMemoryProposal(id: string): MemoryProposalRecord | undefined {
    const row = this.row("SELECT * FROM memory_proposals WHERE id = ?", id);
    return row === undefined ? undefined : toMemoryProposal(row);
  }

  listMemoryProposals(status?: MemoryProposalStatus): readonly MemoryProposalRecord[] {
    return this.rows(
      "SELECT * FROM memory_proposals WHERE status = COALESCE(?, status) ORDER BY seq DESC",
      status ?? null
    ).map(toMemoryProposal);
  }

  resolveMemoryProposal(
    id: string,
    status: "accepted" | "dismissed",
    resolvedAtIso: string
  ): boolean {
    return (
      this.run(
        `UPDATE memory_proposals SET status = ?, resolved_at_iso = ?
         WHERE id = ? AND status = 'pending'`,
        status,
        resolvedAtIso,
        id
      ) === 1
    );
  }

  insertNotification(notification: NotificationRecord): void {
    this.run(
      `INSERT INTO notifications (id, kind, title, body, bot_id, session_id, page_id, watch_id,
         approval_id, is_read, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      notification.id,
      notification.kind,
      notification.title,
      notification.body,
      notification.botId ?? null,
      notification.sessionId ?? null,
      notification.pageId ?? null,
      notification.watchId ?? null,
      notification.approvalId ?? null,
      flag(notification.read),
      notification.createdAtIso
    );
  }

  pruneNotifications(keep: number): void {
    this.run(
      `DELETE FROM notifications WHERE seq <=
         (SELECT seq FROM notifications ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
      keep
    );
  }

  getNotification(id: string): NotificationRecord | undefined {
    const row = this.row("SELECT * FROM notifications WHERE id = ?", id);
    return row === undefined ? undefined : toNotification(row);
  }

  listNotifications(unreadOnly: boolean, limit: number): readonly NotificationRecord[] {
    return this.rows(
      `SELECT * FROM notifications WHERE is_read = 0 OR ? = 0 ORDER BY seq DESC LIMIT ?`,
      flag(unreadOnly),
      limit
    ).map(toNotification);
  }

  countUnreadNotifications(): number {
    return this.count("SELECT COUNT(*) AS n FROM notifications WHERE is_read = 0");
  }

  markNotificationRead(id: string): void {
    this.run("UPDATE notifications SET is_read = 1 WHERE id = ?", id);
  }

  markAllNotificationsRead(): number {
    return this.run("UPDATE notifications SET is_read = 1 WHERE is_read = 0");
  }

  insertExpense({ record, externalId }: StoredExpense): void {
    this.run(
      `INSERT INTO expenses (id, external_id, spent_on, amount_cents, currency, merchant, category,
         note, source, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.id,
      externalId ?? null,
      record.date,
      record.amountCents,
      record.currency,
      record.merchant,
      record.category,
      record.note ?? null,
      record.source,
      record.createdAtIso
    );
  }

  getExpense(id: string): StoredExpense | undefined {
    const row = this.row("SELECT * FROM expenses WHERE id = ?", id);
    return row === undefined ? undefined : toStoredExpense(row);
  }

  updateExpense(record: ExpenseRecord): void {
    this.run(
      `UPDATE expenses SET spent_on = ?, amount_cents = ?, merchant = ?, category = ?, note = ?
       WHERE id = ?`,
      record.date,
      record.amountCents,
      record.merchant,
      record.category,
      record.note ?? null,
      record.id
    );
  }

  linkExpense(id: string, externalId: string): void {
    this.run("UPDATE expenses SET external_id = ? WHERE id = ?", externalId, id);
  }

  deleteExpense(id: string): void {
    this.run(
      `INSERT OR IGNORE INTO expense_deletions (external_id)
       SELECT external_id FROM expenses WHERE id = ? AND external_id IS NOT NULL`,
      id
    );
    this.run("DELETE FROM expenses WHERE id = ?", id);
  }

  mergeExpenses(own: ExpenseRecord, importedId: string, externalId: string): void {
    this.run("DELETE FROM expenses WHERE id = ?", importedId);
    this.updateExpense(own);
    this.linkExpense(own.id, externalId);
  }

  markDistinctExpenses(ownId: string, importedId: string): void {
    this.run(
      "INSERT OR IGNORE INTO expense_distinct_pairs (own_id, imported_id) VALUES (?, ?)",
      ownId,
      importedId
    );
  }

  hasExpenseTwin({ id, date, amountCents, currency }: ExpenseRecord, days: number): boolean {
    return (
      this.row(
        `SELECT own.id FROM expenses AS own
         WHERE own.currency = ? AND own.amount_cents = ? AND own.external_id IS NULL
           AND own.spent_on BETWEEN date(?, ?) AND date(?, ?)
           AND NOT EXISTS (SELECT 1 FROM expense_distinct_pairs AS pair
             WHERE pair.own_id = own.id AND pair.imported_id = ?)
         LIMIT 1`,
        currency,
        amountCents,
        date,
        `-${days} days`,
        date,
        `+${days} days`,
        id
      ) !== undefined
    );
  }

  listUnsettledExpenses(days: number, limit: number, offset: number): readonly ExpenseRecord[] {
    return this.rows(
      `SELECT own.* FROM expenses AS own
       WHERE own.external_id IS NULL AND EXISTS (
         SELECT 1 FROM expenses AS imported
         WHERE imported.currency = own.currency AND imported.amount_cents = own.amount_cents
           AND imported.spent_on BETWEEN date(own.spent_on, ?) AND date(own.spent_on, ?)
           AND imported.external_id IS NOT NULL AND imported.source = 'revolut'
           AND NOT EXISTS (SELECT 1 FROM expense_distinct_pairs AS pair
             WHERE pair.own_id = own.id AND pair.imported_id = imported.id))
       ORDER BY own.spent_on DESC, own.seq DESC LIMIT ? OFFSET ?`,
      `-${days} days`,
      `+${days} days`,
      limit,
      offset
    ).map((row) => toStoredExpense(row).record);
  }

  listImportedTwins(own: ExpenseRecord, days: number, limit: number): readonly ExpenseRecord[] {
    return this.rows(
      `SELECT imported.* FROM expenses AS imported
       WHERE imported.currency = ? AND imported.amount_cents = ?
         AND imported.spent_on BETWEEN date(?, ?) AND date(?, ?)
         AND imported.external_id IS NOT NULL AND imported.source = 'revolut'
         AND NOT EXISTS (SELECT 1 FROM expense_distinct_pairs AS pair
           WHERE pair.own_id = ? AND pair.imported_id = imported.id)
       ORDER BY ABS(julianday(imported.spent_on) - julianday(?)), imported.seq LIMIT ?`,
      own.currency,
      own.amountCents,
      own.date,
      `-${days} days`,
      own.date,
      `+${days} days`,
      own.id,
      own.date,
      limit
    ).map((row) => toStoredExpense(row).record);
  }

  listExpenses({ from, to }: { readonly from: string; readonly to: string }): readonly StoredExpense[] {
    return this.rows(
      "SELECT * FROM expenses WHERE spent_on BETWEEN ? AND ? ORDER BY spent_on DESC, seq DESC",
      from,
      to
    ).map(toStoredExpense);
  }

  hasExternalExpense(externalId: string): boolean {
    return (
      this.row(
        `SELECT external_id FROM expenses WHERE external_id = ?
         UNION SELECT external_id FROM expense_deletions WHERE external_id = ?`,
        externalId,
        externalId
      ) !== undefined
    );
  }

  firstExpenseDate(): string | undefined {
    const first = optional(this.row("SELECT MIN(spent_on) AS first FROM expenses")?.["first"]);
    return first === undefined ? undefined : String(first);
  }

  listExpenseCategories(): readonly string[] {
    return this.rows(
      "SELECT category FROM expenses GROUP BY category ORDER BY COUNT(*) DESC, category"
    ).map((row) => String(row["category"]));
  }

  getMerchantCategory(merchantKey: string): string | undefined {
    const row = this.row("SELECT category FROM expense_merchants WHERE merchant_key = ?", merchantKey);
    return row === undefined ? undefined : String(row["category"]);
  }

  saveMerchantCategory(merchantKey: string, category: string): void {
    this.run(
      `INSERT INTO expense_merchants (merchant_key, category) VALUES (?, ?)
       ON CONFLICT (merchant_key) DO UPDATE SET category = excluded.category`,
      merchantKey,
      category
    );
  }

  getExpenseSettings(): ExpenseSettings | undefined {
    const row = this.row("SELECT settings_json FROM expense_settings WHERE id = 1");
    return row === undefined ? undefined : ExpenseSettingsSchema.parse(parseJson(row["settings_json"]));
  }

  saveExpenseSettings(settings: ExpenseSettings): void {
    this.run(
      "INSERT OR REPLACE INTO expense_settings (id, settings_json) VALUES (1, ?)",
      JSON.stringify(settings)
    );
  }

  insertWebWatch(watch: WebWatchRecord): void {
    this.run(
      `INSERT INTO web_watches (id, bot_id, title, url, allowed_hosts_json, interval_minutes,
         enabled, created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      watch.id,
      watch.botId,
      watch.title,
      watch.url,
      JSON.stringify(watch.allowedHosts),
      watch.intervalMinutes,
      flag(watch.enabled),
      watch.createdAtIso,
      watch.updatedAtIso
    );
  }

  updateWebWatch(watch: WebWatchRecord): void {
    this.run(
      `UPDATE web_watches SET title = ?, url = ?, allowed_hosts_json = ?, interval_minutes = ?,
         enabled = ?, last_checked_at_iso = ?, last_changed_at_iso = ?, last_hash = ?,
         last_excerpt = ?, last_diff = ?, last_error = ?, updated_at_iso = ?
       WHERE id = ?`,
      watch.title,
      watch.url,
      JSON.stringify(watch.allowedHosts),
      watch.intervalMinutes,
      flag(watch.enabled),
      watch.lastCheckedAtIso ?? null,
      watch.lastChangedAtIso ?? null,
      watch.lastHash ?? null,
      watch.lastExcerpt ?? null,
      watch.lastDiff ?? null,
      watch.lastError ?? null,
      watch.updatedAtIso,
      watch.id
    );
  }

  getWebWatch(id: string): WebWatchRecord | undefined {
    const row = this.row("SELECT * FROM web_watches WHERE id = ?", id);
    return row === undefined ? undefined : toWebWatch(row);
  }

  listWebWatches(botId?: string): readonly WebWatchRecord[] {
    return this.rows(
      "SELECT * FROM web_watches WHERE bot_id = COALESCE(?, bot_id) ORDER BY seq",
      botId ?? null
    ).map(toWebWatch);
  }

  listDueWebWatches(atIso: string, limit: number): readonly WebWatchRecord[] {
    return this.rows(
      `SELECT * FROM web_watches
       WHERE enabled = 1 AND (last_checked_at_iso IS NULL
         OR unixepoch(last_checked_at_iso) + interval_minutes * 60 <= unixepoch(?))
       ORDER BY last_checked_at_iso NULLS FIRST, seq LIMIT ?`,
      atIso,
      limit
    ).map(toWebWatch);
  }

  claimWebWatch(id: string, lastCheckedAtIso: string | undefined, atIso: string): boolean {
    return (
      this.run(
        `UPDATE web_watches SET last_checked_at_iso = ?
         WHERE id = ? AND enabled = 1 AND last_checked_at_iso IS ?`,
        atIso,
        id,
        lastCheckedAtIso ?? null
      ) === 1
    );
  }

  deleteWebWatch(id: string): boolean {
    return this.run("DELETE FROM web_watches WHERE id = ?", id) === 1;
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
      `INSERT INTO approval_rules (id, kind, action_pattern, bound_skill_hash, bound_destination,
         locked_by_owner)
       VALUES (?, ?, ?, ?, ?, ?)`,
      rule.id,
      rule.kind,
      rule.actionPattern,
      rule.kind === "allow_automatically" ? (rule.boundSkillHash ?? null) : null,
      rule.kind === "allow_automatically" ? (rule.boundDestination ?? null) : null,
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

  insertProposedAction(approvalId: string, { routineName, action }: ProposedAction): void {
    this.run(
      "INSERT INTO proposed_actions (approval_id, routine_name, action_json) VALUES (?, ?, ?)",
      approvalId,
      routineName,
      JSON.stringify(action)
    );
  }

  takeProposedAction(approvalId: string): ProposedAction | undefined {
    const row = this.row(
      "DELETE FROM proposed_actions WHERE approval_id = ? AND state = 'waiting' RETURNING *",
      approvalId
    );
    return row === undefined ? undefined : toProposedAction(row);
  }

  allowProposedAction(approvalId: string, claimOwner: string): ProposedAction | undefined {
    const row = this.row(
      `UPDATE proposed_actions SET state = 'allowed', claim_owner = ?
       WHERE approval_id = ? AND state = 'waiting' RETURNING *`,
      claimOwner,
      approvalId
    );
    return row === undefined ? undefined : toProposedAction(row);
  }

  startProposedAction(approvalId: string, claimOwner: string, previousOwner = claimOwner): boolean {
    return (
      this.run(
        `UPDATE proposed_actions SET state = 'running', claim_owner = ?
         WHERE approval_id = ? AND state = 'allowed' AND claim_owner = ?`,
        claimOwner,
        approvalId,
        previousOwner
      ) === 1
    );
  }

  listAllowedActions(): readonly AllowedAction[] {
    return this.rows("SELECT * FROM proposed_actions WHERE state != 'waiting'").map((row) => ({
      ...toProposedAction(row),
      approvalId: String(row["approval_id"]),
      isStarted: row["state"] === "running",
      claimOwner: String(row["claim_owner"])
    }));
  }

  deleteProposedAction(approvalId: string): boolean {
    return this.run("DELETE FROM proposed_actions WHERE approval_id = ?", approvalId) === 1;
  }

  markSharedMessage(messageId: string, links: readonly string[]): void {
    this.run(
      "INSERT INTO shared_messages (message_id, links_json) VALUES (?, ?)",
      messageId,
      JSON.stringify(links)
    );
  }

  getSharedLinks(messageId: string): readonly string[] | undefined {
    const row = this.row("SELECT links_json FROM shared_messages WHERE message_id = ?", messageId);
    const links = row === undefined ? undefined : parseJson(row["links_json"]);
    return Array.isArray(links)
      ? links.filter((link): link is string => typeof link === "string")
      : undefined;
  }

  listOpenApprovals(
    action: Pick<PendingApprovalRecord, "sessionId" | "botId" | "actionKey" | "originatingUser">,
    resolvedAfterIso: string
  ): readonly PendingApprovalRecord[] {
    return this.rows(
      `SELECT * FROM approvals
       WHERE session_id = ? AND bot_id = ? AND action_key = ? AND originating_user = ?
         AND is_background_routine = 0 AND is_proactive_background = 0
         AND (status = 'pending' OR (status = 'allow_once' AND resolved_at > ?))
         AND NOT EXISTS (SELECT 1 FROM capability_tokens WHERE approval_id = approvals.id)
       ORDER BY seq DESC`,
      action.sessionId,
      action.botId,
      action.actionKey,
      action.originatingUser,
      resolvedAfterIso
    ).map(toApproval);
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

  expirePendingApprovalsByActionPrefix(
    actionPrefix: string,
    resolvedAtIso: string
  ): readonly PendingApprovalRecord[] {
    const escaped = actionPrefix.toLowerCase().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
    return this.rows(
      `UPDATE approvals SET status = 'expired', resolved_at = ?
       WHERE status = 'pending' AND lower(action_key) LIKE ? ESCAPE '\\' RETURNING *`,
      resolvedAtIso,
      `${escaped}%`
    ).map(toApproval);
  }

  expirePendingApprovalsBySkillHash(
    skillHash: string,
    resolvedAtIso: string
  ): readonly PendingApprovalRecord[] {
    return this.rows(
      `UPDATE approvals SET status = 'expired', resolved_at = ?
       WHERE status = 'pending' AND lower(action_key) LIKE 'mcp.%'
         AND json_extract(parameters_json, '$.target.skillHash') = ? RETURNING *`,
      resolvedAtIso,
      skillHash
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

  listCheckpointsAtStep(
    stepIndex: number,
    status: CheckpointRecord["status"]
  ): readonly CheckpointRecord[] {
    return this.rows(
      "SELECT * FROM checkpoints WHERE step_index = ? AND status = ?",
      stepIndex,
      status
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

  saveSandboxZone(spec: SandboxZoneSpec, atIso: string): void {
    this.run(
      `INSERT INTO sandbox_zones (zone_id, label, network_policy, allowed_hosts_json,
         idle_hibernate_seconds, updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (zone_id) DO UPDATE SET
         label = excluded.label, network_policy = excluded.network_policy,
         allowed_hosts_json = excluded.allowed_hosts_json,
         idle_hibernate_seconds = excluded.idle_hibernate_seconds,
         updated_at_iso = excluded.updated_at_iso`,
      spec.zoneId,
      spec.label,
      spec.networkPolicy,
      JSON.stringify(spec.allowedHosts),
      spec.idleHibernateSeconds,
      atIso
    );
  }

  listSandboxZones(): readonly SandboxZoneSpec[] {
    return this.rows("SELECT * FROM sandbox_zones ORDER BY rowid").map(toSandboxZone);
  }

  deleteSandboxZone(zoneId: string): boolean {
    return this.run("DELETE FROM sandbox_zones WHERE zone_id = ?", zoneId) > 0;
  }

  insertMcpServer(server: McpServerRecord): void {
    this.run(
      `INSERT INTO mcp_servers (id, name, transport, endpoint_url, command, args_json,
         vault_secret_id, network_policy, allowed_hosts_json, enabled, tools_json, created_at_iso,
         updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      server.id,
      server.name,
      server.transport,
      server.endpointUrl ?? null,
      server.command ?? null,
      server.args === undefined ? null : JSON.stringify(server.args),
      server.vaultSecretId ?? null,
      server.networkPolicy,
      JSON.stringify(server.allowedHosts),
      flag(server.enabled),
      JSON.stringify(server.tools),
      server.createdAtIso,
      server.updatedAtIso
    );
  }

  updateMcpServer(server: McpServerRecord): void {
    this.run(
      `UPDATE mcp_servers SET name = ?, endpoint_url = ?, command = ?, args_json = ?,
         vault_secret_id = ?, network_policy = ?, allowed_hosts_json = ?, enabled = ?,
         tools_json = ?, updated_at_iso = ?
       WHERE id = ?`,
      server.name,
      server.endpointUrl ?? null,
      server.command ?? null,
      server.args === undefined ? null : JSON.stringify(server.args),
      server.vaultSecretId ?? null,
      server.networkPolicy,
      JSON.stringify(server.allowedHosts),
      flag(server.enabled),
      JSON.stringify(server.tools),
      server.updatedAtIso,
      server.id
    );
  }

  getMcpServer(id: string): McpServerRecord | undefined {
    const row = this.row("SELECT * FROM mcp_servers WHERE id = ?", id);
    return row === undefined ? undefined : toMcpServer(row);
  }

  listMcpServers(): readonly McpServerRecord[] {
    return this.rows("SELECT * FROM mcp_servers ORDER BY seq").map(toMcpServer);
  }

  deleteMcpServer(id: string): boolean {
    return this.run("DELETE FROM mcp_servers WHERE id = ?", id) === 1;
  }

  insertCapabilityToken(
    tokenHash: string,
    binding: CapabilityBinding,
    expiresAtIso: string
  ): boolean {
    return (
      this.run(
        `INSERT INTO capability_tokens (token_hash, approval_id, bot_id, tool_call_id, action_key,
           params_hash, target_host, target_path, http_method, skill_hash, expires_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (approval_id) DO NOTHING`,
        tokenHash,
        binding.approvalId,
        binding.botId,
        binding.toolCallId,
        binding.actionKey,
        binding.paramsHash,
        binding.targetHost,
        binding.targetPath,
        binding.httpMethod,
        binding.skillHash,
        expiresAtIso
      ) === 1
    );
  }

  spendApproval(tokenHash: string, binding: CapabilityBinding, atIso: string): boolean {
    return this.transaction(
      () =>
        this.insertCapabilityToken(tokenHash, binding, atIso) &&
        this.run(
          "UPDATE capability_tokens SET consumed_at_iso = ? WHERE token_hash = ?",
          atIso,
          tokenHash
        ) === 1
    );
  }

  consumeCapabilityToken(tokenHash: string, binding: CapabilityBinding, atIso: string): boolean {
    return (
      this.run(
        `UPDATE capability_tokens SET consumed_at_iso = ?
         WHERE token_hash = ? AND consumed_at_iso IS NULL AND expires_at_iso > ?
           AND approval_id = ? AND bot_id = ? AND tool_call_id = ? AND action_key = ?
           AND params_hash = ? AND target_host = ? AND target_path = ? AND http_method = ?
           AND skill_hash = ?`,
        atIso,
        tokenHash,
        atIso,
        binding.approvalId,
        binding.botId,
        binding.toolCallId,
        binding.actionKey,
        binding.paramsHash,
        binding.targetHost,
        binding.targetPath,
        binding.httpMethod,
        binding.skillHash
      ) === 1
    );
  }

  insertVaultSecret({ metadata, sealedValue }: SealedVaultSecret): void {
    this.run(
      `INSERT INTO vault_secrets (id, name, sealed_value, allowed_hosts_json, injection_header,
         injection_prefix, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      metadata.id,
      metadata.name,
      sealedValue,
      JSON.stringify(metadata.allowedHosts),
      metadata.injectionHeader,
      metadata.injectionPrefix,
      metadata.createdAtIso
    );
  }

  getVaultSecret(id: string): SealedVaultSecret | undefined {
    const row = this.row("SELECT * FROM vault_secrets WHERE id = ?", id);
    return row === undefined ? undefined : toVaultSecret(row);
  }

  listVaultSecrets(): readonly VaultSecretMetadata[] {
    return this.rows("SELECT * FROM vault_secrets ORDER BY seq").map(
      (row) => toVaultSecret(row).metadata
    );
  }

  rotateVaultSecret(id: string, sealedValue: string, atIso: string): void {
    this.run(
      "UPDATE vault_secrets SET sealed_value = ?, rotated_at_iso = ? WHERE id = ?",
      sealedValue,
      atIso,
      id
    );
  }

  touchVaultSecret(id: string, atIso: string): void {
    this.run("UPDATE vault_secrets SET last_used_at_iso = ? WHERE id = ?", atIso, id);
  }

  deleteVaultSecret(id: string): boolean {
    return this.run("DELETE FROM vault_secrets WHERE id = ?", id) === 1;
  }

  hasSealedValues(): boolean {
    const row = this.row(
      `SELECT EXISTS (SELECT 1 FROM vault_secrets) OR EXISTS (SELECT 1 FROM inference_hooks)
         OR EXISTS (SELECT 1 FROM routine_triggers WHERE sealed_secret IS NOT NULL)
         OR EXISTS (SELECT 1 FROM google_oauth) AS found`
    );
    return row?.["found"] === 1;
  }

  getGoogleOAuth(): SealedGoogleOAuth | undefined {
    const row = this.row("SELECT sealed_client, sealed_connection FROM google_oauth WHERE id = 1");
    const sealedConnection = optional(row?.["sealed_connection"]);
    return row === undefined
      ? undefined
      : {
          sealedClient: String(row["sealed_client"]),
          ...(sealedConnection === undefined ? {} : { sealedConnection: String(sealedConnection) })
        };
  }

  saveGoogleClient(sealedClient: string): void {
    this.run(
      `INSERT INTO google_oauth (id, sealed_client) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET sealed_client = excluded.sealed_client`,
      sealedClient
    );
  }

  saveGoogleConnection(sealedConnection: string | null): void {
    this.run("UPDATE google_oauth SET sealed_connection = ? WHERE id = 1", sealedConnection);
  }

  deleteGoogleOAuth(): void {
    this.run("DELETE FROM google_oauth WHERE id = 1");
  }

  insertHook({ record, encryptedSecret }: SealedInferenceHook): void {
    this.run(
      `INSERT INTO inference_hooks (id, name, stage, endpoint_url, encrypted_secret, timeout_ms,
         shadow_mode, failure_policy, kill_switch, failure_threshold, cooldown_seconds, enabled,
         created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      record.id,
      record.name,
      record.stage,
      record.endpointUrl,
      encryptedSecret,
      record.timeoutMs,
      flag(record.shadowMode),
      record.failurePolicy,
      flag(record.killSwitch),
      record.failureThreshold,
      record.cooldownSeconds,
      flag(record.enabled),
      record.createdAtIso,
      record.updatedAtIso
    );
  }

  updateHook(record: InferenceHookRecord): void {
    this.run(
      `UPDATE inference_hooks SET name = ?, endpoint_url = ?, timeout_ms = ?, shadow_mode = ?,
         failure_policy = ?, kill_switch = ?, failure_threshold = ?, cooldown_seconds = ?,
         enabled = ?, updated_at_iso = ?
       WHERE id = ?`,
      record.name,
      record.endpointUrl,
      record.timeoutMs,
      flag(record.shadowMode),
      record.failurePolicy,
      flag(record.killSwitch),
      record.failureThreshold,
      record.cooldownSeconds,
      flag(record.enabled),
      record.updatedAtIso,
      record.id
    );
  }

  rotateHookSecret(id: string, encryptedSecret: string, atIso: string): void {
    this.run(
      "UPDATE inference_hooks SET encrypted_secret = ?, updated_at_iso = ? WHERE id = ?",
      encryptedSecret,
      atIso,
      id
    );
  }

  getHook(id: string): SealedInferenceHook | undefined {
    const row = this.row("SELECT * FROM inference_hooks WHERE id = ?", id);
    return row === undefined ? undefined : toHook(row);
  }

  listHooks(): readonly InferenceHookRecord[] {
    return this.rows("SELECT * FROM inference_hooks ORDER BY seq").map((row) => toHook(row).record);
  }

  listEnabledHooks(stage: InferenceHookStage): readonly SealedInferenceHook[] {
    return this.rows(
      "SELECT * FROM inference_hooks WHERE stage = ? AND enabled = 1 ORDER BY seq",
      stage
    ).map(toHook);
  }

  deleteHook(id: string): boolean {
    return this.run("DELETE FROM inference_hooks WHERE id = ?", id) === 1;
  }

  countHookFailure(id: string): InferenceHookRecord | undefined {
    const row = this.row(
      `UPDATE inference_hooks SET consecutive_failures = consecutive_failures + 1
       WHERE id = ? RETURNING *`,
      id
    );
    return row === undefined ? undefined : toHook(row).record;
  }

  openHookCircuit(id: string, atIso: string): void {
    this.run("UPDATE inference_hooks SET circuit_opened_at_iso = ? WHERE id = ?", atIso, id);
  }

  clearHookFailures(id: string): void {
    this.run(
      `UPDATE inference_hooks SET consecutive_failures = 0
       WHERE id = ? AND consecutive_failures > 0 AND circuit_opened_at_iso IS NULL`,
      id
    );
  }

  claimHookTrial(
    trial: HookTrial,
    times: { readonly openedBeforeIso: string; readonly nowIso: string }
  ): boolean {
    return (
      this.run(
        `UPDATE inference_hooks SET trial_leased_until_iso = ?
         WHERE id = ? AND circuit_opened_at_iso IS NOT NULL AND circuit_opened_at_iso <= ?
           AND (trial_leased_until_iso IS NULL OR trial_leased_until_iso <= ?)`,
        trial.leasedUntilIso,
        trial.id,
        times.openedBeforeIso,
        times.nowIso
      ) === 1
    );
  }

  failHookTrial(trial: HookTrial, atIso: string): boolean {
    return (
      this.run(
        `UPDATE inference_hooks SET consecutive_failures = consecutive_failures + 1,
           circuit_opened_at_iso = ?, trial_leased_until_iso = NULL
         WHERE id = ? AND trial_leased_until_iso = ?`,
        atIso,
        trial.id,
        trial.leasedUntilIso
      ) === 1
    );
  }

  passHookTrial(trial: HookTrial): boolean {
    return (
      this.run(
        `UPDATE inference_hooks SET consecutive_failures = 0, circuit_opened_at_iso = NULL,
           trial_leased_until_iso = NULL
         WHERE id = ? AND trial_leased_until_iso = ?`,
        trial.id,
        trial.leasedUntilIso
      ) === 1
    );
  }

  resetHookCircuit(id: string): void {
    this.run(
      `UPDATE inference_hooks SET consecutive_failures = 0, circuit_opened_at_iso = NULL,
         trial_leased_until_iso = NULL
       WHERE id = ?`,
      id
    );
  }

  recordHookProbe(
    id: string,
    probe: {
      readonly status: "healthy" | "unhealthy";
      readonly atIso: string;
      readonly latencyMs: number;
    }
  ): void {
    this.run(
      `UPDATE inference_hooks SET last_probe_status = ?, last_probe_at_iso = ?,
         last_probe_latency_ms = ?
       WHERE id = ?`,
      probe.status,
      probe.atIso,
      probe.latencyMs,
      id
    );
  }

  getProactivity(botId: string): ProactivityState | undefined {
    const row = this.row(
      "SELECT proactivity_enabled, proactivity_rejected_at FROM bots WHERE id = ?",
      botId
    );
    return row === undefined
      ? undefined
      : ProactivityStateSchema.parse({
          botId,
          enabled: row["proactivity_enabled"] === 1,
          rejectedAtIso: optional(row["proactivity_rejected_at"])
        });
  }

  setProactivity(state: ProactivityState): void {
    this.run(
      "UPDATE bots SET proactivity_enabled = ?, proactivity_rejected_at = ? WHERE id = ?",
      flag(state.enabled),
      state.rejectedAtIso ?? null,
      state.botId
    );
  }

  getAutomationSession(owner: AutomationSessionOwner, ownerId: string): string | undefined {
    const row = this.row(
      "SELECT session_id FROM automation_sessions WHERE owner_kind = ? AND owner_id = ?",
      owner,
      ownerId
    );
    return row === undefined ? undefined : String(row["session_id"]);
  }

  insertAutomationSession(
    owner: AutomationSessionOwner,
    ownerId: string,
    sessionId: string
  ): void {
    this.run(
      "INSERT INTO automation_sessions (owner_kind, owner_id, session_id) VALUES (?, ?, ?)",
      owner,
      ownerId,
      sessionId
    );
  }

  deleteAutomationSession(owner: AutomationSessionOwner, ownerId: string): void {
    this.run(
      "DELETE FROM automation_sessions WHERE owner_kind = ? AND owner_id = ?",
      owner,
      ownerId
    );
  }

  insertSkill(skill: SkillRecord): void {
    this.run(
      `INSERT INTO skills (id, title, scope, bot_id, when_to_apply, inputs_and_access,
         steps_and_decision_rules, validation, delivery_format, approval_actions, content_hash,
         version, is_published, synced_from_skill_id, synced_version, created_at_iso,
         updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      skill.id,
      skill.title,
      skill.scope,
      skill.botId ?? null,
      skill.whenToApply,
      skill.inputsAndAccess,
      skill.stepsAndDecisionRules,
      skill.validation,
      skill.deliveryFormat,
      skill.approvalActions,
      skill.contentHash,
      skill.version,
      flag(skill.isPublished),
      skill.syncedFromSkillId ?? null,
      skill.syncedVersion ?? null,
      skill.createdAtIso,
      skill.updatedAtIso
    );
  }

  updateSkill(skill: SkillRecord): void {
    this.run(
      `UPDATE skills SET title = ?, when_to_apply = ?, inputs_and_access = ?,
         steps_and_decision_rules = ?, validation = ?, delivery_format = ?, approval_actions = ?,
         content_hash = ?, version = ?, is_published = ?, synced_version = ?, updated_at_iso = ?
       WHERE id = ?`,
      skill.title,
      skill.whenToApply,
      skill.inputsAndAccess,
      skill.stepsAndDecisionRules,
      skill.validation,
      skill.deliveryFormat,
      skill.approvalActions,
      skill.contentHash,
      skill.version,
      flag(skill.isPublished),
      skill.syncedVersion ?? null,
      skill.updatedAtIso,
      skill.id
    );
  }

  getSkill(id: string): SkillRecord | undefined {
    const row = this.row("SELECT * FROM skills WHERE id = ?", id);
    return row === undefined ? undefined : toSkill(row);
  }

  findSyncedSkill(sourceSkillId: string, botId: string): SkillRecord | undefined {
    const row = this.row(
      "SELECT * FROM skills WHERE synced_from_skill_id = ? AND bot_id = ?",
      sourceSkillId,
      botId
    );
    return row === undefined ? undefined : toSkill(row);
  }

  listSkills(filter: SkillFilter): readonly SkillRecord[] {
    const isPublished = filter.isPublished === undefined ? null : flag(filter.isPublished);
    return this.rows(
      `SELECT * FROM skills
       WHERE scope = COALESCE(?, scope) AND (? IS NULL OR bot_id = ?)
         AND is_published = COALESCE(?, is_published)
       ORDER BY seq`,
      filter.scope ?? null,
      filter.botId ?? null,
      filter.botId ?? null,
      isPublished
    ).map(toSkill);
  }

  deleteSkill(id: string): boolean {
    return this.run("DELETE FROM skills WHERE id = ?", id) === 1;
  }

  detachSkillFromRoutines(skillId: string, atIso: string): number {
    return this.run(
      "UPDATE routines SET skill_id = NULL, updated_at_iso = ? WHERE skill_id = ?",
      atIso,
      skillId
    );
  }

  insertRoutine(routine: StoredRoutineRecord): void {
    this.run(
      `INSERT INTO routines (id, bot_id, name, instructions, skill_id, execution_mode,
         code_script_json, reads_json, enabled, created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      routine.id,
      routine.botId,
      routine.name,
      routine.instructions,
      routine.skillId ?? null,
      routine.executionMode,
      scriptJson(routine),
      readsJson(routine),
      flag(routine.enabled),
      routine.createdAtIso,
      routine.updatedAtIso
    );
  }

  updateRoutine(routine: StoredRoutineRecord): void {
    this.run(
      `UPDATE routines SET name = ?, instructions = ?, skill_id = ?, execution_mode = ?,
         code_script_json = ?, reads_json = ?, enabled = ?, updated_at_iso = ?
       WHERE id = ?`,
      routine.name,
      routine.instructions,
      routine.skillId ?? null,
      routine.executionMode,
      scriptJson(routine),
      readsJson(routine),
      flag(routine.enabled),
      routine.updatedAtIso,
      routine.id
    );
  }

  getRoutine(id: string): StoredRoutineRecord | undefined {
    const row = this.row("SELECT * FROM routines WHERE id = ?", id);
    return row === undefined ? undefined : toRoutine(row, this.listRoutineTriggers(id));
  }

  listRoutines(botId?: string): readonly StoredRoutineRecord[] {
    return this.rows(
      "SELECT * FROM routines WHERE bot_id = COALESCE(?, bot_id) ORDER BY seq",
      botId ?? null
    ).map((row) => toRoutine(row, this.listRoutineTriggers(String(row["id"]))));
  }

  countRoutines(botId: string): number {
    return this.count("SELECT COUNT(*) AS n FROM routines WHERE bot_id = ?", botId);
  }

  getRoutineSummary(): { readonly activeCount: number; readonly nextRunAtIso?: string } {
    const nextRunAtIso = this.row(
      `SELECT MIN(next_run_at_iso) AS next_run FROM routine_triggers
       JOIN routines ON routines.id = routine_triggers.routine_id
       WHERE routine_triggers.kind IN ('schedule', 'clock') AND routine_triggers.enabled = 1
         AND routines.enabled = 1`
    )?.["next_run"];
    return {
      activeCount: this.count("SELECT COUNT(*) AS n FROM routines WHERE enabled = 1"),
      ...(typeof nextRunAtIso === "string" ? { nextRunAtIso } : {})
    };
  }

  deleteRoutine(id: string): boolean {
    return this.run("DELETE FROM routines WHERE id = ?", id) === 1;
  }

  private count(sql: string, ...parameters: SQLInputValue[]): number {
    return Number(this.row(sql, ...parameters)?.["n"]);
  }

  insertRoutineTrigger(trigger: RoutineTriggerRecord, sealedSecret?: string): void {
    const event = trigger.kind === "event" ? trigger : undefined;
    const clock = trigger.kind === "clock" ? trigger : undefined;
    const interval = trigger.kind === "schedule" ? trigger : event;
    const timed = trigger.kind === "webhook" ? undefined : trigger;
    this.run(
      `INSERT INTO routine_triggers (id, routine_id, kind, enabled, source, filter, watch_url,
         interval_minutes, local_time, repeat, week_days_json, local_date, time_zone,
         next_run_at_iso, sealed_secret, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      trigger.id,
      trigger.routineId,
      trigger.kind,
      flag(trigger.enabled),
      event?.source ?? null,
      event?.filter ?? null,
      event?.watchUrl ?? null,
      interval?.intervalMinutes ?? null,
      clock?.time ?? null,
      clock?.repeat ?? null,
      clock?.days === undefined ? null : JSON.stringify(clock.days),
      clock?.date ?? null,
      clock?.timeZone ?? null,
      timed?.nextRunAtIso ?? null,
      sealedSecret ?? null,
      trigger.createdAtIso
    );
  }

  getRoutineTrigger(routineId: string, triggerId: string): RoutineTriggerRecord | undefined {
    const row = this.row(
      "SELECT * FROM routine_triggers WHERE id = ? AND routine_id = ?",
      triggerId,
      routineId
    );
    return row === undefined ? undefined : toRoutineTrigger(row);
  }

  private listRoutineTriggers(routineId: string): readonly RoutineTriggerRecord[] {
    return this.rows(
      "SELECT * FROM routine_triggers WHERE routine_id = ? ORDER BY seq",
      routineId
    ).map(toRoutineTrigger);
  }

  listDueRoutineTriggers(atIso: string): readonly RoutineTriggerRecord[] {
    return this.rows(
      `SELECT routine_triggers.* FROM routine_triggers
       JOIN routines ON routines.id = routine_triggers.routine_id
       WHERE routine_triggers.enabled = 1 AND routines.enabled = 1 AND next_run_at_iso <= ?
       ORDER BY next_run_at_iso, routine_triggers.seq`,
      atIso
    ).map(toRoutineTrigger);
  }

  countWatchTriggers(): number {
    return this.count("SELECT COUNT(*) AS n FROM routine_triggers WHERE source = 'watch'");
  }

  rescheduleRoutineTrigger(triggerId: string, nextRunAtIso: string | undefined): void {
    this.run(
      "UPDATE routine_triggers SET next_run_at_iso = ? WHERE id = ?",
      nextRunAtIso ?? null,
      triggerId
    );
  }

  claimDueRoutineTrigger(
    triggerId: string,
    dueAtIso: string,
    nextRunAtIso: string | undefined
  ): boolean {
    return (
      this.run(
        `UPDATE routine_triggers SET next_run_at_iso = ?
         WHERE id = ? AND enabled = 1 AND next_run_at_iso = ?
           AND EXISTS (
             SELECT 1 FROM routines WHERE id = routine_triggers.routine_id AND enabled = 1
           )`,
        nextRunAtIso ?? null,
        triggerId,
        dueAtIso
      ) === 1
    );
  }

  deleteRoutineTrigger(triggerId: string): void {
    this.run("DELETE FROM routine_triggers WHERE id = ?", triggerId);
  }

  listSealedWebhookTriggers(routineId: string): readonly SealedWebhookTrigger[] {
    return this.rows(
      "SELECT * FROM routine_triggers WHERE routine_id = ? AND kind = 'webhook' ORDER BY seq",
      routineId
    ).map((row) => ({
      triggerId: String(row["id"]),
      enabled: row["enabled"] === 1,
      sealedSecret: String(row["sealed_secret"])
    }));
  }

  rotateWebhookSecret(triggerId: string, sealedSecret: string, atIso: string): void {
    this.run(
      "UPDATE routine_triggers SET sealed_secret = ?, secret_rotated_at_iso = ? WHERE id = ?",
      sealedSecret,
      atIso,
      triggerId
    );
  }

  countReservedRuns(sinceIso: string, routineId?: string): number {
    return this.count(
      `SELECT COUNT(*) AS n FROM routine_run_ledger
       WHERE reserved_at_iso > ? AND routine_id = COALESCE(?, routine_id)`,
      sinceIso,
      routineId ?? null
    );
  }

  pruneRunLedger(beforeIso: string): void {
    this.run("DELETE FROM routine_run_ledger WHERE reserved_at_iso < ?", beforeIso);
  }

  insertRoutineRun(run: RoutineRunRecord, claimOwner: string): void {
    this.transaction(() => {
      this.run(
        "INSERT INTO routine_run_ledger (run_id, routine_id, reserved_at_iso) VALUES (?, ?, ?)",
        run.id,
        run.routineId,
        run.startedAtIso
      );
      this.run(
        `INSERT INTO routine_runs (id, routine_id, origin, trigger_id, session_id, status,
           claim_owner, started_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        run.id,
        run.routineId,
        run.origin,
        run.triggerId ?? null,
        run.sessionId,
        run.status,
        claimOwner,
        run.startedAtIso
      );
      this.pruneRoutineRuns(run.routineId);
    });
  }

  finishRoutineRun(run: RoutineRunRecord): boolean {
    return this.transaction(() => {
      const changed = this.run(
        `UPDATE routine_runs SET status = ?, turn_id = ?, error = ?, finished_at_iso = ?
         WHERE id = ? AND status = 'running'`,
        run.status,
        run.turnId ?? null,
        run.error ?? null,
        run.finishedAtIso ?? null,
        run.id
      );
      this.pruneRoutineRuns(run.routineId);
      return changed === 1;
    });
  }

  private pruneRoutineRuns(routineId: string): void {
    this.run(
      `DELETE FROM routine_runs
       WHERE routine_id = ? AND status != 'running' AND seq NOT IN (
         SELECT seq FROM routine_runs WHERE routine_id = ? ORDER BY seq DESC LIMIT ?
       )`,
      routineId,
      routineId,
      MAX_RUN_HISTORY_PER_ROUTINE
    );
  }

  listRoutineRuns(routineId: string): readonly RoutineRunRecord[] {
    return this.rows(
      "SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY seq DESC LIMIT ?",
      routineId,
      MAX_RUN_HISTORY_PER_ROUTINE
    ).map(toRoutineRun);
  }

  listRunningRoutineRuns(): readonly {
    readonly run: RoutineRunRecord;
    readonly claimOwner: string;
  }[] {
    return this.rows("SELECT * FROM routine_runs WHERE status = 'running' ORDER BY seq").map(
      (row) => ({ run: toRoutineRun(row), claimOwner: String(row["claim_owner"]) })
    );
  }

  insertPage(page: PageRecord): void {
    this.run(
      `INSERT INTO pages (id, bot_id, title, summary, blocks_json, version, created_at_iso,
         updated_at_iso, last_refreshed_at_iso, pinned_to_today, icon, data_binding_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      page.id,
      page.botId,
      page.title,
      page.summary,
      JSON.stringify(page.blocks),
      page.version,
      page.createdAtIso,
      page.updatedAtIso,
      page.lastRefreshedAtIso,
      flag(page.pinnedToToday),
      page.icon ?? null,
      dataBindingJson(page)
    );
  }

  updatePage(page: PageRecord): void {
    this.run(
      `UPDATE pages SET title = ?, summary = ?, blocks_json = ?, version = ?, updated_at_iso = ?,
         last_refreshed_at_iso = ?, pinned_to_today = ?, icon = ?, data_binding_json = ?
       WHERE id = ?`,
      page.title,
      page.summary,
      JSON.stringify(page.blocks),
      page.version,
      page.updatedAtIso,
      page.lastRefreshedAtIso,
      flag(page.pinnedToToday),
      page.icon ?? null,
      dataBindingJson(page),
      page.id
    );
  }

  getPage(id: string): PageRecord | undefined {
    const row = this.row("SELECT * FROM pages WHERE id = ?", id);
    return row === undefined ? undefined : toPage(row, this.listPageComments(id));
  }

  listPages(botId?: string): readonly PageRecord[] {
    return this.rows(
      "SELECT * FROM pages WHERE bot_id = COALESCE(?, bot_id) ORDER BY seq",
      botId ?? null
    ).map((row) => toPage(row, this.listPageComments(String(row["id"]))));
  }

  deletePage(id: string): boolean {
    return this.run("DELETE FROM pages WHERE id = ?", id) === 1;
  }

  insertPageComment(pageId: string, comment: PageCommentRecord): void {
    this.run(
      `INSERT INTO page_comments (id, page_id, block_id, author, comment, replaced_block,
         created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      comment.id,
      pageId,
      comment.blockId,
      comment.author,
      comment.comment,
      flag(comment.replacedBlock),
      comment.createdAtIso
    );
  }

  private listPageComments(pageId: string): readonly PageCommentRecord[] {
    return this.rows("SELECT * FROM page_comments WHERE page_id = ? ORDER BY seq", pageId).map(
      toPageComment
    );
  }

  listProviderEndpoints(): readonly ProviderEndpointRecord[] {
    return this.rows("SELECT * FROM provider_endpoints ORDER BY seq").map(toProviderEndpoint);
  }

  getProviderEndpoint(id: string): ProviderEndpointRecord | undefined {
    const row = this.row("SELECT * FROM provider_endpoints WHERE id = ?", id);
    return row === undefined ? undefined : toProviderEndpoint(row);
  }

  insertProviderEndpoint(endpoint: ProviderEndpointRecord): void {
    this.run(
      `INSERT INTO provider_endpoints (id, name, preset, kind, base_url, default_model,
         vault_secret_id, allow_loopback, enabled, created_at_iso, updated_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      endpoint.id,
      endpoint.name,
      endpoint.preset,
      endpoint.kind,
      endpoint.baseUrl,
      endpoint.defaultModel,
      endpoint.vaultSecretId ?? null,
      flag(endpoint.allowLoopback),
      flag(endpoint.enabled),
      endpoint.createdAtIso,
      endpoint.updatedAtIso
    );
  }

  updateProviderEndpoint(endpoint: ProviderEndpointRecord): void {
    this.run(
      `UPDATE provider_endpoints SET name = ?, preset = ?, kind = ?, base_url = ?,
         default_model = ?, vault_secret_id = ?, allow_loopback = ?, enabled = ?,
         updated_at_iso = ?
       WHERE id = ?`,
      endpoint.name,
      endpoint.preset,
      endpoint.kind,
      endpoint.baseUrl,
      endpoint.defaultModel,
      endpoint.vaultSecretId ?? null,
      flag(endpoint.allowLoopback),
      flag(endpoint.enabled),
      endpoint.updatedAtIso,
      endpoint.id
    );
  }

  deleteProviderEndpoint(id: string): boolean {
    return this.run("DELETE FROM provider_endpoints WHERE id = ?", id) === 1;
  }
}
