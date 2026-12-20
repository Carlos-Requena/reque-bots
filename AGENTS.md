# Requena_Bots

Autonomous bot OS inspired by Grok Bot 1.0, running on local AI subscriptions (Codex, Claude, Antigravity) under Poteto Lite.

## Commands

- `pnpm check` — Runs `typecheck` (including tests), `lint` (ESLint + AST boundaries + comment guard + feature maps), and `test`. Required before every handoff.

## Irreducible Judgments

1. **Trust boundaries**: `WORKSPACE_ALLOWLIST` in `scripts/check-boundaries.mjs` is their only definition. Read it before adding an import, and change it only with owner approval. What it cannot express:
   - `packages/sandbox` never receives secrets or OAuth tokens.
   - `packages/control-plane` owns state, compaction (55K–60K), opt-in read-only proactivity, and `ask_first`-precedence approvals.
2. **Role routing** (`.agents/poteto-roles.md` — single source of model names):
   - **UI, visual design, and 3D Ralsei-Bot edits**: ALWAYS the **Visual Design, UI & 3D Ralsei-Bot** role defined in `.agents/poteto-roles.md`. Cross-provider visual verification and audits are allowed.
   - **Separation of functions**: Author never approves their own code; audit with another provider.
3. **Human step-by-step gate**:
   - Explain each milestone, log choices via `.agents/scripts/log-decision.sh`, and wait for user approval before advancing.
4. **Feature maps** (`features/README.md`):
   - Start from the map that owns the module you will change. Update it in the same change.
5. **Prose hygiene**:
   - Fix repeated mistakes in types, lints, or tests — never by bloating `AGENTS.md`.

## Rule Enforcement Table

| Rule | Mechanical Check |
| :--- | :--- |
| Trust boundaries, dynamic `import()`, `process`, host `fs` | `scripts/check-boundaries.mjs` + `scripts/boundaries.test.ts` |
| Strict types (with tests), zero `any`, no inline lint disable | `tsconfig.base.json` + `tsconfig.test.json` + `eslint.config.mjs` |
| No narrative comments (TS AST trivia) | `scripts/check-comments.mjs` + `scripts/boundaries.test.ts` |
| Every module mapped, cited paths exist, at most 3 open phases | `scripts/check-features.mjs` + `scripts/features.test.ts` |
| Milestone author ≠ auditor provider, poteto playbook drift, single model source | `scripts/check-features.mjs` + `scripts/features.test.ts` + `scripts/poteto.test.ts` |
| Compaction, opt-in proactivity, ask-first, strict hosts/zones | `*.test.ts` suites under `packages/` |
