import { z } from "zod";
import {
  TodaySnapshotSchema,
  NotificationRecordSchema,
  WebWatchRecordSchema,
  WebWatchCheckResultSchema,
  CreateWebWatchRequestSchema,
  PatchWebWatchRequestSchema,
  MemorySearchRequestSchema,
  MemorySearchResultSchema,
  MAX_MEMORY_SEARCH_RESULTS,
  PatchBotMemoryRequestSchema,
  MemoryProposalRecordSchema,
  CreateMemoryProposalRequestSchema,
  DistillMemoryRequestSchema,
  DistillMemoryResultSchema,
  type CreateWebWatchRequest,
  type PatchWebWatchRequest,
  type MemoryLayer,
  type PatchBotMemoryRequest,
  type CreateMemoryProposalRequest,
  type DistillMemoryRequest,
  AccountMemoryFactSchema,
  AccountMemoryKeySchema,
  AuditLogRecordSchema,
  BotMemoryEntrySchema,
  BotPatchSchema,
  BotProfileSchema,
  CreateBotMemoryRequestSchema,
  CreateSessionRequestSchema,
  ChatStreamEventSchema,
  DEFAULT_OWNER_USER,
  DecideApprovalRequestSchema,
  EditApprovalBodySchema,
  describePerActionApproval,
  isApprovalActionAllowed,
  IsoTimestampSchema,
  GeneratedFileRecordSchema,
  McpApprovalParametersSchema,
  PendingApprovalRecordSchema,
  PutAccountMemoryRequestSchema,
  ReviewKnowledgeRequestSchema,
  SendMessageRequestSchema,
  SessionDetailSchema,
  SessionRecordSchema,
  SubscriptionProviderSchema,
  SubscriptionSnapshotSchema,
  type AttachmentInput,
  type Effort,
  type SubscriptionProvider,
  TeamKnowledgeProposalSchema,
  type ApprovalUserAction,
  type BotMemoryCategory,
  type BotPatch,
  type BotProfile,
  type ChatStreamEvent,
  type PendingApprovalRecord,
  type ProviderHealthStatus,
  type ReviewKnowledgeRequest,
  SpeakResponseSchema,
  TranscribeResponseSchema,
  VoiceStatusSchema,
  VoiceCharactersResponseSchema,
  SwitchVoiceCharacterResponseSchema,
  type TranscribeLanguage,
  type VoiceCharacterId,
  type VoiceEmotion,
  type VoiceReplyRequest
} from "@requena-bots/shared";
import { access, iosKeychain, pairingOrigin, restoreDevice } from "./access.js";
import { connections, governed } from "./governed.js";
import { INITIAL_CLIENT_SHELL } from "./index.js";

export const tokenPrompt = "Escribe la clave (token) de tu Mac en Ajustes para usar esto";
export const rateLimit = "Demasiadas rutinas seguidas. Esta no se volverá a intentar.";

export interface Connection {
  url: string;
  token: string;
  paired?: boolean;
  sessionOnly?: boolean;
}

export const localDaemon: Connection = { url: INITIAL_CLIENT_SHELL.daemonBaseUrl, token: "" };

const shortcutTemplate = z.object({
  name: z.string().min(1),
  endpoint: z.literal("/api/inbox"),
  method: z.literal("POST"),
  body: z.record(z.unknown()),
  limits: z.object({
    maxAttachments: z.number().int().positive(),
    maxAttachmentBytes: z.number().int().positive(),
    maxTotalAttachmentBytes: z.number().int().positive(),
    maxRequestBodyBytes: z.number().int().positive()
  })
});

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
    throw new Error("Escribe la dirección HTTPS de tu Mac, o una local, sin ruta ni claves.");
  }
  return url.origin;
}

export function canDecide(record: PendingApprovalRecord, action: ApprovalUserAction) {
  if (action === "always_allow" && /^mcp\./i.test(record.actionKey)) {
    const parsed = McpApprovalParametersSchema.safeParse(record.parameters);
    if (!parsed.success || !parsed.data.target.skillHash || !parsed.data.target.destination) return false;
  }
  const context = {
    actionKey: record.actionKey,
    isGroupChat: record.isGroupChat,
    isOriginatingUser: record.originatingUser === DEFAULT_OWNER_USER
  };
  return (
    record.status === "pending" &&
    !(action === "always_allow" && describePerActionApproval(context.actionKey)) &&
    isApprovalActionAllowed(action, context)
  );
}

export class DaemonError extends Error {
  override name = "DaemonError";
  constructor(message: string, readonly status?: number) {
    super(message);
  }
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
  return response.status === 429 ? "429 · " + safe + " · No se volverá a intentar." : safe;
}

function segment(value: string) {
  if (value === "." || value === "..") throw new Error("Elige otro identificador.");
  return encodeURIComponent(value);
}

function field(value: unknown, key: string): unknown {
  if (value && typeof value === "object" && key in value) return Reflect.get(value, key);
  throw new Error("Tu Mac ha contestado a medias. Revisa que esté actualizado.");
}

function isManagedLoopbackOrigin(value: unknown): value is string {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const parsed = new URL(value);
  const port = Number(parsed.port);
  return (
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1" &&
    !parsed.username &&
    !parsed.password &&
    parsed.pathname === "/" &&
    !parsed.search &&
    !parsed.hash &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535 &&
    parsed.origin === value
  );
}

export async function desktopConnection(connection: Connection): Promise<Connection> {
  if (connection.paired) return restoreDevice(connection);
  if (connection.token || connection.url !== localDaemon.url || iosKeychain()) return connection;
  const bridge: unknown = Reflect.get(globalThis, "__TAURI_INTERNALS__");
  if (!bridge || typeof bridge !== "object" || !("invoke" in bridge) || typeof bridge.invoke !== "function")
    return connection;
  let result: unknown;
  try {
    result = await bridge.invoke("get_local_daemon_connection");
  } catch {
    return connection;
  }
  if (result && typeof result === "object") {
    const managed = "managed" in result && result.managed === true;
    const url = "url" in result ? result.url : undefined;
    const token = "token" in result ? result.token : undefined;
    if (managed && isManagedLoopbackOrigin(url) && typeof token === "string" && /^[a-f0-9]{64}$/i.test(token))
      return { url, token };
    const error = "error" in result && typeof result.error === "string" ? result.error.trim() : "";
    if (!managed && error) throw new DaemonError(error);
  }
  return connection;
}

function parseScheduler(value: unknown) {
  if (!value || typeof value !== "object" || !("scheduler" in value)) return null;
  const { scheduler } = value;
  const enabled = field(scheduler, "enabled");
  const intervalMs = field(scheduler, "intervalMs");
  const totalTicks = field(scheduler, "totalTicks");
  const lastTickAtIso = IsoTimestampSchema.nullable().parse(field(scheduler, "lastTickAtIso"));
  if (
    typeof enabled !== "boolean" ||
    typeof intervalMs !== "number" ||
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 0 ||
    typeof totalTicks !== "number" ||
    !Number.isSafeInteger(totalTicks) ||
    totalTicks < 0
  )
    throw new Error("No se entiende el estado del reloj de rutinas.");
  return { enabled, intervalMs, totalTicks, lastTickAtIso };
}

export type Scheduler = ReturnType<typeof parseScheduler>;

function parseHealth(value: unknown, paired = false) {
  if (field(value, "status") !== "ok") throw new Error("Tu Mac no responde como debería.");
  if (field(value, "authenticated") !== true)
    throw new Error(
      paired
        ? "El acceso ha caducado. Olvida este Mac y escanea otro código."
        : "Revisa la clave (token) en Ajustes."
    );
  const providers = field(value, "providers");
  if (!Array.isArray(providers)) throw new Error("Falta el estado de los modelos.");
  const statuses = providers.map((item: unknown): ProviderHealthStatus => {
    const provider = SubscriptionProviderSchema.parse(field(item, "provider"));
    const available = field(item, "available");
    const detail = field(item, "detail");
    const binaryOrSdk = field(item, "binaryOrSdk");
    if (typeof available !== "boolean" || typeof detail !== "string" || typeof binaryOrSdk !== "string")
      throw new Error("No se entiende el estado de los modelos.");
    return { provider, available, detail, binaryOrSdk };
  });
  return { providers: statuses, scheduler: parseScheduler(value) };
}

const streamTimeout = 45_000;
const interrupted = "Se ha cortado. Vuelve a cargar el chat antes de repetir.";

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
      () => controller.abort(new Error(ms === streamTimeout ? interrupted : "Tu Mac tarda demasiado en contestar.")),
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
  emit: (e: ChatStreamEvent) => void,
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
      const parsed = ChatStreamEventSchema.safeParse(JSON.parse(lines.join("\n")));
      if (!parsed.success) throw new Error("Tu Mac ha mandado algo que no se entiende.");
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
  const origin = connection.paired ? pairingOrigin(connection.url) : daemonOrigin(connection.url);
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
          400: "Revisa los datos.",
          429: rateLimit,
          503: "Ahora no está disponible. Míralo en Ajustes → Ordenador.",
          403: "No tienes permiso para esto.",
          404: "Eso ya no está. Vuelve a cargar.",
          409: "El chat está ocupado o algo ha cambiado. Vuelve a cargar y prueba otra vez.",
          413: "El mensaje es muy largo. Acórtalo."
        };
        if (connection.paired && response.status === 401)
          throw new DaemonError("El acceso ha caducado. Olvida este Mac y escanea otro código.", 401);
        if (path.startsWith("google") || path.startsWith("pairing")) {
          if (response.status === 401 || response.status === 403)
            throw new DaemonError("Acceso denegado. Revisa la conexión con tu Mac o empareja otra vez.", response.status);
          if (response.status === 429) throw new DaemonError("Demasiados intentos. Espera un poco.");
          throw new DaemonError(message[response.status] ?? "No ha funcionado. Revisa tu Mac y prueba otra vez.");
        }
        const detail = await errorMessage(response, token);
        const credential =
          data && typeof data === "object"
            ? path === "integrations/install" && "apiKey" in data
              ? data.apiKey
              : path.startsWith("vault/secrets") && "value" in data
                ? data.value
                : undefined
            : undefined;
        const safeDetail =
          typeof credential === "string" && credential
            ? detail?.replaceAll(credential, "[redacted]")
            : detail;
        throw new DaemonError(
          safeDetail ?? message[response.status] ?? "Tu Mac ha dado un error (" + response.status + ").", response.status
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
  function turnReader(
    id: string,
    emit: (event: ChatStreamEvent) => void,
    members?: readonly string[],
    resume?: { turnId?: string; botId?: string }
  ) {
    return async (response: Response, timeout: ReturnType<typeof deadline>) => {
      if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream"))
        throw new Error("Tu Mac no ha contestado como se esperaba.");
      let turn = resume?.turnId;
      let speaker = resume?.botId;
      let next: string | undefined;
      let depth = resume ? undefined : 0;
      let completed = false;
      let failed = false;
      const seen = new Set(turn ? [turn] : []);
      const unexpected = () => {
        throw new Error("La respuesta ha llegado desordenada.");
      };
      await readEvents(
        response.body,
        (event) => {
          if (failed || ("sessionId" in event && event.sessionId !== id)) unexpected();
          if (resume && !turn && !next && !seen.size && event.type !== "error") {
            if (event.type !== "tool_result") throw new Error(interrupted);
            turn = event.turnId;
            speaker = event.message.authorBotId;
            seen.add(turn);
          }
          if (event.type === "bot_handoff") {
            if (
              !completed ||
              event.turnId !== turn ||
              event.fromBotId !== speaker ||
              event.toBotId === speaker ||
              (depth !== undefined && event.depth !== depth + 1) ||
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
              (event.type === "approval_required" || event.type === "tool_approval_required") &&
              (event.approval.sessionId !== id ||
                (event.type === "approval_required" && event.approval.turnId !== turn) ||
                event.approval.botId !== speaker ||
                (event.type === "tool_approval_required" &&
                  event.toolCallId !== event.approval.toolCallId))
            )
              unexpected();
            if (
              event.type === "tool_result" &&
              (event.message.role !== "tool" ||
                event.message.sessionId !== id ||
                event.message.turnId !== turn)
            )
              unexpected();
            if (event.type === "turn_completed") {
              if (
                event.message.sessionId !== id ||
                event.message.role !== "assistant" ||
                (speaker && event.message.authorBotId && event.message.authorBotId !== speaker)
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
    };
  }
  const watchPath = (id: string) => "watches/" + segment(id);
  const botMemoryPath = (botId: string, id: string) => "memory/bots/" + segment(botId) + "/" + segment(id);
  const resolveProposal = async (id: string, action: "accept" | "dismiss") =>
    MemoryProposalRecordSchema.parse(await json("memory/proposals/" + segment(id) + "/" + action, "POST"));
  async function remove(path: string) {
    z.object({ deleted: z.literal(true) }).parse(await json(path, "DELETE"));
  }
  const sessionPath = (id: string) => "sessions/" + segment(id);
  return {
    localOwner:
      !!token &&
      !connection.paired &&
      !iosKeychain() &&
      ["127.0.0.1", "localhost"].includes(new URL(origin).hostname),
    access: access(json),
    subscription: async (provider: SubscriptionProvider) =>
      SubscriptionSnapshotSchema.parse(await json("subscriptions/" + segment(provider))),
    ...governed(json, segment),
    ...connections(json, segment),
    health: async () => parseHealth(await json("health"), connection.paired),
    bots: async () => BotProfileSchema.array().parse(field(await json("bots"), "bots")),
    createBot: async (bot: BotProfile) =>
      BotProfileSchema.parse(await json("bots", "POST", BotProfileSchema.parse(bot))),
    patchBot: async (id: string, patch: BotPatch) =>
      BotProfileSchema.parse(await json("bots/" + segment(id), "PATCH", BotPatchSchema.parse(patch))),
    sessions: async () =>
      SessionRecordSchema.array()
        .parse(field(await json("sessions"), "sessions"))
        .filter((session) => session.sessionKind === "chat"),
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
      emit: (e: ChatStreamEvent) => void,
      turnSignal?: AbortSignal,
      members?: readonly string[],
      effort?: Effort,
      voice?: VoiceReplyRequest,
      attachments?: AttachmentInput[]
    ) {
      return request(
        sessionPath(id) + "/messages",
        turnReader(id, emit, members),
        "POST",
        SendMessageRequestSchema.parse({ content, botId, acceptToolEvents: true, effort, voice, attachments }),
        turnSignal,
        true
      );
    },
    resumeApproval(
      id: string,
      approvalId: string,
      action: "allow_once" | "always_allow",
      emit: (event: ChatStreamEvent) => void,
      signal?: AbortSignal,
      expected: { turnId?: string; botId?: string; members?: readonly string[] } = {}
    ) {
      return request(
        sessionPath(id) + "/approvals/" + segment(approvalId) + "/resume",
        turnReader(id, emit, expected.members, expected),
        "POST",
        { action },
        signal,
        true
      );
    },
    files: async (sessionId?: string) => {
      const path = sessionId === undefined ? "files" : "files?sessionId=" + encodeURIComponent(sessionId);
      return GeneratedFileRecordSchema.array().parse(field(await json(path), "files"));
    },
    downloadFile: (id: string) => request("files/" + segment(id), (response) => response.blob()),
    deleteFile: async (id: string) => {
      const result = await json("files/" + segment(id), "DELETE");
      if (field(result, "deleted") !== true || field(result, "id") !== id)
        throw new Error("No sé si se ha borrado. Actualiza Archivos.");
    },
    attachment: (id: string) => request("attachments/" + segment(id), (response) => response.blob()),
    shortcutTemplate: async () => shortcutTemplate.parse(await json("inbox/shortcut-template")),
    voiceStatus: async () => VoiceStatusSchema.parse(await json("voice/status")),
    voiceCharacters: async () => VoiceCharactersResponseSchema.parse(await json("voice/characters")),
    switchVoiceCharacter: async (character: VoiceCharacterId) =>
      SwitchVoiceCharacterResponseSchema.parse(await json("voice/character", "POST", { character })),
    transcribe: async (audio: string, language: TranscribeLanguage) =>
      TranscribeResponseSchema.parse(await json("voice/transcribe", "POST", { audio, language })),
    speak: async (text: string, voice: VoiceCharacterId, emotion: VoiceEmotion) =>
      SpeakResponseSchema.parse(await json("voice/speak", "POST", { text, voice, emotion })),
    today: async () => TodaySnapshotSchema.parse(await json("today")),
    notifications: async () => z.object({
      notifications: NotificationRecordSchema.array(), unread: z.number().int().nonnegative()
    }).parse(await json("notifications")),
    readNotification: async (id: string) =>
      NotificationRecordSchema.parse(await json("notifications/" + segment(id) + "/read", "POST")),
    readAllNotifications: async () =>
      z.object({ updated: z.number().int().nonnegative() }).parse(await json("notifications/read-all", "POST")),
    watches: async () => WebWatchRecordSchema.array().parse(field(await json("watches"), "watches")),
    createWatch: async (body: CreateWebWatchRequest) =>
      WebWatchRecordSchema.parse(await json("watches", "POST", CreateWebWatchRequestSchema.parse(body))),
    patchWatch: async (id: string, body: PatchWebWatchRequest) =>
      WebWatchRecordSchema.parse(await json(watchPath(id), "PATCH", PatchWebWatchRequestSchema.parse(body))),
    deleteWatch: (id: string) => remove(watchPath(id)),
    checkWatch: async (id: string) =>
      WebWatchCheckResultSchema.parse(await json(watchPath(id) + "/check", "POST")),
    async searchMemory(q: string, botId?: string, layer?: MemoryLayer) {
      const input = MemorySearchRequestSchema.parse({ query: q, botId });
      const params = new URLSearchParams({ q: input.query });
      if (input.botId) params.set("botId", input.botId);
      if (layer) params.set("limit", String(MAX_MEMORY_SEARCH_RESULTS));
      const results = MemorySearchResultSchema.array().parse(field(await json("memory/search?" + params), "results"));
      return layer ? results.filter((m) => m.layer === layer) : results;
    },
    patchBotMemory: async (botId: string, id: string, body: PatchBotMemoryRequest) =>
      BotMemoryEntrySchema.parse(await json(botMemoryPath(botId, id), "PATCH", PatchBotMemoryRequestSchema.parse(body))),
    deleteBotMemory: (botId: string, id: string) => remove(botMemoryPath(botId, id)),
    deleteAccountMemory: (key: string) => remove("memory/account/" + segment(AccountMemoryKeySchema.parse(key))),
    memoryProposals: async () =>
      MemoryProposalRecordSchema.array().parse(field(await json("memory/proposals"), "proposals")),
    createMemoryProposal: async (body: CreateMemoryProposalRequest) =>
      MemoryProposalRecordSchema.parse(await json("memory/proposals", "POST", CreateMemoryProposalRequestSchema.parse(body))),
    acceptMemoryProposal: (id: string) => resolveProposal(id, "accept"),
    dismissMemoryProposal: (id: string) => resolveProposal(id, "dismiss"),
    distillMemory: async (body: DistillMemoryRequest) =>
      DistillMemoryResultSchema.parse(await json("memory/distill", "POST", DistillMemoryRequestSchema.parse(body))),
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
    addMemory: async (botId: string, category: BotMemoryCategory, content: string, layer?: MemoryLayer) =>
      BotMemoryEntrySchema.parse(
        await json(
          "memory/bots/" + segment(botId),
          "POST",
          CreateBotMemoryRequestSchema.parse({ category, content, layer })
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
      if (!canDecide(record, action)) throw new Error("Ahora no puedes decidir esto.");
      return PendingApprovalRecordSchema.parse(
        await json(
          "approvals/" + segment(record.id) + "/decide",
          "POST",
          DecideApprovalRequestSchema.parse({ action })
        )
      );
    },
    editApproval: async (record: PendingApprovalRecord, data: Record<string, unknown>) =>
      PendingApprovalRecordSchema.parse(
        await json("approvals/" + segment(record.id) + "/edit", "POST", EditApprovalBodySchema.parse({ data }))
      ),
    audit: async () => AuditLogRecordSchema.array().parse(field(await json("audit"), "events")),
    csv: () => request("audit?format=csv", (response) => response.blob())
  };
}

export type Daemon = ReturnType<typeof daemonClient>;
