import { useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  FileSpreadsheet,
  FileText,
  Folder,
  GitBranch,
  HardDrive,
  Mail,
  Network,
  Search
} from "lucide-react";
import {
  INTEGRATION_CATALOG,
  classifyMcpTool,
  type IntegrationCatalogView,
  type McpDiscoveryResult,
  type McpServerRecord,
  type VaultSecretMetadata
} from "@requena-bots/shared";
import { Resource, text, useReturnFocus, type Actions, type ToolProps } from "./Controls.js";
import { GoogleConnect } from "./GoogleConnect.js";
import { Credential, credentialPrefix, httpsHost, readCredential } from "./Credentials.js";
import type { Daemon } from "./daemonClient.js";
import { say } from "./labels.js";
import { Siesta } from "./look/Siesta.js";

const cards = {
  google_gmail: [Mail, "coral", "Gmail", "Buscar correos y preparar respuestas"],
  google_calendar: [CalendarDays, "blue", "Google Calendar", "Ver huecos y organizar citas"],
  google_drive: [HardDrive, "teal", "Google Drive", "Encontrar archivos y cambiar documentos"],
  google_sheets: [FileSpreadsheet, "teal", "Google Sheets", "Leer y cambiar hojas de cálculo"],
  github: [GitBranch, "ink", "GitHub", "Ver código, incidencias y pull requests"],
  composio: [Network, "amber", "Composio", "Todas tus apps en un sitio"],
  linear: [CircleDashed, "violet", "Linear", "Seguir y cambiar tareas"],
  notion: [FileText, "ink", "Notion", "Buscar y cambiar páginas"],
  filesystem_stdio: [Folder, "blue", "Archivos del Mac", "Solo las carpetas que elijas"]
} as const;

function CardTitle({ entry }: { entry: IntegrationCatalogView }) {
  const [Icon, tint, name, summary] = cards[entry.id];
  return (
    <div className="connector-title">
      <span className={"connector-icon " + tint}>
        <Icon />
      </span>
      <div>
        <h3>{name}</h3>
        <small>{summary}</small>
      </div>
    </div>
  );
}

export function integrationCredential(auth: ReturnType<typeof readCredential>, header: string) {
  return auth.apiKey === undefined
    ? { vaultSecretId: auth.vaultSecretId }
    : { apiKey: auth.apiKey, vaultHeader: header, vaultPrefix: credentialPrefix(header) };
}

function Install({
  entry,
  api,
  actions,
  secrets,
  stdio,
  back,
  manage
}: {
  entry: IntegrationCatalogView;
  api: Daemon | null;
  actions?: Actions | undefined;
  secrets: VaultSecretMetadata[];
  stdio: boolean;
  back: () => void;
  manage: () => void;
}) {
  const local = entry.requiresStdioOptIn;
  const [url, change] = useState(entry.defaultEndpointUrl ?? "");
  const [header, setHeader] = useState(entry.vaultHeader ?? "authorization");
  const host = httpsHost(url.trim());
  const installed = entry.installedServerIds.includes(entry.defaultServerId);
  return (
    <>
      <div className="row">
        <button autoFocus className="pill" onClick={back}>
          <ChevronLeft /> Todas las apps
        </button>
      </div>
      <article className="card stack">
        <CardTitle entry={entry} />
        <small>
          {entry.category === "google_workspace"
            ? "Usa un servidor MCP de Google, o un enlace del Tool Router de Composio con la clave del proyecto. Para compartir la conexión de Google, elige Composio."
            : entry.setupHint}
        </small>
        <details>
          <summary>{entry.starterTools.length} herramientas para empezar</summary>
          {entry.starterTools.map((tool) => (
            <div key={tool.name} className="tool-line">
              <span>{tool.name}</span>
              <span className="badge">{classifyMcpTool(tool)}</span>
            </div>
          ))}
        </details>
        {!api || !actions ? (
          <small>Conecta tu Mac para instalar.</small>
        ) : installed ? (
          <button className="primary" onClick={manage}>
            Servidores MCP
          </button>
        ) : local && !stdio ? (
          <small className="badge warn">Tu Mac tiene apagados los servidores locales.</small>
        ) : (
          <form
            autoComplete="off"
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              const ok = await actions.run(async () => {
                const result = await api.install({
                  integrationId: entry.id,
                  ...(local
                    ? {
                        args: text(data, "paths")
                          .split("\n")
                          .map((p) => p.trim())
                          .filter(Boolean)
                      }
                    : {
                        ...(entry.defaultEndpointUrl ? {} : { endpointUrl: url.trim() }),
                        ...integrationCredential(readCredential(form), header)
                      }),
                  discoverTools: data.has("discover")
                });
                actions.note(
                  result.server.name +
                    " instalada. " +
                    (result.discoveryError
                      ? "No se han encontrado sus herramientas. Prueba en Servidores MCP."
                      : result.discovery?.truncated
                        ? "Solo se han encontrado algunas herramientas."
                        : result.server.tools.length + " herramientas añadidas.")
                );
              });
              if (ok) back();
            }}
          >
            {local ? (
              <label>
                Carpetas permitidas
                <textarea name="paths" placeholder="Una ruta completa por línea" required />
              </label>
            ) : (
              <>
                <label>
                  Dirección HTTPS
                  <input
                    required
                    type="url"
                    maxLength={2048}
                    value={url}
                    readOnly={!!entry.defaultEndpointUrl}
                    spellCheck={false}
                    autoCapitalize="none"
                    placeholder="https://example.org/mcp"
                    onChange={(e) => change(e.target.value)}
                  />
                </label>
                {!entry.defaultEndpointUrl && (
                  <label>
                    Cómo entra
                    <select value={header} onChange={(event) => setHeader(event.target.value)}>
                      <option value="x-api-key">Clave de API (x-api-key)</option>
                      <option value="authorization">Bearer (authorization)</option>
                    </select>
                  </label>
                )}
                <Credential
                  key={JSON.stringify([host, header])}
                  host={host}
                  secrets={secrets}
                  header={header}
                />
              </>
            )}
            <label className="switch">
              Buscar y añadir sus herramientas
              <input type="checkbox" name="discover" />
            </label>
            <small>
              {local
                ? "Para buscarlas, arranca el servidor en tu Mac."
                : "Para buscarlas, entra en ese sitio con la clave elegida."}{" "}
              Si lo dejas apagado, las verás luego en Servidores MCP.
            </small>
            <button className="primary" disabled={!local && !host}>
              Instalar {cards[entry.id][2]}
            </button>
          </form>
        )}
      </article>
    </>
  );
}

const guided = {
  google_gmail: "Gmail", google_calendar: "Calendario", google_drive: "Drive", google_sheets: "Sheets",
  composio: "Pega tu clave de Composio. Las apps que compartes se eligen en tu cuenta de Composio.",
  github: "Pega un token personal con acceso solo a los repositorios que quieras compartir.",
  linear: "Pega tu token de Linear para conectar las tareas del equipo.",
  notion: "Pega tu token de Notion y comparte las páginas que quieras que vean."
};

interface CatalogProps {
  entries: IntegrationCatalogView[];
  api: Daemon | null;
  actions?: Actions;
  secrets: VaultSecretMetadata[];
  stdio: boolean;
  manage?: (() => void) | undefined;
}

function PluginRow({ entry, api, actions, secrets }: Pick<CatalogProps, "api" | "actions" | "secrets"> & {
  entry: IntegrationCatalogView;
}) {
  const [open, toggle] = useState(false);
  const [router, change] = useState("");
  if (entry.id === "filesystem_stdio") return null;
  const name = cards[entry.id][2];
  const hint = guided[entry.id];
  const connected = entry.installedServerIds.includes(entry.defaultServerId);
  const url = entry.defaultEndpointUrl ?? router.trim();
  const host = httpsHost(url);
  const valid = entry.defaultEndpointUrl || (host === "backend.composio.dev" &&
    /^https:\/\/backend\.composio\.dev\/tool_router\/[a-zA-Z0-9_-]+\/mcp\/?$/.test(url));
  const header = entry.vaultHeader ?? "authorization";
  return (
    <article className="plugin">
      <button className="catalog-row" aria-expanded={open} onClick={() => toggle(!open)}>
        <CardTitle entry={entry} />
        <span className={"connect-pill" + (connected ? " connected" : "")}>
          {connected ? <><Check /> Conectada</> : "Conectar"}
        </span>
      </button>
      {open && (connected ? (
        <small>Se cambia en Ajustes, Servidores y permisos de apps.</small>
      ) : !api || !actions ? (
        <small>Conecta tu Mac para preparar {name}.</small>
      ) : (
        <form className="stack" autoComplete="off" onSubmit={async (event) => {
          event.preventDefault();
          if (!valid) return;
          const form = event.currentTarget;
          const ok = await actions.run(async () => {
            await api.install({
              integrationId: entry.id,
              ...(entry.defaultEndpointUrl ? {} : { endpointUrl: url }),
              ...integrationCredential(readCredential(form), header),
              discoverTools: false
            });
            actions.note(name + " conectada.");
          });
          if (ok) toggle(false);
        }}>
          {entry.defaultEndpointUrl ? <small>{hint}</small> : <>
            <small>Conecta {hint} en Composio. Copia el enlace del Tool Router con {hint} activado y pega la clave del proyecto.</small>
            <label>Enlace del Tool Router de Composio
              <input type="url" value={router} onChange={(event) => change(event.target.value)}
                autoCapitalize="none" spellCheck={false} required maxLength={2048}
                placeholder="https://backend.composio.dev/tool_router/…/mcp" />
            </label>
            {router && !valid && <small role="alert">Usa el enlace del Tool Router de backend.composio.dev.</small>}
          </>}
          {valid && <Credential key={host} host={host} secrets={secrets} header={header} />}
          <button className="primary" disabled={!valid}>Conectar {name}</button>
        </form>
      ))}
    </article>
  );
}

function Browse({
  entries,
  manage,
  ...props
}: CatalogProps) {
  const [selected, select] = useState<string>();
  const focus = useReturnFocus();
  const [query, search] = useState("");
  const entry = entries.find((item) => item.id === selected);
  const google =
    props.api?.localOwner && "google workspace gmail calendar drive".includes(query.trim().toLowerCase());
  const order = Object.keys(cards);
  const visible = entries.filter((item) => manage || (!item.requiresStdioOptIn &&
    (!props.api?.localOwner || item.category !== "google_workspace" || item.id === "google_sheets")));
  const items = visible
    .filter((item) => {
      const [, , name, description] = cards[item.id];
      return [item.name, name, description].join(" ").toLowerCase().includes(query.trim().toLowerCase());
    })
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  if (entry && manage)
    return (
      <Install
        {...props}
        entry={entry}
        back={() => {
          focus.remember(entry.id);
          select(undefined);
        }}
        manage={manage}
      />
    );
  return (
    <>
      <label className="catalog-search">
        <Search />
        <input
          type="search"
          aria-label="Buscar apps"
          placeholder="Buscar apps"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {google && props.api && <GoogleConnect api={props.api} />}
      {!manage && <section className="plugin-list">
        {items.map((item) => <PluginRow key={item.id} {...props} entry={item} />)}
      </section>}
      {manage && (["Google Workspace", "Más apps"] as const).map((group) => {
        const groupItems = items.filter(
          (item) => (group === "Google Workspace") === (item.category === "google_workspace")
        );
        return (
          groupItems.length > 0 && (
            <section key={group} className="catalog-group">
              <h3>{group === "Google Workspace" ? "Google Workspace, a mano" : group}</h3>
              {groupItems.map((item) => (
                <button
                  key={item.id}
                  ref={focus.restore(item.id)}
                  className="catalog-row"
                  onClick={() => {
                    props.actions?.note("");
                    select(item.id);
                  }}
                >
                  <CardTitle entry={item} />
                  {item.installedServerIds.includes(item.defaultServerId) ? (
                    <span className="badge good">
                      <Check /> Instalada
                    </span>
                  ) : item.requiresStdioOptIn && !props.stdio ? (
                    <span className="badge">Apagado</span>
                  ) : (
                    <ChevronRight />
                  )}
                </button>
              ))}
            </section>
          )
        );
      })}
      {!items.length && !google && <Siesta doll="mio" title="Aquí no hay nada">No hay ninguna app así.</Siesta>}
    </>
  );
}

export function Catalog({ manage, ...props }: ToolProps & { manage?: () => void }) {
  const api = props.w.api;
  if (!api)
    return (
      <div className="stack controls">
        <Browse
          api={null}
          secrets={[]}
          manage={manage}
          stdio={false}
          entries={INTEGRATION_CATALOG.map((entry) => ({ ...entry, installedServerIds: [] }))}
        />
      </div>
    );
  return (
    <Resource {...props} load={() => Promise.all([api.catalog(), api.vaultSecrets()])}>
      {([catalog, secrets], actions) => (
        <Browse {...catalog} api={api} secrets={secrets} actions={actions} manage={manage} />
      )}
    </Resource>
  );
}

export function Discover({
  api,
  server,
  run,
  note
}: {
  api: Daemon;
  server: McpServerRecord;
  run: Actions["run"];
  note: Actions["note"];
}) {
  const [preview, show] = useState<McpDiscoveryResult>();
  const registered = new Map(server.tools.map((tool) => [tool.name.toLowerCase(), classifyMcpTool(tool)]));
  return (
    <div className="stack">
      <button
        className="pill"
        onClick={() =>
          run(async () => {
            show(undefined);
            show(await api.discover(server.id));
          }, false)
        }
      >
        <Search /> Buscar herramientas
      </button>
      {preview && (
        <section className="item stack">
          <b>Vista previa · {preview.discoveredTools.length} herramientas</b>
          {!!preview.skippedInvalidTools && (
            <small>{preview.skippedInvalidTools} herramientas no válidas, sin añadir.</small>
          )}
          {preview.truncated && <small>La lista está incompleta: ha llegado al límite.</small>}
          <small>
            Las nuevas piden permiso, aunque el servidor diga que solo miran. Al usarlas se vuelve a pedir la lista.
          </small>
          <div className="tool-results">
            {preview.discoveredTools.map((tool) => {
              const current = registered.get(tool.name.toLowerCase());
              return (
                <div className="tool-line" key={tool.name}>
                  <span>
                    {tool.name}
                    {!current && tool.suggestedReadOnly && <small>Solo mira</small>}
                  </span>
                  <span className={"badge " + ((current ?? tool.toolClass) === "destructive" ? "warn" : "")}>
                    {current ? "Ahora · " + say(current) : say(tool.toolClass)}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="row wrap">
            <button className="pill" onClick={() => show(undefined)}>
              Descartar
            </button>
            <button
              className="primary"
              disabled={!preview.discoveredTools.length}
              onClick={() =>
                run(async () => {
                  const result = await api.discover(server.id, true);
                  show(undefined);
                  note(
                    server.name +
                      " · " +
                      result.registeredToolsCount +
                      " herramientas añadidas." +
                      (result.truncated ? " Ha llegado al límite." : "")
                  );
                })
              }
            >
              Usar estas herramientas
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
