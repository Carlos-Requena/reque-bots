import { useState, type ReactNode } from "react";
import { BarChart3, CalendarDays, CheckSquare, FileText, ListChecks, Star, X } from "lucide-react";
import { PageBlockSchema, type PageBlock, type ToggleChecklistItemRequest } from "@requena-bots/shared";
import { text } from "./Controls.js";
import { own } from "./labels.js";

type Checklist = Extract<PageBlock, { kind: "checklist" }>;
type Chart = Extract<PageBlock, { kind: "chart" }>;
type TabBlock = Extract<PageBlock, { kind: "tabs" }>;
export type ToggleItem = (input: ToggleChecklistItemRequest) => void;

const icons = new Map([
  ["calendar", CalendarDays], ["chart", BarChart3], ["check", CheckSquare], ["list", ListChecks], ["star", Star]
]);

const iconNames: Readonly<Record<string, string>> = {
  calendar: "Calendario", chart: "Gráfica", check: "Casilla", list: "Lista", star: "Estrella"
};

export function PageIcon({ name }: { name: string | undefined }) {
  const Glyph = icons.get(name ?? "") ?? FileText;
  return <Glyph aria-hidden="true" />;
}

export function IconField({ value }: { value?: string | undefined }) {
  const options = [...icons.keys()];
  if (value && !icons.has(value)) options.push(value);
  return <label>Icono
    <select name="icon" defaultValue={value ?? ""}>
      <option value="">Documento</option>
      {options.map((name) => <option key={name} value={name}>{own(iconNames, name) ?? name}</option>)}
    </select>
  </label>;
}

export function QueueHeading({ count }: { count: number }) {
  return <div className="queue-heading"><h3>Necesitan tu permiso</h3><span className="badge">{count}</span></div>;
}

export function ChecklistView({ block, toggle }: { block: Checklist; toggle: ToggleItem | undefined }) {
  return <div className="checklist">
    <div className="row"><h3>{block.title ?? "Lista"}</h3>
      <span className="badge">{block.items.filter((item) => item.done).length}/{block.items.length}</span>
    </div>
    {block.items.map((item) => (
      <label key={item.id}>
        <span className="check">
          <input type="checkbox" checked={item.done} disabled={!toggle} aria-label={item.text}
            onChange={(e) => toggle?.({ blockId: block.id, itemId: item.id, done: e.target.checked })} />
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.4 3.4L15 6.8" pathLength={1} /></svg>
        </span>
        <span>{item.text}{item.note && <small>{item.note}</small>}</span>
      </label>
    ))}
  </div>;
}

const palette = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)"];
const tones = { accent: palette[0], warning: palette[1], neutral: palette[2], positive: "var(--on)" };

function useChartFocus() {
  const [hover, point] = useState<number>();
  const [focus, select] = useState<number>();
  const active = hover ?? focus;
  const pointer = (i: number) => ({
    "data-active": active === undefined ? undefined : active === i,
    onMouseEnter: () => point(i), onMouseLeave: () => point(undefined)
  });
  return {
    active, pointer,
    target: (i: number) => ({
      ...pointer(i), tabIndex: 0,
      onFocus: () => { point(undefined); select(i); }, onBlur: () => select(undefined)
    })
  };
}

function Donut({ block }: { block: Chart }) {
  const { series, unit } = block;
  const { active, pointer, target } = useChartFocus();
  const scale = Math.max(...series.map((p) => Math.abs(p.value))) || 1;
  const parts = series.map((p) => Math.abs(p.value / scale));
  const total = parts.reduce((a, b) => a + b, 0);
  const amount = series.reduce((sum, p) => sum + Math.abs(p.value), 0);
  const displayTotal = Number.isFinite(amount)
    ? new Intl.NumberFormat("es", { maximumSignificantDigits: 12, useGrouping: false }).format(amount)
    : "—";
  let start = 0;
  const slices = series.map((p, i) => {
    const share = (parts[i] ?? 0) / (total || 1);
    const gap = share === 1 ? 0 : Math.min(.009, share / 4);
    const angle = (start + share / 2) * 2 * Math.PI;
    const offset = -start * 100;
    start += share;
    return {
      ...p, offset, angle, length: (share - gap) * 100, percent: Math.round(share * 100) + "%",
      color: p.tone ? tones[p.tone] : palette[i % palette.length],
      display: String(p.value) + (unit ? " " + unit : "")
    };
  });
  const current = active === undefined ? undefined : slices[active];
  return <>
    <div className="ring-layout">
      <div className="ring">
        <svg viewBox="0 0 120 120" fill="none" strokeWidth="18" aria-hidden="true">
          <title>{(block.title ?? "Datos") + " · gráfica circular"}</title>
          <g transform="rotate(-90 60 60)">
            {!total && <circle cx="60" cy="60" r="45" stroke="var(--line)" />}
            {slices.map((p, i) => p.length > 0 && <circle key={i} {...pointer(i)} cx="60" cy="60" r="45"
              pathLength="100" stroke={p.color} strokeDasharray={p.length + " 100"} strokeDashoffset={p.offset}
              style={{ transform: active === i ? "translate(" + Math.cos(p.angle) * 3 + "px," +
                Math.sin(p.angle) * 3 + "px)" : undefined }} />)}
          </g>
        </svg>
        <div className="ring-readout" aria-hidden="true">
          <strong>{current?.display ?? displayTotal}</strong>
          {current && <b>{current.percent}</b>}
          <small>{current?.label ?? (unit ? "Total, " + unit : "Total")}</small>
        </div>
      </div>
      <div className="ring-key">
        {slices.map((p, i) => <div className="row" key={i} {...target(i)}
          role="img" aria-label={p.label + ", " + p.display + ", " + p.percent}>
          <i style={{ color: p.color }} /><span>{p.label}</span><b>{p.display}</b>
        </div>)}
      </div>
    </div>
    {series.some((p) => p.value < 0) && <small>El tamaño no distingue si es negativo.</small>}
  </>;
}

function Plot({ block }: { block: Chart }) {
  const { active, target } = useChartFocus();
  const { series, secondarySeries, chartType, unit, primaryLabel, secondaryLabel } = block;
  const combo = chartType === "combo";
  const line = chartType === "line";
  const values = [...series, ...(secondarySeries ?? [])].map((p) => p.value);
  const scale = Math.max(...values.map(Math.abs)) || 1;
  const top = Math.max(0, ...values) / scale;
  const bottom = Math.min(0, ...values) / scale;
  const y = (v: number) => 142 - 130 * (v / scale - bottom) / (top - bottom || 1);
  const step = 360 / series.length;
  const format = (v: number) => String(v) + (unit ? " " + unit : "");
  const points = series.map((p, i) => {
    const other = secondarySeries?.[i];
    return {
      label: p.label, x: step * (i + .5), y: y(p.value), lineY: y(other?.value ?? p.value),
      color: p.tone ? tones[p.tone] : palette[0], value: format(p.value),
      second: other && format(other.value)
    };
  });
  const curve = points.map((p, i) => {
    const previous = points[i - 1];
    const mid = p.x - step / 2;
    return previous ? `C${mid} ${previous.lineY} ${mid} ${p.lineY} ${p.x} ${p.lineY}` : `M${p.x} ${p.lineY}`;
  }).join(" ");
  const first = primaryLabel ?? (combo ? "Serie A" : "Valor");
  const second = secondaryLabel ?? "Serie B";
  const current = active === undefined ? undefined : points[active];
  const stride = Math.ceil(points.length / 8);
  return <>
    <div className="plot-key">
      <span><i />{first}</span>{combo && <span><i className="secondary" />{second}</span>}
    </div>
    <div className="plot">
      <svg viewBox="0 0 360 152" preserveAspectRatio="none" role="group">
        <title>{(block.title ?? "Datos") + " · gráfica"}</title>
        {[12, 44.5, 77, 109.5, 142].map((v) => <line key={v} x2="360" y1={v} y2={v}
          stroke="var(--line)" strokeDasharray="4 4" />)}
        {bottom < 0 && top > 0 && <line x2="360" y1={y(0)} y2={y(0)} stroke="var(--dim)" />}
        {!line && points.map((p, i) => <rect key={i} x={p.x - step * .29} y={Math.min(y(0), p.y)}
          width={step * .58} height={Math.abs(y(0) - p.y)} rx="4" fill={p.color}
          opacity={current && active !== i ? .52 : 1} />)}
        {(line || combo) && <g fill={palette[combo ? 1 : 0]}>
          <path d={curve} fill="none" stroke={palette[combo ? 1 : 0]} strokeWidth="2.6" vectorEffect="non-scaling-stroke" />
          {points.map((p, i) => <circle key={i} cx={p.x} cy={p.lineY} r={active === i ? 5 : 3}
            fill={line ? p.color : undefined} opacity={current && active !== i ? .4 : 1}
            className={active === i ? "plot-glow" : undefined} />)}
        </g>}
        {points.map((p, i) => <rect key={i} {...target(i)} x={i * step} width={step} height="152" fill="transparent"
          role="img" aria-label={p.label + ", " + first + " " + p.value + (p.second ? ", " + second + " " + p.second : "")} />)}
      </svg>
      {current && <div className="plot-tip" role="tooltip" style={{ left: current.x / 3.6 + "%",
        transform: current.x < 100 ? "none" : current.x > 260 ? "translateX(-100%)" : "translateX(-50%)" }}>
        <strong>{current.label}</strong>
        <span><i style={{ color: current.color }} />{first}<b>{current.value}</b></span>
        {current.second && <span><i className="secondary" />{second}<b>{current.second}</b></span>}
      </div>}
    </div>
    <div className="plot-axis">{points.map((p, i) => i % stride === 0 &&
      <small key={i} title={p.label}>{p.label}</small>)}</div>
  </>;
}

export function ChartView({ block }: { block: Chart }) {
  return <figure className="page-chart">
    {block.title && <figcaption>{block.title}</figcaption>}
    {block.chartType === "donut" ? <Donut block={block} /> : <Plot block={block} />}
  </figure>;
}

function PageTabs({ block }: { block: TabBlock }) {
  const [selected, select] = useState(block.tabs[0]?.id);
  const active = block.tabs.find((tab) => tab.id === selected) ?? block.tabs[0];
  return <div className="stack">
    {block.title && <h3>{block.title}</h3>}
    <div className="segment page-tabs" role="group" aria-label={block.title ?? "Pestañas"}>
      {block.tabs.map((tab) => <button type="button" key={tab.id} aria-pressed={tab === active}
        onClick={() => select(tab.id)}>{tab.label}</button>)}
    </div>
    {active?.summary && <p>{active.summary}</p>}
    {active?.rows?.map((row, i) => <div key={i} className="row"><small>{row.label}</small><b>{row.value}</b></div>)}
  </div>;
}

export function InteractiveBlock({ block, toggle }: {
  block: Checklist | Chart | TabBlock; toggle: ToggleItem | undefined;
}) {
  if (block.kind === "chart") return <ChartView block={block} />;
  if (block.kind === "tabs") return <PageTabs block={block} />;
  return <ChecklistView block={block} toggle={toggle} />;
}

function Entries<T>({ prefix, items, limit, label, children, minimum = 1 }: {
  prefix: string; items: T[]; limit: number; label: string; minimum?: number;
  children: (name: string, item: T | undefined) => ReactNode;
}) {
  const [entries, set] = useState(() => Array.from({ length: Math.max(minimum, items.length) },
    (_, i) => ({ key: crypto.randomUUID(), item: items[i] })));
  return <>
    {entries.map(({ key, item }) => (
      <div className="item stack" key={key}>
        <input type="hidden" name={prefix} value={key} />
        {children(prefix + key, item)}
        {entries.length > minimum && <button type="button" className="pill"
          onClick={() => set(entries.filter((entry) => entry.key !== key))}><X />Quitar {label}</button>}
      </div>
    ))}
    <button type="button" className="pill" disabled={entries.length >= limit}
      onClick={() => set([...entries, { key: crypto.randomUUID(), item: undefined }])}>Añadir {label}</button>
  </>;
}

export function InteractiveFields({ kind, id, initial }: {
  kind: string; id: string; initial: PageBlock | undefined;
}) {
  const prefix = id + "entries";
  const [combo, setCombo] = useState(initial?.kind === "chart" && initial.chartType === "combo");
  if (kind === "checklist") return (
    <Entries prefix={prefix} items={initial?.kind === kind ? initial.items : []} limit={200} label="cosa" minimum={0}>
      {(key, item) => <>
        <input type="hidden" name={key + "id"} value={item?.id ?? ""} />
        <label>Cosa<input name={key + "text"} required maxLength={400} defaultValue={item?.text} /></label>
        <label>Nota<input name={key + "note"} maxLength={400} defaultValue={item?.note} /></label>
        <label className="switch">Hecha<input type="checkbox" name={key + "done"} defaultChecked={item?.done} /></label>
      </>}
    </Entries>
  );
  if (kind === "chart") {
    const chart = initial?.kind === kind ? initial : undefined;
    return <>
      <div className="field-pair">
        <label>Tipo de gráfica<select name={id + "chartType"} defaultValue={chart?.chartType ?? "bar"}
          onChange={(event) => setCombo(event.target.value === "combo")}>
          <option value="combo">Barras y línea</option><option value="bar">Barras</option><option value="line">Línea</option><option value="donut">Circular</option>
        </select></label>
        <label>Unidad<input name={id + "unit"} maxLength={32} defaultValue={chart?.unit} /></label>
      </div>
      <div className="field-pair">
        <label>Nombre de la primera<input name={id + "primaryLabel"} maxLength={60} defaultValue={chart?.primaryLabel} /></label>
        <label hidden={!combo}>Nombre de la segunda<input disabled={!combo} name={id + "secondaryLabel"} maxLength={60}
          defaultValue={chart?.secondaryLabel} /></label>
      </div>
      <Entries prefix={prefix} items={chart?.series.map((point, i) => ({ ...point, other: chart.secondarySeries?.[i] })) ?? []} limit={60} label="punto">
        {(key, point) => <>
          <label>Nombre<input required name={key + "label"} maxLength={80} defaultValue={point?.label} /></label>
          <div hidden={!combo}>
            <input type="hidden" name={key + "secondaryTone"} value={point?.other?.tone ?? ""} />
            <label>Segundo valor<input disabled={!combo} required={combo} type="number" step="any" name={key + "secondaryValue"}
              defaultValue={point?.other?.value} /></label>
            <label>Nombre del segundo punto<input name={key + "secondaryPoint"} maxLength={80}
              placeholder="El mismo que el primero" defaultValue={point?.other?.label === point?.label ? "" : point?.other?.label} /></label>
          </div>
          <div className="field-pair">
            <label>Valor<input required type="number" step="any" name={key + "value"} defaultValue={point?.value} /></label>
            <label>Tono<select name={key + "tone"} defaultValue={point?.tone}>
              <option value="">Automático</option><option value="accent">Principal</option><option value="neutral">Neutro</option>
              <option value="positive">Bueno</option><option value="warning">Atención</option>
            </select></label>
          </div>
        </>}
      </Entries>
    </>;
  }
  if (kind !== "tabs") return null;
  return <Entries prefix={prefix} items={initial?.kind === kind ? initial.tabs : []} limit={12} label="pestaña">
    {(key, tab) => <>
      <input type="hidden" name={key + "id"} value={tab?.id ?? ""} />
      <label>Nombre de la pestaña<input name={key + "label"} required maxLength={60} defaultValue={tab?.label} /></label>
      <label>Resumen<textarea name={key + "summary"} maxLength={1000} defaultValue={tab?.summary} /></label>
      <Entries prefix={key + "rows"} items={tab?.rows ?? []} limit={60} minimum={0} label="fila">
        {(rowKey, row) => <div className="field-pair">
          <label>Nombre<input required name={rowKey + "label"} maxLength={200} defaultValue={row?.label} /></label>
          <label>Valor<input required name={rowKey + "value"} maxLength={400} defaultValue={row?.value} /></label>
        </div>}
      </Entries>
    </>}
  </Entries>;
}

export function buildInteractive(data: FormData, id: string, kind: string, title: string | undefined) {
  const keys = (prefix: string) => data.getAll(prefix).map((value) => prefix + String(value));
  const entries = keys(id + "entries");
  const identity = (key: string) => text(data, key + "id") || crypto.randomUUID();
  const base = { kind, id, title };
  if (kind === "checklist") return PageBlockSchema.parse({ ...base, items: entries.map((key) => ({
    id: identity(key), text: text(data, key + "text"), note: text(data, key + "note") || undefined,
    done: data.has(key + "done")
  })) });
  if (kind === "chart") return PageBlockSchema.parse({
    ...base, chartType: text(data, id + "chartType"), unit: text(data, id + "unit") || undefined,
    primaryLabel: text(data, id + "primaryLabel") || undefined,
    secondaryLabel: text(data, id + "secondaryLabel") || undefined,
    secondarySeries: text(data, id + "chartType") === "combo" ? entries.map((key) => ({
      label: text(data, key + "secondaryPoint") || text(data, key + "label"),
      value: Number(text(data, key + "secondaryValue") || NaN),
      tone: text(data, key + "secondaryTone") || undefined
    })) : undefined,
    series: entries.map((key) => ({
      label: text(data, key + "label"), value: Number(text(data, key + "value") || NaN),
      tone: text(data, key + "tone") || undefined
    }))
  });
  return PageBlockSchema.parse({ ...base, tabs: entries.map((key) => ({
    id: identity(key), label: text(data, key + "label"), summary: text(data, key + "summary") || undefined,
    rows: keys(key + "rows").map((row) => ({ label: text(data, row + "label"), value: text(data, row + "value") }))
  })) });
}
