import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Box, Bot, Gauge, LayoutDashboard, MessageCircle, Minimize2, Plus, Shield, X } from "lucide-react";
import type { BotProfile, BotVisualMood, RalseiAppearanceConfig } from "@requena-bots/shared";
import { Avatar } from "./Avatar.js";
import { Chat, emptyThread, type Thread } from "./Chat.js";
import { Stage } from "./Stage.js";
import { Studio } from "./Studio.js";
import {
  contextLimit,
  copy,
  effectiveMood,
  fleet,
  initialTokens,
  pending,
  research,
  tokenLabel,
  updateTokens
} from "./preview.js";

const providers = { antigravity: "Antigravity", claude: "Claude", codex: "Codex" };
function Fleet({
  bots,
  bot,
  select,
  tokens,
  usage,
  close,
  studio
}: {
  bots: BotProfile[];
  bot: BotProfile;
  select: (id: string) => void;
  tokens: number;
  usage: (event: "new" | "compact") => void;
  close: () => void;
  studio: boolean;
}) {
  return (
    <aside className="fleet pane">
      <div className="panel-title">
        <Bot />
        <h2>Bot fleet</h2>
        <span className="count">{bots.length}</span>
        <button className="narrow" title="Close fleet" onClick={close}>
          <X />
        </button>
      </div>
      <div className="roster">
        {bots.map((b) => (
          <button
            key={b.id}
            className="specialist"
            onClick={() => select(b.id)}
            aria-pressed={bot.id === b.id}
            title={b.roleTitle}
          >
            <div className="portrait">
              <Avatar appearance={b.appearance} />
              <i />
            </div>
            <div>
              <b>{b.name}</b>
              <div className="badges">
                <span className={b.provider}>{providers[b.provider]}</span>
                <span>
                  <Shield />
                  {b.securityZoneId}
                </span>
              </div>
            </div>
          </button>
        ))}
      </div>
      {studio ? (
        <p className="note">
          Select a bot to customize its appearance. Changes stay in this preview until reload.
        </p>
      ) : (
        <section className="context">
          <h3>
            <Gauge />
            Context window
          </h3>
          <div className="usage">
            <b>
              {tokenLabel(tokens)} <span>/ {tokenLabel(contextLimit)}</span>
            </b>
            <small>{Math.round((tokens / contextLimit) * 100)}%</small>
          </div>
          <div
            className="meter"
            role="meter"
            aria-label="Context tokens"
            aria-valuenow={tokens}
            aria-valuemax={contextLimit}
            aria-valuemin={0}
          >
            <div style={{ width: (tokens / contextLimit) * 100 + "%" }} />
          </div>
          <div className="tools">
            <button disabled={!tokens} onClick={() => usage("compact")}>
              <Minimize2 />
              Compact
            </button>
            <button onClick={() => usage("new")}>
              <Plus />
              New session
            </button>
          </div>
        </section>
      )}
    </aside>
  );
}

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

function Drawer({ children, close, label }: { children: ReactNode; close: () => void; label: string }) {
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
      {children}
    </dialog>
  );
}

export function App() {
  const [studio, setStudio] = useState(false);
  const [selected, select] = useState(research.id);
  const [looks, customize] = useState<Record<string, RalseiAppearanceConfig>>({});
  const [mood, onMood] = useState<BotVisualMood>("idle");
  const [thread, update] = useState(emptyThread(true));
  const [tokens, setTokens] = useState(initialTokens);
  const [drawer, open] = useState<"fleet" | "chat" | null>(null);
  const [chatVisible, showChat] = useState(true);
  const mobile = useScreen("(max-width: 760px), (max-height: 510px) and (pointer: coarse)");
  const narrow = useScreen("(max-width: 1080px)") || mobile;
  const hidden = useSyncExternalStore(subscribeVisibility, () => document.hidden);
  const fleetDrawer = drawer === "fleet" && narrow;
  const chatDrawer = drawer === "chat" && mobile;
  const bots = fleet.map((b) => ({ ...b, appearance: looks[b.id] ?? b.appearance }));
  const bot = bots.find((b) => b.id === selected) ?? research;
  const chatOpen = mobile ? drawer === "chat" : chatVisible && !studio;
  function switchTo(id: string) {
    select(id);
    if (drawer === "fleet") open(null);
    onMood("idle");
  }
  function view(next: boolean) {
    setStudio(next);
    open(null);
  }
  function usage(event: number | "compact" | "new") {
    setTokens((count) => updateTokens(count, event));
    if (event === "new") {
      update(emptyThread());
      onMood("idle");
      showChat(true);
      open(mobile ? "chat" : null);
    }
  }
  function editThread(next: Thread) {
    if (next.decision !== thread.decision) {
      select(copy.id);
      onMood(pending(next.decision) ? "waiting_approval" : next.decision === "deny" ? "idle" : "happy");
    } else if (next.turns.length > thread.turns.length) {
      select(next.turns.at(-1)?.author?.id ?? bot.id);
      onMood("happy");
    }
    update(next);
  }
  function toggleChat() {
    if (mobile) open(chatOpen ? null : "chat");
    else showChat(!chatVisible);
  }
  const roster = (
    <Fleet
      bots={bots}
      bot={bot}
      select={switchTo}
      tokens={tokens}
      usage={usage}
      close={() => open(null)}
      studio={studio}
    />
  );
  const chat = (
    <Chat
      bot={bot}
      bots={bots}
      thread={thread}
      update={editThread}
      onUsage={usage}
      onClose={toggleChat}
      select={switchTo}
    />
  );
  const tabs = (
    <>
      <button aria-pressed={!studio} onClick={() => view(false)}>
        <LayoutDashboard />
        Workspace
      </button>
      <button aria-pressed={studio} onClick={() => view(true)}>
        <Box />
        3D Studio
      </button>
    </>
  );
  return (
    <>
      <header>
        <div className="brand">
          <img src="/mark.svg" alt="" />
          Requena Bots
        </div>
        {!mobile && <nav className="segment">{tabs}</nav>}
        <div className="preview">
          <i />
          Local preview
        </div>
        {narrow && !mobile && (
          <button className="show-fleet" onClick={() => open("fleet")}>
            <Bot />
            Fleet
          </button>
        )}
      </header>
      <main className={studio ? "editing" : ""}>
        {!narrow && roster}
        <Stage
          bot={bot}
          mood={effectiveMood(mood, bot.id, studio, thread)}
          paused={hidden || fleetDrawer || chatDrawer}
          onMood={onMood}
          studio={studio}
          onChat={toggleChat}
          chatOpen={chatOpen}
        />
        {studio ? (
          <Studio
            mood={mood}
            onMood={onMood}
            appearance={bot.appearance}
            change={(patch) => customize({ ...looks, [bot.id]: { ...bot.appearance, ...patch } })}
            restore={() => {
              customize({
                ...looks,
                [bot.id]: fleet.find((b) => b.id === bot.id)?.appearance ?? research.appearance
              });
              onMood("idle");
            }}
          />
        ) : (
          !mobile && chatVisible && chat
        )}
        {!studio && !chatVisible && !mobile && (
          <button className="reopen" title="Open team chat" onClick={toggleChat}>
            <MessageCircle />
          </button>
        )}
      </main>
      {mobile && (
        <nav className="bottom">
          {tabs}
          <button onClick={() => open("fleet")}>
            <Bot />
            Fleet
          </button>
          <button onClick={() => open("chat")}>
            <MessageCircle />
            Chat
          </button>
        </nav>
      )}
      {fleetDrawer && (
        <Drawer label="Bot fleet" close={() => open(null)}>
          {roster}
        </Drawer>
      )}
      {chatDrawer && (
        <Drawer label="Team chat" close={() => open(null)}>
          {chat}
        </Drawer>
      )}
    </>
  );
}
