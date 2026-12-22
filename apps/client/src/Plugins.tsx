import { useState } from "react";
import { KeyRound } from "lucide-react";
import {
  classifyMcpTool,
  InferenceHookStageSchema,
  InferenceHookFailurePolicySchema,
  McpNetworkPolicySchema,
  type VaultSecretMetadata,
  type McpServerRecord,
  type McpInvocationOutcome,
  type InvokeMcpToolRequest
} from "@requena-bots/shared";
import {
  args,
  Confirm,
  Editor,
  hosts,
  Outcome,
  Resource,
  stamp,
  Tabs,
  text,
  Toggle,
  type Actions,
  type ToolProps
} from "./Controls.js";

import { PasswordField, takePassword } from "./Credentials.js";
import { Catalog, Discover } from "./Catalog.js";
import { say } from "./labels.js";
export { PasswordField, takePassword } from "./Credentials.js";

const tabs = ["Catálogo", "Servidores", "Claves", "Hooks"] as const;
export function Plugins(props: ToolProps) {
  return <Catalog {...props} />;
}

export function AdvancedPlugins(props: ToolProps) {
  const [tab, select] = useState<(typeof tabs)[number]>("Catálogo");
  return (
    <div className="stack plugins-view">
      <Tabs items={tabs} active={tab} select={select} />
      {tab === "Catálogo" ? (
        <Catalog {...props} manage={() => select("Servidores")} />
      ) : tab === "Claves" ? (
        <Vault {...props} />
      ) : tab === "Hooks" ? (
        <Hooks {...props} />
      ) : (
        <Servers {...props} />
      )}
    </div>
  );
}

function SecretEditor({ run, id }: { run: Actions["run"]; id?: string }) {
  return (
    <Editor
      title={id ? "Cambiar" : "Guardar una clave"}
      primary={!id}
      save={id ? "Cambiar" : "Guardar"}
      submit={(data, form) => {
        const input = form.querySelector('input[type="password"]');
        if (!(input instanceof HTMLInputElement)) return Promise.resolve(false);
        const value = takePassword(input);
        return run((api) =>
          id
            ? api.rotateSecret(id, { value })
            : api.createSecret({
                value,
                name: text(data, "name"),
                allowedHosts: hosts(data),
                injectionHeader: text(data, "header"),
                injectionPrefix: String(data.get("prefix") ?? "")
              })
        );
      }}
    >
      {!id && (
        <>
          <label>
            Nombre
            <input name="name" required maxLength={128} />
          </label>
          <label>
            Sitios permitidos
            <input name="hosts" placeholder="api.example.org" required />
          </label>
          <label>
            Cabecera
            <input name="header" defaultValue="authorization" required />
          </label>
          <label>
            Lo que va delante, con su espacio
            <input name="prefix" defaultValue="Bearer " />
          </label>
        </>
      )}
      <PasswordField />
    </Editor>
  );
}

export function Vault(props: ToolProps) {
  return (
    <Resource {...props} load={(api) => api.vaultSecrets()}>
      {(items, { run }) => (
        <>
          <div className="actions">
            <KeyRound />
            <small>Se guarda y no se puede volver a leer</small>
          </div>
          {!props.w.api && <small>Aquí usa solo claves inventadas: son datos de muestra.</small>}
          <SecretEditor run={run} />
          {items.map((item) => (
            <article className="card stack" key={item.id}>
              <div className="row wrap">
                <h3>{item.name}</h3>
                <span className="badge">Se guarda y no se puede volver a leer</span>
              </div>
              <p>{item.allowedHosts.join(", ")}</p>
              <small>Cabecera · {item.injectionHeader}</small>
              <small>
                Cambiada: {stamp(item.rotatedAtIso)}
                <br />
                Último uso: {stamp(item.lastUsedAtIso)}
              </small>
              <div className="actions wrap">
                <SecretEditor id={item.id} run={run} />
                <Confirm onConfirm={() => run((api) => api.deleteSecret(item.id))} />
              </div>
            </article>
          ))}
        </>
      )}
    </Resource>
  );
}

export function Hooks(props: ToolProps) {
  return (
    <Resource {...props} load={(api) => api.hooks()}>
      {(items, { run, reveal }) => (
        <>
          <Editor
            primary
            title="Nuevo hook"
            submit={(data) =>
              run(async (api) => {
                const response = await api.createHook({
                  name: text(data, "name"),
                  endpointUrl: text(data, "url"),
                  stage: InferenceHookStageSchema.parse(data.get("stage")),
                  failurePolicy: InferenceHookFailurePolicySchema.parse(data.get("policy")),
                  shadowMode: data.has("shadow"),
                  timeoutMs: Number(data.get("timeout")),
                  failureThreshold: Number(data.get("threshold")),
                  cooldownSeconds: Number(data.get("cooldown"))
                });
                reveal(response.signingSecret);
              })
            }
          >
            <label>
              Nombre
              <input name="name" required maxLength={128} />
            </label>
            <label>
              Dirección HTTPS
              <input name="url" type="url" placeholder="https://example.org/hook" required />
            </label>
            <label>
              Momento
              <select name="stage">
                {InferenceHookStageSchema.options.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Si falla
              <select name="policy">
                <option value="fail_closed">No deja pasar</option>
                <option value="fail_open">Deja pasar</option>
              </select>
            </label>
            <label>
              Espera máxima (ms)
              <input name="timeout" type="number" defaultValue={3000} min={2000} max={5000} required />
            </label>
            <label>
              Fallos para desconectarlo
              <input name="threshold" type="number" defaultValue={3} min={1} max={100} required />
            </label>
            <label>
              Descanso (segundos)
              <input name="cooldown" type="number" defaultValue={60} min={1} max={86400} required />
            </label>
            <label className="switch">
              En pruebas: apunta, pero no bloquea
              <input type="checkbox" name="shadow" />
            </label>
          </Editor>
          {items.map((h) => (
            <article className="card stack" key={h.id}>
              <div className="row wrap">
                <h3>{h.name}</h3>
                <span className="badge">{say(h.stage)}</span>
              </div>
              <small>{h.endpointUrl}</small>
              <div className="actions wrap">
                <span className="badge">
                  {h.failurePolicy === "fail_closed" ? "No deja pasar" : "Deja pasar"}
                </span>
                <span className={h.circuitOpenedAtIso ? "badge warn" : "badge"}>
                  {h.circuitOpenedAtIso ? "En pausa por fallos" : "Funciona"} · {h.consecutiveFailures} de {h.failureThreshold} fallos
                </span>
                <span className={"badge " + (h.lastProbeStatus === "healthy" ? "good" : "")}>
                  {h.lastProbeStatus ? say(h.lastProbeStatus) : "Sin probar"}{" "}
                  {h.lastProbeLatencyMs !== undefined && "· " + h.lastProbeLatencyMs + " ms"}
                </span>
              </div>
              <Toggle
                label="Encendida"
                checked={h.enabled}
                change={(enabled) => run((api) => api.patchHook(h.id, { enabled }))}
              />
              <Toggle
                label="En pruebas: apunta, pero no bloquea"
                checked={h.shadowMode}
                change={(shadowMode) => run((api) => api.patchHook(h.id, { shadowMode }))}
              />
              <Toggle
                label="Apagado de emergencia"
                checked={h.killSwitch}
                change={(killSwitch) => run((api) => api.patchHook(h.id, { killSwitch }))}
              />
              <div className="actions wrap">
                <button className="pill" onClick={() => run((api) => api.probeHook(h.id))}>
                  Probar
                </button>
                <Confirm
                  label="Cambiar la clave"
                  onConfirm={() => run(async (api) => reveal((await api.rotateHook(h.id)).signingSecret))}
                />
                <Confirm onConfirm={() => run((api) => api.deleteHook(h.id))} />
              </div>
            </article>
          ))}
        </>
      )}
    </Resource>
  );
}

const toolLabels = { read: "Solo mira", write: "Escribe", destructive: "Puede borrar" };

function ServerEditor({
  secrets,
  run,
  server
}: {
  secrets: VaultSecretMetadata[];
  run: Actions["run"];
  server?: McpServerRecord;
}) {
  const [stdio, choose] = useState(server?.transport === "stdio");
  return (
    <Editor
      title={server ? "Cambiar servidor" : "Añadir servidor"}
      primary={!server}
      submit={(data) =>
        run((api) => {
          const names = data.getAll("tool").map(String);
          const classes = data.getAll("class");
          const tools = names.flatMap((name, i) =>
            name.trim()
              ? [
                  {
                    name: name.trim(),
                    description: server?.tools[i]?.description ?? "",
                    readOnlyHint: classes[i] === "read",
                    destructiveHint: classes[i] === "destructive"
                  }
                ]
              : []
          );
          const networkPolicy = McpNetworkPolicySchema.parse(text(data, "policy"));
          const fields = {
            name: text(data, "name"),
            tools,
            networkPolicy,
            allowedHosts: networkPolicy === "allowlist" ? hosts(data) : [],
            ...(stdio
              ? { command: text(data, "command"), args: text(data, "argv").split("\n").filter(Boolean) }
              : { endpointUrl: text(data, "url") })
          };
          const vaultSecretId = text(data, "secret");
          return server
            ? api.patchServer(server.id, {
                ...fields,
                ...(stdio ? {} : { vaultSecretId: vaultSecretId || null })
              })
            : api.createServer({
                ...fields,
                transport: stdio ? "stdio" : "streamable_http",
                vaultSecretId: vaultSecretId || undefined
              });
        })
      }
    >
      <label>
        Nombre
        <input required name="name" defaultValue={server?.name} />
      </label>
      {!server && (
        <label>
          Conexión
          <select
            value={stdio ? "stdio" : "streamable_http"}
            onChange={(e) => choose(e.target.value === "stdio")}
          >
            <option value="streamable_http">Por internet (streamable_http)</option>
            <option value="stdio">Un programa del Mac (stdio)</option>
          </select>
        </label>
      )}
      {stdio ? (
        <>
          <label>
            Orden
            <input required name="command" defaultValue={server?.command} />
          </label>
          <label>
            Datos, uno por línea
            <textarea name="argv" defaultValue={server?.args?.join("\n")} />
          </label>
          <label className="switch">
            Dejarle salir a internet sin límite
            <input type="checkbox" required name="policy" value="allow_all" />
          </label>
        </>
      ) : (
        <>
          <label>
            Dirección HTTPS
            <input name="url" type="url" required defaultValue={server?.endpointUrl} />
          </label>
          <label>
            Salida a internet
            <select name="policy" defaultValue={server?.networkPolicy ?? "deny_all"}>
              {McpNetworkPolicySchema.options.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            Sitios permitidos
            <input name="hosts" defaultValue={server?.allowedHosts.join(", ")} />
          </label>
          <label>
            Clave guardada
            <select name="secret" defaultValue={server?.vaultSecretId ?? ""}>
              <option value="">Ninguna</option>
              {secrets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <ToolFields server={server} />
    </Editor>
  );
}

function ToolFields({ server }: { server: McpServerRecord | undefined }) {
  const [count, set] = useState(server?.tools.length || 1);
  return (
    <>
      <small>Di qué puede hacer cada herramienta. Deja el nombre vacío para quitarla.</small>
      {Array.from({ length: count }, (_, i) => {
        const tool = server?.tools[i];
        return (
          <div className="field-pair" key={i}>
            <label>
              Nombre de la herramienta
              <input name="tool" defaultValue={tool?.name} />
            </label>
            <label>
              Qué puede hacer
              <select name="class" defaultValue={tool ? classifyMcpTool(tool) : "destructive"}>
                {Object.entries(toolLabels).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          </div>
        );
      })}
      <button className="pill" type="button" onClick={() => set(count + 1)}>
        Añadir herramienta
      </button>
    </>
  );
}

function TestTool({
  server,
  toolName,
  w,
  run
}: Pick<ToolProps, "w"> & { server: McpServerRecord; toolName: string; run: Actions["run"] }) {
  const [test, set] = useState<{ input: InvokeMcpToolRequest; outcome: McpInvocationOutcome }>();
  return (
    <div className="stack">
      {test?.outcome.status !== "approval_required" && (
        <Editor
          title="Probar herramienta"
          save="Usar"
          submit={(data) =>
            run(async (api) => {
              const values = args(data);
              const session = w.session ?? (await w.ensureSession());
              const input = {
                botId: w.selected,
                toolName,
                arguments: values,
                sessionId: session.id,
                turnId: crypto.randomUUID(),
                toolCallId: crypto.randomUUID()
              };
              set({ input, outcome: await api.invokeTool(server.id, input) });
            }, false)
          }
        >
          <small>
            Esto usa {toolName} como {w.bot.name}. Si escribe, puede cambiar datos de verdad.
          </small>
          <label>
            Datos (JSON)
            <textarea name="args" defaultValue="{}" />
          </label>
        </Editor>
      )}
      {test && (
        <Outcome
          w={w}
          outcome={test.outcome}
          run={run}
          clear={() => set(undefined)}
          resume={async (api) => set({ ...test, outcome: await api.invokeTool(server.id, test.input) })}
        />
      )}
    </div>
  );
}

function Servers(props: ToolProps) {
  return (
    <Resource {...props} load={(api) => Promise.all([api.mcpServers(), api.vaultSecrets()])}>
      {([items, secrets], { run, note }) => (
        <>
          <ServerEditor secrets={secrets} run={run} />
          {items.map((s) => (
            <article className="card stack" key={s.id}>
              <div className="row wrap">
                <h3>{s.name}</h3>
                <span className="badge">{s.transport}</span>
              </div>
              <small>
                {s.endpointUrl ?? s.command}
                <br />
                {s.networkPolicy} · {s.allowedHosts.join(", ") || "Sin lista de sitios"}
                <br />
                Clave · {secrets.find((v) => v.id === s.vaultSecretId)?.name ?? s.vaultSecretId ?? "Ninguna"}
              </small>
              <Toggle
                label="Encendida"
                checked={s.enabled}
                change={(enabled) => run((api) => api.patchServer(s.id, { enabled }))}
              />
              {props.w.api && s.enabled && (
                <Discover key={s.updatedAtIso} api={props.w.api} server={s} run={run} note={note} />
              )}
              {s.tools.map((tool) => (
                <div key={tool.name} className="item stack">
                  <div className="row wrap">
                    <b>{tool.name}</b>
                    <span className="badge">{toolLabels[classifyMcpTool(tool)]}</span>
                  </div>
                  {tool.description && <small>{tool.description}</small>}
                  {s.enabled && <TestTool w={props.w} server={s} toolName={tool.name} run={run} />}
                </div>
              ))}
              <div className="actions wrap">
                <ServerEditor server={s} secrets={secrets} run={run} />
                <Confirm onConfirm={() => run((api) => api.deleteServer(s.id))} />
              </div>
            </article>
          ))}
        </>
      )}
    </Resource>
  );
}
