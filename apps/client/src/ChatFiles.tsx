import { useEffect, useRef, useState } from "react";
import { Download, FileText, MessageCirclePlus, Paperclip, Plus, X } from "lucide-react";
import type { MessageAttachment } from "@requena-bots/shared";
import { fileTypes, validateFiles } from "./attachments.js";
import { describe, type Workspace } from "./useWorkspace.js";

function size(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
}

export function ChatFile({ file, w }: { file: MessageAttachment; w: Workspace }) {
  const [loading, setLoading] = useState(false);
  async function download() {
    setLoading(true);
    try {
      const blob = await w.attachment(file.id);
      const link = document.createElement("a");
      link.download = file.name;
      link.href = URL.createObjectURL(blob);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) {
      w.setError(describe(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <button className="file-chip" aria-label={"Download " + file.name} onClick={download} disabled={loading}>
      <FileText /><span>{file.name}<small>{size(file.sizeBytes)}</small></span><Download />
    </button>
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
