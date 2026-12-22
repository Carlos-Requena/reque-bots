import { useEffect, useState, type ReactNode } from "react";
import { Play, MessageSquare, Pin, Plus, RefreshCw, X } from "lucide-react";
import {
  PageBlockSchema,
  type PageActionResult,
  type PageBlock,
  type PageRecord,
  type RoutineRecord,
  type CommentOnPageBlockRequest,
  type TriggerPageActionRequest
} from "@requena-bots/shared";
import { BatchActionBar, Selection, useSelection } from "./BatchActionBar.js";
import {
  buildInteractive, QueueHeading, IconField, InteractiveBlock, InteractiveFields, PageIcon, type ToggleItem
} from "./PageBlocks.js";
import { PageTable } from "./PageTable.js";
import { DaemonError } from "./daemonClient.js";
import { ExpenseGlance, ExpensePanel } from "./Expenses.js";
import { EXPENSES_PANEL } from "./expenseWords.js";
import { FileCard } from "./ChatFiles.js";
import { toolOptions } from "./Computer.js";
import { say } from "./labels.js";
import { dollOf, roleOf } from "./look/cast.js";
import { Siesta } from "./look/Siesta.js";
import { Face } from "./look/Face.js";
import { countOf, longWhen } from "./look/when.js";
import { useDialog } from "./useDialog.js";
import {
  args,
  Confirm,
  Editor,
  Outcome,
  Resource,
  Tabs,
  stamp,
  text,
  type Actions,
  type ToolProps
} from "./Controls.js";

interface Targets {
  routines: RoutineRecord[];
  tools: ReturnType<typeof toolOptions>;
}

export function BlockView({
  block,
  trigger,
  toggle,
  pending = false,
  selected = false,
  select,
  routines = []
}: {
  block: PageBlock;
  trigger?: () => void;
  toggle?: ToggleItem;
  pending?: boolean;
  selected?: boolean;
  select?: () => void;
  routines?: RoutineRecord[];
}) {
  switch (block.kind) {
    case "checklist":
    case "chart":
    case "tabs":
      return <InteractiveBlock block={block} toggle={toggle} />;
    case "markdown":
      return (
        <div className="markdown">
          {block.title && <h3>{block.title}</h3>}
          {block.markdown.split(/\r?\n/).map((line, i) => {
            if (/^[-*] /.test(line))
              return (
                <ul key={i}>
                  <li>{line.slice(2)}</li>
                </ul>
              );
            if (/^#{1,4} /.test(line)) return <h3 key={i}>{line.replace(/^#+ /, "")}</h3>;
            return <p key={i}>{line}</p>;
          })}
        </div>
      );
    case "metric":
      return (
        <div className="metric">
          <small>{block.label}</small>
          <strong>{block.value}</strong>
          {block.delta && (
            <span
              className={
                "badge " + (block.tone === "positive" ? "good" : block.tone === "warning" ? "warn" : "")
              }
            >
              {block.delta}
            </span>
          )}
        </div>
      );
    case "table":
      return <PageTable block={block} />;
    case "action_button": {
      const action = block.action;
      const target = action.kind === "run_routine"
        ? "Hacer la rutina · " + (routines.find((r) => r.id === action.routineId)?.name ?? action.routineId)
        : action.serverId + " · " + action.toolName;
      return <div className="queue-row">
        <div>
          <b>{block.label}</b>
          {block.description && <small>{block.description}</small>}
          {action.kind === "run_routine" ? <small>{target}</small> :
            <details><summary>{target}</summary><pre>{JSON.stringify(action.arguments ?? {}, null, 2)}</pre></details>}
        </div>
        <div className="queue-buttons">
          {select && <Selection selected={selected} label={selected ? "Elegida" : "Elegir"}
            disabled={pending} toggle={select} />}
          <button type="button" className="icon" disabled={!trigger || pending || selected}
            aria-label={"Hacer " + block.label} title="Hacer ahora" onClick={trigger}><Play /></button>
        </div>
      </div>;
    }
  }
}

const kinds = { checklist: "Lista", chart: "Gráfica", tabs: "Pestañas", markdown: "Texto", metric: "Número", table: "Tabla", action_button: "Botón" };

function BlockFields({ id, initial, targets }: { id: string; initial?: PageBlock; targets: Targets }) {
  const [kind, select] = useState<string>(initial?.kind ?? "markdown");
  const action = initial?.kind === "action_button" ? initial.action : undefined;
  const [type, choose] = useState(action?.kind ?? "run_routine");
  const tool = action?.kind === "invoke_mcp" ? action : undefined;
  const index = targets.tools.findIndex((t) => t.serverId === tool?.serverId && t.toolName === tool.toolName);
  return (
    <>
      <label>
        Qué es
        <select name={id + "kind"} value={kind} onChange={(e) => select(e.target.value)}>
          {Object.entries(kinds).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <InteractiveFields key={kind} kind={kind} id={id} initial={initial} />
      {kind !== "metric" && kind !== "action_button" && (
        <label>
          Título
          <input
            name={id + "title"}
            maxLength={200}
            defaultValue={initial && "title" in initial ? initial.title : ""}
          />
        </label>
      )}
      {kind === "markdown" && (
        <label>
          Texto
          <textarea
            name={id + "body"}
            required
            rows={4}
            maxLength={50000}
            defaultValue={initial?.kind === "markdown" ? initial.markdown : ""}
            placeholder="Solo texto y listas. Sin enlaces ni imágenes."
          />
        </label>
      )}
      {(kind === "metric" || kind === "action_button") && (
        <label>
          Nombre
          <input
            name={id + "label"}
            required
            defaultValue={initial && "label" in initial ? initial.label : ""}
          />
        </label>
      )}
      {kind === "metric" && (
        <>
          <div className="field-pair">
            <label>
              Valor
              <input
                name={id + "value"}
                required
                defaultValue={initial?.kind === "metric" ? initial.value : ""}
              />
            </label>
            <label>
              Cambio
              <input name={id + "delta"} defaultValue={initial?.kind === "metric" ? initial.delta : ""} />
            </label>
          </div>
          <label>
            Tono
            <select name={id + "tone"} defaultValue={initial?.kind === "metric" ? initial.tone : "neutral"}>
              <option value="neutral">Neutro</option>
              <option value="positive">Bueno</option>
              <option value="warning">Atención</option>
            </select>
          </label>
        </>
      )}
      {kind === "table" && (
        <>
          <label>
            Columnas, separadas con |
            <input
              name={id + "columns"}
              required
              placeholder="Tema | Veces"
              defaultValue={initial?.kind === "table" ? initial.columns.join(" | ") : ""}
            />
          </label>
          <label>
            Filas, una por línea
            <textarea
              name={id + "rows"}
              placeholder="Shipping | 14"
              defaultValue={
                initial?.kind === "table" ? initial.rows.map((row) => row.join(" | ")).join("\n") : ""
              }
            />
          </label>
        </>
      )}
      {kind === "action_button" && (
        <>
          <label>Descripción
            <input name={id + "description"} maxLength={400}
              defaultValue={initial?.kind === "action_button" ? initial.description : ""} />
          </label>
          <label>
            Acción
            <select
              name={id + "action"}
              value={type}
              onChange={(e) => choose(e.target.value === "invoke_mcp" ? "invoke_mcp" : "run_routine")}
            >
              <option value="run_routine">Hacer una rutina</option>
              <option value="invoke_mcp">Usar una herramienta</option>
            </select>
          </label>
          {type === "run_routine" ? (
            <label>
              Rutina
              <select
                required
                name={id + "routine"}
                defaultValue={action?.kind === "run_routine" ? action.routineId : ""}
              >
                <option value="">Elige una rutina</option>
                {targets.routines.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label>
                Herramienta
                <select required name={id + "tool"} defaultValue={index < 0 ? "" : index}>
                  <option value="">Elige una herramienta</option>
                  {targets.tools.map((t, i) => (
                    <option key={i} value={i}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Datos (JSON)
                <textarea name={id + "args"} defaultValue={JSON.stringify(tool?.arguments ?? {})} />
              </label>
              <label>
                Habilidad (opcional)
                <input name={id + "skill"} defaultValue={tool?.skillId} />
              </label>
            </>
          )}
        </>
      )}
    </>
  );
}

export function buildBlock(data: FormData, id: string, targets: Targets): PageBlock {
  const get = (name: string) => text(data, id + name);
  const kind = get("kind");
  const title = get("title") || undefined;
  const label = get("label");
  const cells = (row: string) => row.split("|").map((cell) => cell.trim());
  if (kind === "checklist" || kind === "chart" || kind === "tabs")
    return buildInteractive(data, id, kind, title);
  if (kind === "table") {
    const columns = cells(get("columns"));
    const rows = get("rows") ? get("rows").split("\n").map(cells) : [];
    if (rows.some((row) => row.length !== columns.length))
      throw new Error("Cada fila necesita una celda por columna.");
    return PageBlockSchema.parse({ kind, id, title, columns, rows });
  }
  if (kind === "markdown") return PageBlockSchema.parse({ kind, id, title, markdown: get("body") });
  if (kind === "metric")
    return PageBlockSchema.parse({
      kind,
      id,
      label,
      value: get("value"),
      delta: get("delta") || undefined,
      tone: get("tone")
    });
  const tool = targets.tools[Number(get("tool"))];
  const action =
    get("action") === "run_routine"
      ? { kind: "run_routine", routineId: get("routine") }
      : {
          kind: "invoke_mcp",
          serverId: tool?.serverId,
          toolName: tool?.toolName,
          arguments: args(data, id + "args"),
          skillId: get("skill") || undefined
        };
  return PageBlockSchema.parse({ id, kind, label, description: get("description") || undefined, action });
}

function Builder({ targets }: { targets: Targets }) {
  const [ids, set] = useState<string[]>(() => [crypto.randomUUID()]);
  return (
    <>
      {ids.map((id, i) => (
        <div className="item stack" key={id}>
          <input type="hidden" name="blocks" value={id} />
          <div className="row">
            <b>Bloque {i + 1}</b>
            <button
              type="button"
              className="icon"
              title="Quitar bloque"
              onClick={() => set(ids.filter((v) => v !== id))}
            >
              <X />
            </button>
          </div>
          <BlockFields id={id} targets={targets} />
        </div>
      ))}
      <button
        className="pill"
        type="button"
        disabled={ids.length >= 100}
        onClick={() => set([...ids, crypto.randomUUID()])}
      >
        <Plus />
        Añadir bloque
      </button>
    </>
  );
}

interface BlockProps {
  w: ToolProps["w"];
  run: Actions["run"];
  page: PageRecord;
  block: PageBlock;
  targets: Targets;
}

export function commentRequest(data: FormData, id: string, targets: Targets): CommentOnPageBlockRequest {
  return {
    comment: text(data, "comment"),
    updatedBlock: data.has("edit") ? buildBlock(data, id, targets) : undefined
  };
}

function CommentFields({ block, targets }: Pick<BlockProps, "block" | "targets">) {
  const [edit, change] = useState(false);
  return (
    <>
      <label>
        Comentario
        <textarea required maxLength={4000} name="comment" />
      </label>
      <label className="switch">
        Cambiar solo este bloque
        <input type="checkbox" name="edit" checked={edit} onChange={(e) => change(e.target.checked)} />
      </label>
      {edit && <BlockFields id={block.id} initial={block} targets={targets} />}
    </>
  );
}

export function correlation(
  result: Extract<PageActionResult, { kind: "invoke_mcp" }>
): TriggerPageActionRequest {
  return { sessionId: result.sessionId, turnId: result.turnId, toolCallId: result.toolCallId };
}

function blockGroups(blocks: PageBlock[]) {
  const groups: { kind: PageBlock["kind"]; blocks: PageBlock[]; paired: boolean }[] = [];
  for (const block of blocks) {
    const previous = groups.at(-1);
    const { kind } = block;
    if ((kind === "metric" || kind === "action_button") && previous?.kind === kind) {
      previous.blocks.push(block);
      continue;
    }
    const group = { kind, blocks: [block], paired: false };
    if (previous && !previous.paired && (
      (kind === "chart" && previous.kind === "chart") ||
      (kind === "checklist" && previous.kind === "action_button") ||
      (kind === "action_button" && previous.kind === "checklist")
    )) {
      previous.paired = true;
      group.paired = true;
    }
    groups.push(group);
  }
  return groups;
}

function PanelBlocks({ page, w, run, targets }: Omit<BlockProps, "block">) {
  const { selected, toggle, clear } = useSelection<string>();
  const [results, setResults] = useState(new Map<string, PageActionResult>());
  function save(key: string, result?: PageActionResult) {
    setResults((old) => {
      const next = new Map(old);
      if (result) next.set(key, result);
      else next.delete(key);
      return next;
    });
  }
  function trigger(id: string, key: string) {
    return run(async (api) => {
      save(key);
      const result = await api.triggerBlock(page.id, id);
      save(key, result);
      if (result.kind === "invoke_mcp" && result.outcome.status === "approval_required") void w.refreshToday();
    }, false);
  }
  const items = page.blocks.flatMap((block) => {
    const key = selected.get(block.id);
    if (block.kind !== "action_button" || key !== JSON.stringify(block)) return [];
    return [{ id: block.id, label: block.label, send: () => trigger(block.id, key) }];
  });
  return <>
    <div className="dashboard-grid">
      {blockGroups(page.blocks).map(({ kind, blocks, paired }) => {
        const style = kind === "metric" ? "metric-strip" : kind === "action_button" ? "action-queue" : "";
        return <section key={blocks[0]?.id} className={"dash-card " + style + (paired ? " half" : "")}>
          {kind === "action_button" && <QueueHeading count={blocks.length} />}
          {blocks.map((block) => {
            const key = block.kind === "action_button" ? JSON.stringify(block) : block.id;
            const result = results.get(key);
            const pending = result?.kind === "invoke_mcp" && result.outcome.status === "approval_required";
            return <article className="block" key={block.id}>
              <BlockView block={block} routines={targets.routines}
                toggle={(input) => run((api) => api.togglePageChecklist(page.id, input))}
                pending={pending} trigger={() => trigger(block.id, key)}
                selected={selected.get(block.id) === key} select={() => toggle(block.id, key)} />
              {result?.kind === "run_routine" && <span className="badge good" role="status">
                Empezada · {say(result.run.status)} · {result.run.id}
              </span>}
              {pending && <small className="approval-needed" role="status">Necesita tu permiso</small>}
              {result?.kind === "invoke_mcp" && <Outcome w={w} outcome={result.outcome} run={run}
                clear={() => save(key)}
                resume={async (api) => save(key, await api.triggerBlock(page.id, block.id, correlation(result)))} />}
              <BlockComments page={page} run={run} block={block} targets={targets} />
            </article>;
          })}
        </section>;
      })}
    </div>
    {!!items.length && <BatchActionBar items={items} clear={clear} />}
  </>;
}

function BlockComments({ run, page, block, targets }: Omit<BlockProps, "w">) {
  const comments = page.comments.filter((c) => c.blockId === block.id);
  return <details className="block-comments">
    <summary aria-label={"Comentarios y cambios de " + ("label" in block ? block.label : block.title ?? block.kind)}
      title="Comentar o cambiar"><MessageSquare />{comments.length || null}</summary>
    <div className="stack">
      {comments.map((c) => <div key={c.id}>
        <small>{c.author} · {stamp(c.createdAtIso)}{c.replacedBlock ? " · Cambiado" : ""}</small>
        <p>{c.comment}</p>
      </div>)}
      <Editor title="Comentar o cambiar" save="Comentar"
        submit={(data) => run((api) => api.commentBlock(page.id, block.id, commentRequest(data, block.id, targets)))}>
        <CommentFields block={block} targets={targets} />
      </Editor>
    </div>
  </details>;
}

export async function refreshPanel(w: ToolProps["w"], page: PageRecord) {
  try {
    await w.controls.refreshPage(page.id);
  } catch (failure) {
    if (page.dataBinding?.kind === "mcp_read" && failure instanceof DaemonError &&
      failure.status === 403 && /waits for approval/.test(failure.message)) {
      void w.refreshToday();
      throw new Error("Necesita tu permiso. Míralo en Hoy y luego actualiza el panel.", { cause: failure });
    }
    throw failure;
  }
}

function PanelDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const [ref, dismiss] = useDialog(close);
  return (
    <dialog ref={ref} className="panel-editor" aria-label={title} tabIndex={-1} onCancel={dismiss}>
      <div className="sheet">
        <div className="row sheet-head">
          <h2>{title}</h2>
          <button type="button" className="round" aria-label="Cerrar panel" onClick={dismiss}><X /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function Files({ w }: ToolProps) {
  useEffect(() => {
    void w.refreshFiles();
  }, [w.refreshFiles]);
  if (!w.api) return <Siesta doll="mio" title="Aquí irán los archivos">Conecta tu Mac para ver los que hagan.</Siesta>;
  return (
    <section aria-label="Archivos hechos por los bots" className="stack gallery">
      <div className="row">
        <small role="status">{w.loadingFiles ? "Buscando archivos" : countOf(w.files.length, "archivo", "archivos")}</small>
        <button className="icon" aria-label="Actualizar archivos" disabled={w.loadingFiles}
          onClick={() => void w.refreshFiles()}><RefreshCw /></button>
      </div>
      {w.filesError && <small role="alert">{w.filesError}</small>}
      {!w.loadingFiles && !w.filesError && !w.files.length && <Siesta doll="mio" title="Ningún archivo todavía">Los que hagan tus bots saldrán aquí.</Siesta>}
      {w.files.map((file) => <FileCard key={file.id} file={file} w={w} />)}
    </section>
  );
}

/** `opened` tells that the page asked for has been shown, so it does not open again when the list comes back. */
export function Panels({ initialPageId, opened, ...props }: ToolProps & { initialPageId?: string; opened?: () => void }) {
  const [tab, select] = useState<"Paneles" | "Archivos">("Paneles");
  const [money, nameMoney] = useState("Gastos");
  const [panel, setPanel] = useState({ id: initialPageId ?? "", nonce: 0 });
  useEffect(() => { if (initialPageId) opened?.(); }, [initialPageId, opened]);
  function choose(id: string, from?: number) {
    setPanel((current) => from !== undefined && from !== current.nonce ? current :
      { id, nonce: current.nonce + (id ? 1 : 0) });
  }
  return (
    <>
      <header className="page-head"><div><h1>Paneles</h1></div></header>
      <Tabs items={["Paneles", "Archivos"]} active={tab} select={select} />
      {tab === "Archivos" ? <Files {...props} /> : <>
        <ExpenseGlance w={props.w} open={() => choose(EXPENSES_PANEL)} />
        <Pages {...props} {...panel} choose={choose} />
      </>}
      {panel.id === EXPENSES_PANEL && <PanelDialog key={panel.nonce} title={money} close={() => choose("", panel.nonce)}><ExpensePanel w={props.w} named={nameMoney} /></PanelDialog>}
    </>
  );
}

function Pages({ id, nonce, choose, ...props }: ToolProps & {
  id: string; nonce: number; choose: (id: string, from?: number) => void;
}) {
  const { w } = props;
  return (
    <Resource {...props} load={(api) => api.pages()}>
      {(pages, { run }) => {
        const page = pages.find((item) => item.id === id);
        const owner = (item: PageRecord) => w.bots.find((bot) => bot.id === item.botId)?.name ?? item.botId;
        return (
          <>
            <div className="row">
              <small>Los nuevos serán de {w.bot.name}</small>
              <button className="primary" onClick={() => choose("new")}><Plus /> Panel nuevo</button>
            </div>
            {!pages.length && <Siesta doll={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} title="Ningún panel todavía">Crea el primero o pídeselo a {w.bot.name}.</Siesta>}
            {id && id !== "new" && id !== EXPENSES_PANEL && !page && <small role="status">Este panel ya no está.</small>}
            <div className="panel-grid">
              {pages.map((item) => {
                const metric = item.blocks.find((block) => block.kind === "metric");
                const pinned = item.pinnedToToday;
                return (
                  <article className="panel-tile" key={item.id}>
                    <button className="panel-open" onClick={() => choose(item.id)}>
                      <span><PageIcon name={item.icon} />{owner(item)}</span>
                      <b>{item.title}</b>
                      {metric ? <span className="panel-metric">{metric.value} <small>{metric.label}</small></span>
                        : <small>{item.summary}</small>}
                      <small>{countOf(item.blocks.length, "bloque", "bloques")} · {" "}
                        {new Date(item.updatedAtIso).toLocaleDateString("es", { month: "short", day: "numeric" })}</small>
                    </button>
                    <button className="pin icon" aria-pressed={pinned} title={pinned ? "Quitar de Hoy" : "Fijar en Hoy"}
                      aria-label={(pinned ? "Quitar de Hoy" : "Fijar en Hoy") + " · " + item.title}
                      onClick={() => run((api) => api.patchPage(item.id, { pinnedToToday: !pinned }))}><Pin /></button>
                  </article>
                );
              })}
            </div>
            {(page || id === "new") && (
              <PanelDialog key={id + ":" + nonce} title={page?.title ?? "Panel nuevo"} close={() => choose("", nonce)}>
                <PanelContent {...props} page={page} selectPage={(next) => { choose(next, nonce); void run(); }}
                  refresh={() => run()} />
              </PanelDialog>
            )}
          </>
        );
      }}
    </Resource>
  );
}

function PanelContent({ page, selectPage, refresh, ...props }: ToolProps & {
  page: PageRecord | undefined; selectPage: (id: string) => void; refresh: () => Promise<boolean>;
}) {
  const { w } = props;
  return (
    <Resource {...props}
      load={(api) => Promise.all([api.routines(page?.botId ?? w.selected), api.mcpServers()])}>
      {([routines, servers], actions) => {
        const targets = { routines, tools: toolOptions(servers) };
        const run: Actions["run"] = async (task, reload = true) => {
          const saved = await actions.run(task, false);
          if (saved && reload) await refresh();
          return saved;
        };
        if (!page) return (
            <Editor
              primary
              title="Panel nuevo"
              initiallyOpen
              save="Crear panel"
              submit={(data) =>
                run(async (api) => {
                  const blocks = data
                    .getAll("blocks")
                    .map((value) => buildBlock(data, String(value), targets));
                  const result = await api.createPage({
                    botId: w.selected,
                    title: text(data, "title"),
                    summary: text(data, "summary"),
                    icon: text(data, "icon") || undefined,
                    blocks
                  });
                  selectPage(result.id);
                }, false)
              }
            >
              <label>
                Título
                <input required name="title" maxLength={200} />
              </label>
              <label>
                Resumen
                <textarea name="summary" maxLength={2000} />
              </label>
              <IconField />
              <Builder targets={targets} />
            </Editor>
        );
        const bot = w.bots.find((item) => item.id === page.botId);
        return (
              <div key={page.id} className="stack">
                <div className="panel-source">
                  {bot && <Face w={w} bot={bot} size={38} still />}
                  <span>
                    <b>{bot?.name ?? page.botId}</b>
                    <small>{longWhen(page.lastRefreshedAtIso)}{page.dataBinding && (", conectado a " + (page.dataBinding.kind === "mcp_read" ? page.dataBinding.toolName :
                      page.dataBinding.kind === "web_watch" ? "Webs" : "Hoy"))}</small>
                  </span>
                  <button type="button" className="round" aria-label="Actualizar" title="Actualizar" onClick={() => run(async () => {
                    await refreshPanel(w, page);
                    actions.note("Panel al día.");
                  })}><RefreshCw /></button>
                </div>
                {page.summary && <p className="briefing">{page.summary}</p>}
                <PanelBlocks page={page} w={w} run={run} targets={targets} />
                <div className="actions wrap panel-foot">
                  <Editor
                    title="Añadir bloque"
                    submit={(data) =>
                      run((api) =>
                        api.patchPage(page.id, {
                          blocks: [...page.blocks, buildBlock(data, String(data.get("block")), targets)]
                        })
                      )
                    }
                  >
                    <NewBlock targets={targets} />
                  </Editor>
                  <Editor
                    title="Cambiar"
                    submit={(data) =>
                      run((api) =>
                        api.patchPage(page.id, {
                          title: text(data, "title"), summary: text(data, "summary"), icon: text(data, "icon") || null
                        })
                      )
                    }
                  >
                    <label>
                      Título
                      <input name="title" defaultValue={page.title} required maxLength={200} />
                    </label>
                    <label>
                      Resumen
                      <textarea name="summary" defaultValue={page.summary} maxLength={2000} />
                    </label>
                    <IconField value={page.icon} />
                  </Editor>
                  <Confirm onConfirm={() => run(async (api) => {
                    await api.deletePage(page.id);
                    selectPage("");
                  }, false)} />
                  <small>Versión {page.version}</small>
                </div>
              </div>
        );
      }}
    </Resource>
  );
}

function NewBlock({ targets }: { targets: Targets }) {
  const [id] = useState(() => crypto.randomUUID());
  return (
    <>
      <input type="hidden" name="block" value={id} />
      <BlockFields id={id} targets={targets} />
    </>
  );
}
