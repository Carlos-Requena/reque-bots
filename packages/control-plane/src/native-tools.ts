import {
  BotActionSchema,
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
