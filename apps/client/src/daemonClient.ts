import {
  AccountMemoryFactSchema,
  AccountMemoryKeySchema,
  AuditLogRecordSchema,
  BotMemoryEntrySchema,
  BotPatchSchema,
  BotProfileSchema,
  CreateBotMemoryRequestSchema,
  CreateSessionRequestSchema,
  DaemonStreamEventSchema,
  DEFAULT_OWNER_USER,
  DecideApprovalRequestSchema,
  isApprovalActionAllowed,
  McpApprovalParametersSchema,
  PendingApprovalRecordSchema,
  PutAccountMemoryRequestSchema,
  ReviewKnowledgeRequestSchema,
  SendMessageRequestSchema,
  SessionDetailSchema,
  SessionRecordSchema,
  SubscriptionProviderSchema,
  TeamKnowledgeProposalSchema,
  type ApprovalUserAction,
  type BotMemoryCategory,
  type BotPatch,
  type BotProfile,
  type DaemonStreamEvent,
  type PendingApprovalRecord,
  type ProviderHealthStatus,
  type ReviewKnowledgeRequest
} from "@requena-bots/shared";
import { governed } from "./governed.js";
import { INITIAL_CLIENT_SHELL } from "./index.js";

export const tokenPrompt = "Enter your Daemon Bearer Token in Settings to manage governed features";
export const rateLimit = "429 · Automation run rate limit exceeded. This run will not be retried.";

export interface Connection {
  url: string;
  token: string;
}

export const localDaemon: Connection = { url: INITIAL_CLIENT_SHELL.daemonBaseUrl, token: "" };

export function daemonOrigin(value: string) {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))
    )
  ) {
    throw new Error("Enter an HTTPS daemon origin or a local loopback URL without a path or credentials.");
  }
  return url.origin;
}

export function canDecide(record: PendingApprovalRecord, action: ApprovalUserAction) {
  if (action === "always_allow" && /^mcp\./i.test(record.actionKey)) {
    const parsed = McpApprovalParametersSchema.safeParse(record.parameters);
    if (!parsed.success || !parsed.data.target.skillHash || !parsed.data.target.destination) return false;
  }
  return (
    record.status === "pending" &&
    isApprovalActionAllowed(action, {
      isGroupChat: record.isGroupChat,
      isOriginatingUser: record.originatingUser === DEFAULT_OWNER_USER
    })
  );
}

export class DaemonError extends Error {
  override name = "DaemonError";
}

async function errorMessage(response: Response, token: string) {
  if (response.status === 401) return tokenPrompt;
  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== "object" || !("error" in body)) return;
  const { error } = body;
  if (
    !error ||
    typeof error !== "object" ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !("message" in error) ||
    typeof error.message !== "string" ||
    !error.message.trim()
  )
    return;
  const issues = "issues" in error ? error.issues : undefined;
  const detail =
    Array.isArray(issues) && issues.every((issue) => typeof issue === "string") ? issues.join("; ") : "";
  const message = detail ? error.message + " " + detail : error.message;
  const safe = token ? message.replaceAll(token, "[redacted]") : message;
  return response.status === 429 ? "429 · " + safe + " · This run will not be retried." : safe;
}

function segment(value: string) {
  if (value === "." || value === "..") throw new Error("Choose a different identifier.");
  return encodeURIComponent(value);
}

function field(value: unknown, key: string): unknown {
  if (value && typeof value === "object" && key in value) return Reflect.get(value, key);
  throw new Error("Incomplete daemon response. Check the daemon version.");
}

function parseHealth(value: unknown): ProviderHealthStatus[] {
  if (field(value, "status") !== "ok") throw new Error("Daemon health check failed.");
  if (field(value, "authenticated") !== true) throw new Error("Check the bearer token in Settings.");
  const providers = field(value, "providers");
  if (!Array.isArray(providers)) throw new Error("Missing provider health.");
  return providers.map((item: unknown) => {
    const provider = SubscriptionProviderSchema.parse(field(item, "provider"));
    const available = field(item, "available");
    const detail = field(item, "detail");
    const binaryOrSdk = field(item, "binaryOrSdk");
    if (typeof available !== "boolean" || typeof detail !== "string" || typeof binaryOrSdk !== "string")
      throw new Error("Invalid provider health.");
    return { provider, available, detail, binaryOrSdk };
  });
}

const streamTimeout = 45_000;
const interrupted = "Turn interrupted. Reload the session before retrying.";

function deadline(ms: number, ...sources: (AbortSignal | undefined)[]) {
  const controller = new AbortController();
  const signals = sources.filter((s): s is AbortSignal => !!s);
  const abort = () => controller.abort();
  for (const signal of signals) {
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout>;
  function reset() {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new Error(ms === streamTimeout ? interrupted : "Request timed out.")),
      ms
    );
  }
  reset();
  return {
    signal: controller.signal,
    reset,
    dispose() {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener("abort", abort);
    }
  };
}

export async function readEvents(
  body: ReadableStream<Uint8Array>,
  emit: (e: DaemonStreamEvent) => void,
  requestTimeout?: ReturnType<typeof deadline>
) {
  const reader = body.getReader();
  const timeout = requestTimeout ?? deadline(streamTimeout);
  const cancel = () => void reader.cancel().catch(() => undefined);
  timeout.signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = "";
  let lines: string[] = [];
  function line(text: string) {
    if (text.startsWith("data:")) lines.push(text.slice(5).replace(/^ /, ""));
    if (text === "" && lines.length) {
      const parsed = DaemonStreamEventSchema.safeParse(JSON.parse(lines.join("\n")));
      if (!parsed.success) throw new Error("Invalid event from daemon.");
      lines = [];
      emit(parsed.data);
    }
  }
  try {
    for (;;) {
      if (timeout.signal.aborted) throw timeout.signal.reason;
      const { value, done } = await reader.read();
      if (timeout.signal.aborted) throw timeout.signal.reason;
      if (value?.length) timeout.reset();
      buffer += decoder.decode(value, { stream: !done });
      const parts = buffer.split(/\r\n|\n|\r(?!$)/);
      buffer = parts.pop() ?? "";
      for (const part of parts) line(part);
      if (done) {
        if (buffer.endsWith("\r")) line(buffer.slice(0, -1));
        if (lines.length || buffer.startsWith("data:")) throw new Error(interrupted);
        return;
      }
    }
  } finally {
    timeout.signal.removeEventListener("abort", cancel);
    if (!requestTimeout) timeout.dispose();
    cancel();
    reader.releaseLock();
  }
}

export function daemonClient(connection: Connection, signal?: AbortSignal, transport = fetch) {
  const origin = daemonOrigin(connection.url);
  const token = connection.token.trim();
  async function request<T>(
    path: string,
    consume: (response: Response, timeout: ReturnType<typeof deadline>) => Promise<T>,
    method = "GET",
    data?: unknown,
    turn?: AbortSignal,
    stream = false
  ) {
    const timeout = deadline(stream ? streamTimeout : method === "GET" ? 12000 : 120000, signal, turn);
    try {
      const headers = new Headers();
      if (token) headers.set("Authorization", "Bearer " + token);
      if (data !== undefined) headers.set("Content-Type", "application/json");
      if (stream) headers.set("Accept", "text/event-stream");
      const response = await transport(origin + "/api/" + path, {
        method,
        headers,
        body: data === undefined ? null : JSON.stringify(data),
        signal: timeout.signal,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer"
      });
      if (!response.ok) {
        const message: Record<number, string> = {
          400: "Check the submitted values.",
          429: rateLimit,
          503: "Service unavailable. For sandbox actions, start OrbStack or Docker Desktop.",
          403: "Permission denied. Check the origin and approval owner.",
          404: "Record unavailable. Refresh the connection.",
          409: "The session is busy or this record changed. Refresh and retry.",
          413: "Message too long. Send a shorter message."
        };
        const detail = await errorMessage(response, token);
        throw new DaemonError(
          detail ?? message[response.status] ?? "Daemon request failed (" + response.status + ")."
        );
      }
      return await consume(response, timeout);
    } finally {
      timeout.dispose();
    }
  }
  function json(path: string, method?: string, data?: unknown, turn?: AbortSignal): Promise<unknown> {
    return request(path, (response) => response.json(), method, data, turn);
  }
  const sessionPath = (id: string) => "sessions/" + segment(id);
  return {
    ...governed(json, segment),
    health: async () => parseHealth(await json("health")),
    bots: async () => BotProfileSchema.array().parse(field(await json("bots"), "bots")),
    createBot: async (bot: BotProfile) =>
      BotProfileSchema.parse(await json("bots", "POST", BotProfileSchema.parse(bot))),
    patchBot: async (id: string, patch: BotPatch) =>
      BotProfileSchema.parse(await json("bots/" + segment(id), "PATCH", BotPatchSchema.parse(patch))),
    sessions: async () => SessionRecordSchema.array().parse(field(await json("sessions"), "sessions")),
    createSession: async (botIds: string[], turn?: AbortSignal, title?: string) =>
      SessionRecordSchema.parse(
        await json("sessions", "POST", CreateSessionRequestSchema.parse({ botIds, title }), turn)
      ),
    session: async (id: string, turn?: AbortSignal) =>
      SessionDetailSchema.parse(await json(sessionPath(id), "GET", undefined, turn)),
    compact: async (id: string) => {
      const result = await json(sessionPath(id) + "/compact", "POST");
      return {
        session: SessionRecordSchema.parse(field(result, "session")),
        compacted: field(result, "compacted") === true
      };
    },
    reset: async (id: string) =>
      SessionRecordSchema.parse(field(await json(sessionPath(id) + "/reset", "POST"), "session")),
    async send(
      id: string,
      botId: string,
      content: string,
      emit: (e: DaemonStreamEvent) => void,
      turnSignal?: AbortSignal,
      members?: readonly string[]
    ) {
      return request(
        sessionPath(id) + "/messages",
        async (response, timeout) => {
          if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream"))
            throw new Error("Expected an event stream from the daemon.");
          let turn: string | undefined;
          let speaker: string | undefined;
          let next: string | undefined;
          let depth = 0;
          let completed = false;
          let failed = false;
          const seen = new Set<string>();
          const unexpected = () => {
            throw new Error("Unexpected turn event.");
          };
          await readEvents(
            response.body,
            (event) => {
              if (failed || ("sessionId" in event && event.sessionId !== id)) unexpected();
              if (event.type === "bot_handoff") {
                if (
                  !completed ||
                  event.turnId !== turn ||
                  event.fromBotId !== speaker ||
                  event.toBotId === speaker ||
                  event.depth !== depth + 1 ||
                  (members && !members.includes(event.toBotId))
                )
                  unexpected();
                depth = event.depth;
                completed = false;
                next = event.toBotId;
                turn = undefined;
              } else if (event.type === "turn_started") {
                if (
                  turn ||
                  seen.has(event.turnId) ||
                  event.userMessage.sessionId !== id ||
                  (members && !members.includes(event.botId)) ||
                  (next && event.botId !== next)
                )
                  unexpected();
                seen.add(event.turnId);
                speaker = event.botId;
                turn = event.turnId;
                next = undefined;
              } else {
                if (completed || (turn !== undefined && turn !== event.turnId)) unexpected();
                if (event.type === "error") failed = true;
                else if (!turn) throw new Error(interrupted);
                if (
                  event.type === "approval_required" &&
                  (event.approval.sessionId !== id ||
                    event.approval.turnId !== turn ||
                    event.approval.botId !== speaker)
                )
                  unexpected();
                if (event.type === "turn_completed") {
                  if (
                    event.message.sessionId !== id ||
                    event.message.role !== "assistant" ||
                    (event.message.authorBotId && event.message.authorBotId !== speaker)
                  )
                    unexpected();
                  completed = true;
                }
              }
              emit(event);
            },
            timeout
          );
          if (!failed && !completed) throw new Error(interrupted);
        },
        "POST",
        SendMessageRequestSchema.parse({ content, botId }),
        turnSignal,
        true
      );
    },
    async memory(botId: string) {
      const value = await json("memory?botId=" + encodeURIComponent(botId));
      return {
        account: AccountMemoryFactSchema.array().parse(field(value, "account")),
        bots: BotMemoryEntrySchema.array().parse(field(value, "bots")),
        knowledge: TeamKnowledgeProposalSchema.array().parse(field(value, "knowledge"))
      };
    },
    putFact: async (key: string, value: string) =>
      AccountMemoryFactSchema.parse(
        await json(
          "memory/account/" + segment(AccountMemoryKeySchema.parse(key)),
          "PUT",
          PutAccountMemoryRequestSchema.parse({ value })
        )
      ),
    addMemory: async (botId: string, category: BotMemoryCategory, content: string) =>
      BotMemoryEntrySchema.parse(
        await json(
          "memory/bots/" + segment(botId),
          "POST",
          CreateBotMemoryRequestSchema.parse({ category, content })
        )
      ),
    review: async (id: string, status: ReviewKnowledgeRequest["status"]) =>
      TeamKnowledgeProposalSchema.parse(
        await json(
          "memory/knowledge/" + segment(id) + "/review",
          "POST",
          ReviewKnowledgeRequestSchema.parse({ status })
        )
      ),
    approvals: async () =>
      PendingApprovalRecordSchema.array().parse(field(await json("approvals?status=pending"), "approvals")),
    async decide(record: PendingApprovalRecord, action: ApprovalUserAction) {
      if (!canDecide(record, action)) throw new Error("This approval action is unavailable.");
      return PendingApprovalRecordSchema.parse(
        await json(
          "approvals/" + segment(record.id) + "/decide",
          "POST",
          DecideApprovalRequestSchema.parse({ action })
        )
      );
    },
    audit: async () => AuditLogRecordSchema.array().parse(field(await json("audit"), "events")),
    csv: () => request("audit?format=csv", (response) => response.blob())
  };
}

export type Daemon = ReturnType<typeof daemonClient>;
