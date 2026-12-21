import { useState, type ReactNode } from "react";
import { Bell, BookOpen, Pin, ShieldCheck, ChevronRight, Moon, Radar, RefreshCw, Repeat, Sparkles } from "lucide-react";
import type { ApprovalUserAction, NotificationKind, PendingApprovalRecord, TodaySnapshot } from "@requena-bots/shared";
import { BatchActionBar, useSelection } from "./BatchActionBar.js";
import { canDecide } from "./daemonClient.js";
import { visibleText } from "./ApprovalPreview.js";
import { Approval, approvalLabels } from "./Chat.js";
import { stamp, Toggle } from "./Controls.js";
import { ChartView, QueueHeading, ChecklistView, PageIcon, type ToggleItem } from "./PageBlocks.js";
import { BlockView, refreshPanel } from "./Pages.js";
import { describe, type Workspace } from "./useWorkspace.js";

const findings = {
  approval: ["Approval", Bell], web_watch: ["Web Watch", Radar], proactive: ["Finding", Sparkles],
  routine: ["Routine", Repeat], memory_proposal: ["Memory proposal", BookOpen],
  evening_checkin: ["Evening check-in", Moon]
} as const satisfies Record<NotificationKind, readonly [string, typeof Bell]>;

function Alerts({ w }: { w: Workspace }) {
  if (!w.api || typeof Notification === "undefined" || typeof Notification.requestPermission !== "function")
    return null;
  async function change(on: boolean) {
    w.setError("");
    if (!on) return w.setNotify(false);
    try {
      const permission = await Notification.requestPermission();
      w.setNotify(permission === "granted");
      if (permission !== "granted") w.setError("Allow notifications in device settings to receive alerts.");
    } catch {
      w.setError("This device cannot request notifications. Findings still appear here.");
    }
  }
  return <Toggle label="Device alerts this session" checked={!!w.notify} change={change} />;
}

function compact(value: string) {
  return value.trim().replace(/\s+/gu, " ").replace(/^(.{30}).{2,}(.{29})$/u, "$1…$2");
}

const targetKey = /^(target|path|host|url|destination|to|recipient|pageId|blockId)$/i;

function approvalSummary(record: PendingApprovalRecord, action: ApprovalUserAction) {
  const { target } = record.parameters;
  const fields: [string, unknown][] = target && typeof target === "object" && !Array.isArray(target)
    ? Object.entries(target) : Object.entries(record.parameters);
  const hints = fields.filter(([, value]) =>
    typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  ).sort(([a], [b]) => Number(targetKey.test(b)) - Number(targetKey.test(a)))
    .slice(0, 2).map(([key, value]) => compact(key) + "=" + compact(String(value)));
  return visibleText([approvalLabels[action], record.botId, record.actionKey, compact(record.reason), ...hints].join(" · "));
}

function Decisions({ w }: { w: Workspace }) {
  const { selected, toggle, clear } = useSelection<ApprovalUserAction>();
  const items = w.approvals.flatMap((record) => {
    const action = selected.get(record.id);
    if (!action || !canDecide(record, action)) return [];
    return [{
      id: record.id, label: approvalSummary(record, action),
      send: () => w.decide(record, action).catch((error: unknown) => {
        w.setError(describe(error));
        return false;
      })
    }];
  });
  return <section className="dash-card action-queue half" aria-label="Pending approvals">
    <QueueHeading count={w.approvals.length} />
    {!w.approvals.length && <small className="quiet-state"><ShieldCheck />All clear. Requests for your approval will appear here.</small>}
    {w.approvals.map((record) => <Approval key={record.id} record={record} workspace={w}
      queue={{ action: selected.get(record.id), toggle: (action) => toggle(record.id, action) }} />)}
    {!!selected.size && <BatchActionBar items={items} clear={clear} disabled={w.busy || w.deciding} />}
  </section>;
}

function Overview({ today, waiting }: { today: TodaySnapshot; waiting: number }) {
  const done = today.doneChecklistCount ?? today.activeChecklists.reduce((sum, c) => sum + c.doneCount, 0);
  const open = today.openChecklistCount ?? today.activeChecklists.reduce((sum, c) => sum + c.totalCount - c.doneCount, 0);
  const watches = today.activeWatches.length;
  const next = today.nextRoutineAtIso && new Date(today.nextRoutineAtIso).toLocaleTimeString(undefined,
    { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return <>
    <div className="source-meta">
      <span>Sources · Inbox, panels &amp; automations</span>
      <span>Updated · {stamp(today.generatedAtIso)}</span>
      <span>Next refresh · Every 15s while active</span>
    </div>
    <p className="briefing">You have {waiting} {waiting === 1 ? "request" : "requests"} to review, {open} open{" "}
      {open === 1 ? "item" : "items"} and {today.unreadNotifications} unread {today.unreadNotifications === 1 ? "finding." : "findings."}</p>
    <section className="dash-card metric-strip">
      <BlockView block={{ kind: "metric", id: "waiting", label: "Waiting for you", value: String(waiting),
        delta: waiting ? "Needs review" : "All clear", tone: waiting ? "warning" : "positive" }} />
      <BlockView block={{ kind: "metric", id: "open", label: "Open items", value: String(open),
        delta: done + " of " + (done + open) + " done" }} />
      <BlockView block={{ kind: "metric", id: "unread", label: "Unread findings", value: String(today.unreadNotifications),
        delta: today.unreadNotifications ? "In your inbox" : "Caught up" }} />
      <BlockView block={{ kind: "metric", id: "active", label: today.activeRoutineCount === undefined ? "Active watches" : "Active routines",
        value: String(today.activeRoutineCount ?? watches),
        delta: next ? "Next at " + next : watches + (watches === 1 ? " watch" : " watches") }} />
    </section>
  </>;
}

function TodayCharts({ today }: { today: TodaySnapshot }) {
  const counts = new Map(today.activitySeries?.map((day) => [day.label, day]));
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(Date.parse(today.generatedAtIso) - (6 - i) * 86400000);
    const data = counts.get(date.toISOString().slice(0, 10));
    return { label: date.toLocaleDateString(undefined, { timeZone: "UTC", weekday: "short" }),
      sent: data?.sent ?? 0, received: data?.received ?? 0 };
  });
  const kinds = today.notificationBreakdown ?? [];
  if (!counts.size && !kinds.length) return null;
  return <div className="dashboard-grid">
    {!!counts.size && <section className="dash-card half">
      <ChartView block={{ id: "activity", kind: "chart", chartType: "combo", title: "Activity (7 days)",
        primaryLabel: "Agent messages", secondaryLabel: "Your messages",
        series: days.map(({ label, sent }) => ({ label, value: sent })),
        secondarySeries: days.map(({ label, received }) => ({ label, value: received })) }} />
    </section>}
    {!!kinds.length && <section className="dash-card half">
      <ChartView block={{ id: "inbox", kind: "chart", chartType: "donut", title: "Inbox by kind",
        series: kinds.map(({ kind, count }) => ({ label: findings[kind][0], value: count })) }} />
    </section>}
  </div>;
}

export function Today({ w, agents, openPage, browse }: {
  w: Workspace; agents: ReactNode; openPage: (id: string) => void; browse: () => void;
}) {
  const [expanded, expand] = useState(false);
  const [busy, wait] = useState(false);
  const [status, note] = useState("");
  const { today, api } = w;
  const recent = today?.recentNotifications ?? [];
  const visible = expanded ? recent : recent.slice(0, 5);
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
  const toggle = (pageId: string): ToggleItem => (input) =>
    update(() => w.controls.togglePageChecklist(pageId, input));
  return <>
    {!today && !!w.approvals.length && <Decisions w={w} />}
    {w.todayError && <div className="row wrap item">
      <small role="alert">{w.todayError}</small>
      <button className="pill" onClick={() => void w.refreshToday()}>Retry Today</button>
    </div>}
    {!api && <small>Preview · Sample data. Panel changes last for this session.</small>}
    {!today && !w.todayError && <small role="status">Loading Today…</small>}
    {today && <fieldset className="today-widgets" disabled={busy}>
      <Overview today={today} waiting={w.approvals.length} />
      <div className="dashboard-grid">
        <Decisions w={w} />
        {today.activeChecklists.map((list) => <article className="dash-card half" key={JSON.stringify([list.pageId, list.blockId])}>
          {list.blockTitle && <small>{list.pageTitle}</small>}
          <ChecklistView block={{ kind: "checklist", id: list.blockId, title: list.blockTitle ?? list.pageTitle,
            items: list.items }} toggle={toggle(list.pageId)} />
        </article>)}
      </div>
      <TodayCharts today={today} />
      {status && <small role="status">{status}</small>}
      <section className="stack">
        <div className="row wrap"><h2>Notifications</h2>
          {api && today.unreadNotifications > 0 && <button className="browse"
            onClick={() => update(api.readAllNotifications)}>Mark all read</button>}
        </div>
        <Alerts w={w} />
        {!today.recentNotifications.length && <small className="quiet-state"><Bell />No new findings. Watch updates and routine results will appear here.</small>}
        {visible.map((item) => {
          const [label, Icon] = findings[item.kind];
          return <article key={item.id} className="widget finding" data-unread={!item.read}>
            <div className="row wrap"><small><Icon />{label} · {stamp(item.createdAtIso)}</small>
              {api && !item.read && <button className="browse"
                onClick={() => update(() => api.readNotification(item.id))}>Mark read</button>}
            </div>
            <h3>{item.title}</h3><p>{item.body}</p>
          </article>;
        })}
        {recent.length > 5 && <button className="browse" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? "Show fewer findings" : "Show all " + recent.length + " recent findings"}
        </button>}
      </section>
      {agents}
      <section className="stack">
        <div className="row"><h2>Pinned panels</h2>
          <button className="browse" onClick={browse}>All panels <ChevronRight /></button>
        </div>
        {!today.pinnedPages.length && <small className="quiet-state"><Pin />Pin a panel in All panels to see it here.</small>}
        <div className="widget-grid">
          {today.pinnedPages.map((page) => <article className="widget stack" key={page.id}>
            <div className="row">
              <button className="widget-open" onClick={() => openPage(page.id)}>
                <PageIcon name={page.icon} /><b>{page.title}</b><ChevronRight />
              </button>
              <button className="icon" aria-label={"Refresh " + page.title}
                onClick={() => update(() => refreshPanel(w, page), page.title + " refreshed.")}><RefreshCw /></button>
            </div>
            {page.summary && <small>{page.summary}</small>}
            <div className="pinned-metrics">
              {page.blocks.map((block) => block.kind === "metric" && <BlockView key={block.id} block={block} />)}
            </div>
            {page.blocks.map((block) => {
              if (block.kind === "checklist") {
                const active = today.activeChecklists.find((c) => c.pageId === page.id && c.blockId === block.id);
                if (active) return <small key={block.id}>{block.title ?? "Checklist"} · {active.doneCount}/{active.totalCount}</small>;
              } else if (block.kind !== "chart" && page.dataBinding?.targetBlockId !== block.id)
                return null;
              return <BlockView key={block.id} block={block} toggle={toggle(page.id)} />;
            })}
          </article>)}
        </div>
      </section>
      {!!today.activeWatches.length && <section className="stack">
        <h2>Web Watch · {today.activeWatches.length} active</h2>
        <div className="widget stack">
          {today.activeWatches.map((watch) => <div key={watch.id} className="row wrap">
            <b>{watch.title}</b><small>{watch.lastError ?? (watch.lastCheckedAtIso
              ? "Checked " + stamp(watch.lastCheckedAtIso) : "Waiting for baseline")}</small>
          </div>)}
        </div>
      </section>}
    </fieldset>}
  </>;
}
