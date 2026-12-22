import { useState, type ReactNode } from "react";
import { native } from "./access.js";

function webAddress(value: string) {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\p{Cc}\\]/u.test(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  if (!url.username && !url.password) return url.href;
}

export function ChatLink({ href, children }: { href: string; children: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const url = webAddress(href);
  if (!url) return children;
  const bridge = native();
  if (!bridge) return <a className="chat-link" href={url} target="_blank" rel="noopener noreferrer">{children}</a>;
  return <>
    <button className="chat-link" type="button" role="link" title={url} onClick={() => {
      setFailed(false);
      void bridge.invoke("open_chat_url", { url }).catch(() => setFailed(true));
    }}>{children}</button>
    {failed && <span role="alert"> No se ha podido abrir el enlace.</span>}
  </>;
}
