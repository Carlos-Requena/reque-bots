import { parseInput, type DurableControlPlane } from "@requena-bots/control-plane";
import {
  AddExpenseRequestSchema,
  ExpenseGoalsInputSchema,
  ImportExpensesRequestSchema,
  PatchExpenseSchema,
  SettleExpensePairRequestSchema
} from "@requena-bots/shared";
import { json, param, route, type Route } from "./routing.js";

/**
 * The expense ledger of the owner, its goals, its board, and the import of a statement. All of it is
 * private owner data, so `isGovernedPath` covers every route.
 */
export function createExpenseRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/expenses", ({ query }) =>
      json(controlPlane.getExpenses(query.get("month") ?? undefined))
    ),
    route("GET", "/api/expenses/items", ({ query }) =>
      json({
        items: controlPlane.listExpenses({
          month: query.get("month") ?? undefined,
          category: query.get("category") ?? undefined,
          search: query.get("search") ?? undefined
        })
      })
    ),
    route("POST", "/api/expenses/items", async (context) =>
      json(
        controlPlane.addExpense(parseInput(AddExpenseRequestSchema, await context.readBody())),
        201
      )
    ),
    route("PATCH", "/api/expenses/items/:id", async (context) =>
      json(
        controlPlane.updateExpense(
          param(context, "id"),
          parseInput(PatchExpenseSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/expenses/items/:id", (context) => {
      controlPlane.deleteExpense(param(context, "id"));
      return json({ deleted: true });
    }),
    route("PUT", "/api/expenses/goals", async (context) =>
      json(
        controlPlane.setExpenseGoals(parseInput(ExpenseGoalsInputSchema, await context.readBody()))
      )
    ),
    route("POST", "/api/expenses/board/restore", () => json(controlPlane.restoreExpenseBoard())),
    route("POST", "/api/expenses/pairs", async (context) =>
      json(
        controlPlane.settleExpensePair(
          parseInput(SettleExpensePairRequestSchema, await context.readBody())
        )
      )
    ),
    route("POST", "/api/expenses/import", async (context) =>
      json(
        controlPlane.importExpenses(
          parseInput(ImportExpensesRequestSchema, await context.readBody())
        )
      )
    )
  ];
}
