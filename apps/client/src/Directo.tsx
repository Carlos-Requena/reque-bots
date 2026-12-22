import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject
} from "react";
import { ArrowDown, ArrowUp, Check, Clock, Keyboard, Mic, MicOff, Minimize2, ShieldCheck, Square, Sun, X, type LucideIcon } from "lucide-react";
import { MAX_MESSAGE_CHARS, voiceSubtitle, type AvatarEmotion, type PendingApprovalRecord } from "@requena-bots/shared";
import { framingStyle, Wall } from "./look/Stand.js";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import type { VideoCharacterId } from "./avatar/manifest.js";
import { callCards, callOutcomes, guestOf, workLabel, type CallCard } from "./callCards.js";
import { ArtifactCard, artifactFor, CallActivityItem } from "./ChatBlocks.js";
import { Approval } from "./Permission.js";
import { startersFor } from "./starters.js";
import { Doll, dollOf, roleOf, tintStyle, YOU_GLOW } from "./look/cast.js";
import { animate, buzz, clamp, Spring, usePan } from "./look/motion.js";
import { headAt, now, Wave } from "./look/Wave.js";
import { countOf } from "./look/when.js";
import { wishTitle } from "./useNotices.js";
import { preferenceStorage, type Workspace } from "./useWorkspace.js";
import { voiceHint } from "./VoiceControls.js";
import { INITIAL_CALL, type CallPhase, type CallState } from "./voice/call.js";
import { beatAt, endOf, progressAt } from "./voice/timeline.js";
import { useVoiceCall, voiceForVideoCharacter } from "./voice/useVoice.js";

export interface CallSeat {
  readonly workspaceKey: number;
  readonly botId: string;
  readonly small: boolean;
}

const JP_KEY = "requena.call.jp";
const BEHIND = 0.7;
const AGAIN = "Repítelo";
const FOLLOW_UPS = [AGAIN, "Más corto", "¿Y qué más?"];

const PHASES: Record<CallPhase, string> = {
  connecting: "Llamando", listening: "Te escucha", hearing: "Te escucha", transcribing: "Entendiéndote", thinking: "Pensando",
  speaking: "", lost: "Se ha cortado. Volviendo a llamar", ended: "Llamada terminada", failed: "No se puede llamar"
};

function readJapanese() {
  try {
    return preferenceStorage().getItem(JP_KEY) !== "false";
  } catch {
    return true;
  }
}

function clockLabel(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

interface PersonProps {
  character: VideoCharacterId;
  name: string;
  paused: boolean;
  emotion: AvatarEmotion;
  thinking: boolean;
  speaking: boolean;
  speechPaused: boolean;
  asking: boolean;
}

const Person = memo(function Person({ character, name, paused, emotion, thinking, speaking, speechPaused, asking }: PersonProps) {
  return (
    <div className="bust" style={framingStyle(character)} data-character={character}>
      <Wall character={character} />
      <div className="stand-reel">
        <VideoAvatar key={character} character={character} variant="stage" label={name} paused={paused} emotion={emotion}
          isThinking={thinking} isSpeaking={speaking} isSpeechPaused={speechPaused} isAwaitingConfirmation={asking} />
      </div>
    </div>
  );
});

function useTicker(active: boolean, every = 100) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => tick((n) => n + 1), every);
    return () => window.clearInterval(timer);
  }, [active, every]);
}

function captionOf(state: CallState, head: number) {
  const beat = state.replay || state.playing ? beatAt(state.beats, head) : undefined;
  const line = (beat && state.lines.find((item) => item.id === beat.line)) ??
    state.lines.findLast((item) => item.text || item.spoken || item.role === "user");
  if (!line) return undefined;
  const text = line.role === "bot" ? voiceSubtitle(line.text) : line.text;
  const heard = beat && line.role === "bot" ? progressAt(state.beats, line.id, head, line.spoken.length) :
    beat && beat.kind === "you" ? clamp((head - beat.at) / (beat.seconds || 1)) : 1;
  return { line, text, heard, spoken: beat?.kind === "bot" ? beat.spoken : line.spoken };
}

export function Captions({ state, head, name, japanese, setJapanese, label }: {
  state: CallState; head: number; name: string; label: string; japanese: boolean; setJapanese: (on: boolean) => void;
}) {
  const caption = captionOf(state, head);
  const words = caption?.text.split(/(\s+)/) ?? [];
  const count = words.filter((word) => word.trim()).length;
  const lit = Math.ceil((caption?.heard ?? 1) * count);
  let index = 0;
  const box = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = box.current;
    const last = node?.querySelectorAll<HTMLElement>("[data-on=true]");
    const current = last?.[last.length - 1];
    if (node && current) node.scrollTop = current.offsetTop - node.clientHeight + current.offsetHeight;
  }, [lit, caption?.line.id]);
  const speaking = caption?.line.role === "bot" ? name : "Tú";
  return (
    <section className="di-caption" aria-label="Subtítulos">
      <small role="status">{label || speaking}</small>
      <p lang="es" ref={box} aria-live="polite" aria-atomic="true" key={caption?.line.id}>
        {words.map((word, i) => word.trim() ? <span key={i} data-on={index++ < lit}>{word}</span> : word)}
      </p>
      {caption?.spoken && caption.line.role === "bot" && <div className="di-japanese">
        <button type="button" aria-label="Subtítulos en japonés" aria-pressed={japanese} onClick={() => setJapanese(!japanese)}>JP</button>
        {japanese && <span lang="ja">{caption.spoken}</span>}
      </div>}
    </section>
  );
}

interface Shown {
  id: string;
  label: string;
  Icon: LucideIcon;
}

const CardBody = memo(function CardBody({ card, w, canReply, reply }: {
  card: CallCard; w: Workspace; canReply: boolean; reply: (text: string) => void;
}) {
  const artifact = useMemo(() => artifactFor(card.message), [card.message]);
  return artifact ? <ArtifactCard compact artifact={artifact} workspace={w} settled={false} disabled={!canReply} reply={reply} /> :
    <CallActivityItem message={card.message} bots={w.bots} />;
}, (before, after) => before.card === after.card && before.canReply === after.canReply);

function CardScroll({ cue, children }: { cue: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [more, show] = useState(false);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || !cue || typeof ResizeObserver === "undefined") return show(false);
    const measure = () => show(node.scrollHeight - node.clientHeight - node.scrollTop > 8);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    node.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, [cue]);
  return <>
    <div ref={box}>{children}</div>
    {more && <small className="di-more">Baja para verlo todo<ArrowDown aria-hidden="true" /></small>}
  </>;
}

function Welcome({ w }: { w: Workspace }) {
  const unread = w.today?.recentNotifications.filter((item) => !item.read).slice(0, 2) ?? [];
  const rows = [
    ...(w.approvals.length ? [{ id: "wishes", botId: w.approvals[0]?.botId ?? "", text: countOf(w.approvals.length, "permiso te espera", "permisos te esperan") }] : []),
    ...unread.map((item) => ({ id: item.id, botId: item.botId ?? w.bot.id, text: item.title }))
  ];
  if (!rows.length) return <div className="di-empty">
    <Doll id={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} mood="happy" size={64} />
    <p>Pídele lo que necesites. Lo que encuentre saldrá aquí.</p>
  </div>;
  return <ul className="di-rows">{rows.map(({ id, botId, text }) => {
    const bot = w.bots.find((item) => item.id === botId);
    return <li key={id}><Doll id={dollOf(w, botId)} tint={bot && roleOf(bot).tint} size={34} /><span>{text}</span></li>;
  })}</ul>;
}

function keepFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || (event.target instanceof Element && event.target.closest("dialog"))) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled, a[href], summary, [tabindex="0"]'))
    .filter((item) => item.getClientRects().length > 0 && !item.closest("[inert]"));
  const first = items[0];
  const last = items.at(-1);
  if (event.shiftKey && (event.target === first || event.target === event.currentTarget)) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && event.target === last) {
    event.preventDefault();
    first?.focus();
  }
}

function useStageHeight(root: RefObject<HTMLElement | null>, stage: RefObject<HTMLElement | null>, lip: RefObject<HTMLElement | null>) {
  const spring = useRef<Spring>(undefined);
  const touched = useRef(false);
  spring.current ??= new Spring(230, (height) => stage.current?.style.setProperty("--stage", height.toFixed(1) + "px"));
  const stops = () => {
    const height = root.current?.clientHeight || 740;
    const middle = clamp(height * 0.31, 112, 340);
    return [Math.min(112, middle), middle, Math.max(middle, height - 470)];
  };
  useEffect(() => {
    const node = root.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!touched.current) spring.current?.set(stops()[1] ?? 230);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      spring.current?.stop();
    };
  }, [root]);
  const from = useRef(0);
  usePan(lip, {
    axis: "y",
    start: () => { from.current = spring.current?.position ?? 230; touched.current = true; },
    move: ({ dy }) => {
      const [low = 112, , high = 400] = stops();
      spring.current?.set(clamp(from.current + dy, low - 8, high + 8));
    },
    end: ({ speedY }) => {
      const goal = (spring.current?.position ?? 230) + speedY * 0.12;
      const nearest = stops().sort((a, b) => Math.abs(a - goal) - Math.abs(b - goal))[0] ?? goal;
      spring.current?.go(nearest, speedY);
    }
  });
  return () => {
    const [low = 112, middle = 230] = stops();
    touched.current = true;
    spring.current?.go((spring.current.target < (low + middle) / 2 || low === middle) ? middle : low);
  };
}

export function Directo({ workspace: w, seat, paused, shrink, grow, leave }: {
  workspace: Workspace; seat: CallSeat; paused: boolean; shrink: () => void; grow: () => void; leave: (again: boolean) => void;
}) {
  const host = w.bots.find((bot) => bot.id === seat.botId) ?? w.bot;
  const character = w.videoCharacter(host.id);
  const call = useVoiceCall(w, voiceForVideoCharacter(character));
  const { talk } = call;
  const state = call.state ?? INITIAL_CALL;
  const [problem, setProblem] = useState("");
  const [over, finish] = useState(false);
  const [typing, type] = useState(false);
  const [text, write] = useState("");
  const [japanese, setJapanese] = useState(readJapanese);
  const [pinned, pin] = useState<string>();
  const [scale, zoom] = useState(12);
  const [arrivals, arrive] = useState<ReadonlyMap<string, number>>(new Map());
  const [spent, setSpent] = useState(0);
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const lip = useRef<HTMLButtonElement>(null);
  const deck = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const live = useRef(state);
  live.current = state;
  const began = useRef(now());
  const wasMuted = useRef(false);
  const ending = useRef(false);
  const flipStage = useStageHeight(root, stage, lip);

  const phase: CallPhase = over ? "ended" : problem ? "failed" : state.phase;
  const replaying = !!state.replay;
  useTicker(phase === "speaking" || replaying);
  const head = headAt(state);
  const behind = replaying ? endOf(state.beats) - head : 0;
  const guestId = guestOf(talk, host.id, w.bots);
  const guest = over ? undefined : w.bots.find((bot) => bot.id === guestId);
  const guestSpeaks = !!guest && talk?.speaker === guest.id && phase === "speaking";
  const messages = talk?.messages;
  const cards = useMemo(() => callCards(messages ?? []), [messages]);
  const wishes = useMemo(() => w.approvals.filter((record) => record.sessionId === talk?.session.id), [w.approvals, talk?.session.id]);
  const canReply = phase === "listening" && !replaying;
  const reply = useRef(call.type);
  reply.current = call.type;
  const answer = useCallback((message: string) => { void reply.current(message); }, []);
  const decide = useRef(call.decide);
  decide.current = call.decide;
  const callWorkspace = useMemo(() => ({
    ...w, busy: w.deciding, current: talk, decide: ((...args) => decide.current(...args)) as Workspace["decide"]
  }), [w, talk]);

  useEffect(() => {
    let cancelled = false;
    void voiceHint(w.api, true).then((hint) => {
      if (cancelled || ending.current) return;
      if (hint) setProblem(hint);
      else call.start();
    });
    return () => { cancelled = true; };
  }, [w.api]);
  useEffect(() => {
    if (over) return;
    const timer = window.setInterval(() => setSpent(now() - began.current), 1000);
    return () => window.clearInterval(timer);
  }, [over]);
  useEffect(() => {
    if (over || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    const lock = navigator.wakeLock.request("screen").catch(() => null);
    return () => void lock.then((held) => held?.release());
  }, [over]);
  useEffect(() => {
    const at = endOf(live.current.beats);
    arrive((old) => {
      const fresh = cards.filter((card) => !old.has(card.id));
      return fresh.length ? new Map([...old, ...fresh.map((card) => [card.id, at] as const)]) : old;
    });
    pin(undefined);
  }, [cards]);
  const wishIds = wishes.map((record) => record.id).join();
  useEffect(() => pin(undefined), [wishIds]);
  useLayoutEffect(() => {
    if (!seat.small) root.current?.focus({ preventScroll: true });
  }, [seat.small]);
  useLayoutEffect(() => {
    if (typing) input.current?.focus({ preventScroll: true });
  }, [typing]);

  const heardCards = replaying ? cards.filter((card) => (arrivals.get(card.id) ?? 0) <= head + 0.05) : cards;
  const wish: PendingApprovalRecord | undefined = replaying ? undefined : wishes[0];
  const shownCard = cards.find((card) => card.id === pinned) ?? (wish && !pinned ? undefined : heardCards.at(-1));
  const shown: Shown = shownCard ?? (wish ? { id: wish.id, label: "Pide permiso", Icon: ShieldCheck } : { id: "hoy", label: "Hoy", Icon: Sun });
  useLayoutEffect(() => {
    animate(deck.current, [{ transform: "translateX(140px) rotate(2deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 420, easing: "cubic-bezier(.2,1.25,.3,1)" });
  }, [shown.id]);

  const working = phase === "thinking" && !!talk?.status;
  const label = replaying ? "Hace " + Math.max(1, Math.round(behind)) + " s" : phase === "listening" && state.muted ? "En silencio" :
    working ? workLabel(talk) : PHASES[phase];
  const speakerName = guestSpeaks ? guest.name : host.name;
  const lastReply = state.lines.findLast((line) => line.role === "bot" && !!line.spoken);
  const question = shownCard && artifactFor(shownCard.message);
  const chips = phase !== "listening" || replaying || wish ? [] :
    state.canCarryOn ? ["Sigue", ...FOLLOW_UPS.slice(1)] :
      question?.kind === "choice" && !question.allowMultiple ? question.options.slice(0, 4).map((option) => option.key + ": " + option.label) :
        lastReply ? FOLLOW_UPS : startersFor(host.id).slice(0, 3);
  function choose(chip: string) {
    buzz();
    if (chip === "Sigue" && state.canCarryOn) return call.carryOn();
    if (chip === AGAIN && lastReply) {
      const from = state.beats.find((beat) => beat.line === lastReply.id && beat.kind === "bot");
      if (from) return call.replay(from.at);
    }
    answer(chip);
  }
  function hang() {
    if (ending.current) return;
    ending.current = true;
    call.end();
    type(false);
    finish(true);
    grow();
    buzz(20);
  }
  function keyboard(on: boolean) {
    if (on === typing) return;
    if (on) wasMuted.current = state.muted;
    call.mute(on ? true : wasMuted.current);
    type(on);
  }
  const seek = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    return box ? clamp((clientX - box.left - 16) / scale, 0, endOf(state.beats)) : 0;
  };
  const scrub = useRef(0);
  usePan(track, {
    axis: "x",
    start: () => { scrub.current = head; },
    move: ({ dx }) => { track.current?.style.setProperty("--scrub", String(clamp(scrub.current + dx / scale, 0, endOf(live.current.beats)) * scale)); },
    end: ({ dx }) => {
      track.current?.style.removeProperty("--scrub");
      const goal = clamp(scrub.current + dx / scale, 0, endOf(live.current.beats));
      if (endOf(live.current.beats) - goal > BEHIND) call.replay(goal);
      else call.stopReplay();
    }
  });
  const error = problem || (phase === "lost" || over ? "" : state.error || w.error);
  const outcomes = useMemo(() => over ? callOutcomes(cards, wishes.map(wishTitle)) : [], [over, cards, wishes]);
  const role = roleOf(host);
  const guestRole = guest && roleOf(guest);
  const guestLines = useMemo(() => new Set(guestSpeaks && lastReply ? [lastReply.id] : []), [guestSpeaks, lastReply?.id]);
  const colors = useMemo(() => ({ you: YOU_GLOW, bot: role.glow, guest: guestRole?.glow ?? role.glow }), [role.glow, guestRole?.glow]);
  const canCut = phase === "speaking" || (phase === "thinking" && !w.deciding);
  const status = label || speakerName;
  const pillLine = phase === "speaking" ? captionOf(state, head)?.text ?? status : status;
  const connected = phase !== "connecting" && phase !== "failed" && !over;
  const guestCharacter = guest && w.videoCharacter(guest.id);
  return (
    <>
      <section className="directo" ref={root} tabIndex={-1} role="dialog" aria-modal={!seat.small} aria-label={"Llamada con " + host.name}
        inert={seat.small} data-small={seat.small} data-phase={replaying ? "replay" : phase} data-emotion={state.emotion} data-muted={state.muted} data-over={over}
        style={{ ...tintStyle(guestSpeaks && guestRole ? guestRole : role), "--guest": guestRole?.glow } as CSSProperties}
        onKeyDown={(event) => {
          keepFocus(event);
          if (event.key !== "Escape" || (event.target instanceof Element && event.target.closest("dialog"))) return;
          event.preventDefault();
          if (over) leave(false);
          else if (typing) keyboard(false);
          else shrink();
        }}>
        <div className="di-stage" ref={stage} data-guest={!!guest} data-speaking={guestSpeaks ? "guest" : phase === "speaking" ? "host" : ""}
          onClick={(event) => { if (!(event.target instanceof Element && event.target.closest("button")) && canCut) call.interrupt(); }}>
          <div className="di-host">
            <Person character={character} name={host.name} paused={paused || seat.small} emotion={over ? "happy" : state.emotion}
              thinking={phase === "thinking" || phase === "transcribing"} speaking={phase === "speaking" && !guestSpeaks}
              speechPaused={call.isSpeechPaused} asking={wishes.some((record) => record.botId === host.id)} />
          </div>
          {guest && guestCharacter && <div className="di-guest" key={guest.id}>
            <Person character={guestCharacter} name={guest.name} paused={paused || seat.small} emotion="neutral" thinking={working}
              speaking={guestSpeaks} speechPaused={call.isSpeechPaused} asking={false} />
          </div>}
          <span className="di-name"><b>{guest ? host.name + " y " + guest.name : host.name}</b><time>{clockLabel(spent)}</time></span>
          {!over && <button type="button" className="di-small" aria-label="Seguir hablando fuera" title="Seguir hablando fuera" onClick={shrink}><Minimize2 /></button>}
          <button type="button" className="di-cut" inert={!canCut} data-shown={canCut} onClick={() => { buzz(14); call.interrupt(); }}>
            <Square fill="currentColor" />Cortar
          </button>
        </div>
        <div className="di-low">
          <button type="button" className="di-lip" ref={lip} aria-label="Más imagen o más contenido" onClick={flipStage}><i /></button>
          {over ? (
            <section className="di-caption"><small role="status">Llamada terminada, {clockLabel(spent)}</small><p>En esto quedasteis</p></section>
          ) : (
            <Captions state={state} head={head} name={speakerName} label={label} japanese={japanese} setJapanese={(on) => {
              setJapanese(on);
              try { localStorage.setItem(JP_KEY, String(on)); } catch { return; }
            }} />
          )}
          {error && <div role="alert" className="di-error">{error}</div>}
          <div className="di-cards" ref={deck} data-own-drag>
            {over ? (
              <section className="di-card">
                {outcomes.length ? <ul className="di-rows di-outcomes">
                  {outcomes.map(({ text: line, ok }, index) => <li key={index} data-ok={ok}>{ok ? <Check /> : <Clock />}<span>{line}{!ok && <small>Sin confirmar. Lo tienes en el chat.</small>}</span></li>)}
                </ul> : <p className="di-empty">No quedó nada pendiente.</p>}
              </section>
            ) : phase === "failed" ? null : (
              <section className="di-card" key={shown.id} data-kind={shownCard ? "result" : wish ? "wish" : "hoy"}>
                <header><shown.Icon aria-hidden="true" /><b>{shown.label}</b></header>
                <CardScroll cue={!shownCard && !!wish}>
                  {shownCard ? <CardBody card={shownCard} w={callWorkspace} canReply={canReply} reply={answer} /> :
                    wish ? <Approval record={wish} workspace={callWorkspace} /> : <Welcome w={w} />}
                </CardScroll>
              </section>
            )}
          </div>
          {over || phase === "failed" ? (
            <div className="di-chips di-farewell">
              <button type="button" onClick={() => leave(false)}>Volver al chat</button>
              {over && <button type="button" onClick={() => leave(true)}>Llamar otra vez</button>}
            </div>
          ) : (
            <>
              <div className="di-chips" data-own-drag>{wish && shownCard && (
                <button type="button" onClick={() => pin(undefined)}>Ver el permiso</button>
              )}{chips.map((chip, index) => (
                <button type="button" key={chip} style={{ animationDelay: index * 50 + "ms" }} onClick={() => choose(chip)}>{chip}</button>
              ))}</div>
              <div className="di-time" ref={track} data-own-drag onClick={(event) => {
                if (event.target instanceof Element && event.target.closest("button")) return;
                const goal = seek(event.clientX);
                if (endOf(state.beats) - goal > BEHIND) call.replay(goal);
                else call.stopReplay();
              }}>
                <Wave state={live} colors={colors} guestLines={guestLines} onScale={zoom} />
                <div className="di-marks">
                  {cards.map((card) => (
                    <button type="button" key={card.id} aria-label={"Ver " + card.label} title={card.label} aria-pressed={card.id === shown.id}
                      style={{ transform: `translateX(${16 + (arrivals.get(card.id) ?? 0) * scale}px)` }}
                      onClick={() => pin((old) => old === card.id ? undefined : card.id)}><card.Icon /></button>
                  ))}
                </div>
                {replaying && <button type="button" className="di-live" onClick={call.stopReplay}>Volver al directo</button>}
              </div>
              <div className="di-controls" data-typing={typing}>
                <button type="button" inert={typing} disabled={!connected} aria-pressed={state.muted} aria-label={state.muted ? "Activar el micrófono" : "Silenciar el micrófono"}
                  onClick={() => { buzz(); call.mute(!state.muted); }}><span>{state.muted ? <MicOff /> : <Mic />}</span>{state.muted ? "En silencio" : "Silenciar"}</button>
                <button type="button" inert={typing} disabled={!connected} aria-expanded={typing} aria-label="Escribir en la llamada" onClick={() => keyboard(true)}><span><Keyboard /></span>Escribir</button>
                <button type="button" inert={typing} className="di-end" aria-label="Colgar" onClick={hang}><span><X /></span>Colgar</button>
                {typing && <form onSubmit={(event) => {
                  event.preventDefault();
                  const message = text.trim();
                  if (!message || !canReply) return;
                  write("");
                  keyboard(false);
                  answer(message);
                }}>
                  <button type="button" className="round" aria-label="Cerrar el teclado" onClick={() => keyboard(false)}><X /></button>
                  <input ref={input} value={text} maxLength={MAX_MESSAGE_CHARS} aria-label="Dile algo" placeholder="Dile algo" autoComplete="off"
                    enterKeyHint="send" onChange={(event) => write(event.target.value)} />
                  <button className="act send" aria-label="Enviar" disabled={!canReply || !text.trim()}><ArrowUp /></button>
                </form>}
              </div>
            </>
          )}
        </div>
      </section>
      {seat.small && !over && (
        <div className="call-pill" role="status" style={tintStyle(role)}>
          <button type="button" className="call-pill-back" aria-label={"Volver a la llamada con " + host.name} onClick={grow}>
            <Doll id={dollOf(w, host.id)} tint={role.glow} mood={phase === "thinking" ? "think" : phase === "speaking" ? "happy" : "idle"} size={36} />
            <span><b>{phase === "speaking" ? speakerName : host.name}</b><small>{pillLine}</small></span>
          </button>
          <button type="button" className="call-pill-end" aria-label="Colgar" onClick={hang}><X /></button>
        </div>
      )}
    </>
  );
}
