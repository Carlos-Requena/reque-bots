import { Fragment, useMemo, useState } from "react";
import type { AppItem, AppResult, AppView } from "@requena-bots/shared";
import { Initial, type Ask } from "./MailCard.js";
import { BigNumber, Changed, Compare, DayBoard, SeriesNumber, Ticket } from "./ResultArt.js";
import { ResultCard, ResultDate, ResultDialog, resultPresentation, Technical } from "./ResultCard.js";
import { fieldLabel, stateName } from "./labels.js";
import { shapeOf } from "./resultShapes.js";

type Field = AppItem["fields"][number];

const ISO = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/;

function fieldName(key: string) {
  return fieldLabel(key) ?? key.split(".").map((part) => part.replace(/([a-z])([A-Z])/g, "$1 $2")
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
  const { person, title, text, id } = item;
  const status = item.status && stateName(item.status);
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
    <span className="result-title">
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
        {item.status && !has(item.status) && <><dt>Estado</dt><dd dir="auto">{stateName(item.status)}</dd></>}
        {item.person && !has(item.person) && <><dt>Persona</dt><dd dir="auto">{item.person}</dd></>}
        {item.date && <><dt>Fecha</dt><dd><ResultDate dateIso={item.date} full /></dd></>}
        {fields.map((field, index) => <Fragment key={index}>
          <dt dir="auto" title={field.key}>{fieldName(field.key)}</dt>
          <dd dir="auto">{identifier(field) ? <small>{field.value}</small> :
            ISO.test(field.value) && !Number.isNaN(Date.parse(field.value)) ? <ResultDate dateIso={field.value} full /> : field.value}</dd>
        </Fragment>)}
        {item.id && <><dt>ID</dt><dd dir="auto"><small>{item.id}</small></dd></>}
      </dl>
      {item.areFieldsCut && <small>Faltan algunos campos.</small>}
      {(item.text || item.isTextCut) && <div className="mail-body">
        {item.text && <p dir="auto">{item.text}</p>}
        {item.isTextCut && <small>El texto está cortado.</small>}
      </div>}
    </ResultDialog>
  );
}

export function AppCard({ result, output, reply }: { result: AppResult; output: string } & Ask) {
  const [selected, select] = useState<AppItem>();
  const { view, label, Icon, count } = resultPresentation(result);
  const shape = useMemo(() => shapeOf(result, view), [result, view]);
  if (shape.kind === "list") return <ResultCard result={result} items={result.items} output={output}
    folded={result.items.length > 6}
    lead={view === "messages" ? (item) => <Initial name={item.person ?? item.title} /> : undefined}
    row={(item) => <AppRow item={item} view={view} />}
    dialog={(item, close) => <AppDialog result={result} item={item} close={close} />} />;
  return (
    <article className="result" data-open="true" data-shape={shape.kind} aria-label={label}>
      <div className="result-line"><Icon aria-hidden="true" />
        <span><strong>{label}</strong><small>{shape.kind === "change" ? "Hecho" : count}</small></span>
      </div>
      <div className="result-body">
        {shape.kind === "change" ? <Changed items={result.items} select={select} /> :
          shape.kind === "day" ? <DayBoard date={shape.date} blocks={shape.blocks} select={select} reply={reply} /> :
            shape.kind === "ticket" ? <Ticket {...shape} select={() => select(shape.item)} reply={reply} /> :
              shape.kind === "compare" ? <Compare options={shape.options} reply={reply} /> :
                shape.kind === "number" ? <BigNumber {...shape} select={() => select(shape.item)} /> :
                  <SeriesNumber series={shape.series} />}
        {result.omitted > 0 && <small>{result.omitted} más que no caben aquí.</small>}
        {result.nextPage && <small>Hay más en {label}.</small>}
        <Technical output={output} />
      </div>
      {selected && <AppDialog result={result} item={selected} close={() => select(undefined)} />}
    </article>
  );
}
