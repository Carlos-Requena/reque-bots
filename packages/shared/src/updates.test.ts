import { describe, expect, it } from "vitest";
import {
  compareVersions,
  ReleaseDownloadUrlSchema,
  ReleaseManifestSchema,
  ReleasePageUrlSchema,
  ReleaseVersionSchema,
  UPSTREAM_LATEST_MANIFEST_URL,
  UPSTREAM_RELEASES_URL,
  UpdateStateSchema
} from "./updates.js";

const download = `${UPSTREAM_RELEASES_URL}/download/v1.0.1/Requena-Bots_1.0.1_aarch64.app.tar.gz`;
const manifest = {
  version: "v1.0.1",
  notes: "- Fixes",
  pub_date: "2026-12-21T12:00:00Z",
  platforms: { "darwin-aarch64": { url: download, signature: "c2lnbmF0dXJl" } }
};

describe("versions", () => {
  it("follows semver precedence", () => {
    const ordered = [
      "0.9.10",
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
      "1.0.1",
      "1.1.0-alpha.1",
      "1.1.0",
      "1.10.0",
      "99999999999999999999.0.0",
      "100000000000000000000.0.0"
    ];
    for (const [i, a] of ordered.entries())
      for (const [j, b] of ordered.entries()) expect(Math.sign(compareVersions(a, "v" + b))).toBe(Math.sign(i - j));
  });
  it.each(["", "1", "1.0", "1.0.0.0", "01.0.0", "1.0.0-", "1.0.0-01", "1.0.0-a..b", "vv1.0.0", " 1.0.0", "1.0.0\n", "latest"])(
    "rejects %j",
    (value) => {
      expect(ReleaseVersionSchema.safeParse(value).success).toBe(false);
      expect(() => compareVersions(value, "1.0.0")).toThrow();
    }
  );
});

describe("release URLs", () => {
  it("accepts upstream pages and downloads", () => {
    expect(ReleasePageUrlSchema.parse(`${UPSTREAM_RELEASES_URL}/tag/v1.1.0-alpha.1`)).toBeTruthy();
    expect(ReleasePageUrlSchema.parse(`${UPSTREAM_RELEASES_URL}/latest`)).toBeTruthy();
    for (const url of [
      download,
      "https://objects.githubusercontent.com/github-production-release-asset/1/a?X-Amz-Expires=300",
      "https://release-assets.githubusercontent.com/github-production-release-asset/1/a?sig=b%2Bc"
    ])
      expect(ReleaseDownloadUrlSchema.parse(url)).toBe(url);
    expect(UPSTREAM_LATEST_MANIFEST_URL.startsWith(UPSTREAM_RELEASES_URL + "/")).toBe(true);
  });
  it.each([
    download.replace("https", "http"),
    download.replace("github.com", "github.com.evil.example"),
    download.replace("github.com", "evil.example"),
    download.replace("github.com", "github.com:444"),
    download.replace("github.com", "github.com@evil.example"),
    download.replace("//", "//user:secret@"),
    download.replace("Carlos-Requena", "someone-else"),
    download.replace("reque-bots", "reque-bots-evil"),
    download.replace("v1.0.1", ".."),
    download.replace("v1.0.1", "%2e%2e"),
    download.replace("v1.0.1", "..%2f..%2f.."),
    download.replace("/v1.0.1/", "/v1.0.1//"),
    download.replace("/v1.0.1/", "\\v1.0.1\\"),
    download + "#fragment",
    download + "?redirect=evil",
    download + "\n",
    " " + download,
    "https://objects.githubusercontent.com.evil.example/a",
    "https://objects.githubusercontent.com:444/a",
    "https://user@objects.githubusercontent.com/a",
    "https://objects.githubusercontent.com/a/../b",
    "https://objects.githubusercontent.com/a#",
    "http://objects.githubusercontent.com/a",
    "https://raw.githubusercontent.com/Carlos-Requena/reque-bots/main/latest.json",
    "javascript:alert(1)",
    ""
  ])("rejects %j", (url) => {
    expect(ReleaseDownloadUrlSchema.safeParse(url).success).toBe(false);
    expect(ReleasePageUrlSchema.safeParse(url).success).toBe(false);
  });
});

describe("release manifest", () => {
  it("normalizes the version and drops fields it does not know", () => {
    const mobile = { iosUrl: download.replace("app.tar.gz", "ipa"), iosSha256: "a".repeat(64) };
    expect(ReleaseManifestSchema.parse({ ...manifest, mobile, future: true })).toEqual({
      ...manifest,
      version: "1.0.1",
      pub_date: "2026-12-21T12:00:00.000Z",
      mobile
    });
  });
  it.each([
    { ...manifest, version: "newest" },
    { ...manifest, platforms: undefined },
    { ...manifest, platforms: { darwin: manifest.platforms["darwin-aarch64"] } },
    { ...manifest, platforms: { "darwin-aarch64": { url: download } } },
    { ...manifest, platforms: { "darwin-aarch64": { url: download, signature: "" } } },
    { ...manifest, platforms: { "darwin-aarch64": { url: "https://evil.example/a", signature: "c2ln" } } },
    { ...manifest, mobile: { iosUrl: "https://evil.example/a.ipa" } },
    { ...manifest, mobile: { iosSha256: "A".repeat(64) } },
    { ...manifest, pub_date: "yesterday" },
    null
  ])("rejects invalid manifest %#", (value) => {
    expect(ReleaseManifestSchema.safeParse(value).success).toBe(false);
  });
});

describe("update state", () => {
  it("requires the release fields only once an update exists", () => {
    const currentVersion = "1.0.0";
    expect(UpdateStateSchema.safeParse({ status: "idle", currentVersion }).success).toBe(true);
    expect(UpdateStateSchema.safeParse({ status: "available", currentVersion }).success).toBe(false);
    expect(UpdateStateSchema.safeParse({ status: "error", currentVersion }).success).toBe(false);
    expect(
      UpdateStateSchema.safeParse({
        status: "available",
        currentVersion,
        latestVersion: "1.0.1",
        releaseUrl: `${UPSTREAM_RELEASES_URL}/tag/v1.0.1`,
        installMode: "manual"
      }).success
    ).toBe(true);
  });
});
