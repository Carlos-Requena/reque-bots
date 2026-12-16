import { describe, expect, it } from "vitest";
import type { SandboxDriver, SandboxZoneSpec, SecurityZoneId } from "@requena-bots/shared";
import { canonicalizeAllowedHosts, SandboxZoneManager } from "./index.js";

function createStubDriver() {
  const receivedSpecs: SandboxZoneSpec[] = [];
  const driver: SandboxDriver = {
    async ensureZoneRunning(spec) {
      receivedSpecs.push(spec);
      return { zoneId: spec.zoneId, status: "running", containerId: "orb-test-1" };
    },
    async hibernateZone(zoneId: SecurityZoneId) {
      return { zoneId, status: "hibernated" };
    },
    async getZoneState(zoneId: SecurityZoneId) {
      return { zoneId, status: "hibernated" };
    }
  };
  return { driver, receivedSpecs };
}

describe("Sandbox egress canonicalization (CVE-2026-105570 mitigation)", () => {
  it("normalizes mixed-case ASCII DNS hostnames and deduplicates", () => {
    const result = canonicalizeAllowedHosts([
      "API.GitHub.COM",
      " api.github.com ",
      "Docs.Python.Org"
    ]);

    expect(result).toEqual(["api.github.com", "docs.python.org"]);
  });

  it("rejects IPs, localhost, wildcards, ports, URLs, trailing dots, control chars, and homoglyphs", () => {
    const forbidden = [
      "*",
      "*.github.com",
      "0.0.0.0/0",
      "127.0.0.1",
      "localhost",
      "api.local",
      "metadata.internal",
      "169.254.169.254",
      "0x7f.0x0.0x0.0x1",
      "0177.0.0.0x1",
      "0xa9.0xfe.0xa9.0xfe",
      "[::1]",
      "2130706433",
      "https://api.github.com",
      "api.github.com:443",
      "user@evil.com",
      "api.github.com.",
      "api.github.com\0evil.com",
      "g\u0456thub.com",
      ""
    ];

    for (const host of forbidden) {
      expect(() => canonicalizeAllowedHosts([host])).toThrow();
    }
  });
});

describe("SandboxZoneManager strict validation", () => {
  it("rejects extra secret fields, deny_all with hosts, negative idle time, and duplicates", () => {
    const { driver } = createStubDriver();
    const manager = new SandboxZoneManager(driver);

    expect(() =>
      manager.registerZone({
        zoneId: "zone-research",
        label: "Research",
        networkPolicy: "allowlist_only",
        allowedHosts: ["api.github.com"],
        idleHibernateSeconds: 180,
        env: { ANTHROPIC_API_KEY: "sk-leak" }
      })
    ).toThrow();

    expect(() =>
      manager.registerZone({
        zoneId: "zone-deny",
        label: "Deny",
        networkPolicy: "deny_all",
        allowedHosts: ["api.github.com"],
        idleHibernateSeconds: 180
      })
    ).toThrow();

    expect(() =>
      manager.registerZone({
        zoneId: "zone-neg",
        label: "Neg",
        networkPolicy: "deny_all",
        allowedHosts: [],
        idleHibernateSeconds: -10
      })
    ).toThrow();

    manager.registerZone({
      zoneId: "zone-dev",
      label: "Dev",
      networkPolicy: "allowlist_only",
      allowedHosts: ["API.GitHub.COM"],
      idleHibernateSeconds: 180
    });

    expect(() =>
      manager.registerZone({
        zoneId: "zone-dev",
        label: "Dev Duplicate",
        networkPolicy: "deny_all",
        allowedHosts: [],
        idleHibernateSeconds: 180
      })
    ).toThrow("already registered");
  });
});
