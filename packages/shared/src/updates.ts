import { z } from "zod";
import { IsoTimestampSchema } from "./time.js";

export const UPSTREAM_REPO = "Carlos-Requena/reque-bots";
export const UPSTREAM_RELEASES_URL = `https://github.com/${UPSTREAM_REPO}/releases`;
export const UPSTREAM_LATEST_MANIFEST_URL = `${UPSTREAM_RELEASES_URL}/latest/download/latest.json`;
export const UPSTREAM_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${UPSTREAM_REPO}/releases/latest`;

const NUMERIC = "(?:0|[1-9]\\d*)";
const PRERELEASE_ID = `(?:${NUMERIC}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION_RE = new RegExp(
  `^v?(${NUMERIC})\\.(${NUMERIC})\\.(${NUMERIC})(?:-(${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*))?$`
);
const RELEASE_PATH_RE = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;
const SIGNED_ASSET_RE =
  /^https:\/\/(?:objects|release-assets)\.githubusercontent\.com(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+(?:\?[A-Za-z0-9._~%&=+/-]*)?$/;

/** Semantic version, stored without the optional leading `v`. */
export const ReleaseVersionSchema = z
  .string()
  .max(64)
  .regex(VERSION_RE, "Use a semantic version such as 1.0.1 or 1.1.0-alpha.1.")
  .transform((value) => value.replace(/^v/, ""));

function compareIdentifiers(a: string, b: string) {
  const numeric = /^\d+$/;
  const [left, right] = [numeric.test(a), numeric.test(b)];
  if (left !== right) return left ? -1 : 1;
  if (left && a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseVersion(value: string) {
  const match = VERSION_RE.exec(value);
  if (!match) throw new Error("Invalid semantic version.");
  return { core: match.slice(1, 4), prerelease: match[4]?.split(".") ?? [] };
}

/** Orders two versions by semver precedence: negative if `a` is older, positive if it is newer. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (const [index, id] of left.core.entries()) {
    const order = compareIdentifiers(id, right.core[index] ?? "0");
    if (order) return order;
  }
  if (!left.prerelease.length || !right.prerelease.length)
    return right.prerelease.length - left.prerelease.length;
  for (const [index, id] of left.prerelease.entries()) {
    const other = right.prerelease[index];
    if (other === undefined) return 1;
    const order = compareIdentifiers(id, other);
    if (order) return order;
  }
  return left.prerelease.length - right.prerelease.length;
}

function upstreamPath(value: string, prefix: string) {
  return value.startsWith(prefix + "/") && RELEASE_PATH_RE.test(value.slice(prefix.length));
}

export const ReleasePageUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => upstreamPath(value, UPSTREAM_RELEASES_URL), "Not an upstream release page.");

export const ReleaseDownloadUrlSchema = z
  .string()
  .max(4096)
  .refine(
    (value) => upstreamPath(value, UPSTREAM_RELEASES_URL + "/download") || SIGNED_ASSET_RE.test(value),
    "Not an upstream release download."
  );

const NotesSchema = z.string().max(125_000);
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

/** `latest.json` in the Tauri updater format. Unknown fields are dropped so that old apps accept newer manifests. */
export const ReleaseManifestSchema = z.object({
  version: ReleaseVersionSchema,
  notes: NotesSchema.optional(),
  pub_date: IsoTimestampSchema.optional(),
  platforms: z.record(
    z.string().regex(/^(?:darwin|linux|windows)-[a-z0-9_]+(?:-[a-z0-9]+)?$/),
    z.object({
      url: ReleaseDownloadUrlSchema,
      signature: z.string().min(1).max(4096).regex(/^[A-Za-z0-9+/=]+$/)
    })
  ),
  mobile: z
    .object({
      iosUrl: ReleaseDownloadUrlSchema.optional(),
      iosSha256: Sha256Schema.optional(),
      minNativeVersion: ReleaseVersionSchema.optional(),
      notes: NotesSchema.optional()
    })
    .optional()
});
export type ReleaseManifest = z.infer<typeof ReleaseManifestSchema>;

/** The fields read from the public GitHub API, the only release source a WebView may fetch across origins. */
export const UpstreamReleaseSchema = z.object({
  tag_name: ReleaseVersionSchema,
  html_url: ReleasePageUrlSchema,
  body: NotesSchema.nullish(),
  published_at: IsoTimestampSchema,
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string() })).max(1000)
});

export const UpdateInstallModeSchema = z.enum(["desktop_auto", "mobile_release", "manual"]);

const current = { currentVersion: ReleaseVersionSchema };
const release = {
  ...current,
  latestVersion: ReleaseVersionSchema,
  notes: NotesSchema.optional(),
  publishedAt: IsoTimestampSchema.optional(),
  releaseUrl: ReleasePageUrlSchema,
  iosDownloadUrl: ReleaseDownloadUrlSchema.optional(),
  installMode: UpdateInstallModeSchema
};
const failure = { ...current, error: z.string().min(1), releaseUrl: ReleasePageUrlSchema.optional() };

export const UpdateStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("idle"), ...current }),
  z.object({ status: z.literal("checking"), ...current }),
  z.object({ status: z.literal("up_to_date"), ...current, checkedAt: IsoTimestampSchema }),
  z.object({ status: z.literal("available"), ...release }),
  z.object({ status: z.literal("downloading"), ...release }),
  z.object({ status: z.literal("ready_to_restart"), ...release }),
  z.object({ status: z.literal("error"), ...failure }),
  z.object({ status: z.literal("unavailable"), ...failure })
]);
export type UpdateState = z.infer<typeof UpdateStateSchema>;
