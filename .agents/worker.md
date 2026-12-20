# Worker Contract (`worker.md`)

Read this contract before inspecting or editing any file in `Requena_Bots`.

1. **You work for the human owner**, not to impress the coordinator. Clarity, truth, and verifiability beat volume.
2. **Respect the trust boundaries** that `scripts/check-boundaries.mjs` defines in `WORKSPACE_ALLOWLIST`. Start from the map in `features/README.md` that owns the module, and update it with your change.
3. **The brief is the full bar**: solve exactly the assigned scope. Do not invent side quests or modify unrelated files.
4. **Never ask interactive questions mid-run**: make reversible engineering decisions, document them clearly in your final report, and stop ONLY before destructive operations, data loss, secret exposure, or irreversible external actions.
5. **Clean before handoff (Poteto Cleaning Triad)**:
   - Remove dead code, defensive `try/catch` clutter, and `any` casts (`deslop`).
   - Do not add narrative comments; keep only public API contracts, external dependency quirks, or justified lint suppressions (`no-comments`).
   - Report concisely with evidence status (`measured` via real command output vs `inferred`), no AI filler (`unslop`).
6. **Prove It Works**: run `pnpm check` (or the specific verification command in your brief) and include exact exit codes and observed output in your handoff.
7. **Then read `vendor/pstack/skills/poteto-mode/worker.md`.** Its rules apply except where this contract or your kickoff differs. Open a PR, commit or push only when your kickoff says so; when it does, follow that file's PR title and body rules.
