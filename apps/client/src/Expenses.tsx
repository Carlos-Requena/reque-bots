import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, FileUp, Plus, Search, Target, Undo2, Wallet, X } from "lucide-react";
import type { ExpenseImportResult, ExpenseRecord, ExpenseView, ExpenseWidget } from "@requena-bots/shared";
import { text } from "./Controls.js";
import { PaymentLine } from "./ExpenseCard.js";
import { Bars, Budgets, Columns, LineChart, MonthBar, Ring } from "./ExpenseCharts.js";
import {
  categoryLook, dayName, GROUPS, importText, money, monthHeadline, monthName, parseAmount, PERIODS, shiftMonth
} from "./expenseWords.js";
import { SplitButton } from "./look/controls.js";
import { describe, type Workspace } from "./useWorkspace.js";

const MAX_CSV_BYTES = 4_000_000;

/** The expense panel of a month, read again when a bot changes it. Without a month, the present one. */
export function useExpenses({ controls, expenseRevision }: Pick<Workspace, "controls" | "expenseRevision">, month?: string) {
  const [view, show] = useState<ExpenseView>();
  const [error, fail] = useState("");
  const turn = useRef(0);
  const wanted = useRef(month);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const next = await controls.expenses(wanted.current);
      if (mine !== turn.current) return;
      show(next);
      fail("");
    } catch (failure) {
      if (mine === turn.current) fail(describe(failure));
    }
  }, [controls]);
  useEffect(() => () => { turn.current++; }, []);
  useEffect(() => {
    wanted.current = month;
    void load();
  }, [load, month, expenseRevision]);
  return { view, error, load };
}

/** The month in one card. It opens the whole panel. */
export function ExpenseGlance({ w, open, quiet = false }: { w: Workspace; open: () => void; quiet?: boolean }) {
  const { view, error } = useExpenses(w);
  if (!view) return quiet || !error ? null : <small role="alert">{error}</small>;
  const { status, currency, today } = view;
  if (quiet && !status.count && status.goalCents === undefined) return null;
  const { title, tone } = monthHeadline(status, currency);
  return (
    <button type="button" className="expense-glance" data-accent={view.board.accent} onClick={open}>
      <span className="glance-head"><Wallet aria-hidden="true" />{view.board.title}<small>{monthName(status.month, today)}</small><ChevronRight aria-hidden="true" /></span>
      <span className="glance-sum"><b>{money(status.spentCents, currency, true)}</b>
        {status.goalCents !== undefined && <small>de {money(status.goalCents, currency, true)}</small>}</span>
      <MonthBar status={status} currency={currency} />
      <span className="glance-says" data-tone={tone}>{title}</span>
    </button>
  );
}

function PaymentForm({ payment, view, save, remove, close }: {
  payment?: ExpenseRecord; view: ExpenseView; close: () => void;
  save: (data: FormData) => Promise<boolean>; remove?: () => Promise<boolean>;
}) {
  const [busy, wait] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const isNew = !payment;
  useEffect(() => { if (!isNew) form.current?.focus({ preventScroll: true }); }, [isNew]);
  const usual = !payment || view.categories.includes(payment.category) ? view.categories : [payment.category, ...view.categories];
  async function settle(work: Promise<boolean>) {
    wait(true);
    if (await work) close();
    else wait(false);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void settle(save(new FormData(event.currentTarget)));
  }
  return (
    <form className="payment-form" ref={form} tabIndex={-1} onSubmit={submit} aria-label={payment ? "Cambiar " + payment.merchant : "Apuntar un gasto"}>
      <label className="payment-amount"><span className="sr-only">Importe</span>
        <input name="amount" inputMode="decimal" required autoFocus={!payment} placeholder="0,00" autoComplete="off"
          defaultValue={payment && (payment.amountCents / 100).toFixed(2).replace(".", ",")} /><span aria-hidden="true">{payment && payment.currency !== view.currency ? payment.currency : money(0, view.currency).replace(/[\d\s]/g, "")}</span>
      </label>
      <label>Dónde<input name="merchant" required maxLength={120} defaultValue={payment?.merchant} placeholder="Mercadona" /></label>
      <div className="field-pair">
        <label>Categoría<select name="category" defaultValue={payment?.category ?? ""}>
          {!payment && <option value="">La de siempre</option>}
          {usual.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        <label>Día<input type="date" name="date" required defaultValue={payment?.date ?? view.today} /></label>
      </div>
      <label>Nota<input name="note" maxLength={300} defaultValue={payment?.note} placeholder="Si quieres" /></label>
      <div className="actions wrap">
        <button className="primary" disabled={busy}>{payment ? "Guardar" : "Apuntar"}</button>
        <button type="button" className="pill" disabled={busy} onClick={close}>Dejarlo</button>
        {remove && <SplitButton yes="Borrar" disabled={busy} onConfirm={() => void settle(remove())}>Borrar</SplitButton>}
      </div>
    </form>
  );
}

function GoalsForm({ view, save, close }: { view: ExpenseView; save: (data: FormData, names: readonly string[]) => Promise<boolean>; close: () => void }) {
  const { goals } = view;
  const spent = Object.values(view.data).flatMap((data) => data.kind === "series" ? data.points.map(({ key }) => key) : []);
  const names = [...new Set([...Object.keys(goals.categoryCents), ...view.categories.filter((name) => spent.includes(name)), ...view.categories.slice(0, 6)])];
  const units = (cents?: number) => cents === undefined ? "" : String(cents / 100).replace(".", ",");
  return (
    <form className="payment-form" aria-label="Objetivos" onSubmit={(event) => {
      event.preventDefault();
      void save(new FormData(event.currentTarget), names).then((saved) => { if (saved) close(); });
    }}>
      <label className="payment-amount"><small>Quiero gastar al mes, como mucho</small>
        <input name="monthly" inputMode="decimal" placeholder="Sin tope" autoComplete="off" defaultValue={units(goals.monthlyCents)} /></label>
      <fieldset className="goal-list"><legend>Y en cada cosa</legend>
        {names.map((name, index) => {
          const { Icon, color } = categoryLook(name);
          return <label key={name}><span className="money-icon" style={{ "--money": color } as CSSProperties}><Icon aria-hidden="true" /></span><span>{name}</span>
            <input name={"goal" + index} inputMode="decimal" placeholder="Sin tope" autoComplete="off" defaultValue={units(goals.categoryCents[name])} /></label>;
        })}
      </fieldset>
      <div className="actions wrap"><button className="primary">Guardar</button><button type="button" className="pill" onClick={close}>Dejarlo</button></div>
    </form>
  );
}

function Payments({ items, view, act }: { items: readonly ExpenseRecord[]; view: ExpenseView; act: Acts }) {
  const [editing, edit] = useState<string>();
  const left = useRef<string>(undefined);
  function close() {
    left.current = editing;
    edit(undefined);
  }
  const days = [...new Set(items.map(({ date }) => date))];
  return <div className="payments">{days.map((date) => (
    <section key={date}>
      <h4>{dayName(date, view.today)}</h4>
      <ul>{items.filter((item) => item.date === date).map((item) => {
        const { Icon, color } = categoryLook(item.category);
        return <li key={item.id}>
          {editing === item.id ? <PaymentForm payment={item} view={view} close={close}
            save={(data) => act.change(item, data)} remove={() => act.remove(item)} /> : (
            <button type="button" onClick={() => edit(item.id)} ref={(row) => {
              if (!row || left.current !== item.id) return;
              left.current = undefined;
              row.focus({ preventScroll: true });
            }}>
              <span className="money-icon" style={{ "--money": color } as CSSProperties}><Icon aria-hidden="true" /></span>
              <span><b dir="auto">{item.merchant}</b><small dir="auto">{item.category}{item.note && " · " + item.note}</small></span>
              <strong data-back={item.amountCents < 0}>{item.amountCents < 0 && "+"}{money(Math.abs(item.amountCents), item.currency)}</strong>
            </button>
          )}
        </li>;
      })}</ul>
    </section>
  ))}</div>;
}

type Pair = ExpenseImportResult["similar"][number];

function Similar({ pairs, view, settle }: { pairs: readonly Pair[]; view: ExpenseView; settle: (pair: Pair, isSame: boolean) => void }) {
  return (
    <section className="dash-card similar" aria-label="Pagos que se parecen">
      <h3>¿Son el mismo pago?</h3>
      <ul>{pairs.map((pair) => (
        <li key={pair.imported.id}>
          <PaymentLine payment={pair.own} today={view.today} />
          <PaymentLine payment={pair.imported} today={view.today} />
          <div className="actions wrap">
            <button type="button" className="primary" onClick={() => settle(pair, true)}>Es el mismo</button>
            <button type="button" className="pill" onClick={() => settle(pair, false)}>Son dos</button>
          </div>
        </li>
      ))}</ul>
    </section>
  );
}

interface Acts {
  readonly add: (data: FormData) => Promise<boolean>;
  readonly change: (payment: ExpenseRecord, data: FormData) => Promise<boolean>;
  readonly remove: (payment: ExpenseRecord) => Promise<boolean>;
}

function Hero({ view, goals }: { view: ExpenseView; goals: () => void }) {
  const { status, currency } = view;
  const { title, detail, tone } = monthHeadline(status, currency);
  return <>
    <div className="expense-sum"><b>{money(status.spentCents, currency)}</b>
      {status.goalCents !== undefined && <small>de {money(status.goalCents, currency, true)}</small>}</div>
    <MonthBar status={status} currency={currency} />
    <p className="expense-says" data-tone={tone}><b>{title}</b>{detail}</p>
    {status.goalCents === undefined && <button type="button" className="pill" onClick={goals}><Target />Poner un objetivo</button>}
    {status.scheduledCents !== 0 && <small>Y {money(status.scheduledCents, currency)} con fecha de más adelante.</small>}
    {status.others.map(({ currency: other, cents }) => <small key={other}>Y {money(cents, other)} aparte, sin convertir.</small>)}
  </>;
}

function Widget({ widget, view, act, list, goals }: {
  widget: ExpenseWidget; view: ExpenseView; act: Acts; list: (find: string) => void; goals: () => void;
}) {
  const { currency, status } = view;
  const data = view.data[widget.id];
  if (widget.kind === "goal") return <Hero view={view} goals={goals} />;
  if (widget.kind === "note") return <><h3>{widget.title}</h3><p className="expense-note">{widget.text}</p></>;
  if (widget.kind === "recent") {
    const items = data?.kind === "items" ? data.items : [];
    return <>
      <div className="row"><h3>{widget.title ?? "Últimos pagos"}</h3>
        {status.count > items.length && <button type="button" className="link" onClick={() => list(widget.category ?? "")}>Todos<ChevronRight /></button>}</div>
      {items.length ? <Payments items={items} view={view} act={act} /> : <p className="expense-empty">Nada este mes.</p>}
    </>;
  }
  const points = data?.kind === "series" ? data.points : [];
  const hasMoney = points.some(({ cents }) => cents !== 0);
  if (widget.kind === "budgets") return <>
    <div className="row"><h3>{widget.title ?? "Topes por categoría"}</h3><button type="button" className="link" onClick={goals}>{points.length ? "Cambiar" : "Poner"}</button></div>
    {points.length ? <Budgets points={points} status={status} currency={currency} open={list} /> : <p className="expense-empty">Ponle un tope a lo que se te va de las manos y te aviso al acercarte.</p>}
  </>;
  if (widget.kind === "pace") {
    const title = widget.title ?? "Cómo va el mes";
    return <><h3>{title}</h3>{hasMoney ? <LineChart title={title} by="day" points={points} currency={currency} slots={status.days} goalCents={status.goalCents} /> : <p className="expense-empty">Cuando haya gastos verás aquí la curva.</p>}</>;
  }
  const { by, period, draw, category } = widget;
  const title = widget.title ?? GROUPS[by];
  const about = [category, by === "month" ? "" : PERIODS[period]].filter(Boolean).join(" · ");
  const open = period === "month" && !category && (by === "category" || by === "merchant") ? list : undefined;
  const isTime = by !== "category" && by !== "merchant";
  return <>
    <h3>{title}{about && <small>{about}</small>}</h3>
    {!hasMoney ? <p className="expense-empty">Nada que enseñar todavía.</p> :
      draw === "donut" ? <Ring title={title} by={by} points={points} currency={currency} /> :
      draw === "line" && isTime ? <LineChart title={title} by={by} points={points} currency={currency} /> :
      draw === "columns" || isTime ? <Columns title={title} by={by} points={points} currency={currency} goalCents={by === "month" && !category ? status.goalCents : undefined} /> :
      <Bars by={by} points={points} currency={currency} open={open} />}
  </>;
}

const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function AllPayments({ w, view, act, find, look, back }: {
  w: Workspace; view: ExpenseView; act: Acts; find: string; look: (find: string) => void; back: () => void;
}) {
  const [items, set] = useState<readonly ExpenseRecord[]>();
  const { month } = view.status;
  useEffect(() => {
    let isCurrent = true;
    w.controls.expenseItems(month).then((all) => { if (isCurrent) set(all); }, (error: unknown) => { if (isCurrent) w.setError(describe(error)); });
    return () => { isCurrent = false; };
  }, [w.controls, w.setError, month, view]);
  const term = plain(find.trim());
  const shown = items?.filter((item) => plain([item.merchant, item.category, item.note].join(" ")).includes(term));
  const sum = shown?.reduce((all, item) => all + (item.currency === view.currency && item.date <= view.today ? item.amountCents : 0), 0) ?? 0;
  return <section className="expense-all" aria-label="Todos los pagos">
    <div className="row"><button type="button" className="link" onClick={back}><ChevronLeft />Panel</button>
      {shown && <small role="status">{shown.length} · <b>{money(sum, view.currency)}</b></small>}</div>
    <label className="expense-search"><Search aria-hidden="true" /><span className="sr-only">Buscar pagos</span>
      <input type="search" value={find} placeholder="Comercio, categoría o nota" onChange={(event) => look(event.target.value)} /></label>
    {!shown ? <small role="status">Buscando los pagos</small> : shown.length ? <div className="dash-card"><Payments items={shown} view={view} act={act} /></div> : <p className="expense-empty">Ningún pago con eso.</p>}
  </section>;
}

function payment(data: FormData) {
  return { amount: parseAmount(text(data, "amount")), merchant: text(data, "merchant"), date: text(data, "date") };
}

const optionalAmount = (value: string) => value.trim() ? parseAmount(value) : null;

/** The fixed panel of expenses. The bots choose its pieces, and the owner can log, correct, and import. */
export function ExpensePanel({ w, named }: { w: Workspace; named?: (title: string) => void }) {
  const [month, turnTo] = useState<string>();
  const { view, error, load } = useExpenses(w, month);
  const [form, setForm] = useState<"add" | "goals">();
  const [find, setFind] = useState<string>();
  const [status, note] = useState("");
  const [similar, doubt] = useState<ExpenseImportResult["similar"]>([]);
  const file = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const { controls } = w;
  const name = view?.board.title;
  useEffect(() => { if (name) named?.(name); }, [name, named]);
  async function run(work: () => Promise<unknown>, done = "") {
    w.setError("");
    note("");
    try {
      await work();
      await load();
      note(done);
      return true;
    } catch (failure) {
      w.setError(describe(failure));
      return false;
    }
  }
  if (!view) return error ? <div className="banner"><span role="alert">{error}</span><button type="button" className="pill" onClick={() => void load()}>Volver a probar</button></div>
    : <small role="status">Echando cuentas</small>;
  const act: Acts = {
    add: (data) => run(() => controls.addExpense({
      ...payment(data), ...(text(data, "category") && { category: text(data, "category") }), ...(text(data, "note") && { note: text(data, "note") })
    }), "Apuntado."),
    change: (item, data) => run(() => controls.patchExpense(item.id, { ...payment(data), category: text(data, "category"), note: text(data, "note") || null }), "Cambiado."),
    remove: (item) => run(() => controls.deleteExpense(item.id), "Borrado.")
  };
  function saveGoals(data: FormData, names: readonly string[]) {
    return run(() => controls.setExpenseGoals({
      monthly: optionalAmount(text(data, "monthly")),
      categories: Object.fromEntries(names.map((name, index) => [name, optionalAmount(text(data, "goal" + index))]))
    }), "Objetivos guardados.");
  }
  function read(chosen: File) {
    let result = "";
    return run(async () => {
      if (chosen.size > MAX_CSV_BYTES) throw new Error("Ese archivo es demasiado grande. Exporta menos meses.");
      const done = await controls.importExpenses(await chosen.text());
      result = importText(done);
      doubt(done.similar);
    }).then((read) => { if (read) note(result); });
  }
  const toTop = () => root.current?.closest("dialog")?.scrollTo({ top: 0 });
  function open(next: typeof form) {
    setForm(next);
    if (next) toTop();
  }
  function look(next: string | undefined) {
    if (find === undefined || next === undefined) toTop();
    setFind(next);
  }
  const present = view.today.slice(0, 7);
  const shown = view.status.month;
  const helper = w.bots.find(({ id }) => id === "mihari") ?? w.bot;
  return (
    <div className="expenses" ref={root} data-accent={view.board.accent}>
      <div className="expense-bar">
        <div className="month-switch">
          <button type="button" className="round" aria-label="Mes anterior" disabled={shown <= (view.firstMonth ?? present)} onClick={() => turnTo(shiftMonth(shown, -1))}><ChevronLeft /></button>
          <b aria-live="polite">{monthName(shown, view.today)}</b>
          <button type="button" className="round" aria-label="Mes siguiente" disabled={shown >= present} onClick={() => turnTo(shiftMonth(shown, 1))}><ChevronRight /></button>
        </div>
        <button type="button" className="round" aria-label="Objetivos" title="Objetivos" aria-pressed={form === "goals"} onClick={() => open(form === "goals" ? undefined : "goals")}><Target /></button>
        <button type="button" className="round" aria-label="Importar de Revolut" title="Importar de Revolut" onClick={() => file.current?.click()}><FileUp /></button>
        <button type="button" className="primary" aria-label="Apuntar un gasto" aria-expanded={form === "add"} onClick={() => open(form === "add" ? undefined : "add")}>{form === "add" ? <X /> : <Plus />}<span>Apuntar</span></button>
        <input ref={file} type="file" hidden accept=".csv,text/csv,text/plain" aria-label="Extracto de Revolut" onChange={(event) => {
          const [chosen] = event.target.files ?? [];
          event.target.value = "";
          if (chosen) void read(chosen);
        }} />
      </div>
      {w.error && <p role="alert">{w.error}</p>}
      {status && <p className="expense-status" role="status">{status}</p>}
      {!!similar.length && <Similar pairs={similar} view={view} settle={(pair, isSame) => {
        const drop = () => doubt((old) => old.filter((item) => item !== pair));
        if (!isSame) return drop();
        void run(() => controls.mergeExpenses({ ownId: pair.own.id, importedId: pair.imported.id }), "Juntados en uno.").then((done) => { if (done) drop(); });
      }} />}
      {form === "add" && <div className="dash-card"><PaymentForm view={view} save={act.add} close={() => open(undefined)} /></div>}
      {form === "goals" && <div className="dash-card"><GoalsForm view={view} save={saveGoals} close={() => open(undefined)} /></div>}
      {find !== undefined ? <AllPayments w={w} view={view} act={act} find={find} look={look} back={() => look(undefined)} /> : (
        <div className="expense-board">
          {view.board.widgets.map((widget) => (
            <section key={widget.id} className="dash-card" data-kind={widget.kind} data-size={widget.size}>
              <Widget widget={widget} view={view} act={act} list={look} goals={() => open("goals")} />
            </section>
          ))}
        </div>
      )}
      <footer className="expense-foot">
        <small>¿Lo quieres de otra forma? Díselo a {helper.name}: «quita los comercios y pon lo que gasto cada día de la semana».</small>
        {view.canRestoreBoard && <button type="button" className="link" onClick={() => void run(() => controls.restoreExpenseBoard(), "Panel como estaba.")}><Undo2 />Volver al de antes</button>}
      </footer>
    </div>
  );
}
