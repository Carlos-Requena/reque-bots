# poteto-mode for Requena_Bots

Read this file, then the vendored skill at `vendor/pstack/skills/poteto-mode/SKILL.md`. Where they disagree this file wins, and `AGENTS.md` wins over both.

Precedence: `AGENTS.md` > this file > `.agents/poteto-roles.md` and `.agents/worker.md` > `vendor/pstack/`. Never edit `vendor/pstack/`; see `vendor/pstack/VENDORED.md`.

## Overrides

1. **Milestone gate.** "Never Block on the Human" and "Just do it" hold inside a milestone. At the end of each milestone, explain it, log it with `.agents/scripts/log-decision.sh` as `pending_review`, and stop until the owner approves. This replaces every "Run **Opening a PR**" step; see `.agents/playbooks/requena-gate.md`.
2. **Commits and PRs.** Commits may land on a delegate or milestone branch in its own worktree. Committing to `main`, pushing or opening a PR happens only when the owner asks. Shipping and landing always need the owner.
3. **Workers.** The first line of every kickoff is `Read .agents/worker.md before anything else.` (absolute path). That contract then sends the worker to `vendor/pstack/skills/poteto-mode/worker.md`.
4. **Models.** Roles run on the provider that `.agents/poteto-roles.md` assigns, not on the vendored Models section. Cross-provider dispatch goes through T3 Code `delegate_task`; see `.agents/playbooks/requena-roles.md`.
5. **Independent review.** The author's provider never audits its own change. A required review with no reviewer from another provider stays `BLOCKED: independent review`.
6. **Decision trail.** Use `.agents/scripts/log-decision.sh` instead of `show-me-your-work`'s `log.sh`, one milestone per phase name. Each `pending_review` opens a numbered submission (`r1`, `r2`, ...); audits, approval, commit and withdrawal name it with `--ref`. `pnpm check` and the logger enforce the gate: the current submission needs an `audit_pass` from another provider (or the owner) before the owner logs `accepted`.
7. **Plugin agents.** `pstack:poteto-agent`, `pstack:comment-sicko` and the thermos reviewer agents are not registered here. Spawn the runtime's general subagent (or a T3 `delegate_task`) whose kickoff reads `.agents/worker.md`, then the matching file in `vendor/pstack/agents/`, in full.
8. **Driver skill.** Verify with `pnpm check`, then `.agents/skills/verify-requena-bots/SKILL.md` for live behavior.
9. **Feature maps.** Start from the map in `features/README.md` that owns the module and update it in the same change.

## Status

`node scripts/requena-ctl.mjs poteto` shows open phases, whose audit or approval each waits on, and whether the project playbooks still match the vendored ones.
