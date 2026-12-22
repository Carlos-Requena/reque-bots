import type { DurableControlPlane } from "@requena-bots/control-plane";
import { parseInput } from "@requena-bots/control-plane";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  InboxCaptureRequestSchema,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_TOTAL_ATTACHMENT_BYTES
} from "@requena-bots/shared";
import { json, param, route, type Route } from "./routing.js";

export const INBOX_PATH = "/api/inbox";
export const MAX_UPLOAD_BODY_BYTES = 24 * 1024 * 1024;

/** The two JSON routes that may carry attachments, and so take bodies up to `MAX_UPLOAD_BODY_BYTES`. */
export function isUploadRoute(method: string, segments: readonly string[]): boolean {
  const [, api, group, id, action] = segments;
  return (
    method === "POST" &&
    api === "api" &&
    ((group === "inbox" && segments.length === 3) ||
      (group === "sessions" && id !== undefined && action === "messages" && segments.length === 5))
  );
}

/** An ASCII file name for `Content-Disposition`, safe inside a quoted string. */
export function contentDispositionName(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9._ -]/g, "_").trim();
  return safe.length === 0 ? "attachment" : safe;
}

function shortcutTemplate(): unknown {
  return {
    name: "Send to Azusa",
    endpoint: INBOX_PATH,
    method: "POST",
    headers: {
      Authorization: "Bearer <token>",
      "Content-Type": "application/json"
    },
    body: {
      botId: "azusa",
      source: "ios_shortcut",
      text: "<Shortcut Input as text>",
      url: "<Shortcut Input as URL, optional>",
      attachments: [
        { name: "photo.jpg", mimeType: "image/jpeg", dataBase64: "<Base64 Encode of the file>" }
      ],
      runTurn: true
    },
    limits: {
      maxAttachments: MAX_ATTACHMENTS_PER_MESSAGE,
      maxAttachmentBytes: MAX_ATTACHMENT_BYTES,
      maxTotalAttachmentBytes: MAX_TOTAL_ATTACHMENT_BYTES,
      maxRequestBodyBytes: MAX_UPLOAD_BODY_BYTES,
      mimeTypes: [...ALLOWED_ATTACHMENT_MIME_TYPES]
    },
    steps: [
      "In Shortcuts, create a shortcut and turn on 'Show in Share Sheet' for Text, URLs, Images, and PDFs.",
      "Add 'Base64 Encode' for a shared file, with Line Breaks set to None.",
      "Add 'Get Contents of URL' with the daemon address followed by /api/inbox, Method POST, and the headers above. Use the token of a paired device or the daemon token.",
      "Set Request Body to JSON with the fields of 'body'. Leave out fields you do not share.",
      "With runTurn, the bot works on it right away: it can read the link, answer in its chat, and leave anything that needs you in Today. Set it to false to only save it."
    ]
  };
}

/**
 * Quick capture for the iOS share sheet. Every route needs governed access, because a capture
 * writes into a chat and may start a turn, and an attachment is private owner data. Attachments
 * download with `nosniff`, a sandboxing CSP, and `Content-Disposition: attachment`, so a browser
 * never renders them as a page of the daemon.
 */
export function createInboxRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("POST", INBOX_PATH, async (context) => {
      context.requireGovernedAccess();
      const request = parseInput(InboxCaptureRequestSchema, await context.readBody());
      return json(await controlPlane.captureInbox(request, { allowVaultEndpoints: true }), 201);
    }),
    route("GET", `${INBOX_PATH}/shortcut-template`, (context) => {
      context.requireGovernedAccess();
      return json(shortcutTemplate());
    }),
    route("GET", "/api/attachments/:id", (context) => {
      context.requireGovernedAccess();
      const { record, bytes } = controlPlane.getAttachment(param(context, "id"));
      return {
        kind: "file",
        mimeType: record.mimeType,
        filename: contentDispositionName(record.name),
        bytes
      };
    })
  ];
}
