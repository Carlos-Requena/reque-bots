import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { App } from "./App.js";
import { localMessage, previewGroup, sampleConversation } from "./conversation.js";
import { fleet, research } from "./preview.js";
import { previewControls } from "./previewControls.js";

vi.mock("./Stage.js", () => ({ Stage: () => null }));

class ElementStub extends EventTarget {
  readonly nodeType = 1;
  readonly ownerDocument = document;
  readonly style = { setProperty: vi.fn() };
  readonly children: ElementStub[] = [];
  readonly attributes = new Map<string, string>();
  textContent = "";
  checked = false;
  type = "";
  readonly options: ElementStub[] = [];
  constructor(readonly tagName: string) {
    super();
  }
  appendChild(child: ElementStub) {
    this.children.push(child);
  }
  removeChild(child: ElementStub) {
    this.children.splice(this.children.indexOf(child), 1);
  }
  insertBefore(child: ElementStub, next: ElementStub) {
    this.children.splice(this.children.indexOf(next), 0, child);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  find(test: (element: ElementStub) => boolean): ElementStub | undefined {
    if (test(this)) return this;
    for (const child of this.children) {
      const match = child.find(test);
      if (match) return match;
    }
  }
  get text(): string {
    return this.textContent + this.children.map((child) => child.text).join("");
  }
  showModal() {}
  close() {}
  focus() {}
  scrollIntoView() {}
  querySelector() {
    return null;
  }
}

function mount(
  responses: Map<string, unknown>,
  override?: (path: string, method: string) => Response | undefined
) {
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const path = url.split("/api/")[1] ?? "";
    const response = override?.(path, options.method ?? "GET");
    if (response) return response;
    if (path === "health") return Response.json({ status: "ok", authenticated: true, providers: [] });
    if (path === "bots") return Response.json({ bots: fleet });
    if (path === "approvals?status=pending") return Response.json({ approvals: [] });
    if (responses.has(path)) return Response.json(responses.get(path));
    if (path === "sessions") return Response.json({ sessions: [] });
    if (path === "mcp/servers") return Response.json({ servers: [] });
    if (path === "vault/secrets") return Response.json({ secrets: [] });
    throw new Error("Unplanned request " + path);
  });
  const createElement = (tag: string) => new ElementStub(tag);
  const doc = Object.assign(new EventTarget(), {
    documentElement: { dataset: {} },
    querySelector: () => null,
    createElement,
    createElementNS: (_namespace: string, tag: string) => createElement(tag),
    createTextNode: (textContent: string) => Object.assign(createElement("#text"), { textContent })
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      document: doc,
      HTMLIFrameElement: ElementStub,
      matchMedia: (query: string) =>
        Object.assign(new EventTarget(), { matches: query === "(min-width: 1180px)" }),
      setInterval,
      setTimeout
    })
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const container = createElement("DIV");
  const root = createRoot(container as unknown as HTMLElement);
  function get(tag: string, label?: string) {
    const node = container.find(
      (element) => element.tagName === tag && (!label || element.text.includes(label))
    );
    if (!node) throw new Error("Missing " + tag + " " + (label ?? ""));
    return node;
  }
  async function dispatch(target: ElementStub, type: string) {
    await act(async () => {
      container.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: target }));
    });
  }
  return { root, get, click: (label: string) => dispatch(get("button", label), "click"), dispatch };
}

it("keeps the mounted Hooks drawer and its one-time secret through a live group handoff", async () => {
  const { session } = previewGroup();
  const api = previewControls();
  const rotation = await api.rotateHook("review");
  const stream = new TransformStream<Uint8Array>();
  const writer = stream.writable.getWriter();
  const emit = (event: unknown) =>
    writer.write(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"));
  const responses = new Map<string, unknown>([
    ["sessions", { sessions: [session] }],
    ["sessions/" + session.id, { session, messages: [], activeMessageIds: [] }],
    ["hooks", { hooks: await api.hooks() }],
    ["hooks/review/rotate-secret", rotation]
  ]);
  const { root, get, click, dispatch } = mount(responses, (path) => {
    if (path === "sessions/" + session.id + "/messages")
      return new Response(stream.readable, { headers: { "Content-Type": "text/event-stream" } });
  });
  try {
    await act(async () => root.render(<App />));
    await click(session.title);
    await click("@Research Bot");
    await dispatch(get("form"), "submit");
    const turn = { sessionId: session.id, turnId: "turn", activeTokens: 50 };
    await act(async () => {
      await emit({
        ...turn,
        type: "turn_started",
        botId: research.id,
        userMessage: localMessage(session.id, "Hello")
      });
      await emit({
        ...turn,
        type: "turn_completed",
        message: localMessage(session.id, "Hi", research.id),
        providerInputTokens: 10,
        providerOutputTokens: 2
      });
    });
    await click("Plugins & Security");
    await click("Hooks");
    await click("Rotate secret");
    await click("Confirm rotate secret");
    const drawer = get("dialog");
    const studio = get("form", "2D avatar");
    const secret = get("code", rotation.signingSecret);
    await act(async () => {
      await emit({
        type: "bot_handoff",
        sessionId: session.id,
        turnId: "turn",
        fromBotId: research.id,
        toBotId: "copy",
        depth: 1
      });
    });
    expect(get("small", "Research Bot → Copy Bot · Handoff 1")).toBeDefined();
    expect(get("dialog") === drawer).toBe(true);
    expect(drawer.text).toContain(research.name);
    expect(get("form", "2D avatar") === studio).toBe(true);
    expect(get("code", rotation.signingSecret) === secret).toBe(true);
    await click("Stop");
    expect(get("small", "Stopped listening").text).toContain("the daemon may still finish");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("clears a stale inline decision and shows the daemon failure without retrying the page action", async () => {
  const api = previewControls();
  const { approval } = sampleConversation();
  const { sessionId, toolCallId, turnId } = approval;
  const trigger = vi.fn(() =>
    Response.json({
      kind: "invoke_mcp",
      sessionId,
      toolCallId,
      turnId,
      outcome: { status: "approval_required", approval, toolClass: "write" }
    })
  );
  const { root, click, get } = mount(
    new Map<string, unknown>([
      ["pages?botId=research", { pages: [await api.page("research")] }],
      ["routines?botId=research", { routines: [] }]
    ]),
    (path) => {
      if (path === "pages/research/blocks/news/trigger") return trigger();
      if (path === "approvals/sample/decide")
        return Response.json(
          { error: { code: "conflict", message: "Approval already decided." } },
          { status: 409 }
        );
    }
  );
  try {
    await act(async () => root.render(<App />));
    await click("Pages");
    await click("Check headlines");
    await click("Allow once");
    expect(get("dialog").text).toContain("Approval already decided.");
    expect(get("dialog").text).not.toContain("Allow once");
    expect(get("button", "Check headlines").attributes.has("disabled")).toBe(false);
    expect(trigger).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("closes a saved hook editor and retains the secret when the list reload fails", async () => {
  const rotation = await previewControls().rotateHook("review");
  let saved = false;
  const { root, click, get, dispatch } = mount(new Map([["hooks", { hooks: [] }]]), (path, method) => {
    if (path !== "hooks") return;
    if (method === "POST") {
      saved = true;
      return Response.json(rotation);
    }
    if (saved) return new Response(null, { status: 503 });
  });
  vi.stubGlobal(
    "FormData",
    class extends FormData {
      constructor() {
        super();
        this.set("name", "Test hook");
        this.set("url", "https://example.org/hook");
        this.set("stage", "post_response");
        this.set("policy", "fail_closed");
        this.set("timeout", "3000");
        this.set("threshold", "3");
        this.set("cooldown", "60");
      }
    }
  );
  try {
    await act(async () => root.render(<App />));
    await click("Plugins & Security");
    await click("Hooks");
    await click("Create hook");
    const editor = get("form", "HTTPS endpoint");
    expect(editor.text).toContain("Shadow mode (logs only, does not block)");
    expect(editor.find((e) => e.tagName === "input" && e.type === "checkbox")?.checked).toBe(false);
    await dispatch(editor, "submit");
    expect(get("dialog").text).not.toContain("HTTPS endpoint");
    expect(get("dialog").text).toContain("Action succeeded. Reload");
    expect(get("code").text).toBe(rotation.signingSecret);
    expect(get("button", "Reload")).toBeDefined();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
