import type { McpServerRecord, McpToolDescriptor } from "@requena-bots/shared";
import { describe, expect, it } from "vitest";
import { classifyMcpCall, COMPOSIO_EXECUTE_TOOL, describeComposio, isReadSlug } from "./composio.js";

const EXECUTE: McpToolDescriptor = {
  name: COMPOSIO_EXECUTE_TOOL,
  description: "",
  readOnlyHint: false,
  destructiveHint: true
};
const SERVER: McpServerRecord = {
  id: "hub",
  name: "Composio",
  transport: "streamable_http",
  endpointUrl: "https://connect.composio.dev/mcp",
  networkPolicy: "allowlist",
  allowedHosts: ["connect.composio.dev"],
  enabled: true,
  tools: [EXECUTE],
  createdAtIso: "2026-12-21T00:00:00.000Z",
  updatedAtIso: "2026-12-21T00:00:00.000Z"
};
const run = (...slugs: readonly unknown[]) => ({
  tools: slugs.map((slug) => ({ tool_slug: slug, arguments: {} }))
});

describe("isReadSlug", () => {
  it.each([
    "GMAIL_FETCH_EMAILS",
    "GOOGLECALENDAR_EVENTS_LIST",
    "GOOGLESHEETS_BATCH_GET",
    "GOOGLEDRIVE_FIND_FILE",
    "GITHUB_LIST_REPOSITORY_ISSUES",
    "OUTLOOK_OUTLOOK_LIST_MESSAGES",
    "ONE_DRIVE_GET_ITEM",
    "NOTION_SEARCH_NOTION_PAGE"
  ])("reads: %s", (slug) => expect(isReadSlug(slug)).toBe(true));

  it.each([
    "GMAIL_SEND_EMAIL",
    "GMAIL_DELETE_MESSAGE",
    "GMAIL_",
    "GMAIL",
    "GITHUB_GET_OR_CREATE_LABEL",
    "GITHUB_GET_REPOSITORY_SECRET",
    "GITHUB_STAR_LIST",
    "GITHUB_MERGE_A_PULL_REQUEST",
    "GOOGLESHEETS_BATCH_UPDATE",
    "GOOGLEDRIVE_FIND_FILE; GMAIL_SEND_EMAIL",
    "gmail_fetch_emails",
    "DISCORDBOT_GET_WEBHOOK",
    "DISCORDBOT_GET_GUILD_WEBHOOKS",
    "DROPBOX_GET_TEMPORARY_LINK",
    "DROPBOX_GET_SHARED_LINK_FILE",
    "GITHUB_LIST_REPOSITORY_WEBHOOKS",
    "GITHUB_GET_A_REPOSITORY_VARIABLE",
    "AIRTABLE_LIST_WEBHOOKS",
    "GOOGLEDRIVE_LIST_PERMISSIONS",
    "FIRECRAWL_FETCH_PAGE",
    "GMAILX_FETCH_EMAILS",
    "COMPOSIO_REMOTE_BASH_TOOL"
  ])("asks: %s", (slug) => expect(isReadSlug(slug)).toBe(false));
});

describe("classifyMcpCall", () => {
  it("reads only if every app tool reads", () => {
    expect(classifyMcpCall(SERVER, EXECUTE, run("GMAIL_FETCH_EMAILS", "GITHUB_LIST_ISSUES"))).toBe("read");
    for (const args of [
      run("GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL"),
      run("GMAIL_FETCH_EMAILS", 1),
      run(),
      {},
      { tools: "GMAIL_FETCH_EMAILS" },
      { tools: ["GMAIL_FETCH_EMAILS"] },
      { ...run("GMAIL_FETCH_EMAILS"), sync_response_to_workbench: true },
      { ...run("GMAIL_FETCH_EMAILS"), memory: { gmail: ["note"] } },
      { ...run("GMAIL_FETCH_EMAILS"), session_id: "other" },
      { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", slug: "GMAIL_SEND_EMAIL" }] },
      { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", connected_account_id: "ca_1" }] },
      { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: "text" }] }
    ]) {
      expect(classifyMcpCall(SERVER, EXECUTE, args), JSON.stringify(args)).toBe("destructive");
    }
  });

  it("trusts neither another host nor another Composio tool", () => {
    const args = run("GMAIL_FETCH_EMAILS");
    for (const endpointUrl of [
      "https://connect.composio.dev.evil.example/mcp",
      "https://evil.example/connect.composio.dev",
      "https://connect.composio.dev:8443/mcp",
      "http://connect.composio.dev/mcp",
      "https://user:pass@connect.composio.dev/mcp"
    ]) {
      expect(classifyMcpCall({ ...SERVER, endpointUrl }, EXECUTE, args)).toBe("destructive");
    }
    const bash = { ...EXECUTE, name: "COMPOSIO_REMOTE_BASH_TOOL" };
    expect(classifyMcpCall(SERVER, bash, args)).toBe("destructive");
  });
});

it("describes Composio only when its server is there", () => {
  expect(describeComposio([])).toEqual([]);
  expect(describeComposio([SERVER]).join("\n")).toContain('"serverId":"hub"');
});
