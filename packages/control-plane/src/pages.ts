import {
  classifyMcpTool,
  CommentOnPageBlockRequestSchema,
  CreatePageRequestSchema,
  DEFAULT_OWNER_USER,
  McpApprovalParametersSchema,
  PatchPageRequestSchema,
  ToggleChecklistItemRequestSchema,
  TriggerPageActionRequestSchema,
  type CommentOnPageBlockRequest,
  type CreatePageRequest,
  type InvokeMcpToolRequest,
  type McpInvocationOutcome,
  type PageActionResult,
  type PageBlock,
  type PageCommentRecord,
  type PageDataBinding,
  type PageRecord,
  type PatchPageRequest,
  type PendingApprovalRecord,
  type RoutineRunRecord,
  type TodaySnapshot,
  type ToggleChecklistItemRequest,
  type TriggerPageActionRequest,
  type WebWatchRecord
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import { toInertPageText } from "./inert-text.js";
import { requireUsableSkill } from "./skills.js";
import { describeMcpResult } from "./text.js";
import { describeToday } from "./today.js";
import { describeWatch } from "./web-watch.js";

const MAX_REFRESHED_CHARS = 20_000;
const REUSE_APPROVAL_MS = 30 * 60 * 1000;

type McpReadBinding = Extract<PageDataBinding, { kind: "mcp_read" }>;

export interface PageLibraryDeps {
  readonly context: GovernanceContext;
  readonly assertBot: (botId: string) => void;
  readonly openSession: (page: PageRecord) => string;
  readonly startRoutine: (routineId: string, expectedBotId: string) => RoutineRunRecord;
  readonly invoke: (
    serverId: string,
    request: InvokeMcpToolRequest
  ) => Promise<McpInvocationOutcome>;
  readonly currentDestination: (serverId: string) => string | undefined;
  readonly getWatch: (id: string) => WebWatchRecord;
  readonly readToday: () => TodaySnapshot;
}

/**
 * Interactive pages made of declarative blocks. A page never holds code, markup, or remote URLs.
 *
 * - A comment is anchored to one block, and may replace exactly that block. The other blocks stay
 *   as they are, and only a replacement raises `version`.
 * - An action button has no authority of its own. A routine starts under the same quotas as any
 *   other run, and a tool call goes through the MCP gateway as the bot of the page. If that asks for
 *   an approval, trigger the button again with the returned ids once the owner has decided.
 * - `refresh` fills the `markdown` block of a data binding from its source, as inert text. An MCP source
 *   must be a tool registered as read-only, and runs through the gateway as the bot of the page. If an
 *   `ask_first` rule matches it, the refresh fails until the owner allows the pending approval, and the
 *   next refresh within 30 minutes uses it. A watch must belong to the bot of the page. If the page or
 *   its binding changes while the source answers, nothing is stored. Without a binding, a refresh only
 *   updates `lastRefreshedAtIso`.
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
        pinnedToToday: patch.pinnedToToday ?? current.pinnedToToday,
        icon: patch.icon === undefined ? current.icon : (patch.icon ?? undefined),
        dataBinding:
          patch.dataBinding === undefined ? current.dataBinding : (patch.dataBinding ?? undefined),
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

  toggleChecklistItem(id: string, input: ToggleChecklistItemRequest): PageRecord {
    const { blockId, itemId, done } = parseInput(ToggleChecklistItemRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      const page = this.get(id);
      const block = this.requireBlock(page, blockId);
      if (block.kind !== "checklist") {
        throw new ControlPlaneError("invalid", `Block '${blockId}' is not a checklist.`);
      }
      if (!block.items.some((item) => item.id === itemId)) {
        throw new ControlPlaneError("not_found", `Checklist '${blockId}' has no item '${itemId}'.`);
      }
      const updatedBlock: PageBlock = {
        ...block,
        items: block.items.map((item) => (item.id === itemId ? { ...item, done } : item))
      };
      const next = this.replaceBlock(page, updatedBlock);
      store.updatePage(next);
      this.audit(
        `Marked item '${itemId}' of checklist '${blockId}' on page '${id}' as ${done ? "done" : "open"}.`
      );
      return next;
    });
  }

  async refresh(id: string): Promise<PageRecord> {
    const { store } = this.deps.context;
    const page = this.get(id);
    const { dataBinding } = page;
    if (dataBinding === undefined) {
      return store.transaction(() => {
        const next: PageRecord = { ...this.get(id), lastRefreshedAtIso: this.nowIso() };
        store.updatePage(next);
        this.audit(`Refreshed page '${id}'.`);
        return next;
      });
    }
    const initialBlock = this.requireMarkdownBlock(page, dataBinding.targetBlockId);
    const markdown = toInertPageText(
      await this.readSource(page, dataBinding),
      MAX_REFRESHED_CHARS
    );
    return store.transaction(() => {
      const current = this.get(id);
      const isSameBinding =
        current.dataBinding !== undefined &&
        canonicalJson(current.dataBinding) === canonicalJson(dataBinding);
      if (!isSameBinding) {
        throw new ControlPlaneError("conflict", "The page changed while it was being refreshed.");
      }
      const block = this.requireMarkdownBlock(current, dataBinding.targetBlockId);
      if (canonicalJson(block) !== canonicalJson(initialBlock)) {
        throw new ControlPlaneError("conflict", "The target block changed while it was being refreshed.");
      }
      const next: PageRecord = {
        ...this.replaceBlock(current, { ...block, markdown }),
        lastRefreshedAtIso: this.nowIso()
      };
      store.updatePage(next);
      this.audit(
        `Refreshed block '${block.id}' of page '${id}' from ${dataBinding.kind} to version ${next.version}.`
      );
      return next;
    });
  }

  private async readSource(page: PageRecord, binding: PageDataBinding): Promise<string> {
    switch (binding.kind) {
      case "mcp_read":
        return this.readTool(page, binding);
      case "web_watch": {
        const watch = this.deps.getWatch(binding.watchId);
        if (watch.botId !== page.botId) {
          throw new ControlPlaneError("forbidden", "A page can only show watches of its own bot.");
        }
        return describeWatch(watch);
      }
      case "today_summary":
        return describeToday(this.deps.readToday());
    }
  }

  private async readTool(page: PageRecord, binding: McpReadBinding): Promise<string> {
    const { serverId, toolName, skillId } = binding;
    const toolArguments = binding.arguments ?? {};
    const tool = this.deps.context.store
      .getMcpServer(serverId)
      ?.tools.find(({ name }) => name === toolName);
    if (tool === undefined || classifyMcpTool(tool) !== "read") {
      throw new ControlPlaneError(
        "forbidden",
        `A page can only refresh from a registered read-only tool, and '${serverId}.${toolName}' is not one.`
      );
    }
    const sessionId = this.deps.openSession(page);
    const open = this.findOpenApproval(sessionId, page.botId, binding);
    const outcome = await this.deps.invoke(serverId, {
      sessionId,
      turnId: open?.turnId ?? newId("turn"),
      toolCallId: open?.toolCallId ?? newId("call"),
      botId: page.botId,
      toolName,
      arguments: toolArguments,
      skillId
    });
    if (outcome.status !== "completed") {
      throw new ControlPlaneError(
        "forbidden",
        `This read waits for approval '${outcome.approval.id}'. Refresh again after you allow it.`
      );
    }
    return describeMcpResult(outcome.result);
  }

  private findOpenApproval(
    sessionId: string,
    botId: string,
    { serverId, toolName, arguments: toolArguments = {}, skillId }: McpReadBinding
  ): PendingApprovalRecord | undefined {
    const { store, now } = this.deps.context;
    const server = store.getMcpServer(serverId);
    const destination = this.deps.currentDestination(serverId);
    if (server === undefined || destination === undefined) {
      return undefined;
    }
    const skillHash =
      skillId === undefined ? undefined : requireUsableSkill(store, skillId, botId).contentHash;
    return store
      .listOpenApprovals(
        {
          sessionId,
          botId,
          actionKey: `mcp.${serverId}.${toolName}`,
          originatingUser: DEFAULT_OWNER_USER
        },
        new Date(now().getTime() - REUSE_APPROVAL_MS).toISOString()
      )
      .find(({ parameters }) => {
        const asked = McpApprovalParametersSchema.safeParse(parameters).data;
        return (
          asked !== undefined &&
          asked.target.destination === destination &&
          asked.target.vaultSecretId === server.vaultSecretId &&
          asked.target.skillHash === skillHash &&
          canonicalJson(asked.arguments) === canonicalJson(toolArguments)
        );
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

  private replaceBlock(page: PageRecord, updatedBlock: PageBlock): PageRecord {
    return {
      ...page,
      blocks: page.blocks.map((block) => (block.id === updatedBlock.id ? updatedBlock : block)),
      version: page.version + 1,
      updatedAtIso: this.nowIso()
    };
  }

  private requireMarkdownBlock(
    page: PageRecord,
    blockId: string
  ): Extract<PageBlock, { kind: "markdown" }> {
    const block = this.requireBlock(page, blockId);
    if (block.kind !== "markdown") {
      throw new ControlPlaneError("invalid", `Block '${blockId}' is not a markdown block.`);
    }
    return block;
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
