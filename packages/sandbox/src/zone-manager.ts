import {
  UpdateSandboxPolicyRequestSchema,
  type SandboxDriver,
  type SandboxExecCommandInput,
  type SandboxExecResult,
  type SandboxRuntimeState,
  type SandboxZoneRuntimeState,
  type SandboxZoneSpec,
  type SandboxZoneSummary,
  type SecurityZoneId,
  type UpdateSandboxPolicyRequest
} from "@requena-bots/shared";
import { describeFailure, parseStrict, SandboxZoneError } from "./errors.js";
import { parseZoneSpec } from "./hosts.js";
import type { ZoneContainerDriver } from "./zone-driver.js";

export type ManagedSandboxDriver = SandboxDriver &
  Partial<Pick<ZoneContainerDriver, "execInZone" | "updateZonePolicy" | "dispose">>;

export interface SandboxZoneManagerOptions {
  readonly persistPolicy?: (spec: SandboxZoneSpec) => void;
}

function withLockCount(state: SandboxRuntimeState): SandboxZoneRuntimeState {
  return { ...state, activeLocksCleared: state.activeLocksCleared ?? 0 };
}

/**
 * Registry of security zones over one driver. Zones are registered explicitly with a strict spec,
 * and every operation on an unregistered zone is refused. A policy that the driver fails to apply
 * stays registered, because the driver has already stopped the container under the old one.
 *
 * - `persistPolicy` stores every policy change before it applies. If it throws, nothing changes.
 * - `runInZone` wakes the zone and runs the command inside its container. It never falls back to
 *   the host: without a working runtime it rejects as `unavailable`.
 */
export class SandboxZoneManager {
  private readonly zones = new Map<SecurityZoneId, SandboxZoneSpec>();

  constructor(
    private readonly driver: ManagedSandboxDriver,
    private readonly options: SandboxZoneManagerOptions = {}
  ) {}

  registerZone(input: unknown): SandboxZoneSpec {
    const spec = parseZoneSpec(input);
    if (this.zones.has(spec.zoneId)) {
      throw new SandboxZoneError("conflict", `Security zone already registered: ${spec.zoneId}`);
    }
    this.zones.set(spec.zoneId, spec);
    return spec;
  }

  getRegisteredZone(zoneId: SecurityZoneId): SandboxZoneSpec | undefined {
    return this.zones.get(zoneId);
  }

  private requireZone(zoneId: SecurityZoneId): SandboxZoneSpec {
    const spec = this.zones.get(zoneId);
    if (spec === undefined) {
      throw new SandboxZoneError("not_found", `Security zone not registered: ${zoneId}`);
    }
    return spec;
  }

  listZones(): Promise<readonly SandboxZoneSummary[]> {
    return Promise.all(Array.from(this.zones.keys(), (zoneId) => this.summarizeZone(zoneId)));
  }

  async summarizeZone(zoneId: SecurityZoneId): Promise<SandboxZoneSummary> {
    return { ...this.requireZone(zoneId), ...(await this.getZoneState(zoneId)) };
  }

  async getZoneState(zoneId: SecurityZoneId): Promise<SandboxZoneRuntimeState> {
    this.requireZone(zoneId);
    try {
      return withLockCount(await this.driver.getZoneState(zoneId));
    } catch (error) {
      return {
        zoneId,
        status: "degraded",
        activeLocksCleared: 0,
        lastError: describeFailure(error)
      };
    }
  }

  async wakeZone(zoneId: SecurityZoneId): Promise<SandboxRuntimeState> {
    return this.driver.ensureZoneRunning(this.requireZone(zoneId));
  }

  async hibernateZone(zoneId: SecurityZoneId): Promise<SandboxRuntimeState> {
    this.requireZone(zoneId);
    return this.driver.hibernateZone(zoneId);
  }

  async updateZonePolicy(
    zoneId: SecurityZoneId,
    input: UpdateSandboxPolicyRequest
  ): Promise<SandboxZoneSummary> {
    const next = this.applyPatch(this.requireZone(zoneId), input);
    if (this.driver.updateZonePolicy === undefined) {
      throw new SandboxZoneError("unavailable", "This sandbox driver cannot change policies.");
    }
    this.options.persistPolicy?.(next);
    this.zones.set(zoneId, next);
    await this.driver.updateZonePolicy(next);
    return this.summarizeZone(zoneId);
  }

  private applyPatch(current: SandboxZoneSpec, input: UpdateSandboxPolicyRequest): SandboxZoneSpec {
    const patch = parseStrict(UpdateSandboxPolicyRequestSchema, input);
    const networkPolicy = patch.networkPolicy ?? current.networkPolicy;
    const inheritedHosts = networkPolicy === "deny_all" ? [] : current.allowedHosts;
    return parseZoneSpec({
      ...current,
      networkPolicy,
      allowedHosts: patch.allowedHosts ?? inheritedHosts,
      idleHibernateSeconds: patch.idleHibernateSeconds ?? current.idleHibernateSeconds
    });
  }

  async execInZone(
    zoneId: SecurityZoneId,
    command: SandboxExecCommandInput
  ): Promise<SandboxExecResult> {
    this.requireZone(zoneId);
    if (this.driver.execInZone === undefined) {
      throw new SandboxZoneError("unavailable", "This sandbox driver cannot run commands.");
    }
    return this.driver.execInZone(zoneId, command);
  }

  async runInZone(
    zoneId: SecurityZoneId,
    command: SandboxExecCommandInput
  ): Promise<SandboxExecResult> {
    await this.wakeZone(zoneId);
    return this.execInZone(zoneId, command);
  }

  async dispose(): Promise<void> {
    await this.driver.dispose?.();
  }
}
