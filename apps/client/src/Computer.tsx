import { useState } from "react";
import { Monitor, Moon, Play, ShieldCheck } from "lucide-react";
import { DEFAULT_SANDBOX_ZONES, type McpServerRecord } from "@requena-bots/shared";
import { args, Confirm, Editor, hosts, Resource, stamp, text, type ToolProps } from "./Controls.js";
import { say } from "./labels.js";

export function Computer(props: ToolProps) {
  const { w } = props;
  return (
    <Resource {...props} load={(api) => api.sandboxes()}>
      {({ runtime, zones }, { run }) => (
        <>
          <div className="row wrap">
            <h3 className="actions">
              <Monitor />
              {runtime.runtime === "orbstack" ? "OrbStack" : "Docker"} {runtime.version}
            </h3>
            <span className={"badge " + (runtime.available ? "good" : "warn")}>
              {runtime.available ? "En marcha" : "Parado"}
            </span>
            <button className="pill" onClick={() => run()}>
              Actualizar
            </button>
          </div>
          {!runtime.available && (
            <div className="item">
              Despierta una zona y OrbStack se abre solo en el Mac. Si usas Docker Desktop, ábrelo y actualiza.
            </div>
          )}
          {!zones.some((z) => z.zoneId === w.bot.securityZoneId) && (
            <small>No hay ninguna zona para {w.bot.name}.</small>
          )}
          {zones.map((z) => {
            const active = z.zoneId === w.bot.securityZoneId;
            return (
              <article className={"card stack" + (active ? " active-zone" : "")} key={z.zoneId}>
                <div className="row wrap">
                  <h3>{z.label}</h3>
                  <span
                    className={
                      "badge " + (z.status === "running" ? "good" : z.status === "degraded" ? "warn" : "")
                    }
                  >
                    {say(z.status)}
                  </span>
                </div>
                <small>
                  {z.zoneId}
                  {active ? " · la de este bot" : ""} · {say(z.networkPolicy)} · se duerme a los {z.idleHibernateSeconds} s
                </small>
                {z.networkPolicy === "allowlist_only" && (
                  <small>Filtro de red en tu Mac: DNS fijo, puertos 80 y 443, y TLS comprobado</small>
                )}
                <p>{z.allowedHosts.join(", ") || "Sin salida a internet"}</p>
                {z.lastError && <small role="alert">{z.lastError}</small>}
                <div className="actions wrap">
                  <button
                    className="pill"
                    disabled={runtime.available && z.status === "running"}
                    onClick={() => run((api) => api.wake(z.zoneId))}
                  >
                    <Play />
                    Despertar
                  </button>
                  <button
                    className="pill"
                    disabled={!runtime.available || z.status === "hibernated"}
                    onClick={() => run((api) => api.hibernate(z.zoneId))}
                  >
                    <Moon />
                    Dormir
                  </button>
                  <Editor
                    title="Cambiar"
                    submit={(data) =>
                      run((api) => {
                        const networkPolicy =
                          text(data, "policy") === "deny_all" ? "deny_all" : "allowlist_only";
                        return api.updatePolicy(z.zoneId, {
                          networkPolicy,
                          allowedHosts: networkPolicy === "deny_all" ? [] : hosts(data),
                          idleHibernateSeconds: Number(text(data, "idle"))
                        });
                      })
                    }
                  >
                    <label>
                      Salida a internet
                      <select name="policy" defaultValue={z.networkPolicy}>
                        <option value="deny_all">{say("deny_all")}</option>
                        <option value="allowlist_only">{say("allowlist_only")}</option>
                      </select>
                    </label>
                    <label>
                      Sitios permitidos
                      <input
                        name="hosts"
                        placeholder="docs.example.org, api.example.org"
                        defaultValue={z.allowedHosts.join(", ")}
                      />
                    </label>
                    <small>Sin salida, la lista se vacía.</small>
                    <label>
                      Se duerme a los (segundos)
                      <input
                        name="idle"
                        type="number"
                        min={60}
                        max={86400}
                        required
                        defaultValue={z.idleHibernateSeconds}
                      />
                    </label>
                  </Editor>
                </div>
              </article>
            );
          })}
          {DEFAULT_SANDBOX_ZONES.filter((z) => !zones.some((item) => z.zoneId === item.zoneId)).map((z) => (
            <small key={z.zoneId}>{z.label} · sin registrar</small>
          ))}
        </>
      )}
    </Resource>
  );
}

export function toolOptions(servers: McpServerRecord[], readOnly = false) {
  return servers
    .filter((s) => s.enabled)
    .flatMap((s) =>
      s.tools
        .filter((t) => !readOnly || t.readOnlyHint)
        .map((t) => ({
          label: s.name + " · " + t.name,
          serverId: s.id,
          toolName: t.name
        }))
    );
}

export function Proactivity(props: ToolProps) {
  const { w } = props;
  const [selected, choose] = useState("");
  const id = w.bot.id;
  const state = w.activity.get(id) ?? w.bot.proactivity;
  const rejected = state.rejectedAtIso;
  return (
    <Resource {...props} load={(api) => api.mcpServers()}>
      {(servers, { run, note }) => {
        const tools = toolOptions(servers, true);
        return (
          <article className="card stack">
            <h3>Iniciativa de {w.bot.name}</h3>
            <div className="actions wrap">
              <span className="badge good">
                <ShieldCheck />
                Solo puede mirar
              </span>
              <span>
                {rejected ? "La rechazaste el " + stamp(rejected) : state.enabled ? "Encendida, solo mira" : "Apagada"}
              </span>
            </div>
            <small>
              No puede cambiar nada y todo lo que mira queda en el registro. Si la rechazas, no vuelve hasta que la enciendas tú.
            </small>
            <div className="actions wrap">
              <button
                className="primary"
                onClick={() =>
                  run(async (api) => w.recordActivity(await api.setProactivity(id, !state.enabled)), false)
                }
              >
                {state.enabled ? "Apagar" : "Encender"}
              </button>
              {!rejected && (
                <Confirm
                  label="Rechazar"
                  onConfirm={() =>
                    run(async (api) => w.recordActivity(await api.rejectProactivity(id)), false)
                  }
                />
              )}
            </div>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void run(async (api) => {
                  const tool = selected ? tools[Number(selected)] : undefined;
                  const tick = await api.tickProactivity({
                    botId: id,
                    candidateActions: tool
                      ? [{ serverId: tool.serverId, toolName: tool.toolName, arguments: args(data) }]
                      : []
                  });
                  const bot = tick.bots[0];
                  note(
                    bot?.status === "skipped"
                      ? "No ha hecho nada: está apagada."
                      : bot?.calls
                          .map((c) => c.toolName + " · " + say(c.status) + " " + (c.reason ?? ""))
                          .join(" · ") || "Ha mirado y no ha usado nada."
                  );
                }, false);
              }}
            >
              <label>
                Probar con
                <select value={selected} onChange={(e) => choose(e.target.value)}>
                  <option value="">Solo ver si funciona</option>
                  {tools.map((t, i) => (
                    <option key={i} value={i}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              {selected && (
                <label>
                  Datos (JSON)
                  <textarea name="args" defaultValue="{}" />
                </label>
              )}
              <button className="pill">Probar ahora</button>
            </form>
          </article>
        );
      }}
    </Resource>
  );
}
