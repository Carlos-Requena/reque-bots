# Multi-Bot Handoffs, Skills, Routines, Opt-In Proactivity & Pages

## Entry Points
- Daily UI in `apps/client/src/Today.tsx`, `apps/client/src/PageBlocks.tsx`, `apps/client/src/Automations.tsx` and `apps/client/src/ChatBlocks.tsx`. The client uses `apps/client/src/daemonClient.ts` and `apps/client/src/governed.ts` for authenticated calls and `apps/client/src/previewControls.ts` for local preview.
- **Multi-bot handoffs**: `packages/control-plane/src/handoff.ts`, `packages/control-plane/src/durable.ts`
- **Declarative Skills**: `packages/shared/src/skills.ts`, `packages/control-plane/src/skills.ts`
- **Daily Skills Pack**: `packages/shared/src/daily-skills.ts` (nine templates), installed by `packages/control-plane/src/skills.ts`
- **Routines & Triggers**: `packages/shared/src/routines.ts`, `packages/control-plane/src/routines.ts`
- **Code Mode**: `packages/control-plane/src/code-mode.ts`
- **Scheduler**: `apps/daemon/src/scheduler.ts`
- **Opt-In Proactivity Runner**: `packages/shared/src/proactivity.ts`, `packages/control-plane/src/proactivity.ts`
- **Interactive Pages**: `packages/shared/src/pages.ts`, `packages/control-plane/src/pages.ts`, `packages/control-plane/src/inert-text.ts` (turns any text into inert page text)
- **Web Watch, notifications and the daily view**: `packages/shared/src/watches.ts`, `packages/control-plane/src/web-watch.ts`, `packages/control-plane/src/notifications.ts`, `packages/control-plane/src/today.ts`
- **Governed HTTP & Webhook routes**: `apps/daemon/src/automation-routes.ts`, `apps/daemon/src/daily-routes.ts`
- **UI**: `apps/client/src/Groups.tsx`, `apps/client/src/Library.tsx`, `apps/client/src/Pages.tsx`, `apps/client/src/Computer.tsx`

## Core Invariants
- **Group chats (2–6 bots)**: `@botId` / `@Bot Name` routing, visible `bot_handoff` SSE events, bounded chain depth (`MAX_HANDOFF_DEPTH = 4`, kept with the spoken bots and mentions across an approval pause), isolated private Level-2 `bot_memory` per bot, and `always_allow` blocked in group threads.
- **Declarative Skills (6 required fields)**: `whenToApply`, `inputsAndAccess`, `stepsAndDecisionRules`, `validation`, `deliveryFormat`, `approvalActions`; server-computed SHA-256 `contentHash` integrated into MCP Gateway so editing or deleting a skill atomically revokes old standing grants and expires pending approvals.
- **Routines & 6 Global Quotas**: max 50 routines/bot, max 8 triggers/routine, schedule `>= 5 min`, web `watch >= 15 min` (max 5 account-wide), last 20 runs retained per routine while rolling hourly quotas (`200/hr` per routine, `300/hr` account-wide) are counted in `routine_run_ledger` and return HTTP `429` `"Automation run rate limit exceeded"` (`retry: false`). Webhooks authenticate via per-trigger `whrt_...` secrets verified in constant time and return `200 OK` immediately.
- **Code Mode**: `executionMode: "code"` runs a stored script (`node`, `python`, `sh`) in the bot's own sandbox zone with no model call, or one summary turn with `synthesizeOutput`. The control plane computes `scriptHash` and checks it before every run. A queued run whose routine changed mode or script fails without running. Same quotas as any run, and `POST /api/routines/:id/compile-code` only drafts.
- **Scheduler**: `GET /api/health` reports `scheduler` only to a verified Bearer token, so never on a daemon without one. Ticks never overlap.
- **NewCore Proactivity Guarantee**: off by default; disabled bots execute zero tool/MCP/provider calls across 48h ticks; opted-in bots are technically restricted to `readOnlyHint: true` tools only; explicit rejection persists in SQLite (`proactivity_rejected_at`) and generic `/api/bots` routes require governed Bearer auth to touch proactivity.
- **Daily Skills Pack**: `GET /api/skills/templates` lists the nine templates, and `POST /api/skills/templates/:id/install` copies one into a skill of its bot (`201`). Installing it again returns the same skill with the edits of the owner (`200`), and after a delete it installs afresh. The skill keeps `template:<template id>` in `syncedFromSkillId`.
- **Interactive Pages**: local-only declarative blocks (`markdown`, `metric`, `table`, `action_button`, `checklist`, `chart`, `tabs`) rejecting HTML, images, scripts, control-char URL obfuscations, and remote URLs; surgical block-level comments/edits; page buttons can only run routines belonging to the page's own bot and never bypass MCP approvals. Item ids of a checklist and tab ids are unique within their block, chart values are finite numbers, and `POST /api/pages/:id/checklist` ticks one item and raises `version`.
- **Page refresh**: `dataBinding` names a read-only source for one `markdown` block, and `POST /api/pages/:id/refresh` reads it. `mcp_read` accepts only a tool registered as read-only (`403` otherwise) and runs it through the MCP gateway as the bot of the page. If an `ask_first` rule matches, the refresh is `403` until the owner allows the pending approval, and the next refresh within 30 minutes uses it. `web_watch` shows a watch of the same bot, and `today_summary` counts what is open. The text is scrubbed and made inert before it is stored. If the page or its binding changes meanwhile, nothing is stored.
- **Pages from the chat**: `page_create` adds a page owned by the bot without an approval. It cannot hold an `action_button`, because every button needs `page.update_action`. See [the action bridge](sandboxes-mcp-vault-and-hooks.md).
- **Web Watch**: at most 50 watches, each checked every 5 to 10,080 minutes by the tick that also starts routines, at most 10 per tick. A tick claims a watch before it checks it, so two daemons over one file never both do. Every request goes through `GovernedEgressClient`: public HTTPS only, hosts on `allowedHosts` for the URL and for up to three redirects, 512 KiB, 15 seconds. The first check stores a baseline. Later ones compare the SHA-256 of the scrubbed text, and only a different one stores a diff and a `web_watch` notification. A failed check keeps the last text, records `lastError`, and waits a full interval. A new `url` starts over.
- **Notifications**: routine runs that succeed with output, proactive findings (once while unread), watch changes, memory proposals, and evening check-ins. Titles and bodies are scrubbed plain text, and the newest 500 are kept. The kind `approval` is reserved: pending approvals already have their own list in `GET /api/today`.
- **Daily view**: `GET /api/today` holds the pending approvals, pinned pages, checklists (pinned pages first, then other pages with an open item), recent notifications, and active watches.

## Finding pages

Open **Panels** from the [sidebar or phone tabs](client-and-avatars.md). Choose **Panels** for the page grid or **Files** for generated downloads across chats. Select a panel tile to open the full-screen editor. **Pin to Today** updates the daemon’s page record. Preview keeps pins only for the current session. Use **Add block** or **Comment / Surgical edit** for a checklist, chart or tabs. Refresh a linked panel to update its source. If a read needs approval, open Today, allow it and retry Refresh.

Open **Settings → Automations** to switch between Routines, Proactivity, Web Watch and Skills. A watch starts with a public HTTPS URL and an interval of at least five minutes. Check now saves the baseline on first use and shows later differences. Skills lists the nine templates and marks installed copies. The original Advanced entries remain available.

## Verification
- Client tests in `apps/client/src/handoff.test.tsx`, `apps/client/src/ChatBlocks.test.tsx` and `apps/client/src/Controls.test.tsx` exercise pages, approvals, notifications, watches, templates and artifact provenance.
- Unit/integration suites: `packages/shared/src/automation.test.ts`, `packages/control-plane/src/automation.test.ts`, `packages/control-plane/src/code-mode.test.ts`, `apps/daemon/src/scheduler.test.ts`, `apps/daemon/src/automation-routes.test.ts`.
- Daily app suites: `packages/shared/src/pages.test.ts`, `packages/control-plane/src/pages-v2.test.ts`, `packages/control-plane/src/web-watch.test.ts`, `packages/control-plane/src/memory-v2.test.ts` (also the Daily Skills Pack and notifications), `apps/daemon/src/daily-routes.test.ts`. Web pages are simulated; no real site has been watched.
- End-to-end verification: `pnpm verify:e2e -- --json`.
