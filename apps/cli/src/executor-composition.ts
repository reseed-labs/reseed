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
  type ExecutionPlan,
  type ExecutorReconciliationView,
  type ExecutorSchedulingPolicy,
  type PaymentIdentity,
  type TransactionAttemptEvidence,
} from "@reseed/core";
import { sanitizeErrorMessage, type StellarRpcClient } from "@reseed/stellar";
import {
  createExecutorTransactionPortAdapter,
  type ExecutorTransactionAdapterDeps,
  type ExecutorTransactionPortAdapter,
} from "./executor-transaction-adapter.js";
import type { ExecutorEvidenceStore } from "./executor-evidence-store.js";
import { derivePaymentIdentitiesByStepId } from "./execution-requests.js";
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
  readonly rpcClient: StellarRpcClient;
  readonly evidenceStore: ExecutorEvidenceStore;
  /**
   * Root seed from the caller's seed-resolution boundary. Optional here:
   * a plan needing no signing constructs and runs without it, while the
   * adapter refuses to sign derived-signer transactions without it.
   */
  readonly rootSeed?: string;
  readonly policy: ExecutorSchedulingPolicy;
  readonly fallbackSacSourceAlias?: string;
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
    evidenceStore: input.evidenceStore,
    rpcClient: input.rpcClient,
    deliberatePaymentReauthorization: input.policy.deliberatePaymentReauthorization,
    authorizedUnmatchedPaymentHistories: input.policy.authorizedUnmatchedPaymentHistories,
    ...(input.rootSeed !== undefined ? { rootSeed: input.rootSeed } : {}),
    ...(input.fallbackSacSourceAlias !== undefined
      ? { fallbackSacSourceAlias: input.fallbackSacSourceAlias }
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
      policy: input.policy,
      transactionPort,
      loadAttempts,
    });

  return Object.freeze({ transactionPort, paymentIdentities, loadAttempts, run });
}
