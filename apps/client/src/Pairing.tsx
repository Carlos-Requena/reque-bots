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
  type PairingState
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

export function DeviceManager({ api }: { api: Daemon }) {
  const [url, address] = useState("");
  const [invite, show] = useState<Invitation>();
  const [state, set] = useState<PairingState>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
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
  const pending = state?.pending;
  const claim = pending?.claim;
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
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              address(pairingOrigin(url));
              const next = await api.access.invite();
              show(next);
              set({
                devices: state?.devices ?? [],
                pending: { id: next.id, expiresAt: next.expiresAt, claim: null }
              });
            });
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
              value={url}
              onChange={(e) => address(e.target.value)}
            />
          </label>
          <small>
            Use the address shown by Tailscale Serve for this Mac. Both devices need to be on your private
            network.
          </small>
          <button className="primary" disabled={!state || busy || !url.trim()}>
            <QrCode /> Create pairing code
          </button>
        </form>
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
              <QR value={pairingPayload(url, invite.ticket)} />
              <small>On iPhone, open Settings → Scan Mac QR code. Check that the address is {url}.</small>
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

async function scanImage(file: File) {
  if (file.size > 20 * 1024 * 1024 || !file.type.startsWith("image/") || file.type === "image/svg+xml")
    throw new Error("Image too large.");
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1500 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image unavailable.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { readQR } = await import("./qrReader.js");
    return parsePairing(readQR(pixels));
  } finally {
    URL.revokeObjectURL(image.src);
  }
}

export function DeviceJoin({
  connection,
  connect
}: {
  connection: Connection;
  connect: (value: Connection, remember: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const [target, set] = useState<ReturnType<typeof parsePairing>>();
  const [name, rename] = useState("iPhone");
  const [claim, wait] = useState<Claim>();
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
      .catch(() => fail("Choose a clear photo of the pairing QR code up to 20 MB."))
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
      ) : (
        <>
          <input
            ref={input}
            hidden
            type="file"
            accept="image/*"
            capture="environment"
            aria-label="Pairing QR image"
            onChange={(e) => scan(e.currentTarget)}
          />
          <input
            ref={photo}
            hidden
            type="file"
            accept="image/*"
            aria-label="Saved QR image"
            onChange={(e) => scan(e.currentTarget)}
          />
          <button type="button" disabled={busy} className="primary" onClick={() => input.current?.click()}>
            <ScanLine /> Scan Mac QR code
          </button>
          <button type="button" disabled={busy} className="pill" onClick={() => photo.current?.click()}>
            Choose a photo
          </button>
          <small>The photo is read on this device only.</small>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </article>
  );
}
