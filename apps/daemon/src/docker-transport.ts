import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ContainerEnsureOptions,
  ContainerInspection,
  ContainerRuntimeTransport
} from "@requena-bots/sandbox";
import type {
  SandboxExecCommand,
  SandboxExecResult,
  SandboxRuntimeHealth,
  SandboxZoneSpec
} from "@requena-bots/shared";
import type { SandboxEgressProxy } from "./sandbox-egress-proxy.js";

export type DockerRunner = (
  args: readonly string[],
  timeoutMs: number
) => Promise<SandboxExecResult>;

/** Starts OrbStack. It rejects if OrbStack is not installed or does not start in time. */
export type OrbStackStarter = (timeoutMs: number) => Promise<void>;

/** The part of `SandboxEgressProxy` that gives a zone its filtered way out. */
export type ZoneEgressGate = Pick<SandboxEgressProxy, "openZone" | "suspendZone">;

/**
 * `image` needs `node`, `python3`, `sh`, `find`, and `timeout`. `egressProxy` filters the egress of
 * zones with an allowlist, which are refused without it. `autoStartOrbStack` is off by default: with
 * it, waking a zone starts a stopped OrbStack, and `startOrbStack` replaces how.
 */
export interface DockerCliTransportOptions {
  readonly run?: DockerRunner;
  readonly image?: string;
  readonly egressProxy?: ZoneEgressGate;
  readonly autoStartOrbStack?: boolean;
  readonly startOrbStack?: OrbStackStarter;
}

/** Where a zone container finds its filtering proxy, and the isolated network between them. */
export interface ZoneEgressRoute {
  readonly network: string;
  readonly proxyUrl: string;
}

const DEFAULT_IMAGE = "node:22-bookworm";
const SANDBOX_USER = "65534:65534";
const MAX_OUTPUT_BYTES = 1024 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 30_000;
const CREATE_TIMEOUT_MS = 150_000;
const EXEC_GRACE_MS = 5_000;
const KILLED_EXIT_CODE = 137;
const ORBSTACK_START_TIMEOUT_MS = 25_000;
const ORBSTACK_POLL_MS = 250;
const RELAY_ALIAS = "requena-egress";
const RELAY_PORT = 3128;
const RELAY_SCRIPT = `const net=require("node:net");net.createServer({allowHalfOpen:true},(a)=>{const b=net.connect({host:"host.docker.internal",port:Number(process.argv[1]),allowHalfOpen:true});a.on("error",()=>b.destroy());b.on("error",()=>a.destroy());a.on("close",()=>b.destroy());b.on("close",()=>a.destroy());a.pipe(b);b.pipe(a)}).listen(${RELAY_PORT})`;

const NOT_INSTALLED =
  "The Docker CLI is not installed. Install OrbStack (https://orbstack.dev) or Docker Desktop, then wake the zone again.";
const NOT_RUNNING =
  "Docker is not running. Start OrbStack or Docker Desktop, then wake the zone again.";
const CONNECTION_FAILURE_RE =
  /cannot connect to the docker|failed to connect to the docker|is the docker daemon running|error during connect/i;

const DOCKER_ENVIRONMENT_VARS = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"];
const FILTERED_PROXY_VARS = ["HTTP_PROXY", "HTTPS_PROXY"];
const BLANK_PROXY_VARS = ["FTP_PROXY", "ALL_PROXY", "NO_PROXY"];
const MIN_ISOLATED_GATEWAY_ENGINE = 28;
const GATEWAY_MODE_IPV4 = "com.docker.network.bridge.gateway_mode_ipv4";
const GATEWAY_MODE_IPV6 = "com.docker.network.bridge.gateway_mode_ipv6";
const LOCK_FIND_ARGS = [
  ...["find", "/workspace", "-xdev", "("],
  ...["-name", "SingletonLock", "-o", "-name", "SingletonSocket", "-o", "-name", "SingletonCookie"],
  ...["-o", "-path", "*/.git/index.lock", "-o", "-path", "*/.requena/locks/*"],
  ...[")", "!", "-type", "d", "-print", "-delete"]
];

/** Copies only what the Docker CLI needs to find its daemon. Secrets in the host stay there. */
export function dockerEnvironment(
  source: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  return Object.fromEntries(
    DOCKER_ENVIRONMENT_VARS.flatMap((name) => {
      const value = source[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
}

const runDocker: DockerRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      "docker",
      [...args],
      {
        env: dockerEnvironment(process.env),
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        killSignal: "SIGKILL"
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout, stderr, isTruncated: false });
        } else if (typeof error.code === "number") {
          resolve({ exitCode: error.code, stdout, stderr, isTruncated: false });
        } else if (String(error.code) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          resolve({ exitCode: KILLED_EXIT_CODE, stdout, stderr, isTruncated: true });
        } else if (String(error.code) === "ENOENT") {
          reject(new Error(NOT_INSTALLED));
        } else {
          reject(new Error(`'docker ${args[0] ?? ""}' did not finish within ${timeoutMs} ms.`));
        }
      }
    );
  });

const startOrbStack: OrbStackStarter = (timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      "orbctl",
      ["start"],
      { env: dockerEnvironment(process.env), timeout: timeoutMs, killSignal: "SIGKILL" },
      (error) => (error === null ? resolve() : reject(new Error("OrbStack did not start.")))
    );
  });

function proxyEnvironment(proxyUrl: string): readonly string[] {
  const assign = (names: readonly string[], value: string): readonly string[] =>
    names.flatMap((name) => [`${name}=${value}`, `${name.toLowerCase()}=${value}`]);
  return [
    ...assign(FILTERED_PROXY_VARS, proxyUrl),
    ...assign(BLANK_PROXY_VARS, ""),
    ...(proxyUrl.length === 0 ? [] : ["NODE_USE_ENV_PROXY=1"])
  ];
}

function withPolicyLabel(
  options: readonly string[],
  image: string,
  command: readonly string[]
): readonly string[] {
  const digest = createHash("sha256")
    .update(JSON.stringify([options, image, command]))
    .digest("hex");
  return [...options, "--label", `requena.policy=${digest}`, image, ...command];
}

/**
 * Creation arguments for one hardened zone container: no network, read-only root, no capabilities,
 * no privilege escalation, an unprivileged user, and private in-memory workspaces. Nothing of the
 * host is mounted, and the blank proxy variables stop the Docker CLI from copying the proxy
 * settings of the host, which can hold credentials, into the container.
 *
 * A zone with an allowlist needs an `egress` route. Its only network is then the isolated one of
 * that route, and its proxy variables point to the filtering proxy with the token of the zone.
 */
export function zoneContainerArguments(
  spec: SandboxZoneSpec,
  containerName: string,
  image: string,
  egress?: ZoneEgressRoute
): readonly string[] {
  if (spec.networkPolicy !== "deny_all" && egress === undefined) {
    throw new Error(
      `'allowlist_only' is not enforceable here: Docker alone cannot restrict egress to ${spec.allowedHosts.join(", ") || "an allowlist"}, and no filtering proxy is attached. The zone fails closed and stays stopped. Set networkPolicy to 'deny_all' to run it without any network.`
    );
  }
  const route = spec.networkPolicy === "deny_all" ? undefined : egress;
  const options = [
    ...["--name", containerName, "--hostname", "sandbox"],
    ...["--label", "requena.managed=true", "--label", `requena.zone=${spec.zoneId}`],
    ...[`--network=${route?.network ?? "none"}`, "--read-only", "--cap-drop=ALL"],
    ...["--security-opt=no-new-privileges"],
    ...[`--user=${SANDBOX_USER}`, "--init", "--ipc=private", "--restart=no"],
    ...["--pids-limit=256", "--memory=512m", "--memory-swap=512m", "--cpus=1"],
    ...["--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777"],
    ...["--tmpfs", "/workspace:rw,nosuid,nodev,size=256m,mode=0700,uid=65534,gid=65534"],
    ...["--workdir", "/workspace"],
    ...proxyEnvironment(route?.proxyUrl ?? "").flatMap((entry) => ["--env", entry])
  ];
  return withPolicyLabel(options, image, ["sleep", "infinity"]);
}

/**
 * Creation arguments for the relay of one zone, the only container that reaches both the isolated
 * network and the host. It copies bytes to the filtering proxy and cannot be told to go elsewhere.
 */
export function zoneRelayArguments(
  zoneId: string,
  relayName: string,
  image: string,
  proxyPort: number
): readonly string[] {
  const options = [
    ...["--name", relayName, "--hostname", "relay"],
    ...["--label", "requena.managed=true", "--label", `requena.relay=${zoneId}`],
    ...["--network=bridge", "--add-host=host.docker.internal:host-gateway"],
    ...["--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges"],
    ...[`--user=${SANDBOX_USER}`, "--init", "--ipc=private", "--restart=no"],
    ...["--pids-limit=64", "--memory=128m", "--memory-swap=128m", "--cpus=1"],
    ...proxyEnvironment("").flatMap((entry) => ["--env", entry])
  ];
  return withPolicyLabel(options, image, ["node", "-e", RELAY_SCRIPT, String(proxyPort)]);
}

/**
 * Creation arguments for the network of one filtered zone. `--internal` alone still gives the host an
 * address on the bridge, through which a container reaches every host service that listens on all
 * interfaces. The isolated gateway mode leaves the host without any address there.
 */
export function zoneNetworkArguments(name: string): readonly string[] {
  return [
    ...["network", "create", "--internal"],
    ...["-o", `${GATEWAY_MODE_IPV4}=isolated`, "-o", `${GATEWAY_MODE_IPV6}=isolated`],
    ...["--label", "requena.managed=true", name]
  ];
}

function relayNameFor(containerName: string): string {
  return `${containerName}-relay`;
}

function networkNameFor(containerName: string): string {
  return `${containerName}-net`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Readonly<Record<string, unknown>> | undefined, key: string): string {
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

function readRecord(
  record: Readonly<Record<string, unknown>> | undefined,
  key: string
): Readonly<Record<string, unknown>> | undefined {
  const value = record?.[key];
  return isRecord(value) ? value : undefined;
}

function parseDockerJson(raw: string, kind: "container" | "network"): Readonly<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    throw new Error(`Docker returned malformed ${kind} inspection JSON.`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`Docker returned unexpected ${kind} inspection output.`);
  }
  return parsed;
}

function policyDigest(args: readonly string[]): string {
  const prefix = "requena.policy=";
  return args.find((argument) => argument.startsWith(prefix))?.slice(prefix.length) ?? "";
}

function notIsolated(name: string): Error {
  return new Error(
    `The Docker network '${name}' is not an isolated network of Requena_Bots. Remove it, then wake the zone again.`
  );
}

interface NetworkInspection {
  readonly isManaged: boolean;
  readonly isInternal: boolean;
  readonly isIsolated: boolean;
}

interface ExistingContainer {
  readonly id: string;
  readonly status: string;
  readonly isManaged: boolean;
  readonly policy: string;
  readonly networks: readonly string[];
}

/**
 * Runs zones as local Docker or OrbStack containers through the `docker` CLI. Hibernating pauses
 * the container, so its processes and in-memory workspace survive until it wakes. A container is
 * replaced, and its workspace lost, when its policy or hardening changes.
 *
 * A zone with an egress allowlist runs on a Docker `--internal` network of its own, which has no
 * route to the host, the LAN, or the internet, and no outside DNS. The only other member is a relay
 * that leads to the filtering proxy on the host, because an internal network cannot reach the host
 * by itself. The host has no address on that network either, which needs Docker Engine 28 or later.
 * The transport checks on every wake that the network is internal and isolated from the host, and that
 * the zone has no other one, and refuses the zone otherwise, or if no proxy is attached. It replaces a
 * network of its own that an earlier version made without the isolated mode. The token and the port
 * of the proxy change with every daemon start, so such a zone gets a new container then.
 */
export class DockerCliTransport implements ContainerRuntimeTransport {
  private readonly run: DockerRunner;
  private readonly image: string;
  private readonly egressProxy: ZoneEgressGate | undefined;
  private readonly startOrbStack: OrbStackStarter | undefined;
  private readonly egressZones = new Map<
    string,
    { readonly zoneId: string; readonly relayId: string }
  >();
  private starting: Promise<void> | undefined;

  constructor(options: DockerCliTransportOptions = {}) {
    this.run = options.run ?? runDocker;
    this.image = options.image ?? DEFAULT_IMAGE;
    this.egressProxy = options.egressProxy;
    this.startOrbStack =
      options.autoStartOrbStack === true ? (options.startOrbStack ?? startOrbStack) : undefined;
  }

  async probeRuntime(): Promise<SandboxRuntimeHealth> {
    try {
      const output = await this.docker(
        ["info", "--format", "{{.ServerVersion}}|{{.OperatingSystem}}"],
        PROBE_TIMEOUT_MS
      );
      const [version = "", system = ""] = output.trim().split("|");
      if (version.length === 0) {
        return { available: false, runtime: "unknown", detail: NOT_RUNNING };
      }
      const runtime = /orbstack/i.test(system) ? "orbstack" : "docker";
      return { available: true, runtime, version, detail: `${system} is running.` };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { available: false, runtime: "unknown", detail };
    }
  }

  async ensureContainer(
    spec: SandboxZoneSpec,
    { containerName }: ContainerEnsureOptions
  ): Promise<{ readonly containerId: string }> {
    const { egressProxy } = this;
    if (spec.networkPolicy !== "deny_all" && egressProxy !== undefined) {
      await this.ensureRuntime();
      return { containerId: await this.ensureFilteredZone(spec, containerName, egressProxy) };
    }
    const args = zoneContainerArguments(spec, containerName, this.image);
    await this.ensureRuntime();
    const { id } = await this.ensure(containerName, args);
    const inspected = await this.find(id);
    if (inspected?.status !== "running") {
      throw new Error("The zone container stopped before validation finished.");
    }
    if (inspected.networks.some((name) => name !== "none")) {
      await this.docker(["rm", "--force", "--volumes", id]);
      throw new Error("The zone container was attached to another network, so it was removed.");
    }
    if (egressProxy !== undefined) {
      await this.removeEgressRoute(containerName);
    }
    return { containerId: id };
  }

  private async removeEgressRoute(containerName: string): Promise<void> {
    const relay = await this.find(relayNameFor(containerName));
    if (relay?.isManaged === true) {
      await this.docker(["rm", "--force", "--volumes", relay.id]);
      await this.docker(["network", "rm", networkNameFor(containerName)]);
    }
  }

  private async ensureFilteredZone(
    spec: SandboxZoneSpec,
    containerName: string,
    egressProxy: ZoneEgressGate
  ): Promise<string> {
    const network = networkNameFor(containerName);
    const { username, token, port } = await egressProxy.openZone(spec.zoneId, spec.allowedHosts);
    try {
      await this.ensureIsolatedNetwork(containerName);
      const relayId = await this.ensureRelay(spec.zoneId, containerName, port);
      const args = zoneContainerArguments(spec, containerName, this.image, {
        network,
        proxyUrl: `http://${username}:${token}@${RELAY_ALIAS}:${RELAY_PORT}`
      });
      const { id } = await this.ensure(containerName, args);
      const inspected = await this.find(id);
      if (inspected?.status !== "running") {
        throw new Error("The zone container stopped before validation finished.");
      }
      if (inspected.networks.length !== 1 || inspected.networks[0] !== network) {
        await this.docker(["rm", "--force", "--volumes", id]);
        throw new Error("The zone container was attached to another network, so it was removed.");
      }
      this.egressZones.set(id, { zoneId: spec.zoneId, relayId });
      return id;
    } catch (error) {
      egressProxy.suspendZone(spec.zoneId);
      throw error;
    }
  }

  private async ensureIsolatedNetwork(containerName: string): Promise<void> {
    await this.assertIsolatedGatewaySupport();
    const name = networkNameFor(containerName);
    const current = await this.inspectNetwork(name);
    if (current?.isIsolated === true) {
      return;
    }
    if (current !== undefined) {
      if (!current.isManaged || !current.isInternal) {
        await this.removeManaged(containerName);
        await this.removeManaged(relayNameFor(containerName));
        throw notIsolated(name);
      }
      await this.removeManaged(containerName);
      await this.removeManaged(relayNameFor(containerName));
      await this.docker(["network", "rm", name]);
    }
    await this.docker(zoneNetworkArguments(name));
    if ((await this.inspectNetwork(name))?.isIsolated !== true) {
      throw notIsolated(name);
    }
  }

  private async assertIsolatedGatewaySupport(): Promise<void> {
    const { available, version, detail } = await this.probeRuntime();
    if (!available) {
      throw new Error(detail);
    }
    if (!(Number.parseInt(version ?? "", 10) >= MIN_ISOLATED_GATEWAY_ENGINE)) {
      throw new Error(
        `'allowlist_only' needs Docker Engine ${MIN_ISOLATED_GATEWAY_ENGINE} or later, which can isolate a network from the host. This one is ${version ?? "unknown"}. The zone fails closed and stays stopped.`
      );
    }
  }

  private async inspectNetwork(name: string): Promise<NetworkInspection | undefined> {
    const args = ["network", "inspect", "--format", "{{json .}}", name];
    const result = await this.run(args, COMMAND_TIMEOUT_MS);
    if (result.exitCode !== 0 && /no such network|not found/i.test(result.stderr)) {
      return undefined;
    }
    const parsed = parseDockerJson(this.expectSuccess(args, result), "network");
    const isInternal = parsed.Internal === true;
    const isManaged = readString(readRecord(parsed, "Labels"), "requena.managed") === "true";
    const options = readRecord(parsed, "Options");
    const gatewayIpv4 = readString(options, GATEWAY_MODE_IPV4);
    const hasIpv6 = parsed.EnableIPv6 === true;
    const gatewayIpv6 = readString(options, GATEWAY_MODE_IPV6);
    return {
      isManaged,
      isInternal,
      isIsolated:
        isManaged &&
        isInternal &&
        gatewayIpv4 === "isolated" &&
        (!hasIpv6 || gatewayIpv6 === "isolated")
    };
  }

  private async removeManaged(containerName: string): Promise<void> {
    const container = await this.find(containerName);
    if (container?.isManaged === true) {
      await this.docker(["rm", "--force", "--volumes", container.id]);
    }
  }

  private async ensureRelay(
    zoneId: string,
    containerName: string,
    proxyPort: number
  ): Promise<string> {
    const relayName = relayNameFor(containerName);
    const network = networkNameFor(containerName);
    const args = zoneRelayArguments(zoneId, relayName, this.image, proxyPort);
    const { id } = await this.ensure(relayName, args);
    const networks = (await this.find(id))?.networks ?? [];
    if (!networks.includes(network)) {
      await this.docker(["network", "connect", "--alias", RELAY_ALIAS, network, id]);
    }
    return id;
  }

  private async ensure(
    containerName: string,
    args: readonly string[]
  ): Promise<{ readonly id: string }> {
    const existing = await this.find(containerName);
    if (existing !== undefined) {
      if (!existing.isManaged) {
        throw new Error(
          `A container named '${containerName}' already exists and was not created by Requena_Bots. Rename or remove it.`
        );
      }
      if (existing.policy === policyDigest(args) && (await this.resume(existing))) {
        return { id: existing.id };
      }
      await this.docker(["rm", "--force", "--volumes", existing.id]);
    }
    const output = await this.docker(["run", "--detach", ...args], CREATE_TIMEOUT_MS);
    const id = output.trim().split("\n").at(-1) ?? "";
    if (!/^[0-9a-f]{12,64}$/.test(id)) {
      throw new Error("Docker did not return a container id.");
    }
    return { id };
  }

  private async ensureRuntime(): Promise<void> {
    const { startOrbStack: start } = this;
    if (start === undefined) {
      return;
    }
    const health = await this.probeRuntime();
    if (health.available) {
      return;
    }
    if (health.detail !== NOT_RUNNING) {
      throw new Error(health.detail);
    }
    this.starting ??= this.startRuntime(start).finally(() => {
      this.starting = undefined;
    });
    await this.starting;
  }

  private async startRuntime(start: OrbStackStarter): Promise<void> {
    const deadline = performance.now() + ORBSTACK_START_TIMEOUT_MS;
    try {
      await start(ORBSTACK_START_TIMEOUT_MS);
    } catch {
      throw new Error(NOT_RUNNING);
    }
    while (!(await this.probeRuntime()).available) {
      if (performance.now() >= deadline) {
        throw new Error(NOT_RUNNING);
      }
      await delay(ORBSTACK_POLL_MS);
    }
  }

  async execInContainer(
    containerId: string,
    command: SandboxExecCommand
  ): Promise<SandboxExecResult> {
    const result = await this.run(
      [
        ...["exec", `--user=${SANDBOX_USER}`, "--workdir", "/workspace", containerId],
        ...["timeout", "-s", "KILL", String(command.timeoutSeconds), ...command.argv]
      ],
      command.timeoutSeconds * 1000 + EXEC_GRACE_MS
    );
    if (result.exitCode !== 0 && CONNECTION_FAILURE_RE.test(result.stderr)) {
      throw new Error(NOT_RUNNING);
    }
    return result;
  }

  async hibernateContainer(containerId: string): Promise<void> {
    const egress = this.egressZones.get(containerId);
    if (egress !== undefined) {
      this.egressZones.delete(containerId);
      this.egressProxy?.suspendZone(egress.zoneId);
    }
    await this.pause(containerId);
    if (egress !== undefined) {
      await this.pause(egress.relayId);
    }
  }

  private async pause(containerId: string): Promise<void> {
    const { status } = await this.inspectContainer(containerId);
    if (status === "running") {
      await this.docker(["pause", containerId]);
    }
  }

  async inspectContainer(containerId: string): Promise<ContainerInspection> {
    const container = await this.find(containerId);
    switch (container?.status) {
      case undefined:
        return { status: "missing" };
      case "running":
        return { status: "running" };
      case "paused":
        return { status: "hibernated" };
      default:
        return { status: "stopped" };
    }
  }

  async clearZoneLocks(containerId: string): Promise<number> {
    const output = await this.docker([
      ...["exec", `--user=${SANDBOX_USER}`, containerId],
      ...LOCK_FIND_ARGS
    ]);
    return output.split("\n").filter((line) => line.length > 0).length;
  }

  private async resume(container: ExistingContainer): Promise<boolean> {
    switch (container.status) {
      case "running":
        return true;
      case "paused":
        await this.docker(["unpause", container.id]);
        return true;
      case "created":
      case "exited":
        await this.docker(["start", container.id]);
        return true;
      default:
        return false;
    }
  }

  private async find(nameOrId: string): Promise<ExistingContainer | undefined> {
    const args = ["container", "inspect", "--format", "{{json .}}", nameOrId];
    const result = await this.run(args, COMMAND_TIMEOUT_MS);
    if (result.exitCode !== 0 && /no such container/i.test(result.stderr)) {
      return undefined;
    }
    const parsed = parseDockerJson(this.expectSuccess(args, result), "container");
    const id = readString(parsed, "Id");
    const status = readString(readRecord(parsed, "State"), "Status");
    const labels = readRecord(readRecord(parsed, "Config"), "Labels");
    const networksRecord = readRecord(readRecord(parsed, "NetworkSettings"), "Networks");
    if (networksRecord === undefined) {
      throw new Error("Docker container inspection omitted NetworkSettings.Networks.");
    }
    return {
      id,
      status,
      isManaged: readString(labels, "requena.managed") === "true",
      policy: readString(labels, "requena.policy"),
      networks: Object.keys(networksRecord)
    };
  }

  private async docker(args: readonly string[], timeoutMs = COMMAND_TIMEOUT_MS): Promise<string> {
    return this.expectSuccess(args, await this.run(args, timeoutMs));
  }

  private expectSuccess(args: readonly string[], result: SandboxExecResult): string {
    if (result.exitCode === 0) {
      return result.stdout;
    }
    throw new Error(
      CONNECTION_FAILURE_RE.test(result.stderr)
        ? NOT_RUNNING
        : `'docker ${args[0] ?? ""}' failed: ${result.stderr.trim().slice(0, 500)}`
    );
  }
}
