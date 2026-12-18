import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowUp, AudioLines, ChevronUp, Keyboard, LoaderCircle, Mic, MicOff, Monitor, PhoneOff,
  ShieldCheck, Square, X
} from "lucide-react";
import { MAX_MESSAGE_CHARS } from "@requena-bots/shared";
import { Approval, toolInfo, ToolResult } from "./Chat.js";
import { Stage } from "./Stage.js";
import { VoiceMeter, voiceHint } from "./VoiceControls.js";
import { isCompanionModel, models, readFace, readModel } from "./preferences.js";
import type { Workspace } from "./useWorkspace.js";
import type { CallPhase, CallState } from "./voice/call.js";
import { useVoiceCall, voiceFor } from "./voice/useVoice.js";

const Companion = memo(Stage);
const phases = {
  connecting: "Connecting", listening: "Listening", hearing: "Hearing you", transcribing: "Transcribing",
  thinking: "Thinking", speaking: "Speaking", ended: "Call ended", failed: "Call unavailable"
} satisfies Record<CallPhase, string>;

function Phase({ state, problem }: { state: CallState | null; problem: string }) {
  const phase = problem ? "failed" : state?.phase ?? "connecting";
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
  const scroll = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [reply?.text]);
  return (
    <section className="call-captions" aria-label="Subtitles">
      {user && <small className="call-user">You · {user.text}</small>}
      <p lang="es" ref={scroll} aria-live="polite" aria-atomic="true">{reply?.text}</p>
      {reply?.spoken && <small lang="ja">{reply.spoken}</small>}
    </section>
  );
}

const Activity = memo(function Activity({ workspace: w }: { workspace: Workspace }) {
  const [expanded, expand] = useState(() => typeof window !== "undefined" &&
    window.matchMedia("(min-width: 1180px) and (min-height: 640px)").matches);
  const recent = w.current?.messages.filter((m) => m.role === "tool" || m.role === "handoff").slice(-5).reverse() ?? [];
  const name = (id: string) => w.bots.find((bot) => bot.id === id)?.name ?? id;
  const handoff = (m: typeof recent[number]) => m.handoff
    ? name(m.handoff.fromBotId) + " → " + name(m.handoff.toBotId)
    : m.content;
  const latest = recent[0];
  const pending = w.pending[0];
  const status = w.current?.status;
  const summary = pending ? "Needs your OK · " + pending.actionKey :
    status || (latest ? latest.role === "tool" ? toolInfo(latest).title : handoff(latest) : "No recent activity");
  return (
    <aside className="call-activity" aria-label="Chat activity">
      <button aria-expanded={expanded} aria-controls={expanded ? "call-events" : undefined} onClick={() => expand(!expanded)}>
        {pending ? <ShieldCheck className="attention" /> : <Monitor />}
        <b>Activity</b>
        <small aria-live="polite">{summary}</small>
        <ChevronUp />
      </button>
      {expanded && (
        <div id="call-events" className="stack">
          {w.pending.map((record) => <Approval key={record.id} record={record} workspace={w} />)}
          {w.current?.notice && <small>{w.current.notice}</small>}
          {status && <small>{status}</small>}
          {recent.map((m) => m.role === "tool" ? <ToolResult key={m.id} message={m} /> :
            <small key={m.id}>Handoff · {handoff(m)}</small>)}
          {!pending && !latest && !status && <small>Tool results, approvals and handoffs will appear here.</small>}
        </div>
      )}
    </aside>
  );
});

function keepFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'button:enabled, input:enabled, summary, [tabindex="0"]'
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
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [model] = useState(() => readModel(localStorage, w.bot.id));
  const [face] = useState(() => readFace(localStorage, w.bot.id, model));
  const appearance = model === "ralsei-classic" ? w.bot.appearance : w.markAppearance(w.bot, model);
  const call = useVoiceCall(w, voiceFor(model));
  const { state, active } = call;
  const [problem, setProblem] = useState("");
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState("");
  const wasMuted = useRef(false);
  const canInterrupt = state?.phase === "speaking" || state?.phase === "thinking";
  const connected = active && state?.phase !== "connecting";
  const canSend = state?.phase === "listening" && !w.busy && !!text.trim();

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    node.focus({ preventScroll: true });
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
      node.close();
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void voiceHint(w.api, true).then((hint) => {
      if (cancelled) return;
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
    call.end();
    close();
  }
  const error = problem || state?.error || w.error || w.current?.error;
  return (
    <dialog ref={dialog} className="voice-call" aria-label={"Call with " + w.bot.name}
      tabIndex={-1} onCancel={finish} onKeyDown={keepFocus}>
      <div className="call-surface" style={{ "--aura": appearance.accentGlowColor } as React.CSSProperties}>
        <div className="call-heading">
          <h2>{w.bot.name}</h2>
          <Phase state={state} problem={problem} />
        </div>
        <div className={"call-portrait" + (isCompanionModel(model) ? " close-up" : "")} data-model={model}>
          <Companion model={model} label={models[model]} source={null} face={face}
            appearance={appearance} mood={call.mood} voice={call.analyser} paused={paused} />
        </div>
        <Captions state={state} />
        {error && <div role="alert" className="call-error">{error}</div>}
        {problem || state?.phase === "failed" ? (
          <button className="primary" onClick={finish}>Back to chat</button>
        ) : (
          <>
            <Activity workspace={w} />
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
