import type { ChatStreamEvent } from "@requena-bots/shared";

/**
 * `isAuthenticated` is also true for every request to a daemon without a token, while
 * `hasVerifiedBearer` needs a configured token, and a request that presented it or the token of a
 * paired device. `presentedBearer` is the unverified bearer credential of the request, for the one
 * route that checks its own. `remoteAddress` is the address of the socket peer.
 * `hasGovernedAccess` tells whether `requireGovernedAccess` would pass.
 * `readOptionalBody` reads a request without a body as an empty object.
 *
 * An SSE result with `onDisconnect` has it called once if its client goes away, or is disconnected,
 * before the stream ends. A stream without it keeps its turn running to the end.
 */
export interface RequestContext {
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly isAuthenticated: boolean;
  readonly hasVerifiedBearer: boolean;
  readonly presentedBearer: string | undefined;
  readonly remoteAddress: string;
  readonly hasGovernedAccess: boolean;
  requireGovernedAccess(): void;
  requireMcpDefinitionAccess(): void;
  readBody(): Promise<unknown>;
  readOptionalBody(): Promise<unknown>;
}

export type RouteResult =
  | { readonly kind: "json"; readonly status: number; readonly body: unknown }
  | { readonly kind: "csv"; readonly filename: string; readonly text: string }
  | {
      readonly kind: "file";
      readonly mimeType: string;
      readonly filename: string;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: "sse";
      readonly events: AsyncGenerator<ChatStreamEvent, void, undefined>;
      readonly onDisconnect?: () => void;
    };

export interface Route {
  readonly method: string;
  readonly segments: readonly string[];
  readonly handle: (context: RequestContext) => RouteResult | Promise<RouteResult>;
}

export function json(body: unknown, status = 200): RouteResult {
  return { kind: "json", status, body };
}

export function route(method: string, path: string, handle: Route["handle"]): Route {
  return { method, segments: path.split("/"), handle };
}

export function param(context: RequestContext, name: string): string {
  const value = context.params[name];
  if (value === undefined) {
    throw new Error(`Route is missing the '${name}' parameter.`);
  }
  return value;
}
