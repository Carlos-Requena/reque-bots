import {
  CreateInferenceHookRequestSchema,
  InferenceHookDecisionSchema,
  PatchInferenceHookRequestSchema,
  type AuditLogRecord,
  type CreateInferenceHookRequest,
  type InferenceHookDecision,
  type InferenceHookRecord,
  type InferenceHookStage,
  type InferenceHookWithSecret,
  type PatchInferenceHookRequest
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import {
  controlPlaneCorrelation,
  newId,
  type CorrelationInput,
  type GovernanceContext
} from "./context.js";
import { parseEgressUrl, readBoundedText, sendEgress } from "./egress.js";
import { assertNotAborted, ControlPlaneError, describeError, parseInput } from "./errors.js";
import { generateHookSecret, signInferenceHookPayload } from "./hook-signature.js";
import type { HookTrial, SealedInferenceHook } from "./sqlite-store.js";
import type { VaultCipher } from "./vault-cipher.js";

const MAX_DECISION_BYTES = 8 * 1024 * 1024;
const TRIAL_LEASE_GRACE_MS = 5_000;
const HOOK_CANCELLED = "The turn was cancelled while its inference hooks ran.";

/** The enabled hooks of one stage, as they were when the snapshot was taken. */
export type InferenceHookSnapshot = readonly SealedInferenceHook[];

type Admission =
  | { readonly kind: "call" }
  | { readonly kind: "trial"; readonly trial: HookTrial }
  | { readonly kind: "skip" };

export type InferenceHookEvent =
  | { readonly stage: "pre_model"; readonly prompt: string }
  | {
      readonly stage: "pre_tool";
      readonly tool: {
        readonly serverId: string;
        readonly name: string;
        readonly toolClass: string;
        readonly arguments: Readonly<Record<string, unknown>>;
      };
    }
  | { readonly stage: "post_response"; readonly text: string }
  | {
      readonly stage: "pre_model" | "post_response";
      readonly routineId: string;
      readonly language: string;
      readonly skillId?: string;
    };

export interface InferenceHookScope {
  readonly botId: string;
  readonly correlation: CorrelationInput;
  readonly signal?: AbortSignal | undefined;
}

export type InferenceHookVerdict =
  | { readonly outcome: "allow" }
  | { readonly outcome: "redact"; readonly text: string }
  | { readonly outcome: "block"; readonly hookName: string; readonly reason: string };

type RemoteResult =
  | { readonly ok: true; readonly decision: InferenceHookDecision; readonly latencyMs: number }
  | { readonly ok: false; readonly error: string; readonly latencyMs: number };

function hookBinding(hookId: string): string {
  return canonicalJson({ purpose: "inference_hook", hookId });
}

/**
 * Synchronous policy hooks around model and tool calls. Each enabled hook of a stage runs in
 * order, and the first block wins. Requests are signed with the secret of the hook.
 *
 * - Shadow mode records `would_block` or `would_redact` and always allows.
 * - A timeout, a transport error, or a malformed answer applies `failurePolicy`.
 * - After `failureThreshold` consecutive failures the circuit opens: remote calls stop for
 *   `cooldownSeconds` and `failurePolicy` applies. Then one caller leases a single trial call that
 *   closes or reopens the circuit, and `failurePolicy` applies to everyone else meanwhile. A failed
 *   trial starts a full new cooldown when it ends.
 * - The kill switch skips the hook, even a `fail_closed` one, from the next snapshot on.
 * - `run` works on one immutable snapshot, so a change in between never applies to half of a
 *   decision. Only the circuit breaker state is read live.
 * - When the `signal` of the scope aborts, `run` throws a `conflict` at once and starts no further
 *   hook. An abandoned call is no failure of the hook, so it never moves the circuit breaker.
 * - `probe` measures an endpoint with a signed `health_probe` that carries no conversation data.
 *
 * An event that names a `routineId` concerns a script draft. It holds only metadata, because the
 * instructions, the skill, and the script of a routine never leave the machine for a hook.
 *
 * Only `post_response` text can be redacted. A `redact` decision at any other stage, on an event
 * without text, or one that leaves no text, blocks. `isEnforcing` tells whether a snapshot may change
 * or withhold its subject.
 */
export class InferenceHookEngine {
  constructor(
    private readonly context: GovernanceContext,
    private readonly cipher: VaultCipher
  ) {}

  list(): readonly InferenceHookRecord[] {
    return this.context.store.listHooks();
  }

  create(input: CreateInferenceHookRequest): InferenceHookWithSecret {
    const request = parseInput(CreateInferenceHookRequestSchema, input);
    parseEgressUrl(request.endpointUrl, this.context.allowLoopback);
    const createdAtIso = this.context.now().toISOString();
    const hook: InferenceHookRecord = {
      ...request,
      id: newId("hook"),
      consecutiveFailures: 0,
      createdAtIso,
      updatedAtIso: createdAtIso
    };
    const signingSecret = generateHookSecret();
    this.context.store.transaction(() => {
      const encryptedSecret = this.cipher.seal(signingSecret, hookBinding(hook.id));
      this.context.store.insertHook({ record: hook, encryptedSecret });
      this.auditChange(`Created ${hook.stage} hook '${hook.name}'.`);
    });
    return { hook, signingSecret };
  }

  patch(id: string, input: PatchInferenceHookRequest): InferenceHookRecord {
    const patch = parseInput(PatchInferenceHookRequestSchema, input);
    if (patch.endpointUrl !== undefined) {
      parseEgressUrl(patch.endpointUrl, this.context.allowLoopback);
    }
    const { store } = this.context;
    return store.transaction(() => {
      const { record } = this.require(id);
      store.updateHook({
        ...record,
        ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
        updatedAtIso: this.context.now().toISOString()
      });
      if (patch.endpointUrl !== undefined && patch.endpointUrl !== record.endpointUrl) {
        store.resetHookCircuit(id);
      }
      this.auditChange(`Updated hook '${record.name}': ${Object.keys(patch).join(", ")}.`);
      return this.require(id).record;
    });
  }

  delete(id: string): void {
    this.context.store.transaction(() => {
      const { record } = this.require(id);
      this.context.store.deleteHook(id);
      this.auditChange(`Deleted hook '${record.name}'.`);
    });
  }

  rotateSecret(id: string): InferenceHookWithSecret {
    const { store } = this.context;
    const signingSecret = generateHookSecret();
    return store.transaction(() => {
      this.require(id);
      const encryptedSecret = this.cipher.seal(signingSecret, hookBinding(id));
      store.rotateHookSecret(id, encryptedSecret, this.context.now().toISOString());
      const { record } = this.require(id);
      this.auditChange(`Rotated the signing key of hook '${record.name}'.`);
      return { hook: record, signingSecret };
    });
  }

  async probe(id: string): Promise<InferenceHookRecord> {
    const sealed = this.require(id);
    const result = await this.callRemote(sealed, {});
    this.context.store.recordHookProbe(id, {
      status: result.ok ? "healthy" : "unhealthy",
      atIso: this.context.now().toISOString(),
      latencyMs: result.latencyMs
    });
    this.auditChange(
      `Probed hook '${sealed.record.name}': ${result.ok ? "healthy" : `unhealthy (${result.error})`}, ${result.latencyMs} ms.`
    );
    return this.require(id).record;
  }

  snapshot(stage: InferenceHookStage): InferenceHookSnapshot {
    return Object.freeze(this.context.store.listEnabledHooks(stage));
  }

  isEnforcing(hooks: InferenceHookSnapshot): boolean {
    return hooks.some(({ record }) => !record.killSwitch && !record.shadowMode);
  }

  async run(
    event: InferenceHookEvent,
    scope: InferenceHookScope,
    hooks: InferenceHookSnapshot = this.snapshot(event.stage)
  ): Promise<InferenceHookVerdict> {
    let current = event;
    let redactedText: string | undefined;
    for (const hook of hooks) {
      assertNotAborted(scope.signal, HOOK_CANCELLED);
      const verdict = await this.runOne(hook, current, scope);
      if (verdict.outcome === "block") {
        return verdict;
      }
      if (verdict.outcome === "redact") {
        redactedText = verdict.text;
        current = { stage: "post_response", text: redactedText };
      }
    }
    assertNotAborted(scope.signal, HOOK_CANCELLED);
    return redactedText === undefined
      ? { outcome: "allow" }
      : { outcome: "redact", text: redactedText };
  }

  private async runOne(
    sealed: SealedInferenceHook,
    event: InferenceHookEvent,
    scope: InferenceHookScope
  ): Promise<InferenceHookVerdict> {
    const { record: hook } = sealed;
    if (hook.killSwitch) {
      this.report(hook, scope, "kill_switch", {
        eventType: "inference_hook_kill_switch_active",
        summary: `inference_hook_kill_switch_active: hook '${hook.name}' was bypassed at ${hook.stage}.`
      });
      return { outcome: "allow" };
    }
    const admission = this.admitCall(hook.id);
    if (admission.kind === "skip") {
      return this.applyFailurePolicy(hook, scope, "The circuit breaker is open.");
    }

    const result = await this.callRemote(sealed, { event, scope });
    if (!result.ok) {
      assertNotAborted(scope.signal, HOOK_CANCELLED);
      this.countFailure(hook, admission, scope, result.error);
      return this.applyFailurePolicy(hook, scope, result.error, result.latencyMs);
    }
    if (admission.kind === "call") {
      this.context.store.clearHookFailures(hook.id);
    } else if (this.context.store.passHookTrial(admission.trial)) {
      this.report(hook, scope, "circuit_recovered", {
        eventType: "inference_hook_decision",
        summary: `Hook '${hook.name}' answered again and its circuit breaker closed.`
      });
    }
    return this.applyDecision(hook, event, scope, result.decision, result.latencyMs);
  }

  private admitCall(hookId: string): Admission {
    const { store } = this.context;
    return store.transaction((): Admission => {
      const live = store.getHook(hookId)?.record;
      if (live?.circuitOpenedAtIso === undefined) {
        return { kind: "call" };
      }
      const now = this.context.now().getTime();
      const trial: HookTrial = {
        id: hookId,
        leasedUntilIso: new Date(now + live.timeoutMs + TRIAL_LEASE_GRACE_MS).toISOString()
      };
      const isClaimed = store.claimHookTrial(trial, {
        openedBeforeIso: new Date(now - live.cooldownSeconds * 1000).toISOString(),
        nowIso: new Date(now).toISOString()
      });
      return isClaimed ? { kind: "trial", trial } : { kind: "skip" };
    });
  }

  private countFailure(
    hook: InferenceHookRecord,
    admission: Exclude<Admission, { kind: "skip" }>,
    scope: InferenceHookScope,
    error: string
  ): void {
    const { store } = this.context;
    const nowIso = this.context.now().toISOString();
    const isTripped = store.transaction(() => {
      if (admission.kind === "trial") {
        return store.failHookTrial(admission.trial, nowIso);
      }
      const current = store.countHookFailure(hook.id);
      const isOverThreshold =
        current !== undefined &&
        current.circuitOpenedAtIso === undefined &&
        current.consecutiveFailures >= current.failureThreshold;
      if (isOverThreshold) {
        store.openHookCircuit(hook.id, nowIso);
      }
      return isOverThreshold;
    });
    if (isTripped) {
      this.report(hook, scope, "circuit_tripped", {
        eventType: "inference_hooks_circuit_breaker_tripped",
        summary: `inference_hooks_circuit_breaker_tripped: hook '${hook.name}' is skipped for ${hook.cooldownSeconds} s. Last error: ${error}`
      });
    }
  }

  private applyFailurePolicy(
    hook: InferenceHookRecord,
    scope: InferenceHookScope,
    error: string,
    latencyMs?: number
  ): InferenceHookVerdict {
    const isBlocking = hook.failurePolicy === "fail_closed";
    return this.enforce(
      hook,
      scope,
      isBlocking
        ? { outcome: "block", hookName: hook.name, reason: `The hook is unavailable: ${error}` }
        : { outcome: "allow" },
      `${hook.failurePolicy}: ${error}`,
      latencyMs
    );
  }

  private applyDecision(
    hook: InferenceHookRecord,
    event: InferenceHookEvent,
    scope: InferenceHookScope,
    decision: InferenceHookDecision,
    latencyMs: number
  ): InferenceHookVerdict {
    if (decision.decision === "allow") {
      return this.enforce(hook, scope, { outcome: "allow" }, undefined, latencyMs);
    }
    const canRedact =
      decision.decision === "redact" &&
      event.stage === "post_response" &&
      "text" in event &&
      decision.redactedText.trim().length > 0;
    return this.enforce(
      hook,
      scope,
      canRedact
        ? { outcome: "redact", text: decision.redactedText }
        : { outcome: "block", hookName: hook.name, reason: decision.reason },
      decision.reason,
      latencyMs
    );
  }

  private enforce(
    hook: InferenceHookRecord,
    scope: InferenceHookScope,
    verdict: InferenceHookVerdict,
    detail: string | undefined,
    latencyMs: number | undefined
  ): InferenceHookVerdict {
    const isShadowed = hook.shadowMode && verdict.outcome !== "allow";
    const label = isShadowed ? `would_${verdict.outcome}` : verdict.outcome;
    this.report(
      hook,
      scope,
      label,
      detail === undefined
        ? undefined
        : {
            eventType: "inference_hook_decision",
            summary: `Hook '${hook.name}' at ${hook.stage}: ${label}. ${detail}`
          },
      latencyMs
    );
    return isShadowed ? { outcome: "allow" } : verdict;
  }

  private async callRemote(
    { record: hook, encryptedSecret }: SealedInferenceHook,
    subject: { readonly event?: InferenceHookEvent; readonly scope?: InferenceHookScope }
  ): Promise<RemoteResult> {
    const startedAt = performance.now();
    const elapsed = (): number => Math.round(performance.now() - startedAt);
    try {
      const secret = this.cipher.open(encryptedSecret, hookBinding(hook.id));
      const now = this.context.now();
      const deliveryId = newId("delivery");
      const { event, scope } = subject;
      const rawBody = JSON.stringify({
        type: event === undefined ? "health_probe" : "inference_hook",
        deliveryId,
        hookId: hook.id,
        stage: hook.stage,
        timestampIso: now.toISOString(),
        ...(scope === undefined ? {} : { botId: scope.botId, correlation: scope.correlation }),
        ...(event === undefined ? {} : { event })
      });
      const timestampSec = Math.floor(now.getTime() / 1000);
      const signal = AbortSignal.any([
        AbortSignal.timeout(hook.timeoutMs),
        this.context.shutdown,
        ...(scope?.signal === undefined ? [] : [scope.signal])
      ]);
      const response = await sendEgress(this.context, {
        url: hook.endpointUrl,
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-requena-delivery-id": deliveryId,
          "x-requena-hook-id": hook.id,
          "x-requena-hook-timestamp": String(timestampSec),
          "x-requena-hook-signature": signInferenceHookPayload({ secret, timestampSec, rawBody })
        },
        body: rawBody,
        signal
      });
      const text = await readBoundedText(response, MAX_DECISION_BYTES, signal);
      if (!response.ok) {
        throw new Error(`The hook answered with HTTP ${response.status}.`);
      }
      const decision = InferenceHookDecisionSchema.safeParse(JSON.parse(text));
      if (!decision.success) {
        throw new Error("The hook answer is not a valid decision.");
      }
      return { ok: true, decision: decision.data, latencyMs: elapsed() };
    } catch (error) {
      const message =
        error instanceof SyntaxError ? "The hook answer is not JSON." : describeError(error);
      return { ok: false, error: message, latencyMs: elapsed() };
    }
  }

  private require(id: string): SealedInferenceHook {
    const hook = this.context.store.getHook(id);
    if (hook === undefined) {
      throw new ControlPlaneError("not_found", `Unknown inference hook: ${id}`);
    }
    return hook;
  }

  private report(
    hook: InferenceHookRecord,
    scope: InferenceHookScope,
    outcome: string,
    audit:
      | { readonly eventType: AuditLogRecord["eventType"]; readonly summary: string }
      | undefined,
    latencyMs?: number
  ): void {
    if (audit !== undefined) {
      this.context.audit(audit.eventType, scope.correlation, audit.summary);
    }
    this.context.recordAction({
      eventKind: "inference_hook",
      correlation: scope.correlation,
      metadata: {
        "gen_ai.agent.id": scope.botId,
        "gen_ai.conversation.id": scope.correlation.conversationId,
        "requena.hook.id": hook.id,
        "requena.hook.stage": hook.stage,
        "requena.hook.outcome": outcome,
        ...(audit === undefined ? {} : { "requena.hook.event": audit.eventType }),
        ...(latencyMs === undefined ? {} : { "requena.hook.latency_ms": latencyMs })
      }
    });
  }

  private auditChange(summary: string): void {
    this.context.audit("inference_hook_change", controlPlaneCorrelation(), summary);
  }
}
