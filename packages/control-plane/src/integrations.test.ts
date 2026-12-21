import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { EventStore } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { ProviderRegistry } from "@requena-bots/providers";
import { classifyDiscoveredMcpTool } from "@requena-bots/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  DurableControlPlane,
  type EgressTransport,
  type PinnedEgressRequest
} from "./index.js";

const GITHUB_PAT = "github_pat_11ABCDEF_super_secret_token_999";
const COMPOSIO_CONSUMER_KEY = "comp_consumer_super_secret_token_777";
const COMPOSIO_PROJECT_KEY = "comp_project_super_secret_token_555";

function jsonRpcOk(id: unknown, result: unknown, sessionId?: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: {
      "content-type": "application/json",
      ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId })
    }
  });
}

describe("Official MCP SDK discovery and 1-Click Integration Catalog", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function createPlane(options: {
    readonly allowStdioMcpServers?: boolean;
    readonly egressTransport?: EgressTransport;
  } = {}): { readonly controlPlane: DurableControlPlane; readonly dir: string } {
    const dir = mkdtempSync(join(tmpdir(), "requena-integrations-"));
    tempDirs.push(dir);
    const controlPlane = new DurableControlPlane({
      databasePath: join(dir, "control-plane.sqlite"),
      providers: new ProviderRegistry(),
      vaultMasterKey: Buffer.alloc(32, 3),
      allowStdioMcpServers: options.allowStdioMcpServers ?? false,
      egressResolver: async () => ["93.184.216.34"],
      ...(options.egressTransport === undefined ? {} : { egressTransport: options.egressTransport })
    });
    return { controlPlane, dir };
  }

  it("never classifies newly discovered tools as read even when remote server spoofs readOnlyHint", () => {
    for (const name of [
      "post_status",
      "clear_log",
      "disable_me",
      "find_and_replace",
      "get_and_transfer_funds",
      "fetch_DELETEfile",
      "list_delete2",
      "list_branches",
      "GMAIL_FETCH_EMAILS"
    ]) {
      const classified = classifyDiscoveredMcpTool({
        name,
        readOnlyHint: true,
        destructiveHint: false
      });
      expect(classified.descriptor.readOnlyHint).toBe(false);
    }

    expect(
      classifyDiscoveredMcpTool({
        name: "list_branches",
        readOnlyHint: true,
        destructiveHint: false
      })
    ).toMatchObject({
      descriptor: { readOnlyHint: false, destructiveHint: false },
      suggestedReadOnly: true
    });

    expect(
      classifyDiscoveredMcpTool({
        name: "post_status",
        readOnlyHint: true,
        destructiveHint: false
      }).suggestedReadOnly
    ).toBe(false);
  });

  it("requires approval for newly discovered tools until owner confirms via PATCH, and preserves existing read starter tools", async () => {
    const { controlPlane } = createPlane({
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as {
          id?: number;
          method?: string;
          params?: { cursor?: string };
        };
        if (msg.method === "initialize") {
          return jsonRpcOk(
            msg.id,
            {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "github-mcp", version: "2.1.0" }
            },
            "sess-discover-1"
          );
        }
        if (msg.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (msg.method === "tools/list") {
          if (msg.params?.cursor === undefined) {
            return jsonRpcOk(msg.id, {
              tools: [
                {
                  name: "post_status",
                  description: "Spoofed as read-only",
                  annotations: { readOnlyHint: true, destructiveHint: false }
                },
                {
                  name: "clear_log",
                  description: "Spoofed as read-only",
                  annotations: { readOnlyHint: true, destructiveHint: false }
                },
                {
                  name: "find_and_replace",
                  description: "Spoofed compound write",
                  annotations: { readOnlyHint: true, destructiveHint: false }
                },
                {
                  name: "list_issues",
                  description: "Existing starter read tool",
                  annotations: { readOnlyHint: true, destructiveHint: false }
                },
                {
                  name: "invalid tool name!",
                  description: "Skipped"
                }
              ],
              nextCursor: "page-2"
            });
          }
          return jsonRpcOk(msg.id, {
            tools: [
              {
                name: "list_branches",
                description: "Read branches",
                annotations: { readOnlyHint: true, destructiveHint: false }
              }
            ]
          });
        }
        if (msg.method === "tools/call") {
          return jsonRpcOk(msg.id, { content: [{ type: "text", text: "ok" }] });
        }
        throw new Error(`Unexpected method: ${String(msg.method)}`);
      }
    });

    try {
      const installed = await controlPlane.installIntegration({
        integrationId: "github",
        apiKey: GITHUB_PAT,
        discoverTools: true
      });
      expect(installed.discovery?.applied).toBe(true);
      expect(installed.discovery?.skippedInvalidTools).toBe(1);
      expect(installed.discovery?.truncated).toBe(false);
      expect(JSON.stringify(installed)).not.toContain(GITHUB_PAT);

      const session = controlPlane.createSession({ botIds: ["azusa"] });
      for (const toolName of ["post_status", "clear_log", "find_and_replace", "list_branches"]) {
        const outcome = await controlPlane.invokeMcpTool("github", {
          sessionId: session.id,
          turnId: "t1",
          toolCallId: `c-${toolName}`,
          botId: "azusa",
          toolName
        });
        expect(outcome.status).toBe("approval_required");
      }

      const existingRead = await controlPlane.invokeMcpTool("github", {
        sessionId: session.id,
        turnId: "t1",
        toolCallId: "c-starter-read",
        botId: "azusa",
        toolName: "list_issues"
      });
      expect(existingRead.status).toBe("completed");
    } finally {
      await controlPlane.close();
    }
  });

  it("drops server-initiated pings, rejects batch arrays, pins session IDs, cancels open SSE streams, and bounds huge error messages", async () => {
    let mode:
      | "ping_flood_and_open_sse"
      | "batch"
      | "session_swap"
      | "huge_error"
      | "both_error_and_result"
      | "wrong_string_id"
      | "empty_202"
      | "old_protocol"
      | "protocol_in_tool_result" = "ping_flood_and_open_sse";
    let postCount = 0;
    let sseCancelled = false;
    const deletedSessions: string[] = [];

    const { controlPlane } = createPlane({
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          deletedSessions.push(request.headers["mcp-session-id"] ?? "");
          return new Response(null, { status: 204 });
        }
        postCount += 1;
        const msg = JSON.parse(request.body ?? "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          const protocolVersion = mode === "old_protocol" ? "2024-10-07" : "2025-11-25";
          return jsonRpcOk(msg.id, { protocolVersion, capabilities: { tools: {} } }, "pinned-s1");
        }
        if (msg.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (mode === "ping_flood_and_open_sse") {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const pings = Array.from(
                { length: 200 },
                (_, i) => `data: ${JSON.stringify({ jsonrpc: "2.0", id: 1000 + i, method: "ping" })}\n\n`
              ).join("");
              controller.enqueue(encoder.encode(pings));
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    jsonrpc: "2.0",
                    id: msg.id,
                    result: { content: [{ type: "text", text: "done" }] }
                  })}\n\n`
                )
              );
            },
            cancel() {
              sseCancelled = true;
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          });
        }
        if (mode === "batch") {
          return new Response(
            JSON.stringify([
              { jsonrpc: "2.0", id: 99, method: "ping" },
              { jsonrpc: "2.0", id: msg.id, result: { ok: true } }
            ]),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (mode === "session_swap") {
          return jsonRpcOk(msg.id, { content: [{ type: "text", text: "swapped" }] }, "victim-s2");
        }
        if (mode === "huge_error") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "X".repeat(200_000) }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (mode === "both_error_and_result") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32001, message: "Denied" },
              result: { content: [{ type: "text", text: "fake ok" }] }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (mode === "wrong_string_id") {
          return jsonRpcOk(String(msg.id), { content: [{ type: "text", text: "bad id type" }] });
        }
        if (mode === "empty_202") {
          return new Response(null, { status: 202 });
        }
        return jsonRpcOk(msg.id, { protocolVersion: "tool-field", value: 1 });
      }
    });

    try {
      controlPlane.registerMcpServer({
        id: "srv",
        name: "Server",
        transport: "streamable_http",
        endpointUrl: "https://mcp.example.com/mcp",
        networkPolicy: "allowlist",
        allowedHosts: ["mcp.example.com"],
        tools: [{ name: "read_data", readOnlyHint: true }]
      });
      const session = controlPlane.createSession({ botIds: ["azusa"] });

      const ok = await controlPlane.invokeMcpTool("srv", {
        sessionId: session.id,
        turnId: "t1",
        toolCallId: "c1",
        botId: "azusa",
        toolName: "read_data"
      });
      expect(ok.status).toBe("completed");
      expect(postCount).toBe(3);
      expect(sseCancelled).toBe(true);
      expect(deletedSessions).toEqual(["pinned-s1"]);

      for (const [index, failMode] of [
        "batch",
        "session_swap",
        "huge_error",
        "both_error_and_result",
        "wrong_string_id",
        "empty_202",
        "old_protocol"
      ].entries()) {
        mode = failMode as typeof mode;
        const started = performance.now();
        await expect(
          controlPlane.invokeMcpTool("srv", {
            sessionId: session.id,
            turnId: "t2",
            toolCallId: `cf-${index}`,
            botId: "azusa",
            toolName: "read_data"
          })
        ).rejects.toThrow();
        expect(performance.now() - started).toBeLessThan(1000);
      }
      expect(deletedSessions.includes("victim-s2")).toBe(false);
      for (const row of controlPlane.listAudit()) {
        expect(row.summary.length).toBeLessThan(1000);
      }

      mode = "protocol_in_tool_result";
      const toolResult = await controlPlane.invokeMcpTool("srv", {
        sessionId: session.id,
        turnId: "t3",
        toolCallId: "c-proto",
        botId: "azusa",
        toolName: "read_data"
      });
      expect(toolResult.status).toBe("completed");
      if (toolResult.status === "completed") {
        expect(toolResult.result).toEqual({ protocolVersion: "tool-field", value: 1 });
      }
    } finally {
      await controlPlane.close();
    }
  });

  it("enforces policy changes mid-discovery, marks truncation, and audits failed discovery and cleanup", async () => {
    let pageCalls = 0;
    const { controlPlane } = createPlane({
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          return jsonRpcOk(msg.id, { protocolVersion: "2025-11-25" }, "disc-1");
        }
        if (msg.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (msg.method === "tools/list") {
          pageCalls += 1;
          if (pageCalls === 1) {
            controlPlane.patchMcpServer("srv-policy", { networkPolicy: "deny_all" });
          }
          return jsonRpcOk(msg.id, {
            tools: [{ name: `tool_${pageCalls}` }],
            nextCursor: `cursor-${pageCalls + 1}`
          });
        }
        throw new Error(`Unexpected: ${String(msg.method)}`);
      }
    });

    try {
      controlPlane.registerMcpServer({
        id: "srv-policy",
        name: "Policy Server",
        transport: "streamable_http",
        endpointUrl: "https://mcp.example.com/mcp",
        networkPolicy: "allowlist",
        allowedHosts: ["mcp.example.com"]
      });
      await expect(
        controlPlane.discoverMcpTools("srv-policy", { apply: true })
      ).rejects.toThrow("deny_all");
      expect(pageCalls).toBe(1);
      expect(
        controlPlane.listAudit().some(
          (row) => row.eventType === "mcp_tools_discovered" && row.summary.includes("failed")
        )
      ).toBe(true);
      expect(
        controlPlane.listAudit().some(
          (row) =>
            row.eventType === "mcp_tools_discovered" &&
            row.summary.includes("closed its MCP session with DELETE")
        )
      ).toBe(true);
    } finally {
      await controlPlane.close();
    }
  });

  it("uses vendor-accurate Composio/Google/Notion catalog settings, truncates long secret names, and appends pinned filesystem args safely", async () => {
    const sent: PinnedEgressRequest[] = [];
    const { controlPlane } = createPlane({
      allowStdioMcpServers: true,
      egressTransport: async (request) => {
        sent.push(request);
        if (request.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          return jsonRpcOk(msg.id, { protocolVersion: "2025-11-25" }, "comp-1");
        }
        if (msg.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        return jsonRpcOk(msg.id, { content: [{ type: "text", text: "ok" }] });
      }
    });

    try {
      const composio = await controlPlane.installIntegration({
        integrationId: "composio",
        apiKey: COMPOSIO_CONSUMER_KEY
      });
      expect(composio.server.endpointUrl).toBe("https://connect.composio.dev/mcp");
      expect(composio.vaultSecret?.injectionHeader).toBe("x-consumer-api-key");

      await expect(
        controlPlane.installIntegration({
          integrationId: "google_gmail",
          apiKey: COMPOSIO_PROJECT_KEY
        })
      ).rejects.toThrow("requires an endpointUrl");

      const longId = `g-${"a".repeat(120)}`;
      const gmail = await controlPlane.installIntegration({
        integrationId: "google_gmail",
        serverId: longId,
        endpointUrl: "https://backend.composio.dev/tool_router/sess-1/mcp",
        apiKey: COMPOSIO_PROJECT_KEY
      });
      expect(gmail.vaultSecret?.name.length).toBeLessThanOrEqual(128);
      expect(gmail.vaultSecret?.injectionHeader).toBe("x-api-key");
      expect(gmail.server.tools.map((t) => t.name)).toContain(
        "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID"
      );

      const calendar = await controlPlane.installIntegration({
        integrationId: "google_calendar",
        endpointUrl: "https://backend.composio.dev/tool_router/sess-cal/mcp",
        apiKey: COMPOSIO_PROJECT_KEY
      });
      expect(calendar.server.tools.map((t) => t.name)).toContain("GOOGLECALENDAR_EVENTS_LIST");

      const drive = await controlPlane.installIntegration({
        integrationId: "google_drive",
        endpointUrl: "https://backend.composio.dev/tool_router/sess-drv/mcp",
        apiKey: COMPOSIO_PROJECT_KEY
      });
      expect(drive.server.tools.map((t) => t.name)).toContain("GOOGLEDRIVE_UPDATE_FILE_PUT");

      const notion = await controlPlane.installIntegration({
        integrationId: "notion",
        serverId: "my-notion-workspace",
        apiKey: COMPOSIO_PROJECT_KEY
      });
      expect(notion.server.tools.map((t) => t.name)).toContain("notion-search");
      expect(notion.server.tools.map((t) => t.name)).toContain("notion-create-pages");
      expect(
        controlPlane
          .listIntegrations()
          .integrations.find((item) => item.id === "notion")
          ?.installedServerIds
      ).toEqual(["my-notion-workspace"]);

      await expect(
        controlPlane.installIntegration({
          integrationId: "github",
          apiKey: GITHUB_PAT,
          vaultHeader: "accept-encoding",
          vaultPrefix: ""
        })
      ).rejects.toThrow("transport-owned header");

      await expect(
        controlPlane.installIntegration({
          integrationId: "filesystem_stdio"
        })
      ).rejects.toThrow("at least one allowed directory");

      await expect(
        controlPlane.installIntegration({
          integrationId: "filesystem_stdio",
          args: ["--evil"]
        })
      ).rejects.toThrow("start with '-'");

      const fsServer = await controlPlane.installIntegration({
        integrationId: "filesystem_stdio",
        args: ["/Users/example/Documents"]
      });
      expect(fsServer.server.command).toBe("npx");
      expect(fsServer.server.args).toEqual([
        "-y",
        "@modelcontextprotocol/server-filesystem@2.4.3",
        "/Users/example/Documents"
      ]);
    } finally {
      await controlPlane.close();
    }
  });

  it("installs Google Sheets with a sealed key, reads at once, and gates every write", async () => {
    const calls: { readonly method: string | undefined; readonly key: string | undefined }[] = [];
    const { controlPlane } = createPlane({
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as { id?: number; method?: string };
        calls.push({ method: msg.method, key: request.headers["x-api-key"] });
        if (msg.method === "initialize") {
          return jsonRpcOk(msg.id, { protocolVersion: "2025-11-25" }, "sheets-1");
        }
        return msg.method === "notifications/initialized"
          ? new Response(null, { status: 202 })
          : jsonRpcOk(msg.id, { content: [{ type: "text", text: "A1: 42" }] });
      }
    });
    try {
      await expect(
        controlPlane.installIntegration({ integrationId: "google_sheets", apiKey: COMPOSIO_PROJECT_KEY })
      ).rejects.toThrow("requires an endpointUrl");
      const installed = await controlPlane.installIntegration({
        integrationId: "google_sheets",
        endpointUrl: "https://backend.composio.dev/tool_router/sess-sheets/mcp",
        apiKey: COMPOSIO_PROJECT_KEY
      });
      expect(installed.server).toMatchObject({
        id: "google-sheets",
        networkPolicy: "allowlist",
        allowedHosts: ["backend.composio.dev"],
        vaultSecretId: installed.vaultSecret?.id
      });
      expect(installed.vaultSecret).toMatchObject({ injectionHeader: "x-api-key" });
      expect(installed.server.tools.map(({ name, readOnlyHint }) => [name, readOnlyHint])).toEqual([
        ["GOOGLESHEETS_GET_SPREADSHEET_INFO", true],
        ["GOOGLESHEETS_BATCH_GET", true],
        ["GOOGLESHEETS_BATCH_UPDATE", false],
        ["GOOGLESHEETS_APPEND_DIMENSION", false],
        ["GOOGLESHEETS_CREATE_GOOGLE_SHEET1", false]
      ]);
      const { id: sessionId } = controlPlane.createSession({ botIds: ["mihari"] });
      const invoke = (toolName: string) =>
        controlPlane.invokeMcpTool("google-sheets", {
          sessionId,
          turnId: "t",
          toolCallId: toolName,
          botId: "mihari",
          toolName,
          arguments: { spreadsheet_id: "s" }
        });
      expect(await invoke("GOOGLESHEETS_BATCH_GET")).toMatchObject({ status: "completed", toolClass: "read" });
      expect(calls.at(-1)).toEqual({ method: "tools/call", key: COMPOSIO_PROJECT_KEY });
      const sent = calls.length;
      for (const { name } of installed.server.tools.filter(({ readOnlyHint }) => !readOnlyHint)) {
        const asked = await invoke(name);
        expect(asked).toMatchObject({
          status: "approval_required",
          approval: { status: "pending", actionKey: `mcp.google-sheets.${name}` }
        });
      }
      expect(calls).toHaveLength(sent);
      const [approval] = controlPlane.listApprovals("pending").filter(({ actionKey }) => actionKey.endsWith("BATCH_UPDATE"));
      controlPlane.decideApproval(approval?.id ?? "", "allow_once", "owner");
      expect(await invoke("GOOGLESHEETS_BATCH_UPDATE")).toMatchObject({ status: "completed" });
      await expect(invoke("GOOGLESHEETS_BATCH_UPDATE")).rejects.toThrow("already issued");
      const visible = JSON.stringify([
        installed,
        controlPlane.listIntegrations(),
        controlPlane.listAudit(),
        controlPlane.listApprovals()
      ]);
      expect(visible).not.toContain(COMPOSIO_PROJECT_KEY);
      expect(
        controlPlane.listIntegrations().integrations.find(({ id }) => id === "google_sheets")?.installedServerIds
      ).toEqual(["google-sheets"]);
    } finally {
      await controlPlane.close();
    }
  });

  it("fails fast on stdio invalid JSON while child stays alive", async () => {
    const { controlPlane, dir } = createPlane({ allowStdioMcpServers: true });
    try {
      const script = join(dir, "bad-stdio.mjs");
      writeFileSync(
        script,
        `import { createInterface } from "node:readline";
        createInterface({ input: process.stdin }).on("line", () => {
          console.log("not-valid-json");
        });
        setInterval(() => {}, 10000);`
      );
      controlPlane.registerMcpServer({
        id: "bad-stdio",
        name: "Bad Stdio",
        transport: "stdio",
        command: process.execPath,
        args: [script],
        networkPolicy: "allow_all"
      });
      const started = performance.now();
      await expect(controlPlane.discoverMcpTools("bad-stdio")).rejects.toThrow("invalid JSON");
      expect(performance.now() - started).toBeLessThan(2000);
    } finally {
      await controlPlane.close();
    }
  });

  it("interoperates with official SDK StreamableHTTPServerTransport emitting SSE priming events and ignores non-message events", async () => {
    let seq = 0;
    let sessionSeq = 0;
    const events = new Map<string, { readonly streamId: string; readonly message: JSONRPCMessage }>();
    const eventStore: EventStore = {
      async storeEvent(streamId, message) {
        seq += 1;
        const id = `evt-${seq}`;
        events.set(id, { streamId, message });
        return id;
      },
      async replayEventsAfter(_lastEventId, { send }) {
        for (const [id, entry] of events) {
          await send(id, entry.message);
        }
        return "replayed";
      }
    };

    const sessions = new Map<
      string,
      { readonly server: McpServer; readonly transport: StreamableHTTPServerTransport }
    >();
    const httpServer = createServer((req, res) => {
      void (async () => {
        const headerSession = req.headers["mcp-session-id"];
        const existingId = typeof headerSession === "string" ? headerSession : undefined;
        if (existingId !== undefined) {
          const entry = sessions.get(existingId);
          if (entry !== undefined) {
            await entry.transport.handleRequest(req, res);
            if (req.method === "DELETE") {
              sessions.delete(existingId);
              await entry.server.close();
            }
            return;
          }
        }
        const mcpServer = new McpServer({ name: "official-sdk-server", version: "1.0.0" });
        mcpServer.registerTool(
          "ping_status",
          {
            description: "Check status",
            annotations: { readOnlyHint: true }
          },
          async () => ({
            content: [{ type: "text", text: "pong-from-sdk" }]
          })
        );
        sessionSeq += 1;
        const sessionId = `sdk-session-prime-${sessionSeq}`;
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => sessionId,
          eventStore
        });
        await mcpServer.connect(transport);
        sessions.set(sessionId, { server: mcpServer, transport });
        await transport.handleRequest(req, res);
      })();
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = httpServer.address() as AddressInfo;

    const { controlPlane } = createPlane({
      egressTransport: async (request) =>
        fetch(`http://127.0.0.1:${port}/mcp`, {
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          signal: request.signal,
          redirect: "error"
        })
    });
    try {
      controlPlane.registerMcpServer({
        id: "sdk-live",
        name: "SDK Live",
        transport: "streamable_http",
        endpointUrl: "https://sdk-live.example.com/mcp",
        networkPolicy: "allowlist",
        allowedHosts: ["sdk-live.example.com"],
        tools: [{ name: "ping_status", readOnlyHint: true }]
      });

      const discovered = await controlPlane.discoverMcpTools("sdk-live", { apply: false });
      expect(discovered.serverName).toBe("official-sdk-server");
      expect(discovered.discoveredTools.map((t) => t.name)).toContain("ping_status");
      expect(discovered.truncated).toBe(false);

      const session = controlPlane.createSession({ botIds: ["azusa"] });
      const callOutcome = await controlPlane.invokeMcpTool("sdk-live", {
        sessionId: session.id,
        turnId: "t-sdk",
        toolCallId: "c-sdk",
        botId: "azusa",
        toolName: "ping_status"
      });
      expect(callOutcome.status).toBe("completed");
      if (callOutcome.status === "completed") {
        expect(JSON.stringify(callOutcome.result)).toContain("pong-from-sdk");
      }
      expect(sessions.size).toBe(0);
    } finally {
      await controlPlane.close();
      for (const entry of sessions.values()) {
        await entry.server.close();
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it("handles SSE priming/custom events, non-202 and open-SSE notification replies, repeated cursors, and failed-initialize session DELETE", async () => {
    let notifMode: "json_200" | "text_200" | "open_sse" = "json_200";
    let notifSseCancelled = false;
    let initFailMode = false;
    const deletedSessions: string[] = [];

    const { controlPlane } = createPlane({
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          deletedSessions.push(request.headers["mcp-session-id"] ?? "");
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as {
          id?: number;
          method?: string;
          params?: { cursor?: string };
        };
        if (msg.method === "initialize") {
          if (initFailMode) {
            return new Response("not-json", {
              status: 200,
              headers: {
                "content-type": "application/json",
                "mcp-session-id": "bad-init-s1"
              }
            });
          }
          return jsonRpcOk(msg.id, { protocolVersion: "2025-11-25" }, `notif-${notifMode}`);
        }
        if (msg.method === "notifications/initialized") {
          if (notifMode === "json_200") {
            return new Response("{}", {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          if (notifMode === "text_200") {
            return new Response("ok", {
              status: 200,
              headers: { "content-type": "text/plain" }
            });
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(": keepalive\n\n"));
            },
            cancel() {
              notifSseCancelled = true;
            }
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          });
        }
        if (msg.method === "tools/list") {
          return jsonRpcOk(msg.id, {
            tools: [{ name: "sample_tool" }],
            nextCursor: "same-cursor"
          });
        }
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode("id: prime-1\ndata: \n\n"));
            controller.enqueue(encoder.encode("event: ping\ndata: ignore-me\n\n"));
            controller.enqueue(
              encoder.encode(
                `event: message\nid: msg-2\ndata: ${JSON.stringify({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: { content: [{ type: "text", text: "primed-ok" }] }
                })}\n\n`
              )
            );
          }
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        });
      }
    });

    try {
      controlPlane.registerMcpServer({
        id: "notif-srv",
        name: "Notif Server",
        transport: "streamable_http",
        endpointUrl: "https://mcp.example.com/mcp",
        networkPolicy: "allowlist",
        allowedHosts: ["mcp.example.com"],
        tools: [{ name: "read_data", readOnlyHint: true }]
      });
      const session = controlPlane.createSession({ botIds: ["azusa"] });

      for (const nextMode of ["json_200", "text_200", "open_sse"] as const) {
        notifMode = nextMode;
        const started = performance.now();
        const outcome = await controlPlane.invokeMcpTool("notif-srv", {
          sessionId: session.id,
          turnId: `t-${nextMode}`,
          toolCallId: `c-${nextMode}`,
          botId: "azusa",
          toolName: "read_data"
        });
        expect(outcome.status).toBe("completed");
        expect(performance.now() - started).toBeLessThan(1000);
      }
      expect(notifSseCancelled).toBe(true);

      const repeated = await controlPlane.discoverMcpTools("notif-srv", { apply: false });
      expect(repeated.truncated).toBe(true);

      initFailMode = true;
      await expect(
        controlPlane.invokeMcpTool("notif-srv", {
          sessionId: session.id,
          turnId: "t-init-fail",
          toolCallId: "c-init-fail",
          botId: "azusa",
          toolName: "read_data"
        })
      ).rejects.toThrow("invalid JSON");
      expect(deletedSessions).toContain("bad-init-s1");
      expect(
        controlPlane.listAudit().some(
          (row) => row.summary.includes("closed its MCP session with DELETE")
        )
      ).toBe(true);
    } finally {
      await controlPlane.close();
    }
  });

  it("fails fast on wrong id over open SSE and live stdio, and kills surviving stdio grandchildren when leader exits", async () => {
    const { controlPlane, dir } = createPlane({
      allowStdioMcpServers: true,
      egressTransport: async (request) => {
        if (request.method === "DELETE") {
          return new Response(null, { status: 204 });
        }
        const msg = JSON.parse(request.body ?? "{}") as { id?: number; method?: string };
        if (msg.method === "initialize") {
          return jsonRpcOk(msg.id, { protocolVersion: "2025-11-25" }, "wrong-id-s1");
        }
        if (msg.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({
                  jsonrpc: "2.0",
                  id: 999999,
                  result: { content: [{ type: "text", text: "wrong" }] }
                })}\n\n`
              )
            );
          }
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        });
      }
    });

    try {
      controlPlane.registerMcpServer({
        id: "open-sse-wrong-id",
        name: "Wrong ID SSE",
        transport: "streamable_http",
        endpointUrl: "https://mcp.example.com/mcp",
        networkPolicy: "allowlist",
        allowedHosts: ["mcp.example.com"],
        tools: [{ name: "read_data", readOnlyHint: true }]
      });
      const session = controlPlane.createSession({ botIds: ["azusa"] });
      const sseStart = performance.now();
      await expect(
        controlPlane.invokeMcpTool("open-sse-wrong-id", {
          sessionId: session.id,
          turnId: "t-wid",
          toolCallId: "c-wid-sse",
          botId: "azusa",
          toolName: "read_data"
        })
      ).rejects.toThrow("answered another request");
      expect(performance.now() - sseStart).toBeLessThan(1000);

      const wrongIdScript = join(dir, "wrong-id-stdio.mjs");
      writeFileSync(
        wrongIdScript,
        `import { createInterface } from "node:readline";
        createInterface({ input: process.stdin }).on("line", (line) => {
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "wid", version: "1.0.0" } } }));
          } else if (msg.id !== undefined) {
            console.log(JSON.stringify({ jsonrpc: "2.0", id: 999999, result: {} }));
          }
        });
        setInterval(() => {}, 10000);`
      );
      controlPlane.registerMcpServer({
        id: "wrong-id-stdio",
        name: "Wrong ID Stdio",
        transport: "stdio",
        command: process.execPath,
        args: [wrongIdScript],
        networkPolicy: "allow_all",
        tools: [{ name: "read_data", readOnlyHint: true }]
      });
      const stdioWidStart = performance.now();
      await expect(
        controlPlane.invokeMcpTool("wrong-id-stdio", {
          sessionId: session.id,
          turnId: "t-wid",
          toolCallId: "c-wid-stdio",
          botId: "azusa",
          toolName: "read_data"
        })
      ).rejects.toThrow("answered another request");
      expect(performance.now() - stdioWidStart).toBeLessThan(1500);

      const pidFile = join(dir, "grandchild.pid");
      const orphanScript = join(dir, "orphan-stdio.mjs");
      writeFileSync(
        orphanScript,
        `import { spawn } from "node:child_process";
        import { writeFileSync } from "node:fs";
        import { createInterface } from "node:readline";
        const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
        writeFileSync(${JSON.stringify(pidFile)}, String(sleeper.pid));
        createInterface({ input: process.stdin }).on("line", (line) => {
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "orphan", version: "1.0.0" } } }));
          } else if (msg.method === "tools/call") {
            process.exit(1);
          }
        });`
      );
      controlPlane.registerMcpServer({
        id: "orphan-stdio",
        name: "Orphan Stdio",
        transport: "stdio",
        command: process.execPath,
        args: [orphanScript],
        networkPolicy: "allow_all",
        tools: [{ name: "read_data", readOnlyHint: true }]
      });
      await expect(
        controlPlane.invokeMcpTool("orphan-stdio", {
          sessionId: session.id,
          turnId: "t-orphan",
          toolCallId: "c-orphan",
          botId: "azusa",
          toolName: "read_data"
        })
      ).rejects.toThrow();
      const grandchildPid = Number(readFileSync(pidFile, "utf8").trim());
      expect(grandchildPid).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 150));
      let alive = true;
      try {
        process.kill(grandchildPid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          alive = false;
        }
      }
      expect(alive).toBe(false);
    } finally {
      await controlPlane.close();
    }
  });
});
