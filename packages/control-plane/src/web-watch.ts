import { createHash } from "node:crypto";
import {
  CreateWebWatchRequestSchema,
  MAX_WEB_WATCH_DIFF_CHARS,
  MAX_WEB_WATCH_EXCERPT_CHARS,
  MAX_WEB_WATCHES,
  PatchWebWatchRequestSchema,
  WebWatchRecordSchema,
  type CreateWebWatchRequest,
  type PatchWebWatchRequest,
  type WebWatchCheckResult,
  type WebWatchRecord
} from "@requena-bots/shared";
import { controlPlaneCorrelation, newId, type CorrelationInput, type GovernanceContext } from "./context.js";
import { canonicalizeEgressHosts, GovernedEgressClient, parseEgressUrl } from "./egress.js";
import { assertNotAborted, ControlPlaneError, describeError, parseInput } from "./errors.js";
import type { NotificationCenter } from "./notifications.js";
import { redactSecrets } from "./observability.js";
import { cutChars } from "./text.js";

export const MAX_WEB_WATCH_BYTES = 512 * 1024;
export const WEB_WATCH_TIMEOUT_MS = 15_000;
/** How many watches one scheduler tick may start. The others stay due for the next tick. */
export const MAX_WATCHES_PER_TICK = 10;

const MAX_ERROR_CHARS = 500;
const WATCH_PAUSED = "The watch was paused before its check started.";
const CHECK_CANCELLED = "The check was cancelled before it finished.";
const HIDDEN_CHANGE = "The text changed outside the stored excerpt, or only its order changed.";
const REQUEST_HEADERS = {
  accept: "text/html, text/plain;q=0.9, application/json;q=0.8, */*;q=0.1",
  "user-agent": "Mozilla/5.0 (compatible; WebWatch/1.0)"
};

const RAW_TEXT_TAGS: ReadonlySet<string> = new Set(["script", "style"]);
const CELL_TAGS: ReadonlySet<string> = new Set(["td", "th"]);
const INLINE_TAGS: ReadonlySet<string> = new Set(
  "a abbr b bdi bdo cite code data del dfn em font i ins kbd mark q s samp small span strong sub sup time tt u var wbr".split(
    " "
  )
);
const TAG_NAME_RE = /<\/?([a-z][a-z0-9-]*)/iy;
const ENTITY_RE = /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp|euro|middot|ndash|mdash|hellip|copy));/gi;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  euro: "€",
  middot: "·",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©"
};

export interface WebWatchEngineDeps {
  readonly context: GovernanceContext;
  readonly notifications: NotificationCenter;
  readonly assertBot: (botId: string) => void;
  readonly track: <T>(work: Promise<T>) => Promise<T>;
}

function decodeEntities(text: string): string {
  return text.replace(
    ENTITY_RE,
    (_match, hex: string | undefined, digits: string | undefined, name: string | undefined) => {
      if (name !== undefined) {
        return NAMED_ENTITIES[name.toLowerCase()] ?? " ";
      }
      const code = hex === undefined ? Number.parseInt(digits ?? "", 10) : Number.parseInt(hex, 16);
      const isCharacter = code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return isCharacter ? String.fromCodePoint(code) : " ";
    }
  );
}

function findRawTextClose(lower: string, name: string, from: number): number {
  const prefix = `</${name}`;
  let search = from;
  while (search < lower.length) {
    const close = lower.indexOf(prefix, search);
    if (close < 0) {
      return -1;
    }
    const next = lower[close + prefix.length];
    if (
      next === ">" ||
      next === "/" ||
      next === " " ||
      next === "\t" ||
      next === "\n" ||
      next === "\f" ||
      next === "\r"
    ) {
      return close;
    }
    search = close + prefix.length;
  }
  return -1;
}

function stripMarkup(html: string): string {
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const output: string[] = [];
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) {
      output.push(html.slice(index));
      break;
    }
    output.push(html.slice(index, open));
    TAG_NAME_RE.lastIndex = open;
    const name = TAG_NAME_RE.exec(lower)?.[1];
    if (name === undefined && !"!?/".includes(html[open + 1] ?? " ")) {
      output.push("<");
      index = open + 1;
      continue;
    }
    const isComment = lower.startsWith("<!--", open);
    const end = isComment ? html.indexOf("-->", open + 4) : html.indexOf(">", open);
    if (end < 0) {
      break;
    }
    index = end + (isComment ? 3 : 1);
    if (name === undefined) {
      continue;
    }
    if (RAW_TEXT_TAGS.has(name) && lower[open + 1] !== "/") {
      const close = findRawTextClose(lower, name, index);
      if (close < 0) {
        break;
      }
      index = close;
    }
    output.push(CELL_TAGS.has(name) ? " " : INLINE_TAGS.has(name) ? "" : "\n");
  }
  return output.join("");
}

/**
 * The readable text of a page: without scripts, styles, comments, and tags, with basic entities
 * decoded once, and with one trimmed line per block. It scans the page once, whatever its markup.
 */
export function extractPageText(html: string): string {
  return decodeEntities(stripMarkup(html))
    .split(/[\n\r\u2028\u2029]/)
    .map((line) => line.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function excerptOf(text: string): string {
  if (text.length <= MAX_WEB_WATCH_EXCERPT_CHARS) {
    return text;
  }
  const cut = text.slice(0, MAX_WEB_WATCH_EXCERPT_CHARS);
  const lastBreak = cut.lastIndexOf("\n");
  return lastBreak > 0 ? cut.slice(0, lastBreak) : cut.replace(/[\uD800-\uDBFF]$/, "");
}

function linesMissingFrom(lines: string, reference: string): readonly string[] {
  const counts = new Map<string, number>();
  for (const line of reference.split("\n")) {
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return lines.split("\n").filter((line) => {
    const left = counts.get(line) ?? 0;
    counts.set(line, left - 1);
    return left <= 0 && line.length > 0;
  });
}

/**
 * The lines that a page lost and gained, at most `MAX_WEB_WATCH_DIFF_CHARS` long. `before` is the
 * stored excerpt, and `after` the whole new text, so a line that only moved out of the excerpt does not
 * count as removed.
 */
export function diffPageText(before: string, after: string): string {
  const changes = [
    ...linesMissingFrom(before, after).map((line) => `- ${line}`),
    ...linesMissingFrom(excerptOf(after), before).map((line) => `+ ${line}`)
  ];
  return cutChars(changes.length === 0 ? HIDDEN_CHANGE : changes.join("\n"), MAX_WEB_WATCH_DIFF_CHARS);
}

/** What a bot or a page is told about a watch. The quoted text is data from the web. */
export function describeWatch(watch: WebWatchRecord): string {
  return [
    `Watch: ${watch.title}`,
    `Status: ${watch.enabled ? "active" : "paused"}, every ${watch.intervalMinutes} minutes`,
    `Last checked: ${watch.lastCheckedAtIso ?? "never"}`,
    `Last changed: ${watch.lastChangedAtIso ?? "never"}`,
    ...(watch.lastError === undefined ? [] : [`Last error: ${watch.lastError}`]),
    ...(watch.lastDiff === undefined ? [] : [`\nLatest change:\n${watch.lastDiff}`]),
    ...(watch.lastExcerpt === undefined ? [] : [`\nCurrent text:\n${watch.lastExcerpt}`])
  ].join("\n");
}

/**
 * Pages of the web that the owner watches. Every request goes through `GovernedEgressClient`, bounded
 * by the hosts of the watch, `MAX_WEB_WATCH_BYTES`, and `WEB_WATCH_TIMEOUT_MS`.
 *
 * - The first check stores a baseline. Later ones compare the digest of the whole scrubbed text, and
 *   only a different digest stores a diff and a notification, in one transaction.
 * - The checks of one watch run one after another. If its URL changes meanwhile, the result is dropped.
 * - A scheduled check claims its watch first, so two daemons over one file never both run it. A failed
 *   check waits a full interval too, and keeps the last good text.
 * - A cancelled check stores nothing.
 */
export class WebWatchEngine {
  private readonly client: GovernedEgressClient;
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: WebWatchEngineDeps) {
    this.client = new GovernedEgressClient(deps.context);
  }

  list(botId?: string): readonly WebWatchRecord[] {
    return this.deps.context.store.listWebWatches(botId);
  }

  get(id: string): WebWatchRecord {
    const watch = this.deps.context.store.getWebWatch(id);
    if (watch === undefined) {
      throw new ControlPlaneError("not_found", `Unknown watch: ${id}`);
    }
    return watch;
  }

  create(input: CreateWebWatchRequest): WebWatchRecord {
    const request = parseInput(CreateWebWatchRequestSchema, input);
    const { store } = this.deps.context;
    const destination = this.resolveDestination(request.url, request.allowedHosts);
    return store.transaction(() => {
      this.deps.assertBot(request.botId);
      if (store.listWebWatches().length >= MAX_WEB_WATCHES) {
        throw new ControlPlaneError("conflict", `This account already has ${MAX_WEB_WATCHES} watches.`);
      }
      const createdAtIso = this.nowIso();
      const watch = parseInput(WebWatchRecordSchema, {
        ...request,
        ...destination,
        id: newId("watch"),
        createdAtIso,
        updatedAtIso: createdAtIso
      });
      store.insertWebWatch(watch);
      this.audit(`Created watch '${watch.id}' of bot '${watch.botId}' on '${watch.allowedHosts.join(", ")}'.`);
      return watch;
    });
  }

  update(id: string, input: PatchWebWatchRequest): WebWatchRecord {
    const patch = parseInput(PatchWebWatchRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      const current = this.get(id);
      const destination = this.resolveDestination(
        patch.url ?? current.url,
        patch.allowedHosts ?? (patch.url === undefined ? current.allowedHosts : undefined)
      );
      const next = parseInput(WebWatchRecordSchema, {
        ...(destination.url === current.url
          ? current
          : { id, botId: current.botId, createdAtIso: current.createdAtIso }),
        ...destination,
        title: patch.title ?? current.title,
        intervalMinutes: patch.intervalMinutes ?? current.intervalMinutes,
        enabled: patch.enabled ?? current.enabled,
        updatedAtIso: this.nowIso()
      });
      store.updateWebWatch(next);
      this.audit(`Updated watch '${id}': ${Object.keys(patch).join(", ")}.`);
      return next;
    });
  }

  delete(id: string): void {
    const { store } = this.deps.context;
    store.transaction(() => {
      this.get(id);
      store.deleteWebWatch(id);
      this.audit(`Deleted watch '${id}'.`);
    });
  }

  check(
    id: string,
    {
      signal,
      correlation,
      at
    }: {
      readonly signal?: AbortSignal | undefined;
      readonly correlation?: CorrelationInput;
      readonly at?: Date;
    } = {}
  ): Promise<WebWatchCheckResult> {
    const run = (): Promise<WebWatchCheckResult> =>
      this.runCheck(id, signal, correlation ?? controlPlaneCorrelation(), at);
    const previous = this.tails.get(id);
    const work = previous === undefined ? run() : previous.then(run, run);
    this.tails.set(id, work);
    return this.deps.track(
      work.finally(() => {
        if (this.tails.get(id) === work) {
          this.tails.delete(id);
        }
      })
    );
  }

  tick(now: Date = this.deps.context.now()): readonly string[] {
    const { store } = this.deps.context;
    const nowIso = now.toISOString();
    const claimed = store
      .listDueWebWatches(nowIso, MAX_WATCHES_PER_TICK)
      .filter((watch) => store.claimWebWatch(watch.id, watch.lastCheckedAtIso, nowIso));
    for (const { id } of claimed) {
      void this.check(id, { at: now }).catch(() => undefined);
    }
    return claimed.map(({ id }) => id);
  }

  private async runCheck(
    id: string,
    signal: AbortSignal | undefined,
    correlation: CorrelationInput,
    at: Date | undefined
  ): Promise<WebWatchCheckResult> {
    const { shutdown } = this.deps.context;
    const watch = this.get(id);
    const cancel = signal === undefined ? shutdown : AbortSignal.any([shutdown, signal]);
    assertNotAborted(cancel, CHECK_CANCELLED);
    if (at !== undefined && !watch.enabled) {
      throw new ControlPlaneError("conflict", WATCH_PAUSED);
    }
    let text: string;
    try {
      const body = await this.client.getText({
        url: watch.url,
        allowedHosts: watch.allowedHosts,
        headers: REQUEST_HEADERS,
        maxBytes: MAX_WEB_WATCH_BYTES,
        timeoutMs: WEB_WATCH_TIMEOUT_MS,
        signal: cancel
      });
      text = redactSecrets(extractPageText(body));
    } catch (error) {
      assertNotAborted(cancel, CHECK_CANCELLED);
      this.saveFailure(watch, describeError(error), correlation, at);
      throw error;
    }
    assertNotAborted(cancel, CHECK_CANCELLED);
    return this.saveText(watch, text, correlation, at);
  }

  private saveText(
    checked: WebWatchRecord,
    text: string,
    correlation: CorrelationInput,
    at: Date | undefined
  ): WebWatchCheckResult {
    const { context, notifications } = this.deps;
    return context.store.transaction(() => {
      const current = this.requireSameTarget(checked);
      const checkedAtIso = at?.toISOString() ?? this.nowIso();
      const nextHash = createHash("sha256").update(text, "utf8").digest("hex");
      const { lastError: _lastError, ...base } = current;
      const seen: WebWatchRecord = { ...base, lastCheckedAtIso: checkedAtIso, lastHash: nextHash };
      const isBaseline = current.lastHash === undefined;
      if (isBaseline || current.lastHash === nextHash) {
        const watch = isBaseline ? { ...seen, lastExcerpt: excerptOf(text) } : seen;
        context.store.updateWebWatch(watch);
        this.audit(
          `Checked watch '${watch.id}': ${isBaseline ? "stored a baseline" : "no change"}.`,
          correlation
        );
        return { watch, changed: false };
      }
      const diff = diffPageText(current.lastExcerpt ?? "", text);
      const watch: WebWatchRecord = {
        ...seen,
        lastChangedAtIso: checkedAtIso,
        lastExcerpt: excerptOf(text),
        lastDiff: diff
      };
      context.store.updateWebWatch(watch);
      const { id: notificationId } = notifications.publish({
        kind: "web_watch",
        title: `Change in ${watch.title}`,
        body: diff,
        botId: watch.botId,
        watchId: watch.id
      });
      this.audit(`Checked watch '${watch.id}': its page changed.`, correlation);
      return { watch, changed: true, diff, notificationId };
    });
  }

  private saveFailure(
    checked: WebWatchRecord,
    reason: string,
    correlation: CorrelationInput,
    at: Date | undefined
  ): void {
    const { store } = this.deps.context;
    const lastError = cutChars(redactSecrets(reason), MAX_ERROR_CHARS) || "The check failed.";
    store.transaction(() => {
      const current = this.requireSameTarget(checked);
      store.updateWebWatch({
        ...current,
        lastCheckedAtIso: at?.toISOString() ?? this.nowIso(),
        lastError
      });
      this.audit(`Checked watch '${checked.id}': failed. ${lastError}`, correlation);
    });
  }

  private requireSameTarget({ id, url, allowedHosts }: WebWatchRecord): WebWatchRecord {
    const current = this.get(id);
    const isSame =
      current.url === url && allowedHosts.every((host) => current.allowedHosts.includes(host));
    if (!isSame) {
      throw new ControlPlaneError("conflict", "The watch changed while it was being checked.");
    }
    return current;
  }

  private resolveDestination(
    rawUrl: string,
    allowedHosts: readonly string[] | undefined
  ): Pick<WebWatchRecord, "url" | "allowedHosts"> {
    const { allowLoopback } = this.deps.context;
    const { url, host } = parseEgressUrl(rawUrl, allowLoopback);
    const hosts = canonicalizeEgressHosts(allowedHosts ?? [host], allowLoopback);
    if (!hosts.includes(host)) {
      throw new ControlPlaneError("invalid", `'${host}' must be one of the allowed hosts.`);
    }
    return { url, allowedHosts: hosts };
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private audit(summary: string, correlation: CorrelationInput = controlPlaneCorrelation()): void {
    this.deps.context.audit("web_watch", correlation, summary);
  }
}
