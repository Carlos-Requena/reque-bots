---
extends: feature, bug-fix, refactoring, perf-issue, hillclimb, visual-parity
when: Any Requena_Bots playbook step that delegates code to a subagent.
---

# Requena role routing

- **In** "to a subagent using your configured" pick the provider, model and settings by the area the change touches, from `.agents/poteto-roles.md` (single source of model names), before dispatching.
  - `apps/client` UI, visual design, animations or 3D Ralsei-Bot edits: the **Visual Design, UI & 3D Ralsei-Bot** role in `.agents/poteto-roles.md`. No other model writes this code; cross-provider visual verification and audits are allowed.
  - `packages/*` and `apps/daemon`: the **Core Harness, Backend & Security** role in `.agents/poteto-roles.md`.
  - Verification runs and parallel checks: the **Verification & Swarm Workers** role in `.agents/poteto-roles.md`.
  - Scoped mechanical edits, exploration and fixtures: the **Fast Triage / Focused Helpers** role in `.agents/poteto-roles.md` (never final verification).
  - When the target provider is not the session's own, dispatch with T3 Code `delegate_task`, with `isolation: "worktree"` when another worker edits files at the same time. Otherwise use the runtime's native subagent tool.
  - The kickoff's first line is `Read .agents/worker.md before anything else.` with the absolute path.
- **In** "delegate via the **arena** skill instead" for UI code every arena runner uses the **Visual Design, UI & 3D Ralsei-Bot** role from `.agents/poteto-roles.md`, varied by brief rather than by model. The cross-judge runs on another provider and writes no code.
- **In** "Migrate one component at a time" each component owner uses the **Visual Design, UI & 3D Ralsei-Bot** role from `.agents/poteto-roles.md`, one worktree per component.
