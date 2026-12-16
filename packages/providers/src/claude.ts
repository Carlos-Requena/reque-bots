import type {
  AgentProviderAdapter,
  ProviderHealthStatus,
  ProviderStreamChunk,
  ProviderTurnRequest
} from "@requena-bots/shared";
import {
  checkCliHealth,
  getCount,
  getObject,
  getString,
  modelArguments,
  resolveCliOptions,
  streamCliTurn,
  type CliAdapterOptions,
  type JsonObject,
  type LineInterpreter,
  type ResolvedCliOptions
} from "./cli-turn.js";

const SETUP_HINT =
  "Install Claude Code (npm install -g @anthropic-ai/claude-code), then run 'claude' once to sign in.";

function readFailure(result: JsonObject): string {
  const errors = result["errors"];
  const listed = Array.isArray(errors)
    ? errors.filter((entry): entry is string => typeof entry === "string").join("; ")
    : "";
  const subtype = getString(result, "subtype") ?? "unknown";
  return [getString(result, "result"), listed].find((text) => text !== undefined && text !== "") ??
    `Claude turn failed (${subtype}).`;
}

function createClaudeInterpreter(): LineInterpreter {
  let hasText = false;

  function interpretStreamEvent(event: JsonObject): readonly ProviderStreamChunk[] {
    const eventType = getString(event, "type");
    if (eventType === "content_block_start") {
      const block = getObject(event, "content_block");
      if (getString(block, "type") === "tool_use") {
        return [{ type: "status", message: `Using ${getString(block, "name") ?? "a tool"}` }];
      }
      return getString(block, "type") === "text" && hasText
        ? [{ type: "text_delta", text: "\n\n" }]
        : [];
    }
    const delta = getObject(event, "delta");
    const text = getString(delta, "text") ?? "";
    if (
      eventType !== "content_block_delta" ||
      getString(delta, "type") !== "text_delta" ||
      text.length === 0
    ) {
      return [];
    }
    hasText = true;
    return [{ type: "text_delta", text }];
  }

  function interpretResult(result: JsonObject): readonly ProviderStreamChunk[] {
    if (result["is_error"] === true) {
      return [{ type: "error", message: readFailure(result) }];
    }
    const usage = getObject(result, "usage");
    const finalText = getString(result, "result") ?? "";
    return [
      ...(hasText || finalText.length === 0
        ? []
        : [{ type: "text_delta", text: finalText } as const]),
      {
        type: "completed",
        estimatedInputTokens:
          getCount(usage, "input_tokens") +
          getCount(usage, "cache_creation_input_tokens") +
          getCount(usage, "cache_read_input_tokens"),
        estimatedOutputTokens: getCount(usage, "output_tokens")
      }
    ];
  }

  return (line) => {
    switch (getString(line, "type")) {
      case "system":
        return getString(line, "subtype") === "init"
          ? [{ type: "status", message: `Claude ready (${getString(line, "model") ?? "default"})` }]
          : [];
      case "stream_event":
        return getString(line, "parent_tool_use_id") === undefined
          ? interpretStreamEvent(getObject(line, "event"))
          : [];
      case "result":
        return interpretResult(line);
      default:
        return [];
    }
  };
}

/**
 * Runs turns on the local Claude subscription through `claude -p`. `--restricted` alone keeps
 * Edit/Write and the account's MCP connectors, so the tool list is pinned to read-only tools and
 * MCP is disabled: side effects must go through control-plane approvals.
 */
export class ClaudeCliAdapter implements AgentProviderAdapter {
  readonly provider = "claude";
  private readonly options: ResolvedCliOptions;

  constructor(options: CliAdapterOptions = {}) {
    this.options = resolveCliOptions(options, "claude", SETUP_HINT);
  }

  checkHealth(): Promise<ProviderHealthStatus> {
    return checkCliHealth(this.provider, this.options);
  }

  runTurn(request: ProviderTurnRequest): AsyncIterable<ProviderStreamChunk> {
    return streamCliTurn(
      this.options,
      request,
      () => ({
        args: [
          "-p",
          "--output-format",
          "stream-json",
          "--verbose",
          "--include-partial-messages",
          "--no-session-persistence",
          "--restricted",
          "--strict-mcp-config",
          "--tools",
          "Read,Glob,Grep",
          ...modelArguments("--model", request.bot.modelHint)
        ],
        stdin: request.prompt
      }),
      createClaudeInterpreter()
    );
  }
}
