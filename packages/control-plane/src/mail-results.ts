import {
  MailItemSchema,
  MAX_SHELL_EXCERPT_BYTES,
  type MailItem,
  type MailResult
} from "@requena-bots/shared";
import { isJsonObject } from "./google-oauth.js";
import { redactSecrets } from "./observability.js";
import { cutChars, fitCount } from "./text.js";

const TEXT_LIMITS = [6000, 2000, 800, 400, 200, 100, 0];
const MAX_HEADER_CHARS = 200;
const MAX_LABELS = 10;
const MAX_ATTACHMENTS = 5;
const MAX_UNWRAP_DEPTH = 6;
const MAX_MESSAGES = 200;

interface MailPage {
  readonly messages: readonly MailItem[];
  readonly total: number;
  readonly nextPage: string | undefined;
}

/** Tells whether an app answered with an error, even inside an envelope that reports success. */
export function isFailure(value: Readonly<Record<string, unknown>>): boolean {
  const { successful, ok, object, error, errors, status, id } = value;
  return (
    successful === false ||
    ok === false ||
    object === "error" ||
    (error !== undefined && error !== null && error !== false && error !== "") ||
    (Array.isArray(errors) && errors.length > 0) ||
    (id === undefined && Number(status) >= 400)
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function clean(value: unknown): string {
  return typeof value === "string" ? redactSecrets(value).trim() : "";
}

function firstText(...values: readonly unknown[]): string {
  return values.map(clean).find((text) => text.length > 0) ?? "";
}

function header(...values: readonly unknown[]): string {
  return cutChars(firstText(...values), MAX_HEADER_CHARS);
}

function toIso(value: unknown): string | undefined {
  const date = new Date(typeof value === "string" ? value : Number.NaN);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function toMailItem(value: unknown): MailItem | undefined {
  if (!isJsonObject(value) || typeof value["threadId"] !== "string") {
    return undefined;
  }
  const preview = isJsonObject(value["preview"]) ? value["preview"] : {};
  const labels = Array.isArray(value["labelIds"])
    ? value["labelIds"].filter((label) => typeof label === "string")
    : [];
  const files = Array.isArray(value["attachmentList"])
    ? value["attachmentList"].flatMap((file: unknown) =>
        isJsonObject(file) ? [header(file["filename"])].filter((name) => name.length > 0) : []
      )
    : [];
  const to = header(value["to"]);
  const dateIso = toIso(value["messageTimestamp"] ?? value["date"]);
  const from = header(value["sender"], value["from"]);
  const subject = header(value["subject"], preview["subject"]);
  if (from.length + subject.length === 0) {
    return undefined;
  }
  const link = MailItemSchema.shape.url.safeParse(value["display_url"]).data;
  const url = link !== undefined && redactSecrets(link) === link ? link : undefined;
  return MailItemSchema.safeParse({
    id: header(value["messageId"], value["id"]),
    threadId: header(value["threadId"]),
    from,
    ...(to.length === 0 ? {} : { to }),
    subject,
    ...(dateIso === undefined ? {} : { dateIso }),
    unread: labels.includes("UNREAD"),
    labels: labels.slice(0, MAX_LABELS).map((label) => header(label)),
    text: firstText(value["messageText"], value["text"], preview["body"], value["snippet"]),
    ...(files.length === 0 ? {} : { attachments: files.slice(0, MAX_ATTACHMENTS) }),
    ...(url === undefined ? {} : { url })
  }).data;
}

function readPage(value: unknown, depth = 0): MailPage | undefined {
  if (!isJsonObject(value) || depth > MAX_UNWRAP_DEPTH || isFailure(value)) {
    return undefined;
  }
  if (isJsonObject(value["data"])) {
    return readPage(value["data"], depth + 1);
  }
  const source = Array.isArray(value["messages"]) ? value["messages"] : [value];
  const listed = source.slice(0, MAX_MESSAGES);
  const messages = listed.map(toMailItem).filter((item) => item !== undefined);
  return messages.length === listed.length
    ? { messages, total: source.length, nextPage: header(value["nextPageToken"]) || undefined }
    : undefined;
}

function readPages(value: unknown): readonly (MailPage | undefined)[] {
  if (isJsonObject(value) && isFailure(value)) {
    return [undefined];
  }
  const data = isJsonObject(value) && isJsonObject(value["data"]) ? value["data"] : undefined;
  const results: unknown = data?.["results"];
  return Array.isArray(results)
    ? results.map((entry: unknown) => (isJsonObject(entry) && !isFailure(entry) ? readPage(entry["response"]) : undefined))
    : [readPage(value)];
}

function cutText(item: MailItem, limit: number): MailItem {
  return item.text.length <= limit
    ? item
    : { ...item, text: limit === 0 ? "" : cutChars(item.text, limit), isTextCut: true };
}

/**
 * Rewrites the raw result of a Gmail read as a scrubbed `MailResult` of at most
 * `MAX_SHELL_EXCERPT_BYTES`. It shortens the texts first and then drops messages from the end, so the
 * JSON always stays whole. Returns undefined unless every part of the result is Gmail messages.
 */
export function describeMailResult(output: string): string | undefined {
  const parts = readPages(parseJson(output));
  const pages = parts.filter((page) => page !== undefined);
  if (pages.length === 0 || pages.length !== parts.length) {
    return undefined;
  }
  const all = pages.flatMap(({ messages }) => messages).slice(0, MAX_MESSAGES);
  const total = pages.reduce((sum, page) => sum + page.total, 0);
  const nextPage = pages.length === 1 ? pages[0]?.nextPage : undefined;
  const render = (messages: readonly MailItem[]): string =>
    JSON.stringify({
      kind: "mail",
      app: "gmail",
      messages: [...messages],
      omitted: total - messages.length,
      ...(nextPage === undefined ? {} : { nextPage })
    } satisfies MailResult);

  for (const limit of TEXT_LIMITS) {
    const text = render(all.map((item) => cutText(item, limit)));
    if (Buffer.byteLength(text, "utf8") <= MAX_SHELL_EXCERPT_BYTES) {
      return text;
    }
  }
  const bare = all.map((item) => cutText(item, 0));
  const { count, text } = fitCount(bare.length, MAX_SHELL_EXCERPT_BYTES, (size) =>
    render(bare.slice(0, size))
  );
  return count === 0 ? undefined : text;
}
