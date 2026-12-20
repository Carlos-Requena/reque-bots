import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SubscriptionSnapshot } from "@requena-bots/shared";
import { Chat } from "./Chat.js";
import {
  contextParts,
  modelChoices,
  quickRoute,
  quotaWindows,
  remainingTime,
  subscriptions
} from "./ChatControls.js";
import { applyEvent, conversation, localMessage, localSession } from "./conversation.js";
import { daemonClient, localDaemon } from "./daemonClient.js";
import { research } from "./preview.js";
import { effortKey, useWorkspace } from "./useWorkspace.js";

const snapshot: SubscriptionSnapshot = {
  checkedAt: 100000,
  models: [{ id: "model-a", efforts: ["low", "high"] }],
  windows: [
    { minutes: 10080, remaining: 12.5, resetsAt: 6000 },
    { minutes: 300, remaining: 0, resetsAt: 200 },
    { minutes: 60, remaining: 100, resetsAt: 100 }
  ]
};

describe("Chat usage", () => {
  it("keeps reported remaining limits, including zero, and drops expired windows in seconds", () => {
    expect(quotaWindows(snapshot, 100000).map((w) => [w.minutes, w.remaining])).toEqual([
      [300, 0],
      [10080, 12.5]
    ]);
    expect(quotaWindows(snapshot, 6000000)).toEqual([]);
    expect(quotaWindows(undefined, 0)).toEqual([]);
    expect(remainingTime(0)).toBe("Refresh to check");
    expect(remainingTime(1)).toBe("1m");
    expect(remainingTime(3600001)).toBe("1h 1m");
    expect(remainingTime(25 * 3600000)).toBe("1d 1h");
  });
  it("reads subscription snapshots using the active daemon bearer and rejects invalid percentages", async () => {
    const transport = vi.fn(async (_input: RequestInfo | URL, _options?: RequestInit) =>
      Response.json(snapshot)
    );
    const api = daemonClient({ ...localDaemon, token: "token" }, undefined, transport);
    expect(await api.subscription("codex")).toEqual(snapshot);
    const [input, options] = transport.mock.calls[0] ?? [];
    expect(input).toBe(localDaemon.url + "/api/subscriptions/codex");
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer token");
    transport.mockResolvedValueOnce(
      Response.json({ ...snapshot, windows: [{ minutes: 300, remaining: 101, resetsAt: 6000 }] })
    );
    await expect(api.subscription("claude")).rejects.toThrow();
  });
  it("counts only active messages by role and assigns the residual to the compacted summary", () => {
    const session = { ...localSession("bot", "thread"), activeTokens: 25, compactedSummary: "summary" };
    const roles = ["user", "assistant", "tool", "handoff", "system"] as const;
    const active = roles.map((role, i) => ({
      ...localMessage(session.id, "content"),
      role,
      estimatedTokens: i + 1
    }));
    const parts = contextParts({
      session,
      activeMessageIds: active.map((m) => m.id),
      messages: [...active, localMessage(session.id, "archived")]
    });
    expect(parts.map(([label, count]) => [label, count])).toEqual([
      ["System messages", 5],
      ["Compacted summary", 10],
      ["Handoffs", 4],
      ["Tool results", 3],
      ["Your messages", 1],
      ["Assistant messages", 2]
    ]);
    expect(parts.reduce((sum, [, count]) => sum + count, 0)).toBe(session.activeTokens);
  });
  it("keeps last-reply usage separate from context and sends effort alongside voice", async () => {
    const session = localSession(research.id, "thread");
    const event = {
      type: "turn_completed",
      sessionId: session.id,
      turnId: "turn",
      activeTokens: 234,
      providerInputTokens: 1240,
      providerOutputTokens: 84,
      message: localMessage(session.id, "response", research.id)
    } as const;
    const events = [
      {
        type: "turn_started",
        sessionId: session.id,
        turnId: "turn",
        activeTokens: 220,
        userMessage: localMessage(session.id, "question"),
        botId: research.id
      },
      event
    ];
    const transport = vi.fn(
      async (_input: RequestInfo | URL, _options?: RequestInit) =>
        new Response(events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""), {
          headers: { "Content-Type": "text/event-stream" }
        })
    );
    const api = daemonClient(localDaemon, undefined, transport);
    let thread = conversation(session);
    await api.send(
      session.id,
      research.id,
      "question",
      (e) => {
        thread = applyEvent(thread, e);
      },
      undefined,
      [research.id],
      "high",
      { character: "azusa" }
    );
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({
      effort: "high",
      voice: { character: "azusa" }
    });
    expect(thread.usage).toEqual({ input: 1240, output: 84 });
    expect(thread.session.activeTokens).toBe(234);
  });
});

describe("Model selection", () => {
  it("keeps the requested subscription list and reports per-model efforts only", () => {
    expect(subscriptions).toEqual(["codex", "claude"]);
    expect(modelChoices("codex", snapshot).get("model-a")).toEqual(["low", "high"]);
    expect(modelChoices("codex", null, "custom").get("custom")).toEqual([]);
    expect(modelChoices(undefined, snapshot).size).toBe(0);
    expect(modelChoices("claude", null).get("haiku")).toEqual([]);
    expect(modelChoices("claude", null).get("opus")).toContain("high");
    expect(modelChoices("claude", null).has("model-a")).toBe(false);
  });
  it("promotes an exact fallback once while preserving alternate models and endpoint order", () => {
    const primary = { provider: "claude", modelHint: "sonnet" } as const;
    const endpoint = { endpointId: "test" };
    const alternate = { ...primary, modelHint: "opus" };
    const bot = { ...research, providerEndpointId: "old", fallbackChain: [endpoint, primary, alternate] };
    expect(quickRoute({ bot }, primary)).toEqual({
      ...primary,
      providerEndpointId: null,
      fallbackChain: [endpoint, alternate]
    });
    expect(quickRoute({ bot }, endpoint)).toEqual({
      providerEndpointId: "test",
      modelHint: null,
      fallbackChain: [primary, alternate]
    });
    expect(quickRoute({ bot }, { provider: "codex" }).modelHint).toBeNull();
  });
  it("isolates effort by daemon, bot, provider and model", () => {
    const bot = { ...research, provider: "codex" as const, modelHint: "a" };
    const key = effortKey("local", bot);
    expect(key).not.toBe(effortKey("remote", bot));
    for (const change of [
      { provider: "claude" as const },
      { id: "another" },
      { modelHint: "b" },
      { providerEndpointId: "api" }
    ])
      expect(key).not.toBe(effortKey("local", { ...bot, ...change }));
  });
  it("keeps model selection outside the composer with a non-submitting context trigger next to dictation", () => {
    function Mobile() {
      const w = useWorkspace(localDaemon, false);
      return (
        <Chat
          workspace={{ ...w, connecting: false, busy: false }}
          mobile
          studio={false}
          open={vi.fn()}
          back={vi.fn()}
          domain="localhost"
        />
      );
    }
    vi.stubGlobal("localStorage", { getItem: () => null });
    try {
      const html = renderToStaticMarkup(<Mobile />);
      const [header, composer] = html.split('<form class="composer">');
      expect(header).toContain('aria-label="Change model"');
      expect(header).toContain('aria-label="Call"');
      expect(composer).toContain('type="button" class="context-trigger"');
      expect(composer).toContain("dictate");
      expect(composer).not.toContain("model-trigger");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
