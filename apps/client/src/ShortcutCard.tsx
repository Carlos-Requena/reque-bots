import { useEffect, useState } from "react";
import { Copy, Share } from "lucide-react";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } from "@requena-bots/shared";
import type { Daemon } from "./daemonClient.js";
import { describe } from "./useWorkspace.js";

type Template = Awaited<ReturnType<Daemon["shortcutTemplate"]>>;
const MiB = 1024 * 1024;
const preview: Template = {
  name: "Mandar a Azusa",
  endpoint: "/api/inbox",
  method: "POST",
  limits: {
    maxAttachments: MAX_ATTACHMENTS_PER_MESSAGE,
    maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
    maxTotalAttachmentBytes: MAX_TOTAL_ATTACHMENT_BYTES,
    maxRequestBodyBytes: 24 * MiB
  },
  body: {
    botId: "azusa", source: "ios_shortcut", text: "<Shortcut Input as text>",
    url: "<Shortcut Input as URL, optional>",
    attachments: [{ name: "photo.jpg", mimeType: "image/jpeg", dataBase64: "<Base64 Encode of the file>" }],
    runTurn: true
  }
};

export function ShortcutCard({ api, url }: { api: Daemon | null; url: string }) {
  const [template, setTemplate] = useState<Template | null>(api ? null : preview);
  const [error, report] = useState("");
  const [copied, confirm] = useState("");
  useEffect(() => {
    if (!api) return;
    let active = true;
    void api.shortcutTemplate().then((data) => {
      if (active) setTemplate(data);
    }).catch((failure: unknown) => {
      if (active) report(describe(failure));
    });
    return () => { active = false; };
  }, [api]);
  const remote = url.startsWith("https://");
  const endpoint = new URL(template?.endpoint ?? preview.endpoint, url).href;
  const payload = JSON.stringify(template?.body, null, 2);
  async function copy(text: string, name: string) {
    report("");
    confirm("");
    try {
      await navigator.clipboard.writeText(text);
      confirm(name + " copiado");
    } catch {
      report("No se puede copiar solo. Selecciona el texto de abajo.");
    }
  }
  return (
    <article className="card shortcut">
      <h3><Share />Menú Compartir del iPhone</h3>
      <small>Atajo de iOS. Manda fotos, PDF y enlaces a Azusa{!api && " · De muestra"}</small>
      {template && <>
        <small>Hasta {template.limits.maxAttachments} archivos de {template.limits.maxAttachmentBytes / MiB} MiB cada uno y {template.limits.maxTotalAttachmentBytes / MiB} MiB en total</small>
        <div className="actions wrap">
          <button className="pill" onClick={() => copy(endpoint, "Dirección")}><Copy />Copiar dirección</button>
          <button className="pill" onClick={() => copy(payload, "Contenido JSON")}><Copy />Copiar contenido</button>
        </div>
        {copied && <small role="status">{copied}</small>}
        <details>
          <summary>Cómo se monta</summary>
          <ol>
            <li>En Atajos, crea «{template.name}». Actívalo en la hoja de compartir para texto, enlaces, imágenes y PDF.</li>
            <li>Para los archivos, añade Codificar en Base64 sin saltos de línea. Todo junto no puede pasar de {template.limits.maxRequestBodyBytes / MiB} MiB.</li>
            <li>Añade Obtener contenido de URL. Haz un POST a la dirección de abajo con Content-Type application/json y Authorization Bearer &lt;clave&gt;. Usa la clave de un aparato emparejado y no la compartas.</li>
            <li>Pon el cuerpo en JSON. Cambia los huecos por la entrada del atajo y los archivos codificados, con su nombre y su tipo MIME. Quita lo que no uses. Con runTurn en true, se pone con ello. Con false, solo lo guarda.</li>
          </ol>
          <code>{endpoint}</code>
          {!remote && <small>En el iPhone, cambia esa dirección por la HTTPS de tu Mac.</small>}
          <pre>{payload}</pre>
        </details>
      </>}
      {error && <small role="alert">{error}</small>}
      {!template && !error && <small role="status">Preparando el atajo</small>}
    </article>
  );
}
