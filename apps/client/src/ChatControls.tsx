import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Asterisk,
  Check,
  Circle,
  CircleCheck,
  CircleFadingPlus,
  FoldVertical,
  MessageCirclePlus,
  Orbit,
  RefreshCw,
  Search,
  Server,
  X
} from "lucide-react";
import {
  type BotFallbackTarget,
  type BotProfile,
  type Effort,
  type ProviderEndpointRecord,
  type SessionDetail,
  type SubscriptionProvider,
  type SubscriptionSnapshot
} from "@requena-bots/shared";
import { describe, type Workspace } from "./useWorkspace.js";
import { say } from "./labels.js";
import { clock } from "./look/when.js";
import { routePatch } from "./Providers.js";

const icons = { codex: Orbit, claude: Asterisk, api: Server };
const providerName = { codex: "ChatGPT", claude: "Claude" };
export const subscriptions = ["codex", "claude"] as const;

function primarySource(bot: BotProfile) {
  if (bot.providerEndpointId) return "api:" + bot.providerEndpointId;
  return subscriptions.find((p) => p === bot.provider);
}

function Popup({
  label,
  button,
  children,
  className,
  kind,
  above = false
}: {
  label: string;
  button: ReactNode;
  children: (close: () => void) => ReactNode;
  className: string;
  kind: string;
  above?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, show] = useState(false);
  function close() {
    show(false);
    trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !trigger.current?.contains(event.target) &&
        !panel.current?.contains(event.target)
      )
        show(false);
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    }
    function position() {
      const rect = trigger.current?.getBoundingClientRect();
      const node = panel.current;
      if (!rect || !node) return;
      const viewport = window.visualViewport;
      const top = (viewport?.offsetTop ?? 0) + 10;
      const left = (viewport?.offsetLeft ?? 0) + 10;
      const bottom = top + (viewport?.height ?? window.innerHeight) - 20;
      const right = left + (viewport?.width ?? window.innerWidth) - 20;
      node.style.maxWidth = Math.max(0, right - left) + "px";
      node.style.left =
        Math.max(left, Math.min(right - node.offsetWidth, rect.right - node.offsetWidth)) + "px";
      const available = above ? rect.top - top : bottom - rect.bottom;
      node.style.maxHeight = Math.min(bottom - top, Math.max(220, available - 8)) + "px";
      node.style.top =
        Math.max(
          top,
          Math.min(bottom - node.offsetHeight, above ? rect.top - node.offsetHeight - 8 : rect.bottom + 8)
        ) + "px";
    }
    position();
    const observer = new ResizeObserver(position);
    if (panel.current) observer.observe(panel.current);
    if (trigger.current) observer.observe(trigger.current);
    const container = trigger.current?.closest(".chat, .sidebar");
    if (container) observer.observe(container);
    panel.current?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.visualViewport?.addEventListener("scroll", position);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [open, above]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={className}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        {button}
      </button>
      {open &&
        createPortal(
          <div
            ref={panel}
            tabIndex={-1}
            role="dialog"
            aria-label={label}
            className={"chat-popup " + kind + "-popup"}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget) &&
                event.relatedTarget !== trigger.current
              )
                show(false);
            }}
          >
            {children(close)}
          </div>,
          document.body
        )}
    </>
  );
}

function Ring({ values, quota = false }: { values: number[]; quota?: boolean }) {
  return (
    <svg viewBox="0 0 40 40" className="token-ring" aria-hidden="true">
      {values.map((amount, i) => (
        <g key={i} fill="none" strokeWidth="3" transform="rotate(-90 20 20)">
          <circle cx="20" cy="20" r={18 - 5 * i} stroke="var(--line)" />
          <circle
            cx="20"
            cy="20"
            r={18 - 5 * i}
            stroke={quota ? (i ? "#b3a5f8" : "#48c39b") : "currentColor"}
            strokeLinecap={amount > 0 ? "round" : "butt"}
            pathLength="100"
            strokeDasharray={Math.min(100, Math.max(0, amount)) + " 100"}
          />
        </g>
      ))}
    </svg>
  );
}

function useSnapshot(
  w: Workspace,
  provider: SubscriptionProvider | undefined,
  usage?: { input: number; output: number }
) {
  const api = w.connected?.token ? w.api : null;
  const [revision, update] = useState(0);
  const [result, set] = useState<{
    api: Workspace["api"];
    provider: SubscriptionProvider;
    revision: number;
    snapshot: SubscriptionSnapshot | null;
  }>();
  useEffect(() => {
    if (!api || !provider) return;
    let active = true;
    void api
      .subscription(provider)
      .catch(() => null)
      .then((snapshot) => {
        if (active) set({ api, provider, revision, snapshot });
      });
    return () => {
      active = false;
    };
  }, [api, provider, revision, usage]);
  const match = result && result.api === api && result.provider === provider ? result : undefined;
  return {
    snapshot: match?.snapshot,
    loading: !!api && !!provider && match?.revision !== revision,
    refresh: () => update((n) => n + 1)
  };
}

export function quotaWindows(snapshot: SubscriptionSnapshot | null | undefined, now: number) {
  return (
    snapshot?.windows.filter((item) => item.resetsAt * 1000 > now).sort((a, b) => a.minutes - b.minutes) ?? []
  );
}

export function remainingTime(ms: number) {
  const minutes = Math.ceil(ms / 60000);
  if (minutes <= 0) return "Actualiza para verlo";
  if (minutes >= 1440) return Math.floor(minutes / 1440) + " d " + Math.floor((minutes % 1440) / 60) + " h";
  return (minutes >= 60 ? Math.floor(minutes / 60) + " h " : "") + (minutes % 60) + " min";
}

export function Quota({ w }: { w: Workspace }) {
  const [provider, select] = useState<(typeof subscriptions)[number]>(
    primarySource(w.bot) === "claude" ? "claude" : "codex"
  );
  const Icon = icons[provider];
  const { snapshot, loading, refresh } = useSnapshot(w, provider, w.current?.usage);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => tick(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);
  const windows = quotaWindows(snapshot, now);
  return (
    <Popup
      label="Uso de tus suscripciones"
      kind="quota"
      className="round quota-trigger"
      button={
        <>
          <Ring quota values={windows.length ? windows.slice(0, 2).map((item) => item.remaining) : [0]} />
          <Icon />
        </>
      }
    >
      {() => (
        <div className="stack">
          <div className="row">
            <h3 className="actions">
              <Icon />
              {providerName[provider]}
            </h3>
            <button type="button" className="icon" title="Actualizar" disabled={loading} onClick={refresh}>
              <RefreshCw />
            </button>
          </div>
          <div className="segment">
            {subscriptions.map((p) => (
              <button type="button" key={p} aria-pressed={p === provider} onClick={() => select(p)}>
                {providerName[p]}
              </button>
            ))}
          </div>
          {windows.map((item, index) => (
            <div key={index} className="quota-window">
              <div className="row wrap">
                <div>
                  <b>{Math.round(item.remaining)}%</b>{" "}
                  {item.minutes === 10080
                    ? "libre esta semana"
                    : item.minutes === 300
                      ? "libre en esta sesión"
                      : "libre en " + item.minutes + " min"}
                </div>
                <small>Se renueva en {remainingTime(item.resetsAt * 1000 - now)}</small>
              </div>
              <progress
                max={100}
                value={item.remaining}
                aria-label={item.minutes + " minutos, cuota restante"}
              />
            </div>
          ))}
          {!windows.length && (
            <small role="status">
              {loading
                ? "Mirando tu suscripción"
                : !w.api
                  ? "Conecta tu Mac para ver el uso."
                  : !w.connected?.token
                    ? "Conecta con la clave de tu Mac para ver el uso."
                    : snapshot === null
                      ? "No se ha podido mirar. Prueba a actualizar."
                      : provider === "codex"
                        ? "Sin datos de cuota. Revisa tu sesión de Codex y actualiza."
                        : "El uso sale cuando Claude Code avisa de un límite."}
            </small>
          )}
          {snapshot && windows.length > 0 && (
            <small>Dato de las {clock(new Date(snapshot.checkedAt))}</small>
          )}
        </div>
      )}
    </Popup>
  );
}

export function contextParts(detail: SessionDetail) {
  const active = new Set(detail.activeMessageIds);
  const values = { system: 0, user: 0, assistant: 0, handoff: 0, tool: 0 };
  for (const message of detail.messages) {
    if (active.has(message.id)) values[message.role] += message.estimatedTokens;
  }
  const total = Object.values(values).reduce((a, b) => a + b, 0);
  return [
    ["Del sistema", values.system, "#4292f4"],
    ["Resumen de lo anterior", Math.max(0, detail.session.activeTokens - total), "#19ad8b"],
    ["Relevos", values.handoff, "#9f87ec"],
    ["Resultados de apps", values.tool, "#dd9b29"],
    ["Tus mensajes", values.user, "#e57443"],
    ["Sus mensajes", values.assistant, "var(--ink)"]
  ] as const;
}

function Breakdown({ w, close, more }: { w: Workspace; close: () => void; more: () => void }) {
  const [detail, set] = useState<SessionDetail>();
  const session = w.session;
  const limit = w.bot.compaction.autoCompactAtTokens;
  const count = session?.activeTokens ?? 0;
  useEffect(() => {
    let active = true;
    set(undefined);
    if (w.api && session)
      void w.api
        .session(session.id)
        .then((result) => {
          if (active && result.session.id === session.id && result.session.activeTokens === count)
            set(result);
        })
        .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [w.api, session?.id, count]);
  const parts =
    detail && detail.session.activeTokens === count
      ? contextParts(detail)
      : [["Contexto en uso", count, "#9f87ec"] as const];
  const items = [...parts, ["Libre", Math.max(0, limit - count), "var(--line)"] as const];
  const usage = count ? w.current?.usage : undefined;
  return (
    <div className="stack">
      <div className="row">
        <h3>Contexto</h3>
        <span>{Math.round((count / limit) * 100)}% usado</span>
      </div>
      <div>
        <div className="context-bar" aria-hidden="true">
          {items
            .filter(([, value]) => value > 0)
            .map(([label, value, color]) => (
              <i key={label} style={{ flexGrow: value, background: color }} />
            ))}
        </div>
        <small>
          ≈ {count.toLocaleString("es")} / {limit.toLocaleString("es")} tokens
        </small>
      </div>
      <div>
        {items.map(([label, value, color]) => (
          <div className="row context-value" key={label}>
            <span>
              <i style={{ background: color }} />
              {label}
            </span>
            {value.toLocaleString("es")}
          </div>
        ))}
      </div>
      {usage && (
        <small>
          Última respuesta: {usage.input.toLocaleString("es")} de entrada y {usage.output.toLocaleString("es")} de salida
        </small>
      )}
      <small>Es un cálculo aproximado. Resume solo al llegar a {limit.toLocaleString("es")} tokens.</small>
      <div className="popup-actions">
        <button
          type="button"
          disabled={w.busy || !count}
          onClick={() =>
            void w.context("compact").then((ok) => {
              if (ok) close();
            })
          }
        >
          <FoldVertical /> Resumir ahora
        </button>
        <button
          type="button"
          disabled={w.busy}
          onClick={() =>
            void w.context("new").then((ok) => {
              if (ok) close();
            })
          }
        >
          <MessageCirclePlus /> Chat nuevo
        </button>
        <button
          type="button"
          onClick={() => {
            close();
            more();
          }}
        >
          <CircleFadingPlus /> Chats anteriores
        </button>
      </div>
    </div>
  );
}

export function ContextMeter({ w, more }: { w: Workspace; more: () => void }) {
  const count = w.session?.activeTokens ?? 0;
  const limit = w.bot.compaction.autoCompactAtTokens;
  return (
    <Popup
      label={`Contexto, ${count} de ${limit} tokens`}
      kind="context"
      above
      className="tray-item"
      button={
        <>
          <span className="tray-icon"><Ring values={[(100 * count) / limit]} /></span>
          <span>Contexto</span>
        </>
      }
    >
      {(close) => <Breakdown key={w.session?.id} w={w} close={close} more={more} />}
    </Popup>
  );
}

export function quickRoute(w: Pick<Workspace, "bot">, primary: BotFallbackTarget) {
  const rest =
    w.bot.fallbackChain?.filter(
      (t) =>
        t.provider !== primary.provider ||
        t.endpointId !== primary.endpointId ||
        (t.modelHint ?? "") !== (primary.modelHint ?? "")
    ) ?? [];
  return routePatch([primary, ...rest]);
}

const claudeModels: SubscriptionSnapshot["models"] = ["opus", "sonnet", "haiku"].map((id) => ({
  id,
  efforts: id === "haiku" ? [] : ["low", "medium", "high"]
}));

export function modelChoices(
  provider: SubscriptionProvider | undefined,
  snapshot: SubscriptionSnapshot | null | undefined,
  current?: string
) {
  const candidates =
    provider && snapshot?.models.length ? snapshot.models : provider === "claude" ? claudeModels : [];
  const models = new Map<string, Effort[]>(candidates.map((item) => [item.id, item.efforts]));
  if (current && !models.has(current)) models.set(current, []);
  return models;
}

function ModelList({ w, close }: { w: Workspace; close: () => void }) {
  const { bot, api } = w;
  const [source, choose] = useState(primarySource(bot) ?? "codex");
  const [endpoints, set] = useState<ProviderEndpointRecord[]>([]);
  const [query, search] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const provider = subscriptions.find((p) => p === source);
  const endpoint = endpoints.find((e) => "api:" + e.id === source);
  const active = source === primarySource(bot);
  const { snapshot, loading } = useSnapshot(w, provider);
  const available = provider
    ? w.providers.find((item) => item.provider === provider)?.available
    : endpoint?.enabled;
  useEffect(() => {
    if (!api || !w.connected?.token) return;
    let active = true;
    void api
      .endpoints()
      .then((data) => {
        if (active) set(data);
      })
      .catch(() => {
        if (active) fail("No se han podido cargar tus otros modelos.");
      });
    return () => {
      active = false;
    };
  }, [api]);
  const models = modelChoices(provider, snapshot, active ? bot.modelHint : undefined);
  if (endpoint?.defaultModel) models.delete(endpoint.defaultModel);
  const efforts = active && bot.modelHint ? (models.get(bot.modelHint) ?? []) : [];
  const needle = query.trim().toLowerCase();
  const options = ["", ...models.keys()].filter((m) =>
    (m || endpoint?.defaultModel || "El de siempre").toLowerCase().includes(needle)
  );
  const sources = [
    ...subscriptions.map((p) => ({ id: p, name: providerName[p], Icon: icons[p] })),
    ...endpoints.map((e) => ({ id: "api:" + e.id, name: e.name, Icon: icons.api }))
  ];
  const canSave = !!api && !busy && !w.busy && !!available;
  async function pick(model: string) {
    if (!canSave || (!provider && !endpoint)) return;
    lock(true);
    fail("");
    try {
      const target = provider ? { provider } : { endpointId: endpoint?.id };
      await w.saveRoute(bot.id, quickRoute(w, { ...target, modelHint: model || undefined }));
      close();
    } catch (e) {
      fail(describe(e));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="model-layout">
      <div className="model-sources">
        {sources.map(({ id, name, Icon }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === source}
            title={name}
            disabled={busy}
            onClick={() => {
              choose(id);
              search("");
              fail("");
            }}
          >
            <Icon />
            <small>{name}</small>
          </button>
        ))}
      </div>
      <div className="stack model-panel">
        <div className="row">
          <div>
            <h3>{provider ? providerName[provider] : (endpoint?.name ?? "Dirección")}</h3>
            <small>
              {provider
                ? w.providers.find((p) => p.provider === provider)?.binaryOrSdk
                : "Puede tener coste"}
            </small>
          </div>
          <button type="button" className="icon" title="Cerrar modelos" onClick={close}>
            <X />
          </button>
        </div>
        <label className="catalog-search">
          <Search />
          <input
            type="search"
            aria-label="Buscar modelos"
            placeholder="Buscar modelos"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault();
            }}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="model-options">
          {options.map((model) => {
            const selected =
              active && (bot.modelHint === endpoint?.defaultModel ? "" : (bot.modelHint ?? "")) === model;
            return (
              <button
                key={model}
                type="button"
                aria-pressed={selected}
                disabled={!canSave}
                onClick={() => void pick(model)}
              >
                {selected ? <CircleCheck /> : <Circle />}
                {model || endpoint?.defaultModel || "El de siempre"}
                {!model && endpoint && <small>El de siempre</small>}
              </button>
            );
          })}
          {needle &&
            !models.has(query.trim()) &&
            /^[a-zA-Z0-9][a-zA-Z0-9_./:@[\]-]{0,127}$/.test(query.trim()) && (
              <button type="button" disabled={!canSave} onClick={() => void pick(query.trim())}>
                <Check />
                Usar «{query.trim()}»
              </button>
            )}
        </div>
        {efforts.length > 0 && (
          <label className="row">
            Cuánto piensa
            <select
              aria-label="Cuánto piensa"
              value={w.effort ?? ""}
              disabled={!canSave}
              onChange={(e) => w.setEffort(efforts.find((level) => level === e.target.value))}
            >
              <option value="">El de siempre</option>
              {efforts.map((level) => (
                <option key={level} value={level}>{say(level)}</option>
              ))}
            </select>
          </label>
        )}
        <small>
          {loading
            ? "Mirando los modelos"
            : !api
              ? "Conecta tu Mac para cambiar de modelo."
              : !available
                ? "No responde."
                : "Cambia el modelo de " +
                  bot.name +
                  " desde el próximo mensaje. Cuánto piensa se recuerda hasta que cierres la app."}
        </small>
        {error && <small role="alert">{error}</small>}
      </div>
    </div>
  );
}

export function ModelPicker({ w }: { w: Workspace }) {
  const { bot } = w;
  const provider = subscriptions.find((p) => p === bot.provider);
  const Icon = icons[bot.providerEndpointId || !provider ? "api" : provider];
  return (
    <Popup
      label="Cambiar de modelo"
      kind="model"
      above
      className="tray-item"
      button={
        <>
          <span className="tray-icon"><Icon /></span>
          <span>
            {bot.modelHint ||
              (bot.providerEndpointId ? "Dirección" : provider ? providerName[provider] : "Elegir modelo")}
            {w.effort ? " · " + say(w.effort) : ""}
          </span>
        </>
      }
    >
      {(close) => <ModelList w={w} close={close} />}
    </Popup>
  );
}
