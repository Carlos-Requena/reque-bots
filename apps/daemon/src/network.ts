import { createHash, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

const LOCAL_APP_HOSTNAMES = new Set(["localhost", "tauri.localhost"]);
const PRIVATE_HOSTNAME_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|ts\.net)$/;

function normalizeAddress(value: string): string {
  const unwrapped = value.replace(/^\[(.*)\]$/, "$1");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(unwrapped);
  return mapped?.[1] ?? unwrapped;
}

function isListed(list: BlockList, address: string): boolean {
  const version = isIP(address);
  return version !== 0 && list.check(address, version === 6 ? "ipv6" : "ipv4");
}

/** Accepts loopback names and addresses, plus LAN and Tailscale ones when `allowPrivate` is set. */
export function isTrustedHostname(hostname: string, allowPrivate: boolean): boolean {
  const normalized = normalizeAddress(hostname.toLowerCase());
  if (LOCAL_APP_HOSTNAMES.has(normalized) || isListed(LOOPBACK, normalized)) {
    return true;
  }
  return (
    allowPrivate && (isListed(PRIVATE, normalized) || PRIVATE_HOSTNAME_RE.test(normalized))
  );
}

export function isTrustedOrigin(origin: string, allowPrivate: boolean): boolean {
  if (!URL.canParse(origin)) {
    return false;
  }
  const { protocol, hostname } = new URL(origin);
  if (protocol === "tauri:") {
    return hostname === "localhost";
  }
  return (
    (protocol === "http:" || protocol === "https:") && isTrustedHostname(hostname, allowPrivate)
  );
}

export function isTrustedHostHeader(host: string | undefined, allowPrivate: boolean): boolean {
  const url = `http://${host ?? ""}`;
  return URL.canParse(url) && isTrustedHostname(new URL(url).hostname, allowPrivate);
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function parseBearer(header: string | undefined): string | undefined {
  return /^Bearer +(\S+)$/i.exec(header ?? "")?.[1];
}

/** Compares fixed-length digests, so timing reveals neither the token nor its length. */
export function isAuthorized(header: string | undefined, token: string): boolean {
  return timingSafeEqual(digest(parseBearer(header) ?? ""), digest(token));
}
