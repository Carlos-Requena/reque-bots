# Expenses

## Entry Points
- **Contracts**: `packages/shared/src/expenses.ts` (payments, goals, board, artifacts, and the six `expense_*` actions)
- **Ledger**: `packages/control-plane/src/expenses.ts`, stored by `packages/control-plane/src/sqlite-store.ts` (schema v16)
- **Revolut statement**: `packages/control-plane/src/revolut.ts`
- **Routes**: `apps/daemon/src/expense-routes.ts`
- **Panel**: `apps/client/src/Expenses.tsx`, `apps/client/src/ExpenseCharts.tsx`, `apps/client/src/expenseWords.ts`, `apps/client/src/previewExpenses.ts` (sample without a Mac)
- **Results in a chat or a call, and the approval to delete**: `apps/client/src/ExpenseCard.tsx`

## Core Invariants
- **The daemon does the sums.** Models get totals, pace, and projection already worked out, in cents. Only payments in the currency of the ledger (EUR) count towards totals and goals. Others are listed apart and never converted. Totals stop at today: a payment with a later date is listed and counts as scheduled, without a notice, until its day comes. The scheduler checks the goals once a day for that.
- **Categories**: a payment without one gets the one that somebody last chose for its merchant, then the usual one of its kind (a transfer, cash), then one from a list of known merchants, then `Otros`.
- **No doubles**: the same merchant, day, and amount is skipped unless `allowDuplicates` says that it is another payment. An import never adds a row twice, whatever its balance or its language, and never brings back a deleted one. It does not revise a row that it already has. It links a row to a payment logged by hand with the same amount within four days if they share a word of their names, or their category within one day, and if no other payment fits as well. Any other pair of an imported and a hand-logged payment with the same amount within four days waits in `similar`, and the panel asks the owner until they say whether it is one payment or two. Joining keeps the payment by hand and the whole notes of both, and is refused if they do not fit.
- **Revolut**: a CSV statement in English or Spanish. Only completed payments that leave the account and their refunds count, with their fees. Top-ups, exchanges, moves to an own pocket, and money received are ignored. A row with an impossible day or amount counts as `unreadable` and is not stored. There is no bank connection. The client sends a `.csv` attachment as `text/plain`, and `expense_import` reads the newest statement of the session.
- **What needs the owner**: every action runs at once, because the ledger is private and local, except deleting, which is `expense.delete` and accepts only `allow_once`. A routine may only query, and only with `expenses` in its `reads`. A delegated bot has no access.
- **Goals**: one for the month and one for each category. Crossing 80% or 100% leaves one `proactive` notification each per month. Changing the amount of a goal starts over for that goal only.
- **Board**: at most 12 widgets of six kinds (`goal`, `pace`, `breakdown`, `budgets`, `recent`, `note`), which `expense_board` replaces as a whole. `expense_query` returns the present one, and the payments 25 at a time: a query goes on `after` the id in `next`. The board before is kept, and the owner or a bot can put it back. A stored board that no longer fits falls back to the first one, and never blocks the payments.
- **Private data**: every `/api/expenses` route needs governed access. Without it, a chat shows a placeholder instead of each `expense_*` request and result. Secrets are scrubbed before a hook, a payment, or the board sees them.

## Use

**Paneles** starts with the expense card, and **Hoy** shows it once there is something in it. It opens the panel of the month: the arrows change month, the target sets goals, the file icon imports a statement, and **+** logs a payment. Touch a payment to correct or delete it, and a category or a merchant to see its payments. Any bot can log, correct, report, import, and rearrange the panel from a chat or a call. For regular reports, ask a bot for a routine that reads the expenses.

## Verify

`pnpm vitest run packages/control-plane/src/expenses.test.ts apps/daemon/src/expense-routes.test.ts apps/client/src/expenses.test.tsx`

Only invented statements in the format of Revolut were tested, never one of a real account.
