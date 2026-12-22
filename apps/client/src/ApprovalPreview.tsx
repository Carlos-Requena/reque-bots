import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { APP_CATALOG, findToolApp, McpApprovalParametersSchema, type KnownAppId, type PendingApprovalRecord } from "@requena-bots/shared";
import { deedOf, fieldLabel, own } from "./labels.js";
import { appPresentation } from "./ResultCard.js";

const execute = "COMPOSIO_MULTI_EXECUTE_TOOL";

export function isExecution(record: PendingApprovalRecord) {
  return record.actionKey.endsWith("." + execute) && record.actionKey.startsWith("mcp.");
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function executionTarget(record: PendingApprovalRecord) {
  const { target } = record.parameters;
  return isObject(target) && typeof target.host === "string" && target.host
    ? visibleText(target.host) : "Destino desconocido";
}

function toolInfo(entry: unknown) {
  const slug = isObject(entry) && entry.tool_slug;
  const name = typeof slug === "string" ? slug : "";
  if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(name)) return { ...appPresentation("", "Herramienta desconocida"), entry, warning: true };
  const id = findToolApp(name);
  if (!id) {
    const [kit = "", ...rest] = name.split("_");
    const action = rest.join("_");
    return { ...appPresentation("", readable(kit.toLowerCase())), action: deedOf(action) ?? readable(action.toLowerCase()), entry, warning: true };
  }
  const app = APP_CATALOG[id];
  const prefix = app.toolkits.find((prefix) => name.startsWith(prefix + "_")) + "_";
  const action = name.slice(name.startsWith(prefix + prefix) ? prefix.length * 2 : prefix.length);
  return { ...appPresentation(id, app.name), action: deedOf(action) ?? readable(action.toLowerCase()), entry,
    warning: isObject(entry) && entry.arguments !== undefined && !isObject(entry.arguments) };
}

export function composioApproval(record: PendingApprovalRecord) {
  if (!isExecution(record)) return;
  const parsed = McpApprovalParametersSchema.safeParse(record.parameters);
  if (!parsed.success) return;
  const { target } = parsed.data;
  if (target.host !== "connect.composio.dev" || target.toolName !== execute ||
    record.actionKey !== "mcp." + target.serverId + "." + execute ||
    !target.destination.startsWith("https://connect.composio.dev/")) return;
  const args = record.parameters.arguments;
  if (!isObject(args)) return;
  const tools = Array.isArray(args.tools) ? args.tools.map(toolInfo) : [];
  const apps = [...new Set(tools.map((tool) => tool.label))];
  const warning = !tools.length || tools.some((tool) => tool.warning);
  return { tools, args, warning, summary: apps.length > 2 ? apps.length + " apps" : apps.join(" + ") || "Composio" };
}

const APP_HOSTS: Readonly<Record<string, readonly KnownAppId[]>> = {
  "gmail.googleapis.com": ["gmail"], "www.googleapis.com": ["google_calendar", "google_drive"],
  "api.githubcopilot.com": ["github"], "mcp.notion.com": ["notion"]
};

/**
 * One tool of a server that is not Composio: what it does, where it goes and with what data. Any server
 * can name its tools after an app, so the app is only shown when the request goes to its own address.
 */
export function directApproval(record: PendingApprovalRecord) {
  if (isExecution(record)) return;
  const parsed = McpApprovalParametersSchema.safeParse(record.parameters);
  if (!parsed.success) return;
  const { arguments: data, target } = parsed.data;
  if (record.actionKey !== "mcp." + target.serverId + "." + target.toolName) return;
  const app = findToolApp(target.toolName);
  const prefix = app && APP_CATALOG[app].toolkits.find((name) => target.toolName.startsWith(name + "_"));
  const action = prefix ? target.toolName.slice(prefix.length + 1) : target.toolName;
  const trusted = !!app && !!own(APP_HOSTS, target.host)?.includes(app) && target.destination.startsWith("https://" + target.host + "/");
  const { label, Icon } = trusted ? appPresentation(app, APP_CATALOG[app].name) : appPresentation("", target.serverId);
  return { label, Icon, trusted, isMail: app === "gmail", data, host: target.host, title: deedOf(action) ?? readable(action.toLowerCase()) };
}

function escapeCharacter(char: string) {
  return char.split("").map((part) => "\\u" + part.charCodeAt(0).toString(16).padStart(4, "0")).join("");
}

export function visibleText(text: string) {
  return text.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cc}\p{Cs}\p{Zs}]/gu,
    (char) => char === " " || char === "\n" ? char : escapeCharacter(char));
}

export function requestJson(value: unknown) {
  return visibleText(JSON.stringify(value, null, 2));
}

function readable(key: string) {
  return key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
}

const mailFields = new Map([
  ["recipient_email", "Para"], ["to", "Para"], ["to_recipients", "Para"], ["cc", "Copia"], ["cc_recipients", "Copia"],
  ["bcc", "Copia oculta"], ["bcc_recipients", "Copia oculta"],
  ["subject", "Asunto"], ["body", "Mensaje"]
]);

function FieldValue({ value, depth }: { value: unknown; depth: number }) {
  if (Array.isArray(value) || isObject(value)) {
    if (!Object.keys(value).length) return <small>{Array.isArray(value) ? "Lista vacía" : "Vacío"}</small>;
    if (depth >= 4) return <small>El resto está en los detalles técnicos</small>;
    if (Array.isArray(value)) return <ul>{value.map((item, index) =>
      <li key={index}><FieldValue value={item} depth={depth + 1} /></li>)}</ul>;
    return <Fields data={value} depth={depth + 1} />;
  }
  const plain = typeof value === "string" && value && value === value.trim() &&
    !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(value) && !/\\u[0-9a-f]{4}/i.test(value);
  if (plain && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && !Number.isNaN(Date.parse(value)))
    return <time dateTime={value} title={value}>{new Date(value).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })}</time>;
  return plain ? visibleText(value) : requestJson(value);
}

function Fields({ data, extra, mail, requestOptions, depth = 0 }: {
  data: Record<string, unknown>; extra?: string; mail?: boolean; requestOptions?: boolean; depth?: number;
}) {
  const entries = Object.entries(data);
  if (!entries.length) return extra ? null : <small>Sin datos</small>;
  if (requestOptions && entries.length === 1 && entries[0]?.[0] === "session_id")
    return <small>El identificador de sesión está en los detalles técnicos</small>;
  if (mail) {
    const order = [...mailFields.keys()];
    const rank = (key: string) => mailFields.has(key) ? order.indexOf(key) : order.length;
    entries.sort(([a], [b]) => rank(a) - rank(b));
  }
  return <>
    {extra && <b className="extra-options">{extra}</b>}
    <dl className="request-fields">
      {entries.map(([key, value]) => {
        const session = requestOptions && key === "session_id";
        const label = session ? "Sesión" : (mail && mailFields.get(key)) || fieldLabel(key) ||
          (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(key) ? readable(key) : requestJson(key));
        const body = mail && key === "body";
        const wide = body || label.length > 16 || isObject(value) ||
          (typeof value === "string" && (value.length > 80 || value.includes("\n")));
        return <Fragment key={key}>
          <dt title={session ? undefined : visibleText(key)} data-wide={wide}>{label}</dt>
          <dd dir="auto" data-body={body}>
            {session ? <small>En los detalles técnicos</small> :
              body && typeof value === "string" && value.trim() ? visibleText(value) :
                <FieldValue value={value} depth={depth} />}
          </dd>
        </Fragment>;
      })}
    </dl>
  </>;
}

type Preview = NonNullable<ReturnType<typeof composioApproval>>;

export function RequestHeading({ tool, number }: { tool: Preview["tools"][number]; number?: number }) {
  const { Icon, label } = tool;
  return <div className="request-heading">
    <Icon aria-hidden="true" />
    <h3>{number && number + ". "}{label}{"action" in tool && " · " + tool.action}</h3>
  </div>;
}

export function ApprovalPreview({ preview }: { preview: Preview }) {
  const { tools, args } = preview;
  const { tools: raw, ...options } = args;
  return <>
    {!tools.length && <section>
      <h3>Faltan herramientas o están mal escritas</h3>
      {raw !== undefined && <div className="request-json">{requestJson(raw)}</div>}
    </section>}
    {tools.map((tool, index) => {
      const { entry } = tool;
      if (!isObject(entry)) return <section key={index}>
        <h3>{index + 1}. Herramienta mal escrita</h3>
        <div className="request-json">{requestJson(entry)}</div>
      </section>;
      const { tool_slug: slug, arguments: args, ...extra } = entry;
      return <section key={index}>
        {tools.length > 1 && <RequestHeading tool={tool} number={index + 1} />}
        {!tool.view && <div className="request-json">{slug === undefined ? "Falta tool_slug" : requestJson(slug)}</div>}
        {args === undefined ? <small>No ha dado datos</small> : isObject(args) ?
          <Fields data={args} mail={tool.view === "mail"} /> : <>
            <b className="extra-options">Datos mal escritos</b>
            <div className="request-json">{requestJson(args)}</div>
          </>}
        <Fields data={extra} extra="Otras opciones de la herramienta" />
      </section>;
    })}
    {!!Object.keys(options).length && <section><Fields data={options} extra="Otras opciones de la petición" requestOptions /></section>}
  </>;
}

export function DirectPreview({ request }: { request: NonNullable<ReturnType<typeof directApproval>> }) {
  return Object.keys(request.data).length ? <Fields data={request.data} mail={request.isMail} /> : null;
}

export function RequestScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState("");
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const remaining = node.scrollHeight - node.clientHeight;
      setHint(!remaining ? "" : remaining > node.scrollTop + 1 ? "Baja para ver más ↓" : "Ya lo has visto todo");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    node.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, []);
  return <>
    <div className="request-scroll" ref={ref} tabIndex={0} role="region" aria-label="Lo que pide">
      <div>{children}</div>
    </div>
    {hint && <div className="request-more">{hint}</div>}
  </>;
}
