import type {
  DailyActivityPoint,
  NotificationBreakdownItem,
  NotificationKind,
  NotificationRecord,
  PageRecord,
  PendingApprovalRecord,
  TodayChecklistSummary,
  TodaySnapshot,
  WebWatchRecord
} from "@requena-bots/shared";

const MAX_CHECKLISTS = 12;
const MAX_PINNED_PAGES = 24;

export interface TodayInput {
  readonly generatedAtIso: string;
  readonly unreadNotifications: number;
  readonly pendingApprovals: readonly PendingApprovalRecord[];
  readonly pages: readonly PageRecord[];
  readonly recentNotifications: readonly NotificationRecord[];
  readonly watches: readonly WebWatchRecord[];
  readonly activitySeries?: readonly DailyActivityPoint[];
  readonly activeRoutineCount?: number;
  readonly nextRoutineAtIso?: string;
}

function summarizeChecklists(page: PageRecord): readonly TodayChecklistSummary[] {
  return page.blocks.flatMap((block) =>
    block.kind !== "checklist" || block.items.length === 0
      ? []
      : [
          {
            pageId: page.id,
            pageTitle: page.title,
            blockId: block.id,
            ...(block.title === undefined ? {} : { blockTitle: block.title }),
            doneCount: block.items.filter(({ done }) => done).length,
            totalCount: block.items.length,
            items: block.items
          }
        ]
  );
}

function isOpen({ doneCount, totalCount }: TodayChecklistSummary): boolean {
  return doneCount < totalCount;
}

function countByKind(kinds: readonly NotificationKind[]): NotificationBreakdownItem[] {
  const counts = new Map<NotificationKind, number>();
  for (const kind of kinds) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .toSorted((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/** Puts the daily view together. Pages come newest first, and pinned ones before the others. */
export function buildTodaySnapshot(input: TodayInput): TodaySnapshot {
  const newestFirst = input.pages.toSorted((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  const pinned = newestFirst.filter(({ pinnedToToday }) => pinnedToToday);
  const others = newestFirst.filter(({ pinnedToToday }) => !pinnedToToday);
  const checklists = input.pages.flatMap(summarizeChecklists);
  const doneChecklistCount = checklists.reduce((sum, { doneCount }) => sum + doneCount, 0);
  const totalChecklistCount = checklists.reduce((sum, { totalCount }) => sum + totalCount, 0);
  return {
    generatedAtIso: input.generatedAtIso,
    unreadNotifications: input.unreadNotifications,
    pendingApprovals: [...input.pendingApprovals],
    pinnedPages: pinned.slice(0, MAX_PINNED_PAGES),
    activeChecklists: [
      ...pinned.flatMap(summarizeChecklists),
      ...others.flatMap(summarizeChecklists).filter(isOpen)
    ].slice(0, MAX_CHECKLISTS),
    recentNotifications: [...input.recentNotifications],
    activeWatches: input.watches.filter(({ enabled }) => enabled),
    notificationBreakdown: countByKind([
      ...input.pendingApprovals.map(() => "approval" as const),
      ...input.recentNotifications.map(({ kind }) => kind)
    ]),
    doneChecklistCount,
    openChecklistCount: totalChecklistCount - doneChecklistCount,
    ...(input.activitySeries === undefined ? {} : { activitySeries: [...input.activitySeries] }),
    ...(input.activeRoutineCount === undefined ? {} : { activeRoutineCount: input.activeRoutineCount }),
    ...(input.nextRoutineAtIso === undefined ? {} : { nextRoutineAtIso: input.nextRoutineAtIso })
  };
}

/** The daily view as short plain text. */
export function describeToday(today: TodaySnapshot): string {
  const list = (title: string, lines: readonly string[]): readonly string[] =>
    lines.length === 0 ? [] : ["", `**${title}**`, ...lines.map((line) => `- ${line}`)];
  const openChecklistCount =
    today.openChecklistCount ??
    today.activeChecklists.reduce((open, { doneCount, totalCount }) => open + totalCount - doneCount, 0);
  return [
    `- Pending approvals: ${today.pendingApprovals.length}`,
    `- Unread notifications: ${today.unreadNotifications}`,
    `- Pinned pages: ${today.pinnedPages.length}`,
    `- Open checklist items: ${openChecklistCount}`,
    `- Active watches: ${today.activeWatches.length}`,
    ...list(
      "Pinned pages",
      today.pinnedPages.map(({ title }) => title)
    ),
    ...list(
      "Checklists",
      today.activeChecklists.map(
        ({ pageTitle, blockTitle, doneCount, totalCount }) =>
          `${blockTitle ?? pageTitle}: ${doneCount} of ${totalCount} done`
      )
    ),
    ...list(
      "Watches",
      today.activeWatches.map(({ title, lastChangedAtIso }) =>
        lastChangedAtIso === undefined ? title : `${title} (changed ${lastChangedAtIso})`
      )
    )
  ].join("\n");
}
