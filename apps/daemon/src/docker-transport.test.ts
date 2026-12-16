import { asSecurityZoneId, type SandboxExecResult, type SandboxZoneSpec } from "@requena-bots/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { DockerCliTransport, zoneRelayArguments, type ZoneEgressGate } from "./docker-transport.js";

interface FakeNetwork {
  readonly internal: boolean;
  readonly managed: boolean;
  readonly gatewayIpv4?: string;
  readonly hasIpv6?: boolean;
  readonly gatewayIpv6?: string;
}

const IPV4_MODE = "com.docker.network.bridge.gateway_mode_ipv4";
const IPV6_MODE = "com.docker.network.bridge.gateway_mode_ipv6";
const ISOLATED: FakeNetwork = { internal: true, managed: true, gatewayIpv4: "isolated" };

const OPS = asSecurityZoneId("zone-ops");
const NAME = "requena-zone-zone-ops";
const NETWORK = `${NAME}-net`;
const RELAY = `${NAME}-relay`;
const TOKEN = "a".repeat(64);
const STOPPED =
  "failed to connect to the docker API at unix:///var/run/docker.sock; check if the daemon is running";
const DENY_ALL: SandboxZoneSpec = {
  zoneId: OPS,
  label: "Ops",
  networkPolicy: "deny_all",
  allowedHosts: [],
  idleHibernateSeconds: 60
};
const FILTERED: SandboxZoneSpec = {
  ...DENY_ALL,
  networkPolicy: "allowlist_only",
  allowedHosts: ["api.github.com"]
};

interface FakeContainer {
  readonly id: string;
  readonly name: string;
  readonly args: readonly string[];
  readonly networks: string[];
  status: string;
}

class FakeEngine {
  readonly commands: (readonly string[])[] = [];
  readonly containers: FakeContainer[] = [];
  readonly networks = new Map<string, FakeNetwork>();
  version = "29.8.2";
  createsIsolated = true;
  isRunning = true;
  extraNetwork: string | undefined;
  private nextId = 0;

  readonly run = async (args: readonly string[]): Promise<SandboxExecResult> => {
    this.commands.push(args);
    const result = this.isRunning ? this.answer(args) : { exitCode: 1, stderr: STOPPED };
    return { exitCode: 0, stdout: "", stderr: "", isTruncated: false, ...result };
  };

  named(name: string): FakeContainer {
    const container = this.find(name);
    if (container === undefined) {
      throw new Error(`No container ${name}`);
    }
    return container;
  }

  count(...prefix: readonly string[]): number {
    return this.commands.filter((args) => prefix.every((part, index) => args[index] === part))
      .length;
  }

  private find(nameOrId: string | undefined): FakeContainer | undefined {
    return this.containers.find(({ id, name }) => id === nameOrId || name === nameOrId);
  }

  private answer(args: readonly string[]): Partial<SandboxExecResult> {
    const last = args.at(-1) ?? "";
    const target = this.find(last);
    switch (args.slice(0, 2).join(" ")) {
      case "info --format":
        return { stdout: `${this.version}|OrbStack\n` };
      case "container inspect": {
        if (target === undefined) {
          return { exitCode: 1, stderr: "Error: No such container: x" };
        }
        const policy = target.args.find((argument) => argument.startsWith("requena.policy="));
        return {
          stdout: `${JSON.stringify({
            Id: target.id,
            State: { Status: target.status },
            Config: {
              Labels: {
                "requena.managed": "true",
                "requena.policy": policy?.split("=")[1] ?? ""
              }
            },
            NetworkSettings: {
              Networks: Object.fromEntries(target.networks.map((name) => [name, {}]))
            }
          })}\n`
        };
      }
      case "network inspect": {
        const network = this.networks.get(last);
        return network === undefined
          ? { exitCode: 1, stderr: `Error response from daemon: network ${last} not found` }
          : {
              stdout: `${JSON.stringify({
                Internal: network.internal,
                EnableIPv6: network.hasIpv6 ?? false,
                Labels: network.managed ? { "requena.managed": "true" } : {},
                Options: {
                  ...(network.gatewayIpv4 === undefined ? {} : { [IPV4_MODE]: network.gatewayIpv4 }),
                  ...(network.gatewayIpv6 === undefined ? {} : { [IPV6_MODE]: network.gatewayIpv6 })
                }
              })}\n`
            };
      }
      case "network create":
        this.networks.set(last, {
          internal: args.includes("--internal"),
          managed: args.includes("requena.managed=true"),
          ...(this.createsIsolated && args.includes(`${IPV4_MODE}=isolated`)
            ? { gatewayIpv4: "isolated" }
            : {})
        });
        return {};
      case "network connect":
        target?.networks.push(args.at(-2) ?? "");
        return {};
      case "network rm":
        this.networks.delete(last);
        return {};
      case "run --detach": {
        this.nextId += 1;
        const id = this.nextId.toString(16).padStart(64, "a");
        const network = args.find((argument) => argument.startsWith("--network="))?.split("=")[1];
        this.containers.push({
          id,
          name: args[args.indexOf("--name") + 1] ?? "",
          args,
          networks: [network ?? "bridge", ...(this.extraNetwork === undefined ? [] : [this.extraNetwork])],
          status: "running"
        });
        return { stdout: `${id}\n` };
      }
      case "rm --force":
        this.containers.splice(this.containers.findIndex(({ id }) => id === target?.id), 1);
        return {};
      default:
        if (target !== undefined && (args[0] === "pause" || args[0] === "unpause")) {
          target.status = args[0] === "pause" ? "paused" : "running";
          return {};
        }
        throw new Error(`Unexpected docker command: ${args.join(" ")}`);
    }
  }
}

let engine: FakeEngine;
let gateCalls: string[] = [];
const gate: ZoneEgressGate = {
  async openZone(zoneId, allowedHosts) {
    gateCalls.push(`open:${zoneId}:${allowedHosts.join(",")}`);
    return { username: "zone", token: TOKEN, port: 45_000 };
  },
  suspendZone(zoneId) {
    gateCalls.push(`suspend:${zoneId}`);
  }
};

beforeEach(() => {
  engine = new FakeEngine();
  gateCalls = [];
});

describe("OrbStack auto-start", () => {
  it("starts a stopped runtime once, waits for it, and wakes every waiting zone", async () => {
    engine.isRunning = false;
    const starts: number[] = [];
    const transport = new DockerCliTransport({
      run: engine.run,
      autoStartOrbStack: true,
      async startOrbStack(timeoutMs) {
        starts.push(timeoutMs);
        setTimeout(() => {
          engine.isRunning = true;
        }, 20);
      }
    });
    const other = { ...DENY_ALL, zoneId: asSecurityZoneId("zone-copy") };
    const woken = await Promise.all([
      transport.ensureContainer(DENY_ALL, { containerName: NAME }),
      transport.ensureContainer(other, { containerName: "requena-zone-zone-copy" })
    ]);
    expect(new Set(woken.map(({ containerId }) => containerId)).size).toBe(2);
    expect(starts).toEqual([25_000]);
    expect(engine.count("info")).toBeGreaterThanOrEqual(4);
    await transport.ensureContainer(DENY_ALL, { containerName: NAME });
    expect(starts).toHaveLength(1);
  });

  it("fails closed when OrbStack does not start, and tries again on the next wake", async () => {
    engine.isRunning = false;
    let attempts = 0;
    const transport = new DockerCliTransport({
      run: engine.run,
      autoStartOrbStack: true,
      async startOrbStack() {
        attempts += 1;
        throw new Error("spawn orbctl ENOENT /Users/owner");
      }
    });
    for (let expected = 1; expected <= 2; expected += 1) {
      await expect(
        transport.ensureContainer(DENY_ALL, { containerName: NAME })
      ).rejects.toThrow(/^Docker is not running\. Start OrbStack or Docker Desktop/);
      expect(attempts).toBe(expected);
    }
    expect(engine.count("run")).toBe(0);
  });

  it("never starts anything by default, for a health probe, or without a Docker CLI", async () => {
    engine.isRunning = false;
    let attempts = 0;
    const startOrbStack = async (): Promise<void> => {
      attempts += 1;
    };
    const byDefault = new DockerCliTransport({ run: engine.run, startOrbStack });
    await expect(
      byDefault.ensureContainer(DENY_ALL, { containerName: NAME })
    ).rejects.toThrow("Docker is not running");
    const automatic = new DockerCliTransport({
      run: engine.run,
      startOrbStack,
      autoStartOrbStack: true
    });
    expect(await automatic.probeRuntime()).toMatchObject({ available: false });
    const missing = new DockerCliTransport({
      run: async () => {
        throw new Error("The Docker CLI is not installed.");
      },
      startOrbStack,
      autoStartOrbStack: true
    });
    await expect(missing.ensureContainer(DENY_ALL, { containerName: NAME })).rejects.toThrow(
      "not installed"
    );
    expect(attempts).toBe(0);
  });
});

describe("zones with an egress allowlist", () => {
  const wake = (transport: DockerCliTransport, spec = FILTERED) =>
    transport.ensureContainer(spec, { containerName: NAME });

  it("puts the zone on an internal network of its own, with only the relay beside it", async () => {
    const transport = new DockerCliTransport({ run: engine.run, egressProxy: gate });
    const { containerId } = await wake(transport);
    expect(gateCalls).toEqual(["open:zone-ops:api.github.com"]);
    expect(engine.networks.get(NETWORK)).toEqual(ISOLATED);
    expect(engine.commands.filter(([, verb]) => verb === "create")).toEqual([
      [
        ...["network", "create", "--internal"],
        ...["-o", `${IPV4_MODE}=isolated`, "-o", `${IPV6_MODE}=isolated`],
        ...["--label", "requena.managed=true", NETWORK]
      ]
    ]);

    const zone = engine.named(NAME);
    expect(zone.id).toBe(containerId);
    expect(zone.networks).toEqual([NETWORK]);
    expect(zone.args).toContain(`--network=${NETWORK}`);
    expect(zone.args.join(" ")).not.toMatch(/--add-host|--volume|--mount|--privileged|--env-file/);
    const environment = zone.args.filter((_, index) => zone.args[index - 1] === "--env");
    const proxyUrl = `http://zone:${TOKEN}@requena-egress:3128`;
    expect(environment.toSorted()).toEqual(
      [
        ...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].map(
          (name) => `${name}=${proxyUrl}`
        ),
        ...["FTP_PROXY", "ALL_PROXY", "NO_PROXY", "ftp_proxy", "all_proxy", "no_proxy"].map(
          (name) => `${name}=`
        ),
        "NODE_USE_ENV_PROXY=1"
      ].toSorted()
    );

    const relay = engine.named(RELAY);
    expect(relay.networks).toEqual(["bridge", NETWORK]);
    expect(relay.args).toContain("--cap-drop=ALL");
    expect(relay.args.at(-1)).toBe("45000");
    expect(JSON.stringify(relay.args)).not.toContain(TOKEN);
    expect(engine.count("network", "connect", "--alias", "requena-egress")).toBe(1);

    await transport.hibernateContainer(containerId);
    expect(gateCalls.at(-1)).toBe("suspend:zone-ops");
    expect(engine.containers.map(({ status }) => status)).toEqual(["paused", "paused"]);
    expect((await wake(transport)).containerId).toBe(containerId);
    expect(engine.count("run")).toBe(2);
    expect(engine.containers.map(({ status }) => status)).toEqual(["running", "running"]);
  });

  it("removes the relay and the network once the zone is denied all egress", async () => {
    const transport = new DockerCliTransport({ run: engine.run, egressProxy: gate });
    await wake(transport);
    await wake(transport, DENY_ALL);
    expect(engine.containers.map(({ name, networks }) => [name, networks])).toEqual([
      [NAME, ["none"]]
    ]);
    expect(engine.networks.size).toBe(0);
  });

  it("fails closed without a proxy, on a network that is not isolated, or with a second one", async () => {
    await expect(wake(new DockerCliTransport({ run: engine.run }))).rejects.toThrow(
      "no filtering proxy is attached"
    );
    const transport = new DockerCliTransport({ run: engine.run, egressProxy: gate });
    for (const network of [
      { ...ISOLATED, internal: false },
      { ...ISOLATED, managed: false },
      { internal: true, managed: false }
    ]) {
      engine.networks.set(NETWORK, network);
      await expect(wake(transport)).rejects.toThrow("not an isolated network");
    }
    expect(engine.containers).toEqual([]);

    engine.networks.clear();
    for (const extra of ["bridge", "none|bridge", "none evil", "evil,net"]) {
      engine.extraNetwork = extra;
      await expect(wake(transport), extra).rejects.toThrow("attached to another network");
      expect(engine.containers.map(({ name }) => name)).toEqual([RELAY]);
      expect(gateCalls.at(-1)).toBe("suspend:zone-ops");
      await expect(wake(transport, DENY_ALL), extra).rejects.toThrow("attached to another network");
      expect(engine.containers.find(({ name }) => name === NAME)).toBeUndefined();
    }
    engine.extraNetwork = undefined;
  });

  it("fails closed if a container disappears or stops before post-wake network validation", async () => {
    const flakyRun = async (args: readonly string[]): Promise<SandboxExecResult> => {
      const result = await engine.run(args);
      if (args[0] === "run") {
        engine.containers.length = 0;
      }
      return result;
    };
    const transport = new DockerCliTransport({ run: flakyRun, egressProxy: gate });
    await expect(wake(transport, DENY_ALL)).rejects.toThrow("stopped before validation finished");
    await expect(wake(transport, FILTERED)).rejects.toThrow("stopped before validation finished");
    expect(gateCalls.at(-1)).toBe("suspend:zone-ops");
  });

  it.each<[string, Partial<FakeNetwork>]>([
    ["no gateway mode", { gatewayIpv4: "" }],
    ["a NAT gateway", { gatewayIpv4: "nat" }],
    ["a routed gateway", { gatewayIpv4: "routed" }],
    ["a host address over IPv6", { hasIpv6: true, gatewayIpv6: "nat" }]
  ])("replaces its own network that has %s, with the containers on it", async (_name, flaws) => {
    const transport = new DockerCliTransport({ run: engine.run, egressProxy: gate });
    const { containerId } = await wake(transport);
    engine.networks.set(NETWORK, { ...ISOLATED, ...flaws });
    const next = await wake(transport);
    expect(next.containerId).not.toBe(containerId);
    expect(engine.networks.get(NETWORK)).toEqual(ISOLATED);
    expect(engine.count("network", "rm")).toBe(1);
    expect(engine.containers.map(({ name }) => name).toSorted()).toEqual([NAME, RELAY]);
    expect((await wake(transport)).containerId).toBe(next.containerId);
  });

  it("accepts IPv6 only with an isolated gateway of its own", async () => {
    engine.networks.set(NETWORK, { ...ISOLATED, hasIpv6: true, gatewayIpv6: "isolated" });
    await wake(new DockerCliTransport({ run: engine.run, egressProxy: gate }));
    expect(engine.count("network", "create")).toBe(0);
  });

  it("fails closed when the runtime cannot isolate the gateway", async () => {
    const transport = new DockerCliTransport({ run: engine.run, egressProxy: gate });
    engine.createsIsolated = false;
    await expect(wake(transport)).rejects.toThrow("not an isolated network");
    expect(engine.containers).toEqual([]);
    engine.networks.clear();
    engine.createsIsolated = true;
    for (const version of ["27.5.1", "20.10.24", "dev"]) {
      engine.version = version;
      await expect(wake(transport), version).rejects.toThrow("needs Docker Engine 28 or later");
    }
    expect([engine.containers, engine.networks.size]).toEqual([[], 0]);
    expect(gateCalls.at(-1)).toBe("suspend:zone-ops");
    engine.version = "28.0.0";
    await wake(transport);
  });

  it("replaces the relay when the port of the proxy changes", () => {
    const policy = (port: number) =>
      zoneRelayArguments("zone-ops", RELAY, "image", port).find((argument) =>
        argument.startsWith("requena.policy=")
      );
    expect(policy(1)).not.toBe(policy(2));
    expect(policy(1)).toBe(policy(1));
  });
});
