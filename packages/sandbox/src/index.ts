import {
  asSecurityZoneId,
  SandboxZoneSpecSchema,
  type SandboxDriver,
  type SandboxRuntimeState,
  type SandboxZoneSpec,
  type SecurityZoneId
} from "@requena-bots/shared";

const ASCII_DNS_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_OR_NUMERIC_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^\d+$/;
const VALID_TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?)$/;
const RESERVED_LOCAL_SUFFIXES = [".local", ".localhost", ".internal", ".arpa"] as const;

function hasControlOrNonAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code >= 0x7f) {
      return true;
    }
  }
  return false;
}

function parseAllowedHostname(rawHost: string): string {
  if (hasControlOrNonAscii(rawHost)) {
    throw new Error(
      `Invalid allowlist host contains control or non-ASCII characters: ${JSON.stringify(rawHost)}`
    );
  }

  const normalized = rawHost.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > 253) {
    throw new Error(`Invalid allowlist host length: ${JSON.stringify(rawHost)}`);
  }

  if (
    normalized === "localhost" ||
    RESERVED_LOCAL_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  ) {
    throw new Error(`Local or internal hostname is forbidden in sandbox allowlist: ${normalized}`);
  }

  if (IPV4_OR_NUMERIC_RE.test(normalized) || !ASCII_DNS_HOSTNAME_RE.test(normalized)) {
    throw new Error(
      `Sandbox allowlist accepts strict ASCII DNS hostnames only (no IPs, wildcards, ports, or URLs): ${rawHost}`
    );
  }

  const labels = normalized.split(".");
  const tld = labels[labels.length - 1] ?? "";
  if (!VALID_TLD_RE.test(tld)) {
    throw new Error(
      `Invalid or IP-like TLD (hex/octal/numeric) is forbidden in sandbox allowlist: ${rawHost}`
    );
  }

  return normalized;
}

/**
 * Validates and canonicalizes egress allowlist hosts to lowercase ASCII DNS names.
 * Rejects IPs, localhost, wildcards, ports, URLs, and homoglyphs (CVE-2026-105570 mitigation).
 */
export function canonicalizeAllowedHosts(hosts: readonly string[]): readonly string[] {
  return Object.freeze(Array.from(new Set(hosts.map(parseAllowedHostname))));
}

export class SandboxZoneManager {
  private readonly zones = new Map<SecurityZoneId, SandboxZoneSpec>();

  constructor(private readonly driver: SandboxDriver) {}

  registerZone(input: unknown): SandboxZoneSpec {
    const parsed = SandboxZoneSpecSchema.parse(input);
    const zoneId = asSecurityZoneId(parsed.zoneId);
    if (this.zones.has(zoneId)) {
      throw new Error(`Security zone already registered: ${zoneId}`);
    }

    const allowedHosts = canonicalizeAllowedHosts(parsed.allowedHosts);
    const normalizedSpec: SandboxZoneSpec = Object.freeze({
      zoneId,
      label: parsed.label,
      networkPolicy: parsed.networkPolicy,
      allowedHosts,
      idleHibernateSeconds: parsed.idleHibernateSeconds
    });

    this.zones.set(zoneId, normalizedSpec);
    return normalizedSpec;
  }

  getRegisteredZone(zoneId: SecurityZoneId): SandboxZoneSpec | undefined {
    return this.zones.get(zoneId);
  }

  async wakeZone(zoneId: SecurityZoneId): Promise<SandboxRuntimeState> {
    const spec = this.zones.get(zoneId);
    if (spec === undefined) {
      throw new Error(`Security zone not registered: ${zoneId}`);
    }
    return this.driver.ensureZoneRunning(spec);
  }

  async hibernateZone(zoneId: SecurityZoneId): Promise<SandboxRuntimeState> {
    return this.driver.hibernateZone(zoneId);
  }
}
