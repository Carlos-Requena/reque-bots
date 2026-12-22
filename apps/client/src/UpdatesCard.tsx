import { useState, useSyncExternalStore } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import type { UpdateState } from "@requena-bots/shared";
import { clock } from "./look/when.js";
import { appUpdates, openRelease, type Updates } from "./updates.js";

const DISMISSED_KEY = "requena.update.dismissed";

function readDismissed() {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function saveDismissed(version: string) {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    return;
  }
}

const guidance = {
  desktop_auto: "Tu Mac comprueba la firma antes de instalar. Luego la app se reinicia.",
  mobile_release:
    "Apple no deja que una app se cambie a sí misma. Instala la versión nueva desde su página con SideStore o AltStore, o desde TestFlight si lo usas.",
  manual: "Esta copia no se actualiza sola. Descarga la versión nueva desde su página."
};

function useUpdates(updates: Updates) {
  return useSyncExternalStore(updates.subscribe, updates.snapshot, updates.snapshot);
}

function headline(state: UpdateState) {
  switch (state.status) {
    case "idle":
      return "Aún sin mirar.";
    case "checking":
      return "Buscando versiones";
    case "up_to_date":
      return "Estás al día. Mirado a las " + clock(new Date(state.checkedAt));
    case "available":
      return `Ya está la versión ${state.latestVersion}.`;
    case "downloading":
      return `Descargando la versión ${state.latestVersion}…`;
    case "ready_to_restart":
      return `Versión ${state.latestVersion} instalada. Reiniciando. Si la app sigue abierta, ciérrala y ábrela otra vez.`;
    case "unavailable":
      return state.error;
    case "error":
      return "";
  }
}

export function UpdatesCard({ updates = appUpdates }: { updates?: Updates }) {
  const state = useUpdates(updates);
  const [openError, setOpenError] = useState("");
  const release = "latestVersion" in state ? state : null;
  const busy = state.status === "checking" || state.status === "downloading" || state.status === "ready_to_restart";
  const link = "releaseUrl" in state ? state.releaseUrl : undefined;
  function open(url: string) {
    setOpenError("");
    openRelease(url).catch(() => setOpenError("No se ha podido abrir el navegador. Prueba otra vez."));
  }
  return (
    <article className="card shortcut" aria-busy={busy}>
      <h3><Download />Actualizaciones</h3>
      <small>Tienes la versión {state.currentVersion}</small>
      <small role="status">{headline(state)}</small>
      {state.status === "error" && <small role="alert">{state.error}</small>}
      {release && <>
        {release.publishedAt && <small>Publicada el {new Date(release.publishedAt).toLocaleDateString("es", { dateStyle: "long" })}</small>}
        {release.notes && <details><summary>Qué trae</summary><pre>{release.notes}</pre></details>}
        <small>{guidance[release.installMode]}</small>
      </>}
      <div className="actions wrap">
        {release?.installMode === "desktop_auto" && (
          <button className="primary" disabled={busy} onClick={() => void updates.install()}>
            <Download />{state.status === "downloading" ? "Descargando" : "Descargar y reiniciar"}
          </button>
        )}
        {link && (
          <button className={release && release.installMode !== "desktop_auto" ? "primary" : "pill"} onClick={() => open(link)}>
            <ExternalLink />Abrir su página
          </button>
        )}
        {release?.iosDownloadUrl && (
          <button className="pill" onClick={() => open(release.iosDownloadUrl ?? release.releaseUrl)}>
            <Download />Descargar .ipa
          </button>
        )}
        <button className="pill" disabled={busy} onClick={() => void updates.check("manual")}>
          <RefreshCw />Buscar actualizaciones
        </button>
      </div>
      {openError && <small role="alert">{openError}</small>}
    </article>
  );
}

/** The newer version that is worth a notice, until the owner dismisses it. */
export function useUpdateOffer(updates: Updates = appUpdates) {
  const state = useUpdates(updates);
  const [dismissed, dismiss] = useState(readDismissed);
  if (state.status !== "available" || state.latestVersion === dismissed) return null;
  const { latestVersion } = state;
  return {
    version: latestVersion,
    dismiss: () => {
      saveDismissed(latestVersion);
      dismiss(latestVersion);
    }
  };
}
