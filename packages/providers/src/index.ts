import type {
  AgentProviderAdapter,
  ProviderHealthStatus,
  SubscriptionProvider
} from "@requena-bots/shared";
import { AntigravityAdapter } from "./antigravity.js";
import { ClaudeCliAdapter } from "./claude.js";
import type { CliAdapterOptions } from "./cli-turn.js";
import { CodexCliAdapter } from "./codex.js";

export type { CliAdapterOptions } from "./cli-turn.js";
export { AntigravityAdapter, createAntigravityInterpreter, type AntigravityAdapterOptions } from "./antigravity.js";
export { AnthropicApiAdapter, type AnthropicApiAdapterOptions } from "./anthropic-api.js";
export { ClaudeCliAdapter } from "./claude.js";
export { CodexCliAdapter } from "./codex.js";
export { AsyncEventQueue } from "./event-queue.js";
export {
  buildProviderExecutionPlan,
  classifyProviderFailure,
  isRetryableProviderFailure,
  type ProviderFailureContext,
  type ProviderFailureKind,
  type ResolvedProviderTarget
} from "./fallback.js";
export {
  DEFAULT_HTTP_HEALTH_TIMEOUT_MS,
  DEFAULT_HTTP_PROVIDER_TIMEOUT_MS,
  DEFAULT_MAX_PROVIDER_RESPONSE_BYTES,
  MAX_DISCOVERED_MODELS,
  MAX_PROVIDER_ERROR_BODY_BYTES,
  MAX_TOOL_ARGUMENT_BYTES,
  MAX_TOOL_CALLS_PER_REPLY,
  type HttpProviderAdapter,
  type HttpProviderAdapterOptions,
  type HttpProviderHealthResult,
  type HttpProviderRequest,
  type HttpProviderTransport
} from "./http-provider.js";
export { OpenAiCompatibleAdapter } from "./openai-compatible.js";
export {
  buildChildEnvironment,
  NodeProcessRunner,
  ProcessRunError,
  type ProcessEvent,
  type ProcessRunErrorKind,
  type ProcessRunner,
  type ProcessRunRequest
} from "./process-runner.js";

export class ProviderRegistry {
  private readonly adapters = new Map<SubscriptionProvider, AgentProviderAdapter>();

  register(adapter: AgentProviderAdapter): void {
    this.adapters.set(adapter.provider, adapter);
  }

  get(provider: SubscriptionProvider): AgentProviderAdapter {
    const adapter = this.adapters.get(provider);
    if (adapter === undefined) {
      throw new Error(`No local subscription adapter registered for provider: ${provider}`);
    }
    return adapter;
  }

  async checkAllHealth(): Promise<readonly ProviderHealthStatus[]> {
    const checks = Array.from(this.adapters.values(), (adapter) => adapter.checkHealth());
    return Promise.all(checks);
  }
}

/** Registers the Codex, Claude, and Antigravity adapters with shared runner and timeout settings. */
export function createDefaultProviderRegistry(
  options: Omit<CliAdapterOptions, "command"> = {}
): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register(new CodexCliAdapter(options));
  registry.register(new ClaudeCliAdapter(options));
  registry.register(new AntigravityAdapter(options));
  return registry;
}
export {
  createVoiceEngines,
  defaultVoiceConfig,
  readWav,
  VoiceError,
  type VoiceEngineConfig,
  type VoiceEngines,
  type WavInfo
} from "./voice.js";
export {
  assertLoopbackHttpUrl,
  GptSovitsTtsProvider,
  RvcVoiceConverter,
  VoicevoxTtsProvider,
  type RvcVoiceConverterConfig,
  type TtsSynthesisResult,
  type TTSProvider,
  type VoiceConverter
} from "./voice-providers.js";
export { VoiceCharacterRegistry, type ResolvedVoiceCharacter, type VoicePrompt } from "./voice-registry.js";
