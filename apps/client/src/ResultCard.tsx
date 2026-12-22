import { useId, useState, type ReactNode } from "react";
import {
  CalendarDays, ChevronDown, ChevronRight, ExternalLink, Files, FileText, GitBranch, ListChecks, Mail,
  MessageSquare, Table2, Wrench, X, type LucideIcon
} from "lucide-react";
import { APP_CATALOG, isKnownApp, type AppResult, type AppView, type MailResult } from "@requena-bots/shared";
import { ChatLink } from "./ChatLink.js";
import { shortWhen } from "./look/when.js";
import { useDialog } from "./useDialog.js";

const VISIBLE_ITEMS = 3;
const views = {
  mail: [Mail, "correo", "correos"], events: [CalendarDays, "cita", "citas"], files: [Files, "archivo", "archivos"],
  code: [GitBranch, "resultado", "resultados"], messages: [MessageSquare, "mensaje", "mensajes"],
  pages: [FileText, "página", "páginas"], rows: [Table2, "fila", "filas"], tasks: [ListChecks, "tarea", "tareas"]
} as const satisfies Record<AppView, readonly [LucideIcon, string, string]>;

export function appPresentation(app: string, appName: string) {
  const view = isKnownApp(app) ? APP_CATALOG[app].view : undefined;
  const [Icon, noun, plural] = view ? views[view] : [Wrench, "resultado", "resultados"];
  return { label: appName, Icon, noun, plural, view };
}

export function resultPresentation(result: AppResult | MailResult) {
  const info = appPresentation(result.app, result.kind === "mail" ? APP_CATALOG.gmail.name : result.appName);
  const [noun, plural] = result.kind === "app" && result.isChange ? ["resultado", "resultados"] : [info.noun, info.plural];
  const count = result.kind === "mail" ? result.messages.length : result.items.length;
  return { ...info, noun, plural, count: quantity(count, noun, plural) };
}

function quantity(count: number, noun: string, plural: string) {
  return count + " " + (count === 1 ? noun : plural);
}

export function ResultDate({ dateIso, full = false }: { dateIso: string; full?: boolean }) {
  const date = new Date(dateIso);
  const text = dateIso.length === 10 ? date.toLocaleDateString("es", { dateStyle: "medium", timeZone: "UTC" }) :
    full ? date.toLocaleString("es", { dateStyle: "medium", timeStyle: "short" }) : shortWhen(dateIso);
  return <time dateTime={dateIso}>{text}</time>;
}

export function ResultDialog({ label, Icon, heading, url, close, children, closeLabel = "Cerrar resultado" }: {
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
          <button type="button" className="round" aria-label={closeLabel} onClick={dismiss}><X /></button>
        </div>
        <h2 id={title} dir="auto">{heading}</h2>
        {children}
        {url && <ChatLink href={url}>Abrir en {label} <ExternalLink aria-hidden="true" /></ChatLink>}
      </div>
    </dialog>
  );
}

export function Technical({ output }: { output: string }) {
  return <details className="technical"><summary>Detalles técnicos</summary><pre tabIndex={0}>{output}</pre></details>;
}

/** A result list that is one line until it is opened. The most important rows come first. */
export function ResultCard<T>({ result, items, output, row, dialog, unread, lead, note, folded = false, children }: {
  result: MailResult | AppResult; items: T[]; output: string;
  row: (item: T) => ReactNode; dialog: (item: T, close: () => void) => ReactNode;
  unread?: (item: T) => boolean; lead?: ((item: T) => ReactNode) | undefined; note?: string | undefined; folded?: boolean; children?: ReactNode;
}) {
  const [selected, select] = useState<T>();
  const [expanded, expand] = useState(false);
  const [open, fold] = useState(!folded);
  const { Icon, label, count, plural } = resultPresentation(result);
  const more = items.length - VISIBLE_ITEMS;
  const visible = expanded ? items : items.slice(0, VISIBLE_ITEMS);
  return (
    <article className="result" aria-label={label} data-open={open}>
      <button type="button" className="result-line" aria-expanded={open} onClick={() => fold(!open)}>
        <Icon aria-hidden="true" />
        <span><strong>{label}</strong><small>{count}{note && " · " + note}</small></span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && <div className="result-body">
        {children}
        {!items.length && <small>No hay {plural}.</small>}
        {visible.map((item, index) => (
          <button key={index} type="button" aria-haspopup="dialog" className="result-row" data-unread={unread?.(item)}
            onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); select(item); }}>
            {lead?.(item)}
            {unread && <span role="img" aria-label={unread(item) ? "Sin leer" : "Leído"} />}
            <span className="result-text">{row(item)}</span>
            <ChevronRight aria-hidden="true" />
          </button>
        ))}
        {more > 0 && <button className="link" type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          {expanded ? "Ver menos " + plural : "Ver " + more + " más"}
        </button>}
        {result.omitted > 0 && <small>{result.omitted} más que no caben aquí.</small>}
        {result.nextPage && <small>Hay más en {label}.</small>}
        <Technical output={output} />
      </div>}
      {selected && dialog(selected, () => select(undefined))}
    </article>
  );
}
