import { cachedSnapshot, readCodexSubscription } from "./subscription.js";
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
  "Install the Codex CLI (npm install -g @openai/codex), then run 'codex login'.";

const ITEM_STATUS: Readonly<Record<string, string>> = {
  command_execution: "Running a read-only command",
  mcp_tool_call: "Using a tool",
  web_search: "Searching the web"
};

function createCodexInterpreter(): LineInterpreter {
  let lastWarning = "";
  let hasText = false;

  function interpretItem(eventType: string, item: JsonObject): readonly ProviderStreamChunk[] {
    const itemType = getString(item, "type") ?? "";
    if (eventType === "item.started") {
      const message = ITEM_STATUS[itemType];
      return message === undefined ? [] : [{ type: "status", message, isRead: true }];
    }
    if (itemType === "error") {
      return [{ type: "status", message: getString(item, "message") ?? "Codex warning" }];
    }
    const text = itemType === "agent_message" ? (getString(item, "text") ?? "") : "";
    if (text.length === 0) {
      return [];
    }
    if (getString(item, "phase") === "commentary") {
      return [{ type: "status", message: text }];
    }
    const separator = hasText ? "\n\n" : "";
    hasText = true;
    return [{ type: "text_delta", text: separator + text }];
  }

  return (line) => {
    const eventType = getString(line, "type") ?? "";
    switch (eventType) {
      case "item.started":
      case "item.completed":
        return interpretItem(eventType, getObject(line, "item"));
      case "error":
        lastWarning = getString(line, "message") ?? "Codex reported an unknown error.";
        return [{ type: "status", message: lastWarning }];
      case "turn.failed": {
        const message = getString(getObject(line, "error"), "message") ?? lastWarning;
        return [{ type: "error", message: message.length === 0 ? "Codex turn failed." : message }];
      }
      case "turn.completed": {
        const usage = getObject(line, "usage");
        return [
          {
            type: "completed",
            estimatedInputTokens: getCount(usage, "input_tokens"),
            estimatedOutputTokens: getCount(usage, "output_tokens")
          }
        ];
      }
      default:
        return [];
    }
  };
}

/**
 * Runs turns on the local ChatGPT subscription through `codex exec`. The user's `config.toml` is
 * ignored because MCP servers declared there run outside the read-only sandbox. Codex searches by default, so
 * every turn states its mode. `webSearch` pins the cached index, because live search can also open an address that a hostile message chose.
 */
export class CodexCliAdapter implements AgentProviderAdapter {
  readonly provider = "codex";
  private readonly options: ResolvedCliOptions;

  readonly subscription = cachedSnapshot(() => readCodexSubscription(this.options));

  constructor(options: CliAdapterOptions = {}) {
    this.options = resolveCliOptions(options, "codex", SETUP_HINT);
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
          "exec",
          "--json",
          "--skip-git-repo-check",
          "--ephemeral",
          "--ignore-user-config",
          "--sandbox",
          "read-only",
          ...modelArguments("-m", request.bot.modelHint),
          "-c",
          `web_search="${request.webSearch ? "cached" : "disabled"}"`,
          ...(request.effort ? ["-c", "model_reasoning_effort=" + request.effort] : []),
          ...(request.workingDirectory === undefined ? [] : ["-C", request.workingDirectory]),
          "-"
        ],
        stdin: request.prompt
      }),
      createCodexInterpreter()
    );
  }
}
