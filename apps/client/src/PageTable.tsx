import type { CSSProperties } from "react";
import { CornerDownRight } from "lucide-react";
import type { PageBlock } from "@requena-bots/shared";
import { cellOf, groupRows, levelTitle, shapeTable, toneOf, unitOf, type Column, type TableShape } from "./tableShape.js";

type Table = Extract<PageBlock, { kind: "table" }>;

const HUES = [352, 18, 165, 192, 214, 248, 278, 322] as const;

function hueOf(text: string) {
  return HUES[Array.from(text).reduce((sum, char) => (sum * 31 + (char.codePointAt(0) ?? 0)) % 9973, 7) % HUES.length];
}

function Initial({ name }: { name: string }) {
  const letter = /[\p{L}\p{N}]/u.exec(name)?.[0] ?? "·";
  return <span className="row-initial" aria-hidden="true" style={{ "--hue": hueOf(name) } as CSSProperties}>{letter.toLocaleUpperCase("es")}</span>;
}

function Value({ row, column }: { row: readonly string[]; column: Column }) {
  const value = cellOf(row, column);
  const unit = unitOf(column, value);
  return <><span className="sr-only">{column.name}: </span>{value}{unit && " " + unit}</>;
}

function Row({ row, shape }: { row: readonly string[]; shape: TableShape }) {
  const { title, who, when, amount, level, next, notes, facts, isRanked } = shape;
  const has = (column: Column | undefined): column is Column => !!cellOf(row, column);
  const shownFacts = facts.filter(has);
  const tag = !isRanked && has(level);
  return (
    <li className="row-card" data-who={!!who}>
      {who && <Initial name={cellOf(row, who) || cellOf(row, title)} />}
      <div className="row-main">
        {isRanked && has(level) && <span className="sr-only"><Value row={row} column={level} />. </span>}
        {has(who) && <span className="row-who" dir="auto"><Value row={row} column={who} /></span>}
        <b dir="auto">{cellOf(row, title) ? <Value row={row} column={title} /> : "Sin " + title.name.toLocaleLowerCase("es")}</b>
        {(shownFacts.length > 0 || tag) && <div className="row-facts">
          {tag && level && <span className="row-tag" data-tone={toneOf(cellOf(row, level))}><Value row={row} column={level} /></span>}
          {shownFacts.map((column) => <span key={column.index}>{column.name && <small>{column.name}</small>} {cellOf(row, column)}</span>)}
        </div>}
      </div>
      {(has(when) || has(amount)) && <div className="row-side">
        {has(amount) && <strong><Value row={row} column={amount} /></strong>}
        {has(when) && <small><Value row={row} column={when} /></small>}
      </div>}
      {(has(next) || notes.some(has)) && <div className="row-more">
        {has(next) && <p className="row-next" dir="auto"><CornerDownRight aria-hidden="true" /><span><Value row={row} column={next} /></span></p>}
        {notes.filter(has).map((column) => <p key={column.index} dir="auto"><small>{column.name}</small>{cellOf(row, column)}</p>)}
      </div>}
    </li>
  );
}

function RowList({ block, shape }: { block: Table; shape: TableShape }) {
  return <div className="row-list">
    {block.title && <h3>{block.title}</h3>}
    {groupRows(block.rows, shape).map(({ level, rows }) => (
      <section key={level}>
        {shape.isRanked && <h4 data-tone={toneOf(level)}><i />{shape.level && levelTitle(shape.level, level)}<small>{rows.length}</small></h4>}
        <ul>{rows.map((row, index) => <Row key={index} row={row} shape={shape} />)}</ul>
      </section>
    ))}
  </div>;
}

function Grid({ block, amount }: { block: Table; amount: number | undefined }) {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={block.title ?? "Tabla"}>
      <table>
        {block.title && <caption>{block.title}</caption>}
        <thead><tr>{block.columns.map((column, i) => <th key={i} scope="col" data-amount={i === amount}>{column}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j} dir="auto" data-amount={j === amount}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/**
 * Draws a table for what it holds. Rows with sentences, such as mail or tasks, are always a list. Short data
 * is a grid while it fits and a list on a narrow screen. A table of two columns stays a grid.
 */
export function PageTable({ block }: { block: Table }) {
  const shape = shapeTable(block);
  if (!shape) return <Grid block={block} amount={undefined} />;
  if (shape.isProse) return <div className="table-box"><RowList block={block} shape={shape} /></div>;
  return <div className="table-box" data-fits>
    <Grid block={block} amount={shape.amount?.index} />
    <RowList block={block} shape={shape} />
  </div>;
}
