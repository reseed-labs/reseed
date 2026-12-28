/**
 * SDK-free execution contracts for the Phase 2 classic ledger executor (P2-3).
 *
 * Governance:
 * - ADR-0006 D2/§4 and ADR-0007 §5: `@stellar/stellar-sdk`, signing, XDR and RPC stay
 *   inside `packages/stellar`; this module only declares plain DTOs and injected ports.
 * - ADR-0007 D3: payments require explicit opt-in, are never inferred from balances or
 *   memos, and are never automatically retried after an ambiguous submission.
 * - ADR-0007 D6: attempt evidence records intent before submission, blocks re-execution
 *   of unresolved/succeeded attempts, and uses a three-part payment identity.
 *
 * Nothing in this module performs I/O, signing, submission, persistence or locking.
 */
import { createHash } from "node:crypto";
import {
  getExpectedPassphrase,
  isSupportedNetworkName,
  parseStellarAmountString,
  sanitizeErrorMessage,
  type SupportedNetwork,
} from "@reseed-labs/stellar";
import type { ExecutionPlan, ExecutionPlanStep, ExecutionPlanStepKind } from "./planner.js";
import type { PlannedActionKind, ReconciledPlanStep } from "./reconciler.js";

// ---------------------------------------------------------------------------
// Contract errors
// ---------------------------------------------------------------------------

export type ExecutorContractErrorCode =
  | "INVALID_EVIDENCE_RECORD"
  | "FORBIDDEN_EVIDENCE_MATERIAL"
  | "INVALID_PAYMENT_IDENTITY_INPUT";

/**
 * Typed contract violation raised by pure executor helpers. Never carries secrets:
 * messages are sanitized through `@reseed-labs/stellar`'s `sanitizeErrorMessage`.
 */
export class ExecutorContractError extends Error {
  readonly code: ExecutorContractErrorCode;

  constructor(code: ExecutorContractErrorCode, message: string) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Canonical hashing and asset helpers
// ---------------------------------------------------------------------------

const PAYMENT_INTENT_DOMAIN = "reseed-payment-intent-v1";
const PAYMENT_OCCURRENCE_DOMAIN = "reseed-payment-occurrence-v1";
const PAYMENT_PAYLOAD_DOMAIN = "reseed-payment-payload-v1";

const STROOPS_PER_UNIT = 10_000_000n;
const ED25519_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;
const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;
const HEX_64_PATTERN = /^[0-9a-f]{64}$/;
const UNSIGNED_INTEGER_PATTERN = /^\d+$/;
const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/** Canonical classic asset identity used by executor evidence (public data only). */
export type ExecutorAssetIdentity =
  | { readonly kind: "native" }
  | { readonly kind: "issued"; readonly code: string; readonly issuer: string };

function canonicalHash(domain: string, fields: readonly string[]): string {
  const hash = createHash("sha256");
  hash.update(domain, "utf8");
  for (const field of fields) {
    // Length-prefix every field so delimiter characters inside a value cannot
    // make two different field tuples hash identically.
    hash.update(`\n${String(Buffer.byteLength(field, "utf8"))}:`, "utf8");
    hash.update(field, "utf8");
  }
  return hash.digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHex64(value: unknown): value is string {
  return typeof value === "string" && HEX_64_PATTERN.test(value);
}

function isEd25519PublicKey(value: unknown): value is string {
  return typeof value === "string" && ED25519_PUBLIC_KEY_PATTERN.test(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_UTC_TIMESTAMP_PATTERN.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

/**
 * Normalizes a validated payment amount to its exact stroop count string so
 * `"5"`, `"5.0"` and `"5.0000000"` produce the same payload fingerprint.
 */
export function normalizePaymentAmountToStroops(amount: string): string {
  let validated: string;
  try {
    validated = parseStellarAmountString(amount, {
      allowZero: false,
      label: "Payment amount",
    });
  } catch (error) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      error instanceof Error ? error.message : "Payment amount is invalid.",
    );
  }
  const [wholePart = "0", fractionPart = ""] = validated.split(".");
  const stroops =
    BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(fractionPart.padEnd(7, "0"));
  return stroops.toString();
}

// ---------------------------------------------------------------------------
// Payment identity (ADR-0007 D6.2)
// ---------------------------------------------------------------------------

export interface PaymentIdentityInput {
  readonly network: SupportedNetwork;
  /**
   * Explicit manifest name for the payment operation. When present this is the
   * logical intent anchor (see {@link derivePaymentIdentitiesForManifest}).
   */
  readonly paymentAlias?: string;
  readonly sourceAccount: string;
  readonly destinationAccount: string;
  readonly asset: ExecutorAssetIdentity;
  /** Decimal amount; normalized to stroops before hashing. */
  readonly amount: string;
}

/**
 * Three-part payment identity required by ADR-0007 D6.2.
 *
 * `logicalIntentId` identifies the manifest operation independently of declaration
 * order, account/asset alias spelling and amount formatting. `payloadFingerprint`
 * detects changes to the actual payment. `occurrenceId` distinguishes intentionally
 * identical payment operations in the same manifest.
 */
export interface PaymentIdentity {
  readonly version: 1;
  readonly logicalIntentId: string;
  readonly occurrenceId: string;
  readonly payloadFingerprint: string;
}

function assertPaymentAlias(alias: string): void {
  if (typeof alias !== "string" || alias.length === 0) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      "Payment alias must be a non-empty string when provided.",
    );
  }
}

/**
 * Derives the aliased logical intent id. An explicit payment alias is an
 * operation identity anchor: it is stable under declaration reordering, and a
 * payload change under the same alias surfaces as a fingerprint conflict.
 * Renaming the alias while keeping the payload is detected separately as a
 * possible rename bypass by {@link findPaymentIdentityConflicts}.
 */
export function deriveAliasedPaymentLogicalIntentId(
  network: SupportedNetwork,
  paymentAlias: string,
): string {
  assertPaymentAlias(paymentAlias);
  return canonicalHash(PAYMENT_INTENT_DOMAIN, [network, `alias:${paymentAlias}`]);
}

/**
 * Derives the canonical payload fingerprint from resolved public keys, canonical
 * asset identity and the stroop-normalized amount (ADR-0007 D6.2). Account and
 * asset alias spelling are not inputs: callers pass resolved public keys and the
 * canonical asset (code + issuer public key), so alias renames cannot change it.
 */
export function derivePaymentPayloadFingerprint(
  input: Pick<
    PaymentIdentityInput,
    "network" | "sourceAccount" | "destinationAccount" | "asset" | "amount"
  >,
): string {
  if (!isEd25519PublicKey(input.sourceAccount)) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      "Payment sourceAccount must be a valid G... Ed25519 public key.",
    );
  }
  if (!isEd25519PublicKey(input.destinationAccount)) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      "Payment destinationAccount must be a valid G... Ed25519 public key.",
    );
  }

  const assetFields =
    input.asset.kind === "native"
      ? ["native"]
      : (() => {
          if (typeof input.asset.code !== "string" || input.asset.code.length === 0) {
            throw new ExecutorContractError(
              "INVALID_PAYMENT_IDENTITY_INPUT",
              "Issued payment asset code must be a non-empty string.",
            );
          }
          if (!isEd25519PublicKey(input.asset.issuer)) {
            throw new ExecutorContractError(
              "INVALID_PAYMENT_IDENTITY_INPUT",
              "Issued payment asset issuer must be a valid G... Ed25519 public key.",
            );
          }
          return ["issued", input.asset.code, input.asset.issuer];
        })();

  return canonicalHash(PAYMENT_PAYLOAD_DOMAIN, [
    input.network,
    input.sourceAccount,
    input.destinationAccount,
    ...assetFields,
    normalizePaymentAmountToStroops(input.amount),
  ]);
}

/** Derives the deterministic occurrence id for one ordinal within a logical intent. */
export function derivePaymentOccurrenceId(
  logicalIntentId: string,
  occurrenceIndex: number,
): string {
  if (!isHex64(logicalIntentId)) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      "logicalIntentId must be a 64-character lowercase hex SHA-256 digest.",
    );
  }
  if (!isNonNegativeInteger(occurrenceIndex)) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      "occurrenceIndex must be a non-negative safe integer.",
    );
  }
  return canonicalHash(PAYMENT_OCCURRENCE_DOMAIN, [
    logicalIntentId,
    String(occurrenceIndex),
  ]);
}

/**
 * Assigns deterministic three-part identities to every payment in a manifest,
 * aligned with input (declaration) order.
 *
 * Algorithm and invariants:
 * - Each payment's payload fingerprint is computed from resolved public keys,
 *   canonical asset identity and stroop-normalized amount, so declaration order,
 *   alias spelling and amount formatting cannot affect it.
 * - Payments are sorted by (payload fingerprint, declaration index) to assign a
 *   canonical slot. An aliased payment's intent anchors on its alias; an unaliased
 *   payment's intent anchors on its canonical slot. Either way, reordering distinct
 *   or identical declarations yields the same identity set, while intentional
 *   duplicates receive consecutive slots and therefore distinct occurrence ids.
 * - The occurrence ordinal is the position within the sorted group sharing one
 *   logical intent (only reachable with a repeated alias; unaliased slots are unique).
 *
 * Trade-off, chosen fail-closed: unaliased slot anchors couple a payment to the
 * manifest payment set, so adding, removing, or payload-changing another payment
 * can shift slots and surface as a fingerprint conflict requiring the explicit
 * authorization path in ADR-0007 D6.2 instead of silently minting fresh attempts.
 * Multi-payment manifests MUST use this function.
 */
export function derivePaymentIdentitiesForManifest(
  inputs: readonly PaymentIdentityInput[],
): readonly PaymentIdentity[] {
  const networks = new Set(inputs.map((input) => input.network));
  if (networks.size > 1) {
    throw new ExecutorContractError(
      "INVALID_PAYMENT_IDENTITY_INPUT",
      "All payments in one manifest must share a single network.",
    );
  }
  const fingerprints = inputs.map((input) => derivePaymentPayloadFingerprint(input));

  const sortedOrder = inputs
    .map((_, index) => index)
    .sort((a, b) => {
      const fingerprintA = fingerprints[a] ?? "";
      const fingerprintB = fingerprints[b] ?? "";
      if (fingerprintA !== fingerprintB) {
        return fingerprintA < fingerprintB ? -1 : 1;
      }
      return a - b;
    });

  const slotByIndex = new Map<number, number>();
  sortedOrder.forEach((inputIndex, slot) => {
    slotByIndex.set(inputIndex, slot);
  });

  const intentByIndex = inputs.map((input, index) => {
    if (input.paymentAlias !== undefined) {
      return deriveAliasedPaymentLogicalIntentId(input.network, input.paymentAlias);
    }
    return canonicalHash(PAYMENT_INTENT_DOMAIN, [
      input.network,
      `sorted-slot:${String(slotByIndex.get(index) ?? index)}`,
    ]);
  });

  const occurrenceOrdinalByIndex = new Map<number, number>();
  const intentCounts = new Map<string, number>();
  for (const inputIndex of sortedOrder) {
    const intentId = intentByIndex[inputIndex] ?? "";
    const ordinal = intentCounts.get(intentId) ?? 0;
    intentCounts.set(intentId, ordinal + 1);
    occurrenceOrdinalByIndex.set(inputIndex, ordinal);
  }

  return inputs.map((_, index) => {
    const logicalIntentId = intentByIndex[index] ?? "";
    return {
      version: 1,
      logicalIntentId,
      occurrenceId: derivePaymentOccurrenceId(
        logicalIntentId,
        occurrenceOrdinalByIndex.get(index) ?? 0,
      ),
      payloadFingerprint: fingerprints[index] ?? "",
    };
  });
}

export type PaymentIdentityConflictKind = "payload_mismatch" | "possible_rename_bypass";

export interface PaymentIdentityConflict {
  readonly kind: PaymentIdentityConflictKind;
  readonly logicalIntentId: string;
  readonly occurrenceId: string;
  readonly priorPayloadFingerprints: readonly string[];
  readonly currentPayloadFingerprint: string;
  readonly priorAttemptIds: readonly string[];
}

function identityKey(identity: Pick<PaymentIdentity, "logicalIntentId" | "occurrenceId">): string {
  return `${identity.logicalIntentId}:${identity.occurrenceId}`;
}

/**
 * Detects blocking payment identity conflicts (ADR-0007 D6.2):
 * - `payload_mismatch`: a recorded intent + occurrence is reused with a different
 *   payload fingerprint.
 * - `possible_rename_bypass`: the exact recorded payload reappears under a new
 *   intent + occurrence while every prior intent carrying that payload is absent
 *   from the current manifest. Adding a genuinely new identical payment is not
 *   flagged, because the prior intent remains present in the current set.
 *
 * Both kinds are blocking conflicts, never fresh payments.
 */
export function findPaymentIdentityConflicts(
  priorAttempts: readonly TransactionAttemptEvidence[],
  currentIdentities: readonly PaymentIdentity[],
): readonly PaymentIdentityConflict[] {
  const priorByKey = new Map<string, TransactionAttemptEvidence[]>();
  const priorByFingerprint = new Map<string, TransactionAttemptEvidence[]>();
  for (const attempt of priorAttempts) {
    const key = identityKey(attempt);
    const byKey = priorByKey.get(key);
    if (byKey === undefined) {
      priorByKey.set(key, [attempt]);
    } else {
      byKey.push(attempt);
    }
    const byFingerprint = priorByFingerprint.get(attempt.payloadFingerprint);
    if (byFingerprint === undefined) {
      priorByFingerprint.set(attempt.payloadFingerprint, [attempt]);
    } else {
      byFingerprint.push(attempt);
    }
  }

  const currentKeys = new Set(currentIdentities.map((identity) => identityKey(identity)));
  const conflicts = new Map<string, PaymentIdentityConflict>();

  for (const current of currentIdentities) {
    const key = identityKey(current);
    const priors = priorByKey.get(key);
    if (priors !== undefined) {
      const mismatched = priors.filter(
        (prior) => prior.payloadFingerprint !== current.payloadFingerprint,
      );
      if (mismatched.length > 0) {
        conflicts.set(key, {
          kind: "payload_mismatch",
          logicalIntentId: current.logicalIntentId,
          occurrenceId: current.occurrenceId,
          priorPayloadFingerprints: [...new Set(mismatched.map((p) => p.payloadFingerprint))].sort(),
          currentPayloadFingerprint: current.payloadFingerprint,
          priorAttemptIds: [...new Set(mismatched.map((p) => p.attemptId))].sort(),
        });
      }
      continue;
    }

    const fingerprintPriors = priorByFingerprint.get(current.payloadFingerprint);
    if (
      fingerprintPriors !== undefined &&
      fingerprintPriors.every((prior) => !currentKeys.has(identityKey(prior)))
    ) {
      conflicts.set(key, {
        kind: "possible_rename_bypass",
        logicalIntentId: current.logicalIntentId,
        occurrenceId: current.occurrenceId,
        priorPayloadFingerprints: [current.payloadFingerprint],
        currentPayloadFingerprint: current.payloadFingerprint,
        priorAttemptIds: [...new Set(fingerprintPriors.map((p) => p.attemptId))].sort(),
      });
    }
  }

  return [...conflicts.values()].sort((a, b) =>
    identityKey(a) < identityKey(b) ? -1 : identityKey(a) > identityKey(b) ? 1 : 0,
  );
}

/**
 * Explicit authorization to treat one exact unmatched prior payment identity as
 * replaced. Keyed by the complete payment identity (`logicalIntentId` +
 * `occurrenceId`); the payload fingerprint is never an authorization key.
 * Authorizing one identity never authorizes any other, and unknown keys
 * authorize nothing. Authorization never discards prior attempt records.
 */
export interface UnmatchedPaymentHistoryAuthorization {
  readonly logicalIntentId: string;
  readonly occurrenceId: string;
}

/** Canonical authorization key for one exact payment identity. */
export function unmatchedPaymentHistoryAuthorizationKey(
  input: Pick<UnmatchedPaymentHistoryAuthorization, "logicalIntentId" | "occurrenceId">,
): string {
  return `${input.logicalIntentId}:${input.occurrenceId}`;
}

/** A recorded payment identity with no matching identity in the current manifest. */
export interface UnmatchedPriorPaymentHistory {
  readonly logicalIntentId: string;
  readonly occurrenceId: string;
  readonly priorPayloadFingerprints: readonly string[];
  readonly priorAttemptIds: readonly string[];
  readonly priorStages: readonly ExecutorAttemptStage[];
}

/**
 * Reconciles recorded payment attempt history against the complete current
 * manifest identity set (ADR-0007 D6.2).
 *
 * A prior payment identity is matched when its intent + occurrence key is present
 * in the current set (payload agreement is enforced separately by
 * {@link findPaymentIdentityConflicts}). Any prior payment key absent from the
 * current set is unmatched: the payment was removed, renamed, or its payload and
 * identity both changed. Unmatched history MUST fail closed and MAY only be
 * treated as replaced under an explicit authorization supplied by the caller;
 * prior attempt records are never discarded or reclassified by this function.
 * Genuinely new payments are not flagged when every prior payment key remains
 * represented in the current set.
 */
export function findUnmatchedPriorPaymentHistory(
  priorAttempts: readonly TransactionAttemptEvidence[],
  currentIdentities: readonly PaymentIdentity[],
): readonly UnmatchedPriorPaymentHistory[] {
  const currentKeys = new Set(currentIdentities.map((identity) => identityKey(identity)));
  const grouped = new Map<string, TransactionAttemptEvidence[]>();
  for (const attempt of priorAttempts) {
    if (attempt.stepKind !== "payment") {
      continue;
    }
    const key = identityKey(attempt);
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, [attempt]);
    } else {
      existing.push(attempt);
    }
  }

  const results: UnmatchedPriorPaymentHistory[] = [];
  for (const [key, group] of [...grouped.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (currentKeys.has(key)) {
      continue;
    }
    const ordered = [...group].sort((a, b) => a.attemptNumber - b.attemptNumber);
    const first = ordered[0];
    if (first === undefined) {
      continue;
    }
    const stages: ExecutorAttemptStage[] = [];
    for (const attempt of ordered) {
      if (!stages.includes(attempt.stage)) {
        stages.push(attempt.stage);
      }
    }
    results.push({
      logicalIntentId: first.logicalIntentId,
      occurrenceId: first.occurrenceId,
      priorPayloadFingerprints: [...new Set(ordered.map((attempt) => attempt.payloadFingerprint))].sort(),
      priorAttemptIds: ordered.map((attempt) => attempt.attemptId).sort(),
      priorStages: stages,
    });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Transaction attempt evidence (ADR-0007 D6)
// ---------------------------------------------------------------------------

export const EXECUTOR_ATTEMPT_STAGES = [
  "intent_recorded",
  "pending",
  "ambiguous",
  "success",
  "terminal_failure",
] as const;

/**
 * Attempt lifecycle. `intent_recorded`, `pending` and `ambiguous` are unresolved;
 * `success` is terminal but still blocks re-execution; `terminal_failure` is the
 * only stage that permits a later, deliberately re-authorized attempt (D6.3).
 */
export type ExecutorAttemptStage = (typeof EXECUTOR_ATTEMPT_STAGES)[number];

/** Mirrors Stellar RPC `sendTransaction` statuses (never invented). */
export const EXECUTOR_SEND_STATUSES = [
  "PENDING",
  "DUPLICATE",
  "TRY_AGAIN_LATER",
  "ERROR",
] as const;
export type ExecutorSendStatus = (typeof EXECUTOR_SEND_STATUSES)[number];

/** Mirrors Stellar RPC `getTransaction` statuses (never invented). */
export const EXECUTOR_GET_STATUSES = ["SUCCESS", "FAILED", "NOT_FOUND"] as const;
export type ExecutorGetStatus = (typeof EXECUTOR_GET_STATUSES)[number];

export const EXECUTOR_TRANSACTION_OUTCOMES = [
  "success",
  "failed",
  "pending",
  "unknown",
] as const;
export type ExecutorTransactionOutcome = (typeof EXECUTOR_TRANSACTION_OUTCOMES)[number];

export const EXECUTOR_STEP_KINDS = [
  "account",
  "accountOptions",
  "asset",
  "trustline",
  "dataEntry",
  "sac",
  "payment",
  "claimableBalance",
  "claimableClaim",
  "bumpSequence",
  "trustlineFlags",
  "pathPayment",
  "offer",
  "clawback",
  "sponsorshipRevocation",
  "poolShareTrustline",
  "poolOperation",
] as const satisfies readonly ExecutionPlanStepKind[];

export const EXECUTOR_ACTION_KINDS = [
  "create",
  "update",
  "establishTrustline",
  "deploySac",
  "delete",
  "payment",
  "createClaimableBalance",
  "claimClaimableBalance",
  "bumpSequence",
  "setTrustlineFlags",
  "pathPayment",
  "offer",
  "clawback",
  "sponsor",
  "revokeSponsorship",
  "poolOperation",
] as const;

export type ExecutorActionKind = (typeof EXECUTOR_ACTION_KINDS)[number];

/** Payment-specific public evidence. Never contains secrets or transaction XDR. */
export interface PaymentEvidenceDetails {
  readonly fromAccount: string;
  readonly toAccount: string;
  readonly asset: ExecutorAssetIdentity;
  readonly amountStroops: string;
}

/**
 * Durable transaction attempt evidence (ADR-0007 D6.1/D6.4).
 *
 * Forbidden by contract: root seeds, secret keys, and signed or unsigned
 * transaction XDR (`resultXdr`/`envelopeXdr`/`transactionXdr`). The evidence store
 * must never be used as a second checkpoint source of truth.
 */
export interface TransactionAttemptEvidence {
  readonly version: 1;
  readonly attemptId: string;
  readonly logicalIntentId: string;
  readonly occurrenceId: string;
  readonly payloadFingerprint: string;
  readonly stepId: string;
  readonly stepKind: ExecutionPlanStepKind;
  readonly actionKind: ExecutorActionKind;
  readonly attemptNumber: number;
  readonly stage: ExecutorAttemptStage;
  readonly txHash: string;
  readonly sourceAccount: string;
  readonly sourceAlias?: string;
  readonly targetAddress?: string;
  /** Predicted from the signed create transaction source, sequence and operation index. */
  readonly claimableBalanceIdHex?: string;
  /** Ledger close time of a confirmed creation, in Unix seconds. */
  readonly claimableCreatedAt?: number;
  readonly transactionSequence: string;
  readonly operationTypes: readonly string[];
  readonly outcome?: ExecutorTransactionOutcome;
  readonly sendStatus?: ExecutorSendStatus;
  readonly getStatus?: ExecutorGetStatus;
  readonly resultCode?: string;
  readonly ledger?: number;
  readonly latestLedger?: number;
  readonly pollAttempts: number;
  readonly timeoutSeconds?: number;
  readonly resubmissionProhibited: true;
  readonly recordedAt: string;
  readonly updatedAt: string;
  readonly payment?: PaymentEvidenceDetails;
}

/** Deterministic attempt id from the three-part identity plus attempt number. */
export function deriveAttemptId(
  logicalIntentId: string,
  occurrenceId: string,
  attemptNumber: number,
): string {
  if (!isHex64(logicalIntentId) || !isHex64(occurrenceId)) {
    throw new ExecutorContractError(
      "INVALID_EVIDENCE_RECORD",
      "logicalIntentId and occurrenceId must be 64-character lowercase hex digests.",
    );
  }
  if (!Number.isSafeInteger(attemptNumber) || attemptNumber < 1) {
    throw new ExecutorContractError(
      "INVALID_EVIDENCE_RECORD",
      "attemptNumber must be a positive safe integer.",
    );
  }
  return `${logicalIntentId}:${occurrenceId}:${String(attemptNumber)}`;
}

/**
 * True when an attempt blocks re-execution of the same identity (ADR-0007 D6.2).
 * Only a proven terminal failure is non-blocking, and it still forbids automatic retry.
 */
export function isBlockingAttemptStage(stage: ExecutorAttemptStage): boolean {
  return stage !== "terminal_failure";
}

export function isUnresolvedAttemptStage(stage: ExecutorAttemptStage): boolean {
  return stage === "intent_recorded" || stage === "pending" || stage === "ambiguous";
}

// ---------------------------------------------------------------------------
// Forbidden evidence material (ADR-0006 §3.3, ADR-0007 D6.5)
// ---------------------------------------------------------------------------

const FORBIDDEN_EVIDENCE_KEYS: ReadonlySet<string> = new Set([
  "rootseed",
  "seed",
  "secret",
  "secretkey",
  "privatekey",
  "ikm",
  "inputkeymaterial",
  "transactionxdr",
  "signedtransactionxdr",
  "unsignedtransactionxdr",
  "resultxdr",
  "envelopexdr",
  "xdr",
]);

const STRKEY_SECRET_PATTERN = /^S[A-Z2-7]{55}$/;

/**
 * Recursively finds forbidden evidence material (secret-bearing keys, `S...` StrKey
 * secrets, or transaction XDR fields). Returns sorted dotted paths; empty means safe.
 */
export function findForbiddenEvidenceMaterial(value: unknown): readonly string[] {
  const violations = new Set<string>();
  const seen = new WeakSet<object>();

  const visit = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      if (STRKEY_SECRET_PATTERN.test(node)) {
        violations.add(path);
      }
      return;
    }
    if (typeof node !== "object" || node === null) {
      return;
    }
    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        visit(item, `${path}[${String(index)}]`);
      });
      return;
    }

    for (const [key, child] of Object.entries(node)) {
      const childPath = path.length === 0 ? key : `${path}.${key}`;
      const normalizedKey = key.replace(/[_-]/g, "").toLowerCase();
      if (FORBIDDEN_EVIDENCE_KEYS.has(normalizedKey)) {
        violations.add(childPath);
        continue;
      }
      visit(child, childPath);
    }
  };

  visit(value, "");
  return [...violations].sort();
}

/** Throws when an evidence record carries forbidden material; never redacts silently. */
export function assertEvidenceRecordSafe(record: unknown): void {
  const violations = findForbiddenEvidenceMaterial(record);
  if (violations.length > 0) {
    throw new ExecutorContractError(
      "FORBIDDEN_EVIDENCE_MATERIAL",
      `Evidence record contains forbidden secret/XDR material at: ${violations.join(", ")}.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Attempt history validation (fail closed on corrupt/mismatched evidence)
// ---------------------------------------------------------------------------

export interface ExecutorAttemptHistory {
  readonly version: 1;
  readonly network: SupportedNetwork;
  readonly networkPassphrase: string;
  readonly attempts: readonly TransactionAttemptEvidence[];
}

export type AttemptHistoryIssueCode =
  | "INVALID_HISTORY_SHAPE"
  | "UNSUPPORTED_HISTORY_VERSION"
  | "UNSUPPORTED_NETWORK"
  | "NETWORK_MISMATCH"
  | "NETWORK_PASSPHRASE_MISMATCH"
  | "FORBIDDEN_EVIDENCE_MATERIAL"
  | "INVALID_ATTEMPT_RECORD"
  | "INVALID_ATTEMPT_ID"
  | "DUPLICATE_ATTEMPT_ID"
  | "DUPLICATE_TX_HASH"
  | "INVALID_ATTEMPT_NUMBERING"
  | "INCONSISTENT_IDENTITY_FINGERPRINT"
  | "ATTEMPT_AFTER_NON_TERMINAL_FAILURE"
  | "INVALID_STAGE_EVIDENCE";

export interface AttemptHistoryIssue {
  readonly code: AttemptHistoryIssueCode;
  readonly path: string;
  readonly message: string;
  readonly attemptId?: string;
}

export type AttemptHistoryValidationResult =
  | { readonly ok: true; readonly history: ExecutorAttemptHistory }
  | { readonly ok: false; readonly issues: readonly AttemptHistoryIssue[] };

function pushHistoryIssue(
  issues: AttemptHistoryIssue[],
  code: AttemptHistoryIssueCode,
  path: string,
  message: string,
  attemptId?: string,
): void {
  issues.push({
    code,
    path,
    message: sanitizeErrorMessage(message),
    ...(attemptId !== undefined ? { attemptId } : {}),
  });
}

function readRequiredString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: AttemptHistoryIssue[],
): string | undefined {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.${key}`, `"${key}" must be a non-empty string.`);
    return undefined;
  }
  return value;
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: AttemptHistoryIssue[],
): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.length === 0) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.${key}`, `"${key}" must be a non-empty string when present.`);
    return undefined;
  }
  return value;
}

function readEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  path: string,
  issues: AttemptHistoryIssue[],
): T | undefined {
  const value = record[key];
  if (!isOneOf(value, allowed)) {
    pushHistoryIssue(
      issues,
      "INVALID_ATTEMPT_RECORD",
      `${path}.${key}`,
      `"${key}" must be one of: ${allowed.join(", ")}.`,
    );
    return undefined;
  }
  return value;
}

function readOptionalEnum<T extends string>(
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  path: string,
  issues: AttemptHistoryIssue[],
): T | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isOneOf(value, allowed)) {
    pushHistoryIssue(
      issues,
      "INVALID_ATTEMPT_RECORD",
      `${path}.${key}`,
      `"${key}" must be one of: ${allowed.join(", ")} when present.`,
    );
    return undefined;
  }
  return value;
}

function readOptionalNonNegativeInteger(
  record: Record<string, unknown>,
  key: string,
  path: string,
  issues: AttemptHistoryIssue[],
): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isNonNegativeInteger(value)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.${key}`, `"${key}" must be a non-negative safe integer when present.`);
    return undefined;
  }
  return value;
}

function parseAssetIdentity(
  raw: unknown,
  path: string,
  issues: AttemptHistoryIssue[],
): ExecutorAssetIdentity | undefined {
  if (!isRecord(raw)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", path, "Payment asset must be an object.");
    return undefined;
  }
  for (const key of Object.keys(raw)) {
    if (key !== "kind" && key !== "code" && key !== "issuer") {
      pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.${key}`, "Unknown payment asset field.");
    }
  }
  if (raw["kind"] === "native") {
    if (raw["code"] !== undefined || raw["issuer"] !== undefined) {
      pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", path, "Native payment asset must not carry code or issuer.");
      return undefined;
    }
    return { kind: "native" };
  }
  if (raw["kind"] !== "issued") {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.kind`, 'Payment asset kind must be "native" or "issued".');
    return undefined;
  }
  const code = raw["code"];
  const issuer = raw["issuer"];
  if (typeof code !== "string" || code.length === 0) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.code`, "Issued asset code must be a non-empty string.");
    return undefined;
  }
  if (!isEd25519PublicKey(issuer)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.issuer`, "Issued asset issuer must be a G... public key.");
    return undefined;
  }
  return { kind: "issued", code, issuer };
}

function parsePaymentDetails(
  raw: unknown,
  path: string,
  issues: AttemptHistoryIssue[],
): PaymentEvidenceDetails | undefined {
  if (!isRecord(raw)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", path, "Payment details must be an object.");
    return undefined;
  }
  const allowedPaymentKeys = new Set(["fromAccount", "toAccount", "asset", "amountStroops"]);
  for (const key of Object.keys(raw)) {
    if (!allowedPaymentKeys.has(key)) {
      pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.${key}`, "Unknown payment evidence field.");
    }
  }
  const fromAccount = raw["fromAccount"];
  const toAccount = raw["toAccount"];
  const amountStroops = raw["amountStroops"];
  if (!isEd25519PublicKey(fromAccount)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.fromAccount`, "Payment sender must be a G... public key.");
  }
  if (!isEd25519PublicKey(toAccount)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.toAccount`, "Payment recipient must be a G... public key.");
  }
  if (
    typeof amountStroops !== "string" ||
    !UNSIGNED_INTEGER_PATTERN.test(amountStroops) ||
    BigInt(amountStroops) <= 0n
  ) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.amountStroops`, "Payment amountStroops must be a positive integer string.");
  }
  const asset = parseAssetIdentity(raw["asset"], `${path}.asset`, issues);
  if (
    !isEd25519PublicKey(fromAccount) ||
    !isEd25519PublicKey(toAccount) ||
    typeof amountStroops !== "string" ||
    asset === undefined
  ) {
    return undefined;
  }
  return { fromAccount, toAccount, asset, amountStroops };
}

function collectStageEvidenceIssues(attempt: TransactionAttemptEvidence): readonly string[] {
  const issues: string[] = [];
  switch (attempt.stage) {
    case "intent_recorded":
      if (
        attempt.outcome !== undefined ||
        attempt.sendStatus !== undefined ||
        attempt.getStatus !== undefined ||
        attempt.pollAttempts !== 0
      ) {
        issues.push(
          "intent_recorded attempts must not carry submission outcome/status fields and must have pollAttempts 0.",
        );
      }
      break;
    case "pending":
      if (
        attempt.outcome !== "pending" ||
        (attempt.sendStatus !== "PENDING" && attempt.sendStatus !== "DUPLICATE")
      ) {
        issues.push(
          'pending attempts must have outcome "pending" and sendStatus "PENDING" or "DUPLICATE".',
        );
      }
      if (attempt.getStatus !== undefined && attempt.getStatus !== "NOT_FOUND") {
        issues.push('pending attempts must not carry a terminal getStatus; NOT_FOUND is the only poll observation allowed while pending.');
      }
      break;
    case "ambiguous":
      if (attempt.outcome !== "unknown") {
        issues.push('ambiguous attempts must have outcome "unknown".');
      }
      // An ambiguous record may carry the diagnostic fields of one
      // contradictory or incomplete observation (its status and result code
      // disagree, or evidence is missing), but never an agreeing terminal
      // pair: SUCCESS + txSuccess or FAILED + a non-success code would be
      // terminal evidence, and such a pair must not be assembled from
      // separate observations into a non-terminal record.
      if (attempt.getStatus === "SUCCESS" && attempt.resultCode === "txSuccess") {
        issues.push(
          'ambiguous attempts must not carry agreeing terminal-success evidence (getStatus "SUCCESS" with resultCode "txSuccess").',
        );
      }
      if (
        attempt.getStatus === "FAILED" &&
        attempt.resultCode !== undefined &&
        attempt.resultCode !== "txSuccess"
      ) {
        issues.push(
          'ambiguous attempts must not carry agreeing terminal-failure evidence (getStatus "FAILED" with a non-success resultCode).',
        );
      }
      break;
    case "success":
      if (
        attempt.outcome !== "success" ||
        attempt.getStatus !== "SUCCESS" ||
        attempt.resultCode !== "txSuccess"
      ) {
        issues.push(
          'success attempts require transaction-specific terminal RPC evidence: outcome "success", getStatus "SUCCESS", and resultCode "txSuccess".',
        );
      }
      break;
    case "terminal_failure":
      if (
        attempt.outcome !== "failed" ||
        attempt.resultCode === undefined ||
        attempt.resultCode === "txSuccess" ||
        attempt.getStatus === "SUCCESS"
      ) {
        issues.push(
          'terminal_failure attempts require outcome "failed", a non-success TransactionResult code, and no contradictory SUCCESS getStatus.',
        );
      }
      break;
  }
  return issues;
}

function parseAttemptRecord(
  raw: unknown,
  index: number,
  issues: AttemptHistoryIssue[],
): TransactionAttemptEvidence | undefined {
  const path = `attempts[${String(index)}]`;
  if (!isRecord(raw)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", path, "Attempt record must be an object.");
    return undefined;
  }
  const startIssueCount = issues.length;

  const allowedRecordKeys = new Set([
    "version",
    "attemptId",
    "logicalIntentId",
    "occurrenceId",
    "payloadFingerprint",
    "stepId",
    "stepKind",
    "actionKind",
    "attemptNumber",
    "stage",
    "txHash",
    "sourceAccount",
    "sourceAlias",
    "targetAddress",
    "claimableBalanceIdHex",
    "claimableCreatedAt",
    "transactionSequence",
    "operationTypes",
    "outcome",
    "sendStatus",
    "getStatus",
    "resultCode",
    "ledger",
    "latestLedger",
    "pollAttempts",
    "timeoutSeconds",
    "resubmissionProhibited",
    "recordedAt",
    "updatedAt",
    "payment",
  ]);
  for (const key of Object.keys(raw)) {
    if (!allowedRecordKeys.has(key)) {
      pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.${key}`, "Unknown attempt evidence field.");
    }
  }

  if (raw["version"] !== 1) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.version`, "Attempt record version must be 1.");
  }

  const attemptId = readRequiredString(raw, "attemptId", path, issues);
  const logicalIntentId = readRequiredString(raw, "logicalIntentId", path, issues);
  const occurrenceId = readRequiredString(raw, "occurrenceId", path, issues);
  const payloadFingerprint = readRequiredString(raw, "payloadFingerprint", path, issues);
  const stepId = readRequiredString(raw, "stepId", path, issues);
  const stepKind = readEnum(raw, "stepKind", EXECUTOR_STEP_KINDS, path, issues);
  const actionKind = readEnum(raw, "actionKind", EXECUTOR_ACTION_KINDS, path, issues);
  const stage = readEnum(raw, "stage", EXECUTOR_ATTEMPT_STAGES, path, issues);
  const txHash = readRequiredString(raw, "txHash", path, issues);
  const sourceAccount = readRequiredString(raw, "sourceAccount", path, issues);
  const sourceAlias = readOptionalString(raw, "sourceAlias", path, issues);
  const targetAddress = readOptionalString(raw, "targetAddress", path, issues);
  const claimableBalanceIdHex = readOptionalString(raw, "claimableBalanceIdHex", path, issues);
  if (claimableBalanceIdHex !== undefined &&
      (!/^00000000[0-9a-f]{64}$/.test(claimableBalanceIdHex) || stepKind !== "claimableBalance" ||
        (actionKind !== "createClaimableBalance" && actionKind !== "sponsor"))) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.claimableBalanceIdHex`, "Invalid claimable balance identity.");
  }
  const claimableCreatedAt = readOptionalNonNegativeInteger(raw, "claimableCreatedAt", path, issues);
  if (claimableCreatedAt !== undefined && (claimableCreatedAt === 0 || stepKind !== "claimableBalance" || stage !== "success")) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.claimableCreatedAt`, "Creation time requires a successful claimable balance creation.");
  }
  const transactionSequence = readRequiredString(raw, "transactionSequence", path, issues);
  const resultCode = readOptionalString(raw, "resultCode", path, issues);
  const recordedAt = readRequiredString(raw, "recordedAt", path, issues);
  const updatedAt = readRequiredString(raw, "updatedAt", path, issues);

  const attemptNumber = raw["attemptNumber"];
  if (!Number.isSafeInteger(attemptNumber) || typeof attemptNumber !== "number" || attemptNumber < 1) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.attemptNumber`, "attemptNumber must be a positive safe integer.");
  }

  const pollAttempts = isNonNegativeInteger(raw["pollAttempts"])
    ? raw["pollAttempts"]
    : undefined;
  if (pollAttempts === undefined) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.pollAttempts`, "pollAttempts must be a non-negative safe integer.");
  }

  const outcome = readOptionalEnum(raw, "outcome", EXECUTOR_TRANSACTION_OUTCOMES, path, issues);
  const sendStatus = readOptionalEnum(raw, "sendStatus", EXECUTOR_SEND_STATUSES, path, issues);
  const getStatus = readOptionalEnum(raw, "getStatus", EXECUTOR_GET_STATUSES, path, issues);
  const ledger = readOptionalNonNegativeInteger(raw, "ledger", path, issues);
  const latestLedger = readOptionalNonNegativeInteger(raw, "latestLedger", path, issues);
  const timeoutSeconds = readOptionalNonNegativeInteger(raw, "timeoutSeconds", path, issues);

  if (raw["resubmissionProhibited"] !== true) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.resubmissionProhibited`, "resubmissionProhibited must be true.");
  }

  if (txHash !== undefined && !isHex64(txHash)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.txHash`, "txHash must be a 64-character lowercase hex digest.");
  }
  if (sourceAccount !== undefined && !isEd25519PublicKey(sourceAccount)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.sourceAccount`, "sourceAccount must be a G... public key.");
  }
  if (
    targetAddress !== undefined &&
    !isEd25519PublicKey(targetAddress) &&
    !CONTRACT_ID_PATTERN.test(targetAddress)
  ) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.targetAddress`, "targetAddress must be a G... or C... StrKey.");
  }
  if (transactionSequence !== undefined && !UNSIGNED_INTEGER_PATTERN.test(transactionSequence)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.transactionSequence`, "transactionSequence must be a non-negative integer string.");
  }
  if (recordedAt !== undefined && !isIsoTimestamp(recordedAt)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.recordedAt`, "recordedAt must be an ISO-8601 UTC timestamp.");
  }
  if (updatedAt !== undefined && !isIsoTimestamp(updatedAt)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.updatedAt`, "updatedAt must be an ISO-8601 UTC timestamp.");
  }
  if (
    recordedAt !== undefined &&
    updatedAt !== undefined &&
    isIsoTimestamp(recordedAt) &&
    isIsoTimestamp(updatedAt) &&
    Date.parse(updatedAt) < Date.parse(recordedAt)
  ) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.updatedAt`, "updatedAt must not precede recordedAt.");
  }

  const operationTypesRaw = raw["operationTypes"];
  const operationTypes: string[] | undefined =
    Array.isArray(operationTypesRaw) &&
    operationTypesRaw.length > 0 &&
    operationTypesRaw.every((item): item is string => typeof item === "string" && item.length > 0)
      ? operationTypesRaw
      : undefined;
  if (operationTypes === undefined) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.operationTypes`, "operationTypes must be a non-empty string array.");
  }

  let payment: PaymentEvidenceDetails | undefined;
  if (raw["payment"] !== undefined) {
    payment = parsePaymentDetails(raw["payment"], `${path}.payment`, issues);
  }
  if (stepKind === "payment" && payment === undefined) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.payment`, "Payment attempts require payment evidence details.");
  }
  if (stepKind !== undefined && stepKind !== "payment" && payment !== undefined) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.payment`, "Only payment attempts may carry payment evidence details.");
  }
  if (stepKind !== undefined && actionKind !== undefined && (stepKind === "poolOperation") !== (actionKind === "poolOperation")) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.actionKind`, "Pool attempts require a pool step and action.");
  }
  if (stepKind !== undefined && actionKind !== undefined && (stepKind === "clawback") !== (actionKind === "clawback")) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.actionKind`, "Clawback attempts require a clawback step and action.");
  }
  if (stepKind !== undefined && actionKind !== undefined && (actionKind !== "sponsor" && (stepKind === "offer") !== (actionKind === "offer"))) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.actionKind`, "Offer attempts require an offer step and action.");
  }

  if (stepKind !== undefined && actionKind !== undefined &&
      (stepKind === "sponsorshipRevocation") !== (actionKind === "revokeSponsorship")) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.actionKind`, "Revocation attempts require a revocation step and action.");
  }
  if (actionKind === "sponsor" && stepKind !== undefined &&
      !["account", "accountOptions", "trustline", "dataEntry", "offer", "claimableBalance"].includes(stepKind)) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", `${path}.actionKind`, "Invalid sponsored step kind.");
  }

  if (
    issues.length > startIssueCount ||
    attemptId === undefined ||
    logicalIntentId === undefined ||
    occurrenceId === undefined ||
    payloadFingerprint === undefined ||
    stepId === undefined ||
    stepKind === undefined ||
    actionKind === undefined ||
    stage === undefined ||
    txHash === undefined ||
    sourceAccount === undefined ||
    transactionSequence === undefined ||
    recordedAt === undefined ||
    updatedAt === undefined ||
    typeof attemptNumber !== "number" ||
    !Number.isSafeInteger(attemptNumber) ||
    attemptNumber < 1 ||
    pollAttempts === undefined ||
    operationTypes === undefined
  ) {
    return undefined;
  }

  if (
    !isHex64(logicalIntentId) ||
    !isHex64(occurrenceId) ||
    !isHex64(payloadFingerprint)
  ) {
    pushHistoryIssue(issues, "INVALID_ATTEMPT_RECORD", path, "Identity components must be 64-character lowercase hex digests.");
    return undefined;
  }

  const expectedAttemptId = deriveAttemptId(logicalIntentId, occurrenceId, attemptNumber);
  if (attemptId !== expectedAttemptId) {
    pushHistoryIssue(
      issues,
      "INVALID_ATTEMPT_ID",
      `${path}.attemptId`,
      `attemptId must equal the deterministic value "${expectedAttemptId}".`,
      attemptId,
    );
  }

  const attempt: TransactionAttemptEvidence = {
    version: 1,
    attemptId,
    logicalIntentId,
    occurrenceId,
    payloadFingerprint,
    stepId,
    stepKind,
    actionKind,
    attemptNumber,
    stage,
    txHash,
    sourceAccount,
    ...(sourceAlias !== undefined ? { sourceAlias } : {}),
    ...(targetAddress !== undefined ? { targetAddress } : {}),
    ...(claimableBalanceIdHex !== undefined ? { claimableBalanceIdHex } : {}),
    ...(claimableCreatedAt !== undefined ? { claimableCreatedAt } : {}),
    transactionSequence,
    operationTypes,
    ...(outcome !== undefined ? { outcome } : {}),
    ...(sendStatus !== undefined ? { sendStatus } : {}),
    ...(getStatus !== undefined ? { getStatus } : {}),
    ...(resultCode !== undefined ? { resultCode } : {}),
    ...(ledger !== undefined ? { ledger } : {}),
    ...(latestLedger !== undefined ? { latestLedger } : {}),
    pollAttempts,
    ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
    resubmissionProhibited: true,
    recordedAt,
    updatedAt,
    ...(payment !== undefined ? { payment } : {}),
  };

  for (const message of collectStageEvidenceIssues(attempt)) {
    pushHistoryIssue(issues, "INVALID_STAGE_EVIDENCE", path, message, attempt.attemptId);
  }

  return attempt;
}

/**
 * Validates a raw evidence-store payload against the network the caller is about
 * to mutate. Any issue means the caller MUST fail closed and MUST NOT reset the
 * store (ADR-0007 D6.5).
 */
export function validateAttemptHistory(
  raw: unknown,
  expectedNetwork: SupportedNetwork,
): AttemptHistoryValidationResult {
  const issues: AttemptHistoryIssue[] = [];

  const forbidden = findForbiddenEvidenceMaterial(raw);
  if (forbidden.length > 0) {
    for (const violation of forbidden) {
      pushHistoryIssue(
        issues,
        "FORBIDDEN_EVIDENCE_MATERIAL",
        violation,
        "Evidence store must not contain secrets or signed/unsigned transaction XDR.",
      );
    }
    return { ok: false, issues };
  }

  if (!isRecord(raw)) {
    pushHistoryIssue(issues, "INVALID_HISTORY_SHAPE", "", "Evidence history must be a JSON object.");
    return { ok: false, issues };
  }

  const allowedHistoryKeys = new Set(["version", "network", "networkPassphrase", "attempts"]);
  for (const key of Object.keys(raw)) {
    if (!allowedHistoryKeys.has(key)) {
      pushHistoryIssue(issues, "INVALID_HISTORY_SHAPE", key, "Unknown evidence history field.");
    }
  }

  if (raw["version"] !== 1) {
    pushHistoryIssue(issues, "UNSUPPORTED_HISTORY_VERSION", "version", "Evidence history version must be 1.");
  }

  const network = raw["network"];
  if (typeof network !== "string" || !isSupportedNetworkName(network)) {
    pushHistoryIssue(issues, "UNSUPPORTED_NETWORK", "network", "Evidence history network must be quickstart, testnet, or futurenet.");
  } else if (network !== expectedNetwork) {
    pushHistoryIssue(
      issues,
      "NETWORK_MISMATCH",
      "network",
      `Evidence history network "${network}" does not match the manifest network "${expectedNetwork}".`,
    );
  }

  let expectedPassphrase: string | undefined;
  try {
    expectedPassphrase = getExpectedPassphrase(expectedNetwork);
  } catch {
    pushHistoryIssue(issues, "UNSUPPORTED_NETWORK", "network", "Expected network is not supported.");
  }
  const passphrase = raw["networkPassphrase"];
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    pushHistoryIssue(issues, "INVALID_HISTORY_SHAPE", "networkPassphrase", "networkPassphrase must be a non-empty string.");
  } else if (expectedPassphrase !== undefined && passphrase !== expectedPassphrase) {
    pushHistoryIssue(
      issues,
      "NETWORK_PASSPHRASE_MISMATCH",
      "networkPassphrase",
      "Evidence history passphrase does not match the expected non-mainnet passphrase.",
    );
  }

  const rawAttempts = raw["attempts"];
  if (!Array.isArray(rawAttempts)) {
    pushHistoryIssue(issues, "INVALID_HISTORY_SHAPE", "attempts", "attempts must be an array.");
    return { ok: false, issues };
  }

  const attempts: TransactionAttemptEvidence[] = [];
  for (const [index, rawAttempt] of rawAttempts.entries()) {
    const parsed = parseAttemptRecord(rawAttempt, index, issues);
    if (parsed !== undefined) {
      attempts.push(parsed);
    }
  }

  const seenAttemptIds = new Map<string, TransactionAttemptEvidence>();
  const seenTxHashes = new Map<string, TransactionAttemptEvidence>();
  for (const attempt of attempts) {
    const priorId = seenAttemptIds.get(attempt.attemptId);
    if (priorId !== undefined) {
      pushHistoryIssue(
        issues,
        "DUPLICATE_ATTEMPT_ID",
        "attempts",
        `Duplicate attemptId "${attempt.attemptId}".`,
        attempt.attemptId,
      );
    } else {
      seenAttemptIds.set(attempt.attemptId, attempt);
    }
    const priorHash = seenTxHashes.get(attempt.txHash);
    if (priorHash !== undefined) {
      pushHistoryIssue(
        issues,
        "DUPLICATE_TX_HASH",
        "attempts",
        `Duplicate txHash "${attempt.txHash}" across attempts.`,
        attempt.attemptId,
      );
    } else {
      seenTxHashes.set(attempt.txHash, attempt);
    }
  }

  const grouped = new Map<string, TransactionAttemptEvidence[]>();
  for (const attempt of attempts) {
    const key = `${attempt.logicalIntentId}:${attempt.occurrenceId}`;
    const existing = grouped.get(key);
    if (existing === undefined) {
      grouped.set(key, [attempt]);
    } else {
      existing.push(attempt);
    }
  }

  for (const [key, group] of [...grouped.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const ordered = [...group].sort((a, b) => a.attemptNumber - b.attemptNumber);
    for (const [position, attempt] of ordered.entries()) {
      if (attempt.attemptNumber !== position + 1) {
        pushHistoryIssue(
          issues,
          "INVALID_ATTEMPT_NUMBERING",
          "attempts",
          `Attempt numbers for identity "${key}" must be contiguous from 1.`,
          attempt.attemptId,
        );
        break;
      }
    }

    const fingerprints = new Set(ordered.map((attempt) => attempt.payloadFingerprint));
    if (fingerprints.size > 1) {
      pushHistoryIssue(
        issues,
        "INCONSISTENT_IDENTITY_FINGERPRINT",
        "attempts",
        `Identity "${key}" has attempts with inconsistent payload fingerprints; this is a blocking identity conflict.`,
        ordered[0]?.attemptId,
      );
    }

    for (let position = 0; position < ordered.length - 1; position++) {
      const attempt = ordered[position];
      if (attempt !== undefined && attempt.stage !== "terminal_failure") {
        pushHistoryIssue(
          issues,
          "ATTEMPT_AFTER_NON_TERMINAL_FAILURE",
          "attempts",
          `Identity "${key}" has attempt ${String(attempt.attemptNumber)} in stage "${attempt.stage}" followed by a later attempt; only terminal failure may be re-authorized.`,
          attempt.attemptId,
        );
        break;
      }
    }

    const updatedTimes = ordered.map((attempt) => Date.parse(attempt.updatedAt));
    const sortedTimes = [...updatedTimes].sort((a, b) => a - b);
    if (updatedTimes.join("\n") !== sortedTimes.join("\n")) {
      pushHistoryIssue(
        issues,
        "INVALID_STAGE_EVIDENCE",
        "attempts",
        `Attempt updatedAt timestamps for identity "${key}" must be non-decreasing.`,
        ordered[0]?.attemptId,
      );
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const canonicalAttempts = [...attempts].sort((a, b) => {
    if (a.logicalIntentId !== b.logicalIntentId) {
      return a.logicalIntentId < b.logicalIntentId ? -1 : 1;
    }
    if (a.occurrenceId !== b.occurrenceId) {
      return a.occurrenceId < b.occurrenceId ? -1 : 1;
    }
    return a.attemptNumber - b.attemptNumber;
  });

  return {
    ok: true,
    history: {
      version: 1,
      network: expectedNetwork,
      networkPassphrase: expectedPassphrase ?? "",
      attempts: canonicalAttempts,
    },
  };
}

// ---------------------------------------------------------------------------
// Attempt transitions (append-only, terminal stages are immutable)
// ---------------------------------------------------------------------------

const ALLOWED_ATTEMPT_TRANSITIONS: Readonly<
  Record<ExecutorAttemptStage, readonly ExecutorAttemptStage[]>
> = {
  intent_recorded: ["pending", "ambiguous", "success", "terminal_failure"],
  pending: ["pending", "ambiguous", "success", "terminal_failure"],
  ambiguous: ["ambiguous", "success", "terminal_failure"],
  success: [],
  terminal_failure: [],
};

export type AttemptTransitionIssueCode =
  | "STAGE_REGRESSION"
  | "TERMINAL_STAGE_IMMUTABLE"
  | "POLL_ATTEMPTS_DECREASED"
  | "UPDATED_AT_REGRESSION"
  | "SEND_STATUS_CHANGED"
  | "INVALID_STAGE_EVIDENCE"
  | "FORBIDDEN_EVIDENCE_MATERIAL";

export interface AttemptTransitionIssue {
  readonly code: AttemptTransitionIssueCode;
  readonly message: string;
}

export interface AttemptTransitionInput {
  readonly claimableCreatedAt?: number;
  readonly stage: ExecutorAttemptStage;
  readonly outcome?: ExecutorTransactionOutcome;
  readonly sendStatus?: ExecutorSendStatus;
  readonly getStatus?: ExecutorGetStatus;
  readonly resultCode?: string;
  readonly ledger?: number;
  readonly latestLedger?: number;
  readonly pollAttempts: number;
  readonly updatedAt: string;
  /**
   * When true, the transition input is a complete observation snapshot:
   * fields among `getStatus`, `resultCode`, `ledger`, and `latestLedger`
   * that the new observation omits are cleared rather than inherited from
   * the previous record, so terminal-evidence fragments from separate
   * observations can never be assembled into one record. `sendStatus` is
   * submit-path evidence and is never cleared by a snapshot. When omitted
   * or false, omitted observation fields retain their previous values
   * (the submit-path semantics, where transitions originate from a fresh
   * intent record that carries no observation fields).
   */
  readonly observationSnapshot?: boolean;
}

export type AttemptTransitionResult =
  | { readonly ok: true; readonly attempt: TransactionAttemptEvidence }
  | { readonly ok: false; readonly issues: readonly AttemptTransitionIssue[] };

/**
 * Computes the next immutable evidence record for an attempt. Never changes the
 * transaction hash, sequence, source, identity components, or attempt number.
 */
export function transitionAttempt(
  current: TransactionAttemptEvidence,
  input: AttemptTransitionInput,
): AttemptTransitionResult {
  const issues: AttemptTransitionIssue[] = [];

  const allowed = ALLOWED_ATTEMPT_TRANSITIONS[current.stage];
  if (allowed.length === 0) {
    issues.push({
      code: "TERMINAL_STAGE_IMMUTABLE",
      message: `Attempt "${current.attemptId}" is already terminal (${current.stage}) and cannot transition.`,
    });
  } else if (!allowed.includes(input.stage)) {
    issues.push({
      code: "STAGE_REGRESSION",
      message: `Attempt "${current.attemptId}" cannot transition from "${current.stage}" to "${input.stage}".`,
    });
  }

  if (input.pollAttempts < current.pollAttempts) {
    issues.push({
      code: "POLL_ATTEMPTS_DECREASED",
      message: "pollAttempts must be non-decreasing.",
    });
  }
  if (!isIsoTimestamp(input.updatedAt)) {
    issues.push({
      code: "INVALID_STAGE_EVIDENCE",
      message: "updatedAt must be a valid ISO-8601 UTC timestamp.",
    });
  }
  if (
    isIsoTimestamp(current.updatedAt) &&
    isIsoTimestamp(input.updatedAt) &&
    Date.parse(input.updatedAt) < Date.parse(current.updatedAt)
  ) {
    issues.push({
      code: "UPDATED_AT_REGRESSION",
      message: "updatedAt must be non-decreasing.",
    });
  }
  if (
    current.sendStatus !== undefined &&
    input.sendStatus !== undefined &&
    current.sendStatus !== input.sendStatus
  ) {
    issues.push({
      code: "SEND_STATUS_CHANGED",
      message: `sendStatus is immutable once recorded ("${current.sendStatus}" -> "${input.sendStatus}").`,
    });
  }

  const base: { -readonly [Key in keyof TransactionAttemptEvidence]: TransactionAttemptEvidence[Key] } =
    { ...current };
  if (input.observationSnapshot === true) {
    delete base.getStatus;
    delete base.resultCode;
    delete base.ledger;
    delete base.latestLedger;
  }
  const next: TransactionAttemptEvidence = {
    ...base,
    ...(input.claimableCreatedAt !== undefined ? { claimableCreatedAt: input.claimableCreatedAt } : {}),
    stage: input.stage,
    pollAttempts: input.pollAttempts,
    updatedAt: input.updatedAt,
    ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
    ...(input.sendStatus !== undefined ? { sendStatus: input.sendStatus } : {}),
    ...(input.getStatus !== undefined ? { getStatus: input.getStatus } : {}),
    ...(input.resultCode !== undefined ? { resultCode: input.resultCode } : {}),
    ...(input.ledger !== undefined ? { ledger: input.ledger } : {}),
    ...(input.latestLedger !== undefined ? { latestLedger: input.latestLedger } : {}),
  };

  if (input.claimableCreatedAt !== undefined &&
      (!Number.isSafeInteger(input.claimableCreatedAt) || input.claimableCreatedAt <= 0 ||
        current.stepKind !== "claimableBalance" || input.stage !== "success")) {
    issues.push({ code: "INVALID_STAGE_EVIDENCE", message: "Creation time requires a successful claimable balance creation." });
  }
  for (const message of collectStageEvidenceIssues(next)) {
    issues.push({ code: "INVALID_STAGE_EVIDENCE", message });
  }

  const forbidden = findForbiddenEvidenceMaterial(next);
  if (forbidden.length > 0) {
    issues.push({
      code: "FORBIDDEN_EVIDENCE_MATERIAL",
      message: `Transitioned evidence contains forbidden material at: ${forbidden.join(", ")}.`,
    });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, attempt: next };
}

// ---------------------------------------------------------------------------
// New payment attempt policy (ADR-0007 D6.2/D6.3)
// ---------------------------------------------------------------------------

export type NewAttemptBlockedBasis =
  | "payment_opt_in_required"
  | "prior_attempt_unresolved"
  | "prior_attempt_succeeded"
  | "terminal_failure_requires_deliberate_reauthorization"
  | "payload_fingerprint_conflict"
  | "possible_identity_rename_bypass"
  | "unmatched_prior_payment_history";

export type NewPaymentAttemptDecision =
  | {
      readonly allowed: true;
      readonly attemptNumber: number;
      readonly basis: "first_attempt" | "terminal_failure_reauthorized";
    }
  | {
      readonly allowed: false;
      readonly basis: NewAttemptBlockedBasis;
      readonly blockingAttemptId?: string;
    };

export interface NewPaymentAttemptPolicyInput {
  readonly identity: PaymentIdentity;
  /** Validated attempt history (see {@link validateAttemptHistory}). */
  readonly attempts: readonly TransactionAttemptEvidence[];
  readonly allowPayments: boolean;
  /** True only for an explicit later invocation after proven terminal failure. */
  readonly deliberateReauthorization: boolean;
  /**
   * Every identity in the current manifest. Used to distinguish a genuine new
   * identical payment from a rename bypass; defaults to just this identity.
   */
  readonly currentIdentities?: readonly PaymentIdentity[];
  /**
   * Explicit per-identity authorizations to treat recorded payment history with
   * no matching current identity as replaced. Only the exact
   * `logicalIntentId + occurrenceId` keys listed here are authorized; every
   * other unmatched prior payment remains blocked. Authorization never
   * discards prior attempt records; it only permits the new attempt.
   */
  readonly authorizedUnmatchedPaymentHistories?: readonly UnmatchedPaymentHistoryAuthorization[];
}

/**
 * Decides whether a new payment attempt may be created.
 *
 * Never permits automatic retry: an unresolved or successful prior attempt blocks,
 * and a terminal failure requires both `--allow-payments` and explicit deliberate
 * re-authorization. A payload change under a recorded intent is always a conflict.
 */
export function evaluateNewPaymentAttempt(
  input: NewPaymentAttemptPolicyInput,
): NewPaymentAttemptDecision {
  const matching = input.attempts
    .filter(
      (attempt) =>
        attempt.logicalIntentId === input.identity.logicalIntentId &&
        attempt.occurrenceId === input.identity.occurrenceId,
    )
    .sort((a, b) => a.attemptNumber - b.attemptNumber);

  const mismatched = matching.find(
    (attempt) => attempt.payloadFingerprint !== input.identity.payloadFingerprint,
  );
  if (mismatched !== undefined) {
    return {
      allowed: false,
      basis: "payload_fingerprint_conflict",
      blockingAttemptId: mismatched.attemptId,
    };
  }

  const currentIdentities = input.currentIdentities ?? [input.identity];
  const unmatchedPrior = findUnmatchedPriorPaymentHistory(input.attempts, currentIdentities);
  const authorizedKeys = new Set(
    (input.authorizedUnmatchedPaymentHistories ?? []).map((authorization) =>
      unmatchedPaymentHistoryAuthorizationKey(authorization),
    ),
  );
  const unauthorizedUnmatched = unmatchedPrior.filter(
    (unmatched) => !authorizedKeys.has(identityKey(unmatched)),
  );
  const firstUnauthorizedAttemptId = unauthorizedUnmatched[0]?.priorAttemptIds[0];

  const latest = matching[matching.length - 1];
  if (latest === undefined) {
    const currentKeys = new Set(currentIdentities.map((identity) => identityKey(identity)));
    const fingerprintPriors = input.attempts.filter(
      (attempt) => attempt.payloadFingerprint === input.identity.payloadFingerprint,
    );
    const blockingPrior = fingerprintPriors[0];
    const renameBypass =
      blockingPrior !== undefined &&
      fingerprintPriors.every((prior) => !currentKeys.has(identityKey(prior)));
    const renameAuthorized =
      renameBypass &&
      fingerprintPriors.every((prior) => authorizedKeys.has(identityKey(prior)));
    if (renameBypass && !renameAuthorized) {
      return {
        allowed: false,
        basis: "possible_identity_rename_bypass",
        blockingAttemptId: blockingPrior.attemptId,
      };
    }
    if (unauthorizedUnmatched.length > 0) {
      return {
        allowed: false,
        basis: "unmatched_prior_payment_history",
        ...(firstUnauthorizedAttemptId !== undefined
          ? { blockingAttemptId: firstUnauthorizedAttemptId }
          : {}),
      };
    }
    return input.allowPayments
      ? { allowed: true, attemptNumber: 1, basis: "first_attempt" }
      : { allowed: false, basis: "payment_opt_in_required" };
  }

  if (unauthorizedUnmatched.length > 0) {
    return {
      allowed: false,
      basis: "unmatched_prior_payment_history",
      ...(firstUnauthorizedAttemptId !== undefined
        ? { blockingAttemptId: firstUnauthorizedAttemptId }
        : {}),
    };
  }

  switch (latest.stage) {
    case "intent_recorded":
    case "pending":
    case "ambiguous":
      return {
        allowed: false,
        basis: "prior_attempt_unresolved",
        blockingAttemptId: latest.attemptId,
      };
    case "success":
      return {
        allowed: false,
        basis: "prior_attempt_succeeded",
        blockingAttemptId: latest.attemptId,
      };
    case "terminal_failure":
      if (!input.allowPayments) {
        return {
          allowed: false,
          basis: "payment_opt_in_required",
          blockingAttemptId: latest.attemptId,
        };
      }
      if (!input.deliberateReauthorization) {
        return {
          allowed: false,
          basis: "terminal_failure_requires_deliberate_reauthorization",
          blockingAttemptId: latest.attemptId,
        };
      }
      return {
        allowed: true,
        attemptNumber: latest.attemptNumber + 1,
        basis: "terminal_failure_reauthorized",
      };
  }
}

// ---------------------------------------------------------------------------
// Deterministic wave scheduling (ADR-0007 §3, D6.2)
// ---------------------------------------------------------------------------

export type ExecutorDiagnosticCode =
  | "EXECUTOR_INCONSISTENT_INPUT"
  | "EXECUTOR_UNKNOWN_REQUIRED_RESOURCE"
  | "EXECUTOR_UNACTIONABLE_RESOURCE"
  | "EXECUTOR_PRIOR_ATTEMPT_UNRESOLVED"
  | "EXECUTOR_PAYMENT_OPT_IN_REQUIRED"
  | "EXECUTOR_PAYMENT_IDENTITY_REQUIRED"
  | "EXECUTOR_PAYMENT_IDENTITY_CONFLICT"
  | "EXECUTOR_PAYMENT_ATTEMPT_BLOCKING"
  | "EXECUTOR_PAYMENT_REAUTHORIZATION_REQUIRED"
  | "EXECUTOR_UNMATCHED_PAYMENT_HISTORY";

export interface ExecutorDiagnostic {
  readonly severity: "info" | "warning" | "error";
  readonly phase: "executor";
  readonly code: ExecutorDiagnosticCode;
  readonly message: string;
  readonly stepId?: string;
  readonly path?: string;
  /** Prior payment intent this diagnostic concerns, when applicable. */
  readonly logicalIntentId?: string;
  /** Prior payment occurrence this diagnostic concerns, when applicable. */
  readonly occurrenceId?: string;
  /** True when the run must abort before any mutation. */
  readonly blocksRun: boolean;
}

function createExecutorDiagnostic(
  code: ExecutorDiagnosticCode,
  severity: ExecutorDiagnostic["severity"],
  message: string,
  options: {
    readonly stepId?: string;
    readonly path?: string;
    readonly logicalIntentId?: string;
    readonly occurrenceId?: string;
    readonly blocksRun: boolean;
  },
): ExecutorDiagnostic {
  return {
    severity,
    phase: "executor",
    code,
    message: sanitizeErrorMessage(message),
    ...(options.stepId !== undefined ? { stepId: options.stepId } : {}),
    ...(options.path !== undefined ? { path: options.path } : {}),
    ...(options.logicalIntentId !== undefined ? { logicalIntentId: options.logicalIntentId } : {}),
    ...(options.occurrenceId !== undefined ? { occurrenceId: options.occurrenceId } : {}),
    blocksRun: options.blocksRun,
  };
}

export interface ExecutorSchedulingPolicy {
  /** ADR-0007 D3.1: without this, payment steps are never scheduled. */
  readonly allowPayments: boolean;
  /** ADR-0007 D6.3: explicit later re-authorization after proven terminal failure. */
  readonly deliberatePaymentReauthorization: boolean;
  /**
   * Explicit per-identity authorizations to treat recorded payment history with
   * no matching current identity as replaced (removal, rename, or rename plus
   * payload change). Required: callers must choose deliberately, listing the
   * exact `logicalIntentId + occurrenceId` keys authorized. Authorizing one
   * identity never authorizes another; authorization never discards prior
   * attempt records.
   */
  readonly authorizedUnmatchedPaymentHistories: readonly UnmatchedPaymentHistoryAuthorization[];
}

export type ExecutorStepDisposition =
  | "execute"
  | "skip_present"
  | "skip_derived"
  | "blocked";

export interface ExecutorStepDecision {
  readonly stepId: string;
  readonly stepKind: ExecutionPlanStepKind;
  readonly path: string;
  readonly wave: number;
  readonly actionKind: PlannedActionKind;
  readonly disposition: ExecutorStepDisposition;
  readonly blockReason?: ExecutorDiagnosticCode;
  readonly paymentIdentity?: PaymentIdentity;
}

export interface ExecutorWave {
  readonly wave: number;
  readonly stepIds: readonly string[];
}

export interface ExecutorScheduleResult {
  readonly preflight: "proceed" | "abort";
  readonly waves: readonly ExecutorWave[];
  readonly decisions: readonly ExecutorStepDecision[];
  readonly diagnostics: readonly ExecutorDiagnostic[];
}

export interface ExecutorReconciliationView {
  readonly network: SupportedNetwork;
  readonly steps: readonly ReconciledPlanStep[];
}

export interface ScheduleExecutionWavesInput {
  /** Offer steps authorized by the caller after validating attempt history. */
  readonly authorizedOfferSteps?: ReadonlySet<string>;
  readonly authorizedClawbackSteps?: ReadonlySet<string>;
  readonly authorizedSponsorshipRevocations?: ReadonlySet<string>;
  readonly authorizedSponsorshipSteps?: ReadonlySet<string>;
  readonly authorizedPoolSteps?: ReadonlySet<string>;
  readonly plan: ExecutionPlan;
  readonly reconciliation: ExecutorReconciliationView;
  /**
   * Three-part identities keyed by planner step id. Required for every payment
   * step; derived by the CLI from resolved public keys (Task 2).
   */
  readonly paymentIdentities?: ReadonlyMap<string, PaymentIdentity>;
  /** Validated attempt history (see {@link validateAttemptHistory}). */
  readonly attempts?: readonly TransactionAttemptEvidence[];
  readonly policy: ExecutorSchedulingPolicy;
}

function mapBlockedPaymentBasis(
  basis: NewAttemptBlockedBasis,
): ExecutorDiagnosticCode {
  switch (basis) {
    case "payment_opt_in_required":
      return "EXECUTOR_PAYMENT_OPT_IN_REQUIRED";
    case "prior_attempt_unresolved":
      return "EXECUTOR_PAYMENT_ATTEMPT_BLOCKING";
    case "prior_attempt_succeeded":
      return "EXECUTOR_PAYMENT_ATTEMPT_BLOCKING";
    case "terminal_failure_requires_deliberate_reauthorization":
      return "EXECUTOR_PAYMENT_REAUTHORIZATION_REQUIRED";
    case "payload_fingerprint_conflict":
      return "EXECUTOR_PAYMENT_IDENTITY_CONFLICT";
    case "possible_identity_rename_bypass":
      return "EXECUTOR_PAYMENT_IDENTITY_CONFLICT";
    case "unmatched_prior_payment_history":
      return "EXECUTOR_UNMATCHED_PAYMENT_HISTORY";
  }
}

/**
 * Builds deterministic execution waves from a plan and reconciliation report.
 *
 * Preflight aborts before any mutation when a required non-payment resource is
 * `unknown` or unactionable, when a prior submitted attempt is unresolved, or when a
 * recorded payment intent conflicts with the current payload (ADR-0007 §3, D6.2).
 * Payment opt-in/success/terminal-failure blocks affect only that payment step.
 */
export function scheduleExecutionWaves(
  input: ScheduleExecutionWavesInput,
): ExecutorScheduleResult {
  const diagnostics: ExecutorDiagnostic[] = [];
  const decisions: ExecutorStepDecision[] = [];

  const attempts = input.attempts ?? [];
  const unresolvedAttempts = attempts
    .filter((attempt) => isUnresolvedAttemptStage(attempt.stage))
    .sort((a, b) => (a.attemptId < b.attemptId ? -1 : 1));
  if (unresolvedAttempts.length > 0) {
    diagnostics.push(
      createExecutorDiagnostic(
        "EXECUTOR_PRIOR_ATTEMPT_UNRESOLVED",
        "error",
        `${String(unresolvedAttempts.length)} prior transaction attempt(s) have no terminal outcome and must be resolved read-only before any mutation: ${unresolvedAttempts.map((attempt) => attempt.attemptId).join(", ")}.`,
        { blocksRun: true },
      ),
    );
  }

  const currentPaymentIdentities = [...(input.paymentIdentities?.values() ?? [])];
  const unmatchedPriorPaymentHistory = findUnmatchedPriorPaymentHistory(
    attempts,
    currentPaymentIdentities,
  );
  const authorizedUnmatchedKeys = new Set(
    input.policy.authorizedUnmatchedPaymentHistories.map((authorization) =>
      unmatchedPaymentHistoryAuthorizationKey(authorization),
    ),
  );
  for (const unmatched of unmatchedPriorPaymentHistory) {
    if (authorizedUnmatchedKeys.has(identityKey(unmatched))) {
      continue;
    }
    diagnostics.push(
      createExecutorDiagnostic(
        "EXECUTOR_UNMATCHED_PAYMENT_HISTORY",
        "error",
        `Recorded payment history for intent "${unmatched.logicalIntentId}" occurrence "${unmatched.occurrenceId}" has no matching current payment identity; explicit authorization is required before it can be treated as replaced. Prior attempts are preserved: ${unmatched.priorAttemptIds.join(", ")}.`,
        {
          logicalIntentId: unmatched.logicalIntentId,
          occurrenceId: unmatched.occurrenceId,
          blocksRun: true,
        },
      ),
    );
  }

  const reconciledById = new Map(
    input.reconciliation.steps.map((reconciled) => [reconciled.step.id, reconciled]),
  );

  if (input.reconciliation.network !== input.plan.network) {
    diagnostics.push(
      createExecutorDiagnostic(
        "EXECUTOR_INCONSISTENT_INPUT",
        "error",
        `Reconciliation network "${input.reconciliation.network}" does not match plan network "${input.plan.network}".`,
        { blocksRun: true },
      ),
    );
  }

  for (const step of input.plan.steps) {
    const reconciled = reconciledById.get(step.id);
    if (reconciled === undefined) {
      diagnostics.push(
        createExecutorDiagnostic(
          "EXECUTOR_INCONSISTENT_INPUT",
          "error",
          `Plan step "${step.id}" is absent from the reconciliation report.`,
          { stepId: step.id, path: step.path, blocksRun: true },
        ),
      );
      decisions.push({
        stepId: step.id,
        stepKind: step.kind,
        path: step.path,
        wave: step.wave,
        actionKind: "none",
        disposition: "blocked",
        blockReason: "EXECUTOR_INCONSISTENT_INPUT",
      });
      continue;
    }

    if (step.sponsorship !== undefined) {
      if (reconciled.status === "present") {
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: "none", disposition: "skip_present" });
        continue;
      }
      if (input.authorizedSponsorshipSteps?.has(step.id) && input.policy.allowPayments &&
          reconciled.status === "missing" && reconciled.action.kind === "sponsor") {
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: "sponsor", disposition: "execute" });
        continue;
      }
      diagnostics.push(createExecutorDiagnostic("EXECUTOR_UNACTIONABLE_RESOURCE", "error",
        `Sponsored step "${step.id}" requires atomic sponsorship evidence.`,
        { stepId: step.id, path: step.path, blocksRun: true }));
      decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
        actionKind: reconciled.action.kind, disposition: "blocked", blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE" });
      continue;
    }

    if (step.kind === "sponsorshipRevocation" && reconciled.status !== "present") {
      if (input.authorizedSponsorshipRevocations?.has(step.id) && input.policy.allowPayments &&
          reconciled.status === "missing" && reconciled.action.kind === "revokeSponsorship") {
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: "revokeSponsorship", disposition: "execute" });
      } else {
        diagnostics.push(createExecutorDiagnostic("EXECUTOR_UNACTIONABLE_RESOURCE", "error",
          `Sponsorship revocation "${step.id}" requires verified history and payment opt-in.`,
          { stepId: step.id, path: step.path, blocksRun: true }));
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: reconciled.action.kind, disposition: "blocked", blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE" });
      }
      continue;
    }

    if (step.kind === "poolOperation" && reconciled.status !== "present") {
      if (input.authorizedPoolSteps?.has(step.id) && input.policy.allowPayments &&
          reconciled.action.kind === "poolOperation" && reconciled.status === "missing") {
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: reconciled.action.kind, disposition: "execute" });
      } else {
        diagnostics.push(createExecutorDiagnostic("EXECUTOR_UNACTIONABLE_RESOURCE", "error",
          `Pool step "${step.id}" requires payment opt-in and verified attempt-history authorization.`,
          { stepId: step.id, path: step.path, blocksRun: true }));
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: reconciled.action.kind, disposition: "blocked", blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE" });
      }
      continue;
    }

    if (step.kind === "clawback" && reconciled.status !== "present") {
      if (input.authorizedClawbackSteps?.has(step.id) && input.policy.allowPayments &&
          reconciled.action.kind === "clawback" && reconciled.status === "missing") {
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: reconciled.action.kind, disposition: "execute" });
      } else {
        diagnostics.push(createExecutorDiagnostic(
          "EXECUTOR_UNACTIONABLE_RESOURCE", "error",
          `Clawback step "${step.id}" requires payment opt-in and verified attempt-history authorization.`,
          { stepId: step.id, path: step.path, blocksRun: true },
        ));
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: reconciled.action.kind, disposition: "blocked", blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE" });
      }
      continue;
    }

    if (step.kind === "asset") {
      decisions.push({
        stepId: step.id,
        stepKind: step.kind,
        path: step.path,
        wave: step.wave,
        actionKind: reconciled.action.kind,
        disposition: "skip_derived",
      });
      continue;
    }

    if (step.kind === "payment") {
      const identity = input.paymentIdentities?.get(step.id);
      if (identity === undefined) {
        diagnostics.push(
          createExecutorDiagnostic(
            "EXECUTOR_PAYMENT_IDENTITY_REQUIRED",
            "error",
            `Payment step "${step.id}" has no recorded three-part identity; refusing to schedule it.`,
            { stepId: step.id, path: step.path, blocksRun: true },
          ),
        );
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "blocked",
          blockReason: "EXECUTOR_PAYMENT_IDENTITY_REQUIRED",
        });
        continue;
      }

      const attemptDecision = evaluateNewPaymentAttempt({
        identity,
        attempts,
        allowPayments: input.policy.allowPayments,
        deliberateReauthorization: input.policy.deliberatePaymentReauthorization,
        currentIdentities: currentPaymentIdentities,
        authorizedUnmatchedPaymentHistories: input.policy.authorizedUnmatchedPaymentHistories,
      });

      if (attemptDecision.allowed) {
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "execute",
          paymentIdentity: identity,
        });
      } else {
        const code = mapBlockedPaymentBasis(attemptDecision.basis);
        const blockingSuffix =
          attemptDecision.blockingAttemptId !== undefined
            ? ` Blocking attempt: ${attemptDecision.blockingAttemptId}.`
            : "";
        diagnostics.push(
          createExecutorDiagnostic(
            code,
            "error",
            `Payment step "${step.id}" is blocked (${attemptDecision.basis}).${blockingSuffix}`,
            {
              stepId: step.id,
              path: step.path,
              blocksRun:
                code === "EXECUTOR_PAYMENT_IDENTITY_CONFLICT" ||
                code === "EXECUTOR_UNMATCHED_PAYMENT_HISTORY",
            },
          ),
        );
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "blocked",
          blockReason: code,
          paymentIdentity: identity,
        });
      }
      continue;
    }

    if (step.kind === "offer" && reconciled.action.kind !== "none" &&
        (!input.authorizedOfferSteps?.has(step.id) || !input.policy.allowPayments ||
          reconciled.action.kind !== "offer")) {
      // Offer requests require attempt-history authorization before execution.
      // Reject caller-supplied actions without authorization and payment opt-in.
      diagnostics.push(createExecutorDiagnostic(
        "EXECUTOR_UNACTIONABLE_RESOURCE", "error",
        `Offer step "${step.id}" requires offer attempt-history scheduling before mutation.`,
        { stepId: step.id, path: step.path, blocksRun: true },
      ));
      decisions.push({
        stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
        actionKind: reconciled.action.kind, disposition: "blocked",
        blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE",
      });
      continue;
    }

    if (step.kind === "pathPayment") {
      // A confirmed path never schedules a second send. This is replay
      // exclusion only. The CLI verifies XDR before discharging the step.
      const prior = attempts.filter((a) => a.stepKind === "pathPayment" && a.stepId === step.id);
      if (prior.length > 0) {
        const verifiedStage = prior.length === 1 && prior[0]?.stage === "success";
        diagnostics.push(createExecutorDiagnostic("EXECUTOR_PAYMENT_ATTEMPT_BLOCKING",
          verifiedStage ? "warning" : "error", `Path payment "${step.id}" already has a recorded attempt.`,
          { stepId: step.id, path: step.path, blocksRun: !verifiedStage }));
        decisions.push({ stepId: step.id, stepKind: step.kind, path: step.path, wave: step.wave,
          actionKind: "none", disposition: "blocked", blockReason: "EXECUTOR_PAYMENT_ATTEMPT_BLOCKING" });
      } else if (!input.policy.allowPayments) {
        diagnostics.push(
          createExecutorDiagnostic(
            "EXECUTOR_PAYMENT_OPT_IN_REQUIRED",
            "error",
            `Path payment step "${step.id}" moves value and requires explicit payment authorization (--allow-payments).`,
            { stepId: step.id, path: step.path, blocksRun: false },
          ),
        );
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "blocked",
          blockReason: "EXECUTOR_PAYMENT_OPT_IN_REQUIRED",
        });
      } else {
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "execute",
        });
      }
      continue;
    }

    if (
      step.kind === "claimableBalance" &&
      reconciled.action.kind === "createClaimableBalance" &&
      !input.policy.allowPayments
    ) {
      // ADR-0009 D6: creating a claimable balance moves value (source is
      // debited into the entry), so it is gated like a payment. The
      // payment-opt-in diagnostic code is reused for this block; claim
      // steps are receipts and are not opt-in gated.
      diagnostics.push(
        createExecutorDiagnostic(
          "EXECUTOR_PAYMENT_OPT_IN_REQUIRED",
          "error",
          `Claimable balance create step "${step.id}" moves value and requires explicit payment authorization (--allow-payments).`,
          { stepId: step.id, path: step.path, blocksRun: false },
        ),
      );
      decisions.push({
        stepId: step.id,
        stepKind: step.kind,
        path: step.path,
        wave: step.wave,
        actionKind: reconciled.action.kind,
        disposition: "blocked",
        blockReason: "EXECUTOR_PAYMENT_OPT_IN_REQUIRED",
      });
      continue;
    }

    if (reconciled.status === "unknown") {
      // NOTE: account options that set only `inflationDest` currently reconcile as
      // `unknown` because the reconciler does not compare the decoded value. Per the
      // agreed P2-3 scope this is deferred to wave-backlog draft 023 (unpublished;
      // not GitHub issue #23, which is closed); the strict abort
      // below is the safe behavior until then.
      diagnostics.push(
        createExecutorDiagnostic(
          "EXECUTOR_UNKNOWN_REQUIRED_RESOURCE",
          "error",
          `Required resource "${step.id}" is unknown (${reconciled.reasons[0] ?? "incomplete RPC observation"}); aborting before mutation (ADR-0007 §3).`,
          { stepId: step.id, path: step.path, blocksRun: true },
        ),
      );
      decisions.push({
        stepId: step.id,
        stepKind: step.kind,
        path: step.path,
        wave: step.wave,
        actionKind: reconciled.action.kind,
        disposition: "blocked",
        blockReason: "EXECUTOR_UNKNOWN_REQUIRED_RESOURCE",
      });
      continue;
    }

    if (reconciled.action.kind === "none") {
      if (reconciled.status === "present") {
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "skip_present",
        });
      } else {
        diagnostics.push(
          createExecutorDiagnostic(
            "EXECUTOR_UNACTIONABLE_RESOURCE",
            "error",
            `Resource "${step.id}" is ${reconciled.status} with no executable action; resolve it before mutation.`,
            { stepId: step.id, path: step.path, blocksRun: true },
          ),
        );
        decisions.push({
          stepId: step.id,
          stepKind: step.kind,
          path: step.path,
          wave: step.wave,
          actionKind: reconciled.action.kind,
          disposition: "blocked",
          blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE",
        });
      }
      continue;
    }

    if (reconciled.action.kind === "payment" || reconciled.action.kind === "offer" && step.kind !== "offer") {
      diagnostics.push(
        createExecutorDiagnostic(
          "EXECUTOR_INCONSISTENT_INPUT",
          "error",
          `Non-payment step "${step.id}" received a payment action from the reconciler.`,
          { stepId: step.id, path: step.path, blocksRun: true },
        ),
      );
      decisions.push({
        stepId: step.id,
        stepKind: step.kind,
        path: step.path,
        wave: step.wave,
        actionKind: reconciled.action.kind,
        disposition: "blocked",
        blockReason: "EXECUTOR_INCONSISTENT_INPUT",
      });
      continue;
    }

    decisions.push({
      stepId: step.id,
      stepKind: step.kind,
      path: step.path,
      wave: step.wave,
      actionKind: reconciled.action.kind,
      disposition: "execute",
    });
  }

  const abort = diagnostics.some((diagnostic) => diagnostic.blocksRun);
  const waveMap = new Map<number, string[]>();
  if (!abort) {
    for (const decision of decisions) {
      if (decision.disposition !== "execute") {
        continue;
      }
      const existing = waveMap.get(decision.wave);
      if (existing === undefined) {
        waveMap.set(decision.wave, [decision.stepId]);
      } else {
        existing.push(decision.stepId);
      }
    }
  }

  const waves: ExecutorWave[] = [...waveMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([wave, stepIds]) => ({ wave, stepIds }));

  return {
    preflight: abort ? "abort" : "proceed",
    waves,
    decisions,
    diagnostics,
  };
}

// ---------------------------------------------------------------------------
// Injected ports (no network or filesystem access in core)
// ---------------------------------------------------------------------------

export type ExecutorEvidenceIntegrityReason =
  | "unreadable"
  | "invalid_format"
  | "network_mismatch"
  | "corrupt_history"
  | "identity_conflict"
  | "forbidden_material";

/**
 * Raised by evidence-store implementations when the store cannot be trusted.
 * Callers MUST abort mutation and MUST NOT reset the store (ADR-0007 D6.5).
 */
export class ExecutorEvidenceIntegrityError extends Error {
  readonly reason: ExecutorEvidenceIntegrityReason;

  constructor(reason: ExecutorEvidenceIntegrityReason, message: string) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.reason = reason;
  }
}

/**
 * Durable transaction-evidence port (ADR-0007 D6).
 *
 * Implementations live outside `packages/core` (filesystem, locking and promotion
 * are later P2-3 tasks) and MUST NOT persist secrets or signed/unsigned XDR.
 */
export interface ExecutorEvidenceStorePort {
  /**
   * Loads validated attempt history. MUST reject with
   * {@link ExecutorEvidenceIntegrityError} when corrupt, mismatched or inaccessible;
   * MUST NEVER return an empty history as a silent reset.
   */
  load(): Promise<ExecutorAttemptHistory>;
  /**
   * Durably persists an attempt record before resolving (D6.1). MUST reject when
   * persistence fails so the caller cannot submit.
   */
  persist(attempt: TransactionAttemptEvidence): Promise<void>;
}

/**
 * SDK-free view of a prepared (built and signed in memory) transaction.
 * Signed XDR stays inside the adapter; core only receives public metadata.
 */
export interface ExecutorPreparedTransaction {
  readonly preparedTransactionId: string;
  readonly stepId: string;
  readonly actionKind: ExecutorActionKind;
  readonly txHash: string;
  readonly sourceAccount: string;
  readonly transactionSequence: string;
  readonly operationTypes: readonly string[];
  readonly timeoutSeconds?: number;
  readonly paymentIdentity?: PaymentIdentity;
}

export interface ExecutorSubmissionOutcome {
  readonly txHash: string;
  readonly outcome: ExecutorTransactionOutcome;
  readonly sendStatus?: ExecutorSendStatus;
  readonly getStatus?: ExecutorGetStatus;
  readonly resultCode?: string;
  readonly failureHint?: "changeTrustLowReserve";
  readonly ledger?: number;
  readonly latestLedger?: number;
  readonly pollAttempts: number;
}

/**
 * Transaction execution port implemented in the CLI layer on top of
 * `@reseed-labs/stellar` signing and bounded RPC submission.
 */
export interface ExecutorTransactionPort {
  /** Builds and signs in memory; never submits. */
  prepare(input: {
    readonly step: ExecutionPlanStep;
    readonly allowPayments: boolean;
  }): Promise<ExecutorPreparedTransaction>;
  /** Submits exactly once; MUST NOT retry (ADR-0007 D3.3). */
  submit(input: {
    readonly prepared: ExecutorPreparedTransaction;
    readonly allowPayments: boolean;
  }): Promise<ExecutorSubmissionOutcome>;
  /** Read-only transaction-specific observation; never submits (D6.2). */
  observe(txHash: string): Promise<ExecutorSubmissionOutcome>;
}
