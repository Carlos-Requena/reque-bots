import type {
  AgentProviderAdapter,
  ProviderHealthStatus,
  SubscriptionProvider
} from "@requena-bots/shared";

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
