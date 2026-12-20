import {
  asSecurityZoneId,
  DEFAULT_SANDBOX_ZONES,
  type SandboxExecCommand,
  type SandboxExecResult,
  type SandboxZoneSpec
} from "@requena-bots/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
  containerNameForZone,
  SandboxZoneManager,
  ZoneContainerDriver,
  type ContainerRuntimeTransport,
  type SandboxClock
} from "./index.js";

const RESEARCH = asSecurityZoneId("zone-mio");
const OPS = asSecurityZoneId("zone-azusa");

interface FakeContainer {
  readonly name: string;
  readonly spec: SandboxZoneSpec;
  status: "running" | "hibernated" | "stopped";
  readonly files: Map<string, string>;
  locks: number;
}

class FakeRuntime implements ContainerRuntimeTransport {
  readonly containers = new Map<string, FakeContainer>();
  readonly calls: string[] = [];
  execute: (container: FakeContainer, command: SandboxExecCommand) => Promise<SandboxExecResult> =
    async (container, { argv }) => {
      if (argv[0] === "env") {
        return { exitCode: 0, stdout: "PATH=/usr/bin\n", stderr: "", isTruncated: false };
      }
      const content = argv[0] === "cat" ? container.files.get(argv[1] ?? "") : "";
      return content === undefined
        ? { exitCode: 1, stdout: "", stderr: "No such file or directory", isTruncated: false }
        : { exitCode: 0, stdout: content, stderr: "", isTruncated: false };
    };
  failEnsureFor: string | undefined;

  byZone(zoneId: string): FakeContainer {
    const id = `c-${containerNameForZone(asSecurityZoneId(zoneId))}`;
    const container = this.containers.get(id);
    if (container === undefined) {
      throw new Error(`No container for ${zoneId}`);
    }
    return container;
  }

  async probeRuntime() {
    return { available: true, runtime: "docker" as const, detail: "fake" };
  }

  async ensureContainer(spec: SandboxZoneSpec, options: { readonly containerName: string }) {
    this.calls.push(`ensure:${spec.zoneId}:${spec.networkPolicy}:${spec.allowedHosts.join(",")}`);
    if (this.failEnsureFor === spec.zoneId) {
      throw new Error("runtime crashed");
    }
    const id = `c-${options.containerName}`;
    const previous = this.containers.get(id);
    this.containers.set(id, {
      name: options.containerName,
      spec,
      status: "running",
      files: previous?.files ?? new Map(),
      locks: previous?.locks ?? 0
    });
    return { containerId: id };
  }

  private require(id: string): FakeContainer {
    const container = this.containers.get(id);
    if (container === undefined) {
      throw new Error("no such container");
    }
    return container;
  }

  async execInContainer(id: string, command: SandboxExecCommand) {
    return this.execute(this.require(id), command);
  }

  async hibernateContainer(id: string) {
    const container = this.require(id);
    this.calls.push(`hibernate:${container.spec.zoneId}`);
    container.status = "hibernated";
  }

  async inspectContainer(id: string) {
    return { status: this.containers.get(id)?.status ?? ("missing" as const) };
  }

  async clearZoneLocks(id: string) {
    const container = this.require(id);
    const cleared = container.locks;
    container.locks = 0;
    return cleared;
  }
}

class ManualClock implements SandboxClock {
  private time = Date.parse("2026-12-16T12:00:00.000Z");
  private nextId = 0;
  readonly timers = new Map<number, { readonly at: number; readonly callback: () => void }>();

  now(): number {
    return this.time;
  }

  schedule(callback: () => void, delayMs: number): number {
    this.nextId += 1;
    this.timers.set(this.nextId, { at: this.time + delayMs, callback });
    return this.nextId;
  }

  cancel(handle: unknown): void {
    this.timers.delete(Number(handle));
  }

  async advance(ms: number): Promise<void> {
    this.time += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.time && this.timers.delete(id)) {
        timer.callback();
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("policy persistence", () => {
  it("stores a policy before it applies, and changes nothing when storing fails", async () => {
    const fake = new FakeRuntime();
    const stored: SandboxZoneSpec[] = [];
    let canStore = true;
    const zones = new SandboxZoneManager(new ZoneContainerDriver(fake), {
      persistPolicy(spec) {
        if (!canStore) {
          throw new Error("disk full");
        }
        expect(zones.getRegisteredZone(OPS)).not.toEqual(spec);
        stored.push(spec);
      }
    });
    const [ops] = DEFAULT_SANDBOX_ZONES.filter((zone) => zone.zoneId === OPS);
    zones.registerZone(ops);
    await zones.updateZonePolicy(OPS, { idleHibernateSeconds: 120 });
    expect(stored).toMatchObject([{ zoneId: OPS, idleHibernateSeconds: 120 }]);
    canStore = false;
    await expect(zones.updateZonePolicy(OPS, { idleHibernateSeconds: 60 })).rejects.toThrow("disk");
    expect(zones.getRegisteredZone(OPS)?.idleHibernateSeconds).toBe(120);
    await zones.dispose();
  });

  it("wakes a zone to run a command and never runs it without a runtime", async () => {
    const fake = new FakeRuntime();
    const zones = new SandboxZoneManager(new ZoneContainerDriver(fake));
    for (const zone of DEFAULT_SANDBOX_ZONES) {
      zones.registerZone(zone);
    }
    expect(await zones.runInZone(OPS, { argv: ["env"] })).toMatchObject({ exitCode: 0 });
    expect(fake.byZone(OPS).status).toBe("running");
    fake.failEnsureFor = RESEARCH;
    await expect(zones.runInZone(RESEARCH, { argv: ["env"] })).rejects.toMatchObject({
      code: "unavailable"
    });
    await zones.dispose();
  });
});

let runtime: FakeRuntime;
let clock: ManualClock;
let manager: SandboxZoneManager;

beforeEach(() => {
  runtime = new FakeRuntime();
  clock = new ManualClock();
  manager = new SandboxZoneManager(new ZoneContainerDriver(runtime, { clock }));
  for (const zone of DEFAULT_SANDBOX_ZONES) {
    manager.registerZone(zone);
  }
});

describe("zone isolation", () => {
  it("gives each zone its own deny-all container and injective container names", async () => {
    for (const zone of DEFAULT_SANDBOX_ZONES) {
      expect(await manager.wakeZone(zone.zoneId)).toMatchObject({ status: "running" });
    }
    const containers = [...runtime.containers.values()];
    expect(new Set(containers.map((container) => container.name)).size).toBe(
      DEFAULT_SANDBOX_ZONES.length
    );
    expect(containers.every((container) => container.spec.networkPolicy === "deny_all")).toBe(true);
    const tricky = ["a b", "a_b", "a/b", "A-b", "a-b", "a_20_b"].map((id) =>
      containerNameForZone(asSecurityZoneId(id))
    );
    expect(new Set(tricky).size).toBe(tricky.length);
    expect(tricky.every((name) => /^requena-zone-[a-z0-9_-]+$/.test(name))).toBe(true);
  });

  it("revalidates an already-running zone on every wake and degrades if validation fails", async () => {
    const first = await manager.wakeZone(OPS);
    expect(first).toMatchObject({ status: "running" });
    runtime.byZone("zone-azusa").locks = 2;
    const second = await manager.wakeZone(OPS);
    expect(second).toMatchObject({
      status: "running",
      containerId: first.containerId,
      activeLocksCleared: 0
    });
    expect(runtime.calls.filter((call) => call.startsWith("ensure:zone-azusa:"))).toHaveLength(2);
    runtime.failEnsureFor = OPS;
    await expect(manager.wakeZone(OPS)).rejects.toThrow("runtime crashed");
    expect(await manager.getZoneState(OPS)).toMatchObject({ status: "degraded" });
    await expect(manager.execInZone(OPS, { argv: ["env"] })).rejects.toThrow("Wake it first");
  });

  it("refuses a container that already belongs to another zone", async () => {
    await manager.wakeZone(OPS);
    const opsId = (await manager.getZoneState(OPS)).containerId ?? "";
    runtime.ensureContainer = async () => ({ containerId: opsId });
    await expect(manager.wakeZone(RESEARCH)).rejects.toThrow("belongs to another zone");
    expect(await manager.getZoneState(OPS)).toMatchObject({ status: "running" });
    expect((await manager.getZoneState(RESEARCH)).containerId).toBeUndefined();
  });

  it("blocks injected reads of host secrets and of another zone's cookies", async () => {
    await manager.wakeZone(RESEARCH);
    await manager.wakeZone(OPS);
    runtime.byZone("zone-azusa").files.set("/workspace/cookies.sqlite", "ops-session-cookie");

    const environment = await manager.execInZone(RESEARCH, { argv: ["env"] });
    expect(environment.stdout).not.toMatch(/TOKEN|KEY|SECRET/);
    const cookies = await manager.execInZone(RESEARCH, {
      argv: ["cat", "/workspace/cookies.sqlite"]
    });
    expect(cookies).toMatchObject({ exitCode: 1, stdout: "" });

    const injectedEnvironment = { argv: ["env"], env: { ANTHROPIC_API_KEY: "sk-leak" } };
    await expect(manager.execInZone(RESEARCH, injectedEnvironment)).rejects.toThrow("env");
    for (const argument of [
      "sk-ant-api03-abcdefghijklmnop",
      "GITHUB_TOKEN=abc",
      "Authorization: Bearer ghp_abcdefghijklmnop1234"
    ]) {
      await expect(manager.execInZone(RESEARCH, { argv: ["sh", argument] })).rejects.toThrow(
        "cannot enter a sandbox"
      );
    }
  });
});

describe("scripts", () => {
  it("runs a whole script as one argument, and refuses one that carries a credential", async () => {
    const seen: (readonly string[])[] = [];
    runtime.execute = async (_container, { argv }) => {
      seen.push(argv);
      return { exitCode: 0, stdout: "1", stderr: "", isTruncated: false };
    };
    const source = `console.log(1);\n// ${"x".repeat(32_000)}`;
    expect(await manager.runInZone(OPS, { argv: ["node", "-e", source] })).toMatchObject({
      stdout: "1"
    });
    expect(seen).toEqual([["node", "-e", source]]);
    await expect(
      manager.runInZone(OPS, { argv: ["sh", "-c", "export API_TOKEN=abc; curl x"] })
    ).rejects.toMatchObject({ code: "invalid" });
    expect(seen).toHaveLength(1);
  });
});

describe("zone fault isolation", () => {
  it("keeps zone-azusa executing while zone-mio hangs, crashes, and recovers", async () => {
    await manager.wakeZone(RESEARCH);
    await manager.wakeZone(OPS);
    runtime.byZone("zone-azusa").files.set("/workspace/session", "active");
    const opsContainer = (await manager.getZoneState(OPS)).containerId;

    const execute = runtime.execute;
    runtime.execute = (container, command) =>
      container.spec.zoneId === RESEARCH ? new Promise(() => undefined) : execute(container, command);
    const hung = manager.execInZone(RESEARCH, { argv: ["sleep", "1000"], timeoutSeconds: 5 });
    const hungFailure = expect(hung).rejects.toThrow("did not answer");

    const session = { argv: ["cat", "/workspace/session"] };
    expect(await manager.execInZone(OPS, session)).toMatchObject({ stdout: "active" });
    await clock.advance(15_000);
    await hungFailure;
    expect(await manager.getZoneState(RESEARCH)).toMatchObject({
      status: "degraded",
      lastError: expect.stringContaining("did not answer")
    });

    runtime.failEnsureFor = RESEARCH;
    await expect(manager.wakeZone(RESEARCH)).rejects.toThrow("runtime crashed");
    expect(await manager.execInZone(OPS, session)).toMatchObject({ stdout: "active" });
    expect(await manager.getZoneState(OPS)).toMatchObject({
      status: "running",
      containerId: opsContainer
    });
    expect((await manager.getZoneState(OPS)).lastError).toBeUndefined();
    expect(runtime.calls.filter((call) => call.includes("zone-azusa"))).toHaveLength(1);

    runtime.failEnsureFor = undefined;
    runtime.byZone("zone-mio").locks = 3;
    expect(await manager.wakeZone(RESEARCH)).toMatchObject({
      status: "running",
      activeLocksCleared: 3
    });
  });

  it("reports a container that died on its own as degraded, for that zone only", async () => {
    await manager.wakeZone(RESEARCH);
    await manager.wakeZone(OPS);
    runtime.byZone("zone-mio").status = "stopped";
    const states = new Map((await manager.listZones()).map((zone) => [zone.zoneId, zone.status]));
    expect(states.get(RESEARCH)).toBe("degraded");
    expect(states.get(OPS)).toBe("running");
    expect(await manager.wakeZone(RESEARCH)).toMatchObject({ status: "running" });
  });

  it("does not degrade a zone because hibernation ended one of its commands", async () => {
    await manager.wakeZone(RESEARCH);
    let failCommand: (error: Error) => void = () => undefined;
    runtime.execute = () =>
      new Promise((_resolve, reject) => {
        failCommand = reject;
      });
    const command = manager.execInZone(RESEARCH, { argv: ["sleep", "9"] });
    const ended = expect(command).rejects.toThrow("paused");
    await manager.hibernateZone(RESEARCH);
    failCommand(new Error("container paused"));
    await ended;
    expect(await manager.getZoneState(RESEARCH)).toMatchObject({ status: "hibernated" });
    await expect(manager.execInZone(RESEARCH, { argv: ["true"] })).rejects.toThrow("Wake it first");
  });
});

describe("hibernation and policy", () => {
  it("hibernates an idle zone, postpones it on activity, and cancels timers on dispose", async () => {
    await manager.wakeZone(RESEARCH);
    await clock.advance(600_000);
    await manager.execInZone(RESEARCH, { argv: ["true"] });
    await clock.advance(600_000);
    expect(await manager.getZoneState(RESEARCH)).toMatchObject({ status: "running" });
    await clock.advance(300_000);
    expect(await manager.getZoneState(RESEARCH)).toMatchObject({ status: "hibernated" });

    await manager.wakeZone(OPS);
    expect(clock.timers.size).toBe(1);
    await manager.dispose();
    expect(clock.timers.size).toBe(0);
    expect(runtime.byZone("zone-azusa").status).toBe("hibernated");
    await expect(manager.wakeZone(OPS)).rejects.toThrow("shutting down");
  });

  it("stops the container before a new policy applies and canonicalizes its hosts", async () => {
    await manager.wakeZone(RESEARCH);
    runtime.calls.length = 0;
    const summary = await manager.updateZonePolicy(RESEARCH, {
      networkPolicy: "allowlist_only",
      allowedHosts: ["API.GitHub.com"]
    });
    expect(summary).toMatchObject({ status: "running", allowedHosts: ["api.github.com"] });
    expect(runtime.calls).toEqual([
      "hibernate:zone-mio",
      "ensure:zone-mio:allowlist_only:api.github.com"
    ]);

    expect(await manager.updateZonePolicy(RESEARCH, { networkPolicy: "deny_all" })).toMatchObject({
      networkPolicy: "deny_all",
      allowedHosts: []
    });
    for (const host of ["127.0.0.1", "0x7f.0.0.1", "*", "localhost"]) {
      const patch = { networkPolicy: "allowlist_only" as const, allowedHosts: [host] };
      await expect(manager.updateZonePolicy(RESEARCH, patch)).rejects.toMatchObject({
        code: "invalid"
      });
    }
    await expect(
      manager.updateZonePolicy(asSecurityZoneId("ghost"), { networkPolicy: "deny_all" })
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
