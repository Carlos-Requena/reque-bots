import { ControlPlane } from "@requena-bots/control-plane";
import { ProviderRegistry } from "@requena-bots/providers";
import { SandboxZoneManager } from "@requena-bots/sandbox";
import type { SandboxDriver } from "@requena-bots/shared";

export interface DaemonConfig {
  readonly bindHost: "127.0.0.1" | "0.0.0.0";
  readonly port: number;
  readonly allowPrivateNetworkClients: boolean;
}

export const DEFAULT_DAEMON_CONFIG: DaemonConfig = {
  bindHost: "127.0.0.1",
  port: 4781,
  allowPrivateNetworkClients: false
};

export function createDaemonRuntime(sandboxDriver: SandboxDriver): ControlPlane {
  const providers = new ProviderRegistry();
  const sandboxes = new SandboxZoneManager(sandboxDriver);
  return new ControlPlane({ providers, sandboxes });
}
