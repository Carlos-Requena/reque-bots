---
name: verify-requena-bots
description: End-to-end live verification skill for Requena_Bots (Launch, Doctor, Drive, Evidence, Cleanup).
disable-model-invocation: true
---

# verify-requena-bots

Cold-start verification procedure for Requena_Bots following Poteto's execution-first verification discipline.

## Launch

1. Build all workspaces from clean or current state: `pnpm typecheck && pnpm --filter @requena-bots/client build`
2. Start an isolated ephemeral daemon on a free local port with a fresh SQLite DB (never share an active user DB):
   - `node apps/daemon/dist/server.js --host 127.0.0.1 --port <free-port> --db /tmp/verify.sqlite`
3. For browser/UI verification, start Vite on a dedicated port or serve `apps/client/dist` (`pnpm --filter @requena-bots/client preview --port <ui-port>`).
4. Wait until `GET http://127.0.0.1:<port>/api/health` returns `{"status":"ok",...}` (do not rely on open TCP sockets alone).

## Doctor

Run read-only diagnostics before driving any feature:
- `node scripts/requena-ctl.mjs doctor --url http://127.0.0.1:<port> --json`
- Confirm: `status === "ok"`, `databasePath` points to the isolated test DB, and `providers` reports exact installed statuses (`codex`, `claude`, `antigravity`).

## Drive

Drive features via stable API contracts and ARIA/data selectors (never raw screen coordinates):
- Core automated flow: `node scripts/requena-ctl.mjs verify --evidence-dir .audit/verify-run --json`
- Feature maps under `features/`:
  - `features/chat-and-compaction.md`
  - `features/ralsei-3d-and-animated-bots.md`
  - `features/governance-approvals-and-audit.md`
  - `features/memory-and-providers.md`

## Evidence

Every verification run MUST persist structured evidence under `.audit/<run>/`:
- `verification-report.json` (action inputs, observed responses, verdicts, timestamps)
- `audit-export.csv` (real persisted audit trail exported from the running daemon)
- Browser screenshots (when driving UI changes)

## Cleanup

- Terminate ONLY the PIDs spawned by this verification run (`SIGTERM`, escalating if needed).
- Remove temporary SQLite scratch directories under `/tmp/requena-verify-*`.
- **NEVER delete `.audit/<run>/` evidence artifacts**; confirm evidence files still exist on disk after cleanup.

## Helpers

- `node scripts/requena-ctl.mjs --help`
- `pnpm verify:e2e`
- `pnpm check`
- `pnpm check:tauri`
