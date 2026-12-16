import type { DaemonSseEvent } from "@requena-bots/shared";

export interface RequestContext {
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly isAuthenticated: boolean;
  requireGovernedAccess(): void;
  readBody(): Promise<unknown>;
}

export type RouteResult =
  | { readonly kind: "json"; readonly status: number; readonly body: unknown }
  | { readonly kind: "csv"; readonly filename: string; readonly text: string }
  | { readonly kind: "sse"; readonly events: AsyncGenerator<DaemonSseEvent, void, undefined> };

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
