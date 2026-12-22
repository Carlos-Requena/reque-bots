import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Cpu,
  Eclipse,
  Monitor,
  Orbit,
  Plus,
  Radio,
  Server,
  Sparkles,
  Sun,
  Trash2,
  Waves,
  Waypoints
} from "lucide-react";
import {
  BotFallbackTargetSchema,
  BotPatchSchema,
  MAX_PROVIDER_FALLBACK_CHAIN,
  PROVIDER_ENDPOINT_PRESETS,
  ProviderEndpointKindSchema,
  ProviderModelIdSchema,
  SubscriptionProviderSchema,
  type BotFallbackTarget,
  type BotProfile,
  type ProviderEndpointPreset,
  type ProviderEndpointRecord,
  type ProviderEndpointTestResult,
  type VaultSecretMetadata
} from "@requena-bots/shared";
import { Confirm, Resource, Toggle, text, useReturnFocus, type Actions, type ToolProps } from "./Controls.js";
import { Credential, credentialPrefix, httpsHost, readCredential } from "./Credentials.js";
import type { Daemon } from "./daemonClient.js";
import { presetName } from "./labels.js";
import { dollOf, roleOf } from "./look/cast.js";
import { Face } from "./look/Face.js";
import { Siesta } from "./look/Siesta.js";
import { countOf } from "./look/when.js";
import { providers } from "./useWorkspace.js";

type Endpoint = ProviderEndpointRecord;
type Preset = ProviderEndpointPreset;

const symbols = {
  ollama: [Cpu, "teal"],
  lmstudio: [Monitor, "violet"],
  openai: [Orbit, "teal"],
  anthropic: [Sun, "coral"],
  gemini: [Sparkles, "blue"],
  grok: [Eclipse, "ink"],
  openrouter: [Waypoints, "violet"],
  deepseek: [Waves, "blue"],
  custom: [Server, "ink"]
} as const;

function ProviderIcon({ preset }: { preset: Preset["preset"] }) {
  const [Icon, tint] = symbols[preset];
  return (
    <span className={"connector-icon " + tint}>
      <Icon />
    </span>
  );
}

function Presets({
  choose,
  focus
}: {
  choose?: (preset: Preset) => void;
  focus?: ReturnType<typeof useReturnFocus>;
}) {
  return (
    <div className="preset-grid">
      {PROVIDER_ENDPOINT_PRESETS.map((preset) => (
        <button
          type="button"
          className="preset"
          key={preset.preset}
          ref={focus?.restore("preset:" + preset.preset)}
          disabled={!choose}
          onClick={() => choose?.(preset)}
        >
          <ProviderIcon preset={preset.preset} />
          {presetName(preset.label)}
          <ChevronRight />
        </button>
      ))}
    </div>
  );
}

function EndpointForm({
  api,
  preset,
  endpoint,
  endpoints,
  secrets,
  actions,
  close
}: {
  api: Daemon;
  preset: Preset;
  endpoint?: Endpoint;
  endpoints: Endpoint[];
  secrets: VaultSecretMetadata[];
  actions: Actions;
  close: () => void;
}) {
  const local = endpoint?.allowLoopback ?? preset.allowLoopback;
  const [url, changeUrl] = useState(endpoint?.baseUrl ?? (preset.preset === "custom" ? "" : preset.baseUrl));
  const [kind, changeKind] = useState(endpoint?.kind ?? preset.kind);
  const host = httpsHost(url.trim());
  const anthropic = kind === "anthropic_api";
  const header = anthropic ? "x-api-key" : "authorization";
  const fixed = !!preset.vaultHost && (!endpoint || httpsHost(endpoint.baseUrl) === preset.vaultHost);
  const [created, remember] = useState<VaultSecretMetadata>();
  return (
    <form
      className="card stack"
      autoComplete="off"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const ok = await actions.run(async () => {
          const name = text(data, "name");
          if (!name) throw new Error("Ponle un nombre.");
          if (endpoints.some((item) => item.id !== endpoint?.id && item.name === name))
            throw new Error("Ese nombre ya está. Elige otro.");
          const parsed = ProviderModelIdSchema.safeParse(text(data, "model"));
          if (!parsed.success) throw new Error("Escribe un modelo válido, sin espacios.");
          const defaultModel = parsed.data;
          const baseUrl = url.trim();
          let vaultSecretId: string | undefined;
          if (!local) {
            if (!host || (fixed && host !== preset.vaultHost)) throw new Error("Revisa la dirección.");
            const credential = readCredential(form);
            if (credential.apiKey !== undefined) {
              const secret = await api.createSecret({
                name: name.slice(0, 100) + " · " + crypto.randomUUID().slice(0, 8),
                allowedHosts: [host],
                injectionHeader: header,
                injectionPrefix: credentialPrefix(header),
                value: credential.apiKey
              });
              remember(secret);
              vaultSecretId = secret.id;
            } else vaultSecretId = credential.vaultSecretId;
          }
          const input = {
            name,
            defaultModel,
            baseUrl,
            kind,
            allowLoopback: local,
            preset: preset.preset,
            vaultSecretId
          };
          if (endpoint) await api.patchEndpoint(endpoint.id, input);
          else await api.createEndpoint(input);
          actions.note(name + " guardado. Pulsa Probar para ver si responde.");
        });
        if (ok) close();
      }}
    >
      <div className="row wrap">
        <h3>{endpoint ? "Cambiar" : presetName(preset.label)}</h3>
        <span className="badge">{local ? "En tu Mac" : "HTTPS"}</span>
      </div>
      <small>{preset.description}</small>
      <label>
        Nombre
        <input autoFocus name="name" required maxLength={128} defaultValue={endpoint?.name ?? presetName(preset.label)} />
      </label>
      {preset.preset === "custom" && !local && (
        <label>
          Formato
          <select value={kind} onChange={(e) => changeKind(ProviderEndpointKindSchema.parse(e.target.value))}>
            <option value="openai_compatible">Compatible con OpenAI</option>
            <option value="anthropic_api">Anthropic Messages</option>
          </select>
        </label>
      )}
      <label>
        Dirección
        <input
          type="url"
          required
          readOnly={fixed}
          placeholder={preset.baseUrl}
          maxLength={512}
          autoCapitalize="none"
          spellCheck={false}
          value={url}
          onChange={(e) => changeUrl(e.target.value)}
        />
      </label>
      <label>
        Modelo de siempre
        <input
          name="model"
          pattern="[A-Za-z0-9][A-Za-z0-9._:\/@\[\]\-]*"
          title="Escribe el modelo sin espacios."
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={128}
          defaultValue={endpoint?.defaultModel ?? preset.defaultModel}
        />
      </label>
      {local ? (
        <small>Usa localhost o 127.0.0.1 en tu Mac. No se manda ninguna clave.</small>
      ) : (
        <>
          {created && (
            <small role="status">
              Clave guardada como {created.name}. Puedes usarla otra vez o quitarla en Claves.
            </small>
          )}
          <Credential
            key={JSON.stringify([host, kind, created?.id])}
            host={host}
            header={header}
            secrets={created ? [...secrets, created] : secrets}
            current={created?.id ?? endpoint?.vaultSecretId}
          />
        </>
      )}
      <div className="row">
        <button type="button" className="pill" onClick={close}>
          Cancelar
        </button>
        <button className="primary" disabled={!local && !host}>
          Guardar
        </button>
      </div>
    </form>
  );
}

function EndpointCard({
  endpoint,
  api,
  actions,
  focus,
  edit
}: {
  endpoint: Endpoint;
  api: Daemon;
  actions: Actions;
  focus: ReturnType<typeof useReturnFocus>;
  edit: () => void;
}) {
  const [result, show] = useState<ProviderEndpointTestResult>();
  const { run, note } = actions;
  return (
    <article className="card stack">
      <div className="row">
        <div className="connector-title">
          <ProviderIcon preset={endpoint.preset} />
          <div>
            <h3>{endpoint.name}</h3>
            <small>{endpoint.defaultModel}</small>
          </div>
        </div>
        <Toggle
          label="Encendida"
          checked={endpoint.enabled}
          change={(enabled) => run(() => api.patchEndpoint(endpoint.id, { enabled }))}
        />
      </div>
      <small>{endpoint.baseUrl}</small>
      {result && (
        <div role="status">
          <span className={"badge " + (result.ok ? "good" : "warn")}>
            {result.ok ? "Conectada" : "No responde"} · {result.latencyMs} ms
          </span>
          {(!result.ok || !result.discoveredModels.length) && <small>{result.detail}</small>}
          {!!result.discoveredModels.length && (
            <details>
              <summary>
                {countOf(result.discoveredModels.length, "modelo", "modelos")}
              </summary>
              <small>{result.discoveredModels.join(" · ")}</small>
            </details>
          )}
        </div>
      )}
      <div className="actions wrap">
        <button
          className="pill"
          disabled={!endpoint.enabled}
          onClick={() =>
            run(async () => {
              show(undefined);
              show(await api.testEndpoint(endpoint.id));
            }, false)
          }
        >
          <Radio /> Probar
        </button>
        <button className="pill" ref={focus.restore("edit:" + endpoint.id)} onClick={edit}>
          Cambiar
        </button>
        <Confirm
          onConfirm={() =>
            run(async () => {
              await api.deleteEndpoint(endpoint.id);
              if (endpoint.vaultSecretId)
                note("Borrado. Su clave sigue guardada por si la usa otra conexión.");
            })
          }
        />
      </div>
    </article>
  );
}

export function Providers(props: ToolProps) {
  const api = props.w.api;
  const focus = useReturnFocus();
  const [editing, edit] = useState<{ preset: Preset; endpoint?: Endpoint }>();
  if (!api)
    return (
      <>
        <small>Conecta tu Mac para configurar estos modelos.</small>
        <Presets />
      </>
    );
  return (
    <Resource {...props} load={() => Promise.all([api.endpoints(), api.vaultSecrets()])}>
      {([items, secrets], actions) =>
        editing ? (
          <EndpointForm
            {...editing}
            endpoints={items}
            secrets={secrets}
            api={api}
            actions={actions}
            close={() => {
              focus.remember(
                editing.endpoint ? "edit:" + editing.endpoint.id : "preset:" + editing.preset.preset
              );
              edit(undefined);
            }}
          />
        ) : (
          <>
            {items.length > 0 && <h3>Guardados</h3>}
            {items.map((endpoint) => (
              <EndpointCard
                key={endpoint.id + endpoint.updatedAtIso}
                endpoint={endpoint}
                api={api}
                actions={actions}
                focus={focus}
                edit={() => {
                  const preset = PROVIDER_ENDPOINT_PRESETS.find((p) => p.preset === endpoint.preset);
                  if (preset) edit({ endpoint, preset });
                }}
              />
            ))}
            <h3>Añadir otro</h3>
            <small>
              Usa un modelo en tu Mac o conecta uno de fuera. En Reserva eliges qué bot lo usa.
            </small>
            <Presets focus={focus} choose={(preset) => edit({ preset })} />
          </>
        )
      }
    </Resource>
  );
}

export function routePatch(targets: BotFallbackTarget[]) {
  const [first, ...fallbackChain] = BotFallbackTargetSchema.array().parse(targets);
  if (!first) throw new Error("Elige quién contesta primero.");
  const keys = targets.map((t) => JSON.stringify([t.provider, t.endpointId, t.modelHint?.trim() || null]));
  if (new Set(keys).size !== targets.length)
    throw new Error("Elige uno distinto en cada paso.");
  return BotPatchSchema.parse({
    provider: first.provider,
    providerEndpointId: first.endpointId ?? null,
    modelHint: first.modelHint ?? null,
    fallbackChain
  });
}

function RouteEditor({
  bot,
  w,
  endpoints,
  actions
}: Pick<ToolProps, "w"> & {
  bot: BotProfile;
  endpoints: Endpoint[];
  actions: Actions;
}) {
  const focus = useReturnFocus();
  const [targets, set] = useState<BotFallbackTarget[]>([
    {
      ...(bot.providerEndpointId ? { endpointId: bot.providerEndpointId } : { provider: bot.provider }),
      modelHint: bot.modelHint
    },
    ...(bot.fallbackChain ?? [])
  ]);
  const options = [
    ...SubscriptionProviderSchema.options.map((provider) => ({
      value: "cli:" + provider,
      label: providers[provider],
      target: { provider },
      disabled: false
    })),
    ...endpoints.map((e) => ({
      value: "api:" + e.id,
      label: e.name + (e.enabled ? "" : " (no responde)"),
      target: { endpointId: e.id },
      disabled: !e.enabled
    }))
  ];
  function update(i: number, target: BotFallbackTarget) {
    actions.note("");
    set(targets.map((t, n) => (n === i ? target : t)));
  }
  function move(i: number, delta: number) {
    actions.note("");
    const next = [...targets];
    const [target] = next.splice(i, 1);
    if (target) next.splice(i + delta, 0, target);
    set(next);
  }
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void actions.run(async () => {
          await w.saveRoute(bot.id, routePatch(targets));
          actions.note("Orden guardado para " + bot.name + ".");
        }, false);
      }}
    >
      <small>
        Si uno se queda sin cuota o no responde, contesta el siguiente. Los de la nube pueden cobrar.
      </small>
      <div className="route-list">
        {targets.map((target, i) => {
          const endpoint = endpoints.find((e) => e.id === target.endpointId);
          const title = i === 0 ? "Primero" : "Reserva " + i;
          return (
            <div key={i} className="route-step">
              <div className="route-number">{i + 1}</div>
              <div className="stack">
                <div className="row">
                  <b>{title}</b>
                  <div className="actions">
                    {i > 0 && (
                      <button
                        className="icon"
                        type="button"
                        title={"Mover " + title + " arriba"}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </button>
                    )}
                    {i + 1 < targets.length && (
                      <button
                        className="icon"
                        type="button"
                        title={"Mover " + title + " abajo"}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </button>
                    )}
                    {i > 0 && (
                      <button
                        className="icon danger"
                        type="button"
                        title={"Quitar " + title}
                        onClick={() => {
                          actions.note("");
                          focus.remember("add");
                          set(targets.filter((_, n) => n !== i));
                        }}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                </div>
                <select
                  aria-label={title + ", quién contesta"}
                  required
                  value={
                    target.endpointId
                      ? "api:" + target.endpointId
                      : target.provider
                        ? "cli:" + target.provider
                        : ""
                  }
                  onChange={(e) => {
                    const next = options.find((opt) => opt.value === e.target.value);
                    if (next) update(i, next.target);
                  }}
                >
                  <option value="" disabled>
                    Elige uno
                  </option>
                  {options.map((opt) => (
                    <option key={opt.value} disabled={opt.disabled} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={title + ", modelo"}
                  pattern="[A-Za-z0-9][A-Za-z0-9._:\/@\[\]\-]*"
                  title="Escribe el modelo sin espacios."
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={128}
                  placeholder={endpoint?.defaultModel ?? "El de siempre"}
                  value={target.modelHint ?? ""}
                  onChange={(e) => update(i, { ...target, modelHint: e.target.value || undefined })}
                />
                {endpoint && <small>{endpoint.baseUrl}</small>}
                {target.provider &&
                  w.providers.some((p) => p.provider === target.provider && !p.available) && (
                    <small className="badge warn">Ahora no responde</small>
                  )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="row wrap route-save">
        {targets.length <= MAX_PROVIDER_FALLBACK_CHAIN && (
          <button
            ref={focus.restore("add")}
            type="button"
            className="pill"
            onClick={() => {
              actions.note("");
              set([...targets, {}]);
            }}
          >
            <Plus /> Añadir reserva
          </button>
        )}
        <button className="primary" disabled={w.busy}>
          Guardar orden
        </button>
      </div>
    </form>
  );
}

export function Routing(props: ToolProps) {
  const { w } = props;
  const [id, select] = useState(w.bot.id);
  const api = w.api;
  if (!api)
    return (
      <Siesta doll={dollOf(w, w.bot.id)} tint={roleOf(w.bot).tint} title="Falta tu Mac">
        Conéctalo para elegir quién contesta y hasta {MAX_PROVIDER_FALLBACK_CHAIN} de reserva por bot.
      </Siesta>
    );
  const bot = w.bots.find((b) => b.id === id) ?? w.bot;
  return (
    <Resource {...props} load={() => api.endpoints()}>
      {(endpoints, actions) => (
        <>
          <div className="connector-title route-bot">
            <Face w={w} bot={bot} size={52} />
            <label>
              Bot
              <select
                value={bot.id}
                onChange={(e) => {
                  select(e.target.value);
                  actions.note("");
                }}
              >
                {w.bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <RouteEditor key={bot.id} bot={bot} w={w} endpoints={endpoints} actions={actions} />
        </>
      )}
    </Resource>
  );
}
