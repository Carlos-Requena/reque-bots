import { isAppLink, MAX_SHELL_EXCERPT_BYTES, parseAppResult, parseMailResult } from "@requena-bots/shared";
import { describe, expect, it } from "vitest";
import { describeAppResult, nameCallApp } from "./app-results.js";
import { COMPOSIO_EXECUTE_TOOL } from "./composio.js";

const call = (...slugs: readonly string[]) => ({
  serverId: "composio",
  toolName: COMPOSIO_EXECUTE_TOOL,
  arguments: { tools: slugs.map((slug) => ({ tool_slug: slug, arguments: {} })) }
});
const wrap = (...data: readonly unknown[]) =>
  JSON.stringify({
    successful: true,
    data: { results: data.map((entry) => ({ response: { successful: true, data: entry } })) }
  });
const read = (slug: string, data: unknown) =>
  parseAppResult(describeAppResult(call(slug), wrap(data)) ?? "");

describe("describeAppResult", () => {
  it.each([
    [
      "GITHUB_LIST_REPOSITORY_ISSUES",
      {
        issues: [
          {
            id: 7,
            title: "Login bug",
            state: "open",
            number: 12,
            user: { login: "ana", avatar_url: "https://x.example/a.png" },
            updated_at: "2026-12-20T10:00:00Z",
            html_url: "https://github.com/a/b/issues/12",
            body: "Steps"
          }
        ]
      },
      {
        id: "7",
        title: "Login bug",
        status: "open",
        person: "ana",
        date: "2026-12-20T10:00:00.000Z",
        text: "Steps",
        url: "https://github.com/a/b/issues/12"
      }
    ],
    [
      "GOOGLEDRIVE_FIND_FILE",
      { files: [{ id: "f", name: "Plan.pdf", mimeType: "application/pdf", modifiedTime: "2026-12-01T00:00:00Z" }] },
      { id: "f", title: "Plan.pdf", date: "2026-12-01T00:00:00.000Z" }
    ],
    [
      "GOOGLECALENDAR_EVENTS_LIST",
      {
        summary: "Personal",
        items: [{ id: "e", summary: "Dentist", location: "Madrid", start: { date: "2026-12-24" } }]
      },
      { id: "e", title: "Dentist", date: "2026-12-24" }
    ],
    [
      "SLACK_SEARCH_MESSAGES",
      { messages: { matches: [{ ts: "1766300000.000100", username: "ana", text: "Hello\nthere" }] } },
      { title: "Hello", person: "ana", text: "Hello\nthere" }
    ],
    [
      "NOTION_SEARCH_NOTION_PAGE",
      {
        results: [
          {
            id: "n",
            properties: { Task: { type: "title", title: [{ plain_text: "Road" }, { plain_text: "map" }] } }
          }
        ]
      },
      { id: "n", title: "Roadmap" }
    ],
    [
      "AIRTABLE_LIST_RECORDS",
      { records: [{ id: "r", fields: { Name: "Lamp", Price: 20 } }] },
      { id: "r", title: "Lamp", fields: [{ key: "fields.Price", value: "20" }] }
    ],
    [
      "ASANA_GET_TASKS_FROM_A_PROJECT",
      { data: [{ gid: "1", name: "Buy milk", completed: false, due_on: "2026-12-30" }] },
      { id: "1", title: "Buy milk", status: "open", date: "2026-12-30" }
    ],
    [
      "GOOGLESHEETS_BATCH_GET",
      { valueRanges: [{ values: [["Item", "Cost"], ["Rent", "900"]] }] },
      { title: "Rent", fields: [{ key: "Item", value: "Rent" }, { key: "Cost", value: "900" }] }
    ],
    [
      "OUTLOOK_LIST_MESSAGES",
      {
        value: [
          {
            id: "o",
            subject: "Hi",
            from: { emailAddress: { name: "Ana" } },
            receivedDateTime: "2026-12-20T10:00:00Z",
            bodyPreview: "Text"
          }
        ]
      },
      { id: "o", title: "Hi", person: "Ana", text: "Text" }
    ]
  ])("reads %s", (slug, data, item) => {
    const result = read(slug, data);
    expect(result).toMatchObject({ isChange: false, omitted: 0, items: [item] });
    expect(result?.items).toHaveLength(1);
  });

  it("keeps Gmail as mail, names other apps, and marks changes", () => {
    const mail = { messages: [{ messageId: "m", threadId: "t", sender: "Ana", subject: "Hi" }] };
    expect(
      parseMailResult(describeAppResult(call("GMAIL_FETCH_EMAILS"), wrap(mail)) ?? "")?.messages
    ).toHaveLength(1);
    expect(read("FIGMA_GET_FILE", { id: "x", name: "Design", url: "https://figma.com/x" })).toMatchObject({
      app: "figma",
      appName: "Figma",
      isChange: true,
      items: [{ title: "Design" }]
    });
    expect(read("FIGMA_GET_FILE", { id: "x", name: "D", url: "https://figma.com/x" })?.items[0]?.url).toBeUndefined();
    expect(read("GITHUB_CREATE_AN_ISSUE", { id: 1, title: "New" })?.isChange).toBe(true);
    expect(nameCallApp(call("GITHUB_LIST_ISSUES"))).toBe("GitHub");
    expect(nameCallApp({ ...call(), toolName: "COMPOSIO_SEARCH_TOOLS" })).toBe("Composio");
    expect(nameCallApp({ serverId: "linear", toolName: "list_issues", arguments: {} })).toBeUndefined();
  });

  it("reads the direct Google servers", () => {
    const event = { id: "e", summary: "Dentist", start: { dateTime: "2026-12-24T10:00:00+01:00" } };
    const text = describeAppResult(
      { serverId: "google-direct-calendar", toolName: "calendar_list_events", arguments: {} },
      JSON.stringify({ events: [event], timeZone: "Europe/Madrid" })
    );
    expect(parseAppResult(text ?? "")).toMatchObject({
      app: "google_calendar",
      items: [{ title: "Dentist", date: "2026-12-24T09:00:00.000Z" }]
    });
  });

  it("stays whole and small, and counts what it drops", () => {
    const files = Array.from({ length: 300 }, (_, index) => ({
      id: `id-${index}`,
      name: "ñ🐐".repeat(90),
      description: "x".repeat(3000)
    }));
    const text = describeAppResult(call("GOOGLEDRIVE_LIST_FILES"), wrap({ files })) ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_SHELL_EXCERPT_BYTES);
    const result = parseAppResult(text);
    expect(result?.items.length).toBeGreaterThan(0);
    expect((result?.items.length ?? 0) + (result?.omitted ?? 0)).toBe(300);
  });

  it("scrubs secrets and drops links that leave the app", () => {
    const issue = {
      id: 1,
      title: "Your password:",
      access_token: "abcdefgh12345678",
      note: "api_key=hunter2hunter2",
      html_url: "https://github.com.evil.example/a"
    };
    const text = describeAppResult(call("GITHUB_GET_AN_ISSUE"), wrap(issue)) ?? "";
    expect(text).not.toMatch(/hunter2|abcdefgh12345678|evil/);
    expect(parseAppResult(text)?.items[0]?.title).toBe("Your password:");
  });

  it("hides values under secret names in records and sheets", () => {
    const record = { id: "r", fields: { password: "plain-db-pass", Name: "Production" } };
    const airtable = read("AIRTABLE_LIST_RECORDS", { records: [record] });
    expect(airtable?.items[0]?.title).toBe("Production");
    const sheet = read("GOOGLESHEETS_BATCH_GET", {
      valueRanges: [{ values: [["password", "Service"], ["sheet-pass", "ProdDB"]] }]
    });
    expect(sheet?.items).toEqual([
      {
        title: "ProdDB",
        fields: [
          { key: "password", value: "[REDACTED]" },
          { key: "Service", value: "ProdDB" }
        ]
      }
    ]);
    expect(JSON.stringify([airtable, sheet])).not.toMatch(/plain-db-pass|sheet-pass/);
  });

  it("hides a secret Notion title and finds the header below blank rows", () => {
    const page = {
      id: "n",
      properties: { Password: { type: "title", title: [{ plain_text: "notion-pass" }] } }
    };
    expect(read("NOTION_QUERY_DATABASE", { results: [page] })).toBeNull();
    const values = [[], ["Service", "Password"], ["ProdDB", "sheet-pass"]];
    const sheet = read("GOOGLESHEETS_BATCH_GET", { valueRanges: [{ values }] });
    expect(sheet?.items).toMatchObject([{ title: "ProdDB" }]);
    expect(JSON.stringify(sheet)).not.toContain("sheet-pass");
  });

  it("refuses a failed entry and bounds many entries", () => {
    const entry = { error: "Failed", response: { data: { message: "Something went wrong" } } };
    const output = JSON.stringify({ successful: true, data: { results: [entry] } });
    expect(describeAppResult(call("GITHUB_LIST_ISSUES"), output)).toBeUndefined();
    const bare = JSON.stringify({ data: { results: [{ error: "Failed", message: "Bad request" }] } });
    expect(describeAppResult(call("GITHUB_LIST_ISSUES"), bare)).toBeUndefined();
    const many = Array.from({ length: 2000 }, (_, index) => ({ id: index, title: `Issue ${index}` }));
    const result = parseAppResult(describeAppResult(call("GITHUB_LIST_ISSUES"), wrap(...many)) ?? "");
    expect((result?.items.length ?? 0) + (result?.omitted ?? 0)).toBe(2000);
  });

  it("says when fields were dropped", () => {
    const names = Array.from({ length: 20 }, (_, index) => `C${index}`);
    const item = read("GOOGLESHEETS_BATCH_GET", { values: [names, names] })?.items[0];
    expect(item).toMatchObject({ areFieldsCut: true });
    expect(item?.fields).toHaveLength(14);
  });

  it.each([
    ["NOTION_FETCH_DATABASE", { object: "error", status: 401, message: "API token is invalid." }],
    ["GITHUB_GET_A_REPOSITORY", { message: "Not Found", status: "404" }],
    ["ASANA_GET_A_PROJECT", { errors: [{ message: "Not Authorized" }], message: "Not Authorized" }],
    ["SLACK_LIST_CHANNELS", { error: "invalid_auth", message: "Invalid authentication" }]
  ])("never shows an error of %s as a result", (slug, data) => expect(read(slug, data)).toBeNull());

  it("leaves mixed, failed, untitled, and hostile results to the generic excerpt", () => {
    const files = { files: [{ id: "f", name: "Plan" }] };
    const both = call("GOOGLEDRIVE_FIND_FILE", "GITHUB_LIST_ISSUES");
    expect(describeAppResult(both, wrap(files, files))).toBeUndefined();
    expect(read("GOOGLEDRIVE_FIND_FILE", { files: [{ id: "f" }] })).toBeNull();
    expect(read("GOOGLEDRIVE_FIND_FILE", "text")).toBeNull();
    expect(read("SLACK_LIST_CHANNELS", { ok: false, messages: [] })).toBeNull();
    const failed = (output: string) => output.replace('{"successful":true', '{"successful":false');
    expect(
      describeAppResult(call("GOOGLEDRIVE_FIND_FILE"), failed(wrap(files)))
    ).toBeUndefined();
    const mail = { messages: [{ messageId: "m", threadId: "t", sender: "Ana", subject: "Hi" }] };
    expect(describeAppResult(call("GMAIL_FETCH_EMAILS"), failed(wrap(mail)))).toBeUndefined();
    let deep: unknown = { files: [] };
    for (let index = 0; index < 5000; index += 1) {
      deep = { data: deep };
    }
    expect(read("GOOGLEDRIVE_FIND_FILE", deep)).toBeNull();
    expect(
      describeAppResult(
        { serverId: "linear", toolName: "list_issues", arguments: {} },
        JSON.stringify([{ title: "A" }])
      )
    ).toBeUndefined();
  });
});

it("accepts only links of the app", () => {
  const calendar = "https://www.google.com/calendar/event?eid=1";
  expect(isAppLink("google_calendar", calendar)).toBe(true);
  for (const [app, link] of [
    ["google_calendar", "https://www.google.com/url?q=https://evil.example"],
    ["google_calendar", "https://www.google.com/calendar/../url?q=x"],
    ["google_calendar", "https://www.google.com/calendar/%2e%2e/url?q=x"],
    ["github", "https://.github.com/a"],
    ["github", "https://a@github.com/"],
    ["github", "http://github.com/a"]
  ] as const) {
    expect(isAppLink(app, link), link).toBe(false);
  }
});

it("rejects a forged link or name", () => {
  const forged = { kind: "app", app: "github", appName: "GitHub", isChange: false, omitted: 0 };
  const items = [{ title: "A", fields: [], url: "https://evil.example/" }];
  expect(parseAppResult(JSON.stringify({ ...forged, items }))).toBeNull();
  expect(parseAppResult(JSON.stringify({ ...forged, items: [], appName: "Bank" }))).toBeNull();
  expect(parseAppResult(JSON.stringify({ ...forged, items: [] }))).not.toBeNull();
});
