import { useEffect, useState } from "react";
import { Download, FileText, X } from "lucide-react";
import { MAX_GENERATED_FILE_PREVIEW_CHARS, type GeneratedFileRecord, type MessageAttachment } from "@requena-bots/shared";
import { Confirm } from "./Controls.js";
import { longWhen } from "./look/when.js";
import { describe, type Workspace } from "./useWorkspace.js";

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
}

function DownloadButton({ w, id, name, attachment, chip, label }: {
  w: Workspace; id: string; name: string; attachment?: boolean; chip?: number | undefined; label?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  async function download() {
    w.setError("");
    setLoading(true);
    try {
      const blob = await (attachment ? w.attachment(id) : w.downloadFile(id));
      const link = document.createElement("a");
      link.download = name;
      const url = URL.createObjectURL(blob);
      try {
        link.href = url;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    } catch (error) {
      w.setError(describe(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <button type="button" className={chip !== undefined ? "file-chip" : label ? "pill" : "icon"}
      aria-label={"Descargar " + name} title={"Descargar " + name} onClick={download} disabled={loading}>
      {chip !== undefined && <><FileText /><span>{name}{chip > 0 && <small>{size(chip)}</small>}</span></>}
      <Download />{label && "Descargar"}
    </button>
  );
}

export function ChatFile({ file, w }: { file: MessageAttachment; w: Workspace }) {
  return <DownloadButton w={w} id={file.id} name={file.name} attachment chip={file.sizeBytes} />;
}

export function GeneratedChip({ id, w }: { id: string; w: Workspace }) {
  const file = w.files.find((item) => item.id === id);
  return <DownloadButton w={w} id={id} name={file?.filename ?? id} chip={file?.sizeBytes ?? 0} />;
}

async function galleryPreview(blob: Blob, format: GeneratedFileRecord["format"]) {
  const text = await blob.text();
  if (format !== "pdf") return text.slice(0, MAX_GENERATED_FILE_PREVIEW_CHARS).replace(/[\uD800-\uDBFF]$/, "");
  let preview = "";
  for (const [, line] of text.matchAll(/^\/F1 [^\n(]+ Tm \(([^\n()]*)\) Tj$/gm)) {
    if (!line) continue;
    preview += line.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))) + "\n";
    if (preview.length >= MAX_GENERATED_FILE_PREVIEW_CHARS) break;
  }
  return preview.slice(0, MAX_GENERATED_FILE_PREVIEW_CHARS);
}

export function FileCard({ file, w, preview }: { file: GeneratedFileRecord; w: Workspace; preview?: string }) {
  const [open, toggle] = useState(false);
  const [excerpt, setExcerpt] = useState<string>();
  const [error, fail] = useState("");
  const gallery = preview === undefined;
  const content = preview ?? excerpt;
  useEffect(() => {
    if (!open || content !== undefined) return;
    let active = true;
    fail("");
    void w.downloadFile(file.id)
      .then((blob) => galleryPreview(blob, file.format))
      .then((text) => { if (active) setExcerpt(text); })
      .catch((failure: unknown) => { if (active) fail(describe(failure)); });
    return () => { active = false; };
  }, [open, content, file.id, file.format]);
  const author = w.bots.find((bot) => bot.id === file.botId)?.name ?? file.botId;
  return (
    <article className="file-card">
      <div className="file-summary">
        <button type="button" className="file-open" aria-label={"Ver " + file.filename}
          aria-expanded={open} onClick={() => toggle(!open)}>
          <span className="file-format">{file.format.toUpperCase()}</span>
          <span><strong>{file.title}</strong><small>{file.filename} · {size(file.sizeBytes)}</small>
            {gallery && <time dateTime={file.createdAtIso}>{longWhen(file.createdAtIso)}</time>}
          </span>
          {gallery && <span className="file-toggle">{open ? "Cerrar" : "Ver"}</span>}
        </button>
        <DownloadButton id={file.id} name={file.filename} w={w} />
        {gallery && <Confirm onConfirm={() => void w.deleteFile(file.id)} />}
      </div>
      {open && <section className="file-excerpt">
        <small>{author} · {file.mimeType} · {file.sizeBytes.toLocaleString("es")} bytes</small>
        {error ? <small role="alert">{error}</small> : content === undefined ?
          <small role="status">Abriendo</small> :
          <pre>{content || "No hay texto que enseñar."}</pre>}
        <div className="row">
          <button className="pill" onClick={() => toggle(false)}>Cerrar</button>
          <DownloadButton id={file.id} name={file.filename} w={w} label />
        </div>
      </section>}
    </article>
  );
}

export function FilePreview({ file, remove, disabled }: { file: File; remove: () => void; disabled: boolean }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file.type.startsWith("image/") && (file.type || !/\.(png|jpe?g|webp)$/i.test(file.name))) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <button type="button" className="file-chip" aria-label={"Quitar " + file.name} onClick={remove} disabled={disabled}>
      {url ? <img src={url} alt="" /> : <FileText />}
      <span>{file.name}<small>{size(file.size)}</small></span><X />
    </button>
  );
}
