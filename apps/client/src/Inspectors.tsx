import { useEffect, useState, type ReactNode } from "react";
import { Check, Download, RefreshCw } from "lucide-react";
import {
  BotMemoryCategorySchema,
  type BotMemoryCategory,
  type ReviewKnowledgeRequest
} from "@requena-bots/shared";
import { daemonOrigin, type Connection, type Daemon } from "./daemonClient.js";
import { themes, type Theme } from "./preferences.js";
import { describe, providers, type Workspace } from "./useWorkspace.js";
import { ShortcutCard } from "./ShortcutCard.js";
import { DeviceJoin, DeviceManager } from "./Pairing.js";
import { Plugins } from "./Plugins.js";
import { Providers, Routing } from "./Providers.js";
import { SchedulerStatus, Tabs } from "./Controls.js";
import { tokenLabel } from "./preview.js";

export interface SettingsProps {
  children?: ReactNode;
  workspace: Workspace;
  connection: Connection;
  remember: boolean;
  connect: (value: Connection, remember: boolean) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

export function Settings({ workspace: w, connection, remember, connect, theme, setTheme, children }: SettingsProps) {
  const tabs = ["General", "Plugins", "Providers", "Fallback"] as const;
  const [tab, select] = useState<(typeof tabs)[number]>("General");
  const props = { w, settings: () => select("General") };
  const [url, setUrl] = useState(connection.url);
  const [token, setToken] = useState(connection.paired ? "" : connection.token);
  const [save, setSave] = useState(remember);
  const [error, setError] = useState("");
  return (
    <div className="stack connection-settings">
      <Tabs active={tab} items={tabs} select={select} />
      {tab !== "General" && w.connecting ? (
        <small role="status">Connecting…</small>
      ) : tab === "Plugins" ? (
        <Plugins {...props} />
      ) : tab === "Providers" ? (
        <Providers {...props} />
      ) : tab === "Fallback" ? (
        <Routing {...props} />
      ) : (
        <>
          {!w.connecting &&
            (w.api?.localOwner ? (
              <DeviceManager api={w.api} />
            ) : (
              <DeviceJoin connection={connection} connect={connect} />
            ))}
          {!w.connecting && <ShortcutCard api={w.api} url={w.connected?.url ?? connection.url} />}
          <details className="advanced">
            <summary>Advanced</summary>
            {children}
            {w.api && <SchedulerStatus scheduler={w.scheduler} />}
          </details>
          <h3>Appearance</h3>
          <div className="segment">
            {themes.map((t) => (
              <button key={t} aria-pressed={t === theme} onClick={() => setTheme(t)}>
                {t}
              </button>
            ))}
          </div>
          {!connection.paired && (
            <form
              className="stack"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                try {
                  setError("");
                  connect({ url: daemonOrigin(url.trim()), token: token.trim() }, save);
                } catch (failure) {
                  setError(describe(failure));
                }
              }}
            >
              <label>
                Daemon URL
                <input
                  type="url"
                  required
                  autoCapitalize="none"
                  spellCheck={false}
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setToken("");
                    setSave(false);
                  }}
                />
              </label>
              <label>
                Bearer token
                <input
                  type="password"
                  autoComplete="off"
                  placeholder="Optional"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
              </label>
              <label className="switch">
                Remember token on this device
                <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
              </label>
              <small>
                The URL is saved locally. Remembered tokens are stored in plain text in this browser. Use your
                daemon’s HTTPS address over Tailscale on iPhone.
              </small>
              {(error || w.connectionError) && <p role="alert">{error || w.connectionError}</p>}
              <button className="primary" disabled={w.connecting || w.deciding}>
                <RefreshCw />
                {w.connecting
                  ? "Connecting…"
                  : url === connection.url && token === connection.token && save === remember
                    ? "Retry connection"
                    : "Save and connect"}
              </button>
            </form>
          )}
          {connection.paired && w.connectionError && (
            <>
              <p role="alert">{w.connectionError}</p>
              <button
                type="button"
                className="primary"
                disabled={w.connecting || w.deciding}
                onClick={() => connect({ ...connection }, false)}
              >
                <RefreshCw /> Retry connection
              </button>
            </>
          )}
          <h3>Local subscriptions</h3>
          {w.providers.map((p) => (
            <div key={p.provider} className="item">
              <div className="row">
                <b>{providers[p.provider]}</b>
                <span>{p.available ? "Ready" : "Unavailable"}</span>
              </div>
              <small>{p.detail}</small>
            </div>
          ))}
          {!w.api && <small>Connect to view provider health. Preview messages stay on this device.</small>}
        </>
      )}
    </div>
  );
}

function useResource<T>(load: () => Promise<T>, source: Daemon, botId?: string) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void load()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((failure: unknown) => {
        if (active) setError(describe(failure));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [source, botId, version]);
  async function change(action: () => Promise<unknown>) {
    if (loading) return;
    setLoading(true);
    try {
      await action();
      refresh((n) => n + 1);
    } catch (failure) {
      setError(describe(failure));
      setLoading(false);
    }
  }
  return {
    data,
    loading,
    change,
    feedback: (
      <>
        {loading && <small role="status">Loading…</small>}
        {error && (
          <div role="alert">
            {error}{" "}
            <button className="pill" onClick={() => refresh((n) => n + 1)}>
              Retry
            </button>
          </div>
        )}
      </>
    )
  };
}

export function Memory({ api, workspace: w }: { api: Daemon; workspace: Workspace }) {
  const { data, loading, change, feedback } = useResource(() => api.memory(w.bot.id), api, w.bot.id);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [category, setCategory] = useState<BotMemoryCategory>("preference");
  const [content, setContent] = useState("");
  const [tab, setTab] = useState("About you");
  const pending = data?.knowledge.filter((k) => k.status === "pending_review") ?? [];
  function review(id: string, status: ReviewKnowledgeRequest["status"]) {
    void change(() => api.review(id, status));
  }
  return (
    <div className="stack">
      <div className="segment">
        {["About you", "Bot", "Knowledge"].map((t) => (
          <button key={t} onClick={() => setTab(t)} aria-pressed={tab === t}>
            {t}
          </button>
        ))}
      </div>
      {feedback}
      {tab === "About you" && (
        <>
          <h3>Level 1 · Shared across bots</h3>
          {data?.account.map((fact) => (
            <button
              key={fact.key}
              className="item"
              onClick={() => {
                setKey(fact.key);
                setValue(fact.value);
              }}
            >
              <b>{fact.key}</b>
              <p>{fact.value}</p>
            </button>
          ))}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void change(async () => {
                await api.putFact(key, value);
                setKey("");
                setValue("");
              });
            }}
          >
            <label>
              Fact name
              <input
                required
                value={key}
                placeholder="Time zone"
                maxLength={128}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <label>
              Value
              <textarea
                required
                value={value}
                placeholder="Europe/Madrid"
                maxLength={4000}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            <button className="primary" disabled={loading || !key.trim() || !value.trim()}>
              Save fact
            </button>
          </form>
        </>
      )}
      {tab === "Bot" && (
        <>
          <h3>Level 2 · {w.bot.name}</h3>
          {data?.bots.map((m) => (
            <div key={m.id} className="item">
              <small>{m.category.replace("_", " ")}</small>
              <p>{m.content}</p>
            </div>
          ))}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void change(async () => {
                await api.addMemory(w.bot.id, category, content);
                setContent("");
              });
            }}
          >
            <label>
              Category
              <select
                value={category}
                onChange={(e) => setCategory(BotMemoryCategorySchema.parse(e.target.value))}
              >
                {BotMemoryCategorySchema.options.map((c) => (
                  <option key={c} value={c}>
                    {c.replace("_", " ")}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Memory
              <textarea
                required
                maxLength={4000}
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </label>
            <button className="primary" disabled={loading || !content.trim()}>
              Add memory
            </button>
          </form>
        </>
      )}
      {tab === "Knowledge" && (
        <>
          <h3>Level 3 · To review</h3>
          {data && !pending.length && <small>No pending proposals.</small>}
          {pending.map((k) => (
            <article key={k.id} className="item stack">
              <small>
                {k.proposedBy} · {k.botId}
              </small>
              <p>{k.content}</p>
              <div className="row">
                <button className="primary" disabled={loading} onClick={() => review(k.id, "approved")}>
                  Approve
                </button>
                <button className="pill" disabled={loading} onClick={() => review(k.id, "rejected")}>
                  Reject
                </button>
              </div>
            </article>
          ))}
          <h3>Reviewed</h3>
          {data?.knowledge
            .filter((k) => k.status !== "pending_review")
            .map((k) => (
              <div className="item" key={k.id}>
                <small>
                  {k.status} · {k.botId}
                </small>
                <p>{k.content}</p>
              </div>
            ))}
        </>
      )}
    </div>
  );
}

export function Audit({ api }: { api: Daemon }) {
  const { data, loading, feedback, change } = useResource(api.audit, api);
  async function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await api.csv());
    link.download = "requena-audit.csv";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  return (
    <div className="stack">
      <button className="primary" disabled={loading} onClick={() => change(download)}>
        <Download />
        Export CSV
      </button>
      {feedback}
      {data?.length === 0 && <small>No events yet.</small>}
      {data
        ?.slice()
        .reverse()
        .map((event) => (
          <details key={event.id} className="item">
            <summary>
              <small>
                {new Date(event.timestampIso).toLocaleString()} · {event.eventType.replaceAll("_", " ")}
              </small>
              <p>{event.summary}</p>
            </summary>
            {Object.entries(event.correlation).map(([key, value]) => (
              <p key={key}>
                <small>{key}</small> {value}
              </p>
            ))}
          </details>
        ))}
    </div>
  );
}

export function Context({ workspace: w, close }: { workspace: Workspace; close: () => void }) {
  const { session, bot } = w;
  const limit = bot.compaction.autoCompactAtTokens;
  const count = session?.activeTokens ?? 0;
  const [confirm, ask] = useState(false);
  async function apply(action: "new" | "reset" | "compact") {
    if (await w.context(action)) close();
  }
  return (
    <div className="stack">
      <div className="row">
        <b>
          {count.toLocaleString()} / {tokenLabel(limit)}
        </b>
        <small>{session?.compactionCount ?? 0} compactions</small>
      </div>
      <meter value={count} max={limit} aria-label="Active context" />
      <small>
        Auto-compaction starts at {limit.toLocaleString()} tokens. Reset clears active context and keeps the
        transcript and memories.
      </small>
      {session?.compactedSummary && (
        <details>
          <summary>Current summary</summary>
          <p>{session.compactedSummary}</p>
        </details>
      )}
      <div className="row wrap">
        <button className="pill" disabled={w.busy || !count} onClick={() => apply("compact")}>
          Compact
        </button>
        <button
          className="pill"
          disabled={w.busy || !count}
          onClick={() => (confirm ? apply("reset") : ask(true))}
        >
          {confirm ? "Confirm reset" : "Reset context"}
        </button>
      </div>
      <button className="primary" disabled={w.busy} onClick={() => apply("new")}>
        New session
      </button>
      <h3>Sessions</h3>
      {w.sessions
        .filter((s) => s.botIds.includes(bot.id))
        .map((s) => (
          <button
            key={s.id}
            className="row item"
            disabled={w.busy}
            onClick={async () => {
              if (await w.select(bot.id, s)) close();
            }}
          >
            <span>
              {s.title}
              <small>
                {new Date(s.updatedAtIso).toLocaleString()} · {tokenLabel(s.activeTokens)} tokens
              </small>
            </span>
            {s.id === session?.id && <Check />}
          </button>
        ))}
    </div>
  );
}

export function Online({
  workspace: w,
  children,
  settings
}: {
  workspace: Workspace;
  children: (api: Daemon) => ReactNode;
  settings: () => void;
}) {
  return w.api ? (
    children(w.api)
  ) : (
    <div className="stack">
      <p>Connect to your daemon to view this data.</p>
      <button className="primary" onClick={settings}>
        Open settings
      </button>
    </div>
  );
}
