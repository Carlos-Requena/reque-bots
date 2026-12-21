import { useState, type ReactNode } from "react";
import { BarChart3, CalendarDays, CheckSquare, FileText, ListChecks, Star, X } from "lucide-react";
import { PageBlockSchema, type PageBlock, type ToggleChecklistItemRequest } from "@requena-bots/shared";
import { text } from "./Controls.js";

type Checklist = Extract<PageBlock, { kind: "checklist" }>;
type Chart = Extract<PageBlock, { kind: "chart" }>;
type TabBlock = Extract<PageBlock, { kind: "tabs" }>;
export type ToggleItem = (input: ToggleChecklistItemRequest) => void;

const icons = new Map([
  ["calendar", CalendarDays], ["chart", BarChart3], ["check", CheckSquare], ["list", ListChecks], ["star", Star]
]);

export function PageIcon({ name }: { name: string | undefined }) {
  const Glyph = icons.get(name ?? "") ?? FileText;
  return <Glyph aria-hidden="true" />;
}

export function IconField({ value }: { value?: string | undefined }) {
  const options = [...icons.keys()];
  if (value && !icons.has(value)) options.push(value);
  return <label>Icon
    <select name="icon" defaultValue={value ?? ""}>
      <option value="">Document</option>
      {options.map((name) => <option key={name} value={name}>{name}</option>)}
    </select>
  </label>;
}

export function ChecklistView({ block, toggle }: { block: Checklist; toggle: ToggleItem | undefined }) {
  return <div className="checklist">
    <div className="row"><h3>{block.title ?? "Checklist"}</h3>
      <span className="badge">{block.items.filter((item) => item.done).length}/{block.items.length}</span>
    </div>
    {block.items.map((item) => (
      <label key={item.id}>
        <input type="checkbox" checked={item.done} disabled={!toggle} aria-label={item.text}
          onChange={(e) => toggle?.({ blockId: block.id, itemId: item.id, done: e.target.checked })} />
        <span>{item.done ? <s>{item.text}</s> : item.text}{item.note && <small>{item.note}</small>}</span>
      </label>
    ))}
  </div>;
}

function ChartView({ block }: { block: Chart }) {
  const { chartType, title, series, unit } = block;
  const magnitudes = series.map((p) => Math.abs(p.value));
  const scale = Math.max(...magnitudes) || 1;
  const values = series.map((p) => p.value / scale);
  const top = Math.max(0, ...values);
  const bottom = Math.min(0, ...values);
  const y = (v: number) => 8 + 104 * (top - v) / (top - bottom || 1);
  const step = 300 / series.length;
  const x = (index: number) => step * (index + 0.5);
  const total = values.reduce((sum, value) => sum + Math.abs(value), 0);
  const tones = ["accent", "positive", "warning", "neutral"];
  const points = series.map((p, i) => ({
    ...p, x: x(i), y: y(p.value / scale),
    tone: p.tone ?? (chartType === "donut" ? tones[i % tones.length] : "accent"),
    display: String(p.value) + (unit ? " " + unit : ""),
    share: 100 * Math.abs(p.value / scale) / (total || 1)
  }));
  const donut = chartType === "donut";
  return <figure className="page-chart">
    {title && <figcaption>{title}</figcaption>}
    <svg viewBox={donut ? "0 0 120 120" : "0 0 300 120"} role="img">
      <title>{title ?? "Series"} · {chartType} chart</title>
      {donut ? <g transform="rotate(-90 60 60)" fill="none" strokeWidth="18">
        <circle cx="60" cy="60" r="46" stroke="var(--line)" />
        {points.map((p, i) => p.share > 0 && <circle key={i} data-tone={p.tone} cx="60" cy="60" r="46"
          pathLength="100" stroke="currentColor" strokeDasharray={p.share + " 100"}
          strokeDashoffset={-points.slice(0, i).reduce((sum, prev) => sum + prev.share, 0)} />)}
      </g> : <>
        <line x2="300" y1={y(0)} y2={y(0)} stroke="var(--line)" />
        {chartType === "line" && <polyline fill="none" stroke="var(--blue)" strokeWidth="2"
          points={points.map((p) => p.x + "," + p.y).join(" ")} />}
        {points.map((p, i) => chartType === "line"
          ? <circle key={i} data-tone={p.tone} cx={p.x} cy={p.y} r="3.5" fill="currentColor" />
          : <rect key={i} data-tone={p.tone} x={p.x - step * .31} y={Math.min(y(0), p.y)}
              width={step * .62} height={Math.abs(y(0) - p.y)} rx="2" fill="currentColor" />)}
      </>}
    </svg>
    {donut && bottom < 0 && <small>Slice sizes show absolute values.</small>}
    {points.map((p, i) => <div className="row" key={i}>
      <i data-tone={p.tone} /><span>{p.label}</span><b>{p.display}</b>
    </div>)}
  </figure>;
}

function PageTabs({ block }: { block: TabBlock }) {
  const [selected, select] = useState(block.tabs[0]?.id);
  const active = block.tabs.find((tab) => tab.id === selected) ?? block.tabs[0];
  return <div className="stack">
    {block.title && <h3>{block.title}</h3>}
    <div className="segment page-tabs" role="group" aria-label={block.title ?? "Tabs"}>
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
          onClick={() => set(entries.filter((entry) => entry.key !== key))}><X />Remove {label}</button>}
      </div>
    ))}
    <button type="button" className="pill" disabled={entries.length >= limit}
      onClick={() => set([...entries, { key: crypto.randomUUID(), item: undefined }])}>Add {label}</button>
  </>;
}

export function InteractiveFields({ kind, id, initial }: {
  kind: string; id: string; initial: PageBlock | undefined;
}) {
  const prefix = id + "entries";
  if (kind === "checklist") return (
    <Entries prefix={prefix} items={initial?.kind === kind ? initial.items : []} limit={200} label="item" minimum={0}>
      {(key, item) => <>
        <input type="hidden" name={key + "id"} value={item?.id ?? ""} />
        <label>Item<input name={key + "text"} required maxLength={400} defaultValue={item?.text} /></label>
        <label>Note<input name={key + "note"} maxLength={400} defaultValue={item?.note} /></label>
        <label className="switch">Done<input type="checkbox" name={key + "done"} defaultChecked={item?.done} /></label>
      </>}
    </Entries>
  );
  if (kind === "chart") {
    const chart = initial?.kind === kind ? initial : undefined;
    return <>
      <div className="field-pair">
        <label>Chart type<select name={id + "chartType"} defaultValue={chart?.chartType}>
          <option value="bar">Bar</option><option value="line">Line</option><option value="donut">Donut</option>
        </select></label>
        <label>Unit<input name={id + "unit"} maxLength={32} defaultValue={chart?.unit} /></label>
      </div>
      <Entries prefix={prefix} items={chart?.series ?? []} limit={60} label="point">
        {(key, point) => <>
          <label>Label<input required name={key + "label"} maxLength={80} defaultValue={point?.label} /></label>
          <div className="field-pair">
            <label>Value<input required type="number" step="any" name={key + "value"} defaultValue={point?.value} /></label>
            <label>Tone<select name={key + "tone"} defaultValue={point?.tone}>
              <option value="">Auto</option><option>accent</option><option>neutral</option>
              <option>positive</option><option>warning</option>
            </select></label>
          </div>
        </>}
      </Entries>
    </>;
  }
  if (kind !== "tabs") return null;
  return <Entries prefix={prefix} items={initial?.kind === kind ? initial.tabs : []} limit={12} label="tab">
    {(key, tab) => <>
      <input type="hidden" name={key + "id"} value={tab?.id ?? ""} />
      <label>Tab label<input name={key + "label"} required maxLength={60} defaultValue={tab?.label} /></label>
      <label>Summary<textarea name={key + "summary"} maxLength={1000} defaultValue={tab?.summary} /></label>
      <Entries prefix={key + "rows"} items={tab?.rows ?? []} limit={60} minimum={0} label="row">
        {(rowKey, row) => <div className="field-pair">
          <label>Key<input required name={rowKey + "label"} maxLength={200} defaultValue={row?.label} /></label>
          <label>Value<input required name={rowKey + "value"} maxLength={400} defaultValue={row?.value} /></label>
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
