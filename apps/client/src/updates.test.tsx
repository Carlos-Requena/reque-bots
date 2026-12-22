import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_LATEST_RELEASE_API_URL, UPSTREAM_RELEASES_URL } from "@requena-bots/shared";
import { createUpdates, openRelease, type Updates } from "./updates.js";
import { UpdatesCard, useUpdateOffer } from "./UpdatesCard.js";

const page = `${UPSTREAM_RELEASES_URL}/tag/v1.0.1`;
const asset = `${UPSTREAM_RELEASES_URL}/download/v1.0.1/Requena-Bots_1.0.1`;
const release = {
  tag_name: "v1.0.1",
  html_url: page,
  body: "- Fixes <script>",
  published_at: "2026-12-21T12:00:00Z",
  draft: false,
  assets: [
    { name: "Requena-Bots_1.0.1_aarch64.dmg", browser_download_url: `${asset}_aarch64.dmg` },
    { name: "Requena-Bots_1.0.1.ipa", browser_download_url: `${asset}.ipa` }
  ]
};
const manifest = {
  version: "1.0.1",
  notes: "- Fixes",
  pub_date: "2026-12-21T12:00:00Z",
  platforms: { "darwin-aarch64": { url: `${asset}_aarch64.app.tar.gz`, signature: "c2ln" } }
};

function github(reply: () => Response) {
  const transport = vi.fn(async (_url: string, _options?: RequestInit) => reply());
  vi.stubGlobal("fetch", transport);
  return transport;
}

function desktop(replies: Record<string, () => unknown>) {
  const invoke = vi.fn(async (command: string, _data?: Record<string, string>) => {
    const reply = replies[command];
    if (!reply) throw new Error("Unexpected command " + command);
    return reply();
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0 });
  return invoke;
}

function fail(value: unknown): never {
  throw value;
}

async function checked(trigger: "startup" | "manual" = "manual") {
  const updates = createUpdates();
  await updates.check(trigger);
  return updates;
}

const card = (updates: Updates) => renderToStaticMarkup(<UpdatesCard updates={updates} />);
function Offer({ updates }: { updates: Updates }) {
  return useUpdateOffer(updates)?.version;
}
const notice = (updates: Updates) => renderToStaticMarkup(<Offer updates={updates} />);

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0 });
});
afterEach(() => vi.unstubAllGlobals());

describe("web client", () => {
  it("reads the public API without credentials and offers the release page", async () => {
    const transport = github(() => Response.json(release));
    const updates = await checked("startup");
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      UPSTREAM_LATEST_RELEASE_API_URL,
      expect.objectContaining({ cache: "no-store", credentials: "omit", redirect: "error" })
    );
    expect(transport.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(updates.snapshot()).toMatchObject({
      status: "available",
      currentVersion: "1.0.0",
      latestVersion: "1.0.1",
      installMode: "manual",
      releaseUrl: page
    });
    expect(updates.snapshot()).not.toHaveProperty("iosDownloadUrl");
    const html = card(updates);
    expect(html).toContain("Ya está la versión 1.0.1.");
    expect(html).toContain("Abrir su página");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("Descargar y reiniciar");
    expect(notice(updates)).toBe("1.0.1");
  });
  it.each(["v1.0.0", "v0.9.0", "v1.0.0-alpha.2"])("is up to date when the latest release is %s", async (tag_name) => {
    github(() => Response.json({ ...release, tag_name }));
    const updates = await checked();
    expect(updates.snapshot().status).toBe("up_to_date");
    expect(card(updates)).toContain("Estás al día. Mirado a las");
    expect(notice(updates)).toBe("");
  });
  it("hides a notice that was dismissed for this version only", async () => {
    github(() => Response.json(release));
    const updates = await checked();
    vi.stubGlobal("localStorage", { getItem: () => "1.0.1" });
    expect(notice(updates)).toBe("");
    vi.stubGlobal("localStorage", { getItem: () => "1.0.0" });
    expect(notice(updates)).not.toBe("");
    vi.stubGlobal("localStorage", { getItem: () => fail(new DOMException("blocked", "SecurityError")) });
    expect(notice(updates)).not.toBe("");
  });
  it.each([
    ["no releases", () => new Response(null, { status: 404 }), "unavailable", "No hay ninguna versión publicada"],
    ["a rate limit", () => new Response(null, { status: 403 }), "error", "GitHub pide esperar"],
    ["an outage", () => new Response(null, { status: 503 }), "error", "GitHub no responde"],
    ["no network", () => fail(new TypeError("offline")), "error", "No se llega a GitHub"],
    ["a timeout", () => fail(new DOMException("late", "TimeoutError")), "error", "No se llega a GitHub"],
    ["no JSON", () => new Response("<html>"), "error", "no se entiende"],
    ["a bad tag", () => Response.json({ ...release, tag_name: "nightly" }), "error", "no se entiende"],
    ["a foreign page", () => Response.json({ ...release, html_url: "https://evil.example/" }), "error", "no se entiende"]
  ])("is silent at startup and explains itself on request after %s", async (_name, reply, status, message) => {
    github(reply);
    const startup = await checked("startup");
    expect(startup.snapshot()).toEqual({ status: "idle", currentVersion: "1.0.0" });
    expect(notice(startup)).toBe("");
    const manual = await checked();
    expect(manual.snapshot()).toMatchObject({ status, error: expect.stringContaining(message) });
    expect(card(manual)).toContain(message);
  });
  it("runs one check at a time", async () => {
    const transport = github(() => Response.json(release));
    const updates = createUpdates();
    await Promise.all([updates.check("startup"), updates.check("manual")]);
    expect(transport).toHaveBeenCalledOnce();
  });
  it("opens only upstream pages, isolated from the app", async () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    await openRelease(page);
    expect(open).toHaveBeenCalledExactlyOnceWith(page, "_blank", "noopener,noreferrer");
    await expect(openRelease("https://evil.example/releases/")).rejects.toThrow("no se entiende");
    expect(open).toHaveBeenCalledOnce();
  });
});

describe("iOS", () => {
  function iphone() {
    const invoke = desktop({ app_version: () => "1.0.0", open_release_url: () => null });
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    return invoke;
  }
  it("offers the release and its .ipa, and never the desktop installer", async () => {
    const invoke = iphone();
    github(() => Response.json(release));
    const updates = await checked();
    expect(updates.snapshot()).toMatchObject({ installMode: "mobile_release", iosDownloadUrl: `${asset}.ipa` });
    const html = card(updates);
    expect(html).toContain("Apple no deja que una app se cambie a sí misma");
    expect(html).toContain("Descargar .ipa");
    expect(html).not.toContain("Descargar y reiniciar");
    await updates.install();
    await openRelease(page);
    expect(invoke.mock.calls).toEqual([["app_version"], ["open_release_url", { url: page }]]);
  });
  it("rejects a foreign .ipa", async () => {
    iphone();
    github(() =>
      Response.json({ ...release, assets: [{ name: "a.ipa", browser_download_url: "https://evil.example/a.ipa" }] })
    );
    expect((await checked()).snapshot()).toMatchObject({ status: "error" });
  });
});

describe("macOS", () => {
  const available = { app_version: () => "1.0.0", check_desktop_update: () => ({ status: "available", manifest }) };
  it("installs the version that was shown, then restarts", async () => {
    const invoke = desktop({ ...available, install_desktop_update: () => null });
    const transport = github(() => Response.json(release));
    const updates = await checked("startup");
    expect(updates.snapshot()).toMatchObject({ status: "available", installMode: "desktop_auto", releaseUrl: page });
    expect(card(updates)).toContain("Descargar y reiniciar");
    const seen: string[] = [];
    updates.subscribe(() => seen.push(updates.snapshot().status));
    await Promise.all([updates.install(), updates.install()]);
    expect(seen).toEqual(["downloading", "ready_to_restart"]);
    expect(invoke.mock.calls.filter(([name]) => name === "install_desktop_update")).toEqual([
      ["install_desktop_update", { version: "1.0.1" }]
    ]);
    expect(transport).not.toHaveBeenCalled();
  });
  it("reports a rejected signature and keeps the release link", async () => {
    const message = "The update signature is not valid, so nothing was installed.";
    desktop({ ...available, install_desktop_update: () => fail(message) });
    const updates = await checked();
    await updates.install();
    expect(updates.snapshot()).toEqual({ status: "error", currentVersion: "1.0.0", error: message, releaseUrl: page });
    expect(card(updates)).toContain("Abrir su página");
  });
  it("falls back to the release page while no signing key is configured", async () => {
    const invoke = desktop({ app_version: () => "1.0.0", check_desktop_update: () => ({ status: "unconfigured" }) });
    github(() => Response.json(release));
    const updates = await checked();
    expect(updates.snapshot()).toMatchObject({ status: "available", installMode: "manual" });
    expect(card(updates)).toContain("Esta copia no se actualiza sola");
    await updates.install();
    expect(invoke).not.toHaveBeenCalledWith("install_desktop_update", expect.anything());
  });
  it.each([
    [{ status: "up_to_date" }, "up_to_date"],
    [{ status: "no_release" }, "unavailable"],
    [{ status: "available", manifest: { ...manifest, version: "1.0.0" } }, "up_to_date"],
    [{ status: "available", manifest: { ...manifest, version: "newest" } }, "error"],
    [
      {
        status: "available",
        manifest: { ...manifest, platforms: { "darwin-aarch64": { url: "http://evil.example/a", signature: "c2ln" } } }
      },
      "error"
    ],
    [{ status: "unknown" }, "error"]
  ])("maps the native reply %j to %s", async (reply, status) => {
    desktop({ app_version: () => "1.0.0", check_desktop_update: () => reply });
    expect((await checked()).snapshot().status).toBe(status);
  });
  it("trusts the installed version over the bundled one", async () => {
    desktop({ app_version: () => "1.0.1", check_desktop_update: () => ({ status: "available", manifest }) });
    expect((await checked()).snapshot()).toMatchObject({ status: "up_to_date", currentVersion: "1.0.1" });
  });
});
