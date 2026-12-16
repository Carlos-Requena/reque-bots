import { useEffect, useRef, type ReactNode } from "react";
import { ArrowUp, Check, MessagesSquare, ShieldCheck, X } from "lucide-react";
import {
  ApprovalUserActionSchema,
  isApprovalActionAllowed,
  type ApprovalUserAction,
  type BotProfile
} from "@requena-bots/shared";
import { Avatar } from "./Avatar.js";
import { copy, research, decide, decisions, pending, teamChat } from "./preview.js";

interface Turn {
  text: string;
  author: BotProfile | null;
  time: string;
}
export interface Thread {
  demo: boolean;
  decision: ApprovalUserAction | null;
  turns: Turn[];
  reactions: string[];
  draft: string;
}
export function emptyThread(demo = false): Thread {
  return { demo, decision: null, turns: [], reactions: [], draft: "" };
}

function Message({
  author,
  time,
  children
}: {
  author: BotProfile | null;
  time: string;
  children: ReactNode;
}) {
  return (
    <article className="message">
      {author ? <Avatar appearance={author.appearance} /> : <span className="user">You</span>}
      <div>
        <div className="by">
          <b>{author?.name ?? "You"}</b>
          {author && <span>APP</span>}
          <time>{time}</time>
        </div>
        {children}
      </div>
    </article>
  );
}

const labels = { allow_once: "Allow once", always_allow: "Always allow", deny: "Deny" };
const groupRestriction = "Always allow is disabled in group chats.";

function Approval({
  decision,
  choose
}: {
  decision: Thread["decision"];
  choose: (next: ApprovalUserAction) => void;
}) {
  return (
    <section className="approval">
      <div className="request">
        <ShieldCheck />
        <b>{pending(decision) ? "Approval required" : "Approval result"}</b>
        <code title="Overrides automatic permissions">ask_first</code>
      </div>
      <p>Copy Bot wants to save the launch draft.</p>
      <pre>
        files.write{"\n"}path <strong>./launch.md</strong>
        {"\n"}text <strong>"Meet your bot fleet."</strong>
      </pre>
      {decision && (
        <div role="status" className="result">
          {decisions[decision]}
        </div>
      )}
      {pending(decision) && (
        <>
          <div className="choices">
            {ApprovalUserActionSchema.options.map((action) => {
              const allowed = isApprovalActionAllowed(action, teamChat);
              return (
                <button
                  key={action}
                  disabled={!allowed}
                  title={allowed ? undefined : groupRestriction}
                  onClick={() => choose(action)}
                >
                  {action === "allow_once" && <Check />}
                  {labels[action]}
                </button>
              );
            })}
          </div>
          <small>{groupRestriction}</small>
        </>
      )}
    </section>
  );
}

interface Props {
  bot: BotProfile;
  bots: BotProfile[];
  thread: Thread;
  update: (next: Thread) => void;
  onUsage: (cost: number) => void;
  onClose: () => void;
  select: (id: string) => void;
}

export function Chat({ bot, bots, thread, update, onUsage, onClose, select }: Props) {
  const end = useRef<HTMLDivElement>(null);
  const { demo, turns, decision, reactions, draft } = thread;
  useEffect(() => {
    if (turns.length) end.current?.scrollIntoView({ block: "nearest" });
  }, [turns.length]);
  function send() {
    const text = draft.trim();
    if (!text) return;
    const time = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    const author = bots.find((b) => text.toLowerCase().includes("@" + b.name.toLowerCase())) ?? bot;
    const reply =
      author.id === copy.id
        ? "I'm on it. I can draft a short launch announcement here."
        : "I’m ready to help with " +
          author.roleTitle.toLowerCase() +
          ". This preview keeps your message on this device.";
    update({
      ...thread,
      draft: "",
      turns: [...turns, { author: null, time, text }, { author, time, text: reply }]
    });
    onUsage(Math.ceil((text.length + reply.length) / 4));
  }
  return (
    <section className="chat pane">
      <div className="panel-title">
        <MessagesSquare />
        <h2>Team chat</h2>
        <button title="Close chat" onClick={onClose}>
          <X />
        </button>
      </div>
      <div className="stream" role="log" aria-live="polite">
        <div className="date">Today</div>
        {demo && (
          <>
            <Message author={bots.find((b) => b.id === research.id) ?? research} time="10:24 AM">
              <p>
                Research is ready.{" "}
                <button className="mention" onClick={() => select(copy.id)}>
                  @Copy Bot
                </button>{" "}
                can you turn the highlights into a launch announcement?
              </p>
              <div className="reactions">
                {(
                  [
                    ["❤️", 2],
                    ["👍", 1]
                  ] as const
                ).map(([emoji, count]) => {
                  const key = emoji;
                  const active = reactions.includes(key);
                  return (
                    <button
                      key={key}
                      aria-pressed={active}
                      onClick={() =>
                        update({
                          ...thread,
                          reactions: active ? reactions.filter((v) => v !== key) : [...reactions, key]
                        })
                      }
                    >
                      {key} {count + Number(active)}
                    </button>
                  );
                })}
              </div>
            </Message>
            <Message author={bots.find((b) => b.id === copy.id) ?? copy} time="10:25 AM">
              <p>I'm on it.</p>
            </Message>
            <Approval
              decision={decision}
              choose={(action) => update({ ...thread, decision: decide(decision, action) })}
            />
          </>
        )}
        {!demo && turns.length === 0 && (
          <p className="empty">New session with {bot.name}. Type a message or @mention a bot to begin.</p>
        )}
        {turns.map((turn, i) => (
          <Message key={i} author={turn.author} time={turn.time}>
            <p>{turn.text}</p>
          </Message>
        ))}
        <div ref={end} />
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          rows={2}
          placeholder="Message the team…"
          aria-label="Message the team"
          value={draft}
          maxLength={4000}
          onChange={(e) => update({ ...thread, draft: e.target.value })}
          onKeyDown={(e) => {
            if (
              e.key !== "Enter" ||
              e.shiftKey ||
              e.nativeEvent.isComposing ||
              e.nativeEvent.keyCode === 229 ||
              window.matchMedia("(pointer: coarse)").matches
            ) return;
            e.preventDefault();
            send();
          }}
        />
        <div>
          <button
            type="button"
            disabled={draft.length + bot.name.length + 2 > 4000}
            className="tag"
            onClick={() => update({ ...thread, draft: draft + "@" + bot.name + " " })}
          >
            @ {bot.name}
          </button>
          <button className="send" disabled={!draft.trim()} title="Send message">
            <ArrowUp />
          </button>
        </div>
      </form>
    </section>
  );
}
