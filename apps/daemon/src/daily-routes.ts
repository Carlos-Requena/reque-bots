import { parseInput, type DurableControlPlane } from "@requena-bots/control-plane";
import {
  CreateMemoryProposalRequestSchema,
  CreateWebWatchRequestSchema,
  DistillMemoryRequestSchema,
  MemoryProposalStatusSchema,
  MemorySearchRequestSchema,
  PatchBotMemoryRequestSchema,
  PatchWebWatchRequestSchema
} from "@requena-bots/shared";
import { json, param, route, type Route } from "./routing.js";

function createNotificationRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/today", () => json(controlPlane.getToday())),
    route("GET", "/api/notifications", ({ query }) =>
      json({
        notifications: controlPlane.listNotifications({ unreadOnly: query.get("unread") === "true" }),
        unread: controlPlane.countUnreadNotifications()
      })
    ),
    route("POST", "/api/notifications/read-all", () =>
      json({ updated: controlPlane.markAllNotificationsRead() })
    ),
    route("POST", "/api/notifications/:id/read", (context) =>
      json(controlPlane.markNotificationRead(param(context, "id")))
    )
  ];
}

function createWatchRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/watches", ({ query }) =>
      json({ watches: controlPlane.listWebWatches(query.get("botId") ?? undefined) })
    ),
    route("POST", "/api/watches", async (context) =>
      json(
        controlPlane.createWebWatch(
          parseInput(CreateWebWatchRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("PATCH", "/api/watches/:id", async (context) =>
      json(
        controlPlane.updateWebWatch(
          param(context, "id"),
          parseInput(PatchWebWatchRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/watches/:id", (context) => {
      controlPlane.deleteWebWatch(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/watches/:id/check", async (context) =>
      json(await controlPlane.checkWebWatch(param(context, "id")))
    )
  ];
}

function createMemoryRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/memory/search", ({ query }) => {
      const limit = query.get("limit");
      const request = parseInput(MemorySearchRequestSchema, {
        query: query.get("q") ?? undefined,
        botId: query.get("botId") ?? undefined,
        limit: limit === null ? undefined : Number(limit)
      });
      return json({ results: controlPlane.searchMemory(request) });
    }),
    route("DELETE", "/api/memory/account/:key", (context) => {
      context.requireGovernedAccess();
      controlPlane.deleteAccountFact(param(context, "key"));
      return json({ deleted: true });
    }),
    route("PATCH", "/api/memory/bots/:botId/:id", async (context) =>
      json(
        controlPlane.updateBotMemory(
          param(context, "botId"),
          param(context, "id"),
          parseInput(PatchBotMemoryRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/memory/bots/:botId/:id", (context) => {
      controlPlane.deleteBotMemory(param(context, "botId"), param(context, "id"));
      return json({ deleted: true });
    }),
    route("GET", "/api/memory/proposals", ({ query }) => {
      const status = query.get("status");
      return json({
        proposals: controlPlane.listMemoryProposals(
          status === null ? undefined : parseInput(MemoryProposalStatusSchema, status)
        )
      });
    }),
    route("POST", "/api/memory/proposals", async (context) =>
      json(
        controlPlane.proposeMemory(
          parseInput(CreateMemoryProposalRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("POST", "/api/memory/proposals/:id/accept", (context) =>
      json(controlPlane.acceptMemoryProposal(param(context, "id")))
    ),
    route("POST", "/api/memory/proposals/:id/dismiss", (context) =>
      json(controlPlane.dismissMemoryProposal(param(context, "id")))
    ),
    route("POST", "/api/memory/distill", async (context) =>
      json(
        controlPlane.distillDailyMemory(
          parseInput(DistillMemoryRequestSchema, await context.readOptionalBody())
        )
      )
    )
  ];
}

function createTemplateRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/skills/templates", () =>
      json({ templates: controlPlane.listDailySkillTemplates() })
    ),
    route("POST", "/api/skills/templates/:id/install", (context) => {
      const { skill, isNew } = controlPlane.installDailySkillTemplate(param(context, "id"));
      return json(skill, isNew ? 201 : 200);
    })
  ];
}

/**
 * The daily view, its notifications, web watches, editable memory, and the Daily Skills Pack. All of it
 * is private owner data, so every route needs governed access. `isGovernedPath` covers each path except
 * `DELETE /api/memory/account/:key`, which shares its path with an open route and checks for itself.
 */
export function createDailyRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    ...createNotificationRoutes(controlPlane),
    ...createWatchRoutes(controlPlane),
    ...createMemoryRoutes(controlPlane),
    ...createTemplateRoutes(controlPlane)
  ];
}
