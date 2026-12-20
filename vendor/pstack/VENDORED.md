# Vendored pstack (Poteto)

Byte-identical subset of `plugins/pstack/` from
[michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude)
at commit `ef14a979d2c0769e98d11ec2d45ac0a41ceaea6c` (2026-12-19), plus the
repository's `LICENSE*`, `NOTICE.md` and `NOTICE-skills.md`. MIT. Original
pstack (c) 2026 Lauren Tan; port (c) 2026 Michael Denyer; imported skills
(c) 2026 Cursor. See `NOTICE.md`.

Do not edit these files. Requena_Bots adaptations live outside `vendor/`
(project playbooks under `.agents/playbooks/`, roles in `.agents/poteto-roles.md`,
the worker contract in `.agents/worker.md`).

## Left out

- `skills/statechart/` (3.3 MB, specialized).
- `skills/poteto-mode/scripts/` except `check-playbooks.mjs` (PR watcher,
  worktree audit, resume helpers, Bun tests and fixtures).
- Tool maps and hooks for runtimes this project does not use: Copilot, Kimi,
  Pi, OMP, Muse, MiniMax, Vibe, DeepSeek, Freehand, OpenCode, Grok, Orca.
  Claude Code, Codex (`references/codex-tools.md`) and Antigravity
  (`references/agy-tools.md`, `hooks.json`, `hooks/*agy*`) are kept.
- Installer, runtime adapters (`pi/`, `omp/`, `opencode/`, `vibe/`, `grok/`),
  assets, docs, tests, formal models and build tools.

Links inside the vendored files to left-out paths are expected to dangle.

## Update

Clone the upstream at the new commit, copy the same file list over this
folder, run `cmp` against the clone, then update the commit above and run
`node vendor/pstack/skills/poteto-mode/scripts/check-playbooks.mjs` from the
repository root.
