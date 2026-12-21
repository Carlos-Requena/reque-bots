import { parseInput, type DurableControlPlane } from "@requena-bots/control-plane";
import {
  CommentOnPageBlockRequestSchema,
  CompileRoutineCodeRequestSchema,
  CreatePageRequestSchema,
  CreateRoutineRequestSchema,
  CreateRoutineTriggerRequestSchema,
  CreateSkillRequestSchema,
  PatchPageRequestSchema,
  PatchRoutineRequestSchema,
  PatchSkillRequestSchema,
  ProactivityTickRequestSchema,
  RejectProactivityRequestSchema,
  SetProactivityRequestSchema,
  SkillFilterSchema,
  SyncSkillRequestSchema,
  ToggleChecklistItemRequestSchema,
  TriggerPageActionRequestSchema
} from "@requena-bots/shared";
import { json, param, route, type Route } from "./routing.js";

const QUERY_FLAGS: Readonly<Record<string, boolean>> = { true: true, false: false };
const WEBHOOK_PATH_RE = /^\/api\/webhooks\/[^/]+$/;

/**
 * Tells whether a request is a webhook delivery. It carries the secret of its trigger instead of
 * the daemon token, so it skips the daemon token check and its route verifies that secret.
 */
export function isWebhookDelivery(method: string, pathname: string): boolean {
  return method === "POST" && WEBHOOK_PATH_RE.test(pathname);
}

export function createSkillRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/skills", ({ query }) => {
      const published = query.get("published");
      const filter = parseInput(SkillFilterSchema, {
        scope: query.get("scope") ?? undefined,
        botId: query.get("botId") ?? undefined,
        isPublished: published === null ? undefined : (QUERY_FLAGS[published] ?? published)
      });
      return json({ skills: controlPlane.listSkills(filter) });
    }),
    route("POST", "/api/skills", async (context) =>
      json(
        controlPlane.createSkill(parseInput(CreateSkillRequestSchema, await context.readBody())),
        201
      )
    ),
    route("PATCH", "/api/skills/:id", async (context) =>
      json(
        controlPlane.updateSkill(
          param(context, "id"),
          parseInput(PatchSkillRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/skills/:id", (context) => {
      controlPlane.deleteSkill(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/skills/:id/publish", (context) =>
      json(controlPlane.publishSkill(param(context, "id")))
    ),
    route("POST", "/api/skills/:id/unpublish", (context) =>
      json(controlPlane.unpublishSkill(param(context, "id")))
    ),
    route("POST", "/api/skills/:id/sync", async (context) => {
      const { targetBotId } = parseInput(SyncSkillRequestSchema, await context.readBody());
      return json(controlPlane.syncSkillFromCatalog(param(context, "id"), targetBotId));
    })
  ];
}

/** Routine routes, plus the webhook ingress, which answers before the run it started finishes. */
export function createRoutineRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/routines", ({ query }) =>
      json({ routines: controlPlane.listRoutines(query.get("botId") ?? undefined) })
    ),
    route("POST", "/api/routines", async (context) =>
      json(
        controlPlane.createRoutine(
          parseInput(CreateRoutineRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("POST", "/api/routines/tick", () => json(controlPlane.tickRoutines())),
    route("PATCH", "/api/routines/:id", async (context) =>
      json(
        controlPlane.updateRoutine(
          param(context, "id"),
          parseInput(PatchRoutineRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/routines/:id", (context) => {
      controlPlane.deleteRoutine(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/routines/:id/triggers", async (context) =>
      json(
        controlPlane.addRoutineTrigger(
          param(context, "id"),
          parseInput(CreateRoutineTriggerRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("DELETE", "/api/routines/:id/triggers/:triggerId", (context) => {
      controlPlane.deleteRoutineTrigger(param(context, "id"), param(context, "triggerId"));
      return json({ deleted: true });
    }),
    route("POST", "/api/routines/:id/triggers/:triggerId/rotate-secret", (context) =>
      json(
        controlPlane.rotateRoutineTriggerSecret(param(context, "id"), param(context, "triggerId"))
      )
    ),
    route("GET", "/api/routines/:id/runs", (context) =>
      json({ runs: controlPlane.listRoutineRuns(param(context, "id")) })
    ),
    route("POST", "/api/routines/:id/test", async (context) =>
      json(await controlPlane.testRoutine(param(context, "id")))
    ),
    route("POST", "/api/routines/:id/compile-code", async (context) =>
      json(
        await controlPlane.compileRoutineCode(
          param(context, "id"),
          parseInput(CompileRoutineCodeRequestSchema, await context.readOptionalBody())
        )
      )
    ),
    route("POST", "/api/webhooks/:routineId", (context) =>
      json(controlPlane.triggerRoutineWebhook(param(context, "routineId"), context.presentedBearer))
    )
  ];
}

export function createProactivityRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("POST", "/api/bots/:id/proactivity", async (context) =>
      json(
        controlPlane.setBotProactivity(
          param(context, "id"),
          parseInput(SetProactivityRequestSchema, await context.readBody())
        )
      )
    ),
    route("POST", "/api/bots/:id/proactivity/reject", async (context) => {
      const { reason } = parseInput(
        RejectProactivityRequestSchema,
        await context.readOptionalBody()
      );
      return json(controlPlane.rejectBotProactivity(param(context, "id"), reason));
    }),
    route("POST", "/api/proactivity/tick", async (context) =>
      json(
        await controlPlane.runProactivityTick(
          parseInput(ProactivityTickRequestSchema, await context.readBody())
        )
      )
    )
  ];
}

export function createPageRoutes(controlPlane: DurableControlPlane): readonly Route[] {
  return [
    route("GET", "/api/pages", ({ query }) =>
      json({ pages: controlPlane.listPages(query.get("botId") ?? undefined) })
    ),
    route("POST", "/api/pages", async (context) =>
      json(
        controlPlane.createPage(parseInput(CreatePageRequestSchema, await context.readBody())),
        201
      )
    ),
    route("GET", "/api/pages/:id", (context) => json(controlPlane.getPage(param(context, "id")))),
    route("PATCH", "/api/pages/:id", async (context) =>
      json(
        controlPlane.updatePage(
          param(context, "id"),
          parseInput(PatchPageRequestSchema, await context.readBody())
        )
      )
    ),
    route("DELETE", "/api/pages/:id", (context) => {
      controlPlane.deletePage(param(context, "id"));
      return json({ deleted: true });
    }),
    route("POST", "/api/pages/:id/refresh", async (context) =>
      json(await controlPlane.refreshPage(param(context, "id")))
    ),
    route("POST", "/api/pages/:id/checklist", async (context) =>
      json(
        controlPlane.togglePageChecklistItem(
          param(context, "id"),
          parseInput(ToggleChecklistItemRequestSchema, await context.readBody())
        )
      )
    ),
    route("POST", "/api/pages/:id/blocks/:blockId/comment", async (context) =>
      json(
        controlPlane.commentOnPageBlock(
          param(context, "id"),
          param(context, "blockId"),
          parseInput(CommentOnPageBlockRequestSchema, await context.readBody())
        ),
        201
      )
    ),
    route("POST", "/api/pages/:id/blocks/:blockId/trigger", async (context) => {
      const result = await controlPlane.triggerPageAction(
        param(context, "id"),
        param(context, "blockId"),
        parseInput(TriggerPageActionRequestSchema, await context.readOptionalBody())
      );
      const isPending =
        result.kind === "invoke_mcp" && result.outcome.status === "approval_required";
      return json(result, isPending ? 202 : 200);
    })
  ];
}
