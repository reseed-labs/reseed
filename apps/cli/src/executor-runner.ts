/**
 * Library-level wave-sequential executor runner (P2-3).
 *
 * Connects the core scheduler (`scheduleExecutionWaves`) to the CLI
 * transaction port (`ExecutorTransactionPort`: prepare/submit/observe)
 * without performing any I/O itself: attempt history is injected via
 * `loadAttempts`, and all signing/submission/persistence stays inside the
 * port implementation (ADR-0007 D6.1 intent persistence is the adapter's
 * responsibility and is never bypassed here). This module is SDK-free,
 * performs no direct RPC, and never reads the environment.
 *
 * Execution contract (ADR-0007 D3.3, D6.2, D6.3):
 * - Recovery: each previously unresolved attempt is observed read-only at
 *   most once; history is then reloaded. Any non-success recovery outcome
 *   or error halts before scheduling or mutation.
 * - Scheduling: a preflight abort performs zero prepare/submit calls.
 * - Execution: waves and their steps run sequentially in scheduler order.
 *   Each step is prepared and submitted exactly once; a non-terminal
 *   submit outcome gets exactly one observation; the run continues only
 *   on terminal-success evidence and halts entirely on the first
 *   non-success outcome or error. Every returned transaction identity is
 *   bound to the requested one (prepared step, submitted hash, observed
 *   hash, recovery hash): a mismatch halts fail-closed and never counts
 *   as evidence for the expected transaction. No retries, no polling
 *   loops, no rebuilding after ambiguous outcomes, no parallel execution.
 *
 * The result DTO is factual only: it reports scheduler decisions,
 * per-step execution state, and observed outcomes. It never claims
 * convergence or checkpoint promotion (post-execution verification and
 * checkpoint staging are separate later units).
 */
import {
  isUnresolvedAttemptStage,
  scheduleExecutionWaves,
  type ExecutionPlan,
  type ExecutorDiagnostic,
  type ExecutorReconciliationView,
  type ExecutorSchedulingPolicy,
  type ExecutorStepDecision,
  type ExecutorSubmissionOutcome,
  type ExecutorTransactionOutcome,
  type ExecutorTransactionPort,
  type PaymentIdentity,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import { sanitizeErrorMessage } from "@reseed-labs/stellar";
import { ExecutorTransactionAdapterError } from "./executor-transaction-adapter.js";

export interface ExecutorRunnerInput {
  readonly plan: ExecutionPlan;
  readonly reconciliation: ExecutorReconciliationView;
  /**
   * Three-part payment identities keyed by planner step id, supplied by the
   * composition root (the request mapper does not expose a general
   * step-ID-to-identity helper). Required for every payment step; the
   * scheduler fails closed without them.
   */
  readonly paymentIdentities?: ReadonlyMap<string, PaymentIdentity>;
  readonly authorizedOfferSteps?: ReadonlySet<string>;
  readonly authorizedClawbackSteps?: ReadonlySet<string>;
  readonly authorizedSponsorshipSteps?: ReadonlySet<string>;
  readonly authorizedSponsorshipRevocations?: ReadonlySet<string>;
  readonly authorizedPoolSteps?: ReadonlySet<string>;
  readonly policy: ExecutorSchedulingPolicy;
  readonly transactionPort: ExecutorTransactionPort;
  /**
   * Loads validated attempt history (e.g. from the filesystem evidence
   * store). Must reject when the store is corrupt, mismatched, or
   * inaccessible; the runner halts fail-closed and never mutates on a
   * failed load.
   */
  readonly loadAttempts: () => Promise<readonly TransactionAttemptEvidence[]>;
}

export type ExecutorRunnerPhase =
  | "recovery"
  | "history_load"
  | "scheduling"
  | "prepare"
  | "submit"
  | "observe";

export interface ExecutorRunnerRecoveryObservation {
  readonly txHash: string;
  readonly outcome: ExecutorTransactionOutcome;
}

export interface ExecutorRunnerStepResult {
  readonly stepId: string;
  readonly stepKind: ExecutorStepDecision["stepKind"];
  readonly path: string;
  readonly wave: number;
  readonly actionKind: ExecutorStepDecision["actionKind"];
  readonly disposition: ExecutorStepDecision["disposition"];
  /**
   * Factual execution state for this decision: `succeeded` only after
   * terminal-success evidence for the step's transaction; `failed` for
   * the step at which the run halted; `not_executed` for everything else
   * (including skipped and blocked decisions, which are never reported
   * as successful).
   */
  readonly execution: "succeeded" | "failed" | "not_executed";
  readonly txHash?: string;
  /** Factual outcome returned by `submit()` for this step, when invoked. */
  readonly submitOutcome?: ExecutorTransactionOutcome;
  /** Final factual outcome (submit terminal result or observation). */
  readonly outcome?: ExecutorTransactionOutcome;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface ExecutorRunnerHalt {
  readonly phase: ExecutorRunnerPhase;
  readonly code: string;
  readonly message: string;
  readonly stepId?: string;
  readonly txHash?: string;
  /** Factual outcome carried by a typed port error, when available. */
  readonly outcome?: ExecutorSubmissionOutcome;
}

export interface ExecutorRunnerResult {
  /**
   * `all_scheduled_steps_succeeded`: every `execute` decision achieved
   * terminal-success evidence. This is not a convergence or checkpoint
   * claim. `aborted`: scheduler preflight aborted before any execution.
   * `halted`: execution stopped at the first non-success outcome/error.
   */
  readonly status: "all_scheduled_steps_succeeded" | "halted" | "aborted";
  readonly halted: boolean;
  readonly decisions: readonly ExecutorStepDecision[];
  readonly diagnostics: readonly ExecutorDiagnostic[];
  readonly recoveryObservations: readonly ExecutorRunnerRecoveryObservation[];
  readonly stepResults: readonly ExecutorRunnerStepResult[];
  readonly halt?: ExecutorRunnerHalt;
}

interface RunnerErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly outcome?: ExecutorSubmissionOutcome;
}

function describeError(error: unknown): RunnerErrorInfo {
  if (error instanceof ExecutorTransactionAdapterError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.outcome !== undefined ? { outcome: error.outcome } : {}),
    };
  }
  const detail = error instanceof Error ? error.message : String(error);
  return { code: "EXECUTOR_RUNNER_ERROR", message: sanitizeErrorMessage(detail) };
}

function haltResult(
  partial: Omit<ExecutorRunnerResult, "status" | "halted" | "halt">,
  halt: ExecutorRunnerHalt,
  status: "halted" | "aborted" = "halted",
): ExecutorRunnerResult {
  return { ...partial, status, halted: true, halt };
}

/**
 * Renders a reported hash for a diagnostic message only when it is a
 * well-formed transaction hash; anything else is omitted rather than
 * echoed. A reported hash is diagnostic context only — it never
 * substitutes for the hash of the transaction actually requested.
 */
function reportedHashContext(reported: unknown): string {
  return typeof reported === "string" && /^[0-9a-f]{64}$/i.test(reported)
    ? reported
    : "[omitted: not a transaction hash]";
}

/**
 * Runs one scheduled execution pass as described in the module header.
 * Never throws for port/history/scheduling failures: every failure is a
 * halted result with factual diagnostics. (Programming errors in the
 * supplied inputs may still throw.)
 */
export async function executeScheduledPlan(
  input: ExecutorRunnerInput,
): Promise<ExecutorRunnerResult> {
  const allowPayments = input.policy.allowPayments;
  const recoveryObservations: ExecutorRunnerRecoveryObservation[] = [];

  const base = {
    decisions: [] as readonly ExecutorStepDecision[],
    diagnostics: [] as readonly ExecutorDiagnostic[],
    recoveryObservations: [] as readonly ExecutorRunnerRecoveryObservation[],
    stepResults: [] as readonly ExecutorRunnerStepResult[],
  };

  // --- History load (fail closed before any port call) -------------------
  let attempts: readonly TransactionAttemptEvidence[];
  try {
    attempts = [...(await input.loadAttempts())];
  } catch (error) {
    const info = describeError(error);
    return haltResult(base, {
      phase: "history_load",
      code: info.code,
      message: `Attempt history could not be loaded; halting before any mutation. ${info.message}`,
    });
  }

  // --- Recovery pass: one read-only observation per unresolved attempt ---
  const unresolved = attempts
    .filter((attempt) => isUnresolvedAttemptStage(attempt.stage))
    .sort((a, b) => (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0));

  if (unresolved.length > 0) {
    for (const attempt of unresolved) {
      let observation: ExecutorSubmissionOutcome;
      try {
        observation = await input.transactionPort.observe(attempt.txHash);
      } catch (error) {
        const info = describeError(error);
        const trustedOutcome =
          info.outcome !== undefined && info.outcome.txHash === attempt.txHash
            ? info.outcome
            : undefined;
        return haltResult(
          { ...base, recoveryObservations: [...recoveryObservations] },
          {
            phase: "recovery",
            code: info.code,
            message: `Recovery observation failed for unresolved attempt "${attempt.attemptId}"; halting before scheduling or mutation. ${info.message}`,
            txHash: attempt.txHash,
            ...(trustedOutcome !== undefined ? { outcome: trustedOutcome } : {}),
          },
        );
      }
      if (observation.txHash !== attempt.txHash) {
        return haltResult(
          { ...base, recoveryObservations: [...recoveryObservations] },
          {
            phase: "recovery",
            code: "RECOVERY_HASH_MISMATCH",
            message: sanitizeErrorMessage(
              `Recovery observation for attempt "${attempt.attemptId}" reported transaction hash ${reportedHashContext(observation.txHash)} instead of the requested ${reportedHashContext(attempt.txHash)}; halting before scheduling or mutation.`,
            ),
            txHash: attempt.txHash,
          },
        );
      }
      recoveryObservations.push({ txHash: attempt.txHash, outcome: observation.outcome });

      if (observation.outcome === "failed") {
        return haltResult(
          { ...base, recoveryObservations: [...recoveryObservations] },
          {
            phase: "recovery",
            code: "RECOVERY_TERMINAL_FAILURE",
            message:
              `Recovery observation proved terminal failure for attempt "${attempt.attemptId}"; ` +
              "halting this invocation without retry. A later deliberate invocation is required.",
            txHash: attempt.txHash,
            outcome: observation,
          },
        );
      }
      if (observation.outcome !== "success") {
        return haltResult(
          { ...base, recoveryObservations: [...recoveryObservations] },
          {
            phase: "recovery",
            code: "RECOVERY_UNRESOLVED",
            message:
              `Recovery observation for attempt "${attempt.attemptId}" returned "${observation.outcome}"; ` +
              "the attempt remains unresolved and halts this run before scheduling or mutation.",
            txHash: attempt.txHash,
            outcome: observation,
          },
        );
      }
    }

    // Reload after recovery: never schedule from the stale snapshot.
    try {
      attempts = [...(await input.loadAttempts())];
    } catch (error) {
      const info = describeError(error);
      return haltResult(
        { ...base, recoveryObservations: [...recoveryObservations] },
        {
          phase: "history_load",
          code: info.code,
          message: `Attempt history could not be reloaded after recovery; halting before scheduling or mutation. ${info.message}`,
        },
      );
    }
    const stillUnresolved = attempts.find((attempt) =>
      isUnresolvedAttemptStage(attempt.stage),
    );
    if (stillUnresolved !== undefined) {
      return haltResult(
        { ...base, recoveryObservations: [...recoveryObservations] },
        {
          phase: "recovery",
          code: "RECOVERY_UNRESOLVED",
          message:
            `Attempt "${stillUnresolved.attemptId}" remains unresolved after recovery observation; ` +
            "halting before scheduling or mutation.",
          txHash: stillUnresolved.txHash,
        },
      );
    }
  }

  // --- Scheduling ---------------------------------------------------------
  const schedule = scheduleExecutionWaves({
    ...(input.authorizedSponsorshipSteps !== undefined ? { authorizedSponsorshipSteps: input.authorizedSponsorshipSteps } : {}),
    ...(input.authorizedSponsorshipRevocations !== undefined ? { authorizedSponsorshipRevocations: input.authorizedSponsorshipRevocations } : {}),
    plan: input.plan,
    reconciliation: input.reconciliation,
    ...(input.authorizedPoolSteps !== undefined ? { authorizedPoolSteps: input.authorizedPoolSteps } : {}),
    ...(input.authorizedClawbackSteps !== undefined ? { authorizedClawbackSteps: input.authorizedClawbackSteps } : {}),
    ...(input.authorizedOfferSteps !== undefined ? { authorizedOfferSteps: input.authorizedOfferSteps } : {}),
    ...(input.paymentIdentities !== undefined
      ? { paymentIdentities: input.paymentIdentities }
      : {}),
    attempts,
    policy: input.policy,
  });

  const stepResults: ExecutorRunnerStepResult[] = schedule.decisions.map((decision) => ({
    stepId: decision.stepId,
    stepKind: decision.stepKind,
    path: decision.path,
    wave: decision.wave,
    actionKind: decision.actionKind,
    disposition: decision.disposition,
    execution: "not_executed",
  }));
  const resultBase = {
    decisions: schedule.decisions,
    diagnostics: schedule.diagnostics,
    recoveryObservations: [...recoveryObservations],
    stepResults: [] as readonly ExecutorRunnerStepResult[],
  };

  if (schedule.preflight === "abort") {
    return haltResult(
      { ...resultBase, stepResults: [...stepResults] },
      {
        phase: "scheduling",
        code: "SCHEDULING_PREFLIGHT_ABORTED",
        message:
          "Execution scheduling aborted in preflight; no step was prepared or submitted.",
      },
      "aborted",
    );
  }

  const decisionByStepId = new Map(schedule.decisions.map((d) => [d.stepId, d]));
  const stepResultIndexByStepId = new Map(
    stepResults.map((result, index) => [result.stepId, index]),
  );

  const markFailed = (
    stepId: string,
    fields: {
      readonly txHash?: string;
      readonly submitOutcome?: ExecutorTransactionOutcome;
      readonly outcome?: ExecutorTransactionOutcome;
      readonly errorCode: string;
      readonly errorMessage: string;
    },
  ): void => {
    const index = stepResultIndexByStepId.get(stepId);
    if (index === undefined) return;
    const current = stepResults[index] as ExecutorRunnerStepResult;
    stepResults[index] = {
      ...current,
      execution: "failed",
      ...(fields.txHash !== undefined ? { txHash: fields.txHash } : {}),
      ...(fields.submitOutcome !== undefined ? { submitOutcome: fields.submitOutcome } : {}),
      ...(fields.outcome !== undefined ? { outcome: fields.outcome } : {}),
      errorCode: fields.errorCode,
      errorMessage: fields.errorMessage,
    };
  };

  // --- Sequential wave execution ------------------------------------------
  for (const wave of schedule.waves) {
    for (const stepId of wave.stepIds) {
      const decision = decisionByStepId.get(stepId);
      const step = input.plan.stepById[stepId];
      if (decision === undefined || step === undefined) {
        return haltResult(
          { ...resultBase, stepResults: [...stepResults] },
          {
            phase: "scheduling",
            code: "SCHEDULED_STEP_NOT_FOUND",
            message: `Scheduled step "${stepId}" could not be resolved against the plan; halting.`,
            stepId,
          },
        );
      }

      let prepared: Awaited<ReturnType<ExecutorTransactionPort["prepare"]>>;
      try {
        prepared = await input.transactionPort.prepare({ step, allowPayments });
      } catch (error) {
        const info = describeError(error);
        const message = sanitizeErrorMessage(
          `prepare() failed for step "${stepId}"; halting the run. ${info.message}`,
        );
        markFailed(stepId, { errorCode: info.code, errorMessage: message });
        return haltResult(
          { ...resultBase, stepResults: [...stepResults] },
          {
            phase: "prepare",
            code: info.code,
            message,
            stepId,
            ...(info.outcome !== undefined ? { outcome: info.outcome } : {}),
          },
        );
      }

      if (prepared.stepId !== step.id) {
        const message = sanitizeErrorMessage(
          `prepare() returned a transaction for step "${prepared.stepId}" (txHash ${reportedHashContext(prepared.txHash)}) but step "${step.id}" was requested; halting before submit.`,
        );
        markFailed(stepId, { errorCode: "PREPARED_STEP_MISMATCH", errorMessage: message });
        return haltResult(
          { ...resultBase, stepResults: [...stepResults] },
          {
            phase: "prepare",
            code: "PREPARED_STEP_MISMATCH",
            message,
            stepId,
          },
        );
      }

      let submitOutcome: ExecutorSubmissionOutcome;
      try {
        submitOutcome = await input.transactionPort.submit({ prepared, allowPayments });
      } catch (error) {
        const info = describeError(error);
        const trustedOutcome =
          info.outcome !== undefined && info.outcome.txHash === prepared.txHash
            ? info.outcome
            : undefined;
        const message = sanitizeErrorMessage(
          `submit() failed for step "${stepId}"; halting the run. ${info.message}`,
        );
        markFailed(stepId, {
          txHash: prepared.txHash,
          ...(trustedOutcome !== undefined ? { outcome: trustedOutcome.outcome } : {}),
          errorCode: info.code,
          errorMessage: message,
        });
        return haltResult(
          { ...resultBase, stepResults: [...stepResults] },
          {
            phase: "submit",
            code: info.code,
            message,
            stepId,
            txHash: prepared.txHash,
            ...(trustedOutcome !== undefined ? { outcome: trustedOutcome } : {}),
          },
        );
      }

      if (submitOutcome.txHash !== prepared.txHash) {
        const message = sanitizeErrorMessage(
          `submit() for step "${stepId}" reported transaction hash ${reportedHashContext(submitOutcome.txHash)} instead of the prepared ${reportedHashContext(prepared.txHash)}; halting without observing or executing later steps.`,
        );
        markFailed(stepId, {
          txHash: prepared.txHash,
          errorCode: "SUBMIT_HASH_MISMATCH",
          errorMessage: message,
        });
        return haltResult(
          { ...resultBase, stepResults: [...stepResults] },
          {
            phase: "submit",
            code: "SUBMIT_HASH_MISMATCH",
            message,
            stepId,
            txHash: prepared.txHash,
          },
        );
      }

      let finalOutcome: ExecutorSubmissionOutcome = submitOutcome;
      if (submitOutcome.outcome !== "success") {
        if (submitOutcome.outcome === "failed") {
          const message = sanitizeErrorMessage(
            `Step "${stepId}" submission reached terminal failure` +
              `${submitOutcome.resultCode !== undefined ? ` (${submitOutcome.resultCode})` : ""}; halting the run without retry.` +
              (submitOutcome.failureHint === "changeTrustLowReserve"
                ? " The trustor needs enough available test XLM for the new trustline reserve and existing liabilities." : ""),
          );
          markFailed(stepId, {
            txHash: submitOutcome.txHash,
            submitOutcome: submitOutcome.outcome,
            outcome: submitOutcome.outcome,
            errorCode: "SUBMIT_TERMINAL_FAILURE",
            errorMessage: message,
          });
          return haltResult(
            { ...resultBase, stepResults: [...stepResults] },
            {
              phase: "submit",
              code: "SUBMIT_TERMINAL_FAILURE",
              message,
              stepId,
              txHash: submitOutcome.txHash,
              outcome: submitOutcome,
            },
          );
        }

        // Non-terminal (pending/unknown): exactly one read-only observation.
        let observation: ExecutorSubmissionOutcome;
        try {
          observation = await input.transactionPort.observe(submitOutcome.txHash);
        } catch (error) {
          const info = describeError(error);
          const trustedOutcome =
            info.outcome !== undefined && info.outcome.txHash === submitOutcome.txHash
              ? info.outcome
              : undefined;
          const message = sanitizeErrorMessage(
            `observe() failed after non-terminal submit for step "${stepId}"; halting the run. ${info.message}`,
          );
          markFailed(stepId, {
            txHash: submitOutcome.txHash,
            submitOutcome: submitOutcome.outcome,
            ...(trustedOutcome !== undefined ? { outcome: trustedOutcome.outcome } : {}),
            errorCode: info.code,
            errorMessage: message,
          });
          return haltResult(
            { ...resultBase, stepResults: [...stepResults] },
            {
              phase: "observe",
              code: info.code,
              message,
              stepId,
              txHash: submitOutcome.txHash,
              ...(trustedOutcome !== undefined ? { outcome: trustedOutcome } : {}),
            },
          );
        }

        if (observation.txHash !== submitOutcome.txHash) {
          const message = sanitizeErrorMessage(
            `observe() for step "${stepId}" reported transaction hash ${reportedHashContext(observation.txHash)} instead of the submitted ${reportedHashContext(submitOutcome.txHash)}; halting without executing later steps.`,
          );
          markFailed(stepId, {
            txHash: submitOutcome.txHash,
            submitOutcome: submitOutcome.outcome,
            errorCode: "OBSERVATION_HASH_MISMATCH",
            errorMessage: message,
          });
          return haltResult(
            { ...resultBase, stepResults: [...stepResults] },
            {
              phase: "observe",
              code: "OBSERVATION_HASH_MISMATCH",
              message,
              stepId,
              txHash: submitOutcome.txHash,
            },
          );
        }
        finalOutcome = observation;

        if (observation.outcome !== "success") {
          const message = sanitizeErrorMessage(
            `Step "${stepId}" did not achieve terminal-success evidence (submit: "${submitOutcome.outcome}", observe: "${observation.outcome}"); halting the run.` +
            (observation.outcome === "failed" && observation.failureHint === "changeTrustLowReserve"
              ? " The trustor needs enough available test XLM for the new trustline reserve and existing liabilities." : ""),
          );
          markFailed(stepId, {
            txHash: observation.txHash,
            submitOutcome: submitOutcome.outcome,
            outcome: observation.outcome,
            errorCode: "OBSERVATION_NOT_TERMINAL_SUCCESS",
            errorMessage: message,
          });
          return haltResult(
            { ...resultBase, stepResults: [...stepResults] },
            {
              phase: "observe",
              code: "OBSERVATION_NOT_TERMINAL_SUCCESS",
              message,
              stepId,
              txHash: observation.txHash,
              outcome: observation,
            },
          );
        }
      }

      const index = stepResultIndexByStepId.get(stepId) as number;
      const current = stepResults[index] as ExecutorRunnerStepResult;
      stepResults[index] = {
        ...current,
        execution: "succeeded",
        txHash: finalOutcome.txHash,
        submitOutcome: submitOutcome.outcome,
        outcome: finalOutcome.outcome,
      };
    }
  }

  return {
    ...resultBase,
    status: "all_scheduled_steps_succeeded",
    halted: false,
    stepResults: [...stepResults],
  };
}
