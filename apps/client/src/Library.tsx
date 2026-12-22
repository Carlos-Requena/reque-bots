import { useState } from "react";
import {
  ClockRepeatSchema,
  localTimeZone,
  nextClockRun,
  MAX_TRIGGERS_PER_ROUTINE,
  MAX_CODE_SCRIPT_CHARS,
  RoutineExecutionModeSchema,
  RoutineCodeLanguageSchema,
  RoutineEventSourceSchema,
  SkillContentSchema,
  SkillScopeSchema,
  type RoutineRecord,
  type RoutineRunRecord,
  type SkillRecord
} from "@requena-bots/shared";
import { rateLimit } from "./daemonClient.js";
import { everyLabel } from "./Day.js";
import { say, templateText } from "./labels.js";
import { WEEK } from "./look/when.js";
import { Reads } from "./RoutineCard.js";
import { describe } from "./useWorkspace.js";
import { dollOf, roleOf } from "./look/cast.js";
import { Face } from "./look/Face.js";
import { Siesta } from "./look/Siesta.js";
import {
  Confirm,
  Editor,
  Resource,
  SchedulerStatus,
  stamp,
  Tabs,
  text,
  Toggle,
  type Actions,
  type ToolProps
} from "./Controls.js";

const tabs = ["Habilidades", "Rutinas"] as const;
const scopes = { private: "Solo tú", bot: "De un bot", team: "De todo el equipo" };

export function Library(props: ToolProps) {
  const [tab, select] = useState<(typeof tabs)[number]>("Habilidades");
  return (
    <div className="stack">
      <Tabs items={tabs} active={tab} select={select} />
      {tab === "Habilidades" ? <Skills {...props} /> : <Routines {...props} />}
    </div>
  );
}

const fields = [
  ["whenToApply", "Cuándo usarla"],
  ["inputsAndAccess", "Qué necesita y a qué accede"],
  ["stepsAndDecisionRules", "Pasos y reglas"],
  ["validation", "Cómo comprobarlo"],
  ["deliveryFormat", "Cómo entregarlo"],
  ["approvalActions", "Qué debe consultarte"]
] as const;

function SkillEditor({ botId, skill, run }: { botId: string; skill?: SkillRecord; run: Actions["run"] }) {
  return (
    <Editor
      title={skill ? "Cambiar" : "Nueva habilidad"}
      primary={!skill}
      submit={(data) =>
        run((api) => {
          const content = SkillContentSchema.parse({
            title: text(data, "title"),
            ...Object.fromEntries(fields.map(([key]) => [key, text(data, key)]))
          });
          if (skill) return api.patchSkill(skill.id, content);
          const scope = SkillScopeSchema.parse(data.get("scope"));
          return api.createSkill({ ...content, scope, botId: scope === "bot" ? botId : undefined });
        })
      }
    >
      <label>
        Título
        <input name="title" defaultValue={skill?.title} maxLength={200} required />
      </label>
      {!skill && (
        <label>
          Para quién
          <select name="scope">
            {SkillScopeSchema.options.map((s) => (
              <option key={s} value={s}>{scopes[s]}</option>
            ))}
          </select>
        </label>
      )}
      {fields.map(([key, label]) => (
        <label key={key}>
          {label}
          <textarea name={key} required maxLength={8000} defaultValue={skill?.[key]} />
        </label>
      ))}
    </Editor>
  );
}

export function TeamSkills(props: ToolProps) {
  return <Skills {...props} initialScope="team" />;
}

export function Skills(props: ToolProps & { initialScope?: string }) {
  const [filter, choose] = useState(props.initialScope ?? "");
  const bot = props.w.bot;
  return (
    <Resource {...props} load={(api) => Promise.all([
      api.skills(), props.initialScope ? [] : api.skillTemplates().catch(() => null)
    ])}>
      {([items, templates], { run, note }) => {
        const list = items.filter((s) => !filter || s.scope === filter);
        return (
          <>
            {!templates && <div className="row">
              <small role="alert">El paquete de habilidades no está disponible.</small>
              <button className="pill" onClick={() => run()}>Volver a probar</button>
            </div>}
            {!!templates?.length && <section className="stack">
              <h3>Para empezar</h3>
              {templates.map((template) => {
                const owner = props.w.bots.find((b) => b.id === template.botId);
                const words = templateText(template);
                return <article className="widget skill-template" key={template.id}>
                  <div className="row wrap">
                    <div className="actions">
                      <Face w={props.w} bot={owner ?? bot} size={38} still />
                      <small>{owner?.name ?? template.botId}</small>
                    </div>
                    <button className="pill" disabled={!!template.installedSkillId}
                      onClick={() => run((api) => api.installSkillTemplate(template.id))}>
                      {template.installedSkillId ? "Instalada" : "Instalar"}
                    </button>
                  </div>
                  <b>{words.title}</b><small>{words.summary}</small>
                </article>;
              })}
            </section>}
            <label>
              Biblioteca
              <select value={filter} onChange={(e) => choose(e.target.value)}>
                <option value="">Todas</option>
                {SkillScopeSchema.options.map((s) => (
                  <option key={s} value={s}>{scopes[s]}</option>
                ))}
              </select>
            </label>
            <SkillEditor botId={bot.id} run={run} />
            {!list.length && <Siesta doll={dollOf(props.w, bot.id)} tint={roleOf(bot).tint} title="Aún no sabe nada especial">Enséñale a {bot.name} una tarea para empezar.</Siesta>}
            {list.map((s) => (
              <article key={s.id} className="stack card">
                <div className="row wrap">
                  <h3>{s.title}</h3>
                  <span className="badge">
                    {scopes[s.scope]}
                    {s.isPublished ? " · Compartida" : ""}
                  </span>
                </div>
                <small>
                  {s.botId && s.botId + " · "}v{s.version} · <code>{s.contentHash.slice(0, 19)}…</code>
                </small>
                <details>
                  <summary>Instrucciones</summary>
                  <dl>
                    {fields.map(([key, label]) => (
                      <div key={key}>
                        <dt>{label}</dt>
                        <dd>{s[key]}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
                <div className="actions wrap">
                  <SkillEditor botId={bot.id} skill={s} run={run} />
                  {s.scope === "team" && (
                    <>
                      <button
                        className="pill"
                        onClick={() =>
                          run((api) => (s.isPublished ? api.unpublishSkill(s.id) : api.publishSkill(s.id)))
                        }
                      >
                        {s.isPublished ? "Dejar de compartir" : "Compartir"}
                      </button>
                      {s.isPublished && (
                        <button
                          className="pill"
                          onClick={() =>
                            run(async (api) => {
                              await api.syncSkill(s.id, bot.id);
                              note("Copiada a " + bot.name);
                            })
                          }
                        >
                          Copiar a {bot.name}
                        </button>
                      )}
                    </>
                  )}
                  <Confirm onConfirm={() => run((api) => api.deleteSkill(s.id))} />
                </div>
              </article>
            ))}
          </>
        );
      }}
    </Resource>
  );
}

function ExecutionFields({ routine, run }: { routine: RoutineRecord | undefined; run: Actions["run"] }) {
  const script = routine?.codeScript;
  const [mode, setMode] = useState(routine?.executionMode ?? "llm");
  const [language, setLanguage] = useState(script?.language ?? "node");
  const [source, setSource] = useState(script?.source ?? "");
  const [notes, setNotes] = useState("");
  return (
    <>
      <label>
        Cómo se hace
        <select
          name="executionMode"
          value={mode}
          onChange={(e) => setMode(RoutineExecutionModeSchema.parse(e.target.value))}
        >
          <option value="llm">La hace el bot</option>
          <option value="code">Con un programa</option>
        </select>
      </label>
      {mode === "code" && (
        <>
          <label>
            Lenguaje
            <select
              name="language"
              value={language}
              onChange={(e) => setLanguage(RoutineCodeLanguageSchema.parse(e.target.value))}
            >
              {RoutineCodeLanguageSchema.options.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Programa
            <textarea
              name="source"
              className="script"
              required
              spellCheck={false}
              autoCapitalize="off"
              maxLength={MAX_CODE_SCRIPT_CHARS}
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          <label className="switch">
            Que el bot resuma el resultado
            <input name="synthesizeOutput" type="checkbox" defaultChecked={script?.synthesizeOutput} />
          </label>
          <button
            type="button"
            className="pill"
            disabled={!routine}
            onClick={() =>
              routine &&
              run(async (api) => {
                const draft = await api.compileRoutineCode(routine.id, { language });
                setLanguage(draft.language);
                setSource(draft.source);
                setNotes(draft.notes || "Borrador listo. Revísalo antes de guardar.");
              }, false)
            }
          >
            Pedirle un borrador a Mihari
          </button>
          <small>
            {routine
              ? "El borrador parte de las instrucciones guardadas y sustituye lo que hay escrito. Revísalo antes de guardar."
              : "Para que Mihari lo escriba, guarda antes la rutina apagada y hecha por el bot. Luego cámbiala aquí."}
          </small>
          {notes && (
            <p className="item" role="status">
              {notes}
            </p>
          )}
        </>
      )}
    </>
  );
}

const repeats = { daily: "Todos los días", weekdays: "De lunes a viernes", weekly: "Los días que elijas", once: "Una vez" };

function localDay(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

/** The time that a form asks for. It refuses a day that is over before anything is saved. */
export function clockTrigger(data: FormData, now = new Date()) {
  const repeat = ClockRepeatSchema.parse(data.get("repeat"));
  const clock = {
    kind: "clock" as const,
    time: text(data, "time").slice(0, 5),
    repeat,
    ...(repeat === "once" ? { date: text(data, "date") } : {}),
    ...(repeat === "weekly" ? { days: data.getAll("days").map(Number) } : {})
  };
  if (clock.days?.length === 0) throw new Error("Elige al menos un día.");
  if (!nextClockRun({ ...clock, timeZone: localTimeZone() }, now)) throw new Error("Ese día y esa hora ya han pasado.");
  return clock;
}

function TimeFields() {
  const [repeat, choose] = useState<keyof typeof repeats>("daily");
  return (
    <div className="time-fields">
      <label>
        Hora
        <input name="time" type="time" required defaultValue="20:00" />
      </label>
      <label>
        Se repite
        <select name="repeat" value={repeat} onChange={(e) => choose(ClockRepeatSchema.parse(e.target.value))}>
          {ClockRepeatSchema.options.map((value) => (
            <option key={value} value={value}>{repeats[value]}</option>
          ))}
        </select>
      </label>
      {repeat === "weekly" && (
        <div className="week-days" role="group" aria-label="Días">
          {WEEK.map((day, index) => <label key={day}>
            <input type="checkbox" name="days" value={index + 1} aria-label={day} defaultChecked={index === 0} />
            <span aria-hidden="true">{day === "miércoles" ? "X" : day.charAt(0).toUpperCase()}</span>
          </label>)}
        </div>
      )}
      {repeat === "once" && (
        <label>
          Día
          <input name="date" type="date" required min={localDay(new Date())} defaultValue={localDay(new Date())} />
        </label>
      )}
    </div>
  );
}

function FirstTime() {
  const [when, choose] = useState("clock");
  return (
    <>
      <label>
        Cuándo
        <select name="when" value={when} onChange={(e) => choose(e.target.value)}>
          <option value="clock">A una hora</option>
          <option value="later">Lo pongo luego</option>
        </select>
      </label>
      {when === "clock" && <TimeFields />}
    </>
  );
}

function RoutineEditor({
  botId,
  skills,
  routine,
  run,
  note
}: {
  botId: string;
  skills: SkillRecord[];
  routine?: RoutineRecord;
  run: Actions["run"];
  note: Actions["note"];
}) {
  return (
    <Editor
      title={routine ? "Cambiar" : "Nueva rutina"}
      primary={!routine}
      submit={(data) =>
        run(async (api) => {
          const executionMode = RoutineExecutionModeSchema.parse(data.get("executionMode"));
          const fields = {
            name: text(data, "name"),
            instructions: text(data, "instructions"),
            executionMode,
            ...(executionMode === "code"
              ? {
                  codeScript: {
                    language: RoutineCodeLanguageSchema.parse(data.get("language")),
                    source: text(data, "source"),
                    synthesizeOutput: data.has("synthesizeOutput")
                  }
                }
              : {})
          };
          const skillId = text(data, "skill");
          if (routine) return api.patchRoutine(routine.id, { ...fields, skillId: skillId || null });
          const trigger = data.get("when") === "clock" ? clockTrigger(data) : undefined;
          const { id } = await api.createRoutine({
            ...fields,
            botId,
            skillId: skillId || undefined,
            enabled: data.has("enabled")
          });
          if (!trigger) return;
          try {
            await api.addTrigger(id, trigger);
          } catch (error) {
            note("La rutina está creada, pero sin hora. Pónsela en Añadir cuándo. " + describe(error));
          }
        })
      }
    >
      <label>
        Nombre
        <input name="name" required maxLength={120} defaultValue={routine?.name} />
      </label>
      <label>
        Instrucciones
        <textarea name="instructions" required maxLength={20000} defaultValue={routine?.instructions} />
      </label>
      <label>
        Habilidad que usa
        <select name="skill" defaultValue={routine?.skillId ?? ""}>
          <option value="">Ninguna</option>
          {skills
            .filter((s) => !s.botId || s.botId === botId)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} · {s.scope}
              </option>
            ))}
        </select>
      </label>
      <ExecutionFields routine={routine} run={run} />
      {!routine && <FirstTime />}
      {!routine && (
        <label className="switch">
          Encendida
          <input type="checkbox" name="enabled" defaultChecked />
        </label>
      )}
    </Editor>
  );
}

function TriggerEditor({ id, actions: { run, reveal } }: { id: string; actions: Actions }) {
  const [kind, select] = useState("clock");
  const [source, choose] = useState("github");
  const watch = kind === "event" && source === "watch";
  return (
    <Editor
      title="Añadir cuándo"
      submit={(data) =>
        run(async (api) => {
          const intervalMinutes = Number(data.get("minutes"));
          const response = await api.addTrigger(
            id,
            kind === "clock" ? clockTrigger(data) : kind === "schedule"
              ? { kind, intervalMinutes }
              : kind === "webhook"
                ? { kind }
                : {
                    kind: "event",
                    source: RoutineEventSourceSchema.parse(source),
                    filter: text(data, "filter") || undefined,
                    ...(watch ? { intervalMinutes, watchUrl: text(data, "url") } : {})
                  }
          );
          if (response.webhookSecret) reveal(response.webhookSecret);
        })
      }
    >
      <label>
        Cuándo
        <select value={kind} onChange={(e) => select(e.target.value)}>
          <option value="clock">A una hora</option>
          <option value="schedule">Cada cierto tiempo</option>
          <option value="webhook">Cuando llame otro servicio</option>
          <option value="event">Cuando pase algo</option>
        </select>
      </label>
      {kind === "clock" && <TimeFields />}
      {kind === "webhook" && <small>POST /api/webhooks/{id} con la clave de un solo uso.</small>}
      {kind === "event" && (
        <>
          <label>
            De dónde
            <select value={source} onChange={(e) => choose(e.target.value)}>
              {RoutineEventSourceSchema.options.map((s) => (
                <option key={s} value={s}>{say(s)}</option>
              ))}
            </select>
          </label>
          <label>
            Filtro
            <input name="filter" maxLength={1000} placeholder="Opcional" />
          </label>
          {watch && (
            <label>
              Web que vigilar
              <input name="url" type="url" required placeholder="https://example.org/updates" />
            </label>
          )}
        </>
      )}
      {(kind === "schedule" || watch) && (
        <label>
          Cada cuántos minutos, mínimo {watch ? 15 : 5}
          <input
            key={kind}
            name="minutes"
            type="number"
            min={watch ? 15 : 5}
            max={43200}
            defaultValue={60}
            required
          />
        </label>
      )}
    </Editor>
  );
}

function History({ items }: { items: RoutineRunRecord[] }) {
  return (
    <div className="stack">
      {!items.length && <small>Aún no se ha hecho ninguna vez.</small>}
      {items.slice(0, 20).map((item) => (
        <div key={item.id}>
          <div className="row wrap">
            <small>
              {stamp(item.startedAtIso)} · {say(item.origin)}
            </small>
            <span
              className={
                "badge " + (item.status === "failed" ? "warn" : item.status === "succeeded" ? "good" : "")
              }
            >
              {say(item.status)}
            </span>
          </div>
          {item.error && <small role="alert">{item.error}</small>}
        </div>
      ))}
    </div>
  );
}

export function Routines(props: ToolProps) {
  const { bot } = props.w;
  const [history, show] = useState<{ id: string; items: RoutineRunRecord[] }>();
  return (
    <Resource {...props} load={(api) => Promise.all([api.routines(bot.id), api.skills()])}>
      {([items, skills], actions) => {
        const { run, note, reveal } = actions;
        return (
          <>
            {props.w.api && <SchedulerStatus scheduler={props.w.scheduler} />}
            <small>Hasta 50 por bot, 8 momentos por rutina, 200 veces por hora cada una y 300 en total</small>
            <div className="row wrap">
              <RoutineEditor botId={bot.id} skills={skills} run={run} note={note} />
              <button
                className="pill"
                onClick={() =>
                  run(async (api) => {
                    const tick = await api.tickRoutines();
                    note(
                      tick.started.length +
                        " empezadas entre todos los bots" +
                        (tick.rateLimited.length
                          ? " · " + tick.rateLimited.length + " frenadas por el límite. " + rateLimit
                          : "")
                    );
                    show(undefined);
                  })
                }
              >
                Hacer las que tocan ya
              </button>
            </div>
            {!items.length && <Siesta doll={dollOf(props.w, bot.id)} tint={roleOf(bot).tint} title="Sin rutinas">{bot.name} no hace nada por su cuenta todavía.</Siesta>}
            {items.map((r) => (
              <article className="card stack" key={r.id}>
                <div className="row wrap">
                  <h3>{r.name}</h3>
                  <Toggle
                    label="Encendida"
                    checked={r.enabled}
                    change={(enabled) => run((api) => api.patchRoutine(r.id, { enabled }))}
                  />
                </div>
                <p>{r.instructions}</p>
                <span className="badge">
                  {r.executionMode === "code"
                    ? "Con un programa · " +
                      r.codeScript?.language +
                      (r.codeScript?.synthesizeOutput ? " · con resumen" : "")
                    : "La hace el bot"}
                </span>
                {r.codeScript?.scriptHash && (
                  <code className="badge digest" aria-label="Huella SHA-256 del programa">
                    {r.codeScript.scriptHash}
                  </code>
                )}
                {r.skillId && (
                  <span className="badge">
                    Habilidad · {skills.find((s) => s.id === r.skillId)?.title ?? r.skillId}
                  </span>
                )}
                {r.executionMode !== "code" && <div className="row wrap routine-reads">
                  <small>Lee sin preguntar: <Reads reads={r.reads} /></small>
                  {r.reads && <Confirm label="Dejar que lea todo" onConfirm={() => run((api) => api.patchRoutine(r.id, { reads: null }))} />}
                </div>}
                {r.triggers.map((t) => (
                  <div key={t.id} className="item stack">
                    <b>
                      {t.kind === "schedule" || t.kind === "clock"
                        ? everyLabel({ triggers: [t] })
                        : t.kind === "event"
                          ? "Aviso · " +
                            say(t.source) +
                            (t.intervalMinutes ? " cada " + t.intervalMinutes + " min" : "")
                          : "Webhook"}
                      {!t.enabled && " · apagada"}
                    </b>
                    {t.kind === "event" && (
                      <small>
                        {t.watchUrl} {t.filter}
                      </small>
                    )}
                    {t.kind === "webhook" ? (
                      <small>/api/webhooks/{r.id}</small>
                    ) : (
                      t.nextRunAtIso && <small>Próxima: {stamp(t.nextRunAtIso)}</small>
                    )}
                    <div className="actions wrap">
                      {t.kind === "webhook" && (
                        <Confirm
                          label="Cambiar la clave"
                          onConfirm={() =>
                            run(async (api) => {
                              const result = await api.rotateTrigger(r.id, t.id);
                              if (result.webhookSecret) reveal(result.webhookSecret);
                            })
                          }
                        />
                      )}
                      <Confirm
                        label="Quitar"
                        onConfirm={() => run((api) => api.deleteTrigger(r.id, t.id))}
                      />
                    </div>
                  </div>
                ))}
                <div className="actions wrap">
                  {r.triggers.length < MAX_TRIGGERS_PER_ROUTINE && (
                    <TriggerEditor id={r.id} actions={actions} />
                  )}
                  <RoutineEditor botId={bot.id} routine={r} skills={skills} run={run} note={note} />
                  <Confirm onConfirm={() => run((api) => api.deleteRoutine(r.id))} />
                </div>
                <div className="actions wrap">
                  <button
                    className="primary"
                    onClick={() =>
                      run(async (api) => {
                        const result = await api.testRoutine(r.id);
                        note(r.name + " · " + say(result.status));
                        show({ id: r.id, items: await api.runs(r.id) });
                      }, false)
                    }
                  >
                    Probar ahora
                  </button>
                  <button
                    className="pill"
                    onClick={() => run(async (api) => show({ id: r.id, items: await api.runs(r.id) }), false)}
                  >
                    {history?.id === r.id ? "Actualizar" : "Últimas veces"}
                  </button>
                </div>
                {history?.id === r.id && <History items={history.items} />}
              </article>
            ))}
          </>
        );
      }}
    </Resource>
  );
}
