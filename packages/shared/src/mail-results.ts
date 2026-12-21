import { z } from "zod";

const MAIL_LINK_RE = /^https:\/\/mail\.google\.com\/[\x21-\x5b\x5d-\x7e]*$/;

export const MailItemSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().optional(),
    from: z.string(),
    to: z.string().optional(),
    subject: z.string(),
    dateIso: z.string().datetime().optional(),
    unread: z.boolean(),
    labels: z.array(z.string()),
    text: z.string(),
    isTextCut: z.boolean().optional(),
    attachments: z.array(z.string()).optional(),
    url: z.string().regex(MAIL_LINK_RE).optional()
  })
  .strict();
export type MailItem = z.output<typeof MailItemSchema>;

/**
 * The JSON body of the `tool` message of a Gmail read. Every text comes from the mailbox and is
 * untrusted: show it as plain text only. `omitted` counts the messages that did not fit, and
 * `nextPage` is the Gmail page token of the next results.
 */
export const MailResultSchema = z
  .object({
    kind: z.literal("mail"),
    app: z.literal("gmail"),
    messages: z.array(MailItemSchema),
    omitted: z.number().int().nonnegative(),
    nextPage: z.string().optional()
  })
  .strict();
export type MailResult = z.output<typeof MailResultSchema>;

/** Reads the mail list of a stored `tool` message body. Returns null for any other output. */
export function parseMailResult(output: string): MailResult | null {
  try {
    return MailResultSchema.safeParse(JSON.parse(output)).data ?? null;
  } catch {
    return null;
  }
}
