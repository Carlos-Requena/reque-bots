import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MessageSquare, Pin, Plus, RefreshCw, X } from "lucide-react";
import {
  PageBlockSchema,
  type PageActionResult,
  type PageBlock,
  type PageRecord,
  type RoutineRecord,
  type CommentOnPageBlockRequest,
  type TriggerPageActionRequest
} from "@requena-bots/shared";
import { buildInteractive, IconField, InteractiveBlock, InteractiveFields, PageIcon, type ToggleItem } from "./PageBlocks.js";
import { DaemonError } from "./daemonClient.js";
import { FileCard } from "./ChatFiles.js";
import { toolOptions } from "./Computer.js";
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
  routines = []
}: {
  block: PageBlock;
  trigger?: () => void;
  toggle?: ToggleItem;
  pending?: boolean;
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
      return (
        <div className="table-scroll" tabIndex={0}>
          <table>
            {block.title && <caption>{block.title}</caption>}
            <thead>
              <tr>
                {block.columns.map((c, i) => (
                  <th key={i} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((c, j) => (
                    <td key={j}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "action_button": {
      const action = block.action;
      return (
        <div className="stack">
          {action.kind === "run_routine" ? (
            <small>
              Run routine · {routines.find((r) => r.id === action.routineId)?.name ?? action.routineId}
            </small>
          ) : (
            <details>
              <summary>
                {action.serverId} · {action.toolName}
              </summary>
              <pre>{JSON.stringify(action.arguments ?? {}, null, 2)}</pre>
            </details>
          )}
          <button type="button" className="primary" disabled={pending} onClick={trigger}>
            {block.label}
          </button>
        </div>
      );
    }
  }
}

const kinds = { checklist: "Checklist", chart: "Chart", tabs: "Tabs", markdown: "Markdown", metric: "Metric", table: "Table", action_button: "Action button" };

function BlockFields({ id, initial, targets }: { id: string; initial?: PageBlock; targets: Targets }) {
  const [kind, select] = useState<string>(initial?.kind ?? "markdown");
  const action = initial?.kind === "action_button" ? initial.action : undefined;
  const [type, choose] = useState(action?.kind ?? "run_routine");
  const tool = action?.kind === "invoke_mcp" ? action : undefined;
  const index = targets.tools.findIndex((t) => t.serverId === tool?.serverId && t.toolName === tool.toolName);
  return (
    <>
      <label>
        Block type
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
          Heading
          <input
            name={id + "title"}
            maxLength={200}
            defaultValue={initial && "title" in initial ? initial.title : ""}
          />
        </label>
      )}
      {kind === "markdown" && (
        <label>
          Markdown
          <textarea
            name={id + "body"}
            required
            rows={4}
            maxLength={50000}
            defaultValue={initial?.kind === "markdown" ? initial.markdown : ""}
            placeholder="Text and lists only. No links or images."
          />
        </label>
      )}
      {(kind === "metric" || kind === "action_button") && (
        <label>
          Label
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
              Value
              <input
                name={id + "value"}
                required
                defaultValue={initial?.kind === "metric" ? initial.value : ""}
              />
            </label>
            <label>
              Change
              <input name={id + "delta"} defaultValue={initial?.kind === "metric" ? initial.delta : ""} />
            </label>
          </div>
          <label>
            Tone
            <select name={id + "tone"} defaultValue={initial?.kind === "metric" ? initial.tone : "neutral"}>
              <option>neutral</option>
              <option>positive</option>
              <option>warning</option>
            </select>
          </label>
        </>
      )}
      {kind === "table" && (
        <>
          <label>
            Columns · separate with |
            <input
              name={id + "columns"}
              required
              placeholder="Topic | Count"
              defaultValue={initial?.kind === "table" ? initial.columns.join(" | ") : ""}
            />
          </label>
          <label>
            Rows · one per line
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
          <label>
            Action
            <select
              name={id + "action"}
              value={type}
              onChange={(e) => choose(e.target.value === "invoke_mcp" ? "invoke_mcp" : "run_routine")}
            >
              <option value="run_routine">Run routine</option>
              <option value="invoke_mcp">Invoke MCP tool</option>
            </select>
          </label>
          {type === "run_routine" ? (
            <label>
              Routine
              <select
                required
                name={id + "routine"}
                defaultValue={action?.kind === "run_routine" ? action.routineId : ""}
              >
                <option value="">Choose a routine</option>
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
                Tool
                <select required name={id + "tool"} defaultValue={index < 0 ? "" : index}>
                  <option value="">Choose a tool</option>
                  {targets.tools.map((t, i) => (
                    <option key={i} value={i}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Arguments (JSON)
                <textarea name={id + "args"} defaultValue={JSON.stringify(tool?.arguments ?? {})} />
              </label>
              <label>
                Skill ID (optional)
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
      throw new Error("Every row needs one cell per column.");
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
  return PageBlockSchema.parse({ id, kind, label, action });
}

function Builder({ targets }: { targets: Targets }) {
  const [ids, set] = useState<string[]>(() => [crypto.randomUUID()]);
  return (
    <>
      {ids.map((id, i) => (
        <div className="item stack" key={id}>
          <input type="hidden" name="blocks" value={id} />
          <div className="row">
            <b>Block {i + 1}</b>
            <button
              type="button"
              className="icon"
              title="Remove block"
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
        Add block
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
        Comment
        <textarea required maxLength={4000} name="comment" />
      </label>
      <label className="switch">
        Surgical edit · replace this block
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

function PageTile({ w, run, page, block, targets }: BlockProps) {
  const [result, set] = useState<PageActionResult>();
  const comments = page.comments.filter((c) => c.blockId === block.id);
  return (
    <article className="card stack block">
      <BlockView
        block={block}
        routines={targets.routines}
        toggle={(input) => run((api) => api.togglePageChecklist(page.id, input))}
        pending={result?.kind === "invoke_mcp" && result.outcome.status === "approval_required"}
        trigger={() =>
          run(async (api) => {
            set(undefined);
            set(await api.triggerBlock(page.id, block.id));
          }, false)
        }
      />
      {result?.kind === "run_routine" && (
        <span className="badge good" role="status">
          Started · {result.run.status} · {result.run.id}
        </span>
      )}
      {result?.kind === "invoke_mcp" && (
        <Outcome
          w={w}
          outcome={result.outcome}
          run={run}
          clear={() => set(undefined)}
          resume={async (api) => set(await api.triggerBlock(page.id, block.id, correlation(result)))}
        />
      )}
      {comments.length > 0 && (
        <details>
          <summary>
            {comments.length} {comments.length === 1 ? "comment" : "comments"}
          </summary>
          {comments.map((c) => (
            <div key={c.id}>
              <small>
                {c.author} · {stamp(c.createdAtIso)}
                {c.replacedBlock ? " · Edited" : ""}
              </small>
              <p>{c.comment}</p>
            </div>
          ))}
        </details>
      )}
      <div className="actions wrap">
        <MessageSquare />
        <Editor
          title="Comment / Surgical edit"
          save="Post comment"
          submit={(data) =>
            run((api) => api.commentBlock(page.id, block.id, commentRequest(data, block.id, targets)))
          }
        >
          <CommentFields block={block} targets={targets} />
        </Editor>
      </div>
    </article>
  );
}

export async function refreshPanel(w: ToolProps["w"], page: PageRecord) {
  try {
    await w.controls.refreshPage(page.id);
  } catch (failure) {
    if (page.dataBinding?.kind === "mcp_read" && failure instanceof DaemonError &&
      failure.status === 403 && /waits for approval/.test(failure.message)) {
      void w.refreshToday();
      throw new Error("Approval required. Review the read in Today, then refresh this panel again.", { cause: failure });
    }
    throw failure;
  }
}

function PanelDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.focus({ preventScroll: true });
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className="panel-editor" aria-label={title} tabIndex={-1} onCancel={close}>
      <div className="sheet">
        <div className="row sheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon" aria-label="Close panel" onClick={close}><X /></button>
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
  if (!w.api) return <small>Connect a daemon in Settings to see generated files.</small>;
  return (
    <section aria-label="Generated files" className="stack gallery">
      <div className="row">
        <small role="status">{w.loadingFiles ? "Loading files…" : w.files.length === 1 ? "1 file" : w.files.length + " files"}</small>
        <button className="icon" aria-label="Refresh files" disabled={w.loadingFiles}
          onClick={() => void w.refreshFiles()}><RefreshCw /></button>
      </div>
      {w.filesError && <small role="alert">{w.filesError}</small>}
      {!w.loadingFiles && !w.filesError && !w.files.length && <small>Files your agents create will appear here.</small>}
      {w.files.map((file) => <FileCard key={file.id} file={file} w={w} />)}
    </section>
  );
}

export function Panels({ initialPageId, ...props }: ToolProps & { initialPageId?: string }) {
  const [tab, select] = useState<"Panels" | "Files">("Panels");
  const [id, choose] = useState(initialPageId ?? "");
  return (
    <>
      <Tabs items={["Panels", "Files"]} active={tab} select={select} />
      {tab === "Files" ? <Files {...props} /> : <Pages {...props} id={id} choose={choose} />}
    </>
  );
}

function Pages({ id, choose, ...props }: ToolProps & { id: string; choose: (id: string) => void }) {
  const { w } = props;
  return (
    <Resource {...props} load={(api) => api.pages()}>
      {(pages, { run }) => {
        const page = pages.find((item) => item.id === id);
        const owner = (item: PageRecord) => w.bots.find((bot) => bot.id === item.botId)?.name ?? item.botId;
        return (
          <>
            <div className="row">
              <small>New pages belong to {w.bot.name}</small>
              <button className="primary" onClick={() => choose("new")}><Plus /> New panel</button>
            </div>
            {!pages.length && <small>Create your first panel.</small>}
            {id && id !== "new" && !page && <small role="status">This panel is unavailable.</small>}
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
                      <small>{item.blocks.length} {item.blocks.length === 1 ? "block" : "blocks"} · {" "}
                        {new Date(item.updatedAtIso).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</small>
                    </button>
                    <button className="pin icon" aria-pressed={pinned} title={pinned ? "Unpin from Today" : "Pin to Today"}
                      aria-label={(pinned ? "Unpin from Today" : "Pin to Today") + " · " + item.title}
                      onClick={() => run((api) => api.patchPage(item.id, { pinnedToToday: !pinned }))}><Pin /></button>
                  </article>
                );
              })}
            </div>
            {(page || id === "new") && (
              <PanelDialog key={id} title={page?.title ?? "New panel"} close={() => choose("")}>
                <PanelContent {...props} page={page} selectPage={(next) => { choose(next); void run(); }}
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
              title="New page"
              initiallyOpen
              save="Create page"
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
                Title
                <input required name="title" maxLength={200} />
              </label>
              <label>
                Summary
                <textarea name="summary" maxLength={2000} />
              </label>
              <IconField />
              <Builder targets={targets} />
            </Editor>
        );
        return (
              <div key={page.id} className="stack">
                <div className="row wrap">
                  <b>{w.bots.find((bot) => bot.id === page.botId)?.name ?? page.botId}</b>
                  <PageIcon name={page.icon} />
                  {page.dataBinding && <span className="badge good">
                    Linked · {page.dataBinding.kind === "mcp_read" ? page.dataBinding.toolName :
                      page.dataBinding.kind === "web_watch" ? "Web Watch" : "Today"}
                  </span>}
                  <span className="badge">v{page.version}</span>
                </div>
                {page.summary && <p>{page.summary}</p>}
                <div className="actions wrap">
                  <button className="pill" onClick={() => run(async () => {
                    await refreshPanel(w, page);
                    actions.note("Panel refreshed.");
                  })}>
                    <RefreshCw />
                    Refresh
                  </button>
                  <Editor
                    title="Edit page"
                    submit={(data) =>
                      run((api) =>
                        api.patchPage(page.id, {
                          title: text(data, "title"), summary: text(data, "summary"), icon: text(data, "icon") || null
                        })
                      )
                    }
                  >
                    <label>
                      Title
                      <input name="title" defaultValue={page.title} required maxLength={200} />
                    </label>
                    <label>
                      Summary
                      <textarea name="summary" defaultValue={page.summary} maxLength={2000} />
                    </label>
                    <IconField value={page.icon} />
                  </Editor>
                  <Confirm onConfirm={() => run(async (api) => {
                    await api.deletePage(page.id);
                    selectPage("");
                  }, false)} />
                </div>
                <small>Refreshed · {stamp(page.lastRefreshedAtIso)}</small>
                {page.blocks.map((block) => (
                  <PageTile key={block.id} block={block} page={page} w={w} run={run} targets={targets} />
                ))}
                <Editor
                  title="Add block"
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
