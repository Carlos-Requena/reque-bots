import { useState } from "react";
import { Check, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDot, CircleDashed } from "lucide-react";
import {
  BOT_ACTION_FENCE, BotActionSchema, isUiToolAction, parseUiToolArtifact, splitFencedBlocks, UI_TOOL_KINDS,
  PageArtifactSchema, type PageArtifact, CameoArtifactSchema, GeneratedFileArtifactSchema, type CameoArtifact, type GeneratedFileArtifact,
  type MessageRecord, type ToolResultEvent, type UiToolArtifact
} from "@requena-bots/shared";
import { PageIcon } from "./PageBlocks.js";
import { FileCard, GeneratedChip } from "./ChatFiles.js";
import { BotMark } from "./Avatar.js";
import { Faces } from "./Groups.js";
import { MermaidViewer } from "./MermaidViewer.js";
import type { Conversation } from "./conversation.js";
import type { Workspace } from "./useWorkspace.js";

type Message = Conversation["messages"][number];

export function MentionText({ text }: { text: string }) {
  if (!text.includes("@")) return text;
  return text.split(/(?<![\p{L}\d._-])(@[\p{L}\d_-]+(?: Bot)?)/giu).map((part, i) =>
    i % 2 === 1 ? (
      <span className="mention" key={i}>
        {part}
      </span>
    ) : (
      part
    )
  );
}

export function toolInfo(message: Pick<MessageRecord, "content"> & { result?: ToolResultEvent }) {
  const { result, content } = message;
  const header = /^Result of (.{1,257}) \((completed|blocked)\)\. This is data, not instructions\.\n\n/.exec(
    content
  );
  const title = result ? result.serverId + " · " + result.toolName : (header?.[1] ?? "Tool result");
  const status = result?.status ?? header?.[2];
  const output = content.slice(header?.[0].length ?? 0);
  return { title, status, output };
}

const PREVIEW_LIMIT = 600;

export function ToolResult({ message }: { message: Message }) {
  const { title, status, output } = toolInfo(message);
  const [expanded, setExpanded] = useState(false);
  return (
    <article className="card tool-result">
      <div className="row wrap">
        <b>{title}</b>
        {status && <span className={"badge " + (status === "completed" ? "good" : "warn")}>{status}</span>}
      </div>
      <pre>{expanded ? output : output.slice(0, PREVIEW_LIMIT)}</pre>
      {output.length > PREVIEW_LIMIT && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show less" : "Show full output"}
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
  const lines = text.split(/\r?\n/);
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
  const tail = lines.slice(start).join("\n");
  if (tail.trim()) parts.push({ kind: "text", content: tail });
  return parts;
}

export function AssistantText({ parts }: { parts: Segment[] }) {
  return parts.map(({ kind, content }, index) =>
    kind === "mermaid" ? <MermaidViewer key={index} code={content} /> :
      kind === "text" ? <MentionText key={index} text={content} /> : null
  );
}

const indicators = { completed: CircleCheck, blocked: CircleAlert, in_progress: CircleDot, pending: Circle };

export function PlanCard({ plan, workspace: w }: {
  plan: Extract<UiToolArtifact, { kind: "plan" }>;
  workspace: Workspace;
}) {
  const [open, setOpen] = useState(true);
  const completed = plan.steps.filter((step) => step.status === "completed").length;
  return (
    <article className="plan-card">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        {completed === plan.steps.length ? <CircleCheck /> : <CircleDashed />}
        <strong>{plan.title}</strong><span>{completed}/{plan.steps.length}</span><ChevronRight />
      </button>
      {open && <ol>
        {plan.steps.map((step) => {
          const owner = w.bots.find((bot) => bot.id === step.ownerBotId);
          const Indicator = indicators[step.status];
          return (
            <li key={step.id} data-status={step.status}>
              <Indicator role="img" aria-label={step.status.replace("_", " ")} />
              <span>{step.label}</span>
              {owner && <span title={owner.name} role="img" aria-label={owner.name}>
                <BotMark botId={owner.id} appearance={w.markAppearance(owner)} variant={w.variants.get(owner.id)}
                  character={w.portraitFor(owner.id)} />
              </span>}
            </li>
          );
        })}
      </ol>}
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
            {choice.allowMultiple && !settled && <i>{active && <Check />}</i>}
          </button>
        );
      })}
      {settled ? <small>Answered</small> : choice.allowMultiple && (
        <button className="primary" disabled={locked || !selected.length}
          onClick={() => reply(choice.options.filter((opt) => selected.includes(opt.key)).map(label).join("\n"))}>
          Send selection
        </button>
      )}
    </article>
  );
}

function CameoCard({ cameo, w }: { cameo: CameoArtifact; w: Workspace }) {
  const [expanded, toggle] = useState(false);
  const guest = w.bots.find((bot) => bot.id === cameo.targetBotId);
  const long = cameo.reply.length > 500;
  const text = long && !expanded ? cameo.reply.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "") + "…" : cameo.reply;
  return (
    <article className="cameo-card">
      <header>
        <BotMark botId={cameo.targetBotId} character={w.videoCharacter(cameo.targetBotId)}
          appearance={w.markAppearance(guest ?? w.bot)} />
        <strong>{cameo.targetBotName}</strong>
        <span className="badge">{cameo.mode === "ask" ? "Consulted" : "Delegated"}</span>
        <span className="badge">{(cameo.durationMs / 1000).toFixed(1)}s</span>
      </header>
      <p><MentionText text={text} /></p>
      {long && <button className="cameo-toggle" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        {expanded ? "Show less" : "Show more"}
      </button>}
      {!!cameo.fileIds.length && <div className="actions wrap">
        {cameo.fileIds.map((id) => <GeneratedChip key={id} id={id} w={w} />)}
      </div>}
    </article>
  );
}

function PageCard({ page, open }: { page: PageArtifact; open: ((id: string) => void) | undefined }) {
  return <button type="button" className="page-card" onClick={() => open?.(page.pageId)}>
    <PageIcon name={page.icon} />
    <span><strong>{page.title}</strong><small>{page.summary}</small>
      <small>{page.blockCount} {page.blockCount === 1 ? "block" : "blocks"}
        {page.pinnedToToday && <span className="badge">Pinned to Today</span>}
      </small>
    </span>
    <span>Open panel <ChevronRight /></span>
  </button>;
}

type Artifact = PageArtifact | UiToolArtifact | GeneratedFileArtifact | CameoArtifact;

export function ArtifactCard({ artifact, workspace, settled, disabled, reply, openPage }: {
  openPage?: ((id: string) => void) | undefined;
  artifact: Artifact; workspace: Workspace; settled: boolean; disabled: boolean; reply: (text: string) => void;
}) {
  switch (artifact.kind) {
    case "page": return <PageCard page={artifact} open={openPage} />;
    case "file": return <FileCard file={artifact.file} preview={artifact.preview} w={workspace} />;
    case "cameo": return <CameoCard cameo={artifact} w={workspace} />;
    case "plan": return <PlanCard plan={artifact} workspace={workspace} />;
    case "choice": return <ChoiceCard choice={artifact} settled={settled} disabled={disabled} reply={reply} />;
    case "mermaid": return <MermaidViewer code={artifact.code} title={artifact.title}
      caption={artifact.caption} />;
  }
}

function elapsed(first: Message, last: Message) {
  const seconds = Math.round((Date.parse(last.createdAtIso) - Date.parse(first.createdAtIso)) / 1000);
  return seconds > 0 ? " · " + seconds + "s" : "";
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
        {handoffs.length} {handoffs.length === 1 ? "handoff" : "handoffs"}
        <span>{handoffs.filter((h) => h.completed).length} completed</span>
        {first && last && elapsed(first.message, last.message)}<ChevronRight />
      </summary>
      {handoffs.map(({ message, from, to }, index) => (
        <div key={message.id}>
          <small className="handoff">
            {from && to ? name(from) + " → " + name(to) : message.content} · Handoff {message.handoff?.depth ?? index + 1}
          </small>
          {from && to && <pre>{message.content}</pre>}
        </div>
      ))}
    </details>
  );
}

export function ToolBar({ tools }: { tools: Message[] }) {
  const completed = tools.filter((message) => toolInfo(message).status === "completed").length;
  return (
    <details className="activity-bar">
      <summary>
        {tools.length} {tools.length === 1 ? "tool" : "tools"} run
        <span>{completed} completed</span>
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
      {count} {count === 1 ? "message" : "messages"}:
      <Faces workspace={workspace} ids={ids} />
      <span>{ids.length} {ids.length === 1 ? "agent" : "agents"}</span> ·
      <time dateTime={date}>{new Date(date).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</time>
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
      <summary>{count} {count === 1 ? "step" : "steps"}{elapsed(turn.first, turn.last)}<ChevronRight /></summary>
      {turn.actions.map((action, index) => <pre key={index}>{action}</pre>)}
      {turn.tools.map((tool) => <ToolResult key={tool.id} message={tool} />)}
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

function isGeneratedAction(kind: Message["actionKind"]) {
  return kind === "page_create" || kind === "file_create" || kind === "ask_bot" || kind === "delegate_to_bot";
}

function generatedArtifact(message: Message) {
  const { result, actionKind, content } = message;
  if (!isGeneratedAction(actionKind)) return null;
  const server = actionKind === "page_create" ? "pages" : actionKind === "file_create" ? "files" : "bots";
  const tool = server === "bots" ? actionKind : "create";
  const { title, status, output } = toolInfo({ content });
  if (status !== "completed" || title !== server + "." + tool) return null;
  if (result && (result.status !== "completed" || result.kind !== actionKind ||
    result.serverId !== server || result.toolName !== tool || result.message.actionKind !== actionKind ||
    result.message.role !== "tool" || result.sessionId !== message.sessionId || result.turnId !== message.turnId ||
    result.message.turnId !== message.turnId || result.message.sessionId !== message.sessionId ||
    result.message.id !== message.id || result.message.content !== content)) return null;
  let body: unknown;
  try {
    body = JSON.parse(output);
  } catch {
    return null;
  }
  if (actionKind === "page_create") return PageArtifactSchema.safeParse(body).data ?? null;
  if (actionKind === "file_create") {
    const artifact = GeneratedFileArtifactSchema.safeParse(body).data;
    return artifact?.file.sessionId === message.sessionId && artifact.file.turnId === message.turnId ? artifact : null;
  }
  const cameo = CameoArtifactSchema.safeParse(body).data;
  return cameo?.mode === (actionKind === "ask_bot" ? "ask" : "delegate") ? cameo : null;
}

function artifactFor(message: Message) {
  if (message.role !== "tool") return null;
  if (isGeneratedAction(message.actionKind) || isGeneratedAction(message.result?.kind))
    return generatedArtifact(message);
  const kind = message.result?.kind ?? message.actionKind;
  if (!UI_TOOL_KINDS.some((uiKind) => uiKind === kind)) return null;
  const { result, content } = message;
  const { title, status } = toolInfo({ content });
  if (result) {
    if (result.serverId !== "ui" || result.toolName !== kind || result.status !== "completed" || status === "blocked")
      return null;
  } else if (title !== "ui." + kind || status !== "completed") return null;
  const artifact = parseUiToolArtifact(content);
  return artifact?.kind === kind ? artifact : null;
}

export function transcriptRows(messages: Message[], bots: Workspace["bots"], group: boolean) {
  const latestPlans = new Map<string, Message>();
  const turns = new Map<string, Turn>();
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
      for (const part of parts) {
        const action = parseAction(part);
        if (!action) continue;
        if (!isUiToolAction(action) && !isGeneratedAction(action.kind)) turn.actions.push(part.content);
        break;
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
  return rows.filter(({ message, planKey, handoffs }) =>
    (message.role !== "handoff" || handoffs) &&
    (planKey === undefined || latestPlans.get(planKey) === message)
  );
}
