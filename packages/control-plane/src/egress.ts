import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { canonicalizeAllowedHosts } from "@requena-bots/sandbox";
import { ControlPlaneError, describeError } from "./errors.js";
import { isSecretKey } from "./observability.js";
import { isPublicIpAddress } from "./public-address.js";

export interface EgressTarget {
  readonly url: string;
  readonly host: string;
  readonly path: string;
}

export interface EgressRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

export interface PinnedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** A validated request. `addresses` holds the only IP addresses that the transport may contact. */
export interface PinnedEgressRequest extends EgressRequest {
  readonly addresses: readonly PinnedAddress[];
}

/**
 * Sends one request to its pinned addresses and returns the answer as is, redirects included. It
 * must not resolve the host again.
 */
export type EgressTransport = (request: PinnedEgressRequest) => Promise<Response>;

/** Returns every IP address of a host. All of them must be public, or the request is refused. */
export type EgressResolver = (host: string) => Promise<readonly string[]>;

/** `allowLoopback` also permits plain HTTP to 127.0.0.1 and localhost, for tests only. */
export interface EgressSettings {
  readonly allowLoopback: boolean;
  readonly resolveHost: EgressResolver;
  readonly egressTransport: EgressTransport;
}

/** The destination itself is not acceptable: its URL, its host, or an address it resolves to. */
export class EgressDestinationError extends ControlPlaneError {}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);
const LOOPBACK_ADDRESS_RE = /^(?:127(?:\.\d{1,3}){3}|::1)$/;
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);
const URL_PARTS_RE = /^(https?):\/\/([^/?#\\]+)(?:[/?][^#\\]*)?$/;
const PRINTABLE_ASCII_RE = /^[\x21-\x7e]+$/;

function refuse(message: string): never {
  throw new EgressDestinationError("invalid", message);
}

/**
 * Canonicalizes an egress allowlist to lowercase ASCII DNS names. `allowLoopback` also accepts
 * 127.0.0.1 and localhost, for tests only.
 */
export function canonicalizeEgressHosts(
  hosts: readonly string[],
  allowLoopback: boolean
): string[] {
  const isLoopback = (host: string): boolean => allowLoopback && LOOPBACK_HOSTS.has(host);
  try {
    return [
      ...new Set([
        ...hosts.filter(isLoopback),
        ...canonicalizeAllowedHosts(hosts.filter((host) => !isLoopback(host)))
      ])
    ];
  } catch (error) {
    throw new EgressDestinationError("invalid", describeError(error));
  }
}

/**
 * Parses a destination strictly. The authority must already be one canonical lowercase DNS name
 * on the default HTTPS port, so no parser difference can make a lookalike, an encoded IP address,
 * or URL credentials resolve elsewhere. Errors never repeat the URL, which may hold a credential.
 */
export function parseEgressUrl(rawUrl: string, allowLoopback: boolean): EgressTarget {
  const [, scheme, authority] = URL_PARTS_RE.exec(rawUrl) ?? [];
  if (
    scheme === undefined ||
    authority === undefined ||
    !PRINTABLE_ASCII_RE.test(rawUrl) ||
    !URL.canParse(rawUrl)
  ) {
    return refuse("The destination must be a plain absolute https:// URL.");
  }
  const url = new URL(rawUrl);
  if (url.host !== authority) {
    return refuse(
      "The destination host must be a canonical lowercase DNS name without credentials, a port, or an encoded address."
    );
  }
  const target: EgressTarget = {
    url: url.href,
    host: url.hostname,
    path: url.pathname + url.search
  };
  if (allowLoopback && LOOPBACK_HOSTS.has(url.hostname)) {
    return target;
  }
  if (scheme !== "https" || url.port !== "") {
    return refuse("The destination must use https on its default port.");
  }
  const [host] = canonicalizeEgressHosts([url.hostname], false);
  return host === url.hostname ? target : refuse("The destination host is not canonical.");
}

export const resolveHostAddresses: EgressResolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address);

async function pinAddresses(
  settings: EgressSettings,
  host: string,
  signal: AbortSignal
): Promise<readonly PinnedAddress[]> {
  let addresses: readonly string[];
  try {
    addresses = await raceAbort(settings.resolveHost(host), signal);
  } catch (error) {
    throw new ControlPlaneError(
      "upstream_failed",
      `The destination host did not resolve: ${describeError(error)}`
    );
  }
  if (addresses.length === 0) {
    throw new ControlPlaneError("upstream_failed", "The destination host has no IP address.");
  }
  const isAllowed =
    settings.allowLoopback && LOOPBACK_HOSTS.has(host)
      ? (address: string) => LOOPBACK_ADDRESS_RE.test(address)
      : isPublicIpAddress;
  if (!addresses.every(isAllowed)) {
    throw new EgressDestinationError(
      "forbidden",
      "The destination host resolves to a non-public IP address."
    );
  }
  return addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
}

function createPinnedLookup([first, ...rest]: readonly PinnedAddress[]): LookupFunction {
  return (_host, options, callback) => {
    if (first === undefined) {
      callback(new Error("No address is pinned."), "");
    } else if (options.all === true) {
      callback(null, [first, ...rest]);
    } else {
      callback(null, first.address, first.family);
    }
  };
}

function toResponse(incoming: IncomingMessage): Response {
  const headers = new Headers();
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    headers.append(incoming.rawHeaders[index] ?? "", incoming.rawHeaders[index + 1] ?? "");
  }
  const status = incoming.statusCode ?? 0;
  if (NULL_BODY_STATUSES.has(status)) {
    incoming.resume();
    return new Response(null, { status, headers });
  }
  const body = Readable.toWeb(incoming) as ConstructorParameters<typeof Response>[0];
  return new Response(body, { status, headers });
}

/**
 * The default transport. It connects over `node:https` on a fresh socket whose lookup only ever
 * answers with the pinned addresses, so a name that rebinds after validation is never asked again.
 * The Host header, SNI, and certificate check keep the host name. It asks for uncompressed answers
 * and never follows redirects.
 */
export const sendPinnedRequest: EgressTransport = ({
  url,
  method,
  headers,
  body,
  signal,
  addresses
}) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(target, {
      agent: false,
      method,
      signal,
      lookup: createPinnedLookup(addresses),
      headers: {
        ...headers,
        host: target.host,
        "accept-encoding": "identity",
        ...(body === undefined ? {} : { "content-length": Buffer.byteLength(body) })
      },
      ...(isIP(target.hostname) === 0 ? { servername: target.hostname } : {})
    });
    request.on("error", reject);
    request.on("response", (incoming) => {
      try {
        resolve(toResponse(incoming));
      } catch (error) {
        incoming.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    request.end(body);
  });

function isRedirect({ status }: Response): boolean {
  return status >= 300 && status < 400;
}

async function sendPinned(settings: EgressSettings, request: EgressRequest): Promise<Response> {
  const { url, host } = parseEgressUrl(request.url, settings.allowLoopback);
  const addresses = await pinAddresses(settings, host, request.signal);
  let response: Response;
  try {
    response = await raceAbort(
      settings.egressTransport({ ...request, url, addresses }),
      request.signal
    );
  } catch (error) {
    throw new ControlPlaneError("upstream_failed", describeError(error));
  }
  if (response.redirected) {
    return refuseRedirect(response);
  }
  const encoding = response.headers.get("content-encoding") ?? "identity";
  if (!isRedirect(response) && encoding.toLowerCase() !== "identity") {
    await response.body?.cancel();
    throw new ControlPlaneError("upstream_failed", "The destination sent a compressed answer.");
  }
  return response;
}

async function refuseRedirect(response: Response): Promise<never> {
  await response.body?.cancel();
  throw new ControlPlaneError("forbidden", "The destination answered with a redirect.");
}

/**
 * The only way out of the control plane. It parses the destination, resolves its host once, refuses
 * it before any connection if a single address is not public, and hands the pinned addresses to the
 * transport. Redirects and compressed answers are rejected, whatever the transport let through.
 * Only `GovernedEgressClient` follows a redirect.
 */
export async function sendEgress(
  settings: EgressSettings,
  request: EgressRequest
): Promise<Response> {
  const response = await sendPinned(settings, request);
  return isRedirect(response) ? refuseRedirect(response) : response;
}

/** Rejects as soon as `signal` aborts, even if `work` ignores the signal. */
export async function raceAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    }
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** Yields decoded text as it arrives, and fails once the body exceeds `maxBytes`. */
export async function* readTextChunks(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): AsyncGenerator<string, void, undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return;
  }
  const decoder = new TextDecoder();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await raceAbort(reader.read(), signal);
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > maxBytes) {
        throw new ControlPlaneError("upstream_failed", `The response exceeds ${maxBytes} bytes.`);
      }
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function readBoundedText(
  response: Response,
  maxBytes: number,
  signal: AbortSignal
): Promise<string> {
  let text = "";
  for await (const chunk of readTextChunks(response, maxBytes, signal)) {
    text += chunk;
  }
  return text;
}

/** `allowedHosts` bounds the first URL and every redirect. `signal` cancels at any point. */
export interface GovernedTextRequest {
  readonly url: string;
  readonly allowedHosts: readonly string[] | "any";
  readonly headers: Readonly<Record<string, string>>;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

const MAX_REDIRECTS = 3;
const TEXT_CONTENT_TYPE_RE = /^(?:text\/|application\/(?:[a-z0-9.+-]+\+)?(?:json|xml)\b)/i;

const SENSITIVE_REDIRECT_HEADERS = new Set(["authorization", "proxy-authorization", "cookie"]);

function stripSensitiveHeaders(
  headers: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(name.toLowerCase()) && !isSecretKey(name)) {
      kept[name] = value;
    }
  }
  return kept;
}

/**
 * Reads public text over HTTPS with GET. Every hop, the first URL and at most three redirects, is
 * parsed again, must be on `allowedHosts` unless that is `any`, and gets its own DNS lookup, public-address check, and
 * pinned connection. An answer that is not a successful one, not text, or larger than `maxBytes` fails.
 */
export class GovernedEgressClient {
  constructor(private readonly settings: EgressSettings) {}

  async getText(request: GovernedTextRequest): Promise<string> {
    const timeout = AbortSignal.timeout(request.timeoutMs);
    const signal = AbortSignal.any([timeout, request.signal]);
    try {
      const response = await this.follow(request, signal);
      return await readBoundedText(response, request.maxBytes, signal);
    } catch (error) {
      if (timeout.aborted) {
        throw new ControlPlaneError("upstream_failed", "The destination took too long to answer.");
      }
      throw error instanceof ControlPlaneError
        ? error
        : new ControlPlaneError("upstream_failed", describeError(error));
    }
  }

  private async follow(
    { url: firstUrl, allowedHosts, headers }: GovernedTextRequest,
    signal: AbortSignal
  ): Promise<Response> {
    let url = firstUrl;
    let currentHeaders = headers;
    let currentHost: string | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = parseEgressUrl(url, this.settings.allowLoopback);
      if (allowedHosts !== "any" && !allowedHosts.includes(target.host)) {
        throw new EgressDestinationError("forbidden", `'${target.host}' is not an allowed host.`);
      }
      if (currentHost !== undefined && target.host !== currentHost) {
        currentHeaders = stripSensitiveHeaders(currentHeaders);
      }
      currentHost = target.host;
      const response = await sendPinned(this.settings, {
        url: target.url,
        method: "GET",
        headers: currentHeaders,
        signal
      });
      if (!isRedirect(response)) {
        return this.requireText(response);
      }
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (location === null || !URL.canParse(location, target.url)) {
        throw new ControlPlaneError("upstream_failed", "The destination sent an unusable redirect.");
      }
      const next = new URL(location, target.url);
      next.hash = "";
      url = next.href;
    }
    throw new ControlPlaneError("upstream_failed", "The destination redirects too many times.");
  }

  private async requireText(response: Response): Promise<Response> {
    const contentType = response.headers.get("content-type");
    const refusal = !response.ok
      ? `The destination answered with HTTP ${response.status}.`
      : contentType !== null && !TEXT_CONTENT_TYPE_RE.test(contentType)
        ? "The destination did not answer with text."
        : undefined;
    if (refusal === undefined) {
      return response;
    }
    await response.body?.cancel();
    throw new ControlPlaneError("upstream_failed", refusal);
  }
}
