import {
  APP_CATALOG,
  classifyMcpTool,
  findToolApp,
  isKnownApp,
  type GoogleService,
  type KnownAppId,
  type McpServerRecord,
  type McpToolDescriptor
} from "@requena-bots/shared";
import {
  COMPOSIO_EXECUTE_TOOL,
  isComposioRead,
  isComposioServer,
  readComposioSlugs
} from "./composio.js";
import { readGoogleGrantRef } from "./google-services.js";

/** The routine of a turn, and what it may read on its own. Without `reads`, every read tool. */
export interface RoutineScope {
  readonly name: string;
  readonly reads: readonly string[] | undefined;
}

const APP_IDS: readonly KnownAppId[] = Object.keys(APP_CATALOG).filter(isKnownApp);
const GOOGLE_APPS: Readonly<Record<GoogleService, KnownAppId>> = {
  gmail: "gmail",
  calendar: "google_calendar",
  drive: "google_drive"
};

const isExecution = (server: McpServerRecord, { name }: McpToolDescriptor): boolean =>
  name === COMPOSIO_EXECUTE_TOOL && isComposioServer(server);

/** The entries of `reads` that a server can serve. */
export function listServerReads(server: McpServerRecord): readonly string[] {
  if (isComposioServer(server)) {
    return server.tools.some((tool) => isExecution(server, tool)) ? APP_IDS : [];
  }
  const grant = readGoogleGrantRef(server);
  if (grant !== undefined) {
    return [GOOGLE_APPS[grant.service]];
  }
  return server.tools.some((tool) => classifyMcpTool(tool) === "read") ? [server.id] : [];
}

export function isInScope({ reads }: RoutineScope, source: string): boolean {
  return reads === undefined || reads.includes(source);
}

/**
 * Tells whether a routine is told about a tool: the reads in its scope, and what it may propose. Each
 * call is checked again with its arguments.
 */
export function isRoutineTool(
  scope: RoutineScope,
  server: McpServerRecord,
  tool: McpToolDescriptor
): boolean {
  return isExecution(server, tool) || classifyMcpTool(tool) === "read"
    ? listServerReads(server).some((source) => isInScope(scope, source))
    : !isComposioServer(server);
}

/**
 * Tells whether one call only reads. A Composio execution must hold nothing but app tools that read,
 * even if the owner registered the tool itself as read-only.
 */
export function isRoutineRead(
  server: McpServerRecord,
  tool: McpToolDescriptor,
  args: Readonly<Record<string, unknown>>
): boolean {
  return isExecution(server, tool)
    ? isComposioRead(server, tool, args)
    : classifyMcpTool(tool) === "read";
}

/** Tells whether a call that only reads stays inside what the owner allowed the routine to read. */
export function isCallInScope(
  scope: RoutineScope,
  server: McpServerRecord,
  tool: McpToolDescriptor,
  args: Readonly<Record<string, unknown>>
): boolean {
  return isExecution(server, tool)
    ? (readComposioSlugs(args) ?? []).every((slug) => isInScope(scope, findToolApp(slug) ?? server.id))
    : isRoutineTool(scope, server, tool);
}
