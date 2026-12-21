# Stratified 3-Level Memory, Subscription Adapters & HTTP Providers

## Entry Points
- `apps/client/src/daemonClient.ts` validates memory responses. `apps/client/src/Controls.tsx` handles loading, edits and confirmations. `apps/client/src/handoff.test.tsx` exercises search, proposals, check-in and deletion.
- **Memory levels**: `packages/shared/src/memory.ts`, `packages/control-plane/src/memory.ts`, `packages/control-plane/src/durable.ts`, `packages/control-plane/src/sqlite-store.ts`
- **Memory routes**: `apps/daemon/src/daily-routes.ts`
- **Subscription CLIs**: `packages/providers/src/codex.ts`, `packages/providers/src/claude.ts`, `packages/providers/src/antigravity.ts`, `packages/providers/src/cli-turn.ts`, `packages/providers/src/process-runner.ts`, `packages/providers/src/event-queue.ts`
- **Models, efforts and quota windows**: `packages/shared/src/subscription.ts`, `packages/providers/src/subscription.ts`
- **HTTP provider endpoints**: `packages/shared/src/provider-endpoints.ts`, `packages/control-plane/src/provider-endpoints.ts`, `packages/providers/src/http-provider.ts`, `packages/providers/src/openai-compatible.ts`, `packages/providers/src/anthropic-api.ts`
- **Fallback chain**: `packages/shared/src/bot.ts`, `packages/providers/src/fallback.ts`, `packages/control-plane/src/durable.ts`
- **UI**: `apps/client/src/Providers.tsx`, `apps/client/src/Credentials.tsx`, `apps/client/src/Inspectors.tsx`

## Sub-features

- Every prompt states the local date, time and time zone of the daemon. In a chat that may run actions, Claude and Codex may also search the web, and the prompt tells them to search before they say that they cannot know something current. Claude gets `WebSearch`, and `WebFetch` for the Open-Meteo weather service alone. Codex uses its cached index. Neither opens an address that a message chose. HTTP endpoints have no web search.
- Level 1 `About you` facts shared across personal bots; Level 2 per-bot isolated memory (`preference`, `rule`, `work_log`) with temporal validity (`validFromIso` / `validUntilIso`); Level 3 `Knowledge -> To review` team approval queue.
- Level 2 has two layers: `daily` notes and `long_term` entries (the default). Entries can be edited and deleted one by one, and account facts deleted.
- `GET /api/memory/search?q=` finds account facts and currently valid entries by word start, without accents. Any text is a valid query: every word must match, and punctuation and uppercase operators are ignored. SQLite triggers keep the FTS5 table `memory_fts` in step with every write.
- A memory proposal is remembered only once the owner accepts it, and can be resolved once.
- `POST /api/memory/distill` is the evening check-in. Without calling a model, it scrubs the valid daily notes of a bot, drops repeated and known ones, and turns up to `maxEntries` into long-term entries (`commit`) or proposals (`propose`). The notes it used expire, the others wait for the next check-in, and one `evening_checkin` notification sums it up.
- Local subscription CLI adapters (`codex exec --json --sandbox read-only --ephemeral --ignore-user-config`, `claude -p --strict-mcp-config --tools Read,Glob,Grep`) running with a strict 15-variable environment allowlist and POSIX process-group cleanup.
- HTTP endpoints from presets (Ollama, LM Studio, OpenAI, Anthropic, Gemini, Grok, OpenRouter, DeepSeek) or a custom URL. `/api/provider-endpoints` needs a bearer token even on loopback, and `POST /api/provider-endpoints/:id/test` checks health and lists models.
- Attachments of the current turn, and of the unanswered user messages right before it, reach every target: HTTP endpoints get images as OpenAI `image_url` data URLs or Anthropic `image` blocks, and PDFs as Anthropic `document` blocks; a turn without them keeps the plain string payload. Local CLIs get a private `0600` copy under `.attachments/` of their working directory, which the prompt names by relative path, so read-only tools can open it without host paths.
- HTTP endpoints also get the actions of a turn as native `tools`: OpenAI-compatible `tool_calls` and Anthropic `tool_use`, streamed or not. At most 8 calls per reply and `MAX_TOOL_ARGUMENT_BYTES` (about 3 MiB, the largest `file_create` call with every character escaped) of arguments per call are read; a larger or nameless call, or one whose arguments are not a JSON object, is dropped with a `status`. Local CLIs never get `tools` and keep asking in a `requena-action` block. See [the action bridge](sandboxes-mcp-vault-and-hooks.md).
- A bot may have up to 5 fallback targets, each a subscription or an endpoint. They run in order.
- `GET /api/subscriptions/:provider` reports models, efforts and quota windows. A verified bearer is required. Codex reads its model catalog and quota windows through the local app server and caches them for 15 seconds. Claude reports a percentage only if a recent CLI event included utilization and a future reset. Readings expire after 15 minutes or at reset, whichever comes first. Missing quota data stays unknown.

## How to get to it (user POV)

1. Open **Settings → Memory** or **Settings → General → Advanced → Memory** to inspect or add `About you` facts, bot-specific rules, or review `Knowledge -> To review` proposals.
   Search matches account facts and bot entries. In **Bot**, filter by Daily or Long-term and edit or delete a note. Layer-specific search filters the first 100 matches on the client. Save or dismiss a pending proposal in one tap. **Distill daily notes** commits daily notes for the selected bot to long-term memory and reports how many notes it used.
2. Open `Settings` to inspect live provider health (`Codex`, `Claude`, `Antigravity`) and manage [paired devices](device-pairing.md).
3. Select the usage ring at the bottom of the sidebar to see subscription windows and reset times. The chat header switches the selected bot’s model.

## Driving it with requena-ctl

- Run `node scripts/requena-ctl.mjs doctor --json` against a running daemon to inspect real CLI versions (`codex-cli`, `Claude Code`) and fail-closed `antigravity` status.
- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-mem --json` to verify Level 1 & Level 2 persistence across reset.

## Gotchas

- Search, proposals, distillation, and every edit or delete of a single entry or fact need governed access. `GET /api/memory`, `PUT /api/memory/account/:key`, and `POST /api/memory/bots/:botId` keep the access of the daemon.
- Non-loopback `--host 0.0.0.0` fails closed unless both `--tls-cert`/`--tls-key` and `REQUENA_DAEMON_TOKEN` are supplied (RFC 6750 compliance).
- Never pass `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY`, or `GH_TOKEN` to provider child processes; `buildChildEnvironment` enforces a strict allowlist.
- Fallback happens only on a quota, rate-limit or availability failure, and only before the target has emitted any text. Content-policy and context-length errors stop the turn. Each switch is audited as `provider_fallback`, and later targets ignore the chosen effort.
- API keys live only in the Vault. Loopback endpoints cannot attach a secret, and a vault-backed endpoint needs a verified bearer token on the request.
- An endpoint that a bot still references cannot be deleted (`409`).
- Suites: `packages/control-plane/src/memory-v2.test.ts`, `packages/providers/src/providers.test.ts`, `packages/providers/src/http-providers.test.ts`, `packages/control-plane/src/provider-endpoints.test.ts`, `apps/daemon/src/provider-endpoints-routes.test.ts`.
