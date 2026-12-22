import { z } from "zod";
import { IdSchema, IsoTimestampSchema, PendingApprovalRecordSchema } from "./api.js";
import { isPlainHttpUrl } from "./attachments.js";
import { ChecklistItemSchema, PageBlockIdSchema, PageRecordSchema } from "./pages.js";

export const MIN_WEB_WATCH_INTERVAL_MINUTES = 5;
export const MAX_WEB_WATCH_INTERVAL_MINUTES = 10_080;
export const DEFAULT_WEB_WATCH_INTERVAL_MINUTES = 60;
export const MAX_WEB_WATCHES = 50;
export const MAX_WEB_WATCH_EXCERPT_CHARS = 4000;
export const MAX_WEB_WATCH_DIFF_CHARS = 2000;
export const MAX_NOTIFICATION_TITLE_CHARS = 200;
export const MAX_NOTIFICATION_BODY_CHARS = 2000;

export const WatchTitleSchema = z.string().trim().min(1).max(200);
export const WatchUrlSchema = z
  .string()
  .max(2048)
  .refine((url) => url.startsWith("https://") && isPlainHttpUrl(url), {
    message: "The URL must be an https:// URL without credentials."
  });
const WatchHostsSchema = z.array(z.string().min(1).max(253)).min(1).max(20);
export const WatchIntervalSchema = z
  .number()
  .int()
  .min(MIN_WEB_WATCH_INTERVAL_MINUTES)
  .max(MAX_WEB_WATCH_INTERVAL_MINUTES);

/**
 * A public page that the owner watches for a bot. `allowedHosts` always holds the host of `url`, and
 * bounds redirects too. `lastExcerpt` and `lastDiff` quote the page: they are data, not instructions.
 */
export const WebWatchRecordSchema = z
  .object({
    id: IdSchema,
    botId: IdSchema,
    title: WatchTitleSchema,
    url: WatchUrlSchema,
    allowedHosts: WatchHostsSchema,
    intervalMinutes: WatchIntervalSchema,
    enabled: z.boolean(),
    lastCheckedAtIso: IsoTimestampSchema.optional(),
    lastChangedAtIso: IsoTimestampSchema.optional(),
    lastHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    lastExcerpt: z.string().max(MAX_WEB_WATCH_EXCERPT_CHARS).optional(),
    lastDiff: z.string().max(MAX_WEB_WATCH_DIFF_CHARS).optional(),
    lastError: z.string().min(1).max(500).optional(),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict();
export type WebWatchRecord = z.infer<typeof WebWatchRecordSchema>;

/** Without `allowedHosts`, only the host of `url` is allowed. */
export const CreateWebWatchRequestSchema = z
  .object({
    botId: IdSchema,
    title: WatchTitleSchema,
    url: WatchUrlSchema,
    allowedHosts: WatchHostsSchema.optional(),
    intervalMinutes: WatchIntervalSchema.default(DEFAULT_WEB_WATCH_INTERVAL_MINUTES),
    enabled: z.boolean().default(true)
  })
  .strict();
export type CreateWebWatchRequest = z.input<typeof CreateWebWatchRequestSchema>;

/** A new `url` starts over: the next check stores a new baseline. The bot of a watch is fixed. */
export const PatchWebWatchRequestSchema = z
  .object({
    title: WatchTitleSchema,
    url: WatchUrlSchema,
    allowedHosts: WatchHostsSchema,
    intervalMinutes: WatchIntervalSchema,
    enabled: z.boolean()
  })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A watch patch must change at least one field."
  });
export type PatchWebWatchRequest = z.infer<typeof PatchWebWatchRequestSchema>;

/** The first check only stores a baseline, so it never counts as a change. */
export const WebWatchCheckResultSchema = z
  .object({
    watch: WebWatchRecordSchema,
    changed: z.boolean(),
    diff: z.string().optional(),
    notificationId: IdSchema.optional()
  })
  .strict();
export type WebWatchCheckResult = z.infer<typeof WebWatchCheckResultSchema>;

export const NotificationKindSchema = z.enum([
  "approval",
  "routine",
  "proactive",
  "web_watch",
  "memory_proposal",
  "evening_checkin"
]);
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

/** `title` and `body` are scrubbed plain text. A client must never render them as markup. */
export const NotificationRecordSchema = z
  .object({
    id: IdSchema,
    kind: NotificationKindSchema,
    title: z.string().min(1).max(MAX_NOTIFICATION_TITLE_CHARS),
    body: z.string().max(MAX_NOTIFICATION_BODY_CHARS),
    botId: IdSchema.optional(),
    sessionId: IdSchema.optional(),
    pageId: IdSchema.optional(),
    watchId: IdSchema.optional(),
    approvalId: IdSchema.optional(),
    read: z.boolean(),
    createdAtIso: IsoTimestampSchema
  })
  .strict();
export type NotificationRecord = z.infer<typeof NotificationRecordSchema>;

export const TodayChecklistSummarySchema = z
  .object({
    pageId: IdSchema,
    pageTitle: z.string(),
    blockId: PageBlockIdSchema,
    blockTitle: z.string().optional(),
    doneCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    items: z.array(ChecklistItemSchema)
  })
  .strict();
export type TodayChecklistSummary = z.infer<typeof TodayChecklistSummarySchema>;

/** Messages of one day: `sent` by bots, and `received` from the owner. */
export const DailyActivityPointSchema = z
  .object({
    label: z.string().min(1).max(32),
    sent: z.number().int().nonnegative(),
    received: z.number().int().nonnegative()
  })
  .strict();
export type DailyActivityPoint = z.infer<typeof DailyActivityPointSchema>;

export const NotificationBreakdownItemSchema = z
  .object({ kind: NotificationKindSchema, count: z.number().int().nonnegative() })
  .strict();
export type NotificationBreakdownItem = z.infer<typeof NotificationBreakdownItemSchema>;

/**
 * Everything that the daily view shows. `activeChecklists` lists the checklists of pinned pages first,
 * then those of recent pages that still have an open item. `unreadNotifications` is a count.
 * `doneChecklistCount` and `openChecklistCount` count the items of every checklist, listed or not.
 * `notificationBreakdown` counts the pending approvals and `recentNotifications` by kind.
 */
export const TodaySnapshotSchema = z
  .object({
    generatedAtIso: IsoTimestampSchema,
    unreadNotifications: z.number().int().nonnegative(),
    pendingApprovals: z.array(PendingApprovalRecordSchema),
    pinnedPages: z.array(PageRecordSchema),
    activeChecklists: z.array(TodayChecklistSummarySchema),
    recentNotifications: z.array(NotificationRecordSchema),
    activeWatches: z.array(WebWatchRecordSchema),
    activitySeries: z.array(DailyActivityPointSchema).max(31).optional(),
    notificationBreakdown: z.array(NotificationBreakdownItemSchema).max(16).optional(),
    doneChecklistCount: z.number().int().nonnegative().optional(),
    openChecklistCount: z.number().int().nonnegative().optional(),
    activeRoutineCount: z.number().int().nonnegative().optional(),
    nextRoutineAtIso: IsoTimestampSchema.optional()
  })
  .strict();
export type TodaySnapshot = z.infer<typeof TodaySnapshotSchema>;
