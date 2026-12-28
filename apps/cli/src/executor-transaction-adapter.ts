/**
 * CLI-layer adapter from the core `ExecutorTransactionPort` contract
 * (`packages/core/src/executor.ts`) to the Task 2 execution-request mapper
 * (`./execution-requests.js`).
 *
 * Boundary: this adapter maps each requested step through the real Task 2
 * mapper (against the canonical-bound reconciler view captured at
 * construction), builds the exact mapped request with the existing
 * `@reseed-labs/stellar` builders, and signs it in memory via
 * `signTransactionInMemory()`. Only the SDK-free `ExecutorPreparedTransaction`
 * metadata leaves the adapter; signed XDR is kept in a private, unexported
 * `WeakMap` keyed by the exact prepared object returned to the caller.
 *
 * `submit()` sends the WeakMap-held signed XDR exactly once: ledger
 * authorization reads happen before the evidence lock, intent is persisted
 * atomically under the lock before sending, and the lock is released before
 * the RPC send. `observe()` validates and locates the recorded attempt
 * before any RPC, performs at most one read-only `getTransactionStatus`
 * call for a non-terminal attempt, and applies monotonic evidence
 * transitions (terminal attempts are returned from durable evidence with
 * only a sequence-refresh retry). Nothing here polls,
 * retries, or treats a prepared/sent transaction as confirmed without
 * ledger evidence (ADR-0007 D3/D6). Ledger authorization is evaluated on
 * entries read before the evidence lock; ledger state can change before
 * submission, so authorization is never claimed to be atomic — Stellar
 * remains the final arbiter.
 *
 * Excluded by scope: `deploySac` preparation fails closed before any builder
 * or signing call. Steps mapping to multiple transactions cannot be
 * represented as a single `ExecutorPreparedTransaction` and fail closed
 * distinctly (`MULTI_REQUEST_STEP`).
 *
 * Trust boundary: the plan, reconciled view, and address/identity maps in
 * `deps` are retained by reference and bound at construction. Callers must
 * not mutate them afterwards; the trusted composition root owns them.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  deriveAttemptId,
  assessSetOptionsSafety,
  evaluateNewPaymentAttempt,
  isUnresolvedAttemptStage,
  normalizePaymentAmountToStroops,
  transitionAttempt,
  type DifferentialSetOptionsOperation,
  type ExecutionPlan,
  type ExecutionPlanStep,
  type ExecutorPreparedTransaction,
  type ExecutorSubmissionOutcome,
  type ExecutorTransactionPort,
  type PaymentEvidenceDetails,
  type PaymentIdentity,
  type ReconciledPlanStep,
  type TransactionAttemptEvidence,
  type UnmatchedPaymentHistoryAuthorization,
} from "@reseed-labs/core";
import {
  buildOfferTransaction,
  buildSponsoredTransaction,
  buildRevokeSponsorshipTransaction,
  hasExistingSponsoredSigner,
  buildClawbackTransaction,
  type ClawbackOperationInput,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  buildBumpSequenceTransaction,
  buildChangeTrustTransaction,
  buildPoolShareTrustTransaction,
  buildPoolOperationTransaction,
  type PoolOperationInput,
  buildClaimClaimableBalanceTransaction,
  buildClassicOperationsTransaction,
  buildCreateAccountTransaction,
  buildCreateClaimableBalanceTransaction,
  buildManageDataTransaction,
  buildPathPaymentStrictReceiveTransaction,
  buildPathPaymentStrictSendTransaction,
  buildPaymentTransaction,
  buildSetTrustlineFlagsTransaction,
  decodeClaimableBalanceResultIdHex,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  parseStellarAmountString,
  sanitizeErrorMessage,
  signTransactionInMemory,
  isChangeTrustLowReserveResult,
  type DecodedAccountEntry,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
  type TransactionExecutionResult,
  type TransactionObservationResult,
  type TransactionSignerInput,
  type UnsignedTransactionResult,
} from "@reseed-labs/stellar";
import type { ExecutorEvidenceStore } from "./executor-evidence-store.js";
import type { ExecutorRpcClient } from "./executor-rpc-client.js";
import { revocationFingerprint, type SponsorshipRevocationEvidence } from "./sponsorship-revocation-evidence.js";
import { sponsorshipFingerprint } from "./sponsorship-evidence.js";
import { poolFingerprint, type PoolExecutionEvidence } from "./pool-evidence.js";
import { clawbackFingerprint, type ClawbackExecutionEvidence } from "./clawback-evidence.js";
import { fingerprintOfferTerms, type OfferExecutionEvidence } from "./offer-evidence.js";
import {
  applySetOptionsPayload,
  evaluateLedgerAuthorization,
  type SimulatedAccountEntryState,
} from "./ledger-authorization.js";
import {
  adaptMultiOperationResult,
  checkedSetOptionsDifferential,
  differentialSetOptionsToClassicInputs,
} from "./seed-helpers.js";
import {
  mapExecutionStepsToRequests,
  type ExecutionRequest,
  type ExecutionRequestMappingContext,
  type ExecutionRequestMappingError,
} from "./execution-requests.js";

export type ExecutorTransactionAdapterErrorCode =
  | "UNSUPPORTED_OPERATION"
  | "MULTI_REQUEST_STEP"
  | "STEP_NOT_FOUND"
  | "INVALID_INPUT"
  | "MAPPING_FAILED"
  | "BUILD_FAILED"
  | "SIGNING_FAILED"
  | "SUBMISSION_BLOCKED"
  | "DUPLICATE_SUBMISSION"
  | "UNKNOWN_PREPARED_TRANSACTION"
  | "ATTEMPT_NOT_FOUND"
  | "SEQUENCE_CONFLICT"
  | "EVIDENCE_PERSISTENCE_FAILED"
  | "TRANSITION_FAILED";

export interface ExecutorTransactionAdapterErrorOptions {
  readonly mappingErrors?: readonly ExecutionRequestMappingError[];
  readonly causeCode?: string | undefined;
  /** Payment policy basis (core `NewAttemptBlockedBasis`) when blocked. */
  readonly blockedBasis?: string | undefined;
  /** Ledger authorization failure reason when blocked. */
  readonly authorizationReason?: string | undefined;
  /** Public account the block concerns (never secret material). */
  readonly accountId?: string | undefined;
  /** Submission outcome for post-send persistence/transition failures. */
  readonly outcome?: ExecutorSubmissionOutcome | undefined;
}

export class ExecutorTransactionAdapterError extends Error {
  readonly code: ExecutorTransactionAdapterErrorCode;
  /** Underlying mapper errors, preserved without lossy transformation. */
  readonly mappingErrors?: readonly ExecutionRequestMappingError[];
  /** Sanitized `@reseed-labs/stellar` error code for build/signing failures. */
  readonly causeCode?: string;
  readonly blockedBasis?: string;
  readonly authorizationReason?: string;
  readonly accountId?: string;
  readonly outcome?: ExecutorSubmissionOutcome;

  constructor(
    code: ExecutorTransactionAdapterErrorCode,
    message: string,
    options: ExecutorTransactionAdapterErrorOptions = {},
  ) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
    if (options.mappingErrors !== undefined) {
      this.mappingErrors = Object.freeze([...options.mappingErrors]);
    }
    if (options.causeCode !== undefined && options.causeCode.length > 0) {
      this.causeCode = sanitizeErrorMessage(options.causeCode);
    }
    if (options.blockedBasis !== undefined && options.blockedBasis.length > 0) {
      this.blockedBasis = sanitizeErrorMessage(options.blockedBasis);
    }
    if (
      options.authorizationReason !== undefined &&
      options.authorizationReason.length > 0
    ) {
      this.authorizationReason = sanitizeErrorMessage(options.authorizationReason);
    }
    if (options.accountId !== undefined && options.accountId.length > 0) {
      this.accountId = sanitizeErrorMessage(options.accountId);
    }
    if (options.outcome !== undefined) {
      this.outcome = options.outcome;
    }
  }
}

type IntentDecision =
  | { readonly ok: true; readonly attemptId: string }
  | { readonly ok: false; readonly blockedBasis: string; readonly message: string };

type TransitionDecision = { readonly ok: true } | { readonly ok: false };

type ObserveDecision =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | { readonly kind: "stored"; readonly attempt: TransactionAttemptEvidence }
  | { readonly kind: "transitioned"; readonly attempt: TransactionAttemptEvidence };

type LocatedDecision =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly attemptId: string;
      readonly stage: TransactionAttemptEvidence["stage"];
      readonly stepKind: TransactionAttemptEvidence["stepKind"];
      readonly claimableBalanceIdHex?: string;
    };

export interface ExecutorTransactionAdapterDeps {
  readonly offerEvidence?: OfferExecutionEvidence;
  readonly clawbackEvidence?: ClawbackExecutionEvidence;
  readonly sponsorshipRevocationEvidence?: SponsorshipRevocationEvidence;
  readonly authorizedSponsorshipSteps?: ReadonlySet<string>;
  readonly poolEvidence?: PoolExecutionEvidence;
  /** MUST match `plan.network`; cross-checked at construction. */
  readonly network: SupportedNetwork;
  /** Full execution plan (required by the mapper for payment identity binding). */
  readonly plan: ExecutionPlan;
  /** Reconciler view captured by the caller; steps are looked up by id. */
  readonly reconciledSteps: readonly ReconciledPlanStep[];
  /** Alias → resolved `G...` public key. */
  readonly addresses: ReadonlyMap<string, string>;
  readonly sourceAccountSequences?: ReadonlyMap<string, string>;
  readonly rpcSourceAccountProvider?: RpcSourceAccountProvider;
  readonly paymentIdentities?: ReadonlyMap<string, PaymentIdentity>;
  readonly fallbackSacSourceAlias?: string;
  /**
   * Predicted BalanceIDs keyed by create step id (`claimable:<index>`),
   * forwarded to the mapper for alias-reference claims (ADR-0009 D5).
   */
  readonly predictedClaimableBalanceIds?: ReadonlyMap<string, string>;
  readonly feeStroops?: string | number;
  readonly timeoutSeconds?: number;
  /**
   * Root seed for derived signers, resolved by the caller through the
   * existing seed boundary (e.g. `resolveRootSeedFromEnv`). The adapter
   * never reads the environment itself and never exposes this value.
   * Required to sign; absent material fails closed at `prepare()`.
   */
  readonly rootSeed?: string;
  /**
   * Durable evidence store for intent-before-send and observation
   * transitions. Required for `submit()`/`observe()`; absent store fails
   * closed before any RPC submission path is reached.
   */
  readonly evidenceStore?: ExecutorEvidenceStore;
  /**
   * Stellar RPC client used for live network verification, ledger
   * authorization reads (`getAccountEntry`), exactly-once submission
   * (`sendSignedTransaction`), and read-only observation
   * (`getTransactionStatus`). Required for `submit()`/`observe()`.
   */
  readonly rpcClient?: ExecutorRpcClient;
  /** ISO-8601 UTC timestamp source for evidence records (injectable for tests). */
  readonly now?: () => string;
  /** ADR-0007 D6.3: explicit later re-authorization after proven terminal payment failure. */
  readonly deliberatePaymentReauthorization?: boolean;
  /** Explicit per-identity authorizations for unmatched prior payment history. */
  readonly authorizedUnmatchedPaymentHistories?: readonly UnmatchedPaymentHistoryAuthorization[];
}

export interface ExecutorTransactionPortAdapter extends ExecutorTransactionPort {
  /**
   * Maps the given steps through the real Task 2 mapper as one batch:
   * request ordering, per-source sequence allocation, sequential-fetch
   * marking, and payment identity/opt-in enforcement all come from the
   * mapper unchanged. Throws a typed adapter error (preserving the mapper
   * errors) on any failure; never returns partial output.
   */
  prepareRequests(input: {
    readonly steps: readonly ExecutionPlanStep[];
    readonly allowPayments: boolean;
  }): Promise<readonly ExecutionRequest[]>;
}

function adapterFail(
  code: ExecutorTransactionAdapterErrorCode,
  message: string,
  options: ExecutorTransactionAdapterErrorOptions = {},
): never {
  throw new ExecutorTransactionAdapterError(code, message, options);
}

function stellarCauseCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error) {
    const code: unknown = (error as { readonly code?: unknown }).code;
    // Stellar error codes are short fixed tokens; anything else is not copied.
    return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
  }
  return undefined;
}

/**
 * Required signer public keys for a built transaction: the transaction
 * source plus any operation source (from the built result and/or the mapped
 * request DTO), deduplicated in that order. The current mapper never sets
 * an operation source, but completeness must not assume that.
 */
export function collectRequiredSignerPublicKeys(
  built: { readonly sourceAccount: string; readonly operationSourceAccount?: string },
  dtoOperationSource?: string,
): readonly string[] {
  const required: string[] = [built.sourceAccount];
  for (const candidate of [built.operationSourceAccount, dtoOperationSource]) {
    if (candidate !== undefined && !required.includes(candidate)) {
      required.push(candidate);
    }
  }
  return required;
}

function sha256Hex(domain: string, fields: readonly string[]): string {
  const encoded = fields.map((field) => `${String(Buffer.byteLength(field, "utf8"))}:${field}`).join("\n");
  return createHash("sha256").update(`${domain}\n${encoded}`, "utf8").digest("hex");
}

function stroopNormalize(amount: string, allowZero: boolean): string {
  const validated = parseStellarAmountString(amount, { allowZero, label: "amount" });
  const [wholePart = "0", fractionPart = ""] = validated.split(".");
  return (BigInt(wholePart) * 10_000_000n + BigInt(fractionPart.padEnd(7, "0"))).toString();
}

export interface NonPaymentAttemptIdentity {
  readonly logicalIntentId: string;
  readonly occurrenceId: string;
  readonly payloadFingerprint: string;
}

/**
 * Deterministic non-payment attempt identity. Logical intent and occurrence
 * derive only from stable canonical plan-step identity (never payload or
 * txHash), so a changed payload under the same step keeps the same logical
 * identity while its fingerprint changes — the changed-payload conflict the
 * submit path blocks on. The fingerprint covers the canonical mapped
 * payload (effective operation source included; sequence, fee, timeout,
 * signatures, and txHash excluded), with amounts stroop-normalized.
 * Payments return their existing three-part identity unchanged.
 */
export function deriveNonPaymentAttemptIdentity(input: {
  readonly network: SupportedNetwork;
  readonly step: ExecutionPlanStep;
  readonly request: ExecutionRequest;
  readonly built: { readonly sourceAccount: string; readonly operationSourceAccount?: string };
}): NonPaymentAttemptIdentity {
  const { request } = input;
  if (request.kind === "payment") {
    return {
      logicalIntentId: request.paymentIdentity.logicalIntentId,
      occurrenceId: request.paymentIdentity.occurrenceId,
      payloadFingerprint: request.paymentIdentity.payloadFingerprint,
    };
  }
  const logicalIntentId = sha256Hex("reseed-nonpayment-intent-v2", [
    input.network,
    input.step.kind,
    input.step.id,
  ]);
  const occurrenceId = sha256Hex("reseed-nonpayment-occurrence-v2", [
    logicalIntentId,
    ...(input.step.kind === "poolOperation" ? ["pool-alias"] : input.step.kind === "offer" ? ["offer-alias"] : input.step.kind === "clawback" ? ["clawback-alias"] : [
      input.step.path, String(input.step.declarationIndex),
    ]),
  ]);
  const effectiveOperationSource =
    input.built.operationSourceAccount ??
    ("operationSource" in request.request ? request.request.operationSource : undefined) ??
    input.built.sourceAccount;
  if (request.kind === "revokeSponsorship") {
    if (input.step.kind !== "sponsorshipRevocation") return adapterFail("UNSUPPORTED_OPERATION", "Invalid revocation step.");
    return { logicalIntentId, occurrenceId, payloadFingerprint: revocationFingerprint(input.network,
      input.step.revocation.alias, input.built.sourceAccount, request.request.target) };
  }
  if (request.kind === "sponsored") {
    if (input.step.sponsorship === undefined) return adapterFail("UNSUPPORTED_OPERATION", "Missing sponsorship declaration.");
    return { logicalIntentId, occurrenceId, payloadFingerprint: sponsorshipFingerprint(input.network, input.step.sponsorship.alias,
      input.built.sourceAccount, request.request.sponsoredAccount, request.request.operation) };
  }
  if (request.kind === "poolOperation") {
    if (input.step.kind !== "poolOperation" || effectiveOperationSource !== input.built.sourceAccount)
      return adapterFail("UNSUPPORTED_OPERATION", "Pool source must match the recorded account.");
    return { logicalIntentId, occurrenceId,
      payloadFingerprint: poolFingerprint(input.network, input.step.operation.alias, input.built.sourceAccount, request.request.operation) };
  }
  if (request.kind === "clawback") {
    if (input.step.kind !== "clawback" || effectiveOperationSource !== input.built.sourceAccount) {
      return adapterFail("UNSUPPORTED_OPERATION", "Clawback source must match the issuer.");
    }
    return { logicalIntentId, occurrenceId,
      payloadFingerprint: clawbackFingerprint(input.network, input.step.clawback.alias, input.built.sourceAccount, request.request) };
  }
  if (request.kind === "offer") {
    if (input.step.kind !== "offer" || effectiveOperationSource !== input.built.sourceAccount) {
      return adapterFail("UNSUPPORTED_OPERATION", "Offer source must match the recorded seller.");
    }
    const offer = request.request;
    return {
      logicalIntentId,
      occurrenceId,
      payloadFingerprint: fingerprintOfferTerms({
        network: input.network, alias: input.step.offer.alias, type: offer.kind,
        seller: input.built.sourceAccount, selling: offer.selling, buying: offer.buying,
        price: { numerator: String(offer.price.n), denominator: String(offer.price.d) },
        offerId: offer.kind === "createPassiveSellOffer" ? "0" : offer.offerId,
        amount: offer.kind === "manageBuyOffer" ? offer.buyAmount : offer.amount,
      }),
    };
  }
  const payloadFields: string[] = [
    input.network,
    request.kind,
    input.built.sourceAccount,
    effectiveOperationSource,
  ];
  switch (request.kind) {
    case "poolShareTrust":
      payloadFields.push(JSON.stringify(request.request.first), JSON.stringify(request.request.second),
        request.request.limit === undefined ? "9223372036854775807" : stroopNormalize(request.request.limit, true));
      break;
    case "createAccount":
      payloadFields.push(
        request.request.destination,
        stroopNormalize(request.request.startingBalance, false),
      );
      break;
    case "setOptionsConvergence": {
      // Fingerprint covers the desired options (stable across observed
      // states); the effective differential is observed-dependent but the
      // atomic transaction either lands whole or not at all.
      payloadFields.push(
        request.request.accountId,
        JSON.stringify(request.request.options),
      );
      break;
    }
    case "changeTrust":
      payloadFields.push(
        request.request.asset.code,
        request.request.asset.issuer,
        request.request.limit !== undefined
          ? stroopNormalize(request.request.limit, true)
          : "9223372036854775807",
      );
      break;
    case "deploySac":
      payloadFields.push(
        request.request.asset.type === "native"
          ? "native"
          : request.request.asset.code,
        ...(request.request.asset.type === "issued" ? [request.request.asset.issuer] : []),
      );
      break;
    case "manageData":
      payloadFields.push(request.request.name, request.request.valueBase64 ?? "");
      break;
    case "createClaimableBalance": {
      const dto = request.request;
      payloadFields.push(
        dto.asset.type === "native" ? "native" : `${dto.asset.code}:${dto.asset.issuer}`,
        stroopNormalize(dto.amount, false),
        ...dto.claimants.map(
          (claimant) => `${claimant.destination}:${JSON.stringify(claimant.predicate)}`,
        ),
      );
      break;
    }
    case "claimClaimableBalance":
      payloadFields.push(request.request.balanceIdHex);
      break;
    case "bumpSequence":
      payloadFields.push(request.request.bumpTo);
      break;
    case "pathPaymentStrictSend":
      payloadFields.push(
        request.request.sendAsset.type === "native"
          ? "native"
          : `${request.request.sendAsset.code}:${request.request.sendAsset.issuer}`,
        stroopNormalize(request.request.sendAmount, false),
        request.request.destination,
        request.request.destAsset.type === "native"
          ? "native"
          : `${request.request.destAsset.code}:${request.request.destAsset.issuer}`,
        stroopNormalize(request.request.destMin, false),
        ...(request.request.path ?? []).map((asset) =>
          asset.type === "native" ? "native" : `${asset.code}:${asset.issuer}`,
        ),
      );
      break;
    case "pathPaymentStrictReceive":
      payloadFields.push(
        request.request.sendAsset.type === "native"
          ? "native"
          : `${request.request.sendAsset.code}:${request.request.sendAsset.issuer}`,
        stroopNormalize(request.request.sendMax, false),
        request.request.destination,
        request.request.destAsset.type === "native"
          ? "native"
          : `${request.request.destAsset.code}:${request.request.destAsset.issuer}`,
        stroopNormalize(request.request.destAmount, false),
        ...(request.request.path ?? []).map((asset) =>
          asset.type === "native" ? "native" : `${asset.code}:${asset.issuer}`,
        ),
      );
      break;
    case "setTrustLineFlags":
      payloadFields.push(
        request.request.trustor,
        `${request.request.asset.code}:${request.request.asset.issuer}`,
        JSON.stringify(request.request.flags),
      );
      break;
  }
  return {
    logicalIntentId,
    occurrenceId,
    payloadFingerprint: sha256Hex("reseed-nonpayment-payload-v2", payloadFields),
  };
}

function differentialOpRequiresHigh(
  op: DifferentialSetOptionsOperation,
): boolean {
  return (
    op.signer !== undefined ||
    op.masterWeight !== undefined ||
    op.lowThreshold !== undefined ||
    op.medThreshold !== undefined ||
    op.highThreshold !== undefined
  );
}

/**
 * Minimal sufficient derived signer selection for a differential
 * `setOptions` convergence transaction (ADR-0010 D5). Candidates, in
 * deterministic order: the derived master key, then derived co-signers in
 * manifest declaration order. Signers are added only while the simulated
 * sequential state falls short of each operation's threshold, so the
 * envelope never carries surplus signatures (`txBadAuthExtra`). Fails
 * closed when derived weight cannot reach a required threshold.
 */
function selectConvergenceSigners(
  deps: ExecutorTransactionAdapterDeps,
  accountId: string,
  observed: DecodedAccountEntry,
  differential: readonly DifferentialSetOptionsOperation[],
): string[] {
  const derivedByAlias = new Map<string, string>();
  for (const account of deps.plan.manifest.accounts) {
    if (account.source === "derived") {
      const publicKey = deps.addresses.get(account.alias);
      if (publicKey !== undefined) {
        derivedByAlias.set(account.alias, publicKey);
      }
    }
  }
  const derivedKeys = new Set(derivedByAlias.values());
  // Deterministic candidate order (ADR-0010 D5 review fix): derived master
  // first, then every derived manifest account in declaration order. This
  // covers both signers the differential is about to add/update AND existing
  // observed ed25519 signers belonging to derived accounts that the desired
  // options do not redeclare — they remain eligible to authorize. Zero
  // simulated-weight candidates are skipped at selection time below, so
  // including the full derived universe cannot add surplus signatures.
  const candidates: string[] = [];
  if (derivedKeys.has(accountId)) {
    candidates.push(accountId);
  }
  for (const account of deps.plan.manifest.accounts) {
    if (account.source !== "derived") {
      continue;
    }
    const key = derivedByAlias.get(account.alias);
    if (key !== undefined && !candidates.includes(key)) {
      candidates.push(key);
    }
  }

  // Envelope signer selection must satisfy Stellar's exact-consumption
  // rule at EVERY operation stage: signatures are consumed in signer-hint
  // order against the state left by previous ops, and any matched signature
  // beyond the crossing point fails the transaction (txBadAuthExtra). A
  // greedy accumulate-until-threshold set can therefore be invalid mid-
  // transaction (e.g. a signer added in stage 1 whose signature is surplus
  // at a later threshold-0 stage). Search for the smallest candidate subset
  // (candidate order = master, then declaration order) satisfying the
  // per-stage consumption condition under sequential simulation; fail
  // closed when none exists.
  const weightInState = (key: string, state: SimulatedAccountEntryState): number => {
    if (key === accountId) {
      return state.thresholds.masterWeight;
    }
    return (
      state.signers.find((signer) => signer.type === "ed25519" && signer.key === key)
        ?.weight ?? 0
    );
  };
  const compareByHint = compareSignerHints;
  const matchesStage = (
    subset: readonly string[],
    required: number,
    state: SimulatedAccountEntryState,
  ): boolean => {
    const matched = subset
      .map((key) => ({ key, weight: weightInState(key, state) }))
      .filter((entry) => entry.weight > 0)
      .sort((a, b) => compareByHint(a.key, b.key));
    if (matched.length === 0) {
      return required === 0;
    }
    const total = matched.reduce((sum, entry) => sum + entry.weight, 0);
    if (total < required) {
      return false;
    }
    if (required === 0) {
      return matched.length <= 1;
    }
    const beforeLast = total - (matched[matched.length - 1]?.weight ?? 0);
    return beforeLast < required;
  };
  const satisfiesAllStages = (subset: readonly string[]): boolean => {
    const state: SimulatedAccountEntryState = {
      thresholds: { ...observed.thresholds },
      signers: observed.signers.map((signer) => ({ ...signer })),
    };
    // The envelope must carry at least one positive-weight signature from
    // the source account's signers at the initial state (a zero-weight
    // master key alone never authorizes, even at threshold 0).
    if (!subset.some((key) => weightInState(key, state) > 0)) {
      return false;
    }
    if (!matchesStage(subset, state.thresholds.low, state)) {
      return false;
    }
    for (const op of differential) {
      const required = differentialOpRequiresHigh(op)
        ? state.thresholds.high
        : state.thresholds.medium;
      if (!matchesStage(subset, required, state)) {
        return false;
      }
      applySetOptionsPayload(state, op);
    }
    return true;
  };

  const insufficient = (): never =>
    adapterFail(
      "SIGNING_FAILED",
      "Insufficient derived signer weight to authorize SetOptions convergence.",
    );

  if (candidates.length <= 12) {
    for (let size = 1; size <= candidates.length; size++) {
      for (const subset of combinations(candidates, size)) {
        if (satisfiesAllStages(subset)) {
          return [...subset];
        }
      }
    }
    return insufficient();
  }
  // Large derived-account universes: greedy accumulation in candidate order
  // (skipping zero-weight candidates), verified against every stage;
  // fail closed when the greedy set does not satisfy exact consumption.
  const greedy: string[] = [];
  {
    const state: SimulatedAccountEntryState = {
      thresholds: { ...observed.thresholds },
      signers: observed.signers.map((signer) => ({ ...signer })),
    };
    const greedyWeight = (): number =>
      greedy.reduce((total, key) => total + weightInState(key, state), 0);
    const ensure = (required: number) => {
      while (greedyWeight() <= 0 || greedyWeight() < required) {
        const next = candidates.find(
          (candidate) => !greedy.includes(candidate) && weightInState(candidate, state) > 0,
        );
        if (next === undefined) {
          return insufficient();
        }
        greedy.push(next);
      }
    };
    ensure(state.thresholds.low);
    for (const op of differential) {
      ensure(
        differentialOpRequiresHigh(op) ? state.thresholds.high : state.thresholds.medium,
      );
      applySetOptionsPayload(state, op);
    }
  }
  if (!satisfiesAllStages(greedy)) {
    return insufficient();
  }
  return greedy;
}

function combinations(
  items: readonly string[],
  size: number,
): readonly (readonly string[])[] {
  const result: string[][] = [];
  const indices = Array.from({ length: size }, (_, i) => i);
  for (;;) {
    result.push(indices.map((i) => items[i] as string));
    let pivot = size - 1;
    while (pivot >= 0 && indices[pivot] === items.length - size + pivot) {
      pivot -= 1;
    }
    if (pivot < 0) {
      return result;
    }
    indices[pivot] = (indices[pivot] as number) + 1;
    for (let j = pivot + 1; j < size; j++) {
      indices[j] = (indices[j - 1] as number) + 1;
    }
  }
}

/**
 * Stellar signer hint for an ed25519 public key: the last four bytes of the
 * decoded key. Falls back to the key's character codes for non-StrKey input
 * (defensive; validated account keys always decode).
 */
export function signerHintBytes(key: string): readonly number[] {
  const bytes = decodeStrKeyBytes(key);
  return bytes === undefined
    ? Array.from(key).map((ch) => ch.charCodeAt(0))
    : bytes.slice(29, 33);
}

/**
 * Signer-hint ordering matching Stellar's decorated-signature consumption
 * order: numeric byte-by-byte comparison of the four hint bytes (NOT
 * lexicographic comparison of decimal-string renderings, whose digit-count
 * differences reorder values such as 9 vs 10), with the full key as a
 * deterministic tie-break.
 */
export function compareSignerHints(a: string, b: string): number {
  const ha = signerHintBytes(a);
  const hb = signerHintBytes(b);
  const len = Math.min(ha.length, hb.length);
  for (let i = 0; i < len; i++) {
    const diff = (ha[i] ?? 0) - (hb[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  if (ha.length !== hb.length) {
    return ha.length - hb.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function decodeStrKeyBytes(strKey: string): number[] | undefined {
  if (!/^[A-Z2-7]{56}$/.test(strKey)) {
    return undefined;
  }
  const bytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  for (let i = 0; i < strKey.length; i++) {
    const val = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(strKey.charAt(i));
    if (val < 0) {
      return undefined;
    }
    bitBuffer = (bitBuffer << 5) | val;
    bitCount += 5;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((bitBuffer >>> bitCount) & 0xff);
    }
  }
  return bytes.length === 35 ? bytes : undefined;
}

// Keep the preparation snapshot private and independent of the RPC object's
// lifetime. Only sequence and SetOptions fields govern this comparison.
function setOptionsState(entry: DecodedAccountEntry) {
  return {
    accountId: entry.accountId,
    sequence: entry.sequence,
    thresholds: { ...entry.thresholds },
    signers: entry.signers.map((signer) => ({ ...signer })),
    flags: entry.flags,
    homeDomain: entry.homeDomain,
    inflationDest: entry.inflationDest,
  };
}

interface PreparedSetOptions {
  readonly state: ReturnType<typeof setOptionsState>;
  readonly operations: readonly DifferentialSetOptionsOperation[];
}

async function buildSetOptionsConvergence(
  request: Extract<ExecutionRequest, { readonly kind: "setOptionsConvergence" }>,
  deps: ExecutorTransactionAdapterDeps,
): Promise<{
  readonly built: UnsignedTransactionResult;
  readonly setOptions: PreparedSetOptions;
  readonly signerPublicKeys: readonly string[];
}> {
  const { accountId, options } = request.request;
  const rpcClient = deps.rpcClient;
  if (rpcClient === undefined) {
    adapterFail(
      "BUILD_FAILED",
      "Observed account entry unavailable for SetOptions convergence.",
    );
  }
  let entry: DecodedAccountEntry | null;
  try {
    entry = await rpcClient.getAccountEntry(accountId);
  } catch (error) {
    adapterFail("BUILD_FAILED", "Failed to fetch observed account entry for SetOptions convergence.", {
      causeCode: stellarCauseCode(error),
    });
  }
  if (entry === null || entry.accountId !== accountId) {
    adapterFail(
      "BUILD_FAILED",
      "Observed account entry unavailable for SetOptions convergence.",
    );
  }
  const source = request.request.sourceAccount;
  if (source.accountId !== accountId || (source.kind === "snapshot" && source.sequence !== entry.sequence)) {
    adapterFail("BUILD_FAILED", "SetOptions source or sequence differs from the observed account.");
  }
  const checked = checkedSetOptionsDifferential(
    entry, options, deps.addresses, deps.plan, deps.reconciledSteps, request.stepId,
  );
  if ("reason" in checked) adapterFail("BUILD_FAILED", checked.reason, { accountId });
  const { operations } = checked;
  const state = setOptionsState(entry);
  const signerPublicKeys = selectConvergenceSigners(deps, accountId, entry, operations);
  let built: UnsignedTransactionResult;
  try {
    built = adaptMultiOperationResult(
      await buildClassicOperationsTransaction({
        network: deps.network,
        sourceAccount: { kind: "snapshot", accountId, sequence: state.sequence },
        operations: differentialSetOptionsToClassicInputs(operations),
        ...(request.request.feeStroops !== undefined
          ? { feeStroops: request.request.feeStroops }
          : {}),
        ...(request.request.timeoutSeconds !== undefined
          ? { timeoutSeconds: request.request.timeoutSeconds }
          : {}),
      }),
    );
  } catch (error) {
    adapterFail("BUILD_FAILED", "Transaction build failed.", {
      causeCode: stellarCauseCode(error),
    });
  }
  return { built, setOptions: { state, operations }, signerPublicKeys };
}

async function buildMappedRequest(
  request: ExecutionRequest,
): Promise<UnsignedTransactionResult> {
  switch (request.kind) {
    case "poolOperation":
      return buildPoolOperationTransaction(request.request);
    case "poolShareTrust":
      return buildPoolShareTrustTransaction(request.request);
    case "createAccount":
      return buildCreateAccountTransaction(request.request);
    case "setOptionsConvergence":
      // Defense in depth: prepare() builds convergence requests through the
      // observed-entry differential path, never this generic switch.
      return adapterFail(
        "UNSUPPORTED_OPERATION",
        "SetOptions convergence must be built via the differential prepare path.",
      );
    case "changeTrust":
      return buildChangeTrustTransaction(request.request);
    case "payment":
      return buildPaymentTransaction(request.request);
    case "manageData":
      return buildManageDataTransaction(request.request);
    case "createClaimableBalance":
      return buildCreateClaimableBalanceTransaction(request.request);
    case "claimClaimableBalance":
      return buildClaimClaimableBalanceTransaction(request.request);
    case "bumpSequence":
      return buildBumpSequenceTransaction(request.request);
    case "pathPaymentStrictSend":
      return buildPathPaymentStrictSendTransaction(request.request);
    case "pathPaymentStrictReceive":
      return buildPathPaymentStrictReceiveTransaction(request.request);
    case "revokeSponsorship":
      return buildRevokeSponsorshipTransaction(request.request);
    case "sponsored": {
      const multi = await buildSponsoredTransaction(request.request);
      return { ...adaptMultiOperationResult(multi), operationSourceAccount: request.request.sponsoredAccount };
    }
    case "clawback":
      return buildClawbackTransaction(request.request);
    case "offer":
      return buildOfferTransaction(request.request);
    case "setTrustLineFlags":
      return buildSetTrustlineFlagsTransaction(request.request);
    case "deploySac":
      // Defense in depth: prepare() rejects deploySac before building.
      adapterFail(
        "UNSUPPORTED_OPERATION",
        "SAC deployment preparation is not supported by this adapter.",
      );
  }
}

/**
 * Deterministic structural equality over plain execution-plan DTO data
 * (primitives, arrays, and string-keyed objects). Object key order is
 * ignored; array order is significant. Used only as a fallback when object
 * identity does not hold.
 */
function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => isDeepEqual(value, b[index]))
    );
  }
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  return aKeys.every(
    (key, index) => key === bKeys[index] && isDeepEqual(aRecord[key], bRecord[key]),
  );
}

/**
 * A reconciled step is canonical only if it is the plan's own step object
 * (the planner builds `stepById` from the same objects the reconciler
 * references, so identity normally holds) or a structurally identical copy.
 * A same-ID substituted step never matches.
 */
function isCanonicalPlanStep(
  step: ExecutionPlanStep,
  canonical: ExecutionPlanStep,
): boolean {
  return step === canonical || isDeepEqual(step, canonical);
}

export function createExecutorTransactionPortAdapter(
  deps: ExecutorTransactionAdapterDeps,
): ExecutorTransactionPortAdapter {
  try {
    assertSupportedNetworkName(deps.network);
    assertNotMainnetPassphrase(getExpectedPassphrase(deps.network));
  } catch {
    adapterFail("INVALID_INPUT", "Adapter network is not supported.");
  }
  if (deps.plan.network !== deps.network) {
    adapterFail("INVALID_INPUT", "Adapter network does not match plan network.");
  }
  if (deps.rpcClient !== undefined && deps.rpcClient.config.name !== deps.network) {
    adapterFail("INVALID_INPUT", "RPC client network does not match the adapter network.");
  }
  const reconciledById = new Map<string, ReconciledPlanStep>();
  for (const reconciled of deps.reconciledSteps) {
    if (reconciledById.has(reconciled.step.id)) {
      adapterFail(
        "INVALID_INPUT",
        "Adapter reconciled view contains a duplicate step.",
      );
    }
    const canonicalStep = deps.plan.stepById[reconciled.step.id];
    if (canonicalStep === undefined || !isCanonicalPlanStep(reconciled.step, canonicalStep)) {
      adapterFail(
        "INVALID_INPUT",
        "Adapter reconciled view contains a step that does not match the canonical plan step.",
      );
    }
    reconciledById.set(reconciled.step.id, reconciled);
  }

  // prepare()/prepareRequests() resolve steps by id only; mapping always
  // uses the construction-bound reconciled (canonical) step, so a forged
  // step object passed by the caller cannot alter the mapped payload.
  function lookupReconciled(step: ExecutionPlanStep): ReconciledPlanStep {
    const reconciled = reconciledById.get(step.id);
    if (reconciled === undefined) {
      adapterFail(
        "STEP_NOT_FOUND",
        "No reconciled step is available for the requested step.",
      );
    }
    return reconciled;
  }

  function prepareRequestsSync(
    input: {
      readonly steps: readonly ExecutionPlanStep[];
      readonly allowPayments: boolean;
    },
    sequenceOverrides?: ReadonlyMap<string, string>,
  ): readonly ExecutionRequest[] {
    if (input.steps.length === 0) {
      adapterFail("INVALID_INPUT", "No steps were supplied for preparation.");
    }
    const seenStepIds = new Set<string>();
    const reconciledSteps: ReconciledPlanStep[] = [];
    for (const step of input.steps) {
      if (seenStepIds.has(step.id)) {
        adapterFail("INVALID_INPUT", "Duplicate step supplied for preparation.");
      }
      seenStepIds.add(step.id);
      reconciledSteps.push(lookupReconciled(step));
    }

    const mergedSequences =
      sequenceOverrides !== undefined && sequenceOverrides.size > 0
        ? new Map([...(deps.sourceAccountSequences ?? []), ...sequenceOverrides])
        : deps.sourceAccountSequences;
    const context: ExecutionRequestMappingContext = {
      network: deps.network,
      plan: deps.plan,
      addresses: deps.addresses,
      ...(mergedSequences !== undefined
        ? { sourceAccountSequences: mergedSequences }
        : {}),
      ...(deps.rpcSourceAccountProvider !== undefined
        ? { rpcSourceAccountProvider: deps.rpcSourceAccountProvider }
        : {}),
      allowPayments: input.allowPayments,
      ...(deps.sponsorshipRevocationEvidence !== undefined ? {
        authorizedSponsorshipRevocations: deps.sponsorshipRevocationEvidence.authorizedSponsorshipRevocations } : {}),
      ...(deps.authorizedSponsorshipSteps !== undefined ? { authorizedSponsorshipSteps: deps.authorizedSponsorshipSteps } : {}),
      ...(deps.poolEvidence !== undefined ? { authorizedPoolSteps: deps.poolEvidence.authorizedPoolSteps } : {}),
      ...(deps.clawbackEvidence !== undefined ? { authorizedClawbackSteps: deps.clawbackEvidence.authorizedClawbackSteps } : {}),
      ...(deps.offerEvidence !== undefined ? {
        authorizedOfferCreates: deps.offerEvidence.authorizedOfferCreates,
        verifiedOfferResults: deps.offerEvidence.verifiedOfferTargets,
      } : {}),
      ...(deps.paymentIdentities !== undefined
        ? { paymentIdentities: deps.paymentIdentities }
        : {}),
      ...(deps.fallbackSacSourceAlias !== undefined
        ? { fallbackSacSourceAlias: deps.fallbackSacSourceAlias }
        : {}),
      ...(deps.predictedClaimableBalanceIds !== undefined
        ? { predictedClaimableBalanceIds: deps.predictedClaimableBalanceIds }
        : {}),
      ...(deps.feeStroops !== undefined ? { feeStroops: deps.feeStroops } : {}),
      ...(deps.timeoutSeconds !== undefined ? { timeoutSeconds: deps.timeoutSeconds } : {}),
    };
    const result = mapExecutionStepsToRequests(reconciledSteps, context);
    if (!result.ok) {
      const first = result.errors[0];
      adapterFail(
        "MAPPING_FAILED",
        first !== undefined
          ? first.message
          : "Execution request mapping failed.",
        { mappingErrors: result.errors },
      );
    }
    return result.requests;
  }

  // Mapping is synchronous and pure; the promise signature matches the port.
  function prepareRequests(input: {
    readonly steps: readonly ExecutionPlanStep[];
    readonly allowPayments: boolean;
  }): Promise<readonly ExecutionRequest[]> {
    try {
      return Promise.resolve(prepareRequestsSync(input));
    } catch (error) {
      return Promise.reject(
        error instanceof Error
          ? error
          : new ExecutorTransactionAdapterError(
              "MAPPING_FAILED",
              "Execution request mapping failed.",
            ),
      );
    }
  }

  // Signed XDR lives only here, keyed by the exact prepared object returned
  // to the caller. It is never exported, logged, or serialized, and a copied
  // or forged metadata object cannot retrieve it. Submission (below) reads
  // it exclusively through this exact-object identity — never by txHash or
  // preparedTransactionId.
  interface SignedTransactionRecordInternal {
    readonly signedTransactionXdr: string;
    readonly txHash: string;
    readonly sourceAccount: string;
    readonly transactionSequence: string;
    readonly operationTypes: readonly string[];
    readonly timeoutSeconds?: number;
    readonly operationSourceAccount?: string;
    readonly signerPublicKeys: readonly string[];
    readonly setOptions?: PreparedSetOptions;
    readonly identity: NonPaymentAttemptIdentity;
    readonly paymentDetails?: PaymentEvidenceDetails;
    /**
     * Builder-predicted BalanceID for `createClaimableBalance` preparations
     * (ADR-0009 D3/D5). Persisted with intent and checked during observation.
     */
    readonly predictedBalanceIdHex?: string;
    /** True for path payments: value-moving, opt-in gated at submission. */
    readonly pathPayment?: true;
    readonly offer?: { readonly targetId?: string };
    readonly clawback?: ClawbackOperationInput;
    readonly sponsorship?: Extract<ExecutionRequest, { kind: "sponsored" }>["request"];
    readonly revocation?: Extract<ExecutionRequest, { kind: "revokeSponsorship" }>["request"];
    readonly poolOperation?: PoolOperationInput;
  }
  const signedTransactionByPrepared = new WeakMap<
    ExecutorPreparedTransaction,
    SignedTransactionRecordInternal
  >();
  // Lowercased-txHash → record lookup used only by observe() for the
  // claimable predicted/result BalanceID cross-check (never for submission,
  // which still requires the exact prepared-object identity above).
  const signedTransactionByTxHash = new Map<string, SignedTransactionRecordInternal>();
  const inFlightReservations = new Set<ExecutorPreparedTransaction>();
  const attemptedPrepared = new Set<ExecutorPreparedTransaction>();
  // Per-source preparation reservations, token-owned so a stale owner's
  // cleanup can never release a newer reservation. An entry without
  // `prepared` is an in-flight reservation; with `prepared` it is the
  // pending (non-terminal) prepared transaction for that source.
  const sourceReservations = new Map<
    string,
    { readonly token: object; readonly prepared?: ExecutorPreparedTransaction }
  >();
  const sequenceOverrides = new Map<string, string>();

  function nowIso(): string {
    return deps.now !== undefined ? deps.now() : new Date().toISOString();
  }

  function stageForOutcome(
    outcome: ExecutorSubmissionOutcome["outcome"],
  ): TransactionAttemptEvidence["stage"] {
    switch (outcome) {
      case "success":
        return "success";
      case "failed":
        return "terminal_failure";
      case "pending":
        return "pending";
      case "unknown":
        return "ambiguous";
    }
  }

  function mapSendOutcome(
    result: TransactionExecutionResult,
    prepared: ExecutorPreparedTransaction,
  ): ExecutorSubmissionOutcome {
    return Object.freeze({
      txHash: prepared.txHash,
      outcome: result.outcome,
      ...(result.sendStatus !== undefined ? { sendStatus: result.sendStatus } : {}),
      ...(result.getStatus !== undefined ? { getStatus: result.getStatus } : {}),
      ...(result.resultCode !== undefined ? { resultCode: result.resultCode } : {}),
      ...(hasChangeTrustReserveFailure(result) ? { failureHint: "changeTrustLowReserve" as const } : {}),
      ...(result.ledger !== undefined ? { ledger: result.ledger } : {}),
      ...(result.latestLedger !== undefined ? { latestLedger: result.latestLedger } : {}),
      pollAttempts: result.pollAttempts,
    });
  }

  function hasChangeTrustReserveFailure(result: TransactionExecutionResult | TransactionObservationResult): boolean {
    return result.outcome === "failed" && !result.ambiguous && result.resultCode === "txFailed" &&
      result.resultXdr !== undefined && isChangeTrustLowReserveResult(result.resultXdr);
  }

  function outcomeFromAttempt(attempt: TransactionAttemptEvidence): ExecutorSubmissionOutcome {
    return Object.freeze({
      txHash: attempt.txHash,
      outcome:
        attempt.outcome ??
        (attempt.stage === "success"
          ? "success"
          : attempt.stage === "terminal_failure"
            ? "failed"
            : attempt.stage === "pending"
              ? "pending"
              : "unknown"),
      ...(attempt.sendStatus !== undefined ? { sendStatus: attempt.sendStatus } : {}),
      ...(attempt.getStatus !== undefined ? { getStatus: attempt.getStatus } : {}),
      ...(attempt.resultCode !== undefined ? { resultCode: attempt.resultCode } : {}),
      ...(attempt.ledger !== undefined ? { ledger: attempt.ledger } : {}),
      ...(attempt.latestLedger !== undefined ? { latestLedger: attempt.latestLedger } : {}),
      pollAttempts: attempt.pollAttempts,
    });
  }

  function resolveRequiredSigners(
    requiredPublicKeys: readonly string[],
  ): TransactionSignerInput[] {
    const signers: TransactionSignerInput[] = [];
    for (const publicKey of requiredPublicKeys) {
      const account = deps.plan.manifest.accounts.find(
        (candidate) => deps.addresses.get(candidate.alias) === publicKey,
      );
      if (account === undefined) {
        adapterFail("SIGNING_FAILED", "Required signer could not be established.");
      }
      if (account.source === "external") {
        // Let the stellar signing boundary produce its typed
        // external-signer rejection; secrets are never derived here.
        signers.push({ kind: "external", publicKey, alias: account.alias });
        continue;
      }
      const rootSeed = deps.rootSeed;
      if (rootSeed === undefined) {
        adapterFail("SIGNING_FAILED", "Signing material is unavailable.");
      }
      let derivedPublicKey: string;
      try {
        derivedPublicKey = deriveAccountPublicKey({
          rootSeed,
          network: deps.network,
          alias: account.alias,
        }).publicKey;
      } catch (error) {
        adapterFail("SIGNING_FAILED", "Transaction signing failed.", {
          causeCode: stellarCauseCode(error),
        });
      }
      if (derivedPublicKey !== publicKey) {
        adapterFail("SIGNING_FAILED", "Required signer could not be established.");
      }
      signers.push({ kind: "derived", alias: account.alias, rootSeed, network: deps.network });
    }
    return signers;
  }

  function requireLifecycleDeps(): {
    readonly evidenceStore: ExecutorEvidenceStore;
    readonly rpcClient: NonNullable<ExecutorTransactionAdapterDeps["rpcClient"]>;
  } {
    if (deps.evidenceStore === undefined || deps.rpcClient === undefined) {
      adapterFail(
        "INVALID_INPUT",
        "Evidence store and RPC client are required for submission and observation.",
      );
    }
    return { evidenceStore: deps.evidenceStore, rpcClient: deps.rpcClient };
  }

  async function assertLiveNetwork(
    rpcClient: NonNullable<ExecutorTransactionAdapterDeps["rpcClient"]>,
  ): Promise<void> {
    let info;
    try {
      info = await rpcClient.getNetwork();
    } catch (error) {
      adapterFail("INVALID_INPUT", "RPC network verification failed.", {
        causeCode: stellarCauseCode(error),
      });
    }
    if (info.network !== deps.network || info.passphrase !== getExpectedPassphrase(deps.network)) {
      adapterFail("INVALID_INPUT", "RPC network does not match the requested network.");
    }
  }

  async function evaluateAuthorization(
    record: SignedTransactionRecordInternal,
    rpcClient: NonNullable<ExecutorTransactionAdapterDeps["rpcClient"]>,
  ): Promise<void> {
    const requiredAccountIds = collectRequiredSignerPublicKeys(
      record,
      record.operationSourceAccount,
    );
    const entriesByAccountId = new Map<string, Awaited<ReturnType<typeof rpcClient.getAccountEntry>>>();
    for (const accountId of requiredAccountIds) {
      let entry: Awaited<ReturnType<typeof rpcClient.getAccountEntry>>;
      try {
        entry = await rpcClient.getAccountEntry(accountId);
      } catch (error) {
        adapterFail(
          "SUBMISSION_BLOCKED",
          "Ledger authorization could not be established.",
          { causeCode: stellarCauseCode(error) },
        );
      }
      if (entry === null && record.sponsorship?.operation.kind === "createAccount" &&
          accountId === record.sponsorship.sponsoredAccount) {
        // A newly created account has the protocol default master signer.
        entry = { type: "account", accountId, balanceStroops: "0", sequence: "0", numSubEntries: 0,
          inflationDest: null, flags: 0, homeDomain: "", thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
          signers: [] };
      }
      entriesByAccountId.set(accountId, entry);
    }
    const sponsorship = record.sponsorship;
    const sponsoredOperation = sponsorship?.operation;
    const prepared = record.setOptions;
    const decision = evaluateLedgerAuthorization({
      transactionSourceAccountId: record.sourceAccount,
      operations:
        prepared?.operations.map((op) => ({
          operationType: "setOptions",
          sourceAccountId: prepared.state.accountId,
          requiresHighThreshold: differentialOpRequiresHigh(op),
          setOptions: op,
        })) ??
        (sponsorship !== undefined && sponsoredOperation !== undefined ? [
          { operationType: "beginSponsoringFutureReserves", sourceAccountId: record.sourceAccount },
          { operationType: sponsoredOperation.kind,
            sourceAccountId: sponsoredOperation.kind === "createAccount" ? record.sourceAccount : sponsorship.sponsoredAccount,
            ...(sponsoredOperation.kind === "setOptions" ? { requiresHighThreshold: true } : {}) },
          { operationType: "endSponsoringFutureReserves", sourceAccountId: sponsorship.sponsoredAccount },
        ] : [
          {
            operationType: record.operationTypes[0] ?? "",
            sourceAccountId: record.operationSourceAccount ?? record.sourceAccount,
          },
        ]),
      entriesByAccountId,
      signerPublicKeys: record.signerPublicKeys,
    });
    if (!decision.authorized) {
      adapterFail("SUBMISSION_BLOCKED", "Ledger authorization is insufficient.", {
        authorizationReason: decision.reason,
        accountId: decision.accountId,
      });
    }
    if (prepared !== undefined) {
      // Reuse the authorization read before the evidence lock. Project the
      // exact signed changes, never a new differential for a different hash.
      // https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
      const accountId = prepared.state.accountId;
      const entry = entriesByAccountId.get(accountId);
      if (entry === undefined || entry === null || entry.accountId !== accountId || accountId !== record.sourceAccount) {
        adapterFail("SUBMISSION_BLOCKED", "SetOptions source account unavailable.", { accountId });
      }
      const safety = assessSetOptionsSafety(entry, prepared.operations);
      if (!safety.safe) {
        adapterFail("SUBMISSION_BLOCKED", safety.reason, {
          authorizationReason: safety.code, accountId,
        });
      }
      if (!isDeepStrictEqual(setOptionsState(entry), prepared.state)) {
        adapterFail("SUBMISSION_BLOCKED", "Account options or sequence changed after signing. Reconcile again.", {
          accountId,
        });
      }
    }
  }

  async function refreshSequenceAfterTerminal(
    attempt: TransactionAttemptEvidence,
  ): Promise<void> {
    const rpcClient = deps.rpcClient;
    if (rpcClient === undefined) {
      adapterFail(
        "SEQUENCE_CONFLICT",
        "Source sequence could not be refreshed after terminal observation.",
      );
    }
    let entry: Awaited<ReturnType<typeof rpcClient.getAccountEntry>>;
    try {
      entry = await rpcClient.getAccountEntry(attempt.sourceAccount);
    } catch (error) {
      adapterFail(
        "SEQUENCE_CONFLICT",
        "Source sequence could not be refreshed after terminal observation.",
        { causeCode: stellarCauseCode(error) },
      );
    }
    if (
      entry === null ||
      entry.accountId !== attempt.sourceAccount ||
      !/^\d+$/.test(entry.sequence)
    ) {
      adapterFail(
        "SEQUENCE_CONFLICT",
        "Source sequence could not be refreshed after terminal observation.",
      );
    }
    sequenceOverrides.set(attempt.sourceAccount, entry.sequence);
    const reservation = sourceReservations.get(attempt.sourceAccount);
    if (
      reservation?.prepared !== undefined &&
      reservation.prepared.txHash.toLowerCase() === attempt.txHash.toLowerCase()
    ) {
      sourceReservations.delete(attempt.sourceAccount);
    }
  }

  const port: ExecutorTransactionPort = {
    async prepare(input: {
      readonly step: ExecutionPlanStep;
      readonly allowPayments: boolean;
    }): Promise<ExecutorPreparedTransaction> {
      // Full mapping/validation first (opt-in, identity, status/action,
      // addressing, sequencing), so authorization failures surface typed
      // mapping errors rather than generic build/signing errors.
      const reconciled = lookupReconciled(input.step);
      const canonicalStep = reconciled.step;
      const requests = prepareRequestsSync(
        { steps: [input.step], allowPayments: input.allowPayments },
        sequenceOverrides,
      );
      if (requests.length !== 1) {
        adapterFail(
          "MULTI_REQUEST_STEP",
          "Step maps to multiple transactions and cannot be represented as a single prepared transaction.",
        );
      }
      const request = requests[0] as ExecutionRequest;
      if (request.kind === "deploySac") {
        adapterFail(
          "UNSUPPORTED_OPERATION",
          "SAC deployment preparation is not supported by this adapter.",
        );
      }
      const sourceAccountId = request.request.sourceAccount.accountId;
      if (
        request.kind === "setOptionsConvergence" &&
        reconciled.resolvedTargetAddress !== undefined &&
        reconciled.resolvedTargetAddress !== sourceAccountId
      ) {
        adapterFail("BUILD_FAILED", "SetOptions source does not match the reconciled account.");
      }
      if (sourceReservations.has(sourceAccountId)) {
        adapterFail(
          "SEQUENCE_CONFLICT",
          "A previous transaction for this source account has not reached a terminal state.",
        );
      }
      // Atomic in-process reservation: mapping above is synchronous and no
      // await has occurred yet on this path, so a concurrent preparation
      // for the same source observes this entry and fails before building
      // or signing. The token ownership guards every later release/conversion.
      const reservationToken: object = {};
      sourceReservations.set(sourceAccountId, { token: reservationToken });
      try {
      let built: UnsignedTransactionResult;
      let setOptions: PreparedSetOptions | undefined;
      let signerPublicKeysOverride: readonly string[] | undefined;
      if (request.kind === "setOptionsConvergence") {
        const convergence = await buildSetOptionsConvergence(request, deps);
        built = convergence.built;
        setOptions = convergence.setOptions;
        signerPublicKeysOverride = convergence.signerPublicKeys;
      } else {
        try {
          built = await buildMappedRequest(request);
        } catch (error) {
          adapterFail("BUILD_FAILED", "Transaction build failed.", {
            causeCode: stellarCauseCode(error),
          });
        }
      }

      const requiredPublicKeys =
        signerPublicKeysOverride ??
        collectRequiredSignerPublicKeys(built, "operationSource" in request.request ? request.request.operationSource : undefined);
      const signers = resolveRequiredSigners(requiredPublicKeys);

      let signed;
      try {
        signed = signTransactionInMemory({
          network: deps.network,
          transactionXdr: built.transactionXdr,
          signers,
          allowPayments: input.allowPayments,
        });
      } catch (error) {
        adapterFail("SIGNING_FAILED", "Transaction signing failed.", {
          causeCode: stellarCauseCode(error),
        });
      }
      if (!requiredPublicKeys.every((publicKey) => signed.signerPublicKeys.includes(publicKey))) {
        adapterFail("SIGNING_FAILED", "Required signer could not be established.");
      }

      const prepared: ExecutorPreparedTransaction = Object.freeze({
        preparedTransactionId: `prepared:${signed.txHash}`,
        stepId: request.stepId,
        actionKind: request.actionKind,
        txHash: signed.txHash,
        sourceAccount: signed.sourceAccount,
        transactionSequence: signed.transactionSequence,
        operationTypes: Object.freeze([...signed.operationTypes]),
        timeoutSeconds: built.timeoutSeconds,
        ...(request.kind === "payment" ? { paymentIdentity: request.paymentIdentity } : {}),
      });
      const identity = deriveNonPaymentAttemptIdentity({
        network: deps.network,
        step: canonicalStep,
        request,
        built,
      });
      const paymentDetails: PaymentEvidenceDetails | undefined =
        request.kind === "payment"
          ? {
              fromAccount: built.sourceAccount,
              toAccount: request.request.destination,
              asset:
                request.request.asset.type === "native"
                  ? { kind: "native" as const }
                  : {
                      kind: "issued" as const,
                      code: request.request.asset.code,
                      issuer: request.request.asset.issuer,
                    },
              amountStroops: normalizePaymentAmountToStroops(request.request.amount),
            }
          : undefined;
      const predictedBalanceIdHex =
        request.kind === "sponsored" && request.request.operation.kind === "createClaimableBalance" &&
        "predictedClaimableBalanceIds" in built && Array.isArray(built.predictedClaimableBalanceIds)
          ? (built.predictedClaimableBalanceIds[1] as string | null | undefined) ?? undefined
          : request.kind === "createClaimableBalance" &&
        built.operationType === "createClaimableBalance" &&
        "predictedBalanceIdHex" in built &&
        typeof built.predictedBalanceIdHex === "string"
          ? built.predictedBalanceIdHex
          : undefined;
      const signedRecord: SignedTransactionRecordInternal = {
        signedTransactionXdr: signed.transactionXdr,
        txHash: signed.txHash,
        sourceAccount: signed.sourceAccount,
        transactionSequence: signed.transactionSequence,
        operationTypes: Object.freeze([...signed.operationTypes]),
        timeoutSeconds: built.timeoutSeconds,
        ...(built.operationSourceAccount !== undefined
          ? { operationSourceAccount: built.operationSourceAccount }
          : {}),
        signerPublicKeys: Object.freeze([...signed.signerPublicKeys]),
        ...(setOptions !== undefined ? { setOptions } : {}),
        identity,
        ...(paymentDetails !== undefined ? { paymentDetails } : {}),
        ...(predictedBalanceIdHex !== undefined ? { predictedBalanceIdHex } : {}),
        ...(request.kind === "pathPaymentStrictSend" ||
        request.kind === "pathPaymentStrictReceive"
          ? { pathPayment: true as const }
          : {}),
        ...(request.kind === "clawback" ? { clawback: request.request } : {}),
        ...(request.kind === "sponsored" ? { sponsorship: request.request } : {}),
        ...(request.kind === "revokeSponsorship" ? { revocation: request.request } : {}),
        ...(request.kind === "poolOperation" ? { poolOperation: request.request.operation } : {}),
        ...(request.kind === "offer" ? { offer: {
          ...(request.request.kind !== "createPassiveSellOffer" && request.request.offerId !== "0"
            ? { targetId: request.request.offerId } : {}),
        } } : {}),
      };
      signedTransactionByPrepared.set(prepared, signedRecord);
      signedTransactionByTxHash.set(signed.txHash.toLowerCase(), signedRecord);
      // Convert the preparation reservation into the pending prepared
      // reservation, only if this attempt still owns the token.
      if (sourceReservations.get(sourceAccountId)?.token === reservationToken) {
        sourceReservations.set(sourceAccountId, { token: reservationToken, prepared });
      }
      return prepared;
      } catch (error) {
        const current = sourceReservations.get(sourceAccountId);
        if (current?.token === reservationToken && current.prepared === undefined) {
          sourceReservations.delete(sourceAccountId);
        }
        throw error;
      }
    },
    async submit(input: {
      readonly prepared: ExecutorPreparedTransaction;
      readonly allowPayments: boolean;
    }): Promise<ExecutorSubmissionOutcome> {
      const { evidenceStore, rpcClient } = requireLifecycleDeps();
      const record = signedTransactionByPrepared.get(input.prepared);
      if (record === undefined) {
        adapterFail(
          "UNKNOWN_PREPARED_TRANSACTION",
          "Prepared transaction is unknown to this adapter.",
        );
      }
      if (attemptedPrepared.has(input.prepared) || inFlightReservations.has(input.prepared)) {
        adapterFail(
          "DUPLICATE_SUBMISSION",
          "This prepared transaction has already been submitted or is in flight.",
        );
      }
      // Synchronous reservation before any await: concurrent duplicates of
      // the same object fail closed here.
      inFlightReservations.add(input.prepared);
      let sendInvoked = false;
      try {
        await assertLiveNetwork(rpcClient);
        if (
          (record.paymentDetails !== undefined || record.operationTypes.includes("createClaimableBalance") ||
            record.pathPayment === true || record.offer !== undefined || record.clawback !== undefined || record.sponsorship !== undefined || record.revocation !== undefined || record.poolOperation !== undefined) &&
          !input.allowPayments
        ) {
          adapterFail(
            "SUBMISSION_BLOCKED",
            "Payment submission requires explicit allowPayments.",
            { blockedBasis: "payment_opt_in_required" },
          );
        }
        if (record.revocation !== undefined) {
          const target = record.revocation.target;
          let exists = false;
          switch (target.type) {
            case "account": exists = await rpcClient.getAccountEntry(target.account) !== null; break;
            case "trustline": exists = rpcClient.getTrustlineEntry !== undefined &&
              await rpcClient.getTrustlineEntry(target.account, target.asset) !== null; break;
            case "data": exists = rpcClient.getDataEntry !== undefined &&
              await rpcClient.getDataEntry(target.account, target.name) !== null; break;
            case "offer": exists = rpcClient.getOffer !== undefined &&
              await rpcClient.getOffer(target.seller, target.offerId) !== null; break;
            case "signer": {
              const account = await rpcClient.getAccountEntry(target.account);
              exists = account !== null && hasExistingSponsoredSigner(account.signers, { ...target.signer, weight: 1 });
              break;
            }
            default: break;
          }
          if (!exists) adapterFail("SUBMISSION_BLOCKED", "Revocation target is unavailable.");
          // Stellar rejects a sponsor that no longer sponsors this entry.
          // RPC entry data omits the sponsorship extension, so the network
          // remains authoritative for the current sponsor.
        }
        if (record.sponsorship !== undefined) {
          const { sponsoredAccount, operation } = record.sponsorship;
          if (operation.kind === "createAccount" && await rpcClient.getAccountEntry(sponsoredAccount) !== null) {
            adapterFail("SUBMISSION_BLOCKED", "Sponsored account already exists.");
          }
          if (operation.kind === "changeTrust" &&
              (rpcClient.getTrustlineEntry === undefined ||
               await rpcClient.getTrustlineEntry(sponsoredAccount, operation.asset) !== null)) {
            adapterFail("SUBMISSION_BLOCKED", "Sponsored trustline is unavailable or already exists.");
          }
          if (operation.kind === "manageData" &&
              (rpcClient.getDataEntry === undefined ||
               await rpcClient.getDataEntry(sponsoredAccount, operation.name) !== null)) {
            adapterFail("SUBMISSION_BLOCKED", "Sponsored data entry is unavailable or already exists.");
          }
          if (operation.kind === "setOptions") {
            const account = await rpcClient.getAccountEntry(sponsoredAccount);
            if (account === null || operation.signer === undefined || hasExistingSponsoredSigner(account.signers, operation.signer)) {
              adapterFail("SUBMISSION_BLOCKED", "Sponsored signer is unavailable or already exists.");
            }
          }
        }
        if (record.poolOperation !== undefined) {
          const share = await rpcClient.getPoolShareTrustlineEntry?.(record.sourceAccount, record.poolOperation.poolId);
          if (share === undefined || share === null || share.accountId !== record.sourceAccount || share.poolId !== record.poolOperation.poolId)
            adapterFail("SUBMISSION_BLOCKED", "Pool share trustline is unavailable.");
        }
        if (record.clawback !== undefined) {
          const intent = record.clawback;
          if (intent.kind === "clawback") {
            const entry = await rpcClient.getTrustlineEntry?.(intent.from, intent.asset);
            if (entry === undefined || entry === null || (entry.flags & 4) === 0 ||
                entry.asset.type !== "issued" || entry.asset.issuer !== record.sourceAccount ||
                entry.asset.code !== intent.asset.code || entry.accountId !== intent.from) {
              adapterFail("SUBMISSION_BLOCKED", "Clawback trustline is unavailable or not clawback-enabled.");
            }
          } else {
            const entry = await rpcClient.getClaimableBalance?.(intent.balanceIdHex);
            if (entry === undefined || entry === null || entry.balanceIdHex !== intent.balanceIdHex ||
                entry.asset.type !== "issued" || entry.asset.issuer !== record.sourceAccount || ((entry.flags ?? 0) & 1) === 0) {
              adapterFail("SUBMISSION_BLOCKED", "Clawback balance is unavailable or not clawback-enabled for this issuer.");
            }
          }
        }
        if (record.offer?.targetId !== undefined) {
          const target = await rpcClient.getOffer?.(record.sourceAccount, record.offer.targetId);
          if (target === undefined || target === null || target.sellerId !== record.sourceAccount ||
              target.offerId !== record.offer.targetId) {
            adapterFail("SUBMISSION_BLOCKED", "Verified offer target is no longer standing.");
          }
        }
        // Ledger authorization reads happen outside the evidence lock.
        await evaluateAuthorization(record, rpcClient);

        // Re-read and revalidate history, recheck policy and persist intent
        // atomically under the evidence lock. No RPC inside the callback.
        const intentDecision = await evidenceStore
          .withHistory<IntentDecision>((history) => {
            const identity = record.identity;
            const sameIdentity = history.attempts.filter(
              (attempt) =>
                attempt.logicalIntentId === identity.logicalIntentId &&
                attempt.occurrenceId === identity.occurrenceId,
            );
            if (record.revocation !== undefined && (
                !deps.sponsorshipRevocationEvidence?.authorizedSponsorshipRevocations.has(input.prepared.stepId) ||
                history.attempts.some((attempt) => attempt.actionKind === "revokeSponsorship" &&
                  (attempt.stepId === input.prepared.stepId || attempt.sourceAccount === record.sourceAccount &&
                    deps.plan.stepById[attempt.stepId] === undefined))
              )) {
              return { result: { ok: false as const, blockedBasis: "prior_attempt_blocking",
                message: "Revocation requires current attempt-history authorization." } };
            }
            if (record.sponsorship !== undefined && (
                !deps.authorizedSponsorshipSteps?.has(input.prepared.stepId) ||
                history.attempts.some((attempt) => attempt.actionKind === "sponsor" &&
                  (attempt.stepId === input.prepared.stepId || attempt.sourceAccount === record.sourceAccount &&
                    deps.plan.stepById[attempt.stepId] === undefined))
              )) {
              return { result: { ok: false as const, blockedBasis: "prior_attempt_blocking",
                message: "Sponsorship requires current attempt-history authorization." } };
            }
            if (record.poolOperation !== undefined && (
                !deps.poolEvidence?.authorizedPoolSteps.has(input.prepared.stepId) ||
                history.attempts.some((attempt) => attempt.stepKind === "poolOperation" &&
                  (attempt.stepId === input.prepared.stepId ||
                    attempt.sourceAccount === record.sourceAccount && deps.plan.stepById[attempt.stepId] === undefined))
              )) {
              return { result: { ok: false as const, blockedBasis: "prior_attempt_blocking",
                message: "Pool submission requires current attempt-history authorization." } };
            }
            if (record.clawback !== undefined && (
                !deps.clawbackEvidence?.authorizedClawbackSteps.has(input.prepared.stepId) ||
                history.attempts.some((attempt) => attempt.stepKind === "clawback" &&
                  (attempt.stepId === input.prepared.stepId ||
                    attempt.sourceAccount === record.sourceAccount && deps.plan.stepById[attempt.stepId] === undefined))
              )) {
              return { result: { ok: false as const, blockedBasis: "prior_attempt_blocking",
                message: "Clawback submission requires current attempt-history authorization." } };
            }
            if (record.offer !== undefined && (
              !deps.offerEvidence?.authorizedOfferSteps.has(input.prepared.stepId) ||
              sameIdentity.some((attempt) => attempt.stage === "terminal_failure") &&
                deps.deliberatePaymentReauthorization !== true ||
              deps.offerEvidence.authorizedOfferCreates.has(input.prepared.stepId) &&
                history.attempts.some((attempt) => attempt.stepKind === "offer" &&
                  attempt.sourceAccount === record.sourceAccount && deps.plan.stepById[attempt.stepId] === undefined)
            )) {
              return {
                result: {
                  ok: false as const,
                  blockedBasis: "prior_attempt_blocking",
                  message: "Offer submission requires current attempt-history authorization.",
                },
              };
            }
            if (sameIdentity.some((attempt) => attempt.payloadFingerprint !== identity.payloadFingerprint)) {
              return {
                result: {
                  ok: false as const,
                  blockedBasis: "payload_fingerprint_conflict",
                  message: "Submission is blocked by an identity fingerprint conflict.",
                },
              };
            }
            // Durable cross-instance source exclusion: any unresolved attempt
            // for this transaction source (any identity) blocks submission,
            // because its sequence is not yet known to be consumed/refreshed.
            if (
              history.attempts.some(
                (attempt) =>
                  attempt.sourceAccount === record.sourceAccount &&
                  isUnresolvedAttemptStage(attempt.stage),
              )
            ) {
              return {
                result: {
                  ok: false as const,
                  blockedBasis: "source_attempt_blocking",
                  message: "Submission is blocked by a non-terminal attempt for this source account.",
                },
              };
            }
            if (
              sameIdentity.some((attempt) => attempt.stage !== "terminal_failure") ||
              history.attempts.some(
                (attempt) => attempt.txHash.toLowerCase() === record.txHash.toLowerCase(),
              )
            ) {
              return {
                result: {
                  ok: false as const,
                  blockedBasis: "prior_attempt_blocking",
                  message: "Submission is blocked by a prior attempt for this identity.",
                },
              };
            }
            let attemptNumber: number;
            if (record.paymentDetails !== undefined) {
              const paymentIdentity = input.prepared.paymentIdentity;
              if (paymentIdentity === undefined) {
                return {
                  result: {
                    ok: false as const,
                    blockedBasis: "payment_identity_required",
                    message: "Payment submission is blocked by attempt history policy.",
                  },
                };
              }
              const policy = evaluateNewPaymentAttempt({
                identity: paymentIdentity,
                attempts: history.attempts,
                allowPayments: input.allowPayments,
                deliberateReauthorization: deps.deliberatePaymentReauthorization ?? false,
                currentIdentities:
                  deps.paymentIdentities !== undefined
                    ? [...deps.paymentIdentities.values()]
                    : [paymentIdentity],
                authorizedUnmatchedPaymentHistories:
                  deps.authorizedUnmatchedPaymentHistories ?? [],
              });
              if (!policy.allowed) {
                return {
                  result: {
                    ok: false as const,
                    blockedBasis: policy.basis,
                    message: "Payment submission is blocked by attempt history policy.",
                  },
                };
              }
              attemptNumber = policy.attemptNumber;
            } else {
              attemptNumber =
                sameIdentity.reduce((max, attempt) => Math.max(max, attempt.attemptNumber), 0) + 1;
            }
            const canonicalStep = deps.plan.stepById[input.prepared.stepId];
            if (canonicalStep === undefined) {
              return {
                result: {
                  ok: false as const,
                  blockedBasis: "prior_attempt_blocking",
                  message: "Submission is blocked by a prior attempt for this identity.",
                },
              };
            }
            const timestamp = nowIso();
            const intent: TransactionAttemptEvidence = {
              version: 1,
              attemptId: deriveAttemptId(
                identity.logicalIntentId,
                identity.occurrenceId,
                attemptNumber,
              ),
              logicalIntentId: identity.logicalIntentId,
              occurrenceId: identity.occurrenceId,
              payloadFingerprint: identity.payloadFingerprint,
              stepId: input.prepared.stepId,
              stepKind: canonicalStep.kind,
              actionKind: input.prepared.actionKind,
              attemptNumber,
              stage: "intent_recorded",
              txHash: record.txHash,
              sourceAccount: record.sourceAccount,
              ...(record.predictedBalanceIdHex !== undefined
                ? { claimableBalanceIdHex: record.predictedBalanceIdHex } : {}),
              transactionSequence: record.transactionSequence,
              operationTypes: [...record.operationTypes],
              pollAttempts: 0,
              recordedAt: timestamp,
              updatedAt: timestamp,
              resubmissionProhibited: true,
              ...(record.timeoutSeconds !== undefined
                ? { timeoutSeconds: record.timeoutSeconds }
                : {}),
              ...(record.paymentDetails !== undefined ? { payment: record.paymentDetails } : {}),
            };
            return {
              history: { ...history, attempts: [...history.attempts, intent] },
              result: { ok: true as const, attemptId: intent.attemptId },
            };
          })
          .catch((error: unknown) => {
            adapterFail("EVIDENCE_PERSISTENCE_FAILED", "Evidence intent could not be persisted.", {
              causeCode: stellarCauseCode(error),
            });
          });
        if (!intentDecision.ok) {
          adapterFail("SUBMISSION_BLOCKED", intentDecision.message, {
            blockedBasis: intentDecision.blockedBasis,
          });
        }

        // Point of no return: mark permanently attempted and invoke the send
        // with no asynchronous gap between the mark and the invocation.
        attemptedPrepared.add(input.prepared);
        inFlightReservations.delete(input.prepared);
        sendInvoked = true;
        let sendResult: TransactionExecutionResult;
        try {
          sendResult = await rpcClient.sendSignedTransaction({
            signedTransactionXdr: record.signedTransactionXdr,
            allowPayments: input.allowPayments,
          });
        } catch {
          sendResult = {
            outcome: "unknown",
            ambiguous: true,
            resubmissionProhibited: true,
            network: deps.network,
            txHash: record.txHash,
            sourceAccount: record.sourceAccount,
            transactionSequence: record.transactionSequence,
            operationCount: record.operationTypes.length,
            sendAttempts: 1,
            pollAttempts: 0,
            diagnostic: "",
          };
        }
        if (sendResult.txHash.toLowerCase() !== record.txHash.toLowerCase()) {
          sendResult = { ...sendResult, outcome: "unknown", ambiguous: true };
        }
        const outcome = mapSendOutcome(sendResult, input.prepared);

        const transitionDecision = await evidenceStore
          .withHistory<TransitionDecision>((history) => {
            const current = history.attempts.find(
              (attempt) => attempt.attemptId === intentDecision.attemptId,
            );
            if (current === undefined) {
              return { result: { ok: false as const } };
            }
            const transitioned = transitionAttempt(current, {
              stage: stageForOutcome(sendResult.outcome),
              outcome: sendResult.outcome,
              ...(sendResult.sendStatus !== undefined
                ? { sendStatus: sendResult.sendStatus }
                : {}),
              ...(sendResult.getStatus !== undefined ? { getStatus: sendResult.getStatus } : {}),
              ...(sendResult.resultCode !== undefined
                ? { resultCode: sendResult.resultCode }
                : {}),
              ...(sendResult.ledger !== undefined ? { ledger: sendResult.ledger } : {}),
              ...(sendResult.latestLedger !== undefined
                ? { latestLedger: sendResult.latestLedger }
                : {}),
              pollAttempts: sendResult.pollAttempts,
              updatedAt: nowIso(),
            });
            if (!transitioned.ok) {
              return { result: { ok: false as const } };
            }
            return {
              history: {
                ...history,
                attempts: history.attempts.map((attempt) =>
                  attempt.attemptId === transitioned.attempt.attemptId
                    ? transitioned.attempt
                    : attempt,
                ),
              },
              result: { ok: true as const },
            };
          })
          .catch(() => null);
        if (transitionDecision === null || !transitionDecision.ok) {
          adapterFail(
            "TRANSITION_FAILED",
            "Submission outcome could not be recorded in evidence.",
            { outcome },
          );
        }
        return outcome;
      } catch (error) {
        if (!sendInvoked) {
          inFlightReservations.delete(input.prepared);
        }
        if (error instanceof ExecutorTransactionAdapterError) {
          throw error;
        }
        adapterFail("SUBMISSION_BLOCKED", "Submission could not be completed.", {
          causeCode: stellarCauseCode(error),
        });
      }
    },
    async observe(txHash: string): Promise<ExecutorSubmissionOutcome> {
      const { evidenceStore, rpcClient } = requireLifecycleDeps();
      // Hash format is validated before any RPC: invalid or unknown hashes
      // must never trigger a network or transaction-status lookup.
      if (typeof txHash !== "string" || !/^[0-9a-f]{64}$/.test(txHash.toLowerCase())) {
        adapterFail("INVALID_INPUT", "Transaction hash is invalid.");
      }
      const normalizedHash = txHash.toLowerCase();
      const located = await evidenceStore
        .withHistory<LocatedDecision>((history) => {
          const attempt = history.attempts.find(
            (candidate) => candidate.txHash.toLowerCase() === normalizedHash,
          );
          return {
            result:
              attempt === undefined
                ? { found: false as const }
                : {
                    found: true as const,
                    attemptId: attempt.attemptId,
                    stage: attempt.stage,
                    stepKind: attempt.stepKind,
                    ...(attempt.claimableBalanceIdHex !== undefined
                      ? { claimableBalanceIdHex: attempt.claimableBalanceIdHex } : {}),
                  },
          };
        })
        .catch((error: unknown) => {
          adapterFail("TRANSITION_FAILED", "Transaction observation could not be completed.", {
            causeCode: stellarCauseCode(error),
          });
        });
      if (!located.found) {
        adapterFail("ATTEMPT_NOT_FOUND", "No recorded attempt matches this transaction hash.");
      }

      // Known-terminal attempts are re-read under the evidence lock and
      // returned from durable evidence without any transaction-status (or
      // network) RPC. Sequence refresh is still retried below, so a
      // previously failed refresh can recover on a later observe().
      let attempt: TransactionAttemptEvidence | undefined;
      let changeTrustReserveFailure = false;
      if (located.stage === "success" || located.stage === "terminal_failure") {
        type RereadDecision =
          | { readonly kind: "missing" }
          | { readonly kind: "nonterminal" }
          | { readonly kind: "stored"; readonly attempt: TransactionAttemptEvidence };
        const reread = await evidenceStore
          .withHistory<RereadDecision>((history) => {
            const current = history.attempts.find(
              (candidate) => candidate.attemptId === located.attemptId,
            );
            if (
              current === undefined ||
              current.txHash.toLowerCase() !== normalizedHash ||
              current.attemptId !== located.attemptId
            ) {
              return { result: { kind: "missing" as const } };
            }
            if (current.stage === "success" || current.stage === "terminal_failure") {
              return { result: { kind: "stored" as const, attempt: current } };
            }
            return { result: { kind: "nonterminal" as const } };
          })
          .catch(() => null);
        if (reread === null) {
          adapterFail(
            "TRANSITION_FAILED",
            "Transaction observation could not be completed.",
          );
        }
        if (reread.kind === "missing") {
          adapterFail("ATTEMPT_NOT_FOUND", "No recorded attempt matches this transaction hash.");
        }
        if (reread.kind === "stored") {
          attempt = reread.attempt;
        }
        // "nonterminal" races fall through to the live observation path.
      }

      if (attempt === undefined) {
        await assertLiveNetwork(rpcClient);

        let observation: TransactionObservationResult;
        try {
          observation = await rpcClient.getTransactionStatus(normalizedHash);
        } catch {
          observation = {
            outcome: "unknown",
            ambiguous: true,
            network: deps.network,
            txHash: normalizedHash,
            diagnostic: "",
          };
        }
        if (
          typeof observation.txHash !== "string" ||
          observation.txHash.toLowerCase() !== normalizedHash
        ) {
          adapterFail(
            "TRANSITION_FAILED",
            "Transaction observation did not match the stored attempt.",
          );
        }

        // Compare the result with the ID persisted before submission. An
        // unreadable or mismatched result remains ambiguous and cannot be retried.
        const predictedForTx = located.claimableBalanceIdHex ??
          signedTransactionByTxHash.get(normalizedHash)?.predictedBalanceIdHex;
        if ((predictedForTx !== undefined || located.stepKind === "claimableBalance") && observation.outcome === "success") {
          const resultId = observation.resultXdr !== undefined
            ? decodeClaimableBalanceResultIdHex(observation.resultXdr) : undefined;
          if (resultId !== predictedForTx) {
            observation = {
              network: observation.network, txHash: observation.txHash,
              outcome: "unknown", ambiguous: true,
              diagnostic: "Claimable balance result identity could not be established.",
            };
          }
        }

        const decision = await evidenceStore
          .withHistory<ObserveDecision>((history) => {
            const current = history.attempts.find(
              (candidate) => candidate.attemptId === located.attemptId,
            );
            if (
              current === undefined ||
              current.txHash.toLowerCase() !== normalizedHash ||
              current.attemptId !== located.attemptId
            ) {
              return { result: { kind: "missing" as const } };
            }
            if (current.stage === "success" || current.stage === "terminal_failure") {
              return { result: { kind: "stored" as const, attempt: current } };
            }
            // A NOT_FOUND ("pending") observation is never proof of
            // submission state. It keeps valid pending semantics only for
            // an attempt already pending with a recorded PENDING/DUPLICATE
            // sendStatus; from intent_recorded or ambiguous it records an
            // ambiguous/unknown observation (poll progress without
            // fabricating sendStatus and without ambiguous -> pending).
            const preservePending =
              observation.outcome === "pending" &&
              current.stage === "pending" &&
              (current.sendStatus === "PENDING" || current.sendStatus === "DUPLICATE");
            const effectiveOutcome = preservePending
              ? observation.outcome
              : observation.outcome === "pending"
                ? "unknown"
                : observation.outcome;
            const effectiveStage = preservePending
              ? "pending"
              : observation.outcome === "pending"
                ? "ambiguous"
                : stageForOutcome(observation.outcome);
            const transitioned = transitionAttempt(current, {
              stage: effectiveStage,
              outcome: effectiveOutcome,
              ...(current.stepKind === "claimableBalance" && effectiveStage === "success" && observation.createdAt !== undefined
                ? { claimableCreatedAt: observation.createdAt } : {}),
              ...(observation.getStatus !== undefined ? { getStatus: observation.getStatus } : {}),
              ...(observation.resultCode !== undefined
                ? { resultCode: observation.resultCode }
                : {}),
              ...(observation.ledger !== undefined ? { ledger: observation.ledger } : {}),
              ...(observation.latestLedger !== undefined
                ? { latestLedger: observation.latestLedger }
                : {}),
              pollAttempts: current.pollAttempts + 1,
              updatedAt: nowIso(),
              observationSnapshot: true,
            });
            if (!transitioned.ok) {
              return { result: { kind: "invalid" as const } };
            }
            return {
              history: {
                ...history,
                attempts: history.attempts.map((candidate) =>
                  candidate.attemptId === transitioned.attempt.attemptId
                    ? transitioned.attempt
                    : candidate,
                ),
              },
              result: { kind: "transitioned" as const, attempt: transitioned.attempt },
            };
          })
          .catch(() => null);
        if (decision === null || decision.kind === "invalid") {
          adapterFail(
            "TRANSITION_FAILED",
            "Transaction observation could not be recorded in evidence.",
          );
        }
        if (decision.kind === "missing") {
          adapterFail("ATTEMPT_NOT_FOUND", "No recorded attempt matches this transaction hash.");
        }
        attempt = decision.attempt;
        changeTrustReserveFailure = decision.kind === "transitioned" && hasChangeTrustReserveFailure(observation);
      }

      const outcome = outcomeFromAttempt(attempt);
      if (attempt.stage === "success" || attempt.stage === "terminal_failure") {
        await refreshSequenceAfterTerminal(attempt);
      }
      return changeTrustReserveFailure ? Object.freeze({ ...outcome, failureHint: "changeTrustLowReserve" }) : outcome;
    },
  };

  return { ...port, prepareRequests };
}
