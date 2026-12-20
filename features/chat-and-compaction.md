# Chat Streaming, Context Compaction (55K–60K) & Session Reset

## Entry Points
- **Compaction and prompt budget**: `packages/control-plane/src/compaction.ts`, `packages/control-plane/src/prompt.ts`, `packages/control-plane/src/text.ts`
- **Turn streaming**: `packages/control-plane/src/durable.ts`, `apps/daemon/src/sse.ts`
- **Chat UI**: `apps/client/src/Chat.tsx`, `apps/client/src/ChatControls.tsx`, `apps/client/src/conversation.ts`, `apps/client/src/useWorkspace.ts`
- **Disconnected preview**: `apps/client/src/preview.ts`, `apps/client/src/previewControls.ts`

## Sub-features

- Real-time SSE message streaming (`turn_started`, `status`, `text_delta`, `compaction_triggered`, `turn_completed`, `error`) with 45s client inactivity timeout and Stop button.
- Visible context window meter capped at 55,000–60,000 tokens (default 58,000) with automatic pre-invocation compaction and manual `Compact` action.
- Explicit `New session` reset returning active tokens to `0` while keeping Level 1/2/3 memories intact.

## How to get to it (user POV)

1. Open Requena_Bots (`pnpm dev:daemon` + `pnpm dev:client`, or native macOS Tauri app).
2. Select any specialist bot from the Grok Bot sidebar (`Research Bot`, `Copy Bot`, `Code Bot`, `Design Bot`, `Ops Bot`).
3. In a direct chat, use the header model selector to change which provider and model the bot will use on its next turn. The primary route persists and the reasoning setting lasts for this app session. Group handoffs and fallback targets use their own defaults.
4. Use the ring beside Send to see the estimated active conversation size, compact now, start a new chat or view session history. The bar counts active messages and the compacted summary against the bot’s compaction threshold. Provider-reported input and output for a completed turn appear separately.

## Driving it with requena-ctl

- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-chat --json` and verify `steps.sessionCreated` and `steps.resetPreservesMemory` report `activeTokensAfterReset: 0` and `accountFactsPreserved >= 1`.
- Inspect `POST /api/sessions/:id/reset` safely via `node scripts/requena-ctl.mjs reset <sessionId> --dry-run --json`.

## Gotchas

- `Copy Bot` defaults to `antigravity`, which intentionally fails closed until a verified read-only mode exists; switch its provider to `claude` or `codex` in the banner or Settings to run live subscription turns.
- Do not rely on `preview` fallback mode to verify SQLite durability; always launch an isolated daemon on a fresh DB file.
