import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowDown, ChevronDown, ChevronLeft, Heart, Phone } from "lucide-react";
import { BOT_ACTION_FENCE, type MessageRecord } from "@requena-bots/shared";
import { VideoAvatar } from "./avatar/VideoAvatar.js";
import {
  AgentStrip, ArtifactCard, AssistantText, splitAssistantText, SubagentBar, ToolBar, TurnFooter, transcriptRows
} from "./ChatBlocks.js";
import { subscriptions } from "./ChatControls.js";
import { ChatFile } from "./ChatFiles.js";
import { MentionText } from "./ChatMarkdown.js";
import { Composer } from "./Composer.js";
import { Fan } from "./Fan.js";
import { roleName } from "./labels.js";
import { moodLabels, type Place } from "./Home.js";
import type { Panel } from "./Menu.js";
import { Approval } from "./Permission.js";
import { startersFor } from "./starters.js";
import { stepLabel } from "./steps.js";
import { Doll, dollOf, roleOf, ROOM_ROLE, tintStyle, type DollId } from "./look/cast.js";
import { Face, Faces } from "./look/Face.js";
import { clamp, Spring, usePan, type Drag } from "./look/motion.js";
import { Sparks } from "./look/Sparks.js";
import { Stand } from "./look/Stand.js";
import { Scribe, useWriting, Walk } from "./look/Thinking.js";
import { longWhen } from "./look/when.js";
import type { Desk } from "./useDesk.js";
import { useScreen } from "./useScreen.js";
import { providers, type Workspace } from "./useWorkspace.js";
export { toolInfo, ToolResult } from "./ChatBlocks.js";
export { Approval } from "./Permission.js";

const DOUBLE_TAP_MS = 340;
const PET_MS = 3400;
const CURTAIN = 0.46;

function useArrivals(scope: string, present: () => string[]) {
  const baseline = useRef<{ scope: string; ids: Set<string> }>(undefined);
  if (baseline.current?.scope !== scope) baseline.current = { scope, ids: new Set(present()) };
  return baseline.current.ids;
}

type Row = ReturnType<typeof transcriptRows>[number];

function Bubble({ message, parts, previous, workspace: w, loved, enter, love }: {
  message: MessageRecord; parts: Row["parts"]; previous: MessageRecord | undefined; workspace: Workspace;
  loved: boolean; enter: "new" | undefined; love: () => void;
}) {
  const tapped = useRef(0);
  const mine = message.role === "user";
  if (message.role === "assistant" && !parts.some((part) => part.kind !== "action")) return null;
  const author = w.bots.find((bot) => bot.id === message.authorBotId);
  const stamp = !previous || Date.parse(message.createdAtIso) - Date.parse(previous.createdAtIso) > 5 * 60 * 1000;
  const speaks = w.session?.isGroupChat && author && (stamp || previous?.authorBotId !== author.id || previous.role !== message.role);
  return (
    <>
      {stamp && <time dateTime={message.createdAtIso}>{longWhen(message.createdAtIso)}</time>}
      {speaks && <small className="speaker"><Face w={w} bot={author} size={22} still />{author.name}</small>}
      <div className={"bubble " + (mine ? "mine" : "theirs")} data-enter={enter} style={author && w.session?.isGroupChat ? tintStyle(roleOf(author)) : undefined}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a, button, summary, input")) return;
          const twice = event.timeStamp - tapped.current < DOUBLE_TAP_MS;
          tapped.current = twice ? 0 : event.timeStamp;
          if (twice) love();
        }}>
        {message.role === "system" && <small>Sistema</small>}
        {mine ? message.content : message.role === "assistant" ? <AssistantText parts={parts} /> : <MentionText text={message.content} />}
        {message.attachments?.map((file) => <ChatFile file={file} key={file.id} w={w} />)}
        <button type="button" className="heart" title="Me gusta" aria-label="Me gusta" aria-pressed={loved} onClick={love}><Heart /></button>
      </div>
    </>
  );
}

/** Hides the first letters of an action block while they arrive, before it is known to be one. */
export function withoutOpenFence(text: string) {
  const [open, name = ""] = /(?:^|\n)`{1,3}([a-z-]*)$/.exec(text) ?? [];
  return open !== undefined && BOT_ACTION_FENCE.startsWith(name) ? text.slice(0, -open.length) : text;
}

function Live({ delta, doll, speaker, enter, tint }: {
  delta: string; doll: DollId; speaker: ReactNode; enter: "new" | undefined; tint: CSSProperties | undefined;
}) {
  const written = useWriting(delta);
  const parts = useMemo(() => splitAssistantText(withoutOpenFence(written)), [written]);
  const body = useRef<HTMLDivElement>(null);
  if (!parts.some((part) => part.kind !== "action")) return null;
  return (
    <>
      {speaker}
      <div className="bubble theirs writing" data-enter={enter} style={tint}>
        <div ref={body}><AssistantText parts={parts} /></div>
        <Scribe doll={doll} body={body} text={written} />
      </div>
    </>
  );
}

interface Props {
  workspace: Workspace;
  desk: Desk;
  mobile: boolean;
  open: (panel: Panel) => void;
  call: () => void;
  enter: (place: Place) => void;
  openPage?: (id: string) => void;
  back?: (() => void) | undefined;
  sidebar?: ReactNode;
  covered?: boolean;
  paused?: boolean;
  onCall?: "here" | "elsewhere" | undefined;
}

export function Chat({
  workspace: w, desk, mobile, sidebar, open, openPage, call, enter: visit, back, covered = false, paused = false, onCall
}: Props) {
  const { bot, current, session, busy } = w;
  const { drafts, setDrafts, uploads, setUploads, loved, setLoved } = desk;
  const [dictating, setDictating] = useState(false);
  const [fan, spread] = useState(false);
  const [petted, pet] = useState(0);
  const [bare, uncover] = useState(false);
  const stream = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const roomy = useScreen("(min-width: 1080px)");
  const key = session?.id ?? bot.id;
  const group = session?.isGroupChat;
  const place = group ? session.id : w.selected;
  const draft = drafts.get(place) ?? "";
  const files = uploads.get(place) ?? [];
  const ready = !!draft.trim() || files.length > 0;
  const changeFiles = (next: File[]) => setUploads((old) => new Map(old).set(place, next));
  const title = group ? session.title : bot.name;
  const members = w.bots.filter((item) => session?.botIds.includes(item.id));
  const disabled = !!w.api && !bot.providerEndpointId && !bot.fallbackChain?.length && !w.provider?.available && !group;
  const [scrolledUp, setScrolledUp] = useState(false);
  const rows = useMemo(() => transcriptRows(current?.messages ?? [], w.bots, !!group), [current?.messages, w.bots, group]);
  const lastUserIndex = rows.findLastIndex((row) => row.message.role === "user");
  const turnId = current?.messages.at(-1)?.turnId ?? "";
  const seen = useArrivals(key, () => [
    ...rows.map((row) => row.planKey ?? row.message.id), ...w.pending.map((item) => item.id),
    "live:" + turnId, "notice:" + (current?.notice ?? "")
  ]);
  if (current?.delta) seen.add("streamed:" + turnId);
  const enter = (id: string) => seen.has(id) ? undefined : "new";
  const speaker = w.bots.find((item) => item.id === current?.speaker) ?? bot;
  const doll = dollOf(w, speaker.id);
  const voice = group ? tintStyle(roleOf(speaker)) : undefined;
  const thinking = w.mood === "thinking" || (w.mood === "working" && !current?.delta);
  const character = w.videoCharacter(w.selected);
  const staged = !group && (mobile ? bare : roomy);

  const lowered = useRef(0);
  const curtain = useRef<Spring>(undefined);
  curtain.current ??= new Spring(0, (position) => {
    lowered.current = position;
    const node = panel.current;
    if (!node) return;
    node.style.setProperty("--lower", String(clamp(position)));
    scene.current?.style.setProperty("--lower", String(clamp(position)));
    if (stream.current && follow.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, (position) => { if (position === 0) uncover(false); });
  useEffect(() => () => curtain.current?.stop(), []);
  useEffect(() => {
    if (!mobile || group) curtain.current?.set(0);
  }, [mobile, group, key]);
  const heldFrom = useRef(0);
  const reach = () => (panel.current?.parentElement?.clientHeight || 1) * CURTAIN;
  const pull = {
    axis: "y" as const,
    can: (_dx: number, dy: number) => mobile && !group && !fan && (dy > 0 || lowered.current > 0.02),
    start: () => {
      heldFrom.current = lowered.current;
      uncover(true);
    },
    move: ({ dy }: Drag) => curtain.current?.set(clamp(heldFrom.current + dy / reach(), 0, 1.05)),
    end: ({ speedY }: Drag) => {
      const speed = speedY / reach();
      curtain.current?.go(lowered.current + speed * 0.16 > 0.5 ? 1 : 0, speed);
    }
  };
  usePan(head, pull);
  usePan(scene, pull);

  function setDraft(text: string) {
    setDrafts((old) => new Map(old).set(place, text));
  }
  useLayoutEffect(() => {
    follow.current = true;
    setScrolledUp(false);
    spread(false);
  }, [key]);
  useLayoutEffect(() => {
    const list = stream.current;
    if (list && follow.current) list.scrollTop = list.scrollHeight;
  }, [key, current, w.pending.length, files.length]);
  useEffect(() => {
    const list = stream.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (follow.current) list.scrollTop = list.scrollHeight; });
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    return () => observer.disconnect();
  }, [key]);
  useEffect(() => {
    if (!petted) return;
    const timer = window.setTimeout(() => pet(0), PET_MS);
    return () => window.clearTimeout(timer);
  }, [petted]);
  function deliver(text: string, attached: File[] = [], accepted = () => {}) {
    if (busy || disabled || dictating) return;
    follow.current = true;
    void w.send(text, accepted, { files: attached });
  }
  const send = () => {
    if (ready) deliver(draft.trim(), files, () => {
      setDraft("");
      changeFiles([]);
    });
  };
  const names = members.map((item) => item.name).join(", ");
  const crew = names === title ? members.length + " bots" : names;
  const state = group ? crew : onCall === "here" ? "En llamada" : moodLabels[w.mood];
  const callLabel = onCall ? "Volver a la llamada" : "Llamar";
  const who = <>
    <span data-slot>{group ? <span className="face-room"><Faces w={w} ids={session.botIds.slice(0, 3)} size={27} /></span> :
      <Face w={w} bot={bot} mood={w.mood} size={44} />}</span>
    <span className="who-text"><b>{title}{!w.api && mobile && <em>De muestra</em>}</b><small key={state}>{state}</small></span>
    <ChevronDown />
  </>;
  return (
    <main className="chat" data-room={!!group} data-staged={staged} style={tintStyle(group ? ROOM_ROLE : roleOf(bot))}>
      {staged && (
        <div className="chat-scene" ref={scene}>
          <Stand character={character} onTouch={() => pet((n) => n + 1)}>
            <VideoAvatar key={character} character={character} variant="stage" paused={paused || covered}
              emotion={petted || w.mood === "happy" ? "happy" : w.mood === "error" ? "sad" : "neutral"}
              isThinking={thinking || w.mood === "working"} isAwaitingConfirmation={w.pending.some((item) => item.botId === w.selected)} />
          </Stand>
          {petted > 0 && <Sparks key={petted} character={character} />}
        </div>
      )}
      <div className="chat-panel" ref={panel}>
        <header className="chat-head" ref={head}>
          {back && <button type="button" className="round" aria-label="Volver" title="Volver" onClick={back}><ChevronLeft /></button>}
          {sidebar}
          <button type="button" className="who" aria-haspopup="menu" aria-expanded={fan} aria-label={title + ", " + state + ". Cambiar de chat"}
            onClick={() => spread(!fan)}>{who}</button>
          <button type="button" className="round tinted" title={callLabel} aria-label={callLabel} disabled={!onCall && (busy || dictating || disabled)}
            onClick={call}><Phone /></button>
          {fan && <Fan w={w} enter={visit} open={open} close={() => spread(false)} />}
        </header>
        {disabled && (
          <div className="banner" role="status">
            <span>{providers[bot.provider]} no responde.</span>
            {w.providers.filter((item) => item.available && item.provider !== bot.provider && subscriptions.some((id) => id === item.provider))
              .map((item) => <button type="button" key={item.provider} className="pill" disabled={busy}
                onClick={() => w.switchProvider(item.provider)}>Usar {providers[item.provider]}</button>)}
            <button type="button" className="pill" onClick={() => open("Models")}>Modelos</button>
          </div>
        )}
        <div className="chat-body" onClick={(event) => {
          const area = event.currentTarget.getBoundingClientRect();
          if (staged && !mobile && event.target === stream.current && event.clientX > area.right - area.width * 0.3) pet((n) => n + 1);
        }}>
          <section className="stream" ref={stream} onScroll={(event) => {
            const list = event.currentTarget;
            follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
            setScrolledUp(!follow.current);
          }}>
            <div className="transcript" role="log" aria-live="polite">
              {!rows.length && !busy && (
                <div className="hello">
                  {group ? <Faces w={w} ids={session.botIds.slice(0, 4)} size={64} /> : <Face w={w} bot={bot} size={96} />}
                  <h2>{group ? title : "Hola, soy " + bot.name}</h2>
                  <p>{group ? crew : roleName(bot.roleTitle)}</p>
                </div>
              )}
              {rows.map(({ message, artifact, parts, turn, handoffs, tools, strip, planKey }, i) => {
                const id = planKey ?? message.id;
                if (artifact) return (
                  <div className="entry" key={id} data-enter={enter(id)}>
                    <ArtifactCard openPage={openPage} artifact={artifact} workspace={w} settled={i < lastUserIndex}
                      disabled={busy || dictating || disabled} reply={(text) => deliver(text)} />
                  </div>
                );
                if (handoffs) return <SubagentBar key={message.id} handoffs={handoffs} workspace={w} />;
                if (tools) return <ToolBar key={message.id} tools={tools} />;
                return (
                  <Fragment key={message.id}>
                    <Bubble message={message} parts={parts} previous={rows[i - 1]?.message} workspace={w} loved={loved.has(message.id)}
                      enter={message.role === "assistant" && seen.has("streamed:" + message.turnId) ? undefined : enter(id)}
                      love={() => setLoved((old) => {
                        const next = new Set(old);
                        if (!next.delete(message.id)) next.add(message.id);
                        return next;
                      })} />
                    {turn.reply === message && <TurnFooter turn={turn} />}
                    {strip && <AgentStrip workspace={w} {...strip} />}
                  </Fragment>
                );
              })}
              {thinking && <Walk key={"walk:" + turnId + (current?.speaker ?? "")} doll={doll} step={stepLabel(current?.status ?? "")} tint={voice} />}
              {current?.delta && <Live key={"live:" + turnId + (current.speaker ?? "")} delta={current.delta} doll={doll} enter={enter("live:" + turnId)}
                tint={voice}
                speaker={group && <small className="speaker"><Face w={w} bot={speaker} size={22} still />{speaker.name}</small>} />}
              {w.pending.map((item) => (
                <div className="entry" key={item.id} data-enter={enter(item.id)}><Approval record={item} workspace={w} /></div>
              ))}
              {current?.notice && <small className="notice" key={current.notice} data-enter={enter("notice:" + current.notice)}>{current.notice}</small>}
              {current?.error && (
                <div role="alert" className="trouble">
                  <Doll id={doll} mood="sleep" size={40} />
                  <span>{current.error}</span>
                  <span className="actions wrap">
                    {session && <button type="button" className="pill" disabled={busy} onClick={() => w.select(bot.id, session)}>Volver a cargar</button>}
                    <button type="button" className="pill" onClick={() => open("Settings")}>Ajustes</button>
                  </span>
                </div>
              )}
              {!rows.length && !busy && !disabled && !group && (
                <div className="hints">
                  {startersFor(bot.id).map((text, i) => (
                    <button type="button" key={text} style={{ animationDelay: i * 70 + "ms" }} onClick={() => deliver(text)}>{text}</button>
                  ))}
                </div>
              )}
            </div>
          </section>
          <div className="scroll-anchor" inert={!scrolledUp}>
            <button type="button" className="round" aria-label="Bajar al final" onClick={() => {
              const list = stream.current;
              if (list) list.scrollTop = list.scrollHeight;
              follow.current = true;
              setScrolledUp(false);
            }}><ArrowDown /></button>
          </div>
        </div>
        <Composer w={w} title={group ? "la sala" : bot.name} threadId={key} draft={draft} setDraft={setDraft} files={files} changeFiles={changeFiles}
          disabled={disabled} dictating={dictating} setDictating={setDictating} send={send} covered={covered || !!onCall} open={open} input={input} />
      </div>
    </main>
  );
}
