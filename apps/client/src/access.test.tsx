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
import { Settings } from "./Inspectors.js";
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
    <Settings
      workspace={{ ...w, connecting: false }}
      connection={connection}
      remember
      theme="Light"
      setTheme={vi.fn()}
      connect={vi.fn()}
    />
  );
}

afterEach(() => vi.unstubAllGlobals());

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
    expect(html).toContain("Forget Mac");
    expect(html).not.toContain(token);
    expect(html).not.toContain("Bearer token");
    const manual = renderToStaticMarkup(<General connection={localDaemon} />);
    expect(manual).toContain("Scan Mac QR code");
    expect(manual).toContain("Choose a photo");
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
    await expect(desktopConnection({ ...paired, token: "" })).rejects.toThrow("ended");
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
    await expect(desktopConnection(hint)).rejects.toThrow("Unlock");
    await expect(forgetDevice(hint)).rejects.toThrow();
    for (const value of [null, "bad"]) {
      invoke.mockResolvedValueOnce(value);
      await expect(desktopConnection(hint)).rejects.toThrow("missing");
    }
    invoke.mockResolvedValueOnce(token);
    expect(await desktopConnection(hint)).toEqual(paired);
  });
  it("recognizes a revoked device without offering owner actions or echoing the response", async () => {
    const api = daemonClient(paired, undefined, async () =>
      Response.json({ error: { code: "unauthorized", message: token } }, { status: 401 })
    );
    expect(api.localOwner).toBe(false);
    await expect(api.health()).rejects.toThrow("Access expired or revoked");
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
    await expect(openGoogle(start)).rejects.toThrow("Allow pop-ups");
  });
});
