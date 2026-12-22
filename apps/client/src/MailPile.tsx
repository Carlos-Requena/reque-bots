import { useRef, useState } from "react";
import { Archive, Reply, Undo2 } from "lucide-react";
import type { MailItem } from "@requena-bots/shared";
import { Initial, sender } from "./MailCard.js";
import { animate, buzz, usePan } from "./look/motion.js";
import { countOf } from "./look/when.js";
import { idNote, quoted } from "./resultShapes.js";

type Choice = "archive" | "answer" | "leave";
const THROW = 96;

function name(item: MailItem) {
  return quoted(item.subject || "(Sin asunto)") + " de " + quoted(sender(item.from)) + idNote(item.id);
}

export function triageMessage(items: readonly MailItem[], choices: ReadonlyMap<string, Choice>) {
  const pick = (choice: Choice) => items.filter((item) => choices.get(item.id) === choice).map(name);
  const archive = pick("archive");
  const answer = pick("answer");
  return [
    archive.length ? "Archiva " + (archive.length === 1 ? "este correo" : "estos correos") + ":\n" + archive.map((line) => "- " + line).join("\n") : "",
    answer.length ? "Prepárame una respuesta para:\n" + answer.map((line) => "- " + line).join("\n") : ""
  ].filter(Boolean).join("\n\n");
}

/** Unread mail, one card at a time: right to archive it, left to have it answered. */
export function MailPile({ items, reply }: { items: readonly MailItem[]; reply: (text: string) => void }) {
  const [choices, choose] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [sent, finish] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const left = items.filter((item) => !choices.has(item.id));
  const [top] = left;
  function decide(choice: Choice, from = 0) {
    if (!top) return;
    buzz(12);
    const id = top.id;
    const done = () => choose((old) => new Map(old).set(id, choice));
    const side = choice === "answer" ? -1 : choice === "archive" ? 1 : 0;
    const exit = animate(card.current, [
      { transform: `translateX(${from}px) rotate(${from * 0.05}deg)` },
      { transform: side ? `translateX(${side * 420}px) rotate(${side * 14}deg)` : "translateY(-60px) scale(.9)", opacity: 0 }
    ], { duration: 240, easing: "cubic-bezier(.3,.1,.6,1)" });
    if (card.current) card.current.style.transform = "";
    if (exit) void exit.finished.then(done, done);
    else done();
  }
  usePan(card, {
    axis: "x",
    move: ({ dx }) => {
      const node = card.current;
      if (!node) return;
      node.style.transform = `translateX(${dx}px) rotate(${dx * 0.05}deg)`;
      node.dataset.side = Math.abs(dx) < 24 ? "" : dx > 0 ? "archive" : "answer";
    },
    end: ({ dx, speedX }) => {
      const node = card.current;
      if (node) node.dataset.side = "";
      if (Math.abs(dx + speedX * 0.12) > THROW) return decide(dx > 0 ? "archive" : "answer", dx);
      if (node) {
        node.style.transform = "";
        animate(node, [{ transform: `translateX(${dx}px) rotate(${dx * 0.05}deg)` }, { transform: "none" }]);
      }
    }
  });
  const message = triageMessage(items, choices);
  const last = [...choices.keys()].at(-1);
  if (sent) return null;
  return (
    <div className="pile" data-own-drag>
      <div className="pile-deck" data-left={Math.min(3, left.length)}>
        {top ? (
          <div className="pile-card" ref={card} key={top.id}>
            <span className="pile-from"><Initial name={sender(top.from)} /><b dir="auto">{sender(top.from)}</b></span>
            <strong dir="auto">{top.subject || "(Sin asunto)"}</strong>
            <p dir="auto">{top.text}</p>
          </div>
        ) : <div className="pile-end"><b>Ya está</b><small>{message ? "Falta pedírselo." : "Se quedan como están."}</small></div>}
      </div>
      {top && <div className="pile-acts">
        <button type="button" className="pill" onClick={() => decide("answer")}><Reply />Contestar</button>
        <button type="button" className="link" onClick={() => decide("leave")}>Dejar</button>
        <button type="button" className="pill" onClick={() => decide("archive")}><Archive />Archivar</button>
      </div>}
      <div className="pile-foot">
        {last && <button type="button" className="link" onClick={() => choose((old) => {
          const next = new Map(old);
          next.delete(last);
          return next;
        })}><Undo2 />Deshacer</button>}
        {message ? <button type="button" className="primary" onClick={() => { finish(true); reply(message); }}>
          Pedírselo ({choices.size - [...choices.values()].filter((item) => item === "leave").length})
        </button> : <small>{countOf(left.length, "por mirar", "por mirar")}</small>}
      </div>
    </div>
  );
}
