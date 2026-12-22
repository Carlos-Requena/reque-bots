import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Plus, RefreshCw, X } from "lucide-react";
import type { McpInvocationOutcome } from "@requena-bots/shared";
import { canDecide, tokenPrompt, type Daemon, type Scheduler } from "./daemonClient.js";
import { SplitButton, Switch } from "./look/controls.js";
import { describe, type Workspace } from "./useWorkspace.js";
import type { Controls } from "./previewControls.js";

export interface ToolProps {
  w: Workspace;
  settings: () => void;
}

export function useReturnFocus() {
  const pending = useRef<string | null>(null);
  return {
    remember: (id: string) => {
      pending.current = id;
    },
    restore: (id: string) => (button: HTMLButtonElement | null) => {
      if (pending.current !== id || !button || button.matches(":disabled")) return;
      pending.current = null;
      button.focus();
    }
  };
}

export function text(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

export function hosts(data: FormData) {
  return text(data, "hosts")
    .split(/[\s,]+/)
    .filter(Boolean);
}

export function args(data: FormData, name = "args"): Record<string, unknown> {
  let obj: unknown;
  try {
    obj = JSON.parse(text(data, name) || "{}");
  } catch {
    throw new Error("Escribe los datos de la herramienta en JSON válido.");
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj))
    throw new Error("Los datos tienen que ser un objeto JSON.");
  return Object.fromEntries(Object.entries(obj));
}

export function stamp(iso?: string) {
  return iso ? new Date(iso).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" }) : "Nunca";
}

export function SchedulerStatus({ scheduler }: { scheduler: Scheduler }) {
  if (!scheduler) return <small>No se sabe si el reloj de rutinas funciona</small>;
  return (
    <div className="row wrap">
      <span className={"badge " + (scheduler.enabled ? "good" : "")}>
        Reloj de rutinas · {scheduler.enabled ? "Cada " + scheduler.intervalMs / 1000 + " s" : "Apagado"}
      </span>
      <small>
        {scheduler.lastTickAtIso ? scheduler.totalTicks + " comprobaciones. La última, " + stamp(scheduler.lastTickAtIso) : "Aún no ha mirado nada"}
      </small>
    </div>
  );
}

export function Tabs<T extends string>({ items, active, select, names, label = "Vista" }: {
  items: readonly T[]; active: T; select: (name: T) => void; names?: Readonly<Record<T, string>>; label?: string;
}) {
  return (
    <div className="segment" role="group" aria-label={label}>
      {items.map((name) => (
        <button type="button" key={name} onClick={() => select(name)} aria-pressed={name === active}>{names?.[name] ?? name}</button>
      ))}
    </div>
  );
}

export function TokenNotice({ settings }: { settings: () => void }) {
  return (
    <div className="banner" role="status">
      {tokenPrompt}
      <button className="pill" onClick={settings}>
        Ajustes
      </button>
    </div>
  );
}

export function SecretBanner({ value, change }: { value: string; change: (next: string) => void }) {
  return (
    <div className="item secret" role="status">
      <div className="row">
        <b>Solo se enseña una vez</b>
        <button type="button" className="pill" onClick={() => change("")}>
          Descartar
        </button>
      </div>
      <small>Guarda esta clave ahora. No se puede volver a ver.</small>
      <code>{value}</code>
    </div>
  );
}

export interface Actions {
  run: (task?: (api: Controls) => Promise<unknown>, reload?: boolean) => Promise<boolean>;
  reveal: (value: string) => void;
  note: (message: string) => void;
}

export function useResource<T>(load: () => Promise<T>, source: Daemon, botId?: string) {
  const [data, setData] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void load()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((failure: unknown) => {
        if (active) setError(describe(failure));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [source, botId, version]);
  async function change(action: () => Promise<unknown>) {
    if (loading) return false;
    setError("");
    setLoading(true);
    try {
      await action();
      refresh((n) => n + 1);
      return true;
    } catch (failure) {
      setError(describe(failure));
      setLoading(false);
      return false;
    }
  }
  return {
    data,
    version,
    reload: () => refresh((n) => n + 1),
    loading,
    change,
    feedback: (
      <>
        {loading && <small role="status">Cargando</small>}
        {error && (
          <div role="alert">
            {error}{" "}
            <button className="pill" onClick={() => refresh((n) => n + 1)}>
              Volver a probar
            </button>
          </div>
        )}
      </>
    )
  };
}

export function Resource<T>({
  w,
  settings,
  load,
  children
}: ToolProps & {
  load: (api: Controls) => Promise<T>;
  children: (data: T, actions: Actions) => ReactNode;
}) {
  const [data, set] = useState<T>();
  const [busy, wait] = useState(true);
  const [error, fail] = useState("");
  const [message, note] = useState("");
  const [secret, reveal] = useState("");
  const banner = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const mounted = useRef(false);
  function finish() {
    lock.current = false;
    if (mounted.current) wait(false);
  }
  async function refresh(afterSave: boolean) {
    try {
      const next = await load(w.controls);
      if (mounted.current) set(next);
    } catch (err) {
      if (!mounted.current) return;
      if (afterSave) note("Hecho. Vuelve a cargar para ver los cambios.");
      fail(describe(err));
    } finally {
      finish();
    }
  }
  async function run(task?: (api: Controls) => Promise<unknown>, reload = true) {
    if (lock.current) return false;
    lock.current = true;
    wait(true);
    fail("");
    note("");
    try {
      if (task) await task(w.controls);
    } catch (err) {
      if (mounted.current) fail(describe(err));
      finish();
      return false;
    }
    if (reload && mounted.current) void refresh(!!task);
    else finish();
    return true;
  }
  useEffect(() => {
    mounted.current = true;
    void run();
    return () => {
      mounted.current = false;
    };
  }, [w.controls]);
  useEffect(() => {
    if (secret || error || message) banner.current?.scrollIntoView({ block: "nearest" });
    if (secret) banner.current?.querySelector("button")?.focus();
  }, [secret, error, message]);
  return (
    <div className="resource stack">
      <div ref={banner} className="feedback">
        {secret && <SecretBanner value={secret} change={reveal} />}
        {error === tokenPrompt ? (
          <TokenNotice settings={settings} />
        ) : error ? (
          <div className="row wrap item">
            <small role="alert">{error}</small>
            <button className="pill" disabled={busy} onClick={() => run()}>
              <RefreshCw />
              Volver a cargar
            </button>
          </div>
        ) : null}
        {message && (
          <small className="item" role="status">
            {message}
          </small>
        )}
        {busy && <small role="status">{data === undefined ? "Cargando" : "En ello"}</small>}
      </div>
      {data !== undefined && (
        <fieldset className="controls stack" disabled={busy || !!secret}>
          {children(data, { run, reveal, note })}
        </fieldset>
      )}
    </div>
  );
}

export function Editor({
  title,
  submit,
  children,
  initiallyOpen = false,
  primary = false,
  save = "Guardar"
}: {
  title: string;
  submit: (data: FormData, form: HTMLFormElement) => Promise<boolean>;
  children: ReactNode;
  initiallyOpen?: boolean;
  primary?: boolean;
  save?: string;
}) {
  const [open, toggle] = useState(initiallyOpen);
  const button = useRef<HTMLButtonElement>(null);
  function close() {
    toggle(false);
    button.current?.focus();
  }
  return (
    <div className={open ? "editor expanded" : "editor"}>
      <button
        ref={button}
        className={open ? "pill" : primary ? "primary" : "pill"}
        type="button"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        {open ? <X /> : primary ? <Plus /> : null}
        {title}
      </button>
      {open && (
        <form
          className="stack"
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await submit(new FormData(e.currentTarget), e.currentTarget)) close();
          }}
        >
          {children}
          <div className="row">
            <button type="button" className="pill" onClick={close}>
              Cancelar
            </button>
            <button className="primary">{save}</button>
          </div>
        </form>
      )}
    </div>
  );
}

export function Confirm({ label = "Borrar", onConfirm }: { label?: string; onConfirm: () => void }) {
  return <SplitButton yes={"Sí, " + label.charAt(0).toLowerCase() + label.slice(1)} onConfirm={onConfirm}>{label}</SplitButton>;
}

export function Toggle({ label, checked, change }: { label: string; checked: boolean; change: (on: boolean) => void }) {
  return <Switch label={label} checked={checked} change={change} />;
}

export function Outcome({
  outcome,
  w,
  run,
  clear,
  resume
}: {
  outcome: McpInvocationOutcome;
  w: Pick<Workspace, "api" | "deciding" | "decide">;
  run: Actions["run"];
  clear: () => void;
  resume: (api: Controls) => Promise<void>;
}) {
  if (outcome.status === "completed")
    return (
      <div className="item">
        <span className="badge good">
          <Check />
          Hecho
        </span>
        <pre>{JSON.stringify(outcome.result, null, 2)}</pre>
      </div>
    );
  const record = outcome.approval;
  function decide(allow: boolean) {
    return run(async (api) => {
      const result = await w.decide(record, allow ? "allow_once" : "deny");
      if (result !== "decided") return;
      clear();
      if (allow) await resume(api);
    }, false);
  }
  return (
    <article className="item approval">
      <h3>{record.actionKey}</h3>
      <small>
        {record.reason} · {record.botId}
      </small>
      <pre>{JSON.stringify(record.parameters, null, 2)}</pre>
      <div className="choices">
        <button
          className="primary"
          disabled={!w.api || w.deciding || !canDecide(record, "allow_once")}
          onClick={() => decide(true)}
        >
          Permitir una vez
        </button>
        <button
          className="pill"
          disabled={!w.api || w.deciding || !canDecide(record, "deny")}
          onClick={() => decide(false)}
        >
          Denegar
        </button>
      </div>
    </article>
  );
}
