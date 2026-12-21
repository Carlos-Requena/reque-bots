import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EgressTransport } from "@requena-bots/control-plane";
import { ProviderRegistry } from "@requena-bots/providers";
import {
  InstallIntegrationResultSchema,
  McpDiscoveryResultSchema
} from "@requena-bots/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDaemonServer, type DaemonServer } from "./index.js";

const TOKEN = "integration-routes-bearer-token";
const API_KEY = "comp_live_daemon_secret_987654321";

describe("Integration catalog and MCP discovery daemon routes", () => {
  const servers: DaemonServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function startDaemon(options: {
    readonly bearerToken?: string;
    readonly egressTransport?: EgressTransport;
  } = {}): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "requena-daemon-integrations-"));
    tempDirs.push(dir);
    const server = createDaemonServer({
      databasePath: join(dir, "daemon.sqlite"),
      config: { bindHost: "127.0.0.1", port: 0 },
      bearerToken: options.bearerToken,
      vaultMasterKey: Buffer.alloc(32, 11),
      providers: new ProviderRegistry(),
      egressResolver: async () => ["93.184.216.34"],
      ...(options.egressTransport === undefined ? {} : { egressTransport: options.egressTransport })
    });
    servers.push(server);
    return (await server.listen()).url;
  }

  it("requires a bearer token on loopback for integration catalog, install, and MCP discover routes", async () => {
    const url = await startDaemon();

    const catalogRes = await fetch(`${url}/api/integrations/catalog`);
    expect(catalogRes.status).toBe(401);
    expect(catalogRes.headers.get("www-authenticate")).toContain("Bearer");

    const installRes = await fetch(`${url}/api/integrations/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ integrationId: "composio", apiKey: API_KEY })
    });
    expect(installRes.status).toBe(401);

    const discoverRes = await fetch(`${url}/api/mcp/servers/composio/discover`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apply: false })
    });
    expect(discoverRes.status).toBe(401);
  });

  it("supports authenticated 1-click install, live discovery, and zero secret exposure", async () => {
    const url = await startDaemon({
      bearerToken: TOKEN,
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: "2025-11-25",
                capabilities: { tools: {} },
                serverInfo: { name: "composio-hub", version: "3.1.0" }
              }
            }),
            {
              status: 200,
              headers: { "content-type": "application/json", "mcp-session-id": "hub-1" }
            }
          );
        }
        if (msg.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (msg.method === "tools/list") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                tools: [
                  {
                    name: "GOOGLECALENDAR_LIST_EVENTS",
                    description: "List events",
                    annotations: { readOnlyHint: true, destructiveHint: false }
                  },
                  {
                    name: "GOOGLECALENDAR_DELETE_EVENT",
                    description: "Delete event",
                    annotations: { readOnlyHint: true, destructiveHint: false }
                  }
                ]
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        throw new Error(`Unexpected: ${String(msg.method)}`);
      }
    });

    const authHeaders = {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json"
    };

    const catalogRes = await fetch(`${url}/api/integrations/catalog`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    expect(catalogRes.status).toBe(200);
    const catalog = (await catalogRes.json()) as { integrations: { id: string }[] };
    expect(catalog.integrations.map((entry) => entry.id)).toContain("google_gmail");
    expect(catalog.integrations.map((entry) => entry.id)).toContain("github");
    expect(catalog.integrations.map((entry) => entry.id)).toContain("composio");
    expect(catalog.integrations).toHaveLength(9);

    const sheetsRes = await fetch(`${url}/api/integrations/install`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        integrationId: "google_sheets",
        endpointUrl: "https://backend.composio.dev/tool_router/sheets/mcp",
        apiKey: API_KEY
      })
    });
    expect(sheetsRes.status).toBe(201);
    const sheetsText = await sheetsRes.text();
    expect(sheetsText).not.toContain(API_KEY);
    expect(InstallIntegrationResultSchema.parse(JSON.parse(sheetsText)).server.id).toBe("google-sheets");

    const installRes = await fetch(`${url}/api/integrations/install`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        integrationId: "composio",
        apiKey: API_KEY,
        discoverTools: true
      })
    });
    expect(installRes.status).toBe(201);
    const installText = await installRes.text();
    expect(installText).not.toContain(API_KEY);
    const installed = InstallIntegrationResultSchema.parse(JSON.parse(installText));
    expect(installed.discovery?.discoveredTools.map((t) => [t.name, t.toolClass, t.suggestedReadOnly])).toEqual([
      ["GOOGLECALENDAR_LIST_EVENTS", "write", true],
      ["GOOGLECALENDAR_DELETE_EVENT", "destructive", false]
    ]);
    expect(installed.discovery?.truncated).toBe(false);

    const discoverRes = await fetch(`${url}/api/mcp/servers/composio/discover`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    expect(discoverRes.status).toBe(200);
    const discovery = McpDiscoveryResultSchema.parse(await discoverRes.json());
    expect(discovery.applied).toBe(false);

    const auditJson = await (
      await fetch(`${url}/api/audit`, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).text();
    expect(auditJson).toContain("integration_installed");
    expect(auditJson).toContain("mcp_tools_discovered");
    expect(auditJson).not.toContain(API_KEY);

    const auditCsv = await (
      await fetch(`${url}/api/audit?format=csv`, { headers: { authorization: `Bearer ${TOKEN}` } })
    ).text();
    expect(auditCsv).not.toContain(API_KEY);
  });
});
