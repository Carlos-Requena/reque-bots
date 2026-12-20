---
extends: feature, bug-fix, refactoring, perf-issue, hillclimb, visual-parity, authoring-a-skill
when: Any Requena_Bots milestone that changes code, prose rules or skills.
---

# Requena milestone gate

One milestone per phase name in `.agents/decisions.tsv`, for example `poteto-mode/M3`.

- **In** "Commit liberally" commit only on a delegate or milestone branch in its own worktree. Nothing reaches `main` or a remote until the owner approves.
- **In** "One commit per accepted fix" the same branch rule holds: commit on the milestone branch, never on `main`.
- **In** "Rebase into small" rebase only the milestone branch; landing it waits for the owner.
- **In** "Stage the commits" stage them on the milestone branch; landing it waits for the owner.
- **Replace** "Run **Opening a PR**" with: Close the milestone instead of opening a PR.
  1. Run `pnpm check` and quote its exit code and test count.
  2. Log `.agents/scripts/log-decision.sh <phase> <decision> <why> <evidence> pending_review <author>`, where `<author>` is the `provider:model` that wrote the change, or `owner`. It prints the submission's ref, such as `r2`.
  3. Dispatch the audit of that ref to a provider other than the author's, per `.agents/poteto-roles.md`, with `.agents/worker.md` as the kickoff's first line. Log the verdict as `audit_pass` or `audit_fail <author> --auditor <provider:model> --ref <rN>`. After `audit_fail`, fix, log a new `pending_review`, and audit the new ref.
  The owner may waive the independent audit by logging `audit_pass <author> --auditor owner --ref <rN>`; a submission authored by `owner` needs no audit.
  4. Explain the milestone to the owner in plain language and stop. The owner's approval is `accepted owner --ref <rN>`. Merge to `main`, push or open a PR only when the owner asks; then follow the vendored Opening a PR playbook.
