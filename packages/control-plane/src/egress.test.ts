import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import {
  readBoundedText,
  resolveHostAddresses,
  sendEgress,
  sendPinnedRequest,
  type EgressSettings,
  type PinnedEgressRequest
} from "./egress.js";
import { isPublicIpAddress } from "./public-address.js";

const servers: Server[] = [];
const sent: PinnedEgressRequest[] = [];

function settings(addresses: readonly string[], allowLoopback = false): EgressSettings {
  return {
    allowLoopback,
    resolveHost: async () => addresses,
    async egressTransport(request) {
      sent.push(request);
      return new Response("ok");
    }
  };
}

function get(target: EgressSettings, url: string, signal = AbortSignal.timeout(5_000)) {
  return sendEgress(target, { url, method: "GET", headers: {}, signal });
}

async function listen(
  server: Server,
  handle: (request: IncomingMessage, response: ServerResponse) => void
): Promise<number> {
  servers.push(server);
  server.on("request", handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

afterEach(() => {
  sent.length = 0;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

describe("isPublicIpAddress", () => {
  it.each([
    "0.0.0.0",
    "10.0.0.5",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "fc00::1",
    "fdff::1",
    "fe80::1",
    "fe80::1%en0",
    "fec0::1",
    "ff02::1",
    "2001:db8::1",
    "2001::1",
    "2002:7f00:1::",
    "100::1",
    "::127.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::FFFF:10.0.0.5",
    "0:0:0:0:0:ffff:a9fe:a9fe",
    "::ffff:1.1.1.1",
    "64:ff9b::10.0.0.5",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b::1.1.1.1",
    "64:ff9b:1::1.1.1.1",
    "0177.0.0.1",
    "2130706433",
    "localhost",
    ""
  ])("refuses %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it.each([
    "1.1.1.1",
    "93.184.216.34",
    "100.63.255.255",
    "100.128.0.1",
    "172.15.0.1",
    "172.32.0.1",
    "198.20.0.1",
    "223.255.255.255",
    "2606:4700:4700::1111",
    "2001:4860:4860::8888"
  ])("accepts %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(true);
  });
});

describe("sendEgress", () => {
  it.each([
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.5",
    "::1",
    "fc00::1",
    "::ffff:127.0.0.1"
  ])("refuses a public name that resolves to %s before any connection", async (address) => {
    await expect(get(settings([address]), "https://rebind.example.com/")).rejects.toMatchObject({
      code: "forbidden",
      message: "The destination host resolves to a non-public IP address."
    });
    await expect(
      get(settings(["93.184.216.34", address]), "https://rebind.example.com/")
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      get(settings([address], true), "https://rebind.example.com/")
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(sent).toEqual([]);
  });

  it("fails closed when the name resolves to nothing, fails, or hangs", async () => {
    await expect(get(settings([]), "https://api.example.com/")).rejects.toThrow("no IP address");
    const failing = {
      ...settings([]),
      resolveHost: () => Promise.reject(new Error("ENOTFOUND"))
    };
    await expect(get(failing, "https://api.example.com/")).rejects.toThrow("did not resolve");
    const hanging = { ...settings([]), resolveHost: () => new Promise<never>(() => undefined) };
    await expect(
      get(hanging, "https://api.example.com/", AbortSignal.timeout(20))
    ).rejects.toMatchObject({ code: "upstream_failed" });
    expect(sent).toEqual([]);
  });

  it("resolves once and hands exactly the validated addresses to the transport", async () => {
    const answers = [["93.184.216.34", "2606:4700::1111"], ["127.0.0.1"]];
    let lookups = 0;
    const rebinding = {
      ...settings([]),
      resolveHost: async () => answers[lookups++] ?? []
    };
    await get(rebinding, "https://rebind.example.com/path?q=1");
    expect(lookups).toBe(1);
    expect(sent[0]).toMatchObject({
      url: "https://rebind.example.com/path?q=1",
      addresses: [
        { address: "93.184.216.34", family: 4 },
        { address: "2606:4700::1111", family: 6 }
      ]
    });
    await expect(get(rebinding, "https://rebind.example.com/")).rejects.toThrow("non-public");
    expect(sent).toHaveLength(1);
  });

  it("permits loopback only for loopback names under the test flag", async () => {
    await get(settings(["127.0.0.1", "::1"], true), "http://localhost:8080/");
    expect(sent).toHaveLength(1);
    await expect(get(settings(["93.184.216.34"], true), "http://localhost/")).rejects.toThrow();
    await expect(get(settings(["127.0.0.1"]), "http://localhost/")).rejects.toThrow();
    await expect(get(settings(["1.1.1.1"], true), "http://api.example.com/")).rejects.toThrow(
      "must use https"
    );
    expect(sent).toHaveLength(1);
  });

  it("rejects redirects and compressed answers that a transport lets through", async () => {
    const answer = (response: Response): EgressSettings => ({
      ...settings(["1.1.1.1"]),
      egressTransport: async () => response
    });
    const url = "https://api.example.com/";
    await expect(
      get(answer(new Response(null, { status: 302, headers: { location: "https://x.com" } })), url)
    ).rejects.toThrow("redirect");
    await expect(
      get(answer(new Response("x", { headers: { "content-encoding": "gzip" } })), url)
    ).rejects.toThrow("compressed");
  });
});

describe("sendPinnedRequest", () => {
  it("connects to the pinned address, verifies the certificate of the name, and keeps Host and SNI", async () => {
    const directory = mkdtempSync(join(tmpdir(), "requena-pin-"));
    const certPath = join(directory, "cert.pem");
    const keyPath = join(directory, "key.pem");
    const trusted = getCACertificates("default");
    try {
      execFileSync(
        "openssl",
        [
          ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"],
          ...["-subj", "/CN=pinned.example.com", "-addext", "subjectAltName=DNS:pinned.example.com"],
          ...["-keyout", keyPath, "-out", certPath]
        ],
        { stdio: "ignore" }
      );
      const cert = readFileSync(certPath, "utf8");
      const seen: unknown[] = [];
      const port = await listen(
        createHttpsServer({ cert, key: readFileSync(keyPath) }) as unknown as Server,
        (request, response) => {
          seen.push([request.headers.host, (request.socket as TLSSocket & { servername?: string }).servername]);
          response.end("pinned");
        }
      );
      const send = (host: string) =>
        sendPinnedRequest({
          url: `https://${host}:${port}/`,
          method: "GET",
          headers: {},
          signal: AbortSignal.timeout(5_000),
          addresses: [{ address: "127.0.0.1", family: 4 }]
        });

      await expect(send("pinned.example.com")).rejects.toThrow(/self-signed/i);
      setDefaultCACertificates([...trusted, cert]);
      const response = await send("pinned.example.com");
      expect(await response.text()).toBe("pinned");
      expect(seen).toEqual([[`pinned.example.com:${port}`, "pinned.example.com"]]);
      await expect(send("other.example.com")).rejects.toThrow(/altnames/i);
      expect(seen).toHaveLength(1);
    } finally {
      setDefaultCACertificates(trusted);
      rmSync(directory, { recursive: true });
    }
  });

  it("caps the body, obeys the deadline, and returns a redirect without following it", async () => {
    let hits = 0;
    const port = await listen(createServer(), (request, response) => {
      hits += 1;
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "/target" }).end();
      } else if (request.url === "/large") {
        response.end("x".repeat(10_000));
      } else if (request.url === "/drip") {
        response.write("partial");
      }
    });
    const local: EgressSettings = {
      allowLoopback: true,
      resolveHost: resolveHostAddresses,
      egressTransport: sendPinnedRequest
    };
    const origin = `http://127.0.0.1:${port}`;
    await expect(get(local, `${origin}/redirect`)).rejects.toThrow("redirect");
    expect(hits).toBe(1);
    const signal = AbortSignal.timeout(5_000);
    const large = await get(local, `${origin}/large`, signal);
    await expect(readBoundedText(large, 9_999, signal)).rejects.toThrow("exceeds 9999 bytes");
    await expect(
      get(local, `${origin}/silent`, AbortSignal.timeout(100))
    ).rejects.toMatchObject({ code: "upstream_failed" });
    const deadline = AbortSignal.timeout(200);
    const drip = await get(local, `${origin}/drip`, deadline);
    await expect(readBoundedText(drip, 1_000, deadline)).rejects.toThrow();
  });
});
