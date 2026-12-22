import { Radar, Repeat } from "lucide-react";
import {
  APP_CATALOG, isKnownApp, RoutineApprovalParametersSchema, WEB_WATCH_READ,
  type PendingApprovalRecord, type RoutineApprovalParameters, type RoutineArtifact
} from "@requena-bots/shared";
import { visibleText } from "./ApprovalPreview.js";
import { clockLabel, longWhen } from "./look/when.js";
import { appPresentation } from "./ResultCard.js";

export const ROUTINE_ACTION = "routine.create";

/** The routine that an approval would create, or nothing if its parameters are not exactly one. */
export function routineApproval(record: PendingApprovalRecord): RoutineApprovalParameters | undefined {
  return record.actionKey === ROUTINE_ACTION ? RoutineApprovalParametersSchema.safeParse(record.parameters).data : undefined;
}

function sourceOf(id: string) {
  if (id === WEB_WATCH_READ) return { label: "Webs vigiladas", Icon: Radar };
  return appPresentation(id, isKnownApp(id) ? APP_CATALOG[id].name : visibleText(id));
}

/** What a routine may read. Without a list, everything that is connected. */
export function Reads({ reads }: { reads: readonly string[] | undefined }) {
  if (!reads) return <span>Todo lo que tengas conectado</span>;
  if (!reads.length) return <span>Nada, solo te escribe</span>;
  return (
    <span className="reads">
      {reads.map((id) => {
        const { label, Icon } = sourceOf(id);
        return <span key={id}><Icon aria-hidden="true" />{label}</span>;
      })}
    </span>
  );
}

export function RoutineRequest({ routine }: { routine: RoutineApprovalParameters }) {
  return <>
    <div className="request-heading"><Repeat aria-hidden="true" /><h3>{visibleText(routine.name)}</h3></div>
    <dl className="request-fields">
      <dt>Cuándo</dt><dd>{clockLabel(routine.schedule)}</dd>
      <dt>Lee</dt><dd><Reads reads={routine.reads} /></dd>
      <dt data-wide>Qué hará</dt><dd dir="auto" data-body>{visibleText(routine.instructions)}</dd>
    </dl>
    <p className="routine-promise">Solo lee y te lo resume en Hoy y en su chat. No envía ni cambia nada.</p>
  </>;
}

export function RoutineCard({ routine }: { routine: RoutineArtifact }) {
  return (
    <article className="routine-card" aria-label="Rutina creada">
      <Repeat aria-hidden="true" />
      <div>
        <strong dir="auto">{visibleText(routine.name)}</strong>
        <small>{clockLabel(routine.schedule)}</small>
        <small className="routine-reads">Lee: <Reads reads={routine.reads} /></small>
        <small>La primera: {longWhen(routine.nextRunAtIso)}</small>
      </div>
      <span className="badge good">Encendida</span>
    </article>
  );
}
