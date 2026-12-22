import { useState, type ReactNode } from "react";
import { BookOpen, ChevronRight, CupSoda, Moon, Radar, RefreshCw, Repeat, ShieldCheck, Sparkles, Wallet } from "lucide-react";
import type { NotificationKind, TodaySnapshot } from "@requena-bots/shared";
import { ChatMarkdown } from "./ChatMarkdown.js";
import { stamp } from "./Controls.js";
import { DayLine, dayMoments, RoutineList, useRoutines } from "./Day.js";
import { ExpenseGlance } from "./Expenses.js";
import { EXPENSES_PANEL, expenseNotice } from "./expenseWords.js";
import type { Place } from "./Home.js";
import { findingBody, findingTitle } from "./labels.js";
import type { Panel } from "./Menu.js";
import { ChartView, ChecklistView, PageIcon, type ToggleItem } from "./PageBlocks.js";
import { BlockView, refreshPanel } from "./Pages.js";
import { Approval } from "./Permission.js";
import { dollOf, roleOf, Turtle } from "./look/cast.js";
import { Switch } from "./look/controls.js";
import { Siesta } from "./look/Siesta.js";
import { countOf, shortWhen } from "./look/when.js";
import type { Tea } from "./useTea.js";
import { describe, type Workspace } from "./useWorkspace.js";

const findings = {
  approval: ["Permiso", ShieldCheck], web_watch: ["Web vigilada", Radar], proactive: ["Se ha fijado en algo", Sparkles],
  routine: ["Rutina", Repeat], memory_proposal: ["Quiere recordar algo", BookOpen], evening_checkin: ["Repaso de la noche", Moon]
} as const satisfies Record<NotificationKind, readonly [string, typeof Moon]>;

const SHOWN = 4;

function Alerts({ w }: { w: Workspace }) {
  if (!w.api || typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") return null;
  async function change(on: boolean) {
    w.setError("");
    if (!on) return w.setNotify(false);
    try {
      const permission = await Notification.requestPermission();
      w.setNotify(permission === "granted");
      if (permission !== "granted") w.setError("Permite las notificaciones en los ajustes del aparato para recibir avisos.");
    } catch {
      w.setError("Este aparato no puede enseñar notificaciones. Lo que encuentren sigue saliendo aquí.");
    }
  }
  return <Switch label="Avisarme fuera de la app" detail="Mientras esté abierta" checked={!!w.notify} change={(on) => void change(on)} />;
}

function Wishes({ w }: { w: Workspace }) {
  const [all, showAll] = useState(false);
  const shown = all ? w.approvals : w.approvals.slice(0, 2);
  const rest = w.approvals.length - shown.length;
  return (
    <section className="wishes" aria-label="Permisos pendientes">
      {shown.map((record) => <Approval key={record.id} record={record} workspace={w} signed />)}
      {rest > 0 && <button type="button" className="card-more" onClick={() => showAll(true)}>{countOf(rest, "permiso más", "permisos más")}<ChevronRight /></button>}
    </section>
  );
}

function Numbers({ today }: { today: TodaySnapshot }) {
  const done = today.doneChecklistCount ?? today.activeChecklists.reduce((sum, list) => sum + list.doneCount, 0);
  const open = today.openChecklistCount ?? today.activeChecklists.reduce((sum, list) => sum + list.totalCount - list.doneCount, 0);
  const counts = new Map(today.activitySeries?.map((day) => [day.label, day]));
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(Date.parse(today.generatedAtIso) - (6 - i) * 86400000);
    const data = counts.get(date.toISOString().slice(0, 10));
    return { label: date.toLocaleDateString("es", { timeZone: "UTC", weekday: "short" }), sent: data?.sent ?? 0, received: data?.received ?? 0 };
  });
  const kinds = today.notificationBreakdown ?? [];
  return (
    <section>
      <h2>En números</h2>
      <div className="number-tiles">
        <span><b>{open}</b><small>{open === 1 ? "cosa por hacer" : "cosas por hacer"}</small></span>
        <span><b>{done}</b><small>{done === 1 ? "hecha" : "hechas"}</small></span>
        <span><b>{today.activeRoutineCount ?? today.activeWatches.length}</b>
          <small>{today.activeRoutineCount === undefined ? "webs vigiladas" : "rutinas activas"}</small></span>
      </div>
      {!!counts.size && <div className="panel-card">
        <ChartView block={{ id: "activity", kind: "chart", chartType: "combo", title: "Mensajes de la semana", primaryLabel: "De ellas", secondaryLabel: "Tuyos",
          series: days.map(({ label, sent }) => ({ label, value: sent })), secondarySeries: days.map(({ label, received }) => ({ label, value: received })) }} />
      </div>}
      {!!kinds.length && <div className="panel-card">
        <ChartView block={{ id: "inbox", kind: "chart", chartType: "donut", title: "Lo que te han traído",
          series: kinds.map(({ kind, count }) => ({ label: findings[kind][0], value: count })) }} />
      </div>}
    </section>
  );
}

export function Today({ w, tea, openPage, browse, open, enter }: {
  w: Workspace; tea: Tea; openPage: (id: string) => void; browse: () => void; open: (panel: Panel) => void;
  enter: (place: Place) => void;
}) {
  const [expanded, expand] = useState(false);
  const [busy, wait] = useState(false);
  const [status, note] = useState("");
  const plan = useRoutines(w);
  const { today, api } = w;
  const now = new Date();
  const recent = today?.recentNotifications ?? [];
  const visible = expanded ? recent : recent.slice(0, SHOWN);
  const moments = dayMoments(today, plan.routines ?? [], now);
  async function update(action: () => Promise<unknown>, message = "") {
    if (busy) return;
    wait(true);
    w.setError("");
    note("");
    try {
      await action();
      if (await w.refreshToday()) note(message);
    } catch (error) {
      w.setError(describe(error));
    } finally {
      wait(false);
    }
  }
  const toggle = (pageId: string): ToggleItem => (input) => void update(() => w.controls.togglePageChecklist(pageId, input));
  const head: ReactNode = (
    <header className="page-head"><div>
      <small>{now.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase())}</small>
      <h1>Hoy</h1>
    </div></header>
  );
  return (
    <div className="today">
      {head}
      {w.approvals.length > 0 && <Wishes w={w} />}
      <div className="card-list tea" data-on={tea.on}>
        <Switch label="Hora del té" detail={tea.on ? "Te guardan los avisos" : "Que nadie me escriba"} checked={tea.on} change={tea.change} icon={<CupSoda />} />
        {tea.on && <Turtle />}
      </div>
      {w.todayError && <div className="banner"><span role="alert">{w.todayError}</span>
        <button type="button" className="pill" onClick={() => void w.refreshToday()}>Volver a probar</button>
      </div>}
      <section><h2>El día</h2><DayLine w={w} moments={moments} now={now} /></section>
      <ExpenseGlance w={w} open={() => openPage(EXPENSES_PANEL)} quiet />
      <section><h2>Rutinas</h2><RoutineList {...plan} w={w} open={open} /></section>
      {!today && !w.todayError && <small role="status">Mirando el resto</small>}
      {today && <fieldset className="today-widgets" disabled={busy}>
        {!!today.activeChecklists.length && <section>
          <h2>Por hacer</h2>
          {today.activeChecklists.map((list) => (
            <article className="panel-card" key={JSON.stringify([list.pageId, list.blockId])}>
              {list.blockTitle && <small>{list.pageTitle}</small>}
              <ChecklistView block={{ kind: "checklist", id: list.blockId, title: list.blockTitle ?? list.pageTitle, items: list.items }} toggle={toggle(list.pageId)} />
            </article>
          ))}
        </section>}
        {status && <small role="status">{status}</small>}
        <section>
          <div className="row"><h2>Lo que te han traído</h2>
            {api && today.unreadNotifications > 0 && <button type="button" className="link" onClick={() => void update(api.readAllNotifications)}>Leído todo</button>}
          </div>
          {!recent.length && <Siesta doll={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} title="Todo en calma">Cuando una rutina o una web vigilada traiga algo, saldrá aquí.</Siesta>}
          <div className="card-list">
            {visible.map((item) => {
              const money = expenseNotice(item);
              const [label, Icon] = money ? ["Gastos", Wallet] as const : findings[item.kind];
              const chat = item.kind === "routine" ? w.sessions.find((session) => session.id === item.sessionId) : undefined;
              const read = () => void update(() => api?.readNotification(item.id) ?? Promise.resolve());
              return <article key={item.id} className="finding" data-unread={!item.read}>
                <span className="menu-icon"><Icon /></span>
                <span><b>{findingTitle(item)}</b>
                  {item.kind === "routine" ? <span className="finding-text"><ChatMarkdown text={findingBody(item.body)} /></span> : <p>{money?.body ?? item.body}</p>}
                  <small>{label}, {shortWhen(item.createdAtIso)}</small>
                  {chat && <button type="button" className="link finding-chat" onClick={() => {
                    if (!item.read) read();
                    enter({ botId: item.botId ?? w.selected, room: chat });
                  }}>Ver en el chat<ChevronRight /></button>}
                </span>
                {api && !item.read && <button type="button" className="link" onClick={read}>Leído</button>}
              </article>;
            })}
            {recent.length > SHOWN && <button type="button" className="card-more" aria-expanded={expanded} onClick={() => expand(!expanded)}>
              {expanded ? "Ver menos" : "Ver los " + recent.length}<ChevronRight />
            </button>}
            <Alerts w={w} />
          </div>
        </section>
        <section>
          <div className="row"><h2>Paneles fijados</h2><button type="button" className="link" onClick={browse}>Todos<ChevronRight /></button></div>
          {!today.pinnedPages.length && <small className="day-empty">Fija un panel y lo tendrás aquí a mano.</small>}
          {today.pinnedPages.map((page) => <article className="panel-card" key={page.id}>
            <div className="row">
              <button type="button" className="widget-open" onClick={() => openPage(page.id)}><PageIcon name={page.icon} /><b>{page.title}</b><ChevronRight /></button>
              <button type="button" className="round" aria-label={"Actualizar " + page.title}
                onClick={() => void update(() => refreshPanel(w, page), page.title + ", al día.")}><RefreshCw /></button>
            </div>
            {page.summary && <small>{page.summary}</small>}
            <div className="number-tiles">{page.blocks.map((block) => block.kind === "metric" && <BlockView key={block.id} block={block} />)}</div>
            {page.blocks.map((block) => {
              if (block.kind === "checklist") {
                const active = today.activeChecklists.find((list) => list.pageId === page.id && list.blockId === block.id);
                if (active) return <small key={block.id}>{block.title ?? "Lista"}, {active.doneCount} de {active.totalCount}</small>;
              } else if (block.kind !== "chart" && page.dataBinding?.targetBlockId !== block.id) return null;
              return <BlockView key={block.id} block={block} toggle={toggle(page.id)} />;
            })}
          </article>)}
        </section>
        {!!today.activeWatches.length && <section>
          <h2>Webs vigiladas</h2>
          <div className="card-list">
            {today.activeWatches.map((watch) => <div key={watch.id} className="finding">
              <span className="menu-icon"><Radar /></span>
              <span><b>{watch.title}</b><small>{watch.lastError ?? (watch.lastCheckedAtIso ? "Mirada " + stamp(watch.lastCheckedAtIso) : "Aún sin mirar")}</small></span>
            </div>)}
          </div>
        </section>}
        <Numbers today={today} />
      </fieldset>}
      {!api && <small className="day-empty">Son datos de muestra. Conecta tu Mac en Ajustes para ver los tuyos.</small>}
    </div>
  );
}
