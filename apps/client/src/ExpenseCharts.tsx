import { useState, type CSSProperties, type KeyboardEvent } from "react";
import type { ExpenseGroup, ExpensePoint, ExpenseStatus } from "@requena-bots/shared";
import { categoryLook, money, monthHeadline, pointName, REST } from "./expenseWords.js";

const share = (part: number, whole: number) => whole <= 0 ? 0 : Math.min(100, Math.max(0, part / whole * 100));

/** The month as a bar: how much of the goal is gone, and a mark where an even pace would be today. */
export function MonthBar({ status, currency }: { status: ExpenseStatus; currency: string }) {
  const { goalCents, spentCents, day, days } = status;
  if (goalCents === undefined) return null;
  const { tone } = monthHeadline(status, currency);
  const today = day > 0 && day < days ? share(day, days) : undefined;
  return (
    <div className="month-bar" data-tone={tone} style={{ "--fill": share(spentCents, goalCents) + "%" } as CSSProperties} data-empty={spentCents <= 0}
      role="img" aria-label={money(spentCents, currency) + " de " + money(goalCents, currency)}>
      <span className="month-track"><span /></span>
      {today !== undefined && <i style={{ left: today + "%" }} data-side={today > 80 ? "left" : today < 12 ? "right" : undefined}>hoy</i>}
    </div>
  );
}

function useReading(count: number, first: number) {
  const [picked, pick] = useState<number>();
  const index = Math.min(count - 1, picked ?? first);
  function keys(event: KeyboardEvent) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    pick(Math.min(count - 1, Math.max(0, index + step)));
  }
  return { index, isReading: picked !== undefined, pick, keys };
}

function Values({ title, by, points, currency }: { title: string; by: ExpenseGroup; points: readonly ExpensePoint[]; currency: string }) {
  return (
    <table className="sr-only"><caption>{title}</caption><tbody>
      {points.map(({ key, cents }) => <tr key={key}><th scope="row">{pointName(by, key, true)}</th><td>{money(cents, currency)}</td></tr>)}
    </tbody></table>
  );
}

/**
 * Money over time as a line. With `slots`, the axis is longer than the data, such as a month that has not
 * ended, and `goalCents` draws the even pace that ends in the goal.
 */
export function LineChart({ title, by, points, currency, slots = points.length, goalCents }: {
  title: string; by: ExpenseGroup; points: readonly ExpensePoint[]; currency: string; slots?: number; goalCents?: number | undefined;
}) {
  const { index, isReading, pick, keys } = useReading(points.length, points.length - 1);
  const top = Math.max(goalCents ?? 0, 100, ...points.map(({ cents }) => cents)) * 1.08;
  const x = (at: number) => slots < 2 ? 50 : at / (slots - 1) * 100;
  const low = Math.min(0, ...points.map(({ cents }) => cents)) * 1.08;
  const y = (cents: number) => (top - cents) / (top - low) * 100;
  const line = points.map(({ cents }, at) => (at ? "L" : "M") + x(at) + " " + y(cents)).join("");
  const point = points[index];
  if (!point) return null;
  const end = x(points.length - 1);
  const ticks = [0, Math.round((slots - 1) / 2), slots - 1].filter((at, i, all) => all.indexOf(at) === i);
  const tickName = (at: number) => slots > points.length || by !== "month" ? String(at + 1) : pointName(by, points[at]?.key ?? "");
  return (
    <figure className="money-line" data-reading={isReading}>
      <div className="money-plot" role="img" tabIndex={0} aria-label={title + ". " + pointName(by, point.key, true) + ": " + money(point.cents, currency)}
        onKeyDown={keys} onBlur={() => pick(undefined)} onPointerLeave={() => pick(undefined)}
        onPointerDown={(event) => event.currentTarget.releasePointerCapture?.(event.pointerId)}
        onPointerMove={(event) => {
          const { left, width } = event.currentTarget.getBoundingClientRect();
          pick(Math.min(points.length - 1, Math.max(0, Math.round((event.clientX - left) / width * (slots - 1)))));
        }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="money-grid" d={"M0 " + y(0) + "H100M0 " + y(top / 2) + "H100"} />
          <path className="money-area" d={line + "L" + end + " " + y(0) + "L" + x(0) + " " + y(0) + "Z"} />
          {goalCents !== undefined && <path className="money-goal" d={"M0 " + y(goalCents / slots) + "L100 " + y(goalCents)} />}
          <path className="money-stroke" d={line} />
          {isReading && <path className="money-hair" d={"M" + x(index) + " 0V100"} />}
        </svg>
        {goalCents !== undefined && <span className="money-goal-name" style={{ top: y(goalCents) + "%" }}>Objetivo {money(goalCents, currency, true)}</span>}
        <span className="money-dot" style={{ left: x(index) + "%", top: y(point.cents) + "%" }} />
        <span className="money-tip" style={{ left: x(index) + "%", top: y(point.cents) + "%", "--back": x(index) + "%" } as CSSProperties}>
          <b>{money(point.cents, currency)}</b>
          {isReading && <small>{pointName(by, point.key, true)}{point.compareCents !== undefined && <>, a ritmo {money(point.compareCents, currency, true)}</>}</small>}
        </span>
      </div>
      <div className="money-axis" aria-hidden="true">{ticks.map((at) => <small key={at} style={{ left: x(at) + "%" }}>{tickName(at)}</small>)}</div>
      <Values title={title} by={by} points={points} currency={currency} />
    </figure>
  );
}

/** One column for each month, day, or weekday. The one being read says its amount above it. */
export function Columns({ title, by, points, currency, goalCents }: {
  title: string; by: ExpenseGroup; points: readonly ExpensePoint[]; currency: string; goalCents?: number | undefined;
}) {
  const highest = points.reduce((best, { cents }, at) => cents > (points[best]?.cents ?? 0) ? at : best, 0);
  const { index, pick } = useReading(points.length, by === "weekday" ? highest : points.length - 1);
  const top = Math.max(goalCents ?? 0, 100, ...points.map(({ cents }) => cents)) * 1.04;
  const low = Math.min(0, ...points.map(({ cents }) => cents)) * 1.04;
  const base = share(-low, top - low);
  const every = points.length > 12 ? 5 : 1;
  const read = points[index];
  return (
    <figure className="money-columns" data-many={points.length > 12}>
      {read && <figcaption><b>{money(read.cents, currency, true)}</b> <small>{pointName(by, read.key, true)}</small></figcaption>}
      <div onPointerLeave={() => pick(undefined)}>
        <span className="columns-zero" style={{ bottom: base + "%" }} />
        {goalCents !== undefined && <span className="columns-goal" style={{ bottom: base + share(goalCents, top - low) + "%" }}><small>{money(goalCents, currency, true)}</small></span>}
        {points.map(({ key, cents }, at) => (
          <button type="button" key={key} data-on={at === index} aria-label={pointName(by, key, true) + ": " + money(cents, currency)}
            onPointerEnter={() => pick(at)} onFocus={() => pick(at)} onClick={() => pick(at)}>
            <span data-back={cents < 0} style={{ height: share(Math.abs(cents), top - low) + "%", bottom: (cents < 0 ? base - share(-cents, top - low) : base) + "%" }} />
          </button>
        ))}
      </div>
      <div className="columns-axis" aria-hidden="true">
        {points.map(({ key }, at) => <small key={key} data-on={at === index}>{at % every === 0 ? pointName(by, key) : ""}</small>)}
      </div>
      <Values title={title} by={by} points={points} currency={currency} />
    </figure>
  );
}

function Name({ by, name }: { by: ExpenseGroup; name: string }) {
  if (by !== "category" || name === REST) return null;
  const { Icon, color } = categoryLook(name);
  return <span className="money-icon" style={{ "--money": color } as CSSProperties}><Icon aria-hidden="true" /></span>;
}

/** Where the money goes, longest first. A row opens its payments. */
export function Bars({ by, points, currency, open }: {
  by: ExpenseGroup; points: readonly ExpensePoint[]; currency: string; open?: ((key: string) => void) | undefined;
}) {
  const top = Math.max(1, ...points.map(({ key, cents }) => key === REST ? 0 : cents));
  return (
    <ul className="money-bars">
      {points.map(({ key, cents }) => {
        const row = <>
          <Name by={by} name={key} />
          <span><span><span dir="auto">{pointName(by, key, true)}</span><b>{money(cents, currency)}</b></span>
            {key !== REST && <span className="money-track"><span style={{ width: share(cents, top) + "%" }} /></span>}</span>
        </>;
        return <li key={key} data-rest={key === REST}>{open && key !== REST ? <button type="button" onClick={() => open(key)}>{row}</button> : <div>{row}</div>}</li>;
      })}
    </ul>
  );
}

const colorOf = (by: ExpenseGroup, key: string, at: number) =>
  key === REST ? "var(--money-0)" : by === "category" ? categoryLook(key).color : "var(--money-" + (at < 8 ? at + 1 : 0) + ")";

/** The parts of a whole. Every part says its name, amount, and share beside the ring. */
export function Ring({ title, by, points, currency }: { title: string; by: ExpenseGroup; points: readonly ExpensePoint[]; currency: string }) {
  const parts = points.map(({ key, cents, refundCents = 0 }) => ({ key, cents: cents + refundCents })).filter(({ cents }) => cents > 0);
  const back = points.reduce((sum, { refundCents = 0 }) => sum + refundCents, 0);
  const whole = parts.reduce((sum, { cents }) => sum + cents, 0);
  const starts = parts.map((_, at) => parts.slice(0, at).reduce((sum, { cents }) => sum + share(cents, whole), 0));
  return (
    <figure className="money-ring">
      <div role="img" aria-label={title + ": " + money(whole, currency)}>
        <svg viewBox="0 0 42 42" aria-hidden="true">
          {parts.map(({ key, cents }, at) => (
            <circle key={key} cx="21" cy="21" r="15.915" stroke={colorOf(by, key, at)}
              strokeDasharray={Math.max(0.4, share(cents, whole) - (parts.length > 1 ? 1 : 0)) + " 100"} strokeDashoffset={25 - (starts[at] ?? 0)} />
          ))}
        </svg>
        <b>{money(whole, currency, true)}</b>
      </div>
      <ul>{parts.map(({ key, cents }, at) => (
        <li key={key}><i style={{ background: colorOf(by, key, at) }} /><span dir="auto">{pointName(by, key, true)}</span>
          <small>{Math.round(share(cents, whole))} %</small><b>{money(cents, currency, true)}</b></li>
      ))}{back > 0 && <li><small>Sin contar {money(back, currency)} que te devolvieron.</small></li>}</ul>
    </figure>
  );
}

/** Each category against its own goal. */
export function Budgets({ points, status, currency, open }: {
  points: readonly ExpensePoint[]; status: ExpenseStatus; currency: string; open?: ((key: string) => void) | undefined;
}) {
  const even = status.day < status.days ? share(status.day, status.days) : undefined;
  return (
    <ul className="money-bars budgets">
      {points.map(({ key, cents, compareCents = 0 }) => {
        const rest = compareCents - cents;
        const tone = rest < 0 ? "over" : cents >= compareCents * 0.8 ? "warn" : "good";
        const row = <>
          <Name by="category" name={key} />
          <span><span><span dir="auto">{key}</span><b>{rest < 0 ? "Te pasas " + money(-rest, currency, true) : "Quedan " + money(rest, currency, true)}</b></span>
            <span className="money-track" data-tone={tone}><span style={{ width: share(cents, compareCents) + "%" }} />{even !== undefined && <i style={{ left: even + "%" }} />}</span>
            <small>{money(cents, currency, true)} de {money(compareCents, currency, true)}</small></span>
        </>;
        return <li key={key} data-tone={tone}>{open ? <button type="button" onClick={() => open(key)}>{row}</button> : <div>{row}</div>}</li>;
      })}
    </ul>
  );
}
