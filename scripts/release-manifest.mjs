import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ReleaseManifestSchema, ReleaseVersionSchema, UPSTREAM_RELEASES_URL } from "../packages/shared/dist/index.js";

const TAURI_DIR = "apps/client/src-tauri";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const APP_ICON_URL =
  "https://raw.githubusercontent.com/Carlos-Requena/reque-bots/main/apps/client/src-tauri/icons/icon.png";
const REPO_URL = "https://github.com/Carlos-Requena/reque-bots";

function assertSafeAssetName(name) {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith(".")) {
    throw new Error(`Invalid release asset name '${name}'.`);
  }
}

function decodeMinisign(value) {
  return Buffer.from(value, "base64").toString("utf8").split("\n");
}

function publicKey(raw) {
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

/** Lists what must be fixed before a tag can become a release. */
export function findReleaseProblems({ tag, config, cargoToml }) {
  const problems = [];
  const version = ReleaseVersionSchema.safeParse(config.version).data;
  const cargoVersion = /^version = "([^"]+)"$/m.exec(cargoToml)?.[1];
  if (version === undefined) problems.push(`tauri.conf.json has the invalid version '${config.version}'.`);
  if (tag !== `v${config.version}`)
    problems.push(`The tag '${tag}' does not match version '${config.version}' in tauri.conf.json.`);
  if (cargoVersion !== config.version)
    problems.push(`Cargo.toml has version '${cargoVersion}', but tauri.conf.json has '${config.version}'.`);
  if (!config.plugins?.updater?.pubkey?.trim())
    problems.push("plugins.updater.pubkey in tauri.conf.json is empty. Follow the one-time setup in features/updates.md.");
  return problems;
}

/** Checks an archive the way the installed app will, so a mismatched key fails the release instead of every update. */
export function verifyArchive({ archive, signature, pubkey, version }) {
  const key = Buffer.from(decodeMinisign(pubkey)[1] ?? "", "base64");
  const [, encoded = "", comment = "", global = ""] = decodeMinisign(signature);
  const signed = Buffer.from(encoded, "base64");
  const trusted = comment.replace(/^trusted comment: /, "").trimEnd();
  if (key.length !== 42 || signed.length !== 74) throw new Error("The public key or the signature is malformed.");
  if (!key.subarray(2, 10).equals(signed.subarray(2, 10)))
    throw new Error("The archive was signed with a different key than plugins.updater.pubkey.");
  const ed25519 = publicKey(key.subarray(10));
  const digest = createHash("blake2b512").update(archive).digest();
  const value = signed.subarray(10);
  if (
    signed.toString("latin1", 0, 2) !== "ED" ||
    !verify(null, digest, ed25519, value) ||
    !verify(null, Buffer.concat([value, Buffer.from(trusted)]), ed25519, Buffer.from(global, "base64"))
  )
    throw new Error("The archive signature is not valid.");
  if (!trusted.split("\t").includes(`version:${version}`))
    throw new Error(`The archive was not signed for version ${version}.`);
}

export function buildManifest({ version, notes, pubDate, archiveName, signature, ipa }) {
  assertSafeAssetName(archiveName);
  if (ipa) assertSafeAssetName(ipa.name);
  const asset = (name) => `${UPSTREAM_RELEASES_URL}/download/v${version}/${name}`;
  return ReleaseManifestSchema.parse({
    version,
    notes,
    pub_date: pubDate,
    platforms: { "darwin-aarch64": { url: asset(archiveName), signature } },
    ...(ipa
      ? {
          mobile: {
            iosUrl: asset(ipa.name),
            iosSha256: createHash("sha256").update(ipa.bytes).digest("hex")
          }
        }
      : {})
  });
}

export function buildSideStoreSource({ version, notes, pubDate, identifier, ipa }) {
  ReleaseVersionSchema.parse(version);
  assertSafeAssetName(ipa.name);
  const downloadURL = `${UPSTREAM_RELEASES_URL}/download/v${version}/${ipa.name}`;
  return {
    name: "Requena Bots",
    subtitle: "Personal autonomous bot OS",
    description: "Official releases of Requena Bots for iPhone (SideStore / AltStore).",
    identifier,
    iconURL: APP_ICON_URL,
    website: REPO_URL,
    tintColor: "#2563EB",
    apps: [
      {
        name: "Requena Bots",
        bundleIdentifier: identifier,
        developerName: "Carlos Requena",
        subtitle: "Autonomous bot companions",
        localizedDescription: "Connect to your paired Mac over Tailscale for chat, approvals, and voice calls.",
        iconURL: APP_ICON_URL,
        tintColor: "#2563EB",
        category: "utilities",
        versions: [
          {
            version,
            date: pubDate,
            localizedDescription: notes,
            downloadURL,
            size: ipa.bytes.length,
            minOSVersion: "15.0"
          }
        ],
        appPermissions: {
          privacy: {
            NSCameraUsageDescription: "Scan the one-time pairing code shown on your Mac to connect this iPhone.",
            NSMicrophoneUsageDescription: "Talk to your companion in voice calls and dictate messages. Audio is transcribed on your Mac.",
            NSLocalNetworkUsageDescription: "Connect to your paired Mac on your private network for chat and calls."
          }
        }
      }
    ],
    news: []
  };
}

function main([command, ...args]) {
  const config = JSON.parse(readFileSync(join(TAURI_DIR, "tauri.conf.json"), "utf8"));
  if (command === "check") {
    const problems = findReleaseProblems({
      tag: args[0],
      config,
      cargoToml: readFileSync(join(TAURI_DIR, "Cargo.toml"), "utf8")
    });
    problems.forEach((problem) => console.error(problem));
    return problems.length ? 1 : 0;
  }
  if (command === "build" && args.length >= 3) {
    const [archivePath, notesPath, output, ipaPath] = args;
    const { version } = config;
    const signature = readFileSync(`${archivePath}.sig`, "utf8").trim();
    verifyArchive({ archive: readFileSync(archivePath), signature, pubkey: config.plugins.updater.pubkey, version });
    const notes = readFileSync(notesPath, "utf8").trim();
    const pubDate = new Date().toISOString();
    const ipa = ipaPath ? { name: basename(ipaPath), bytes: readFileSync(ipaPath) } : undefined;
    const manifest = buildManifest({
      version,
      notes,
      pubDate,
      archiveName: basename(archivePath),
      signature,
      ipa
    });
    writeFileSync(output, JSON.stringify(manifest, null, 2) + "\n");
    if (ipa) {
      const source = buildSideStoreSource({ version, notes, pubDate, identifier: config.identifier, ipa });
      writeFileSync(join(dirname(output), "source.json"), JSON.stringify(source, null, 2) + "\n");
    }
    return 0;
  }
  console.error("Usage: release-manifest.mjs check <tag> | build <archive> <notes> <output> [ipa]");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
