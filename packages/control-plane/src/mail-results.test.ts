import { MAX_SHELL_EXCERPT_BYTES, parseMailResult } from "@requena-bots/shared";
import { describe, expect, it } from "vitest";
import { describeMailResult } from "./mail-results.js";

const message = (index: number, fields: object = {}) => ({
  attachmentList: [],
  display_url: `https://mail.google.com/mail/#all/${index}`,
  labelIds: ["UNREAD", "INBOX"],
  messageId: `m${index}`,
  messageText: "",
  messageTimestamp: "2026-12-21T12:37:00Z",
  preview: { body: `Body ${index}`, subject: "Preview" },
  sender: "Google <no-reply@example.com>",
  subject: `Subject ${index}`,
  threadId: `t${index}`,
  to: "owner@example.com",
  ...fields
});
const composio = (...responses: readonly object[]) =>
  JSON.stringify({ successful: true, data: { results: responses.map((response) => ({ response })) } });
const page = (messages: readonly object[], fields: object = {}) => ({
  successful: true,
  data: { messages, ...fields }
});
const read = (output: string) => parseMailResult(describeMailResult(output) ?? "");

describe("describeMailResult", () => {
  it("reads Composio messages and the next page", () => {
    expect(read(composio(page([message(1)], { nextPageToken: "0123" })))).toEqual({
      kind: "mail",
      app: "gmail",
      messages: [
        {
          id: "m1",
          threadId: "t1",
          from: "Google <no-reply@example.com>",
          to: "owner@example.com",
          subject: "Subject 1",
          dateIso: "2026-12-21T12:37:00.000Z",
          unread: true,
          labels: ["UNREAD", "INBOX"],
          text: "Body 1",
          url: "https://mail.google.com/mail/#all/1"
        }
      ],
      omitted: 0,
      nextPage: "0123"
    });
  });

  it("reads lists and single messages of the direct Google tools", () => {
    const direct = { id: "a", threadId: "b", from: "Ana", subject: "Hi", snippet: "Hello" };
    expect(read(JSON.stringify({ messages: [direct] }))?.messages).toMatchObject([
      { id: "a", from: "Ana", text: "Hello", unread: false }
    ]);
    expect(
      read(JSON.stringify({ ...direct, text: "Full body" }))?.messages
    ).toMatchObject([{ id: "a", text: "Full body" }]);
    expect(read(JSON.stringify({ messages: [] }))?.messages).toEqual([]);
  });

  it("keeps every message of a page that used to be cut, as whole JSON", () => {
    const messages = Array.from({ length: 20 }, (_, i) => message(i, { messageText: "ñ🐐".repeat(3000) }));
    const text = describeMailResult(composio(page(messages))) ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_SHELL_EXCERPT_BYTES);
    const result = parseMailResult(text);
    expect(result?.messages).toHaveLength(20);
    expect(result?.omitted).toBe(0);
    expect(result?.messages.every(({ isTextCut }) => isTextCut)).toBe(true);
  });

  it("counts the messages that do not fit", () => {
    const messages = Array.from({ length: 100 }, (_, i) => message(i, { subject: "s".repeat(500) }));
    const text = describeMailResult(composio(page(messages))) ?? "";
    const result = parseMailResult(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MAX_SHELL_EXCERPT_BYTES);
    expect(result?.omitted).toBeGreaterThan(0);
    expect((result?.messages.length ?? 0) + (result?.omitted ?? 0)).toBe(100);
  });

  it("scrubs secrets without breaking the JSON and drops links outside Gmail", () => {
    const text = describeMailResult(
      composio(
        page([
          message(1, {
            subject: "Your password:",
            messageText: 'api_key=hunter2hunter2 "quoted"',
            display_url: "javascript:alert(1)"
          }),
          message(2, { display_url: "https://mail.google.com.evil.example/" })
        ])
      )
    );
    expect(text).not.toContain("hunter2");
    const messages = parseMailResult(text ?? "")?.messages;
    expect(messages?.map(({ url }) => url)).toEqual([undefined, undefined]);
    expect(messages?.[0]?.subject).toBe("Your password:");
  });

  it("leaves everything else to the generic excerpt", () => {
    const mail = page([message(1)]);
    for (const output of [
      "plain text",
      composio(),
      composio(mail, { successful: true, data: { files: [] } }),
      composio({ successful: false, data: { messages: [] } }),
      composio(page([{ text: "slack" }])),
      JSON.stringify({ data: { id: "a", threadId: "b", labelIds: ["SENT"] } })
    ]) {
      expect(describeMailResult(output), output).toBeUndefined();
    }
  });

  it("scrubs secrets from ids and links", () => {
    const secret = `ghp_${"a".repeat(36)}`;
    const text = describeMailResult(
      composio(
        page([
          message(1, {
            messageId: secret,
            threadId: secret,
            display_url: `https://mail.google.com/mail/?access_token=${secret}`
          })
        ])
      )
    );
    expect(text).toBeDefined();
    expect(text).not.toContain(secret);
    expect(parseMailResult(text ?? "")?.messages[0]?.url).toBeUndefined();
  });

  it("stays bounded on huge and deeply nested results", () => {
    const messages = Array.from({ length: 5000 }, (_, index) => message(index));
    const result = read(composio(page(messages)));
    expect(result?.messages.length).toBeGreaterThan(10);
    expect((result?.messages.length ?? 0) + (result?.omitted ?? 0)).toBe(5000);
    const deep = `${'{"data":'.repeat(4000)}{}${"}".repeat(4000)}`;
    expect(describeMailResult(deep)).toBeUndefined();
  });
});
