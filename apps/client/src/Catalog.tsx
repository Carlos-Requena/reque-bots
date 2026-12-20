import { useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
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

const cards = {
  google_gmail: [Mail, "coral", "Gmail", "Search threads and prepare replies"],
  google_calendar: [CalendarDays, "blue", "Google Calendar", "Check availability and plan events"],
  google_drive: [HardDrive, "teal", "Google Drive", "Find files and update documents"],
  github: [GitBranch, "ink", "GitHub", "Explore code, issues and pull requests"],
  composio: [Network, "amber", "Composio", "Link apps through one MCP hub"],
  linear: [CircleDashed, "violet", "Linear", "Track and update issues"],
  notion: [FileText, "ink", "Notion", "Search and edit workspace pages"],
  filesystem_stdio: [Folder, "blue", "Local files", "Limit access to selected folders"]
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
          <ChevronLeft /> All integrations
        </button>
      </div>
      <article className="card stack">
        <CardTitle entry={entry} />
        <small>
          {entry.category === "google_workspace"
            ? "Use a Google MCP server or a Composio Tool Router URL and project key. For a shared Google connection, choose Composio in the catalog."
            : entry.setupHint}
        </small>
        <details>
          <summary>{entry.starterTools.length} starter tools</summary>
          {entry.starterTools.map((tool) => (
            <div key={tool.name} className="tool-line">
              <span>{tool.name}</span>
              <span className="badge">{classifyMcpTool(tool)}</span>
            </div>
          ))}
        </details>
        {!api || !actions ? (
          <small>Connect a daemon in Settings to install.</small>
        ) : installed ? (
          <button className="primary" onClick={manage}>
            Manage MCP servers
          </button>
        ) : local && !stdio ? (
          <small className="badge warn">Local stdio is off on this daemon.</small>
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
                    " installed. " +
                    (result.discoveryError
                      ? "Discovery failed. Retry in MCP Servers."
                      : result.discovery?.truncated
                        ? "Only some tools were discovered."
                        : result.server.tools.length + " tools registered.")
                );
              });
              if (ok) back();
            }}
          >
            {local ? (
              <label>
                Allowed directories
                <textarea name="paths" placeholder="One absolute path per line" required />
              </label>
            ) : (
              <>
                <label>
                  HTTPS endpoint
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
                    Authentication
                    <select value={header} onChange={(event) => setHeader(event.target.value)}>
                      <option value="x-api-key">API key (x-api-key)</option>
                      <option value="authorization">Bearer token (authorization)</option>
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
              Discover and register tools now
              <input type="checkbox" name="discover" />
            </label>
            <small>
              {local
                ? "Discovery starts the local server."
                : "Discovery contacts this host with the selected credential."}{" "}
              Leave off to preview tools later in MCP Servers.
            </small>
            <button className="primary" disabled={!local && !host}>
              Install {cards[entry.id][2]}
            </button>
          </form>
        )}
      </article>
    </>
  );
}

function Browse({
  entries,
  manage,
  ...props
}: {
  entries: IntegrationCatalogView[];
  api: Daemon | null;
  actions?: Actions;
  secrets: VaultSecretMetadata[];
  stdio: boolean;
  manage: () => void;
}) {
  const [selected, select] = useState<string>();
  const focus = useReturnFocus();
  const [query, search] = useState("");
  const entry = entries.find((item) => item.id === selected);
  const google =
    props.api?.localOwner && "google workspace gmail calendar drive".includes(query.trim().toLowerCase());
  const order = Object.keys(cards);
  const items = entries
    .filter((item) => {
      const [, , name, description] = cards[item.id];
      return [item.name, name, description].join(" ").toLowerCase().includes(query.trim().toLowerCase());
    })
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  if (entry)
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
          aria-label="Search integrations"
          placeholder="Search integrations"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {google && props.api && <GoogleConnect api={props.api} />}
      {(["Google Workspace", "More integrations"] as const).map((group) => {
        const groupItems = items.filter(
          (item) => (group === "Google Workspace") === (item.category === "google_workspace")
        );
        return (
          groupItems.length > 0 && (
            <section key={group} className="catalog-group">
              <h3>{group === "Google Workspace" ? "Google Workspace · Manual MCP" : group}</h3>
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
                      <Check /> Installed
                    </span>
                  ) : item.requiresStdioOptIn && !props.stdio ? (
                    <span className="badge">Off</span>
                  ) : (
                    <ChevronRight />
                  )}
                </button>
              ))}
            </section>
          )
        );
      })}
      {!items.length && !google && <small role="status">No matching integrations.</small>}
    </>
  );
}

export function Catalog({ manage, ...props }: ToolProps & { manage: () => void }) {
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
        <Search /> Discover tools
      </button>
      {preview && (
        <section className="item stack">
          <b>Preview · {preview.discoveredTools.length} tools</b>
          {!!preview.skippedInvalidTools && (
            <small>{preview.skippedInvalidTools} invalid tools skipped.</small>
          )}
          {preview.truncated && <small>Partial list. The discovery limit was reached.</small>}
          <small>
            New tools need approval, even when the server suggests read-only access. Applying fetches the
            latest list again.
          </small>
          <div className="tool-results">
            {preview.discoveredTools.map((tool) => {
              const current = registered.get(tool.name.toLowerCase());
              return (
                <div className="tool-line" key={tool.name}>
                  <span>
                    {tool.name}
                    {!current && tool.suggestedReadOnly && <small>Suggested read-only</small>}
                  </span>
                  <span className={"badge " + ((current ?? tool.toolClass) === "destructive" ? "warn" : "")}>
                    {current ? "Current · " + current : tool.toolClass}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="row wrap">
            <button className="pill" onClick={() => show(undefined)}>
              Dismiss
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
                      " tools registered." +
                      (result.truncated ? " The discovery limit was reached." : "")
                  );
                })
              }
            >
              Apply latest tools
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
