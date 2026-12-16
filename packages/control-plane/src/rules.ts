import { MAX_RULES_PER_KIND, type ApprovalRule } from "@requena-bots/shared";
import { ControlPlaneError } from "./errors.js";

/**
 * Checks that `candidate` fits the per-kind cap and returns the rule to evict, if any.
 * `existing` must be ordered oldest first. Locked rules and ask_first rules are never evicted.
 */
export function selectRuleEviction(
  existing: readonly ApprovalRule[],
  candidate: ApprovalRule
): ApprovalRule | undefined {
  if (existing.some((rule) => rule.id === candidate.id)) {
    throw new ControlPlaneError("conflict", `Approval rule already exists: ${candidate.id}`);
  }
  const sameKind = existing.filter((rule) => rule.kind === candidate.kind);
  if (sameKind.length < MAX_RULES_PER_KIND) {
    return undefined;
  }
  if (candidate.kind === "ask_first") {
    throw new ControlPlaneError(
      "conflict",
      `Maximum of ${MAX_RULES_PER_KIND} ask_first rules reached.`
    );
  }
  const evicted = sameKind.find((rule) => !rule.lockedByOwner);
  if (evicted === undefined) {
    throw new ControlPlaneError(
      "conflict",
      `Maximum of ${MAX_RULES_PER_KIND} allow_automatically rules reached and all are locked.`
    );
  }
  return evicted;
}
