import { z } from "zod";

export const GoogleServiceSchema = z.enum(["gmail", "calendar", "drive"]);
export type GoogleService = z.infer<typeof GoogleServiceSchema>;

/** Everything a client may learn about the Google connection. Credentials are write-only. */
export const GoogleStatusSchema = z
  .object({
    configured: z.boolean(),
    connected: z.boolean(),
    services: z.array(GoogleServiceSchema),
    email: z.string().optional(),
    pending: z.boolean(),
    error: z.string().optional()
  })
  .strict();
export type GoogleStatus = z.infer<typeof GoogleStatusSchema>;

/** The `client_id` and `client_secret` of a Google OAuth client of the type "Desktop app". */
export const ConfigureGoogleRequestSchema = z
  .object({
    clientId: z
      .string()
      .max(255)
      .regex(
        /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/,
        "The client ID must end in .apps.googleusercontent.com."
      ),
    clientSecret: z
      .string()
      .min(8)
      .max(256)
      .regex(/^[\x21-\x7e]+$/, "The client secret must be printable ASCII without spaces.")
  })
  .strict();
export type ConfigureGoogleRequest = z.infer<typeof ConfigureGoogleRequestSchema>;

export const StartGoogleRequestSchema = z
  .object({
    services: z
      .array(GoogleServiceSchema)
      .min(1)
      .max(GoogleServiceSchema.options.length)
      .refine((services) => new Set(services).size === services.length, {
        message: "Name each service once."
      })
  })
  .strict();
export type StartGoogleRequest = z.infer<typeof StartGoogleRequestSchema>;

export const StartGoogleResultSchema = z.object({ url: z.string().url() }).strict();
export type StartGoogleResult = z.infer<typeof StartGoogleResultSchema>;

export const GoogleEmptyRequestSchema = z.object({}).strict();

const PageTokenSchema = z
  .string()
  .max(2048)
  .regex(/^[\x21-\x7e]+$/, "Pass the nextPageToken of the previous page unchanged.");
const SearchTextSchema = z.string().trim().min(1).max(500);
const DateTimeSchema = z.string().datetime({ offset: true });

const PageFields = {
  maxResults: z.number().int().min(1).max(20).default(10),
  pageToken: PageTokenSchema.optional()
} as const;
const EventWindowFields = {
  ...PageFields,
  timeMin: DateTimeSchema.optional(),
  timeMax: DateTimeSchema.optional()
} as const;

/** Arguments of the built-in read-only Google tools, by tool name. */
export const GoogleToolArgumentSchemas = {
  gmail_list_messages: z.object(PageFields).strict(),
  gmail_search_messages: z.object({ ...PageFields, query: SearchTextSchema }).strict(),
  gmail_get_message: z
    .object({
      messageId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, "Not a Gmail message id.")
    })
    .strict(),
  calendar_list_events: z.object(EventWindowFields).strict(),
  calendar_search_events: z.object({ ...EventWindowFields, query: SearchTextSchema }).strict(),
  drive_list_files: z.object(PageFields).strict(),
  drive_search_files: z.object({ ...PageFields, name: SearchTextSchema }).strict()
} as const;
export type GoogleToolName = keyof typeof GoogleToolArgumentSchemas;
