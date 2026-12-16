import {
  SandboxExecCommandSchema,
  type SandboxDriver,
  type SandboxExecCommand,
  type SandboxExecCommandInput,
  type SandboxExecResult,
  type SandboxRuntimeHealth,
  type SandboxZoneRuntimeState,
  type SandboxZoneSpec,
  type SecurityZoneId
} from "@requena-bots/shared";
import { describeFailure, parseStrict, SandboxZoneError } from "./errors.js";
import { parseZoneSpec } from "./hosts.js";

export const ZONE_CONTAINER_PREFIX = "requena-zone-";

const DEFAULT_OPERATION_TIMEOUT_MS = 180_000;
const EXEC_GRACE_MS = 10_000;
const SECRET_ARGUMENT_RE =
  /(?:^|[^A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{12}|whsec_|gh[pousr]_[A-Za-z0-9]{16}|github_pat_|xox[a-z]-|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{5,}\.)|[A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_?KEY)[A-Za-z0-9_]*=[^\s$]/i;

declare const setTimeout: (handler: () => void, delayMs: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

export interface ContainerEnsureOptions {
  readonly containerName: string;
}

export interface ContainerInspection {
  readonly status: "running" | "hibernated" | "stopped" | "missing";
}

/**
 * Container runtime operations, implemented outside this package. No method accepts environment
 * variables, mounts, or credentials.
 *
 * - `ensureContainer` returns a running container whose network policy matches `spec`, replacing a
 *   container created under another policy. It must reject when it cannot enforce the policy.
 * - `hibernateContainer` stops all execution and egress in the container. It succeeds if the
 *   container is already stopped or gone.
 * - `clearZoneLocks` removes stale lock files and returns how many it removed.
 */
export interface ContainerRuntimeTransport {
  probeRuntime(): Promise<SandboxRuntimeHealth>;
  ensureContainer(
    spec: SandboxZoneSpec,
    options: ContainerEnsureOptions
  ): Promise<{ readonly containerId: string }>;
  execInContainer(containerId: string, command: SandboxExecCommand): Promise<SandboxExecResult>;
  hibernateContainer(containerId: string): Promise<void>;
  inspectContainer(containerId: string): Promise<ContainerInspection>;
  clearZoneLocks(containerId: string): Promise<number>;
}

export interface SandboxClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): unknown;
  cancel(handle: unknown): void;
}

export interface ZoneContainerDriverOptions {
  readonly clock?: SandboxClock;
  readonly operationTimeoutMs?: number;
}

interface ZoneEntry {
  spec: SandboxZoneSpec;
  state: SandboxZoneRuntimeState;
  transitions: Promise<unknown>;
  generation: number;
  activeExecs: number;
  idleTimer: unknown;
}

const SYSTEM_CLOCK: SandboxClock = {
  now: () => Date.now(),
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: (handle) => clearTimeout(handle)
};

/** Encodes zone ids injectively, so two zones can never resolve to the same container name. */
export function containerNameForZone(zoneId: SecurityZoneId): string {
  const encoded = Array.from(zoneId, (char) =>
    /^[a-z0-9-]$/.test(char) ? char : `_${(char.codePointAt(0) ?? 0).toString(16)}_`
  );
  return ZONE_CONTAINER_PREFIX + encoded.join("");
}

function isSameNetworkPolicy(a: SandboxZoneSpec, b: SandboxZoneSpec): boolean {
  return (
    a.networkPolicy === b.networkPolicy && a.allowedHosts.join("\n") === b.allowedHosts.join("\n")
  );
}

/**
 * Runs each security zone in its own container. Every zone has its own state, transition queue,
 * idle timer, and deadlines, so a zone that hangs, fails, or crashes never blocks or changes
 * another one. A failure marks only its own zone `degraded`; waking that zone recovers it.
 *
 * - Waking clears stale locks before the zone reports `running`.
 * - `execInZone` needs a running zone and refuses arguments that carry a recognizable secret.
 * - `updateZonePolicy` stops a running container before the new network policy applies.
 * - `dispose` cancels every timer, refuses new work, and hibernates the running zones.
 */
export class ZoneContainerDriver implements SandboxDriver {
  private readonly zones = new Map<SecurityZoneId, ZoneEntry>();
  private readonly clock: SandboxClock;
  private readonly operationTimeoutMs: number;
  private isDisposed = false;

  constructor(
    private readonly transport: ContainerRuntimeTransport,
    options: ZoneContainerDriverOptions = {}
  ) {
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.operationTimeoutMs = options.operationTimeoutMs ?? DEFAULT_OPERATION_TIMEOUT_MS;
  }

  probeRuntime(): Promise<SandboxRuntimeHealth> {
    return this.transport.probeRuntime();
  }

  async ensureZoneRunning(input: SandboxZoneSpec): Promise<SandboxZoneRuntimeState> {
    this.assertUsable();
    const spec = parseZoneSpec(input);
    const zone = this.entry(spec);
    return this.transition(zone, async () => {
      if (!isSameNetworkPolicy(zone.spec, spec)) {
        await this.stopContainer(zone);
      }
      zone.spec = spec;
      const wasRunning = zone.state.status === "running" && (await this.isAlive(zone));
      await this.startContainer(zone, wasRunning);
      return zone.state;
    });
  }

  async hibernateZone(zoneId: SecurityZoneId): Promise<SandboxZoneRuntimeState> {
    this.assertUsable();
    const zone = this.zones.get(zoneId);
    if (zone === undefined) {
      return { zoneId, status: "hibernated", activeLocksCleared: 0 };
    }
    return this.transition(zone, async () => {
      await this.stopContainer(zone);
      return zone.state;
    });
  }

  async updateZonePolicy(input: SandboxZoneSpec): Promise<SandboxZoneRuntimeState> {
    this.assertUsable();
    const spec = parseZoneSpec(input);
    const zone = this.entry(spec);
    return this.transition(zone, async () => {
      const isPolicyChange = !isSameNetworkPolicy(zone.spec, spec);
      const wasRunning = zone.state.status === "running";
      if (isPolicyChange && zone.state.status !== "hibernated") {
        await this.stopContainer(zone);
      }
      zone.spec = spec;
      if (wasRunning && isPolicyChange) {
        await this.startContainer(zone);
      }
      this.scheduleHibernation(zone);
      return zone.state;
    });
  }

  async execInZone(
    zoneId: SecurityZoneId,
    input: SandboxExecCommandInput
  ): Promise<SandboxExecResult> {
    this.assertUsable();
    const command = parseStrict(SandboxExecCommandSchema, input);
    if (command.argv.some((argument) => SECRET_ARGUMENT_RE.test(argument))) {
      throw new SandboxZoneError("invalid", "Secrets and credentials cannot enter a sandbox.");
    }
    const zone = this.zones.get(zoneId);
    const containerId = zone?.state.containerId;
    if (zone?.state.status !== "running" || containerId === undefined) {
      throw new SandboxZoneError("conflict", `Zone '${zoneId}' is not running. Wake it first.`);
    }

    const { generation } = zone;
    zone.activeExecs += 1;
    this.touch(zone);
    try {
      return await this.withDeadline(
        this.transport.execInContainer(containerId, command),
        command.timeoutSeconds * 1000 + EXEC_GRACE_MS
      );
    } catch (error) {
      if (zone.generation === generation) {
        this.degrade(zone, error);
      }
      throw this.toZoneError(zone, error);
    } finally {
      zone.activeExecs -= 1;
      if (zone.generation === generation) {
        this.touch(zone);
      } else {
        this.scheduleHibernation(zone);
      }
    }
  }

  async getZoneState(zoneId: SecurityZoneId): Promise<SandboxZoneRuntimeState> {
    const zone = this.zones.get(zoneId);
    if (zone === undefined) {
      return { zoneId, status: "hibernated", activeLocksCleared: 0 };
    }
    const { generation } = zone;
    if (zone.state.status === "running") {
      const isAlive = await this.isAlive(zone);
      if (!isAlive && zone.generation === generation) {
        this.degrade(zone, new Error("The zone container is no longer running."));
      }
    }
    return zone.state;
  }

  listZoneStates(): Promise<readonly SandboxZoneRuntimeState[]> {
    return Promise.all(Array.from(this.zones.keys(), (zoneId) => this.getZoneState(zoneId)));
  }

  async dispose(): Promise<void> {
    if (this.isDisposed) {
      return;
    }
    this.isDisposed = true;
    for (const zone of this.zones.values()) {
      this.cancelHibernation(zone);
    }
    await Promise.allSettled(
      Array.from(this.zones.values(), (zone) =>
        this.transition(zone, () => this.stopContainer(zone))
      )
    );
  }

  private assertUsable(): void {
    if (this.isDisposed) {
      throw new SandboxZoneError("unavailable", "The sandbox runtime is shutting down.");
    }
  }

  private entry(spec: SandboxZoneSpec): ZoneEntry {
    const existing = this.zones.get(spec.zoneId);
    if (existing !== undefined) {
      return existing;
    }
    const zone: ZoneEntry = {
      spec,
      state: { zoneId: spec.zoneId, status: "hibernated", activeLocksCleared: 0 },
      transitions: Promise.resolve(),
      generation: 0,
      activeExecs: 0,
      idleTimer: undefined
    };
    this.zones.set(spec.zoneId, zone);
    return zone;
  }

  private transition<T>(zone: ZoneEntry, work: () => Promise<T>): Promise<T> {
    const run = zone.transitions.then(async () => {
      try {
        return await work();
      } catch (error) {
        this.degrade(zone, error);
        throw this.toZoneError(zone, error);
      }
    });
    zone.transitions = run.catch(() => undefined);
    return run;
  }

  private async startContainer(zone: ZoneEntry, wasRunning = false): Promise<void> {
    const { containerId } = await this.withDeadline(
      this.transport.ensureContainer(zone.spec, {
        containerName: containerNameForZone(zone.spec.zoneId)
      })
    );
    this.assertExclusive(zone, containerId);
    if (wasRunning && zone.state.containerId === containerId) {
      this.touch(zone);
      return;
    }
    zone.state = { ...zone.state, containerId };
    const locks = await this.withDeadline(this.transport.clearZoneLocks(containerId));
    zone.generation += 1;
    zone.state = {
      zoneId: zone.spec.zoneId,
      status: "running",
      containerId,
      activeLocksCleared: zone.state.activeLocksCleared + locks
    };
    this.touch(zone);
  }

  private async stopContainer(zone: ZoneEntry): Promise<void> {
    this.cancelHibernation(zone);
    zone.generation += 1;
    const { containerId, lastError: _lastError, ...state } = zone.state;
    zone.state = { ...zone.state, status: "stopped" };
    if (containerId !== undefined) {
      await this.withDeadline(this.transport.hibernateContainer(containerId));
    }
    zone.state = {
      ...state,
      status: "hibernated",
      ...(containerId === undefined ? {} : { containerId })
    };
  }

  private assertExclusive(owner: ZoneEntry, containerId: string): void {
    for (const zone of this.zones.values()) {
      if (zone !== owner && zone.state.containerId === containerId) {
        throw new Error("The runtime returned a container that belongs to another zone.");
      }
    }
  }

  private async isAlive(zone: ZoneEntry): Promise<boolean> {
    const { containerId } = zone.state;
    if (containerId === undefined) {
      return false;
    }
    try {
      const { status } = await this.withDeadline(this.transport.inspectContainer(containerId));
      return status === "running";
    } catch {
      return false;
    }
  }

  private degrade(zone: ZoneEntry, error: unknown): void {
    this.cancelHibernation(zone);
    zone.generation += 1;
    zone.state = { ...zone.state, status: "degraded", lastError: describeFailure(error) };
  }

  private toZoneError(zone: ZoneEntry, error: unknown): SandboxZoneError {
    return new SandboxZoneError(
      error instanceof SandboxZoneError ? error.code : "unavailable",
      `Zone '${zone.spec.zoneId}' failed: ${describeFailure(error)}`
    );
  }

  private touch(zone: ZoneEntry): void {
    zone.state = {
      ...zone.state,
      lastActivityAtIso: new Date(this.clock.now()).toISOString()
    };
    this.scheduleHibernation(zone);
  }

  private scheduleHibernation(zone: ZoneEntry): void {
    this.cancelHibernation(zone);
    if (this.isDisposed || zone.state.status !== "running" || zone.activeExecs > 0) {
      return;
    }
    zone.idleTimer = this.clock.schedule(() => {
      zone.idleTimer = undefined;
      void this.transition(zone, async () => {
        if (zone.state.status === "running" && zone.activeExecs === 0) {
          await this.stopContainer(zone);
        }
      }).catch(() => undefined);
    }, zone.spec.idleHibernateSeconds * 1000);
  }

  private cancelHibernation(zone: ZoneEntry): void {
    if (zone.idleTimer !== undefined) {
      this.clock.cancel(zone.idleTimer);
      zone.idleTimer = undefined;
    }
  }

  private withDeadline<T>(work: Promise<T>, timeoutMs = this.operationTimeoutMs): Promise<T> {
    let handle: unknown;
    const deadline = new Promise<never>((_resolve, reject) => {
      handle = this.clock.schedule(
        () => reject(new Error(`The sandbox runtime did not answer within ${timeoutMs} ms.`)),
        timeoutMs
      );
    });
    return Promise.race([work, deadline]).finally(() => this.clock.cancel(handle));
  }
}
