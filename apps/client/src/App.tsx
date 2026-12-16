import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  BookOpen,
  Box,
  ChevronRight,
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
import { Studio } from "./Studio.js";
import { readConnection, readTheme, resolveTheme, saveConnection, type Theme } from "./preferences.js";
import { useWorkspace, type Workspace } from "./useWorkspace.js";
import type { Connection } from "./daemonClient.js";

const tools = [
  ["3D Studio", Box],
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

function Drawer({ label, close, children }: { label: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="sheet">
        <div className="row sheet-head">
          <h2>{label}</h2>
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
    return (
      <button
        key={b.id}
        className={tile ? "tile" : "contact"}
        aria-pressed={!mobile && b.id === w.selected}
        disabled={w.busy && b.id !== w.selected}
        onClick={async () => {
          if (b.id === w.selected) {
            enter();
            return;
          }
          if (await w.select(b.id)) enter();
        }}
      >
        <BotMark
          appearance={b.appearance}
          variant={w.variants.get(b.id)}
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
      </div>
      <footer>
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

export function App() {
  const [theme, setTheme] = useState(() => readTheme(localStorage));
  const [connection, setConnection] = useState(() => readConnection(localStorage));
  const [remember, rememberToken] = useState(!!connection.token);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [studio, showStudio] = useState(true);
  const [chat, enter] = useState(false);
  const [generation, advance] = useState(0);
  const mobile = useScreen("(max-width: 760px), (max-height: 510px) and (max-width: 1000px)");
  const narrow = !useScreen("(min-width: 1180px)");
  const dark = useScreen("(prefers-color-scheme: dark)");
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const w = useWorkspace(connection, panel === "Approvals");
  const activeTheme = resolveTheme(theme, dark);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = activeTheme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", activeTheme === "Dark" ? "#1c1c1e" : "#ffffff");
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
    setPanel(null);
    w.setError("");
  }
  function open(next: Panel) {
    w.setError("");
    if (next === "3D Studio" && !narrow) {
      showStudio(panel !== null || !studio);
      setPanel(null);
    } else setPanel(next);
  }
  const problem = w.error && (
    <div className="banner" role="alert">
      {w.error}
      <button className="icon" title="Dismiss" onClick={() => w.setError("")}>
        <X />
      </button>
    </div>
  );
  const key = generation + ":" + w.bot.id + ":" + w.bot.provider + ":" + (w.api ? "live" : "preview");
  return (
    <>
      {(!mobile || !chat) && (
        <Sidebar
          workspace={w}
          mobile={mobile}
          enter={() => enter(true)}
          open={open}
          theme={theme}
          changeTheme={changeTheme}
        />
      )}
      {(!mobile || chat) &&
        (w.connecting ? (
          <main className="empty" role="status">
            Connecting…
          </main>
        ) : (
          <Chat
            key={generation}
            workspace={w}
            mobile={mobile}
            studio={studio && !narrow}
            open={open}
            back={() => enter(false)}
            domain={new URL(connection.url).host}
          />
        ))}
      {studio && !narrow && panel !== "3D Studio" && (
        <aside className="companion">
          <div className="row">
            <h2>3D Companion</h2>
            <button title="Close Studio" className="icon" onClick={() => showStudio(false)}>
              <X />
            </button>
          </div>
          <Studio key={key} workspace={w} creating={false} paused={hidden || panel !== null} />
        </aside>
      )}
      {!panel && problem}
      {panel && (
        <Drawer label={panel} close={close} key={panel}>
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
          {(panel === "3D Studio" || panel === "Create New Bot") && (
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
