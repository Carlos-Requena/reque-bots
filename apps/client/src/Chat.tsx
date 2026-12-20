import { Fragment, useMemo, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronLeft, Ellipsis, Phone, Plus, UserRound, Square } from "lucide-react";
import {
  ApprovalUserActionSchema,
  MAX_MESSAGE_CHARS,
  type MessageRecord,
  type PendingApprovalRecord
} from "@requena-bots/shared";
import { BotMark } from "./Avatar.js";
import { canDecide } from "./daemonClient.js";
import { ModelPicker, ContextMeter, subscriptions } from "./ChatControls.js";
import { Dictation, insertTranscript } from "./VoiceControls.js";
import { describe, providers, type Workspace } from "./useWorkspace.js";
import {
  AgentStrip, ArtifactCard, AssistantText, MentionText, SubagentBar, ToolBar, TurnFooter, transcriptRows
} from "./ChatBlocks.js";
export { toolInfo, ToolResult } from "./ChatBlocks.js";

const labels = { allow_once: "Allow once", always_allow: "Always allow", deny: "Deny" };
export function Approval({ record, workspace: w }: { record: PendingApprovalRecord; workspace: Workspace }) {
  const request = w.current?.requests.get(record.id);
  const name = w.bots.find((b) => b.id === record.botId)?.name ?? record.botId;
  return (
    <article className="card approval">
      <div className="row wrap">
        <small>{request ? request.serverId + " · " + request.toolName : name}</small>
        <span className="badge warn" role="status">
          {w.decidingId === record.id ? "Saving decision…" : "Needs your OK"}
        </span>
      </div>
      <h3>{w.api ? record.actionKey : record.reason}</h3>
      <p>
        {name} · {w.api ? record.reason : "Launch brief · launch.md"}
      </p>
      {w.api && (
        <details open>
          <summary>Request details</summary>
          <small>
            {record.originatingUser} · {record.isGroupChat ? "Group chat" : "Direct chat"} ·{" "}
            {record.sessionId}
          </small>
          <pre>{JSON.stringify(record.parameters, null, 2)}</pre>
          {record.expiresAtIso && <small>Expires {new Date(record.expiresAtIso).toLocaleString()}</small>}
        </details>
      )}
      <div className="choices">
        {ApprovalUserActionSchema.options
          .filter((action) => action !== "always_allow" || canDecide(record, action))
          .map((action) => (
            <button
              key={action}
              className={action === "allow_once" ? "primary" : "pill"}
              disabled={w.deciding || w.connecting || !canDecide(record, action)}
              onClick={() => w.decide(record, action).catch((error: unknown) => w.setError(describe(error)))}
            >
              {labels[action]}
            </button>
          ))}
      </div>
      {request && <small>After approval, ask the bot to retry in this chat.</small>}
      {record.isGroupChat && (
        <small>
          {canDecide(record, "deny")
            ? "Always allow is unavailable in groups."
            : "Only the person who started this turn can decide."}
        </small>
      )}
    </article>
  );
}

export type Panel =
  | "Call"
  | "New group"
  | "Computer"
  | "Plugins & Security"
  | "Skills & Routines"
  | "Pages"
  | "Proactivity"
  | "Settings"
  | "Memory"
  | "Approvals"
  | "Audit log"
  | "Context window"
  | "Create New Bot"
  | "Studio"
  | "Tools";

function Bubble({
  message,
  parts,
  previous,
  workspace: w,
  reacted,
  toggle
}: {
  message: MessageRecord;
  parts: ReturnType<typeof transcriptRows>[number]["parts"];
  previous: MessageRecord | undefined;
  workspace: Workspace;
  reacted: boolean;
  toggle: () => void;
}) {
  const user = message.role === "user";
  if (message.role === "assistant" && !parts.some((part) => part.kind !== "action")) return null;
  const author = w.bots.find((b) => b.id === message.authorBotId);
  const timestamp = new Date(message.createdAtIso);
  const stamp = !previous || timestamp.getTime() - Date.parse(previous.createdAtIso) > 5 * 60 * 1000;
  return (
    <>
      {stamp && (
        <time dateTime={message.createdAtIso}>
          {timestamp.toLocaleString(undefined, {
            ...(timestamp.toDateString() === new Date().toDateString()
              ? { weekday: "long" }
              : { month: "short", day: "numeric" }),
            hour: "numeric",
            minute: "2-digit"
          })}
        </time>
      )}
      <div className={"bubble " + (user ? "mine" : "theirs")}>
        {w.session?.isGroupChat && author && (
          <small className="speaker">
            <BotMark
              appearance={w.markAppearance(author)}
              character={w.portraitFor(author.id)} variant={w.variants.get(author.id)}
              botId={author.id}
              mood={
                message.id === w.current?.messages.at(-1)?.id && w.selected === author.id ? w.mood : "idle"
              }
            />
            {author.name}
          </small>
        )}
        {message.role === "system" && <small>System</small>}
        {user ? message.content : message.role === "assistant" ? <AssistantText parts={parts} /> :
          <MentionText text={message.content} />}
        {user && (
          <button className="reaction" title="Local reaction" aria-pressed={reacted} onClick={toggle}>
            ❤️
          </button>
        )}
      </div>
    </>
  );
}

function Computer({ workspace: w, domain }: { workspace: Workspace; domain: string }) {
  return (
    <article className="card computer">
      <div className="row">
        <h3>Computer</h3>
        <span>
          <BotMark
            appearance={w.markAppearance(w.bot)}
            botId={w.bot.id}
            character={w.portraitFor(w.bot.id)} variant={w.variants.get(w.bot.id)}
            mood={w.mood}
          />{" "}
          Working
        </span>
      </div>
      <div className="tasks">
        <small>{domain}</small>
        <div className="row">
          <Check />
          {w.bot.providerEndpointId ? (w.bot.modelHint ?? "Model endpoint") : providers[w.bot.provider]}
          <small>{w.bot.fallbackChain?.length ? "Primary" : "Configured"}</small>
        </div>
        <div className="row">
          <i />
          {w.current?.status || "Preparing response"}
        </div>
      </div>
    </article>
  );
}

interface Props {
  workspace: Workspace;
  mobile: boolean;
  visible?: boolean;
  covered?: boolean;
  studio: boolean;
  open: (panel: Panel) => void;
  back: () => void;
  domain: string;
}

export function Chat({ workspace: w, mobile, studio, open, back, domain, visible = true, covered }: Props) {
  const { bot, current, session, busy } = w;
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [reactions, react] = useState(new Map<string, boolean>());
  const [dictating, setDictating] = useState(false);
  const stream = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const key = session?.id ?? bot.id;
  const draft = drafts.get(key) ?? "";
  const group = session?.isGroupChat;
  const title = group ? session.title : bot.name;
  const members = w.bots.filter((b) => session?.botIds.includes(b.id));
  const disabled =
    w.api && !bot.providerEndpointId && !bot.fallbackChain?.length && !w.provider?.available && !group;
  const [scrolledUp, setScrolledUp] = useState(false);
  const rows = useMemo(() => transcriptRows(current?.messages ?? [], w.bots, !!group), [current?.messages, w.bots, group]);
  const lastUserIndex = rows.findLastIndex((row) => row.message.role === "user");
  const mark = (
    <BotMark
      appearance={w.markAppearance(bot)}
      botId={bot.id}
      character={w.portraitFor(bot.id)} variant={w.variants.get(bot.id)}
      mood={w.mood}
    />
  );
  function setDraft(text: string) {
    setDrafts((old) => new Map(old).set(key, text));
  }
  useLayoutEffect(() => {
    follow.current = true;
    setScrolledUp(false);
  }, [key, visible]);
  useLayoutEffect(() => {
    const list = stream.current;
    if (list && follow.current) list.scrollTop = list.scrollHeight;
  }, [key, current, w.pending.length, studio, visible]);
  useLayoutEffect(() => {
    const el = input.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + "px";
    }
  }, [draft, visible]);
  function send() {
    if (busy || disabled || dictating || !draft.trim()) return;
    follow.current = true;
    const text = draft.trim();
    void w.send(
      text,
      () => setDraft(""),
      (id) =>
        setDrafts((old) => {
          const next = new Map(old);
          next.delete(key);
          next.set(id, draft);
          return next;
        })
    );
  }
  if (!visible) return null;
  return (
    <main className="chat">
      <header>
        {mobile && (
          <button className="icon back" title="Back to bots" onClick={back}>
            <ChevronLeft />
          </button>
        )}
        <button className="identity" title="Open Studio" onClick={() => open("Studio")}>
          {mark}
          <b>
            {title}
            {mobile && !w.api && <small>Preview</small>}
          </b>
        </button>
        <div className="utilities">
          {!group && <ModelPicker key={bot.id} w={w} />}
          <button
            className="icon call-trigger"
            title="Call"
            aria-label="Call"
            aria-haspopup="dialog"
            disabled={busy || dictating || !!disabled}
            onClick={() => open("Call")}
          >
            <Phone />
            <span>Call</span>
          </button>
          <button
            className="dock-toggle"
            title="Studio"
            aria-pressed={studio}
            onClick={() => open("Studio")}
          >
            <UserRound /> Studio
          </button>
          <button className="icon" title="More tools" onClick={() => open("Tools")}>
            <Ellipsis />
            {w.approvals.length > 0 && <i />}
          </button>
        </div>
      </header>
      {disabled && (
        <div className="banner">
          {providers[bot.provider]} is unavailable.
          {w.providers
            .filter(
              (p) =>
                p.available && p.provider !== bot.provider && subscriptions.some((id) => id === p.provider)
            )
            .map((p) => (
              <button
                key={p.provider}
                className="pill"
                disabled={busy}
                onClick={() => w.switchProvider(p.provider)}
              >
                Use {providers[p.provider]}
              </button>
            ))}
          <button className="pill" onClick={() => open("Settings")}>
            Settings
          </button>
        </div>
      )}
      <section
        className="stream"
        ref={stream}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          setScrolledUp(!follow.current);
        }}
      >
        {!rows.length && (
          <div className="empty">
            {mark}
            <h2>{title}</h2>
            <p>{group ? members.map((b) => b.name).join(" · ") : bot.roleTitle}</p>
          </div>
        )}
        <div className="transcript" role="log" aria-live="polite">
          {rows.map(({ message, artifact, parts, turn, handoffs, tools, strip }, i) => {
            if (artifact) return (
              <ArtifactCard key={message.id} artifact={artifact} workspace={w} settled={i < lastUserIndex}
                disabled={busy || dictating || !!disabled}
                reply={(text) => {
                  follow.current = true;
                  void w.send(text, () => undefined, () => undefined);
                }} />
            );
            if (handoffs) return <SubagentBar key={message.id} handoffs={handoffs} workspace={w} />;
            if (tools) return <ToolBar key={message.id} tools={tools} />;
            const reacted = reactions.get(message.id) ?? false;
            return (
              <Fragment key={message.id}>
                <Bubble
                  message={message}
                  parts={parts}
                  previous={rows[i - 1]?.message}
                  workspace={w}
                  reacted={reacted}
                  toggle={() => react((old) => new Map(old).set(message.id, !reacted))}
                />
                {turn.reply === message && <TurnFooter turn={turn} />}
                {strip && <AgentStrip workspace={w} {...strip} />}
              </Fragment>
            );
          })}
          {w.mood === "thinking" && <div className="bubble theirs typing">{mark} Thinking…</div>}
          {w.mood === "working" && !current?.delta && <Computer workspace={w} domain={domain} />}
          {current?.delta && (
            <div className="bubble theirs typing">
              {mark}
              <span>
                {group && <small>{bot.name}</small>}
                <MentionText text={current.delta} />
              </span>
            </div>
          )}
          {w.pending.map((a) => (
            <Approval key={a.id} record={a} workspace={w} />
          ))}
          {current?.notice && <small className="notice">{current.notice}</small>}
          {current?.error && (
            <div role="alert">
              {current.error}{" "}
              {session && (
                <button className="pill" disabled={busy} onClick={() => w.select(bot.id, session)}>
                  Reload session
                </button>
              )}{" "}
              <button className="pill" onClick={() => open("Settings")}>
                Settings
              </button>
            </div>
          )}
        </div>
      </section>
      {scrolledUp && <div className="scroll-anchor">
        <button aria-label="Scroll to bottom" onClick={() => {
          const list = stream.current;
          if (list) list.scrollTop = list.scrollHeight;
          follow.current = true;
          setScrolledUp(false);
        }}><ArrowDown /></button>
      </div>}
      {group && (
        <div className="mentions" aria-label="Mention a bot">
          {members.map((b) => (
            <button
              key={b.id}
              disabled={busy || dictating}
              onClick={() => {
                const el = input.current;
                if (!el) return;
                const before = draft.slice(0, el.selectionStart);
                const prefix = before + (before && !/\s$/.test(before) ? " " : "") + "@" + b.name + " ";
                setDraft((prefix + draft.slice(el.selectionEnd)).slice(0, MAX_MESSAGE_CHARS));
                el.focus();
                requestAnimationFrame(() => el.setSelectionRange(prefix.length, prefix.length));
              }}
            >
              @{b.name}
            </button>
          ))}
        </div>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (e.target === e.currentTarget) send();
        }}
      >
        <button type="button" className="icon" title="Chat tools" onClick={() => open("Tools")}>
          <Plus />
        </button>
        <textarea
          rows={1}
          ref={input}
          value={draft}
          maxLength={MAX_MESSAGE_CHARS}
          readOnly={busy || dictating}
          disabled={!!disabled}
          placeholder={(mobile ? "Ask " : "Message ") + title}
          aria-label={"Message " + title}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key !== "Enter" ||
              e.shiftKey ||
              e.nativeEvent.isComposing ||
              e.nativeEvent.keyCode === 229 ||
              window.matchMedia("(pointer: coarse)").matches
            )
              return;
            e.preventDefault();
            send();
          }}
        />
        <ContextMeter w={w} more={() => open("Context window")} />
        {!covered && !busy && (
          <Dictation
            key={key}
            workspace={w}
            disabled={!!disabled}
            onActive={setDictating}
            insert={(text) => {
              const el = input.current;
              if (!el) return false;
              const next = insertTranscript(el.value, text, el.selectionStart, el.selectionEnd);
              if (!next) return false;
              setDraft(next.value);
              requestAnimationFrame(() => {
                el.focus();
                el.setSelectionRange(next.caret, next.caret);
              });
              return true;
            }}
          />
        )}
        {w.stop ? (
          <button
            key="stop"
            type="button"
            className="stop"
            onClick={(e) => {
              e.preventDefault();
              w.stop?.();
            }}
          >
            <Square fill="currentColor" /> Stop
          </button>
        ) : (
          <button
            key="send"
            type="submit"
            className="icon send"
            title="Send message"
            disabled={busy || dictating || !!disabled || !draft.trim()}
          >
            <ArrowUp />
          </button>
        )}
      </form>
    </main>
  );
}
