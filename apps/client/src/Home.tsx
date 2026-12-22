import { useRef, useState, type ReactNode } from "react";
import { ChevronRight, Plus, Settings as Gear, Sparkles, Users } from "lucide-react";
import type { BotProfile, BotVisualMood, SessionRecord } from "@requena-bots/shared";
import { Quota } from "./ChatControls.js";
import { Face, Faces } from "./look/Face.js";
import { roleOf, ROOM_ROLE, tintStyle } from "./look/cast.js";
import { countOf, shortWhen } from "./look/when.js";
import type { Panel } from "./Menu.js";
import { lastSaid, latest, messageSnippet, type Workspace } from "./useWorkspace.js";
import type { Unseen } from "./useUnseen.js";
import { stepLabel } from "./steps.js";

export interface Place {
  botId: string;
  room?: SessionRecord;
}

export function botMood(w: Workspace, bot: BotProfile): BotVisualMood {
  if (w.approvals.some((item) => item.botId === bot.id)) return "waiting_approval";
  return w.selected === bot.id ? w.mood : "idle";
}

export const moodLabels: Record<BotVisualMood, string> = {
  idle: "En línea", thinking: "Pensando", working: "Trabajando", waiting_approval: "Pide permiso",
  happy: "Hecho", error: "Algo ha fallado"
};

function Row({ face, name, last, when, badge, unseen, active, here, disabled, busy, open, id }: {
  id: string; face: ReactNode; name: string; last: string; when: string | undefined; badge: number; unseen: boolean;
  active: boolean; here: boolean; disabled: boolean; busy: boolean; open: () => void;
}) {
  return (
    <button type="button" className="home-row" data-row={id} data-here={here} aria-pressed={active} disabled={disabled} onClick={open}>
      {face}
      <span className="home-text">
        <b>{name}</b>
        <small key={last} data-busy={busy}>{last}</small>
      </span>
      <span className="home-side">
        {when && <time>{when}</time>}
        {badge > 0 ? <i aria-label={countOf(badge, "permiso pendiente", "permisos pendientes")}>{badge}</i> :
          unseen && <i className="dot" aria-label="Sin leer" />}
      </span>
    </button>
  );
}

function NewMenu({ w, open }: { w: Workspace; open: (panel: Panel) => void }) {
  const [shown, show] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  function choose(panel: Panel) {
    show(false);
    open(panel);
  }
  return (
    <div className="home-new" ref={menu} onBlur={(event) => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) show(false);
    }} onKeyDown={(event) => { if (event.key === "Escape") show(false); }}>
      <button type="button" className="round" aria-label="Añadir un bot o una sala" aria-expanded={shown} disabled={w.busy}
        onClick={() => show(!shown)}><Plus /></button>
      {shown && <div className="pop-menu">
        <button type="button" onClick={() => choose("Create New Bot")}><Sparkles />Nuevo bot</button>
        <button type="button" onClick={() => choose("New group")}><Users />Nueva sala</button>
      </div>}
    </div>
  );
}

function Connection({ w, open }: { w: Workspace; open: () => void }) {
  const state = w.connecting ? "Conectando" : !w.api ? "De muestra" : w.connectionError ? "Sin conexión" : "";
  if (!state) return null;
  return <button type="button" className="home-state" title={w.connectionError || "Ajustes de conexión"} onClick={open}>
    <i />{state}
  </button>;
}

export function Home({ w, unseen, activeId, enter, needs, open }: {
  w: Workspace; unseen: Unseen; activeId: string | undefined;
  enter: (place: Place) => void; needs: () => void; open: (panel: Panel) => void;
}) {
  const waiting = [...new Set(w.approvals.map((item) => item.botId))];
  const rooms = w.sessions.filter((item) => item.isGroupChat);
  return (
    <>
      <header className="page-head">
        <div><h1>Equipo</h1><Connection w={w} open={() => open("Settings")} /></div>
        <Quota key={JSON.stringify([w.bot.id, w.bot.provider, w.bot.providerEndpointId])} w={w} />
        <NewMenu w={w} open={open} />
        <button type="button" className="round" aria-label="Ajustes" title="Ajustes" onClick={() => open("Settings")}><Gear /></button>
      </header>
      <div className="home-rows">
        {w.bots.map((bot) => {
          const session = latest(w.sessions, bot.id);
          const current = w.selected === bot.id && !w.session?.isGroupChat;
          const mood = botMood(w, bot);
          const working = current && (mood === "thinking" || mood === "working");
          return (
            <span key={bot.id} style={tintStyle(roleOf(bot))}>
              <Row id={bot.id} name={bot.name} active={activeId === (session?.id ?? bot.id)} here={current} busy={working}
                face={<Face w={w} bot={bot} mood={mood} size={62} />}
                last={working ? stepLabel(w.current?.status ?? "") : mood === "waiting_approval" ? "Pide permiso" : w.snippet(bot)}
                when={session && shortWhen(session.updatedAtIso)}
                badge={w.approvals.filter((item) => item.botId === bot.id).length}
                unseen={!current && !!session && unseen.has(session)}
                disabled={w.busy && !current} open={() => enter({ botId: bot.id })} />
            </span>
          );
        })}
        {rooms.map((room) => {
          const active = w.session?.id === room.id;
          const last = active ? w.current && lastSaid(w.current.messages) : undefined;
          const names = room.botIds.map((id) => w.bots.find((bot) => bot.id === id)?.name ?? id).join(", ");
          return (
            <span key={room.id} style={tintStyle(ROOM_ROLE)}>
              <Row id={room.id} name={room.title} active={activeId === room.id} here={active} busy={false}
                face={<span className="face-room"><Faces w={w} ids={room.botIds.slice(0, 3)} size={36} /></span>}
                last={(last ? messageSnippet(last) : w.snippets.get(room.id)) ??
                  (names === room.title ? room.botIds.length + " bots" : names)}
                when={shortWhen(room.updatedAtIso)} badge={0} unseen={!active && unseen.has(room)}
                disabled={w.busy && !active} open={() => enter({ botId: room.botIds[0] ?? w.selected, room })} />
            </span>
          );
        })}
      </div>
      {waiting.length > 0 && (
        <button type="button" className="nudge" onClick={needs}>
          <Faces w={w} ids={waiting.slice(0, 3)} size={36} />
          <span><b>{waiting.length === 1 ? "Te necesita" : "Te necesitan"}</b>
            <small>{countOf(w.approvals.length, "permiso", "permisos")}</small></span>
          <ChevronRight />
        </button>
      )}
    </>
  );
}
