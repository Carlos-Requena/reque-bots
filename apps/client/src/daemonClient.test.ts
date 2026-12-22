import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OWNER_USER, type ChatStreamEvent } from "@requena-bots/shared";
import {
  daemonClient,
  daemonOrigin,
  desktopConnection,
  localDaemon,
  readEvents,
  canDecide
} from "./daemonClient.js";
import { applyEvent, conversation, localMessage, localSession, sampleConversation } from "./conversation.js";
import { readConnection, readTheme, resolveTheme, saveConnection } from "./preferences.js";
import { primary as azusa } from "./preview.js";

const connection = { url: "https://bots.example.ts.net/", token: "test-value" };
const event = { type: "text_delta", turnId: "turn", text: "A 🐐" } as const;
const streamHeaders = { "Content-Type": "text/event-stream; charset=utf-8" };
const session = localSession(azusa.id, azusa.name);
const userMessage = localMessage(session.id, "Hello");
const reply = localMessage(session.id, "Hi", azusa.id);
const started = {
  type: "turn_started",
  turnId: "turn",
  sessionId: session.id,
  botId: azusa.id,
  userMessage,
  activeTokens: 58000
} as const;
const completed = {
  type: "turn_completed",
  turnId: "turn",
  sessionId: session.id,
  message: reply,
  activeTokens: 345,
  providerInputTokens: 50,
  providerOutputTokens: 5
} as const;

function bytes(text: string) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }
  });
}

function mock(...responses: Response[]) {
  const transport = vi.fn(async (_url: RequestInfo | URL, _options?: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error("Unplanned request");
    return response;
  });
  return { client: daemonClient(connection, undefined, transport), transport };
}

describe("SSE", () => {
  it("reassembles split UTF-8, CRLF and multi-line data and ignores keep-alives", async () => {
    const result: ChatStreamEvent[] = [];
    const input =
      ': keep-alive\r\n\r\nevent: text_delta\r\ndata: {"type":"text_delta",\r\ndata: "turnId":"turn","text":"A 🐐"}\r\n\r\n';
    await readEvents(bytes(input + "data:" + JSON.stringify(event) + "\n\n"), (item) => result.push(item));
    expect(result).toEqual([event, event]);
  });
  it.each([
    'data: {"type":',
    "data: " + JSON.stringify(completed),
    "data: " + JSON.stringify(completed) + "\n"
  ])("discards an unterminated event at EOF (%s)", async (fragment) => {
    const emit = vi.fn();
    const { client } = mock(
      new Response(bytes("data: " + JSON.stringify(started) + "\n\n" + fragment), {
        headers: streamHeaders
      })
    );
    await expect(client.send(session.id, azusa.id, "Hi", emit)).rejects.toThrow("Se ha cortado");
    expect(emit.mock.calls).toEqual([[started]]);
  });
  it("allows 45 seconds of silence after each heartbeat or partial frame", async () => {
    vi.useFakeTimers();
    try {
      let writer: ReadableStreamDefaultController<Uint8Array> | undefined;
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          writer = controller;
        },
        cancel
      });
      const { client } = mock(new Response(body, { headers: streamHeaders }));
      const result = expect(client.send(session.id, azusa.id, "Hi", vi.fn())).rejects.toThrow(
        "Se ha cortado"
      );
      for (const chunk of [": keep-alive\n\n", "d", "ata: "]) {
        await vi.advanceTimersByTimeAsync(44_999);
        expect(cancel).not.toHaveBeenCalled();
        writer?.enqueue(new TextEncoder().encode(chunk));
      }
      await vi.advanceTimersByTimeAsync(44_999);
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await result;
      expect(cancel).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(["turn", "connection"])(
    "cancels a stalled reader via %s and removes both listeners",
    async (source) => {
      const connectionController = new AbortController();
      const turn = new AbortController();
      const cleanup = [connectionController, turn].map((c) => vi.spyOn(c.signal, "removeEventListener"));
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      const client = daemonClient(
        connection,
        connectionController.signal,
        async () => new Response(body, { headers: streamHeaders })
      );
      const result = client.send(session.id, azusa.id, "Hi", vi.fn(), turn.signal);
      await Promise.resolve();
      (source === "turn" ? turn : connectionController).abort();
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(cancel).toHaveBeenCalledOnce();
      for (const remove of cleanup) expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    }
  );
  it("releases the connection listener after a successful HTTP response without AbortSignal.any", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const client = daemonClient(connection, controller.signal, async () =>
      Response.json({ bots: [azusa] })
    );
    const combine = vi.spyOn(AbortSignal, "any").mockImplementation(() => {
      throw new Error("Unsupported");
    });
    try {
      expect(await client.bots()).toEqual([azusa]);
      expect(remove).toHaveBeenCalledOnce();
    } finally {
      combine.mockRestore();
    }
  });
  it("carries a mid-stream approval decision through subsequent chunks and completion", () => {
    const pending = applyEvent(applyEvent(conversation(session), started), {
      type: "approval_required",
      turnId: "turn",
      approval: sampleConversation().approval
    });
    const decided = { ...pending, notice: "Permitido una vez" };
    const streamed = applyEvent(decided, event);
    expect(streamed.notice).toBe("Permitido una vez");
    expect(applyEvent(streamed, completed).notice).toBe("Permitido una vez");
    const compacted = applyEvent(streamed, {
      type: "compaction_triggered",
      turnId: "turn",
      sessionId: session.id,
      tokensBefore: 58000,
      tokensAfter: 330,
      compactionCount: 1
    });
    expect(applyEvent(compacted, completed).notice).toContain("Permitido una vez · He resumido lo anterior");
    expect(applyEvent(streamed, started).notice).toBe("");
  });
  it.each(["{", "null", '{"type":"status"}', '{"type":"text_delta","text":1,"turnId":"x"}'])(
    "rejects malformed data %s",
    async (payload) => {
      const emit = vi.fn();
      await expect(readEvents(bytes("data: " + payload + "\n\n"), emit)).rejects.toThrow();
      expect(emit).not.toHaveBeenCalled();
    }
  );
  it("requires a terminal event and correct session", async () => {
    const { client } = mock(
      ...[event, completed].map(
        (item) => new Response("data: " + JSON.stringify(item) + "\n\n", { headers: streamHeaders })
      )
    );
    await expect(client.send(session.id, azusa.id, "Hi", vi.fn())).rejects.toThrow(/Se ha cortado/);
    await expect(client.send("different", azusa.id, "Hi", vi.fn())).rejects.toThrow(/desordenada/);
  });
  it("rejects mixed turn streams and unrelated approvals", async () => {
    const approval = sampleConversation().approval;
    const cases = [
      [started, { ...event, turnId: "foreign" }],
      [started, { type: "approval_required", turnId: "turn", approval }]
    ];
    const { client } = mock(
      ...cases.map(
        (items) =>
          new Response(items.map((item) => "data: " + JSON.stringify(item) + "\n\n").join(""), {
            headers: streamHeaders
          })
      )
    );
    for (let index = 0; index < cases.length; index++)
      await expect(client.send(session.id, azusa.id, "Hi", vi.fn())).rejects.toThrow(/desordenada/);
  });
  it("posts a message and streams each validated event", async () => {
    const events = [started, event, completed];
    const { client, transport } = mock(
      new Response(events.map((item) => "data: " + JSON.stringify(item) + "\n\n").join(""), {
        headers: streamHeaders
      })
    );
    const output: ChatStreamEvent[] = [];
    await client.send(session.id, azusa.id, "Hello", (item) => output.push(item));
    expect(output).toEqual(events);
    expect(transport).toHaveBeenCalledWith(
      "https://bots.example.ts.net/api/sessions/" + session.id + "/messages",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ content: "Hello", botId: azusa.id, acceptToolEvents: true })
      })
    );
  });
  it("handles all moods and replaces the streaming draft with the canonical reply", () => {
    let thread = applyEvent(conversation(session), started);
    expect(thread.mood).toBe("thinking");
    thread = applyEvent(thread, { type: "status", turnId: "turn", message: "reading" });
    expect(thread.mood).toBe("working");
    thread = applyEvent(applyEvent(thread, event), event);
    expect(thread.delta).toBe("A 🐐A 🐐");
    thread = applyEvent(thread, {
      type: "compaction_triggered",
      turnId: "turn",
      sessionId: session.id,
      tokensBefore: 58000,
      tokensAfter: 330,
      compactionCount: 1
    });
    expect(thread.session).toMatchObject({ activeTokens: 330, compactionCount: 1 });
    expect(thread.notice).toMatch(/He resumido lo anterior · 58\.000 → 330/);
    thread = applyEvent(thread, {
      type: "approval_required",
      turnId: "turn",
      approval: sampleConversation().approval
    });
    expect(thread.mood).toBe("waiting_approval");
    const error = applyEvent(thread, {
      type: "error",
      code: "provider_error",
      turnId: "turn",
      message: "Offline"
    });
    expect(error).toMatchObject({ mood: "error", delta: "", error: expect.stringContaining("Ajustes") });
    const result = applyEvent(thread, completed);
    expect(result).toMatchObject({
      messages: [userMessage, reply],
      delta: "",
      mood: "happy",
      session: { activeTokens: 345 }
    });
  });
});

describe("daemon HTTP contract", () => {
  it("uses only the Authorization header for credentials, including CSV", async () => {
    const { client, transport } = mock(
      Response.json({ status: "ok", authenticated: true, providers: [] }),
      new Response("csv")
    );
    await client.health();
    expect(await (await client.csv()).text()).toBe("csv");
    expect(transport.mock.calls.map(([url]) => url)).toEqual([
      "https://bots.example.ts.net/api/health",
      "https://bots.example.ts.net/api/audit?format=csv"
    ]);
    for (const [, init] of transport.mock.calls) {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-value");
      expect(init).toMatchObject({
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        cache: "no-store"
      });
      expect(init?.body).toBeNull();
    }
  });
  it("does not send credentials by default and rejects a public unauthenticated health response", async () => {
    const { transport } = mock(Response.json({ status: "ok", authenticated: false }));
    await expect(daemonClient(localDaemon, undefined, transport).health()).rejects.toThrow(/token/);
    expect(new Headers(transport.mock.calls[0]?.[1]?.headers).has("Authorization")).toBe(false);
  });
  it("preserves HTTP 401 for revoked devices and denied pairing requests", async () => {
    const { client, transport } = mock(new Response(null, { status: 401 }), new Response(null, { status: 401 }));
    const paired = daemonClient({ ...connection, paired: true }, undefined, transport);
    await expect(paired.approvals()).rejects.toMatchObject({
      name: "DaemonError", status: 401, message: expect.stringContaining("El acceso ha caducado")
    });
    await expect(client.access.devices()).rejects.toMatchObject({
      name: "DaemonError", status: 401, message: expect.stringContaining("Acceso denegado")
    });
  });
  it.each([401, 403, 409, 500])("keeps echoed credentials out of errors for HTTP %i", async (status) => {
    const { client } = mock(
      Response.json(
        { error: { code: "invalid", message: connection.token, issues: [connection.token] } },
        { status }
      )
    );
    const request = client.bots();
    await expect(request).rejects.toThrow();
    await expect(request).rejects.not.toThrow(connection.token);
  });
  it.each([400, 403])("reports the daemon message and field issues as text for HTTP %i", async (status) => {
    const error = {
      code: "invalid",
      message: "Invalid page.",
      issues: ["title is empty", "block <total> is missing"]
    };
    const { client } = mock(Response.json({ error }, { status }));
    await expect(client.bots()).rejects.toMatchObject({
      name: "DaemonError",
      message: "Invalid page. title is empty; block <total> is missing"
    });
  });
  it("uses safe fallbacks for non-JSON and malformed daemon errors", async () => {
    const { client } = mock(
      new Response("<html>error</html>", { status: 403 }),
      Response.json({ error: { code: "invalid", message: {} } }, { status: 400 })
    );
    await expect(client.bots()).rejects.toThrow("No tienes permiso");
    await expect(client.bots()).rejects.toThrow("Revisa los datos");
  });
  it.each([
    "http://100.64.1.1",
    "http://[::1]:4781",
    "https://user:pass@demo.com",
    "https://example.com/api",
    "https://example.com/?token=x",
    "file:///tmp",
    "bad"
  ])("rejects unsafe origins %s", (url) => {
    expect(() => daemonOrigin(url)).toThrow();
  });
  it("validates response records and encodes path parameters", async () => {
    const { client, transport } = mock(
      Response.json({ bots: [{ id: "malformed" }] }),
      Response.json(azusa)
    );
    await expect(client.bots()).rejects.toThrow();
    await client.patchBot("a/b?", { provider: "claude", modelHint: null });
    expect(transport.mock.calls[1]?.[0]).toBe("https://bots.example.ts.net/api/bots/a%2Fb%3F");
    expect(transport.mock.calls[1]?.[1]?.method).toBe("PATCH");
    await expect(client.patchBot("..", { provider: "codex" })).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("distinguishes session creation, compaction, and context reset", async () => {
    const compacted = { ...session, compactionCount: 1, activeTokens: 221, compactedSummary: "Resumen" };
    const { client, transport } = mock(
      Response.json(session),
      Response.json({ session: compacted, compacted: true }),
      Response.json({ session })
    );
    expect(await client.createSession([azusa.id])).toEqual(session);
    expect(await client.compact(session.id)).toEqual({ session: compacted, compacted: true });
    expect(await client.reset(session.id)).toEqual(session);
    expect(transport.mock.calls.map(([url]) => String(url).split("/").at(-1))).toEqual([
      "sessions",
      "compact",
      "reset"
    ]);
    expect(transport.mock.calls.every(([, init]) => init?.method === "POST")).toBe(true);
  });
  it.each(["mcp.pages.write", "MCP.pages.write"])(
    "requires both bindings to always allow %s",
    async (actionKey) => {
      const target = {
        serverId: "pages",
        toolName: "write",
        host: "example.org",
        path: "/pages",
        method: "POST"
      };
      const destination = "https://example.org/pages#POST";
      const skillHash = "sha256:abc";
      const request = (bindings: Record<string, string>) => ({
        ...sampleConversation().approval,
        actionKey,
        parameters: { arguments: {}, target: { ...target, ...bindings } }
      });
      const page = request({ destination });
      expect(canDecide(page, "allow_once")).toBe(true);
      expect(canDecide(page, "deny")).toBe(true);
      const { client, transport } = mock();
      await expect(client.decide(page, "always_allow")).rejects.toThrow("Ahora no puedes decidir esto");
      expect(transport).not.toHaveBeenCalled();
      expect(canDecide(request({ skillHash }), "always_allow")).toBe(false);
      expect(canDecide(request({ destination, skillHash: " " }), "always_allow")).toBe(false);
      expect(canDecide(request({ destination: "", skillHash }), "always_allow")).toBe(false);
      const bound = request({ destination, skillHash });
      expect(canDecide(bound, "always_allow")).toBe(true);
      expect(canDecide({ ...bound, isGroupChat: true }, "always_allow")).toBe(false);
    }
  );
  it("enforces group and originator restrictions before dispatching approval decisions", async () => {
    const record = { ...sampleConversation().approval, isGroupChat: true };
    const { client, transport } = mock(
      Response.json({ approvals: [record] }),
      Response.json({ ...record, status: "allow_once" })
    );
    expect(await client.approvals()).toEqual([record]);
    expect(canDecide({ ...record, status: "expired" }, "deny")).toBe(false);
    expect(canDecide({ ...record, isGroupChat: false }, "always_allow")).toBe(true);
    await expect(client.decide(record, "always_allow")).rejects.toThrow();
    await expect(client.decide({ ...record, originatingUser: "another" }, "deny")).rejects.toThrow();
    expect((await client.decide(record, "allow_once")).status).toBe("allow_once");
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({ action: "allow_once", user: DEFAULT_OWNER_USER })
    );
  });
});

describe("device preferences", () => {
  it("resolves system appearance and preserves an explicit override", () => {
    expect(readTheme({ getItem: () => null })).toBe("System");
    expect(readTheme({ getItem: () => "other" })).toBe("System");
    expect(resolveTheme("System", true)).toBe("Dark");
    expect(resolveTheme("System", false)).toBe("Light");
    expect(resolveTheme(readTheme({ getItem: () => "Light" }), true)).toBe("Light");
    expect(resolveTheme("Dark", false)).toBe("Dark");
  });
  it("persists a token only with consent and removes it when consent is withdrawn", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => map.set(key, value)
    };
    expect(readConnection(storage)).toEqual(localDaemon);
    saveConnection(storage, connection, true);
    expect(readConnection(storage).token).toBe(connection.token);
    saveConnection(storage, connection, false);
    expect(readConnection(storage)).toEqual({ url: daemonOrigin(connection.url), token: "" });
    expect(readConnection({ getItem: () => "{broken" })).toEqual(localDaemon);
  });
});

describe("group turn streams", () => {
  function frames(events: unknown[]) {
    return new Response(events.map((item) => "data: " + JSON.stringify(item) + "\n\n").join(""), {
      headers: streamHeaders
    });
  }
  const members = ["mihari", "mio", "custom-one", "azusa", "custom-two"];
  const events = members.flatMap((id, i) => {
    const turnId = "turn-" + i;
    const prev = members[i - 1];
    return [
      ...(prev
        ? [
            {
              type: "bot_handoff",
              sessionId: session.id,
              turnId: "turn-" + (i - 1),
              fromBotId: prev,
              toBotId: id,
              depth: i
            }
          ]
        : []),
      {
        ...started,
        turnId,
        botId: id,
        userMessage: i
          ? { ...localMessage(session.id, "Pass", prev), role: "handoff", turnId }
          : { ...userMessage, turnId }
      },
      { ...event, turnId },
      { ...completed, turnId, message: { ...localMessage(session.id, "Response " + i, id), turnId } }
    ];
  });
  it("accepts a rerouted first speaker, keeps all four handoffs and attributes each reply once", async () => {
    const { client } = mock(frames(events));
    let thread = conversation({ ...session, isGroupChat: true, botIds: members });
    const speakers: string[] = [];
    await client.send(
      session.id,
      "azusa",
      "@Mihari",
      (e) => {
        thread = applyEvent(thread, e);
        if (e.type === "bot_handoff") expect(thread.messages.at(-1)?.handoff).toEqual(e);
        if (e.type === "text_delta") speakers.push(thread.speaker ?? "");
      },
      undefined,
      members
    );
    expect(speakers).toEqual(members);
    expect(thread.messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(thread.messages.filter((m) => m.role === "handoff").map((m) => m.handoff?.depth)).toEqual([
      1, 2, 3, 4
    ]);
    expect(thread.messages.filter((m) => m.role === "assistant").map((m) => m.authorBotId)).toEqual(members);
    expect(thread.delta).toBe("");
    expect(thread.speaker).toBe("custom-two");
  });
  it("continues resumed group handoffs at their original depth and rejects gaps", async () => {
    const rest = events.slice(5);
    const { client } = mock(frames(rest), frames([...rest.slice(0, 6), { ...rest[6], depth: 4 }]));
    const expected = { members, turnId: "turn-1", botId: "mio" };
    const emit = vi.fn();
    const resume = () => client.resumeApproval(session.id, "approval", "allow_once", emit, undefined, expected);
    await resume();
    expect(emit.mock.calls.map(([item]) => item)).toEqual(rest);
    await expect(resume()).rejects.toThrow("desordenada");
  });
  it("rejects orphaned, incomplete, misdirected and foreign handoffs", async () => {
    const first = events.slice(0, 3);
    const handoff = events[3];
    const cases = [
      [handoff],
      events.slice(0, 4),
      [...first, events[4]],
      [...first, { ...handoff, depth: 2 }],
      [...first, { ...handoff, sessionId: "foreign" }],
      [...first, { ...handoff, toBotId: "stranger" }],
      [...first, handoff, { ...events[4], botId: "custom-two" }]
    ];
    for (const input of cases) {
      const { client } = mock(frames(input));
      await expect(client.send(session.id, "mihari", "Go", vi.fn(), undefined, members)).rejects.toThrow(
        /desordenada|cortado/
      );
    }
  });
  it.each(["policy_blocked", "aborted", "internal_error"] as const)(
    "keeps %s messages intact",
    async (code) => {
      const message = "This action was stopped.";
      const { client } = mock(frames([started, { type: "error", code, message, turnId: started.turnId }]));
      let thread = conversation(session);
      await client.send(session.id, "azusa", "Hello", (e) => {
        thread = applyEvent(thread, e);
      });
      expect(thread.error).toBe(message);
      expect(thread.mood).toBe("error");
    }
  );
  it("creates titled groups and validates membership before posting", async () => {
    const { client, transport } = mock(
      Response.json({ ...session, isGroupChat: true, botIds: members, title: "Launch" })
    );
    await expect(client.createSession(["mihari", "mihari"])).rejects.toThrow();
    await expect(client.createSession([...members, "extra", "seventh"])).rejects.toThrow();
    expect((await client.createSession(members, undefined, " Launch ")).title).toBe("Launch");
    expect(transport).toHaveBeenCalledOnce();
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toEqual({
      botIds: members,
      title: "Launch"
    });
  });
});

describe("governed APIs", () => {
  it("prompts for a token on 401 and never retries a 429", async () => {
    const { client, transport } = mock(
      new Response(null, { status: 401 }),
      new Response(null, { status: 429 })
    );
    await expect(client.sandboxes()).rejects.toThrow(
      "Escribe la clave (token) de tu Mac en Ajustes para usar esto"
    );
    await expect(client.testRoutine("r")).rejects.toThrow(/no se volverá a intentar/);
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("enforces metadata-only responses and rejects invalid requests locally", async () => {
    const { client, transport } = mock(
      Response.json({
        secrets: [
          {
            id: "id",
            name: "API",
            allowedHosts: ["app.example.org"],
            createdAtIso: session.createdAtIso,
            injectionHeader: "authorization",
            injectionPrefix: "Bearer ",
            value: "forbidden"
          }
        ]
      })
    );
    await expect(client.vaultSecrets()).rejects.toThrow();
    await expect(client.rotateSecret("id", { value: "short" })).rejects.toThrow();
    await expect(client.addTrigger("r", { kind: "schedule", intervalMinutes: 4 })).rejects.toThrow();
    await expect(
      client.addTrigger("r", {
        kind: "event",
        source: "watch",
        watchUrl: "https://example.org",
        intervalMinutes: 14
      })
    ).rejects.toThrow();
    await expect(client.updatePolicy("z", { idleHibernateSeconds: 59 })).rejects.toThrow();
    await expect(client.createPage({ botId: "azusa", title: "<script>" })).rejects.toThrow();
    expect(transport).toHaveBeenCalledOnce();
  });
  it("posts a surgical update and resumes just the authorized MCP action", async () => {
    const page = {
      id: "p/1",
      title: "Dashboard",
      botId: "azusa",
      summary: "",
      version: 2,
      createdAtIso: session.createdAtIso,
      updatedAtIso: session.updatedAtIso,
      lastRefreshedAtIso: session.updatedAtIso,
      comments: [],
      blocks: []
    };
    const updatedBlock = { id: "total", kind: "metric", label: "Count", value: "12" } as const;
    const approval = sampleConversation().approval;
    const ids = { sessionId: approval.sessionId, turnId: approval.turnId, toolCallId: approval.toolCallId };
    const pending = {
      kind: "invoke_mcp",
      ...ids,
      outcome: { status: "approval_required", approval, toolClass: "write" }
    };
    const done = {
      kind: "invoke_mcp",
      ...ids,
      outcome: {
        status: "completed",
        toolClass: "write",
        result: { ok: true },
        traceparent: "00-" + "a".repeat(32) + "-" + "b".repeat(16) + "-01"
      }
    };
    const { client, transport } = mock(
      Response.json({ ...page, blocks: [updatedBlock] }),
      Response.json(pending, { status: 202 }),
      Response.json({ ...approval, status: "allow_once" }),
      Response.json(done)
    );
    expect(
      (await client.commentBlock(page.id, "total", { updatedBlock, comment: "Count corrected" })).blocks
    ).toEqual([updatedBlock]);
    expect(await client.triggerBlock(page.id, "save")).toEqual(pending);
    await client.decide(approval, "allow_once");
    expect(await client.triggerBlock(page.id, "save", ids)).toEqual(done);
    expect(transport.mock.calls[0]?.[0]).toContain("pages/p%2F1/blocks/total/comment");
    expect(transport.mock.calls[3]?.[0]).toContain("pages/p%2F1/blocks/save/trigger");
    expect(JSON.parse(String(transport.mock.calls[3]?.[1]?.body))).toEqual(ids);
  });
});

describe("v1.0 desktop and automation", () => {
  it("only discovers credentials for the managed default loopback and never saves them implicitly", async () => {
    const token = "b".repeat(64);
    const invoke = vi.fn().mockResolvedValue({ ...localDaemon, managed: true, token });
    const setItem = vi.fn();
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    vi.stubGlobal("localStorage", { setItem });
    try {
      for (const manual of [connection, { ...localDaemon, token: "manual" }, { ...connection, token: "" }])
        expect(await desktopConnection(manual)).toBe(manual);
      expect(invoke).not.toHaveBeenCalled();
      expect(await desktopConnection(localDaemon)).toEqual({ ...localDaemon, token });
      expect(invoke).toHaveBeenCalledWith("get_local_daemon_connection");
      expect(setItem).not.toHaveBeenCalled();
      invoke.mockResolvedValue({ url: "http://127.0.0.1:54321", managed: true, token });
      expect(await desktopConnection(localDaemon)).toEqual({ url: "http://127.0.0.1:54321", token });
      for (const invalid of [
        { managed: false },
        { token: "invalid" },
        { url: connection.url },
        { url: "http://127.0.0.1:4781/extra" },
        { url: "http://127.0.0.1" },
        { url: "https://127.0.0.1:4781" }
      ]) {
        invoke.mockResolvedValue({ ...localDaemon, managed: true, token, ...invalid });
        expect(await desktopConnection(localDaemon)).toBe(localDaemon);
      }
      invoke.mockResolvedValue({
        url: "",
        token: "",
        managed: false,
        error: "Could not find Node.js 22+ in PATH or standard macOS locations."
      });
      await expect(desktopConnection(localDaemon)).rejects.toThrow("Node.js 22+");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("checks scheduler diagnostics, proactivity rejection and session kind on reconnect", async () => {
    const rejectedAtIso = new Date().toISOString();
    const scheduler = { enabled: true, intervalMs: 60000, totalTicks: 1, lastTickAtIso: rejectedAtIso };
    const health = { status: "ok", authenticated: true, providers: [], scheduler };
    const sessions = ["routine", "page", "proactivity", undefined].map((sessionKind) => ({
      ...session,
      sessionKind
    }));
    const { client } = mock(
      Response.json(health),
      Response.json({ bots: [{ ...azusa, proactivity: { ...azusa.proactivity, rejectedAtIso } }] }),
      Response.json({ sessions: [...sessions, session] }),
      Response.json({ ...health, scheduler: { ...scheduler, totalTicks: -1 } })
    );
    expect((await client.health()).scheduler).toEqual(scheduler);
    expect((await client.bots())[0]?.proactivity.rejectedAtIso).toBe(rejectedAtIso);
    expect(await client.sessions()).toEqual([session]);
    await expect(client.health()).rejects.toThrow("reloj de rutinas");
  });

  it.each(["sandbox.exec", "SANDBOX.read", "page.update_action"])(
    "never offers a standing grant for %s",
    (actionKey) => {
      const record = { ...sampleConversation().approval, actionKey };
      expect(canDecide(record, "always_allow")).toBe(false);
      expect(canDecide(record, "allow_once")).toBe(true);
      expect(canDecide(record, "deny")).toBe(true);
    }
  );

  it("correlates streamed tool output and reused approvals, rejecting foreign calls", async () => {
    const target = {
      turnId: "turn",
      sessionId: session.id,
      kind: "sandbox_exec",
      serverId: "sandbox",
      toolName: "exec",
      toolCallId: "call"
    };
    const approval = {
      ...sampleConversation().approval,
      sessionId: session.id,
      toolCallId: "call",
      actionKey: "sandbox.exec"
    };
    const request = { ...target, type: "tool_approval_required", toolClass: "destructive", approval };
    const message = { ...reply, turnId: "turn", role: "tool", content: "Scrubbed output" };
    const result = { ...target, type: "tool_result", status: "blocked", message };
    const events = (item: unknown) =>
      new Response([started, item, completed].map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""), {
        headers: streamHeaders
      });
    const { client } = mock(
      events(result),
      events(request),
      events({ ...request, toolCallId: "foreign" }),
      events({ ...result, message: reply })
    );
    let thread = conversation(session);
    const send = () =>
      client.send(session.id, azusa.id, "Hello", (item) => {
        thread = applyEvent(thread, item);
      });
    await send();
    expect(thread.messages[1]?.result).toMatchObject(result);
    await send();
    expect(thread.requests.get(approval.id)).toMatchObject(request);
    await expect(send()).rejects.toThrow("desordenada");
    await expect(send()).rejects.toThrow("desordenada");
  });

  it("sends a compile request without saving and validates the returned draft", async () => {
    const draft = {
      language: "sh",
      source: "echo test",
      scriptHash: "sha256:" + "1".repeat(64),
      notes: "Review"
    };
    const { client, transport } = mock(Response.json(draft), Response.json({ ...draft, scriptHash: "" }));
    expect(await client.compileRoutineCode("daily", { language: "sh" })).toEqual(draft);
    expect(transport).toHaveBeenCalledWith(
      "https://bots.example.ts.net/api/routines/daily/compile-code",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ language: "sh" }) })
    );
    await expect(client.compileRoutineCode("daily", {})).rejects.toThrow();
  });
});

describe("daily chat transport", () => {
  const tool = {
    type: "tool_result", sessionId: session.id, turnId: "turn", status: "completed",
    kind: "sandbox_exec", serverId: "sandbox", toolName: "exec", toolCallId: "pending",
    message: { ...localMessage(session.id, "Result", azusa.id), turnId: "turn", role: "tool" }
  };
  const stream = (events: unknown[]) => new Response(
    events.map((item) => "data: " + JSON.stringify(item) + "\n\n").join(""), { headers: streamHeaders }
  );

  it.each(["allow_once", "always_allow"] as const)("resumes %s without a synthetic turn start", async (action) => {
    const { client, transport } = mock(stream([tool, event, completed]));
    const emit = vi.fn();
    await client.resumeApproval(session.id, "approval /1", action, emit);
    const [url, init] = transport.mock.calls[0] ?? [];
    expect(url).toBe(connection.url + "api/sessions/" + session.id + "/approvals/approval%20%2F1/resume");
    expect(init).toMatchObject({ method: "POST", body: JSON.stringify({ action }) });
    expect(new Headers(init?.headers).get("Accept")).toBe("text/event-stream");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + connection.token);
    expect(emit.mock.calls).toEqual([[tool], [event], [completed]]);
  });
  it("rejects cross-turn resume events and distinguishes a conflict from a malformed stream", async () => {
    const { client } = mock(stream([tool, { ...event, turnId: "other" }]), new Response(null, { status: 409 }));
    await expect(client.resumeApproval(session.id, "a", "allow_once", vi.fn())).rejects.toThrow("desordenada");
    await expect(client.resumeApproval(session.id, "b", "allow_once", vi.fn())).rejects.toMatchObject({ status: 409 });
  });
  it("sends an attachment without text and downloads it with a header-only token", async () => {
    const { client, transport } = mock(stream([started, completed]), new Response("abc"));
    const files = [{ name: "note.txt", mimeType: "text/plain" as const, dataBase64: "YWJj" }];
    await client.send(session.id, azusa.id, "", vi.fn(), undefined, undefined, undefined, undefined, files);
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({ content: "", attachments: files });
    expect(await (await client.attachment("file/a")).text()).toBe("abc");
    const [url, init] = transport.mock.calls[1] ?? [];
    expect(url).toBe(connection.url + "api/attachments/file%2Fa");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + connection.token);
    expect(init?.redirect).toBe("error");
  });
  it("cancels a live resume reader and its request when stopped", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(writer) {
        writer.enqueue(new TextEncoder().encode("data: " + JSON.stringify(tool) + "\n\n"));
      },
      cancel
    });
    const { client, transport } = mock(new Response(body, { headers: streamHeaders }));
    await expect(client.resumeApproval(session.id, "approval", "allow_once",
      () => controller.abort(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("reads the governed Shortcut limits and keeps the token out of the URL", async () => {
    const limits = {
      maxAttachments: 4, maxAttachmentBytes: 10485760, maxTotalAttachmentBytes: 16777216, maxRequestBodyBytes: 25165824
    };
    const { client, transport } = mock(Response.json({
      name: "Share", endpoint: "/api/inbox", method: "POST", body: { text: "Example" }, limits
    }));
    expect((await client.shortcutTemplate()).limits).toEqual(limits);
    const [url, init] = transport.mock.calls[0] ?? [];
    expect(url).toBe(connection.url + "api/inbox/shortcut-template");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + connection.token);
  });
});

describe("generated files", () => {
  const file = {
    id: "report", sessionId: session.id, turnId: "turn", botId: "azusa",
    title: "Report", filename: "report.csv", format: "csv", mimeType: "text/csv",
    sizeBytes: 4, createdAtIso: session.createdAtIso
  };

  it("lists, filters, downloads and deletes with credentials only in the authorization header", async () => {
    const { client, transport } = mock(
      Response.json({ files: [file] }), Response.json({ files: [] }),
      new Response("A,B\n"), Response.json({ deleted: true, id: file.id })
    );
    expect(await client.files()).toEqual([file]);
    expect(await client.files("a&b/c")).toEqual([]);
    expect(await (await client.downloadFile("a/b")).text()).toBe("A,B\n");
    await client.deleteFile(file.id);
    const base = connection.url + "api/files";
    expect(transport.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [base, "GET"], [base + "?sessionId=a%26b%2Fc", "GET"],
      [base + "/a%2Fb", "GET"], [base + "/report", "DELETE"]
    ]);
    for (const [url, init] of transport.mock.calls) {
      expect(String(url)).not.toContain(connection.token);
      expect(init).toMatchObject({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + connection.token);
    }
  });

  it("rejects invalid records, traversal, expired access and a mismatched delete receipt", async () => {
    const { client, transport } = mock(
      Response.json({ files: [{ ...file, format: "html" }] }),
      new Response(null, { status: 401 }), Response.json({ deleted: true, id: "other" })
    );
    expect(() => client.downloadFile("..")).toThrow();
    expect(transport).not.toHaveBeenCalled();
    await expect(client.files()).rejects.toThrow();
    await expect(client.downloadFile(file.id)).rejects.toMatchObject({ status: 401 });
    await expect(client.deleteFile(file.id)).rejects.toThrow("No sé si se ha borrado");
  });
});

describe("daily routes", () => {
  it("uses bearer headers and validates proposals, notifications and filtered memory results", async () => {
    const proposal = {
      scope: "bot", botId: azusa.id, content: "Buy milk", layer: "daily", category: "preference"
    } as const;
    const daily = { scope: "bot", id: "cosa", botId: azusa.id, layer: "daily", content: "Buy milk", snippet: "milk" };
    const { client, transport } = mock(
      Response.json({ ...proposal, status: "pending", id: "p", createdAtIso: session.createdAtIso }),
      Response.json({ results: [daily, { ...daily, layer: "long_term" }] }),
      Response.json({ notifications: [], unread: 0 }),
      Response.json({ notifications: [], unread: -1 }),
      Response.json({ deleted: false })
    );
    expect((await client.createMemoryProposal(proposal)).status).toBe("pending");
    expect(await client.searchMemory("buy & milk", azusa.id, "daily")).toEqual([daily]);
    expect(await client.notifications()).toEqual({ notifications: [], unread: 0 });
    await expect(client.notifications()).rejects.toThrow();
    await expect(client.deleteWatch("a/b")).rejects.toThrow();
    expect(transport.mock.calls.map(([url]) => String(url).split("/api/")[1])).toEqual([
      "memory/proposals", "memory/search?q=buy+%26+milk&botId=azusa&limit=100",
      "notifications", "notifications", "watches/a%2Fb"
    ]);
    for (const [url, init] of transport.mock.calls) {
      expect(String(url)).not.toContain(connection.token);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + connection.token);
      expect(init).toMatchObject({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    }
  });

  it("rejects unsafe watches before sending and rejects malformed daily records", async () => {
    const { client, transport } = mock(...Array.from({ length: 4 }, () => Response.json({})));
    const input = { title: "Weather", url: "https://example.org/", botId: "mio", intervalMinutes: 5 };
    await expect(client.createWatch({ ...input, intervalMinutes: 4 })).rejects.toThrow();
    await expect(client.createWatch({ ...input, url: "http://example.org/" })).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    await expect(client.today()).rejects.toThrow();
    await expect(client.skillTemplates()).rejects.toThrow();
    await expect(client.distillMemory({})).rejects.toThrow();
    await expect(client.togglePageChecklist("page", { blockId: "list", itemId: "i", done: true })).rejects.toThrow();
  });
});
