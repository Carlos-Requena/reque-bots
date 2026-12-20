import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";

const LOOPBACK_ADDRESS = "127.0.0.1";
const SOCKET_TIMEOUT_MS = 5_000;
const MAX_CONNECTIONS = 16;

export interface GoogleCallbackListener {
  readonly redirectUri: string;
  close(): void;
}

function page(title: string, text: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p></body></html>`;
}

const RECEIVED_PAGE = page(
  "Back to Requena Bots",
  "Google answered. Close this tab and finish in the app."
);
const REFUSED_PAGE = page(
  "Link not valid",
  "This sign-in link is not valid or was already used. Start again in the app."
);

function answer(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    Connection: "close"
  });
  response.end(body);
}

/**
 * Opens a temporary HTTP listener on a random port of 127.0.0.1 for one OAuth redirect. It answers
 * only `GET /` with its exact Host header, and stops once `accept` takes the query. Its pages are
 * fixed, load nothing, never redirect, and never repeat the request, which it does not log.
 *
 * See https://developers.google.com/identity/protocols/oauth2/native-app
 */
export async function listenForGoogleCallback(
  accept: (query: URLSearchParams) => boolean
): Promise<GoogleCallbackListener> {
  let authority = "";
  let isClosed = false;
  const server = createServer((request, response) => {
    const [path, query = ""] = (request.url ?? "").split("?", 2);
    if (isClosed || request.headers.host !== authority) {
      answer(response, 421, REFUSED_PAGE);
    } else if (path !== "/") {
      answer(response, 404, REFUSED_PAGE);
    } else if (request.method !== "GET") {
      answer(response, 405, REFUSED_PAGE);
    } else if (accept(new URLSearchParams(query))) {
      answer(response, 200, RECEIVED_PAGE);
      close();
    } else {
      answer(response, 400, REFUSED_PAGE);
    }
  });
  const close = (): void => {
    isClosed = true;
    server.close();
    server.closeIdleConnections();
  };
  server.timeout = SOCKET_TIMEOUT_MS;
  server.headersTimeout = SOCKET_TIMEOUT_MS;
  server.requestTimeout = SOCKET_TIMEOUT_MS;
  server.maxConnections = MAX_CONNECTIONS;
  server.listen({ host: LOOPBACK_ADDRESS, port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    close();
    throw new Error("The callback listener did not bind to a TCP port.");
  }
  authority = `${LOOPBACK_ADDRESS}:${address.port}`;
  return { redirectUri: `http://${authority}`, close };
}
