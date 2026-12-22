import { Mail, Paperclip } from "lucide-react";
import type { MailItem, MailResult } from "@requena-bots/shared";
import { MailPile } from "./MailPile.js";
import { ResultCard, ResultDate, ResultDialog } from "./ResultCard.js";
import { countOf } from "./look/when.js";

/** `reply` sends a message to the bot of this chat. It is absent when nobody can answer. */
export interface Ask {
  reply?: ((text: string) => void) | undefined;
}

export function sender(from: string) {
  return from.replace(/<[^<>]+>$/, "").trim().replace(/^["“](.*)["”]$/, "$1") || from || "Sin remitente";
}

const LABELS: Readonly<Record<string, string>> = {
  INBOX: "Recibidos", IMPORTANT: "Importante", STARRED: "Destacado", SENT: "Enviado", DRAFT: "Borrador", SPAM: "Spam",
  TRASH: "Papelera", CATEGORY_UPDATES: "Novedades", CATEGORY_PROMOTIONS: "Promociones", CATEGORY_SOCIAL: "Social",
  CATEGORY_PERSONAL: "Personal", CATEGORY_FORUMS: "Foros"
};

function labelName(label: string) {
  if (/^(UNREAD|Label_\d+)$/.test(label)) return "";
  if (Object.hasOwn(LABELS, label)) return LABELS[label] ?? label;
  if (!/^[A-Z_]+$/.test(label)) return label;
  return label.replaceAll("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

export function Initial({ name }: { name: string }) {
  return <i className="initial" aria-hidden="true">{(/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?").toUpperCase()}</i>;
}

export function MailDialog({ item, close }: { item: MailItem; close: () => void }) {
  const labels = item.labels.map(labelName).filter(Boolean);
  return (
    <ResultDialog label="Gmail" Icon={Mail} heading={item.subject || "(Sin asunto)"} url={item.url} close={close} closeLabel="Cerrar correo">
      <dl>
        <dt>De</dt><dd dir="auto">{item.from || "Sin remitente"}</dd>
        {item.to && <><dt>Para</dt><dd dir="auto">{item.to}</dd></>}
        {item.dateIso && <><dt>Fecha</dt><dd><ResultDate dateIso={item.dateIso} full /></dd></>}
      </dl>
      {!!labels.length && <div className="actions wrap">
        {labels.map((label, index) => <span className="badge" key={index}>{label}</span>)}
      </div>}
      <div className="mail-body">
        <p dir="auto">{item.text || (item.isTextCut ? "" : "Este correo no tiene texto.")}</p>
        {item.isTextCut && <small>El texto está cortado.</small>}
      </div>
      {!!item.attachments?.length && <section>
        <h3>Adjuntos</h3>
        {item.attachments.map((file, index) => <div className="actions" key={index}>
          <Paperclip aria-hidden="true" /><bdi>{file}</bdi>
        </div>)}
      </section>}
    </ResultDialog>
  );
}

/** Mail is one line that opens. The unread ones wait on top as a pile to go through one by one. */
export function MailCard({ mail, output, reply }: { mail: MailResult; output: string } & Ask) {
  const unread = mail.messages.filter((item) => item.unread);
  return <ResultCard result={mail} items={mail.messages} output={output} unread={(item) => item.unread}
    folded={!unread.length && mail.messages.length > 3}
    note={unread.length ? countOf(unread.length, "sin leer", "sin leer") : undefined}
    lead={(item) => <Initial name={sender(item.from)} />}
    dialog={(item, close) => <MailDialog item={item} close={close} />}
    row={(item) => <>
      <span className="result-title">
        <b dir="auto">{sender(item.from)}</b>
        {!!item.attachments?.length && <Paperclip role="img" aria-label="Con adjuntos" />}
        {item.dateIso && <ResultDate dateIso={item.dateIso} />}
      </span>
      <span dir="auto">{item.subject || "(Sin asunto)"}</span>
    </>}>
    {reply && unread.length > 1 && <MailPile items={unread.slice(0, 8)} reply={reply} />}
  </ResultCard>;
}
