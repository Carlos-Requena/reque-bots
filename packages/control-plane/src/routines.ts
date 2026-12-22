import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  AUTOMATION_RATE_LIMIT_MESSAGE,
  CreateRoutineRequestSchema,
  CreateRoutineTriggerRequestSchema,
  localTimeZone,
  MAX_ACCOUNT_RUNS_PER_HOUR,
  MAX_ROUTINE_RUNS_PER_HOUR,
  MAX_ROUTINES_PER_BOT,
  MAX_TRIGGERS_PER_ROUTINE,
  MAX_WATCH_TRIGGERS_ACCOUNT,
  nextClockRun,
  PatchRoutineRequestSchema,
  StoredRoutineRecordSchema,
  type ClockScheduleInput,
  type CreateRoutineRequest,
  type CreateRoutineTriggerRequest,
  type PatchRoutineRequest,
  type RoutineCodeScript,
  type RoutineRunOrigin,
  type RoutineRunRecord,
  type RoutineTickResult,
  type RoutineTriggerRecord,
  type RoutineTriggerWithSecret,
  type SkillRecord,
  type StoredRoutineRecord,
  type WebhookAccepted
} from "@requena-bots/shared";
import { canonicalJson } from "./canonical.js";
import { sealCodeScript } from "./code-mode.js";
import { controlPlaneCorrelation, newId, type GovernanceContext } from "./context.js";
import { parseEgressUrl } from "./egress.js";
import { ControlPlaneError, parseInput } from "./errors.js";
import type { RuntimeLease } from "./runtime-lease.js";
import type { NewNotification } from "./notifications.js";
import type { RoutineScope } from "./routine-reads.js";
import { requireUsableSkill } from "./skills.js";
import type { SealedWebhookTrigger } from "./sqlite-store.js";
import type { VaultCipher } from "./vault-cipher.js";

const MINUTE_MS = 60_000;
const QUOTA_WINDOW_MS = 60 * MINUTE_MS;
const LEDGER_RETENTION_MS = 24 * QUOTA_WINDOW_MS;
const WEBHOOK_SECRET_BYTES = 16;
const INTERRUPTED = "The daemon stopped before this run finished.";
const WITHDRAWN = "The routine was disabled or deleted before this run started.";
const SUPERSEDED = "The routine mode or script changed before this run started.";

/**
 * `error` is a fixed message, because details of a provider failure may name paths or secrets.
 * `output` is what a successful run found, if anything.
 */
export interface RoutineTurnOutcome {
  readonly output?: string | undefined;
  readonly turnId?: string | undefined;
  readonly error?: string | undefined;
}

export interface RoutineEngineDeps {
  readonly context: GovernanceContext;
  readonly cipher: VaultCipher;
  readonly lease: RuntimeLease;
  readonly assertBot: (botId: string) => void;
  readonly openSession: (routine: StoredRoutineRecord) => string;
  readonly runTurn: (
    sessionId: string,
    content: string,
    scope: RoutineScope
  ) => Promise<RoutineTurnOutcome>;
  readonly runScript: (
    routine: StoredRoutineRecord,
    sessionId: string,
    script: RoutineCodeScript
  ) => Promise<RoutineTurnOutcome>;
  readonly track: <T>(work: Promise<T>) => Promise<T>;
  readonly notify: (notification: NewNotification) => void;
  readonly postToChat: (botId: string, content: string) => string;
}

interface RunCause {
  readonly origin: RoutineRunOrigin;
  readonly trigger?: RoutineTriggerRecord;
}

type ReservedRun = {
  readonly run: RoutineRunRecord;
  readonly wasEnabled: boolean;
  readonly withdrawEpoch: number;
  readonly supersedeEpoch: number;
} & (
  | { readonly executionMode: "llm"; readonly content: string }
  | {
      readonly executionMode: "code";
      readonly scriptHash: string;
      readonly routine: StoredRoutineRecord;
      readonly script: RoutineCodeScript;
    }
);

function secretBinding(routineId: string, triggerId: string): string {
  return canonicalJson({ purpose: "routine_webhook", routineId, triggerId });
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function addMinutes(from: Date, minutes: number): string {
  return new Date(from.getTime() + minutes * MINUTE_MS).toISOString();
}

function nextRunIso(trigger: RoutineTriggerRecord, now: Date): string | undefined {
  if (trigger.kind === "clock") {
    return nextClockRun(trigger, now)?.toISOString();
  }
  return trigger.kind === "webhook" || trigger.intervalMinutes === undefined
    ? undefined
    : addMinutes(now, trigger.intervalMinutes);
}

/** Renders a skill as instructions for a prompt. */
export function describeSkill(skill: SkillRecord): string {
  return [
    `Follow the skill '${skill.title}'.`,
    `When to apply: ${skill.whenToApply}`,
    `Inputs and access: ${skill.inputsAndAccess}`,
    `Steps and decision rules: ${skill.stepsAndDecisionRules}`,
    `Validation: ${skill.validation}`,
    `Delivery format: ${skill.deliveryFormat}`,
    `Actions that need approval: ${skill.approvalActions}`
  ].join("\n");
}

function describeMode({ executionMode, codeScript }: StoredRoutineRecord): string {
  return executionMode === "code" ? ` with script ${codeScript?.scriptHash ?? ""}` : "";
}

function rateLimited(): ControlPlaneError {
  return new ControlPlaneError("rate_limited", AUTOMATION_RATE_LIMIT_MESSAGE);
}

/**
 * Routines, their triggers, and the circuit breakers around every automated run.
 *
 * - All quotas are checked and reserved in one `BEGIN IMMEDIATE` transaction. The hourly quotas
 *   count `routine_run_ledger`, which neither the 20-run history nor deleting a routine shortens.
 *   A refused run is audited, fails with `rate_limited`, and is never retried. They cover `code`
 *   runs too.
 * - A queued run keeps the instructions that it was started with. If the mode or the script of its
 *   routine changes before it starts, it fails without running either version. The digest of a script
 *   is computed here, never taken from a client.
 * - The runs of one routine execute one after another in the session of that routine. Disabling or
 *   deleting it fails the queued runs. `close` also cancels the turn in progress. A run whose
 *   daemon died, or whose outcome could not be saved, is failed when the next daemon starts.
 * - A webhook authenticates with its own secret, which is sealed and shown once. Every failure
 *   looks the same to the caller, and whether a routine is disabled is told only after a match. The
 *   body of a webhook call is ignored, so a caller cannot put text in front of the bot.
 * - `tick` starts the due `schedule`, `clock`, and `watch` triggers. An interval starts again at the
 *   tick that claimed it, even if a quota refused the run, and missed intervals never pile up. A `clock`
 *   trigger that was missed, because the machine slept, runs once at the next tick and then waits for
 *   its next time. Turning a routine back on skips the clock times that passed while it was off.
 * - `createAtClock` creates a routine with its `clock` trigger, or nothing if either is refused.
 * - The turn of a run reads on its own only what the `reads` of its routine allow when it starts. What it
 *   wants to change waits for the owner in Today.
 * - A run that succeeds with some output also leaves a notification and a message in the chat of its
 *   bot, in the same transaction, under the name and mode that the routine had when the run started.
 *   The raw output of a script stays out of the chat.
 */
export class RoutineEngine {
  private readonly tails = new Map<string, Promise<RoutineRunRecord>>();
  private readonly withdrawEpochs = new Map<string, number>();
  private readonly supersedeEpochs = new Map<string, number>();

  constructor(private readonly deps: RoutineEngineDeps) {}

  list(botId?: string): readonly StoredRoutineRecord[] {
    return this.deps.context.store.listRoutines(botId);
  }

  get(id: string): StoredRoutineRecord {
    const routine = this.deps.context.store.getRoutine(id);
    if (routine === undefined) {
      throw new ControlPlaneError("not_found", `Unknown routine: ${id}`);
    }
    return routine;
  }

  create(input: CreateRoutineRequest): StoredRoutineRecord {
    const { codeScript, ...request } = parseInput(CreateRoutineRequestSchema, input);
    const { store } = this.deps.context;
    const script = codeScript === undefined ? {} : { codeScript: sealCodeScript(codeScript) };
    return store.transaction(() => {
      this.deps.assertBot(request.botId);
      this.assertSkill(request.skillId, request.botId);
      if (store.countRoutines(request.botId) >= MAX_ROUTINES_PER_BOT) {
        throw new ControlPlaneError(
          "conflict",
          `Bot '${request.botId}' already has ${MAX_ROUTINES_PER_BOT} routines.`
        );
      }
      const createdAtIso = this.nowIso();
      const routine: StoredRoutineRecord = {
        ...request,
        ...script,
        id: newId("routine"),
        triggers: [],
        createdAtIso,
        updatedAtIso: createdAtIso
      };
      store.insertRoutine(routine);
      this.auditChange(
        `Created routine '${routine.id}' for bot '${routine.botId}'${describeMode(routine)}.`
      );
      return routine;
    });
  }

  createAtClock(input: CreateRoutineRequest, schedule: ClockScheduleInput): StoredRoutineRecord {
    return this.deps.context.store.transaction(() => {
      const { id } = this.create(input);
      this.addTrigger(id, { ...schedule, kind: "clock" });
      return this.get(id);
    });
  }

  update(id: string, input: PatchRoutineRequest): StoredRoutineRecord {
    const patch = parseInput(PatchRoutineRequestSchema, input);
    const { store } = this.deps.context;
    return store.transaction(() => {
      const current = this.get(id);
      const skillId = patch.skillId === undefined ? current.skillId : (patch.skillId ?? undefined);
      if (patch.skillId !== undefined) {
        this.assertSkill(skillId, current.botId);
      }
      const { codeScript: currentScript, reads: currentReads, ...rest } = current;
      const reads = patch.reads === undefined ? currentReads : (patch.reads ?? undefined);
      const codeScript =
        patch.codeScript === undefined
          ? currentScript
          : patch.codeScript === null
            ? undefined
            : sealCodeScript(patch.codeScript);
      const next: StoredRoutineRecord = parseInput(StoredRoutineRecordSchema, {
        ...rest,
        executionMode: patch.executionMode ?? current.executionMode,
        ...(codeScript === undefined ? {} : { codeScript }),
        ...(reads === undefined ? {} : { reads }),
        name: patch.name ?? current.name,
        instructions: patch.instructions ?? current.instructions,
        enabled: patch.enabled ?? current.enabled,
        skillId,
        updatedAtIso: this.nowIso()
      });
      store.updateRoutine(next);
      if (!next.enabled) {
        this.bump(this.withdrawEpochs, id);
      }
      if (next.enabled && !current.enabled) {
        this.skipMissedClockRuns(current.triggers);
      }
      if (
        next.executionMode !== current.executionMode ||
        next.codeScript?.scriptHash !== currentScript?.scriptHash ||
        next.codeScript?.synthesizeOutput !== currentScript?.synthesizeOutput
      ) {
        this.bump(this.supersedeEpochs, id);
      }
      this.auditChange(
        `Updated routine '${id}'${describeMode(next)}: ${Object.keys(patch).join(", ")}.`
      );
      return this.get(id);
    });
  }

  private skipMissedClockRuns(triggers: readonly RoutineTriggerRecord[]): void {
    const { store, now } = this.deps.context;
    for (const trigger of triggers) {
      if (trigger.kind === "clock") {
        store.rescheduleRoutineTrigger(trigger.id, nextRunIso(trigger, now()));
      }
    }
  }

  delete(id: string): void {
    const { store } = this.deps.context;
    store.transaction(() => {
      this.get(id);
      store.deleteRoutine(id);
      store.deleteAutomationSession("routine", id);
      this.bump(this.withdrawEpochs, id);
      this.bump(this.supersedeEpochs, id);
      this.auditChange(`Deleted routine '${id}'.`);
    });
  }

  listRuns(id: string): readonly RoutineRunRecord[] {
    return this.deps.context.store.listRoutineRuns(this.get(id).id);
  }

  addTrigger(routineId: string, input: CreateRoutineTriggerRequest): RoutineTriggerWithSecret {
    const request = parseInput(CreateRoutineTriggerRequestSchema, input);
    const { context, cipher } = this.deps;
    const { store } = context;
    const watchUrl =
      request.kind === "event" && request.watchUrl !== undefined
        ? parseEgressUrl(request.watchUrl, false).url
        : undefined;
    return store.transaction(() => {
      const { triggers } = this.get(routineId);
      if (triggers.length >= MAX_TRIGGERS_PER_ROUTINE) {
        throw new ControlPlaneError(
          "conflict",
          `A routine holds at most ${MAX_TRIGGERS_PER_ROUTINE} triggers.`
        );
      }
      const now = context.now();
      const base = { id: newId("trigger"), routineId, createdAtIso: now.toISOString() };
      if (request.kind === "webhook") {
        const trigger: RoutineTriggerRecord = { ...base, ...request };
        const webhookSecret = this.generateSecret();
        store.insertRoutineTrigger(
          trigger,
          cipher.seal(webhookSecret, secretBinding(routineId, trigger.id))
        );
        this.auditChange(`Added webhook trigger '${trigger.id}' to routine '${routineId}'.`);
        return { trigger, webhookSecret };
      }
      if (
        request.kind === "event" &&
        request.source === "watch" &&
        store.countWatchTriggers() >= MAX_WATCH_TRIGGERS_ACCOUNT
      ) {
        throw new ControlPlaneError(
          "conflict",
          `This account already has ${MAX_WATCH_TRIGGERS_ACCOUNT} watch triggers.`
        );
      }
      if (request.kind === "clock") {
        const clock = { ...base, ...request, timeZone: request.timeZone ?? localTimeZone() };
        const nextRunAtIso = nextRunIso(clock, now);
        if (nextRunAtIso === undefined) {
          throw new ControlPlaneError("invalid", "That day and time are already over.");
        }
        const trigger: RoutineTriggerRecord = { ...clock, nextRunAtIso };
        store.insertRoutineTrigger(trigger);
        this.auditChange(
          `Added clock trigger '${trigger.id}' to routine '${routineId}': ${clock.repeat} at ${clock.time} (${clock.timeZone}).`
        );
        return { trigger };
      }
      const trigger: RoutineTriggerRecord =
        request.kind === "schedule"
          ? { ...base, ...request, nextRunAtIso: addMinutes(now, request.intervalMinutes) }
          : {
              ...base,
              ...request,
              watchUrl,
              ...(request.intervalMinutes === undefined
                ? {}
                : { nextRunAtIso: addMinutes(now, request.intervalMinutes) })
            };
      store.insertRoutineTrigger(trigger);
      const label = trigger.kind === "event" ? trigger.source : trigger.kind;
      this.auditChange(`Added ${label} trigger '${trigger.id}' to routine '${routineId}'.`);
      return { trigger };
    });
  }

  deleteTrigger(routineId: string, triggerId: string): void {
    const { store } = this.deps.context;
    store.transaction(() => {
      this.requireTrigger(routineId, triggerId);
      store.deleteRoutineTrigger(triggerId);
      this.auditChange(`Deleted trigger '${triggerId}' of routine '${routineId}'.`);
    });
  }

  rotateSecret(routineId: string, triggerId: string): RoutineTriggerWithSecret {
    const { context, cipher } = this.deps;
    return context.store.transaction(() => {
      if (this.requireTrigger(routineId, triggerId).kind !== "webhook") {
        throw new ControlPlaneError("invalid", "Only webhook triggers have a secret.");
      }
      const webhookSecret = this.generateSecret();
      context.store.rotateWebhookSecret(
        triggerId,
        cipher.seal(webhookSecret, secretBinding(routineId, triggerId)),
        this.nowIso()
      );
      this.auditChange(`Rotated the secret of webhook trigger '${triggerId}'.`);
      return { trigger: this.requireTrigger(routineId, triggerId), webhookSecret };
    });
  }

  async test(routineId: string): Promise<RoutineRunRecord> {
    const { store } = this.deps.context;
    return this.launch(store.transaction(() => this.reserve(routineId, { origin: "test" })));
  }

  startFromPage(routineId: string, expectedBotId: string): RoutineRunRecord {
    const reserved = this.deps.context.store.transaction(() => {
      const routine = this.get(routineId);
      if (routine.botId !== expectedBotId) {
        throw new ControlPlaneError(
          "forbidden",
          "A page can only run routines belonging to its own bot."
        );
      }
      if (!routine.enabled) {
        throw new ControlPlaneError("forbidden", "This routine is disabled.");
      }
      return this.reserve(routineId, { origin: "page" });
    });
    return this.launchInBackground(reserved);
  }

  triggerWebhook(routineId: string, presentedSecret: string | undefined): WebhookAccepted {
    const { store } = this.deps.context;
    const reserved = store.transaction(() => {
      const match = this.authenticateWebhook(routineId, presentedSecret ?? "");
      const routine = store.getRoutine(routineId);
      const trigger = routine?.triggers.find(({ id }) => id === match?.triggerId);
      if (routine === undefined || trigger === undefined) {
        throw new ControlPlaneError("unauthorized", "A valid webhook secret is required.");
      }
      if (!routine.enabled || !trigger.enabled) {
        throw new ControlPlaneError("forbidden", "This webhook is disabled.");
      }
      return this.reserve(routineId, { origin: "webhook", trigger });
    });
    const run = this.launchInBackground(reserved);
    return { accepted: true, runId: run.id, routineId };
  }

  tick(now: Date = this.deps.context.now()): RoutineTickResult {
    const { store } = this.deps.context;
    const tickedAtIso = now.toISOString();
    const started: RoutineRunRecord[] = [];
    const rateLimitedTriggers: { routineId: string; triggerId: string }[] = [];
    for (const trigger of store.listDueRoutineTriggers(tickedAtIso)) {
      if (trigger.kind === "webhook" || trigger.nextRunAtIso === undefined) {
        continue;
      }
      const { nextRunAtIso } = trigger;
      const claim = store.transaction(() =>
        store.claimDueRoutineTrigger(trigger.id, nextRunAtIso, nextRunIso(trigger, now))
          ? {
              reserved: this.reserve(
                trigger.routineId,
                {
                  origin: trigger.kind === "event" ? "watch" : "schedule",
                  trigger
                },
                now
              )
            }
          : undefined
      );
      if (claim === undefined) {
        continue;
      }
      if (claim.reserved === undefined) {
        rateLimitedTriggers.push({ routineId: trigger.routineId, triggerId: trigger.id });
      } else {
        started.push(this.launchInBackground(claim.reserved));
      }
    }
    return { tickedAtIso, started, rateLimited: rateLimitedTriggers };
  }

  failInterruptedRuns(): void {
    const { context, lease } = this.deps;
    context.store.transaction(() => {
      for (const { run, claimOwner } of context.store.listRunningRoutineRuns()) {
        if (!lease.isAlive(claimOwner)) {
          this.finish(run, { error: INTERRUPTED });
        }
      }
    });
  }

  private reserve(
    routineId: string,
    { origin, trigger }: RunCause,
    at: Date = this.deps.context.now()
  ): ReservedRun | undefined {
    const { context, lease, openSession } = this.deps;
    const { store } = context;
    const routine = this.get(routineId);
    const now = at.getTime();
    const sinceIso = new Date(now - QUOTA_WINDOW_MS).toISOString();
    const isRoutineFull = store.countReservedRuns(sinceIso, routineId) >= MAX_ROUTINE_RUNS_PER_HOUR;
    if (isRoutineFull || store.countReservedRuns(sinceIso) >= MAX_ACCOUNT_RUNS_PER_HOUR) {
      const quota = isRoutineFull
        ? `${MAX_ROUTINE_RUNS_PER_HOUR} runs per hour of one routine`
        : `${MAX_ACCOUNT_RUNS_PER_HOUR} runs per hour of the account`;
      context.audit(
        "automation_rate_limited",
        controlPlaneCorrelation(),
        `${AUTOMATION_RATE_LIMIT_MESSAGE}: refused a ${origin} run of routine '${routineId}' at ${quota}. It is not retried.`
      );
      return undefined;
    }
    const skill =
      routine.skillId === undefined
        ? undefined
        : requireUsableSkill(store, routine.skillId, routine.botId);
    const run: RoutineRunRecord = {
      id: newId("run"),
      routineId,
      origin,
      ...(trigger === undefined ? {} : { triggerId: trigger.id }),
      sessionId: openSession(routine),
      status: "running",
      startedAtIso: at.toISOString()
    };
    store.pruneRunLedger(new Date(now - LEDGER_RETENTION_MS).toISOString());
    store.insertRoutineRun(run, lease.id);
    this.auditRun(
      run,
      `Started ${origin} run '${run.id}' of routine '${routineId}'${describeMode(routine)}.`
    );
    if (skill !== undefined) {
      context.recordAction({
        eventKind: "skill_activated",
        correlation: { conversationId: run.sessionId, turnId: run.id },
        metadata: {
          "gen_ai.agent.id": routine.botId,
          "requena.routine.id": routineId,
          "requena.skill.id": skill.id,
          "requena.skill.hash": skill.contentHash
        }
      });
    }
    const withdrawEpoch = this.withdrawEpochs.get(routineId) ?? 0;
    const supersedeEpoch = this.supersedeEpochs.get(routineId) ?? 0;
    if (routine.executionMode === "code" && routine.codeScript !== undefined) {
      const { codeScript: script } = routine;
      return {
        run,
        wasEnabled: routine.enabled,
        withdrawEpoch,
        supersedeEpoch,
        executionMode: "code",
        scriptHash: script.scriptHash,
        routine,
        script
      };
    }
    const watchUrl = trigger?.kind === "event" ? trigger.watchUrl : undefined;
    return {
      run,
      wasEnabled: routine.enabled,
      withdrawEpoch,
      supersedeEpoch,
      executionMode: "llm",
      content: [
        `Run the routine '${routine.name}' (${origin}).`,
        routine.instructions,
        ...(watchUrl === undefined ? [] : [`Watched page: ${watchUrl}`]),
        ...(trigger?.kind === "event" && trigger.filter !== undefined
          ? [`Filter: ${trigger.filter}`]
          : []),
        ...(skill === undefined ? [] : [describeSkill(skill)])
      ].join("\n\n")
    };
  }

  private launch(reserved: ReservedRun | undefined): Promise<RoutineRunRecord> {
    if (reserved === undefined) {
      return Promise.reject(rateLimited());
    }
    const { routineId } = reserved.run;
    const execute = (): Promise<RoutineRunRecord> => this.execute(reserved);
    const previous = this.tails.get(routineId);
    const work = previous === undefined ? execute() : previous.then(execute, execute);
    this.tails.set(routineId, work);
    return this.deps.track(
      work.finally(() => {
        if (this.tails.get(routineId) === work) {
          this.tails.delete(routineId);
        }
      })
    );
  }

  private launchInBackground(reserved: ReservedRun | undefined): RoutineRunRecord {
    if (reserved === undefined) {
      throw rateLimited();
    }
    void this.launch(reserved).catch(() => undefined);
    return reserved.run;
  }

  private async execute(reserved: ReservedRun): Promise<RoutineRunRecord> {
    const { context, runTurn, runScript } = this.deps;
    const { run } = reserved;
    if (context.shutdown.aborted) {
      return this.finish(run, { error: INTERRUPTED });
    }
    const routine = context.store.getRoutine(run.routineId);
    if (
      routine === undefined ||
      (!routine.enabled && (run.origin !== "test" || reserved.wasEnabled)) ||
      (this.withdrawEpochs.get(run.routineId) ?? 0) !== reserved.withdrawEpoch
    ) {
      return this.finish(run, { error: WITHDRAWN });
    }
    const isSuperseded =
      routine.executionMode !== reserved.executionMode ||
      (reserved.executionMode === "code" &&
        (routine.codeScript?.scriptHash !== reserved.scriptHash ||
          routine.codeScript?.synthesizeOutput !== reserved.script.synthesizeOutput)) ||
      (this.supersedeEpochs.get(run.routineId) ?? 0) !== reserved.supersedeEpoch;
    if (isSuperseded) {
      return this.finish(run, { error: SUPERSEDED });
    }
    return this.finish(
      run,
      reserved.executionMode === "code"
        ? await runScript(reserved.routine, run.sessionId, reserved.script)
        : await runTurn(run.sessionId, reserved.content, {
            name: routine.name,
            reads: routine.reads
          }),
      routine
    );
  }

  private bump(epochs: Map<string, number>, id: string): void {
    epochs.set(id, (epochs.get(id) ?? 0) + 1);
  }

  private finish(
    run: RoutineRunRecord,
    outcome: RoutineTurnOutcome,
    executed?: StoredRoutineRecord
  ): RoutineRunRecord {
    const { store } = this.deps.context;
    const finished: RoutineRunRecord = {
      ...run,
      status: outcome.error === undefined ? "succeeded" : "failed",
      turnId: outcome.turnId,
      error: outcome.error,
      finishedAtIso: this.nowIso()
    };
    store.transaction(() => {
      if (store.finishRoutineRun(finished)) {
        const detail = outcome.error === undefined ? "." : `: ${outcome.error}`;
        this.auditRun(
          finished,
          `Run '${run.id}' of routine '${run.routineId}' ${finished.status}${detail}`
        );
        if (executed !== undefined) {
          this.notifyResult(finished, executed, outcome.output?.trim() ?? "");
        }
      }
    });
    return finished;
  }

  private notifyResult(run: RoutineRunRecord, routine: StoredRoutineRecord, output: string): void {
    const isKept = this.deps.context.store.getRoutine(routine.id) !== undefined;
    if (run.status === "succeeded" && output.length > 0 && isKept) {
      const isRawOutput =
        routine.executionMode === "code" && routine.codeScript?.synthesizeOutput !== true;
      const sessionId = isRawOutput
        ? run.sessionId
        : this.deps.postToChat(routine.botId, `**${routine.name}**\n\n${output}`);
      this.deps.notify({
        kind: "routine",
        title: `Routine: ${routine.name}`,
        body: output,
        botId: routine.botId,
        sessionId
      });
    }
  }

  private authenticateWebhook(
    routineId: string,
    presentedSecret: string
  ): SealedWebhookTrigger | undefined {
    const presented = digest(presentedSecret);
    let match: SealedWebhookTrigger | undefined;
    for (const trigger of this.deps.context.store.listSealedWebhookTriggers(routineId)) {
      if (timingSafeEqual(presented, digest(this.openSecret(routineId, trigger)))) {
        match = trigger;
      }
    }
    return match;
  }

  private openSecret(routineId: string, trigger: SealedWebhookTrigger): string {
    try {
      return this.deps.cipher.open(
        trigger.sealedSecret,
        secretBinding(routineId, trigger.triggerId)
      );
    } catch {
      return this.generateSecret();
    }
  }

  private generateSecret(): string {
    return `whrt_${randomBytes(WEBHOOK_SECRET_BYTES).toString("hex")}`;
  }

  private requireTrigger(routineId: string, triggerId: string): RoutineTriggerRecord {
    this.get(routineId);
    const trigger = this.deps.context.store.getRoutineTrigger(routineId, triggerId);
    if (trigger === undefined) {
      throw new ControlPlaneError("not_found", `Unknown trigger: ${triggerId}`);
    }
    return trigger;
  }

  private assertSkill(skillId: string | undefined, botId: string): void {
    if (skillId !== undefined) {
      requireUsableSkill(this.deps.context.store, skillId, botId);
    }
  }

  private nowIso(): string {
    return this.deps.context.now().toISOString();
  }

  private auditChange(summary: string): void {
    this.deps.context.audit("routine_change", controlPlaneCorrelation(), summary);
  }

  private auditRun(run: RoutineRunRecord, summary: string): void {
    this.deps.context.audit(
      "routine_run",
      { conversationId: run.sessionId, turnId: run.turnId ?? run.id },
      summary
    );
  }
}
