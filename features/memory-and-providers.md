# Stratified 3-Level Memory, Subscription Adapters & HTTP Providers

## Entry Points
- **Memory levels**: `packages/control-plane/src/durable.ts`, `packages/control-plane/src/sqlite-store.ts`
- **Subscription CLIs**: `packages/providers/src/codex.ts`, `packages/providers/src/claude.ts`, `packages/providers/src/antigravity.ts`, `packages/providers/src/cli-turn.ts`, `packages/providers/src/process-runner.ts`, `packages/providers/src/event-queue.ts`
- **HTTP provider endpoints**: `packages/shared/src/provider-endpoints.ts`, `packages/control-plane/src/provider-endpoints.ts`, `packages/providers/src/http-provider.ts`, `packages/providers/src/openai-compatible.ts`, `packages/providers/src/anthropic-api.ts`
- **Fallback chain**: `packages/shared/src/bot.ts`, `packages/providers/src/fallback.ts`, `packages/control-plane/src/durable.ts`
- **UI**: `apps/client/src/Providers.tsx`, `apps/client/src/Credentials.tsx`, `apps/client/src/Inspectors.tsx`

## Sub-features

- Level 1 `About you` facts shared across personal bots; Level 2 per-bot isolated memory (`preference`, `rule`, `work_log`) with temporal validity (`validFromIso` / `validUntilIso`); Level 3 `Knowledge -> To review` team approval queue.
- Local subscription CLI adapters (`codex exec --json --sandbox read-only --ephemeral --ignore-user-config`, `claude -p --strict-mcp-config --tools Read,Glob,Grep`) running with a strict 15-variable environment allowlist and POSIX process-group cleanup.
- HTTP endpoints from presets (Ollama, LM Studio, OpenAI, Anthropic, Gemini, Grok, OpenRouter, DeepSeek) or a custom URL. `/api/provider-endpoints` needs a bearer token even on loopback, and `POST /api/provider-endpoints/:id/test` checks health and lists models.
- A bot may have up to 5 fallback targets, each a subscription or an endpoint. They run in order.

## How to get to it (user POV)

1. Open `Memory` from the header/sidebar to inspect or add `About you` facts, bot-specific rules, or review `Knowledge -> To review` proposals.
2. Open `Settings` to inspect live provider health (`Codex`, `Claude`, `Antigravity`) and configure a remote HTTPS/Tailscale Daemon URL + Bearer Token for iPhone access.

## Driving it with requena-ctl

- Run `node scripts/requena-ctl.mjs doctor --json` against a running daemon to inspect real CLI versions (`codex-cli`, `Claude Code`) and fail-closed `antigravity` status.
- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-mem --json` to verify Level 1 & Level 2 persistence across reset.

## Gotchas

- Non-loopback `--host 0.0.0.0` fails closed unless both `--tls-cert`/`--tls-key` and `REQUENA_DAEMON_TOKEN` are supplied (RFC 6750 compliance).
- Never pass `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY`, or `GH_TOKEN` to provider child processes; `buildChildEnvironment` enforces a strict allowlist.
- Fallback happens only on a quota, rate-limit or availability failure, and only before the target has emitted any text. Content-policy and context-length errors stop the turn. Each switch is audited as `provider_fallback`, and later targets ignore the chosen effort.
- API keys live only in the Vault. Loopback endpoints cannot attach a secret, and a vault-backed endpoint needs a verified bearer token on the request.
- An endpoint that a bot still references cannot be deleted (`409`).
- Suites: `packages/providers/src/providers.test.ts`, `packages/providers/src/http-providers.test.ts`, `packages/control-plane/src/provider-endpoints.test.ts`, `apps/daemon/src/provider-endpoints-routes.test.ts`.
