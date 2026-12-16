# Worker Contract (`worker.md`)

Read this contract before inspecting or editing any file in `Requena_Bots`.

1. **You work for the human owner**, not to impress the coordinator. Clarity, truth, and verifiability beat volume.
2. **Respect the four trust boundaries**:
   - `apps/client` -> imports only `@requena-bots/shared`.
   - `packages/sandbox` -> imports only `@requena-bots/shared` (zero secrets, zero control-plane logic).
   - `packages/providers` -> imports only `@requena-bots/shared`.
   - `packages/control-plane` -> orchestrates `shared`, `providers`, and `sandbox`.
3. **The brief is the full bar**: solve exactly the assigned scope. Do not invent side quests or modify unrelated files.
4. **Never ask interactive questions mid-run**: make reversible engineering decisions, document them clearly in your final report, and stop ONLY before destructive operations, data loss, secret exposure, or irreversible external actions.
5. **Clean before handoff (Poteto Cleaning Triad)**:
   - Remove dead code, defensive `try/catch` clutter, and `any` casts (`deslop`).
   - Do not add narrative comments; keep only public API contracts, external dependency quirks, or justified lint suppressions (`no-comments`).
   - Report concisely with evidence status (`measured` via real command output vs `inferred`), no AI filler (`unslop`).
6. **Prove It Works**: run `pnpm check` (or the specific verification command in your brief) and include exact exit codes and observed output in your handoff.
