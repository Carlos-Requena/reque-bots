import { useEffect, useRef } from "react";
import { BookOpen, Gauge, WandSparkles } from "lucide-react";
import type { Panel } from "./Menu.js";
import { botMood, moodLabels, type Place } from "./Home.js";
import { Face, Faces } from "./look/Face.js";
import { roleOf, ROOM_ROLE, tintStyle } from "./look/cast.js";
import type { Workspace } from "./useWorkspace.js";

const ACTIONS: readonly (readonly [Panel, string, typeof Gauge])[] = [
  ["Studio", "Aspecto", WandSparkles], ["Memory", "Memoria", BookOpen], ["Context window", "Contexto", Gauge]
];

/** The other bots open like a fan under the name of the one you are talking to. */
export function Fan({ w, enter, open, close }: {
  w: Workspace; enter: (place: Place) => void; open: (panel: Panel) => void; close: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, []);
  const room = w.session?.isGroupChat ? w.session.id : "";
  const bots = w.bots.filter((bot) => room || bot.id !== w.selected);
  const rooms = w.sessions.filter((item) => item.isGroupChat && item.id !== room);
  let order = 0;
  function go(place: Place) {
    close();
    enter(place);
  }
  return (
    <>
      <div className="fan-veil" onClick={close} />
      <div className="fan" role="menu" aria-label="Cambiar de chat" ref={menu}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
        {bots.map((bot) => (
          <button type="button" role="menuitem" key={bot.id} disabled={w.busy} style={{ ...tintStyle(roleOf(bot)), animationDelay: order++ * 45 + "ms" }}
            onClick={() => go({ botId: bot.id })}>
            <Face w={w} bot={bot} size={46} mood={botMood(w, bot)} />
            <span><b>{bot.name}</b><small>{moodLabels[botMood(w, bot)]}</small></span>
          </button>
        ))}
        {rooms.map((item) => (
          <button type="button" role="menuitem" key={item.id} disabled={w.busy} style={{ ...tintStyle(ROOM_ROLE), animationDelay: order++ * 45 + "ms" }}
            onClick={() => go({ botId: item.botIds[0] ?? w.selected, room: item })}>
            <span className="face-room"><Faces w={w} ids={item.botIds.slice(0, 3)} size={27} /></span>
            <span><b>{item.title}</b><small>{item.botIds.length} bots</small></span>
          </button>
        ))}
        <div className="fan-actions" style={{ animationDelay: order * 45 + "ms" }}>
          {ACTIONS.map(([panel, label, Icon]) => (
            <button type="button" role="menuitem" key={panel} onClick={() => { close(); open(panel); }}><Icon />{label}</button>
          ))}
        </div>
      </div>
    </>
  );
}
