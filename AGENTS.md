# Requena_Bots

Autonomous bot OS inspired by Grok Bot 1.0, running on local AI subscriptions (Codex, Claude, Antigravity) under Poteto Lite.

## Commands

- `pnpm check` — Runs `typecheck` (including tests), `lint` (ESLint + AST boundaries + comment guard), and `test`. Required before every handoff.

## Irreducible Judgments

1. **Trust boundaries** (`scripts/check-boundaries.mjs` + `eslint.config.mjs` `noInlineConfig`):
   - `apps/client` (macOS Tauri v2 + iPhone iOS/PWA) imports only `@requena-bots/shared` (no Node built-ins or `process`).
   - `packages/sandbox` imports only `@requena-bots/shared`, never reads `process.env` or host `fs`, and never receives secrets/OAuth tokens.
   - `packages/control-plane` owns state, compaction (55K–60K), opt-in read-only proactivity, and `ask_first`-precedence approvals.
2. **Role routing** (`.agents/poteto-roles.md`):
   - **UI, visual design, and 3D Ralsei-Bot**: ALWAYS Codex `gpt-6.3-astra` (`reasoningEffort: "high"`).
   - **Separation of functions**: Author never approves their own code; audit with another provider.
3. **Human step-by-step gate**:
   - Explain each milestone, log choices via `.agents/scripts/log-decision.sh`, and wait for user approval before advancing.
4. **Prose hygiene**:
   - Fix repeated mistakes in types, lints, or tests — never by bloating `AGENTS.md`.

## Rule Enforcement Table

| Rule | Mechanical Check |
| :--- | :--- |
| Four trust boundaries, dynamic `import()`, `process`, host `fs` | `scripts/check-boundaries.mjs` + `scripts/boundaries.test.ts` |
| Strict types (with tests), zero `any`, no inline lint disable | `tsconfig.base.json` + `tsconfig.test.json` + `eslint.config.mjs` |
| No narrative comments (TS AST trivia) | `scripts/check-comments.mjs` + `scripts/boundaries.test.ts` |
| Compaction, opt-in proactivity, ask-first, strict hosts/zones | `packages/*/src/*.test.ts` |
