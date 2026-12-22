import {
  BotActionSchema,
  BotMemoryCategorySchema,
  ClockRepeatSchema,
  ExpenseGroupSchema,
  ExpensePeriodSchema,
  RoutineChangeSchema,
  GeneratedFileFormatSchema,
  MAX_GENERATED_FILE_CONTENT_CHARS,
  PlanStepStatusSchema,
  type BotAction,
  type ProviderToolDefinition
} from "@requena-bots/shared";

/** Providers accept far more tools, but every definition costs prompt tokens on each request. */
export const MAX_NATIVE_TOOLS = 64;

type JsonSchema = Readonly<Record<string, unknown>>;
type ActionTemplate = Pick<BotAction, "kind"> & Readonly<Record<string, unknown>>;

/** The tools of one turn. `resolve` gives the valid action of a call, or undefined. */
export interface NativeToolset {
  readonly definitions: readonly ProviderToolDefinition[];
  readonly resolve: (
    name: string,
    toolArguments: Readonly<Record<string, unknown>>
  ) => BotAction | undefined;
}

/** `toAction` maps the arguments of a call to an action, which `BotActionSchema` then checks. */
export interface NativeTool {
  readonly definition: ProviderToolDefinition;
  readonly toAction: (toolArguments: Readonly<Record<string, unknown>>) => ActionTemplate;
}

const PAGE_BLOCKS_HELP =
  "Blocks, each with a unique id: markdown (markdown), metric (label, value, tone), table (columns, rows), checklist (items: id, text, done), chart (chartType bar, line, donut, or combo, series: label, value; a combo also needs secondarySeries, with one point per point of series, and takes optional primaryLabel and secondaryLabel), tabs (tabs: id, label, rows: label, value). A new page cannot hold an action_button (label, action, optional description); ask for one with page_update. Plain text only, without HTML, images, or URLs.";

const text = (description: string): JsonSchema => ({ type: "string", description });
const object = (properties: Readonly<Record<string, JsonSchema>>, required: readonly string[]): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false
});

function builtIn(
  name: string,
  kind: BotAction["kind"],
  description: string,
  inputSchema: JsonSchema
): NativeTool {
  return {
    definition: { name, description, inputSchema },
    toAction: (toolArguments) => ({ ...toolArguments, kind })
  };
}

/** Tools that only show something in the chat or save a private file. They never need approval. */
export const ARTIFACT_TOOLS: readonly NativeTool[] = [
  builtIn(
    "ui_mermaid",
    "mermaid",
    "Show the owner a Mermaid diagram. No HTML, links, click directives, or %%{ directives.",
    object(
      {
        code: text("Mermaid source that starts with its diagram type, such as flowchart TD."),
        title: text("Short plain-text title."),
        caption: text("Plain-text caption.")
      },
      ["code"]
    )
  ),
  builtIn(
    "ui_plan",
    "plan",
    "Show the owner a step plan, or update the plan with the same planId.",
    object(
      {
        planId: text("Stable id of the plan. Defaults to 'default'."),
        title: text("Plain-text title."),
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: object(
            {
              id: text("Unique step id."),
              label: text("Plain-text step."),
              status: { type: "string", enum: PlanStepStatusSchema.options },
              ownerBotId: text("Id of the bot that owns the step.")
            },
            ["id", "label", "status"]
          )
        }
      },
      ["title", "steps"]
    )
  ),
  builtIn(
    "ui_choice",
    "choice",
    "Ask the owner to pick from 2 to 8 options, then wait for their next message.",
    object(
      {
        question: text("Plain-text question."),
        options: {
          type: "array",
          minItems: 2,
          maxItems: 8,
          items: object(
            {
              key: { type: "string", pattern: "^[A-H1-8]$", description: "Unique key, A-H or 1-8." },
              label: text("Plain-text option."),
              description: text("Plain-text detail.")
            },
            ["key", "label"]
          )
        },
        allowMultiple: { type: "boolean", description: "Whether several options may be picked." }
      },
      ["question", "options"]
    )
  ),
  builtIn(
    "file_create",
    "file_create",
    "Save a downloadable file for the owner. A pdf is plain text laid out on A4 pages.",
    object(
      {
        filename: text("File name without a folder."),
        title: text("Plain-text title."),
        format: { type: "string", enum: GeneratedFileFormatSchema.options },
        content: {
          type: "string",
          minLength: 1,
          maxLength: MAX_GENERATED_FILE_CONTENT_CHARS,
          description: "Full text of the file. For json, one valid JSON document."
        }
      },
      ["filename", "format", "content"]
    )
  )
];

/** The two tools that involve another bot of `botIds`. */
export function collaborationTools(botIds: readonly string[]): readonly NativeTool[] {
  const targetBotId = { type: "string", enum: botIds, description: "Id of the other bot." };
  return [
    builtIn(
      "ask_bot",
      "ask_bot",
      "Ask another bot one question and get its answer. It cannot run any action.",
      object({ targetBotId, question: text("Self-contained question, at most 4000 characters.") }, [
        "targetBotId",
        "question"
      ])
    ),
    builtIn(
      "delegate_to_bot",
      "delegate_to_bot",
      "Give another bot a task. It can use read tools, draw, and create files, and returns a proposal for anything that writes.",
      object(
        {
          targetBotId,
          task: text("Self-contained task, at most 6000 characters."),
          context: text("Facts the other bot needs, at most 4000 characters.")
        },
        ["targetBotId", "task"]
      )
    )
  ];
}

export const SANDBOX_TOOL: NativeTool = builtIn(
  "sandbox_exec",
  "sandbox_exec",
  "Run one command in your own sandbox. The owner must allow every command first.",
  object(
    {
      argv: { type: "array", minItems: 1, items: { type: "string" }, description: "Program and arguments." },
      timeoutSeconds: { type: "integer", minimum: 1, description: "Time limit of the command." }
    },
    ["argv"]
  )
);

export const PAGE_TOOL: NativeTool = builtIn(
  "page_update",
  "page_update",
  "Comment on a block of one of your pages, or replace it. Waits for the owner unless a rule allows it.",
  object(
    {
      pageId: text("Id of your page."),
      blockId: text("Id of the block."),
      comment: text("Plain-text comment."),
      updatedBlock: { type: "object", description: "The whole new block, with the same id." }
    },
    ["pageId", "blockId", "comment"]
  )
);

/** Creates a page of the bot. Unlike a page update, it needs no approval, because it changes nothing. */
export const PAGE_CREATE_TOOL: NativeTool = builtIn(
  "page_create",
  "page_create",
  "Create a page for the owner, optionally pinned to their daily view. It cannot hold action buttons.",
  object(
    {
      title: text("Plain-text title."),
      summary: text("Plain-text summary."),
      icon: { type: "string", pattern: "^[a-z0-9_-]{1,32}$", description: "Icon name, such as cart." },
      pinnedToToday: { type: "boolean", description: "Whether the daily view shows the page." },
      blocks: { type: "array", maxItems: 100, items: { type: "object" }, description: PAGE_BLOCKS_HELP }
    },
    ["title", "blocks"]
  )
);

/** Asks the owner for a routine that reads only from `sources`. */
export function routineTool(sources: readonly string[]): NativeTool {
  return builtIn(
    "routine_create",
    "routine_create",
    "Create a routine of yours that runs on its own at a local time. The owner approves it first. Its runs read on their own, anything they want to change waits for the owner, and their summary reaches the owner in this app.",
    object(
      {
        name: text("Short plain-text name, in the owner's language."),
        instructions: text(
          "What to do on every run, self-contained and in the owner's language: what to read and what to summarize."
        ),
        schedule: object(
          {
            time: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$", description: "Local time, such as 20:00." },
            repeat: {
              type: "string",
              enum: ClockRepeatSchema.options,
              description: "weekdays is Monday to Friday. weekly runs on the chosen days."
            },
            days: {
              type: "array",
              items: { type: "integer", minimum: 1, maximum: 7 },
              description: "Only for weekly: days in order, from 1, Monday, to 7, Sunday."
            },
            date: text("Day of a routine that runs once, as YYYY-MM-DD. Leave it out otherwise.")
          },
          ["time", "repeat"]
        ),
        reads: {
          type: "array",
          items: { type: "string", ...(sources.length === 0 ? {} : { enum: sources }) },
          description: "Everything that its runs may read, and nothing more. Empty if it reads nothing."
        }
      },
      ["name", "instructions", "schedule", "reads"]
    )
  );
}

/** Remembers something, watches a page, and reads a link. */
export const DAILY_TOOLS: readonly NativeTool[] = [
  builtIn(
    "memory_save",
    "memory_save",
    "Remember something lasting about the owner: a preference, a rule, or a fact. Saved at once if the owner just asked, and otherwise proposed to them.",
    object(
      {
        content: text("One short self-contained sentence, in the owner's language."),
        scope: { type: "string", enum: ["bot", "account"], description: "account if every bot should know it." },
        key: text("Only for account: short name of the fact, such as city."),
        category: { type: "string", enum: BotMemoryCategorySchema.options, description: "Kind of note." }
      },
      ["content"]
    )
  ),
  builtIn(
    "watch_create",
    "watch_create",
    "Watch a public page and tell the owner when it changes. A link that the owner did not write waits for their approval.",
    object(
      {
        title: text("Short plain-text name."),
        url: text("Full https:// address."),
        intervalMinutes: { type: "integer", minimum: 5, description: "How often to check. Defaults to 60." }
      },
      ["title", "url"]
    )
  ),
  builtIn(
    "web_fetch",
    "web_fetch",
    "Read a public web page as text. A link that the owner did not write waits for their approval.",
    object(
      {
        url: text("Exact address, as the owner wrote it."),
        part: { type: "integer", minimum: 1, description: "Part of a long page. Defaults to 1." }
      },
      ["url"]
    )
  )
];

/** Reads the expense ledger of the owner. */
export const EXPENSE_QUERY_TOOL: NativeTool = builtIn(
  "expense_query",
  "expense_query",
  "Read the expense ledger of the owner: how the month goes against its goal, one split, and the payments that match, with their ids. Amounts are in cents and already worked out.",
  object(
    {
      month: text("Month, as YYYY-MM. Defaults to this one."),
      period: { type: "string", enum: ExpensePeriodSchema.options, description: "Defaults to month." },
      by: { type: "string", enum: ExpenseGroupSchema.options, description: "How to split. Defaults to category." },
      category: text("Only this category."),
      search: text("Only payments with this text."),
      page: { type: "integer", minimum: 1, description: "Page of 25 payments. Read every one for an export." }
    },
    []
  )
);

/** Keeps the expense ledger of the owner, its goals, and its board. */
export const EXPENSE_TOOLS: readonly NativeTool[] = [
  EXPENSE_QUERY_TOOL,
  builtIn(
    "expense_add",
    "expense_add",
    "Log payments of the owner at once, whenever they say that they spent something. One that is already there is skipped.",
    object(
      {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: object(
            {
              amount: { type: "number", description: "Units, such as 12.5. Negative for a refund." },
              merchant: text("Where or what for, in a few words."),
              date: text("Day, as YYYY-MM-DD. Defaults to today."),
              category: text("Leave it out if you are not sure."),
              currency: text("Such as EUR. Leave it out for the usual one."),
              note: text("Optional detail.")
            },
            ["amount", "merchant"]
          )
        },
        allowDuplicates: { type: "boolean", description: "Only if the owner says that it is another payment." }
      },
      ["items"]
    )
  ),
  builtIn(
    "expense_change",
    "expense_change",
    "Correct one payment with patch, or delete it with isDeleted, which the owner approves first.",
    object(
      {
        expenseId: text("Id from expense_query or expense_add."),
        patch: object(
          {
            amount: { type: "number", description: "Units." },
            merchant: text("New name."),
            date: text("New day, as YYYY-MM-DD."),
            category: text("New category. The next payments there get it too."),
            note: text("New detail.")
          },
          []
        ),
        isDeleted: { type: "boolean", description: "True to delete it. Leave patch out then." }
      },
      ["expenseId"]
    )
  ),
  builtIn(
    "expense_goals",
    "expense_goals",
    "Set the monthly spending goals of the owner, in units. null removes one.",
    object(
      {
        goals: object(
          {
            monthly: { type: ["number", "null"], description: "Goal of the whole month." },
            categories: {
              type: "object",
              additionalProperties: { type: ["number", "null"] },
              description: "Goal of each category, by its name."
            }
          },
          []
        )
      },
      ["goals"]
    )
  ),
  builtIn(
    "expense_board",
    "expense_board",
    "Rearrange the expense panel when the owner asks to change how it looks. board replaces the whole panel, so read the present one with expense_query first. isRestored puts back the one before.",
    object(
      {
        board: {
          type: "object",
          description:
            "title, accent (bot, green, blue, violet, amber, pink), and widgets: 1 to 12, each with a unique id, a kind, an optional title, and size half or full. Kinds: goal, pace, breakdown (by: category, merchant, day, month, weekday; period: month, last_month, week, last_30_days, year; draw: bars, donut, columns, line; limit; category), budgets, recent (limit, category), note (text)."
        },
        isRestored: { type: "boolean", description: "True to undo the last change. Leave board out then." }
      },
      []
    )
  ),
  builtIn(
    "expense_import",
    "expense_import",
    "Import the Revolut statement in CSV that the owner attached to this chat. It never adds a payment twice.",
    object({}, [])
  )
];

/** Lists, pauses, resumes, and deletes the routines of the bot. */
export const ROUTINE_MANAGEMENT_TOOLS: readonly NativeTool[] = [
  builtIn(
    "routine_list",
    "routine_list",
    "List your own routines with their ids, times, and whether they are on.",
    object({}, [])
  ),
  builtIn(
    "routine_change",
    "routine_change",
    "Pause, resume, or delete one of your routines. The owner approves it first.",
    object(
      {
        routineId: text("Id from routine_list."),
        change: { type: "string", enum: RoutineChangeSchema.options, description: "What to do with it." }
      },
      ["routineId", "change"]
    )
  )
];

/** Checks one of the watches in `watchIds`, which the owner configured for the bot. */
export function webWatchTool(watchIds: readonly string[]): NativeTool {
  return builtIn(
    "web_watch",
    "web_watch",
    "Check a web page that the owner watches, and get its current text and latest change.",
    object({ watchId: { type: "string", enum: watchIds, description: "Id of the watch." } }, ["watchId"])
  );
}

/** Names an MCP tool by its position, because server and tool names may not fit a function name. */
export function mcpTool(
  position: number,
  {
    serverId,
    toolName,
    description
  }: { readonly serverId: string; readonly toolName: string; readonly description: string }
): NativeTool {
  const slug = `${serverId}_${toolName}`.replace(/[^A-Za-z0-9]+/g, "_").slice(0, 48);
  return {
    definition: {
      name: `mcp_${position}_${slug}`,
      description,
      inputSchema: { type: "object", properties: {}, additionalProperties: true }
    },
    toAction: (toolArguments) => ({ kind: "mcp", serverId, toolName, arguments: toolArguments })
  };
}

export function createNativeToolset(tools: readonly NativeTool[]): NativeToolset {
  const offered = tools.slice(0, MAX_NATIVE_TOOLS);
  const byName = new Map(offered.map((tool) => [tool.definition.name, tool]));
  return {
    definitions: offered.map(({ definition }) => definition),
    resolve: (name, toolArguments) => {
      const tool = byName.get(name);
      return tool === undefined
        ? undefined
        : BotActionSchema.safeParse(tool.toAction(toolArguments)).data;
    }
  };
}
