import { useEffect, useRef, useState } from "react";
import { QrCode, ScanLine, Smartphone } from "lucide-react";
import { DeviceNameSchema, MAX_DEVICE_NAME_LENGTH } from "@requena-bots/shared";
import { encode } from "uqr";
import {
  forgetDevice,
  iosKeychain,
  pairingOrigin,
  pairingPayload,
  parsePairing,
  saveDevice,
  type Claim,
  type Invitation,
  type PairingState,
  type TailscaleStatus
} from "./access.js";
import { daemonClient, localDaemon, type Connection, type Daemon } from "./daemonClient.js";
import { describe } from "./useWorkspace.js";
import { Confirm, stamp } from "./Controls.js";

function QR({ value }: { value: string }) {
  const { size, data } = encode(value, { ecc: "M", border: 4 });
  const path = data
    .map((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : "")).join(""))
    .join("");
  return (
    <svg
      className="pair-qr"
      role="img"
      aria-label="One-time pairing QR code"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
    >
      <rect fill="white" width={size} height={size} />
      <path d={path} fill="black" />
    </svg>
  );
}

async function readTailscale(api: Daemon) {
  try {
    return await api.access.tailscaleStatus();
  } catch {
    return "unavailable";
  }
}

function readyOrigin(status: TailscaleStatus | string) {
  return typeof status === "object" && status.status === "ready" && status.url
    ? pairingOrigin(status.url)
    : undefined;
}

export function DeviceManager({ api }: { api: Daemon }) {
  const [typed, type] = useState<string>();
  const [tailscale, detect] = useState<TailscaleStatus | "checking" | "unavailable">("checking");
  const [invite, show] = useState<Invitation & { url: string }>();
  const [state, set] = useState<PairingState>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    detect("checking");
    void readTailscale(api).then((next) => {
      if (active) detect(next);
    });
    return () => {
      active = false;
    };
  }, [api]);
  useEffect(() => {
    if (busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.access.devices();
        if (!active) return;
        set(next);
        if (next.pending) timer = setTimeout(refresh, 1500);
        if (!next.pending || next.pending.claim) show(undefined);
      } catch {
        if (active) {
          set(undefined);
          show(undefined);
          fail("Could not check the invitation. Reopen Settings to retry.");
        }
      }
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, busy]);
  async function run(task: () => Promise<void>) {
    fail("");
    lock(true);
    try {
      await task();
    } catch (e) {
      fail(describe(e));
    } finally {
      lock(false);
    }
  }
  async function check() {
    const next = await readTailscale(api);
    detect(next);
    return next;
  }
  async function pair(url: string) {
    const next = await api.access.invite();
    show({ ...next, url });
    set({
      devices: state?.devices ?? [],
      pending: { id: next.id, expiresAt: next.expiresAt, claim: null }
    });
  }
  async function pairReady(status: TailscaleStatus | string) {
    const url = readyOrigin(status);
    if (url) await pair(url);
  }
  async function pairManually() {
    const url = pairingOrigin(address);
    const current = await check();
    if (typeof current === "object" && current.url === url && current.status !== "ready")
      throw new Error("Remote access is not ready at this address yet.");
    await pair(url);
  }
  const pending = state?.pending;
  const claim = pending?.claim;
  const ready = readyOrigin(tailscale);
  const canEnable = typeof tailscale === "object" && tailscale.status === "serve_inactive" && !!tailscale.url;
  const address = typed ?? ready ?? "";
  return (
    <article className="stack card access-card">
      <div className="connector-title">
        <span className="connector-icon blue">
          <Smartphone />
        </span>
        <div>
          <h3>Paired devices</h3>
          <small>Use your bots on a trusted iPhone.</small>
        </div>
      </div>
      {!pending ? (
        <>
          {tailscale === "checking" ? (
            <small role="status">Checking Tailscale…</small>
          ) : tailscale === "unavailable" ? (
            <small role="status">Automatic setup is unavailable. Enter the HTTPS address of this Mac.</small>
          ) : ready ? (
            <>
              <div className="row wrap" role="status">
                <span className="badge good">Remote access ready</span>
                <small>{ready}</small>
              </div>
              <button
                type="button"
                className="primary"
                disabled={!state || busy}
                onClick={() => void run(async () => pairReady(await check()))}
              >
                <QrCode /> Create pairing code
              </button>
              {tailscale.serveMode === "background" && (
                <button
                  type="button"
                  className="pill"
                  disabled={busy}
                  onClick={() => void run(async () => detect(await api.access.disableTailscale()))}
                >
                  Turn off remote access
                </button>
              )}
              {(tailscale.detail || tailscale.serveMode === "foreground") && (
                <small>
                  {tailscale.detail ?? "A Tailscale Serve session in a terminal keeps this address open."}
                </small>
              )}
            </>
          ) : canEnable ? (
            <>
              <small>Reach this Mac from your iPhone over your private Tailscale network.</small>
              <button
                type="button"
                className="primary"
                disabled={!state || busy}
                onClick={() =>
                  void run(async () => {
                    const next = await api.access.enableTailscale();
                    detect(next);
                    await pairReady(next);
                  })
                }
              >
                <QrCode /> {busy ? "Setting up…" : "Enable remote access & create QR"}
              </button>
            </>
          ) : (
            <small role="status">{tailscale.detail ?? "Tailscale is not ready on this Mac."}</small>
          )}
          {tailscale !== "checking" && !ready && !canEnable && (
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await check();
                })
              }
            >
              Check again
            </button>
          )}
          <details key={String(tailscale === "unavailable")} open={tailscale === "unavailable"}>
            <summary>Enter address manually</summary>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void run(pairManually);
              }}
            >
              <label>
                Mac HTTPS address
                <input
                  type="url"
                  required
                  disabled={busy}
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="https://your-mac.your-network.ts.net"
                  value={address}
                  onChange={(e) => type(e.target.value)}
                />
              </label>
              <small>Use a .ts.net or .local address. Both devices need to be on your private network.</small>
              <button className="pill" disabled={!state || busy || !address.trim()}>
                <QrCode /> Create code for this address
              </button>
            </form>
          </details>
        </>
      ) : (
        <>
          {claim ? (
            <>
              <small>
                Only approve if <b>{claim.name}</b> shows this exact code. It will be able to use your bots
                and approve actions.
              </small>
              <strong className="pair-code" role="status">
                {claim.code}
              </strong>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    set(await api.access.approveDevice(pending.id, claim.code));
                    show(undefined);
                  })
                }
              >
                Codes match · Approve device
              </button>
            </>
          ) : invite?.id === pending.id ? (
            <>
              <QR value={pairingPayload(invite.url, invite.ticket)} />
              <small>On iPhone, open Settings → Scan Mac QR code. Check that the address is {invite.url}.</small>
            </>
          ) : (
            <small>A pairing invitation is already open. Cancel it to generate a new QR code.</small>
          )}
          <small>Expires at {new Date(pending.expiresAt).toLocaleTimeString()}</small>
          <button
            type="button"
            className="pill"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                set(await api.access.cancelDevice(pending.id));
                show(undefined);
              })
            }
          >
            Cancel pairing
          </button>
        </>
      )}
      {state?.devices.map((device) => (
        <div key={device.id} className="row wrap item">
          <div>
            <b>{device.name}</b>
            <small>Expires {stamp(device.expiresAt)}</small>
          </div>
          <Confirm
            label="Revoke"
            onConfirm={() => void run(async () => set(await api.access.revokeDevice(device.id)))}
          />
        </div>
      ))}
      {error && <small role="alert">{error}</small>}
    </article>
  );
}

type PairingTarget = ReturnType<typeof parsePairing>;

async function scanImage(file: File) {
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose a photo up to 20 MB.");
  const unreadable = "This image cannot be read. Choose a JPEG or PNG photo.";
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") throw new Error(unreadable);
  const image = new Image();
  image.src = URL.createObjectURL(file);
  let text: string;
  try {
    await image.decode().catch(() => {
      throw new Error(unreadable);
    });
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1500 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error(unreadable);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { readQR } = await import("./qrReader.js");
    text = readQR(pixels);
  } finally {
    URL.revokeObjectURL(image.src);
  }
  if (!text) throw new Error("No QR code found. Choose a sharp photo that shows the whole code.");
  try {
    return parsePairing(text);
  } catch {
    throw new Error("This is not a Requena Bots pairing code. Create one in Settings on your Mac.");
  }
}

function LiveScanner({
  found,
  close
}: {
  found: (target: PairingTarget) => void;
  close: (error?: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [hint, tell] = useState("Point the camera at the QR code on your Mac.");
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function scan(view: HTMLVideoElement) {
      const { classifyQRError, scanCamera } = await import("./qrReader.js");
      if (signal.aborted) return;
      try {
        const target = await scanCamera(view, signal, (text) => {
          try {
            return parsePairing(text);
          } catch {
            tell("Not a Requena Bots pairing code. Point at the one on your Mac.");
            return undefined;
          }
        });
        if (!target || signal.aborted) return;
        navigator.vibrate?.(30);
        found(target);
      } catch (error) {
        if (!signal.aborted) close(classifyQRError(error));
      }
    }
    function hide() {
      if (document.visibilityState !== "hidden") return;
      controller.abort();
      close();
    }
    document.addEventListener("visibilitychange", hide);
    void scan(element).catch(() => {
      if (!signal.aborted) close("The QR reader did not load. Reopen the app and scan again.");
    });
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  return (
    <>
      <div className="qr-scanner">
        <video ref={video} className="qr-scanner-video" aria-label="Camera preview" playsInline muted autoPlay />
        <div className="qr-scanner-frame" aria-hidden="true" />
      </div>
      <small className="qr-scanner-status" role="status">
        {hint}
      </small>
      <button type="button" className="pill" onClick={() => close()}>
        Cancel
      </button>
    </>
  );
}

export function DeviceJoin({
  connection,
  connect
}: {
  connection: Connection;
  connect: (value: Connection, remember: boolean) => void;
}) {
  const photo = useRef<HTMLInputElement>(null);
  const [target, set] = useState<PairingTarget>();
  const [name, rename] = useState("iPhone");
  const [claim, wait] = useState<Claim>();
  const [camera, aim] = useState<"idle" | "scanning" | "failed">("idle");
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  function cancel() {
    task.current?.abort();
    wait(undefined);
    set(undefined);
    lock(false);
    fail("");
  }
  function scan(element: HTMLInputElement) {
    const file = element.files?.[0];
    element.value = "";
    if (!file || busy) return;
    fail("");
    lock(true);
    void scanImage(file)
      .then(set)
      .catch((e: unknown) => fail(describe(e)))
      .finally(() => lock(false));
  }
  async function forget() {
    lock(true);
    fail("");
    try {
      await forgetDevice(connection);
      connect(localDaemon, false);
    } catch {
      fail("Could not forget this Mac. Unlock your device and retry.");
    } finally {
      lock(false);
    }
  }
  async function join() {
    if (!target || busy) return;
    const controller = new AbortController();
    task.current = controller;
    const signal = controller.signal;
    const api = daemonClient({ url: target.url, token: "" }).access;
    lock(true);
    fail("");
    try {
      const current = await api.claim(target.ticket, name.trim(), signal);
      if (signal.aborted) return;
      wait(current);
      while (!signal.aborted && Date.parse(current.expiresAt) > Date.now()) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (signal.aborted) return;
        const result = await api.poll(current.pollToken, signal);
        if (result.status !== "approved") continue;
        if (signal.aborted) return;
        if (Date.parse(result.expiresAt) <= Date.now()) break;
        const device = await saveDevice({ url: target.url, token: result.token });
        if (!signal.aborted) connect(device, false);
        return;
      }
      if (!signal.aborted) fail("Pairing expired. Generate a new QR code on your Mac.");
    } catch {
      if (!signal.aborted)
        fail("Pairing failed. Check your private network and generate a new code on your Mac.");
    } finally {
      if (!signal.aborted) {
        wait(undefined);
        set(undefined);
        lock(false);
      }
    }
  }
  return (
    <article className="card stack access-card">
      <div className="connector-title">
        <span className="connector-icon blue">
          <ScanLine />
        </span>
        <div>
          <h3>{connection.paired ? "Paired Mac" : "Pair with your Mac"}</h3>
          <small>
            {connection.paired ? connection.url : "Open Settings on your Mac to create a pairing code."}
          </small>
        </div>
      </div>
      {connection.paired ? (
        <>
          <small>
            {connection.sessionOnly || !iosKeychain()
              ? "This connection lasts for this session."
              : "This iPhone uses Keychain."}{" "}
            To revoke access, use Settings on your Mac.
          </small>
          {connection.sessionOnly && iosKeychain() && (
            <small role="alert">Keychain unavailable. Pair again after you reopen the app.</small>
          )}
          {!busy && <Confirm label="Forget Mac" onConfirm={() => void forget()} />}
        </>
      ) : target ? (
        <>
          <small>Check this matches the HTTPS address shown on your Mac.</small>
          <b>{target.url}</b>
          {claim ? (
            <>
              <strong className="pair-code" role="status">
                {claim.code}
              </strong>
              <small>Check that both codes match, then approve this device on your Mac.</small>
            </>
          ) : (
            <>
              <label>
                Device name
                <input
                  value={name}
                  disabled={busy}
                  maxLength={MAX_DEVICE_NAME_LENGTH}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="primary"
                disabled={busy || !DeviceNameSchema.safeParse(name).success}
                onClick={() => void join()}
              >
                Request access
              </button>
            </>
          )}
          <button type="button" className="pill" onClick={cancel}>
            Cancel
          </button>
        </>
      ) : camera === "scanning" ? (
        <LiveScanner
          found={(next) => {
            aim("idle");
            set(next);
          }}
          close={(problem = "") => {
            aim(problem ? "failed" : "idle");
            fail(problem);
          }}
        />
      ) : (
        <>
          <input
            ref={photo}
            hidden
            type="file"
            accept="image/*"
            aria-label="Saved QR image"
            onChange={(e) => scan(e.currentTarget)}
          />
          <button
            type="button"
            disabled={busy}
            className={camera === "failed" ? "pill" : "primary"}
            onClick={() => {
              fail("");
              aim("scanning");
            }}
          >
            <ScanLine /> Scan Mac QR code
          </button>
          <button
            type="button"
            disabled={busy}
            className={camera === "failed" ? "primary" : "pill"}
            onClick={() => photo.current?.click()}
          >
            Choose a photo
          </button>
          <small>The camera and photos are read on this device only.</small>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </article>
  );
}
