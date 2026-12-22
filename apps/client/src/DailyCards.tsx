import { Bookmark, Globe, Link2, Radar } from "lucide-react";
import type { MemoryArtifact, PendingApprovalRecord, WatchArtifact, WebPageArtifact } from "@requena-bots/shared";
import { visibleText } from "./ApprovalPreview.js";

export function hostOf(url: string) {
  return URL.canParse(url) ? new URL(url).host.replace(/^www\./, "") : url;
}

/** A link that a bot wants to open or watch, and that the owner did not write. */
export function linkApproval({ actionKey, parameters }: PendingApprovalRecord) {
  const { url, title } = parameters;
  if ((actionKey !== "web.fetch" && actionKey !== "watch.create") || typeof url !== "string") return;
  return { url, title: actionKey === "web.fetch" ? "Abrir un enlace" : "Vigilar una web", name: typeof title === "string" ? title : "" };
}

export function LinkRequest({ link }: { link: NonNullable<ReturnType<typeof linkApproval>> }) {
  return <>
    <div className="request-heading"><Link2 aria-hidden="true" /><h3>{visibleText(hostOf(link.url))}</h3></div>
    {link.name && <p>{visibleText(link.name)}</p>}
    <div className="request-json">{visibleText(link.url)}</div>
    <p className="routine-promise">Este enlace no lo escribiste tú. Puede venir de un correo o de otra web. Ábrelo solo si te suena.</p>
  </>;
}

export function MemoryCard({ memory }: { memory: MemoryArtifact }) {
  return (
    <article className="routine-card" aria-label="Memoria">
      <Bookmark aria-hidden="true" />
      <div>
        <strong dir="auto">{memory.key ? visibleText(memory.key) + ": " : ""}{visibleText(memory.content)}</strong>
        <small>{memory.isSaved ? memory.scope === "account" ? "Lo sabrán todas" : "Lo recordará" : "Te espera en Memoria para que digas si lo guarda"}</small>
      </div>
      <span className={memory.isSaved ? "badge good" : "badge"}>{memory.isSaved ? "Guardado" : "Propuesta"}</span>
    </article>
  );
}

export function WatchCard({ watch }: { watch: WatchArtifact }) {
  const { intervalMinutes: minutes } = watch;
  return (
    <article className="routine-card" aria-label="Web vigilada">
      <Radar aria-hidden="true" />
      <div>
        <strong dir="auto">{visibleText(watch.title)}</strong>
        <small>{visibleText(hostOf(watch.url))}</small>
        <small>La mira cada {minutes % 60 ? minutes + " min" : minutes === 60 ? "hora" : minutes / 60 + " horas"} y te avisa si cambia</small>
      </div>
      <span className="badge good">Vigilada</span>
    </article>
  );
}

export function WebPageCard({ page }: { page: WebPageArtifact }) {
  return (
    <article className="routine-card web-page" aria-label="Página leída">
      <Globe aria-hidden="true" />
      <div>
        <strong dir="auto">{visibleText(page.title || hostOf(page.url))}</strong>
        <small>{visibleText(hostOf(page.url))}{page.parts > 1 && ", parte " + page.part + " de " + page.parts}</small>
        <details><summary>Lo que ha leído</summary><pre tabIndex={0} dir="auto">{visibleText(page.text) || "Sin texto."}</pre></details>
      </div>
    </article>
  );
}
