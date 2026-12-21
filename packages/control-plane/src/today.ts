import type {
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

/** Puts the daily view together. Pages come newest first, and pinned ones before the others. */
export function buildTodaySnapshot(input: TodayInput): TodaySnapshot {
  const newestFirst = input.pages.toSorted((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
  const pinned = newestFirst.filter(({ pinnedToToday }) => pinnedToToday);
  const others = newestFirst.filter(({ pinnedToToday }) => !pinnedToToday);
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
    activeWatches: input.watches.filter(({ enabled }) => enabled)
  };
}

/** The daily view as short plain text. */
export function describeToday(today: TodaySnapshot): string {
  const list = (title: string, lines: readonly string[]): readonly string[] =>
    lines.length === 0 ? [] : ["", `**${title}**`, ...lines.map((line) => `- ${line}`)];
  return [
    `- Pending approvals: ${today.pendingApprovals.length}`,
    `- Unread notifications: ${today.unreadNotifications}`,
    `- Pinned pages: ${today.pinnedPages.length}`,
    `- Open checklist items: ${today.activeChecklists.reduce((open, { doneCount, totalCount }) => open + totalCount - doneCount, 0)}`,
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
