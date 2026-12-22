import { useState } from "react";
import {
  DEFAULT_WEB_WATCH_INTERVAL_MINUTES, MAX_WEB_WATCH_INTERVAL_MINUTES, MIN_WEB_WATCH_INTERVAL_MINUTES,
  type WebWatchRecord
} from "@requena-bots/shared";
import { Proactivity } from "./Computer.js";
import { Confirm, Editor, stamp, Tabs, text, Toggle, useResource, type ToolProps } from "./Controls.js";
import type { Daemon } from "./daemonClient.js";
import { Routines, Skills } from "./Library.js";
import { Siesta } from "./look/Siesta.js";

const tabs = ["Rutinas", "Iniciativa", "Webs", "Habilidades"] as const;

export function Automations(props: ToolProps) {
  const [tab, select] = useState<(typeof tabs)[number]>("Rutinas");
  return <>
    <Tabs active={tab} items={tabs} select={select} />
    {tab === "Rutinas" && <Routines {...props} />}
    {tab === "Iniciativa" && <Proactivity {...props} />}
    {tab === "Habilidades" && <Skills {...props} />}
    {tab === "Webs" && (props.w.api ? <Watches w={props.w} api={props.w.api} /> :
      <Siesta doll="mihari" title="Aún no hay nada que vigilar">Conecta tu Mac para vigilar webs públicas.</Siesta>)}
  </>;
}

function WatchFields({ watch }: { watch?: WebWatchRecord }) {
  return <>
    <label>Título<input name="title" required maxLength={200} defaultValue={watch?.title} /></label>
    <label>Dirección (HTTPS)<input name="url" type="url" pattern="https://.+" required maxLength={2048}
      placeholder="https://example.org/news" defaultValue={watch?.url} /></label>
    {watch && <small>Si cambias la dirección, empieza de cero y olvida los sitios permitidos.</small>}
    <label>Cada cuántos minutos<input name="interval" type="number" required
      min={MIN_WEB_WATCH_INTERVAL_MINUTES} max={MAX_WEB_WATCH_INTERVAL_MINUTES}
      defaultValue={watch?.intervalMinutes ?? DEFAULT_WEB_WATCH_INTERVAL_MINUTES} /></label>
  </>;
}

function fields(data: FormData) {
  return { title: text(data, "title"), intervalMinutes: Number(text(data, "interval")) };
}

function Watches({ api, w }: { api: Daemon; w: ToolProps["w"] }) {
  const { data, loading, change, feedback } = useResource(api.watches, api);
  const [result, show] = useState<{ id: string; message: string; detail?: string | undefined }>();
  function save(action: () => Promise<unknown>) {
    return change(async () => {
      show(undefined);
      await action();
      void w.refreshToday();
    });
  }
  return <>
    {feedback}
    <fieldset className="controls stack" disabled={loading}>
      <Editor title="Vigilar una web" save="Empezar a vigilar" primary submit={(form) => save(() =>
        api.createWatch({ ...fields(form), botId: text(form, "bot"), url: text(form, "url") }))}>
        <label>Bot<select name="bot" defaultValue={w.selected}>
          {w.bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
        </select></label>
        <WatchFields />
      </Editor>
      {data?.length === 0 && <Siesta doll="mihari" title="Ninguna web vigilada">La primera vez guarda cómo es. Los cambios saldrán en Hoy.</Siesta>}
      {data?.map((watch) => (
        <article key={watch.id} className="card stack">
          <h3>{watch.title}</h3>
          <small>{watch.url}</small>
          <Toggle label={(w.bots.find((b) => b.id === watch.botId)?.name ?? watch.botId) +
            " · cada " + watch.intervalMinutes + " min"} checked={watch.enabled}
            change={(enabled) => save(() => api.patchWatch(watch.id, { enabled }))} />
          <small>Última vez: {stamp(watch.lastCheckedAtIso)}</small>
          {watch.lastError && <small role="alert">{watch.lastError}</small>}
          {result?.id === watch.id ? <div role="status">
            <b>{result.message}</b>{result.detail && <pre>{result.detail}</pre>}
          </div> : watch.lastDiff && <details><summary>Último cambio</summary><pre>{watch.lastDiff}</pre></details>}
          <div className="actions wrap">
            <button className="pill" onClick={() => save(async () => {
              const check = await api.checkWatch(watch.id);
              show({
                id: watch.id,
                message: check.changed ? "Ha cambiado" : watch.lastHash ? "Sigue igual" : "Guardada para comparar",
                detail: check.changed ? check.diff ?? check.watch.lastDiff : check.watch.lastExcerpt
              });
            })}>Mirar ahora</button>
            <Editor title="Cambiar" submit={(form) => save(() => {
              const url = text(form, "url");
              return api.patchWatch(watch.id, { ...fields(form), ...(url === watch.url ? {} : { url }) });
            })}><WatchFields watch={watch} /></Editor>
            <Confirm onConfirm={() => save(() => api.deleteWatch(watch.id))} />
          </div>
        </article>
      ))}
    </fieldset>
  </>;
}
