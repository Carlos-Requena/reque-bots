import { Fragment } from "react";
import type { AppItem, AppResult, AppView } from "@requena-bots/shared";
import { ResultCard, ResultDate, ResultDialog, resultPresentation } from "./ResultCard.js";

type Field = AppItem["fields"][number];

function fieldName(key: string) {
  return key.split(".").map((part) => part.replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())).join(" › ");
}

function identifier({ key, value }: Field) {
  return /(?:^|[._])(?:id|gid|sha|hash|uuid)$/i.test(key) || /[a-z]Id$/.test(key) || /^[a-f\d]{32,}$/i.test(value);
}

function fileType(value: string) {
  if (value.startsWith("application/vnd.google-apps.")) return fieldName(value.slice(value.lastIndexOf(".") + 1));
  return value === "application/pdf" ? "PDF" : value;
}

function summary(item: AppItem, view: AppView | undefined) {
  const { status, person, title, text, id } = item;
  const fields = item.fields.filter((field) => !identifier(field) && field.value !== id && field.value !== title &&
    field.value !== item.date && !/^(?:start\.date(?:Time)?|updated_at|modifiedTime|ts|timestamp)$/.test(field.key));
  const values = fields.slice(0, 3).map(({ key, value }) => fieldName(key) + " " + value).join(" · ");
  if (view === "rows") return values || text;
  if (view === "files") {
    const type = fields.find(({ key }) => /^(mime_?type|type|file_?extension|format)$/i.test(key));
    if (type) return fileType(type.value);
  }
  if (view === "events") return fields.find(({ key }) => key === "location")?.value || person || status;
  const main = view === "messages" || view === "mail" || view === "pages" ? [person, status] : [status, person];
  return main.filter(Boolean).join(" · ") || values || text;
}

function AppRow({ item, view }: { item: AppItem; view: AppView | undefined }) {
  const detail = summary(item, view);
  const event = view === "events" && item.date;
  return <>
    <span className="actions">
      <b dir="auto">{item.title}</b>
      {item.date && !event && <ResultDate dateIso={item.date} />}
    </span>
    {(detail || event) && <span>
      {event && <ResultDate dateIso={event} full />}
      {event && detail && " · "}{detail && <bdi>{detail}</bdi>}
    </span>}
  </>;
}

export function AppDialog({ result, item, close }: { result: AppResult; item: AppItem; close: () => void }) {
  const { Icon, label } = resultPresentation(result);
  const fields = item.fields.toSorted((a, b) => Number(identifier(a)) - Number(identifier(b)));
  const has = (value: string) => fields.some((field) => field.value === value);
  return (
    <ResultDialog label={label} Icon={Icon} heading={item.title} url={item.url} close={close}>
      <dl>
        {item.status && !has(item.status) && <><dt>Status</dt><dd dir="auto">{item.status}</dd></>}
        {item.person && !has(item.person) && <><dt>Person</dt><dd dir="auto">{item.person}</dd></>}
        {item.date && <><dt>Date</dt><dd><ResultDate dateIso={item.date} full /></dd></>}
        {fields.map((field, index) => <Fragment key={index}>
          <dt dir="auto" title={field.key}>{fieldName(field.key)}</dt>
          <dd dir="auto">{identifier(field) ? <small>{field.value}</small> : field.value}</dd>
        </Fragment>)}
        {item.id && <><dt>ID</dt><dd dir="auto"><small>{item.id}</small></dd></>}
      </dl>
      {item.areFieldsCut && <small>Some fields were left out.</small>}
      {(item.text || item.isTextCut) && <div className="mail-body">
        {item.text && <p dir="auto">{item.text}</p>}
        {item.isTextCut && <small>Text truncated.</small>}
      </div>}
    </ResultDialog>
  );
}

export function AppCard({ result, output }: { result: AppResult; output: string }) {
  const { view } = resultPresentation(result);
  return <ResultCard result={result} items={result.items} output={output}
    row={(item) => <AppRow item={item} view={view} />}
    dialog={(item, close) => <AppDialog result={result} item={item} close={close} />} />;
}
