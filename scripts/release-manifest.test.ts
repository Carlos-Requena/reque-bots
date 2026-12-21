import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildManifest, buildSideStoreSource, findReleaseProblems, verifyArchive } from "./release-manifest.mjs";

const archive = Buffer.from("archive");
const base64 = (value: string | Buffer) => Buffer.from(value).toString("base64");

function signer(id = "keyid-01") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const pubkey = base64(`untrusted comment: key\n${base64(Buffer.concat([Buffer.from("Ed" + id), raw]))}\n`);
  return {
    pubkey,
    sign(bytes: Buffer, version: string) {
      const comment = `timestamp:1\tfile:app.tar.gz\tversion:${version}`;
      const value = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
      const global = sign(null, Buffer.concat([value, Buffer.from(comment)]), privateKey);
      return base64(
        `untrusted comment: signature\n${base64(Buffer.concat([Buffer.from("ED" + id), value]))}\n` +
          `trusted comment: ${comment}\n${base64(global)}\n`
      );
    }
  };
}

describe("release preflight", () => {
  const config = { version: "1.0.1", plugins: { updater: { pubkey: "key" } } };
  const cargoToml = '[package]\nname = "requena-bots"\nversion = "1.0.1"\n';
  it("accepts a tag that matches both versions and a configured key", () => {
    expect(findReleaseProblems({ tag: "v1.0.1", config, cargoToml })).toEqual([]);
  });
  it.each([
    [{ tag: "v1.0.2" }, "does not match"],
    [{ tag: "main" }, "does not match"],
    [{ cargoToml: cargoToml.replace("1.0.1", "1.0.0") }, "Cargo.toml"],
    [{ config: { version: "1.0.1", plugins: { updater: { pubkey: "" } } } }, "one-time setup"],
    [{ config: { ...config, version: "1.0" }, tag: "v1.0" }, "invalid version"]
  ])("reports %#", (change, message) => {
    expect(findReleaseProblems({ tag: "v1.0.1", config, cargoToml, ...change }).join("\n")).toContain(message);
  });
});

describe("archive verification", () => {
  const owner = signer();
  const signature = owner.sign(archive, "1.0.1");
  const valid = { archive, signature, pubkey: owner.pubkey, version: "1.0.1" };
  it("accepts the owner's signature for this version", () => {
    expect(() => verifyArchive(valid)).not.toThrow();
  });
  it.each([
    ["changed bytes", { archive: Buffer.from("tampered") }, "not valid"],
    ["another version", { version: "1.0.2" }, "not signed for version"],
    ["another key", { pubkey: signer("keyid-02").pubkey }, "different key"],
    ["another key with the same id", { pubkey: signer().pubkey }, "not valid"],
    ["a missing signature", { signature: "" }, "malformed"]
  ])("rejects %s", (_name, change, message) => {
    expect(() => verifyArchive({ ...valid, ...change })).toThrow(message);
  });
});

describe("latest.json", () => {
  const input = {
    version: "1.0.1",
    notes: "- Fixes",
    pubDate: "2026-12-21T12:00:00.000Z",
    archiveName: "Requena-Bots_1.0.1_aarch64.app.tar.gz",
    signature: "c2ln",
    ipa: undefined
  };
  it("points at the tagged assets and records the .ipa checksum only when there is one", () => {
    const base = "https://github.com/Carlos-Requena/reque-bots/releases/download/v1.0.1/";
    const manifest = buildManifest(input);
    expect(manifest.platforms["darwin-aarch64"]?.url).toBe(base + input.archiveName);
    expect(manifest.mobile).toBeUndefined();
    expect(buildManifest({ ...input, ipa: { name: "Requena-Bots_1.0.1.ipa", bytes: Buffer.from("") } }).mobile).toEqual({
      iosUrl: base + "Requena-Bots_1.0.1.ipa",
      iosSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    });
  });
  it("refuses names that would leave the release", () => {
    expect(() => buildManifest({ ...input, archiveName: "../../evil.tar.gz" })).toThrow();
  });
});

describe("SideStore / AltStore source.json", () => {
  it("describes the tagged .ipa with size, bundle id, and privacy strings", () => {
    const ipaBytes = Buffer.from("ipa-bytes");
    const source = buildSideStoreSource({
      version: "1.0.2",
      notes: "- Adds SideStore source",
      pubDate: "2026-12-21T14:00:00.000Z",
      identifier: "com.requena.bots",
      ipa: { name: "Requena-Bots_1.0.2.ipa", bytes: ipaBytes }
    });
    expect(source.identifier).toBe("com.requena.bots");
    expect(source.apps[0]?.bundleIdentifier).toBe("com.requena.bots");
    expect(source.apps[0]?.versions[0]).toEqual({
      version: "1.0.2",
      date: "2026-12-21T14:00:00.000Z",
      localizedDescription: "- Adds SideStore source",
      downloadURL: "https://github.com/Carlos-Requena/reque-bots/releases/download/v1.0.2/Requena-Bots_1.0.2.ipa",
      size: ipaBytes.length,
      minOSVersion: "15.0"
    });
    expect(source.apps[0]?.appPermissions.privacy.NSCameraUsageDescription).toContain("pairing");
  });
  it("refuses unsafe .ipa asset names", () => {
    expect(() =>
      buildSideStoreSource({
        version: "1.0.2",
        notes: "- test",
        pubDate: "2026-12-21T14:00:00.000Z",
        identifier: "com.requena.bots",
        ipa: { name: "../evil.ipa", bytes: Buffer.from("x") }
      })
    ).toThrow("Invalid release asset name");
  });
});
