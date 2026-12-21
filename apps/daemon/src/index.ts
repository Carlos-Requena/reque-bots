import { ControlPlane } from "@requena-bots/control-plane";
import { ProviderRegistry } from "@requena-bots/providers";
import { SandboxZoneManager } from "@requena-bots/sandbox";
import type { SandboxDriver } from "@requena-bots/shared";

export { DEFAULT_DAEMON_CONFIG, type DaemonConfig, type TlsCredentials } from "./config.js";
export {
  DockerCliTransport,
  type DockerCliTransportOptions,
  type DockerRunner,
  type OrbStackStarter
} from "./docker-transport.js";
export {
  SandboxEgressProxy,
  type BlockedEgress,
  type SandboxEgressProxyOptions,
  type ZonePolicy
} from "./sandbox-egress-proxy.js";
export type { TailscaleCommandResult, TailscaleRunner } from "./tailscale.js";
export { DaemonScheduler, type DaemonSchedulerOptions } from "./scheduler.js";
export {
  createDaemonServer,
  type DaemonAddress,
  type DaemonServer,
  type DaemonServerOptions
} from "./http-server.js";

export function createDaemonRuntime(sandboxDriver: SandboxDriver): ControlPlane {
  const providers = new ProviderRegistry();
  const sandboxes = new SandboxZoneManager(sandboxDriver);
  return new ControlPlane({ providers, sandboxes });
}
