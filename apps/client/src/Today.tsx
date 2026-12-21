import { useState, type ReactNode } from "react";
import { Bell, BookOpen, ChevronRight, Moon, Radar, RefreshCw, Repeat, Sparkles } from "lucide-react";
import type { NotificationKind } from "@requena-bots/shared";
import { Approval } from "./Chat.js";
import { stamp, Toggle } from "./Controls.js";
import { ChecklistView, PageIcon, type ToggleItem } from "./PageBlocks.js";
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
    {!!w.approvals.length && <section className="stack">
      <h2>Pending approvals</h2>
      {w.approvals.map((record) => <Approval today key={record.id} record={record} workspace={w} />)}
    </section>}
    {w.todayError && <div className="row wrap item">
      <small role="alert">{w.todayError}</small>
      <button className="pill" onClick={() => void w.refreshToday()}>Retry Today</button>
    </div>}
    {!api && <small>Preview · Panel changes last for this session.</small>}
    {!today && !w.todayError && <small role="status">Loading Today…</small>}
    {today && <fieldset className="today-widgets" disabled={busy}>
      {status && <small role="status">{status}</small>}
      <section className="stack">
        <div className="row wrap"><h2>Notifications</h2>
          {api && today.unreadNotifications > 0 && <button className="browse"
            onClick={() => update(api.readAllNotifications)}>Mark all read</button>}
        </div>
        <Alerts w={w} />
        {!today.recentNotifications.length && <small>No new findings.</small>}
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
      {!!today.activeChecklists.length && <section className="stack">
        <h2>Checklists</h2>
        <div className="widget-grid">
          {today.activeChecklists.map((list) => <article className="widget" key={JSON.stringify([list.pageId, list.blockId])}>
            {list.blockTitle && <small>{list.pageTitle}</small>}
            <ChecklistView block={{ kind: "checklist", id: list.blockId, title: list.blockTitle ?? list.pageTitle,
              items: list.items }} toggle={toggle(list.pageId)} />
          </article>)}
        </div>
      </section>}
      {agents}
      <section className="stack">
        <div className="row"><h2>Pinned panels</h2>
          <button className="browse" onClick={browse}>All panels <ChevronRight /></button>
        </div>
        {!today.pinnedPages.length && <small>Pin a panel to see it here.</small>}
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
            {page.blocks.map((block) => {
              if (block.kind === "checklist") {
                const active = today.activeChecklists.find((c) => c.pageId === page.id && c.blockId === block.id);
                if (active) return <small key={block.id}>{block.title ?? "Checklist"} · {active.doneCount}/{active.totalCount}</small>;
              } else if (block.kind !== "chart" && block.kind !== "metric" && page.dataBinding?.targetBlockId !== block.id)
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
