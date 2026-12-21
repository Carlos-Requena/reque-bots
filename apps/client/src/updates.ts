import { z } from "zod";
import {
  compareVersions,
  ReleaseManifestSchema,
  ReleasePageUrlSchema,
  ReleaseVersionSchema,
  UPSTREAM_LATEST_RELEASE_API_URL,
  UPSTREAM_RELEASES_URL,
  UpstreamReleaseSchema,
  type UpdateState
} from "@requena-bots/shared";
import { iosKeychain, native } from "./access.js";

declare const __APP_VERSION__: string;

const TIMEOUT_MS = 10_000;
const NO_RELEASE = "No published release was found.";
const INVALID = "The published update information is not valid.";

const DesktopReplySchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unconfigured") }),
  z.object({ status: z.literal("no_release") }),
  z.object({ status: z.literal("up_to_date") }),
  z.object({ status: z.literal("available"), manifest: z.unknown() })
]);

function reason(failure: unknown) {
  if (typeof failure === "string") return failure;
  if (failure instanceof TypeError || failure instanceof DOMException)
    return "Cannot reach GitHub. Check your connection and retry.";
  return failure instanceof Error ? failure.message : "The update failed. Retry later.";
}

function valid<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(INVALID);
  return result.data;
}

const upToDate = (currentVersion: string): UpdateState => ({
  status: "up_to_date",
  currentVersion,
  checkedAt: new Date().toISOString()
});

async function installedVersion() {
  const version = await native()?.invoke("app_version").catch(() => undefined);
  return ReleaseVersionSchema.safeParse(version).data ?? __APP_VERSION__;
}

async function readUpstreamRelease(currentVersion: string): Promise<UpdateState> {
  const response = await fetch(UPSTREAM_LATEST_RELEASE_API_URL, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (response.status === 404) return { status: "unavailable", currentVersion, error: NO_RELEASE };
  if (response.status === 403 || response.status === 429)
    throw new Error("GitHub is limiting requests from this network. Retry later.");
  if (!response.ok) throw new Error("GitHub is unavailable. Retry later.");
  const release = valid(UpstreamReleaseSchema, await response.json().catch(() => null));
  if (compareVersions(release.tag_name, currentVersion) <= 0) return upToDate(currentVersion);
  const ios = iosKeychain();
  const ipa = release.assets.find((asset) => asset.name.endsWith(".ipa"))?.browser_download_url;
  return {
    status: "available",
    currentVersion,
    latestVersion: release.tag_name,
    ...(release.body ? { notes: release.body } : {}),
    publishedAt: release.published_at,
    releaseUrl: release.html_url,
    ...(ios && ipa ? { iosDownloadUrl: valid(ReleasePageUrlSchema, ipa) } : {}),
    installMode: ios ? "mobile_release" : "manual"
  };
}

async function findUpdate(currentVersion: string): Promise<UpdateState> {
  const bridge = native();
  if (!bridge || iosKeychain()) return readUpstreamRelease(currentVersion);
  const reply = valid(DesktopReplySchema, await bridge.invoke("check_desktop_update"));
  if (reply.status === "unconfigured") return readUpstreamRelease(currentVersion);
  if (reply.status === "no_release") return { status: "unavailable", currentVersion, error: NO_RELEASE };
  if (reply.status === "up_to_date") return upToDate(currentVersion);
  const manifest = valid(ReleaseManifestSchema, reply.manifest);
  if (compareVersions(manifest.version, currentVersion) <= 0) return upToDate(currentVersion);
  return {
    status: "available",
    currentVersion,
    latestVersion: manifest.version,
    ...(manifest.notes ? { notes: manifest.notes } : {}),
    ...(manifest.pub_date ? { publishedAt: manifest.pub_date } : {}),
    releaseUrl: `${UPSTREAM_RELEASES_URL}/tag/v${manifest.version}`,
    installMode: "desktop_auto"
  };
}

export async function openRelease(url: string) {
  const target = valid(ReleasePageUrlSchema, url);
  const bridge = native();
  if (bridge) await bridge.invoke("open_release_url", { url: target });
  else window.open(target, "_blank", "noopener,noreferrer");
}

export function createUpdates() {
  let state: UpdateState = { status: "idle", currentVersion: __APP_VERSION__ };
  const listeners = new Set<() => void>();

  function set(next: UpdateState) {
    state = next;
    listeners.forEach((notify) => notify());
  }

  async function check(trigger: "startup" | "manual") {
    if (["checking", "downloading", "ready_to_restart"].includes(state.status)) return;
    set({ status: "checking", currentVersion: state.currentVersion });
    const currentVersion = await installedVersion();
    try {
      const next = await findUpdate(currentVersion);
      set(trigger === "startup" && next.status === "unavailable" ? { status: "idle", currentVersion } : next);
    } catch (failure) {
      set(
        trigger === "startup"
          ? { status: "idle", currentVersion }
          : { status: "error", currentVersion, error: reason(failure), releaseUrl: `${UPSTREAM_RELEASES_URL}/latest` }
      );
    }
  }

  async function install() {
    const bridge = native();
    if (!bridge || state.status !== "available" || state.installMode !== "desktop_auto") return;
    const release = state;
    set({ ...release, status: "downloading" });
    try {
      await bridge.invoke("install_desktop_update", { version: release.latestVersion });
      set({ ...release, status: "ready_to_restart" });
    } catch (failure) {
      const { currentVersion, releaseUrl } = release;
      set({ status: "error", currentVersion, error: reason(failure), releaseUrl });
    }
  }

  return {
    check,
    install,
    snapshot: () => state,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => void listeners.delete(notify);
    }
  };
}

export type Updates = ReturnType<typeof createUpdates>;
export const appUpdates = createUpdates();
