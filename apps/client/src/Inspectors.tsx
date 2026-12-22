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
import { describe, type Workspace } from "./useWorkspace.js";
import { ShortcutCard } from "./ShortcutCard.js";
import { DeviceJoin, DeviceManager } from "./Pairing.js";
import { SchedulerStatus, Tabs, useResource, Confirm, Editor, text } from "./Controls.js";
import { SplitButton, Switch } from "./look/controls.js";
import { Siesta } from "./look/Siesta.js";
import { Doll, dollOf, roleOf } from "./look/cast.js";
import { countOf, longWhen } from "./look/when.js";
import { auditText } from "./auditWords.js";
import { say } from "./labels.js";
import { tokenLabel } from "./preview.js";

export function Connect({ workspace: w, connection, remember, connect }: {
  workspace: Workspace; connection: Connection; remember: boolean; connect: (value: Connection, remember: boolean) => void;
}) {
  const [url, setUrl] = useState(connection.url);
  const [token, setToken] = useState(connection.paired ? "" : connection.token);
  const [save, setSave] = useState(remember);
  const [error, setError] = useState("");
  const unchanged = url === connection.url && token === connection.token && save === remember;
  return (
    <div className="stack">
      {!w.connecting && (w.api?.localOwner ? <DeviceManager api={w.api} /> : <DeviceJoin connection={connection} connect={connect} />)}
      {!connection.paired && (
        <form className="card stack" autoComplete="off" onSubmit={(event) => {
          event.preventDefault();
          try {
            setError("");
            connect({ url: daemonOrigin(url.trim()), token: token.trim() }, save);
          } catch (failure) {
            setError(describe(failure));
          }
        }}>
          <h3>Dirección</h3>
          <label>Dirección de tu Mac
            <input type="url" required autoCapitalize="none" spellCheck={false} value={url} onChange={(event) => {
              setUrl(event.target.value);
              setToken("");
              setSave(false);
            }} />
          </label>
          <label>Clave de acceso
            <input type="password" autoComplete="off" placeholder="Opcional" value={token} onChange={(event) => setToken(event.target.value)} />
          </label>
          <Switch label="Recordar la clave en este aparato" detail="Queda guardada sin cifrar." checked={save} change={setSave} />
          <small>En el iPhone usa la dirección HTTPS de tu Mac en Tailscale.</small>
          {(error || w.connectionError) && <p role="alert">{error || w.connectionError}</p>}
          <button className="primary" disabled={w.connecting || w.deciding}><RefreshCw />
            {w.connecting ? "Conectando" : unchanged ? "Volver a conectar" : "Guardar y conectar"}
          </button>
        </form>
      )}
      {connection.paired && w.connectionError && <>
        <p role="alert">{w.connectionError}</p>
        <button type="button" className="primary" disabled={w.connecting || w.deciding} onClick={() => connect({ ...connection }, false)}>
          <RefreshCw />Volver a conectar
        </button>
      </>}
      {!w.connecting && <ShortcutCard api={w.api} url={w.connected?.url ?? connection.url} />}
      {w.api && <SchedulerStatus scheduler={w.scheduler} />}
    </div>
  );
}

function LayerSelect({ value }: { value: MemoryLayer }) {
  return <label>Cuánto dura<select name="layer" defaultValue={value}>
    {MemoryLayerSchema.options.map((item) => <option key={item} value={item}>{say(item)}</option>)}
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
    <input type="search" aria-label="Buscar en la memoria" placeholder="Buscar en la memoria" maxLength={500}
      value={query} onInput={(e) => setQuery(e.currentTarget.value)} />
    {q && <section className="stack" aria-label="Lo que ha encontrado">
      {error ? <small role="alert">{error}</small> :
        <small role="status">{results ? countOf(results.length, "resultado", "resultados") : "Buscando"}</small>}
      {results?.map((item) => <article key={JSON.stringify([item.scope, item.botId, item.id])} className="item">
        <small>{item.scope === "account" ? "Sobre ti · " + item.key :
          item.botId + " · " + say(item.layer ?? "long_term")}</small>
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
  const [filter, setFilter] = useState<"Todo" | "De siempre" | "Del día">("Todo");
  const layer = filter === "Todo" ? undefined : filter === "Del día" ? "daily" : "long_term";
  const [report, setReport] = useState<DistillMemoryResult>();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [category, setCategory] = useState<BotMemoryCategory>("preference");
  const [content, setContent] = useState("");
  const [tab, setTab] = useState("Sobre ti");
  const pending = data?.knowledge.filter((k) => k.status === "pending_review") ?? [];
  function review(id: string, status: ReviewKnowledgeRequest["status"]) {
    void change(() => api.review(id, status));
  }
  return (
    <div className="stack">
      <MemorySearch api={api} layer={tab === "Bot" ? layer : undefined} version={version} />
      {feedback}
      {data && !data.proposals && <div className="row">
        <small role="alert">No se pueden ver las propuestas de memoria.</small>
        <button className="pill" onClick={reload} disabled={loading}>Volver a probar</button>
      </div>}
      {!!data?.proposals?.length && <section className="stack">
        <h3>Quieren recordar esto</h3>
        {data.proposals.map((proposal) => <article key={proposal.id} className="widget stack">
          <small>{proposal.scope === "account" ? "Sobre ti · " + proposal.key :
            proposal.botId + " · " + say(proposal.layer)}</small>
          <p>{proposal.content}</p>
          <div className="actions">
            <button className="primary" disabled={loading}
              onClick={() => change(() => api.acceptMemoryProposal(proposal.id))}>Guardar</button>
            <button className="pill" disabled={loading}
              onClick={() => change(() => api.dismissMemoryProposal(proposal.id))}>Descartar</button>
          </div>
        </article>)}
      </section>}
      <article className="widget stack evening">
        <div className="actions">
          <Doll id={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} mood="sleep" size={52} />
          <div><h3>Repaso de la noche</h3><small>Pasa lo del día de {w.bot.name} a su memoria de siempre.</small></div>
        </div>
        <button className="pill" disabled={loading} onClick={() => change(async () => {
          setReport(undefined);
          setReport(await api.distillMemory({ botId: w.bot.id, mode: "commit" }));
          void w.refreshToday();
        })}>Hacer el repaso</button>
        {report && <div role="status"><b>Notas repasadas: {report.distilledDailyCount}</b><p>{report.summary}</p></div>}
      </article>
      <div className="segment">
        {["Sobre ti", "Bot", "Para revisar"].map((t) => (
          <button key={t} onClick={() => setTab(t)} aria-pressed={tab === t}>
            {t}
          </button>
        ))}
      </div>
      {tab === "Sobre ti" && (
        <>
          <h3>Lo saben todos los bots</h3>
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
              Qué es
              <input
                required
                value={key}
                placeholder="Zona horaria"
                maxLength={128}
                onChange={(e) => setKey(e.target.value)}
              />
            </label>
            <label>
              Valor
              <textarea
                required
                value={value}
                placeholder="Europe/Madrid"
                maxLength={4000}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            <button className="primary" disabled={loading || !key.trim() || !value.trim()}>
              Guardar
            </button>
          </form>
        </>
      )}
      {tab === "Bot" && (
        <>
          <h3>Lo que sabe {w.bot.name}</h3>
          <Tabs items={["Todo", "De siempre", "Del día"]} active={filter} select={setFilter} />
          {data?.bots.filter((m) => !layer || (m.layer ?? "long_term") === layer).map((m) => (
            <article key={m.id} className="item stack">
              <div className="row">
                <small>{say(m.category)}</small>
                <span className="badge">{say(m.layer ?? "long_term")}</span>
              </div>
              <p>{m.content}</p>
              <div className="actions wrap">
                <Editor title="Cambiar" submit={(form) => change(() => api.patchBotMemory(w.bot.id, m.id, {
                  content: text(form, "content"), layer: MemoryLayerSchema.parse(form.get("layer"))
                }))}>
                  <LayerSelect value={m.layer ?? "long_term"} />
                  <label>Memoria<textarea name="content" required maxLength={4000} defaultValue={m.content} /></label>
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
              Tipo
              <select
                value={category}
                onChange={(e) => setCategory(BotMemoryCategorySchema.parse(e.target.value))}
              >
                {BotMemoryCategorySchema.options.map((c) => (
                  <option key={c} value={c}>
                    {say(c)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Memoria
              <textarea
                required
                maxLength={4000}
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
            </label>
            <button className="primary" disabled={loading || !content.trim()}>
              Añadir
            </button>
          </form>
        </>
      )}
      {tab === "Para revisar" && (
        <>
          <h3>Por revisar</h3>
          {data && !pending.length && <Siesta doll={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} title="Nada por revisar">Lo que propongan recordar saldrá aquí.</Siesta>}
          {pending.map((k) => (
            <article key={k.id} className="item stack">
              <small>
                {k.proposedBy} · {k.botId}
              </small>
              <p>{k.content}</p>
              <div className="row">
                <button className="primary" disabled={loading} onClick={() => review(k.id, "approved")}>
                  Aceptar
                </button>
                <button className="pill" disabled={loading} onClick={() => review(k.id, "rejected")}>
                  Rechazar
                </button>
              </div>
            </article>
          ))}
          <h3>Ya revisado</h3>
          {data?.knowledge
            .filter((k) => k.status !== "pending_review")
            .map((k) => (
              <div className="item" key={k.id}>
                <small>
                  {say(k.status)} · {k.botId}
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
        Descargar CSV
      </button>
      {feedback}
      {data?.length === 0 && <Siesta doll="mihari" title="El registro está vacío">Todo lo que hagan se apunta aquí.</Siesta>}
      {data
        ?.slice()
        .reverse()
        .map((event) => (
          <details key={event.id} className="item">
            <summary>
              <small>
                {longWhen(event.timestampIso)} · {say(event.eventType)}
              </small>
              <p title={event.summary}>{auditText(event.summary)}</p>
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
  async function apply(action: "new" | "reset" | "compact") {
    if (await w.context(action)) close();
  }
  return (
    <div className="stack">
      <div className="row">
        <b>
          {count.toLocaleString("es")} / {tokenLabel(limit)}
        </b>
        <small>{countOf(session?.compactionCount ?? 0, "resumen hecho", "resúmenes hechos")}</small>
      </div>
      <meter value={count} max={limit} aria-label="Contexto en uso" />
      <small>
        Al llegar a {limit.toLocaleString("es")} tokens, resume lo anterior para seguir. Vaciar borra lo que tiene presente, pero no la conversación ni la memoria.
      </small>
      {session?.compactedSummary && (
        <details>
          <summary>Resumen actual</summary>
          <p>{session.compactedSummary}</p>
        </details>
      )}
      <div className="row wrap">
        <button className="pill" disabled={w.busy || !count} onClick={() => apply("compact")}>
          Resumir ahora
        </button>
        <SplitButton yes="Sí, vaciar" disabled={w.busy || !count} onConfirm={() => void apply("reset")}>Vaciar</SplitButton>
      </div>
      <button className="primary" disabled={w.busy} onClick={() => apply("new")}>
        Chat nuevo
      </button>
      <h3>Chats anteriores</h3>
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
                {longWhen(s.updatedAtIso)} · {tokenLabel(s.activeTokens)} tokens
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
    <Siesta doll={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} title="Falta tu Mac"
      action={<button className="primary" onClick={settings}>Conectar</button>}>
      Conecta tu Mac para ver esto.
    </Siesta>
  );
}
