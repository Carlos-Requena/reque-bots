---
extends: feature, bug-fix, refactoring, perf-issue, hillclimb, visual-parity
when: Any Requena_Bots playbook step that delegates code to a subagent.
---

# Requena role routing

- **In** "to a subagent using your configured" pick the provider by the area the change touches, from `.agents/poteto-roles.md`, before the model.
  - `apps/client` UI, visual design, animations or the 3D Ralsei-Bot: Codex `gpt-6.3-astra` with `reasoningEffort: "high"`. No other model writes this code.
  - `packages/*` and `apps/daemon`: Claude, `claude-opus-5-5` or `claude-sonnet-5-5` with `effort: "high"`.
  - Scoped mechanical edits and fixtures: `claude-haiku-5-5` or `gpt-6-luna`.
  - When the target provider is not the session's own, dispatch with T3 Code `delegate_task`, with `isolation: "worktree"` when another worker edits files at the same time. Otherwise use the runtime's native subagent tool.
  - The kickoff's first line is `Read .agents/worker.md before anything else.` with the absolute path.
- **In** "delegate via the **arena** skill instead" for UI code every arena runner is Codex `gpt-6.3-astra` with `reasoningEffort: "high"`, varied by brief rather than by model. The cross-judge runs on another provider and writes no code.
- **In** "Migrate one component at a time" each component owner is Codex `gpt-6.3-astra` with `reasoningEffort: "high"`, one worktree per component.
