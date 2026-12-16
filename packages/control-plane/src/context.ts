import { randomUUID } from "node:crypto";
import type { ActionRecordingEvent, AuditLogRecord } from "@requena-bots/shared";
import type { EgressSettings } from "./egress.js";
import type { SqliteStore } from "./sqlite-store.js";

export interface CorrelationInput {
  readonly conversationId: string;
  readonly turnId: string;
  readonly toolCallId?: string | undefined;
  readonly decisionId?: string | undefined;
}

export interface RecordActionInput {
  readonly eventKind: ActionRecordingEvent["eventKind"];
  readonly correlation: CorrelationInput;
  readonly metadata: ActionRecordingEvent["metadata"];
  readonly shellText?: string;
}

/** What the egress services share with the control plane that owns them. */
export interface GovernanceContext extends EgressSettings {
  readonly store: SqliteStore;
  readonly shutdown: AbortSignal;
  now(): Date;
  audit(
    eventType: AuditLogRecord["eventType"],
    correlation: CorrelationInput,
    summary: string
  ): void;
  recordAction(input: RecordActionInput): ActionRecordingEvent;
}

const CONTROL_PLANE_SCOPE = "control-plane";

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

/** Correlation for owner operations that belong to no conversation. */
export function controlPlaneCorrelation(): CorrelationInput {
  return { conversationId: CONTROL_PLANE_SCOPE, turnId: newId("op") };
}
