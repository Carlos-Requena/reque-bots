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
import { BotMark } from "./Avatar.js";
import { Confirm, Resource, Toggle, text, useReturnFocus, type Actions, type ToolProps } from "./Controls.js";
import { Credential, credentialPrefix, httpsHost, readCredential } from "./Credentials.js";
import type { Daemon } from "./daemonClient.js";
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
          {preset.label.replace(" (Local)", "")}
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
          if (!name) throw new Error("Enter a provider name.");
          if (endpoints.some((item) => item.id !== endpoint?.id && item.name === name))
            throw new Error("That provider name is already in use. Choose another name.");
          const parsed = ProviderModelIdSchema.safeParse(text(data, "model"));
          if (!parsed.success) throw new Error("Enter a valid model identifier without spaces.");
          const defaultModel = parsed.data;
          const baseUrl = url.trim();
          let vaultSecretId: string | undefined;
          if (!local) {
            if (!host || (fixed && host !== preset.vaultHost)) throw new Error("Check the provider host.");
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
          actions.note(name + " saved. Use Test to check connectivity.");
        });
        if (ok) close();
      }}
    >
      <div className="row wrap">
        <h3>{endpoint ? "Edit provider" : preset.label}</h3>
        <span className="badge">{local ? "Local" : "HTTPS"}</span>
      </div>
      <small>{preset.description}</small>
      <label>
        Name
        <input autoFocus name="name" required maxLength={128} defaultValue={endpoint?.name ?? preset.label} />
      </label>
      {preset.preset === "custom" && !local && (
        <label>
          API format
          <select value={kind} onChange={(e) => changeKind(ProviderEndpointKindSchema.parse(e.target.value))}>
            <option value="openai_compatible">OpenAI compatible</option>
            <option value="anthropic_api">Anthropic Messages</option>
          </select>
        </label>
      )}
      <label>
        Base URL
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
        Default model
        <input
          name="model"
          pattern="[A-Za-z0-9][A-Za-z0-9._:\/@\[\]\-]*"
          title="Enter a model identifier without spaces."
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={128}
          defaultValue={endpoint?.defaultModel ?? preset.defaultModel}
        />
      </label>
      {local ? (
        <small>Use localhost or 127.0.0.1 on the daemon machine. No Vault key is sent.</small>
      ) : (
        <>
          {created && (
            <small role="status">
              Key saved in Vault as {created.name}. You can reuse it or remove it in Plugins &amp; Security.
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
          Cancel
        </button>
        <button className="primary" disabled={!local && !host}>
          Save provider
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
          label="Enabled"
          checked={endpoint.enabled}
          change={(enabled) => run(() => api.patchEndpoint(endpoint.id, { enabled }))}
        />
      </div>
      <small>{endpoint.baseUrl}</small>
      {result && (
        <div role="status">
          <span className={"badge " + (result.ok ? "good" : "warn")}>
            {result.ok ? "Connected" : "Test failed"} · {result.latencyMs} ms
          </span>
          {(!result.ok || !result.discoveredModels.length) && <small>{result.detail}</small>}
          {!!result.discoveredModels.length && (
            <details>
              <summary>
                {result.discoveredModels.length} {result.discoveredModels.length === 1 ? "model" : "models"}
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
          <Radio /> Test
        </button>
        <button className="pill" ref={focus.restore("edit:" + endpoint.id)} onClick={edit}>
          Edit
        </button>
        <Confirm
          onConfirm={() =>
            run(async () => {
              await api.deleteEndpoint(endpoint.id);
              if (endpoint.vaultSecretId)
                note("Provider deleted. Its key remains in Vault for other connections.");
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
        <small>Connect a daemon in General to configure these providers.</small>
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
            {items.length > 0 && <h3>Saved providers</h3>}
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
            <h3>Add a provider</h3>
            <small>
              Run a model on your Mac or connect a cloud API. Choose which bot uses it in Fallback.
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
  if (!first) throw new Error("Select a primary provider.");
  const keys = targets.map((t) => JSON.stringify([t.provider, t.endpointId, t.modelHint?.trim() || null]));
  if (new Set(keys).size !== targets.length)
    throw new Error("Choose a different provider or model for each step.");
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
      label: e.name + (e.enabled ? "" : " (off)"),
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
          actions.note("Provider order saved for " + bot.name + ".");
        }, false);
      }}
    >
      <small>
        On quota or availability errors, the next provider receives the request. Cloud providers may charge
        for usage.
      </small>
      <div className="route-list">
        {targets.map((target, i) => {
          const endpoint = endpoints.find((e) => e.id === target.endpointId);
          const title = i === 0 ? "Primary" : "Fallback " + i;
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
                        title={"Move " + title + " up"}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </button>
                    )}
                    {i + 1 < targets.length && (
                      <button
                        className="icon"
                        type="button"
                        title={"Move " + title + " down"}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </button>
                    )}
                    {i > 0 && (
                      <button
                        className="icon danger"
                        type="button"
                        title={"Remove " + title}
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
                  aria-label={title + " provider"}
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
                    Choose a provider
                  </option>
                  {options.map((opt) => (
                    <option key={opt.value} disabled={opt.disabled} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={title + " model"}
                  pattern="[A-Za-z0-9][A-Za-z0-9._:\/@\[\]\-]*"
                  title="Enter a model identifier without spaces."
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={128}
                  placeholder={endpoint?.defaultModel ?? "Use default model"}
                  value={target.modelHint ?? ""}
                  onChange={(e) => update(i, { ...target, modelHint: e.target.value || undefined })}
                />
                {endpoint && <small>{endpoint.baseUrl}</small>}
                {target.provider &&
                  w.providers.some((p) => p.provider === target.provider && !p.available) && (
                    <small className="badge warn">Currently unavailable</small>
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
            <Plus /> Add fallback
          </button>
        )}
        <button className="primary" disabled={w.busy}>
          Save order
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
      <small>
        Connect a daemon in General to set a primary provider and up to {MAX_PROVIDER_FALLBACK_CHAIN} backups
        per bot.
      </small>
    );
  const bot = w.bots.find((b) => b.id === id) ?? w.bot;
  return (
    <Resource {...props} load={() => api.endpoints()}>
      {(endpoints, actions) => (
        <>
          <div className="connector-title route-bot">
            <BotMark botId={bot.id} appearance={w.markAppearance(bot)} character={w.portraitFor(bot.id)} variant={w.variants.get(bot.id)} />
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
