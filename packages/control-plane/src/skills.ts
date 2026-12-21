import { createHash } from "node:crypto";
import {
  CreateSkillRequestSchema,
  DAILY_SKILL_TEMPLATES,
  PatchSkillRequestSchema,
  SkillContentSchema,
  SkillFilterSchema,
  SyncSkillRequestSchema,
  type CreateSkillRequest,
  type DailySkillTemplateView,
  type PatchSkillRequest,
  type SkillContent,
  type SkillFilter,
  type SkillRecord
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import type { SqliteStore } from "./sqlite-store.js";

export interface SkillLibraryDeps {
  readonly context: GovernanceContext;
  readonly assertBot: (botId: string) => void;
  readonly revokeSkillGrants: (skillHash: string) => void;
}

const TEMPLATE_VERSION = 1;

function templateSource(templateId: string): string {
  return `template:${templateId}`;
}

function contentOf(skill: SkillContent): SkillContent {
  return {
    title: skill.title,
    whenToApply: skill.whenToApply,
    inputsAndAccess: skill.inputsAndAccess,
    stepsAndDecisionRules: skill.stepsAndDecisionRules,
    validation: skill.validation,
    deliveryFormat: skill.deliveryFormat,
    approvalActions: skill.approvalActions
  };
}

/** Digest of the canonical JSON of a skill's title and six declarative fields. */
export function hashSkillContent(skill: SkillContent): string {
  const digest = createHash("sha256").update(canonicalJson(contentOf(skill)), "utf8").digest("hex");
  return `sha256:${digest}`;
}

/** Returns a stored skill that this bot may use. The skill of one bot is closed to the others. */
export function requireUsableSkill(
  store: SqliteStore,
  skillId: string,
  botId: string
): SkillRecord {
  const skill = store.getSkill(skillId);
  if (skill === undefined) {
    throw new ControlPlaneError("not_found", `Unknown skill: ${skillId}`);
  }
  if (skill.scope === "bot" && skill.botId !== botId) {
    throw new ControlPlaneError("forbidden", `Skill '${skillId}' belongs to another bot.`);
  }
  return skill;
}

/**
 * Declarative skills and the team catalog. Publishing only makes a team skill available to sync.
 * Every bot works on its own synced copy, which changes only on the next sync.
 *
 * Standing allow rules and pending approvals are bound to a content digest. Whenever the content
 * of a skill changes or the skill is deleted, everything bound to the old digest is revoked in the
 * same transaction (CVE-2026-136998), even if another skill happens to have identical content.
 *
 * Installing a daily template copies it into a skill of its bot. Installing it again returns that skill
 * as it is, with the edits of the owner. Once that skill is deleted, the template installs afresh.
 */
export class SkillLibrary {
  constructor(private readonly deps: SkillLibraryDeps) {}

  list(filter: SkillFilter): readonly SkillRecord[] {
    return this.deps.context.store.listSkills(parseInput(SkillFilterSchema, filter));
  }

  get(id: string): SkillRecord {
    const skill = this.deps.context.store.getSkill(id);
    if (skill === undefined) {
      throw new ControlPlaneError("not_found", `Unknown skill: ${id}`);
    }
    return skill;
  }

  create(input: CreateSkillRequest): SkillRecord {
    const request = parseInput(CreateSkillRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      if (request.botId !== undefined) {
        this.deps.assertBot(request.botId);
      }
      const skill = this.build(request, { scope: request.scope, botId: request.botId });
      store.insertSkill(skill);
      this.audit(`Created ${skill.scope} skill '${skill.id}' (${skill.contentHash}).`);
      return skill;
    });
  }

  update(id: string, input: PatchSkillRequest): SkillRecord {
    const patch = parseInput(PatchSkillRequestSchema, input);
    return this.deps.context.store.transaction(() => {
      const current = this.get(id);
      const changes = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined)
      );
      const next = this.saveContent(current, parseInput(SkillContentSchema, {
        ...contentOf(current),
        ...changes
      }));
      this.audit(`Updated skill '${id}' to version ${next.version} (${next.contentHash}).`);
      return next;
    });
  }

  delete(id: string): void {
    const { context, revokeSkillGrants } = this.deps;
    context.store.transaction(() => {
      const skill = this.get(id);
      context.store.deleteSkill(id);
      const detached = context.store.detachSkillFromRoutines(id, this.nowIso());
      revokeSkillGrants(skill.contentHash);
      this.audit(`Deleted skill '${id}' and detached it from ${detached} routines.`);
    });
  }

  setPublished(id: string, isPublished: boolean): SkillRecord {
    const { store } = this.deps.context;
    return store.transaction(() => {
      const skill = this.get(id);
      if (skill.scope !== "team") {
        throw new ControlPlaneError("invalid", "Only team skills belong to the team catalog.");
      }
      if (skill.isPublished === isPublished) {
        return skill;
      }
      const next: SkillRecord = { ...skill, isPublished, updatedAtIso: this.nowIso() };
      store.updateSkill(next);
      this.audit(
        isPublished
          ? `Published skill '${id}' version ${skill.version} to the team catalog.`
          : `Removed skill '${id}' from the team catalog.`
      );
      return next;
    });
  }

  sync(sourceSkillId: string, botId: string): SkillRecord {
    const { targetBotId } = parseInput(SyncSkillRequestSchema, { targetBotId: botId });
    const { store } = this.deps.context;
    return store.transaction(() => {
      this.deps.assertBot(targetBotId);
      const source = this.get(sourceSkillId);
      if (source.scope !== "team" || !source.isPublished) {
        throw new ControlPlaneError(
          "forbidden",
          "Only a skill published in the team catalog can be synced."
        );
      }
      const existing = store.findSyncedSkill(source.id, targetBotId);
      const copy =
        existing === undefined
          ? this.build(source, {
              scope: "bot",
              botId: targetBotId,
              syncedFromSkillId: source.id,
              syncedVersion: source.version
            })
          : this.saveContent(
              { ...existing, syncedVersion: source.version },
              contentOf(source)
            );
      if (existing === undefined) {
        store.insertSkill(copy);
      }
      this.audit(
        `Synced skill '${source.id}' version ${source.version} to '${copy.id}' of bot '${targetBotId}'.`
      );
      return copy;
    });
  }

  listTemplates(): readonly DailySkillTemplateView[] {
    const { store } = this.deps.context;
    return DAILY_SKILL_TEMPLATES.map((template) => {
      const installed = store.findSyncedSkill(templateSource(template.id), template.botId);
      return { ...template, ...(installed === undefined ? {} : { installedSkillId: installed.id }) };
    });
  }

  installTemplate(templateId: string): { readonly skill: SkillRecord; readonly isNew: boolean } {
    const template = DAILY_SKILL_TEMPLATES.find(({ id }) => id === templateId);
    if (template === undefined) {
      throw new ControlPlaneError("not_found", `Unknown skill template: ${templateId}`);
    }
    const { botId } = template;
    const syncedFromSkillId = templateSource(templateId);
    const { store } = this.deps.context;
    return store.transaction(() => {
      this.deps.assertBot(botId);
      const existing = store.findSyncedSkill(syncedFromSkillId, botId);
      if (existing !== undefined) {
        return { skill: existing, isNew: false };
      }
      const skill = this.build(template, {
        scope: "bot",
        botId,
        syncedFromSkillId,
        syncedVersion: TEMPLATE_VERSION
      });
      store.insertSkill(skill);
      this.audit(`Installed daily template '${templateId}' as skill '${skill.id}' of bot '${botId}'.`);
      return { skill, isNew: true };
    });
  }

  private build(
    content: SkillContent,
    identity: Pick<SkillRecord, "scope" | "botId" | "syncedFromSkillId" | "syncedVersion">
  ): SkillRecord {
    const createdAtIso = this.nowIso();
    return {
      ...contentOf(content),
      ...identity,
      id: newId("skill"),
      contentHash: hashSkillContent(content),
      version: 1,
      isPublished: false,
      createdAtIso,
      updatedAtIso: createdAtIso
    };
  }

  private saveContent(current: SkillRecord, content: SkillContent): SkillRecord {
    const contentHash = hashSkillContent(content);
    const hasChanged = contentHash !== current.contentHash;
    const next: SkillRecord = {
      ...current,
      ...content,
      contentHash,
      version: hasChanged ? current.version + 1 : current.version,
      updatedAtIso: this.nowIso()
    };
    this.deps.context.store.updateSkill(next);
    if (hasChanged) {
      this.deps.revokeSkillGrants(current.contentHash);
    }
    return next;
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private audit(summary: string): void {
    this.deps.context.audit("skill_change", controlPlaneCorrelation(), summary);
  }
}
