import { parseInput, type DurableControlPlane } from "@requena-bots/control-plane";
import { PairingStartRequestSchema, TailscaleActionRequestSchema } from "@requena-bots/shared";
import { json, route, type Route } from "./routing.js";
import type { TailscaleServe } from "./tailscale.js";

const OWNER_ONLY_GROUPS: ReadonlySet<string> = new Set(["pairing", "google"]);
const EXCHANGE_PATHS: ReadonlySet<string> = new Set(["/api/pairing/claim", "/api/pairing/poll"]);

export const MAX_PAIRING_EXCHANGE_BYTES = 4 * 1024;

/**
 * The two requests a phone makes before it has a credential. The raw path must match exactly, so an
 * encoded variant stays behind authentication.
 */
export function isPairingExchange(method: string, pathname: string): boolean {
  return method === "POST" && EXCHANGE_PATHS.has(pathname);
}

/** Tells whether a decoded path is closed to paired devices and needs the owner's daemon token. */
export function isOwnerOnlyPath(segments: readonly string[]): boolean {
  const [, api, group = ""] = segments;
  return api === "api" && OWNER_ONLY_GROUPS.has(group);
}

/**
 * Tells whether a request defines or changes an MCP server. With `--allow-stdio-mcp` such a server
 * runs any command on the Mac, which would let a paired device reach the owner-only routes.
 */
export function isMcpDefinitionChange(method: string, segments: readonly string[]): boolean {
  const [, api, group, collection] = segments;
  if (method === "GET" || api !== "api") {
    return false;
  }
  return (
    group === "integrations" ||
    (group === "mcp" && collection === "servers" && segments.length <= 5)
  );
}

/** `getPort` returns the bound loopback port, and throws when Tailscale Serve cannot front the daemon. */
export function createPairingRoutes(
  controlPlane: DurableControlPlane,
  onRevoke: () => void,
  tailscale: TailscaleServe,
  getPort: () => number
): readonly Route[] {
  const { pairing } = controlPlane;
  return [
    route("GET", "/api/pairing", () => json(pairing.state())),
    route("POST", "/api/pairing/start", async (context) => {
      parseInput(PairingStartRequestSchema, await context.readOptionalBody());
      return json(pairing.start());
    }),
    route("POST", "/api/pairing/claim", async (context) =>
      json(pairing.claim(await context.readBody(), context.remoteAddress))
    ),
    route("POST", "/api/pairing/poll", async (context) =>
      json(pairing.poll(await context.readBody(), context.remoteAddress))
    ),
    route("POST", "/api/pairing/approve", async (context) =>
      json(pairing.approve(await context.readBody()))
    ),
    route("POST", "/api/pairing/cancel", async (context) =>
      json(pairing.cancel(await context.readBody()))
    ),
    route("POST", "/api/pairing/revoke", async (context) => {
      const state = pairing.revoke(await context.readBody());
      onRevoke();
      return json(state);
    }),
    route("GET", "/api/pairing/tailscale", async () => json(await tailscale.getStatus(getPort()))),
    route("POST", "/api/pairing/tailscale/enable", async (context) => {
      parseInput(TailscaleActionRequestSchema, await context.readOptionalBody());
      return json(await tailscale.enableServe(getPort()));
    }),
    route("POST", "/api/pairing/tailscale/disable", async (context) => {
      parseInput(TailscaleActionRequestSchema, await context.readOptionalBody());
      return json(await tailscale.disableServe(getPort()));
    })
  ];
}
