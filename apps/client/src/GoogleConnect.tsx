import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, KeyRound, Upload } from "lucide-react";
import { Confirm } from "./Controls.js";
import { openGoogle, type GoogleService, type GoogleStatus } from "./access.js";
import type { Daemon } from "./daemonClient.js";
import { describe } from "./useWorkspace.js";

const services = [
  ["gmail", "Gmail", "Find and read email"],
  ["calendar", "Calendar", "Look up events"],
  ["drive", "Drive", "Find files"]
] as const;

export function GoogleConnect({ api }: { api: Daemon }) {
  const [status, set] = useState<GoogleStatus>();
  const [selected, select] = useState<GoogleService[]>([]);
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const [expanded, expand] = useState(false);
  const [link, remember] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    if (busy) return;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await api.access.google();
        if (!active) return;
        set(result);
        if (result.pending) timer = setTimeout(refresh, 1500);
        else {
          remember("");
          if (result.connected) fail("");
        }
      } catch {
        if (active) fail("Cannot check Google access. Reopen the catalog on your Mac to retry.");
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, busy]);

  async function run(task: () => Promise<void>) {
    lock(true);
    fail("");
    try {
      await task();
    } catch (e) {
      fail(describe(e));
    } finally {
      lock(false);
    }
  }

  return (
    <article className="card stack access-card">
      <div className="row wrap">
        <div className="connector-title">
          <span className="connector-icon blue">
            <KeyRound />
          </span>
          <div>
            <h3>Google Workspace</h3>
            <small>
              {status?.connected
                ? status.email || "Google account connected"
                : "One account · Read-only access"}
            </small>
          </div>
        </div>
        {status?.connected && (
          <span className="badge good">
            <Check /> Connected
          </span>
        )}
      </div>
      {status?.pending ? (
        <>
          <small role="status">Finish signing in through your Mac browser, then return here.</small>
          {link && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void run(() => openGoogle(async () => link))}
            >
              <ExternalLink /> Open Google again
            </button>
          )}
          <button
            type="button"
            className="pill"
            disabled={busy}
            onClick={() => void run(async () => set(await api.access.cancelGoogle()))}
          >
            Cancel sign-in
          </button>
        </>
      ) : status?.connected ? (
        <>
          <div className="actions wrap">
            {services
              .filter(([id]) => status.services.includes(id))
              .map(([id, label]) => (
                <span className="badge" key={id}>
                  {label}
                </span>
              ))}
          </div>
          <small>
            Manage access to individual tools in MCP Servers. Disconnect to change accounts or permissions.
          </small>
          <Confirm
            label="Disconnect Google"
            onConfirm={() =>
              void run(async () => {
                set(await api.access.disconnectGoogle());
                select([]);
              })
            }
          />
        </>
      ) : (
        status && (
          <>
            <button
              type="button"
              className="pill"
              aria-expanded={expanded}
              disabled={busy}
              onClick={() => expand(!expanded)}
            >
              {expanded ? "Close setup" : "Connect Google"}
            </button>
            {expanded && (
              <>
                {!status.configured && (
                  <small>
                    One-time setup on your Mac. Enable the Google APIs you need in Google Cloud, then import
                    the OAuth client JSON for a Desktop app. Keep this file private.
                  </small>
                )}
                <input
                  ref={input}
                  hidden
                  type="file"
                  accept=".json,application/json"
                  aria-label="Google Desktop client JSON"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void run(async () => set(await api.access.configureGoogle(file)));
                  }}
                />
                <button
                  type="button"
                  className={status.configured ? "pill" : "primary"}
                  disabled={busy}
                  onClick={() => input.current?.click()}
                >
                  <Upload /> {status.configured ? "Replace Google client JSON" : "Import Google client JSON"}
                </button>
                {status.configured && (
                  <>
                    {services.map(([id, label, hint]) => (
                      <label key={id} className="switch">
                        <span>
                          {label}
                          <small>{hint}</small>
                        </span>
                        <input
                          type="checkbox"
                          checked={selected.includes(id)}
                          disabled={busy}
                          onChange={(e) =>
                            select(
                              e.target.checked ? [...selected, id] : selected.filter((item) => item !== id)
                            )
                          }
                        />
                      </label>
                    ))}
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !selected.length}
                      onClick={() =>
                        void run(() =>
                          openGoogle(async () => {
                            const url = await api.access.startGoogle(selected);
                            remember(url);
                            set({ ...status, pending: true });
                            return url;
                          })
                        )
                      }
                    >
                      <ExternalLink /> Sign in with Google
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )
      )}
      {(error || status?.error) && <small role="alert">{error || status?.error}</small>}
    </article>
  );
}
