import { useEffect, useState } from "react";
import { Copy, Share } from "lucide-react";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES } from "@requena-bots/shared";
import type { Daemon } from "./daemonClient.js";
import { describe } from "./useWorkspace.js";

type Template = Awaited<ReturnType<Daemon["shortcutTemplate"]>>;
const MiB = 1024 * 1024;
const preview: Template = {
  name: "Send to Azusa",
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
    runTurn: false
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
      confirm(name + " copied");
    } catch {
      report("Clipboard unavailable. Select the text in the template below.");
    }
  }
  return (
    <article className="card shortcut">
      <h3><Share />iPhone Share Sheet</h3>
      <small>iOS Shortcut · Send photos, PDFs and links to Azusa{!api && " · Preview"}</small>
      {template && <>
        <small>Up to {template.limits.maxAttachments} files · {template.limits.maxAttachmentBytes / MiB} MiB each · {template.limits.maxTotalAttachmentBytes / MiB} MiB total</small>
        <div className="actions wrap">
          <button className="pill" onClick={() => copy(endpoint, "Endpoint")}><Copy />Copy Endpoint</button>
          <button className="pill" onClick={() => copy(payload, "JSON payload")}><Copy />Copy JSON Payload</button>
        </div>
        {copied && <small role="status">{copied}</small>}
        <details>
          <summary>Setup guide and template</summary>
          <ol>
            <li>In Shortcuts, create “{template.name}”. Enable Show in Share Sheet for text, URLs, images and PDFs.</li>
            <li>For files, add Base64 Encode with line breaks set to None. Keep the encoded JSON request within {template.limits.maxRequestBodyBytes / MiB} MiB.</li>
            <li>Add Get Contents of URL. POST to the endpoint below with Content-Type application/json and Authorization Bearer &lt;token&gt;. Use a paired device token and keep it private.</li>
            <li>Set the body to JSON. Replace placeholders with Shortcut Input and encoded files, including their names and MIME types. Omit unused fields. Set runTurn to true for a reply.</li>
          </ol>
          <code>{endpoint}</code>
          {!remote && <small>On iPhone, replace the loopback origin with your Mac’s reachable HTTPS address.</small>}
          <pre>{payload}</pre>
        </details>
      </>}
      {error && <small role="alert">{error}</small>}
      {!template && !error && <small role="status">Loading shortcut…</small>}
    </article>
  );
}
