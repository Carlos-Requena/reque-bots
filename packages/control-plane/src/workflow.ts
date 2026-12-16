import {
  ApprovalActionKeySchema,
  type CheckpointRecord,
  type CheckpointStatus,
  type CreateApprovalRequest,
  type PendingApprovalRecord,
  type PolicyEvaluationResult
} from "@requena-bots/shared";
import { describeAction } from "./canonical.js";
import { ControlPlaneError, describeError, parseInput } from "./errors.js";
import type { RuntimeLease } from "./runtime-lease.js";
import type { SqliteStore } from "./sqlite-store.js";

/**
 * `results` holds the outputs of the preceding steps, replayed from checkpoints on resume.
 * `isRecovery` is true when an earlier attempt started this step and never recorded its outcome.
 */
export interface DurableStepContext {
  readonly turnId: string;
  readonly stepIndex: number;
  readonly idempotencyKey: string;
  readonly results: readonly unknown[];
  readonly isRecovery: boolean;
}

/**
 * One checkpointed step. Completed steps never run again, and a step claimed by a live runtime is
 * never run by another one.
 *
 * - If the process dies mid-step, `reconcile` may report the recorded outcome; otherwise `run` is
 *   retried with the same `idempotencyKey` so the external system can deduplicate it.
 * - If `run` returned but its result could not be saved, the step needs reconciliation: only
 *   `reconcile` can complete it, and `run` is never called again.
 * - `approval` is bound to the step when it is first claimed. Resuming with another action,
 *   payload, or hint is a conflict.
 */
export interface DurableStep {
  readonly idempotencyKey: string;
  readonly approval?: Pick<CreateApprovalRequest, "actionKey" | "parameters" | "readOnlyHint">;
  run(context: DurableStepContext): Promise<unknown>;
  reconcile?(context: DurableStepContext): Promise<{ readonly result: unknown } | undefined>;
}

export interface DurableWorkflow {
  readonly turnId: string;
  readonly sessionId: string;
  readonly botId: string;
  readonly steps: readonly DurableStep[];
  readonly originatingUser?: string;
  readonly isBackgroundRoutine?: boolean;
  readonly signal?: AbortSignal;
}

interface StepFailure {
  readonly status: "failed" | "needs_reconciliation";
  readonly stepIndex: number;
  readonly error: string;
}

export type DurableWorkflowOutcome =
  | { readonly status: "completed"; readonly results: readonly unknown[] }
  | { readonly status: "aborted"; readonly nextStepIndex: number }
  | {
      readonly status: "waiting_approval";
      readonly stepIndex: number;
      readonly approval: PendingApprovalRecord;
    }
  | StepFailure;

/** `isReplay` marks a retried tool call that returned its existing approval record. */
export type ApprovalRequestOutcome = PolicyEvaluationResult & {
  readonly approval?: PendingApprovalRecord;
  readonly isReplay?: boolean;
};

export interface WorkflowEngineDeps {
  readonly store: SqliteStore;
  readonly lease: RuntimeLease;
  readonly nowIso: () => string;
  readonly requestApproval: (request: CreateApprovalRequest) => ApprovalRequestOutcome;
  readonly getApproval: (id: string) => PendingApprovalRecord;
  readonly onFinished: (workflow: DurableWorkflow, outcome: DurableWorkflowOutcome) => void;
}

interface StepState {
  readonly result?: unknown;
  readonly approvalId?: string;
  readonly error?: string;
  readonly isInterrupted?: boolean;
}

interface PlannedStep {
  readonly step: DurableStep;
  readonly stepIndex: number;
  readonly actionDescriptor: string | undefined;
}

type ApprovalGate =
  | { readonly verdict: "proceed"; readonly approvalId?: string }
  | { readonly verdict: "wait"; readonly approval: PendingApprovalRecord }
  | { readonly verdict: "refuse"; readonly reason: string; readonly approvalId?: string };

type StepRecovery = "none" | "interrupted" | "unsaved_result";

type StepClaim =
  | { readonly kind: "replay"; readonly result: unknown }
  | { readonly kind: "stop"; readonly outcome: DurableWorkflowOutcome }
  | { readonly kind: "run"; readonly recovery: StepRecovery; readonly state: StepState };

type StepOutput =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly failure: StepFailure };

export const FIRST_WORKFLOW_STEP_INDEX = 1;

function readState(checkpoint: CheckpointRecord | undefined): StepState {
  return checkpoint === undefined ? {} : (JSON.parse(checkpoint.stateJson) as StepState);
}

function planSteps(workflow: DurableWorkflow): readonly PlannedStep[] {
  return workflow.steps.map((step, offset) => ({
    step,
    stepIndex: offset + FIRST_WORKFLOW_STEP_INDEX,
    actionDescriptor:
      step.approval === undefined
        ? undefined
        : describeAction({
            actionKey: parseInput(ApprovalActionKeySchema, step.approval.actionKey),
            parameters: step.approval.parameters ?? {},
            readOnlyHint: step.approval.readOnlyHint ?? false,
            botId: workflow.botId,
            sessionId: workflow.sessionId
          })
  }));
}

function assertSameStep(
  workflow: DurableWorkflow,
  planned: PlannedStep | undefined,
  checkpoint: CheckpointRecord
): void {
  const isSame =
    planned !== undefined &&
    planned.step.idempotencyKey === checkpoint.idempotencyKey &&
    planned.actionDescriptor === checkpoint.actionDescriptor &&
    checkpoint.sessionId === workflow.sessionId &&
    checkpoint.botId === workflow.botId;
  if (!isSame) {
    throw new ControlPlaneError(
      "conflict",
      `Workflow ${workflow.turnId} does not match its checkpoint at step ${checkpoint.stepIndex}.`
    );
  }
}

/**
 * Executes workflows step by step, persisting a SQLite checkpoint before and after each step.
 * Each step is claimed in one `BEGIN IMMEDIATE` transaction together with its approval check.
 * `close` lets every step in progress record its outcome and starts no further step.
 */
export class WorkflowEngine {
  private readonly running = new Map<string, Promise<DurableWorkflowOutcome>>();
  private isClosing = false;

  constructor(private readonly deps: WorkflowEngineDeps) {}

  async execute(workflow: DurableWorkflow): Promise<DurableWorkflowOutcome> {
    const keys = new Set(workflow.steps.map((step) => step.idempotencyKey));
    if (keys.size !== workflow.steps.length) {
      throw new ControlPlaneError("invalid", "Workflow steps need unique idempotency keys.");
    }
    if (this.running.has(workflow.turnId)) {
      throw new ControlPlaneError("conflict", `Workflow is already running: ${workflow.turnId}`);
    }
    const work = this.runSteps(workflow, planSteps(workflow));
    this.running.set(workflow.turnId, work);
    try {
      const outcome = await work;
      this.deps.onFinished(workflow, outcome);
      return outcome;
    } finally {
      this.running.delete(workflow.turnId);
    }
  }

  async close(): Promise<void> {
    this.isClosing = true;
    await Promise.allSettled(this.running.values());
  }

  private async runSteps(
    workflow: DurableWorkflow,
    plan: readonly PlannedStep[]
  ): Promise<DurableWorkflowOutcome> {
    for (const checkpoint of this.deps.store.listCheckpoints(workflow.turnId)) {
      if (checkpoint.stepIndex >= FIRST_WORKFLOW_STEP_INDEX) {
        assertSameStep(
          workflow,
          plan[checkpoint.stepIndex - FIRST_WORKFLOW_STEP_INDEX],
          checkpoint
        );
      }
    }

    const results: unknown[] = [];
    for (const planned of plan) {
      const claim = this.claimStep(workflow, planned);
      if (claim.kind === "stop") {
        return claim.outcome;
      }
      if (claim.kind === "replay") {
        results.push(claim.result);
        continue;
      }
      const output = await this.runClaimedStep(workflow, planned, claim, results);
      if (!output.ok) {
        return output.failure;
      }
      results.push(output.result);
    }
    return { status: "completed", results };
  }

  private claimStep(workflow: DurableWorkflow, planned: PlannedStep): StepClaim {
    const { store, lease } = this.deps;
    const { stepIndex } = planned;
    return store.transaction((): StepClaim => {
      const checkpoint = store.getCheckpoint(workflow.turnId, stepIndex);
      if (checkpoint !== undefined) {
        assertSameStep(workflow, planned, checkpoint);
      }
      const state = readState(checkpoint);
      if (checkpoint?.status === "completed") {
        return { kind: "replay", result: state.result };
      }
      if (this.isClosing || workflow.signal?.aborted === true) {
        return { kind: "stop", outcome: { status: "aborted", nextStepIndex: stepIndex } };
      }

      const owner =
        checkpoint?.status === "running" || checkpoint?.status === "needs_reconciliation"
          ? checkpoint.claimOwner
          : undefined;
      if (owner !== undefined && owner !== lease.id && lease.isAlive(owner)) {
        throw new ControlPlaneError(
          "conflict",
          `Step ${stepIndex} of workflow ${workflow.turnId} is running in another runtime.`
        );
      }
      if (checkpoint?.status === "needs_reconciliation" || owner === lease.id) {
        this.save(workflow, planned, "needs_reconciliation", state, true);
        return { kind: "run", recovery: "unsaved_result", state };
      }

      const isInterrupted = checkpoint?.status === "running" || state.isInterrupted === true;
      const gate = this.checkApproval(workflow, planned, state.approvalId);
      const approvalId = gate.verdict === "wait" ? gate.approval.id : gate.approvalId;
      const next: StepState = {
        ...(approvalId === undefined ? {} : { approvalId }),
        ...(isInterrupted ? { isInterrupted } : {})
      };
      switch (gate.verdict) {
        case "wait":
          this.save(workflow, planned, "waiting_approval", next);
          return {
            kind: "stop",
            outcome: { status: "waiting_approval", stepIndex, approval: gate.approval }
          };
        case "refuse":
          this.save(workflow, planned, "failed", { ...next, error: gate.reason });
          return { kind: "stop", outcome: { status: "failed", stepIndex, error: gate.reason } };
        case "proceed":
          this.save(workflow, planned, "running", next, true);
          return { kind: "run", recovery: isInterrupted ? "interrupted" : "none", state: next };
      }
    });
  }

  private checkApproval(
    workflow: DurableWorkflow,
    planned: PlannedStep,
    approvalId: string | undefined
  ): ApprovalGate {
    const { step, stepIndex, actionDescriptor } = planned;
    if (step.approval === undefined) {
      return { verdict: "proceed" };
    }
    const expectedToolCallId = `${workflow.turnId}:${stepIndex}`;
    const outcome: Partial<ApprovalRequestOutcome> =
      approvalId === undefined
        ? this.deps.requestApproval({
            ...step.approval,
            sessionId: workflow.sessionId,
            turnId: workflow.turnId,
            botId: workflow.botId,
            toolCallId: expectedToolCallId,
            originatingUser: workflow.originatingUser,
            isBackgroundRoutine: workflow.isBackgroundRoutine ?? false
          })
        : { approval: this.deps.getApproval(approvalId) };

    const { approval } = outcome;
    if (approval === undefined) {
      return outcome.verdict === "allow"
        ? { verdict: "proceed" }
        : { verdict: "refuse", reason: outcome.reason ?? "Approval was refused." };
    }
    if (
      approval.sessionId !== workflow.sessionId ||
      approval.botId !== workflow.botId ||
      approval.turnId !== workflow.turnId ||
      approval.toolCallId !== expectedToolCallId ||
      describeAction(approval) !== actionDescriptor
    ) {
      throw new ControlPlaneError(
        "conflict",
        `Approval '${approval.id}' was granted for another action or step than step ${stepIndex}.`
      );
    }
    switch (approval.status) {
      case "pending":
        return { verdict: "wait", approval };
      case "allow_once":
      case "always_allow":
        return { verdict: "proceed", approvalId: approval.id };
      default:
        return {
          verdict: "refuse",
          reason: `Approval ${approval.status}.`,
          approvalId: approval.id
        };
    }
  }

  private async runClaimedStep(
    workflow: DurableWorkflow,
    planned: PlannedStep,
    claim: Extract<StepClaim, { kind: "run" }>,
    results: readonly unknown[]
  ): Promise<StepOutput> {
    const { step, stepIndex } = planned;
    const { recovery, state } = claim;
    const { approvalId } = state;
    const approvalState: StepState = approvalId === undefined ? {} : { approvalId };
    const context: DurableStepContext = {
      turnId: workflow.turnId,
      stepIndex,
      idempotencyKey: step.idempotencyKey,
      results: [...results],
      isRecovery: recovery !== "none"
    };
    const fail = (status: StepFailure["status"], error: string, extra: StepState = {}): StepOutput => {
      this.save(workflow, planned, status, { ...approvalState, ...extra, error });
      return { ok: false, failure: { status, stepIndex, error } };
    };

    let output: { readonly result: unknown } | undefined;
    try {
      output = context.isRecovery ? await step.reconcile?.(context) : undefined;
    } catch (error) {
      return recovery === "unsaved_result"
        ? fail("needs_reconciliation", describeError(error))
        : fail("failed", describeError(error), { isInterrupted: true });
    }
    if (output === undefined && recovery === "unsaved_result") {
      return fail(
        "needs_reconciliation",
        state.error ?? "The step ran but its result was not saved. Resume it with a reconcile handler."
      );
    }
    if (output === undefined) {
      try {
        output = { result: await step.run(context) };
      } catch (error) {
        return fail("failed", describeError(error));
      }
    }

    const { result } = output;
    try {
      assertPlainJsonResult(result, new WeakSet());
      this.save(workflow, planned, "completed", { ...approvalState, result });
    } catch (error) {
      return fail(
        "needs_reconciliation",
        `The step ran but its result could not be saved (${describeError(error)}). Resume it with a reconcile handler; it will not run again.`
      );
    }
    return { ok: true, result };
  }

  private save(
    workflow: DurableWorkflow,
    planned: PlannedStep,
    status: CheckpointStatus,
    state: StepState,
    holdClaim = false
  ): void {
    this.deps.store.saveCheckpoint({
      turnId: workflow.turnId,
      sessionId: workflow.sessionId,
      botId: workflow.botId,
      stepIndex: planned.stepIndex,
      status,
      idempotencyKey: planned.step.idempotencyKey,
      stateJson: JSON.stringify(state),
      updatedAtIso: this.deps.nowIso(),
      actionDescriptor: planned.actionDescriptor,
      claimOwner: holdClaim ? this.deps.lease.id : undefined
    });
  }
}

function assertPlainJsonResult(value: unknown, seen: WeakSet<object>): void {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "string") {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Non-finite number '${value}' cannot be persisted in a checkpoint.`);
    }
    return;
  }
  if (typeof value !== "object") {
    throw new Error(`Unsupported '${typeof value}' value cannot be persisted in a checkpoint.`);
  }
  if (seen.has(value)) {
    throw new Error("Circular structure cannot be persisted in a checkpoint.");
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      assertPlainJsonResult(item, seen);
    }
    seen.delete(value);
    return;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    const tag = Object.prototype.toString.call(value);
    throw new Error(`Unsupported object ${tag} cannot be persisted in a checkpoint.`);
  }
  for (const entry of Object.values(value)) {
    assertPlainJsonResult(entry, seen);
  }
  seen.delete(value);
}
