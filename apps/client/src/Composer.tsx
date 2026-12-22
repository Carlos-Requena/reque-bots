import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowUp, FileText, Image, MessageCirclePlus, Repeat, Square } from "lucide-react";
import { MAX_MESSAGE_CHARS } from "@requena-bots/shared";
import { fileTypes, validateFiles } from "./attachments.js";
import { ContextMeter, ModelPicker } from "./ChatControls.js";
import { FilePreview } from "./ChatFiles.js";
import type { Panel } from "./Menu.js";
import { Dictation, insertTranscript } from "./VoiceControls.js";
import { describe, type Workspace } from "./useWorkspace.js";
import { buzz } from "./look/motion.js";

const IMAGES = "image/png,image/jpeg,image/webp";

function TrayButton({ icon, label, disabled, onClick }: { icon: ReactNode; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="tray-item" disabled={disabled} onPointerDown={(event) => event.preventDefault()}
      onClick={() => { buzz(); onClick(); }}>
      <span className="tray-icon">{icon}</span><span>{label}</span>
    </button>
  );
}

function Tray({ w, files, change, disabled, open }: {
  w: Workspace; files: File[]; change: (files: File[]) => void; disabled: boolean; open: (panel: Panel) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  function pick(accept: string) {
    if (!input.current) return;
    input.current.accept = accept;
    input.current.click();
  }
  return (
    <>
      <input type="file" hidden multiple ref={input} accept={fileTypes} aria-label="Elegir archivos" onChange={(event) => {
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
      <TrayButton icon={<Image />} label="Foto" disabled={disabled} onClick={() => pick(IMAGES)} />
      <TrayButton icon={<FileText />} label="Archivo" disabled={disabled} onClick={() => pick(fileTypes)} />
      <TrayButton icon={<Repeat />} label="Rutina" disabled={disabled} onClick={() => open("Automations")} />
      {!w.session?.isGroupChat && <ModelPicker key={w.bot.id} w={w} />}
      <ContextMeter w={w} more={() => open("Context window")} />
      <TrayButton icon={<MessageCirclePlus />} label="Nuevo" disabled={disabled} onClick={() => void w.context("new")} />
    </>
  );
}

/** One line that grows when it is touched, with everything that can be added to a message. */
export function Composer({ w, title, draft, setDraft, files, changeFiles, disabled, dictating, setDictating, send, covered, open, threadId, input }: {
  w: Workspace; title: string; threadId: string; draft: string; setDraft: (text: string) => void;
  files: File[]; changeFiles: (files: File[]) => void; disabled: boolean; dictating: boolean;
  setDictating: (active: boolean) => void; send: () => void; covered: boolean; open: (panel: Panel) => void;
  input: RefObject<HTMLTextAreaElement | null>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [active, wake] = useState(false);
  const { busy } = w;
  const ready = !!draft.trim() || files.length > 0;
  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = node.scrollHeight + "px";
  }, [draft]);
  useEffect(() => {
    if (!active || typeof document.addEventListener !== "function") return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !form.current?.contains(event.target) && !event.target.closest(".chat-popup")) wake(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [active]);
  const members = w.bots.filter((bot) => w.session?.isGroupChat && w.session.botIds.includes(bot.id));
  return (
    <form className="composer" ref={form} data-open={active} data-ready={ready} onFocus={() => wake(true)}
      onKeyDown={(event) => { if (event.key === "Escape" && active) { input.current?.blur(); wake(false); } }}
      onSubmit={(event) => {
        event.preventDefault();
        if (event.target === event.currentTarget) send();
      }}>
      {!!files.length && <div className="file-previews">
        {files.map((file, index) => <FilePreview key={index + file.name} file={file} disabled={busy}
          remove={() => changeFiles(files.filter((_, at) => at !== index))} />)}
      </div>}
      {!!members.length && <div className="mentions" aria-label="Llamar a un bot">
        {members.map((bot) => (
          <button type="button" key={bot.id} disabled={busy || dictating} onPointerDown={(event) => event.preventDefault()} onClick={() => {
            const node = input.current;
            if (!node) return;
            const before = draft.slice(0, node.selectionStart);
            const prefix = before + (before && !/\s$/.test(before) ? " " : "") + "@" + bot.name + " ";
            setDraft((prefix + draft.slice(node.selectionEnd)).slice(0, MAX_MESSAGE_CHARS));
            node.focus();
            requestAnimationFrame(() => node.setSelectionRange(prefix.length, prefix.length));
          }}>@{bot.name}</button>
        ))}
      </div>}
      <div className="composer-line">
        <textarea rows={1} ref={input} value={draft} maxLength={MAX_MESSAGE_CHARS} readOnly={busy || dictating} disabled={disabled}
          placeholder={"Escribe a " + title} aria-label={"Escribe a " + title} onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
              window.matchMedia("(pointer: coarse)").matches) return;
            event.preventDefault();
            send();
          }} />
        <div className="composer-action">
          {!covered && !busy && (
            <Dictation key={threadId} workspace={w} disabled={disabled} inert={ready} onActive={setDictating} insert={(text) => {
              const node = input.current;
              if (!node) return false;
              const next = insertTranscript(node.value, text, node.selectionStart, node.selectionEnd);
              if (!next) return false;
              setDraft(next.value);
              requestAnimationFrame(() => {
                node.focus();
                node.setSelectionRange(next.caret, next.caret);
              });
              return true;
            }} />
          )}
          {w.stop ? (
            <button key="stop" type="button" className="act stop" aria-label="Parar" onClick={(event) => {
              event.preventDefault();
              w.stop?.();
            }}><Square fill="currentColor" /></button>
          ) : (
            <button key="send" type="submit" className="act send" title="Enviar" aria-label="Enviar" inert={!ready}
              disabled={busy || dictating || disabled}><ArrowUp /></button>
          )}
        </div>
      </div>
      <div className="composer-tray" inert={!active}>
        <Tray w={w} files={files} change={changeFiles} disabled={busy || dictating || disabled} open={open} />
      </div>
    </form>
  );
}
