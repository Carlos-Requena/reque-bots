import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls, createServer as createTlsServer, type TLSSocket } from "node:tls";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  SandboxEgressProxy,
  type BlockedEgress,
  type SandboxEgressProxyOptions,
  type ZonePolicy
} from "./sandbox-egress-proxy.js";

const PUBLIC_IP = "93.184.216.34";
const HOST = "api.example.com";

let proxies: SandboxEgressProxy[] = [];
let blocked: BlockedEgress[] = [];
let resolved: string[] = [];
let connected: string[] = [];
let addresses: readonly string[] = [PUBLIC_IP];
let webServer: Server;
let echoPort = 0;
let closeEcho: () => Promise<void>;
let received: { readonly method: string; readonly url: string; readonly headers: object; readonly body: string }[] = [];

interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

function createProxy(options: SandboxEgressProxyOptions = {}): SandboxEgressProxy {
  const proxy = new SandboxEgressProxy({
    resolveHost: async (host) => {
      resolved.push(host);
      return addresses;
    },
    connectPinned: ({ host, port }) => {
      connected.push(`${host}:${port}`);
      const target = port === 443 ? echoPort : (webServer.address() as AddressInfo).port;
      return connect({ host: "127.0.0.1", port: target });
    },
    onBlocked: (attempt) => blocked.push(attempt),
    ...options
  });
  proxies.push(proxy);
  return proxy;
}

function basic(token: string, username = "zone"): string {
  return `Basic ${Buffer.from(`${username}:${token}`).toString("base64")}`;
}

async function send(
  port: number,
  path: string,
  authorization?: string,
  options: {
    readonly method?: string;
    readonly body?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {}
): Promise<Reply> {
  const outgoing = request({
    host: "127.0.0.1",
    port,
    path,
    method: options.method ?? "GET",
    agent: false,
    headers: {
      host: HOST,
      ...options.headers,
      ...(authorization === undefined ? {} : { "proxy-authorization": authorization })
    }
  });
  outgoing.end(options.body);
  const [response] = (await once(outgoing, "response")) as [IncomingMessage];
  let body = "";
  for await (const chunk of response) {
    body += String(chunk);
  }
  return { status: response.statusCode ?? 0, headers: response.headers, body };
}

async function tunnel(
  port: number,
  authority: string,
  authorization?: string
): Promise<{ readonly status: number; readonly socket: Socket }> {
  const outgoing = request({
    host: "127.0.0.1",
    port,
    method: "CONNECT",
    path: authority,
    agent: false,
    headers: authorization === undefined ? {} : { "proxy-authorization": authorization }
  });
  outgoing.end();
  const [response, socket] = (await once(outgoing, "connect")) as [
    IncomingMessage,
    Socket
  ];
  return { status: response.statusCode ?? 0, socket };
}

async function statusOf(port: number, authority: string, authorization?: string): Promise<number> {
  const { status, socket } = await tunnel(port, authority, authorization);
  socket.destroy();
  return status;
}

beforeEach(async () => {
  proxies = [];
  blocked = [];
  resolved = [];
  connected = [];
  received = [];
  addresses = [PUBLIC_IP];
  webServer = createServer((incoming, response) => {
    let body = "";
    incoming.on("data", (chunk) => {
      body += String(chunk);
    });
    incoming.on("end", () => {
      received.push({
        method: incoming.method ?? "",
        url: incoming.url ?? "",
        headers: incoming.headers,
        body
      });
      response.writeHead(201, { "x-upstream": "yes", connection: "close" }).end("hello");
    });
  });
  webServer.listen(0, "127.0.0.1");
  await once(webServer, "listening");
  const sockets = new Set<Socket>();
  const echo = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.pipe(socket);
  });
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  echoPort = (echo.address() as AddressInfo).port;
  closeEcho = async () => {
    sockets.forEach((socket) => socket.destroy());
    echo.close();
    await once(echo, "close");
  };
});

afterEach(async () => {
  await Promise.all(proxies.map((proxy) => proxy.close()));
  webServer.close();
  await Promise.all([once(webServer, "close"), closeEcho()]);
});

describe("SandboxEgressProxy authentication", () => {
  it("answers 407 without the exact token of an open zone, before any lookup", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    for (const authorization of [
      undefined,
      basic("wrong"),
      basic(""),
      basic(token, "root"),
      `Bearer ${token}`,
      basic(`${token}x`)
    ]) {
      const reply = await send(port, `http://${HOST}/`, authorization);
      expect(reply.status).toBe(407);
      expect(reply.headers["proxy-authenticate"]).toContain("Basic");
      expect(await statusOf(port, `${HOST}:443`, authorization)).toBe(407);
    }
    expect([resolved, connected, blocked]).toEqual([[], [], []]);

    proxy.suspendZone("zone-ops");
    expect((await send(port, `http://${HOST}/`, basic(token))).status).toBe(407);
    expect((await proxy.openZone("zone-ops", [HOST])).token).toBe(token);
    expect((await send(port, `http://${HOST}/`, basic(token))).status).toBe(201);
  });

  it("gives each zone its own token and only its own allowlist", async () => {
    const proxy = createProxy();
    const ops = await proxy.openZone("zone-ops", [HOST]);
    const research = await proxy.openZone("zone-research", ["news.example.org"]);
    expect(research.token).not.toBe(ops.token);
    expect(await statusOf(ops.port, `${HOST}:443`, basic(research.token))).toBe(403);
    expect(await statusOf(ops.port, "news.example.org:443", basic(ops.token))).toBe(403);
    expect(await statusOf(ops.port, "news.example.org:443", basic(research.token))).toBe(200);
    expect(blocked.map(({ zoneId }) => zoneId)).toEqual(["zone-research", "zone-ops"]);
  });

  it("does not open again once it is closed", async () => {
    const proxy = createProxy();
    await proxy.openZone("zone-ops", [HOST]);
    await proxy.close();
    await expect(proxy.openZone("zone-ops", [HOST])).rejects.toThrow("closed");
  });
});

describe("SandboxEgressProxy filtering", () => {
  it("refuses every destination that is not an allowlisted DNS name on a web port", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    const authorization = basic(token);
    for (const authority of [
      "evil.example.com:443",
      `${HOST}.evil.com:443`,
      `${HOST}:22`,
      `${HOST}:8443`,
      HOST,
      "127.0.0.1:443",
      "169.254.169.254:80",
      "[::1]:443",
      "0x7f.0.0.1:443",
      "2130706433:443",
      "localhost:443",
      "printer.local:443",
      `user@${HOST}:443`
    ]) {
      expect(await statusOf(port, authority, authorization), authority).toBe(403);
    }
    for (const url of [
      "http://evil.example.com/",
      `http://user:pw@${HOST}/`,
      `http://${HOST}:8080/`,
      `https://${HOST}/`,
      "http://127.0.0.1/",
      "http://localhost/",
      "/direct"
    ]) {
      expect((await send(port, url, authorization)).status, url).toBe(403);
    }
    expect([resolved, connected]).toEqual([[], []]);
    expect(blocked).toHaveLength(20);
    expect(blocked[0]).toEqual({
      zoneId: "zone-ops",
      destination: "evil.example.com:443",
      reason: "The destination is not on the allowlist of this zone."
    });
    expect(JSON.stringify(blocked)).not.toContain("user:pw");
  });

  it("refuses an allowlisted name that resolves to any non-public address, before connecting", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    for (const address of [
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.5",
      "192.168.1.1",
      "100.64.0.1",
      "::1",
      "::ffff:1.1.1.1",
      "64:ff9b::a00:5",
      "fd00::1",
      "not-an-address"
    ]) {
      addresses = [PUBLIC_IP, address];
      expect(await statusOf(port, `${HOST}:443`, basic(token)), address).toBe(403);
      expect((await send(port, `http://${HOST}/`, basic(token))).status, address).toBe(403);
    }
    expect(connected).toEqual([]);
    addresses = [];
    expect(await statusOf(port, `${HOST}:443`, basic(token))).toBe(502);
  });

  it("forwards plain HTTP with the right host and without proxy headers", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    const reply = await send(port, `http://${HOST}/items?id=1`, basic(token), {
      method: "POST",
      body: "a=1",
      headers: {
        host: "evil.example.com",
        connection: "x-hop",
        "x-hop": "secret",
        "x-kept": "yes",
        "content-length": "3"
      }
    });
    expect(reply).toMatchObject({ status: 201, body: "hello", headers: { "x-upstream": "yes" } });
    expect(received).toMatchObject([
      { method: "POST", url: "/items?id=1", body: "a=1", headers: { host: HOST, "x-kept": "yes" } }
    ]);
    expect(received[0]?.headers).not.toHaveProperty("proxy-authorization");
    expect(received[0]?.headers).not.toHaveProperty("x-hop");
    expect(connected).toEqual([`${PUBLIC_IP}:80`]);
  });

  it("preserves HTTP body framing against Connection stripping and chunked GET smuggling", async () => {
    const rawRequests: string[] = [];
    const rawUpstream = createTcpServer((socket) => {
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString("latin1");
        const isDone =
          data.includes("0\r\n\r\n") ||
          (data.toLowerCase().includes("content-length:") && data.includes("GET /admin HTTP/1.1\r\nHost: api.example.com\r\n\r\n"));
        if (isDone) {
          rawRequests.push(data);
          socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
        }
      });
    });
    rawUpstream.listen(0, "127.0.0.1");
    await once(rawUpstream, "listening");
    const rawPort = (rawUpstream.address() as AddressInfo).port;
    try {
      const proxy = createProxy({
        connectPinned: ({ host, port }) => {
          connected.push(`${host}:${port}`);
          return connect({ host: "127.0.0.1", port: rawPort });
        }
      });
      const { token, port } = await proxy.openZone("zone-ops", [HOST]);
      const auth = basic(token);
      const smuggled = "GET /admin HTTP/1.1\r\nHost: api.example.com\r\n\r\n";

      const rawCl = connect({ host: "127.0.0.1", port });
      rawCl.write(
        `POST http://${HOST}/cl HTTP/1.1\r\nHost: ${HOST}\r\nProxy-Authorization: ${auth}\r\nConnection: close, content-length, host\r\nContent-Length: ${smuggled.length}\r\n\r\n${smuggled}`
      );
      let clReply = "";
      for await (const chunk of rawCl) {
        clReply += String(chunk);
      }
      expect(clReply).toContain("200 OK");
      expect(rawRequests[0]?.toLowerCase()).toContain(`content-length: ${smuggled.length}`);
      expect(rawRequests[0]?.toLowerCase()).toContain(`host: ${HOST}`);
      expect(rawRequests[0]?.toLowerCase()).toContain("connection: close");

      const rawChunkedGet = connect({ host: "127.0.0.1", port });
      const hexLen = smuggled.length.toString(16);
      rawChunkedGet.write(
        `GET http://${HOST}/te HTTP/1.1\r\nHost: ${HOST}\r\nProxy-Authorization: ${auth}\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n${hexLen}\r\n${smuggled}\r\n0\r\n\r\n`
      );
      let teReply = "";
      for await (const chunk of rawChunkedGet) {
        teReply += String(chunk);
      }
      expect(teReply).toContain("200 OK");
      expect(rawRequests[1]?.toLowerCase()).toContain("transfer-encoding: chunked");
      expect(rawRequests[1]).toContain(`\r\n${hexLen}\r\n${smuggled}\r\n0\r\n\r\n`);

      const upgradeReply = await send(port, `http://${HOST}/up`, auth, {
        headers: { upgrade: "websocket", connection: "upgrade" }
      });
      expect(upgradeReply.status).toBe(403);
      const badTeReply = await send(port, `http://${HOST}/badte`, auth, {
        headers: { "transfer-encoding": "gzip, chunked" }
      });
      expect(badTeReply.status).toBe(403);
    } finally {
      rawUpstream.close();
      await once(rawUpstream, "close");
    }
  });

  it("tries the other validated addresses, and answers 502 if none accepts", async () => {
    let refusals = 1;
    const proxy = createProxy({
      connectPinned: ({ host, port }) => {
        connected.push(`${host}:${port}`);
        refusals -= 1;
        return connect({ host: "127.0.0.1", port: refusals >= 0 ? 1 : echoPort });
      }
    });
    addresses = ["2606:4700::1111", PUBLIC_IP];
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    expect(await statusOf(port, `${HOST}:443`, basic(token))).toBe(200);
    expect(connected).toEqual(["2606:4700::1111:443", `${PUBLIC_IP}:443`]);
    refusals = 2;
    expect(await statusOf(port, `${HOST}:443`, basic(token))).toBe(502);
  });
});

describe("SandboxEgressProxy TLS server names", () => {
  let certificateDirectory = "";
  let tlsServer: ReturnType<typeof createTlsServer>;
  let upstreams: Socket[] = [];
  let tlsClients = 0;

  beforeAll(() => {
    certificateDirectory = mkdtempSync(join(tmpdir(), "requena-tls-"));
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
        ...["-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`],
        ...["-keyout", join(certificateDirectory, "key.pem")],
        ...["-out", join(certificateDirectory, "cert.pem")]
      ],
      { stdio: "ignore" }
    );
  });

  afterAll(() => rmSync(certificateDirectory, { recursive: true }));

  beforeEach(async () => {
    upstreams = [];
    tlsClients = 0;
    tlsServer = createTlsServer(
      {
        cert: readFileSync(join(certificateDirectory, "cert.pem")),
        key: readFileSync(join(certificateDirectory, "key.pem"))
      },
      (socket) => {
        tlsClients += 1;
        socket.on("error", () => undefined);
        socket.pipe(socket);
      }
    );
    tlsServer.on("tlsClientError", () => undefined);
    tlsServer.listen(0, "127.0.0.1");
    await once(tlsServer, "listening");
  });

  afterEach(async () => {
    tlsServer.close();
    await once(tlsServer, "close");
  });

  async function openTunnel(options: SandboxEgressProxyOptions = {}): Promise<Socket> {
    const proxy = createProxy({
      connectPinned: ({ host, port }) => {
        connected.push(`${host}:${port}`);
        const upstream = connect({
          host: "127.0.0.1",
          port: (tlsServer.address() as AddressInfo).port
        });
        upstreams.push(upstream);
        return upstream;
      },
      ...options
    });
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    const { status, socket } = await tunnel(port, "API.example.com:443", basic(token));
    expect(status).toBe(200);
    socket.on("error", () => undefined);
    return socket;
  }

  const secure = (socket: Socket, servername: string): TLSSocket =>
    connectTls({
      socket,
      servername,
      ca: readFileSync(join(certificateDirectory, "cert.pem")),
      checkServerIdentity: () => undefined
    });

  async function expectRefusal(socket: Socket, reason: string): Promise<void> {
    if (!socket.destroyed) {
      await once(socket.resume(), "close");
    }
    await expect.poll(() => blocked).toMatchObject([
      { zoneId: "zone-ops", destination: "API.example.com:443", reason }
    ]);
    expect(upstreams.length).toBeGreaterThan(0);
    expect(upstreams.map(({ bytesWritten }) => bytesWritten).filter((sent) => sent > 0)).toEqual([]);
    expect(upstreams.every(({ destroyed }) => destroyed)).toBe(true);
    expect(tlsClients).toBe(0);
  }

  it("passes a real handshake with the right name end to end, resolving only once", async () => {
    const secured = secure(await openTunnel(), HOST);
    await once(secured, "secureConnect");
    expect(secured.authorized).toBe(true);
    addresses = ["127.0.0.1"];
    const payload = "x".repeat(200_000);
    secured.end(payload);
    let echoed = "";
    for await (const chunk of secured) {
      echoed += String(chunk);
    }
    expect(echoed).toBe(payload);
    expect([resolved, connected, blocked]).toEqual([[HOST], [`${PUBLIC_IP}:443`], []]);
  });

  it("accepts a hello that arrives byte by byte", async () => {
    const [raw, inner] = [await openTunnel(), createTcpServer()];
    inner.listen(0, "127.0.0.1");
    await once(inner, "listening");
    const client = connect({ host: "127.0.0.1", port: (inner.address() as AddressInfo).port });
    const [accepted] = (await once(inner, "connection")) as [Socket];
    raw.setNoDelay(true);
    accepted.on("data", (chunk: Buffer) => {
      for (const byte of chunk) {
        raw.write(Buffer.from([byte]));
      }
    });
    raw.pipe(accepted);
    const secured = secure(client, HOST);
    await once(secured, "secureConnect");
    expect(blocked).toEqual([]);
    secured.destroy();
    raw.destroy();
    inner.close();
    await once(inner, "close");
  });

  it("blocks a hello for another server and forwards none of it", async () => {
    for (const servername of ["evil.example.com", `${HOST}.evil.com`, "example.com"]) {
      blocked = [];
      const socket = await openTunnel();
      secure(socket, servername).on("error", () => undefined);
      await expectRefusal(
        socket,
        "The TLS server name does not match the destination of the tunnel."
      );
      await proxies.pop()?.close();
    }
  });

  it("blocks everything that is not a ClientHello, however it starts", async () => {
    for (const bytes of ["GET / HTTP/1.1\r\nHost: evil.example.com\r\n\r\n", "\0", "garbage"]) {
      blocked = [];
      const socket = await openTunnel();
      socket.write(bytes);
      await expectRefusal(socket, "The tunnel does not start with a TLS ClientHello.");
      await proxies.pop()?.close();
    }
  });

  it("blocks a hello that is late or cut off, and a silent close quietly", async () => {
    const late = await openTunnel({ clientHelloTimeoutMs: 30 });
    late.write(Buffer.from([0x16, 0x03, 0x01]));
    await expectRefusal(late, "The tunnel did not name its TLS server in time.");
    await proxies.pop()?.close();

    blocked = [];
    const cut = await openTunnel();
    cut.end(Buffer.from([0x16, 0x03, 0x01]));
    await expectRefusal(cut, "The tunnel ended before it named its TLS server.");
    await proxies.pop()?.close();

    blocked = [];
    const silent = await openTunnel();
    const closed = once(silent.resume(), "close");
    silent.end();
    await closed;
    expect(blocked).toEqual([]);
    expect(upstreams.at(-1)).toMatchObject({ bytesWritten: 0, destroyed: true });
  });

  it("checks the first bytes even when they come with the CONNECT request itself", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    const socket = connect({ host: "127.0.0.1", port });
    socket.write(
      `CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}\r\nProxy-Authorization: ${basic(token)}\r\n\r\nGET / HTTP/1.1\r\n\r\n`
    );
    let received = "";
    for await (const chunk of socket) {
      received += String(chunk);
    }
    expect(received).not.toContain("GET /");
    expect(blocked).toHaveLength(1);
  });
});

describe("SandboxEgressProxy policy changes", () => {
  it("cuts open tunnels to a host that leaves the allowlist, and all of them on suspend", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST, "cdn.example.com"]);
    const first = await tunnel(port, `${HOST}:443`, basic(token));
    const second = await tunnel(port, "cdn.example.com:443", basic(token));
    const firstClosed = once(first.socket.resume(), "close");
    await proxy.openZone("zone-ops", ["cdn.example.com"]);
    await firstClosed;
    expect(second.socket.destroyed).toBe(false);
    expect(await statusOf(port, `${HOST}:443`, basic(token))).toBe(403);
    const secondClosed = once(second.socket.resume(), "close");
    proxy.suspendZone("zone-ops");
    await secondClosed;
  });

  const ALLOWED: ZonePolicy = { networkPolicy: "allowlist_only", allowedHosts: [HOST] };
  const OTHER: ZonePolicy = { networkPolicy: "allowlist_only", allowedHosts: ["other.example.com"] };
  const unchanged = (): void => undefined;

  it.each<[string, (proxy: SandboxEgressProxy) => unknown, ZonePolicy]>([
    ["the zone is suspended", (proxy) => proxy.suspendZone("zone-ops"), ALLOWED],
    [
      "the host leaves the open zone",
      (proxy) => proxy.openZone("zone-ops", OTHER.allowedHosts),
      ALLOWED
    ],
    [
      "the stored policy denies everything",
      unchanged,
      { networkPolicy: "deny_all", allowedHosts: [] }
    ],
    ["the stored policy drops the host", unchanged, OTHER]
  ])("never dials if, during the lookup, %s", async (_name, change, nextPolicy) => {
    let release: () => void = () => undefined;
    let reportStart: () => void = () => undefined;
    let dialCount = 0;
    let policy = ALLOWED;
    const proxy = createProxy({
      readPolicy: () => policy,
      connectPinned: () => {
        dialCount += 1;
        return connect({ host: "127.0.0.1", port: echoPort });
      },
      resolveHost: () =>
        new Promise((resolve) => {
          release = () => resolve([PUBLIC_IP]);
          reportStart();
        })
    });
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    for (const attempt of [
      () => statusOf(port, `${HOST}:443`, basic(token)),
      async () => (await send(port, `http://${HOST}/`, basic(token))).status
    ]) {
      policy = ALLOWED;
      await proxy.openZone("zone-ops", [HOST]);
      const started = new Promise<void>((resolve) => {
        reportStart = resolve;
      });
      const pending = attempt();
      await started;
      await change(proxy);
      policy = nextPolicy;
      release();
      expect(await pending).toBe(403);
    }
    expect(dialCount).toBe(0);
    expect(blocked.map(({ reason }) => reason)).toEqual([
      "The policy of this zone changed.",
      "The policy of this zone changed."
    ]);
  });

  it("does not try another address once the policy changed", async () => {
    let policy: ZonePolicy | undefined = ALLOWED;
    const proxy = createProxy({
      readPolicy: () => policy,
      connectPinned: ({ host }) => {
        connected.push(host);
        policy = undefined;
        return connect({ host: "127.0.0.1", port: 1 });
      }
    });
    addresses = [PUBLIC_IP, "1.1.1.1"];
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    expect(await statusOf(port, `${HOST}:443`, basic(token))).toBe(403);
    expect(connected).toEqual([PUBLIC_IP]);
    expect(await statusOf(port, `${HOST}:443`, basic(token))).toBe(403);
    expect(resolved).toHaveLength(1);
  });

  it("bounds how many blocked attempts of one zone are reported", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    for (let index = 0; index < 70; index += 1) {
      await statusOf(port, `h${index}.example.com:443`, basic(token));
    }
    expect(blocked).toHaveLength(60);
    expect(blocked.at(-1)?.reason).toContain("not logged");
  });

  it("closes the listener and every open tunnel", async () => {
    const proxy = createProxy();
    const { token, port } = await proxy.openZone("zone-ops", [HOST]);
    const { socket } = await tunnel(port, `${HOST}:443`, basic(token));
    const closed = once(socket.resume(), "close");
    await proxy.close();
    await closed;
    const probe = connect({ host: "127.0.0.1", port });
    const [error] = (await once(probe, "error")) as [NodeJS.ErrnoException];
    expect(error.code).toBe("ECONNREFUSED");
  });
});
