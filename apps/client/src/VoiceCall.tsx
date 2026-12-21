import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowUp, AudioLines, ChevronUp, CircleAlert, CircleCheck, Keyboard, LoaderCircle, Mic, MicOff, Monitor, PhoneOff,
  ShieldCheck, Square, X
} from "lucide-react";
import { MAX_MESSAGE_CHARS, voiceStyleForEmotion, voiceSubtitle } from "@requena-bots/shared";
import { Approval } from "./Chat.js";
import { composioApproval, executionTarget, isExecution, visibleText } from "./ApprovalPreview.js";
import { activitySummary, ArtifactCard, artifactFor, CallActivityItem, isToolSetup, toolInfo, toolPresentation } from "./ChatBlocks.js";
import { resultPresentation } from "./ResultCard.js";
import type { Conversation } from "./conversation.js";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import { VoiceMeter, voiceHint } from "./VoiceControls.js";
import { useDialog } from "./useDialog.js";
import type { Workspace } from "./useWorkspace.js";
import type { CallPhase, CallState } from "./voice/call.js";
import { useVoiceCall, voiceForVideoCharacter } from "./voice/useVoice.js";

const Companion = memo(VideoAvatar);
const phases = {
  connecting: "Connecting", listening: "Listening", hearing: "Hearing you", transcribing: "Transcribing",
  thinking: "Thinking", speaking: "Speaking", ended: "Call ended", failed: "Call unavailable"
} satisfies Record<CallPhase, string>;
const tones = ["neutral", "happy", "shy", "annoyed"] as const;

function Phase({ state, phase }: { state: CallState | null; phase: CallPhase }) {
  const listening = phase === "listening" || phase === "hearing";
  const muted = listening && state?.muted;
  return (
    <div className={"call-phase " + phase} role="status">
      {muted ? <MicOff /> : listening ? <VoiceMeter level={state?.level ?? 0} /> :
        phase === "speaking" ? <AudioLines /> : phase === "failed" ? <PhoneOff /> : <LoaderCircle />}
      {muted ? "Muted" : phases[phase]}
    </div>
  );
}

export function Captions({ state }: { state: CallState | null }) {
  const user = state?.lines.findLast((line) => line.role === "user");
  const reply = state?.lines.findLast((line) => line.role === "bot");
  const [showJapanese, setShowJapanese] = useState(true);
  const scroll = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [reply?.text]);
  return (
    <section className="call-captions" aria-label="Subtitles">
      {user && <small className="call-user">You · {user.text}</small>}
      <p lang="es" ref={scroll} aria-live="polite" aria-atomic="true">{reply && voiceSubtitle(reply.text)}</p>
      {reply?.spoken && <div className="call-japanese">
        <button type="button" aria-label="JP · Japanese subtitles" aria-pressed={showJapanese}
          onClick={() => setShowJapanese(!showJapanese)}>JP</button>
        {showJapanese && <small lang="ja">{reply.spoken}</small>}
      </div>}
    </section>
  );
}

function useSmoothResize(expanded: boolean) {
  const card = useRef<HTMLElement>(null);
  const before = useRef<DOMRect>(undefined);
  useLayoutEffect(() => {
    const node = card.current;
    const old = before.current;
    before.current = undefined;
    if (!node || !old || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const next = node.getBoundingClientRect();
    if (!old.height || !next.height || !node.animate) return;
    const shift = old.top - next.top;
    const timing = { duration: 200, easing: "cubic-bezier(0.16, 1, 0.3, 1)" };
    node.animate({ transform: ["scaleY(" + old.height / next.height + ")", "none"] },
      { ...timing, pseudoElement: "::before" });
    const captions = node.parentElement?.querySelectorAll(":scope > :is(.call-captions, .call-error)") ?? [];
    for (const moved of [node.firstElementChild, ...captions])
      moved?.animate({ transform: ["translateY(" + shift + "px)", "none"] }, timing);
  }, [expanded]);
  return [card, () => { before.current = card.current?.getBoundingClientRect(); }] as const;
}

type ActivityToggle = { id: string; expanded: boolean };

function workingOn(status: string) {
  if (status === "Running a read-only command") return { label: "Computer", Icon: LoaderCircle };
  if (status === "Searching the web") return { label: "Web search", Icon: LoaderCircle };
  if (status === "Using a tool" || /^(Consulting |Delegating to )/.test(status))
    return { label: status, Icon: LoaderCircle };
  if (!status.startsWith("Using ") || status === "Using Composio") return;
  const tool = toolPresentation(status.slice(6).replace(/^mcp__([^ ]+?)__/, "$1."));
  return { label: tool.label, Icon: "view" in tool ? tool.Icon : LoaderCircle };
}

export function callActivity(messages: Conversation["messages"], initial: ReadonlySet<string>,
  approvalId: string | undefined, toggle?: ActivityToggle) {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  const recent = messages.flatMap((message, index) =>
    (message.role === "tool" && !isToolSetup(message)) || message.role === "handoff" ? [{ message, settled: index < lastUser }] : []
  ).reverse().filter(({ message }, index) => index < 5 || !initial.has(message.id));
  const fresh = recent.filter(({ message, settled }) => !settled && !initial.has(message.id));
  const latest = fresh[0]?.message;
  const id = approvalId ?? latest?.id ?? messages[lastUser]?.id ?? "";
  const manual = toggle?.id === id ? toggle.expanded : undefined;
  const expanded = manual ?? !!(approvalId || latest);
  return { id, expanded, latest, recent, fresh, showHistory: !!manual };
}

type ActivityProps = {
  workspace: Workspace; decide: Workspace["decide"]; canReply: boolean; reply: (text: string) => void;
};

const Activity = memo(function Activity(props: ActivityProps) {
  const { current, pending } = props.workspace;
  const [initial] = useState(() => new Set(current?.messages.map((m) => m.id)));
  const [toggle, setToggle] = useState<ActivityToggle>();
  const approvalId = pending[0]?.id;
  const view = useMemo(() => callActivity(current?.messages ?? [], initial, approvalId, toggle),
    [current?.messages, initial, approvalId, toggle]);
  return <ActivityPanel {...props} view={view} toggle={() => setToggle({ id: view.id, expanded: !view.expanded })} />;
});

export function ActivityPanel({ workspace: w, decide, canReply, reply, view, toggle }: ActivityProps & {
  view: ReturnType<typeof callActivity>; toggle: () => void;
}) {
  const { id, expanded, latest, recent, fresh, showHistory } = view;
  const [reading, setReading] = useState<ReadonlySet<string>>();
  const open = expanded || reading !== undefined;
  const visible = showHistory ? recent : reading
    ? [...fresh, ...recent.filter((entry) => reading.has(entry.message.id) && !fresh.includes(entry))]
    : fresh;
  const [card, measure] = useSmoothResize(open);
  const events = useRef<HTMLDivElement>(null);
  const pending = w.pending[0];
  const status = w.current?.status === "Reviewing tool output" ? "" : w.current?.status ?? "";
  const working = workingOn(status);
  const result = useMemo(() => latest && toolInfo(latest), [latest]);
  const warning = result?.status === "blocked" ? "Blocked" : result?.failure?.label;
  const artifact = useMemo(() => latest && artifactFor(latest), [latest]);
  const app = !pending && !working && (artifact?.kind === "app" || artifact?.kind === "mail")
    ? resultPresentation(artifact) : undefined;
  const label = app?.label ?? (latest && activitySummary(latest, w.bots, artifact));
  const state = pending ? "Needs your OK" : working ? "Working" : warning ??
    (result?.status === "completed" ? "Done" : latest?.role === "handoff" ? "Handoff" : "");
  const highlight = !!(pending || working || (open && latest));
  const request = pending && w.current?.requests.get(pending.id);
  const title = pending ? isExecution(pending) ? composioApproval(pending)?.summary ?? executionTarget(pending)
    : request ? toolPresentation(request.serverId + "." + request.toolName).label : visibleText(pending.actionKey)
    : working?.label ?? label;
  const Icon = pending ? ShieldCheck : working ? working.Icon :
    warning ? CircleAlert : app?.Icon ?? (state === "Done" ? CircleCheck : Monitor);
  const summary = label || status || (recent[0] ? activitySummary(recent[0].message, w.bots) : "No recent activity");
  const attention = pending || (warning && !working);
  const tone = attention ? "attention" : "active";
  useLayoutEffect(() => {
    if (events.current) events.current.scrollTop = 0;
  }, [id]);

  return (
    <aside className="call-activity" aria-label="Chat activity" ref={card}
      data-highlight={highlight ? tone : undefined} data-app={!!app}>
      <button type="button" aria-expanded={open} aria-controls={open ? "call-events" : undefined}
        onClick={() => { measure(); setReading(undefined); toggle(); }}>
        <Icon aria-hidden="true" />
        <span aria-live="polite" aria-atomic="true" className="call-summary">
          {highlight ? <>
            <b>{title}</b>
            {app && <small>{app.count}</small>}
            {fresh.length > 1 && !pending && !working && <small>+{fresh.length - 1}</small>}
            {state && <strong>{state}</strong>}
          </> : <><b>Activity</b><small>{summary}</small></>}
        </span>
        {open ? <X aria-label="Dismiss activity" /> : <ChevronUp aria-label="Open activity" />}
      </button>
      {open && (
        <div id="call-events" className="stack" ref={events}
          onFocus={(event) => {
            if (!event.target.closest(".approval")) setReading(new Set(visible.map(({ message }) => message.id)));
          }}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setReading(undefined); }}>
          {w.pending.map((record) => <Approval inCall key={record.id} record={record} workspace={{ ...w, decide }} />)}
          {visible.map(({ message, settled }) => {
            const item = message === latest ? artifact : artifactFor(message);
            if (!item) return <CallActivityItem key={message.id} message={message} bots={w.bots} />;
            return <ArtifactCard key={message.id} compact artifact={item} workspace={w}
              settled={settled} disabled={!canReply} reply={reply} />;
          })}
          {w.current?.notice && <small>{w.current.notice}</small>}
          {status && !working && <small>{status}</small>}
          {!pending && !recent.length && !status && <small>Tool results, approvals and handoffs will appear here.</small>}
        </div>
      )}
    </aside>
  );
}

function keepFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab" || (event.target instanceof Element && event.target.closest("dialog") !== event.currentTarget)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'button:enabled, input:enabled, a[href], summary, [tabindex="0"]'
  )).filter((item) => item.getClientRects().length > 0);
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && event.target === last) {
    event.preventDefault();
    first?.focus();
  }
}

export function VoiceCall({ workspace: w, close, paused }: {
  workspace: Workspace; close: () => void; paused: boolean;
}) {
  const [dialog, dismiss] = useDialog(close);
  const input = useRef<HTMLInputElement>(null);
  const character = w.videoCharacter(w.bot.id);
  const call = useVoiceCall(w, voiceForVideoCharacter(character));
  const { state, active } = call;
  const [problem, setProblem] = useState("");
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const wasMuted = useRef(false);
  const closing = useRef(false);
  const phase = problem ? "failed" : state?.phase ?? "connecting";
  const emotion = state?.emotion ?? "neutral";
  const tone = voiceStyleForEmotion(emotion);
  const canInterrupt = state?.phase === "speaking" || state?.phase === "thinking";
  const connected = active && state?.phase !== "connecting";
  const canReply = state?.phase === "listening" && !w.busy;
  const canSend = canReply && !!text.trim();
  const type = useRef(call.type);
  type.current = call.type;
  const decideInCall = useRef(call.decide);
  decideInCall.current = call.decide;
  const decide = useCallback<Workspace["decide"]>((...args) => decideInCall.current(...args), []);
  const reply = useCallback((answer: string) => {
    if (canReply) void type.current(answer);
  }, [canReply]);

  useLayoutEffect(() => {
    const node = dialog.current;
    const viewport = window.visualViewport;
    function fit() {
      if (!viewport || viewport.scale !== 1) return;
      node?.style.setProperty("--call-height", viewport.height + "px");
      node?.style.setProperty("--call-top", viewport.offsetTop + "px");
    }
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void voiceHint(w.api, true).then((hint) => {
      if (cancelled || closing.current) return;
      if (hint) setProblem(hint);
      else call.start();
    });
    return () => { cancelled = true; };
  }, [w.api]);
  useLayoutEffect(() => {
    if (typing) input.current?.focus();
  }, [typing]);

  function keyboard() {
    if (!typing) wasMuted.current = !!state?.muted;
    call.mute(typing ? wasMuted.current : true);
    setTyping(!typing);
  }
  function finish() {
    closing.current = true;
    call.end();
    dismiss();
  }
  const error = problem || state?.error || w.error || w.current?.error;
  return (
    <dialog ref={dialog} className="voice-call" aria-label={"Call with " + w.bot.name}
      tabIndex={-1} onCancel={(event) => { if (event.target === event.currentTarget) finish(); }} onKeyDown={keepFocus}>
      <div className="call-surface" data-phase={phase} data-emotion={emotion}>
        <div className="call-heading">
          <h2>{w.bot.name}</h2>
          <Phase state={state} phase={phase} />
        </div>
        <div className="call-portrait">
          <Companion character={character} variant="call" paused={paused} emotion={emotion}
            isThinking={state?.phase === "thinking" || state?.phase === "transcribing"}
            isSpeaking={state?.phase === "speaking"} isSpeechPaused={call.isSpeechPaused}
            isAwaitingConfirmation={w.pending.some((item) => item.botId === w.bot.id)} />
        </div>
        <div className="call-aura" aria-hidden="true">
          {tones.map((name) => <i key={name} data-tone={name} data-active={name === tone} />)}
        </div>
        <Captions state={state} />
        {error && <div role="alert" className="call-error">{error}</div>}
        {phase === "failed" ? (
          <button className="primary" onClick={finish}>Back to chat</button>
        ) : (
          <>
            <Activity workspace={w} decide={decide} canReply={canReply} reply={reply} />
            {typing && (
              <form className="call-type" onSubmit={(event) => {
                event.preventDefault();
                if (!canSend) return;
                void call.type(text.trim());
                setText("");
              }}>
                <input ref={input} value={text} onChange={(e) => setText(e.target.value)}
                  aria-label="Type a message" placeholder="Type a message" maxLength={MAX_MESSAGE_CHARS} />
                <button className="icon send" aria-label="Send message" disabled={!canSend}><ArrowUp /></button>
              </form>
            )}
            <div className="call-controls">
              <button onClick={() => call.mute(!state?.muted)} disabled={!connected || typing}
                aria-pressed={!!state?.muted} aria-label="Mute microphone">
                <span>{state?.muted ? <MicOff /> : <Mic />}</span>{state?.muted ? "Unmute" : "Mute"}
              </button>
              <button onClick={keyboard} disabled={!connected} aria-expanded={typing}
                aria-label={typing ? "Close keyboard" : "Type a message"}>
                <span>{typing ? <X /> : <Keyboard />}</span>{typing ? "Close" : "Type"}
              </button>
              <button onClick={call.interrupt} disabled={!canInterrupt} aria-label="Interrupt">
                <span><Square fill="currentColor" /></span>Interrupt
              </button>
              <button className="end-call" onClick={finish} aria-label="End call">
                <span><PhoneOff /></span>End call
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
