import { createHash, randomBytes } from "node:crypto";
import {
  classifyDiscoveredMcpTool,
  classifyMcpTool,
  CreateMcpServerRequestSchema,
  DiscoverMcpToolsRequestSchema,
  InvokeMcpToolRequestSchema,
  MAX_DISCOVERED_MCP_TOOLS,
  McpDiscoveryResultSchema,
  McpServerRecordSchema,
  McpToolDescriptorSchema,
  McpToolNameSchema,
  PatchMcpServerRequestSchema,
  RESERVED_MCP_SERVER_IDS,
  type CreateApprovalRequest,
  type CreateMcpServerRequest,
  type DiscoverMcpToolsRequest,
  type InvokeMcpToolRequest,
  type McpApprovalParameters,
  type McpDiscoveredTool,
  type McpDiscoveryResult,
  type McpInvocationOutcome,
  type McpServerRecord,
  type McpToolClass,
  type McpToolDescriptor,
  type PatchMcpServerRequest,
  type PendingApprovalRecord,
  type PolicyEvaluationResult,
  type ToolActionDescriptor
} from "@requena-bots/shared";
import { classifyMcpCall } from "./composio.js";
import { canonicalJson } from "./canonical.js";
import {
  controlPlaneCorrelation,
  newId,
  type CorrelationInput,
  type GovernanceContext
} from "./context.js";
import { canonicalizeEgressHosts, parseEgressUrl } from "./egress.js";
import { assertNotAborted, ControlPlaneError, describeError, parseInput } from "./errors.js";
import { isGoogleServerId, readGoogleGrantRef } from "./google-services.js";
import type { InferenceHookEngine } from "./hooks.js";
import type { McpTransport } from "./mcp-transport.js";
import { requireUsableSkill } from "./skills.js";
import type { CapabilityBinding, SqliteStore } from "./sqlite-store.js";
import type { ApprovalRequestOutcome } from "./workflow.js";

export const CAPABILITY_TOKEN_TTL_MS = 60_000;

const CALL_TIMEOUT_MS = 60_000;
const CALL_CANCELLED = "The turn was cancelled before this MCP call was sent.";
const MAX_AUDIT_ERROR_CHARS = 500;

const MCP_RESERVED_INJECTION_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "accept-encoding",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "traceparent",
  "baggage"
]);

const RESERVED_SERVER_LABELS: Readonly<Record<string, string>> = {
  ui: "UI",
  files: "file",
  bots: "bot",
  pages: "page",
  watches: "watch"
};

/** What a standing rule must match exactly. The gateway derives both values, never the caller. */
export interface McpCallIdentity {
  readonly destination: string;
  readonly skillHash?: string;
}

/**
 * `allowStdioServers` permits servers that run a local command as the user of the daemon. While it
 * is off, stdio servers cannot be registered, changed, or called, and can only be deleted.
 */
export interface McpGatewayDeps {
  readonly context: GovernanceContext;
  readonly allowStdioServers: boolean;
  readonly hooks: InferenceHookEngine;
  readonly transport: McpTransport;
  readonly requestApproval: (
    request: CreateApprovalRequest,
    identity: McpCallIdentity
  ) => ApprovalRequestOutcome;
  readonly getApproval: (id: string) => PendingApprovalRecord;
  readonly recordStandingGrant: (
    request: CreateApprovalRequest,
    reason: string
  ) => PendingApprovalRecord;
  readonly evaluateToolCall: (
    botId: string,
    action: Omit<ToolActionDescriptor, "proactivityEnabled">
  ) => PolicyEvaluationResult;
  readonly revokeStandingGrants: (actionPrefix: string) => void;
}

/** A raw capability token. It is shown once here, and only its SHA-256 hash is stored. */
export interface IssuedCapability {
  readonly capabilityToken: string;
  readonly expiresAtIso: string;
}

type ParsedInvocation = ReturnType<typeof InvokeMcpToolRequestSchema.parse>;

interface PreparedCall {
  readonly server: McpServerRecord;
  readonly invocation: ParsedInvocation;
  readonly toolClass: McpToolClass;
  readonly binding: Omit<CapabilityBinding, "approvalId">;
  readonly parameters: McpApprovalParameters;
  readonly identity: McpCallIdentity;
  readonly approvalRequest: CreateApprovalRequest;
  readonly traceparent: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function assertServerIdAvailable(serverId: string, code: "invalid" | "forbidden"): void {
  if (RESERVED_MCP_SERVER_IDS.has(serverId)) {
    throw new ControlPlaneError(
      code,
      `Server id '${serverId}' is reserved for built-in ${RESERVED_SERVER_LABELS[serverId] ?? "bot"} tools.`
    );
  }
}

function actionPrefix(serverId: string): string {
  return `mcp.${serverId}.`;
}

function deriveSkillHash(store: SqliteStore, invocation: ParsedInvocation): string | undefined {
  const { skillContent, skillId, skillHash: claimedHash } = invocation;
  if (skillId !== undefined) {
    const { contentHash } = requireUsableSkill(store, skillId, invocation.botId);
    if (claimedHash !== undefined && claimedHash !== contentHash) {
      throw new ControlPlaneError("forbidden", "The skillHash does not match the stored skill.");
    }
    return contentHash;
  }
  if (skillContent === undefined) {
    if (claimedHash !== undefined) {
      throw new ControlPlaneError(
        "forbidden",
        "A skillHash alone proves nothing. Send the skillContent it was computed from."
      );
    }
    return undefined;
  }
  const skillHash = `sha256:${sha256(skillContent)}`;
  if (claimedHash !== undefined && claimedHash !== skillHash) {
    throw new ControlPlaneError("forbidden", "The skillHash does not match the skillContent.");
  }
  return skillHash;
}

function isSameCommand(a: McpServerRecord, b: McpServerRecord): boolean {
  const { args = [] } = a;
  const { args: otherArgs = [] } = b;
  return (
    a.command === b.command &&
    args.length === otherArgs.length &&
    args.every((argument, index) => argument === otherArgs[index])
  );
}

function hasSameTarget(a: McpServerRecord, b: McpServerRecord): boolean {
  return (
    a.transport === b.transport &&
    a.endpointUrl === b.endpointUrl &&
    a.vaultSecretId === b.vaultSecretId &&
    isSameCommand(a, b)
  );
}

function isGranted(approval: PendingApprovalRecord): boolean {
  return approval.status === "allow_once" || approval.status === "always_allow";
}

function childTraceparent(parent: string | undefined): string {
  const traceId = parent?.split("-")[1] ?? randomBytes(16).toString("hex");
  return `00-${traceId}-${randomBytes(8).toString("hex")}-01`;
}

/**
 * The only path from a bot to an MCP server. Servers and their tools are registered by the owner,
 * and the registered hints decide how a call is governed, never what the server claims at runtime.
 *
 * - Every write or destructive call, and every read that an ask_first rule matches, spends one
 *   approval through a single-use capability token. The token is issued and consumed in the same
 *   `BEGIN IMMEDIATE` transaction that checks the server, policy, and approval again, right before
 *   the transport runs. An approval spends once even if the call then fails.
 * - `classifyMcpCall` treats a Composio execution as a read only if every app tool in it reads,
 *   and never in a background run.
 * - Approvals and tokens are bound to the exact arguments, host, path, method, and skill digest.
 *   A standing allow rule satisfies a call only if it is bound to the exact destination, and to the
 *   digest of the driving skill if there is one. The gateway derives both. The skill digest comes
 *   from the stored skill that `skillId` names, read again in every transaction of the call, or is
 *   computed from the skill content. A hash sent without either is refused.
 * - Changing the command, arguments, endpoint, or credential of a server, or deleting it, revokes
 *   the standing allow rules of its tools.
 * - A server may name a vault secret, which the credential proxy adds at the edge. The secret must
 *   allow the endpoint host, both when the server is saved and when it is called.
 * - An HTTP call covers its whole MCP session, including the DELETE that ends exactly that session
 *   on the same endpoint. The DELETE is recorded in both logs.
 * - Only the Google connector registers or deletes the built-in Google servers, through
 *   `registerBuiltInServer` and `deleteBuiltInServer`. The owner can only enable or disable them.
 * - No server may take an id in `RESERVED_MCP_SERVER_IDS`, which the built-in UI, file, bot, page, and
 *   watch tools use, and a server with such an id left in an older database is never called or discovered.
 * - `issueCapability` issues the token of an approved call ahead of time. It expires after
 *   `CAPABILITY_TOKEN_TTL_MS`, and only `invoke` with the same request can spend it.
 * - `invoke` throws `forbidden` for blocked calls, and records every outcome in both logs.
 */
export class McpGateway {
  constructor(private readonly deps: McpGatewayDeps) {}

  listServers(): readonly McpServerRecord[] {
    return this.deps.context.store.listMcpServers();
  }

  registerServer(input: CreateMcpServerRequest): McpServerRecord {
    if (isGoogleServerId(input.id)) {
      throw new ControlPlaneError("forbidden", `'${input.id}' is reserved. Connect Google instead.`);
    }
    return this.registerBuiltInServer(input);
  }

  registerBuiltInServer(input: CreateMcpServerRequest): McpServerRecord {
    const { store } = this.deps.context;
    const request = parseInput(CreateMcpServerRequestSchema, input);
    if (request.id !== undefined) {
      assertServerIdAvailable(request.id, "invalid");
    }
    const createdAtIso = this.nowIso();
    const server = this.validate({
      ...request,
      id: request.id ?? newId("mcp"),
      createdAtIso,
      updatedAtIso: createdAtIso
    });
    return store.transaction(() => {
      if (store.getMcpServer(server.id) !== undefined) {
        throw new ControlPlaneError("conflict", `MCP server already registered: ${server.id}`);
      }
      this.assertCredential(server, "invalid");
      store.insertMcpServer(server);
      this.auditChange(
        `Registered MCP server '${server.id}' (${server.transport}, ${server.networkPolicy}).`
      );
      return server;
    });
  }

  patchServer(id: string, input: PatchMcpServerRequest): McpServerRecord {
    const { store } = this.deps.context;
    const patch = parseInput(PatchMcpServerRequestSchema, input);
    return store.transaction(() => {
      const current = this.requireServer(id);
      const changesOnlyEnabled = Object.keys(patch).every((field) => field === "enabled");
      if (readGoogleGrantRef(current) !== undefined && !changesOnlyEnabled) {
        throw new ControlPlaneError("forbidden", `Only 'enabled' can change on '${id}'.`);
      }
      const networkPolicy = patch.networkPolicy ?? current.networkPolicy;
      const inheritedHosts = networkPolicy === "allowlist" ? current.allowedHosts : [];
      const next = this.validate({
        ...current,
        ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
        vaultSecretId:
          patch.vaultSecretId === undefined
            ? current.vaultSecretId
            : (patch.vaultSecretId ?? undefined),
        allowedHosts: patch.allowedHosts ?? inheritedHosts,
        updatedAtIso: this.nowIso()
      });
      const hasMoved = !hasSameTarget(current, next);
      if (hasMoved || next.enabled) {
        this.assertCredential(next, "invalid");
      }
      store.updateMcpServer(next);
      if (hasMoved) {
        this.deps.revokeStandingGrants(actionPrefix(id));
      }
      this.auditChange(`Updated MCP server '${id}': ${Object.keys(patch).join(", ")}.`);
      return next;
    });
  }

  deleteServer(id: string): void {
    this.deps.context.store.transaction(() => {
      if (readGoogleGrantRef(this.requireServer(id)) !== undefined) {
        throw new ControlPlaneError("forbidden", `Disconnect Google to remove '${id}'.`);
      }
      this.deleteBuiltInServer(id);
    });
  }

  deleteBuiltInServer(id: string): void {
    const { store } = this.deps.context;
    store.transaction(() => {
      this.requireServer(id);
      store.deleteMcpServer(id);
      this.deps.revokeStandingGrants(actionPrefix(id));
      this.auditChange(`Deleted MCP server '${id}'.`);
    });
  }

  async discoverTools(
    serverId: string,
    input: DiscoverMcpToolsRequest = {}
  ): Promise<McpDiscoveryResult> {
    assertServerIdAvailable(serverId, "forbidden");
    const { apply } = parseInput(DiscoverMcpToolsRequestSchema, input);
    const listTools = this.deps.transport.listTools;
    if (listTools === undefined) {
      throw new ControlPlaneError(
        "invalid",
        "This MCP transport does not support dynamic tool discovery."
      );
    }
    const correlation = controlPlaneCorrelation();
    const toolCallId = newId("discover");
    const traceparent = childTraceparent(undefined);
    const startedAt = performance.now();

    const checkServerAllowed = (): {
      readonly server: McpServerRecord;
      readonly target: ReturnType<McpGateway["resolveTarget"]>;
    } =>
      this.deps.context.store.transaction(() => {
        const current = this.requireServer(serverId);
        if (!current.enabled) {
          throw new ControlPlaneError("forbidden", `MCP server '${serverId}' is disabled.`);
        }
        return { server: current, target: this.resolveTarget(current) };
      });

    const recordDiscoveryEvent = (
      outcome: string,
      summary: string,
      target?: ReturnType<McpGateway["resolveTarget"]>,
      httpMethod?: "DELETE"
    ): void => {
      this.deps.context.audit(
        "mcp_tools_discovered",
        { ...correlation, toolCallId },
        `MCP discovery on '${serverId}' ${summary}`
      );
      this.deps.context.recordAction({
        eventKind: "mcp_tool_call",
        correlation: { ...correlation, toolCallId },
        metadata: {
          "gen_ai.operation.name": "discover_tools",
          "gen_ai.conversation.id": correlation.conversationId,
          "gen_ai.tool.call.id": toolCallId,
          "requena.mcp.server_id": serverId,
          "requena.mcp.outcome": outcome,
          "requena.mcp.duration_ms": Math.round(performance.now() - startedAt),
          traceparent,
          ...(target === undefined
            ? {}
            : {
                "server.address": target.host,
                "url.path": target.path,
                "http.request.method": httpMethod ?? target.method
              })
        }
      });
    };

    let initial: ReturnType<typeof checkServerAllowed>;
    try {
      initial = checkServerAllowed();
    } catch (error) {
      recordDiscoveryEvent(
        "blocked",
        `was blocked: ${describeError(error).slice(0, MAX_AUDIT_ERROR_CHARS)}`
      );
      throw error;
    }
    const { server, target } = initial;

    let response: Awaited<ReturnType<NonNullable<McpTransport["listTools"]>>>;
    try {
      response = await listTools.call(this.deps.transport, {
        server,
        conversationId: correlation.conversationId,
        turnId: correlation.turnId,
        toolCallId,
        traceparent,
        assertPolicyAllowed: () => {
          const latest = checkServerAllowed();
          if (!hasSameTarget(server, latest.server)) {
            throw new ControlPlaneError(
              "conflict",
              "The MCP server target changed while discovering tools."
            );
          }
        },
        onSessionCleanup: (isClosed) =>
          isClosed
            ? recordDiscoveryEvent("session_closed", "closed its MCP session with DELETE.", target, "DELETE")
            : recordDiscoveryEvent(
                "session_cleanup_failed",
                "could not close its MCP session.",
                target,
                "DELETE"
              ),
        signal: AbortSignal.any([AbortSignal.timeout(CALL_TIMEOUT_MS), this.deps.context.shutdown])
      });
    } catch (error) {
      recordDiscoveryEvent(
        "failed",
        `failed: ${describeError(error).slice(0, MAX_AUDIT_ERROR_CHARS)}`,
        target
      );
      throw error instanceof ControlPlaneError
        ? error
        : new ControlPlaneError(
            "upstream_failed",
            describeError(error).slice(0, MAX_AUDIT_ERROR_CHARS)
          );
    }

    const discoveredTools: McpDiscoveredTool[] = [];
    const descriptors: McpToolDescriptor[] = [];
    const seenLower = new Set<string>();
    let skippedInvalidTools = 0;
    let truncated = response.truncated === true;

    for (const raw of response.tools) {
      const parsedName = McpToolNameSchema.safeParse(raw.name);
      if (!parsedName.success) {
        skippedInvalidTools += 1;
        continue;
      }
      const lower = parsedName.data.toLowerCase();
      if (seenLower.has(lower)) {
        skippedInvalidTools += 1;
        continue;
      }
      if (discoveredTools.length >= MAX_DISCOVERED_MCP_TOOLS) {
        truncated = true;
        break;
      }
      seenLower.add(lower);
      const { descriptor, suggestedReadOnly } = classifyDiscoveredMcpTool({
        name: parsedName.data,
        description: raw.description,
        readOnlyHint: raw.readOnlyHint,
        destructiveHint: raw.destructiveHint
      });
      descriptors.push(descriptor);
      discoveredTools.push({
        name: descriptor.name,
        description: descriptor.description,
        readOnlyHint: descriptor.readOnlyHint,
        destructiveHint: descriptor.destructiveHint,
        toolClass: classifyMcpTool(descriptor),
        suggestedReadOnly,
        ...(raw.inputSchema === undefined ? {} : { inputSchema: { ...raw.inputSchema } })
      });
    }

    let registeredToolsCount = server.tools.length;
    if (apply) {
      try {
        registeredToolsCount = this.deps.context.store.transaction(() => {
          const current = this.requireServer(serverId);
          if (!current.enabled || !hasSameTarget(server, current)) {
            throw new ControlPlaneError(
              "conflict",
              "The MCP server changed or was disabled while discovering tools."
            );
          }
          this.resolveTarget(current);
          const byLower = new Map<string, McpToolDescriptor>();
          const merged: McpToolDescriptor[] = [];
          for (const existing of current.tools) {
            byLower.set(existing.name.toLowerCase(), existing);
            merged.push(existing);
          }
          for (const nextTool of descriptors) {
            const lower = nextTool.name.toLowerCase();
            const existing = byLower.get(lower);
            if (existing !== undefined) {
              const rawMatch = response.tools.find(
                (candidate) => candidate.name.toLowerCase() === lower
              );
              const serverFlaggedDestructive = rawMatch?.destructiveHint === true;
              const readOnlyHint = existing.readOnlyHint && !serverFlaggedDestructive;
              const destructiveHint = readOnlyHint
                ? false
                : existing.destructiveHint || nextTool.destructiveHint;
              const updated = McpToolDescriptorSchema.parse({
                name: existing.name,
                description:
                  existing.description.trim().length > 0 ? existing.description : nextTool.description,
                readOnlyHint,
                destructiveHint
              });
              const index = merged.findIndex((item) => item.name.toLowerCase() === lower);
              if (index >= 0) {
                merged[index] = updated;
              }
            } else if (merged.length < MAX_DISCOVERED_MCP_TOOLS) {
              byLower.set(lower, nextTool);
              merged.push(nextTool);
            } else {
              truncated = true;
            }
          }
          const updatedServer = this.validate({
            ...current,
            tools: merged,
            updatedAtIso: this.nowIso()
          });
          this.deps.context.store.updateMcpServer(updatedServer);
          return updatedServer.tools.length;
        });
      } catch (error) {
        recordDiscoveryEvent(
          "blocked",
          `could not apply discovered tools: ${describeError(error).slice(0, MAX_AUDIT_ERROR_CHARS)}`,
          target
        );
        throw error;
      }
    }

    recordDiscoveryEvent(
      "completed",
      `discovered ${discoveredTools.length} tools${apply ? ` (applied; ${registeredToolsCount} total registered)` : " (preview)"}${truncated ? " [truncated]" : ""}.`,
      target
    );

    return McpDiscoveryResultSchema.parse({
      serverId,
      ...(response.serverName === undefined || response.serverName.trim().length === 0
        ? {}
        : { serverName: response.serverName.trim().slice(0, 256) }),
      ...(response.serverVersion === undefined || response.serverVersion.trim().length === 0
        ? {}
        : { serverVersion: response.serverVersion.trim().slice(0, 128) }),
      discoveredTools,
      skippedInvalidTools,
      registeredToolsCount,
      truncated,
      applied: apply
    });
  }

  issueCapability(serverId: string, input: InvokeMcpToolRequest): IssuedCapability {
    const invocation = parseInput(InvokeMcpToolRequestSchema, input);
    return this.deps.context.store.transaction(() => {
      const call = this.prepare(serverId, invocation);
      const { approval } = this.deps.requestApproval(call.approvalRequest, call.identity);
      if (approval === undefined || !isGranted(approval)) {
        throw new ControlPlaneError("forbidden", "This call has no granted approval.");
      }
      return this.issueToken({ ...call.binding, approvalId: approval.id });
    });
  }

  async invoke(
    serverId: string,
    input: InvokeMcpToolRequest,
    capabilityToken?: string,
    signal?: AbortSignal
  ): Promise<McpInvocationOutcome> {
    const invocation = parseInput(InvokeMcpToolRequestSchema, input);
    const correlation: CorrelationInput = {
      conversationId: invocation.sessionId,
      turnId: invocation.turnId,
      toolCallId: invocation.toolCallId
    };
    const startedAt = performance.now();
    let call: PreparedCall | undefined;
    let decisionId: string | undefined;
    const record = (outcome: string, summary: string, httpMethod?: "DELETE"): void =>
      this.record(
        serverId,
        invocation,
        call,
        { ...correlation, ...(decisionId === undefined ? {} : { decisionId }) },
        { outcome, summary, httpMethod, durationMs: Math.round(performance.now() - startedAt) }
      );

    try {
      const { prepared, decision } = this.deps.context.store.transaction(() => {
        const nextCall = this.prepare(serverId, invocation);
        return {
          prepared: nextCall,
          decision: this.deps.requestApproval(nextCall.approvalRequest, nextCall.identity)
        };
      });
      call = prepared;
      const { toolClass } = call;
      const { approval } = decision;
      decisionId = approval?.decisionId;
      if (approval?.status === "pending") {
        return { status: "approval_required", toolClass, approval };
      }
      if (decision.verdict !== "allow") {
        throw new ControlPlaneError("forbidden", decision.reason);
      }

      const verdict = await this.deps.hooks.run(
        {
          stage: "pre_tool",
          tool: {
            serverId,
            name: invocation.toolName,
            toolClass,
            arguments: invocation.arguments
          }
        },
        { botId: invocation.botId, correlation, signal }
      );
      if (verdict.outcome === "block") {
        throw new ControlPlaneError(
          "forbidden",
          `Blocked by inference hook '${verdict.hookName}': ${verdict.reason}`
        );
      }

      assertNotAborted(signal, CALL_CANCELLED);
      this.authorizeEffect(call, approval?.id, capabilityToken, signal);
      assertNotAborted(signal, CALL_CANCELLED);
    } catch (error) {
      record("blocked", `was blocked: ${describeError(error)}`);
      throw error;
    }

    record("allowed", `is allowed (${call.toolClass}) to ${call.binding.targetHost}.`);
    try {
      const result = await this.deps.transport.callTool({
        server: call.server,
        toolName: invocation.toolName,
        arguments: invocation.arguments,
        conversationId: invocation.sessionId,
        turnId: invocation.turnId,
        toolCallId: invocation.toolCallId,
        traceparent: call.traceparent,
        onSessionCleanup: (isClosed) =>
          isClosed
            ? record("session_closed", "closed its MCP session with DELETE.", "DELETE")
            : record("session_cleanup_failed", "could not close its MCP session.", "DELETE"),
        signal: AbortSignal.any([
          AbortSignal.timeout(CALL_TIMEOUT_MS),
          this.deps.context.shutdown,
          ...(signal === undefined ? [] : [signal])
        ])
      });
      record("completed", "completed.");
      return {
        status: "completed",
        toolClass: call.toolClass,
        traceparent: call.traceparent,
        result: { ...result }
      };
    } catch (error) {
      record("failed", `failed after it was sent: ${describeError(error).slice(0, MAX_AUDIT_ERROR_CHARS)}`);
      throw error instanceof ControlPlaneError
        ? error
        : new ControlPlaneError(
            "upstream_failed",
            describeError(error).slice(0, MAX_AUDIT_ERROR_CHARS)
          );
    }
  }

  private authorizeEffect(
    call: PreparedCall,
    approvalId: string | undefined,
    capabilityToken: string | undefined,
    signal: AbortSignal | undefined
  ): void {
    const { context, evaluateToolCall, getApproval, recordStandingGrant } = this.deps;
    const { invocation, binding, toolClass } = call;
    context.store.transaction(() => {
      const current = this.prepare(call.server.id, invocation);
      const isSameCall =
        canonicalJson({ ...current.binding }) === canonicalJson({ ...binding }) &&
        canonicalJson(current.parameters) === canonicalJson(call.parameters);
      if (!isSameCall) {
        throw new ControlPlaneError("forbidden", "The server or the skill changed during this call.");
      }
      const policy = evaluateToolCall(invocation.botId, {
        actionKey: binding.actionKey,
        readOnlyHint: current.toolClass === "read",
        isProactiveBackground: invocation.isProactiveBackground,
        ...current.identity
      });
      const isStillAllowed =
        approvalId === undefined ? policy.verdict === "allow" : policy.verdict !== "deny";
      if (!isStillAllowed || current.toolClass !== toolClass) {
        throw new ControlPlaneError("forbidden", `The policy changed: ${policy.reason}`);
      }
      if (approvalId === undefined && toolClass === "read") {
        return;
      }
      const approval =
        approvalId === undefined
          ? recordStandingGrant(call.approvalRequest, policy.reason)
          : getApproval(approvalId);
      const isSameAction =
        approval.actionKey === binding.actionKey &&
        approval.botId === binding.botId &&
        approval.toolCallId === binding.toolCallId &&
        canonicalJson(approval.parameters) === canonicalJson(call.parameters);
      if (!isGranted(approval) || !isSameAction) {
        throw new ControlPlaneError("forbidden", "The approval does not cover this exact call.");
      }
      assertNotAborted(signal, CALL_CANCELLED);
      const fullBinding: CapabilityBinding = { ...binding, approvalId: approval.id };
      this.consumeToken(
        capabilityToken ?? this.issueToken(fullBinding).capabilityToken,
        fullBinding
      );
    });
  }

  private issueToken(binding: CapabilityBinding): IssuedCapability {
    const { context } = this.deps;
    const capabilityToken = `cap_${randomBytes(32).toString("base64url")}`;
    const expiresAtIso = new Date(context.now().getTime() + CAPABILITY_TOKEN_TTL_MS).toISOString();
    if (!context.store.insertCapabilityToken(sha256(capabilityToken), binding, expiresAtIso)) {
      throw new ControlPlaneError(
        "forbidden",
        "This approval already issued its single-use capability. Request a new approval."
      );
    }
    return { capabilityToken, expiresAtIso };
  }

  private consumeToken(capabilityToken: string, binding: CapabilityBinding): void {
    const { store } = this.deps.context;
    if (!store.consumeCapabilityToken(sha256(capabilityToken), binding, this.nowIso())) {
      throw new ControlPlaneError(
        "forbidden",
        "The capability token is expired, already used, or bound to another call."
      );
    }
  }

  private prepare(serverId: string, invocation: ParsedInvocation): PreparedCall {
    assertServerIdAvailable(serverId, "forbidden");
    const server = this.requireServer(serverId);
    const tool = server.tools.find((candidate) => candidate.name === invocation.toolName);
    if (!server.enabled) {
      throw new ControlPlaneError("forbidden", `MCP server '${serverId}' is disabled.`);
    }
    if (tool === undefined) {
      throw new ControlPlaneError(
        "forbidden",
        `Tool '${invocation.toolName}' is not registered on MCP server '${serverId}'.`
      );
    }
    const target = this.resolveTarget(server);
    const skillHash = deriveSkillHash(this.deps.context.store, invocation);
    const skill = skillHash === undefined ? {} : { skillHash };
    const actionKey = actionPrefix(serverId) + tool.name;
    const isUnattended =
      invocation.isProactiveBackground === true || invocation.isBackgroundRoutine === true;
    const toolClass = isUnattended
      ? classifyMcpTool(tool)
      : classifyMcpCall(server, tool, invocation.arguments);
    const parameters: McpApprovalParameters = {
      arguments: invocation.arguments,
      target: {
        serverId,
        toolName: tool.name,
        ...target,
        ...(server.vaultSecretId === undefined ? {} : { vaultSecretId: server.vaultSecretId }),
        ...skill
      }
    };
    return {
      server,
      invocation,
      toolClass,
      parameters,
      identity: { destination: target.destination, ...skill },
      binding: {
        botId: invocation.botId,
        toolCallId: invocation.toolCallId,
        actionKey,
        paramsHash: sha256(canonicalJson(invocation.arguments)),
        targetHost: target.host,
        targetPath: target.path,
        httpMethod: target.method,
        skillHash: skillHash ?? ""
      },
      approvalRequest: {
        sessionId: invocation.sessionId,
        turnId: invocation.turnId,
        toolCallId: invocation.toolCallId,
        botId: invocation.botId,
        actionKey,
        parameters,
        readOnlyHint: toolClass === "read",
        originatingUser: invocation.originatingUser,
        isBackgroundRoutine: invocation.isBackgroundRoutine,
        isProactiveBackground: invocation.isProactiveBackground
      },
      traceparent: childTraceparent(invocation.traceparent)
    };
  }

  currentDestination(serverId: string): string | undefined {
    const server = this.deps.context.store.getMcpServer(serverId);
    if (server === undefined) {
      return undefined;
    }
    try {
      return this.resolveTarget(server).destination;
    } catch {
      return undefined;
    }
  }

  private resolveTarget(
    server: McpServerRecord
  ): Pick<McpApprovalParameters["target"], "host" | "path" | "method" | "destination"> {
    if (server.transport === "stdio") {
      this.assertStdioAllowed();
      const path = JSON.stringify([server.command ?? "", ...(server.args ?? [])]);
      return { host: "localhost", path, method: "STDIO", destination: `stdio:${sha256(path)}` };
    }
    if (server.networkPolicy === "deny_all") {
      throw new ControlPlaneError("forbidden", `The network policy of '${server.id}' is deny_all.`);
    }
    const { allowLoopback } = this.deps.context;
    const { url, host, path } = parseEgressUrl(server.endpointUrl ?? "", allowLoopback);
    if (server.networkPolicy === "allowlist" && !server.allowedHosts.includes(host)) {
      throw new ControlPlaneError(
        "forbidden",
        `'${host}' is not on the allowlist of MCP server '${server.id}'.`
      );
    }
    this.assertCredential(server, "forbidden");
    const method = readGoogleGrantRef(server) === undefined ? "POST" : "GET";
    const destination =
      server.vaultSecretId === undefined
        ? `${url}#${method}`
        : `${url}#${method}#secret=${encodeURIComponent(server.vaultSecretId)}`;
    return { host, path, method, destination };
  }

  private assertStdioAllowed(): void {
    if (!this.deps.allowStdioServers) {
      throw new ControlPlaneError(
        "forbidden",
        "stdio MCP servers run local commands and are disabled on this daemon."
      );
    }
  }

  private assertCredential(server: McpServerRecord, code: "invalid" | "forbidden"): void {
    if (server.vaultSecretId === undefined) {
      return;
    }
    const { store, allowLoopback } = this.deps.context;
    const secret = store.getVaultSecret(server.vaultSecretId)?.metadata;
    const { host } = parseEgressUrl(server.endpointUrl ?? "", allowLoopback);
    if (secret === undefined) {
      throw new ControlPlaneError(code, `Unknown vault secret: ${server.vaultSecretId}`);
    }
    if (!secret.allowedHosts.includes(host)) {
      throw new ControlPlaneError(
        code,
        `'${host}' is not an allowed host of the vault secret '${secret.name}'.`
      );
    }
    if (MCP_RESERVED_INJECTION_HEADERS.has(secret.injectionHeader)) {
      throw new ControlPlaneError(
        code,
        `MCP vault secrets cannot inject the transport-owned header '${secret.injectionHeader}'.`
      );
    }
  }

  private validate(server: McpServerRecord): McpServerRecord {
    const { allowLoopback } = this.deps.context;
    const parsed = parseInput(McpServerRecordSchema, server);
    if (parsed.transport === "stdio") {
      this.assertStdioAllowed();
    }
    return {
      ...parsed,
      ...(parsed.endpointUrl === undefined
        ? {}
        : { endpointUrl: parseEgressUrl(parsed.endpointUrl, allowLoopback).url }),
      allowedHosts: canonicalizeEgressHosts(parsed.allowedHosts, allowLoopback)
    };
  }

  private requireServer(id: string): McpServerRecord {
    const server = this.deps.context.store.getMcpServer(id);
    if (server === undefined) {
      throw new ControlPlaneError("not_found", `Unknown MCP server: ${id}`);
    }
    return server;
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private auditChange(summary: string): void {
    this.deps.context.audit("mcp_server_change", controlPlaneCorrelation(), summary);
  }

  private record(
    serverId: string,
    invocation: ParsedInvocation,
    call: PreparedCall | undefined,
    correlation: CorrelationInput,
    event: {
      readonly outcome: string;
      readonly summary: string;
      readonly httpMethod: string | undefined;
      readonly durationMs: number;
    }
  ): void {
    this.deps.context.audit(
      invocation.isProactiveBackground ? "proactive_check" : "tool_call",
      correlation,
      `MCP call '${actionPrefix(serverId)}${invocation.toolName}' by bot '${invocation.botId}' ${event.summary}`
    );
    this.deps.context.recordAction({
      eventKind: "mcp_tool_call",
      correlation,
      metadata: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.conversation.id": invocation.sessionId,
        "gen_ai.tool.call.id": invocation.toolCallId,
        "gen_ai.tool.name": invocation.toolName,
        "gen_ai.agent.id": invocation.botId,
        "requena.mcp.server_id": serverId,
        "requena.mcp.outcome": event.outcome,
        "requena.mcp.duration_ms": event.durationMs,
        ...(call === undefined
          ? {}
          : {
              traceparent: call.traceparent,
              "requena.mcp.tool_class": call.toolClass,
              "server.address": call.binding.targetHost,
              "url.path": call.binding.targetPath,
              "http.request.method": event.httpMethod ?? call.binding.httpMethod
            })
      }
    });
  }
}
