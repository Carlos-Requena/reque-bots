import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { APP_CATALOG, findToolApp, McpApprovalParametersSchema, type PendingApprovalRecord } from "@requena-bots/shared";

const execute = "COMPOSIO_MULTI_EXECUTE_TOOL";

export function isExecution(record: PendingApprovalRecord) {
  return record.actionKey.endsWith("." + execute) && record.actionKey.startsWith("mcp.");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function executionTarget(record: PendingApprovalRecord) {
  const { target } = record.parameters;
  return isObject(target) && typeof target.host === "string" && target.host
    ? visibleText(target.host) : "Unknown target";
}

function toolInfo(entry: unknown) {
  const slug = isObject(entry) && entry.tool_slug;
  if (typeof slug !== "string" || !/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(slug))
    return { app: "Unknown tool", label: "Unknown tool", entry };
  const id = findToolApp(slug);
  if (!id) return { app: "Unknown tool", label: "Unknown tool · " + readable(slug.toLowerCase()), entry };
  const app = APP_CATALOG[id];
  const prefix = app.toolkits.find((name) => slug.startsWith(name + "_")) + "_";
  const name = slug.slice(prefix.length);
  const action = name.startsWith(prefix) ? name.slice(prefix.length) : name;
  return { app: app.name, label: app.name + " · " + readable(action.toLowerCase()), entry };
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
  const apps = [...new Set(tools.map((tool) => tool.app))];
  return { tools, args, summary: apps.length > 2 ? apps.length + " apps" : apps.join(" + ") || "Composio" };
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

function Fields({ data, extra }: { data: Record<string, unknown>; extra?: string }) {
  const entries = Object.entries(data);
  if (!entries.length) return extra ? null : <small>No arguments</small>;
  return <>
    {extra && <b className="extra-options">{extra}</b>}
    <dl className="request-fields">
      {entries.map(([key, value]) => {
        const label = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(key)
          ? extra ? key : readable(key)
          : requestJson(key);
        const plain = typeof value === "string" && value && value === value.trim() &&
          !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/.test(value) && !/\\u[0-9a-f]{4}/i.test(value);
        const text = plain ? visibleText(value) : requestJson(value);
        return <Fragment key={key}>
          <dt title={visibleText(key)} data-wide={label.length > 16 || text.length > 80 || text.includes("\n")}>{label}</dt>
          <dd dir="auto" data-json={!plain}>{text}</dd>
        </Fragment>;
      })}
    </dl>
  </>;
}

type Preview = NonNullable<ReturnType<typeof composioApproval>>;

export function ApprovalPreview({ preview }: { preview: Preview }) {
  const { tools, args } = preview;
  const { tools: raw, ...options } = args;
  return <>
    {!tools.length && <section>
      <h3>Missing or malformed tools</h3>
      {raw !== undefined && <div className="request-json">{requestJson(raw)}</div>}
    </section>}
    {tools.map(({ label, entry }, index) => {
      const number = tools.length > 1 ? (index + 1) + ". " : "";
      if (!isObject(entry)) return <section key={index}>
        <h3>{number}Malformed tool</h3>
        <div className="request-json">{requestJson(entry)}</div>
      </section>;
      const { tool_slug: slug, arguments: args, ...extra } = entry;
      return <section key={index}>
        <h3>{number}{label}</h3>
        <div className="request-slug">{typeof slug === "string" && /^[A-Z0-9_]+$/.test(slug)
          ? slug : slug === undefined ? "Missing tool_slug" : requestJson(slug)}</div>
        {args === undefined ? <small>No arguments supplied</small> : isObject(args) ? <Fields data={args} /> : <>
          <b className="extra-options">Malformed arguments</b>
          <div className="request-json">{requestJson(args)}</div>
        </>}
        <Fields data={extra} extra="Extra tool options" />
      </section>;
    })}
    {!!Object.keys(options).length && <section><Fields data={options} extra="Extra request options" /></section>}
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
