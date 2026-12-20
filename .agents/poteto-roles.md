# Poteto Lite — Multi-Subscription Role Routing

Adapted from `pstack` (Poteto / SpaceXSI) to leverage local subscriptions across Antigravity, Codex, and Claude instead of a single provider.

## Role Matrix

| Role | Provider (`T3 Code`) | Model & Settings | Scope |
| :--- | :--- | :--- | :--- |
| **Coordinator / Architect** | `antigravity` | `gemini-4-neon` (`thought_level: "high"` default; `"xhigh"` for roadmap, boundaries & `/arena`) | Owns roadmap, step-by-step teaching, boundaries, verification orchestration, and user handoffs. |
| **Visual Design, UI & 3D Ralsei-Bot** *(mandatory for edits)* | `codex` | `gpt-6.3-astra` (`reasoningEffort: "high"`) | Exclusive owner of design system, `apps/client` UI (macOS + iPhone responsive), animations, and 3D Ralsei-Bot implementation. |
| **Core Harness, Backend & Security** | `claudeAgent` | `claude-opus-5-5` (`effort: "medium"` default; `"high"` for security gates, sandbox & hard architecture) | Implements `control-plane`, `providers`, `sandbox`, `daemon`, durable persistence, and security gates. *(Use `claude-sonnet-5-5` only at `effort: "medium"` for routine backend tasks.)* |
| **Verification & Swarm Workers** | `antigravity` or `codex` | `gemini-helium` (`thought_level: "high"`) / `gpt-6.2-sol` (`medium`); `gemini-4-neon` (`thought_level: "high"`) for visual UI/3D checks | End-to-end verification runs, parallel package checks, and test-driven validation. |
| **Fast Triage / Focused Helpers** | `claudeAgent` or `codex` | `claude-haiku-5-5` (≤100K ctx) / `gpt-6-luna` | Read-only repo exploration, test fixtures, and trivial scoped refactors (never final verification). |
| **Cross-Provider Auditor (`/interrogate`)** | **Always different from author** | If author = Antigravity -> Claude or Codex; if author = Codex -> Claude or Antigravity; if author = Claude -> Codex or Antigravity. **Audit effort cap:** `claude-opus-5-5` at `effort: "medium"`, `gemini-4-neon` at `thought_level: "high"`, `gpt-6.2-sol` at `reasoningEffort: "medium"` (never high/xhigh for Opus or xhigh for Neon audits). | Adversarial review focused on executable proof before marking any milestone complete. |

## Escalation Rules

1. Every delegated worker MUST read `.agents/worker.md` before taking action.
2. Never delegate UI or 3D Ralsei-Bot **implementation or editing** to any model other than the **Visual Design, UI & 3D Ralsei-Bot** role in the matrix above. Cross-provider visual verification (via **Verification & Swarm Workers**) and code audits are allowed and encouraged.
3. Use `isolation: "worktree"` whenever two workers edit files concurrently.
4. Keep prose lean: if an agent repeats the same mistake twice, encode it into ESLint, TypeScript types, or a test instead of adding paragraphs to `AGENTS.md`.
5. If an area owner fails to resolve a `bug-fix`, `perf-issue`, or `hillclimb` after 2 attempts, escalate **diagnosis only** (not editing outside its owned area) to a fresh-context worker from another provider (when the area owner is not `codex`, prefer the **Visual Design, UI & 3D Ralsei-Bot** role for terminal/perf root cause; otherwise pick the **Coordinator / Architect** or **Core Harness, Backend & Security** role from another provider).

## pstack Roles

`vendor/pstack/skills/poteto-mode/SKILL.md` names roles by model family. In this repository they map to the matrix above:

| pstack role | Runs on |
| :--- | :--- |
| `feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb` | The provider that owns the touched area (`.agents/playbooks/requena-roles.md`). |
| `judgment and prose` | The coordinator. |
| `swarm workers`, verification runs | Verification & Swarm Workers. |
| `interrogate reviewers`, `arena runners`, Shipping verifiers | At least one seat outside the author's provider; the verdict that counts comes from that seat. |

Each milestone submission (`pending_review`, ref `rN`) names its `author`; its review is `audit_pass` or `audit_fail` naming the `auditor` and the same ref. Parties are `provider:model` (`codex`, `claude` or `antigravity`) or `owner`. `pnpm check` rejects `accepted` until the current ref has an `audit_pass` from another provider, and only the owner logs `accepted`.
