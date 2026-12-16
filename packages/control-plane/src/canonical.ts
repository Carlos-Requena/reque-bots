import type { PendingApprovalRecord } from "@requena-bots/shared";
import { ControlPlaneError } from "./errors.js";

export type ActionBinding = Pick<
  PendingApprovalRecord,
  "actionKey" | "parameters" | "readOnlyHint" | "botId" | "sessionId"
>;

function reject(path: string, problem: string): never {
  throw new ControlPlaneError("invalid", `Value at ${path} ${problem}; only plain JSON is accepted.`);
}

function serialize(value: unknown, path: string, ancestors: readonly object[]): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : reject(path, "is not a finite number");
  }
  if (typeof value !== "object") {
    return reject(path, `has type ${typeof value}`);
  }
  if (ancestors.includes(value)) {
    return reject(path, "is circular");
  }
  const lineage = [...ancestors, value];
  if (Array.isArray(value)) {
    const items = Array.from(value, (item: unknown, index) =>
      serialize(item, `${path}[${index}]`, lineage)
    );
    return `[${items.join(",")}]`;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    return reject(path, "is not a plain object");
  }
  const members = Object.entries(value)
    .filter(([, member]) => member !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, member]) => `${JSON.stringify(key)}:${serialize(member, `${path}.${key}`, lineage)}`);
  return `{${members.join(",")}}`;
}

/**
 * Serializes plain JSON with sorted keys, so equal payloads always produce equal text. Values JSON
 * would silently drop or rewrite (functions, bigint, Map, NaN) are rejected, because an approver
 * would otherwise never see them.
 */
export function canonicalJson(value: unknown): string {
  return serialize(value, "$", []);
}

/** Canonical identity of one action: what an approval authorizes and a checkpoint is bound to. */
export function describeAction(action: ActionBinding): string {
  return canonicalJson({
    actionKey: action.actionKey,
    botId: action.botId,
    parameters: action.parameters,
    readOnlyHint: action.readOnlyHint,
    sessionId: action.sessionId
  });
}
