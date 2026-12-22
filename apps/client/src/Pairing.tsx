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
import { networkText } from "./auditWords.js";
import { clock } from "./look/when.js";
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
      aria-label="Código QR de un solo uso"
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
          fail("No se ha podido comprobar el código. Abre esto otra vez.");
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
      throw new Error("Tu Mac aún no responde en esa dirección.");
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
          <h3>Aparatos emparejados</h3>
          <small>Usa tus bots en tu iPhone.</small>
        </div>
      </div>
      {!pending ? (
        <>
          {tailscale === "checking" ? (
            <small role="status">Mirando Tailscale</small>
          ) : tailscale === "unavailable" ? (
            <small role="status">No se puede hacer solo. Escribe la dirección HTTPS de este Mac.</small>
          ) : ready ? (
            <>
              <div className="row wrap" role="status">
                <span className="badge good">Listo para emparejar</span>
                <small>{ready}</small>
              </div>
              <button
                type="button"
                className="primary"
                disabled={!state || busy}
                onClick={() => void run(async () => pairReady(await check()))}
              >
                <QrCode /> Crear código
              </button>
              {tailscale.serveMode === "background" && (
                <button
                  type="button"
                  className="pill"
                  disabled={busy}
                  onClick={() => void run(async () => detect(await api.access.disableTailscale()))}
                >
                  Apagar el acceso desde fuera
                </button>
              )}
              {(tailscale.detail || tailscale.serveMode === "foreground") && (
                <small>
                  {tailscale.detail ? networkText(tailscale.detail) : "Una ventana de la terminal con Tailscale Serve mantiene abierta esta dirección."}
                </small>
              )}
            </>
          ) : canEnable ? (
            <>
              <small>Llega a este Mac desde tu iPhone por tu red privada de Tailscale.</small>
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
                <QrCode /> {busy ? "Preparando" : "Permitirlo y crear el código"}
              </button>
            </>
          ) : (
            <small role="status">{tailscale.detail ? networkText(tailscale.detail) : "Tailscale no está listo en este Mac."}</small>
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
              Mirar otra vez
            </button>
          )}
          <details key={String(tailscale === "unavailable")} open={tailscale === "unavailable"}>
            <summary>Escribir la dirección a mano</summary>
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void run(pairManually);
              }}
            >
              <label>
                Dirección HTTPS del Mac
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
              <small>Usa una dirección .ts.net o .local. Los dos aparatos tienen que estar en tu red privada.</small>
              <button className="pill" disabled={!state || busy || !address.trim()}>
                <QrCode /> Usar esa dirección
              </button>
            </form>
          </details>
        </>
      ) : (
        <>
          {claim ? (
            <>
              <small>
                Acéptalo solo si <b>{claim.name}</b> enseña este mismo código. Podrá usar tus bots y dar permisos.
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
                Es el mismo. Aceptar
              </button>
            </>
          ) : invite?.id === pending.id ? (
            <>
              <QR value={pairingPayload(invite.url, invite.ticket)} />
              <small>En el iPhone, abre Ajustes, Conexión, y escanea este código. Comprueba que la dirección es {invite.url}.</small>
            </>
          ) : (
            <small>Ya hay un código abierto. Cancélalo para crear otro.</small>
          )}
          <small>Caduca a las {clock(new Date(pending.expiresAt))}</small>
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
            Cancelar
          </button>
        </>
      )}
      {state?.devices.map((device) => (
        <div key={device.id} className="row wrap item">
          <div>
            <b>{device.name}</b>
            <small>Caduca {stamp(device.expiresAt)}</small>
          </div>
          <Confirm
            label="Quitarle el acceso"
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
  if (file.size > 20 * 1024 * 1024) throw new Error("Elige una foto de hasta 20 MB.");
  const unreadable = "Esta imagen no se puede leer. Elige una foto JPEG o PNG.";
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
  if (!text) throw new Error("No se ve ningún código. Elige una foto nítida en la que salga entero.");
  try {
    return parsePairing(text);
  } catch {
    throw new Error("Ese código no es de Requena Bots. Crea uno en los Ajustes de tu Mac.");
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
  const [hint, tell] = useState("Apunta la cámara al código de tu Mac.");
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
            tell("Ese no es. Apunta al código de tu Mac.");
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
      if (!signal.aborted) close("El lector no se ha cargado. Abre la app otra vez.");
    });
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", hide);
    };
  }, []);
  return (
    <>
      <div className="qr-scanner">
        <video ref={video} className="qr-scanner-video" aria-label="Imagen de la cámara" playsInline muted autoPlay />
        <div className="qr-scanner-frame" aria-hidden="true" />
      </div>
      <small className="qr-scanner-status" role="status">
        {hint}
      </small>
      <button type="button" className="pill" onClick={() => close()}>
        Cancelar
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
      fail("No se ha podido olvidar este Mac. Desbloquea el iPhone y prueba otra vez.");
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
      if (!signal.aborted) fail("El código ha caducado. Crea otro en tu Mac.");
    } catch {
      if (!signal.aborted)
        fail("No se han emparejado. Revisa tu red privada y crea otro código en tu Mac.");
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
          <h3>{connection.paired ? "Mac emparejado" : "Emparejar con tu Mac"}</h3>
          <small>
            {connection.paired ? connection.url : "Abre Ajustes en tu Mac para crear un código."}
          </small>
        </div>
      </div>
      {connection.paired ? (
        <>
          <small>
            {connection.sessionOnly || !iosKeychain()
              ? "Vale solo hasta que cierres la app."
              : "Guardado en el llavero de este iPhone."}{" "}
            Para quitarle el acceso, usa los Ajustes de tu Mac.
          </small>
          {connection.sessionOnly && iosKeychain() && (
            <small role="alert">El llavero no responde. Tendrás que emparejar otra vez al abrir la app.</small>
          )}
          {!busy && <Confirm label="Olvidar este Mac" onConfirm={() => void forget()} />}
        </>
      ) : target ? (
        <>
          <small>Comprueba que es la dirección que sale en tu Mac.</small>
          <b>{target.url}</b>
          {claim ? (
            <>
              <strong className="pair-code" role="status">
                {claim.code}
              </strong>
              <small>Mira que los dos códigos sean iguales y acéptalo en tu Mac.</small>
            </>
          ) : (
            <>
              <label>
                Nombre de este aparato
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
                Pedir acceso
              </button>
            </>
          )}
          <button type="button" className="pill" onClick={cancel}>
            Cancelar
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
            aria-label="Foto del código"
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
            <ScanLine /> Escanear el código del Mac
          </button>
          <button
            type="button"
            disabled={busy}
            className={camera === "failed" ? "primary" : "pill"}
            onClick={() => photo.current?.click()}
          >
            Elegir una foto
          </button>
          <small>La cámara y las fotos solo se leen aquí.</small>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </article>
  );
}
