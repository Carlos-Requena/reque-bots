import {
  GoogleToolArgumentSchemas,
  type GoogleToolName,
  type McpServerRecord
} from "@requena-bots/shared";
import { ControlPlaneError, parseInput } from "./errors.js";
import type { GoogleConnector } from "./google-connector.js";
import { isJsonObject } from "./google-oauth.js";
import { GOOGLE_SERVICES, readGoogleGrantRef } from "./google-services.js";
import type {
  McpListToolsRequest,
  McpListToolsResponse,
  McpTransport,
  McpTransportRequest
} from "./mcp-transport.js";

type JsonObject = Readonly<Record<string, unknown>>;
type QueryFields = Readonly<Record<string, string | number | boolean | undefined>>;
type Fetch = (path: string, query: URLSearchParams) => Promise<JsonObject>;
type GoogleTool = (args: JsonObject, fetch: Fetch) => Promise<JsonObject>;

const MAX_BODY_CHARS = 20_000;
const MAX_MIME_DEPTH = 10;
const MESSAGE_HEADERS = ["From", "To", "Subject", "Date"];

function toQuery(fields: QueryFields): URLSearchParams {
  return new URLSearchParams(
    Object.entries(fields).flatMap(([name, value]): [string, string][] =>
      value === undefined ? [] : [[name, String(value)]]
    )
  );
}

function objects(value: unknown): readonly JsonObject[] {
  return Array.isArray(value) ? value.filter(isJsonObject) : [];
}

function pick(source: JsonObject, fields: readonly string[]): JsonObject {
  return Object.fromEntries(
    fields.flatMap((field) => (source[field] === undefined ? [] : [[field, source[field]]]))
  );
}

function describeMessage(message: JsonObject): JsonObject {
  const payload = isJsonObject(message["payload"]) ? message["payload"] : {};
  const headers = objects(payload["headers"]).flatMap(({ name, value }) => {
    const known = MESSAGE_HEADERS.find(
      (header) => typeof name === "string" && header.toLowerCase() === name.toLowerCase()
    );
    return known === undefined ? [] : [[known.toLowerCase(), value]];
  });
  return {
    ...pick(message, ["id", "threadId", "labelIds", "snippet"]),
    ...(Object.fromEntries(headers) as JsonObject)
  };
}

function readPlainText(part: JsonObject, depth = 0): string {
  const body = isJsonObject(part["body"]) ? part["body"] : {};
  if (part["mimeType"] === "text/plain" && typeof body["data"] === "string") {
    return Buffer.from(body["data"], "base64url").toString("utf8");
  }
  return depth >= MAX_MIME_DEPTH
    ? ""
    : objects(part["parts"])
        .map((child) => readPlainText(child, depth + 1))
        .filter((text) => text.length > 0)
        .join("\n");
}

async function listMessages(
  { maxResults, pageToken, query }: QueryFields,
  fetch: Fetch
): Promise<JsonObject> {
  const list = await fetch(
    "",
    toQuery({ maxResults, pageToken, q: query, fields: "messages/id,nextPageToken" })
  );
  const metadata = toQuery({
    format: "metadata",
    fields: "id,threadId,labelIds,snippet,payload/headers"
  });
  for (const header of MESSAGE_HEADERS) {
    metadata.append("metadataHeaders", header);
  }
  const ids = objects(list["messages"]).flatMap(({ id }) => (typeof id === "string" ? [id] : []));
  const messages = await Promise.all(
    ids.map(async (id) => describeMessage(await fetch(`/${encodeURIComponent(id)}`, metadata)))
  );
  return { messages, ...pick(list, ["nextPageToken"]) };
}

async function getMessage(messageId: string, fetch: Fetch): Promise<JsonObject> {
  const message = await fetch(`/${messageId}`, toQuery({ format: "full" }));
  const text = isJsonObject(message["payload"]) ? readPlainText(message["payload"]) : "";
  return {
    ...describeMessage(message),
    text: text.slice(0, MAX_BODY_CHARS),
    ...(text.length > MAX_BODY_CHARS ? { isTruncated: true } : {}),
    ...(text.length === 0 ? { note: "This message has no plain-text body. See the snippet." } : {})
  };
}

async function listEvents(
  { timeMin, timeMax, query, ...page }: QueryFields,
  fetch: Fetch
): Promise<JsonObject> {
  const list = await fetch(
    "",
    toQuery({
      ...page,
      timeMin: timeMin ?? (timeMax === undefined ? new Date().toISOString() : undefined),
      timeMax,
      q: query,
      singleEvents: true,
      orderBy: "startTime",
      fields:
        "nextPageToken,timeZone,items(id,status,summary,description,location,start,end,organizer/email,attendees(email,responseStatus),htmlLink)"
    })
  );
  return { events: objects(list["items"]), ...pick(list, ["timeZone", "nextPageToken"]) };
}

async function listFiles(
  { maxResults, pageToken, name }: QueryFields,
  fetch: Fetch
): Promise<JsonObject> {
  const escaped = String(name ?? "").replace(/[\\']/g, "\\$&");
  const list = await fetch(
    "",
    toQuery({
      pageSize: maxResults,
      pageToken,
      q: `${name === undefined ? "" : `name contains '${escaped}' and `}trashed = false`,
      orderBy: "modifiedTime desc",
      fields: "nextPageToken,files(id,name,mimeType,modifiedTime,size,owners/emailAddress,webViewLink)"
    })
  );
  return { files: objects(list["files"]), ...pick(list, ["nextPageToken"]) };
}

const GOOGLE_TOOLS: Readonly<Record<GoogleToolName, GoogleTool>> = {
  gmail_list_messages: (args, fetch) =>
    listMessages(parseInput(GoogleToolArgumentSchemas.gmail_list_messages, args), fetch),
  gmail_search_messages: (args, fetch) =>
    listMessages(parseInput(GoogleToolArgumentSchemas.gmail_search_messages, args), fetch),
  gmail_get_message: (args, fetch) =>
    getMessage(parseInput(GoogleToolArgumentSchemas.gmail_get_message, args).messageId, fetch),
  calendar_list_events: (args, fetch) =>
    listEvents(parseInput(GoogleToolArgumentSchemas.calendar_list_events, args), fetch),
  calendar_search_events: (args, fetch) =>
    listEvents(parseInput(GoogleToolArgumentSchemas.calendar_search_events, args), fetch),
  drive_list_files: (args, fetch) =>
    listFiles(parseInput(GoogleToolArgumentSchemas.drive_list_files, args), fetch),
  drive_search_files: (args, fetch) =>
    listFiles(parseInput(GoogleToolArgumentSchemas.drive_search_files, args), fetch)
};

function findTool(server: McpServerRecord, name: string): GoogleTool | undefined {
  const service = readGoogleGrantRef(server)?.service;
  const isOffered =
    service !== undefined && GOOGLE_SERVICES[service].tools.some((tool) => tool.name === name);
  return isOffered ? GOOGLE_TOOLS[name as GoogleToolName] : undefined;
}

/**
 * Serves the built-in Google servers inside the daemon and hands every other server to `remote`.
 * The gateway has governed the call before it arrives here. A Google call reads only the fixed API
 * of its service, and its arguments never choose a host or a path beyond one validated message id.
 */
export class GoogleMcpTransport implements McpTransport {
  constructor(
    private readonly google: Pick<GoogleConnector, "fetchJson">,
    private readonly remote: McpTransport
  ) {}

  async callTool(request: McpTransportRequest): Promise<JsonObject> {
    const { server, toolName, signal } = request;
    const grant = readGoogleGrantRef(server);
    if (grant === undefined) {
      return this.remote.callTool(request);
    }
    const tool = findTool(server, toolName);
    if (tool === undefined) {
      throw new ControlPlaneError("not_found", `Unknown Google tool: ${toolName}`);
    }
    const result = await tool(request.arguments, (path, query) =>
      this.google.fetchJson(grant, path, query, signal)
    );
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }

  async listTools(request: McpListToolsRequest): Promise<McpListToolsResponse> {
    const grant = readGoogleGrantRef(request.server);
    if (grant !== undefined) {
      return { tools: GOOGLE_SERVICES[grant.service].tools };
    }
    if (this.remote.listTools === undefined) {
      throw new ControlPlaneError(
        "invalid",
        "This MCP transport does not support dynamic tool discovery."
      );
    }
    return this.remote.listTools(request);
  }
}
