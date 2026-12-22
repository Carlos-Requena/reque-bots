import {
  APP_CATALOG,
  classifyMcpTool,
  findToolApp,
  type KnownAppId,
  type McpServerRecord,
  type McpToolClass,
  type McpToolDescriptor
} from "@requena-bots/shared";
import { isJsonObject } from "./google-oauth.js";

export const COMPOSIO_EXECUTE_TOOL = "COMPOSIO_MULTI_EXECUTE_TOOL";
const COMPOSIO_ORIGIN = "https://connect.composio.dev";
const SLUG_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const READ_RE = /^(?:FETCH|LIST|GET|SEARCH|FIND|QUERY|READ|RETRIEVE|EVENTS_LIST|BATCH_GET)(?:_|$)/;
const READ_WORDS: ReadonlySet<string> = new Set(
  [
    "A ALL AN AND BY FOR FROM ID IDS IN OF ON THE TO WITH",
    "FETCH LIST GET SEARCH FIND QUERY READ RETRIEVE BATCH",
    "AIRTABLE ASANA DISCORD DROPBOX GITHUB GMAIL GOOGLE NOTION ONEDRIVE OUTLOOK SLACK",
    "DRAFT DRAFTS EMAIL EMAILS LABEL LABELS MAIL MESSAGE MESSAGES PROFILE THREAD THREADS",
    "BUSY CALENDAR CALENDARS EVENT EVENTS FREE INSTANCES SLOTS",
    "CHILDREN CONTENT CONTENTS DOCUMENT DOCUMENTS DRIVE DRIVES FILE FILES FOLDER FOLDERS ITEM ITEMS METADATA PLAINTEXT RECENT ROOT TEXT",
    "BASE BASES COLUMN COLUMNS INFO NAMES RANGE RANGES RECORD RECORDS ROW ROWS SCHEMA SHEET SHEETS SPREADSHEET SPREADSHEETS TABLE TABLES VALUE VALUES",
    "BRANCH BRANCHES CHECK CODE COMMENT COMMENTS COMMIT COMMITS CONTRIBUTORS ISSUE ISSUES JOBS LATEST MILESTONES NOTIFICATIONS ORGANIZATION ORGANIZATIONS PULL README RELEASE RELEASES REPO REPOS REPOSITORIES REPOSITORY REQUEST REQUESTS REVIEWS RUNS STATUS TAG TAGS WORKFLOW WORKFLOWS",
    "AUTHENTICATED CHANNEL CHANNELS CONVERSATION CONVERSATIONS GUILD GUILDS HISTORY MEMBERS REPLIES TEAM USER USERS",
    "BLOCK BLOCKS DATABASE DATABASES PAGE PAGES PROJECT PROJECTS PROPERTY SECTION SECTIONS STORIES SUBTASKS TASK TASKS WORKSPACE WORKSPACES"
  ].flatMap((words) => words.split(" "))
);

const hasOnlyKeys = (value: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

function isPlainExecution(args: Readonly<Record<string, unknown>>): boolean {
  const { tools, sync_response_to_workbench: isSynced = false } = args;
  return (
    isSynced === false &&
    hasOnlyKeys(args, ["tools", "sync_response_to_workbench"]) &&
    Array.isArray(tools) &&
    tools.every(
      (tool: unknown) =>
        isJsonObject(tool) &&
        hasOnlyKeys(tool, ["tool_slug", "arguments"]) &&
        (tool["arguments"] === undefined || isJsonObject(tool["arguments"]))
    )
  );
}

/** The app tools that a `COMPOSIO_MULTI_EXECUTE_TOOL` call runs, or undefined if any is unreadable. */
export function readComposioSlugs(
  args: Readonly<Record<string, unknown>>
): readonly string[] | undefined {
  const { tools } = args;
  if (!Array.isArray(tools) || tools.length === 0) {
    return undefined;
  }
  const slugs = tools.flatMap((tool: unknown) =>
    isJsonObject(tool) && typeof tool["tool_slug"] === "string" && SLUG_RE.test(tool["tool_slug"])
      ? [tool["tool_slug"]]
      : []
  );
  return slugs.length === tools.length ? slugs : undefined;
}

/**
 * Tells whether an app tool only reads, from its name alone: it belongs to an app of the catalog,
 * starts with a reading verb, and holds only words known to be harmless. An unknown word, such as
 * `WEBHOOK` or `TEMPORARY`, means that the owner is asked. Tools of other apps never count, because reading an address that a hostile message chose could leak data.
 */
export function isReadSlug(slug: string): boolean {
  const app = findToolApp(slug);
  const toolkit =
    app === undefined
      ? undefined
      : APP_CATALOG[app].toolkits.find((prefix) => slug.startsWith(`${prefix}_`));
  if (toolkit === undefined || !SLUG_RE.test(slug)) {
    return false;
  }
  let action = slug.slice(toolkit.length + 1);
  if (action.startsWith(`${toolkit}_`)) {
    action = action.slice(toolkit.length + 1);
  }
  return READ_RE.test(action) && action.split("_").every((word) => READ_WORDS.has(word));
}

export function isComposioServer({ transport, endpointUrl }: McpServerRecord): boolean {
  return (
    transport === "streamable_http" &&
    endpointUrl !== undefined &&
    URL.canParse(endpointUrl) &&
    `${COMPOSIO_ORIGIN}${new URL(endpointUrl).pathname}` === endpointUrl
  );
}

/**
 * Tells whether a call is a Composio execution that only reads: every app tool in it is a read, and the
 * call holds nothing else, such as a workbench copy, a memory, a session, or another account.
 */
export function isComposioRead(
  server: McpServerRecord,
  tool: McpToolDescriptor,
  args: Readonly<Record<string, unknown>>
): boolean {
  return (
    tool.name === COMPOSIO_EXECUTE_TOOL &&
    isComposioServer(server) &&
    isPlainExecution(args) &&
    (readComposioSlugs(args)?.every(isReadSlug) ?? false)
  );
}

/**
 * Classifies one call. A Composio execution that only reads is a read. Everything else keeps the class
 * that the owner registered.
 */
export function classifyMcpCall(
  server: McpServerRecord,
  tool: McpToolDescriptor,
  args: Readonly<Record<string, unknown>>
): McpToolClass {
  return isComposioRead(server, tool, args) ? "read" : classifyMcpTool(tool);
}

/**
 * What a bot must know to reach the owner's apps through Composio without being told to. With
 * `onlyApps`, the bot works without the owner and reads only those apps.
 */
export function describeComposio(
  servers: readonly McpServerRecord[],
  onlyApps?: readonly KnownAppId[]
): readonly string[] {
  const server = servers.find(
    (candidate) =>
      isComposioServer(candidate) && candidate.tools.some(({ name }) => name === COMPOSIO_EXECUTE_TOOL)
  );
  if (server === undefined) {
    return [];
  }
  const example = JSON.stringify({
    kind: "mcp",
    serverId: server.id,
    toolName: COMPOSIO_EXECUTE_TOOL,
    arguments: { tools: [{ tool_slug: "<APP_TOOL>", arguments: {} }] }
  });
  if (onlyApps !== undefined) {
    return [
      `Read ${onlyApps.map((app) => APP_CATALOG[app].name).join(", ")} through Composio with ${example}. Send no other keys. An app tool that sends or changes something does not run now: it waits for the owner in Today. Find an unknown tool with COMPOSIO_SEARCH_TOOLS, and skip that step when this conversation already shows the tool and its arguments. Put reads of the same app in one call, and ask for only the items and fields you need.`
    ];
  }
  return [
    `Composio (server '${server.id}') is the default way to reach the owner's apps: mail, calendar, files, code, chats, notes, sheets, and any other connected app. When a request needs one of them, use it right away, without asking which tool to use and without waiting to hear its name. Prefer it over your own connectors.`,
    `Run app tools with ${example}. Send no other keys, or the call waits for the owner. Find an unknown tool with COMPOSIO_SEARCH_TOOLS, and skip that step when this conversation already shows the tool and its arguments. Put reads of the same app in one call, and ask for only the items and fields you need.`,
    `Plain reads of ${Object.values(APP_CATALOG)
      .map(({ name }) => name)
      .join(", ")} run at once, even though the tool is listed as destructive. Everything else waits for the owner. If an app is not connected, start its connection with COMPOSIO_MANAGE_CONNECTIONS and give the owner the link it returns.`
  ];
}
