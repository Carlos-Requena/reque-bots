import { useEffect, useRef, useState } from "react";
import { Download, FileText, MessageCirclePlus, Paperclip, Plus, X } from "lucide-react";
import { MAX_GENERATED_FILE_PREVIEW_CHARS, type GeneratedFileRecord, type MessageAttachment } from "@requena-bots/shared";
import { Confirm } from "./Controls.js";
import { fileTypes, validateFiles } from "./attachments.js";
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
      aria-label={"Download " + name} title={"Download " + name} onClick={download} disabled={loading}>
      {chip !== undefined && <><FileText /><span>{name}{chip > 0 && <small>{size(chip)}</small>}</span></>}
      <Download />{label && "Download"}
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
        <button type="button" className="file-open" aria-label={"Preview " + file.filename}
          aria-expanded={open} onClick={() => toggle(!open)}>
          <span className="file-format">{file.format.toUpperCase()}</span>
          <span><strong>{file.title}</strong><small>{file.filename} · {size(file.sizeBytes)}</small>
            {gallery && <time dateTime={file.createdAtIso}>{new Date(file.createdAtIso).toLocaleString()}</time>}
          </span>
          {gallery && <span className="file-toggle">{open ? "Close" : "Preview"}</span>}
        </button>
        <DownloadButton id={file.id} name={file.filename} w={w} />
        {gallery && <Confirm onConfirm={() => void w.deleteFile(file.id)} />}
      </div>
      {open && <section className="file-excerpt">
        <small>{author} · {file.mimeType} · {file.sizeBytes.toLocaleString()} bytes</small>
        {error ? <small role="alert">{error}</small> : content === undefined ?
          <small role="status">Loading preview…</small> :
          <pre>{content || "No text preview available."}</pre>}
        <div className="row">
          <button className="pill" onClick={() => toggle(false)}>Close preview</button>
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
    <button className="file-chip" aria-label={"Remove " + file.name} onClick={remove} disabled={disabled}>
      {url ? <img src={url} alt="" /> : <FileText />}
      <span>{file.name}<small>{size(file.size)}</small></span><X />
    </button>
  );
}

export function AddMenu({ files, change, w, disabled }: {
  files: File[]; change: (files: File[]) => void; w: Workspace; disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, toggle] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) toggle(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div ref={menu} className="add-menu" onBlur={(event) => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) toggle(false);
    }} onKeyDown={(event) => {
      if (event.key === "Escape") {
        toggle(false);
        trigger.current?.focus();
      }
    }}>
      <input type="file" hidden multiple ref={input} accept={fileTypes} aria-label="Choose attachments"
        onChange={(event) => {
          const next = [...files, ...Array.from(event.target.files ?? [])];
          event.target.value = "";
          try {
            validateFiles(next);
            change(next);
            w.setError("");
          } catch (error) {
            w.setError(describe(error));
          }
        }} />
      <button type="button" ref={trigger} className="icon" aria-label="Add to chat" aria-expanded={open}
        disabled={disabled} onClick={() => toggle(!open)}><Plus /></button>
      {open && <div className="add-options">
        <button type="button" onClick={() => { toggle(false); input.current?.click(); }}>
          <Paperclip /> Attach photo or PDF
        </button>
        <button type="button" onClick={() => { toggle(false); void w.context("new"); }}>
          <MessageCirclePlus /> New chat
        </button>
      </div>}
    </div>
  );
}
