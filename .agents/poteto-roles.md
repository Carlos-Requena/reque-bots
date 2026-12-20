# Poteto Lite — Multi-Subscription Role Routing

Adapted from `pstack` (Poteto / SpaceXSI) to leverage local subscriptions across Antigravity, Codex, and Claude instead of a single provider.

## Role Matrix

| Role | Provider (`T3 Code`) | Model & Settings | Scope |
| :--- | :--- | :--- | :--- |
| **Coordinator / Architect** | `antigravity` | `gemini-4-neon` (`thought_level: "xhigh"`) | Owns roadmap, step-by-step teaching, boundaries, verification orchestration, and user handoffs. |
| **Visual Design, UI & 3D Ralsei-Bot** *(mandatory)* | `codex` | `gpt-6.3-astra` (`reasoningEffort: "high"`) | Exclusive owner of design system, `apps/client` UI (macOS + iPhone responsive), animations, and the 3D Ralsei-Bot model. |
| **Core Harness, Backend & Security** | `claudeAgent` | `claude-opus-5-5` (`effort: "high"`) or `claude-sonnet-5-5` (`effort: "high"`) | Implements `control-plane`, `providers`, `sandbox`, `daemon`, durable persistence, and security gates. |
| **Fast Triage / Focused Helpers** | `claudeAgent` or `codex` | `claude-haiku-5-5` / `gpt-6-luna` | Scoped refactors, test fixtures, or fast read-only checks. |
| **Cross-Provider Auditor (`/interrogate`)** | **Always different from author** | If author = Antigravity -> Claude or Codex; if author = Codex -> Claude or Antigravity; if author = Claude -> Codex or Antigravity | Adversarial review before marking any milestone complete. |

## Escalation Rules

1. Every delegated worker MUST read `.agents/worker.md` before taking action.
2. Never delegate UI or 3D Ralsei-Bot work to any model other than `gpt-6.3-astra` (`reasoningEffort: "high"`).
3. Use `isolation: "worktree"` whenever two workers edit files concurrently.
4. Keep prose lean: if an agent repeats the same mistake twice, encode it into ESLint, TypeScript types, or a test instead of adding paragraphs to `AGENTS.md`.

## pstack Roles

`vendor/pstack/skills/poteto-mode/SKILL.md` names roles by model family. In this repository they map to the matrix above:

| pstack role | Runs on |
| :--- | :--- |
| `feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb` | The provider that owns the touched area (`.agents/playbooks/requena-roles.md`). |
| `judgment and prose` | The coordinator. |
| `swarm workers`, verification runs | Fast Triage models. |
| `interrogate reviewers`, `arena runners`, Shipping verifiers | At least one seat outside the author's provider; the verdict that counts comes from that seat. |

Each milestone submission (`pending_review`, ref `rN`) names its `author`; its review is `audit_pass` or `audit_fail` naming the `auditor` and the same ref. Parties are `provider:model` (`codex`, `claude` or `antigravity`) or `owner`. `pnpm check` rejects `accepted` until the current ref has an `audit_pass` from another provider, and only the owner logs `accepted`.
