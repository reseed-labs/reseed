import type { SponsorshipRevocationEvidence } from "./sponsorship-revocation-evidence.js";
import type { SponsorshipExecutionEvidence } from "./sponsorship-evidence.js";
/**
 * CLI execution composition root (P2-3): wires the existing core
 * scheduler, CLI transaction adapter, filesystem evidence store, and
 * executor runner into one independently testable stack.
 *
 * This module does not parse CLI arguments, read the environment, touch
 * checkpoints, or perform RPC itself. The caller supplies an already
 * built execution plan, a reconciled view of that plan, resolved
 * addresses, one Stellar RPC client, an evidence store, and the
 * scheduling policy; composition derives canonical payment identities,
 * constructs the transaction adapter bound to the canonical
 * plan/reconciliation, and exposes a validated `loadAttempts` plus a
 * bound `run()` delegating to `executeScheduledPlan`.
 *
 * Safety holds (ADR-0007 D3/D6):
 * - Payment identities always derive from the complete manifest payment
 *   set via `derivePaymentIdentitiesByStepId`; no externally supplied
 *   identity map is accepted by this API.
 * - The adapter is bound to the exact reconciled steps supplied here and
 *   re-validates network/canonical-step constraints at construction.
 * - Attempt history is only ever loaded through the evidence store's
 *   validated `load()`; failures propagate and are never replaced with
 *   an empty history. No `withHistory` lock is held by this module at
 *   all — the adapter and runner perform every RPC outside store locks.
 * - The root seed is an explicit input from the caller's seed-resolution
 *   boundary (never `process.env` here), is passed only to the adapter,
 *   and is never logged, serialized, or returned. A missing seed does
 *   not reject composition (a no-op plan may need no signing); the
 *   adapter still refuses to sign without required material.
 * - `run()` success (`all_scheduled_steps_succeeded`) is a factual
 *   scheduling outcome only — never convergence, checkpoint
 *   eligibility, or payment discharge.
 */
import {
  evaluateNewPaymentAttempt,
  findPaymentIdentityConflicts,
  type ExecutionPlan,
  type ExecutorReconciliationView,
  type ExecutorSchedulingPolicy,
  type ExecutorTransactionPort,
  type PaymentIdentity,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import {
  DEFAULT_TX_POLL_INTERVAL_MS, DEFAULT_TX_POLL_MAX_ATTEMPTS, DEFAULT_TX_POLL_TIMEOUT_MS,
  sanitizeErrorMessage,
} from "@reseed-labs/stellar";
import type { ExecutorRpcClient } from "./executor-rpc-client.js";
import {
  createExecutorTransactionPortAdapter,
  type ExecutorTransactionAdapterDeps,
  type ExecutorTransactionPortAdapter,
} from "./executor-transaction-adapter.js";
import type { ExecutorEvidenceStore } from "./executor-evidence-store.js";
import { derivePaymentIdentitiesByStepId } from "./execution-requests.js";
import type { PoolExecutionEvidence } from "./pool-evidence.js";
import type { ClawbackExecutionEvidence } from "./clawback-evidence.js";
import type { OfferExecutionEvidence } from "./offer-evidence.js";
import {
  executeScheduledPlan,
  type ExecutorRunnerResult,
} from "./executor-runner.js";

export type ExecutorCompositionErrorCode =
  | "RECONCILIATION_NETWORK_MISMATCH"
  | "MISSING_RECONCILED_STEP";

export class ExecutorCompositionError extends Error {
  readonly code: ExecutorCompositionErrorCode;

  constructor(code: ExecutorCompositionErrorCode, message: string) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
  }
}

export interface ExecutorCompositionInput {
  readonly offerEvidence?: OfferExecutionEvidence;
  readonly clawbackEvidence?: ClawbackExecutionEvidence;
  readonly sponsorshipEvidence?: SponsorshipExecutionEvidence;
  readonly sponsorshipRevocationEvidence?: SponsorshipRevocationEvidence;
  readonly poolEvidence?: PoolExecutionEvidence;
  readonly plan: ExecutionPlan;
  /** Reconciled view of `plan`; every plan step must be represented. */
  readonly reconciliation: ExecutorReconciliationView;
  /** Alias → resolved `G...` public key (external and derived alike). */
  readonly addresses: ReadonlyMap<string, string>;
  /**
   * The single Stellar RPC client used for reconciliation-adjacent
   * reads, source-account sequence resolution, signing submission, and
   * observation. Its configured network must match `plan.network`
   * (enforced again by adapter construction).
   */
  readonly rpcClient: ExecutorRpcClient;
  readonly evidenceStore: ExecutorEvidenceStore;
  /**
   * Root seed from the caller's seed-resolution boundary. Optional here:
   * a plan needing no signing constructs and runs without it, while the
   * adapter refuses to sign derived-signer transactions without it.
   */
  readonly rootSeed?: string;
  readonly policy: ExecutorSchedulingPolicy;
  readonly fallbackSacSourceAlias?: string;
  /**
   * Builder-predicted BalanceIDs keyed by claimable create step id,
   * forwarded to alias-reference claim mapping (ADR-0009 D5).
   */
  readonly predictedClaimableBalanceIds?: ReadonlyMap<string, string>;
  readonly feeStroops?: string | number;
  readonly timeoutSeconds?: number;
  readonly now?: () => string;
}

export interface ExecutorComposition {
  readonly transactionPort: ExecutorTransactionPortAdapter;
  /** Canonical identities derived from the complete manifest payment set. */
  readonly paymentIdentities: ReadonlyMap<string, PaymentIdentity>;
  /**
   * Validated attempt history from the evidence store. Rejects with the
   * store's typed error when the store is corrupt, mismatched, or
   * inaccessible — never returns a silent empty reset.
   */
  readonly loadAttempts: () => Promise<readonly TransactionAttemptEvidence[]>;
  /** Delegates to `executeScheduledPlan` with this composition's bindings. */
  readonly run: () => Promise<ExecutorRunnerResult>;
}

function compositionFail(code: ExecutorCompositionErrorCode, message: string): never {
  throw new ExecutorCompositionError(code, message);
}

// Only a fresh, acknowledged send can start a wait. The adapter persists each
// observation outside the delay. Recovery of earlier attempts stays single-read.
// https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
function observeFreshSubmissions(port: ExecutorTransactionPort): ExecutorTransactionPort {
  let pending: string | undefined;
  return {
    prepare: (request) => port.prepare(request),
    async submit(request) {
      const result = await port.submit(request);
      pending = result.outcome === "pending" &&
        (result.sendStatus === "PENDING" || result.sendStatus === "DUPLICATE")
        ? result.txHash : undefined;
      return result;
    },
    async observe(hash) {
      const fresh = pending === hash;
      pending = undefined;
      const deadline = Date.now() + DEFAULT_TX_POLL_TIMEOUT_MS;
      let result = await port.observe(hash);
      for (let reads = 1; fresh && reads < DEFAULT_TX_POLL_MAX_ATTEMPTS &&
        result.txHash === hash && result.outcome === "pending" && result.getStatus === "NOT_FOUND"; reads++) {
        if (Date.now() + DEFAULT_TX_POLL_INTERVAL_MS >= deadline) break;
        await new Promise<void>((resolve) => setTimeout(resolve, DEFAULT_TX_POLL_INTERVAL_MS));
        if (Date.now() >= deadline) break;
        result = await port.observe(hash);
      }
      return result;
    },
  };
}

export function createExecutorComposition(
  input: ExecutorCompositionInput,
): ExecutorComposition {
  if (input.reconciliation.network !== input.plan.network) {
    compositionFail(
      "RECONCILIATION_NETWORK_MISMATCH",
      `Reconciliation network "${input.reconciliation.network}" does not match plan network "${input.plan.network}".`,
    );
  }

  const reconciledStepIds = new Set(
    input.reconciliation.steps.map((step) => step.step.id),
  );
  for (const planStep of input.plan.steps) {
    if (!reconciledStepIds.has(planStep.id)) {
      compositionFail(
        "MISSING_RECONCILED_STEP",
        `Plan step "${planStep.id}" is missing from the reconciliation view; refusing to compose execution.`,
      );
    }
  }

  // Canonical full-manifest derivation; throws typed mapping errors on
  // unresolved addresses/assets or invalid amounts. Empty map when the
  // manifest has no payments.
  const paymentIdentities = derivePaymentIdentitiesByStepId(
    input.plan,
    input.addresses,
  );

  const adapterDeps: ExecutorTransactionAdapterDeps = {
    network: input.plan.network,
    plan: input.plan,
    reconciledSteps: input.reconciliation.steps,
    addresses: input.addresses,
    // The same client instance serves sequence resolution (live reads at
    // prepare time) and every adapter RPC dependency.
    rpcSourceAccountProvider: input.rpcClient,
    paymentIdentities,
    ...(input.offerEvidence !== undefined ? { offerEvidence: input.offerEvidence } : {}),
    ...(input.sponsorshipRevocationEvidence !== undefined ? { sponsorshipRevocationEvidence: input.sponsorshipRevocationEvidence } : {}),
    ...(input.sponsorshipEvidence !== undefined ? { authorizedSponsorshipSteps: input.sponsorshipEvidence.authorizedSponsorshipSteps } : {}),
    ...(input.poolEvidence !== undefined ? { poolEvidence: input.poolEvidence } : {}),
    ...(input.clawbackEvidence !== undefined ? { clawbackEvidence: input.clawbackEvidence } : {}),
    evidenceStore: input.evidenceStore,
    rpcClient: input.rpcClient,
    deliberatePaymentReauthorization: input.policy.deliberatePaymentReauthorization,
    authorizedUnmatchedPaymentHistories: input.policy.authorizedUnmatchedPaymentHistories,
    ...(input.rootSeed !== undefined ? { rootSeed: input.rootSeed } : {}),
    ...(input.fallbackSacSourceAlias !== undefined
      ? { fallbackSacSourceAlias: input.fallbackSacSourceAlias }
      : {}),
    ...(input.predictedClaimableBalanceIds !== undefined
      ? { predictedClaimableBalanceIds: input.predictedClaimableBalanceIds }
      : {}),
    ...(input.feeStroops !== undefined ? { feeStroops: input.feeStroops } : {}),
    ...(input.timeoutSeconds !== undefined ? { timeoutSeconds: input.timeoutSeconds } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  };
  const transactionPort = createExecutorTransactionPortAdapter(adapterDeps);

  const loadAttempts = async (): Promise<readonly TransactionAttemptEvidence[]> =>
    (await input.evidenceStore.load()).attempts;

  const run = (): Promise<ExecutorRunnerResult> =>
    executeScheduledPlan({
      plan: input.plan,
      reconciliation: input.reconciliation,
      paymentIdentities,
      ...(input.sponsorshipRevocationEvidence !== undefined ? {
        authorizedSponsorshipRevocations: new Set(input.sponsorshipRevocationEvidence.authorizedSponsorshipRevocations.keys()) } : {}),
      ...(input.sponsorshipEvidence !== undefined ? { authorizedSponsorshipSteps: input.sponsorshipEvidence.authorizedSponsorshipSteps } : {}),
      ...(input.poolEvidence !== undefined ? { authorizedPoolSteps: input.poolEvidence.authorizedPoolSteps } : {}),
      ...(input.clawbackEvidence !== undefined ? { authorizedClawbackSteps: input.clawbackEvidence.authorizedClawbackSteps } : {}),
      ...(input.offerEvidence !== undefined ? { authorizedOfferSteps: input.offerEvidence.authorizedOfferSteps } : {}),
      policy: input.policy,
      transactionPort: observeFreshSubmissions(transactionPort),
      loadAttempts,
    });

  return Object.freeze({ transactionPort, paymentIdentities, loadAttempts, run });
}

export interface PaymentStepDischarge {
  readonly stepId: string;
  readonly discharged: boolean;
  /** Attempt that proved terminal success, when discharged. */
  readonly attemptId?: string;
}

export interface PaymentDischargeReport {
  /** True when the manifest contains at least one payment step. */
  readonly applicable: boolean;
  /** True only when every payment step is discharged. */
  readonly discharged: boolean;
  readonly payments: readonly PaymentStepDischarge[];
}

/**
 * ADR-0007 D6.4 payment discharge check over freshly reloaded, validated
 * attempt history. A payment step is discharged only when the latest
 * matching attempt for its exact current identity is a verified terminal
 * success (stage/outcome/getStatus/resultCode all agree, fingerprint
 * exact) **and** the authoritative core policy
 * (`evaluateNewPaymentAttempt`, with `allowPayments: true` and
 * `deliberateReauthorization: false` so discharge can never authorize a
 * new attempt) reports `prior_attempt_succeeded` for that exact attempt.
 * Global identity conflicts (`findPaymentIdentityConflicts`) and
 * unauthorized unmatched histories therefore also block discharge.
 * Balances, memos, runner status, and hash-only matches never discharge.
 */
function isPaymentStepDischarged(
  stepId: string,
  identity: PaymentIdentity,
  attempts: readonly TransactionAttemptEvidence[],
  currentIdentities: readonly PaymentIdentity[],
): PaymentStepDischarge {
  const matching = attempts.filter(
    (attempt) =>
      attempt.stepKind === "payment" &&
      attempt.logicalIntentId === identity.logicalIntentId &&
      attempt.occurrenceId === identity.occurrenceId,
  );
  if (matching.length === 0) {
    return { stepId, discharged: false };
  }
  if (matching.some((attempt) => attempt.payloadFingerprint !== identity.payloadFingerprint)) {
    return { stepId, discharged: false };
  }
  const latest = matching.reduce((max, attempt) =>
    attempt.attemptNumber > max.attemptNumber ? attempt : max,
  );
  if (
    latest.stage !== "success" ||
    latest.outcome !== "success" ||
    latest.getStatus !== "SUCCESS" ||
    latest.resultCode !== "txSuccess"
  ) {
    return { stepId, discharged: false };
  }
  const decision = evaluateNewPaymentAttempt({
    identity,
    attempts,
    allowPayments: true,
    deliberateReauthorization: false,
    currentIdentities,
    authorizedUnmatchedPaymentHistories: [],
  });
  if (
    decision.allowed ||
    decision.basis !== "prior_attempt_succeeded" ||
    decision.blockingAttemptId !== latest.attemptId
  ) {
    return { stepId, discharged: false };
  }
  return { stepId, discharged: true, attemptId: latest.attemptId };
}

export function evaluatePaymentDischarge(input: {
  readonly plan: ExecutionPlan;
  readonly paymentIdentities: ReadonlyMap<string, PaymentIdentity>;
  readonly attempts: readonly TransactionAttemptEvidence[];
}): PaymentDischargeReport {
  const currentIdentities = [...input.paymentIdentities.values()];
  const paymentSteps = input.plan.steps.filter((step) => step.kind === "payment");
  if (paymentSteps.length === 0) {
    return { applicable: false, discharged: false, payments: [] };
  }
  const hasGlobalConflict =
    findPaymentIdentityConflicts(input.attempts, currentIdentities).length > 0;
  const payments: PaymentStepDischarge[] = paymentSteps.map((step) => {
    const identity = input.paymentIdentities.get(step.id);
    if (identity === undefined || hasGlobalConflict) {
      return { stepId: step.id, discharged: false };
    }
    return isPaymentStepDischarged(step.id, identity, input.attempts, currentIdentities);
  });
  return {
    applicable: true,
    discharged: payments.every((payment) => payment.discharged),
    payments,
  };
}
