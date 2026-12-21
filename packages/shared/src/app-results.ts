import { z } from "zod";

export type AppView = "mail" | "files" | "code" | "events" | "messages" | "pages" | "rows" | "tasks";

interface AppEntry {
  readonly name: string;
  readonly view: AppView;
  readonly toolkits: readonly string[];
  readonly linkHosts: readonly string[];
}

/**
 * The apps whose results get their own name and icon. Any other app is shown by its toolkit name.
 * `toolkits` holds tool name prefixes without the underscore that follows them, and `linkHosts` the
 * hosts, with their subdomains, that a result of the app may link to. An entry with a path allows only
 * that host and what lies under that path.
 */
export const APP_CATALOG = {
  gmail: { name: "Gmail", view: "mail", toolkits: ["GMAIL"], linkHosts: ["mail.google.com"] },
  outlook: {
    name: "Outlook",
    view: "mail",
    toolkits: ["OUTLOOK"],
    linkHosts: ["outlook.office365.com", "outlook.office.com", "outlook.live.com"]
  },
  google_calendar: {
    name: "Google Calendar",
    view: "events",
    toolkits: ["GOOGLECALENDAR"],
    linkHosts: ["calendar.google.com", "www.google.com/calendar/"]
  },
  google_drive: {
    name: "Google Drive",
    view: "files",
    toolkits: ["GOOGLEDRIVE"],
    linkHosts: ["drive.google.com", "docs.google.com"]
  },
  google_docs: {
    name: "Google Docs",
    view: "files",
    toolkits: ["GOOGLEDOCS"],
    linkHosts: ["docs.google.com", "drive.google.com"]
  },
  google_sheets: {
    name: "Google Sheets",
    view: "rows",
    toolkits: ["GOOGLESHEETS"],
    linkHosts: ["docs.google.com", "drive.google.com"]
  },
  dropbox: { name: "Dropbox", view: "files", toolkits: ["DROPBOX"], linkHosts: ["dropbox.com"] },
  onedrive: {
    name: "OneDrive",
    view: "files",
    toolkits: ["ONE_DRIVE", "ONEDRIVE"],
    linkHosts: ["onedrive.live.com", "1drv.ms", "sharepoint.com"]
  },
  github: { name: "GitHub", view: "code", toolkits: ["GITHUB"], linkHosts: ["github.com"] },
  slack: { name: "Slack", view: "messages", toolkits: ["SLACK", "SLACKBOT"], linkHosts: ["slack.com"] },
  discord: {
    name: "Discord",
    view: "messages",
    toolkits: ["DISCORD", "DISCORDBOT"],
    linkHosts: ["discord.com"]
  },
  notion: {
    name: "Notion",
    view: "pages",
    toolkits: ["NOTION"],
    linkHosts: ["notion.so", "notion.com", "notion.site"]
  },
  airtable: { name: "Airtable", view: "rows", toolkits: ["AIRTABLE"], linkHosts: ["airtable.com"] },
  asana: { name: "Asana", view: "tasks", toolkits: ["ASANA"], linkHosts: ["app.asana.com"] }
} as const satisfies Readonly<Record<string, AppEntry>>;
export type KnownAppId = keyof typeof APP_CATALOG;

export function isKnownApp(app: string): app is KnownAppId {
  return Object.hasOwn(APP_CATALOG, app);
}

/** The app that a tool name such as `GITHUB_LIST_ISSUES` belongs to, if the catalog has it. */
export function findToolApp(toolName: string): KnownAppId | undefined {
  return Object.keys(APP_CATALOG)
    .filter(isKnownApp)
    .find((app) => APP_CATALOG[app].toolkits.some((toolkit) => toolName.startsWith(`${toolkit}_`)));
}

const APP_LINK_RE =
  /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]+)((?:[/?#][\x21-\x5b\x5d-\x7e]*)?)$/;

/** Accepts only an HTTPS link without credentials or port on a host of that app. */
export function isAppLink(app: string, link: string): boolean {
  const [, host, path = ""] = APP_LINK_RE.exec(link) ?? [];
  return (
    host !== undefined &&
    isKnownApp(app) &&
    APP_CATALOG[app].linkHosts.some((known) =>
      known.includes("/")
        ? `${host}${path}`.startsWith(known) && !/\.\.|%2e/i.test(path)
        : host === known || host.endsWith(`.${known}`)
    )
  );
}

/** One result. `date` is an ISO instant, or a plain `YYYY-MM-DD` day without a time or zone. */
export const AppItemSchema = z
  .object({
    id: z.string().optional(),
    title: z.string().min(1),
    status: z.string().optional(),
    person: z.string().optional(),
    date: z.union([z.string().datetime(), z.string().date()]).optional(),
    text: z.string().optional(),
    isTextCut: z.boolean().optional(),
    areFieldsCut: z.boolean().optional(),
    fields: z.array(z.object({ key: z.string(), value: z.string() }).strict()),
    url: z.string().optional()
  })
  .strict();
export type AppItem = z.output<typeof AppItemSchema>;

/**
 * The JSON body of the `tool` message of an app call. Every text comes from the app and is untrusted:
 * show it as plain text only. `isChange` marks a call that may have changed something, and `omitted`
 * counts the items that did not fit. `appName` is the name to show for `app`.
 */
export const AppResultSchema = z
  .object({
    kind: z.literal("app"),
    app: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    appName: z.string().min(1).max(60),
    isChange: z.boolean(),
    items: z.array(AppItemSchema),
    omitted: z.number().int().nonnegative(),
    nextPage: z.string().optional()
  })
  .strict()
  .refine(({ app, appName }) => !isKnownApp(app) || APP_CATALOG[app].name === appName, {
    message: "The name does not belong to this app."
  })
  .refine(({ app, items }) => items.every(({ url }) => url === undefined || isAppLink(app, url)), {
    message: "A link leaves the app."
  });
export type AppResult = z.output<typeof AppResultSchema>;

/** Reads the app result of a stored `tool` message body. Returns null for any other output. */
export function parseAppResult(output: string): AppResult | null {
  try {
    return AppResultSchema.safeParse(JSON.parse(output)).data ?? null;
  } catch {
    return null;
  }
}
