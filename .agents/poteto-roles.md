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
