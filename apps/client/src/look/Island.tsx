import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { animate, calm, usePan } from "./motion.js";

/** `life` is the time on screen in milliseconds. Without it, the notice waits for an answer. */
export interface Notice {
  id: string;
  tone: "alert" | "info";
  title: string;
  body?: string;
  art?: ReactNode;
  action?: { label: string; run: () => void };
  life?: number;
  close: () => void;
}

/** One notice at a time, dropping from the top edge. A push up sends it away. */
export function Island({ notices }: { notices: readonly Notice[] }) {
  const notice = notices[0];
  const ref = useRef<HTMLDivElement>(null);
  const [leaving, leave] = useState<string>();
  function dismiss() {
    if (!notice) return;
    const node = ref.current;
    if (!node || calm()) return notice.close();
    leave(notice.id);
    const exit = animate(node, [{ opacity: 1 }, { transform: "translateY(-120%) scale(.6)", opacity: 0 }],
      { duration: 190, easing: "cubic-bezier(.5,0,.8,.4)", fill: "forwards" });
    if (!exit) return notice.close();
    void exit.finished.then(notice.close, () => undefined);
  }
  useEffect(() => {
    if (!notice?.life) return;
    const timer = window.setTimeout(dismiss, notice.life);
    return () => window.clearTimeout(timer);
  }, [notice?.id, notice?.life]);
  usePan(ref, {
    axis: "y",
    move: ({ dy }) => { if (ref.current) ref.current.style.translate = `0 ${dy > 0 ? dy * 0.25 : dy}px`; },
    end: ({ dy, speedY }) => {
      if (ref.current) ref.current.style.translate = "";
      if (dy + speedY * 0.1 < -28) dismiss();
    }
  });
  return (
    <div className="island-dock">
      {notice && (
        <div className="island" key={notice.id} ref={ref} data-tone={notice.tone} data-leaving={leaving === notice.id}
          role={notice.tone === "alert" ? "alert" : "status"}>
          {notice.art}
          <span className="island-text"><b>{notice.title}</b>{notice.body && <span>{notice.body}</span>}</span>
          {notice.action && <button type="button" className="island-action" onClick={notice.action.run}>{notice.action.label}</button>}
          <button type="button" className="island-close" aria-label="Cerrar aviso" onClick={dismiss}><X /></button>
          {notices.length > 1 && <i aria-label={`${notices.length - 1} avisos más`}>{notices.length - 1}</i>}
        </div>
      )}
    </div>
  );
}
