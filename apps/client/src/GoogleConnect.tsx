import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, KeyRound, Upload } from "lucide-react";
import { Confirm } from "./Controls.js";
import { openGoogle, type GoogleService, type GoogleStatus } from "./access.js";
import type { Daemon } from "./daemonClient.js";
import { describe } from "./useWorkspace.js";

const services = [
  ["gmail", "Gmail", "Buscar y leer correo"],
  ["calendar", "Calendario", "Ver citas"],
  ["drive", "Drive", "Buscar archivos"]
] as const;

export function GoogleConnect({ api }: { api: Daemon }) {
  const [status, set] = useState<GoogleStatus>();
  const [selected, select] = useState<GoogleService[]>(services.map(([id]) => id));
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const [expanded, expand] = useState(false);
  const [link, remember] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    if (busy) return;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api.access.google();
        if (!active) return;
        set(result);
        if (result.pending) timer = setTimeout(refresh, 1500);
        else {
          remember("");
          if (result.connected) fail("");
        }
      } catch {
        if (active) fail("No se puede comprobar Google. Abre esto en tu Mac y prueba otra vez.");
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, busy]);

  async function run(task: () => Promise<void>) {
    lock(true);
    fail("");
    try {
      await task();
    } catch (e) {
      fail(describe(e));
    } finally {
      lock(false);
    }
  }

  function signIn() {
    if (!status || !selected.length) return;
    void run(() => openGoogle(async () => {
      const url = await api.access.startGoogle(selected);
      remember(url);
      set({ ...status, pending: true });
      return url;
    }));
  }

  return (
    <article className="plugin stack access-card">
      <div className="catalog-row">
        <button className="connector-title" aria-expanded={expanded} disabled={!status || busy || status.pending}
          onClick={() => expand(!expanded)}>
          <span className="connector-icon blue"><KeyRound /></span>
          <span>
            <strong>Google Workspace</strong>
            <small>{status?.connected ? status.email || "Google conectado" : "Leer Gmail, Calendario y Drive"}</small>
          </span>
        </button>
        <button type="button" className={"connect-pill" + (status?.connected ? " connected" : "")}
          aria-label={status?.connected ? "Cuenta de Google conectada" : "Conectar Google"}
          disabled={!status || busy || status.pending || (status.configured && !status.connected && !selected.length)}
          onClick={() => status?.configured && !status.connected ? signIn() : expand(!expanded)}>
          {status?.connected ? <><Check /> Conectada</> : status?.pending ? "Esperando" : "Conectar"}
        </button>
      </div>
      {status?.configured && !status.connected && !status.pending && !expanded &&
        <button className="choose-services" onClick={() => expand(true)}>Qué quieres conectar</button>}
      {status?.pending ? (
        <>
          <small role="status">Termina de entrar en el navegador de tu Mac y vuelve aquí.</small>
          {link && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void run(() => openGoogle(async () => link))}
            >
              <ExternalLink /> Abrir Google otra vez
            </button>
          )}
          <button
            type="button"
            className="pill"
            disabled={busy}
            onClick={() => void run(async () => set(await api.access.cancelGoogle()))}
          >
            Cancelar
          </button>
        </>
      ) : status?.connected ? expanded && (
        <>
          <div className="actions wrap">
            {services
              .filter(([id]) => status.services.includes(id))
              .map(([id, label]) => (
                <span className="badge" key={id}>
                  {label}
                </span>
              ))}
          </div>
          <small>
            El acceso de cada herramienta se cambia en Servidores MCP. Para cambiar de cuenta o de permisos, desconecta.
          </small>
          <Confirm
            label="Desconectar Google"
            onConfirm={() =>
              void run(async () => {
                set(await api.access.disconnectGoogle());
                select(services.map(([id]) => id));
              })
            }
          />
        </>
      ) : (
        status && expanded && (
          <>
            {!status.configured && (
              <small>
                Solo se hace una vez, en tu Mac. Activa en Google Cloud las APIs que quieras y elige aquí el JSON
                del cliente OAuth de escritorio. No compartas ese archivo.
              </small>
            )}
            <input
              ref={input}
              hidden
              type="file"
              accept=".json,application/json"
              aria-label="JSON de cliente de Google (Desktop)"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void run(async () => set(await api.access.configureGoogle(file)));
              }}
            />
            <button
              type="button"
              className={status.configured ? "pill" : "primary"}
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              <Upload /> {status.configured ? "Cambiar el JSON de Google" : "Elegir el JSON de Google"}
            </button>
            {status.configured && (
              <>
                {services.map(([id, label, hint]) => (
                  <label key={id} className="switch">
                    <span>
                      {label}
                      <small>{hint}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={selected.includes(id)}
                      disabled={busy}
                      onChange={(e) =>
                        select(
                          e.target.checked ? [...selected, id] : selected.filter((item) => item !== id)
                        )
                      }
                    />
                  </label>
                ))}
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !selected.length}
                  onClick={signIn}
                >
                  <ExternalLink /> Entrar con Google
                </button>
              </>
            )}
          </>
        )
      )}
      {(error || status?.error) && <small role="alert">{error || status?.error}</small>}
    </article>
  );
}
