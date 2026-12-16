import { useState } from "react";
import { Monitor, Moon, Play, ShieldCheck } from "lucide-react";
import { DEFAULT_SANDBOX_ZONES, type McpServerRecord } from "@requena-bots/shared";
import { args, Confirm, Editor, hosts, Resource, stamp, text, type ToolProps } from "./Controls.js";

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
              {runtime.available ? "Available" : "Stopped"}
            </span>
            <button className="pill" onClick={() => run()}>
              Refresh
            </button>
          </div>
          {!runtime.available && (
            <div className="item">
              Wake a zone to start OrbStack automatically on macOS. For Docker Desktop, start it and refresh.
            </div>
          )}
          {!zones.some((z) => z.zoneId === w.bot.securityZoneId) && (
            <small>No registered zone for {w.bot.name}.</small>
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
                    {z.status}
                  </span>
                </div>
                <small>
                  {z.zoneId}
                  {active ? " · Selected" : ""} · {z.networkPolicy} · Idle {z.idleHibernateSeconds}s
                </small>
                {z.networkPolicy === "allowlist_only" && (
                  <small>Local filtering proxy · DNS pinned · Ports 80/443 · TLS SNI verified</small>
                )}
                <p>{z.allowedHosts.join(", ") || "No hosts allowed"}</p>
                {z.lastError && <small role="alert">{z.lastError}</small>}
                <div className="actions wrap">
                  <button
                    className="pill"
                    disabled={runtime.available && z.status === "running"}
                    onClick={() => run((api) => api.wake(z.zoneId))}
                  >
                    <Play />
                    Wake
                  </button>
                  <button
                    className="pill"
                    disabled={!runtime.available || z.status === "hibernated"}
                    onClick={() => run((api) => api.hibernate(z.zoneId))}
                  >
                    <Moon />
                    Hibernate
                  </button>
                  <Editor
                    title="Edit policy"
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
                      Network policy
                      <select name="policy" defaultValue={z.networkPolicy}>
                        <option>deny_all</option>
                        <option>allowlist_only</option>
                      </select>
                    </label>
                    <label>
                      Allowed hosts
                      <input
                        name="hosts"
                        placeholder="docs.example.org, api.example.org"
                        defaultValue={z.allowedHosts.join(", ")}
                      />
                    </label>
                    <small>Deny all clears the host list.</small>
                    <label>
                      Hibernate after (seconds)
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
            <small key={z.zoneId}>{z.label} · Not registered</small>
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
            <h3>Opt-In Proactivity · {w.bot.name}</h3>
            <div className="actions wrap">
              <span className="badge good">
                <ShieldCheck />
                Read-only tools only
              </span>
              <span>
                {rejected ? "Rejected on " + stamp(rejected) : state.enabled ? "Enabled (read-only)" : "Off"}
              </span>
            </div>
            <small>
              The gateway blocks writes and logs every background call. Rejection lasts until you explicitly
              opt in again.
            </small>
            <div className="actions wrap">
              <button
                className="primary"
                onClick={() =>
                  run(async (api) => w.recordActivity(await api.setProactivity(id, !state.enabled)), false)
                }
              >
                {state.enabled ? "Disable" : "Enable Opt-In"}
              </button>
              {!rejected && (
                <Confirm
                  label="Reject permanently"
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
                      ? "Skipped · Proactivity is off."
                      : bot?.calls
                          .map((c) => c.toolName + " · " + c.status + " " + (c.reason ?? ""))
                          .join(" · ") || "Checked · No tools called."
                  );
                }, false);
              }}
            >
              <label>
                Test with
                <select value={selected} onChange={(e) => choose(e.target.value)}>
                  <option value="">Check status only</option>
                  {tools.map((t, i) => (
                    <option key={i} value={i}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              {selected && (
                <label>
                  Arguments (JSON)
                  <textarea name="args" defaultValue="{}" />
                </label>
              )}
              <button className="pill">Run check tick</button>
            </form>
          </article>
        );
      }}
    </Resource>
  );
}
