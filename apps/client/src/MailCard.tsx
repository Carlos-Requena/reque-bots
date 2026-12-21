import { Mail, Paperclip } from "lucide-react";
import type { MailItem, MailResult } from "@requena-bots/shared";
import { ResultCard, ResultDate, ResultDialog } from "./ResultCard.js";

function sender(from: string) {
  return from.replace(/<[^<>]+>$/, "").trim().replace(/^["“](.*)["”]$/, "$1") || from || "Unknown sender";
}

function labelName(label: string) {
  if (/^(UNREAD|Label_\d+)$/.test(label)) return "";
  if (!/^[A-Z_]+$/.test(label)) return label;
  return label.replace(/^CATEGORY_/, "").replaceAll("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

export function MailDialog({ item, close }: { item: MailItem; close: () => void }) {
  const labels = item.labels.map(labelName).filter(Boolean);
  return (
    <ResultDialog label="Gmail" Icon={Mail} heading={item.subject || "(No subject)"} url={item.url}
      close={close} closeLabel="Close message">
      <dl>
        <dt>From</dt><dd dir="auto">{item.from || "Unknown sender"}</dd>
        {item.to && <><dt>To</dt><dd dir="auto">{item.to}</dd></>}
        {item.dateIso && <><dt>Date</dt><dd><ResultDate dateIso={item.dateIso} full /></dd></>}
      </dl>
      {!!labels.length && <div className="actions wrap">
        {labels.map((label, index) => <span className="badge" key={index}>{label}</span>)}
      </div>}
      <div className="mail-body">
        <p dir="auto">{item.text || (item.isTextCut ? "" : "No message text available.")}</p>
        {item.isTextCut && <small>Message text truncated.</small>}
      </div>
      {!!item.attachments?.length && <section>
        <h3>Attachments</h3>
        {item.attachments.map((file, index) => <div className="actions" key={index}>
          <Paperclip aria-hidden="true" /><bdi>{file}</bdi>
        </div>)}
      </section>}
    </ResultDialog>
  );
}

export function MailCard({ mail, output }: { mail: MailResult; output: string }) {
  return <ResultCard result={mail} items={mail.messages} output={output} unread={(item) => item.unread}
    dialog={(item, close) => <MailDialog item={item} close={close} />}
    row={(item) => <>
      <span className="actions">
        <b dir="auto">{sender(item.from)}</b>
        {!!item.attachments?.length && <Paperclip role="img" aria-label="Has attachments" />}
        {item.dateIso && <ResultDate dateIso={item.dateIso} />}
      </span>
      <span dir="auto">{item.subject || "(No subject)"}</span>
    </>} />;
}
