import type { WebPageArtifact } from "@requena-bots/shared";
import type { GovernanceContext } from "./context.js";
import { GovernedEgressClient } from "./egress.js";
import { redactSecrets } from "./observability.js";
import { cutChars } from "./text.js";
import { extractPageText } from "./web-watch.js";

export const MAX_WEB_PAGE_BYTES = 2 * 1024 * 1024;
export const WEB_PAGE_TIMEOUT_MS = 20_000;
/** How much text one read returns. Longer pages have more parts. */
export const WEB_PAGE_PART_CHARS = 14_000;
const MAX_TITLE_CHARS = 200;
const REQUEST_HEADERS = {
  accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1",
  "accept-language": "es,en;q=0.8",
  "user-agent": "Mozilla/5.0 (compatible; RequenaBots/1.0)"
};
const LINK_RE = /https?:\/\/[^\s<>"'`]+|(?<![\w@.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'`]*)?/giu;
const TITLE_RE = /<title[^>]*>([^<]{1,1000})<\/title>/i;

/** One spelling for every way to write the same HTTPS link, or undefined if it is not one. */
export function canonicalLink(text: string): string | undefined {
  const written = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(written)) {
    return undefined;
  }
  const url = new URL(written);
  if (url.username !== "" || url.password !== "" || (url.port !== "" && url.port !== "80")) {
    return undefined;
  }
  url.protocol = "https:";
  url.port = "";
  url.hash = "";
  return url.href;
}

/** The links that a text holds, in their canonical spelling. */
export function listLinks(text: string): ReadonlySet<string> {
  const links = (text.match(LINK_RE) ?? []).flatMap((match) => {
    const link = canonicalLink(match.replace(/[)\]}.,;:!?»”’]+$/u, ""));
    return link === undefined ? [] : [link];
  });
  return new Set(links);
}

/**
 * Reads one public page as text, without cookies or credentials. Every hop, also after a redirect to
 * another host, must be HTTPS on a public address.
 */
export class WebReader {
  private readonly client: GovernedEgressClient;

  constructor(private readonly context: GovernanceContext) {
    this.client = new GovernedEgressClient(context);
  }

  async read(
    url: string,
    part: number,
    signal: AbortSignal | undefined
  ): Promise<WebPageArtifact> {
    const { shutdown } = this.context;
    const body = await this.client.getText({
      url,
      allowedHosts: "any",
      headers: REQUEST_HEADERS,
      maxBytes: MAX_WEB_PAGE_BYTES,
      timeoutMs: WEB_PAGE_TIMEOUT_MS,
      signal: signal === undefined ? shutdown : AbortSignal.any([shutdown, signal])
    });
    const isMarkup = /<(?:!doctype|html|head|body|div|p)\b/i.test(body.slice(0, 4000));
    const text = redactSecrets(isMarkup ? extractPageText(body) : body.trim());
    const title = isMarkup ? extractPageText(TITLE_RE.exec(body)?.[1] ?? "") : "";
    const parts = Math.max(1, Math.ceil(text.length / WEB_PAGE_PART_CHARS));
    const from = (Math.min(part, parts) - 1) * WEB_PAGE_PART_CHARS;
    return {
      kind: "web_page",
      url,
      title: cutChars(redactSecrets(title), MAX_TITLE_CHARS),
      text: text.slice(from, from + WEB_PAGE_PART_CHARS),
      part: Math.min(part, parts),
      parts
    };
  }
}
