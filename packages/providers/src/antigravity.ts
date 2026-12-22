import type {
  AgentProviderAdapter,
  ProviderHealthStatus,
  ProviderStreamChunk,
  ProviderTurnRequest
} from "@requena-bots/shared";
import {
  getCount,
  getObject,
  getString,
  resolveCliOptions,
  type CliAdapterOptions,
  type JsonObject,
  type LineInterpreter,
  type ResolvedCliOptions
} from "./cli-turn.js";

const SETUP_HINT =
  "Install the Antigravity CLI from https://antigravity.google/docs/install, then run 'agy' once to sign in.";

const READ_ONLY_GAP =
  "Antigravity turns are disabled: the 'agy' CLI documents no mode that blocks every write. Its sandbox still lets commands write to the workspace, so changes could bypass control-plane approval. Switch this bot to the claude or codex provider.";

export type AntigravityAdapterOptions = CliAdapterOptions;

/**
 * Creates a pure NDJSON interpreter for the documented Antigravity stream-json protocol.
 * See https://antigravity.google/docs/cli/headless.md
 */
export function createAntigravityInterpreter(): LineInterpreter {
  let hasText = false;

  function interpretStep(step: JsonObject): readonly ProviderStreamChunk[] {
    if (getString(step, "step_type") === "tool") {
      return getString(step, "state") === "ACTIVE"
        ? [{ type: "status", message: `Using ${getString(step, "tool_name") ?? "a tool"}`, isRead: true }]
        : [];
    }
    const text = getString(step, "text_delta") ?? "";
    if (getString(step, "step_type") !== "agent_response" || text.length === 0) {
      return [];
    }
    hasText = true;
    return [{ type: "text_delta", text }];
  }

  function interpretResult(result: JsonObject): readonly ProviderStreamChunk[] {
    const status = getString(result, "status") ?? "UNKNOWN";
    if (status !== "SUCCESS") {
      return [
        {
          type: "error",
          message: getString(result, "error") ?? `Antigravity turn ended with status ${status}.`
        }
      ];
    }
    const usage = getObject(result, "usage");
    const response = getString(result, "response") ?? "";
    return [
      ...(hasText || response.length === 0
        ? []
        : [{ type: "text_delta", text: response } as const]),
      {
        type: "completed",
        estimatedInputTokens: getCount(usage, "input_tokens"),
        estimatedOutputTokens: getCount(usage, "output_tokens")
      }
    ];
  }

  return (line) => {
    switch (getString(line, "event")) {
      case "init":
        return [{ type: "status", message: "Antigravity ready" }];
      case "step_update":
        return interpretStep(getObject(line, "step_update"));
      case "result":
        return interpretResult(getObject(line, "result"));
      default:
        return [];
    }
  };
}

/**
 * Antigravity CLI adapter. Strictly fails closed because the documented `agy` CLI provides no
 * mode that prevents workspace writes outside control-plane approval.
 * See https://antigravity.google/docs/cli/headless.md
 */
export class AntigravityAdapter implements AgentProviderAdapter {
  readonly provider = "antigravity";
  private readonly options: ResolvedCliOptions;

  constructor(options: AntigravityAdapterOptions = {}) {
    this.options = resolveCliOptions(options, "agy", SETUP_HINT);
  }

  async checkHealth(): Promise<ProviderHealthStatus> {
    return {
      provider: this.provider,
      available: false,
      binaryOrSdk: this.options.command,
      detail: `${READ_ONLY_GAP} ${SETUP_HINT}`
    };
  }

  async *runTurn(_request: ProviderTurnRequest): AsyncGenerator<ProviderStreamChunk> {
    yield { type: "error", message: READ_ONLY_GAP };
  }
}
