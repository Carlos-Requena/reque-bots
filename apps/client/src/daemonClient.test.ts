import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OWNER_USER, type DaemonSseEvent } from "@requena-bots/shared";
import { daemonClient, daemonOrigin, localDaemon, readEvents, canDecide } from "./daemonClient.js";
import { applyEvent, conversation, localMessage, localSession, sampleConversation } from "./conversation.js";
import { readConnection, readTheme, resolveTheme, saveConnection } from "./preferences.js";
import { research } from "./preview.js";

const connection = { url: "https://bots.example.ts.net/", token: "test-value" };
const event = { type: "text_delta", turnId: "turn", text: "A 🐐" } as const;
const streamHeaders = { "Content-Type": "text/event-stream; charset=utf-8" };
const session = localSession(research.id, research.name);
const userMessage = localMessage(session.id, "Hello");
const reply = localMessage(session.id, "Hi", research.id);
const started = {
  type: "turn_started",
  turnId: "turn",
  sessionId: session.id,
  botId: research.id,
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
    const result: DaemonSseEvent[] = [];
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
      new Response(bytes("data: " + JSON.stringify(started) + "\n\n" + fragment), { headers: streamHeaders })
    );
    await expect(client.send(session.id, research.id, "Hi", emit)).rejects.toThrow("Turn interrupted");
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
      const result = expect(client.send(session.id, research.id, "Hi", vi.fn())).rejects.toThrow(
        "Turn interrupted"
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
      const result = client.send(session.id, research.id, "Hi", vi.fn(), turn.signal);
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
      Response.json({ bots: [research] })
    );
    const combine = vi.spyOn(AbortSignal, "any").mockImplementation(() => {
      throw new Error("Unsupported");
    });
    try {
      expect(await client.bots()).toEqual([research]);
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
    const decided = { ...pending, notice: "Allowed once" };
    const streamed = applyEvent(decided, event);
    expect(streamed.notice).toBe("Allowed once");
    expect(applyEvent(streamed, completed).notice).toBe("Allowed once");
    const compacted = applyEvent(streamed, {
      type: "compaction_triggered",
      turnId: "turn",
      sessionId: session.id,
      tokensBefore: 58000,
      tokensAfter: 330,
      compactionCount: 1
    });
    expect(applyEvent(compacted, completed).notice).toContain("Allowed once · Context compacted");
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
    await expect(client.send(session.id, research.id, "Hi", vi.fn())).rejects.toThrow(/interrupted/);
    await expect(client.send("different", research.id, "Hi", vi.fn())).rejects.toThrow(/Unexpected/);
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
      await expect(client.send(session.id, research.id, "Hi", vi.fn())).rejects.toThrow(/Unexpected/);
  });
  it("posts a message and streams each validated event", async () => {
    const events = [started, event, completed];
    const { client, transport } = mock(
      new Response(events.map((item) => "data: " + JSON.stringify(item) + "\n\n").join(""), {
        headers: streamHeaders
      })
    );
    const output: DaemonSseEvent[] = [];
    await client.send(session.id, research.id, "Hello", (item) => output.push(item));
    expect(output).toEqual(events);
    expect(transport).toHaveBeenCalledWith(
      "https://bots.example.ts.net/api/sessions/" + session.id + "/messages",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ content: "Hello", botId: research.id })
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
    expect(thread.notice).toMatch(/compacted/);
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
    expect(error).toMatchObject({ mood: "error", delta: "", error: expect.stringContaining("Settings") });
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
  it.each([401, 403, 409, 500])("keeps error payloads out of the UI for HTTP %i", async (status) => {
    const { client } = mock(Response.json({ error: { message: connection.token } }, { status }));
    const request = client.bots();
    await expect(request).rejects.toThrow();
    await expect(request).rejects.not.toThrow(connection.token);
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
      Response.json(research)
    );
    await expect(client.bots()).rejects.toThrow();
    await client.patchBot("a/b?", { provider: "claude", modelHint: null });
    expect(transport.mock.calls[1]?.[0]).toBe("https://bots.example.ts.net/api/bots/a%2Fb%3F");
    expect(transport.mock.calls[1]?.[1]?.method).toBe("PATCH");
    await expect(client.patchBot("..", { provider: "codex" })).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("distinguishes session creation, compaction, and context reset", async () => {
    const compacted = { ...session, compactionCount: 1, activeTokens: 221, compactedSummary: "Summary" };
    const { client, transport } = mock(
      Response.json(session),
      Response.json({ session: compacted, compacted: true }),
      Response.json({ session })
    );
    expect(await client.createSession([research.id])).toEqual(session);
    expect(await client.compact(session.id)).toEqual({ session: compacted, compacted: true });
    expect(await client.reset(session.id)).toEqual(session);
    expect(transport.mock.calls.map(([url]) => String(url).split("/").at(-1))).toEqual([
      "sessions",
      "compact",
      "reset"
    ]);
    expect(transport.mock.calls.every(([, init]) => init?.method === "POST")).toBe(true);
  });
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
