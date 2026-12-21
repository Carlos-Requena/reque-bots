import { useState, useSyncExternalStore } from "react";
import { Download, ExternalLink, RefreshCw, X } from "lucide-react";
import type { UpdateState } from "@requena-bots/shared";
import { appUpdates, openRelease, type Updates } from "./updates.js";

const DISMISSED_KEY = "requena.update.dismissed";

function readDismissed() {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function saveDismissed(version: string) {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    return;
  }
}

const guidance = {
  desktop_auto: "Your Mac checks the release signature before it installs anything. Requena Bots then restarts.",
  mobile_release:
    "Apple does not let an app replace itself. Install the new version from the release page with SideStore or AltStore, or from TestFlight if you use it.",
  manual: "This build cannot install updates by itself. Get the new version from the release page."
};

function useUpdates(updates: Updates) {
  return useSyncExternalStore(updates.subscribe, updates.snapshot, updates.snapshot);
}

function headline(state: UpdateState) {
  switch (state.status) {
    case "idle":
      return "Not checked yet.";
    case "checking":
      return "Checking for updates…";
    case "up_to_date":
      return "Up to date · Checked " + new Date(state.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    case "available":
      return `Version ${state.latestVersion} is available.`;
    case "downloading":
      return `Downloading version ${state.latestVersion}…`;
    case "ready_to_restart":
      return `Version ${state.latestVersion} is installed. Restarting… If the app stays open, quit and open it again.`;
    case "unavailable":
      return state.error;
    case "error":
      return "";
  }
}

export function UpdatesCard({ updates = appUpdates }: { updates?: Updates }) {
  const state = useUpdates(updates);
  const [openError, setOpenError] = useState("");
  const release = "latestVersion" in state ? state : null;
  const busy = state.status === "checking" || state.status === "downloading" || state.status === "ready_to_restart";
  const link = "releaseUrl" in state ? state.releaseUrl : undefined;
  function open(url: string) {
    setOpenError("");
    openRelease(url).catch(() => setOpenError("Could not open the browser. Retry."));
  }
  return (
    <article className="card shortcut" aria-busy={busy}>
      <h3><Download />Updates</h3>
      <small>Installed version {state.currentVersion}</small>
      <small role="status">{headline(state)}</small>
      {state.status === "error" && <small role="alert">{state.error}</small>}
      {release && <>
        {release.publishedAt && <small>Published {new Date(release.publishedAt).toLocaleDateString()}</small>}
        {release.notes && <details><summary>Release notes</summary><pre>{release.notes}</pre></details>}
        <small>{guidance[release.installMode]}</small>
      </>}
      <div className="actions wrap">
        {release?.installMode === "desktop_auto" && (
          <button className="primary" disabled={busy} onClick={() => void updates.install()}>
            <Download />{state.status === "downloading" ? "Downloading…" : "Download & restart"}
          </button>
        )}
        {link && (
          <button className={release && release.installMode !== "desktop_auto" ? "primary" : "pill"} onClick={() => open(link)}>
            <ExternalLink />Open release
          </button>
        )}
        {release?.iosDownloadUrl && (
          <button className="pill" onClick={() => open(release.iosDownloadUrl ?? release.releaseUrl)}>
            <Download />Download .ipa
          </button>
        )}
        <button className="pill" disabled={busy} onClick={() => void updates.check("manual")}>
          <RefreshCw />Check for updates
        </button>
      </div>
      {openError && <small role="alert">{openError}</small>}
    </article>
  );
}

export function UpdateNotice({ open, updates = appUpdates }: { open: () => void; updates?: Updates }) {
  const state = useUpdates(updates);
  const [dismissed, dismiss] = useState(readDismissed);
  if (state.status !== "available" || state.latestVersion === dismissed) return null;
  const { latestVersion } = state;
  return (
    <div className="banner" role="status">
      Version {latestVersion} is available.
      <button className="pill" onClick={open}>View update</button>
      <button className="icon" title="Dismiss update notice" onClick={() => {
        saveDismissed(latestVersion);
        dismiss(latestVersion);
      }}><X /></button>
    </div>
  );
}
