import {
  CommentOnPageBlockRequestSchema,
  CreatePageRequestSchema,
  PatchPageRequestSchema,
  TriggerPageActionRequestSchema,
  type CommentOnPageBlockRequest,
  type CreatePageRequest,
  type InvokeMcpToolRequest,
  type McpInvocationOutcome,
  type PageActionResult,
  type PageBlock,
  type PageCommentRecord,
  type PageRecord,
  type PatchPageRequest,
  type RoutineRunRecord,
  type TriggerPageActionRequest
} from "@requena-bots/shared";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";

export interface PageLibraryDeps {
  readonly context: GovernanceContext;
  readonly assertBot: (botId: string) => void;
  readonly openSession: (page: PageRecord) => string;
  readonly startRoutine: (routineId: string, expectedBotId: string) => RoutineRunRecord;
  readonly invoke: (
    serverId: string,
    request: InvokeMcpToolRequest
  ) => Promise<McpInvocationOutcome>;
}

/**
 * Interactive pages made of declarative blocks. A page never holds code, markup, or remote URLs.
 *
 * - A comment is anchored to one block, and may replace exactly that block. The other blocks stay
 *   as they are, and only a replacement raises `version`.
 * - An action button has no authority of its own. A routine starts under the same quotas as any
 *   other run, and a tool call goes through the MCP gateway as the bot of the page. If that asks for
 *   an approval, trigger the button again with the returned ids once the owner has decided.
 */
export class PageLibrary {
  constructor(private readonly deps: PageLibraryDeps) {}

  list(botId?: string): readonly PageRecord[] {
    return this.deps.context.store.listPages(botId);
  }

  get(id: string): PageRecord {
    const page = this.deps.context.store.getPage(id);
    if (page === undefined) {
      throw new ControlPlaneError("not_found", `Unknown page: ${id}`);
    }
    return page;
  }

  create(input: CreatePageRequest): PageRecord {
    const request = parseInput(CreatePageRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      this.deps.assertBot(request.botId);
      const createdAtIso = this.nowIso();
      const page: PageRecord = {
        ...request,
        id: newId("page"),
        version: 1,
        createdAtIso,
        updatedAtIso: createdAtIso,
        lastRefreshedAtIso: createdAtIso,
        comments: []
      };
      store.insertPage(page);
      this.audit(`Created page '${page.id}' of bot '${page.botId}'.`);
      return page;
    });
  }

  update(id: string, input: PatchPageRequest): PageRecord {
    const patch = parseInput(PatchPageRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      const current = this.get(id);
      const next: PageRecord = {
        ...current,
        title: patch.title ?? current.title,
        summary: patch.summary ?? current.summary,
        blocks: patch.blocks ?? current.blocks,
        version: current.version + 1,
        updatedAtIso: this.nowIso()
      };
      store.updatePage(next);
      this.audit(`Updated page '${id}' to version ${next.version}: ${Object.keys(patch).join(", ")}.`);
      return next;
    });
  }

  delete(id: string): void {
    const { store } = this.deps.context;
    store.transaction(() => {
      this.get(id);
      store.deletePage(id);
      store.deleteAutomationSession("page", id);
      this.audit(`Deleted page '${id}'.`);
    });
  }

  refresh(id: string): PageRecord {
    const { store } = this.deps.context;
    return store.transaction(() => {
      const next: PageRecord = { ...this.get(id), lastRefreshedAtIso: this.nowIso() };
      store.updatePage(next);
      this.audit(`Refreshed page '${id}'.`);
      return next;
    });
  }

  commentOnBlock(id: string, blockId: string, input: CommentOnPageBlockRequest): PageRecord {
    const { author, comment, updatedBlock } = parseInput(CommentOnPageBlockRequestSchema, input);
    const { store } = this.deps.context;
    if (updatedBlock !== undefined && updatedBlock.id !== blockId) {
      throw new ControlPlaneError("invalid", "The updated block must keep the id of its block.");
    }
    return store.transaction(() => {
      const page = this.get(id);
      this.requireBlock(page, blockId);
      const createdAtIso = this.nowIso();
      const record: PageCommentRecord = {
        id: newId("comment"),
        blockId,
        author,
        comment,
        replacedBlock: updatedBlock !== undefined,
        createdAtIso
      };
      store.insertPageComment(id, record);
      if (updatedBlock !== undefined) {
        store.updatePage({
          ...page,
          blocks: page.blocks.map((block) => (block.id === blockId ? updatedBlock : block)),
          version: page.version + 1,
          updatedAtIso: createdAtIso
        });
      }
      this.audit(
        `'${author}' commented on block '${blockId}' of page '${id}'${updatedBlock === undefined ? "" : " and replaced it"}.`
      );
      return this.get(id);
    });
  }

  async trigger(
    id: string,
    blockId: string,
    input: TriggerPageActionRequest
  ): Promise<PageActionResult> {
    const correlation = parseInput(TriggerPageActionRequestSchema, input);
    const page = this.get(id);
    const block = this.requireBlock(page, blockId);
    if (block.kind !== "action_button") {
      throw new ControlPlaneError("invalid", `Block '${blockId}' is not an action button.`);
    }
    const { action } = block;
    this.audit(`Triggered action '${blockId}' (${action.kind}) of page '${id}'.`);
    if (action.kind === "run_routine") {
      return { kind: "run_routine", run: this.deps.startRoutine(action.routineId, page.botId) };
    }
    const ids = {
      sessionId: correlation.sessionId ?? this.deps.openSession(page),
      turnId: correlation.turnId ?? newId("turn"),
      toolCallId: correlation.toolCallId ?? newId("call")
    };
    const outcome = await this.deps.invoke(action.serverId, {
      ...ids,
      botId: page.botId,
      toolName: action.toolName,
      arguments: action.arguments,
      skillId: action.skillId
    });
    return { kind: "invoke_mcp", ...ids, outcome };
  }

  private requireBlock(page: PageRecord, blockId: string): PageBlock {
    const block = page.blocks.find((candidate) => candidate.id === blockId);
    if (block === undefined) {
      throw new ControlPlaneError("not_found", `Page '${page.id}' has no block '${blockId}'.`);
    }
    return block;
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private audit(summary: string): void {
    this.deps.context.audit("page_change", controlPlaneCorrelation(), summary);
  }
}
