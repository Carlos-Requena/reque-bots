import { Quota } from "./ChatControls.js";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  BookOpen, CalendarDays, ChevronRight, ChevronLeft, PanelsTopLeft, Plug, LibraryBig, Radar,
  Square, ClipboardList, Gauge, Monitor, Plus, Settings as Gear, ShieldCheck, X, UserRound,
  Webhook, LockKeyhole, Users, MessageCircle, Phone, ScanFace, SlidersHorizontal, PanelLeftClose, PanelLeftOpen
} from "lucide-react";
import { Companion, Presence, useCollapsedPreference, useScreen } from "./Companion.js";
import { BotMark } from "./Avatar.js";
import { Approval, Chat, type Panel } from "./Chat.js";
import { Audit, Context, Memory, Online, Settings } from "./Inspectors.js";
import { Faces, NewGroup } from "./Groups.js";
import { Computer, Proactivity } from "./Computer.js";
import { AdvancedPlugins, Hooks, Vault } from "./Plugins.js";
import { Library, TeamSkills } from "./Library.js";
import { Today } from "./Today.js";
import { Panels } from "./Pages.js";
import { TokenNotice } from "./Controls.js";
import { UpdateNotice } from "./UpdatesCard.js";
import { Studio } from "./Studio.js";
import { VoiceCall } from "./VoiceCall.js";
import { useDialog } from "./useDialog.js";
import { readConnection, readTheme, resolveTheme, saveConnection, type Theme } from "./preferences.js";
import { messageSnippet, preferenceStorage, useWorkspace, type Workspace } from "./useWorkspace.js";
import { tokenPrompt, type Connection } from "./daemonClient.js";

const management = [
  ["Computer", Monitor, Computer],
  ["Plugins & Security", Plug, AdvancedPlugins],
  ["Skills & Routines", LibraryBig, Library],
  ["Hooks", Webhook, Hooks],
  ["Vault", LockKeyhole, Vault],
  ["Team scope", Users, TeamSkills],
  ["Proactivity", Radar, Proactivity]
] as const;

const tools = [
  ...management,
  ["Studio", UserRound],
  ["Context window", Gauge],
  ["Memory", BookOpen],
  ["Approvals", ShieldCheck],
  ["Audit log", ClipboardList],
  ["Avatar Debug", ScanFace]
] as const;

function subscribeVisibility(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

function Drawer({
  label,
  close,
  children,
  back,
  stop,
  swapped
}: {
  label: string;
  close: () => void;
  children: ReactNode;
  back: (() => void) | null;
  stop: Workspace["stop"];
  swapped: boolean;
}) {
  const [ref, dismiss] = useDialog(close);
  return (
    <dialog
      tabIndex={-1}
      ref={ref}
      aria-label={label}
      data-swapped={swapped}
      onCancel={dismiss}
      onClick={(e) => {
        if (e.target === ref.current) dismiss();
      }}
    >
      <div className="sheet">
        <div className="row sheet-head">
          {back && (
            <button className="icon" title="Back to Settings" onClick={back}>
              <ChevronLeft />
            </button>
          )}
          <h2>{label}</h2>
          {stop && (
            <button type="button" className="stop" onClick={stop}>
              <Square />
              Stop
            </button>
          )}
          <button className="icon" title="Close" onClick={dismiss}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

const tabs = [["Chat", MessageCircle], ["Today", CalendarDays], ["Panels", PanelsTopLeft]] as const;
type View = (typeof tabs)[number][0];

interface Navigation {
  w: Workspace;
  view: View;
  go: (view: View) => void;
  open: (panel: Panel) => void;
}

function NavigationBar({ w, view, go, mobile }: Navigation & { mobile: boolean }) {
  const unread = w.today?.unreadNotifications ?? 0;
  const count = unread || w.approvals.length;
  return (
    <nav className={mobile ? "tab-bar" : "daily-nav"} aria-label="Main">
      {tabs.map(([name, Icon]) => (mobile || name !== "Chat") && (
        <button key={name} aria-current={view === name ? "page" : undefined} onClick={() => go(name)}>
          <Icon />{name}
          {name === "Today" && count > 0 && <span aria-label={count + (unread ? " unread" : " pending")}>{count}</span>}
        </button>
      ))}
    </nav>
  );
}

function Agents({ w, view, go, open, quick = false }: Navigation & { quick?: boolean }) {
  return (
    <div className={quick ? "quick-agents" : "agents"}>
      {w.bots.map((bot) => {
        const active = w.selected === bot.id && !w.session?.isGroupChat;
        const portrait = <BotMark appearance={w.markAppearance(bot)} character={w.portraitFor(bot.id)}
          variant={w.variants.get(bot.id)} botId={bot.id}
          mood={active ? w.mood : w.approvals.some((a) => a.botId === bot.id) ? "waiting_approval" : "idle"} />;
        async function visit(call = false) {
          if (!active && !await w.select(bot.id)) return;
          go("Chat");
          if (call) open("Call");
        }
        if (quick) return <article className="quick-agent" key={bot.id}>
          <div className="actions">{portrait}<div><b>{bot.name}</b><small>{bot.roleTitle}</small></div></div>
          <Presence w={w} id={bot.id} />
          <div className="actions">
            <button className="pill" disabled={w.busy && !active} onClick={() => visit()}><MessageCircle />Chat</button>
            <button className="pill" disabled={w.busy} onClick={() => visit(true)}><Phone />Call</button>
          </div>
        </article>;
        return (
          <button className="contact" key={bot.id}
            aria-pressed={active && view === "Chat"} disabled={w.busy && !active} onClick={() => visit()}>
            <span className="contact-mark" data-busy={w.selected === bot.id && (w.mood === "working" || w.mood === "thinking")}>
              {portrait}
            </span>
            <span><b>{bot.name}</b><small>{w.snippet(bot)}</small></span>
          </button>
        );
      })}
    </div>
  );
}

function Roster(props: Navigation) {
  const { w, open, go, view } = props;
  return (
    <div className="roster">
      <div className="row roster-title">
        <h3>Agents</h3>
        <button disabled={w.busy} onClick={() => open("Create New Bot")}><Plus />New bot</button>
      </div>
      <Agents {...props} />
      <div className="row roster-title">
        <h3>Rooms</h3>
        <button disabled={w.busy} onClick={() => open("New group")}><Plus />New group</button>
      </div>
      {w.sessions.filter((item) => item.isGroupChat).map((room) => {
        const active = w.session?.id === room.id;
        const last = active && w.current?.messages.at(-1);
        return (
          <button key={room.id} className="contact" aria-pressed={active && view === "Chat"}
            disabled={w.busy && !active} onClick={async () => {
              if (active || await w.select(room.botIds[0] ?? w.selected, room)) go("Chat");
            }}>
            <Faces workspace={w} ids={room.botIds} />
            <span><b>{room.title}</b><small>
              {(last ? messageSnippet(last) : w.snippets.get(room.id)) ??
                room.botIds.map((id) => w.bots.find((bot) => bot.id === id)?.name ?? id).join(", ")}
            </small></span>
          </button>
        );
      })}
    </div>
  );
}

function Sidebar(props: Navigation & { collapsed: boolean }) {
  const { w, open } = props;
  const [width, resize] = useState(276);
  if (props.collapsed) return null;
  function adjust(n: number) {
    resize(Math.min(460, Math.max(252, n)));
  }
  return (
    <aside className="sidebar" style={{ width }}>
      <NavigationBar {...props} mobile={false} />
      <Roster {...props} />
      <footer>
        <button className="account" onClick={() => open("Settings")}><Gear /> Settings</button>
        <div className="account-status">
          <Quota key={JSON.stringify([w.bot.id, w.bot.provider, w.bot.providerEndpointId])} w={w} />
          <button className="connection" title={w.connectionError || "Connection settings"} onClick={() => open("Settings")}>
            <i className={w.api && !w.connectionError ? "online" : ""} />
            {w.connecting ? "Connecting" : !w.api ? "Preview" : w.connectionError ? "Offline" : "Live"}
          </button>
        </div>
      </footer>
      <div className="resize" role="separator" aria-orientation="vertical" aria-label="Sidebar width"
        tabIndex={0} aria-valuenow={width} aria-valuemin={252} aria-valuemax={460}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") adjust(width + 12);
          if (e.key === "ArrowLeft") adjust(width - 12);
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) adjust(e.clientX);
        }} />
    </aside>
  );
}

function Daily(props: Navigation & { pageId: string; openPage: (id: string) => void; sidebarToggle: ReactNode }) {
  const { w, open, view, go } = props;
  const today = view === "Today";
  return (
    <main className="daily">
      <div className="daily-content">
        <div className="row">
          {props.sidebarToggle}
          <div className="daily-title">
            {today && <small>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</small>}
            <h1>{view}</h1>
          </div>
          {w.stop && <button className="stop" onClick={w.stop}><Square />Stop</button>}
          <button className="icon" aria-label="Settings" onClick={() => open("Settings")}><Gear /></button>
        </div>
        {today ? <Today w={w} openPage={props.openPage} browse={() => go("Panels")}
          agents={<section><h2>Active agents</h2><Agents {...props} quick /></section>} /> :
          <Panels initialPageId={props.pageId} w={w} settings={() => open("Settings")} />}
      </div>
    </main>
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

export function App() {
  const [theme, setTheme] = useState(() => readTheme(preferenceStorage()));
  const [connection, setConnection] = useState(() => readConnection(preferenceStorage()));
  const [remember, rememberToken] = useState(!!connection.token);
  const [drawer, setDrawer] = useState<{ panel: Panel; botId: string; swapped: boolean; nonce: number } | null>(null);
  const lastNonce = useRef(0);
  const panel = drawer?.panel ?? null;
  const [studio, showStudio] = useState(true);
  const [view, setView] = useState<View>("Chat");
  const [pageId, setPageId] = useState("");
  const chat = view === "Chat";
  const [generation, advance] = useState(0);
  const mobile = useScreen("(max-width: 760px)");
  const narrow = !useScreen("(min-width: 1180px)");
  const dark = useScreen("(prefers-color-scheme: dark)");
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const live = useWorkspace(connection, panel === "Approvals" || view === "Today");
  const [collapsed, toggleSidebar] = useCollapsedPreference("requena.sidebar.collapsed", false, live.setError);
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
  const w = panel === "Call" ? live : forBot(live, drawer?.botId);
  const activeTheme = resolveTheme(theme, dark);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = activeTheme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", activeTheme === "Dark" ? "#111113" : "#ffffff");
  }, [activeTheme]);
  function changeTheme(value: Theme) {
    setTheme(value);
    try {
      localStorage.setItem("requena.theme", value);
    } catch {
      w.setError("Theme changed for this session. Device storage is unavailable.");
    }
  }
  function connect(value: Connection, remember: boolean) {
    try {
      saveConnection(localStorage, value, remember);
    } catch {
      w.setError("Could not save the connection. Check device storage and retry.");
      return;
    }
    setPageId("");
    rememberToken(remember);
    advance((n) => n + 1);
    setConnection(value);
  }
  function close() {
    if (drawer && drawer.nonce !== lastNonce.current) return;
    setDrawer(null);
    w.setError("");
  }
  function open(next: Panel) {
    w.setError("");
    lastNonce.current += 1;
    setDrawer({
      panel: next, botId: w.selected, swapped: panel !== null && panel !== "Call", nonce: lastNonce.current
    });
  }
  function go(next: View) {
    close();
    setPageId("");
    setView(next);
  }
  function openPage(id: string) {
    go("Panels");
    setPageId(id);
  }
  const navigation = { w: live, view, go, open };
  const sidebarLabel = collapsed ? "Show sidebar" : "Hide sidebar";
  const sidebarToggle = !mobile && <button className="icon sidebar-toggle" aria-label={sidebarLabel}
    title={sidebarLabel + " (⌘B / Ctrl+B)"} aria-keyshortcuts="Meta+B Control+B" aria-expanded={!collapsed}
    onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</button>;
  const Managed = management.find(([name]) => name === panel)?.[2];
  const settings = () => panel === "Settings" ? w.setError("") : open("Settings");
  const problem =
    w.error === tokenPrompt ? (
      <TokenNotice settings={settings} />
    ) : (
      w.error && (
        <div className="banner" role="alert">
          {w.error}
          <button className="icon" title="Dismiss" onClick={() => w.setError("")}>
            <X />
          </button>
        </div>
      )
    );
  const drawerKey = drawer && drawer.panel + ":" + drawer.nonce;
  const key = generation + ":" + (live.api ? "live" : "preview");
  return (
    <>
      {!mobile && <Sidebar {...navigation} collapsed={collapsed} />}
      {w.connecting ? <main className="empty" role="status">Connecting…</main> : <>
        <Chat openPage={openPage} key={generation} visible={chat} covered={panel !== null} paused={hidden}
          workspace={live} mobile={mobile} sidebarToggle={sidebarToggle} studio={studio && !narrow}
          open={(next) => next === "Studio" && !narrow && !studio ? showStudio(true) : open(next)}
          domain={new URL(connection.url).host} />
        {!chat && <Daily pageId={pageId} openPage={openPage} sidebarToggle={sidebarToggle} key={key + view} {...navigation} />}
      </>}
      {mobile && <NavigationBar {...navigation} mobile />}
      {studio && !narrow && !mobile && (
        <aside className="companion" hidden={!chat}>
          <div className="row">
            <h2>{live.bot.name}</h2>
            <button title="Close companion" className="icon" onClick={() => showStudio(false)}><X /></button>
          </div>
          <Companion w={live} paused={hidden || panel !== null || !chat} />
          <div className="actions dock-actions">
            <button className="pill" disabled={live.busy} onClick={() => open("Call")}><Phone />Call</button>
            <button className="pill" onClick={() => open("Studio")}><SlidersHorizontal />Customize</button>
            <button className="pill" onClick={() => open("Memory")}><BookOpen />Memory</button>
          </div>
        </aside>
      )}
      {!panel && (problem || <UpdateNotice open={settings} />)}
      {panel === "Call" && <VoiceCall key={drawerKey} workspace={w} close={close} paused={hidden} />}
      {panel && panel !== "Call" && (
        <Drawer
          label={panel}
          close={close}
          key={drawerKey}
          back={tools.some(([name]) => name === panel) ? settings : null}
          stop={w.stop}
          swapped={!!drawer?.swapped}
        >
          {panel === "Bots & Rooms" && <Roster {...navigation} />}
          {panel === "New group" && (
            <NewGroup
              workspace={w}
              done={() => {
                close();
                setView("Chat");
              }}
            />
          )}
          {Managed && (
            <>
              <div className="tool-owner">
                <BotMark
                  appearance={w.markAppearance(w.bot)}
                  character={w.portraitFor(w.bot.id)} variant={w.variants.get(w.bot.id)}
                  botId={w.bot.id}
                  mood={w.mood}
                />
                <b>{w.bot.name}</b>
                {!w.api && (
                  <button className="badge" onClick={settings}>
                    Preview · Local only
                  </button>
                )}
              </div>
              {w.connecting ? (
                <small role="status">Connecting…</small>
              ) : !w.api && w.connectionError.toLowerCase().includes("token") ? (
                <TokenNotice settings={settings} />
              ) : (
                <Managed key={key} w={w} settings={settings} />
              )}
            </>
          )}
          {problem}
          {panel === "Settings" && (
            <Settings
              key={generation}
              workspace={w}
              theme={theme}
              setTheme={changeTheme}
              connection={connection}
              remember={remember}
              connect={connect}
            >
            <nav>
              {tools.map(([name, Icon]) => (
                <button key={name} onClick={() => open(name)}>
                  <Icon />
                  {name}
                  {name === "Approvals" && !!w.approvals.length && <small>{w.approvals.length}</small>}
                  <ChevronRight />
                </button>
              ))}
            </nav>
            </Settings>
          )}
          {panel === "Context window" && <Context workspace={w} close={close} />}
          {(panel === "Memory" || panel === "Audit log") && (
            <Online workspace={w} settings={() => open("Settings")}>
              {(api) => (panel === "Memory" ? <Memory api={api} workspace={w} /> : <Audit api={api} />)}
            </Online>
          )}
          {panel === "Approvals" && (
            <div className="stack">
              {w.approvals.length ? (
                w.approvals.map((a) => <Approval key={a.id} record={a} workspace={w} />)
              ) : (
                <small>No pending approvals.</small>
              )}
            </div>
          )}
          {(panel === "Studio" || panel === "Create New Bot" || panel === "Avatar Debug") && (
            <Studio
              key={key}
              workspace={w}
              creating={panel === "Create New Bot"}
              debugging={panel === "Avatar Debug"}
              paused={hidden}
              done={() => {
                close();
                setView("Chat");
              }}
            />
          )}
        </Drawer>
      )}
    </>
  );
}
