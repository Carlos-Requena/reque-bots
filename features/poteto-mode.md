# poteto-mode workflow

Developer workflow, not a product feature. pstack is vendored unchanged; Requena rules sit on top.

## Entry Points
- **Vendored pstack (read-only)**: `vendor/pstack/VENDORED.md`, `vendor/pstack/skills/poteto-mode/SKILL.md`
- **Requena overlay and roles**: `.agents/poteto-mode.md`, `.agents/poteto-roles.md`, `.agents/worker.md`
- **Project playbooks**: `.agents/playbooks/requena-gate.md`, `.agents/playbooks/requena-roles.md`
- **Decision log and its gate**: `.agents/scripts/log-decision.sh`, `scripts/check-features.mjs`
- **Status command**: `scripts/requena-ctl.mjs` (`poteto`)
- **Entry skill**: `.agents/skills/poteto-mode/SKILL.md`, plus symlinks in `.agents/skills/` to the vendored skills poteto-mode routes to by name. `.claude/skills` links to `.agents/skills`, so Claude Code, Codex and Antigravity load the same set.

## How to get to it (developer POV)

1. In any T3 Code session (Claude, Codex or Antigravity), type `/poteto-mode <goal>` or ask for poteto style. The entry skill loads `.agents/poteto-mode.md`, then the vendored `SKILL.md`, and picks a playbook. There is no SessionStart hook: routing is never automatic.
2. Close each milestone with `log-decision.sh ... pending_review <author>`, get an audit from another provider, then wait for the owner.
3. `node scripts/requena-ctl.mjs poteto` shows what each open phase waits on.

## Invariants

- From the first row timestamped at or after 2026-12-20T12:58, every row names an `author` (`owner` or `codex|claude|antigravity:model`) and a known result, whatever its own timestamp. Earlier history stays unattributed.
- One milestone per phase name. Each `pending_review` opens submission `rN`, numbered per phase; it replaces the previous one. Audit, accept, commit and withdraw rows carry the current ref; a stale ref is rejected.
- `audit_pass` names the submission's exact author and an auditor from another provider or `owner`. Only `owner` logs `accepted`, after that pass; `committed` needs `accepted`. Only the author or the owner withdraws (`superseded`, `rejected`).
- A phase stays open (towards the limit of three) until its current submission is accepted or withdrawn.
- `log-decision.sh` sanitizes cells, then `check-features.mjs --append` validates the new row against the whole log and appends only a valid one.
- `pnpm lint` runs `check-playbooks` against `.agents/playbooks/`.
- Project playbooks anchor on vendored step text; `check-playbooks.mjs` reports drift after a pstack update.
- The gate is a guide for cooperating agents, not a security boundary: it does not resist a model that forges rows.
- `.agents/poteto-roles.md` is the single source of concrete model names. `pnpm lint` fails if those IDs (or standard GPT/Claude/Gemini model IDs) are hardcoded in `AGENTS.md`, `README.md`, markdown files under `features/` or `.agents/` (excluding `.agents/poteto-roles.md`), or `scripts/requena-ctl.mjs`.
- The UI-author rule (read from the **Visual Design, UI & 3D Ralsei-Bot** row of `.agents/poteto-roles.md`) is reported by `requena-ctl poteto`, not enforced: git does not record which model wrote a file.

## Verification

- Suites: `scripts/features.test.ts` (decision log) and `scripts/poteto.test.ts` (status and playbook drift).
