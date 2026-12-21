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
export { PasswordField, takePassword } from "./Credentials.js";

const tabs = ["Catalog", "MCP Servers", "Vault", "Hooks"] as const;
export function Plugins(props: ToolProps) {
  return <Catalog {...props} />;
}

export function AdvancedPlugins(props: ToolProps) {
  const [tab, select] = useState<(typeof tabs)[number]>("Catalog");
  return (
    <div className="stack plugins-view">
      <Tabs items={tabs} active={tab} select={select} />
      {tab === "Catalog" ? (
        <Catalog {...props} manage={() => select("MCP Servers")} />
      ) : tab === "Vault" ? (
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
      title={id ? "Rotate" : "Add Secret Card"}
      primary={!id}
      save={id ? "Rotate" : "Add secret"}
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
            Name
            <input name="name" required maxLength={128} />
          </label>
          <label>
            Allowed hosts
            <input name="hosts" placeholder="api.example.org" required />
          </label>
          <label>
            Injection header
            <input name="header" defaultValue="authorization" required />
          </label>
          <label>
            Prefix, including trailing space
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
            <small>Write-only · Value never readable</small>
          </div>
          {!props.w.api && <small>Use sample values only in Preview.</small>}
          <SecretEditor run={run} />
          {items.map((item) => (
            <article className="card stack" key={item.id}>
              <div className="row wrap">
                <h3>{item.name}</h3>
                <span className="badge">Write-only · Value never readable</span>
              </div>
              <p>{item.allowedHosts.join(", ")}</p>
              <small>Header · {item.injectionHeader}</small>
              <small>
                Rotated · {stamp(item.rotatedAtIso)}
                <br />
                Last used · {stamp(item.lastUsedAtIso)}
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
            title="Create hook"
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
              Name
              <input name="name" required maxLength={128} />
            </label>
            <label>
              HTTPS endpoint
              <input name="url" type="url" placeholder="https://example.org/hook" required />
            </label>
            <label>
              Stage
              <select name="stage">
                {InferenceHookStageSchema.options.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Failure policy
              <select name="policy">
                <option value="fail_closed">Fail-Closed</option>
                <option value="fail_open">Fail-Open</option>
              </select>
            </label>
            <label>
              Timeout (ms)
              <input name="timeout" type="number" defaultValue={3000} min={2000} max={5000} required />
            </label>
            <label>
              Failures to open circuit
              <input name="threshold" type="number" defaultValue={3} min={1} max={100} required />
            </label>
            <label>
              Cooldown (seconds)
              <input name="cooldown" type="number" defaultValue={60} min={1} max={86400} required />
            </label>
            <label className="switch">
              Shadow mode (logs only, does not block)
              <input type="checkbox" name="shadow" />
            </label>
          </Editor>
          {items.map((h) => (
            <article className="card stack" key={h.id}>
              <div className="row wrap">
                <h3>{h.name}</h3>
                <span className="badge">{h.stage}</span>
              </div>
              <small>{h.endpointUrl}</small>
              <div className="actions wrap">
                <span className="badge">
                  {h.failurePolicy === "fail_closed" ? "Fail-Closed" : "Fail-Open"}
                </span>
                <span className={h.circuitOpenedAtIso ? "badge warn" : "badge"}>
                  Circuit {h.circuitOpenedAtIso ? "open" : "closed"} · {h.consecutiveFailures}/
                  {h.failureThreshold}
                </span>
                <span className={"badge " + (h.lastProbeStatus === "healthy" ? "good" : "")}>
                  {h.lastProbeStatus ?? "Not probed"}{" "}
                  {h.lastProbeLatencyMs !== undefined && "· " + h.lastProbeLatencyMs + " ms"}
                </span>
              </div>
              <Toggle
                label="Enabled"
                checked={h.enabled}
                change={(enabled) => run((api) => api.patchHook(h.id, { enabled }))}
              />
              <Toggle
                label="Shadow mode (logs only, does not block)"
                checked={h.shadowMode}
                change={(shadowMode) => run((api) => api.patchHook(h.id, { shadowMode }))}
              />
              <Toggle
                label="Kill Switch"
                checked={h.killSwitch}
                change={(killSwitch) => run((api) => api.patchHook(h.id, { killSwitch }))}
              />
              <div className="actions wrap">
                <button className="pill" onClick={() => run((api) => api.probeHook(h.id))}>
                  Probe
                </button>
                <Confirm
                  label="Rotate secret"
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

const toolLabels = { read: "Read-only", write: "Write", destructive: "Destructive" };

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
      title={server ? "Edit server" : "Add server"}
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
        Name
        <input required name="name" defaultValue={server?.name} />
      </label>
      {!server && (
        <label>
          Transport
          <select
            value={stdio ? "stdio" : "streamable_http"}
            onChange={(e) => choose(e.target.value === "stdio")}
          >
            <option>streamable_http</option>
            <option>stdio</option>
          </select>
        </label>
      )}
      {stdio ? (
        <>
          <label>
            Command
            <input required name="command" defaultValue={server?.command} />
          </label>
          <label>
            Arguments · one per line
            <textarea name="argv" defaultValue={server?.args?.join("\n")} />
          </label>
          <label className="switch">
            Allow unrestricted local network access
            <input type="checkbox" required name="policy" value="allow_all" />
          </label>
        </>
      ) : (
        <>
          <label>
            HTTPS endpoint
            <input name="url" type="url" required defaultValue={server?.endpointUrl} />
          </label>
          <label>
            Network policy
            <select name="policy" defaultValue={server?.networkPolicy ?? "deny_all"}>
              {McpNetworkPolicySchema.options.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            Allowed hosts · allowlist only
            <input name="hosts" defaultValue={server?.allowedHosts.join(", ")} />
          </label>
          <label>
            Vault secret
            <select name="secret" defaultValue={server?.vaultSecretId ?? ""}>
              <option value="">None</option>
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
      <small>Declare each tool’s access. Leave its name blank to remove it.</small>
      {Array.from({ length: count }, (_, i) => {
        const tool = server?.tools[i];
        return (
          <div className="field-pair" key={i}>
            <label>
              Tool name
              <input name="tool" defaultValue={tool?.name} />
            </label>
            <label>
              Access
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
        Add tool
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
          title="Test tool"
          save="Invoke"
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
            This calls {toolName} as {w.bot.name}. Writes can change external data.
          </small>
          <label>
            Arguments (JSON)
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
                {s.networkPolicy} · {s.allowedHosts.join(", ") || "No host list"}
                <br />
                Vault · {secrets.find((v) => v.id === s.vaultSecretId)?.name ?? s.vaultSecretId ?? "None"}
              </small>
              <Toggle
                label="Enabled"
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
