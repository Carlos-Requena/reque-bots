import {
  ControlPlaneError,
  parseInput,
  type DurableControlPlane
} from "@requena-bots/control-plane";
import {
  ConfigureGoogleRequestSchema,
  GoogleEmptyRequestSchema,
  StartGoogleRequestSchema
} from "@requena-bots/shared";
import { isAuthorized } from "./network.js";
import { json, route, type RequestContext, type Route } from "./routing.js";

/**
 * Routes that manage the direct Google connection. They accept only `ownerToken`, the bearer token
 * of the daemon itself. A credential that the daemon trusts elsewhere, such as the token of a paired
 * device, is refused, and so is every request to a daemon without a token.
 */
export function createGoogleRoutes(
  { google }: Pick<DurableControlPlane, "google">,
  ownerToken: string
): readonly Route[] {
  const ownerRoute = (method: string, path: string, handle: Route["handle"]): Route =>
    route(method, path, (context: RequestContext) => {
      const isOwner =
        ownerToken.length > 0 &&
        isAuthorized(`Bearer ${context.presentedBearer ?? ""}`, ownerToken);
      if (!isOwner) {
        throw new ControlPlaneError(
          context.hasVerifiedBearer ? "forbidden" : "unauthorized",
          "Only the owner token of this daemon can manage Google."
        );
      }
      return handle(context);
    });
  return [
    ownerRoute("GET", "/api/google", () => json(google.status())),
    ownerRoute("POST", "/api/google/configure", async (context) =>
      json(google.configure(parseInput(ConfigureGoogleRequestSchema, await context.readBody())))
    ),
    ownerRoute("POST", "/api/google/start", async (context) =>
      json(await google.start(parseInput(StartGoogleRequestSchema, await context.readBody())))
    ),
    ownerRoute("POST", "/api/google/cancel", async (context) => {
      parseInput(GoogleEmptyRequestSchema, await context.readOptionalBody());
      return json(google.cancel());
    }),
    ownerRoute("POST", "/api/google/disconnect", async (context) => {
      parseInput(GoogleEmptyRequestSchema, await context.readOptionalBody());
      return json(await google.disconnect());
    })
  ];
}
