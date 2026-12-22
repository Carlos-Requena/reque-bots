import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { INTEGRATION_CATALOG, MAX_PROVIDER_FALLBACK_CHAIN } from "@requena-bots/shared";
import { integrationCredential } from "./Catalog.js";
import { Credential, httpsHost } from "./Credentials.js";
import { daemonClient, localDaemon } from "./daemonClient.js";
import { routePatch } from "./Providers.js";
import { previewControls } from "./previewControls.js";

describe("Provider order", () => {
  it("preserves order and explicitly clears endpoint, model and backups on a return to a default subscription", () => {
    const chain = [{ provider: "codex", modelHint: "astra" }, { endpointId: "local" }] as const;
    expect(routePatch([{ endpointId: "cloud", modelHint: "model" }, ...chain])).toEqual({
      providerEndpointId: "cloud",
      modelHint: "model",
      fallbackChain: chain
    });
    expect(routePatch([{ provider: "claude" }])).toEqual({
      provider: "claude",
      providerEndpointId: null,
      modelHint: null,
      fallbackChain: []
    });
  });
  it("rejects empty, ambiguous, repeated and overlong plans before the request", () => {
    expect(() => routePatch([])).toThrow();
    expect(() => routePatch([{}])).toThrow();
    expect(() => routePatch([{ endpointId: "test", provider: "codex" }])).toThrow();
    expect(() => routePatch([{ provider: "codex" }, { provider: "codex" }])).toThrow(/distinto/);
    expect(() =>
      routePatch(Array.from({ length: MAX_PROVIDER_FALLBACK_CHAIN + 2 }, (_, i) => ({ endpointId: "e" + i })))
    ).toThrow();
    expect(
      routePatch([{ provider: "codex" }, { provider: "codex", modelHint: "different" }]).fallbackChain
    ).toHaveLength(1);
  });
});

describe("Connection credentials", () => {
  it("offers only Vault keys allowed for the exact HTTPS host", async () => {
    const secrets = await previewControls().vaultSecrets();
    const render = (host: string) =>
      renderToStaticMarkup(<Credential secrets={secrets} host={host} header="authorization" />);
    expect(render("news.example.org")).toContain("API de noticias");
    expect(render("news.example.org.evil.example")).not.toContain("API de noticias");
    expect(render("")).not.toContain("<input");
    for (const raw of [
      "http://localhost",
      "https://u:p@host/",
      "https://host/?k=v",
      "https://host/#token",
      "https://news.example.org:8443/v1",
      "https://news.example.org:443/v1",
      "https://news.example.org/../api",
      "https://News.example.org/v1",
      "https://127.0.0.1",
      "https://news.internal",
      "bad"
    ])
      expect(httpsHost(raw)).toBe("");
    expect(httpsHost("https://news.example.org/mcp")).toBe("news.example.org");
  });
  it("drops the previous Vault selection on an OpenAI to Anthropic format change, including prefix mismatches", async () => {
    const vault = previewControls();
    const add = (name: string, injectionHeader: string, injectionPrefix: string) =>
      vault.createSecret({
        name,
        injectionHeader,
        injectionPrefix,
        value: "sample-synthetic-key",
        allowedHosts: ["news.example.org"]
      });
    const valid = await add("Anthropic", "x-api-key", "");
    await add("Wrong prefix", "x-api-key", "Bearer ");
    await add("No bearer", "authorization", "");
    const secrets = await vault.vaultSecrets();
    const render = (header: string, current: string) =>
      renderToStaticMarkup(
        <Credential secrets={secrets} host="news.example.org" header={header} current={current} />
      );
    const initial = render("authorization", "news");
    expect(initial).toContain("API de noticias");
    expect(initial).not.toMatch(/No bearer|Anthropic|type="password"/);
    const changed = render("x-api-key", "news");
    expect(changed).not.toMatch(/API de noticias|Wrong prefix/);
    expect(changed).toContain('type="password"');
    expect(changed).toContain("Anthropic");
    expect(render("x-api-key", valid.id)).not.toContain('type="password"');
  });
  it.each(["google_gmail", "google_calendar", "google_drive", "google_sheets"] as const)(
    "sends explicit authentication for new %s keys and only an ID for existing keys",
    async (integrationId) => {
      const transport = vi.fn(
        async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 403 })
      );
      const api = daemonClient(localDaemon, undefined, transport);
      const input = { integrationId, endpointUrl: "https://router.example.org/mcp" };
      const key = { apiKey: "synthetic-key" };
      for (const header of ["x-api-key", "authorization"]) {
        await expect(api.install({ ...input, ...integrationCredential(key, header) })).rejects.toThrow(
          "No tienes permiso"
        );
      }
      await expect(
        api.install({ ...input, ...integrationCredential({ vaultSecretId: "existing" }, "authorization") })
      ).rejects.toThrow("No tienes permiso");
      expect(transport.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as unknown)).toEqual([
        { ...input, ...key, discoverTools: false, vaultHeader: "x-api-key", vaultPrefix: "" },
        { ...input, ...key, discoverTools: false, vaultHeader: "authorization", vaultPrefix: "Bearer " },
        { ...input, discoverTools: false, vaultSecretId: "existing" }
      ]);
    }
  );
  it("preserves ordinary memory validation messages even for one-letter values", async () => {
    const api = daemonClient(localDaemon, undefined, async () =>
      Response.json({ error: { code: "invalid", message: "Bad data" } }, { status: 400 })
    );
    await expect(api.putFact("name", "a")).rejects.toThrow("Bad data");
  });
  it("redacts credentials echoed by an error from install or secret creation", async () => {
    const key = "test-key-not-for-display";
    const client = daemonClient(localDaemon, undefined, async () =>
      Response.json({ error: { code: "invalid", message: "rejected " + key } }, { status: 400 })
    );
    await expect(client.install({ integrationId: "github", apiKey: key })).rejects.toThrow(
      "rejected [redacted]"
    );
    await expect(
      client.createSecret({ value: key, name: "key", allowedHosts: ["github.com"] })
    ).rejects.toThrow("rejected [redacted]");
  });
});

describe("Catalog and discovery", () => {
  it("uses compiled templates and fails closed on invalid opt-in values", async () => {
    const client = daemonClient(localDaemon, undefined, async () =>
      Response.json({
        allowStdioMcpServers: "true",
        integrations: [
          { id: "github", installedServerIds: ["github"], defaultEndpointUrl: "https://other.example/" }
        ]
      })
    );
    const result = await client.catalog();
    expect(result.stdio).toBe(false);
    expect(result.entries).toEqual([
      { ...INTEGRATION_CATALOG.find((e) => e.id === "github"), installedServerIds: ["github"] }
    ]);
  });
  it("previews discovery before an explicit apply and never sends invalid server IDs", async () => {
    const transport = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      Response.json({
        serverId: "demo",
        discoveredTools: [],
        skippedInvalidTools: 0,
        registeredToolsCount: 0,
        truncated: false,
        applied: init?.body === '{"apply":true}'
      })
    );
    const api = daemonClient({ ...localDaemon, token: "test-token" }, undefined, transport);
    await expect(api.discover("../demo")).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    expect((await api.discover("demo")).applied).toBe(false);
    expect((await api.discover("demo", true)).applied).toBe(true);
    expect(
      transport.mock.calls.map(([url, init]) => [
        url,
        init?.method,
        init?.body,
        new Headers(init?.headers).get("authorization")
      ])
    ).toEqual(
      [false, true].map((apply) => [
        localDaemon.url + "/api/mcp/servers/demo/discover",
        "POST",
        JSON.stringify({ apply }),
        "Bearer test-token"
      ])
    );
  });
});
