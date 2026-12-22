import { SubscriptionProviderSchema, SubscriptionSnapshotSchema } from "@requena-bots/shared";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import {
  ControlPlaneError,
  DurableControlPlane,
  parseInput,
  withoutPrivateFiles,
  type ControlPlaneErrorCode,
  type EgressResolver,
  type EgressTransport,
  type McpTransport
} from "@requena-bots/control-plane";
import {
  createDefaultProviderRegistry,
  createVoiceEngines,
  type ProviderRegistry,
  type VoiceEngines
} from "@requena-bots/providers";
import {
  SandboxZoneError,
  SandboxZoneManager,
  ZoneContainerDriver,
  type ContainerRuntimeTransport,
  type SandboxErrorCode
} from "@requena-bots/sandbox";
import {
  asSecurityZoneId,
  BotPatchSchema,
  BotProfileSchema,
  CreateApprovalRequestSchema,
  CreateApprovalRuleRequestSchema,
  CreateBotMemoryRequestSchema,
  CreateKnowledgeProposalRequestSchema,
  CreateSessionRequestSchema,
  DecideApprovalRequestSchema,
  EditApprovalBodySchema,
  DEFAULT_OWNER_USER,
  PendingApprovalStatusSchema,
  PutAccountMemoryRequestSchema,
  ResumeApprovalRequestSchema,
  ReviewKnowledgeRequestSchema,
  SendMessageRequestSchema,
  type BotProfile,
  type ChatStreamEvent,
  type ProviderHealthStatus,
  type SchedulerStatus
} from "@requena-bots/shared";
import {
  createPageRoutes,
  createProactivityRoutes,
  createRoutineRoutes,
  createSkillRoutes,
  isWebhookDelivery
} from "./automation-routes.js";
import {
  assertSchedulerInterval,
  DEFAULT_DAEMON_CONFIG,
  isLoopbackBind,
  loadTlsCredentials,
  type DaemonConfig,
  type TlsCredentials
} from "./config.js";
import { createDailyRoutes } from "./daily-routes.js";
import { createExpenseRoutes } from "./expense-routes.js";
import { DockerCliTransport } from "./docker-transport.js";
import { createFileRoutes } from "./file-routes.js";
import { createGoogleRoutes } from "./google-routes.js";
import {
  createHookRoutes,
  createIntegrationRoutes,
  createMcpRoutes,
  createProviderEndpointRoutes,
  createSandboxRoutes,
  createVaultRoutes,
  isGovernedPath
} from "./governed-routes.js";
import {
  isAuthorized,
  isTrustedHostHeader,
  isTrustedHostname,
  isTrustedOrigin,
  parseBearer
} from "./network.js";
import {
  createPairingRoutes,
  isMcpDefinitionChange,
  isOwnerOnlyPath,
  isPairingExchange,
  MAX_PAIRING_EXCHANGE_BYTES
} from "./pairing-routes.js";
import { createInboxRoutes, isUploadRoute, MAX_UPLOAD_BODY_BYTES } from "./inbox-routes.js";
import {
  json,
  param,
  route,
  type RequestContext,
  type Route,
  type RouteResult
} from "./routing.js";
import { createVoiceRoutes, MAX_VOICE_BODY_BYTES, VOICE_TRANSCRIBE_PATH } from "./voice-routes.js";
import { SandboxEgressProxy } from "./sandbox-egress-proxy.js";
import { DaemonScheduler } from "./scheduler.js";
import { SseWriter } from "./sse.js";
import { createTailscaleRunner, createTailscaleServe, type TailscaleRunner } from "./tailscale.js";

/**
 * Any bind host other than 127.0.0.1 requires a non-empty `bearerToken` and TLS credentials, from
 * `tls` or the config paths. `dangerouslyAllowUnauthenticatedLan` and `allowInsecureLanForTests`
 * waive one requirement each, for tests and local development only. `maxSseQueueBytes` bounds the
 * events held for a slow SSE client before it is disconnected.
 *
 * The sandbox, MCP, vault, hook, rule, skill, routine, page, file, daily view, notification, watch, and
 * proactivity routes always require a configured `bearerToken`, even on loopback. A webhook delivery carries the secret of its trigger
 * instead. `dangerouslyAllowUnauthenticatedGovernedRoutesForTests` opens them on a daemon without
 * a token, for unit tests only. `allowStdioMcpServers` is an administrative switch, off by default:
 * a stdio MCP server runs a local command with the rights of the daemon.
 *
 * With a `bearerToken`, the token of a paired device opens the same routes, except `/api/pairing`
 * and `/api/google`, which only the daemon token opens, and MCP server definitions while stdio
 * servers are allowed. A phone claims a ticket and polls for its token without any credential.
 *
 * `schedulerIntervalMs` starts due routines on that interval while the daemon listens, and 0, the
 * default, leaves that to `POST /api/routines/tick`. `GET /api/health` reports the scheduler only to a
 * verified `bearerToken`, so a daemon without one never does. `autoStartOrbStack` lets a zone that
 * wakes start a stopped OrbStack, and is off by default.
 *
 * `sandboxTransport`, `mcpTransport`, `egressTransport`, and `egressResolver` replace the real
 * Docker, MCP, network, and DNS access, and `allowLoopbackEgressForTests` permits plain HTTP egress
 * to 127.0.0.1. All five are for tests, and so is `runTailscale`, which replaces the Tailscale CLI.
 */
export interface DaemonServerOptions {
  readonly databasePath: string;
  readonly config?: Partial<DaemonConfig>;
  readonly bearerToken?: string | undefined;
  readonly dangerouslyAllowUnauthenticatedLan?: boolean;
  readonly tls?: TlsCredentials;
  readonly allowInsecureLanForTests?: boolean;
  readonly maxSseQueueBytes?: number;
  readonly providers?: ProviderRegistry;
  readonly captureShellExcerpts?: boolean;
  readonly logError?: (error: unknown) => void;
  readonly schedulerIntervalMs?: number;
  readonly autoStartOrbStack?: boolean;
  readonly sandboxTransport?: ContainerRuntimeTransport;
  readonly vaultMasterKey?: Uint8Array;
  readonly allowStdioMcpServers?: boolean;
  readonly dangerouslyAllowUnauthenticatedGovernedRoutesForTests?: boolean;
  readonly egressTransport?: EgressTransport;
  readonly egressResolver?: EgressResolver;
  readonly mcpTransport?: McpTransport;
  readonly allowLoopbackEgressForTests?: boolean;
  readonly voice?: VoiceEngines;
  readonly runTailscale?: TailscaleRunner;
}

export interface DaemonAddress {
  readonly host: string;
  readonly port: number;
  readonly url: string;
}

export interface DaemonServer {
  readonly controlPlane: DurableControlPlane;
  readonly sandboxes: SandboxZoneManager;
  listen(): Promise<DaemonAddress>;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: readonly string[] = []
  ) {
    super(message);
  }
}

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const HEALTH_CACHE_MS = 30_000;
const SSE_HEARTBEAT_MS = 15_000;
const DEFAULT_MAX_SSE_QUEUE_BYTES = 8 * 1024 * 1024;
const HEALTH_PATH = "/api/health";

const ERROR_STATUS: Readonly<Record<ControlPlaneErrorCode, number>> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  upstream_failed: 502
};

const SANDBOX_ERROR_STATUS: Readonly<Record<SandboxErrorCode, number>> = {
  invalid: 400,
  not_found: 404,
  conflict: 409,
  unavailable: 503
};

function matchSegments(
  pattern: readonly string[],
  segments: readonly string[]
): Readonly<Record<string, string>> | undefined {
  if (pattern.length !== segments.length) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (const [index, expected] of pattern.entries()) {
    const actual = segments[index] ?? "";
    if (expected.startsWith(":")) {
      if (actual.length === 0) {
        return undefined;
      }
      params[expected.slice(1)] = actual;
    } else if (expected !== actual) {
      return undefined;
    }
  }
  return params;
}

function decodePath(pathname: string): readonly string[] {
  try {
    return pathname.split("/").map(decodeURIComponent);
  } catch {
    throw new HttpError(400, "invalid", "The request path is not valid percent-encoded UTF-8.");
  }
}

async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const mediaType = request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new HttpError(415, "unsupported_media_type", "Send the body as application/json.");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) {
      throw new HttpError(413, "payload_too_large", `The body exceeds ${maxBytes} bytes.`);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid", "The body is not valid JSON.");
  }
}

function hasBody({ headers }: IncomingMessage): boolean {
  return (
    headers["transfer-encoding"] !== undefined || (headers["content-length"] ?? "0") !== "0"
  );
}

function toHttpError(error: unknown): HttpError | undefined {
  if (error instanceof HttpError) {
    return error;
  }
  if (error instanceof SandboxZoneError) {
    return new HttpError(SANDBOX_ERROR_STATUS[error.code], error.code, error.message);
  }
  return error instanceof ControlPlaneError
    ? new HttpError(ERROR_STATUS[error.code], error.code, error.message, error.issues)
    : undefined;
}

function resolveHttpUser(
  context: Pick<RequestContext, "hasVerifiedBearer">,
  requestedUser: string | undefined
): string | undefined {
  if (!context.hasVerifiedBearer) {
    return requestedUser;
  }
  if (requestedUser !== undefined && requestedUser !== DEFAULT_OWNER_USER) {
    throw new HttpError(403, "forbidden", "Cannot act as another user on an authenticated daemon.");
  }
  return DEFAULT_OWNER_USER;
}

function createRoutes(
  controlPlane: DurableControlPlane,
  checkProviders: () => Promise<readonly ProviderHealthStatus[]>,
  getSchedulerStatus: () => SchedulerStatus
): readonly Route[] {
  return [
    route("GET", HEALTH_PATH, async ({ isAuthenticated, hasVerifiedBearer }) =>
      json({
        status: "ok",
        authenticated: isAuthenticated,
        ...(isAuthenticated ? { providers: await checkProviders() } : {}),
        ...(hasVerifiedBearer ? { scheduler: getSchedulerStatus() } : {})
      })
    ),

    route("GET", "/api/bots", () => json({ bots: controlPlane.listBots() })),
    route("POST", "/api/bots", async (context) => {
      const bot = parseInput(BotProfileSchema, await context.readBody());
      if (
        bot.proactivity.enabled ||
        bot.providerEndpointId !== undefined ||
        (bot.fallbackChain?.length ?? 0) > 0
      ) {
        context.requireGovernedAccess();
      }
      return json(controlPlane.registerBot(bot), 201);
    }),
    route("PATCH", "/api/bots/:id", async (context) => {
      const id = param(context, "id");
      const patch = parseInput(BotPatchSchema, await context.readBody());
      const current = controlPlane.listBots().find((bot) => bot.id === id);
      const hasEndpointConfig =
        current !== undefined &&
        (current.providerEndpointId !== undefined || (current.fallbackChain?.length ?? 0) > 0);
      if (
        patch.proactivity !== undefined ||
        patch.providerEndpointId !== undefined ||
        patch.fallbackChain !== undefined ||
        (hasEndpointConfig && (patch.provider !== undefined || patch.modelHint !== undefined))
      ) {
        context.requireGovernedAccess();
      }
      return json(controlPlane.patchBot(id, patch));
    }),

    route("GET", "/api/sessions", () => json({ sessions: controlPlane.listSessions() })),
    route("POST", "/api/sessions", async (context) =>
      json(
        controlPlane.createSession(
          parseInput(CreateSessionRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("GET", "/api/sessions/:id", (context) => {
      const detail = controlPlane.getSession(param(context, "id"));
      return json(
        context.hasGovernedAccess
          ? detail
          : { ...detail, messages: detail.messages.map(withoutPrivateFiles) }
      );
    }),
    route("POST", "/api/sessions/:id/messages", async (context) => {
      const request = parseInput(SendMessageRequestSchema, await context.readBody());
      if ((request.attachments?.length ?? 0) > 0) {
        context.requireGovernedAccess();
      }
      const user = resolveHttpUser(context, request.user);
      return {
        kind: "sse",
        events: controlPlane.sendMessage(
          param(context, "id"),
          { ...request, ...(user === undefined ? {} : { user }) },
          {
            allowActions: context.hasGovernedAccess,
            allowVaultEndpoints: context.hasGovernedAccess,
            allowAttachments: context.hasGovernedAccess
          }
        )
      };
    }),
    route("POST", "/api/sessions/:id/approvals/:approvalId/resume", async (context) => {
      context.requireGovernedAccess();
      const request = parseInput(ResumeApprovalRequestSchema, await context.readOptionalBody());
      const user = resolveHttpUser(context, request.user) ?? request.user;
      const cancel = new AbortController();
      return {
        kind: "sse",
        events: controlPlane.resumeApproval(
          param(context, "id"),
          param(context, "approvalId"),
          { ...request, user },
          {
            allowActions: true,
            allowVaultEndpoints: true,
            allowAttachments: true,
            signal: cancel.signal
          }
        ),
        onDisconnect: () => cancel.abort()
      };
    }),
    route("POST", "/api/sessions/:id/compact", async (context) =>
      json(await controlPlane.compactSession(param(context, "id")))
    ),
    route("POST", "/api/sessions/:id/reset", (context) =>
      json({ session: controlPlane.resetSession(param(context, "id")) })
    ),

    route("GET", "/api/memory", (context) =>
      json(controlPlane.getMemory(context.query.get("botId") ?? undefined))
    ),
    route("PUT", "/api/memory/account/:key", async (context) =>
      json(
        controlPlane.putAccountFact(
          param(context, "key"),
          parseInput(PutAccountMemoryRequestSchema, await context.readBody())
        )
      )
    ),
    route("POST", "/api/memory/bots/:botId", async (context) =>
      json(
        controlPlane.addBotMemory(
          param(context, "botId"),
          parseInput(CreateBotMemoryRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("GET", "/api/memory/knowledge", () =>
      json({ knowledge: controlPlane.listKnowledge() })
    ),
    route("POST", "/api/memory/knowledge", async (context) =>
      json(
        controlPlane.proposeKnowledge(
          parseInput(CreateKnowledgeProposalRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("POST", "/api/memory/knowledge/:id/review", async (context) =>
      json(
        controlPlane.reviewKnowledge(
          param(context, "id"),
          parseInput(ReviewKnowledgeRequestSchema, await context.readBody())
        )
      )
    ),

    route("GET", "/api/approvals", (context) => {
      const status = context.query.get("status");
      return json({
        approvals: controlPlane.listApprovals(
          status === null ? undefined : parseInput(PendingApprovalStatusSchema, status)
        )
      });
    }),
    route("POST", "/api/approvals", async (context) => {
      const outcome = controlPlane.requestApproval(
        parseInput(CreateApprovalRequestSchema, await context.readBody())
      );
      return json(outcome, outcome.approval === undefined || outcome.isReplay === true ? 200 : 201);
    }),
    route("POST", "/api/approvals/:id/decide", async (context) => {
      const approvalId = param(context, "id");
      if (controlPlane.isGovernedApproval(approvalId)) {
        context.requireGovernedAccess();
      }
      const request = parseInput(DecideApprovalRequestSchema, await context.readBody());
      const user = resolveHttpUser(context, request.user) ?? request.user;
      return json(controlPlane.decideApproval(approvalId, request.action, user));
    }),

    route("POST", "/api/approvals/:id/edit", async (context) => {
      context.requireGovernedAccess();
      const { user, ...edit } = parseInput(EditApprovalBodySchema, await context.readBody());
      return json(
        controlPlane.editApproval(param(context, "id"), edit, resolveHttpUser(context, user) ?? user)
      );
    }),

    route("GET", "/api/rules", () => json({ rules: controlPlane.listApprovalRules() })),
    route("POST", "/api/rules", async (context) =>
      json(
        controlPlane.addApprovalRule(
          parseInput(CreateApprovalRuleRequestSchema, await context.readBody())
        ),
        201
      )
    ),

    route("GET", "/api/audit", (context) => {
      const format = context.query.get("format") ?? "json";
      if (format === "csv") {
        return {
          kind: "csv",
          filename: "requena-audit.csv",
          text: controlPlane.exportAuditCsv()
        };
      }
      if (format !== "json") {
        throw new HttpError(400, "invalid", "Audit format must be 'json' or 'csv'.");
      }
      return json({ events: controlPlane.listAudit() });
    }),
    route("GET", "/api/telemetry", () => json({ events: controlPlane.listActionRecordings() }))
  ];
}

function createWorkspaceResolver(databasePath: string): (bot: BotProfile) => string {
  const root = join(dirname(resolve(databasePath)), "workspaces");
  return (bot) => {
    const label = bot.securityZoneId.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40);
    const hash = createHash("sha256").update(bot.securityZoneId).digest("hex").slice(0, 12);
    const directory = join(root, `${label}-${hash}`);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return directory;
  };
}

function createProviderHealthCache(
  providers: ProviderRegistry
): () => Promise<readonly ProviderHealthStatus[]> {
  let cached:
    | { readonly at: number; readonly result: Promise<readonly ProviderHealthStatus[]> }
    | undefined;
  return () => {
    if (cached === undefined || performance.now() - cached.at > HEALTH_CACHE_MS) {
      cached = { at: performance.now(), result: providers.checkAllHealth() };
    }
    return cached.result;
  };
}

/**
 * Creates the local HTTP + SSE daemon. A turn keeps running and is persisted if its SSE client
 * disconnects or is disconnected for reading too slowly.
 *
 * Two boundaries separate model turns from command execution. The provider CLIs (Codex, Claude,
 * Antigravity) run read-only on the host, each in the workspace directory of its bot, on purpose:
 * they need the subscription logins of the owner, which must never enter a container. Commands run
 * through `SandboxZoneManager.runInZone`, inside the container of the bot's security zone, with no
 * environment, mounts, or credentials of the host, and never fall back to the host.
 *
 * The bots of a message may act through MCP, their pages, and their sandbox only if its sender set
 * `acceptToolEvents` and has governed access, because those are the same actions that the governed
 * routes protect.
 */
export function createDaemonServer(options: DaemonServerOptions): DaemonServer {
  const config: DaemonConfig = { ...DEFAULT_DAEMON_CONFIG, ...options.config };
  const token = options.bearerToken?.trim() ?? "";
  if (
    !isLoopbackBind(config) &&
    token.length === 0 &&
    options.dangerouslyAllowUnauthenticatedLan !== true
  ) {
    throw new Error(`Binding to ${config.bindHost} requires a non-empty bearer token.`);
  }
  const tls = options.tls ?? loadTlsCredentials(config);
  if (
    !isLoopbackBind(config) &&
    tls === undefined &&
    options.allowInsecureLanForTests !== true
  ) {
    throw new Error(
      `Binding to ${config.bindHost} requires TLS, because bearer tokens must not cross the network in plaintext. Set --tls-cert and --tls-key, or keep 127.0.0.1 behind an HTTPS proxy such as 'tailscale serve'.`
    );
  }
  const schedulerIntervalMs = assertSchedulerInterval(options.schedulerIntervalMs ?? 0);
  const server =
    tls === undefined ? createHttpServer() : createHttpsServer({ cert: tls.cert, key: tls.key });

  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const providers = options.providers ?? createDefaultProviderRegistry();
  const voice = options.voice ?? createVoiceEngines();
  const controlPlane = new DurableControlPlane({
    databasePath: options.databasePath,
    providers,
    captureShellExcerpts: options.captureShellExcerpts ?? false,
    resolveWorkingDirectory: createWorkspaceResolver(options.databasePath),
    allowLoopbackEgressForTests: options.allowLoopbackEgressForTests ?? false,
    ...(options.vaultMasterKey === undefined ? {} : { vaultMasterKey: options.vaultMasterKey }),
    allowStdioMcpServers: options.allowStdioMcpServers ?? false,
    resolveVoicePrompt: (character) => voice.resolvePrompt(character),
    ...(options.egressTransport === undefined ? {} : { egressTransport: options.egressTransport }),
    ...(options.egressResolver === undefined ? {} : { egressResolver: options.egressResolver }),
    ...(options.mcpTransport === undefined ? {} : { mcpTransport: options.mcpTransport }),
    sandboxExecutor: (_botId, zoneId, command) =>
      sandboxes.runInZone(asSecurityZoneId(zoneId), command)
  });
  const egressProxy: SandboxEgressProxy = new SandboxEgressProxy({
    ...(options.egressResolver === undefined ? {} : { resolveHost: options.egressResolver }),
    readPolicy: (zoneId) => sandboxes.getRegisteredZone(asSecurityZoneId(zoneId)),
    onBlocked: ({ zoneId, destination, reason }) =>
      controlPlane.auditSandbox(
        `Blocked egress of sandbox zone '${zoneId}' to '${destination}'. ${reason}`
      )
  });
  const sandboxTransport =
    options.sandboxTransport ??
    new DockerCliTransport({
      egressProxy,
      autoStartOrbStack: options.autoStartOrbStack ?? false
    });
  const sandboxes: SandboxZoneManager = new SandboxZoneManager(new ZoneContainerDriver(sandboxTransport), {
    persistPolicy: (spec) => controlPlane.saveSandboxPolicy(spec)
  });
  for (const zone of controlPlane.loadSandboxZones()) {
    sandboxes.registerZone(zone);
  }
  const scheduler = new DaemonScheduler({
    intervalMs: schedulerIntervalMs,
    tick: () => controlPlane.tickRoutines(),
    logError
  });
  const deviceStreams = new Map<ServerResponse, string>();
  const disconnectRevokedDevices = (): void => {
    for (const [response, deviceId] of deviceStreams) {
      if (!controlPlane.pairing.isActive(deviceId)) {
        response.destroy();
      }
    }
  };
  const boundAddress = (): AddressInfo => {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The daemon did not bind to a TCP port.");
    }
    return address;
  };
  const getServePort = (): number => {
    if (!isLoopbackBind(config) || tls !== undefined) {
      throw new ControlPlaneError(
        "conflict",
        "Automatic Tailscale setup needs the daemon on 127.0.0.1 without its own TLS certificate."
      );
    }
    return boundAddress().port;
  };
  const routes = [
    ...createRoutes(controlPlane, createProviderHealthCache(providers), () =>
      scheduler.getSchedulerStatus()
    ),
    ...createVoiceRoutes(voice),
    route("GET", "/api/subscriptions/:provider", async (context) => {
      if (!context.hasVerifiedBearer) throw new HttpError(401, "unauthorized", "Sign in first.");
      const provider = parseInput(SubscriptionProviderSchema, param(context,"provider"));
      const details = await providers.get(provider).subscription?.();
      return json(SubscriptionSnapshotSchema.parse(details ?? {models: [], windows: [], checkedAt: Date.now()}));
    }),
    ...createSandboxRoutes(controlPlane, { zones: sandboxes, transport: sandboxTransport }),
    ...createMcpRoutes(controlPlane),
    ...createIntegrationRoutes(controlPlane),
    ...createGoogleRoutes(controlPlane, token),
    ...createVaultRoutes(controlPlane),
    ...createProviderEndpointRoutes(controlPlane),
    ...createHookRoutes(controlPlane),
    ...createSkillRoutes(controlPlane),
    ...createRoutineRoutes(controlPlane),
    ...createProactivityRoutes(controlPlane),
    ...createPageRoutes(controlPlane),
    ...createDailyRoutes(controlPlane),
    ...createExpenseRoutes(controlPlane),
    ...createPairingRoutes(
      controlPlane,
      disconnectRevokedDevices,
      createTailscaleServe(options.runTailscale ?? createTailscaleRunner()),
      getServePort
    ),
    ...createInboxRoutes(controlPlane),
    ...createFileRoutes(controlPlane)
  ];
  const streams = new Set<Promise<void>>();

  function applyNetworkPolicy(request: IncomingMessage, response: ServerResponse): void {
    const allowPrivate = config.allowPrivateNetworkClients;
    if (!isTrustedHostname(request.socket.remoteAddress ?? "", allowPrivate)) {
      throw new HttpError(403, "forbidden", "This client address is not allowed.");
    }
    if (token.length === 0 && !isTrustedHostHeader(request.headers.host, allowPrivate)) {
      throw new HttpError(403, "forbidden", "This Host header is not allowed.");
    }
    response.setHeader("Vary", "Origin");
    const { origin } = request.headers;
    if (origin === undefined) {
      return;
    }
    if (!isTrustedOrigin(origin, allowPrivate)) {
      throw new HttpError(403, "forbidden", "This origin is not allowed.");
    }
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
  }

  function writePreflight(request: IncomingMessage, response: ServerResponse): void {
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.setHeader("Access-Control-Max-Age", "600");
    if (request.headers["access-control-request-private-network"] === "true") {
      response.setHeader("Access-Control-Allow-Private-Network", "true");
    }
    response.writeHead(204).end();
  }

  function isOwner(request: IncomingMessage): boolean {
    return token.length > 0 && isAuthorized(request.headers.authorization, token);
  }

  function pairedDeviceId(request: IncomingMessage): string | undefined {
    return token.length === 0 || isOwner(request)
      ? undefined
      : controlPlane.pairing.authenticate(parseBearer(request.headers.authorization));
  }

  function hasGovernedAccess(request: IncomingMessage): boolean {
    return token.length === 0
      ? options.dangerouslyAllowUnauthenticatedGovernedRoutesForTests === true
      : isOwner(request) || pairedDeviceId(request) !== undefined;
  }

  function assertOwner(request: IncomingMessage, deviceId: string | undefined): void {
    if (deviceId !== undefined) {
      throw new HttpError(403, "forbidden", "A paired device cannot use this route.");
    }
    if (!isOwner(request)) {
      throw new HttpError(401, "unauthorized", "This route needs the daemon token of the owner.");
    }
  }

  function assertGovernedAccess(request: IncomingMessage): void {
    if (!hasGovernedAccess(request)) {
      throw new HttpError(
        401,
        "unauthorized",
        token.length === 0
          ? "This route needs a bearer token, and this daemon has none. Restart it with REQUENA_DAEMON_TOKEN set."
          : "A valid bearer token is required."
      );
    }
  }

  function findRoute(
    method: string,
    pathname: string,
    segments: readonly string[]
  ): { readonly route: Route; readonly params: Readonly<Record<string, string>> } {
    const matches = routes.flatMap((candidate) => {
      const params = matchSegments(candidate.segments, segments);
      return params === undefined ? [] : [{ route: candidate, params }];
    });
    const match = matches.find((candidate) => candidate.route.method === method);
    if (match !== undefined) {
      return match;
    }
    throw matches.length === 0
      ? new HttpError(404, "not_found", `No such route: ${pathname}`)
      : new HttpError(405, "method_not_allowed", `${method} is not supported on ${pathname}.`);
  }

  async function writeEventStream(
    response: ServerResponse,
    { events, onDisconnect }: Extract<RouteResult, { kind: "sse" }>
  ): Promise<void> {
    const onClose = (): void => {
      if (!response.writableEnded) {
        onDisconnect?.();
      }
    };
    if (response.closed || response.destroyed) {
      onClose();
    } else {
      response.once("close", onClose);
    }
    try {
      await streamEvents(response, events);
    } finally {
      response.off("close", onClose);
    }
  }

  async function streamEvents(
    response: ServerResponse,
    events: AsyncGenerator<ChatStreamEvent, void, undefined>
  ): Promise<void> {
    const first = await events.next();
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no"
    });
    const writer = new SseWriter(
      response,
      options.maxSseQueueBytes ?? DEFAULT_MAX_SSE_QUEUE_BYTES
    );
    const sendEvent = (event: ChatStreamEvent): void =>
      writer.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const heartbeat = setInterval(() => writer.write(": keep-alive\n\n"), SSE_HEARTBEAT_MS);
    try {
      if (first.done !== true) {
        sendEvent(first.value);
      }
      for await (const event of events) {
        sendEvent(event);
      }
    } finally {
      clearInterval(heartbeat);
      writer.finish();
    }
  }

  async function writeResult(response: ServerResponse, result: RouteResult): Promise<void> {
    if (result.kind === "sse") {
      const stream = writeEventStream(response, result);
      streams.add(stream);
      try {
        await stream;
      } finally {
        streams.delete(stream);
      }
      return;
    }
    if (result.kind === "file") {
      response.writeHead(200, {
        "Content-Type": result.mimeType,
        "Content-Length": String(result.bytes.byteLength),
        "Content-Disposition": `attachment; filename="${result.filename}"`,
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store"
      });
      response.end(result.bytes);
      return;
    }
    if (result.kind === "csv") {
      response.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.filename}"`,
        "Cache-Control": "no-store"
      });
      response.end(result.text);
      return;
    }
    response.writeHead(result.status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    response.end(JSON.stringify(result.body));
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("X-Content-Type-Options", "nosniff");
    applyNetworkPolicy(request, response);
    const method = request.method ?? "GET";
    if (method === "OPTIONS") {
      writePreflight(request, response);
      return;
    }

    const [pathname = "/", search = ""] = (request.url ?? "/").split("?", 2);
    const deviceId = pairedDeviceId(request);
    const hasVerifiedBearer = isOwner(request) || deviceId !== undefined;
    const isAuthenticated = token.length === 0 || hasVerifiedBearer;
    const isExchange = isPairingExchange(method, pathname);
    const isOpen =
      (method === "GET" && pathname === HEALTH_PATH) ||
      isWebhookDelivery(method, pathname) ||
      isExchange;
    if (!isAuthenticated && !isOpen) {
      throw new HttpError(401, "unauthorized", "A valid bearer token is required.");
    }

    const segments = decodePath(pathname);
    if (!isOpen && isOwnerOnlyPath(segments)) {
      assertOwner(request, deviceId);
    }
    const requireMcpDefinitionAccess = () => {
      if (deviceId !== undefined && options.allowStdioMcpServers === true) {
        throw new HttpError(
          403,
          "forbidden",
          "A paired device cannot change MCP servers while stdio servers are allowed."
        );
      }
    };
    if (isMcpDefinitionChange(method, segments)) requireMcpDefinitionAccess();
    if (isGovernedPath(segments)) {
      assertGovernedAccess(request);
    }
    const match = findRoute(method, pathname, segments);
    const checkDevice = () => {
      if (deviceId !== undefined && !controlPlane.pairing.isActive(deviceId)) {
        throw new HttpError(401, "unauthorized", "This device was revoked.");
      }
    };
    const readBody = async (): Promise<unknown> => {
      const body = await readJsonBody(
        request,
        isExchange
          ? MAX_PAIRING_EXCHANGE_BYTES
          : method === "POST" && pathname === VOICE_TRANSCRIBE_PATH
            ? MAX_VOICE_BODY_BYTES
            : isUploadRoute(method, segments)
              ? MAX_UPLOAD_BODY_BYTES
              : MAX_BODY_BYTES
      );
      checkDevice();
      return body;
    };
    let result: RouteResult;
    try {
      result = await match.route.handle({
        params: match.params,
        query: new URLSearchParams(search),
        isAuthenticated,
        hasVerifiedBearer,
        presentedBearer: parseBearer(request.headers.authorization),
        remoteAddress: request.socket.remoteAddress ?? "",
        hasGovernedAccess: hasGovernedAccess(request),
        requireGovernedAccess: () => assertGovernedAccess(request),
        requireMcpDefinitionAccess,
        readBody,
        readOptionalBody: async () => (hasBody(request) ? readBody() : {})
      });
    } finally {
      checkDevice();
    }
    if (deviceId !== undefined && result.kind === "sse") {
      deviceStreams.set(response, deviceId);
      response.once("close", () => deviceStreams.delete(response));
    }
    await writeResult(response, result);
  }

  async function writeError(response: ServerResponse, error: unknown): Promise<void> {
    const known = toHttpError(error);
    if (known === undefined) {
      logError(error);
    }
    if (response.headersSent) {
      response.end();
      return;
    }
    const { status, code, message, issues } =
      known ?? new HttpError(500, "internal_error", "The daemon hit an internal error.");
    if (status === 401) {
      response.setHeader("WWW-Authenticate", 'Bearer realm="requena-bots"');
    }
    if (status === 413) {
      response.setHeader("Connection", "close");
    }
    await writeResult(response, {
      kind: "json",
      status,
      body: {
        error: {
          code,
          message,
          ...(issues.length === 0 ? {} : { issues }),
          ...(status === 429 ? { retry: false } : {})
        }
      }
    });
  }

  server.on("request", (request, response) => {
    void handle(request, response).catch((error: unknown) => writeError(response, error));
  });

  return {
    controlPlane,
    sandboxes,
    async listen() {
      server.listen(config.port, config.bindHost);
      await once(server, "listening");
      const address = boundAddress();
      scheduler.start();
      return {
        host: address.address,
        port: address.port,
        url: `${tls === undefined ? "http" : "https"}://${config.bindHost === "0.0.0.0" ? "127.0.0.1" : address.address}:${address.port}`
      };
    },
    async close() {
      const closed = server.listening ? once(server, "close") : undefined;
      server.close();
      await Promise.all([scheduler.stop(), egressProxy.close(), voice.dispose()]);
      await Promise.all([controlPlane.close(), sandboxes.dispose()]);
      await Promise.allSettled(streams);
      server.closeAllConnections();
      await closed;
    }
  };
}
