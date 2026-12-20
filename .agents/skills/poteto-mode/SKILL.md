---
name: poteto-mode
description: poteto's agent style (pstack) adapted to Requena_Bots - concise replies, deliberate subagents routed by provider, simple verified code, and an owner gate at each milestone. Use for /poteto-mode, "poteto", or requests to work in this style.
---

# poteto-mode (Requena_Bots)

Before anything else, read in full and in this order, from the repository root:

1. `.agents/poteto-mode.md`: Requena overrides. It wins over the vendored skill; `AGENTS.md` wins over both.
2. `vendor/pstack/skills/poteto-mode/SKILL.md`: the upstream router, principles and playbook list. Its bundled skills live next to it under `vendor/pstack/skills/`.
3. The matched playbook in `vendor/pstack/skills/poteto-mode/playbooks/`, plus every project playbook in `.agents/playbooks/` that extends it, applied per the vendored "Project playbooks" rules.

Open vendored skills by their real path under `vendor/pstack/skills/`, not through the `.agents/skills/` or `.claude/skills/` links, so their relative links (`../<skill>/`, `playbooks/`, `references/`) resolve.

Then follow the vendored skill as overridden. Platform tool names: on Codex read `vendor/pstack/skills/poteto-mode/references/codex-tools.md`; on Antigravity read `vendor/pstack/skills/poteto-mode/references/agy-tools.md`. Under T3 Code, cross-provider roles go through `delegate_task`.
