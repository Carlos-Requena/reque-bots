import { Quota } from "./ChatControls.js";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  BookOpen,
  UserRound,
  ChevronRight,
  ChevronLeft,
  PanelsTopLeft,
  Plug,
  LibraryBig,
  Radar,
  Square,
  LayoutGrid,
  ClipboardList,
  Gauge,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings as Gear,
  ShieldCheck,
  Sun,
  X
} from "lucide-react";
import { BotMark } from "./Avatar.js";
import { Approval, Chat, type Panel } from "./Chat.js";
import { Audit, Context, Memory, Online, Settings } from "./Inspectors.js";
import { Faces, NewGroup } from "./Groups.js";
import { Computer, Proactivity } from "./Computer.js";
import { Plugins } from "./Plugins.js";
import { Library } from "./Library.js";
import { Pages } from "./Pages.js";
import { TokenNotice } from "./Controls.js";
import { Studio } from "./Studio.js";
import { VoiceCall } from "./VoiceCall.js";
import { readConnection, readTheme, resolveTheme, saveConnection, type Theme } from "./preferences.js";
import { useWorkspace, type Workspace } from "./useWorkspace.js";
import { tokenPrompt, type Connection } from "./daemonClient.js";

const management = [
  ["Computer", Monitor, Computer],
  ["Plugins & Security", Plug, Plugins],
  ["Skills & Routines", LibraryBig, Library],
  ["Pages", PanelsTopLeft, Pages],
  ["Proactivity", Radar, Proactivity]
] as const;

const tools = [
  ...management,
  ["Studio", UserRound],
  ["Context window", Gauge],
  ["Memory", BookOpen],
  ["Approvals", ShieldCheck],
  ["Audit log", ClipboardList],
  ["Settings", Gear]
] as const;

function useScreen(query: string) {
  const match = window.matchMedia(query);
  return useSyncExternalStore(
    (callback) => {
      match.addEventListener("change", callback);
      return () => match.removeEventListener("change", callback);
    },
    () => match.matches
  );
}

function subscribeVisibility(callback: () => void) {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

function Drawer({
  label,
  close,
  children,
  back,
  stop
}: {
  label: string;
  close: () => void;
  children: ReactNode;
  back: (() => void) | null;
  stop: Workspace["stop"];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      tabIndex={-1}
      ref={ref}
      aria-label={label}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="sheet">
        <div className="row sheet-head">
          {back && (
            <button className="icon" title="Back to tools" onClick={back}>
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
          <button className="icon" title="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function Sidebar({
  workspace: w,
  mobile,
  open,
  enter,
  theme,
  changeTheme
}: {
  workspace: Workspace;
  mobile: boolean;
  open: (panel: Panel) => void;
  enter: () => void;
  theme: Theme;
  changeTheme: (value: Theme) => void;
}) {
  const [width, resize] = useState(310);
  const [search, showSearch] = useState(false);
  const [query, filter] = useState("");
  const themeIcon = { System: <Monitor />, Dark: <Moon />, Light: <Sun /> };
  const next = { System: "Light", Light: "Dark", Dark: "System" } as const;
  const pinned = mobile ? 2 : 3;
  const items = w.bots.filter((b) =>
    (b.name + " " + b.roleTitle).toLowerCase().includes(query.toLowerCase())
  );
  function adjust(n: number) {
    resize(Math.min(460, Math.max(252, n)));
  }
  function entry(b: Workspace["bot"], tile: boolean) {
    const active = b.id === w.selected && !w.session?.isGroupChat;
    return (
      <button
        key={b.id}
        className={tile ? "tile" : "contact"}
        aria-pressed={!mobile && active}
        disabled={w.busy && !active}
        onClick={async () => {
          if (active) {
            enter();
            return;
          }
          if (await w.select(b.id)) enter();
        }}
      >
        <BotMark
          appearance={w.markAppearance(b)}
          character={w.portraitFor(b.id)} variant={w.variants.get(b.id)}
          botId={b.id}
          mood={
            b.id === w.selected
              ? w.mood
              : w.approvals.some((a) => a.botId === b.id)
                ? "waiting_approval"
                : "idle"
          }
        />
        <span>
          <b>{b.name}</b>
          {!tile && <small>{w.snippet(b)}</small>}
        </span>
      </button>
    );
  }
  return (
    <aside className="sidebar" style={mobile ? undefined : { width }}>
      <div className="bar">
        <button className="new" onClick={() => open("Create New Bot")}>
          <Plus /> New Bot
        </button>
        <button className="icon" title={"Theme · " + theme} onClick={() => changeTheme(next[theme])}>
          {themeIcon[theme]}
        </button>
        <button
          className="icon"
          title="Search bots"
          aria-pressed={search}
          onClick={() => {
            showSearch(!search);
            filter("");
          }}
        >
          <Search />
        </button>
        <button className="icon" title="Settings" onClick={() => open("Settings")}>
          <Gear />
        </button>
      </div>
      {search && (
        <input
          autoFocus
          type="search"
          value={query}
          aria-label="Search bots"
          placeholder="Search bots"
          onChange={(e) => filter(e.target.value)}
        />
      )}
      <div className="roster">
        {!query && <div className="pins">{items.slice(0, pinned).map((b) => entry(b, true))}</div>}
        {items.slice(query ? 0 : pinned).map((b) => entry(b, false))}
        {!items.length && <small>No bots found.</small>}
        <div className="row roster-title">
          <h3>Group chats</h3>
          <button disabled={w.busy} onClick={() => open("New group")}>
            <Plus />
            New group
          </button>
        </div>
        {w.sessions
          .filter((s) => s.isGroupChat && s.title.toLowerCase().includes(query.toLowerCase()))
          .map((s) => {
            const active = w.session?.id === s.id;
            return (
              <button
                key={s.id}
                className="contact"
                aria-pressed={active && !mobile}
                disabled={w.busy && !active}
                onClick={async () => {
                  if (active || (await w.select(s.botIds[0] ?? w.selected, s))) enter();
                }}
              >
                <Faces workspace={w} ids={s.botIds} />
                <span>
                  <b>{s.title}</b>
                  <small>
                    {(active ? w.current?.messages.at(-1)?.content : w.snippets.get(s.id)) ??
                      s.botIds.map((id) => w.bots.find((b) => b.id === id)?.name ?? id).join(", ")}
                  </small>
                </span>
              </button>
            );
          })}
        {!query && (
          <div className="workspace-nav">
            <div className="row roster-title">
              <h3>Workspace</h3>
              <button onClick={() => open("Tools")}>
                <LayoutGrid />
                All tools
              </button>
            </div>
            {management.map(([name, Icon]) => (
              <button key={name} onClick={() => open(name)}>
                <Icon />
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      {mobile && w.stop && (
        <div className="row">
          <button className="pill" onClick={enter}>
            Return to chat
          </button>
          <button className="stop" onClick={w.stop}>
            <Square />
            Stop
          </button>
        </div>
      )}
      <footer>
        <Quota key={JSON.stringify([w.bot.id, w.bot.provider, w.bot.providerEndpointId])} w={w} />
        <button className="account" onClick={() => open("Settings")}>
          <span>O</span>Owner
        </button>
        <button
          className="connection"
          title={w.connectionError || "Connection settings"}
          onClick={() => open("Settings")}
        >
          <i className={w.api && !w.connectionError ? "online" : ""} />
          {w.connecting ? "Connecting" : !w.api ? "Preview" : w.connectionError ? "Offline" : "Live"}
        </button>
      </footer>
      {!mobile && (
        <div
          className="resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Sidebar width"
          tabIndex={0}
          aria-valuenow={width}
          aria-valuemin={252}
          aria-valuemax={460}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") adjust(width + 12);
            if (e.key === "ArrowLeft") adjust(width - 12);
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) adjust(e.clientX);
          }}
        />
      )}
    </aside>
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

function Companion({ workspace, paused }: { workspace: Workspace; paused: boolean }) {
  const [id] = useState(workspace.selected);
  const w = forBot(workspace, id);
  return <Studio workspace={w} creating={false} paused={paused} />;
}

export function App() {
  const [theme, setTheme] = useState(() => readTheme(localStorage));
  const [connection, setConnection] = useState(() => readConnection(localStorage));
  const [remember, rememberToken] = useState(!!connection.token);
  const [drawer, setDrawer] = useState<{ panel: Panel; botId: string } | null>(null);
  const panel = drawer?.panel ?? null;
  const [studio, showStudio] = useState(true);
  const [chat, enter] = useState(false);
  const [generation, advance] = useState(0);
  const mobile = useScreen("(max-width: 760px), (max-height: 510px) and (max-width: 1000px)");
  const narrow = !useScreen("(min-width: 1180px)");
  const dark = useScreen("(prefers-color-scheme: dark)");
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const live = useWorkspace(connection, panel === "Approvals");
  const w = forBot(live, drawer?.botId);
  const activeTheme = resolveTheme(theme, dark);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = activeTheme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", activeTheme === "Dark" ? "#111113" : "#ffffff");
  }, [activeTheme]);
  function changeTheme(value: Theme) {
    localStorage.setItem("requena.theme", value);
    setTheme(value);
  }
  function connect(value: Connection, remember: boolean) {
    saveConnection(localStorage, value, remember);
    rememberToken(remember);
    advance((n) => n + 1);
    setConnection(value);
  }
  function close() {
    setDrawer(null);
    w.setError("");
  }
  function open(next: Panel) {
    w.setError("");
    if (next === "Studio" && !narrow) {
      showStudio(panel !== null || !studio);
      setDrawer(null);
    } else setDrawer({ panel: next, botId: w.selected });
  }
  const Managed = management.find(([name]) => name === panel)?.[2];
  const settings = () => open("Settings");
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
  const key = generation + ":" + (live.api ? "live" : "preview");
  const companionId = live.session?.isGroupChat ? "group:" + live.session.id : "bot:" + live.selected;
  return (
    <>
      {(!mobile || !chat) && (
        <Sidebar
          workspace={live}
          mobile={mobile}
          enter={() => enter(true)}
          open={open}
          theme={theme}
          changeTheme={changeTheme}
        />
      )}
      {w.connecting ? (
        (!mobile || chat) && (
          <main className="empty" role="status">
            Connecting…
          </main>
        )
      ) : (
        <Chat
          key={generation}
          visible={!mobile || chat}
          covered={panel !== null}
          workspace={live}
          mobile={mobile}
          studio={studio && !narrow}
          open={open}
          back={() => enter(false)}
          domain={new URL(connection.url).host}
        />
      )}
      {studio && !narrow && panel !== "Studio" && (
        <aside className="companion">
          <div className="row">
            <h2>Companion</h2>
            <button title="Close Studio" className="icon" onClick={() => showStudio(false)}>
              <X />
            </button>
          </div>
          <Companion key={key + ":" + companionId} workspace={live} paused={hidden || panel !== null} />
        </aside>
      )}
      {!panel && problem}
      {panel === "Call" && <VoiceCall workspace={w} close={close} paused={hidden} />}
      {panel && panel !== "Call" && (
        <Drawer
          label={panel}
          close={close}
          key={panel}
          back={Managed ? () => open("Tools") : null}
          stop={w.stop}
        >
          {panel === "New group" && (
            <NewGroup
              workspace={w}
              done={() => {
                close();
                enter(true);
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
          {panel === "Tools" && (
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
          )}
          {panel === "Settings" && (
            <Settings
              key={generation}
              workspace={w}
              theme={theme}
              setTheme={changeTheme}
              connection={connection}
              remember={remember}
              connect={connect}
            />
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
          {(panel === "Studio" || panel === "Create New Bot") && (
            <Studio
              key={key}
              workspace={w}
              creating={panel === "Create New Bot"}
              paused={hidden}
              done={() => {
                close();
                enter(true);
              }}
            />
          )}
        </Drawer>
      )}
    </>
  );
}
