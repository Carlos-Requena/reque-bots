import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { encode } from "uqr";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  access,
  forgetDevice,
  googleUrl,
  openGoogle,
  pairingPayload,
  parsePairing,
  saveDevice
} from "./access.js";
import { daemonClient, desktopConnection, localDaemon, type Connection } from "./daemonClient.js";
import { Connect } from "./Inspectors.js";
import { DeviceJoin, DeviceManager } from "./Pairing.js";
import { readConnection, saveConnection } from "./preferences.js";
import { readQR } from "./qrReader.js";
import { useWorkspace } from "./useWorkspace.js";

const url = "https://mac.private.ts.net";
const token = "x".repeat(43);
const paired = { url, token, paired: true };
const authorization = "https://accounts.google.com/o/oauth2/v2/auth?state=example";
const empty = { devices: [], pending: null };

function storage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value)
  };
}

function iphone() {
  const invoke = vi.fn();
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  vi.stubGlobal("navigator", { userAgent: "iPhone" });
  return invoke;
}

function General({ connection }: { connection: Connection }) {
  const w = useWorkspace(connection, false);
  return (
    <Connect workspace={{ ...w, connecting: false }} connection={connection} remember connect={vi.fn()} />
  );
}

const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("Pairing", () => {
  it("reads a locally encoded QR image and normalizes its destination", () => {
    const value = pairingPayload("https://MAC.private.ts.net:443/", token);
    const { data, size } = encode(value, { ecc: "M", border: 4 });
    const width = size * 5;
    const pixels = new Uint8ClampedArray(width * width * 4);
    for (let i = 0; i < width * width; i++) {
      const dark = data[Math.floor(i / width / 5)]?.[Math.floor((i % width) / 5)];
      pixels.set(dark ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4);
    }
    const result = readQR({ width, height: width, data: pixels, colorSpace: "srgb" });
    expect(parsePairing(result)).toEqual({ url, ticket: token });
    expect(parsePairing(pairingPayload("https://mac.local:4781", token)).url).toBe("https://mac.local:4781");
  });
  it.each([
    "http://mac.local",
    "https://mac.local.invalid",
    "https://ts.net",
    "https://mac.ts.net@evil.local",
    "https://mac.ts.net/#x",
    "https://mac.local?q",
    "https://mac.local/../",
    "https://mac.local:0",
    "https://.local",
    "https://mac.local/a"
  ])("rejects %s before any exchange", (target) => {
    expect(() =>
      parsePairing(JSON.stringify({ url: target, ticket: token, type: "requena-pair-v1" }))
    ).toThrow();
  });
  it("rejects unrelated, oversized and malformed codes", () => {
    const valid = { url, ticket: token, type: "requena-pair-v1" };
    for (const input of [
      { ...valid, type: "unknown" },
      { ...valid, ticket: "short" },
      { ...valid, token }
    ])
      expect(() => parsePairing(JSON.stringify(input))).toThrow();
    expect(() => parsePairing(" ".repeat(1024) + JSON.stringify(valid))).toThrow();
  });
  it("sends the six digits unchanged with the pending invitation id", async () => {
    const json = vi.fn().mockResolvedValue(empty);
    await access(json).approveDevice("invitation", "000213");
    expect(json).toHaveBeenCalledWith("pairing/approve", "POST", { id: "invitation", code: "000213" });
  });
  it("never fills the manual form from a paired connection", () => {
    vi.stubGlobal("localStorage", storage());
    const html = renderToStaticMarkup(<General connection={paired} />);
    expect(html).toContain("Olvidar este Mac");
    expect(html).not.toContain(token);
    expect(html).not.toContain("Clave de acceso");
    const manual = renderToStaticMarkup(<General connection={localDaemon} />);
    expect(manual).toContain("Escanear el código del Mac");
    expect(manual).toContain("Elegir una foto");
  });
  it("discards browser-only pairing on reload even when remember was set", async () => {
    const store = storage();
    const device = await saveDevice(paired);
    expect(device.sessionOnly).toBe(true);
    saveConnection(store, device, true);
    expect(store.getItem("requena.daemon")).not.toContain(token);
    expect(readConnection(store)).toEqual(localDaemon);
    store.setItem("requena.daemon", JSON.stringify(paired));
    expect(readConnection(store)).toEqual(localDaemon);
    await expect(desktopConnection({ ...paired, token: "" })).rejects.toThrow("ha terminado");
  });
  it("binds native persistence and restoration to the selected Mac and forgets via Keychain", async () => {
    const invoke = iphone();
    const store = storage();
    expect(await desktopConnection(localDaemon)).toBe(localDaemon);
    expect(invoke).not.toHaveBeenCalled();
    const device = await saveDevice(paired);
    expect(invoke).toHaveBeenCalledWith("save_pairing", { url, token });
    saveConnection(store, device, true);
    expect(JSON.parse(store.getItem("requena.daemon") ?? "")).toEqual({ url, paired: true });
    store.setItem("requena.daemon", JSON.stringify({ ...paired, token: "untrusted" }));
    const hint = readConnection(store);
    expect(hint.token).toBe("");
    invoke.mockResolvedValueOnce(token);
    expect(await desktopConnection(hint)).toEqual(paired);
    expect(invoke).toHaveBeenLastCalledWith("paired_token", { url });
    await forgetDevice(hint);
    expect(invoke).toHaveBeenLastCalledWith("forget_pairing");
  });
  it("keeps failed writes in memory, allows retries after locked reads and surfaces failed deletion", async () => {
    const invoke = iphone().mockRejectedValue(new Error(token));
    const store = storage();
    const device = await saveDevice(paired);
    expect(device).toEqual({ ...paired, sessionOnly: true });
    saveConnection(store, device, true);
    expect(readConnection(store)).toEqual(localDaemon);
    await forgetDevice(device);
    expect(invoke).toHaveBeenCalledTimes(1);
    const hint = { ...paired, token: "" };
    await expect(desktopConnection(hint)).rejects.toThrow("Desbloquea");
    await expect(forgetDevice(hint)).rejects.toThrow();
    for (const value of [null, "bad"]) {
      invoke.mockResolvedValueOnce(value);
      await expect(desktopConnection(hint)).rejects.toThrow("no está en el llavero");
    }
    invoke.mockResolvedValueOnce(token);
    expect(await desktopConnection(hint)).toEqual(paired);
  });
  it("recognizes a revoked device without offering owner actions or echoing the response", async () => {
    const api = daemonClient(paired, undefined, async () =>
      Response.json({ error: { code: "unauthorized", message: token } }, { status: 401 })
    );
    expect(api.localOwner).toBe(false);
    await expect(api.health()).rejects.toThrow("El acceso ha caducado");
    expect(daemonClient({ ...localDaemon, token }).localOwner).toBe(true);
  });
});

describe("Google Workspace", () => {
  it("imports only Desktop client credentials, never displaying echoed secrets", async () => {
    const clientId = "local.apps.googleusercontent.com";
    const file = new File(
      [JSON.stringify({ installed: { client_id: clientId, client_secret: token, extra: "ignored" } })],
      "client.json"
    );
    const transport = vi.fn(async (_target: RequestInfo | URL, _options?: RequestInit) =>
      Response.json({ error: { code: "invalid", message: token } }, { status: 400 })
    );
    const api = daemonClient({ ...localDaemon, token: "owner" }, undefined, transport);
    await expect(api.access.configureGoogle(file)).rejects.not.toThrow(token);
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ clientId, clientSecret: token }));
    await expect(api.access.configureGoogle(new File([token], "bad.json"))).rejects.toThrow("Desktop");
    expect(transport).toHaveBeenCalledOnce();
  });
  it("opens only the exact authorization endpoint using the Mac command", async () => {
    const invoke = vi.fn();
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    const json = vi.fn().mockResolvedValue({ url: authorization });
    await openGoogle(() => access(json).startGoogle(["gmail", "drive"]));
    expect(json).toHaveBeenCalledWith("google/start", "POST", { services: ["gmail", "drive"] });
    expect(invoke).toHaveBeenCalledWith("open_google", { url: authorization });
    for (const invalid of [
      authorization + "#fragment",
      authorization.replace(".com/", ".com.evil/"),
      authorization.replace("https", "http"),
      authorization.replace(".com/", ".com:444/"),
      authorization.replace("auth?", "evil?"),
      authorization.replace("//", "//secret@")
    ])
      expect(() => googleUrl({ url: invalid })).toThrow();
  });
  it("reserves a tab on click and isolates it before awaiting sign-in", async () => {
    const popup = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.fn().mockReturnValue(popup);
    vi.stubGlobal("window", { open });
    const start = vi.fn(async () => authorization);
    await openGoogle(start);
    expect(open).toHaveBeenCalledBefore(start);
    expect(popup.opener).toBeNull();
    expect(popup.location.replace).toHaveBeenCalledWith(authorization);
    await expect(openGoogle(async () => "https://invalid.example")).rejects.toThrow();
    expect(popup.close).toHaveBeenCalledOnce();
    open.mockReturnValueOnce(null);
    await expect(openGoogle(start)).rejects.toThrow("ventanas emergentes");
  });
});

class NodeStub extends EventTarget {
  readonly nodeType = 1;
  readonly nodeName: string;
  readonly tagName: string;
  readonly ownerDocument = document;
  readonly style = {};
  readonly children: NodeStub[] = [];
  readonly attributes = new Map<string, string>();
  textContent = "";
  value = "";
  files: File[] = [];
  srcObject: unknown = null;
  readyState = 4;
  videoWidth = 1280;
  videoHeight = 720;
  constructor(tag: string) {
    super();
    this.nodeName = tag;
    this.tagName = tag;
  }
  set nodeValue(value: string) {
    this.textContent = value;
  }
  appendChild(child: NodeStub) {
    this.children.push(child);
  }
  removeChild(child: NodeStub) {
    this.children.splice(this.children.indexOf(child), 1);
  }
  insertBefore(child: NodeStub, next: NodeStub) {
    this.children.splice(this.children.indexOf(next), 0, child);
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  attachEvent() {}
  detachEvent() {}
  play() {
    return Promise.resolve();
  }
  all(): NodeStub[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
  get text(): string {
    return this.textContent + this.children.map((child) => child.text).join("");
  }
}

function pixelsOf(value: string, scale = 4) {
  const { data, size } = encode(value, { ecc: "M", border: 4 });
  const width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let i = 0; i < width * width; i++)
    if (data[Math.floor(i / width / scale)]?.[Math.floor((i % width) / scale)]) pixels.set([0, 0, 0], i * 4);
  return { width, height: width, data: pixels, colorSpace: "srgb" as const };
}

const blank = { width: 8, height: 8, data: new Uint8ClampedArray(256).fill(255), colorSpace: "srgb" as const };

async function mount(view: React.ReactNode) {
  const screen: { frame: ImageData } = { frame: blank };
  const context = { drawImage: vi.fn(), getImageData: () => screen.frame };
  const createElement = (tag: string) =>
    Object.assign(new NodeStub(tag), tag === "canvas" ? { getContext: () => context } : {});
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    documentElement: { dataset: {} },
    querySelector: () => null,
    createElement,
    createElementNS: (_namespace: string, tag: string) => createElement(tag),
    createTextNode: (textContent: string) => Object.assign(createElement("#text"), { textContent })
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: NodeStub })
  );
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = createElement("div");
  const root = createRoot(container as unknown as HTMLElement);
  roots.push(root);
  await act(async () => root.render(view));
  const find = (test: (node: NodeStub) => boolean) => container.all().find(test);
  const button = (label: string) => find((node) => node.nodeName === "button" && node.text.includes(label));
  async function dispatch(target: NodeStub | undefined, type: string) {
    if (!target) throw new Error("Missing target for " + type);
    const event = Object.defineProperty(new Event(type), "target", { value: target });
    await act(async () => void container.dispatchEvent(event));
  }
  return {
    screen,
    doc,
    container,
    find,
    button,
    dispatch,
    click: (label: string) => dispatch(button(label), "click"),
    unmount: () => act(async () => root.unmount()),
    until: (test: () => void) =>
      vi.waitFor(
        async () => {
          await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
          test();
        },
        { timeout: 4000 }
      )
  };
}

describe("Tailscale setup", () => {
  const off = {
    status: "serve_inactive",
    installed: true,
    running: true,
    serving: false,
    serveMode: "none",
    daemonPort: 4781,
    url
  };
  const on = { ...off, status: "ready", serving: true, serveMode: "background" };

  async function manager(...statuses: unknown[]) {
    const calls: string[] = [];
    let pending: unknown = null;
    const transport = vi.fn(async (target: RequestInfo | URL, options?: RequestInit) => {
      const path = String(target).split("/api/")[1] ?? "";
      if (options?.method === "POST") calls.push(path);
      if (path === "pairing") return Response.json({ devices: [], pending });
      if (path === "pairing/start") {
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        pending = { id: "invitation", expiresAt, claim: null };
        return Response.json({ id: "invitation", ticket: token, expiresAt });
      }
      const next = statuses.length > 1 ? statuses.shift() : statuses[0];
      return typeof next === "number"
        ? Response.json({ error: { code: "conflict", message: "No." } }, { status: next })
        : Response.json(next);
    });
    const view = await mount(<DeviceManager api={daemonClient({ ...localDaemon, token: "owner" }, undefined, transport)} />);
    await view.until(() => expect(view.container.text).not.toContain("Mirando Tailscale"));
    const qr = () => view.find((node) => node.attributes.get("class") === "pair-qr");
    function scanned() {
      const path = qr()?.all().find((node) => node.nodeName === "path")?.attributes.get("d") ?? "";
      const size = Number(qr()?.attributes.get("viewBox")?.split(" ")[3]);
      const width = size * 4;
      const data = new Uint8ClampedArray(width * width * 4).fill(255);
      for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g))
        for (let row = 0; row < 4; row++)
          for (let column = 0; column < 4; column++)
            data.set([0, 0, 0], ((Number(y) * 4 + row) * width + Number(x) * 4 + column) * 4);
      return parsePairing(readQR({ width, height: width, data, colorSpace: "srgb" }));
    }
    async function submit(value: string) {
      const input = view.find((node) => node.nodeName === "input");
      if (!input) throw new Error("Missing address");
      await view.dispatch(input, "focusin");
      input.value = value;
      await view.dispatch(input, "keyup");
      await view.dispatch(view.find((node) => node.nodeName === "form"), "submit");
    }
    return { ...view, calls, qr, scanned, submit };
  }

  it("uses the ready address without typing and turns off only a background session", async () => {
    const view = await manager(on, on, off);
    expect(view.container.text).toContain("Listo para emparejar" + url);
    expect(view.find((node) => node.nodeName === "details")?.attributes.has("open")).toBe(false);
    await view.click("Apagar el acceso desde fuera");
    expect(view.calls).toEqual(["pairing/tailscale/disable"]);
    await view.click("Crear código");
    expect(view.qr()).toBeUndefined();
    expect(view.calls).toHaveLength(1);
    expect(view.button("Permitirlo y crear el código")).toBeDefined();

    const foreground = await manager({ ...on, serveMode: "foreground" });
    expect(foreground.button("Apagar el acceso desde fuera")).toBeUndefined();
    expect(foreground.container.text).toContain("terminal con Tailscale Serve mantiene abierta");
    await foreground.click("Crear código");
    expect(foreground.scanned()).toEqual({ url, ticket: token });
  });
  it("enables remote access and shows the QR code in one click", async () => {
    const view = await manager(off, on);
    expect(view.button("Crear código")).toBeUndefined();
    await view.click("Permitirlo y crear el código");
    expect(view.calls).toEqual(["pairing/tailscale/enable", "pairing/start"]);
    expect(view.scanned()).toEqual({ url, ticket: token });
  });
  it("creates no invitation when enabling does not end in ready", async () => {
    const detail = "Tailscale Serve did not start. Try again from this Mac.";
    const view = await manager(off, { ...off, status: "error", detail });
    await view.click("Permitirlo y crear el código");
    expect(view.calls).toEqual(["pairing/tailscale/enable"]);
    expect(view.qr()).toBeUndefined();
    expect(view.container.text).toContain("Tailscale Serve no ha arrancado. Prueba otra vez desde este Mac.");
    await view.submit(url);
    expect(view.calls).toHaveLength(1);
    expect(view.container.text).toContain("aún no responde en esa dirección");
  });
  it.each(["serve_wrong_target", "not_installed", "https_disabled", "logged_out", "not_running", "error"])(
    "shows the daemon guidance for %s and checks again",
    async (status) => {
      const detail = "Guidance for " + status;
      const view = await manager({ ...off, status, detail }, on);
      expect(view.container.text).toContain(detail);
      expect(view.button("Crear código")).toBeUndefined();
      expect(view.button("Permitirlo y crear el código")).toBeUndefined();
      await view.click("Mirar otra vez");
      expect(view.button("Crear código")).toBeDefined();
      expect(view.calls).toEqual([]);
    }
  );
  it.each([404, 409])("falls back to the manual address after a %s", async (status) => {
    const view = await manager(status);
    expect(view.find((node) => node.nodeName === "details")?.attributes.has("open")).toBe(true);
    await view.submit("http://mac.local");
    expect(view.calls).toEqual([]);
    await view.submit("https://mac.local:4781");
    expect(view.scanned()).toEqual({ url: "https://mac.local:4781", ticket: token });
  });
});

describe("Live scanner", () => {
  function camera(result?: Error) {
    const track = { readyState: "live", stop: vi.fn() };
    const getUserMedia = vi.fn(async (_constraints: MediaStreamConstraints) => {
      if (result) throw result;
      return { getTracks: () => [track] };
    });
    const vibrate = vi.fn();
    vi.stubGlobal("navigator", { userAgent: "iPhone", mediaDevices: { getUserMedia }, vibrate });
    return { track, getUserMedia, vibrate };
  }
  const join = () => mount(<DeviceJoin connection={localDaemon} connect={vi.fn()} />);
  const video = (view: Awaited<ReturnType<typeof join>>) => view.find((node) => node.nodeName === "video");

  async function aimed() {
    const device = camera();
    const view = await join();
    await view.click("Escanear el código del Mac");
    await view.until(() => expect(video(view)?.srcObject).toBeTruthy());
    return { ...device, view };
  }

  it("ignores other codes, then stops the camera on a pairing code and still asks to confirm", async () => {
    const { track, getUserMedia, vibrate, view } = await aimed();
    expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    view.screen.frame = pixelsOf("https://example.com");
    await view.until(() => expect(view.container.text).toContain("Ese no es. Apunta al código de tu Mac."));
    expect(track.stop).not.toHaveBeenCalled();
    view.screen.frame = pixelsOf(pairingPayload(url, token));
    await view.until(() => expect(view.button("Pedir acceso")).toBeDefined());
    expect(view.container.text).toContain(url);
    expect(video(view)).toBeUndefined();
    expect(track.stop).toHaveBeenCalled();
    expect(vibrate).toHaveBeenCalledExactlyOnceWith(30);
  });
  it("stops the camera on cancel, when hidden and on unmount", async () => {
    const cancelled = await aimed();
    await cancelled.view.click("Cancelar");
    expect(cancelled.track.stop).toHaveBeenCalled();
    expect(cancelled.view.button("Escanear el código del Mac")).toBeDefined();

    const hidden = await aimed();
    hidden.view.doc.visibilityState = "hidden";
    await act(async () => void hidden.view.doc.dispatchEvent(new Event("visibilitychange")));
    expect(hidden.track.stop).toHaveBeenCalled();
    expect(video(hidden.view)).toBeUndefined();

    const closed = await aimed();
    await closed.view.unmount();
    expect(closed.track.stop).toHaveBeenCalled();
  });
  it("stops a camera that opens after cancel", async () => {
    const { track, getUserMedia } = camera();
    let open = () => {};
    getUserMedia.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (open = resolve));
      return { getTracks: () => [track] };
    });
    const view = await join();
    await view.click("Escanear el código del Mac");
    await view.until(() => expect(getUserMedia).toHaveBeenCalled());
    await view.click("Cancelar");
    expect(track.stop).not.toHaveBeenCalled();
    open();
    await view.until(() => expect(track.stop).toHaveBeenCalled());
  });
  it.each([
    ["NotAllowedError", "No hay permiso para la cámara"],
    ["NotFoundError", "no tiene cámara"]
  ])("explains %s and promotes the photo fallback", async (name, message) => {
    camera(new DOMException("", name));
    const view = await join();
    expect(view.button("Elegir una foto")?.attributes.get("class")).toBe("pill");
    await view.click("Escanear el código del Mac");
    await view.until(() => expect(view.container.text).toContain(message));
    expect(view.button("Elegir una foto")?.attributes.get("class")).toBe("primary");
  });
  it("explains a missing camera API", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    const view = await join();
    await view.click("Escanear el código del Mac");
    await view.until(() => expect(view.container.text).toContain("Aquí no se puede escanear"));
  });
  it("reads a photo and tells its failures apart", async () => {
    camera();
    const view = await join();
    const decode = vi.fn(async () => {});
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        naturalWidth = 100;
        naturalHeight = 100;
        decode = decode;
      }
    );
    async function choose(frame: ImageData, message: string) {
      view.screen.frame = frame;
      const input = view.find((node) => node.attributes.get("aria-label") === "Foto del código");
      if (input) input.files = [new File(["image"], "photo.png", { type: "image/png" })];
      await view.dispatch(input, "change");
      await view.until(() => expect(view.container.text).toContain(message));
    }
    decode.mockRejectedValueOnce(new DOMException("", "EncodingError"));
    await choose(blank, "no se puede leer");
    await choose(blank, "No se ve ningún código");
    await choose(pixelsOf("https://example.com"), "no es de Requena Bots");
    await choose(pixelsOf(pairingPayload(url, token)), "Pedir acceso");
  });
});
