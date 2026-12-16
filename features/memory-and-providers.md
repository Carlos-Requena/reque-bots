# Stratified 3-Level Memory & Local Subscription Adapters

## Sub-features

- Level 1 `About you` facts shared across personal bots; Level 2 per-bot isolated memory (`preference`, `rule`, `work_log`) with temporal validity (`validFromIso` / `validUntilIso`); Level 3 `Knowledge -> To review` team approval queue.
- Local subscription CLI adapters (`codex exec --json --sandbox read-only --ephemeral --ignore-user-config`, `claude -p --strict-mcp-config --tools Read,Glob,Grep`) running with a strict 15-variable environment allowlist and POSIX process-group cleanup.

## How to get to it (user POV)

1. Open `Memory` from the header/sidebar to inspect or add `About you` facts, bot-specific rules, or review `Knowledge -> To review` proposals.
2. Open `Settings` to inspect live provider health (`Codex`, `Claude`, `Antigravity`) and configure a remote HTTPS/Tailscale Daemon URL + Bearer Token for iPhone access.

## Driving it with requena-ctl

- Run `node scripts/requena-ctl.mjs doctor --json` against a running daemon to inspect real CLI versions (`codex-cli`, `Claude Code`) and fail-closed `antigravity` status.
- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-mem --json` to verify Level 1 & Level 2 persistence across reset.

## Gotchas

- Non-loopback `--host 0.0.0.0` fails closed unless both `--tls-cert`/`--tls-key` and `REQUENA_DAEMON_TOKEN` are supplied (RFC 6750 compliance).
- Never pass `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY`, or `GH_TOKEN` to provider child processes; `buildChildEnvironment` enforces a strict allowlist.
