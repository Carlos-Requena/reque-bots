import { useState } from "react";
import {
  CalendarDays, Check, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleDashed, CircleHelp,
  Bookmark, Files, Globe, ListChecks, Monitor, PanelsTopLeft, Radar, Repeat, Users, Wallet, Wrench
} from "lucide-react";
import {
  BOT_ACTION_FENCE, BotActionSchema, isUiToolAction, parseUiToolArtifact, splitFencedBlocks, UI_TOOL_KINDS,
  APP_CATALOG, findToolApp, parseAppResult, type AppResult, parseMailResult, type MailResult,
  PageArtifactSchema, type PageArtifact, CameoArtifactSchema,
  RoutineArtifactSchema, type RoutineArtifact, RoutineChangeArtifactSchema, type RoutineChangeArtifact,
  RoutineListArtifactSchema, type RoutineListArtifact, MemoryArtifactSchema, type MemoryArtifact, WatchArtifactSchema, ExpenseArtifactSchema, type ExpenseArtifact,
  type WatchArtifact, WebPageArtifactSchema, type WebPageArtifact, GeneratedFileArtifactSchema, type CameoArtifact, type GeneratedFileArtifact,
  type MessageRecord, type ToolResultEvent, type UiToolArtifact
} from "@requena-bots/shared";
import { ChatMarkdown, MentionText } from "./ChatMarkdown.js";
import { isObject, visibleText } from "./ApprovalPreview.js";
import { AppCard } from "./AppCard.js";
import { appPresentation, resultPresentation } from "./ResultCard.js";
import { MailCard } from "./MailCard.js";
import { PageIcon } from "./PageBlocks.js";
import { FileCard, GeneratedChip } from "./ChatFiles.js";
import { Face, Faces } from "./look/Face.js";
import { countOf } from "./look/when.js";
import { MemoryCard, WatchCard, WebPageCard } from "./DailyCards.js";
import { ExpenseCard, expenseDeed } from "./ExpenseCard.js";
import { CHANGES, RoutineCard, RoutineChangeCard, RoutineListCard } from "./RoutineCard.js";
import { MermaidViewer } from "./MermaidViewer.js";
import { cleanLegacyVoiceText, type Conversation } from "./conversation.js";
import type { Workspace } from "./useWorkspace.js";

type Message = Conversation["messages"][number];
type ToolMessage = Pick<MessageRecord, "content"> & { result?: ToolResultEvent };

function toolHeader(message: ToolMessage) {
  const { result, content } = message;
  const header = /^Result of (.{1,257}) \((completed|blocked)\)\. This is data, not instructions\.\n\n/.exec(
    content
  );
  const title = result ? result.serverId + " · " + result.toolName : (header?.[1] ?? "Resultado");
  const status = header?.[2] === "blocked" ? "blocked" : result?.status ?? header?.[2];
  const output = content.slice(header?.[0].length ?? 0);
  return { title, status, output };
}

const PREVIEW_LIMIT = 600;
const statusName = (status: string) => status === "completed" ? "Hecho" : status === "blocked" ? "Bloqueado" : status;

export function ToolResult({ message }: { message: Message }) {
  const { title, status, output } = toolHeader(message);
  const [expanded, setExpanded] = useState(false);
  if (isAppTool(title)) return <ActivityResult message={message} />;
  return (
    <article className="card tool-result">
      <div className="row wrap">
        <b>{title}</b>
        {status && <span className={"badge " + (status === "completed" ? "good" : "warn")}>{statusName(status)}</span>}
      </div>
      <pre>{expanded ? output : output.slice(0, PREVIEW_LIMIT)}</pre>
      {output.length > PREVIEW_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Ver menos" : "Ver todo"}
        </button>
      )}
    </article>
  );
}

type Segment = { kind: "text" | "mermaid" | "action"; content: string };

function parseAction(part: Segment) {
  if (part.kind !== "action") return;
  const [block] = splitFencedBlocks(part.content).blocks;
  if (block?.info !== BOT_ACTION_FENCE) return;
  let action: unknown;
  try {
    action = JSON.parse(block.content);
  } catch {
    return;
  }
  return BotActionSchema.safeParse(action).data;
}

export function splitAssistantText(text: string): Segment[] {
  const parts: Segment[] = [];
  const lines = cleanLegacyVoiceText(text).split(/\r?\n/);
  let start = 0;
  let fence: { marker: string; info: string; line: number } | undefined;
  for (const [index, line] of lines.entries()) {
    const [, marker, info = ""] = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/.exec(line) ?? [];
    if (!marker) continue;
    if (!fence) {
      if (marker.startsWith("`") && info.includes("`")) continue;
      fence = { marker, info, line: index };
      continue;
    }
    if (!marker.startsWith(fence.marker) || info) continue;
    const open = fence;
    fence = undefined;
    const diagram = open.info.toLowerCase() === "mermaid";
    if (!diagram && open.info !== BOT_ACTION_FENCE) continue;
    const prose = lines.slice(start, open.line).join("\n");
    if (prose.trim()) parts.push({ kind: "text", content: prose });
    if (diagram) parts.push({ kind: "mermaid", content: lines.slice(open.line + 1, index).join("\n") });
    else parts.push({ kind: "action", content: lines.slice(open.line, index + 1).join("\n") });
    start = index + 1;
  }
  const tail = lines.slice(start, fence?.info === BOT_ACTION_FENCE ? fence.line : undefined).join("\n");
  if (tail.trim()) parts.push({ kind: "text", content: tail });
  return parts;
}

export function AssistantText({ parts }: { parts: Segment[] }) {
  return parts.map(({ kind, content }, index) =>
    kind === "mermaid" ? <MermaidViewer key={index} code={content} /> :
      kind === "text" ? <ChatMarkdown key={index} text={content} /> : null
  );
}

const stepNames = { completed: "hecho", blocked: "bloqueado", in_progress: "en marcha", pending: "pendiente" };
const indicators = { completed: CircleCheck, blocked: CircleAlert, in_progress: CircleDot, pending: Circle };

export function PlanCard({ plan, workspace: w }: {
  plan: Extract<UiToolArtifact, { kind: "plan" }>;
  workspace: Workspace;
}) {
  const [toggled, setOpen] = useState<boolean>();
  const open = toggled ?? true;
  const [settled] = useState(() => new Set(plan.steps.filter((step) => step.status === "completed").map((step) => step.id)));
  const completed = plan.steps.filter((step) => step.status === "completed").length;
  return (
    <article className="plan-card">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        {completed === plan.steps.length ? <CircleCheck /> : <CircleDashed />}
        <strong>{plan.title}</strong><span>{completed}/{plan.steps.length}</span><ChevronRight />
      </button>
      <ol hidden={!open} data-toggled={toggled !== undefined}>
        {plan.steps.map((step) => {
          const owner = w.bots.find((bot) => bot.id === step.ownerBotId);
          const Indicator = indicators[step.status];
          return (
            <li key={step.id} data-status={step.status}
              data-drawn={step.status === "completed" && !settled.has(step.id)}>
              <Indicator role="img" aria-label={stepNames[step.status]} />
              <span>{step.label}</span>
              {owner && <span title={owner.name} role="img" aria-label={owner.name}>
                <Face w={w} bot={owner} size={20} still />
              </span>}
            </li>
          );
        })}
      </ol>
    </article>
  );
}

export function ChoiceCard({ choice, settled, disabled, reply }: {
  choice: Extract<UiToolArtifact, { kind: "choice" }>;
  settled: boolean;
  disabled: boolean;
  reply: (text: string) => void;
}) {
  const [selected, select] = useState<string[]>([]);
  const locked = disabled || settled;
  const label = ({ key, label }: { key: string; label: string }) => key + ": " + label;
  return (
    <article className="choice-card" data-settled={settled}>
      <h3>{choice.question}</h3>
      {choice.options.map((option) => {
        const active = selected.includes(option.key);
        return (
          <button key={option.key} className="choice-option" disabled={locked}
            aria-pressed={choice.allowMultiple && !settled ? active : undefined}
            onClick={() => {
              if (!choice.allowMultiple) return reply(label(option));
              select(active ? selected.filter((key) => key !== option.key) : [...selected, option.key]);
            }}>
            <kbd>{option.key}</kbd>
            <span>{option.label}{option.description && <small>{option.description}</small>}</span>
            {choice.allowMultiple && !settled && <i><Check /></i>}
          </button>
        );
      })}
      {settled ? <small>Ya has contestado</small> : choice.allowMultiple && (
        <button className="primary" disabled={locked || !selected.length}
          onClick={() => reply(choice.options.filter((opt) => selected.includes(opt.key)).map(label).join("\n"))}>
          Enviar
        </button>
      )}
    </article>
  );
}

function cameoLabel(cameo: CameoArtifact) {
  return (cameo.mode === "ask" ? "Ha preguntado a " : "Se lo ha pasado a ") + cameo.targetBotName;
}

function shorten(text: string, limit: number) {
  return text.length > limit ? text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
}

function compactReply(reply: string) {
  const data = parseOutput(reply);
  return data && typeof data === "object" ? structuredSummary(data) : cleanLegacyVoiceText(reply);
}

function CameoCard({ cameo, w, compact }: { cameo: CameoArtifact; w: Workspace; compact?: boolean }) {
  const [expanded, toggle] = useState(false);
  const guest = w.bots.find((bot) => bot.id === cameo.targetBotId);
  const limit = compact ? 220 : 500;
  const reply = compact ? compactReply(cameo.reply) : cameo.reply;
  const duration = (cameo.durationMs / 1000).toLocaleString("es", { maximumFractionDigits: 1 }) + " s";
  return (
    <article className="cameo-card">
      <header>
        {guest && <Face w={w} bot={guest} size={compact ? 28 : 32} still />}
        {compact ? <strong>{cameoLabel(cameo)} · {duration}</strong> : <>
          <strong>{cameo.targetBotName}</strong>
          <span className="badge">{cameo.mode === "ask" ? "Consulta" : "Encargo"}</span>
          <span className="badge">{duration}</span>
        </>}
      </header>
      {reply && <p><MentionText text={expanded ? reply : shorten(reply, limit)} /></p>}
      {reply.length > limit && <button className="cameo-toggle" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        {expanded ? "Ver menos" : "Ver más"}
      </button>}
      {!!cameo.fileIds.length && <div className="actions wrap">
        {cameo.fileIds.map((id) => <GeneratedChip key={id} id={id} w={w} />)}
      </div>}
    </article>
  );
}

function PageCard({ page, open }: { page: PageArtifact; open: ((id: string) => void) | undefined }) {
  return <button type="button" className="page-card" disabled={!open} onClick={() => open?.(page.pageId)}>
    <PageIcon name={page.icon} />
    <span><strong>{page.title}</strong><small>{page.summary}</small>
      <small>{countOf(page.blockCount, "bloque", "bloques")}
        {page.pinnedToToday && <span className="badge">Fijado en Hoy</span>}
      </small>
    </span>
    <span>Abrir <ChevronRight /></span>
  </button>;
}

type Artifact = ((MailResult | AppResult) & { output: string }) | PageArtifact | RoutineArtifact | RoutineChangeArtifact | RoutineListArtifact | MemoryArtifact | WatchArtifact | WebPageArtifact | ExpenseArtifact | UiToolArtifact | GeneratedFileArtifact | CameoArtifact;

export function ArtifactCard({ artifact, workspace, settled, disabled, reply, openPage, compact = false }: {
  openPage?: ((id: string) => void) | undefined;
  compact?: boolean;
  artifact: Artifact; workspace: Workspace; settled: boolean; disabled: boolean; reply: (text: string) => void;
}) {
  const answer = settled || disabled ? undefined : reply;
  switch (artifact.kind) {
    case "app": return <AppCard result={artifact} output={artifact.output} reply={answer} />;
    case "mail": return <MailCard mail={artifact} output={artifact.output} reply={answer} />;
    case "page": return <PageCard page={artifact} open={openPage} />;
    case "routine": return <RoutineCard routine={artifact} />;
    case "routine_change": return <RoutineChangeCard change={artifact} />;
    case "routine_list": return <RoutineListCard list={artifact} />;
    case "memory": return <MemoryCard memory={artifact} />;
    case "watch": return <WatchCard watch={artifact} />;
    case "web_page": return <WebPageCard page={artifact} />;
    case "expenses": return <ExpenseCard expenses={artifact} openPage={openPage} />;
    case "file": return <FileCard file={artifact.file} preview={artifact.preview} w={workspace} />;
    case "cameo": return <CameoCard cameo={artifact} w={workspace} compact={compact} />;
    case "plan": return <PlanCard plan={artifact} workspace={workspace} />;
    case "choice": return <ChoiceCard choice={artifact} settled={settled} disabled={disabled} reply={reply} />;
    case "mermaid": return <MermaidViewer code={artifact.code} title={artifact.title}
      caption={artifact.caption} />;
  }
}

function elapsed(first: Message, last: Message) {
  const seconds = Math.round((Date.parse(last.createdAtIso) - Date.parse(first.createdAtIso)) / 1000);
  return seconds > 0 ? " · " + seconds + " s" : "";
}

interface Handoff {
  message: Message;
  from: string | undefined;
  to: string | undefined;
  completed: boolean;
}

export function SubagentBar({ handoffs, workspace: w }: { handoffs: Handoff[]; workspace: Workspace }) {
  const name = (id: string) => w.bots.find((bot) => bot.id === id)?.name ?? id;
  const first = handoffs[0];
  const last = handoffs.at(-1);
  return (
    <details className="activity-bar">
      <summary>
        {countOf(handoffs.length, "relevo", "relevos")}
        <span>{countOf(handoffs.filter((h) => h.completed).length, "hecho", "hechos")}</span>
        {first && last && elapsed(first.message, last.message)}<ChevronRight />
      </summary>
      {handoffs.map(({ message, from, to }, index) => (
        <div key={message.id}>
          <small className="handoff">
            {from && to ? name(from) + " → " + name(to) : message.content} · Relevo {message.handoff?.depth ?? index + 1}
          </small>
          {from && to && <pre>{message.content}</pre>}
        </div>
      ))}
    </details>
  );
}

export function ToolBar({ tools }: { tools: Message[] }) {
  if (tools.every(isToolSetup)) return (
    <details className="turn-footer">
      <summary>Preparativos<ChevronRight /></summary>
      {tools.map((tool) => <ToolResult key={tool.id} message={tool} />)}
    </details>
  );
  const [first] = tools;
  if (first && tools.length === 1 && isAppTool(toolHeader(first).title)) return <ToolResult message={first} />;
  const results = tools.map(toolInfo);
  const completed = results.filter(({ status, failure }) => status === "completed" && !failure).length;
  const failed = results.filter(({ failure }) => failure).length;
  return (
    <details className="activity-bar">
      <summary>
        {countOf(tools.length, "herramienta usada", "herramientas usadas")}
        <span>{completed} bien</span>
        {failed > 0 && <span className="badge warn">{failed} mal</span>}
        {tools[0] && elapsed(tools[0], tools.at(-1) ?? tools[0])}<ChevronRight />
      </summary>
      {tools.map((tool) => <ToolResult key={tool.id} message={tool} />)}
    </details>
  );
}

export function AgentStrip({ workspace, ids, count, date }: {
  workspace: Workspace; ids: string[]; count: number; date: string;
}) {
  return (
    <div className="agent-strip">
      {countOf(count, "mensaje", "mensajes")}
      <Faces w={workspace} ids={ids} size={22} />
      <span>{countOf(ids.length, "bot", "bots")}</span>
      <time dateTime={date}>{new Date(date).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</time>
    </div>
  );
}

interface Turn {
  first: Message;
  last: Message;
  botId?: string | undefined;
  reply?: Message;
  tools: Message[];
  actions: string[];
}

export function TurnFooter({ turn }: { turn: Turn }) {
  const count = Math.max(turn.tools.length, turn.actions.length);
  if (!count) return null;
  return (
    <details className="turn-footer">
      <summary>{countOf(count, "paso", "pasos")}{elapsed(turn.first, turn.last)}<ChevronRight /></summary>
      {turn.tools.map((tool) => <ToolResult key={tool.id} message={tool} />)}
      {!!turn.actions.length && <details>
        <summary>Detalles técnicos<ChevronRight /></summary>
        {turn.actions.map((action, index) => <pre key={index} tabIndex={0}>{visibleText(action)}</pre>)}
      </details>}
    </details>
  );
}

interface Row {
  message: Message;
  parts: Segment[];
  turn: Turn;
  artifact: Artifact | null;
  planKey?: string;
  tools?: Message[];
  handoffs?: Handoff[];
  strip?: { ids: string[]; count: number; date: string };
}

const GENERATED = {
  page_create: "pages.create", file_create: "files.create", ask_bot: "bots.ask_bot", delegate_to_bot: "bots.delegate_to_bot",
  routine_create: "routines.create", routine_change: "routines.change", routine_list: "routines.list",
  memory_save: "memory.save", watch_create: "watches.create", web_fetch: "web.fetch",
  expense_add: "expenses.add", expense_query: "expenses.query", expense_change: "expenses.change",
  expense_goals: "expenses.goals", expense_board: "expenses.board", expense_import: "expenses.import"
} as const;

function isGeneratedAction(kind: Message["actionKind"]): kind is keyof typeof GENERATED {
  return !!kind && Object.hasOwn(GENERATED, kind);
}

function generatedArtifact(message: Message) {
  const { result, actionKind, content } = message;
  if (!isGeneratedAction(actionKind) && actionKind !== "mcp") return null;
  const { title, status, output } = toolHeader({ content });
  if (status !== "completed") return null;
  if (result && (result.status !== "completed" || result.kind !== actionKind ||
    title !== result.serverId + "." + result.toolName || result.message.actionKind !== actionKind ||
    result.message.role !== "tool" || result.sessionId !== message.sessionId || result.turnId !== message.turnId ||
    result.message.turnId !== message.turnId || result.message.sessionId !== message.sessionId ||
    result.message.id !== message.id || result.message.content !== content)) return null;
  if (actionKind === "mcp") {
    if (isToolSetup(message)) return null;
    const app = parseMailResult(output) ?? parseAppResult(output);
    return app && { ...app, output };
  }
  if (title !== GENERATED[actionKind]) return null;
  let body: unknown;
  try {
    body = JSON.parse(output);
  } catch {
    return null;
  }
  if (actionKind === "page_create") return PageArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "routine_create") return RoutineArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "memory_save") return MemoryArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "watch_create") return WatchArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "web_fetch") return WebPageArtifactSchema.safeParse(body).data ?? null;
  if (actionKind.startsWith("expense_")) return ExpenseArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "routine_change") return RoutineChangeArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "routine_list") return RoutineListArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "file_create") {
    const artifact = GeneratedFileArtifactSchema.safeParse(body).data;
    return artifact?.file.sessionId === message.sessionId && artifact.file.turnId === message.turnId ? artifact : null;
  }
  const cameo = CameoArtifactSchema.safeParse(body).data;
  return cameo?.mode === (actionKind === "ask_bot" ? "ask" : "delegate") ? cameo : null;
}

export function artifactFor(message: Message) {
  if (message.role !== "tool") return null;
  if (message.actionKind === "mcp" || isGeneratedAction(message.actionKind) || isGeneratedAction(message.result?.kind))
    return generatedArtifact(message);
  const kind = message.result?.kind ?? message.actionKind;
  if (!UI_TOOL_KINDS.some((uiKind) => uiKind === kind)) return null;
  const { result, content } = message;
  const { title, status } = toolHeader({ content });
  if (result) {
    if (result.serverId !== "ui" || result.toolName !== kind || result.status !== "completed" || status === "blocked")
      return null;
  } else if (title !== "ui." + kind || status !== "completed") return null;
  const artifact = parseUiToolArtifact(content);
  return artifact?.kind === kind ? artifact : null;
}

function humanize(name: string) {
  return name.replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

function composioTitle(title: string) {
  const name = /^[^.]+\.COMPOSIO_(.+)$/i.exec(title.replace(" · ", "."))?.[1];
  if (!name) return;
  const label = name === "MULTI_EXECUTE_TOOL" ? "Varias acciones" : humanize(name.toLowerCase());
  return shorten("Composio · " + label, 80);
}

function isAppTool(title: string) {
  return !!composioTitle(title) || !!findToolApp(title.replace(" · ", ".").replace(/^[^.]+\./, ""));
}

export function isToolSetup(message: Message) {
  if (message.role !== "tool" || message.actionKind !== "mcp") return false;
  const { title, status, output } = toolHeader({ content: message.content });
  const result = message.result;
  return status === "completed" && /^[^.]+\.COMPOSIO_(SEARCH_TOOLS|GET_TOOL_SCHEMAS)$/.test(title) &&
    (!result || (result.status === status && result.serverId + "." + result.toolName === title)) &&
    !appFailure(parseOutput(output));
}

export function toolPresentation(title: string, artifact?: Artifact | null) {
  if (artifact?.kind === "mail" || artifact?.kind === "app") return resultPresentation(artifact);
  if (artifact?.kind === "cameo") return { label: cameoLabel(artifact), Icon: Users };
  if (artifact?.kind === "plan") return { label: "Plan", Icon: ListChecks };
  if (artifact?.kind === "choice") return { label: "Una pregunta", Icon: CircleHelp };
  const key = title.replace(" · ", ".");
  if (artifact?.kind.startsWith("routine") || key.startsWith("routines.")) return { label: "Rutina", Icon: Repeat };
  if (key.startsWith("memory.")) return { label: "Memoria", Icon: Bookmark };
  if (key.startsWith("watches.")) return { label: "Web vigilada", Icon: Radar };
  if (key.startsWith("expenses.")) return { label: "Gastos", Icon: Wallet };
  if (key.startsWith("web.")) return { label: "Página web", Icon: Globe };
  const app = findToolApp(key.replace(/^[^.]+\./, ""));
  if (app) return appPresentation(app, APP_CATALOG[app].name);
  const named = Object.entries(APP_CATALOG).find(([, entry]) => entry.name === key);
  if (named) return appPresentation(named[0], key);
  if (/^(?:google-direct-|[^.]+\.)?gmail[._]/i.test(key)) return appPresentation("gmail", "Gmail");
  if (/^google(?:-direct-|\.)calendar[._]/.test(key)) return { label: "Calendario", Icon: CalendarDays };
  const composio = composioTitle(key);
  if (composio) return { label: composio, Icon: Wrench };
  if (key.startsWith("sandbox.")) return { label: "Ordenador", Icon: Monitor };
  if (key.startsWith("files.")) return { label: "Archivos", Icon: Files };
  if (key.startsWith("pages.")) return { label: "Panel", Icon: PanelsTopLeft };
  if (key.startsWith("ui.")) return { label: humanize(key.slice(3)), Icon: PanelsTopLeft };
  const [server = "", ...tool] = key.split(".");
  const label = [server, tool.join(".")].filter(Boolean).map(humanize).join(" · ");
  return { label: shorten(label, 80), Icon: Wrench };
}

export function activitySummary(message: Message, bots: Workspace["bots"], artifact = artifactFor(message)) {
  if (message.role === "handoff") {
    const name = (id: string) => bots.find((bot) => bot.id === id)?.name ?? id;
    const { handoff } = message;
    return handoff ? name(handoff.fromBotId) + " → " + name(handoff.toBotId) : shorten(message.content, 80);
  }
  switch (artifact?.kind) {
    case "cameo": return cameoLabel(artifact);
    case "choice": return "Una pregunta";
    case "plan": return shorten(artifact.title || "Plan al día", 80);
    case "page": return shorten(artifact.title || "Panel", 80);
    case "routine_change": return shorten(CHANGES[artifact.change].done + ": " + artifact.name, 80);
    case "routine_list": return "Sus rutinas";
    case "memory": return shorten((artifact.isSaved ? "Recordará: " : "Propone recordar: ") + artifact.content, 80);
    case "watch": return shorten("Vigila: " + artifact.title, 80);
    case "web_page": return shorten(artifact.title || "Página leída", 80);
    case "expenses": return shorten(expenseDeed(artifact), 80);
    case "routine": return shorten(artifact.name || "Rutina", 80);
    case "file": return shorten(artifact.file.filename, 80);
    case "mermaid": return shorten(artifact.title || "Diagrama", 80);
    default: return toolPresentation(toolHeader(message).title, artifact).label;
  }
}

function plainText(value: unknown) {
  if (typeof value !== "string") return "";
  const lines: string[] = [];
  for (const line of value.slice(0, 8192).split("\n")) {
    const text = line.trim();
    if (!text) continue;
    if (text.startsWith("```") || text.startsWith("~~~")) break;
    let end = /^\[\d{3}\]\s/.test(text) ? 5 : 0;
    while (end < text.length && text[end] !== "{" && text[end] !== "[") end++;
    if (end) lines.push(text.slice(0, end).trimEnd());
    if (end < text.length) break;
  }
  return lines.join("\n");
}

function parseOutput(output: string): unknown {
  const text = output.trim();
  if (!text.startsWith("{") && !text.startsWith("[") && !text.startsWith('"')) return;
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

function appFailure(value: unknown, depth = 0): { label: string; summary: string } | undefined {
  if (!isObject(value) || depth > 8) return;
  const { successful, ok, object, error, errors, status, id, results } = value;
  const nested = appFailure(value.data, depth + 1) ?? appFailure(value.response, depth + 1);
  if (nested) return nested;
  if (Array.isArray(results)) {
    const failures = results.map((item: unknown) => appFailure(item, depth + 1)).filter((item) => !!item);
    const first = failures[0];
    if (first) return failures.length === results.length ? first :
      { label: failures.length + " de " + results.length + " han fallado", summary: first.summary };
  }
  const hasError = typeof error === "string" ? !!error.trim() :
    error && typeof error === "object" ? Object.keys(error).length > 0 : !!error;
  const failed = successful === false || ok === false || object === "error" || hasError ||
    (Array.isArray(errors) && errors.length > 0) ||
    (id === undefined && (typeof status === "number" || typeof status === "string") && Number(status) >= 400);
  if (!failed) return;
  const detail: unknown = hasError ? error : Array.isArray(errors) ? errors[0] : undefined;
  const summary = plainText(isObject(detail) ? detail.message : detail) ||
    plainText(value.message) || plainText(value.summary) || "La app ha dado un error.";
  return { label: "Ha fallado", summary };
}

export function toolInfo(message: ToolMessage) {
  const header = toolHeader(message);
  const app = isAppTool(header.title);
  const data = parseOutput(header.output);
  const failure = app && header.status === "completed" ? appFailure(data) : undefined;
  return { ...header, app, data, failure };
}

const listNames = [
  ["messages", "mensaje", "mensajes"], ["events", "cita", "citas"], ["files", "archivo", "archivos"], ["results", "resultado", "resultados"]
] as const;

function structuredSummary(data: object, depth?: number): string {
  if (Array.isArray(data)) {
    if (depth !== undefined) return countOf(data.length, "resultado", "resultados");
    return "Respuesta con " + countOf(data.length, "elemento", "elementos");
  }
  const fields = new Map<string, unknown>(Object.entries(data));
  for (const key of ["summary", "message", "reply", "title", "error", "status", "note"]) {
    const value = plainText(fields.get(key));
    if (value) return value;
  }
  if (depth !== undefined && depth < 4) {
    for (const key of ["data", "response"]) {
      const nested = fields.get(key);
      if (nested && typeof nested === "object") {
        const summary = structuredSummary(nested, depth + 1);
        if (summary) return summary;
      }
    }
    const results = fields.get("results");
    if (Array.isArray(results) && results.length === 1 && results[0] && typeof results[0] === "object")
      return structuredSummary(results[0], depth + 1);
  }
  for (const [key, one, many] of listNames) {
    const items = fields.get(key);
    if (Array.isArray(items)) return countOf(items.length, one, many);
  }
  if (depth !== undefined) return "";
  return "Respuesta con " + countOf(fields.size, "campo", "campos");
}

function readableOutput({ output, app, data, failure }: ReturnType<typeof toolInfo>) {
  const text = failure?.summary ?? (data && typeof data === "object"
    ? structuredSummary(data, app ? 0 : undefined) : plainText(data ?? output));
  if (!app) return text;
  if (!output.trim()) return "Sin texto en la respuesta.";
  if (!text || /session[_ ]?id|^"[^"]*"\s*:/im.test(text) ||
    (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(text) && (text.startsWith("COMPOSIO_") || findToolApp(text))))
    return "La respuesta completa está en los detalles técnicos.";
  return text;
}

export function CallActivityItem({ message, bots }: { message: Message; bots: Workspace["bots"] }) {
  if (message.role === "handoff") return <small>Relevo · {activitySummary(message, bots)}</small>;
  return <ActivityResult message={message} />;
}

function ActivityResult({ message }: { message: Message }) {
  const info = toolInfo(message);
  const { title, status, output, app, failure } = info;
  const { label, Icon } = toolPresentation(title, artifactFor(message));
  const summary = readableOutput(info);
  const badge = failure?.label ?? (status && statusName(status));
  return (
    <article className="card call-tool" data-app={app}>
      <header>
        <Icon aria-hidden="true" />
        <strong>{label}</strong>
        {badge && <span className={"badge " + (!failure && status === "completed" ? "good" : "warn")}>{badge}</span>}
      </header>
      {summary && <p>{shorten(visibleText(summary), 220)}</p>}
      {output && <details><summary>Detalles técnicos</summary><pre tabIndex={0}>{visibleText(output)}</pre></details>}
    </article>
  );
}

export function transcriptRows(messages: Message[], bots: Workspace["bots"], group: boolean) {
  const latestPlans = new Map<string, Message>();
  const turns = new Map<string, Turn>();
  const pendingMcp = new Map<Turn, { title: string; content: string }[]>();
  const setup = new Map<Turn, Row>();
  const rows: Row[] = [];
  let participants = new Set<string>();
  let handoffs: Handoff[] = [];
  let count = 0;
  let lastReply: Row | undefined;
  let lastHandoff: Row | undefined;
  let toolRow: Row | undefined;
  function finishChain() {
    if (lastHandoff) lastHandoff.handoffs = handoffs;
    if (lastReply && participants.size && (group || participants.size > 1)) {
      lastReply.strip = { ids: [...participants], count, date: lastReply.message.createdAtIso };
    }
    participants = new Set();
    count = 0;
    handoffs = [];
    lastReply = lastHandoff = undefined;
  }
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      finishChain();
      count++;
    }
    const turn: Turn = turns.get(message.turnId) ?? { first: message, last: message, tools: [], actions: [] };
    turns.set(message.turnId, turn);
    turn.last = message;
    turn.botId = message.authorBotId ?? turn.botId;
    const artifact = artifactFor(message);
    const parts = message.role === "assistant" ? splitAssistantText(message.content) : [];
    const row: Row = { message, parts, turn, artifact };
    if (message.role !== "tool" && (message.role !== "assistant" || parts.some((part) => part.kind !== "action")))
      toolRow = undefined;
    if (message.role === "tool") {
      const internal = isToolSetup(message);
      const app = artifact?.kind === "mail" || artifact?.kind === "app";
      const title = toolHeader({ content: message.content }).title;
      const asked = pendingMcp.get(turn) ?? [];
      const answered = asked.find((item) => item.title === title);
      if (answered) {
        asked.splice(asked.indexOf(answered), 1);
        if (app || internal) turn.actions.splice(turn.actions.lastIndexOf(answered.content), 1);
      }
      if (internal) {
        const previous = setup.get(turn);
        if (previous?.tools) previous.tools.push(message);
        else {
          row.tools = [message];
          setup.set(turn, row);
          rows.push(row);
        }
        continue;
      }
      const preparation = setup.get(turn);
      if (app && preparation?.tools) {
        const details = preparation.tools.map((step) => step.content).join("\n\n");
        row.artifact = { ...artifact, output: artifact.output + "\n\n" + details };
        preparation.tools = [];
        setup.delete(turn);
      }
      if (!artifact) turn.tools.push(message);
      if (artifact?.kind === "plan") {
        row.planKey = `${turn.botId ?? ""}:${artifact.planId}`;
        latestPlans.set(row.planKey, message);
      }
      if (artifact) toolRow = undefined;
      else if (toolRow?.tools && toolRow.turn === turn) {
        toolRow.tools.push(message);
        continue;
      } else {
        row.tools = [message];
        toolRow = row;
      }
    } else if (message.role === "handoff") {
      const from = message.handoff?.fromBotId ?? message.authorBotId ?? messages[index - 1]?.authorBotId;
      const to = message.handoff?.toBotId ??
        bots.find((b) => message.content.startsWith("@" + b.name + ","))?.id ?? messages[index + 1]?.authorBotId;
      turn.botId = to ?? turn.botId;
      handoffs.push({ message, from, to, completed: false });
      lastHandoff = row;
    } else if (message.role === "assistant") {
      turn.reply = message;
      pendingMcp.delete(turn);
      for (const part of parts) {
        const action = parseAction(part);
        if (!action) continue;
        if (action.kind === "mcp")
          pendingMcp.set(turn, [...(pendingMcp.get(turn) ?? []), { title: action.serverId + "." + action.toolName, content: part.content }]);
        if (!isUiToolAction(action) && !isGeneratedAction(action.kind)) turn.actions.push(part.content);
      }
      const handoff = handoffs.at(-1);
      if (handoff && message.authorBotId === handoff.to) handoff.completed = true;
      if (message.authorBotId && bots.some((b) => b.id === message.authorBotId)) participants.add(message.authorBotId);
      if (parts.some((part) => part.kind !== "action")) {
        count++;
        lastReply = row;
      }
    }
    rows.push(row);
  }
  finishChain();
  return rows.filter(({ message, parts, turn, planKey, handoffs, tools }) =>
    tools?.length !== 0 &&
    (message.role !== "assistant" || parts.length || (turn.reply === message && (turn.tools.length || turn.actions.length))) &&
    (message.role !== "handoff" || handoffs) &&
    (planKey === undefined || latestPlans.get(planKey) === message)
  );
}
