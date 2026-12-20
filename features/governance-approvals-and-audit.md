# Governance Approvals (`ask_first`), Group-Chat Guards & Immutable Audit Log

## Entry Points
- **Rules and approvals**: `packages/shared/src/governance.ts`, `packages/control-plane/src/rules.ts`, `packages/control-plane/src/canonical.ts`, `packages/control-plane/src/workflow.ts`
- **Audit log and redaction**: `packages/control-plane/src/observability.ts`
- **UI**: approval cards in `apps/client/src/Chat.tsx`; memory, audit log and settings panels in `apps/client/src/Inspectors.tsx`

## Sub-features

- Deterministic `evaluateApprovalRules`: `ask_first` always overrides `allow_automatically`, `MAX_RULES_PER_KIND = 20`, cryptographic `boundSkillHash` invalidation (CVE-2026-136998).
- Group-chat protection: `always_allow` is blocked both in API (`400/403`) and visually disabled in chat; only the originating user may decide.
- Durable 30-minute expiry for background routine/proactive approvals; immutable append-only SQLite `audit_log` with 4 correlation join keys and formula-neutralized CSV export.

## How to get to it (user POV)

1. Open a thread with a pending `"Needs your OK"` approval card (or open `Approvals` in the inspector).
2. Inspect exact action parameters and choose `Allow once` or `Deny` (`Always allow` is available in 1:1 chats only).
3. Open `Audit log` and click `Export CSV` to save the sanitized audit trail.

## Driving it with requena-ctl

- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-gov --json` and confirm `steps.approvals.groupAlwaysAllowStatus >= 400`, `allowOnceStatus === "allow_once"`, and `.audit/verify-gov/audit-export.csv` exists on disk.
- Query live audit records: `node scripts/requena-ctl.mjs audit --format csv`.

## Gotchas

- Retrying `/api/approvals` with the same `(sessionId, turnId, botId, toolCallId)` and different parameters or proactive/routine flags must return HTTP `409 Conflict`.
