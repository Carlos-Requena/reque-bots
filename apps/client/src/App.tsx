import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode
} from "react";
import { ChevronLeft, LayoutDashboard, MessageCircle, PanelLeftClose, PanelLeftOpen, Square, Sun, X } from "lucide-react";
import { Chat } from "./Chat.js";
import { useCollapsedPreference, useScreen } from "./useScreen.js";
import { Computer, Proactivity } from "./Computer.js";
import { TokenNotice } from "./Controls.js";
import { Directo, type CallSeat } from "./Directo.js";
import { Approval } from "./Permission.js";
import { NewGroup } from "./Groups.js";
import { Home, type Place } from "./Home.js";
import { Audit, Connect, Context, Memory, Online } from "./Inspectors.js";
import { Library, TeamSkills } from "./Library.js";
import { Automations } from "./Automations.js";
import { Menu, PANELS, type Panel } from "./Menu.js";
import { Panels } from "./Pages.js";
import { AdvancedPlugins, Hooks, Plugins, Vault } from "./Plugins.js";
import { Providers, Routing } from "./Providers.js";
import { Studio } from "./Studio.js";
import { Today } from "./Today.js";
import { UpdatesCard } from "./UpdatesCard.js";
import { Doll, dollOf, roleOf, ROOM_ROLE } from "./look/cast.js";
import { Face, Faces } from "./look/Face.js";
import { Island } from "./look/Island.js";
import { Leaves } from "./look/Leaves.js";
import { Siesta } from "./look/Siesta.js";
import { Stack } from "./look/Stack.js";
import { TabBar, type TabItem } from "./look/TabBar.js";
import { useDesk } from "./useDesk.js";
import { useDialog } from "./useDialog.js";
import { useNotices } from "./useNotices.js";
import { useTea } from "./useTea.js";
import { useUnseen } from "./useUnseen.js";
import { readConnection, readTheme, resolveTheme, saveConnection, type Theme } from "./preferences.js";
import { preferenceStorage, useWorkspace, type Workspace } from "./useWorkspace.js";
import { tokenPrompt, type Connection } from "./daemonClient.js";

const PLACES = ["Equipo", "Hoy", "Paneles"] as const;
type Page = (typeof PLACES)[number];

function subscribeVisibility(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

function Drawer({ label, close, children, back, stop, swapped }: {
  label: string; close: () => void; children: ReactNode; back: (() => void) | null; stop: Workspace["stop"]; swapped: boolean;
}) {
  const [ref, dismiss] = useDialog(close);
  return (
    <dialog tabIndex={-1} ref={ref} aria-label={label} data-swapped={swapped} onCancel={dismiss}
      onClick={(event) => { if (event.target === ref.current) dismiss(); }}>
      <div className="sheet">
        <div className="row sheet-head">
          {back && <button type="button" className="round" title="Volver a Ajustes" aria-label="Volver a Ajustes" onClick={back}><ChevronLeft /></button>}
          <h2>{label}</h2>
          {stop && <button type="button" className="stop" onClick={stop}><Square />Parar</button>}
          <button type="button" className="round" title="Cerrar" aria-label="Cerrar" onClick={dismiss}><X /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function forBot(w: Workspace, id: string | undefined): Workspace {
  if (!id || id === w.selected) return w;
  const bot = w.bots.find((b) => b.id === id);
  if (!bot) return w;
  return {
    ...w,
    bot,
    selected: id,
    context: (action) => w.context(action, bot),
    provider: w.providers.find((p) => p.provider === bot.provider),
    mood: w.pending.some((a) => a.botId === id) ? "waiting_approval" : "idle"
  };
}

const MANAGED: Partial<Record<Panel, typeof Computer>> = {
  "Computer": Computer, "Plugins & Security": AdvancedPlugins, "Skills & Routines": Library, "Hooks": Hooks,
  "Vault": Vault, "Team scope": TeamSkills, "Proactivity": Proactivity, "Automations": Automations,
  "Apps": Plugins, "Models": Providers, "Fallback": Routing
};
const TOP_PANELS: readonly Panel[] = ["Settings", "Create New Bot", "New group"];

function PanelBody({ panel, w, settings, done, connection, remember, connect, theme, setTheme, open, paused, generation }: {
  panel: Panel; w: Workspace; settings: () => void; done: () => void; open: (panel: Panel) => void;
  connection: Connection; remember: boolean; connect: (value: Connection, remember: boolean) => void;
  theme: Theme; setTheme: (theme: Theme) => void; paused: boolean; generation: number;
}) {
  const key = generation + ":" + (w.api ? "live" : "preview");
  const Managed = MANAGED[panel];
  if (Managed) return (
    <>
      <div className="tool-owner">
        <Face w={w} bot={w.bot} size={38} still /><b>{w.bot.name}</b>
        {!w.api && <button type="button" className="badge" onClick={settings}>De muestra, solo en este aparato</button>}
      </div>
      {w.connecting ? <small role="status">Conectando</small> :
        !w.api && w.connectionError.toLowerCase().includes("token") ? <TokenNotice settings={settings} /> :
          <Managed key={key} w={w} settings={settings} />}
    </>
  );
  switch (panel) {
    case "Settings": return <Menu w={w} open={open} theme={theme} setTheme={setTheme} />;
    case "Connection": return <Connect key={generation} workspace={w} connection={connection} remember={remember} connect={connect} />;
    case "Updates": return <UpdatesCard />;
    case "New group": return <NewGroup workspace={w} done={done} />;
    case "Context window": return <Context workspace={w} close={done} />;
    case "Memory":
    case "Audit log": return (
      <Online workspace={w} settings={() => open("Connection")}>
        {(api) => (panel === "Memory" ? <Memory api={api} workspace={w} /> : <Audit api={api} />)}
      </Online>
    );
    case "Approvals": return (
      <div className="stack">
        {w.approvals.length ? w.approvals.map((record) => <Approval key={record.id} record={record} workspace={w} />) :
          <Siesta doll={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} title="Nada pendiente">Te avisarán cuando necesiten algo.</Siesta>}
      </div>
    );
    default: return (
      <Studio key={key} workspace={w} creating={panel === "Create New Bot"} debugging={panel === "Avatar Debug"} paused={paused} done={done} />
    );
  }
}

export function App() {
  const [theme, setTheme] = useState(() => readTheme(preferenceStorage()));
  const [connection, setConnection] = useState(() => readConnection(preferenceStorage()));
  const [remember, rememberToken] = useState(!!connection.token);
  const [drawer, setDrawer] = useState<{ panel: Panel; botId: string; swapped: boolean; nonce: number } | null>(null);
  const lastNonce = useRef(0);
  const panel = drawer?.panel ?? null;
  const [page, turnTo] = useState<Page>("Equipo");
  const [opening, openIn] = useState({ pageId: "", nonce: 0 });
  const [entered, enterChat] = useState(false);
  const [seat, sit] = useState<CallSeat | null>(null);
  const [generation, advance] = useState(0);
  const mobile = useScreen("(max-width: 760px)");
  const dark = useScreen("(prefers-color-scheme: dark)");
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const live = useWorkspace(connection, panel === "Approvals" || page === "Hoy");
  const [collapsed, toggleSidebar] = useCollapsedPreference("requena.sidebar.collapsed", false, live.setError);
  const [width, resize] = useState(344);
  const tea = useTea();
  const desk = useDesk();
  const chatShown = !mobile || entered;
  const unseen = useUnseen(live.sessions, chatShown && !hidden ? live.session : undefined);
  const w = forBot(live, drawer?.botId);
  const room = live.session?.isGroupChat;
  const role = room ? ROOM_ROLE : roleOf(live.bot);

  useEffect(() => {
    if (mobile) return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "b") return;
      const focus = document.activeElement;
      if (focus?.matches("input, textarea, select") || (focus instanceof HTMLElement && focus.isContentEditable) ||
        document.querySelector("dialog[open]")) return;
      event.preventDefault();
      toggleSidebar();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [mobile, toggleSidebar]);
  const activeTheme = resolveTheme(theme, dark);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = activeTheme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", activeTheme === "Dark" ? "#12141b" : "#eceff5");
  }, [activeTheme]);
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty("--tint", role.tint);
    style.setProperty("--glow", role.glow);
  }, [role.tint, role.glow]);

  function changeTheme(value: Theme) {
    setTheme(value);
    try {
      localStorage.setItem("requena.theme", value);
    } catch {
      live.setError("El aspecto cambia solo por ahora. Este aparato no deja guardarlo.");
    }
  }
  function connect(value: Connection, keep: boolean) {
    try {
      saveConnection(localStorage, value, keep);
    } catch {
      live.setError("No se ha podido guardar la conexión. Revisa el espacio del aparato y prueba otra vez.");
      return;
    }
    openIn({ pageId: "", nonce: 0 });
    desk.clear();
    rememberToken(keep);
    advance((n) => n + 1);
    sit(null);
    setConnection(value);
  }
  function close() {
    if (drawer && drawer.nonce !== lastNonce.current) return;
    setDrawer(null);
    live.setError("");
  }
  function open(next: Panel) {
    live.setError("");
    lastNonce.current += 1;
    setDrawer({ panel: next, botId: live.selected, swapped: panel !== null, nonce: lastNonce.current });
  }
  async function enter({ botId, room: target }: Place) {
    const here = target ? live.session?.id === target.id : live.selected === botId && !live.session?.isGroupChat;
    if (here || await live.select(botId, target)) enterChat(true);
  }
  const show = useCallback((next: Page) => {
    if (!mobile && collapsed) toggleSidebar();
    turnTo(next);
    enterChat(false);
  }, [mobile, collapsed, toggleSidebar]);
  const openPage = useCallback((pageId: string) => {
    openIn(({ nonce }) => ({ pageId, nonce: nonce + 1 }));
    show("Paneles");
  }, [show]);
  const pageOpened = useCallback(() => openIn(({ nonce }) => ({ pageId: "", nonce })), []);
  function call() {
    live.setError("");
    if (seat) return sit({ ...seat, small: false });
    sit({ workspaceKey: generation, botId: live.bot.id, small: false });
  }
  const settings = () => open("Settings");
  const calling = !!seat && !room && live.selected === seat.botId;
  const notices = useNotices({
    w: live, tea: tea.on, watching: !hidden && (calling || (chatShown && !(seat && !seat.small))), covered: panel !== null || !!(seat && !seat.small),
    review: () => { close(); show("Hoy"); },
    enter: (place) => { close(); void enter(place); }, settings: () => open("Connection"), updates: () => open("Updates")
  });

  const tabs: readonly TabItem<Page>[] = useMemo(() => [
    { id: "Equipo", label: "Equipo", Icon: MessageCircle },
    { id: "Hoy", label: "Hoy", Icon: Sun, badge: live.approvals.length },
    { id: "Paneles", label: "Paneles", Icon: LayoutDashboard }
  ], [live.approvals.length]);
  const key = generation + ":" + (live.api ? "live" : "preview");
  const leaves = (
    <>
      <Leaves active={PLACES.indexOf(page)} select={(index) => turnTo(PLACES[index] ?? "Equipo")} names={PLACES}>
        {(name) => name === "Equipo" ? (
          <Home w={live} unseen={unseen} open={open} needs={() => turnTo("Hoy")} enter={(place) => void enter(place)}
            activeId={chatShown ? live.session?.id ?? live.selected : undefined} />
        ) : name === "Hoy" ? (
          <Today key={key} w={live} tea={tea} openPage={openPage} browse={() => turnTo("Paneles")} open={open} enter={(place) => void enter(place)} />
        ) : (
          <Panels key={key + ":" + opening.nonce} initialPageId={opening.pageId} opened={pageOpened} w={live} settings={settings} />
        )}
      </Leaves>
      <div className="dock"><TabBar items={tabs} active={page} select={turnTo} /></div>
    </>
  );
  const chat = (settled: boolean) => (
    <Chat key={generation} workspace={live} desk={desk} mobile={mobile} open={open} openPage={openPage} call={call} enter={(place) => void enter(place)}
      covered={panel !== null || (!!seat && !seat.small)} paused={hidden || !settled} onCall={calling ? "here" : seat ? "elsewhere" : undefined}
      back={mobile ? () => enterChat(false) : undefined}
      sidebar={!mobile && <button type="button" className="round" title={(collapsed ? "Mostrar" : "Ocultar") + " la lista (⌘B)"}
        aria-label={collapsed ? "Mostrar la lista" : "Ocultar la lista"} aria-keyshortcuts="Meta+B Control+B" aria-expanded={!collapsed}
        onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</button>} />
  );
  const adjust = (next: number) => resize(Math.min(480, Math.max(312, next)));
  const face = room ? <Faces w={live} ids={live.session?.botIds.slice(0, 3) ?? []} size={36} /> :
    <Face w={live} bot={live.bot} mood={live.mood} size={62} still />;
  const top = panel && TOP_PANELS.includes(panel);
  return (
    <>
      {live.connecting && !live.api ? (
        <main className="opening" role="status"><Doll id="azusa" mood="walk" size={64} tint="#c23b2e" /><b>Abriendo</b></main>
      ) : mobile ? (
        <Stack open={entered} rowId={room ? live.session?.id ?? "" : live.selected} home={leaves} chat={chat} face={face}
          close={() => enterChat(false)} locked={panel !== null} />
      ) : (
        <>
          {!collapsed && (
            <aside className="sidebar" style={{ width }}>
              {leaves}
              <div className="resize" role="separator" aria-orientation="vertical" aria-label="Ancho de la lista" tabIndex={0}
                aria-valuenow={width} aria-valuemin={312} aria-valuemax={480}
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight") adjust(width + 12);
                  if (event.key === "ArrowLeft") adjust(width - 12);
                }}
                onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
                onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) adjust(event.clientX); }} />
            </aside>
          )}
          {chat(true)}
        </>
      )}
      {seat && seat.workspaceKey === generation && (
        <Directo workspace={live} seat={seat} paused={hidden} shrink={() => sit({ ...seat, small: true })}
          grow={() => sit({ ...seat, small: false })}
          leave={(again) => {
            sit(null);
            if (again) requestAnimationFrame(() => sit({ ...seat, small: false }));
            else void enter({ botId: seat.botId });
          }} />
      )}
      {!panel && <Island notices={notices} />}
      {drawer && panel && (
        <Drawer label={PANELS[panel]} close={close} key={panel + ":" + drawer.nonce} back={top ? null : settings} stop={w.stop} swapped={drawer.swapped}>
          {w.error && (w.error === tokenPrompt ? <TokenNotice settings={() => open("Connection")} /> :
            <div className="banner" role="alert">{w.error}
              <button type="button" className="round" title="Cerrar aviso" aria-label="Cerrar aviso" onClick={() => w.setError("")}><X /></button>
            </div>)}
          <PanelBody panel={panel} w={w} settings={settings} open={open} connection={connection} remember={remember} connect={connect}
            theme={theme} setTheme={changeTheme} paused={hidden} generation={generation}
            done={() => { close(); enterChat(true); }} />
        </Drawer>
      )}
    </>
  );
}
