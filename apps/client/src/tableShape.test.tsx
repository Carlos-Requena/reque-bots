import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PageBlock } from "@requena-bots/shared";
import { PageTable } from "./PageTable.js";
import { groupRows, shapeTable, toneOf } from "./tableShape.js";

type Table = Extract<PageBlock, { kind: "table" }>;

const mail: Table = {
  kind: "table", id: "mail", columns: ["Prioridad", "Remitente", "Asunto", "Fecha (UTC)", "Acción"],
  rows: [
    ["Alta", "Google", "Datos compartidos", "21 dic, 12:37", "Si no fuiste tú, revisa la seguridad de la cuenta."],
    ["Media", "InfoJobs", "14 ofertas", "21 dic, 15:16", "Míralas cuando tengas tiempo."],
    ["Alta", "OpenAI", "Nuevo inicio de sesión", "20 dic, 12:33", ""]
  ]
};
const spending: Table = {
  kind: "table", id: "spending", title: "Gastos", columns: ["Fecha", "Concepto", "Categoría", "Importe", "IVA"],
  rows: [["21 dic", "Supermercado", "Comida", "43,20 €", "4,32 €"], ["20 dic", "Tren", "Transporte", "61,90 €", "6,19 €"]]
};
const draw = (block: Table) => renderToStaticMarkup(<PageTable block={block} />);
const names = (block: Table) => {
  const shape = shapeTable(block);
  return shape && {
    ...Object.fromEntries((["title", "who", "when", "amount", "level", "next"] as const).map((key) => [key, shape[key]?.name])),
    notes: shape.notes.map(({ name }) => name), facts: shape.facts.map(({ name }) => name)
  };
};

describe("what each column is for", () => {
  it("reads a mail table and a spending table", () => {
    expect(names(mail)).toEqual({
      title: "Asunto", who: "Remitente", when: "Fecha (UTC)", amount: undefined, level: "Prioridad", next: "Acción", notes: [], facts: []
    });
    expect(shapeTable(mail)).toMatchObject({ isProse: true, isRanked: true });
    expect(names(spending)).toEqual({
      title: "Concepto", who: undefined, when: "Fecha", amount: "Importe", level: undefined, next: undefined, notes: [], facts: ["Categoría", "IVA"]
    });
    expect(shapeTable(spending)).toMatchObject({ isProse: false, isRanked: false });
  });

  it("does not take words for an amount, and falls back to a column that names the rows", () => {
    expect(names({ ...spending, columns: ["A", "B", "Total"], rows: [["x", "uno", "mucho"], ["x", "dos", "poco"]] })).toMatchObject({
      title: "B", amount: undefined, facts: ["A", "Total"]
    });
  });

  it("leaves small and empty tables as a grid", () => {
    expect(shapeTable({ columns: ["Tema", "Menciones"], rows: [["Batería", "28"]] })).toBeUndefined();
    expect(shapeTable({ columns: mail.columns, rows: [] })).toBeUndefined();
    expect(draw({ ...mail, rows: [] })).toContain("<table>");
  });

  it("groups by priority in the order of the bot, and colors only what it knows", () => {
    const shape = shapeTable(mail);
    if (!shape) throw new Error("Missing shape");
    expect(groupRows(mail.rows, shape).map(({ level, rows }) => [level, rows.map((row) => row[1])])).toEqual([
      ["Alta", ["Google", "OpenAI"]], ["Media", ["InfoJobs"]]
    ]);
    expect(["Alta", "Urgente", "Media", "Pendiente", "Baja", "Pagado", "Azul"].map(toneOf)).toEqual(["high", "high", "mid", "mid", "good", "good", "plain"]);
  });
});

describe("the drawing", () => {
  it("shows every value of a list, with the time zone beside the time", () => {
    const html = draw(mail);
    expect(html).not.toContain("<table");
    for (const value of mail.rows.flat().filter(Boolean)) if (!/^(?:Alta|Media)$/.test(value)) expect(html).toContain(value);
    expect(html).toContain("Prioridad alta");
    expect(html).toContain("21 dic, 12:37 UTC");
    expect(html.match(/<li/g)).toHaveLength(3);
  });

  it("never adds a second currency, a zone to words, or changes a value", () => {
    const html = draw({
      ...spending, columns: ["Prioridad (SLA)", "Concepto", "Total (USD)", "Fecha (UTC)", "Referencia (SKU)", "Notas (admin)"],
      rows: [["P1-UPPER", "Uno", "€10", "Pendiente", "7 SKU", "Una nota larga para que esto sea una lista."],
        ["P1-UPPER", "Dos", "12", "21 dic, 9:30", "8", "Otra nota larga para que esto sea una lista."]]
    });
    for (const text of ["€10<", "12 USD", "Pendiente<", "21 dic, 9:30 UTC", "Prioridad (SLA): P1-UPPER", "Referencia (SKU)", "7 SKU<", "Notas (admin)"]) expect(html).toContain(text);
    expect(["Alternativa", "Activación manual", "Bajada"].map(toneOf)).toEqual(["plain", "plain", "plain"]);
  });

  it("keeps cells without a heading, and says when a row has no title", () => {
    const html = draw({ ...mail, rows: [...mail.rows, ["Alta", "Ana", "", "", "Llámala esta tarde sin falta.", "celda suelta"]] });
    expect(html).toContain("celda suelta");
    expect(html).toContain("Sin asunto");
  });

  it("draws short data as a grid and as a list, for the screen to pick one", () => {
    const html = draw(spending);
    expect(html).toContain("data-fits");
    expect(html).toContain("<table>");
    expect(html).toContain('<td dir="auto" data-amount="true">43,20 €</td>');
    expect(html.match(/<li/g)).toHaveLength(2);
  });
});
