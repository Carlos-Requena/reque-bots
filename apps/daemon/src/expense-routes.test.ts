import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "@requena-bots/providers";
import { ExpenseViewSchema } from "@requena-bots/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer } from "./index.js";

const TOKEN = "correct-horse-battery-staple";
const STATEMENT =
  "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n" +
  "Card Payment,Current,2026-01-02 13:10:00,2026-01-03 08:00:00,Mercadona,-42.10,0.00,EUR,COMPLETED,1.00\n";

let directory = "";
let daemon: DaemonServer;
let url = "";

const call = async (path: string, method = "GET", body?: unknown, token = TOKEN) => {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "requena-expense-routes-"));
  daemon = createDaemonServer({
    databasePath: join(directory, "state.sqlite"),
    providers: new ProviderRegistry(),
    bearerToken: TOKEN,
    config: { port: 0 }
  });
  url = (await daemon.listen()).url;
});

afterEach(async () => {
  await daemon.close();
  rmSync(directory, { recursive: true });
});

it("needs the token on every route", async () => {
  for (const [method, path] of [
    ["GET", "/api/expenses"],
    ["GET", "/api/expenses/items"],
    ["POST", "/api/expenses/items"],
    ["PATCH", "/api/expenses/items/x"],
    ["DELETE", "/api/expenses/items/x"],
    ["PUT", "/api/expenses/goals"],
    ["POST", "/api/expenses/board/restore"],
    ["POST", "/api/expenses/pairs"],
    ["POST", "/api/expenses/import"]
  ] as const) {
    expect((await call(path, method, method === "GET" ? undefined : {}, "wrong")).status, path).toBe(401);
  }
});

it("keeps payments, goals, and an imported statement", async () => {
  const added = await call("/api/expenses/items", "POST", { amount: 12.5, merchant: "Glovo", date: "2026-01-05" });
  expect(added).toMatchObject({ status: 201, body: { amountCents: 1250, source: "manual" } });
  const again = { amount: 12.5, merchant: "Glovo", date: "2026-01-05" };
  expect((await call("/api/expenses/items", "POST", again)).status).toBe(409);
  const id = String(added.body["id"]);
  expect((await call(`/api/expenses/items/${id}`, "PATCH", { category: "Ocio" })).body).toMatchObject({ category: "Ocio" });
  expect((await call(`/api/expenses/items/${id}`, "PATCH", {})).status).toBe(400);
  expect((await call("/api/expenses/goals", "PUT", { monthly: 100 })).body).toMatchObject({ monthlyCents: 10000 });
  expect((await call("/api/expenses/import", "POST", { text: STATEMENT })).body).toMatchObject({ added: 1 });
  expect((await call("/api/expenses/import", "POST", { text: "a,b" })).status).toBe(400);
  const view = ExpenseViewSchema.parse((await call("/api/expenses?month=2026-01")).body);
  expect(view.status).toMatchObject({ spentCents: 5460, goalCents: 10000, count: 2 });
  expect((await call("/api/expenses?month=2026-13")).status).toBe(400);
  const items = (await call("/api/expenses/items?month=2026-01&category=ocio")).body["items"];
  expect(items).toMatchObject([{ merchant: "Glovo" }]);
  expect((await call(`/api/expenses/items/${id}`, "DELETE")).body).toEqual({ deleted: true });
  expect((await call(`/api/expenses/items/${id}`, "DELETE")).status).toBe(404);
  expect((await call("/api/expenses/board/restore", "POST")).status).toBe(200);
});
