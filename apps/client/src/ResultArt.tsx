import { useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Check, Plane } from "lucide-react";
import type { AppItem } from "@requena-bots/shared";
import { stateName } from "./labels.js";
import { ResultDate } from "./ResultCard.js";
import { amountLabel, clashes, idNote, quoted, type Block, type Price, type Series } from "./resultShapes.js";
import { buzz, clamp, usePan } from "./look/motion.js";

const QUARTER = 0.25;

export function hourLabel(hour: number) {
  const minutes = Math.round(hour * 60);
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0");
}

/** One day of the calendar. An event can be dragged to a free time, and then the bot is asked to move it. */
export function DayBoard({ date, blocks, select, reply }: {
  date: Date; blocks: readonly Block[]; select: (item: AppItem) => void; reply?: ((text: string) => void) | undefined;
}) {
  const [moved, move] = useState<{ index: number; start: number } | null>(null);
  const [sent, finish] = useState(false);
  const board = useRef<HTMLDivElement>(null);
  const shown = blocks.map((block, index) => moved?.index === index
    ? { ...block, start: moved.start, end: moved.start + block.end - block.start } : block);
  const first = Math.max(0, Math.floor(Math.min(...blocks.map((block) => block.start))) - 1);
  const last = Math.min(24, Math.max(first + 4, Math.ceil(Math.max(...shown.map((block) => block.end))) + 1));
  const span = last - first;
  const step = Math.ceil(span / 5);
  const held = useRef<{ index: number; start: number } | null>(null);
  const pairs = clashes(shown);
  const [clash] = pairs;
  const active = moved && shown[moved.index];
  const blocked = active && pairs.find((pair) => pair.includes(active));
  usePan(board, {
    axis: "x",
    can: (_dx, _dy, event) => {
      const node = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-block]") : null;
      const index = Number(node?.dataset.block ?? NaN);
      const block = shown[index];
      if (!block || !reply || sent) return false;
      held.current = { index, start: block.start };
      return true;
    },
    move: ({ dx }) => {
      const from = held.current;
      const block = from && blocks[from.index];
      if (!from || !block) return;
      const length = block.end - block.start;
      const start = clamp(Math.round((from.start + dx / (board.current?.clientWidth || 1) * span) / QUARTER) * QUARTER, first, last - length);
      if (moved?.start !== start) buzz(4);
      move({ index: from.index, start });
    },
    end: () => { held.current = null; }
  });
  const changed = active && blocks[moved.index]?.start !== active.start;
  return (
    <div className="day-board">
      <h3>{date.toLocaleDateString("es", { weekday: "long", day: "numeric" }).replace(/^./, (c) => c.toUpperCase())}</h3>
      <div className="day-lanes" ref={board} data-own-drag style={{ "--span": span, "--rows": shown.length } as CSSProperties}>
        {shown.map((block, index) => (
          <button type="button" key={index} data-block={index} data-moved={moved?.index === index} data-clash={pairs.some((pair) => pair.includes(block))}
            data-late={(block.start - first) / span > 0.55}
            style={{ "--start": block.start - first, "--length": block.end - block.start, "--row": index } as CSSProperties}
            aria-label={`${block.item.title}, de ${hourLabel(block.start)} a ${hourLabel(block.end)}`}
            onKeyDown={(event) => {
              const turn = event.key === "ArrowRight" ? QUARTER : event.key === "ArrowLeft" ? -QUARTER : 0;
              if (!turn || !reply || sent) return;
              event.preventDefault();
              move({ index, start: clamp(block.start + turn, first, last - (block.end - block.start)) });
            }}
            onClick={() => select(block.item)}><span dir="auto">{block.item.title}</span></button>
        ))}
        {Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => (
          <i key={i} style={{ "--start": i * step } as CSSProperties}>{first + i * step}</i>
        ))}
      </div>
      {clash && !changed && <small className="day-clash">Se pisan {clash[0].item.title} y {clash[1].item.title}.</small>}
      {changed && !sent && <button type="button" className="primary" disabled={!!blocked} onClick={() => {
        finish(true);
        reply?.(`Mueve ${quoted(active.item.title)} del ${date.toLocaleDateString("es", { day: "numeric", month: "long" })} a las ${hourLabel(active.start)}` +
          `${idNote(active.item.id)}.`);
      }}>{blocked ? "Choca con " + (blocked[0] === active ? blocked[1] : blocked[0]).item.title : "Mover a las " + hourLabel(active.start)}</button>}
      {reply && !moved && <small>Arrastra una cita para cambiarla de hora.</small>}
    </div>
  );
}

export function Ticket({ item, trip, price, select, reply }: {
  item: AppItem; trip: { from: string; to: string; out: string | undefined; back: string | undefined }; price: Price;
  select: () => void; reply?: ((text: string) => void) | undefined;
}) {
  const [torn, tear] = useState(false);
  const stub = useRef<HTMLButtonElement>(null);
  function save() {
    if (torn || !reply) return;
    tear(true);
    buzz(18);
    reply(`Guarda este vuelo en un panel: ${trip.from} a ${trip.to}, ${price.label}${trip.out ? ", sale el " + trip.out.slice(0, 10) : ""}` +
      `${trip.back ? " y vuelve el " + trip.back.slice(0, 10) : ""}.`);
  }
  usePan(stub, {
    axis: "x",
    can: () => !torn && !!reply,
    move: ({ dx }) => { if (stub.current) stub.current.style.transform = `translateX(${Math.max(0, dx)}px) rotate(${Math.max(0, dx) * 0.06}deg)`; },
    end: ({ dx, speedX }) => {
      if (stub.current) stub.current.style.transform = "";
      if (dx + speedX * 0.1 > 56) save();
    }
  });
  return (
    <div className="ticket" data-torn={torn} data-own-drag>
      <button type="button" className="ticket-main" onClick={select}>
        <small dir="auto">{item.title}</small>
        <span className="ticket-trip"><b>{trip.from}</b><Plane aria-label="a" /><b>{trip.to}</b></span>
        <span className="ticket-dates">
          {trip.out && <span><small>Sale</small><ResultDate dateIso={trip.out} full /></span>}
          {trip.back && <span><small>Vuelve</small><ResultDate dateIso={trip.back} full /></span>}
        </span>
      </button>
      <button type="button" className="ticket-stub" ref={stub} disabled={!reply || torn} onClick={save}>
        <b>{price.label}</b>{reply && <small>{torn ? "Guardado" : "Arranca para guardar"}</small>}
      </button>
    </div>
  );
}

export function Compare({ options, reply }: {
  options: readonly { item: AppItem; price: Price }[]; reply?: ((text: string) => void) | undefined;
}) {
  const cheapest = options.reduce((best, option, index) => option.price.amount < (options[best]?.price.amount ?? Infinity) ? index : best, 0);
  const [picked, pick] = useState(cheapest);
  const [sent, finish] = useState(false);
  const top = Math.max(...options.map(({ price }) => Math.abs(price.amount))) || 1;
  const low = Math.min(...options.map(({ price }) => Math.abs(price.amount)));
  const current = options[picked];
  const extra = current ? current.price.amount - (options[cheapest]?.price.amount ?? 0) : 0;
  return (
    <div className="compare">
      <div className="compare-bars" role="group" aria-label="Opciones">
        {options.map(({ item, price }, index) => (
          <button type="button" key={index} aria-pressed={index === picked} aria-label={item.title + ", " + price.label} onClick={() => { buzz(6); pick(index); }}>
            <i style={{ "--tall": 0.38 + 0.62 * (Math.abs(price.amount) - low * 0.6) / (top - low * 0.6 || 1) } as CSSProperties} />
            <b>{price.label}</b>
          </button>
        ))}
      </div>
      {current && <p key={picked}><b dir="auto">{current.item.title}</b>
        <span dir="auto">{[current.item.status, current.item.person, current.item.text].filter(Boolean).join(". ").slice(0, 160) ||
          (picked === cheapest ? "La más barata." : "")}</span>
        {extra > 0 && <small>{amountLabel(extra, current.price.unit)} más que la más barata.</small>}
      </p>}
      {reply && !sent && current && <button type="button" className="primary" onClick={() => {
        finish(true);
        reply(`Me quedo con ${quoted(current.item.title)}, ${current.price.label}.`);
      }}>Me quedo con esta</button>}
    </div>
  );
}

export function BigNumber({ item, price, select }: { item: AppItem; price: Price; select: () => void }) {
  return (
    <button type="button" className="big-number" onClick={select}>
      <small dir="auto">{item.title}</small><strong>{price.label}</strong>
      {(item.status ?? item.text) && <span dir="auto">{(item.status ?? item.text ?? "").slice(0, 120)}</span>}
    </button>
  );
}

function humanName(key: string) {
  return key.replace(/^.*\./, "").replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
}

export function SeriesNumber({ series }: { series: Series }) {
  const { points } = series;
  const [at, point] = useState(points.length - 1);
  const values = points.map(({ value }) => value);
  const low = Math.min(...values);
  const range = Math.max(...values) - low || 1;
  const x = (index: number) => points.length > 1 ? index / (points.length - 1) * 300 : 150;
  const y = (value: number) => 74 - (value - low) / range * 60;
  const line = points.map(({ value }, index) => (index ? "L" : "M") + x(index).toFixed(1) + " " + y(value).toFixed(1)).join("");
  const current = points[at] ?? points[0];
  const before = points[at - 1];
  if (!current) return null;
  const change = before ? current.value - before.value : 0;
  const read = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    point(clamp(Math.round((event.clientX - box.left) / box.width * (points.length - 1)), 0, points.length - 1));
  };
  return (
    <div className="big-number">
      <small>{humanName(series.name)}</small>
      <strong>{amountLabel(current.value)}</strong>
      <span dir="auto">{current.label}{before && change !== 0 && `, ${amountLabel(Math.abs(change))} ${change > 0 ? "más" : "menos"} que ${before.label}`}</span>
      <svg viewBox="-6 0 312 80" data-own-drag role="img" aria-label={points.map(({ label, value }) => label + " " + amountLabel(value)).join(", ")}
        onPointerMove={read} onPointerDown={read} onPointerLeave={() => point(points.length - 1)}>
        <path className="area" d={line + `L${x(points.length - 1)} 80L0 80Z`} />
        <path className="line" d={line} />
        <circle cx={x(at)} cy={y(current.value)} r="5.5" />
      </svg>
    </div>
  );
}

export function Changed({ items, select }: { items: readonly AppItem[]; select: (item: AppItem) => void }) {
  const [all, show] = useState(false);
  return (
    <div className="changed">
      {items.slice(0, all ? undefined : 3).map((item, index) => (
        <button type="button" key={index} onClick={() => select(item)}>
          <span className="stamp" data-tone="yes"><Check /></span>
          <span><b dir="auto">{item.title}</b>{item.date ? <ResultDate dateIso={item.date} full /> : item.status && <small dir="auto">{stateName(item.status)}</small>}</span>
        </button>
      ))}
      {items.length > 3 && <button type="button" className="link" aria-expanded={all} onClick={() => show(!all)}>
        {all ? "Ver menos" : `Ver ${items.length - 3} más`}
      </button>}
    </div>
  );
}
