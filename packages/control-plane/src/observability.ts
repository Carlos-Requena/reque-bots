import {
  MAX_SHELL_EXCERPT_BYTES,
  type ActionRecordingEvent,
  type AuditLogRecord
} from "@requena-bots/shared";
import { truncateUtf8 } from "./text.js";

export const REDACTED = "[REDACTED]";

const SECRET_NAME =
  "(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|client[_-]?secret)";

const SECRET_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    REDACTED
  ],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`],
  [/(\b[a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@:]{0,200}:[^\s/@]{1,500}@/gi, `$1${REDACTED}@`],
  [
    /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{5})((?:[A-Za-z0-9_-]*?-)??)eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*)?/g,
    `$1${REDACTED}`
  ],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,})/g, REDACTED],
  [/\bwhrt_[A-Za-z0-9]{16,}/g, REDACTED],
  [/\bxox[a-z]-[A-Za-z0-9-]{8,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, REDACTED],
  [/\bya29\.[A-Za-z0-9._-]{10,}/g, REDACTED],
  [
    new RegExp(
      `((?:\\b|_)${SECRET_NAME}(?:[_-]?[a-z0-9]{1,20}){0,2}\\\\?["']?\\s{0,5}[:=]\\s{0,5})(?:\\\\?"(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s"'&,;]+)`,
      "gi"
    ),
    `$1${REDACTED}`
  ],
  [
    new RegExp(`(--?[a-z0-9-]{0,30}${SECRET_NAME}\\s+)(?:"[^"]*"|'[^']*'|[^\\s"']+)`, "gi"),
    `$1${REDACTED}`
  ],
  [/(\s(?:-u|--user)[\s=]+["']?[^\s:"']{1,200}:)[^\s"']+/g, `$1${REDACTED}`]
];

const SECRET_KEY_PART_RE =
  /token|secret|passw(?:or)?d|passphrase|passcode|pincode|credential|cookie|authorization|bearer|(?:api|access|private|signing|encryption)key/;
const SECRET_KEY_WORD_RE = /^(?:key|pin|auth|oauth|otp|pwd|jwt|pat)s?\d*$/;
const SAVED_TOKENS_KEY = "tokensSaved";
const TOKEN_COUNT_KEY_RE = /(?:^|[._])(?:input|output|cached|reasoning|active|total|max)_tokens$/;

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text
  );
}

/** Redacts before truncating, so a cut can never leave a recognizable part of a secret behind. */
export function sanitizeShellExcerpt(text: string): string {
  return truncateUtf8(redactSecrets(text), MAX_SHELL_EXCERPT_BYTES, "…[truncated]");
}

/** Decides from the key alone, splitting camelCase, snake_case, dotted, and dashed names. */
export function isSecretKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return (
    SECRET_KEY_PART_RE.test(words.join("")) || words.some((word) => SECRET_KEY_WORD_RE.test(word))
  );
}

/**
 * Redacts every value under a secret-looking key, whatever its type. The only exceptions are a
 * numeric model usage count, such as `gen_ai.usage.input_tokens`, and the flag `tokensSaved`.
 */
export function sanitizeMetadata(
  metadata: ActionRecordingEvent["metadata"]
): ActionRecordingEvent["metadata"] {
  return Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => {
      const isUsage =
        (typeof value === "number" && TOKEN_COUNT_KEY_RE.test(key)) ||
        (typeof value === "boolean" && key === SAVED_TOKENS_KEY);
      if (isSecretKey(key) && !isUsage) {
        return [key, REDACTED];
      }
      return [key, typeof value === "string" ? sanitizeShellExcerpt(value) : value];
    })
  );
}

const CSV_COLUMNS = [
  "id",
  "timestampIso",
  "eventType",
  "conversationId",
  "turnId",
  "toolCallId",
  "decisionId",
  "summary"
] as const;

const FORMULA_LEAD_RE = /^[\s\p{Cc}]*[=+\-@＝＋－＠]|^[\t\r\n]/u;

/** Quotes a CSV cell and neutralizes values a spreadsheet would evaluate as a formula. */
export function toCsvCell(value: string): string {
  const inert = FORMULA_LEAD_RE.test(value) ? `'${value}` : value;
  return `"${inert.replaceAll('"', '""')}"`;
}

export function formatAuditCsv(records: readonly AuditLogRecord[]): string {
  const rows = records.map((record) => [
    record.id,
    record.timestampIso,
    record.eventType,
    record.correlation.conversationId,
    record.correlation.turnId,
    record.correlation.toolCallId ?? "",
    record.correlation.decisionId ?? "",
    record.summary
  ]);
  return [CSV_COLUMNS, ...rows].map((row) => `${row.map(toCsvCell).join(",")}\r\n`).join("");
}
