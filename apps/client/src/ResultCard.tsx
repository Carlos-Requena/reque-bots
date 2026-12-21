import { useId, useState, type ReactNode } from "react";
import {
  CalendarDays, ChevronRight, ExternalLink, Files, FileText, GitBranch, ListChecks, Mail,
  MessageSquare, Table2, Wrench, X, type LucideIcon
} from "lucide-react";
import { APP_CATALOG, isKnownApp, type AppResult, type AppView, type MailResult } from "@requena-bots/shared";
import { ChatLink } from "./ChatLink.js";
import { useDialog } from "./useDialog.js";

const VISIBLE_ITEMS = 3;
const views = {
  mail: [Mail, "message"], events: [CalendarDays, "event"], files: [Files, "file"],
  code: [GitBranch, "result"], messages: [MessageSquare, "message"], pages: [FileText, "page"],
  rows: [Table2, "row"], tasks: [ListChecks, "task"]
} as const satisfies Record<AppView, readonly [LucideIcon, string]>;

export function appPresentation(app: string, appName: string) {
  const view = isKnownApp(app) ? APP_CATALOG[app].view : undefined;
  const [Icon, noun] = view ? views[view] : [Wrench, "result"];
  return { label: appName, Icon, noun, view };
}

export function resultPresentation(result: AppResult | MailResult) {
  const info = appPresentation(result.app, result.kind === "mail" ? APP_CATALOG.gmail.name : result.appName);
  const noun = result.kind === "app" && result.isChange ? "result" : info.noun;
  const count = result.kind === "mail" ? result.messages.length : result.items.length;
  return { ...info, noun, count: quantity(count, noun) };
}

function quantity(count: number, noun: string) {
  return count + " " + noun + (count === 1 ? "" : "s");
}

export function ResultDate({ dateIso, full = false }: { dateIso: string; full?: boolean }) {
  const date = new Date(dateIso);
  const today = new Date();
  const options: Intl.DateTimeFormatOptions = dateIso.length === 10 ? { dateStyle: "medium", timeZone: "UTC" } :
    full ? { dateStyle: "medium", timeStyle: "short" } :
    today.toDateString() === date.toDateString() ? { hour: "numeric", minute: "2-digit" } :
      { month: "short", day: "numeric", year: today.getFullYear() === date.getFullYear() ? undefined : "numeric" };
  return <time dateTime={dateIso}>{date.toLocaleString(undefined, options)}</time>;
}

export function ResultDialog({ label, Icon, heading, url, close, children, closeLabel = "Close result" }: {
  label: string; Icon: LucideIcon; heading: string; url: string | undefined; close: () => void;
  children: ReactNode; closeLabel?: string;
}) {
  const [ref, dismiss] = useDialog(close);
  const title = useId();
  return (
    <dialog ref={ref} className="mail-dialog" aria-labelledby={title} tabIndex={-1} onCancel={(event) => { event.stopPropagation(); dismiss(); }}
      onClick={(event) => { if (event.target === ref.current) dismiss(); }}>
      <div className="sheet">
        <div className="row sheet-head">
          <Icon aria-hidden="true" /><b>{label}</b>
          <button type="button" className="icon" aria-label={closeLabel} onClick={dismiss}><X /></button>
        </div>
        <h2 id={title} dir="auto">{heading}</h2>
        {children}
        {url && <ChatLink href={url}>Open in {label} <ExternalLink aria-hidden="true" /></ChatLink>}
      </div>
    </dialog>
  );
}

export function ResultCard<T>({ result, items, output, row, dialog, unread }: {
  result: MailResult | AppResult; items: T[]; output: string;
  row: (item: T) => ReactNode; dialog: (item: T, close: () => void) => ReactNode;
  unread?: (item: T) => boolean;
}) {
  const [selected, select] = useState<T>();
  const [expanded, expand] = useState(false);
  const { Icon, label, count, noun } = resultPresentation(result);
  const more = items.length - VISIBLE_ITEMS;
  const visible = expanded ? items : items.slice(0, VISIBLE_ITEMS);
  return (
    <article className="mail-card" aria-label={label}>
      <div className="actions mail-head">
        <Icon aria-hidden="true" /><strong>{label}</strong>
        <small>{count}</small>
      </div>
      {!items.length && <small>No {noun}s found.</small>}
      {visible.map((item, index) => (
        <button key={index} type="button" aria-haspopup="dialog" className="mail-row" data-unread={unread?.(item)}
          onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); select(item); }}>
          {unread && <span role="img" aria-label={unread(item) ? "Unread" : "Read"} />}
          <span className="mail-summary">{row(item)}</span>
          <ChevronRight aria-hidden="true" />
        </button>
      ))}
      {more > 0 && <button className="mail-toggle" type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "Show fewer " + noun + "s" : "Show " + more + " more"}
      </button>}
      {result.omitted > 0 && <small>{quantity(result.omitted, noun)} omitted.</small>}
      {result.nextPage && <small>More results available in {label}.</small>}
      <details><summary>Technical details</summary><pre tabIndex={0}>{output}</pre></details>
      {selected && dialog(selected, () => select(undefined))}
    </article>
  );
}
