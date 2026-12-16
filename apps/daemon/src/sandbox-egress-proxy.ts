import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  request as httpRequest,
  STATUS_CODES,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse
} from "node:http";
import { connect, isIP, type Socket } from "node:net";
import { pipeline, type Duplex } from "node:stream";
import {
  isPublicIpAddress,
  resolveHostAddresses,
  type EgressResolver
} from "@requena-bots/control-plane";
import { canonicalizeAllowedHosts } from "@requena-bots/sandbox";
import type { SandboxZoneSpec } from "@requena-bots/shared";
import { ClientHelloReader } from "./tls-client-hello.js";

/** Opens a TCP connection to one validated address. It must not resolve any name. */
export type PinnedConnector = (address: { readonly host: string; readonly port: number }) => Socket;

export interface BlockedEgress {
  readonly zoneId: string;
  readonly destination: string;
  readonly reason: string;
}

/** The stored policy of a zone, as it is right now. */
export type ZonePolicy = Pick<SandboxZoneSpec, "networkPolicy" | "allowedHosts">;

/**
 * `bindHost` is loopback by default. `0.0.0.0` is for hosts whose containers cannot reach loopback,
 * and is safe only because every request needs the token of its zone. `readPolicy` returns the stored
 * policy of a zone, or undefined for an unknown one, which then has no egress. Without it, the hosts
 * given to `openZone` are the policy. `clientHelloTimeoutMs` bounds how long a tunnel may take to
 * name its server. `allowedPortsForTests` adds ports to 80 and 443. `resolveHost` and `connectPinned`
 * replace DNS and TCP in tests; every resolved address is still checked before `connectPinned` sees
 * it.
 */
export interface SandboxEgressProxyOptions {
  readonly readPolicy?: (zoneId: string) => ZonePolicy | undefined;
  readonly clientHelloTimeoutMs?: number;
  readonly bindHost?: "127.0.0.1" | "0.0.0.0";
  readonly resolveHost?: EgressResolver;
  readonly connectPinned?: PinnedConnector;
  readonly allowedPortsForTests?: readonly number[];
  readonly onBlocked?: (attempt: BlockedEgress) => void;
}

/** How one zone reaches the proxy: `http://<username>:<token>@<proxy>:<port>`. */
export interface ZoneEgressAccess {
  readonly username: string;
  readonly token: string;
  readonly port: number;
}

interface ZoneTunnel {
  readonly host: string;
  readonly sockets: Duplex[];
}

interface ZoneEntry {
  readonly zoneId: string;
  readonly token: string;
  readonly credentialDigest: Buffer;
  readonly tunnels: Set<ZoneTunnel>;
  allowedHosts: ReadonlySet<string>;
  isOpen: boolean;
  blockedInWindow: number;
  windowStartedAt: number;
}

interface Destination {
  readonly host: string;
  readonly port: number;
}

interface PendingTunnel {
  readonly client: Duplex;
  readonly upstream: Socket;
  readonly head: Buffer;
  readonly onRefused: (reason: string) => void;
}

const USERNAME = "zone";
const AUTHENTICATE = 'Basic realm="requena-zone"';
const AUTHORITY_RE = /^([A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?$/;
const ABSOLUTE_HTTP_RE = /^http:\/\/([^/?#\\]+)([/?][^#\\\s]*)?$/i;
const WEB_PORTS = [80, 443];
const RESOLVE_TIMEOUT_MS = 5_000;
const CONNECT_TIMEOUT_MS = 10_000;
const CLIENT_HELLO_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 5 * 60_000;
const MAX_TUNNELS_PER_ZONE = 128;
const MAX_REPORTS_PER_MINUTE = 60;
const POLICY_CHANGED = "The policy of this zone changed.";
const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
];

class EgressRefusal extends Error {
  constructor(
    readonly status: 403 | 502 | 503,
    message: string
  ) {
    super(message);
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function parseAuthority(authority: string, defaultPort: number | undefined): Destination {
  const [, host, port] = AUTHORITY_RE.exec(authority) ?? [];
  const portNumber = port === undefined ? defaultPort : Number(port);
  if (host === undefined || portNumber === undefined) {
    throw new EgressRefusal(403, "The destination is not a plain DNS name and port.");
  }
  try {
    const [canonical] = canonicalizeAllowedHosts([host]);
    return { host: canonical ?? "", port: portNumber };
  } catch {
    throw new EgressRefusal(403, "The destination is not a public DNS name.");
  }
}

const PROTECTED_HEADERS = new Set(["content-length", "host"]);
const DECIMAL_LENGTH_RE = /^\d+$/;
const CHUNKED_RE = /^chunked$/i;
const BODYLESS_METHODS = new Set(["HEAD", "TRACE"]);

interface RequestFraming {
  readonly hasBody: boolean;
  readonly headers: OutgoingHttpHeaders;
}

function forwardedHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const listed = (headers.connection ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0 && !PROTECTED_HEADERS.has(name));
  const dropped = new Set([...HOP_BY_HOP_HEADERS, ...listed]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !dropped.has(name)));
}

function parseRequestFraming(request: IncomingMessage): RequestFraming {
  if (request.headers.upgrade !== undefined) {
    throw new EgressRefusal(403, "Protocol upgrades are not allowed on plain HTTP.");
  }
  const contentLength = request.headers["content-length"];
  const transferEncoding = request.headers["transfer-encoding"];
  if (contentLength !== undefined && transferEncoding !== undefined) {
    throw new EgressRefusal(403, "Ambiguous HTTP request framing is not allowed.");
  }
  const method = (request.method ?? "GET").toUpperCase();
  if (transferEncoding !== undefined) {
    const value = Array.isArray(transferEncoding) ? "" : transferEncoding.trim();
    if (!CHUNKED_RE.test(value) || BODYLESS_METHODS.has(method)) {
      throw new EgressRefusal(403, "Unsupported HTTP transfer encoding.");
    }
    return { hasBody: true, headers: { "transfer-encoding": "chunked" } };
  }
  if (contentLength !== undefined) {
    const value = Array.isArray(contentLength) ? "" : contentLength.trim();
    if (!DECIMAL_LENGTH_RE.test(value)) {
      throw new EgressRefusal(403, "Invalid Content-Length header.");
    }
    const length = Number(value);
    if (!Number.isSafeInteger(length) || (length > 0 && BODYLESS_METHODS.has(method))) {
      throw new EgressRefusal(403, "Invalid Content-Length header.");
    }
    return { hasBody: length > 0, headers: { "content-length": value } };
  }
  return { hasBody: false, headers: {} };
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new EgressRefusal(502, message)), timeoutMs);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * HTTP and HTTPS `CONNECT` proxy that gives a sandbox zone egress to its allowlist and nothing else.
 *
 * - Every request needs the random token of its zone, compared in constant time, or it gets 407. The
 *   token selects the allowlist, so a zone can never use the one of another zone.
 * - Only canonical DNS names on the allowlist pass, on ports 80 and 443. IP addresses, local names,
 *   and URLs with credentials are refused with 403 and reported through `onBlocked`.
 * - The name is resolved once. If a single address is not public, the request is refused before any
 *   connection. Otherwise the proxy connects to those validated addresses and never resolves again.
 *   It reads the policy of the zone again after the lookup and before each connection attempt.
 * - A tunnel must start with a TLS ClientHello that names exactly the host of its `CONNECT` request.
 *   Nothing reaches the destination before that check, and anything else ends the tunnel and is
 *   reported through `onBlocked`. Plain HTTP must use the proxy form with a full URL instead.
 * - TLS stays end to end, so the proxy sees the server name of a tunnel but not its content. It
 *   neither adds nor knows any vault secret. The `Host` header inside the encrypted stream stays
 *   invisible, so a server that ignores a mismatch with its TLS name can still serve another site.
 * - `openZone` starts the listener if needed. `suspendZone` ends the connections of a zone and
 *   refuses its token until the zone opens again.
 */
export class SandboxEgressProxy {
  private readonly server = createServer();
  private readonly zones = new Map<string, ZoneEntry>();
  private readonly clients = new Set<Socket>();
  private readonly allowedPorts: ReadonlySet<number>;
  private readonly resolveHost: EgressResolver;
  private readonly connectPinned: PinnedConnector;
  private listening: Promise<number> | undefined;
  private isClosed = false;

  constructor(private readonly options: SandboxEgressProxyOptions = {}) {
    this.allowedPorts = new Set([...WEB_PORTS, ...(options.allowedPortsForTests ?? [])]);
    this.resolveHost = options.resolveHost ?? resolveHostAddresses;
    this.connectPinned = options.connectPinned ?? ((address) => connect(address));
    this.server.on("connection", (socket) => {
      this.clients.add(socket);
      socket.on("close", () => this.clients.delete(socket));
    });
    this.server.on("request", (request, response) => void this.handleRequest(request, response));
    this.server.on("connect", (request, socket, head) => {
      void this.handleConnect(request, socket, head);
    });
  }

  async openZone(zoneId: string, allowedHosts: readonly string[]): Promise<ZoneEgressAccess> {
    const hosts = new Set(canonicalizeAllowedHosts(allowedHosts));
    const port = await this.listen();
    const zone = this.zones.get(zoneId) ?? this.createZone(zoneId);
    zone.allowedHosts = hosts;
    zone.isOpen = true;
    for (const tunnel of zone.tunnels) {
      if (!hosts.has(tunnel.host)) {
        this.endTunnel(tunnel);
      }
    }
    return { username: USERNAME, token: zone.token, port };
  }

  suspendZone(zoneId: string): void {
    const zone = this.zones.get(zoneId);
    if (zone !== undefined) {
      zone.isOpen = false;
      zone.tunnels.forEach((tunnel) => this.endTunnel(tunnel));
    }
  }

  async close(): Promise<void> {
    this.isClosed = true;
    for (const zoneId of this.zones.keys()) {
      this.suspendZone(zoneId);
    }
    await this.listening?.catch(() => undefined);
    if (this.server.listening) {
      const closed = once(this.server, "close");
      this.server.close();
      this.clients.forEach((socket) => socket.destroy());
      await closed;
    }
  }

  private listen(): Promise<number> {
    if (this.isClosed) {
      return Promise.reject(new Error("The sandbox egress proxy is closed."));
    }
    this.listening ??= (async () => {
      this.server.listen(0, this.options.bindHost ?? "127.0.0.1");
      await once(this.server, "listening");
      const address = this.server.address();
      if (address === null || typeof address === "string") {
        throw new Error("The sandbox egress proxy did not bind to a TCP port.");
      }
      return address.port;
    })();
    return this.listening;
  }

  private createZone(zoneId: string): ZoneEntry {
    const token = randomBytes(32).toString("hex");
    const zone: ZoneEntry = {
      zoneId,
      token,
      credentialDigest: digest(`${USERNAME}:${token}`),
      tunnels: new Set(),
      allowedHosts: new Set(),
      isOpen: false,
      blockedInWindow: 0,
      windowStartedAt: 0
    };
    this.zones.set(zoneId, zone);
    return zone;
  }

  private authenticate(header: string | undefined): ZoneEntry | undefined {
    const encoded = /^Basic +([A-Za-z0-9+/=]+)$/i.exec(header ?? "")?.[1] ?? "";
    const presented = digest(Buffer.from(encoded, "base64").toString("utf8"));
    let match: ZoneEntry | undefined;
    for (const zone of this.zones.values()) {
      if (timingSafeEqual(presented, zone.credentialDigest) && zone.isOpen) {
        match = zone;
      }
    }
    return match;
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const zone = this.authenticate(request.headers["proxy-authorization"]);
    if (zone === undefined) {
      response.writeHead(407, { "Proxy-Authenticate": AUTHENTICATE, Connection: "close" }).end();
      return;
    }
    try {
      const framing = parseRequestFraming(request);
      const [, authority = "", path = "/"] = ABSOLUTE_HTTP_RE.exec(request.url ?? "") ?? [];
      const { tunnel, upstream } = await this.open(zone, () => parseAuthority(authority, 80));
      tunnel.sockets.push(request.socket);
      const outgoing = httpRequest({
        method: request.method,
        path: path.startsWith("?") ? `/${path}` : path,
        headers: {
          ...forwardedHeaders(request.headers),
          ...framing.headers,
          host: authority.toLowerCase(),
          connection: "close"
        },
        setHost: false,
        createConnection: () => upstream
      });
      outgoing.on("response", (incoming) => {
        response.writeHead(incoming.statusCode ?? 502, forwardedHeaders(incoming.headers));
        pipeline(incoming, response, () => undefined);
      });
      outgoing.on("error", () => {
        if (response.headersSent) {
          response.destroy();
        } else {
          this.answer(response, new EgressRefusal(502, "The destination did not answer."));
        }
      });
      response.on("close", () => {
        outgoing.destroy();
        zone.tunnels.delete(tunnel);
      });
      if (framing.hasBody) {
        pipeline(request, outgoing, () => undefined);
      } else {
        request.resume();
        outgoing.end();
      }
    } catch (error) {
      request.resume();
      this.answer(response, this.report(zone, request.url, error));
    }
  }

  private async handleConnect(
    request: IncomingMessage,
    client: Duplex,
    head: Buffer
  ): Promise<void> {
    client.on("error", () => client.destroy());
    const refuse = (status: number, message: string, headers = ""): void => {
      client.end(
        `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\n${headers}Content-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(message)}\r\nConnection: close\r\n\r\n${message}`
      );
    };
    const zone = this.authenticate(request.headers["proxy-authorization"]);
    if (zone === undefined) {
      refuse(407, "", `Proxy-Authenticate: ${AUTHENTICATE}\r\n`);
      return;
    }
    try {
      const { tunnel, upstream } = await this.open(zone, () =>
        parseAuthority(request.url ?? "", undefined)
      );
      tunnel.sockets.push(client);
      if (client.destroyed) {
        this.endTunnel(tunnel);
        zone.tunnels.delete(tunnel);
        return;
      }
      for (const [socket, peer] of [
        [client, upstream],
        [upstream, client]
      ] as const) {
        socket.on("error", () => peer.destroy());
        socket.on("close", () => {
          peer.destroy();
          zone.tunnels.delete(tunnel);
        });
      }
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      this.forwardVerifiedTls(zone, tunnel, {
        client,
        upstream,
        head,
        onRefused: (reason) => void this.report(zone, request.url, new EgressRefusal(403, reason))
      });
    } catch (error) {
      const { status, message } = this.report(zone, request.url, error);
      refuse(status, message);
    }
  }

  private forwardVerifiedTls(
    zone: ZoneEntry,
    tunnel: ZoneTunnel,
    { client, upstream, head, onRefused }: PendingTunnel
  ): void {
    const reader = new ClientHelloReader();
    const stopReading = (): void => {
      clearTimeout(timer);
      client.off("data", onData);
      client.off("end", onEnd);
      client.off("close", onClose);
    };
    const onClose = (): void => {
      stopReading();
      reader.discard();
    };
    const refuse = (reason: string): void => {
      stopReading();
      reader.discard();
      onRefused(reason);
      this.endTunnel(tunnel);
    };
    const inspect = (chunk: Buffer): boolean => {
      const reading = reader.push(chunk);
      if (reading.status === "incomplete") {
        return false;
      }
      if (reading.status === "invalid") {
        refuse(reading.reason);
      } else if (reading.serverName !== tunnel.host) {
        refuse("The TLS server name does not match the destination of the tunnel.");
      } else if (!this.isPermitted(zone, tunnel.host)) {
        refuse(POLICY_CHANGED);
      } else {
        stopReading();
        client.pause();
        for (const buffered of reader.takeBuffered()) {
          upstream.write(buffered);
        }
        client.pipe(upstream).pipe(client);
      }
      return true;
    };
    const onData = (chunk: Buffer): void => {
      inspect(chunk);
    };
    const onEnd = (): void => {
      if (!reader.hasBytes) {
        stopReading();
        this.endTunnel(tunnel);
      } else {
        refuse("The tunnel ended before it named its TLS server.");
      }
    };
    const timer = setTimeout(
      () => refuse("The tunnel did not name its TLS server in time."),
      this.options.clientHelloTimeoutMs ?? CLIENT_HELLO_TIMEOUT_MS
    );
    if (head.length > 0 && inspect(head)) {
      return;
    }
    client.on("data", onData);
    client.on("end", onEnd);
    client.on("close", onClose);
  }

  private isPermitted(zone: ZoneEntry, host: string): boolean {
    const { readPolicy } = this.options;
    if (!zone.isOpen || !zone.allowedHosts.has(host)) {
      return false;
    }
    if (readPolicy === undefined) {
      return true;
    }
    const policy = readPolicy(zone.zoneId);
    return policy?.networkPolicy === "allowlist_only" && policy.allowedHosts.includes(host);
  }

  private async open(
    zone: ZoneEntry,
    parse: () => Destination
  ): Promise<{ readonly tunnel: ZoneTunnel; readonly upstream: Socket }> {
    const { host, port } = parse();
    if (!this.allowedPorts.has(port)) {
      throw new EgressRefusal(403, "Only ports 80 and 443 are allowed.");
    }
    if (!this.isPermitted(zone, host)) {
      throw new EgressRefusal(403, "The destination is not on the allowlist of this zone.");
    }
    if (zone.tunnels.size >= MAX_TUNNELS_PER_ZONE) {
      throw new EgressRefusal(503, "This zone has too many open connections.");
    }
    const tunnel: ZoneTunnel = { host, sockets: [] };
    zone.tunnels.add(tunnel);
    try {
      const assertPermitted = (): void => {
        if (!this.isPermitted(zone, host)) {
          throw new EgressRefusal(403, POLICY_CHANGED);
        }
      };
      const addresses = await this.resolvePublic(host);
      const upstream = await this.connectToAny(addresses, port, assertPermitted);
      tunnel.sockets.push(upstream);
      assertPermitted();
      return { tunnel, upstream };
    } catch (error) {
      this.endTunnel(tunnel);
      zone.tunnels.delete(tunnel);
      throw error;
    }
  }

  private async resolvePublic(host: string): Promise<readonly string[]> {
    let addresses: readonly string[];
    try {
      addresses = await withTimeout(
        this.resolveHost(host),
        RESOLVE_TIMEOUT_MS,
        "The destination did not resolve in time."
      );
    } catch {
      throw new EgressRefusal(502, "The destination did not resolve.");
    }
    if (addresses.length === 0) {
      throw new EgressRefusal(502, "The destination did not resolve.");
    }
    if (!addresses.every(isPublicIpAddress)) {
      throw new EgressRefusal(403, "The destination resolves to a non-public address.");
    }
    return addresses;
  }

  private async connectToAny(
    addresses: readonly string[],
    port: number,
    assertPermitted: () => void
  ): Promise<Socket> {
    for (const host of addresses.filter((address) => isIP(address) !== 0)) {
      assertPermitted();
      const socket = this.connectPinned({ host, port });
      try {
        await withTimeout(once(socket, "connect"), CONNECT_TIMEOUT_MS, "Connection timed out.");
        socket.setTimeout(IDLE_TIMEOUT_MS, () => socket.destroy());
        return socket;
      } catch {
        socket.on("error", () => undefined);
        socket.destroy();
      }
    }
    throw new EgressRefusal(502, "The destination did not accept a connection.");
  }

  private endTunnel(tunnel: ZoneTunnel): void {
    tunnel.sockets.forEach((socket) => socket.destroy());
  }

  private answer(response: ServerResponse, { status, message }: EgressRefusal): void {
    response
      .writeHead(status, { "Content-Type": "text/plain", Connection: "close" })
      .end(message);
  }

  private report(zone: ZoneEntry, rawDestination: string | undefined, error: unknown): EgressRefusal {
    const refusal =
      error instanceof EgressRefusal
        ? error
        : new EgressRefusal(502, "The proxy could not serve this request.");
    if (refusal.status !== 403 || this.isClosed) {
      return refusal;
    }
    const now = performance.now();
    if (zone.blockedInWindow === 0 || now - zone.windowStartedAt > 60_000) {
      zone.windowStartedAt = now;
      zone.blockedInWindow = 0;
    }
    zone.blockedInWindow += 1;
    if (zone.blockedInWindow <= MAX_REPORTS_PER_MINUTE) {
      const destination = (rawDestination ?? "")
        .replace(/^[a-z]+:\/\//i, "")
        .replace(/[/?#].*$/s, "")
        .replace(/^.*@/s, "")
        .replace(/[^\x21-\x7e]/g, "?")
        .slice(0, 253);
      this.options.onBlocked?.({
        zoneId: zone.zoneId,
        destination,
        reason:
          zone.blockedInWindow === MAX_REPORTS_PER_MINUTE
            ? `${refusal.message} Further attempts in this minute are not logged.`
            : refusal.message
      });
    }
    return refusal;
  }
}
