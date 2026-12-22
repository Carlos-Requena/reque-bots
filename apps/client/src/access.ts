import { z } from "zod";
import {
  GoogleStatusSchema as google,
  ConfigureGoogleRequestSchema,
  StartGoogleResultSchema,
  PairingSecretSchema as ticket,
  PairingStateSchema as pairing,
  PairingStartResponseSchema as invitation,
  PairingClaimResponseSchema as claim,
  PairingPollResponseSchema as poll,
  TailscaleStatusSchema as tailscaleStatusSchema,
  type GoogleService
} from "@requena-bots/shared";
export type { GoogleService, GoogleStatus, TailscaleStatus } from "@requena-bots/shared";
import type { Connection } from "./daemonClient.js";
export type PairingState = z.infer<typeof pairing>;
export type Invitation = z.infer<typeof invitation>;
export type Claim = z.infer<typeof claim>;
const googleDesktopFile = z.object({
  installed: z.object({
    client_id: ConfigureGoogleRequestSchema.shape.clientId,
    client_secret: ConfigureGoogleRequestSchema.shape.clientSecret
  })
});

export function pairingOrigin(value: string) {
  const input = value.trim();
  const url = URL.canParse(input) ? new URL(input) : null;
  if (
    !url ||
    !/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/?$/i.test(input) ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.hash ||
    url.search ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(ts\.net|local)$/.test(url.hostname) ||
    url.port === "0"
  )
    throw new Error("Escribe la dirección HTTPS de tu Mac en Tailscale o .local, sin nada detrás.");
  return url.origin;
}

export function pairingPayload(url: string, value: string) {
  return JSON.stringify({ type: "requena-pair-v1", url: pairingOrigin(url), ticket: ticket.parse(value) });
}

export function parsePairing(text: string) {
  if (text.length > 1024) throw new Error("Ese código no vale.");
  const data = z
    .object({ type: z.literal("requena-pair-v1"), url: z.string(), ticket })
    .strict()
    .parse(JSON.parse(text));
  return { url: pairingOrigin(data.url), ticket: data.ticket };
}

export function googleUrl(value: unknown) {
  const url = new URL(StartGoogleResultSchema.parse(value).url);
  if (
    url.origin !== "https://accounts.google.com" ||
    url.pathname !== "/o/oauth2/v2/auth" ||
    url.username ||
    url.password ||
    url.href.includes("#")
  )
    throw new Error("La dirección de Google no vale.");
  return url.href;
}

type Request = (path: string, method?: string, data?: unknown, signal?: AbortSignal) => Promise<unknown>;

export function access(json: Request) {
  const change = async (action: string, data: unknown = {}) =>
    pairing.parse(await json("pairing/" + action, "POST", data));
  return {
    google: async () => google.parse(await json("google")),
    configureGoogle: async (file: File) => {
      if (file.size > 32768) throw new Error("Elige el JSON de «Desktop app» que descargaste de Google.");
      let installed;
      try {
        installed = googleDesktopFile.parse(JSON.parse(await file.text())).installed;
      } catch {
        throw new Error("Elige el JSON de «Desktop app» que descargaste de Google.");
      }
      return google.parse(
        await json("google/configure", "POST", {
          clientId: installed.client_id,
          clientSecret: installed.client_secret
        })
      );
    },
    startGoogle: async (services: GoogleService[]) =>
      googleUrl(await json("google/start", "POST", { services })),
    cancelGoogle: async () => google.parse(await json("google/cancel", "POST", {})),
    disconnectGoogle: async () => google.parse(await json("google/disconnect", "POST", {})),
    tailscaleStatus: async () => tailscaleStatusSchema.parse(await json("pairing/tailscale")),
    enableTailscale: async () =>
      tailscaleStatusSchema.parse(await json("pairing/tailscale/enable", "POST", {})),
    disableTailscale: async () =>
      tailscaleStatusSchema.parse(await json("pairing/tailscale/disable", "POST", {})),
    devices: async () => pairing.parse(await json("pairing")),
    invite: async () => invitation.parse(await json("pairing/start", "POST", {})),
    approveDevice: (id: string, code: string) => change("approve", { id, code }),
    cancelDevice: (id: string) => change("cancel", { id }),
    revokeDevice: (id: string) => change("revoke", { id }),
    claim: async (ticket: string, name: string, signal: AbortSignal) =>
      claim.parse(await json("pairing/claim", "POST", { ticket, name }, signal)),
    poll: async (pollToken: string, signal: AbortSignal) =>
      poll.parse(await json("pairing/poll", "POST", { pollToken }, signal))
  };
}

export function native() {
  const bridge: unknown = Reflect.get(globalThis, "__TAURI_INTERNALS__");
  if (bridge && typeof bridge === "object" && "invoke" in bridge && typeof bridge.invoke === "function")
    return bridge as { invoke: (command: string, data?: Record<string, string>) => Promise<unknown> };
  return undefined;
}

export function iosKeychain() {
  return (
    !!native() &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
  );
}

export async function restoreDevice(connection: Connection): Promise<Connection> {
  if (!connection.paired) return connection;
  const url = pairingOrigin(connection.url);
  if (connection.token) return { ...connection, url, token: ticket.parse(connection.token) };
  if (!iosKeychain() || connection.sessionOnly)
    throw new Error("Este emparejamiento ha terminado. Olvida este Mac y escanea otro código.");
  let saved: unknown;
  try {
    saved = await native()?.invoke("paired_token", { url });
  } catch {
    throw new Error("No se puede leer el llavero. Desbloquea el iPhone y prueba otra vez.");
  }
  const token = ticket.safeParse(saved);
  if (!token.success) throw new Error("El emparejamiento no está en el llavero. Olvida este Mac y escanea otro código.");
  return { ...connection, url, token: token.data };
}

export async function saveDevice(connection: Connection): Promise<Connection> {
  const device = { url: pairingOrigin(connection.url), token: ticket.parse(connection.token) };
  const bridge = native();
  if (!bridge || !iosKeychain()) return { ...device, paired: true, sessionOnly: true };
  try {
    await bridge.invoke("save_pairing", device);
    return { ...device, paired: true };
  } catch {
    return { ...device, paired: true, sessionOnly: true };
  }
}

export async function forgetDevice(connection: Connection) {
  if (!connection.sessionOnly && iosKeychain()) await native()?.invoke("forget_pairing");
}

export async function openGoogle(start: () => Promise<string>) {
  const bridge = native();
  if (bridge) {
    const url = googleUrl({ url: await start() });
    try {
      await bridge.invoke("open_google", { url });
    } catch {
      throw new Error("No se ha abierto el navegador de tu Mac. Pulsa Abrir Google otra vez.");
    }
    return;
  }
  const popup = window.open("about:blank", "_blank");
  if (popup) popup.opener = null;
  try {
    const url = googleUrl({ url: await start() });
    if (!popup || popup.closed) throw new Error("Permite las ventanas emergentes y pulsa Abrir Google otra vez.");
    popup.location.replace(url);
  } catch (error) {
    popup?.close();
    throw error;
  }
}
