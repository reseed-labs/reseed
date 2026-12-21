import {
  MainnetRefusedError,
  NetworkMismatchError,
  STELLAR_ACCOUNT_FLAGS,
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  deriveAccountPublicKey,
  deriveSacId,
  deriveLiquidityPoolIdentity,
  getExpectedPassphrase,
  parseStellarAmountString,
  sanitizeErrorMessage,
  type ContractDataKeyInput,
  type DecodedAccountEntry,
  type DecodedContractDataEntry,
  type DecodedTrustlineEntry,
  type DecodedPoolShareTrustlineEntry,
  type ClassicAssetRef,
  type DecodedOfferEntry,
  type DecodedOfferResult,
  type IssuedAssetRef,
  type RpcHealth,
  type RpcLatestLedger,
  type RpcNetworkInfo,
} from "@reseed-labs/stellar";
import {
  createReconciliationDiagnostic,
  type ReconciliationDiagnostic,
} from "./errors.js";
import type {
  ManifestAccountFlagName,
  ManifestAccountOptions,
  ManifestClaimPredicate,
  ManifestSigner,
  ReseedManifest,
} from "./manifest.js";
import {
  claimableBalanceNodeId,
  type ExecutionPlan,
  type ExecutionPlanStep,
  type ExecutionPlanStepKind,
} from "./planner.js";
import {
  buildIncompleteResetResult,
  detectNetworkReset,
  type LedgerCheckpoint,
  type ResetDetectionResult,
} from "./reset-detector.js";

/** Max signed 64-bit trustline limit in Stellar stroops when `trustline.limit` is omitted. */
const MAX_STELLAR_LIMIT_STROOPS = "9223372036854775807";
/** Maximum active (additional) signers per Stellar account (ADR-0010 D2/D4). */
const MAX_ACTIVE_SIGNERS = 20;
const STROOPS_PER_UNIT = 10_000_000n;
const RFC4648_BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function decimalAmountToStroops(validatedDecimal: string): bigint {
  const [wholePart = "0", fracPart = ""] = validatedDecimal.split(".");
  return BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(fracPart.padEnd(7, "0"));
}

/**
 * Minimal read-only Stellar RPC client contract consumed by {@link reconcileExecutionPlan}.
 * Structurally compatible with `@reseed-labs/stellar`'s `StellarRpcClient` without importing
 * any `@stellar/stellar-sdk` types into `@reseed-labs/core`.
 */
export interface LedgerDataEntryObservation {
  readonly accountId: string;
  readonly name: string;
  readonly valueBase64: string;
}

export interface LedgerStateReader {
  getNetwork(): Promise<RpcNetworkInfo>;
  getHealth?(): Promise<RpcHealth>;
  getLatestLedger?(): Promise<RpcLatestLedger>;
  getAccountEntry(accountId: string): Promise<DecodedAccountEntry | null>;
  getTrustlineEntry(accountId: string, asset: IssuedAssetRef): Promise<DecodedTrustlineEntry | null>;
  getPoolShareTrustlineEntry?(accountId: string, poolId: string): Promise<DecodedPoolShareTrustlineEntry | null>;
  getContractDataEntry(
    contractId: string,
    key: ContractDataKeyInput,
  ): Promise<DecodedContractDataEntry | null>;
  /**
   * Optional data-entry reader (ADR-0008 D5). When absent, data steps
   * reconcile as `unknown` with an `RPC_OBSERVATION_FAILED` diagnostic.
   */
  getDataEntry?(accountId: string, name: string): Promise<LedgerDataEntryObservation | null>;
  /**
   * Optional claimable-balance reader (ADR-0009 D5). Inspection is by exact
   * BalanceID only — there is no listing/search. When absent, claimable
   * steps reconcile as `unknown` with an `RPC_OBSERVATION_FAILED` diagnostic.
   */
  getClaimableBalance?(
    balanceIdHex: string,
  ): Promise<LedgerClaimableBalanceObservation | null>;
  /** Exact-key lookup only. */
  getOffer?(sellerId: string, offerId: string): Promise<DecodedOfferEntry | null>;
}

/**
 * Core-local structural observation of a `ClaimableBalanceEntry`, mirroring
 * the stellar DTO without importing SDK types (ADR-0009 D5). Asset issuers
 * and claimant destinations are `G...` public keys; predicates use the
 * manifest predicate shape (structurally identical to the decoded DTO).
 */
export interface LedgerClaimableBalanceObservation {
  readonly balanceIdHex: string;
  readonly asset:
    | { readonly type: "native" }
    | { readonly type: "issued"; readonly code: string; readonly issuer: string };
  readonly amountStroops: string;
  readonly flags?: number;
  readonly claimants: readonly {
    readonly destination: string;
    readonly predicate: ManifestClaimPredicate;
  }[];
}

function claimPredicateEquals(
  a: ManifestClaimPredicate,
  b: ManifestClaimPredicate,
  createdAt?: number,
): boolean {
  // https://developers.stellar.org/docs/build/guides/transactions/claimable-balances
  // The ledger converts relative deadlines using the creation ledger close time.
  if (a.type === "beforeRelativeTime" && b.type === "beforeAbsoluteTime" && createdAt !== undefined) {
    const deadline = BigInt(createdAt) + BigInt(a.seconds);
    return deadline <= 9223372036854775807n && deadline === BigInt(b.timeSeconds);
  }
  if (a.type !== b.type) {
    return false;
  }
  switch (a.type) {
    case "unconditional":
      return true;
    case "beforeAbsoluteTime":
      return b.type === "beforeAbsoluteTime" && a.timeSeconds === b.timeSeconds;
    case "beforeRelativeTime":
      return b.type === "beforeRelativeTime" && a.seconds === b.seconds;
    case "and":
    case "or": {
      if (b.type !== a.type || a.predicates.length !== b.predicates.length) {
        return false;
      }
      return a.predicates.every((nested, index) => {
        const other = b.predicates[index];
        return other !== undefined && claimPredicateEquals(nested, other, createdAt);
      });
    }
    case "not":
      return b.type === "not" && claimPredicateEquals(a.predicate, b.predicate, createdAt);
  }
}

/** Evaluate against an observed ledger close time. A later inclusion may differ. */
export function evaluateClaimPredicate(predicate: ManifestClaimPredicate, closeTime: string | undefined): boolean | undefined {
  if (predicate.type === "unconditional") return true;
  if (predicate.type === "not") {
    const value = evaluateClaimPredicate(predicate.predicate, closeTime);
    return value === undefined ? undefined : !value;
  }
  if (predicate.type === "and" || predicate.type === "or") {
    const values = predicate.predicates.map((nested) => evaluateClaimPredicate(nested, closeTime));
    if (predicate.type === "and" && values.includes(false)) return false;
    if (predicate.type === "or" && values.includes(true)) return true;
    return values.includes(undefined) ? undefined : predicate.type === "and";
  }
  if (predicate.type !== "beforeAbsoluteTime" || closeTime === undefined || !/^\d+$/.test(closeTime)) return undefined;
  return BigInt(closeTime) < BigInt(predicate.timeSeconds);
}

export type ResourceReconciliationStatus = "present" | "missing" | "drifted" | "unknown";

export type PlannedActionKind =
  | "offer"
  | "none"
  | "create"
  | "fund"
  | "update"
  | "establishTrustline"
  | "deploySac"
  | "delete"
  | "payment"
  | "createClaimableBalance"
  | "claimClaimableBalance"
  | "bumpSequence"
  | "setTrustlineFlags"
  | "revokeSponsorship"
  | "sponsor"
  | "clawback"
  | "poolOperation";

export interface ReconciliationAction {
  readonly kind: PlannedActionKind;
  readonly stepId: string;
  readonly stepKind: ExecutionPlanStepKind;
  readonly path: string;
  readonly description: string;
  readonly targetAddress?: string;
}

export interface ReconciledPlanStep {
  readonly step: ExecutionPlanStep;
  readonly status: ResourceReconciliationStatus;
  readonly action: ReconciliationAction;
  readonly reasons: readonly string[];
  readonly resolvedTargetAddress?: string;
}

export interface ReconciliationSummary {
  readonly totalSteps: number;
  readonly present: number;
  readonly missing: number;
  readonly drifted: number;
  readonly unknown: number;
  readonly actionCount: number;
}

export interface ReconcileExecutionPlanOptions {
  /**
   * Optional caller-supplied root seed when `manifest.seed.mode === "env"`.
   * `@reseed-labs/core` never reads `process.env` directly and never persists or echoes this value.
   */
  readonly rootSeed?: string;
  /**
   * Optional predicted BalanceIDs keyed by create step id
   * (`claimable:<index>`), supplied by the builder layer (ADR-0009 D3/D5).
   * Pure core never derives BalanceIDs itself; without an entry for a create
   * step (or for the create referenced by an alias claim) that step
   * reconciles as `unknown`.
   */
  readonly predictedClaimableBalanceIds?: ReadonlyMap<string, string>;
  /** Successful creation attempts bound to the current declaration and source sequence. */
  readonly authorizedSponsorshipRevocations?: ReadonlySet<string>;
  readonly completedSponsorshipRevocations?: ReadonlySet<string>;
  readonly authorizedSponsorshipSteps?: ReadonlySet<string>;
  readonly completedSponsorshipSteps?: ReadonlySet<string>;
  readonly authorizedClawbackSteps?: ReadonlySet<string>;
  readonly completedClawbackSteps?: ReadonlySet<string>;
  readonly authorizedPoolSteps?: ReadonlySet<string>;
  readonly completedPoolSteps?: ReadonlySet<string>;
  readonly confirmedClaimableBalanceSteps?: ReadonlySet<string>;
  readonly claimableCreationTimes?: ReadonlyMap<string, number>;
  /** Results bound to recorded attempts by the caller using bindOfferEvidence.
   * Missing evidence never authorizes creation or replay.
   */
  readonly verifiedOfferResults?: ReadonlyMap<string, DecodedOfferResult>;
  /** First attempts authorized from validated history by the execution boundary. */
  readonly authorizedOfferSteps?: ReadonlySet<string>;
  /** Historical, seller-bound identity for a targeted offer operation. */
  readonly verifiedOfferTargets?: ReadonlyMap<string, DecodedOfferResult>;
  /** Optional prior ledger checkpoint for integrated reset detection. */
  readonly previousCheckpoint?: LedgerCheckpoint;
}

/**
 * Full read-only reconciliation report produced against live Stellar RPC state.
 * Planning & reconciliation never sign or submit transactions.
 */
export interface ReconciliationReport {
  readonly signed: false;
  readonly submitted: false;
  readonly network: ReseedManifest["network"];
  readonly networkPassphrase: string;
  readonly steps: readonly ReconciledPlanStep[];
  readonly actions: readonly ReconciliationAction[];
  readonly summary: ReconciliationSummary;
  readonly diagnostics: readonly ReconciliationDiagnostic[];
  readonly currentCheckpoint?: LedgerCheckpoint;
  readonly resetDetection?: ResetDetectionResult;
}

interface CachedRpcLookup<T> {
  readonly ok: boolean;
  readonly value: T | null;
  readonly errorMessage?: string;
}

function decodeStrKeyHashHex(strKey: string): string | undefined {
  if (!/^[A-Z2-7]{56}$/.test(strKey)) {
    return undefined;
  }
  const bytes = new Uint8Array(35);
  let bitBuffer = 0;
  let bitCount = 0;
  let outIndex = 0;
  for (let i = 0; i < strKey.length; i++) {
    const val = RFC4648_BASE32_ALPHABET.indexOf(strKey.charAt(i));
    if (val < 0) {
      return undefined;
    }
    bitBuffer = (bitBuffer << 5) | val;
    bitCount += 5;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes[outIndex++] = (bitBuffer >>> bitCount) & 0xff;
    }
  }
  if (outIndex !== 35) {
    return undefined;
  }
  let hex = "";
  for (let i = 1; i < 33; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function resolveSignerSpec(
  signer: ManifestSigner,
  accountAddressByAlias: ReadonlyMap<string, string>,
): { readonly type: DecodedAccountEntry["signers"][number]["type"]; readonly key: string } | undefined {
  switch (signer.type) {
    case "account": {
      const targetAddress = accountAddressByAlias.get(signer.alias);
      return targetAddress !== undefined ? { type: "ed25519", key: targetAddress } : undefined;
    }
    case "ed25519PublicKey":
      return { type: "ed25519", key: signer.publicKey };
    case "sha256Hash":
      return { type: "sha256Hash", key: signer.hashHex.toLowerCase() };
    case "preAuthTx":
      return { type: "preAuthTx", key: signer.hashHex.toLowerCase() };
    case "signedPayload":
      return { type: "signedPayload", key: signer.payloadStrKey };
  }
}

function observedSignerKey(signer: DecodedAccountEntry["signers"][number]): string {
  return signer.type === "sha256Hash" || signer.type === "preAuthTx"
    ? (decodeStrKeyHashHex(signer.key) ?? signer.key)
    : signer.key;
}

function observedSignerMatches(
  observed: DecodedAccountEntry["signers"][number],
  expectedType: DecodedAccountEntry["signers"][number]["type"],
  expectedKey: string,
): boolean {
  return observed.type === expectedType && observedSignerKey(observed) === expectedKey;
}

function compareAccountOptions(
  options: ManifestAccountOptions,
  entry: DecodedAccountEntry,
  accountAddressByAlias: ReadonlyMap<string, string>,
): {
  readonly drifts: string[];
  readonly unobservable: string[];
  readonly unknownSignerAlias: string | undefined;
  readonly unlistedSignerCount: number;
  readonly blocked: Extract<SetOptionsSafetyAssessment, { safe: false }> | undefined;
  readonly nonEd25519AuthorizationRequired: boolean;
} {
  const drifts: string[] = [];
  const unobservable: string[] = [];
  let unknownSignerAlias: string | undefined;

  for (const flag of options.setFlags ?? []) {
    const bit = STELLAR_ACCOUNT_FLAGS[flag];
    if ((entry.flags & bit) !== bit) {
      drifts.push(`Flag "${flag}" is not set on ledger.`);
    }
  }

  for (const flag of options.clearFlags ?? []) {
    const bit = STELLAR_ACCOUNT_FLAGS[flag];
    if ((entry.flags & bit) !== 0) {
      drifts.push(`Flag "${flag}" is still set on ledger (expected cleared).`);
    }
  }

  if (options.thresholds !== undefined) {
    const t = options.thresholds;
    if (t.masterWeight !== undefined && entry.thresholds.masterWeight !== t.masterWeight) {
      drifts.push(
        `masterWeight is ${String(entry.thresholds.masterWeight)}, expected ${String(t.masterWeight)}.`,
      );
    }
    if (t.low !== undefined && entry.thresholds.low !== t.low) {
      drifts.push(`lowThreshold is ${String(entry.thresholds.low)}, expected ${String(t.low)}.`);
    }
    if (t.medium !== undefined && entry.thresholds.medium !== t.medium) {
      drifts.push(
        `mediumThreshold is ${String(entry.thresholds.medium)}, expected ${String(t.medium)}.`,
      );
    }
    if (t.high !== undefined && entry.thresholds.high !== t.high) {
      drifts.push(
        `highThreshold is ${String(entry.thresholds.high)}, expected ${String(t.high)}.`,
      );
    }
  }

  if (options.homeDomain !== undefined && entry.homeDomain !== options.homeDomain) {
    drifts.push(`homeDomain is "${entry.homeDomain}", expected "${options.homeDomain}".`);
  }

  const declaredEd25519Keys = new Set<string>();
  for (const signer of options.signers ?? []) {
    const resolved = resolveSignerSpec(signer, accountAddressByAlias);
    if (resolved === undefined) {
      if (signer.type === "account") {
        unknownSignerAlias = signer.alias;
      }
      continue;
    }
    if (resolved.type === "ed25519") declaredEd25519Keys.add(resolved.key);
    const existing = entry.signers.find((obs) =>
      observedSignerMatches(obs, resolved.type, resolved.key),
    );
    if (signer.weight === 0) {
      if (existing !== undefined && existing.weight > 0) {
        drifts.push(`Signer ${resolved.type} still present with weight ${String(existing.weight)} (expected removed).`);
      }
    } else if (existing === undefined) {
      drifts.push(`Signer ${resolved.type} missing on ledger (expected weight ${String(signer.weight)}).`);
    } else if (existing.weight !== signer.weight) {
      drifts.push(
        `Signer ${resolved.type} weight is ${String(existing.weight)}, expected ${String(signer.weight)}.`,
      );
    }
  }

  // ADR-0010 D1: inflationDest is decoded on DecodedAccountEntry, so compare
  // it strictly whenever the target alias resolves to a public key. Only an
  // unresolvable target (e.g. env-seed derived account without rootSeed)
  // keeps the step unobservable.
  if (options.inflationDest !== undefined) {
    const targetAddress = accountAddressByAlias.get(options.inflationDest);
    if (targetAddress === undefined) {
      unobservable.push(
        "inflationDest target address unavailable without rootSeed; inflationDest drift could not be verified.",
      );
    } else if (entry.inflationDest !== targetAddress) {
      drifts.push(
        `inflationDest is ${entry.inflationDest ?? "null"}, expected "${targetAddress}" (${options.inflationDest}).`,
      );
    }
  }

  let unlistedSignerCount = 0;
  for (const observed of entry.signers) {
    if (
      observed.type === "ed25519" &&
      observed.weight > 0 &&
      !declaredEd25519Keys.has(observed.key)
    ) {
      unlistedSignerCount += 1;
    }
  }

  // An unresolved removal could change the final weight. Keep that step
  // indeterminate instead of assessing a partial differential.
  const safety = unknownSignerAlias === undefined
    ? assessSetOptionsSafety(entry, computeDifferentialSetOptionsOperations(entry, options, accountAddressByAlias))
    : undefined;

  return {
    drifts,
    unobservable,
    unknownSignerAlias,
    unlistedSignerCount,
    blocked: safety?.safe === false ? safety : undefined,
    nonEd25519AuthorizationRequired:
      safety?.safe === true && safety.reachableEd25519Weight < safety.requiredWeight,
  };
}

/**
 * One differential `setOptions` operation computed by
 * {@link computeDifferentialSetOptionsOperations} (ADR-0010 D3). SDK-free
 * DTO mirroring the stellar `BuildSetOptionsTxInput` fields; signer keys
 * use the resolved spec form (ed25519 `G...`, hash/preAuthTx lowercase hex,
 * signedPayload `P...`).
 */
export interface DifferentialSetOptionsOperation {
  readonly signer?: {
    readonly type: DecodedAccountEntry["signers"][number]["type"];
    readonly key: string;
    readonly weight: number;
  };
  readonly masterWeight?: number;
  readonly lowThreshold?: number;
  readonly medThreshold?: number;
  readonly highThreshold?: number;
  readonly setFlags?: readonly ManifestAccountFlagName[];
  readonly clearFlags?: readonly ManifestAccountFlagName[];
  readonly homeDomain?: string;
  readonly inflationDest?: string;
}

export type SetOptionsSafetyAssessment = {
  /** Additional active signers, excluding the master. */
  readonly activeSignerCount: number;
  readonly reachableProtocolWeight: number;
  readonly reachableEd25519Weight: number;
  readonly requiredWeight: number;
} & (
  | { readonly safe: true }
  | {
      readonly safe: false;
      readonly code: "SIGNER_LOCKOUT_RISK" | "INVALID_RESULTING_ACCOUNT_FLAGS";
      readonly reason: string;
    }
);

/**
 * Project the exact ordered changes onto one observed entry (ADR-0010 D4).
 * This assesses the resulting account, independent of which keys are
 * available to sign the current transaction or authorize each operation.
 * https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig
 */
export function assessSetOptionsSafety(
  observed: DecodedAccountEntry,
  operations: readonly DifferentialSetOptionsOperation[],
): SetOptionsSafetyAssessment {
  const signers = new Map<string, number>();
  for (const signer of observed.signers) {
    if (signer.weight > 0) {
      signers.set(`${signer.type}:${observedSignerKey(signer)}`, signer.weight);
    }
  }
  let { masterWeight, low, medium, high } = observed.thresholds;
  let flags = observed.flags;
  let invalidFlags = false;
  let peakSignerCount = signers.size;
  const alreadyLocked = masterWeight === 0 && signers.size === 0;
  for (const op of operations) {
    if (op.clearFlags !== undefined || op.setFlags !== undefined) {
      // Stellar checks the result of each operation after both masks apply.
      // https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options
      for (const flag of op.clearFlags ?? []) flags &= ~STELLAR_ACCOUNT_FLAGS[flag];
      for (const flag of op.setFlags ?? []) flags |= STELLAR_ACCOUNT_FLAGS[flag];
      if (
        (flags & STELLAR_ACCOUNT_FLAGS.clawbackEnabled) !== 0 &&
        (flags & STELLAR_ACCOUNT_FLAGS.revocable) === 0
      ) {
        invalidFlags = true;
      }
    }
    masterWeight = op.masterWeight ?? masterWeight;
    low = op.lowThreshold ?? low;
    medium = op.medThreshold ?? medium;
    high = op.highThreshold ?? high;
    if (op.signer !== undefined) {
      const key = `${op.signer.type}:${op.signer.key}`;
      if (op.signer.weight === 0) signers.delete(key);
      else signers.set(key, op.signer.weight);
      // SET_OPTIONS_TOO_MANY_SIGNERS applies to each addition. A later
      // deletion cannot free a slot for an earlier operation.
      // https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options
      peakSignerCount = Math.max(peakSignerCount, signers.size);
    }
  }

  // All signer types count for protocol reachability. Reseed can only
  // produce Ed25519 signatures, so report that weight separately.
  let reachableProtocolWeight = masterWeight;
  let reachableEd25519Weight = masterWeight;
  for (const [key, weight] of signers) {
    reachableProtocolWeight += weight;
    if (key.startsWith("ed25519:")) reachableEd25519Weight += weight;
  }
  // A zero-weight master cannot sign even at threshold zero.
  const requiredWeight = Math.max(1, low, medium, high);
  const weights = {
    activeSignerCount: signers.size, reachableProtocolWeight, reachableEd25519Weight, requiredWeight,
  };
  let reason: string | undefined;
  if (alreadyLocked) {
    reason = "The account already has no positive-weight signer and cannot authorize a repair.";
  } else if (peakSignerCount > MAX_ACTIVE_SIGNERS) {
    reason = `Peak active signer count ${String(peakSignerCount)} exceeds the Stellar protocol maximum of ${String(MAX_ACTIVE_SIGNERS)}. Free a slot in a separately authorized change before adding a signer.`;
  } else if (requiredWeight > reachableProtocolWeight) {
    reason = reachableProtocolWeight === 0
      ? "Applying these options would lock the account. Keep a positive master weight or establish a replacement signer before removing the last signer."
      : `Desired thresholds require weight ${String(requiredWeight)} but the resulting signer set reaches only ${String(reachableProtocolWeight)} (master ${String(masterWeight)} + all signers). Applying these options would lock the account.`;
  }
  if (reason !== undefined) return { ...weights, safe: false, code: "SIGNER_LOCKOUT_RISK", reason };
  if (invalidFlags) {
    return {
      ...weights,
      safe: false,
      code: "INVALID_RESULTING_ACCOUNT_FLAGS",
      reason: "Issuer flag clawbackEnabled requires revocable. Enable revocable or clear clawbackEnabled in the same operation.",
    };
  }
  return { ...weights, safe: true };
}

/**
 * Computes the minimal differential `setOptions` operation
 * sequence converging `observed` to `options` (ADR-0010 D3). Pure and
 * deterministic; emits zero operations when already converged.
 *
 * Stage order is safety-critical (operations execute sequentially):
 * 1. signer additions/increases (so new weight exists before thresholds rise),
 * 2. one bundled medium-threshold op with only drifted flags/homeDomain/inflationDest,
 * 3. threshold updates (incl. masterWeight increases), then signer reductions/deletions,
 * 4. masterWeight decreases alone, last.
 *
 * Undeclared on-ledger signers are never touched (additive policy, D2).
 * Declared account signers whose alias cannot be resolved to a public key
 * are skipped; callers surface those steps as `unknown` separately.
 */
export function computeDifferentialSetOptionsOperations(
  observed: DecodedAccountEntry,
  options: ManifestAccountOptions,
  accountAddressByAlias: ReadonlyMap<string, string>,
): readonly DifferentialSetOptionsOperation[] {
  const operations: DifferentialSetOptionsOperation[] = [];

  const findObserved = (
    resolved: { readonly type: DecodedAccountEntry["signers"][number]["type"]; readonly key: string },
  ) =>
    observed.signers.find((obs) => observedSignerMatches(obs, resolved.type, resolved.key));

  // Stage 1 — signer additions/increases.
  for (const signer of options.signers ?? []) {
    if (signer.weight === 0) {
      continue;
    }
    const resolved = resolveSignerSpec(signer, accountAddressByAlias);
    if (resolved === undefined) {
      continue;
    }
    const existing = findObserved(resolved);
    if (existing === undefined || existing.weight < signer.weight) {
      operations.push({
        signer: { type: resolved.type, key: resolved.key, weight: signer.weight },
      });
    }
  }

  // Stage 2 — bundled drifted medium-threshold fields.
  const setFlags = (options.setFlags ?? []).filter(
    (flag) => (observed.flags & STELLAR_ACCOUNT_FLAGS[flag]) !== STELLAR_ACCOUNT_FLAGS[flag],
  );
  const clearFlags = (options.clearFlags ?? []).filter(
    (flag) => (observed.flags & STELLAR_ACCOUNT_FLAGS[flag]) !== 0,
  );
  const inflationTarget =
    options.inflationDest !== undefined
      ? accountAddressByAlias.get(options.inflationDest)
      : undefined;
  const stage2: {
    setFlags?: readonly ManifestAccountFlagName[];
    clearFlags?: readonly ManifestAccountFlagName[];
    homeDomain?: string;
    inflationDest?: string;
  } = {
    ...(setFlags.length > 0 ? { setFlags } : {}),
    ...(clearFlags.length > 0 ? { clearFlags } : {}),
    ...(options.homeDomain !== undefined && observed.homeDomain !== options.homeDomain
      ? { homeDomain: options.homeDomain }
      : {}),
    ...(inflationTarget !== undefined && observed.inflationDest !== inflationTarget
      ? { inflationDest: inflationTarget }
      : {}),
  };
  if (Object.keys(stage2).length > 0) {
    operations.push(stage2);
  }

  // Stage 3a — threshold updates (masterWeight increases ride along here).
  const thresholds = options.thresholds;
  const stage3Thresholds: {
    masterWeight?: number;
    lowThreshold?: number;
    medThreshold?: number;
    highThreshold?: number;
  } = {
    ...(thresholds?.masterWeight !== undefined &&
    thresholds.masterWeight > observed.thresholds.masterWeight
      ? { masterWeight: thresholds.masterWeight }
      : {}),
    ...(thresholds?.low !== undefined && thresholds.low !== observed.thresholds.low
      ? { lowThreshold: thresholds.low }
      : {}),
    ...(thresholds?.medium !== undefined && thresholds.medium !== observed.thresholds.medium
      ? { medThreshold: thresholds.medium }
      : {}),
    ...(thresholds?.high !== undefined && thresholds.high !== observed.thresholds.high
      ? { highThreshold: thresholds.high }
      : {}),
  };
  if (Object.keys(stage3Thresholds).length > 0) {
    operations.push(stage3Thresholds);
  }

  // Stage 3b — signer reductions and weight-0 deletions.
  for (const signer of options.signers ?? []) {
    const resolved = resolveSignerSpec(signer, accountAddressByAlias);
    if (resolved === undefined) {
      continue;
    }
    const existing = findObserved(resolved);
    if (existing === undefined) {
      continue;
    }
    if (signer.weight === 0 ? existing.weight > 0 : signer.weight < existing.weight) {
      operations.push({
        signer: { type: resolved.type, key: resolved.key, weight: signer.weight },
      });
    }
  }

  // Stage 4 — masterWeight decrease alone, last.
  if (
    thresholds?.masterWeight !== undefined &&
    thresholds.masterWeight < observed.thresholds.masterWeight
  ) {
    operations.push({ masterWeight: thresholds.masterWeight });
  }

  return operations;
}

function stepAction(
  step: ExecutionPlanStep,
  kind: PlannedActionKind,
  description: string,
  targetAddress?: string,
): ReconciliationAction {
  return {
    kind,
    stepId: step.id,
    stepKind: step.kind,
    path: step.path,
    description,
    ...(targetAddress !== undefined ? { targetAddress } : {}),
  };
}

/**
 * Reconciles a deterministic {@link ExecutionPlan} against live Stellar RPC
 * ledger entries (`getNetwork`, `getAccountEntry`, `getTrustlineEntry`,
 * `getContractDataEntry`) using Ledger-as-Truth semantics.
 *
 * Guarantees:
 * - Never submits or signs transactions (`signed: false`, `submitted: false`).
 * - Never mistakes unavailable RPC queries or missing env seeds (`unknown`) for `missing`.
 * - Never reads `process.env` directly or logs seeds/secrets in reports or diagnostics.
 */
export async function reconcileExecutionPlan(
  plan: ExecutionPlan,
  reader: LedgerStateReader,
  options: ReconcileExecutionPlanOptions = {},
): Promise<ReconciliationReport> {
  assertSupportedNetworkName(plan.network);
  const expectedPassphrase = getExpectedPassphrase(plan.network);
  assertNotMainnetPassphrase(expectedPassphrase);

  const diagnostics: ReconciliationDiagnostic[] = [];

  let networkInfo: RpcNetworkInfo;
  try {
    networkInfo = await reader.getNetwork();
  } catch (err) {
    if (err instanceof MainnetRefusedError || err instanceof NetworkMismatchError) {
      throw err;
    }
    const msg = sanitizeErrorMessage(
      err instanceof Error ? err.message : "Failed to fetch network metadata from Stellar RPC.",
    );
    diagnostics.push(
      createReconciliationDiagnostic(
        "error",
        "RPC_OBSERVATION_FAILED",
        "rpc:network",
        "rpc.network",
        `RPC getNetwork failed: ${msg}`,
      ),
    );
    const unavailableSteps: ReconciledPlanStep[] = plan.steps.map((step) => ({
      step,
      status: "unknown",
      action: stepAction(
        step,
        "none",
        "Deferred because Stellar RPC network verification failed.",
      ),
      reasons: [`Network observation unavailable: ${msg}`],
    }));
    const resetDetection =
      options.previousCheckpoint !== undefined
        ? buildIncompleteResetResult(
            `Essential RPC getNetwork observation failed: ${msg}`,
            options.previousCheckpoint,
            0,
          )
        : undefined;
    return {
      signed: false,
      submitted: false,
      network: plan.network,
      networkPassphrase: expectedPassphrase,
      steps: unavailableSteps,
      actions: [],
      summary: summarizeReconciledSteps(unavailableSteps, 0),
      diagnostics,
      ...(resetDetection !== undefined ? { resetDetection } : {}),
    };
  }

  assertSupportedNetworkName(networkInfo.network);
  assertNetworkPassphraseMatches(plan.network, networkInfo.passphrase);
  if (networkInfo.network !== plan.network) {
    throw new NetworkMismatchError(
      plan.network,
      `RPC endpoint reported network "${networkInfo.network}", expected "${plan.network}".`,
    );
  }

  let latestLedger: RpcLatestLedger | undefined;
  if (reader.getLatestLedger !== undefined) {
    try {
      latestLedger = await reader.getLatestLedger();
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error ? err.message : "Failed to fetch latest ledger from Stellar RPC.",
      );
      diagnostics.push(
        createReconciliationDiagnostic(
          "warning",
          "RPC_OBSERVATION_FAILED",
          "rpc:latestLedger",
          "rpc.latestLedger",
          `RPC getLatestLedger failed: ${msg}`,
        ),
      );
    }
  }

  let health: RpcHealth | undefined;
  if (reader.getHealth !== undefined) {
    try {
      health = await reader.getHealth();
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error ? err.message : "Failed to fetch RPC health.",
      );
      diagnostics.push(
        createReconciliationDiagnostic(
          "warning",
          "RPC_OBSERVATION_FAILED",
          "rpc:health",
          "rpc.health",
          `RPC getHealth failed: ${msg}`,
        ),
      );
    }
  }

  const currentCheckpoint: LedgerCheckpoint | undefined =
    latestLedger !== undefined
      ? {
          network: networkInfo.network,
          networkPassphrase: networkInfo.passphrase,
          ledgerSequence: latestLedger.sequence,
          ledgerId: latestLedger.id,
          closeTime: latestLedger.closeTime,
          ...(health !== undefined ? { oldestLedger: health.oldestLedger } : {}),
          protocolVersion: latestLedger.protocolVersion,
        }
      : undefined;

  // Determine effective root seed for derived accounts without ever mutating or exposing it.
  const effectiveSeed =
    plan.manifest.seed?.mode === "inlineTestSeed"
      ? plan.manifest.seed.value
      : options.rootSeed;

  let rootSeedInvalid = false;
  if (
    effectiveSeed !== undefined &&
    plan.manifest.accounts.some((a) => a.source === "derived")
  ) {
    try {
      const sampleAlias = plan.manifest.accounts.find((a) => a.source === "derived")?.alias;
      if (sampleAlias !== undefined) {
        deriveAccountPublicKey({
          rootSeed: effectiveSeed,
          network: plan.network,
          alias: sampleAlias,
        });
      }
    } catch (err) {
      rootSeedInvalid = true;
      diagnostics.push(
        createReconciliationDiagnostic(
          "error",
          "INVALID_ROOT_SEED",
          "seed",
          "seed",
          err instanceof Error
            ? `Provided root seed is invalid for derivation: ${err.message}`
            : "Provided root seed is invalid for derivation.",
        ),
      );
    }
  }

  const accountAddressByAlias = new Map<string, string>();
  for (const account of plan.manifest.accounts) {
    if (account.source === "external") {
      accountAddressByAlias.set(account.alias, account.publicKey);
    } else if (effectiveSeed !== undefined && !rootSeedInvalid) {
      const derived = deriveAccountPublicKey({
        rootSeed: effectiveSeed,
        network: plan.network,
        alias: account.alias,
      });
      accountAddressByAlias.set(account.alias, derived.publicKey);
    }
  }

  if (
    plan.manifest.seed?.mode === "env" &&
    options.rootSeed === undefined &&
    plan.manifest.accounts.some((a) => a.source === "derived")
  ) {
    diagnostics.push(
      createReconciliationDiagnostic(
        "warning",
        "MISSING_ROOT_SEED",
        "seed",
        "seed",
        "Env-mode derived account addresses could not be derived because rootSeed was omitted; affected resources are marked unknown.",
      ),
    );
  }

  // Memoize RPC ledger lookups per reconciliation run.
  const accountCache = new Map<string, CachedRpcLookup<DecodedAccountEntry>>();
  const trustlineCache = new Map<string, CachedRpcLookup<DecodedTrustlineEntry>>();
  const sacCache = new Map<string, CachedRpcLookup<DecodedContractDataEntry>>();
  const dataEntryCache = new Map<string, CachedRpcLookup<LedgerDataEntryObservation>>();
  const claimableBalanceCache = new Map<
    string,
    CachedRpcLookup<LedgerClaimableBalanceObservation>
  >();

  const loadAccount = async (
    accountId: string,
    step: ExecutionPlanStep,
  ): Promise<CachedRpcLookup<DecodedAccountEntry>> => {
    const cached = accountCache.get(accountId);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const entry = await reader.getAccountEntry(accountId);
      const res: CachedRpcLookup<DecodedAccountEntry> = { ok: true, value: entry };
      accountCache.set(accountId, res);
      return res;
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error ? err.message : "Failed to query AccountEntry from Stellar RPC.",
      );
      const res: CachedRpcLookup<DecodedAccountEntry> = {
        ok: false,
        value: null,
        errorMessage: msg,
      };
      accountCache.set(accountId, res);
      diagnostics.push(
        createReconciliationDiagnostic(
          "error",
          "RPC_OBSERVATION_FAILED",
          step.id,
          step.path,
          `RPC getAccountEntry failed for ${accountId}: ${msg}`,
        ),
      );
      return res;
    }
  };

  const loadTrustline = async (
    accountId: string,
    asset: IssuedAssetRef,
    step: ExecutionPlanStep,
  ): Promise<CachedRpcLookup<DecodedTrustlineEntry>> => {
    const key = `${accountId}|${asset.code}:${asset.issuer}`;
    const cached = trustlineCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const entry = await reader.getTrustlineEntry(accountId, asset);
      const res: CachedRpcLookup<DecodedTrustlineEntry> = { ok: true, value: entry };
      trustlineCache.set(key, res);
      return res;
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error ? err.message : "Failed to query TrustLineEntry from Stellar RPC.",
      );
      const res: CachedRpcLookup<DecodedTrustlineEntry> = {
        ok: false,
        value: null,
        errorMessage: msg,
      };
      trustlineCache.set(key, res);
      diagnostics.push(
        createReconciliationDiagnostic(
          "error",
          "RPC_OBSERVATION_FAILED",
          step.id,
          step.path,
          `RPC getTrustlineEntry failed for ${accountId} (${asset.code}): ${msg}`,
        ),
      );
      return res;
    }
  };

  const loadSacInstance = async (
    sacId: string,
    step: ExecutionPlanStep,
  ): Promise<CachedRpcLookup<DecodedContractDataEntry>> => {
    const cached = sacCache.get(sacId);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const entry = await reader.getContractDataEntry(sacId, { kind: "instance" });
      const res: CachedRpcLookup<DecodedContractDataEntry> = { ok: true, value: entry };
      sacCache.set(sacId, res);
      return res;
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error ? err.message : "Failed to query SAC instance from Stellar RPC.",
      );
      const res: CachedRpcLookup<DecodedContractDataEntry> = {
        ok: false,
        value: null,
        errorMessage: msg,
      };
      sacCache.set(sacId, res);
      diagnostics.push(
        createReconciliationDiagnostic(
          "error",
          "RPC_OBSERVATION_FAILED",
          step.id,
          step.path,
          `RPC getContractDataEntry failed for SAC ${sacId}: ${msg}`,
        ),
      );
      return res;
    }
  };

  const loadDataEntry = async (
    accountId: string,
    name: string,
    step: ExecutionPlanStep,
  ): Promise<CachedRpcLookup<LedgerDataEntryObservation>> => {
    const cacheKey = `${accountId}\u0000${name}`;
    const cached = dataEntryCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const entry = await reader.getDataEntry?.(accountId, name);
      const res: CachedRpcLookup<LedgerDataEntryObservation> = {
        ok: true,
        value: entry ?? null,
      };
      dataEntryCache.set(cacheKey, res);
      return res;
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error ? err.message : "Failed to query DataEntry from Stellar RPC.",
      );
      const res: CachedRpcLookup<LedgerDataEntryObservation> = {
        ok: false,
        value: null,
        errorMessage: msg,
      };
      dataEntryCache.set(cacheKey, res);
      diagnostics.push(
        createReconciliationDiagnostic(
          "error",
          "RPC_OBSERVATION_FAILED",
          step.id,
          step.path,
          `RPC getDataEntry failed for ${accountId}/${name}: ${msg}`,
        ),
      );
      return res;
    }
  };

  const loadClaimableBalance = async (
    balanceIdHex: string,
    step: ExecutionPlanStep,
  ): Promise<CachedRpcLookup<LedgerClaimableBalanceObservation>> => {
    const cached = claimableBalanceCache.get(balanceIdHex);
    if (cached !== undefined) {
      return cached;
    }
    try {
      const entry = await reader.getClaimableBalance?.(balanceIdHex);
      const res: CachedRpcLookup<LedgerClaimableBalanceObservation> = {
        ok: true,
        value: entry ?? null,
      };
      claimableBalanceCache.set(balanceIdHex, res);
      return res;
    } catch (err) {
      const msg = sanitizeErrorMessage(
        err instanceof Error
          ? err.message
          : "Failed to query ClaimableBalanceEntry from Stellar RPC.",
      );
      const res: CachedRpcLookup<LedgerClaimableBalanceObservation> = {
        ok: false,
        value: null,
        errorMessage: msg,
      };
      claimableBalanceCache.set(balanceIdHex, res);
      diagnostics.push(
        createReconciliationDiagnostic(
          "error",
          "RPC_OBSERVATION_FAILED",
          step.id,
          step.path,
          `RPC getClaimableBalance failed for ${balanceIdHex}: ${msg}`,
        ),
      );
      return res;
    }
  };

  const accountStatusByAlias = new Map<string, ResourceReconciliationStatus>();
  const reconciledSteps: ReconciledPlanStep[] = [];
  const actions: ReconciliationAction[] = [];

  for (const step of plan.steps) {
    let status: ResourceReconciliationStatus = "unknown";
    let action: ReconciliationAction = stepAction(step, "none", "No action required.");
    const reasons: string[] = [];
    let resolvedTargetAddress: string | undefined;

    switch (step.kind) {
      case "sponsorshipRevocation":
        if (options.completedSponsorshipRevocations?.has(step.id)) {
          status = "present";
          reasons.push("The recorded sponsorship revocation was verified.");
        } else if (options.authorizedSponsorshipRevocations?.has(step.id)) {
          status = "missing";
          action = stepAction(step, "revokeSponsorship", "Revoke the verified sponsorship.");
        } else {
          status = "unknown";
          reasons.push("Revocation requires verified creation and attempt history.");
        }
        break;
      case "poolShareTrustline": {
        const holder = accountAddressByAlias.get(step.trustline.account);
        const resolveReserve = (asset: import("./resolver.js").ResolvedPathAssetRef): ClassicAssetRef | undefined => {
          if (asset.kind === "native") return { type: "native" };
          const issuer = accountAddressByAlias.get(asset.asset.issuer);
          return issuer === undefined ? undefined : { type: "issued", code: asset.asset.code, issuer };
        };
        const first = resolveReserve(step.trustline.resolvedPool.firstAsset);
        const second = resolveReserve(step.trustline.resolvedPool.secondAsset);
        if (holder === undefined || first === undefined || second === undefined || reader.getPoolShareTrustlineEntry === undefined) {
          reasons.push("Pool share account, reserves or RPC reader unavailable.");
          break;
        }
        try {
          const { poolId } = deriveLiquidityPoolIdentity(first, second);
          const entry = await reader.getPoolShareTrustlineEntry(holder, poolId);
          if (entry !== null && (entry.accountId !== holder || entry.poolId !== poolId)) throw new Error("Pool share identity mismatch.");
          const limit = step.trustline.limit === undefined ? MAX_STELLAR_LIMIT_STROOPS : decimalAmountToStroops(step.trustline.limit).toString();
          resolvedTargetAddress = holder;
          if (entry === null && limit === "0" || entry !== null && entry.limitStroops === limit) {
            status = "present";
            reasons.push("Pool share trustline matches the declared limit.");
          } else {
            status = entry === null ? "missing" : "drifted";
            action = stepAction(step, "establishTrustline", "Change the pool share trustline limit.", holder);
          }
        } catch (error) {
          reasons.push(`Pool share trustline unavailable: ${sanitizeErrorMessage(error instanceof Error ? error.message : "RPC error")}.`);
          diagnostics.push(createReconciliationDiagnostic("error", "RPC_OBSERVATION_FAILED", step.id, step.path, reasons[0] ?? "Pool share unavailable."));
        }
        break;
      }
      case "poolOperation":
        if (options.completedPoolSteps?.has(step.id)) {
          status = "present";
          reasons.push("Recorded pool operation was verified as successful.");
        } else if (options.authorizedPoolSteps?.has(step.id)) {
          status = "missing";
          action = stepAction(step, "poolOperation", "Execute the authorized pool operation.");
        } else {
          reasons.push("Pool execution requires verified transaction evidence.");
        }
        break;
      case "clawback":
        if (options.completedClawbackSteps?.has(step.id)) {
          status = "present";
          reasons.push("Recorded clawback was verified as successful.");
        } else if (options.authorizedClawbackSteps?.has(step.id)) {
          status = "missing";
          action = stepAction(step, "clawback", "Execute the authorized clawback.");
        } else {
          status = "unknown";
          reasons.push("Clawback execution requires verified attempt evidence.");
        }
        break;
      case "offer":
      {
        const evidence = options.verifiedOfferResults?.get(step.id);
        const seller = accountAddressByAlias.get(step.offer.seller);
        const intent = step.offer;
        if (evidence?.effect === "deleted" && intent.type !== "createPassiveSellOffer" &&
            intent.offerId !== "0" && decimalAmountToStroops(
              intent.type === "manageBuyOffer" ? intent.buyAmount : intent.amount,
            ) === 0n) {
          status = "present";
          resolvedTargetAddress = intent.offerId;
          reasons.push("Recorded cancellation completed with a deleted offer effect.");
          break;
        }
        if (evidence === undefined && seller !== undefined && options.authorizedOfferSteps?.has(step.id)) {
          const creating = intent.type === "createPassiveSellOffer" || intent.offerId === "0";
          const target = options.verifiedOfferTargets?.get(step.id);
          if (creating) {
            status = "missing";
            action = stepAction(step, "offer", "Create the authorized offer.");
            reasons.push("Validated history permits the first offer attempt.");
          } else if (target !== undefined && target.effect !== "deleted" &&
              target.offer.sellerId === seller && target.offer.offerId === intent.offerId && reader.getOffer !== undefined) {
            try {
              const observed = await reader.getOffer(seller, intent.offerId);
              if (observed !== null && observed.sellerId === seller && observed.offerId === intent.offerId) {
                status = "drifted";
                resolvedTargetAddress = intent.offerId;
                action = stepAction(step, "offer", "Update the verified standing offer.");
                reasons.push("Historical identity and exact standing entry match.");
              } else {
                reasons.push("Verified offer is no longer standing.");
              }
            } catch {
              reasons.push("Exact offer lookup failed.");
              diagnostics.push(createReconciliationDiagnostic(
                "error", "RPC_OBSERVATION_FAILED", step.id, step.path, "Exact offer lookup failed.",
              ));
            }
          } else {
            reasons.push("Target has no verified historical identity.");
          }
          break;
        }
        if (evidence === undefined || seller === undefined || reader.getOffer === undefined) {
          reasons.push("Verified offer result, seller address or exact ledger reader unavailable.");
          break;
        }
        const armMatches = evidence.operationType === intent.type ||
          (intent.type === "createPassiveSellOffer" && evidence.operationType === "manageSellOffer");
        if (!armMatches || evidence.effect === "deleted") {
          reasons.push("Offer result has no standing identity for this intent.");
          break;
        }
        const recorded = evidence.offer;
        const creating = intent.type === "createPassiveSellOffer" || intent.offerId === "0";
        if (evidence.effect !== (creating ? "created" : "updated")) {
          reasons.push("Offer result effect differs from the declared operation.");
          break;
        }
        if (recorded.sellerId !== seller ||
            (intent.type !== "createPassiveSellOffer" && intent.offerId !== "0" && recorded.offerId !== intent.offerId)) {
          reasons.push("Offer result identity differs from the declared seller or target.");
          break;
        }
        try {
          const observed = await reader.getOffer(seller, recorded.offerId);
          if (observed === null || observed.sellerId !== seller || observed.offerId !== recorded.offerId) {
            reasons.push("Standing offer is absent or its identity does not match. Replay is unsafe.");
            break;
          }
          const matchesAsset = (
            ref: typeof intent.resolvedSelling,
            actual: DecodedOfferEntry["selling"],
          ): boolean => ref.kind === "native" ? actual.type === "native" :
            actual.type === "issued" && actual.code === ref.asset.code &&
              actual.issuer === accountAddressByAlias.get(ref.asset.issuer);
          const n = BigInt(intent.price.numerator);
          const d = BigInt(intent.price.denominator);
          const buy = intent.type === "manageBuyOffer";
          const priceMatches = buy
            ? BigInt(observed.price.n) * n === BigInt(observed.price.d) * d
            : BigInt(observed.price.n) * d === BigInt(observed.price.d) * n;
          const amount = decimalAmountToStroops(buy ? intent.buyAmount : intent.amount);
          const amountMatches = buy
            ? BigInt(observed.amountStroops) * BigInt(observed.price.n) === amount * BigInt(observed.price.d)
            : BigInt(observed.amountStroops) === amount;
          if (matchesAsset(intent.resolvedSelling, observed.selling) &&
              matchesAsset(intent.resolvedBuying, observed.buying) && priceMatches && amountMatches &&
              (intent.type !== "createPassiveSellOffer" || (observed.flags & 1) !== 0)) {
            status = "present";
            resolvedTargetAddress = recorded.offerId;
            reasons.push("Verified offer identity and exact standing terms match.");
          } else {
            reasons.push("Standing terms differ or the offer partially filled. Automatic replay is unsafe.");
          }
        } catch (error) {
          reasons.push(`Offer observation failed: ${sanitizeErrorMessage(error instanceof Error ? error.message : "RPC error")}.`);
          diagnostics.push(createReconciliationDiagnostic(
            "error", "RPC_OBSERVATION_FAILED", step.id, step.path, "Exact offer lookup failed.",
          ));
        }
        break;
      }
      case "account": {
        const accountId = accountAddressByAlias.get(step.account.alias);
        resolvedTargetAddress = accountId;
        if (accountId === undefined) {
          status = "unknown";
          reasons.push("Derived account public key unavailable without rootSeed.");
        } else {
          const lookup = await loadAccount(accountId, step);
          if (!lookup.ok) {
            status = "unknown";
            reasons.push(`Account state unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
          } else if (lookup.value === null) {
            status = "missing";
            reasons.push(`Account ${accountId} does not exist on ledger.`);
            if (step.account.funding?.method === "friendbot") {
              action = stepAction(
                step,
                "fund",
                `Fund missing account "${step.account.alias}" via Friendbot.`,
                accountId,
              );
            } else if (step.account.funding?.method === "createAccount") {
              action = stepAction(
                step,
                "create",
                `Create account "${step.account.alias}" via createAccount from "${step.account.funding.from}" (${step.account.funding.startingBalance} XLM).`,
                accountId,
              );
            } else {
              action = stepAction(
                step,
                "none",
                `External account "${step.account.alias}" is missing on ledger and specifies no manifest funding.`,
                accountId,
              );
              diagnostics.push(
                createReconciliationDiagnostic(
                  "warning",
                  "MISSING_EXTERNAL_FUNDING",
                  step.id,
                  step.path,
                  `External account "${step.account.alias}" (${accountId}) is missing on ledger and has no manifest funding configuration.`,
                ),
              );
            }
          } else {
            status = "present";
            reasons.push(`Account ${accountId} exists on ledger.`);
          }
        }
        accountStatusByAlias.set(step.account.alias, status);
        break;
      }

      case "accountOptions": {
        const accountId = accountAddressByAlias.get(step.accountAlias);
        resolvedTargetAddress = accountId;
        if (accountId === undefined) {
          status = "unknown";
          reasons.push("Account public key unavailable without rootSeed.");
        } else {
          const lookup = await loadAccount(accountId, step);
          if (!lookup.ok) {
            status = "unknown";
            reasons.push(`Account options unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
          } else if (lookup.value === null) {
            status = "missing";
            reasons.push(`Target account "${step.accountAlias}" does not yet exist on ledger.`);
            action = stepAction(
              step,
              "update",
              `Apply setOptions configuration to "${step.accountAlias}".`,
              accountId,
            );
          } else {
            const cmp = compareAccountOptions(step.options, lookup.value, accountAddressByAlias);
            if (cmp.unobservable.length > 0) {
              diagnostics.push(
                createReconciliationDiagnostic(
                  "info",
                  "UNOBSERVABLE_INFLATION_DEST",
                  step.id,
                  `${step.path}.inflationDest`,
                  "inflationDest target address unavailable; inflationDest comparison skipped.",
                ),
              );
            }
            if (cmp.unlistedSignerCount > 0) {
              diagnostics.push(
                createReconciliationDiagnostic(
                  "info",
                  "UNLISTED_SIGNER_PRESENT",
                  step.id,
                  `${step.path}.signers`,
                  `Account "${step.accountAlias}" has ${String(cmp.unlistedSignerCount)} unlisted signer(s) on ledger not declared in the manifest; they are preserved (additive policy).`,
                ),
              );
            }
            if (cmp.nonEd25519AuthorizationRequired) {
              diagnostics.push(
                createReconciliationDiagnostic(
                  "info",
                  "NON_ED25519_AUTHORIZATION_REQUIRED",
                  step.id,
                  step.path,
                  `Account "${step.accountAlias}" needs non-ed25519 authorization (preAuthTx/hashX/signedPayload) to reach the required signing weight. Reseed cannot produce those authorizations in-process.`,
                ),
              );
            }
            if (cmp.blocked !== undefined) {
              diagnostics.push(
                createReconciliationDiagnostic(
                  "error",
                  cmp.blocked.code,
                  step.id,
                  step.path,
                  cmp.blocked.reason,
                ),
              );
              status = "drifted";
              reasons.push(cmp.blocked.reason, ...cmp.drifts, ...cmp.unobservable);
            } else if (cmp.unknownSignerAlias !== undefined) {
              status = "unknown";
              reasons.push(
                `Cannot resolve account signer "${cmp.unknownSignerAlias}" address without rootSeed.`,
                ...cmp.drifts,
                ...cmp.unobservable,
              );
            } else if (cmp.drifts.length > 0) {
              status = "drifted";
              reasons.push(...cmp.drifts, ...cmp.unobservable);
              action = stepAction(
                step,
                "update",
                `Update account options on "${step.accountAlias}" via setOptions.`,
                accountId,
              );
            } else if (cmp.unobservable.length > 0) {
              status = "unknown";
              reasons.push(...cmp.unobservable);
            } else {
              status = "present";
              reasons.push(`All observed account options on "${step.accountAlias}" match manifest.`);
            }
          }
        }
        break;
      }

      case "asset": {
        const issuerId = accountAddressByAlias.get(step.asset.issuer);
        resolvedTargetAddress = issuerId;
        const issuerStatus = accountStatusByAlias.get(step.asset.issuer) ?? "unknown";
        if (issuerStatus === "present") {
          status = "present";
          reasons.push(`Issuer "${step.asset.issuer}" exists on ledger for ${step.asset.code}.`);
        } else if (issuerStatus === "missing") {
          status = "missing";
          reasons.push(`Issuer "${step.asset.issuer}" does not exist on ledger for ${step.asset.code}.`);
        } else {
          status = "unknown";
          reasons.push(`Issuer "${step.asset.issuer}" ledger state is unknown.`);
        }
        break;
      }

      case "trustline": {
        const holderId = accountAddressByAlias.get(step.trustline.account);
        const issuerId = accountAddressByAlias.get(step.trustline.resolvedAsset.issuer);
        resolvedTargetAddress = holderId;
        if (holderId === undefined || issuerId === undefined) {
          status = "unknown";
          reasons.push("Holder or issuer public key unavailable without rootSeed.");
          break;
        }
        const assetRef: IssuedAssetRef = {
          type: "issued",
          code: step.trustline.resolvedAsset.code,
          issuer: issuerId,
        };
        const lookup = await loadTrustline(holderId, assetRef, step);
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(`Trustline state unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
          break;
        }

        const expectedLimitStroops =
          step.trustline.limit === undefined
            ? MAX_STELLAR_LIMIT_STROOPS
            : decimalAmountToStroops(
                parseStellarAmountString(step.trustline.limit, {
                  allowZero: true,
                  label: "Trustline limit",
                }),
              ).toString();

        if (expectedLimitStroops === "0") {
          if (lookup.value === null) {
            status = "present";
            reasons.push(`Deleted trustline for ${assetRef.code} is absent as desired.`);
          } else {
            status = "drifted";
            reasons.push(
              `Trustline for ${assetRef.code} exists with limit ${lookup.value.limitStroops}, expected removal (0).`,
            );
            action = stepAction(
              step,
              "establishTrustline",
              `Remove trustline ${assetRef.code} on "${step.trustline.account}" via changeTrust(limit=0).`,
              holderId,
            );
          }
          break;
        }

        if (lookup.value === null) {
          status = "missing";
          reasons.push(`Trustline for ${assetRef.code} is missing on account ${holderId}.`);
          action = stepAction(
            step,
            "establishTrustline",
            `Establish ${assetRef.code} trustline on "${step.trustline.account}" via changeTrust.`,
            holderId,
          );
        } else if (lookup.value.limitStroops !== expectedLimitStroops) {
          status = "drifted";
          reasons.push(
            `Trustline ${assetRef.code} limit is ${lookup.value.limitStroops} stroops, expected ${expectedLimitStroops} stroops.`,
          );
          action = stepAction(
            step,
            "establishTrustline",
            `Update ${assetRef.code} trustline limit on "${step.trustline.account}" via changeTrust.`,
            holderId,
          );
        } else {
          status = "present";
          reasons.push(`Trustline ${assetRef.code} matches desired limit on ledger.`);
        }
        break;
      }

      case "sac": {
        let sacId: string | undefined;
        if (step.sac.resolvedAsset.kind === "native") {
          sacId = deriveSacId({
            network: plan.network,
            asset: { type: "native" },
          }).contractId;
        } else {
          const issuerId = accountAddressByAlias.get(step.sac.resolvedAsset.asset.issuer);
          if (issuerId !== undefined) {
            sacId = deriveSacId({
              network: plan.network,
              asset: {
                type: "issued",
                code: step.sac.resolvedAsset.asset.code,
                issuer: issuerId,
              },
            }).contractId;
          }
        }
        resolvedTargetAddress = sacId;
        if (sacId === undefined) {
          status = "unknown";
          reasons.push("SAC contract ID cannot be derived without issuer public key.");
          break;
        }

        const lookup = await loadSacInstance(sacId, step);
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(`SAC contract instance unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
        } else if (lookup.value === null) {
          status = "missing";
          reasons.push(`SAC contract ${sacId} instance is not deployed on ledger.`);
          action = stepAction(
            step,
            "deploySac",
            `Deploy SAC ${sacId} for asset "${step.sac.asset}".`,
            sacId,
          );
        } else if (lookup.value.instance?.executable.type === "stellarAsset") {
          status = "present";
          reasons.push(`SAC contract ${sacId} is deployed on ledger.`);
        } else {
          status = "drifted";
          reasons.push(`Contract ${sacId} exists but executable is not stellarAsset.`);
          diagnostics.push(
            createReconciliationDiagnostic(
              "error",
              "SAC_TARGET_MISMATCH",
              step.id,
              step.path,
              `Contract ${sacId} executable type is not stellarAsset.`,
            ),
          );
        }
        break;
      }

      case "dataEntry": {
        const accountId = accountAddressByAlias.get(step.entry.account);
        resolvedTargetAddress = accountId;
        if (accountId === undefined) {
          status = "unknown";
          reasons.push("Account public key unavailable without rootSeed.");
          break;
        }
        if (reader.getDataEntry === undefined) {
          status = "unknown";
          reasons.push(
            "Data entry observation unavailable: ledger reader does not expose getDataEntry.",
          );
          diagnostics.push(
            createReconciliationDiagnostic(
              "error",
              "RPC_OBSERVATION_FAILED",
              step.id,
              step.path,
              `RPC getDataEntry unavailable for account "${step.entry.account}" data entry "${step.entry.name}".`,
            ),
          );
          break;
        }
        const lookup = await loadDataEntry(accountId, step.entry.name, step);
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(`Data entry unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
          break;
        }
        if (step.entry.value === null) {
          if (lookup.value === null) {
            status = "present";
            reasons.push(
              `Data entry "${step.entry.name}" on account "${step.entry.account}" is absent as desired.`,
            );
          } else {
            status = "drifted";
            action = stepAction(
              step,
              "delete",
              `Delete data entry "${step.entry.name}" on account "${step.entry.account}".`,
              accountId,
            );
            reasons.push(
              `Data entry "${step.entry.name}" exists on account "${step.entry.account}" but manifest desires deletion (value: null).`,
            );
          }
          break;
        }
        const desiredBase64 = Buffer.from(
          new TextEncoder().encode(step.entry.value),
        ).toString("base64");
        if (lookup.value === null) {
          status = "missing";
          action = stepAction(
            step,
            "create",
            `Create data entry "${step.entry.name}" on account "${step.entry.account}".`,
            accountId,
          );
          reasons.push(
            `Data entry "${step.entry.name}" does not exist on account "${step.entry.account}".`,
          );
        } else if (lookup.value.valueBase64 === desiredBase64) {
          status = "present";
          reasons.push(
            `Data entry "${step.entry.name}" on account "${step.entry.account}" matches the desired value.`,
          );
        } else {
          status = "drifted";
          action = stepAction(
            step,
            "update",
            `Update data entry "${step.entry.name}" on account "${step.entry.account}".`,
            accountId,
          );
          reasons.push(
            `Data entry "${step.entry.name}" on account "${step.entry.account}" exists with a different value.`,
          );
        }
        break;
      }

      case "bumpSequence": {
        const accountId = accountAddressByAlias.get(step.bump.account);
        resolvedTargetAddress = accountId;
        if (accountId === undefined) {
          status = "unknown";
          reasons.push("Account public key unavailable without rootSeed.");
          break;
        }
        const lookup = await loadAccount(accountId, step);
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(`Account unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
          break;
        }
        if (lookup.value === null) {
          status = "missing";
          action = stepAction(
            step,
            "bumpSequence",
            `Bump sequence for account "${step.bump.account}" to ${step.bump.bumpTo}.`,
            accountId,
          );
          reasons.push(`Account "${step.bump.account}" does not exist on ledger.`);
          break;
        }
        if (BigInt(lookup.value.sequence) >= BigInt(step.bump.bumpTo)) {
          status = "present";
          reasons.push(
            `Account sequence ${lookup.value.sequence} is already at or beyond bump target ${step.bump.bumpTo}.`,
          );
        } else {
          status = "drifted";
          action = stepAction(
            step,
            "bumpSequence",
            `Bump sequence for account "${step.bump.account}" to ${step.bump.bumpTo}.`,
            accountId,
          );
          reasons.push(
            `Account sequence ${lookup.value.sequence} is below bump target ${step.bump.bumpTo}.`,
          );
        }
        break;
      }

      case "trustlineFlags": {
        const trustorId = accountAddressByAlias.get(step.change.trustor);
        const issuerId = accountAddressByAlias.get(step.change.issuer);
        resolvedTargetAddress = trustorId;
        if (trustorId === undefined) {
          status = "unknown";
          reasons.push("Trustor public key unavailable without rootSeed.");
          break;
        }
        if (issuerId === undefined) {
          status = "unknown";
          reasons.push("Issuer public key unavailable without rootSeed.");
          break;
        }
        const lookup = await loadTrustline(
          trustorId,
          {
            type: "issued",
            code: step.change.resolvedAsset.code,
            issuer: issuerId,
          },
          step,
        );
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(`Trustline unavailable: ${lookup.errorMessage ?? "RPC error"}.`);
          break;
        }
        if (lookup.value === null) {
          status = "missing";
          // SetTrustLineFlags cannot create a trustline. Only suggest the
          // action when a matching trustline creation step is planned
          // (the planner DAG edge guarantees it executes first); otherwise
          // report the missing prerequisite with no executable action.
          const hasMatchingTrustlineStep = plan.steps.some(
            (candidate) =>
              candidate.kind === "trustline" &&
              candidate.trustline.account === step.change.trustor &&
              candidate.trustline.resolvedAsset.canonicalIdentity ===
                step.change.resolvedAsset.canonicalIdentity,
          );
          if (hasMatchingTrustlineStep) {
            action = stepAction(
              step,
              "setTrustlineFlags",
              `Set trustline flags for trustor "${step.change.trustor}" asset "${step.change.asset}".`,
              trustorId,
            );
            reasons.push(
              `Trustline for trustor "${step.change.trustor}" and asset "${step.change.asset}" does not exist on ledger.`,
            );
          } else {
            reasons.push(
              `Trustline for trustor "${step.change.trustor}" and asset "${step.change.asset}" does not exist on ledger and no trustline creation step is planned; create the trustline before changing its flags.`,
            );
          }
          break;
        }
        const flagDefs = [
          ["authorized", 1],
          ["authorizedToMaintainLiabilities", 2],
          ["clawbackEnabled", 4],
        ] as const;
        const flagDrifts: string[] = [];
        for (const [flagName, bit] of flagDefs) {
          const desired = step.change.flags[flagName];
          if (desired === undefined) {
            continue;
          }
          const actual = (lookup.value.flags & bit) !== 0;
          if (desired && !actual) {
            flagDrifts.push(`Trustline flag "${flagName}" is not set on ledger (expected set).`);
          } else if (!desired && actual) {
            flagDrifts.push(
              `Trustline flag "${flagName}" is still set on ledger (expected cleared).`,
            );
          }
        }
        if (flagDrifts.length === 0) {
          status = "present";
          reasons.push(
            `Trustline flags for trustor "${step.change.trustor}" and asset "${step.change.asset}" match the manifest.`,
          );
        } else {
          status = "drifted";
          action = stepAction(
            step,
            "setTrustlineFlags",
            `Set trustline flags for trustor "${step.change.trustor}" asset "${step.change.asset}".`,
            trustorId,
          );
          reasons.push(...flagDrifts);
        }
        break;
      }

      case "claimableBalance": {
        const balanceIdHex = options.predictedClaimableBalanceIds?.get(step.id);
        resolvedTargetAddress = balanceIdHex;
        if (balanceIdHex === undefined) {
          status = "unknown";
          reasons.push(
            "Predicted BalanceID unavailable for this claimable balance create; supply predictedClaimableBalanceIds from the builder layer to inspect the desired entry.",
          );
          break;
        }
        if (reader.getClaimableBalance === undefined) {
          status = "unknown";
          reasons.push(
            "Claimable balance observation unavailable: ledger reader does not expose getClaimableBalance.",
          );
          diagnostics.push(
            createReconciliationDiagnostic(
              "error",
              "RPC_OBSERVATION_FAILED",
              step.id,
              step.path,
              `RPC getClaimableBalance unavailable for predicted claimable balance "${balanceIdHex}".`,
            ),
          );
          break;
        }
        const lookup = await loadClaimableBalance(balanceIdHex, step);
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(
            `Claimable balance unavailable: ${lookup.errorMessage ?? "RPC error"}.`,
          );
          break;
        }
        if (lookup.value === null) {
          if (options.confirmedClaimableBalanceSteps?.has(step.id) === true) {
            status = "present";
            reasons.push(`Claimable balance ${balanceIdHex} was created successfully and is no longer on the ledger. Its consumption is not attributed.`);
            break;
          }
          status = "missing";
          action = stepAction(
            step,
            "createClaimableBalance",
            `Create claimable balance at predicted BalanceID ${balanceIdHex}.`,
            balanceIdHex,
          );
          reasons.push(
            `Claimable balance does not exist at predicted BalanceID ${balanceIdHex}.`,
          );
          break;
        }

        const desiredAsset = step.balance.resolvedAsset;
        let issuerId: string | undefined;
        if (desiredAsset.kind === "issued") {
          issuerId = accountAddressByAlias.get(desiredAsset.asset.issuer);
          if (issuerId === undefined) {
            status = "unknown";
            reasons.push("Asset issuer public key unavailable without rootSeed.");
            break;
          }
        }
        const desiredClaimantIds: string[] = [];
        let claimantKeyMissing = false;
        for (const claimant of step.balance.claimants) {
          const claimantId = accountAddressByAlias.get(claimant.destination);
          if (claimantId === undefined) {
            claimantKeyMissing = true;
            break;
          }
          desiredClaimantIds.push(claimantId);
        }
        if (claimantKeyMissing) {
          status = "unknown";
          reasons.push("Claimant public key unavailable without rootSeed.");
          break;
        }

        const observed = lookup.value;
        const diffs: string[] = [];
        const assetMatches =
          desiredAsset.kind === "native"
            ? observed.asset.type === "native"
            : observed.asset.type === "issued" &&
              observed.asset.code === desiredAsset.asset.code &&
              observed.asset.issuer === issuerId;
        if (!assetMatches) {
          diffs.push("asset");
        }
        if (
          observed.amountStroops !== decimalAmountToStroops(step.balance.amount).toString()
        ) {
          diffs.push("amount");
        }
        const claimantsMatch =
          observed.claimants.length === step.balance.claimants.length &&
          step.balance.claimants.every((claimant, claimantIndex) => {
            const observedClaimant = observed.claimants[claimantIndex];
            return (
              observedClaimant !== undefined &&
              observedClaimant.destination === desiredClaimantIds[claimantIndex] &&
              claimPredicateEquals(claimant.predicate, observedClaimant.predicate, options.claimableCreationTimes?.get(step.id))
            );
          });
        if (!claimantsMatch) {
          diffs.push("claimants");
        }

        if (diffs.length === 0) {
          status = "present";
          reasons.push(
            `Claimable balance at predicted BalanceID ${balanceIdHex} matches the desired asset, amount, and claimants.`,
          );
        } else {
          status = "drifted";
          reasons.push(
            `Claimable balance at predicted BalanceID ${balanceIdHex} differs from the desired declaration (${diffs.join(", ")}); entries are immutable, so no action is taken automatically (claim/remove out-of-band, then re-apply).`,
          );
        }
        break;
      }

      case "claimableClaim": {
        const claimantAccountId = accountAddressByAlias.get(step.claim.claimant);
        let balanceIdHex: string | undefined;
        let desiredPredicate: ManifestClaimPredicate | undefined;
        let createStepMissing = false;
        if (step.claim.resolvedBalance.kind === "balanceId") {
          balanceIdHex = step.claim.resolvedBalance.balanceIdHex;
        } else {
          const createStepId = claimableBalanceNodeId(step.claim.resolvedBalance.index);
          balanceIdHex = options.predictedClaimableBalanceIds?.get(createStepId);
          const createStep = plan.stepById[createStepId];
          if (createStep?.kind !== "claimableBalance") {
            createStepMissing = true;
          } else {
            desiredPredicate = createStep.balance.claimants.find(
              (claimant) => claimant.destination === step.claim.claimant,
            )?.predicate;
          }
        }
        resolvedTargetAddress = balanceIdHex;

        if (claimantAccountId === undefined) {
          status = "unknown";
          reasons.push("Claimant public key unavailable without rootSeed.");
          break;
        }
        if (createStepMissing) {
          status = "unknown";
          reasons.push("Referenced claimable balance create step is missing from the plan.");
          break;
        }
        if (balanceIdHex === undefined) {
          status = "unknown";
          reasons.push(
            "Predicted BalanceID unavailable for the referenced claimable balance create; supply predictedClaimableBalanceIds from the builder layer to inspect the claim target.",
          );
          break;
        }
        if (reader.getClaimableBalance === undefined) {
          status = "unknown";
          reasons.push(
            "Claimable balance observation unavailable: ledger reader does not expose getClaimableBalance.",
          );
          diagnostics.push(
            createReconciliationDiagnostic(
              "error",
              "RPC_OBSERVATION_FAILED",
              step.id,
              step.path,
              `RPC getClaimableBalance unavailable for claimable balance claim "${balanceIdHex}".`,
            ),
          );
          break;
        }

        const lookup = await loadClaimableBalance(balanceIdHex, step);
        if (!lookup.ok) {
          status = "unknown";
          reasons.push(
            `Claimable balance unavailable: ${lookup.errorMessage ?? "RPC error"}.`,
          );
          break;
        }
        if (lookup.value === null) {
          status = "present";
          reasons.push(
            step.claim.resolvedBalance.kind === "balanceId"
              ? `Claimable balance ${balanceIdHex} is absent; treated as already claimed (absence alone cannot distinguish claimed from never-created for explicit BalanceID claims).`
              : `Claimable balance ${balanceIdHex} is absent; the claim by "${step.claim.claimant}" is already effected (entry deletion is the terminal state).`,
          );
          break;
        }

        const observedClaimant = lookup.value.claimants.find(
          (claimant) => claimant.destination === claimantAccountId,
        );
        if (observedClaimant === undefined) {
          status = "drifted";
          reasons.push(
            `Claimant "${step.claim.claimant}" is not listed on claimable balance ${balanceIdHex}; the claim is blocked and no action is taken.`,
          );
          break;
        }
        if (step.claim.resolvedBalance.kind === "claimableBalance") {
          if (desiredPredicate === undefined) {
            status = "drifted";
            reasons.push(
              `Claimant "${step.claim.claimant}" is not a declared claimant of the referenced claimable balance create; the claim is blocked and no action is taken.`,
            );
            break;
          }
          if (!claimPredicateEquals(desiredPredicate, observedClaimant.predicate,
            options.claimableCreationTimes?.get(claimableBalanceNodeId(step.claim.resolvedBalance.index)))) {
            status = "drifted";
            reasons.push(
              `Observed predicate for claimant "${step.claim.claimant}" on claimable balance ${balanceIdHex} differs from the desired create declaration; the claim is blocked and no action is taken.`,
            );
            break;
          }
        }

        const claimableNow = evaluateClaimPredicate(observedClaimant.predicate, currentCheckpoint?.closeTime);
        if (claimableNow !== true) {
          status = claimableNow === undefined ? "unknown" : "drifted";
          reasons.push(claimableNow === undefined
            ? "The claim predicate cannot be evaluated from the observed ledger."
            : "The claim predicate is false at the latest observed ledger close time.");
          break;
        }
        status = "drifted";
        action = stepAction(
          step,
          "claimClaimableBalance",
          `Claim claimable balance ${balanceIdHex} as "${step.claim.claimant}".`,
          balanceIdHex,
        );
        reasons.push(
          `Claimant "${step.claim.claimant}" is listed on claimable balance ${balanceIdHex} with a matching predicate; the balance is claimable.`,
        );
        break;
      }

      case "payment": {
        const toAccountId = accountAddressByAlias.get(step.payment.to);
        resolvedTargetAddress = toAccountId;
        status = "unknown";
        action = stepAction(
          step,
          "none",
          `Manual or idempotency-tracked verification required before executing payment (${step.payment.amount} ${step.payment.asset}).`,
          toAccountId,
        );
        if (toAccountId === undefined) {
          reasons.push("Recipient account public key unavailable without rootSeed.");
        }
        reasons.push(
          "Payment completion cannot be inferred from account or trustline balances alone because unrelated transfers or subsequent spending cannot be distinguished without transaction history or a durable idempotency mechanism.",
        );
        diagnostics.push(
          createReconciliationDiagnostic(
            "info",
            "PAYMENT_UNVERIFIABLE",
            step.id,
            step.path,
            `Payment "${step.id}" (${step.payment.asset}) classified as unknown: Stellar RPC ledger entry balances cannot prove whether this transfer occurred; transaction history or a durable idempotency mechanism is required before emitting an automatic payment action.`,
          ),
        );
        break;
      }

      case "pathPayment": {
        // Payment-family (ADR-0011 D3): a path payment's settlement cannot be
        // proven from balances (variable conversion through offers), so it
        // always classifies unknown with no automatic action.
        const toAccountId = accountAddressByAlias.get(step.pathPayment.to);
        resolvedTargetAddress = toAccountId;
        status = "unknown";
        action = stepAction(
          step,
          "none",
          `Manual or idempotency-tracked verification required before executing path payment (${step.pathPayment.type}).`,
          toAccountId,
        );
        if (toAccountId === undefined) {
          reasons.push("Recipient account public key unavailable without rootSeed.");
        }
        reasons.push(
          "Path payment completion cannot be inferred from account or trustline balances alone because the offer-path conversion and subsequent spending cannot be distinguished without transaction history or a durable idempotency mechanism.",
        );
        diagnostics.push(
          createReconciliationDiagnostic(
            "info",
            "PAYMENT_UNVERIFIABLE",
            step.id,
            step.path,
            `Path payment "${step.id}" (${step.pathPayment.type}) classified as unknown: Stellar RPC ledger entry balances cannot prove whether this transfer occurred; transaction history or a durable idempotency mechanism is required before emitting an automatic path payment action.`,
          ),
        );
        break;
      }
    }

    if (step.sponsorship !== undefined) {
      if (options.completedSponsorshipSteps?.has(step.id)) {
        status = "present";
        action = stepAction(step, "none", "The recorded sponsorship transaction was verified.");
        reasons.push("The recorded atomic sponsorship transaction was verified.");
      } else if (options.authorizedSponsorshipSteps?.has(step.id) &&
          (status === "missing" || (step.kind === "accountOptions" && status === "drifted") ||
           ((step.kind === "offer" || step.kind === "claimableBalance") && status === "unknown"))) {
        status = "missing";
        action = stepAction(step, "sponsor", "Create the reserve entry in an atomic sponsorship window.");
        reasons.push("The caller authorized a new sponsorship attempt.");
      } else {
        status = "unknown";
        action = stepAction(step, "none", "Sponsorship requires atomic execution and verified sponsorship evidence.");
        reasons.push("Ledger entry data alone cannot establish the current sponsor.");
      }
    }

    if (action.kind !== "none") {
      actions.push(action);
    }
    reconciledSteps.push({
      step,
      status,
      action,
      reasons,
      ...(resolvedTargetAddress !== undefined ? { resolvedTargetAddress } : {}),
    });
  }

  const summary = summarizeReconciledSteps(reconciledSteps, actions.length);

  const resetDetection =
    options.previousCheckpoint === undefined
      ? undefined
      : latestLedger !== undefined
        ? detectNetworkReset({
            previousCheckpoint: options.previousCheckpoint,
            currentNetwork: networkInfo,
            currentLatestLedger: latestLedger,
            ...(health !== undefined ? { currentHealth: health } : {}),
            observedMissingCount: summary.missing,
          })
        : buildIncompleteResetResult(
            "Latest ledger observation was unavailable for reset comparison.",
            options.previousCheckpoint,
            summary.missing,
          );

  return {
    signed: false,
    submitted: false,
    network: plan.network,
    networkPassphrase: expectedPassphrase,
    steps: reconciledSteps,
    actions,
    summary,
    diagnostics,
    ...(currentCheckpoint !== undefined ? { currentCheckpoint } : {}),
    ...(resetDetection !== undefined ? { resetDetection } : {}),
  };
}

function summarizeReconciledSteps(
  steps: readonly ReconciledPlanStep[],
  actionCount: number,
): ReconciliationSummary {
  let present = 0;
  let missing = 0;
  let drifted = 0;
  let unknown = 0;
  for (const s of steps) {
    switch (s.status) {
      case "present":
        present++;
        break;
      case "missing":
        missing++;
        break;
      case "drifted":
        drifted++;
        break;
      case "unknown":
        unknown++;
        break;
    }
  }
  return {
    totalSteps: steps.length,
    present,
    missing,
    drifted,
    unknown,
    actionCount,
  };
}
