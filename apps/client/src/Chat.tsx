import { Fragment, useMemo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Settings, Phone, UserRound, Square } from "lucide-react";
import {
  ApprovalUserActionSchema,
  MAX_MESSAGE_CHARS,
  type ApprovalUserAction,
  type MessageRecord,
  type PendingApprovalRecord
} from "@requena-bots/shared";
import { ApprovalPreview, composioApproval, executionTarget, isExecution, requestJson, RequestHeading, RequestScroll, visibleText } from "./ApprovalPreview.js";
import { MentionText } from "./ChatMarkdown.js";
import { Selection } from "./BatchActionBar.js";
import { AddMenu, ChatFile, FilePreview } from "./ChatFiles.js";
import { Companion } from "./Companion.js";
import { BotMark } from "./Avatar.js";
import { canDecide } from "./daemonClient.js";
import { ModelPicker, ContextMeter, subscriptions } from "./ChatControls.js";
import { Dictation, insertTranscript } from "./VoiceControls.js";
import { describe, providers, type Workspace } from "./useWorkspace.js";
import {
  AgentStrip, ArtifactCard, AssistantText, splitAssistantText, SubagentBar, ToolBar, TurnFooter, transcriptRows
} from "./ChatBlocks.js";
export { toolInfo, ToolResult } from "./ChatBlocks.js";

function useArrivals(scope: string, present: () => string[]) {
  const baseline = useRef<{ scope: string; ids: Set<string> }>(undefined);
  if (baseline.current?.scope !== scope) baseline.current = { scope, ids: new Set(present()) };
  return baseline.current.ids;
}

export const approvalLabels = { allow_once: "Allow once", always_allow: "Always allow", deny: "Deny" };
export function Approval({ record, workspace: w, queue, inCall }: {
  inCall?: boolean;
  record: PendingApprovalRecord; workspace: Workspace; queue?: { action: ApprovalUserAction | undefined; toggle: (action: ApprovalUserAction) => void };
}) {
  const resume = queue && !record.isBackgroundRoutine && !record.isProactiveBackground &&
    w.sessions.some((session) => session.id === record.sessionId && session.sessionKind === "chat");
  const request = w.current?.requests.get(record.id);
  const name = w.bots.find((b) => b.id === record.botId)?.name ?? record.botId;
  const saving = w.decidingId === record.id;
  const preview = useMemo(() => composioApproval(record), [record]);
  const single = preview?.tools.length === 1 ? preview.tools[0] : undefined;
  const execution = isExecution(record);
  const showRecord = w.api || execution;
  const source = execution ? executionTarget(record) : visibleText(request ? request.serverId + " · " + request.toolName : name);
  const content = <>
    {preview ? <ApprovalPreview preview={preview} /> : <h3>{visibleText(showRecord ? record.actionKey : record.reason)}</h3>}
    <p>{visibleText(name)} · {preview ? source : showRecord ? visibleText(record.reason) : "Launch brief · launch.md"}</p>
    {showRecord && (
      <details open={preview ? preview.warning : execution || !queue || !!queue.action}>
        <summary>{preview ? "Technical details" : "Request details"}</summary>
        {preview && <small>{visibleText(record.reason)}</small>}
        <small>
          {visibleText(record.originatingUser)} · {record.isGroupChat ? "Group chat" : "Direct chat"} ·{" "}
          {visibleText(record.sessionId)}
        </small>
        {preview && <small>{visibleText(record.actionKey)}</small>}
        <pre>{requestJson(record.parameters)}</pre>
        {record.expiresAtIso && <small>Expires {new Date(record.expiresAtIso).toLocaleString()}</small>}
      </details>
    )}
    {resume && <small>Allowing resumes this chat.</small>}
  </>;
  return (
    <article className={queue ? "queue-row" : "card approval"} data-state={saving ? "saving" : "pending"}>
      <div>
        {(!queue || execution) && <div className="row wrap">
          {single ? <RequestHeading tool={single} /> : preview ? <b>{preview.tools.length} tools</b> :
            <small>{execution && "Unverified target · "}{source}</small>}
          {!queue && (!inCall || saving) && <span className="badge warn" role="status">
            {saving ? "Saving decision…" : "Needs your OK"}
          </span>}
        </div>}
        {execution ? <RequestScroll>{content}</RequestScroll> : content}
      </div>
      <div className={queue ? "queue-buttons" : "choices"}>
        {ApprovalUserActionSchema.options
          .filter((action) => action !== "always_allow" || canDecide(record, action))
          .map((action) => queue ? (
            <Selection key={action} label={approvalLabels[action]} selected={queue.action === action}
              disabled={w.deciding || w.busy || !canDecide(record, action)} toggle={() => queue.toggle(action)} />
          ) : (
            <button
              key={action}
              className={action === "allow_once" ? "primary" : "pill"}
              disabled={w.deciding || w.busy || !canDecide(record, action)}
              onClick={() => {
                void w.decide(record, action).catch((error: unknown) => w.setError(describe(error)));
              }}
            >
              {approvalLabels[action]}
            </button>
          ))}
      </div>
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
  | "Hooks"
  | "Vault"
  | "Team scope"
  | "Avatar Debug"
  | "Proactivity"
  | "Settings"
  | "Memory"
  | "Approvals"
  | "Audit log"
  | "Context window"
  | "Create New Bot"
  | "Studio"
  | "Bots & Rooms";

function Bubble({
  message,
  parts,
  previous,
  workspace: w,
  reacted,
  enter,
  toggle
}: {
  message: MessageRecord;
  parts: ReturnType<typeof transcriptRows>[number]["parts"];
  previous: MessageRecord | undefined;
  workspace: Workspace;
  reacted: boolean;
  enter: "new" | undefined;
  toggle: () => void;
}) {
  const [popped, pop] = useState(false);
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
      <div className={"bubble " + (user ? "mine" : "theirs")} data-enter={enter}>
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
        {message.attachments?.map((file) => <ChatFile file={file} key={file.id} w={w} />)}
        {user && (
          <button className="reaction" title="Local reaction" aria-pressed={reacted} data-popped={popped}
            onClick={() => { pop(true); toggle(); }}>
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
          <span className="shimmer">{w.current?.status || "Preparing response"}</span>
        </div>
      </div>
    </article>
  );
}

interface Props {
  workspace: Workspace;
  mobile: boolean;
  sidebarToggle?: ReactNode;
  visible?: boolean;
  covered?: boolean;
  studio: boolean;
  open: (panel: Panel) => void;
  openPage?: (id: string) => void;
  paused?: boolean;
  domain: string;
}

export function Chat({ workspace: w, mobile, sidebarToggle, studio, open, openPage, paused, domain, visible = true, covered }: Props) {
  const { bot, current, session, busy } = w;
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [uploads, setUploads] = useState(new Map<string, File[]>());
  const [reactions, react] = useState(new Map<string, boolean>());
  const [dictating, setDictating] = useState(false);
  const stream = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const key = session?.id ?? bot.id;
  const draft = drafts.get(key) ?? "";
  const files = uploads.get(key) ?? [];
  const ready = !!draft.trim() || files.length > 0;
  function changeFiles(next: File[], id = key) {
    setUploads((old) => {
      const map = new Map(old);
      map.delete(key);
      if (next.length) map.set(id, next);
      return map;
    });
  }
  const group = session?.isGroupChat;
  const title = group ? session.title : bot.name;
  const members = w.bots.filter((b) => session?.botIds.includes(b.id));
  const disabled =
    w.api && !bot.providerEndpointId && !bot.fallbackChain?.length && !w.provider?.available && !group;
  const [scrolledUp, setScrolledUp] = useState(false);
  const rows = useMemo(() => transcriptRows(current?.messages ?? [], w.bots, !!group), [current?.messages, w.bots, group]);
  const liveParts = useMemo(() => splitAssistantText(current?.delta ?? ""), [current?.delta]);
  const lastUserIndex = rows.findLastIndex((row) => row.message.role === "user");
  const turnId = current?.messages.at(-1)?.turnId ?? "";
  const seen = useArrivals(visible ? key : "", () => [
    ...rows.map((row) => row.planKey ?? row.message.id), ...w.pending.map((item) => item.id),
    "live:" + turnId, "notice:" + (current?.notice ?? "")
  ]);
  if (current?.delta) seen.add("streamed:" + turnId);
  const enter = (id: string) => seen.has(id) ? undefined : "new";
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
  }, [key, current, w.pending.length, studio, visible, files.length]);
  useLayoutEffect(() => {
    const el = input.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = el.scrollHeight + "px";
    }
  }, [draft, visible]);
  function send() {
    if (busy || disabled || dictating || !ready) return;
    follow.current = true;
    const text = draft.trim();
    void w.send(
      text,
      () => {
        setDraft("");
        changeFiles([]);
      },
      (id) => {
        changeFiles(files, id);
        setDrafts((old) => {
          const next = new Map(old);
          next.delete(key);
          next.set(id, draft);
          return next;
        });
      },
      { files }
    );
  }
  if (!visible) return null;
  return (
    <main className="chat">
      <header>
        {sidebarToggle}
        <button className="identity" title={mobile ? "Bots & Rooms" : "Open Studio"}
          aria-label={mobile ? "Bots & Rooms, " + title : undefined}
          aria-haspopup="dialog" onClick={() => open(mobile ? "Bots & Rooms" : "Studio")}>
          {mark}
          <b>
            {title}
            {mobile && !w.api && <small>Preview</small>}
          </b>
          {mobile && <ChevronDown />}
        </button>
        <div className="utilities">
          {!mobile && <ContextMeter w={w} more={() => open("Context window")} />}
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
          {!mobile && <button
            className="dock-toggle"
            title="Studio"
            aria-pressed={studio}
            onClick={() => open("Studio")}
          >
            <UserRound /> Studio
          </button>}
          {mobile && <button className="icon" title="Settings" aria-label="Settings" onClick={() => open("Settings")}>
            <Settings />
          </button>}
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
      {mobile && <Companion w={w} mobile paused={!!paused || !!covered} />}
      <div className="chat-body">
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
          {rows.map(({ message, artifact, parts, turn, handoffs, tools, strip, planKey }, i) => {
            const id = planKey ?? message.id;
            if (artifact) return (
              <div className="entry" key={id} data-enter={enter(id)}>
                <ArtifactCard openPage={openPage} artifact={artifact} workspace={w} settled={i < lastUserIndex}
                  disabled={busy || dictating || !!disabled}
                  reply={(text) => {
                    follow.current = true;
                    void w.send(text, () => undefined, () => undefined);
                  }} />
              </div>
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
                  enter={message.role === "assistant" && seen.has("streamed:" + message.turnId) ? undefined : enter(id)}
                  toggle={() => react((old) => new Map(old).set(message.id, !reacted))}
                />
                {turn.reply === message && <TurnFooter turn={turn} />}
                {strip && <AgentStrip workspace={w} {...strip} />}
              </Fragment>
            );
          })}
          {w.mood === "thinking" && <div className="bubble theirs typing" data-enter={enter("live:" + turnId)}>
            {mark} Thinking…
          </div>}
          {w.mood === "working" && !current?.delta && <div className="entry" data-enter={enter("live:" + turnId)}>
            <Computer workspace={w} domain={domain} />
          </div>}
          {liveParts.some((part) => part.kind !== "action") && (
            <div className="bubble theirs" data-enter={enter("live:" + turnId)}>
              {group && <small className="speaker">{mark}{bot.name}</small>}
              <AssistantText parts={liveParts} />
            </div>
          )}
          {w.pending.map((a) => (
            <div className="entry" key={a.id} data-enter={enter(a.id)}><Approval record={a} workspace={w} /></div>
          ))}
          {current?.notice && <small className="notice" key={current.notice}
            data-enter={enter("notice:" + current.notice)}>{current.notice}</small>}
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
      </div>
      <div className="scroll-anchor" inert={!scrolledUp}>
        <button aria-label="Scroll to bottom" onClick={() => {
          const list = stream.current;
          if (list) list.scrollTop = list.scrollHeight;
          follow.current = true;
          setScrolledUp(false);
        }}><ArrowDown /></button>
      </div>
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
      {!!files.length && <div className="file-previews">
        {files.map((file, i) => <FilePreview key={i + file.name} file={file} disabled={busy}
          remove={() => changeFiles(files.filter((_, index) => index !== i))} />)}
      </div>}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (e.target === e.currentTarget) send();
        }}
      >
        <AddMenu key={"add:" + key} files={files} change={changeFiles} w={w} disabled={busy || dictating} />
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
        <div className="composer-action">
          {!covered && !busy && (
            <Dictation
              key={key}
              workspace={w}
              disabled={!!disabled}
              inert={ready}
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
              className="icon stop"
              aria-label="Stop"
              onClick={(e) => {
                e.preventDefault();
                w.stop?.();
              }}
            >
              <Square fill="currentColor" />
            </button>
          ) : (
            <button
              key="send"
              type="submit"
              className="icon send"
              title="Send message"
              inert={!ready}
              disabled={busy || dictating || !!disabled}
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
