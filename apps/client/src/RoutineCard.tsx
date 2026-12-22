import { CirclePause, CirclePlay, Radar, Repeat, Trash2, Wallet } from "lucide-react";
import {
  APP_CATALOG, EXPENSES_READ, isKnownApp, RoutineApprovalParametersSchema, RoutineChangeParametersSchema, WEB_WATCH_READ,
  type PendingApprovalRecord, type RoutineApprovalParameters, type RoutineArtifact, type RoutineChangeArtifact,
  type RoutineChangeParameters, type RoutineListArtifact
} from "@requena-bots/shared";
import { visibleText } from "./ApprovalPreview.js";
import { clockLabel, longWhen } from "./look/when.js";
import { appPresentation } from "./ResultCard.js";

export const ROUTINE_ACTION = "routine.create";

/** The routine that an approval would create, or nothing if its parameters are not exactly one. */
export function routineApproval(record: PendingApprovalRecord): RoutineApprovalParameters | undefined {
  return record.actionKey === ROUTINE_ACTION ? RoutineApprovalParametersSchema.safeParse(record.parameters).data : undefined;
}

/** The change to a routine that an approval would make, or nothing if its parameters are not exactly one. */
export function routineChange(record: PendingApprovalRecord): RoutineChangeParameters | undefined {
  const change = RoutineChangeParametersSchema.safeParse(record.parameters).data;
  return change && record.actionKey === "routine." + change.change ? change : undefined;
}

export const CHANGES = {
  pause: { ask: "Pausar una rutina", done: "Pausada", Icon: CirclePause, about: "Deja de hacerse hasta que la vuelvas a encender." },
  resume: { ask: "Encender una rutina", done: "Encendida", Icon: CirclePlay, about: "Vuelve a hacerse a su hora." },
  delete: { ask: "Borrar una rutina", done: "Borrada", Icon: Trash2, about: "Se borra del todo. No se puede deshacer." }
} as const;

function sourceOf(id: string) {
  if (id === WEB_WATCH_READ) return { label: "Webs vigiladas", Icon: Radar };
  if (id === EXPENSES_READ) return { label: "Tus gastos", Icon: Wallet };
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
    <p className="routine-promise">Lee y te lo resume en Hoy y en su chat. Si quiere enviar o cambiar algo, te pedirá permiso.</p>
  </>;
}

export function RoutineChangeRequest({ change }: { change: RoutineChangeParameters }) {
  const { Icon, about } = CHANGES[change.change];
  return <>
    <div className="request-heading"><Icon aria-hidden="true" /><h3>{visibleText(change.name)}</h3></div>
    {change.schedules.map((schedule, index) => <p key={index}>{clockLabel(schedule)}</p>)}
    <p className="routine-promise">{about}</p>
  </>;
}

export function RoutineChangeCard({ change }: { change: RoutineChangeArtifact }) {
  const { Icon, done } = CHANGES[change.change];
  return (
    <article className="routine-card" aria-label={"Rutina " + done.toLowerCase()}>
      <Icon aria-hidden="true" /><div><strong dir="auto">{visibleText(change.name)}</strong></div>
      <span className={change.change === "resume" ? "badge good" : "badge"}>{done}</span>
    </article>
  );
}

export function RoutineListCard({ list }: { list: RoutineListArtifact }) {
  return (
    <article className="routine-list" aria-label="Sus rutinas">
      {!list.routines.length && <p>Aún no tiene rutinas.</p>}
      <ul>{list.routines.map((routine) => (
        <li key={routine.routineId} data-on={routine.enabled}>
          <Repeat aria-hidden="true" />
          <span><b dir="auto">{visibleText(routine.name)}</b>
            <small>{routine.schedules.map((schedule) => clockLabel(schedule)).join(" · ") || "Sin hora fija"}</small>
            {routine.enabled && routine.nextRunAtIso && <small>La próxima: {longWhen(routine.nextRunAtIso)}</small>}
          </span>
          {!routine.enabled && <span className="badge">Pausada</span>}
        </li>
      ))}</ul>
      {list.omitted > 0 && <small>Y {list.omitted} más en Rutinas y habilidades.</small>}
    </article>
  );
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
