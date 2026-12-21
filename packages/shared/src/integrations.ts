import { z } from "zod";
import { IdSchema } from "./api.js";
import {
  McpDiscoveryResultSchema,
  McpServerIdSchema,
  McpServerRecordSchema,
  McpToolDescriptorSchema,
  type McpToolDescriptor
} from "./mcp.js";
import {
  MAX_VAULT_SECRET_CHARS,
  MIN_VAULT_SECRET_CHARS,
  VaultSecretMetadataSchema
} from "./vault.js";

export const IntegrationIdSchema = z.enum([
  "github",
  "composio",
  "google_gmail",
  "google_calendar",
  "google_drive",
  "google_sheets",
  "linear",
  "notion",
  "filesystem_stdio"
]);
export type IntegrationId = z.infer<typeof IntegrationIdSchema>;

export const IntegrationCategorySchema = z.enum([
  "google_workspace",
  "developer",
  "automation_hub",
  "productivity",
  "local"
]);
export type IntegrationCategory = z.infer<typeof IntegrationCategorySchema>;

export interface IntegrationCatalogEntry {
  readonly id: IntegrationId;
  readonly name: string;
  readonly category: IntegrationCategory;
  readonly description: string;
  readonly transport: "streamable_http" | "stdio";
  readonly defaultServerId: string;
  readonly defaultEndpointUrl?: string;
  readonly defaultAllowedHosts: readonly string[];
  readonly requiresApiKey: boolean;
  readonly vaultHeader?: string;
  readonly vaultPrefix?: string;
  readonly requiresStdioOptIn: boolean;
  readonly defaultCommand?: string;
  readonly defaultArgs?: readonly string[];
  readonly setupHint: string;
  readonly starterTools: readonly McpToolDescriptor[];
}

function tool(
  name: string,
  description: string,
  readOnlyHint: boolean,
  destructiveHint = !readOnlyHint
): McpToolDescriptor {
  return Object.freeze(
    McpToolDescriptorSchema.parse({ name, description, readOnlyHint, destructiveHint })
  );
}

/** Curated 1-click integration templates governed by Write-Only Vault and ask_first approvals. */
export const INTEGRATION_CATALOG: readonly IntegrationCatalogEntry[] = Object.freeze([
  Object.freeze({
    id: "github",
    name: "GitHub",
    category: "developer",
    description:
      "Official GitHub MCP server for searching repositories, inspecting code, and managing issues and pull requests.",
    transport: "streamable_http",
    defaultServerId: "github",
    defaultEndpointUrl: "https://api.githubcopilot.com/mcp/",
    defaultAllowedHosts: Object.freeze(["api.githubcopilot.com"]),
    requiresApiKey: true,
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    requiresStdioOptIn: false,
    setupHint: "Paste a fine-grained GitHub Personal Access Token (stored write-only in Vault).",
    starterTools: Object.freeze([
      tool("search_repositories", "Search GitHub repositories.", true),
      tool("get_file_contents", "Read file or directory contents from a repository.", true),
      tool("list_issues", "List issues in a GitHub repository.", true),
      tool("list_pull_requests", "List pull requests in a GitHub repository.", true),
      tool("create_issue", "Create a new GitHub issue.", false, false),
      tool("add_issue_comment", "Post a comment on an issue or pull request.", false, false),
      tool("create_pull_request", "Open a new pull request.", false, false)
    ])
  }),
  Object.freeze({
    id: "composio",
    name: "Composio Connect MCP",
    category: "automation_hub",
    description:
      "Unified OAuth MCP hub connecting Google Workspace (Gmail, Calendar, Drive), GitHub, Slack, Notion, Linear, and 250+ apps through Composio Connect meta-tools.",
    transport: "streamable_http",
    defaultServerId: "composio",
    defaultEndpointUrl: "https://connect.composio.dev/mcp",
    defaultAllowedHosts: Object.freeze(["connect.composio.dev"]),
    requiresApiKey: true,
    vaultHeader: "x-consumer-api-key",
    vaultPrefix: "",
    requiresStdioOptIn: false,
    setupHint:
      "Paste your Composio Consumer API key (injected via x-consumer-api-key from Vault). Connect Gmail, Calendar, and Drive in your Composio account.",
    starterTools: Object.freeze([
      tool("COMPOSIO_SEARCH_TOOLS", "Discover connected app tools for a task.", true),
      tool("COMPOSIO_GET_TOOL_SCHEMAS", "Inspect input schemas for discovered tools.", true),
      tool("COMPOSIO_MANAGE_CONNECTIONS", "Check or initiate app OAuth connections.", false, false),
      tool("COMPOSIO_MULTI_EXECUTE_TOOL", "Execute one or more Composio app actions.", false, true),
      tool("COMPOSIO_REMOTE_WORKBENCH", "Run a remote Composio workbench action.", false, true),
      tool("COMPOSIO_REMOTE_BASH_TOOL", "Execute a remote shell command in Composio.", false, true)
    ])
  }),
  Object.freeze({
    id: "google_gmail",
    name: "Google Gmail (Direct MCP)",
    category: "google_workspace",
    description:
      "Direct Gmail MCP template for reading threads, saving drafts, and sending approval-gated emails via a Composio Tool Router or custom HTTPS Gmail MCP endpoint.",
    transport: "streamable_http",
    defaultServerId: "google-gmail",
    defaultAllowedHosts: Object.freeze([]),
    requiresApiKey: true,
    vaultHeader: "x-api-key",
    vaultPrefix: "",
    requiresStdioOptIn: false,
    setupHint:
      "Provide your Composio Tool Router URL (https://backend.composio.dev/tool_router/<id>/mcp) with your Project API key and direct-tools preset / preloaded Gmail tools, or any custom HTTPS Gmail MCP endpoint. For zero-URL setup, install Composio Connect MCP instead.",
    starterTools: Object.freeze([
      tool("GMAIL_FETCH_EMAILS", "Search and list Gmail messages.", true),
      tool(
        "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
        "Read the contents of a specific Gmail message.",
        true
      ),
      tool("GMAIL_LIST_THREADS", "List recent Gmail conversation threads.", true),
      tool("GMAIL_CREATE_EMAIL_DRAFT", "Save a draft reply without sending it.", false, false),
      tool("GMAIL_SEND_EMAIL", "Send an email from your Gmail account.", false, true),
      tool("GMAIL_MOVE_TO_TRASH", "Move a Gmail message to Trash.", false, true)
    ])
  }),
  Object.freeze({
    id: "google_calendar",
    name: "Google Calendar (Direct MCP)",
    category: "google_workspace",
    description:
      "Direct Google Calendar MCP template for inspecting schedules and creating or updating events with owner approval.",
    transport: "streamable_http",
    defaultServerId: "google-calendar",
    defaultAllowedHosts: Object.freeze([]),
    requiresApiKey: true,
    vaultHeader: "x-api-key",
    vaultPrefix: "",
    requiresStdioOptIn: false,
    setupHint:
      "Provide your Composio Tool Router URL (https://backend.composio.dev/tool_router/<id>/mcp) with your Project API key and direct-tools preset / preloaded Calendar tools, or a custom HTTPS Calendar MCP endpoint.",
    starterTools: Object.freeze([
      tool("GOOGLECALENDAR_EVENTS_LIST", "List upcoming calendar events.", true),
      tool("GOOGLECALENDAR_FIND_FREE_SLOTS", "Find open time slots across calendars.", true),
      tool("GOOGLECALENDAR_CREATE_EVENT", "Create a new calendar event.", false, false),
      tool("GOOGLECALENDAR_UPDATE_EVENT", "Modify an existing calendar event.", false, false),
      tool("GOOGLECALENDAR_DELETE_EVENT", "Delete a calendar event.", false, true)
    ])
  }),
  Object.freeze({
    id: "google_drive",
    name: "Google Drive & Docs (Direct MCP)",
    category: "google_workspace",
    description:
      "Direct Google Drive MCP template for searching folders, inspecting file metadata, and creating or updating files under ask_first governance.",
    transport: "streamable_http",
    defaultServerId: "google-drive",
    defaultAllowedHosts: Object.freeze([]),
    requiresApiKey: true,
    vaultHeader: "x-api-key",
    vaultPrefix: "",
    requiresStdioOptIn: false,
    setupHint:
      "Provide your Composio Tool Router URL (https://backend.composio.dev/tool_router/<id>/mcp) with your Project API key and direct-tools preset / preloaded Drive tools, or a custom HTTPS Drive MCP endpoint.",
    starterTools: Object.freeze([
      tool("GOOGLEDRIVE_LIST_FILES", "List files in Google Drive.", true),
      tool("GOOGLEDRIVE_FIND_FILE", "Search files in Google Drive by name or query.", true),
      tool("GOOGLEDRIVE_GET_FILE_METADATA", "Read metadata for a Drive file.", true),
      tool("GOOGLEDRIVE_CREATE_FILE", "Create a new file in Google Drive.", false, false),
      tool("GOOGLEDRIVE_UPDATE_FILE_PUT", "Update file content or metadata in Google Drive.", false, false),
      tool("GOOGLEDRIVE_DELETE_FILE", "Delete a file in Google Drive.", false, true)
    ])
  }),
  Object.freeze({
    id: "google_sheets",
    name: "Google Sheets (Direct MCP)",
    category: "google_workspace",
    description:
      "Direct Google Sheets MCP template for reading spreadsheet values and creating or updating sheets under ask_first governance.",
    transport: "streamable_http",
    defaultServerId: "google-sheets",
    defaultAllowedHosts: Object.freeze([]),
    requiresApiKey: true,
    vaultHeader: "x-api-key",
    vaultPrefix: "",
    requiresStdioOptIn: false,
    setupHint:
      "Provide your Composio Tool Router URL (https://backend.composio.dev/tool_router/<id>/mcp) with your Project API key and direct-tools preset / preloaded Sheets tools, or a custom HTTPS Sheets MCP endpoint.",
    starterTools: Object.freeze([
      tool("GOOGLESHEETS_GET_SPREADSHEET_INFO", "Read the sheets and properties of a spreadsheet.", true),
      tool("GOOGLESHEETS_BATCH_GET", "Read cell ranges from a spreadsheet.", true),
      tool("GOOGLESHEETS_BATCH_UPDATE", "Write values into cell ranges of a spreadsheet.", false, true),
      tool("GOOGLESHEETS_APPEND_DIMENSION", "Append rows or columns to a sheet.", false, false),
      tool("GOOGLESHEETS_CREATE_GOOGLE_SHEET1", "Create a new spreadsheet in Google Drive.", false, false)
    ])
  }),
  Object.freeze({
    id: "linear",
    name: "Linear",
    category: "developer",
    description: "Official Linear MCP server for reading, creating, and updating team issues.",
    transport: "streamable_http",
    defaultServerId: "linear",
    defaultEndpointUrl: "https://mcp.linear.app/mcp",
    defaultAllowedHosts: Object.freeze(["mcp.linear.app"]),
    requiresApiKey: true,
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    requiresStdioOptIn: false,
    setupHint: "Paste your Linear API token (stored write-only in Vault).",
    starterTools: Object.freeze([
      tool("list_issues", "List Linear issues.", true),
      tool("get_issue", "Read a single Linear issue.", true),
      tool("create_issue", "Create a Linear issue.", false, false),
      tool("update_issue", "Update a Linear issue.", false, false)
    ])
  }),
  Object.freeze({
    id: "notion",
    name: "Notion",
    category: "productivity",
    description: "Official Notion MCP server for searching workspace docs and creating pages.",
    transport: "streamable_http",
    defaultServerId: "notion",
    defaultEndpointUrl: "https://mcp.notion.com/mcp",
    defaultAllowedHosts: Object.freeze(["mcp.notion.com"]),
    requiresApiKey: true,
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    requiresStdioOptIn: false,
    setupHint:
      "Paste your Notion MCP bearer token or OAuth access token for https://mcp.notion.com/mcp (stored write-only in Vault).",
    starterTools: Object.freeze([
      tool("notion-search", "Search Notion pages and databases.", true),
      tool("notion-fetch", "Read a Notion page or database.", true),
      tool("notion-create-pages", "Create new Notion pages.", false, false),
      tool("notion-update-page", "Update an existing Notion page.", false, false)
    ])
  }),
  Object.freeze({
    id: "filesystem_stdio",
    name: "Local Filesystem (stdio opt-in)",
    category: "local",
    description:
      "Pinned local stdio MCP server (@modelcontextprotocol/server-filesystem@2.4.3) for scoped folder access. Requires --allow-stdio-mcp.",
    transport: "stdio",
    defaultServerId: "filesystem",
    defaultAllowedHosts: Object.freeze([]),
    requiresApiKey: false,
    requiresStdioOptIn: true,
    defaultCommand: "npx",
    defaultArgs: Object.freeze(["-y", "@modelcontextprotocol/server-filesystem@2.4.3"]),
    setupHint:
      "Pass one or more allowed directory paths in args (appended after the pinned server package). Only available when --allow-stdio-mcp is enabled.",
    starterTools: Object.freeze([
      tool("read_file", "Read a file inside an allowed directory.", true),
      tool("list_directory", "List entries inside an allowed directory.", true),
      tool("search_files", "Search files inside an allowed directory.", true),
      tool("write_file", "Write or overwrite a file.", false, true)
    ])
  })
]);

const ApiKeySchema = z
  .string()
  .min(MIN_VAULT_SECRET_CHARS)
  .max(MAX_VAULT_SECRET_CHARS)
  .regex(
    /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/,
    "The API key must be printable ASCII without surrounding spaces or line breaks."
  );

const ArgSchema = z
  .string()
  .max(4096)
  .refine((value) => !value.includes("\0"), { message: "No NUL bytes." });

export const InstallIntegrationRequestSchema = z
  .object({
    integrationId: IntegrationIdSchema,
    serverId: McpServerIdSchema.optional(),
    name: z.string().trim().min(1).max(128).optional(),
    endpointUrl: z.string().trim().min(1).max(2048).optional(),
    apiKey: ApiKeySchema.optional(),
    vaultSecretId: IdSchema.optional(),
    vaultHeader: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, "Not a valid HTTP header name.")
      .optional(),
    vaultPrefix: z
      .string()
      .max(64)
      .regex(/^[\x20-\x7e]*$/, "The prefix must be printable ASCII.")
      .optional(),
    discoverTools: z.boolean().default(false),
    command: ArgSchema.refine((value) => value.trim().length > 0, {
      message: "The command cannot be blank."
    }).optional(),
    args: z.array(ArgSchema).max(64).optional()
  })
  .strict()
  .refine((request) => !(request.apiKey !== undefined && request.vaultSecretId !== undefined), {
    message: "Supply either a new apiKey or an existing vaultSecretId, not both."
  });
export type InstallIntegrationRequest = z.input<typeof InstallIntegrationRequestSchema>;

export const InstallIntegrationResultSchema = z
  .object({
    integrationId: IntegrationIdSchema,
    server: McpServerRecordSchema,
    vaultSecret: VaultSecretMetadataSchema.optional(),
    discovery: McpDiscoveryResultSchema.optional(),
    discoveryError: z.string().optional()
  })
  .strict();
export type InstallIntegrationResult = z.infer<typeof InstallIntegrationResultSchema>;

export interface IntegrationCatalogView extends IntegrationCatalogEntry {
  readonly installedServerIds: readonly string[];
}
