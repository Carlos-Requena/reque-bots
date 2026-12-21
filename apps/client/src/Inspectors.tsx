import { useEffect, useState, type ReactNode } from "react";
import { Check, Download, RefreshCw } from "lucide-react";
import {
  BotMemoryCategorySchema,
  MemoryLayerSchema,
  type DistillMemoryResult,
  type MemoryLayer,
  type MemorySearchResult,
  type BotMemoryCategory,
  type ReviewKnowledgeRequest
} from "@requena-bots/shared";
import { daemonOrigin, type Connection, type Daemon } from "./daemonClient.js";
import { themes, type Theme } from "./preferences.js";
import { describe, providers, type Workspace } from "./useWorkspace.js";
import { BotMark } from "./Avatar.js";
import { ShortcutCard } from "./ShortcutCard.js";
import { UpdatesCard } from "./UpdatesCard.js";
import { DeviceJoin, DeviceManager } from "./Pairing.js";
import { Plugins } from "./Plugins.js";
import { Providers, Routing } from "./Providers.js";
import { Automations } from "./Automations.js";
import { SchedulerStatus, Tabs, useResource, Confirm, Editor, text } from "./Controls.js";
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
  const tabs = ["General", "Plugins", "Automations", "Memory", "Providers", "Fallback"] as const;
  const [tab, select] = useState<(typeof tabs)[number]>("General");
  const props = { w, settings: () => select("General") };
  const [url, setUrl] = useState(connection.url);
  const [token, setToken] = useState(connection.paired ? "" : connection.token);
  const [save, setSave] = useState(remember);
  const [error, setError] = useState("");
  const content = (
    <div className="stack settings-content">
      {tab !== "General" && w.connecting ? (
        <small role="status">Connecting…</small>
      ) : tab === "Automations" ? (
        <Automations {...props} />
      ) : tab === "Memory" ? (
        <Online workspace={w} settings={props.settings}>
          {(api) => <Memory api={api} workspace={w} />}
        </Online>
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
          <UpdatesCard />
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
  return (
    <div className="stack connection-settings">
      <Tabs active={tab} items={tabs} select={select} />
      {content}
    </div>
  );
}

const layers = { long_term: "Long-term", daily: "Daily" };

function LayerSelect({ value }: { value: MemoryLayer }) {
  return <label>Layer<select name="layer" defaultValue={value}>
    {MemoryLayerSchema.options.map((item) => <option key={item} value={item}>{layers[item]}</option>)}
  </select></label>;
}

function MemorySearch({ api, layer, version }: {
  api: Daemon; layer: MemoryLayer | undefined; version: number;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MemorySearchResult[]>();
  const [error, fail] = useState("");
  const q = query.trim();
  useEffect(() => {
    fail("");
    setResults(undefined);
    if (!q) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api.searchMemory(q, undefined, layer).then((items) => {
        if (active) setResults(items);
      }).catch((failure: unknown) => {
        if (active) fail(describe(failure));
      });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, api, layer, version]);
  return <>
    <input type="search" aria-label="Search memory" placeholder="Search memory" maxLength={500}
      value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
    {q && <section className="stack" aria-label="Memory matches">
      {error ? <small role="alert">{error}</small> :
        <small role="status">{results ? results.length + " matches" : "Searching…"}</small>}
      {results?.map((item) => <article key={JSON.stringify([item.scope, item.botId, item.id])} className="item">
        <small>{item.scope === "account" ? "About you · " + item.key :
          item.botId + " · " + layers[item.layer ?? "long_term"]}</small>
        <p>{item.snippet}</p>
      </article>)}
    </section>}
  </>;
}

export function Memory({ api, workspace: w }: { api: Daemon; workspace: Workspace }) {
  const { data, loading, change, feedback, version, reload } = useResource(async () => {
    const [memory, proposals] = await Promise.all([api.memory(w.bot.id), api.memoryProposals().catch(() => null)]);
    return { ...memory, proposals: proposals?.filter((p) => p.status === "pending") };
  }, api, w.bot.id);
  const [filter, setFilter] = useState<"All" | "Long-term" | "Daily">("All");
  const layer = filter === "All" ? undefined : filter === "Daily" ? "daily" : "long_term";
  const [report, setReport] = useState<DistillMemoryResult>();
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
      <MemorySearch api={api} layer={tab === "Bot" ? layer : undefined} version={version} />
      {feedback}
      {data && !data.proposals && <div className="row">
        <small role="alert">Memory proposals unavailable.</small>
        <button className="pill" onClick={reload} disabled={loading}>Retry</button>
      </div>}
      {!!data?.proposals?.length && <section className="stack">
        <h3>Memory proposals</h3>
        {data.proposals.map((proposal) => <article key={proposal.id} className="widget stack">
          <small>{proposal.scope === "account" ? "About you · " + proposal.key :
            proposal.botId + " · " + layers[proposal.layer]}</small>
          <p>{proposal.content}</p>
          <div className="actions">
            <button className="primary" disabled={loading}
              onClick={() => change(() => api.acceptMemoryProposal(proposal.id))}>Save</button>
            <button className="pill" disabled={loading}
              onClick={() => change(() => api.dismissMemoryProposal(proposal.id))}>Dismiss</button>
          </div>
        </article>)}
      </section>}
      <article className="widget stack evening">
        <div className="actions">
          <BotMark appearance={w.bot.appearance} character="azusa-sleepy" />
          <div><h3>Evening check-in</h3><small>Move {w.bot.name}’s daily notes into long-term memory.</small></div>
        </div>
        <button className="pill" disabled={loading} onClick={() => change(async () => {
          setReport(undefined);
          setReport(await api.distillMemory({ botId: w.bot.id, mode: "commit" }));
          void w.refreshToday();
        })}>Distill daily notes</button>
        {report && <div role="status"><b>Notes distilled · {report.distilledDailyCount}</b><p>{report.summary}</p></div>}
      </article>
      <div className="segment">
        {["About you", "Bot", "Knowledge"].map((t) => (
          <button key={t} onClick={() => setTab(t)} aria-pressed={tab === t}>
            {t}
          </button>
        ))}
      </div>
      {tab === "About you" && (
        <>
          <h3>Level 1 · Shared across bots</h3>
          {data?.account.map((fact) => (
            <article key={fact.key} className="item stack">
            <button className="fact"
              onClick={() => {
                setKey(fact.key);
                setValue(fact.value);
              }}
            >
              <b>{fact.key}</b>
              <span>{fact.value}</span>
            </button>
            <Confirm onConfirm={() => change(async () => {
              await api.deleteAccountMemory(fact.key);
              if (key === fact.key) {
                setKey("");
                setValue("");
              }
            })} />
            </article>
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
          <Tabs items={["All", "Long-term", "Daily"]} active={filter} select={setFilter} />
          {data?.bots.filter((m) => !layer || (m.layer ?? "long_term") === layer).map((m) => (
            <article key={m.id} className="item stack">
              <div className="row">
                <small>{m.category.replace("_", " ")}</small>
                <span className="badge">{layers[m.layer ?? "long_term"]}</span>
              </div>
              <p>{m.content}</p>
              <div className="actions wrap">
                <Editor title="Edit" submit={(form) => change(() => api.patchBotMemory(w.bot.id, m.id, {
                  content: text(form, "content"), layer: MemoryLayerSchema.parse(form.get("layer"))
                }))}>
                  <LayerSelect value={m.layer ?? "long_term"} />
                  <label>Memory<textarea name="content" required maxLength={4000} defaultValue={m.content} /></label>
                </Editor>
                <Confirm onConfirm={() => change(() => api.deleteBotMemory(w.bot.id, m.id))} />
              </div>
            </article>
          ))}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              void change(async () => {
                await api.addMemory(w.bot.id, category, content, MemoryLayerSchema.parse(form.get("layer")));
                setContent("");
              });
            }}
          >
            <LayerSelect key={filter} value={layer ?? "long_term"} />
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
