import * as S from "@requena-bots/shared";

const REFUSED = "Es una muestra. Conecta tu Mac para apuntar tus gastos.";
const GOAL = 80_000;
const MONTHS = [71_240, 83_910, 76_480, 68_020, 79_300];
const TITLES = ["Supermercado", "Restaurantes", "Casa", "Transporte", "Suscripciones", "Ocio"] as const;
const PLACES: Readonly<Record<(typeof TITLES)[number], readonly (readonly [string, number])[]>> = {
  Supermercado: [["Mercadona", 4210], ["Lidl", 2365], ["Frutería Pili", 890]],
  Restaurantes: [["Bar La Plaza", 1450], ["Glovo", 1890], ["Casa Paco", 3200]],
  Casa: [["Iberdrola", 4830]],
  Transporte: [["Repsol", 4000], ["Renfe", 1260]],
  Suscripciones: [["Spotify", 1199], ["Netflix", 1399]],
  Ocio: [["Cines Yelmo", 940]]
};

function sample(now: Date) {
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  const month = today.slice(0, 7);
  const day = now.getDate();
  const places = TITLES.flatMap((category) => PLACES[category].map(([merchant, amountCents]) => ({ category, merchant, amountCents })));
  const items: S.ExpenseRecord[] = places.map((place, index) => ({
    ...place, id: "sample-" + index, currency: "EUR", source: "revolut" as const, createdAtIso: now.toISOString(),
    date: month + "-" + String(Math.max(1, day - Math.floor(((index * 5) % places.length) * day / places.length))).padStart(2, "0")
  }));
  return { today, month, day, items: items.toSorted((a, b) => b.date.localeCompare(a.date)) };
}

const total = (items: readonly S.ExpenseRecord[]) => items.reduce((sum, { amountCents }) => sum + amountCents, 0);

function view(now = new Date()): S.ExpenseView {
  const { today, month, day, items } = sample(now);
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const spentCents = total(items);
  const by = (key: "category" | "merchant") => [...new Set(items.map((item) => item[key]))]
    .map((name) => ({ key: name, cents: total(items.filter((item) => item[key] === name)) }))
    .toSorted((a, b) => b.cents - a.cents);
  const budgets = { Restaurantes: 9000, Supermercado: 20_000 };
  const pace = Array.from({ length: day }, (_, index) => {
    const key = month + "-" + String(index + 1).padStart(2, "0");
    return { key, cents: total(items.filter(({ date }) => date <= key)), compareCents: Math.round(GOAL * (index + 1) / days) };
  });
  const months = [...MONTHS, spentCents].map((cents, index) => ({
    key: new Date(Date.UTC(now.getFullYear(), now.getMonth() - 5 + index, 1)).toISOString().slice(0, 7), cents
  }));
  const series = (points: S.ExpensePoint[]) => ({ kind: "series" as const, points, totalCents: points.reduce((sum, { cents }) => sum + cents, 0) });
  return S.ExpenseViewSchema.parse({
    currency: "EUR", today, categories: [...S.DEFAULT_EXPENSE_CATEGORIES], board: S.DEFAULT_EXPENSE_BOARD, canRestoreBoard: false, similar: [], firstMonth: month,
    goals: { monthlyCents: GOAL, categoryCents: budgets },
    status: {
      month, spentCents, goalCents: GOAL, expectedCents: Math.round(GOAL * day / days), scheduledCents: 0, projectedCents: Math.round(spentCents / day * days),
      previousCents: MONTHS.at(-1) ?? 0, day, days, count: items.length, others: []
    },
    data: {
      goal: { kind: "status" }, pace: { kind: "series", points: pace, totalCents: spentCents },
      categories: series(by("category")), merchants: series(by("merchant").slice(0, 5)), months: series(months),
      budgets: series(Object.entries(budgets).map(([key, compareCents]) => ({ key, compareCents, cents: total(items.filter(({ category }) => category === key)) }))),
      recent: { kind: "items", items: items.slice(0, 8) }
    }
  });
}

/** The sample of the expense panel. It shows a month, and refuses to change it. */
export function previewExpenses() {
  const refuse = async (): Promise<never> => { throw new Error(REFUSED); };
  return {
    expenses: async () => view(),
    expenseItems: async () => sample(new Date()).items,
    addExpense: refuse, patchExpense: refuse, deleteExpense: refuse,
    setExpenseGoals: refuse, restoreExpenseBoard: refuse, settleExpensePair: refuse, importExpenses: refuse
  };
}
