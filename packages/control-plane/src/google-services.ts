import {
  McpToolDescriptorSchema,
  type CreateMcpServerRequest,
  type GoogleService,
  type GoogleToolName,
  type McpServerRecord,
  type McpToolDescriptor
} from "@requena-bots/shared";

export interface GoogleServiceDefinition {
  readonly serverId: string;
  readonly name: string;
  readonly apiName: string;
  readonly scope: string;
  readonly host: string;
  readonly endpoint: string;
  readonly tools: readonly McpToolDescriptor[];
}

/** One service of one exact Google connection. */
export interface GoogleGrantRef {
  readonly service: GoogleService;
  readonly connectionId: string;
}

const CONNECTION_PARAM = "?connection=";
const GMAIL_HOST = "gmail.googleapis.com";
const GOOGLE_APIS_HOST = "www.googleapis.com";

function readTool(name: GoogleToolName, description: string): McpToolDescriptor {
  return McpToolDescriptorSchema.parse({ name, description, readOnlyHint: true });
}

/** The only Google APIs that ever receive an access token, each with its narrowest usable scope. */
export const GOOGLE_SERVICES: Readonly<Record<GoogleService, GoogleServiceDefinition>> = {
  gmail: {
    serverId: "google-direct-gmail",
    name: "Gmail",
    apiName: "Gmail API",
    scope: "https://www.googleapis.com/auth/gmail.readonly",
    host: GMAIL_HOST,
    endpoint: `https://${GMAIL_HOST}/gmail/v1/users/me/messages`,
    tools: [
      readTool("gmail_list_messages", "List recent Gmail messages. Arguments: maxResults?, pageToken?"),
      readTool(
        "gmail_search_messages",
        "Search Gmail. Arguments: query (Gmail search syntax), maxResults?, pageToken?"
      ),
      readTool("gmail_get_message", "Read the text of one Gmail message. Arguments: messageId")
    ]
  },
  calendar: {
    serverId: "google-direct-calendar",
    name: "Google Calendar",
    apiName: "Google Calendar API",
    scope: "https://www.googleapis.com/auth/calendar.events.readonly",
    host: GOOGLE_APIS_HOST,
    endpoint: `https://${GOOGLE_APIS_HOST}/calendar/v3/calendars/primary/events`,
    tools: [
      readTool(
        "calendar_list_events",
        "List upcoming events. Arguments: timeMin?, timeMax? (RFC 3339 with offset), maxResults?, pageToken?"
      ),
      readTool(
        "calendar_search_events",
        "Search events. Arguments: query, timeMin?, timeMax? (RFC 3339 with offset), maxResults?, pageToken?"
      )
    ]
  },
  drive: {
    serverId: "google-direct-drive",
    name: "Google Drive",
    apiName: "Google Drive API",
    scope: "https://www.googleapis.com/auth/drive.metadata.readonly",
    host: GOOGLE_APIS_HOST,
    endpoint: `https://${GOOGLE_APIS_HOST}/drive/v3/files`,
    tools: [
      readTool(
        "drive_list_files",
        "List recently modified Drive files, metadata only. Arguments: maxResults?, pageToken?"
      ),
      readTool(
        "drive_search_files",
        "Find Drive files by name, metadata only. Arguments: name, maxResults?, pageToken?"
      )
    ]
  }
};

export const GOOGLE_SERVICE_IDS = Object.keys(GOOGLE_SERVICES) as readonly GoogleService[];

export function isGoogleServerId(serverId: string | undefined): boolean {
  return GOOGLE_SERVICE_IDS.some((service) => GOOGLE_SERVICES[service].serverId === serverId);
}

/**
 * Reads which grant a built-in server record stands for. A record of the user is never one, even if
 * it copies the id or the endpoint, so it never reaches the Google adapter.
 */
export function readGoogleGrantRef(
  server: Pick<McpServerRecord, "id" | "endpointUrl" | "transport">
): GoogleGrantRef | undefined {
  const service = GOOGLE_SERVICE_IDS.find((id) => GOOGLE_SERVICES[id].serverId === server.id);
  if (service === undefined || server.transport !== "streamable_http") {
    return undefined;
  }
  const prefix = GOOGLE_SERVICES[service].endpoint + CONNECTION_PARAM;
  return server.endpointUrl?.startsWith(prefix) === true
    ? { service, connectionId: server.endpointUrl.slice(prefix.length) }
    : undefined;
}

/**
 * Describes the built-in server of a grant. Its endpoint names the connection, so an approval or a
 * standing rule for one Google account never covers the next one. The name never leaves the daemon.
 */
export function describeGoogleServer({
  service,
  connectionId
}: GoogleGrantRef): CreateMcpServerRequest {
  const { serverId, name, host, endpoint, tools } = GOOGLE_SERVICES[service];
  return {
    id: serverId,
    name: `${name} (read-only)`,
    transport: "streamable_http",
    endpointUrl: endpoint + CONNECTION_PARAM + connectionId,
    networkPolicy: "allowlist",
    allowedHosts: [host],
    enabled: true,
    tools: [...tools]
  };
}
