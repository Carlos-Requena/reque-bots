import { useState } from "react";
import {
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
import { BotMark } from "./Avatar.js";
import { isVideoCharacterId } from "./avatar/manifest.js";
import { rateLimit } from "./daemonClient.js";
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

const tabs = ["Skills", "Routines"] as const;
export function Library(props: ToolProps) {
  const [tab, select] = useState<(typeof tabs)[number]>("Skills");
  return (
    <div className="stack">
      <Tabs items={tabs} active={tab} select={select} />
      {tab === "Skills" ? <Skills {...props} /> : <Routines {...props} />}
    </div>
  );
}

const fields = [
  ["whenToApply", "When to apply"],
  ["inputsAndAccess", "Inputs and access"],
  ["stepsAndDecisionRules", "Steps and decision rules"],
  ["validation", "Validation"],
  ["deliveryFormat", "Delivery format"],
  ["approvalActions", "Approval actions"]
] as const;

function SkillEditor({ botId, skill, run }: { botId: string; skill?: SkillRecord; run: Actions["run"] }) {
  return (
    <Editor
      title={skill ? "Edit" : "Create skill"}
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
        Title
        <input name="title" defaultValue={skill?.title} maxLength={200} required />
      </label>
      {!skill && (
        <label>
          Scope
          <select name="scope">
            {SkillScopeSchema.options.map((s) => (
              <option key={s}>{s}</option>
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
              <small role="alert">Daily Skills Pack unavailable.</small>
              <button className="pill" onClick={() => run()}>Retry</button>
            </div>}
            {!!templates?.length && <section className="stack">
              <h3>Daily Skills Pack</h3>
              {templates.map((template) => {
                const owner = props.w.bots.find((b) => b.id === template.botId);
                return <article className="widget skill-template" key={template.id}>
                  <div className="row wrap">
                    <div className="actions">
                      <BotMark appearance={(owner ?? bot).appearance}
                        character={isVideoCharacterId(template.botId) ? template.botId : undefined} />
                      <small>{owner?.name ?? template.botId}</small>
                    </div>
                    <button className="pill" disabled={!!template.installedSkillId}
                      onClick={() => run((api) => api.installSkillTemplate(template.id))}>
                      {template.installedSkillId ? "Installed" : "Install"}
                    </button>
                  </div>
                  <b>{template.title}</b><small>{template.summary}</small>
                </article>;
              })}
            </section>}
            <label>
              Library
              <select value={filter} onChange={(e) => choose(e.target.value)}>
                <option value="">All skills</option>
                {SkillScopeSchema.options.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <SkillEditor botId={bot.id} run={run} />
            {!list.length && <small>Teach {bot.name} a task to get started.</small>}
            {list.map((s) => (
              <article key={s.id} className="stack card">
                <div className="row wrap">
                  <h3>{s.title}</h3>
                  <span className="badge">
                    {s.scope}
                    {s.isPublished ? " · Published" : ""}
                  </span>
                </div>
                <small>
                  {s.botId && s.botId + " · "}v{s.version} · <code>{s.contentHash.slice(0, 19)}…</code>
                </small>
                <details>
                  <summary>Task instructions</summary>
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
                        {s.isPublished ? "Unpublish" : "Publish"}
                      </button>
                      {s.isPublished && (
                        <button
                          className="pill"
                          onClick={() =>
                            run(async (api) => {
                              await api.syncSkill(s.id, bot.id);
                              note("Synced to " + bot.name);
                            })
                          }
                        >
                          Sync to {bot.name}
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
        Execution mode
        <select
          name="executionMode"
          value={mode}
          onChange={(e) => setMode(RoutineExecutionModeSchema.parse(e.target.value))}
        >
          <option value="llm">LLM</option>
          <option value="code">Code Mode</option>
        </select>
      </label>
      {mode === "code" && (
        <>
          <label>
            Language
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
            Script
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
            Synthesize output with bot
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
                setNotes(draft.notes || "Draft ready. Review the script before saving.");
              }, false)
            }
          >
            Draft script with Mihari
          </button>
          <small>
            {routine
              ? "Drafting uses saved instructions and replaces the editor text. Review before saving."
              : "To use Mihari, first save as a disabled LLM routine, then edit it in Code Mode."}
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

function RoutineEditor({
  botId,
  skills,
  routine,
  run
}: {
  botId: string;
  skills: SkillRecord[];
  routine?: RoutineRecord;
  run: Actions["run"];
}) {
  return (
    <Editor
      title={routine ? "Edit" : "Create routine"}
      primary={!routine}
      submit={(data) =>
        run((api) => {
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
          return routine
            ? api.patchRoutine(routine.id, { ...fields, skillId: skillId || null })
            : api.createRoutine({
                ...fields,
                botId,
                skillId: skillId || undefined,
                enabled: data.has("enabled")
              });
        })
      }
    >
      <label>
        Name
        <input name="name" required maxLength={120} defaultValue={routine?.name} />
      </label>
      <label>
        Instructions
        <textarea name="instructions" required maxLength={20000} defaultValue={routine?.instructions} />
      </label>
      <label>
        Linked skill
        <select name="skill" defaultValue={routine?.skillId ?? ""}>
          <option value="">None</option>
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
      {!routine && (
        <label className="switch">
          Enabled
          <input type="checkbox" name="enabled" defaultChecked />
        </label>
      )}
    </Editor>
  );
}

function TriggerEditor({ id, actions: { run, reveal } }: { id: string; actions: Actions }) {
  const [kind, select] = useState("schedule");
  const [source, choose] = useState("github");
  const watch = kind === "event" && source === "watch";
  return (
    <Editor
      title="Add trigger"
      submit={(data) =>
        run(async (api) => {
          const intervalMinutes = Number(data.get("minutes"));
          const response = await api.addTrigger(
            id,
            kind === "schedule"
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
        Trigger
        <select value={kind} onChange={(e) => select(e.target.value)}>
          <option>schedule</option>
          <option>webhook</option>
          <option>event</option>
        </select>
      </label>
      {kind === "webhook" && <small>POST /api/webhooks/{id} with the one-time token as bearer.</small>}
      {kind === "event" && (
        <>
          <label>
            Source
            <select value={source} onChange={(e) => choose(e.target.value)}>
              {RoutineEventSourceSchema.options.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            Filter
            <input name="filter" maxLength={1000} placeholder="Optional" />
          </label>
          {watch && (
            <label>
              Watch URL
              <input name="url" type="url" required placeholder="https://example.org/updates" />
            </label>
          )}
        </>
      )}
      {(kind === "schedule" || watch) && (
        <label>
          Interval in minutes · minimum {watch ? 15 : 5}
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
      {!items.length && <small>No runs yet.</small>}
      {items.slice(0, 20).map((item) => (
        <div key={item.id}>
          <div className="row wrap">
            <small>
              {stamp(item.startedAtIso)} · {item.origin}
            </small>
            <span
              className={
                "badge " + (item.status === "failed" ? "warn" : item.status === "succeeded" ? "good" : "")
              }
            >
              {item.status}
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
            <small>50/bot · 8 triggers · 200/hr per routine · 300/hr per account</small>
            <div className="row wrap">
              <RoutineEditor botId={bot.id} skills={skills} run={run} />
              <button
                className="pill"
                onClick={() =>
                  run(async (api) => {
                    const tick = await api.tickRoutines();
                    note(
                      tick.started.length +
                        " started across all bots" +
                        (tick.rateLimited.length
                          ? " · " + tick.rateLimited.length + " limited. " + rateLimit
                          : "")
                    );
                    show(undefined);
                  })
                }
              >
                Tick due · all bots
              </button>
            </div>
            {!items.length && <small>No routines for {bot.name} yet.</small>}
            {items.map((r) => (
              <article className="card stack" key={r.id}>
                <div className="row wrap">
                  <h3>{r.name}</h3>
                  <Toggle
                    label="Enabled"
                    checked={r.enabled}
                    change={(enabled) => run((api) => api.patchRoutine(r.id, { enabled }))}
                  />
                </div>
                <p>{r.instructions}</p>
                <span className="badge">
                  {r.executionMode === "code"
                    ? "Code Mode · " +
                      r.codeScript?.language +
                      (r.codeScript?.synthesizeOutput ? " · Synthesis on" : "")
                    : "LLM"}
                </span>
                {r.codeScript?.scriptHash && (
                  <code className="badge digest" aria-label="Saved script SHA-256">
                    {r.codeScript.scriptHash}
                  </code>
                )}
                {r.skillId && (
                  <span className="badge">
                    Skill · {skills.find((s) => s.id === r.skillId)?.title ?? r.skillId}
                  </span>
                )}
                {r.triggers.map((t) => (
                  <div key={t.id} className="item stack">
                    <b>
                      {t.kind === "schedule"
                        ? "Every " + t.intervalMinutes + " min"
                        : t.kind === "event"
                          ? "Event · " +
                            t.source +
                            (t.intervalMinutes ? " every " + t.intervalMinutes + " min" : "")
                          : "Webhook"}
                      {!t.enabled && " · Off"}
                    </b>
                    {t.kind === "event" && (
                      <small>
                        {t.watchUrl} {t.filter}
                      </small>
                    )}
                    {t.kind === "webhook" ? (
                      <small>/api/webhooks/{r.id}</small>
                    ) : (
                      t.nextRunAtIso && <small>Next · {stamp(t.nextRunAtIso)}</small>
                    )}
                    <div className="actions wrap">
                      {t.kind === "webhook" && (
                        <Confirm
                          label="Rotate secret"
                          onConfirm={() =>
                            run(async (api) => {
                              const result = await api.rotateTrigger(r.id, t.id);
                              if (result.webhookSecret) reveal(result.webhookSecret);
                            })
                          }
                        />
                      )}
                      <Confirm
                        label="Remove trigger"
                        onConfirm={() => run((api) => api.deleteTrigger(r.id, t.id))}
                      />
                    </div>
                  </div>
                ))}
                <div className="actions wrap">
                  {r.triggers.length < MAX_TRIGGERS_PER_ROUTINE && (
                    <TriggerEditor id={r.id} actions={actions} />
                  )}
                  <RoutineEditor botId={bot.id} routine={r} skills={skills} run={run} />
                  <Confirm onConfirm={() => run((api) => api.deleteRoutine(r.id))} />
                </div>
                <div className="actions wrap">
                  <button
                    className="primary"
                    onClick={() =>
                      run(async (api) => {
                        const result = await api.testRoutine(r.id);
                        note(r.name + " · " + result.status);
                        show({ id: r.id, items: await api.runs(r.id) });
                      }, false)
                    }
                  >
                    Test run
                  </button>
                  <button
                    className="pill"
                    onClick={() => run(async (api) => show({ id: r.id, items: await api.runs(r.id) }), false)}
                  >
                    {history?.id === r.id ? "Refresh history" : "Run history"}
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
