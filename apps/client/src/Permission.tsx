import { useMemo, useRef, useState } from "react";
import { applyEdits, ApprovalFields, editableData } from "./ApprovalEditor.js";
import { linkApproval, LinkRequest } from "./DailyCards.js";
import type { ApprovalUserAction, PendingApprovalRecord } from "@requena-bots/shared";
import {
  ApprovalPreview, composioApproval, directApproval, DirectPreview, executionTarget, isExecution, requestJson, RequestHeading, RequestScroll, visibleText
} from "./ApprovalPreview.js";
import { DeletionRequest, expenseDeletion } from "./ExpenseCard.js";
import { canDecide } from "./daemonClient.js";
import { own, reasonText } from "./labels.js";
import { CHANGES, ROUTINE_ACTION, routineApproval, routineChange, RoutineChangeRequest, RoutineRequest } from "./RoutineCard.js";
import { Face } from "./look/Face.js";
import { HoldButton, SplitButton } from "./look/controls.js";
import { roleOf, tintStyle } from "./look/cast.js";
import { describe, type Workspace } from "./useWorkspace.js";

const plainActions: Readonly<Record<string, string>> = {
  "files.write": "Guardar un archivo", "sandbox.exec": "Ejecutar algo en el ordenador",
  [ROUTINE_ACTION]: "Crear una rutina", "routine.pause": CHANGES.pause.ask, "routine.resume": CHANGES.resume.ask,
  "routine.delete": CHANGES.delete.ask, "expense.delete": "Borrar un gasto"
};

/** A bot asks to do something. Holding the button allows it once. */
export function Approval({ record, workspace: w, signed = false }: {
  record: PendingApprovalRecord; workspace: Workspace; signed?: boolean;
}) {
  const request = w.current?.requests.get(record.id);
  const bot = w.bots.find((item) => item.id === record.botId);
  const name = bot?.name ?? record.botId;
  const saving = w.decidingId === record.id;
  const preview = useMemo(() => composioApproval(record), [record]);
  const single = preview?.tools.length === 1 ? preview.tools[0] : undefined;
  const direct = useMemo(() => directApproval(record), [record]);
  const routine = useMemo(() => routineApproval(record), [record]);
  const change = useMemo(() => routineChange(record), [record]);
  const link = useMemo(() => linkApproval(record), [record]);
  const deletion = useMemo(() => expenseDeletion(record), [record]);
  const asked = routine ?? change ?? link ?? deletion;
  const editable = useMemo(() => w.api ? editableData(record) : undefined, [record, w.api]);
  const [editing, edit] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const garbled = /^(?:routine|expense)\./.test(record.actionKey) && !asked;
  const execution = isExecution(record);
  const showRecord = w.api || execution;
  const source = execution ? executionTarget(record) : visibleText(request ? request.serverId + " · " + request.toolName : name);
  const resumes = !record.isBackgroundRoutine && !record.isProactiveBackground &&
    w.sessions.some((session) => session.id === record.sessionId && session.sessionKind === "chat");
  const blocked = w.deciding || w.busy;
  function decide(action: ApprovalUserAction) {
    void (async () => {
      const written = editing && editable && form.current && action !== "deny" ? applyEdits(editable, new FormData(form.current)) : editable;
      const target = written && written !== editable ? await w.editApproval(record, written) : record;
      await w.decide(target, action);
    })().catch((error: unknown) => w.setError(describe(error)));
  }
  const content = <>
    {preview ? <ApprovalPreview preview={preview} /> : routine ? <RoutineRequest routine={routine} /> : change ? <RoutineChangeRequest change={change} /> : link ? <LinkRequest link={link} /> : deletion ? <DeletionRequest payment={deletion} /> : direct ? <>
      <div className="request-heading"><direct.Icon aria-hidden="true" /><h3>{visibleText(direct.title)}</h3></div>
      <DirectPreview request={direct} />
    </> :
      <h3>{visibleText(own(plainActions, record.actionKey) ?? (showRecord ? record.actionKey : record.reason))}</h3>}
    {!asked && <p>{preview ? source : direct ? visibleText(direct.label + " · " + direct.host) :
      visibleText(showRecord ? reasonText(record.reason) : "Notas del lanzamiento · launch.md")}</p>}
    {showRecord && (
      <details open={preview ? preview.warning : !asked && !direct?.trusted}>
        <summary>Detalles técnicos</summary>
        {(preview ?? asked ?? direct) && <small>{visibleText(record.reason)}</small>}
        <small>{visibleText(record.originatingUser)} · {record.isGroupChat ? "Sala" : "Chat directo"} · {visibleText(record.sessionId)}</small>
        <small>{visibleText(record.actionKey)}</small>
        <pre>{requestJson(record.parameters)}</pre>
        {record.expiresAtIso && <small>Caduca el {new Date(record.expiresAtIso).toLocaleString("es")}</small>}
      </details>
    )}
  </>;
  return (
    <article className="permission" data-state={saving ? "saving" : "pending"} style={bot && tintStyle(roleOf(bot))}
      aria-label={name + " pide permiso"}>
      {signed && bot && <div className="permission-from">
        <Face w={w} bot={bot} size={30} still /><span>{name} pide permiso</span>
      </div>}
      {execution && (single ? <RequestHeading tool={single} /> : preview ? <h3>{preview.tools.length} acciones en tus apps</h3> :
        <small className="permission-warn">Destino sin comprobar · {source}</small>)}
      {asked && <small className="permission-kind">{change ? CHANGES[change.change].ask : link ? link.title : deletion ? "Tus gastos" : "Rutina nueva"}</small>}
      {garbled && <small className="permission-warn">No está bien escrita. Mira los detalles antes de decidir.</small>}
      {editing && editable ? <RequestScroll><form className="stack approval-form" ref={form} onSubmit={(event) => event.preventDefault()}>
        <ApprovalFields data={editable} />
      </form></RequestScroll> : execution || asked ? <RequestScroll>{content}</RequestScroll> : content}
      <HoldButton disabled={blocked || !canDecide(record, "allow_once")} onHeld={() => decide("allow_once")}>
        {saving ? "Guardando" : editing ? "Mantén para permitir con tus cambios" : "Mantén para permitir"}
      </HoldButton>
      <div className="permission-more">
        {editable && canDecide(record, "allow_once") && <button type="button" className="link" aria-pressed={editing} disabled={blocked}
          onClick={() => edit(!editing)}>{editing ? "Dejarlo como estaba" : "Cambiar antes"}</button>}
        {!editing && canDecide(record, "always_allow") && (
          <SplitButton tone="plain" disabled={blocked} question="¿Permitirlo siempre?" yes="Sí, siempre" no="No"
            onConfirm={() => decide("always_allow")}>Permitir siempre</SplitButton>
        )}
        <button type="button" className="link" disabled={blocked || !canDecide(record, "deny")} onClick={() => decide("deny")}>Denegar</button>
      </div>
      {record.isGroupChat ? (
        <small>{canDecide(record, "deny") ? "En una sala no se puede permitir para siempre." : "Solo puede decidir quien empezó este turno."}</small>
      ) : record.isBackgroundRoutine ? <small>Lo propone una rutina. Si lo permites se hace, y el resultado sale en su chat.</small> : signed && resumes && <small>Al permitirlo, sigue con lo que estaba haciendo.</small>}
    </article>
  );
}
