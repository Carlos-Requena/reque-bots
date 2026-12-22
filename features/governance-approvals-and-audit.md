# Governance Approvals (`ask_first`), Group-Chat Guards & Immutable Audit Log

## Entry Points
- **Approve and resume**: `packages/shared/src/api.ts` (`ResumeApprovalRequestSchema`), `packages/shared/src/tool-bridge.ts` (`SuspendedChatTurnStateSchema`), `packages/control-plane/src/durable.ts` (`resumeApproval`), `apps/daemon/src/http-server.ts`
- **Rules and approvals**: `packages/shared/src/governance.ts`, `packages/control-plane/src/rules.ts`, `packages/control-plane/src/canonical.ts`, `packages/control-plane/src/workflow.ts`
- **Audit log and redaction**: `packages/control-plane/src/observability.ts`
- **UI**: approval cards in `apps/client/src/Permission.tsx` and `apps/client/src/ApprovalPreview.tsx`; memory, audit log and settings panels in `apps/client/src/Inspectors.tsx`

## Sub-features

- Deterministic `evaluateApprovalRules`: `ask_first` always overrides `allow_automatically`, `MAX_RULES_PER_KIND = 20`, cryptographic `boundSkillHash` invalidation (CVE-2026-136998).
- Group-chat protection: `always_allow` is blocked both in API (`400/403`) and visually disabled in chat; only the originating user may decide.
- Approve and resume: a chat action that needs the owner leaves its turn checkpoint `waiting_approval` with the action, round, user, and effort, and the first stream still ends with `turn_completed`. Restarts keep it, because only `running` checkpoints fail on start. `POST /api/sessions/:id/approvals/:approvalId/resume` needs governed access and takes an optional `action` (`allow_once` or `always_allow`; `deny` is `400`, use `/decide`). The decision runs through `decideApproval`, so group-chat and per-action limits, `ask_first` precedence, and the audit still apply. Resume claims the checkpoint once in one SQLite transaction (`409` for a second call), runs the exact stored action through `ChatActionBridge` under exactly the claimed approval, which spends it and runs `pre_tool` hooks, and the bot continues the turn. The bridge checks that the claimed record is allowed, unexpired, of the same session, bot, user, and turn, and covers the action, then replays it by its tool call: an `allow_once` older than 30 minutes still runs once, an `always_allow` still runs under a matching `ask_first` rule, a `deny` rule still blocks, and no other or new approval is used. Denying an approval closes its paused checkpoint, and so does expiring it by an MCP server or skill change; on start, a paused checkpoint whose approval is gone, denied, or expired is closed too.
- Durable 30-minute expiry for background routine/proactive approvals; immutable append-only SQLite `audit_log` with 4 correlation join keys and formula-neutralized CSV export.

## How to get to it (user POV)

1. Find the request in the chat, in a call, in **Hoy** or in **Ajustes → Permisos**. Review the [app arguments and options](chat-and-compaction.md) before deciding.
2. Inspect exact action parameters and hold **Mantén para permitir** to allow it once, or tap **Denegar**. **Permitir siempre** is available in 1:1 chats only, and asks again before it saves the rule.
3. Allowing a paused chat action starts a [client stream](client-and-avatars.md) on the same turn. **Parar** disconnects the stream and cancels the resumed action. **Denegar** sends a decision without starting a stream.
4. Open **Ajustes → Registro** and choose **Descargar CSV** to save the sanitized audit trail.

## Driving it with requena-ctl

- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-gov --json` and confirm `steps.approvals.groupAlwaysAllowStatus >= 400`, `allowOnceStatus === "allow_once"`, and `.audit/verify-gov/audit-export.csv` exists on disk.
- Query live audit records: `node scripts/requena-ctl.mjs audit --format csv`.

## Gotchas

- Retrying `/api/approvals` with the same `(sessionId, turnId, botId, toolCallId)` and different parameters or proactive/routine flags must return HTTP `409 Conflict`.
