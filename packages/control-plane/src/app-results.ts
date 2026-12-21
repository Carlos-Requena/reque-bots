import {
  APP_CATALOG,
  findToolApp,
  isAppLink,
  MAX_SHELL_EXCERPT_BYTES,
  type AppItem,
  type AppResult,
  type KnownAppId
} from "@requena-bots/shared";
import { COMPOSIO_EXECUTE_TOOL, isReadSlug, readComposioSlugs } from "./composio.js";
import { isJsonObject } from "./google-oauth.js";
import { describeMailResult, isFailure } from "./mail-results.js";
import { isSecretKey, REDACTED, redactSecrets } from "./observability.js";
import { cutChars, fitCount } from "./text.js";

type JsonObject = Readonly<Record<string, unknown>>;

interface AppCall {
  readonly serverId: string;
  readonly toolName: string;
  readonly arguments: JsonObject;
}

interface AppTarget {
  readonly app: string;
  readonly appName: string;
  readonly isChange: boolean;
}

interface AppPage {
  readonly items: readonly AppItem[];
  readonly total: number;
  readonly nextPage: string | undefined;
}

const DIRECT_SERVERS: Readonly<Record<string, KnownAppId>> = {
  "google-direct-gmail": "gmail",
  "google-direct-calendar": "google_calendar",
  "google-direct-drive": "google_drive"
};

const WRAPPERS = ["data", "response_data", "result", "response"];
const LISTS = ["items", "events", "results", "value"];
const LOOSE_LISTS = [
  "messages", "matches", "files", "documents", "entries", "records", "tasks", "pages", "issues",
  "pull_requests", "repositories", "commits", "workflow_runs", "channels", "spreadsheets", "folders"
];
const TITLES = [
  "title", "subject", "full_name", "display_title", "name", "summary", "filename", "real_name",
  "properties.title", "commit.message", "text", "content", "message"
];
const STATUSES = ["state", "status", "conclusion", "status.name"];
const PEOPLE = [
  "from.emailAddress.name", "from.emailAddress.address", "assignee.name", "assignee.login",
  "username", "author.username", "user.login", "author.login", "user.name", "user",
  "commit.author.name", "owner.login", "organizer.displayName", "organizer.email",
  "owners.0.displayName", "owners.0.emailAddress", "lastModifiedBy.user.displayName"
];
const DATES = [
  "start.dateTime", "start.date", "due_on", "receivedDateTime", "updated_at", "modifiedTime",
  "server_modified", "lastModifiedDateTime", "last_edited_time", "modified_at", "timestamp", "ts",
  "commit.author.date", "created_at", "createdTime", "created_time"
];
const TEXTS = ["body", "body.content", "bodyPreview", "description", "notes", "text", "content", "snippet"];
const LINKS = [
  "html_url", "webViewLink", "web_view_link", "htmlLink", "permalink", "permalink_url", "webUrl",
  "webLink", "display_url", "url"
];
const NEXT_PAGES = ["nextPageToken", "next_page_token", "next_cursor", "response_metadata.next_cursor"];
const NOISE_RE = /url|link|node_id|etag|avatar|gravatar|icon|^(?:kind|object|type|blocks)$/i;

const MAX_TITLE_CHARS = 200;
const MAX_VALUE_CHARS = 160;
const MAX_FIELDS = 14;
const MAX_FIELD_DEPTH = 2;
const MAX_UNWRAP_DEPTH = 6;
const MAX_ITEMS = 200;
const SIZES = [
  { text: 5000, fields: MAX_FIELDS },
  { text: 1000, fields: MAX_FIELDS },
  { text: 400, fields: 10 },
  { text: 200, fields: 8 },
  { text: 100, fields: 5 },
  { text: 0, fields: 3 },
  { text: 0, fields: 0 }
];
type Size = (typeof SIZES)[number];

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function at(source: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (Array.isArray(value)) {
      return value[Number(key)] as unknown;
    }
    return isJsonObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  }, source);
}

function toText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return redactSecrets(String(value)).trim();
  }
  return Array.isArray(value)
    ? value.map((part) => toText(at(part, "plain_text"))).join("").trim()
    : "";
}

function firstText(source: JsonObject, paths: readonly string[]): string {
  for (const path of paths) {
    const text = toText(at(source, path));
    if (text.length > 0) {
      return text;
    }
  }
  return "";
}

function toDate(value: unknown): string | undefined {
  const text = typeof value === "string" ? value : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return Number.isNaN(Date.parse(text)) ? undefined : text;
  }
  const isInstant = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text);
  const isEpoch = /^\d{10}(?:\.\d+)?$/.test(text);
  const date = new Date(isInstant ? text : isEpoch ? Number(text) * 1000 : Number.NaN);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function limitFields(
  fields: AppItem["fields"],
  max: number
): Pick<AppItem, "fields"> & { areFieldsCut?: true } {
  return { fields: fields.slice(0, max), ...(fields.length > max ? { areFieldsCut: true } : {}) };
}

function notionTitle(source: JsonObject): string {
  const properties = source["properties"];
  const title = isJsonObject(properties)
    ? Object.entries(properties).find(
        ([key, property]) => at(property, "type") === "title" && !isSecretKey(key)
      )?.[1]
    : undefined;
  return toText(at(title, "title"));
}

function recordTitle(source: JsonObject): string {
  const fields = source["fields"];
  return isJsonObject(fields)
    ? (Object.entries(fields)
        .filter(([key, value]) => typeof value === "string" && !isSecretKey(key))
        .map(([, value]) => toText(value))
        .find((text) => text.length > 0) ?? "")
    : "";
}

function listFields(source: JsonObject, depth = 1, prefix = ""): AppItem["fields"] {
  return Object.entries(source).flatMap(([key, value]) => {
    if (NOISE_RE.test(key) || isSecretKey(key)) {
      return [];
    }
    const path = prefix + key;
    if (isJsonObject(value)) {
      return depth < MAX_FIELD_DEPTH ? listFields(value, depth + 1, `${path}.`) : [];
    }
    const text = Array.isArray(value)
      ? value
          .map((part: unknown) => toText(part) || toText(at(part, "name")) || toText(at(part, "login")))
          .filter((part) => part.length > 0)
          .join(", ")
      : toText(value);
    return text.length === 0
      ? []
      : [{ key: cutChars(redactSecrets(path), 80), value: cutChars(text, MAX_VALUE_CHARS) }];
  });
}

function toItem(app: string, source: JsonObject): AppItem | undefined {
  if (isFailure(source)) {
    return undefined;
  }
  const heading = notionTitle(source) || firstText(source, TITLES) || recordTitle(source);
  const title = cutChars(heading.split("\n")[0] ?? "", MAX_TITLE_CHARS);
  if (title.length === 0) {
    return undefined;
  }
  const id = firstText(source, ["id", "gid", "sha", "ts", "spreadsheetId", "documentId"]);
  const isDone = source["completed"];
  const status =
    typeof isDone === "boolean" ? (isDone ? "completed" : "open") : firstText(source, STATUSES);
  const person = firstText(source, PEOPLE);
  const date = DATES.map((path) => toDate(at(source, path))).find((value) => value !== undefined);
  const text = [heading === title ? "" : heading, firstText(source, TEXTS)].find(
    (candidate) => candidate.length > 0 && candidate !== title
  );
  const url = LINKS.map((path) => at(source, path)).find(
    (link): link is string =>
      typeof link === "string" && isAppLink(app, link) && redactSecrets(link) === link
  );
  const shown = new Set([title, id, text]);
  return {
    ...(id.length === 0 ? {} : { id: cutChars(id, MAX_TITLE_CHARS) }),
    title,
    ...(status.length === 0 ? {} : { status: cutChars(status, 60) }),
    ...(person.length === 0 ? {} : { person: cutChars(person, 120) }),
    ...(date === undefined ? {} : { date }),
    ...(text === undefined ? {} : { text }),
    ...limitFields(listFields(source).filter(({ value }) => !shown.has(value)), MAX_FIELDS),
    ...(url === undefined ? {} : { url })
  };
}

function toRows(values: readonly unknown[]): AppPage | undefined {
  const [header, ...others] = values
    .filter(Array.isArray)
    .filter((row) => row.some((cell) => toText(cell).length > 0));
  if (header === undefined) {
    return undefined;
  }
  const names = header.map(toText);
  const rows = others.length === 0 ? [header] : others;
  const items = rows.slice(0, MAX_ITEMS).flatMap((row) => {
    const cells = row
      .map((cell, index) => {
        const name = names[index] || `Column ${index + 1}`;
        return { name, isSecret: isSecretKey(name), value: toText(cell) };
      })
      .filter(({ value }) => value.length > 0);
    const title = cells.find(({ isSecret }) => !isSecret)?.value ?? "Row";
    const fields = cells.map(({ name, isSecret, value }) => ({
      key: cutChars(name, 80),
      value: isSecret ? REDACTED : cutChars(value, MAX_VALUE_CHARS)
    }));
    return cells.length === 0
      ? []
      : [{ title: cutChars(title, MAX_TITLE_CHARS), ...limitFields(fields, MAX_FIELDS) }];
  });
  return {
    items,
    total: items.length + Math.max(0, rows.length - MAX_ITEMS),
    nextPage: undefined
  };
}

function toPage(app: string, list: readonly unknown[], nextPage?: string): AppPage | undefined {
  const listed = list.slice(0, MAX_ITEMS);
  const items = listed
    .map((entry) => (isJsonObject(entry) ? toItem(app, entry) : undefined))
    .filter((item) => item !== undefined);
  return items.length === listed.length ? { items, total: list.length, nextPage } : undefined;
}

function readPage(app: string, value: unknown, depth = 0): AppPage | undefined {
  if (Array.isArray(value)) {
    return toPage(app, value);
  }
  if (!isJsonObject(value) || depth > MAX_UNWRAP_DEPTH || isFailure(value)) {
    return undefined;
  }
  const nextPage = firstText(value, NEXT_PAGES) || undefined;
  const ranges = Array.isArray(value["valueRanges"]) ? value["valueRanges"] : [value];
  const rows = ranges.map((range) => at(range, "values")).filter(Array.isArray).map(toRows);
  if (rows.length > 0) {
    const known = rows.filter((page) => page !== undefined);
    return known.length !== rows.length
      ? undefined
      : {
          items: known.flatMap(({ items }) => items),
          total: known.reduce((sum, page) => sum + page.total, 0),
          nextPage
        };
  }
  const listOf = (keys: readonly string[]): unknown[] | undefined =>
    keys.map((key) => value[key]).find(Array.isArray);
  const single = toItem(app, value);
  const list =
    listOf(LISTS) ?? (single !== undefined && single.id !== undefined ? undefined : listOf(LOOSE_LISTS));
  if (list !== undefined) {
    return toPage(app, list, nextPage);
  }
  const inner = [...WRAPPERS, ...LOOSE_LISTS].map((key) => value[key]).find(
    (child) => isJsonObject(child) || Array.isArray(child)
  );
  if (inner !== undefined && single?.id === undefined) {
    const page = readPage(app, inner, depth + 1);
    return page === undefined ? undefined : { ...page, nextPage: page.nextPage ?? nextPage };
  }
  return single === undefined ? undefined : { items: [single], total: 1, nextPage };
}

function shrink(item: AppItem, size: Size): AppItem {
  const { text, ...rest } = item;
  const isCut = text !== undefined && text.length > size.text;
  return {
    ...rest,
    ...(text === undefined || size.text === 0 ? {} : { text: cutChars(text, size.text) }),
    ...(isCut ? { isTextCut: true } : {}),
    ...limitFields(item.fields, size.fields),
    ...(item.areFieldsCut ? { areFieldsCut: true } : {})
  };
}

function nameToolkit(toolkit: string): AppTarget | undefined {
  const app = toolkit.toLowerCase();
  return /^[a-z][a-z0-9]{0,39}$/.test(app)
    ? { app, appName: app.replace(/^./, (first) => first.toUpperCase()), isChange: true }
    : undefined;
}

function findTarget({ serverId, toolName, arguments: args }: AppCall): AppTarget | undefined {
  const direct = Object.hasOwn(DIRECT_SERVERS, serverId) ? DIRECT_SERVERS[serverId] : undefined;
  if (direct !== undefined) {
    return { app: direct, appName: APP_CATALOG[direct].name, isChange: false };
  }
  const slugs = toolName === COMPOSIO_EXECUTE_TOOL ? readComposioSlugs(args) : [toolName];
  const targets = (slugs ?? []).map((slug) => {
    const app = findToolApp(slug);
    return app !== undefined
      ? { app, appName: APP_CATALOG[app].name, isChange: !isReadSlug(slug) }
      : toolName === COMPOSIO_EXECUTE_TOOL
        ? nameToolkit(slug.split("_")[0] ?? "")
        : undefined;
  });
  const [first] = targets;
  return first !== undefined && targets.every((target) => target?.app === first.app)
    ? { ...first, isChange: targets.some((target) => target?.isChange) }
    : undefined;
}

/** The app that a call uses, such as `Gmail`, for the status line before it runs. */
export function nameCallApp(call: AppCall): string | undefined {
  return (
    findTarget(call)?.appName ?? (call.toolName.startsWith("COMPOSIO_") ? "Composio" : undefined)
  );
}

function readPages(app: string, output: unknown): readonly (AppPage | undefined)[] {
  if (isJsonObject(output) && isFailure(output)) {
    return [undefined];
  }
  const results = at(output, "data.results");
  const isExecution =
    Array.isArray(results) &&
    results.length > 0 &&
    results.every((entry) => isJsonObject(entry) && isJsonObject(entry["response"]));
  return isExecution
    ? results.map((entry) =>
        isJsonObject(entry) && !isFailure(entry) ? readPage(app, entry["response"]) : undefined
      )
    : [readPage(app, output)];
}

/**
 * Rewrites the raw result of an app call as a scrubbed `MailResult` or `AppResult` of at most
 * `MAX_SHELL_EXCERPT_BYTES`. It cuts texts and fields first and then drops items from the end, so
 * the JSON always stays whole. Returns undefined unless every part of the result belongs to one app
 * and each of its items has a title.
 */
export function describeAppResult(call: AppCall, output: string): string | undefined {
  const target = findTarget(call);
  if (target === undefined) {
    return undefined;
  }
  if (target.app === "gmail" && !target.isChange) {
    const mail = describeMailResult(output);
    if (mail !== undefined) {
      return mail;
    }
  }
  const parts = readPages(target.app, parseJson(output));
  const pages = parts.filter((page) => page !== undefined);
  if (pages.length !== parts.length) {
    return undefined;
  }
  const all = pages.flatMap(({ items }) => items).slice(0, MAX_ITEMS);
  const total = pages.reduce((sum, page) => sum + page.total, 0);
  const nextPage = pages.length === 1 ? pages[0]?.nextPage : undefined;
  const render = (items: readonly AppItem[]): string =>
    JSON.stringify({
      kind: "app",
      ...target,
      items: [...items],
      omitted: total - items.length,
      ...(nextPage === undefined ? {} : { nextPage: cutChars(nextPage, 1000) })
    } satisfies AppResult);

  for (const size of SIZES) {
    const text = render(all.map((item) => shrink(item, size)));
    if (Buffer.byteLength(text, "utf8") <= MAX_SHELL_EXCERPT_BYTES) {
      return text;
    }
  }
  const bare = all.map((item) => shrink(item, { text: 0, fields: 0 }));
  const { count, text } = fitCount(bare.length, MAX_SHELL_EXCERPT_BYTES, (size) =>
    render(bare.slice(0, size))
  );
  return count === 0 ? undefined : text;
}
