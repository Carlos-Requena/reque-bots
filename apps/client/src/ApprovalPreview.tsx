import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { APP_CATALOG, findToolApp, McpApprovalParametersSchema, type PendingApprovalRecord } from "@requena-bots/shared";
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
    ? visibleText(target.host) : "Unknown target";
}

function toolInfo(entry: unknown) {
  const slug = isObject(entry) && entry.tool_slug;
  const name = typeof slug === "string" ? slug : "";
  const id = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(name) && findToolApp(name);
  if (!id) return { ...appPresentation("", "Unknown tool"), entry, warning: true };
  const app = APP_CATALOG[id];
  const prefix = app.toolkits.find((prefix) => name.startsWith(prefix + "_")) + "_";
  const action = name.slice(name.startsWith(prefix + prefix) ? prefix.length * 2 : prefix.length);
  return { ...appPresentation(id, app.name), action: readable(action.toLowerCase()), entry,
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
  ["recipient_email", "To"], ["to", "To"], ["to_recipients", "To"], ["cc", "Cc"], ["cc_recipients", "Cc"],
  ["bcc", "Bcc"], ["bcc_recipients", "Bcc"],
  ["subject", "Subject"], ["body", "Body"]
]);

function FieldValue({ value, depth }: { value: unknown; depth: number }) {
  if (Array.isArray(value) || isObject(value)) {
    if (!Object.keys(value).length) return <small>{Array.isArray(value) ? "Empty list" : "Empty object"}</small>;
    if (depth >= 4) return <small>Nested values in technical details</small>;
    if (Array.isArray(value)) return <ul>{value.map((item, index) =>
      <li key={index}><FieldValue value={item} depth={depth + 1} /></li>)}</ul>;
    return <Fields data={value} depth={depth + 1} />;
  }
  const plain = typeof value === "string" && value && value === value.trim() &&
    !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(value) && !/\\u[0-9a-f]{4}/i.test(value);
  return plain ? visibleText(value) : requestJson(value);
}

function Fields({ data, extra, mail, requestOptions, depth = 0 }: {
  data: Record<string, unknown>; extra?: string; mail?: boolean; requestOptions?: boolean; depth?: number;
}) {
  const entries = Object.entries(data);
  if (!entries.length) return extra ? null : <small>No arguments</small>;
  if (requestOptions && entries.length === 1 && entries[0]?.[0] === "session_id")
    return <small>Session ID included in technical details</small>;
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
        const label = session ? "Session" : (mail && mailFields.get(key)) ||
          (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(key) ? readable(key) : requestJson(key));
        const body = mail && key === "body";
        const wide = body || label.length > 16 || isObject(value) ||
          (typeof value === "string" && (value.length > 80 || value.includes("\n")));
        return <Fragment key={key}>
          <dt title={session ? undefined : visibleText(key)} data-wide={wide}>{label}</dt>
          <dd dir="auto" data-body={body}>
            {session ? <small>Included in technical details</small> :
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
      <h3>Missing or malformed tools</h3>
      {raw !== undefined && <div className="request-json">{requestJson(raw)}</div>}
    </section>}
    {tools.map((tool, index) => {
      const { entry } = tool;
      if (!isObject(entry)) return <section key={index}>
        <h3>{index + 1}. Malformed tool</h3>
        <div className="request-json">{requestJson(entry)}</div>
      </section>;
      const { tool_slug: slug, arguments: args, ...extra } = entry;
      return <section key={index}>
        {tools.length > 1 && <RequestHeading tool={tool} number={index + 1} />}
        {!tool.view && <div className="request-json">{slug === undefined ? "Missing tool_slug" : requestJson(slug)}</div>}
        {args === undefined ? <small>No arguments supplied</small> : isObject(args) ?
          <Fields data={args} mail={tool.view === "mail"} /> : <>
            <b className="extra-options">Malformed arguments</b>
            <div className="request-json">{requestJson(args)}</div>
          </>}
        <Fields data={extra} extra="Extra tool options" />
      </section>;
    })}
    {!!Object.keys(options).length && <section><Fields data={options} extra="Extra request options" requestOptions /></section>}
  </>;
}

export function RequestScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState("");
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const remaining = node.scrollHeight - node.clientHeight;
      setHint(!remaining ? "" : remaining > node.scrollTop + 1 ? "Scroll for more ↓" : "End of request");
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
    <div className="request-scroll" ref={ref} tabIndex={0} role="region" aria-label="Review request">
      <div>{children}</div>
    </div>
    {hint && <div className="request-more">{hint}</div>}
  </>;
}
