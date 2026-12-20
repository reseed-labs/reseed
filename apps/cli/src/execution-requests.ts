import { resolvePoolIntent } from "./pool-evidence.js";
import { resolveClawbackIntent } from "./clawback-evidence.js";
/**
 * Deterministic action-to-request mapping for P2-3 execution (Task 2).
 *
 * This module is pure: it translates an approved reconciler action for an
 * execution-plan step into the existing `@reseed-labs/stellar` unsigned builder
 * request DTOs. It never builds, signs, submits, polls, persists, or performs
 * any I/O. Transaction building (which may resolve source sequences via RPC)
 * remains the caller's job in a later task; this mapper only accepts
 * already-resolved addresses and, optionally, already-fetched source sequence
 * snapshots or an RPC source provider reference to embed in the request.
 *
 * Governance: payments require explicit `allowPayments: true` in the mapping
 * context and on the resulting request; external accounts are public-key-only
 * and are never treated as signable here; no secrets or XDR appear in results
 * or diagnostics (ADR-0006, ADR-0007 D3/D6).
 *
 * Downstream invariant (Task 3): a mapped request is NOT authorization to
 * submit. Before building/signing/submitting, the caller MUST combine the
 * Task 1 scheduler decision, the payment identity carried here, and validated
 * attempt history (including per-identity unmatched-history authorization).
 *
 * Sequencing: multi-transaction steps (`stepRequestCount > 1`) are NOT atomic.
 * Every returned request carries `atomic: false` and an `applicationOrder`
 * index mirroring its position in the returned array. Requests must be applied
 * sequentially in array order, and each must be verified on-ledger before the
 * next is built. When `requiresSequentialSourceFetch` is true the caller MUST
 * fetch the source sequence afresh after the previous transaction is confirmed
 * before building the next transaction; reusing a sequence produces `txBadSeq`.
 * Snapshot sequences are pre-progressed per source account across the whole
 * batch, so no duplicate sequence is emitted for one source in a batch.
 *
 * Payment identity binding requires the full execution plan in the context:
 * expected three-part identities are re-derived for every payment in the plan
 * (declaration order) and compared with the caller-supplied identity set, so
 * a singleton fingerprint check can never prove occurrence correctness.
 *
 * Log safety: request DTOs embed the injected RPC source provider by reference
 * for `kind: "rpc"` sources. Arbitrary provider objects may carry credentials
 * or non-serializable state and MUST NOT be logged or JSON-serialized; treat
 * RPC-sourced DTOs as opaque references, never as safe log payloads.
 *
 * Address validation uses `@reseed-labs/stellar`'s encapsulated StrKey check (via
 * `buildAccountLedgerKeyBase64`, the same technique as core schema validation)
 * so malformed or checksum-invalid `G...` values fail closed here. Complex
 * SDK-only checks that have no exported validator — notably signed-payload
 * StrKey checksum validation — are deliberately deferred to the builders in
 * `packages/stellar`, which remain the authoritative final boundary.
 */
import {
  ExecutorContractError,
  claimableBalanceNodeId,
  deriveAliasedPaymentLogicalIntentId,
  derivePaymentIdentitiesForManifest,
  type ExecutionPlan,
  type ManifestAccountOptions,
  type ExecutionPlanStep,
  type ExecutorAssetIdentity,
  type PaymentPlanStep,
  type PaymentIdentity,
  type ReconciledPlanStep,
} from "@reseed-labs/core";
import {
  MainnetRefusedError,
  STELLAR_ACCOUNT_FLAGS,
  buildAccountLedgerKeyBase64,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  parseStellarAmountString,
  sanitizeErrorMessage,
  type BuildBumpSequenceTxInput,
  type BuildChangeTrustTxInput,
  type BuildPoolShareTrustTxInput,
  type BuildPoolOperationTxInput,
  type BuildClaimClaimableBalanceTxInput,
  type BuildCreateAccountTxInput,
  type BuildCreateClaimableBalanceTxInput,
  type BuildDeploySacTxInput,
  type BuildManageDataTxInput,
  type BuildPathPaymentStrictReceiveTxInput,
  type BuildPathPaymentStrictSendTxInput,
  type BuildPaymentTxInput,
  type BuildOfferTxInput,
  type BuildClawbackTxInput,
  type SponsoredEntryOperation,
  type SponsorshipTarget,
  type DecodedOfferResult,
  type BuildSetTrustlineFlagsTxInput,
  type ClassicAssetRef,
  type IssuedAssetRef,
  type RpcSourceAccountProvider,
  type SetOptionsSignerInput,
  type SupportedNetwork,
  type TransactionSourceInput,
} from "@reseed-labs/stellar";
import { mapFlagListToMask, toSetOptionsSignerInput } from "./seed-helpers.js";

export type ExecutionRequestMappingErrorCode =
  | "MAINNET_REFUSED"
  | "UNSUPPORTED_NETWORK"
  | "UNSUPPORTED_ACTION"
  | "INCONSISTENT_ACTION"
  | "NOT_EXECUTABLE"
  | "ADDRESS_UNAVAILABLE"
  | "ADDRESS_INVALID"
  | "SOURCE_UNAVAILABLE"
  | "SAC_SOURCE_UNAVAILABLE"
  | "SIGNER_ADDRESS_UNAVAILABLE"
  | "EMPTY_SET_OPTIONS"
  | "OVERLAPPING_FLAGS"
  | "INVALID_AMOUNT"
  | "PAYMENT_OPT_IN_REQUIRED"
  | "PAYMENT_IDENTITY_REQUIRED"
  | "PAYMENT_IDENTITY_MISMATCH"
  | "PAYMENT_IDENTITY_DERIVATION_FAILED"
  | "INVALID_INPUT";

/**
 * Planner-generated step ids/paths only (`account:alice`, `payments[0]`, …).
 * Anything else is omitted from errors and refused by the mapper, so a
 * secret-shaped fabricated id/path can never be echoed back to callers/logs.
 */
const SAFE_STEP_ID_PATTERN = /^[a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/;
const SAFE_STEP_PATH_PATTERN =
  /^(accounts|assets|trustlines|payments|sacs|dataEntries|claimableBalances|claimableClaims|bumpSequences|trustlineFlags|pathPayments|offers|clawbacks|sponsorshipRevocations|poolShareTrustlines|poolOperations)(\[\d+\])?(\.[a-zA-Z][a-zA-Z0-9]*)?$/;

function safeStepId(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 128 && SAFE_STEP_ID_PATTERN.test(value)
    ? value
    : undefined;
}

function safeStepPath(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 128 && SAFE_STEP_PATH_PATTERN.test(value)
    ? value
    : undefined;
}

export class ExecutionRequestMappingError extends Error {
  readonly code: ExecutionRequestMappingErrorCode;
  readonly stepId?: string;
  readonly path?: string;

  constructor(
    code: ExecutionRequestMappingErrorCode,
    message: string,
    options: { readonly stepId?: string; readonly path?: string } = {},
  ) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
    const stepId = safeStepId(options.stepId);
    if (stepId !== undefined) {
      this.stepId = stepId;
    }
    const path = safeStepPath(options.path);
    if (path !== undefined) {
      this.path = path;
    }
  }
}

export interface ExecutionRequestMappingContext {
  /**
   * MUST match the original plan network; `context.network` is the network the
   * derived requests target and is cross-checked against `plan.network` when a
   * plan is supplied.
   */
  readonly network: SupportedNetwork;
  /**
   * Full execution plan. Required for payment identity binding, which must
   * validate the complete manifest identity set rather than a singleton.
   */
  readonly plan?: ExecutionPlan;
  /** Alias → resolved `G...` public key (external and derived alike). */
  readonly addresses: ReadonlyMap<string, string>;
  /**
   * Already-fetched source sequence by account public key. Preferred over the
   * RPC provider so mapping stays deterministic; the caller fetches these.
   */
  readonly sourceAccountSequences?: ReadonlyMap<string, string>;
  /** Optional RPC source provider embedded in requests when no snapshot exists. */
  readonly rpcSourceAccountProvider?: RpcSourceAccountProvider;
  /** ADR-0007 D3.1: payment requests are refused unless this is exactly true. */
  readonly allowPayments?: boolean;
  /** Three-part payment identities keyed by planner step id (Task 1). */
  readonly paymentIdentities?: ReadonlyMap<string, PaymentIdentity>;
  /** Fallback SAC source alias when a declaration omits `source` (manifest accounts[0]). */
  readonly fallbackSacSourceAlias?: string;
  /**
   * Predicted BalanceIDs keyed by claimable-balance create step id
   * (`claimable:<index>`), derived by the caller from builder-layer unsigned
   * transactions (ADR-0009 D5). Required to map alias-reference claims.
   */
  readonly predictedClaimableBalanceIds?: ReadonlyMap<string, string>;
  /** Verified result for an existing offer, bound to this exact step. */
  readonly verifiedOfferResults?: ReadonlyMap<string, DecodedOfferResult>;
  /** Create steps approved by the attempt-history scheduler. */
  readonly authorizedClawbackSteps?: ReadonlySet<string>;
  readonly authorizedSponsorshipRevocations?: ReadonlyMap<string, SponsorshipTarget>;
  readonly authorizedSponsorshipSteps?: ReadonlySet<string>;
  readonly authorizedPoolSteps?: ReadonlySet<string>;
  readonly authorizedOfferCreates?: ReadonlySet<string>;
  readonly feeStroops?: string | number;
  readonly timeoutSeconds?: number;
}

interface BaseExecutionRequest {
  readonly stepId: string;
  readonly path: string;
  /** 0-based index within this step's request list. */
  readonly stepRequestIndex?: number;
  /** Total requests emitted for this step; greater than 1 means non-atomic. */
  readonly stepRequestCount?: number;
  /**
   * Machine-readable non-atomicity contract. Always `false` on requests
   * returned by the public mapping functions: a batch (and any multi-request
   * step) is a sequence of separate transactions, never an atomic unit, so a
   * later transaction can fail after earlier ones have landed.
   */
  readonly atomic?: false;
  /**
   * Global 0-based position in the returned (single-step or batch) array.
   * Always present on returned requests; array order is authoritative and
   * equals this index. Requests MUST be applied in this order, each verified
   * on-ledger before the next is built.
   */
  readonly applicationOrder?: number;
  /**
   * True when this request uses an RPC source account shared with another
   * request in the mapped set: the caller MUST fetch the source sequence afresh
   * after the previous transaction is confirmed before building this one.
   * Snapshot sources are never marked; their sequences are pre-progressed.
   */
  readonly requiresSequentialSourceFetch?: boolean;
}

/**
 * Deferred differential convergence request for an `accountOptions` step
 * (ADR-0010 D3/D5). The mapper is pure and has no observed ledger entry, so
 * it carries the desired options plus the resolved source; the transaction
 * adapter fetches the observed entry at prepare time, computes the minimal
 * staged differential via `@reseed-labs/core`, and builds one atomic
 * multi-operation transaction.
 */
export interface SetOptionsConvergenceRequestInput {
  readonly network: SupportedNetwork;
  readonly sourceAccount: TransactionSourceInput;
  readonly feeStroops?: string | number;
  readonly timeoutSeconds?: number;
  /** Never set by the mapper (convergence is single-account); kept for DTO symmetry. */
  readonly operationSource?: string;
  /** Account (`G...`) whose options converge; also the transaction source. */
  readonly accountId: string;
  readonly options: ManifestAccountOptions;
}

export type ExecutionRequest =
  | (BaseExecutionRequest & { readonly kind: "poolOperation"; readonly actionKind: "poolOperation";
      readonly allowPayments: true; readonly request: BuildPoolOperationTxInput })
  | (BaseExecutionRequest & { readonly kind: "poolShareTrust"; readonly actionKind: "establishTrustline";
      readonly request: BuildPoolShareTrustTxInput })
  | (BaseExecutionRequest & {
      readonly kind: "revokeSponsorship";
      readonly actionKind: "revokeSponsorship";
      readonly allowPayments: true;
      readonly request: { readonly network: SupportedNetwork; readonly sourceAccount: TransactionSourceInput;
        readonly target: SponsorshipTarget; readonly allowPayments: true; readonly operationSource?: string;
        readonly feeStroops?: string | number; readonly timeoutSeconds?: number };
    })
  | (BaseExecutionRequest & {
      readonly kind: "sponsored";
      readonly actionKind: "sponsor";
      readonly allowPayments: true;
      readonly request: {
        readonly network: SupportedNetwork;
        readonly sourceAccount: TransactionSourceInput;
        readonly operationSource?: string;
        readonly sponsoredAccount: string;
        readonly operation: SponsoredEntryOperation;
        readonly allowPayments: true;
        readonly feeStroops?: string | number;
        readonly timeoutSeconds?: number;
      };
    })
  | (BaseExecutionRequest & {
      readonly kind: "clawback";
      readonly actionKind: "clawback";
      readonly allowPayments: true;
      readonly request: BuildClawbackTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "offer";
      readonly actionKind: "offer";
      readonly allowPayments: true;
      readonly request: BuildOfferTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "createAccount";
      readonly actionKind: "create";
      readonly request: BuildCreateAccountTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "pathPaymentStrictSend";
      readonly actionKind: "pathPayment";
      readonly request: BuildPathPaymentStrictSendTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "pathPaymentStrictReceive";
      readonly actionKind: "pathPayment";
      readonly request: BuildPathPaymentStrictReceiveTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "bumpSequence";
      readonly actionKind: "bumpSequence";
      readonly request: BuildBumpSequenceTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "setTrustLineFlags";
      readonly actionKind: "setTrustlineFlags";
      readonly request: BuildSetTrustlineFlagsTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "setOptionsConvergence";
      readonly actionKind: "update";
      readonly request: SetOptionsConvergenceRequestInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "changeTrust";
      readonly actionKind: "establishTrustline";
      readonly request: BuildChangeTrustTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "deploySac";
      readonly actionKind: "deploySac";
      readonly request: BuildDeploySacTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "payment";
      readonly actionKind: "payment";
      readonly request: BuildPaymentTxInput;
      /** Always literal true on a successfully mapped payment request. */
      readonly allowPayments: true;
      /**
       * Stable three-part identity (ADR-0007 D6.2), mandatory and validated
       * against the complete manifest identity set.
       */
      readonly paymentIdentity: PaymentIdentity;
    })
  | (BaseExecutionRequest & {
      readonly kind: "manageData";
      readonly actionKind: "create" | "update" | "delete";
      readonly request: BuildManageDataTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "createClaimableBalance";
      readonly actionKind: "createClaimableBalance";
      readonly request: BuildCreateClaimableBalanceTxInput;
    })
  | (BaseExecutionRequest & {
      readonly kind: "claimClaimableBalance";
      readonly actionKind: "claimClaimableBalance";
      readonly request: BuildClaimClaimableBalanceTxInput;
    });

export type ExecutionRequestMappingResult =
  | {
      readonly ok: true;
      readonly stepId: string;
      readonly requests: readonly ExecutionRequest[];
    }
  | { readonly ok: false; readonly error: ExecutionRequestMappingError };

/**
 * Batch mapping never reports partial success: if any step fails, the whole
 * batch is `{ ok: false, errors }` with no requests attached, so a caller
 * cannot accidentally execute an incomplete request set.
 */
export type ExecutionRequestBatchResult =
  | { readonly ok: true; readonly requests: readonly ExecutionRequest[] }
  | { readonly ok: false; readonly errors: readonly ExecutionRequestMappingError[] };

const UNSIGNED_INTEGER_PATTERN = /^\d+$/;
const HEX_64_PATTERN = /^[0-9a-f]{64}$/;
const ED25519_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;
const MAX_SOURCE_SEQUENCE = 9_223_372_036_854_775_806n;
const MAX_FEE_STROOPS = 4_294_967_295n;
const MIN_FEE_STROOPS = 100n;
const MAX_TIMEOUT_SECONDS = 31_536_000;
const MAX_WEIGHT_OR_THRESHOLD = 255;
const MAX_HOME_DOMAIN_BYTES = 32;

function fail(
  code: ExecutionRequestMappingErrorCode,
  message: string,
  step: ExecutionPlanStep,
): never {
  throw new ExecutionRequestMappingError(code, message, { stepId: step.id, path: step.path });
}

/**
 * Validates a Stellar Ed25519 public key through `@reseed-labs/stellar`'s
 * encapsulated StrKey validation (the same `buildAccountLedgerKeyBase64`
 * technique used by core schema validation), so checksum-invalid values fail
 * closed here instead of reaching a builder DTO. Never echoes the raw value.
 */
function isValidEd25519PublicKey(value: unknown): value is string {
  if (typeof value !== "string" || !ED25519_PUBLIC_KEY_PATTERN.test(value)) {
    return false;
  }
  try {
    buildAccountLedgerKeyBase64(value);
    return true;
  } catch {
    return false;
  }
}

function resolveAddress(
  context: ExecutionRequestMappingContext,
  step: ExecutionPlanStep,
  alias: string,
  label: string,
): string {
  const publicKey = context.addresses.get(alias);
  if (publicKey === undefined) {
    fail("ADDRESS_UNAVAILABLE", `No resolved address for ${label} account.`, step);
  }
  if (!isValidEd25519PublicKey(publicKey)) {
    fail(
      "ADDRESS_INVALID",
      `Resolved address for ${label} account is not a valid Stellar account public key.`,
      step,
    );
  }
  return publicKey;
}

interface SequenceAllocationState {
  /** Next unallocated snapshot sequence per source account id. */
  readonly nextSnapshotSequence: Map<string, bigint>;
}

function createSequenceAllocationState(): SequenceAllocationState {
  return { nextSnapshotSequence: new Map() };
}

function resolveSourceAccountForId(
  context: ExecutionRequestMappingContext,
  step: ExecutionPlanStep,
  accountId: string,
  label: string,
  allocation: SequenceAllocationState,
): TransactionSourceInput {
  const baseSequence = context.sourceAccountSequences?.get(accountId);
  if (baseSequence !== undefined) {
    if (!UNSIGNED_INTEGER_PATTERN.test(baseSequence)) {
      fail(
        "INVALID_INPUT",
        `Source sequence for ${label} must be a non-negative integer string.`,
        step,
      );
    }
    const next = allocation.nextSnapshotSequence.get(accountId) ?? BigInt(baseSequence);
    if (next > MAX_SOURCE_SEQUENCE) {
      fail("INVALID_INPUT", `Source sequence for ${label} exceeds the Stellar int64 limit.`, step);
    }
    allocation.nextSnapshotSequence.set(accountId, next + 1n);
    return { kind: "snapshot", accountId, sequence: next.toString() };
  }
  if (context.rpcSourceAccountProvider !== undefined) {
    // No sequence is allocated here: repeated RPC sources are grouped at
    // finalization and marked requiresSequentialSourceFetch instead.
    return { kind: "rpc", accountId, rpcClient: context.rpcSourceAccountProvider };
  }
  fail(
    "SOURCE_UNAVAILABLE",
    `No source sequence snapshot or RPC source provider for ${label}.`,
    step,
  );
}

function resolveSourceAccount(
  context: ExecutionRequestMappingContext,
  step: ExecutionPlanStep,
  alias: string,
  label: string,
  allocation: SequenceAllocationState,
): TransactionSourceInput {
  const accountId = resolveAddress(context, step, alias, label);
  return resolveSourceAccountForId(context, step, accountId, label, allocation);
}

function validateAmount(
  step: ExecutionPlanStep,
  value: string,
  options: { readonly allowZero: boolean; readonly label: string },
): string {
  try {
    return parseStellarAmountString(value, {
      allowZero: options.allowZero,
      label: options.label,
    });
  } catch (error) {
    throw new ExecutionRequestMappingError(
      "INVALID_AMOUNT",
      error instanceof Error ? error.message : `${options.label} is invalid.`,
      { stepId: step.id, path: step.path },
    );
  }
}

function validateFee(step: ExecutionPlanStep, fee: string | number | undefined): string | number | undefined {
  if (fee === undefined) {
    return undefined;
  }
  const asString =
    typeof fee === "number"
      ? Number.isSafeInteger(fee) && fee >= 0
        ? String(fee)
        : ""
      : fee;
  if (!UNSIGNED_INTEGER_PATTERN.test(asString)) {
    fail("INVALID_INPUT", "feeStroops must be a non-negative integer string or safe integer.", step);
  }
  const parsed = BigInt(asString);
  if (parsed < MIN_FEE_STROOPS || parsed > MAX_FEE_STROOPS) {
    fail(
      "INVALID_INPUT",
      `feeStroops must be between ${String(MIN_FEE_STROOPS)} and ${String(MAX_FEE_STROOPS)}.`,
      step,
    );
  }
  return fee;
}

function validateTimeout(step: ExecutionPlanStep, timeout: number | undefined): number | undefined {
  if (timeout === undefined) {
    return undefined;
  }
  if (
    !Number.isInteger(timeout) ||
    timeout < 0 ||
    timeout > MAX_TIMEOUT_SECONDS
  ) {
    fail(
      "INVALID_INPUT",
      `timeoutSeconds must be an integer between 0 and ${String(MAX_TIMEOUT_SECONDS)}.`,
      step,
    );
  }
  return timeout;
}

function validateWeightOrThreshold(step: ExecutionPlanStep, value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_WEIGHT_OR_THRESHOLD) {
    fail(
      "INVALID_INPUT",
      `${label} must be an integer between 0 and ${String(MAX_WEIGHT_OR_THRESHOLD)}.`,
      step,
    );
  }
  return value;
}

function mapValidatedFlags(
  step: ExecutionPlanStep,
  flags: readonly (keyof typeof STELLAR_ACCOUNT_FLAGS)[] | undefined,
  label: string,
): number | undefined {
  if (flags === undefined || flags.length === 0) {
    return undefined;
  }
  for (const flag of flags) {
    if (!Object.hasOwn(STELLAR_ACCOUNT_FLAGS, flag)) {
      fail("INVALID_INPUT", `Unknown ${label} account flag.`, step);
    }
  }
  return mapFlagListToMask(flags);
}

/**
 * Validates a mapped setOptions signer before DTO construction. Exported so
 * the default-deny branch can be exercised directly: through the mapper the
 * producer (`toSetOptionsSignerInput`) already rejects unknown signer types
 * by returning `undefined`, so this default branch is defense-in-depth for
 * direct or future producers.
 */
export function validateMappedSigner(step: ExecutionPlanStep, signer: SetOptionsSignerInput): void {
  if (!Number.isInteger(signer.weight) || signer.weight < 0 || signer.weight > MAX_WEIGHT_OR_THRESHOLD) {
    fail("INVALID_INPUT", "Signer weight must be an integer between 0 and 255.", step);
  }
  switch (signer.type) {
    case "ed25519PublicKey":
      if (!isValidEd25519PublicKey(signer.publicKey)) {
        fail("SIGNER_ADDRESS_UNAVAILABLE", "Signer public key is not a valid G... account.", step);
      }
      break;
    case "sha256Hash":
    case "preAuthTx":
      if (typeof signer.hashHex !== "string" || !HEX_64_PATTERN.test(signer.hashHex.toLowerCase())) {
        fail("INVALID_INPUT", "Signer hash must be a 64-character hex string.", step);
      }
      break;
    case "signedPayload":
      // Cheap shape only: full signed-payload StrKey checksum validation has
      // no exported SDK-free validator and is deliberately deferred to the
      // builder boundary (`buildSetOptionsTransaction`).
      if (
        typeof signer.payloadStrKey !== "string" ||
        !signer.payloadStrKey.startsWith("P") ||
        signer.payloadStrKey.length === 0
      ) {
        fail("INVALID_INPUT", "Signed-payload signer requires a P... payload strkey.", step);
      }
      break;
    default:
      // Default-deny: unknown or unsupported runtime signer types must never
      // reach DTO construction, even if a future producer emits them.
      fail("INVALID_INPUT", "Unsupported signer type.", step);
  }
}

function validateAssetCode(step: ExecutionPlanStep, code: string): void {
  if (code.length === 0 || code.length > 12 || !/^[A-Za-z0-9]+$/.test(code)) {
    fail("INVALID_INPUT", "Issued asset code must be 1-12 alphanumeric characters.", step);
  }
}

function resolveClassicAsset(
  context: ExecutionRequestMappingContext,
  step: ExecutionPlanStep,
  resolvedAsset:
    | { readonly kind: "native" }
    | { readonly kind: "issued"; readonly asset: { readonly code: string; readonly issuer: string } },
): ClassicAssetRef {
  if (resolvedAsset.kind === "native") {
    return { type: "native" };
  }
  validateAssetCode(step, resolvedAsset.asset.code);
  const issuer = resolveAddress(context, step, resolvedAsset.asset.issuer, "issuer");
  return { type: "issued", code: resolvedAsset.asset.code, issuer };
}

function toExecutorAsset(asset: ClassicAssetRef): ExecutorAssetIdentity {
  return asset.type === "native"
    ? { kind: "native" }
    : { kind: "issued", code: asset.code, issuer: asset.issuer };
}

function assertConsistentAction(
  step: ExecutionPlanStep,
  reconciled: ReconciledPlanStep,
  expected: string,
): void {
  if (reconciled.action.kind !== expected) {
    fail(
      "INCONSISTENT_ACTION",
      `Reconciler action is inconsistent with the plan step (expected "${expected}").`,
      step,
    );
  }
}

/**
 * Fail-closed status/action whitelist, checked as a pair per step kind.
 *
 * The recognized combinations mirror exactly what the core reconciler emits
 * (`packages/core/src/reconciler.ts`): account `missing+create|fund|none`,
 * `present+none`, `unknown+none`; accountOptions `missing|drifted+update`,
 * `present+none`, `unknown+none`; asset `missing|present|unknown+none`;
 * trustline `missing|drifted+establishTrustline`, `present+none`,
 * `unknown+none`; SAC `missing+deploySac`, `present|drifted|unknown+none`;
 * payment always `unknown+none`. This matches the scheduler's executable
 * surface (`scheduleExecutionWaves` in `packages/core/src/executor.ts`):
 * non-payment steps execute only from `missing`/`drifted` with their
 * executable action, and payments execute only at `unknown+none`.
 *
 * Recognized-but-unmappable combinations (present, unknown non-payment,
 * Friendbot fund, actionless steps) keep their existing typed rejections in
 * the guards and switch cases; fabricated pairs (e.g. `drifted+create`)
 * match no recognized combination and are rejected here before any DTO is
 * constructed.
 */
function assertRecognizedStatusAction(
  step: ExecutionPlanStep,
  reconciled: ReconciledPlanStep,
): void {
  const status = reconciled.status;
  const action = reconciled.action.kind;
  let allowed: boolean;
  switch (step.kind) {
    case "poolShareTrustline":
      allowed = ((status === "missing" || status === "drifted") && action === "establishTrustline") ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "poolOperation":
      allowed = status === "missing" && action === "poolOperation" || status === "present" && action === "none";
      break;
    case "account":
      allowed =
        (status === "missing" && (action === "create" || action === "fund" || action === "none")) ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "accountOptions":
      allowed =
        ((status === "missing" || status === "drifted") && action === "update") ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "bumpSequence":
      allowed =
        ((status === "missing" || status === "drifted") && action === "bumpSequence") ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "trustlineFlags":
      allowed =
        ((status === "missing" || status === "drifted") && action === "setTrustlineFlags") ||
        // missing + none: reconciler intentionally withholds the action when
        // the trustline is absent and no creation step is planned.
        (status === "missing" && action === "none") ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "asset":
      allowed =
        action === "none" &&
        (status === "present" || status === "missing" || status === "unknown");
      break;
    case "trustline":
      allowed =
        ((status === "missing" || status === "drifted") && action === "establishTrustline") ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "sac":
      allowed =
        (status === "missing" && action === "deploySac") ||
        (action === "none" &&
          (status === "present" || status === "drifted" || status === "unknown"));
      break;
    case "payment":
      allowed = status === "unknown" && action === "none";
      break;
    case "pathPayment":
      allowed = status === "unknown" && action === "none";
      break;
    case "sponsorshipRevocation":
      allowed = status === "missing" && action === "revokeSponsorship";
      break;
    case "clawback":
      allowed = status === "missing" && action === "clawback";
      break;
    case "offer":
      allowed = (status === "missing" || status === "drifted") && action === "offer" ||
        (status === "present" || status === "unknown") && action === "none";
      break;
    case "dataEntry":
      allowed =
        ((status === "missing" || status === "drifted") &&
          (action === "create" || action === "update" || action === "delete")) ||
        ((status === "present" || status === "unknown") && action === "none");
      break;
    case "claimableBalance":
      allowed =
        (status === "missing" && action === "createClaimableBalance") ||
        ((status === "present" || status === "drifted" || status === "unknown") &&
          action === "none");
      break;
    case "claimableClaim":
      allowed =
        (status === "drifted" && action === "claimClaimableBalance") ||
        ((status === "present" || status === "drifted" || status === "unknown") &&
          action === "none");
      break;
  }
  if (!allowed) {
    fail(
      "INCONSISTENT_ACTION",
      "Reconciliation status and action combination is not valid for this step kind.",
      step,
    );
  }
}

function identityRecord(identity: PaymentIdentity): Record<string, unknown> {
  return identity as unknown as Record<string, unknown>;
}

function validateIdentityShape(step: ExecutionPlanStep, identity: PaymentIdentity): void {
  const candidate: unknown = identity;
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    fail(
      "PAYMENT_IDENTITY_MISMATCH",
      "Payment identity is malformed (expected version 1 and three 64-char lowercase hex components).",
      step,
    );
  }
  const record = identityRecord(identity);
  const allowedIdentityKeys = new Set([
    "version",
    "logicalIntentId",
    "occurrenceId",
    "payloadFingerprint",
  ]);
  // Complete own-key validation: Reflect.ownKeys also surfaces
  // non-enumerable and symbol-keyed own properties that Object.keys misses.
  // The prototype must be plain (Object.prototype or null) per the
  // plain-object contract in the error message below.
  const ownKeys = Reflect.ownKeys(record);
  const prototype: unknown = Object.getPrototypeOf(record);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    ownKeys.length !== allowedIdentityKeys.size ||
    ownKeys.some((key) => typeof key !== "string" || !allowedIdentityKeys.has(key))
  ) {
    fail(
      "PAYMENT_IDENTITY_MISMATCH",
      "Payment identity must be a plain object with exactly version, logicalIntentId, occurrenceId, and payloadFingerprint.",
      step,
    );
  }
  if (
    record["version"] !== 1 ||
    typeof record["logicalIntentId"] !== "string" ||
    !HEX_64_PATTERN.test(record["logicalIntentId"]) ||
    typeof record["occurrenceId"] !== "string" ||
    !HEX_64_PATTERN.test(record["occurrenceId"]) ||
    typeof record["payloadFingerprint"] !== "string" ||
    !HEX_64_PATTERN.test(record["payloadFingerprint"])
  ) {
    fail(
      "PAYMENT_IDENTITY_MISMATCH",
      "Payment identity is malformed (expected version 1 and three 64-char lowercase hex components).",
      step,
    );
  }
}

function sameIdentity(a: PaymentIdentity, b: PaymentIdentity): boolean {
  const left = identityRecord(a);
  const right = identityRecord(b);
  return (
    left["version"] === right["version"] &&
    left["logicalIntentId"] === right["logicalIntentId"] &&
    left["occurrenceId"] === right["occurrenceId"] &&
    left["payloadFingerprint"] === right["payloadFingerprint"]
  );
}

/**
 * Independently derives the expected identity for every payment in the plan
 * (declaration order) from the complete manifest, resolved addresses, canonical
 * assets, and stroop-normalized amounts. This is the trusted binding used to
 * reject missing, duplicate, swapped, or stale identities.
 */
interface CurrentPaymentResolution {
  readonly stepId: string;
  readonly sourceAccount: string;
  readonly destinationAccount: string;
  readonly asset: ExecutorAssetIdentity;
  readonly amount: string;
}

function deriveExpectedPaymentIdentities(
  plan: ExecutionPlan,
  context: ExecutionRequestMappingContext,
  step: ExecutionPlanStep,
  currentResolution?: CurrentPaymentResolution,
): ReadonlyMap<string, PaymentIdentity> {
  const paymentSteps = plan.steps
    .filter((candidate): candidate is PaymentPlanStep => candidate.kind === "payment")
    .sort((a, b) => a.declarationIndex - b.declarationIndex);

  const seenStepIds = new Set<string>();
  for (const paymentStep of paymentSteps) {
    if (seenStepIds.has(paymentStep.id)) {
      fail(
        "PAYMENT_IDENTITY_MISMATCH",
        "Payment identity set contains a duplicate payment step identity.",
        step,
      );
    }
    seenStepIds.add(paymentStep.id);
  }

  const inputs = paymentSteps.map((paymentStep) => {
    // The step being mapped was already resolved exactly once by the caller;
    // reuse those values for fingerprinting instead of resolving again.
    if (currentResolution !== undefined && paymentStep.id === currentResolution.stepId) {
      return {
        network: plan.network,
        ...(paymentStep.payment.alias !== undefined
          ? { paymentAlias: paymentStep.payment.alias }
          : {}),
        sourceAccount: currentResolution.sourceAccount,
        destinationAccount: currentResolution.destinationAccount,
        asset: currentResolution.asset,
        amount: currentResolution.amount,
      };
    }
    const sourceAccount = resolveAddress(
      context,
      paymentStep,
      paymentStep.payment.from,
      "payment sender",
    );
    const destinationAccount = resolveAddress(
      context,
      paymentStep,
      paymentStep.payment.to,
      "payment recipient",
    );
    const asset = resolveClassicAsset(context, paymentStep, paymentStep.payment.resolvedAsset);
    return {
      network: plan.network,
      ...(paymentStep.payment.alias !== undefined
        ? { paymentAlias: paymentStep.payment.alias }
        : {}),
      sourceAccount,
      destinationAccount,
      asset: toExecutorAsset(asset),
      amount: validateAmount(paymentStep, paymentStep.payment.amount, {
        allowZero: false,
        label: "payment amount",
      }),
    };
  });

  let identities: readonly PaymentIdentity[];
  try {
    identities = derivePaymentIdentitiesForManifest(inputs);
  } catch (error) {
    if (error instanceof ExecutorContractError) {
      fail(
        "PAYMENT_IDENTITY_DERIVATION_FAILED",
        "Unable to derive canonical payment identities for the manifest; check resolved addresses and assets.",
        step,
      );
    }
    throw error;
  }
  if (identities.length !== inputs.length) {
    fail(
      "PAYMENT_IDENTITY_DERIVATION_FAILED",
      "Unable to derive canonical payment identities for the manifest; check resolved addresses and assets.",
      step,
    );
  }

  return new Map(
    paymentSteps.map((paymentStep, index) => [paymentStep.id, identities[index] as PaymentIdentity]),
  );
}

/**
 * Derives the canonical three-part payment identities for the complete
 * manifest payment set, keyed by planner step id. This is the same
 * derivation the mapper binds against internally
 * ({@link deriveExpectedPaymentIdentities}): every payment step in
 * declaration order, resolved source/destination public keys, canonical
 * asset, and stroop-normalized amounts — never per-payment in isolation.
 * Composition roots use this to supply the scheduler (and the adapter,
 * which re-validates the supplied set against this derivation) without
 * duplicating the algorithm. Manifests with no payment steps yield an
 * empty map. Throws {@link ExecutionRequestMappingError} on unresolved
 * addresses/assets or invalid amounts.
 */
export function derivePaymentIdentitiesByStepId(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string>,
): ReadonlyMap<string, PaymentIdentity> {
  const paymentSteps = plan.steps
    .filter((candidate): candidate is PaymentPlanStep => candidate.kind === "payment")
    .sort((a, b) => a.declarationIndex - b.declarationIndex);
  if (paymentSteps.length === 0) {
    return new Map();
  }
  const context: ExecutionRequestMappingContext = {
    network: plan.network,
    plan,
    addresses,
  };
  return deriveExpectedPaymentIdentities(
    plan,
    context,
    paymentSteps[0] as PaymentPlanStep,
  );
}

/**
 * Validates the caller-supplied identity set against the trusted expected set.
 * Returns the identity bound to the requested step.
 */
function bindPaymentIdentity(
  plan: ExecutionPlan,
  context: ExecutionRequestMappingContext,
  step: ExecutionPlanStep,
  currentResolution?: CurrentPaymentResolution,
): PaymentIdentity {
  const expected = deriveExpectedPaymentIdentities(plan, context, step, currentResolution);
  const supplied = context.paymentIdentities;
  if (supplied === undefined) {
    fail(
      "PAYMENT_IDENTITY_REQUIRED",
      "Payment step has no three-part payment identity in the mapping context.",
      step,
    );
  }

  for (const stepId of expected.keys()) {
    if (!supplied.has(stepId)) {
      fail("PAYMENT_IDENTITY_MISMATCH", "Payment identity set is missing a required identity.", step);
    }
  }
  for (const stepId of supplied.keys()) {
    if (!expected.has(stepId)) {
      fail(
        "PAYMENT_IDENTITY_MISMATCH",
        "Payment identity set contains an identity for an unknown payment step.",
        step,
      );
    }
  }

  const seenIdentityKeys = new Set<string>();
  for (const [stepId, identity] of supplied) {
    validateIdentityShape(step, identity);
    const identityKey = `${identity.logicalIntentId}:${identity.occurrenceId}`;
    if (seenIdentityKeys.has(identityKey)) {
      fail(
        "PAYMENT_IDENTITY_MISMATCH",
        "Two payment steps share the same intent and occurrence identity.",
        step,
      );
    }
    seenIdentityKeys.add(identityKey);

    // Independent alias-anchor verification (before full equality, so a
    // renamed alias is rejected as an alias mismatch in its own right).
    const paymentStep = plan.stepById[stepId];
    if (paymentStep?.kind === "payment" && paymentStep.payment.alias !== undefined) {
      let aliasIntent: string;
      try {
        aliasIntent = deriveAliasedPaymentLogicalIntentId(plan.network, paymentStep.payment.alias);
      } catch (error) {
        if (error instanceof ExecutorContractError) {
          fail(
            "PAYMENT_IDENTITY_DERIVATION_FAILED",
            "Unable to derive the aliased payment logical intent for the manifest.",
            step,
          );
        }
        throw error;
      }
      if (identity.logicalIntentId !== aliasIntent) {
        fail(
          "PAYMENT_IDENTITY_MISMATCH",
          "Payment identity does not match its declared alias anchor.",
          step,
        );
      }
    }

    const expectedIdentity = expected.get(stepId);
    if (expectedIdentity === undefined || !sameIdentity(identity, expectedIdentity)) {
      fail(
        "PAYMENT_IDENTITY_MISMATCH",
        "Payment identity does not match the canonical manifest identity (intent, occurrence, or payload fingerprint).",
        step,
      );
    }
  }

  const bound = supplied.get(step.id);
  if (bound === undefined) {
    fail("PAYMENT_IDENTITY_MISMATCH", "Payment identity set is missing a required identity.", step);
  }
  // Frozen copy of the verified identity: caller mutation of the supplied
  // object after validation cannot alter the emitted request.
  // Canonical projection: never spread caller data into returned evidence.
  return Object.freeze({
    version: 1 as const,
    logicalIntentId: bound.logicalIntentId,
    occurrenceId: bound.occurrenceId,
    payloadFingerprint: bound.payloadFingerprint,
  });
}

function withStepMetadata<T extends { readonly stepId: string; readonly path: string }>(
  requests: readonly T[],
): readonly (T & {
  readonly stepRequestIndex: number;
  readonly stepRequestCount: number;
  readonly atomic: false;
  readonly applicationOrder: number;
})[] {
  return requests.map((request, index) => ({
    ...request,
    stepRequestIndex: index,
    stepRequestCount: requests.length,
    atomic: false as const,
    applicationOrder: index,
  }));
}

function mapStep(
  reconciled: ReconciledPlanStep,
  context: ExecutionRequestMappingContext,
  allocation: SequenceAllocationState,
): readonly ExecutionRequest[] {
  const step = reconciled.step;

  if (safeStepId(step.id) === undefined || safeStepPath(step.path) === undefined) {
    fail("INVALID_INPUT", "Plan step identifier or path is not a recognized planner identifier.", step);
  }
  const feeStroops = validateFee(step, context.feeStroops);
  const timeoutSeconds = validateTimeout(step, context.timeoutSeconds);
  const options = {
    ...(feeStroops !== undefined ? { feeStroops } : {}),
    ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
  };

  if (reconciled.status === "present") {
    fail(
      "NOT_EXECUTABLE",
      "Step is already present on ledger and has no transaction to map.",
      step,
    );
  }
  // Symmetric unknown-state guard for every non-payment step (payments are
  // inherently unknown by design and are handled separately below). This
  // covers account creation as well as options/trustline/SAC steps, so an
  // unknown status can never reach DTO construction for those kinds.
  if (
    step.kind !== "payment" &&
    step.kind !== "pathPayment" &&
    reconciled.status === "unknown"
  ) {
    fail(
      "NOT_EXECUTABLE",
      "Step reconciliation state is unknown and cannot be mapped safely.",
      step,
    );
  }
  if (
    context.rpcSourceAccountProvider?.config?.name !== undefined &&
    context.rpcSourceAccountProvider.config.name !== context.network
  ) {
    fail("INVALID_INPUT", "RPC source provider network does not match mapping network.", step);
  }
  if (step.sponsorship !== undefined) {
    if (context.allowPayments !== true) return fail("PAYMENT_OPT_IN_REQUIRED", "Sponsorship requires payment authorization.", step);
    if (!context.authorizedSponsorshipSteps?.has(step.id) || reconciled.action.kind !== "sponsor" ||
        reconciled.status !== "missing") return fail("NOT_EXECUTABLE", "Sponsorship requires history authorization.", step);
    const sponsor = step.sponsorship.sponsor;
    const sponsoredAccount = resolveAddress(context, step, step.sponsorship.beneficiary, "sponsored account");
    let operation: SponsoredEntryOperation;
    switch (step.kind) {
      case "account":
        if (step.account.funding?.method !== "createAccount" || step.account.funding.from !== sponsor)
          return fail("NOT_EXECUTABLE", "Sponsored account funding must use its sponsor.", step);
        operation = { kind: "createAccount", destination: sponsoredAccount, startingBalance: step.account.funding.startingBalance };
        break;
      case "trustline":
        operation = { kind: "changeTrust", asset: { type: "issued", code: step.trustline.resolvedAsset.code,
          issuer: resolveAddress(context, step, step.trustline.resolvedAsset.issuer, "issuer") },
          ...(step.trustline.limit !== undefined ? { limit: step.trustline.limit } : {}) };
        break;
      case "dataEntry":
        if (step.entry.value === null) return fail("NOT_EXECUTABLE", "Cannot sponsor deletion.", step);
        operation = { kind: "manageData", name: step.entry.name, valueBase64: Buffer.from(step.entry.value, "utf8").toString("base64") };
        break;
      case "accountOptions": {
        const signer = step.options.signers?.[0];
        const mapped = signer === undefined ? undefined : toSetOptionsSignerInput(signer, context.addresses);
        if (mapped === undefined || step.options.signers?.length !== 1)
          return fail("SIGNER_ADDRESS_UNAVAILABLE", "Sponsored signer is unresolved.", step);
        operation = { kind: "setOptions", signer: mapped };
        break;
      }
      case "claimableBalance":
        operation = { kind: "createClaimableBalance", asset: resolveClassicAsset(context, step, step.balance.resolvedAsset),
          amount: step.balance.amount, claimants: step.balance.claimants.map((claimant) => ({
            destination: resolveAddress(context, step, claimant.destination, "claimant"), predicate: claimant.predicate })) };
        break;
      case "offer": {
        const offer = step.offer;
        const common = { selling: resolveClassicAsset(context, step, offer.resolvedSelling),
          buying: resolveClassicAsset(context, step, offer.resolvedBuying),
          price: { n: Number(offer.price.numerator), d: Number(offer.price.denominator) } };
        operation = offer.type === "manageBuyOffer" ? { ...common, kind: offer.type, offerId: offer.offerId, buyAmount: offer.buyAmount } :
          offer.type === "manageSellOffer" ? { ...common, kind: offer.type, offerId: offer.offerId, amount: offer.amount } :
          { ...common, kind: offer.type, amount: offer.amount };
        break;
      }
      default: return fail("NOT_EXECUTABLE", "Unsupported sponsored target.", step);
    }
    return withStepMetadata([{ stepId: step.id, path: step.path, kind: "sponsored", actionKind: "sponsor",
      allowPayments: true, request: { network: context.network, sourceAccount: resolveSourceAccount(context, step, sponsor,
        "sponsor", allocation), sponsoredAccount, operation, allowPayments: true, ...options } }]);
  }
  assertRecognizedStatusAction(step, reconciled);

  switch (step.kind) {
    case "sponsorshipRevocation": {
      if (context.allowPayments !== true) return fail("PAYMENT_OPT_IN_REQUIRED", "Revocation requires payment authorization.", step);
      assertConsistentAction(step, reconciled, "revokeSponsorship");
      const target = context.authorizedSponsorshipRevocations?.get(step.id);
      if (target === undefined) return fail("NOT_EXECUTABLE", "Revocation requires verified target evidence.", step);
      return withStepMetadata([{ stepId: step.id, path: step.path, kind: "revokeSponsorship",
        actionKind: "revokeSponsorship", allowPayments: true, request: { network: context.network,
          sourceAccount: resolveSourceAccount(context, step, step.sponsor, "sponsor", allocation),
          target, allowPayments: true, ...options } }]);
    }
    case "poolShareTrustline": {
      assertConsistentAction(step, reconciled, "establishTrustline");
      const pool = step.trustline.resolvedPool;
      return withStepMetadata([{ stepId: step.id, path: step.path, kind: "poolShareTrust", actionKind: "establishTrustline",
        request: { network: context.network, sourceAccount: resolveSourceAccount(context, step, step.trustline.account, "pool share account", allocation),
          first: resolveClassicAsset(context, step, pool.firstAsset), second: resolveClassicAsset(context, step, pool.secondAsset),
          ...(step.trustline.limit !== undefined ? { limit: step.trustline.limit } : {}), ...options } }]);
    }
    case "poolOperation": {
      if (context.allowPayments !== true) return fail("PAYMENT_OPT_IN_REQUIRED", "Pool operations require payment authorization.", step);
      assertConsistentAction(step, reconciled, "poolOperation");
      const intent = resolvePoolIntent(step, context.addresses);
      if (!context.authorizedPoolSteps?.has(step.id) || intent === undefined)
        return fail("NOT_EXECUTABLE", "Pool operation requires verified attempt-history authorization.", step);
      return withStepMetadata([{ stepId: step.id, path: step.path, kind: "poolOperation", actionKind: "poolOperation",
        allowPayments: true, request: { network: context.network, operation: intent.operation,
          sourceAccount: resolveSourceAccount(context, step, step.operation.account, "pool account", allocation), ...options } }]);
    }
    case "clawback": {
      if (context.allowPayments !== true) return fail("PAYMENT_OPT_IN_REQUIRED", "Clawbacks require payment authorization.", step);
      assertConsistentAction(step, reconciled, "clawback");
      if (!context.authorizedClawbackSteps?.has(step.id)) {
        return fail("NOT_EXECUTABLE", "Clawback requires verified attempt-history authorization.", step);
      }
      const intent = resolveClawbackIntent(step, context.addresses, context.predictedClaimableBalanceIds ?? new Map());
      if (intent === undefined) return fail("NOT_EXECUTABLE", "Clawback target is unresolved.", step);
      const request: BuildClawbackTxInput = { ...intent, network: context.network, ...options,
        sourceAccount: resolveSourceAccount(context, step, step.clawback.issuer, "clawback issuer", allocation) };
      return withStepMetadata([{ stepId: step.id, path: step.path, kind: "clawback",
        actionKind: "clawback", allowPayments: true, request }]);
    }
    case "offer": {
      if (context.allowPayments !== true) {
        return fail("PAYMENT_OPT_IN_REQUIRED", "Offers require explicit payment authorization.", step);
      }
      assertConsistentAction(step, reconciled, "offer");
      const offer = step.offer;
      if (offer.type === "createPassiveSellOffer" || offer.offerId === "0") {
        if (!context.authorizedOfferCreates?.has(step.id)) {
          return fail("NOT_EXECUTABLE", "Offer creation requires attempt-history authorization.", step);
        }
      } else {
        const proof = context.verifiedOfferResults?.get(step.id);
        const seller = resolveAddress(context, step, offer.seller, "offer seller");
        if (proof === undefined || proof.effect === "deleted" || proof.offer.sellerId !== seller ||
            proof.offer.offerId !== offer.offerId) {
          return fail("NOT_EXECUTABLE", "Offer target requires verified standing identity.", step);
        }
      }
      const common = {
        network: context.network,
        sourceAccount: resolveSourceAccount(context, step, offer.seller, "offer seller", allocation),
        selling: resolveClassicAsset(context, step, offer.resolvedSelling),
        buying: resolveClassicAsset(context, step, offer.resolvedBuying),
        price: { n: Number(offer.price.numerator), d: Number(offer.price.denominator) },
        ...options,
      };
      const request: BuildOfferTxInput = offer.type === "manageBuyOffer"
        ? { ...common, kind: offer.type, offerId: offer.offerId, buyAmount: offer.buyAmount }
        : offer.type === "manageSellOffer"
          ? { ...common, kind: offer.type, offerId: offer.offerId, amount: offer.amount }
          : { ...common, kind: offer.type, amount: offer.amount };
      return withStepMetadata([{ stepId: step.id, path: step.path, kind: "offer",
        actionKind: "offer", allowPayments: true, request }]);
    }
    case "dataEntry": {
      const expectedAction =
        step.entry.value === null
          ? "delete"
          : reconciled.status === "missing"
            ? "create"
            : "update";
      assertConsistentAction(step, reconciled, expectedAction);
      const sourceAccount = resolveSourceAccount(
        context,
        step,
        step.entry.account,
        "data entry account",
        allocation,
      );
      const valueBase64 =
        step.entry.value === null
          ? null
          : Buffer.from(new TextEncoder().encode(step.entry.value)).toString("base64");
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "manageData",
          actionKind: expectedAction,
          request: {
            network: context.network,
            sourceAccount,
            name: step.entry.name,
            valueBase64,
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "claimableBalance": {
      // Creating a claimable balance moves value (source is debited into
      // the entry), so it is gated like a payment (ADR-0009 D6).
      if (context.allowPayments !== true) {
        fail(
          "PAYMENT_OPT_IN_REQUIRED",
          "Claimable balance create step requires explicit allowPayments: true in the mapping context.",
          step,
        );
      }
      assertConsistentAction(step, reconciled, "createClaimableBalance");
      const sourceAlias = context.fallbackSacSourceAlias;
      if (sourceAlias === undefined) {
        fail(
          "SOURCE_UNAVAILABLE",
          "Claimable balance create step has no declared source and no fallback source was provided.",
          step,
        );
      }
      const claimants = step.balance.claimants.map((claimant) => ({
        destination: resolveAddress(context, step, claimant.destination, "claimant"),
        predicate: claimant.predicate,
      }));
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "createClaimableBalance",
          actionKind: "createClaimableBalance",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              sourceAlias,
              "claimable balance source",
              allocation,
            ),
            ...options,
            asset: resolveClassicAsset(context, step, step.balance.resolvedAsset),
            amount: validateAmount(step, step.balance.amount, {
              allowZero: false,
              label: "claimableBalance.amount",
            }),
            claimants,
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "claimableClaim": {
      assertConsistentAction(step, reconciled, "claimClaimableBalance");
      let balanceIdHex: string;
      if (step.claim.resolvedBalance.kind === "balanceId") {
        balanceIdHex = step.claim.resolvedBalance.balanceIdHex;
      } else {
        const createStepId = claimableBalanceNodeId(step.claim.resolvedBalance.index);
        const predicted = context.predictedClaimableBalanceIds?.get(createStepId);
        if (predicted === undefined) {
          fail(
            "INVALID_INPUT",
            "Predicted BalanceID unavailable for the referenced claimable balance create.",
            step,
          );
        }
        balanceIdHex = predicted;
      }
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "claimClaimableBalance",
          actionKind: "claimClaimableBalance",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              step.claim.claimant,
              "claimant",
              allocation,
            ),
            ...options,
            balanceIdHex,
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "bumpSequence": {
      assertConsistentAction(step, reconciled, "bumpSequence");
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "bumpSequence",
          actionKind: "bumpSequence",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              step.bump.account,
              "bump sequence account",
              allocation,
            ),
            ...options,
            bumpTo: step.bump.bumpTo,
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "trustlineFlags": {
      if (reconciled.action.kind === "none") {
        // missing + none: trustline absent with no planned creation step —
        // flags cannot be changed (and cannot be created here); fail closed.
        fail(
          "NOT_EXECUTABLE",
          "Trustline does not exist and no creation step is planned; create the trustline before changing its flags.",
          step,
        );
      }
      assertConsistentAction(step, reconciled, "setTrustlineFlags");
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "setTrustLineFlags",
          actionKind: "setTrustlineFlags",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              step.change.issuer,
              "trustline flag issuer",
              allocation,
            ),
            ...options,
            trustor: resolveAddress(context, step, step.change.trustor, "trustor"),
            asset: {
              type: "issued",
              code: step.change.resolvedAsset.code,
              issuer: resolveAddress(
                context,
                step,
                step.change.resolvedAsset.issuer,
                "asset issuer",
              ),
            },
            flags: step.change.flags,
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "pathPayment": {
      // Payment-family (ADR-0011 D3): value-moving, so refuse without opt-in
      // exactly like payment steps (ADR-0007 D3.1).
      if (context.allowPayments !== true) {
        fail(
          "PAYMENT_OPT_IN_REQUIRED",
          "Path payment step requires explicit allowPayments: true in the mapping context.",
          step,
        );
      }
      const pathPayment = step.pathPayment;
      const sourceAlias = pathPayment.from;
      const destination = resolveAddress(context, step, pathPayment.to, "path payment destination");
      const sendAsset = resolveClassicAsset(context, step, pathPayment.resolvedSendAsset);
      const destAsset = resolveClassicAsset(context, step, pathPayment.resolvedDestAsset);
      const pathAssets = pathPayment.resolvedPath.map((assetRef) =>
        resolveClassicAsset(context, step, assetRef),
      );
      const baseRequest = {
        network: context.network,
        sourceAccount: resolveSourceAccount(
          context,
          step,
          sourceAlias,
          "path payment sender",
          allocation,
        ),
        ...options,
        destination,
        ...(pathAssets.length > 0 ? { path: pathAssets } : {}),
      };
      if (pathPayment.type === "strictSend") {
        return withStepMetadata([
          {
            stepId: step.id,
            path: step.path,
            kind: "pathPaymentStrictSend",
            actionKind: "pathPayment",
            request: {
              ...baseRequest,
              sendAsset,
              sendAmount: validateAmount(step, pathPayment.sendAmount, {
                allowZero: false,
                label: "path payment send amount",
              }),
              destAsset,
              destMin: validateAmount(step, pathPayment.destMin, {
                allowZero: false,
                label: "path payment destination minimum",
              }),
            },
          } satisfies ExecutionRequest,
        ]);
      }
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "pathPaymentStrictReceive",
          actionKind: "pathPayment",
          request: {
            ...baseRequest,
            sendAsset,
            sendMax: validateAmount(step, pathPayment.sendMax, {
              allowZero: false,
              label: "path payment send maximum",
            }),
            destAsset,
            destAmount: validateAmount(step, pathPayment.destAmount, {
              allowZero: false,
              label: "path payment destination amount",
            }),
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "asset": {
      fail(
        "UNSUPPORTED_ACTION",
        "Asset step is derived from its issuer account and has no transaction to map.",
        step,
      );
      break;
    }
    case "account": {
      if (reconciled.action.kind === "fund") {
        fail(
          "UNSUPPORTED_ACTION",
          "Friendbot fund action is handled outside transaction mapping.",
          step,
        );
      }
      assertConsistentAction(step, reconciled, "create");
      if (step.account.funding?.method !== "createAccount") {
        fail(
          "UNSUPPORTED_ACTION",
          "Account step does not declare createAccount funding and cannot be mapped to a createAccount transaction.",
          step,
        );
      }
      const funding = step.account.funding;
      const destination = resolveAddress(context, step, step.account.alias, "destination");
      const startingBalance = validateAmount(step, funding.startingBalance, {
        allowZero: false,
        label: "createAccount startingBalance",
      });
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "createAccount",
          actionKind: "create",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              funding.from,
              "funder",
              allocation,
            ),
            ...options,
            destination,
            startingBalance,
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "accountOptions": {
      assertConsistentAction(step, reconciled, "update");
      const opts = step.options;
      const inflationDest =
        opts.inflationDest !== undefined
          ? resolveAddress(context, step, opts.inflationDest, "inflation destination")
          : undefined;
      const setFlags = mapValidatedFlags(step, opts.setFlags, "set");
      const clearFlags = mapValidatedFlags(step, opts.clearFlags, "clear");
      if (setFlags !== undefined && clearFlags !== undefined && (setFlags & clearFlags) !== 0) {
        fail("OVERLAPPING_FLAGS", "Account options set and clear the same flag bits.", step);
      }

      const signers = opts.signers ?? [];
      // Validate every declared signer maps cleanly (address resolution and
      // weight bounds). The mapped DTOs themselves are recomputed from the
      // differential at adapter prepare time (ADR-0010 D5).
      for (const signer of signers) {
        const mapped = toSetOptionsSignerInput(signer, context.addresses);
        if (mapped === undefined) {
          fail("SIGNER_ADDRESS_UNAVAILABLE", "Unable to resolve a signer address.", step);
        }
        validateMappedSigner(step, mapped);
      }

      for (const [label, value] of [
        ["masterWeight", opts.thresholds?.masterWeight],
        ["lowThreshold", opts.thresholds?.low],
        ["mediumThreshold", opts.thresholds?.medium],
        ["highThreshold", opts.thresholds?.high],
      ] as const satisfies readonly (readonly [string, number | undefined])[]) {
        if (value !== undefined) {
          validateWeightOrThreshold(step, value, label);
        }
      }
      const homeDomainValue: unknown = opts.homeDomain;
      if (
        homeDomainValue !== undefined &&
        (typeof homeDomainValue !== "string" ||
          Buffer.byteLength(homeDomainValue, "utf8") > MAX_HOME_DOMAIN_BYTES)
      ) {
        fail(
          "INVALID_INPUT",
          `homeDomain must not exceed ${String(MAX_HOME_DOMAIN_BYTES)} UTF-8 bytes.`,
          step,
        );
      }

      const hasAnyOption =
        inflationDest !== undefined ||
        setFlags !== undefined ||
        clearFlags !== undefined ||
        opts.thresholds?.masterWeight !== undefined ||
        opts.thresholds?.low !== undefined ||
        opts.thresholds?.medium !== undefined ||
        opts.thresholds?.high !== undefined ||
        opts.homeDomain !== undefined ||
        signers.length > 0;
      if (!hasAnyOption) {
        fail("EMPTY_SET_OPTIONS", "Account options specify no setOptions fields.", step);
      }

      // Resolve the options source exactly once: convergence executes as one
      // atomic multi-operation transaction (ADR-0010 D5), so exactly one
      // sequence allocation is consumed for this step.
      const optionsSourceAccountId = resolveAddress(context, step, step.accountAlias, "options source");
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "setOptionsConvergence",
          actionKind: "update",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccountForId(
              context,
              step,
              optionsSourceAccountId,
              "options source",
              allocation,
            ),
            ...options,
            accountId: optionsSourceAccountId,
            // Deep copy: request metadata freezing must never mutate the plan.
            options: structuredClone(opts),
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "trustline": {
      assertConsistentAction(step, reconciled, "establishTrustline");
      const issuer = resolveAddress(
        context,
        step,
        step.trustline.resolvedAsset.issuer,
        "issuer",
      );
      validateAssetCode(step, step.trustline.resolvedAsset.code);
      const asset: IssuedAssetRef = {
        type: "issued",
        code: step.trustline.resolvedAsset.code,
        issuer,
      };
      const limit =
        step.trustline.limit !== undefined
          ? validateAmount(step, step.trustline.limit, {
              allowZero: true,
              label: "changeTrust limit",
            })
          : undefined;
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "changeTrust",
          actionKind: "establishTrustline",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              step.trustline.account,
              "trustline holder",
              allocation,
            ),
            ...options,
            asset,
            ...(limit !== undefined ? { limit } : {}),
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "sac": {
      assertConsistentAction(step, reconciled, "deploySac");
      const sourceAlias = step.sac.source ?? context.fallbackSacSourceAlias;
      if (sourceAlias === undefined) {
        fail(
          "SAC_SOURCE_UNAVAILABLE",
          "SAC step declares no source account and no fallback source was provided.",
          step,
        );
      }
      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "deploySac",
          actionKind: "deploySac",
          request: {
            network: context.network,
            sourceAccount: resolveSourceAccount(
              context,
              step,
              sourceAlias,
              "SAC source",
              allocation,
            ),
            ...options,
            asset: resolveClassicAsset(context, step, step.sac.resolvedAsset),
          },
        } satisfies ExecutionRequest,
      ]);
    }
    case "payment": {
      // Opt-in is checked first: no payment mapping at all without it (ADR-0007 D3.1).
      if (context.allowPayments !== true) {
        fail(
          "PAYMENT_OPT_IN_REQUIRED",
          "Payment step requires explicit allowPayments: true in the mapping context.",
          step,
        );
      }
      // Actual reconciler combination for payments is always unknown+none
      // (ADR-0007 D3/D6): status stays unknown by design and the reconciler
      // never emits a payment action. Anything else is inconsistent input.
      if (reconciled.status !== "unknown" || reconciled.action.kind !== "none") {
        fail(
          "INCONSISTENT_ACTION",
          "Payment step must reconcile as unknown with no reconciler action.",
          step,
        );
      }
      const plan = context.plan;
      if (plan === undefined) {
        fail(
          "PAYMENT_IDENTITY_REQUIRED",
          "Payment step requires the full execution plan for identity binding.",
          step,
        );
      }
      if (plan.network !== context.network) {
        fail("INVALID_INPUT", "Mapping network does not match plan network.", step);
      }
      // Resolve source, destination, asset and amount exactly once and reuse
      // those values for identity derivation and request construction.
      const sourceAccountId = resolveAddress(
        context,
        step,
        step.payment.from,
        "payment sender",
      );
      const destination = resolveAddress(context, step, step.payment.to, "payment recipient");
      const amount = validateAmount(step, step.payment.amount, {
        allowZero: false,
        label: "payment amount",
      });
      const asset = resolveClassicAsset(context, step, step.payment.resolvedAsset);
      // The reconciled step must be the plan's own payment step: a caller
      // must not substitute a different payload under a plan step id. Checked
      // after amount/address validation so those errors surface first, and
      // before identity binding/emission so no diverged payload can be mapped.
      const planPaymentStep = plan.stepById[step.id];
      if (
        planPaymentStep?.kind !== "payment" ||
        planPaymentStep.payment.alias !== step.payment.alias ||
        planPaymentStep.payment.from !== step.payment.from ||
        planPaymentStep.payment.to !== step.payment.to ||
        planPaymentStep.payment.amount !== step.payment.amount ||
        planPaymentStep.payment.asset !== step.payment.asset ||
        planPaymentStep.payment.resolvedAsset.kind !== step.payment.resolvedAsset.kind ||
        (planPaymentStep.payment.resolvedAsset.kind === "issued" &&
          step.payment.resolvedAsset.kind === "issued" &&
          (planPaymentStep.payment.resolvedAsset.asset.alias !==
            step.payment.resolvedAsset.asset.alias ||
            planPaymentStep.payment.resolvedAsset.asset.code !==
              step.payment.resolvedAsset.asset.code ||
            planPaymentStep.payment.resolvedAsset.asset.issuer !==
              step.payment.resolvedAsset.asset.issuer))
      ) {
        fail(
          "INCONSISTENT_ACTION",
          "Payment step does not match the corresponding plan payment step.",
          step,
        );
      }
      const paymentIdentity = bindPaymentIdentity(plan, context, step, {
        stepId: step.id,
        sourceAccount: sourceAccountId,
        destinationAccount: destination,
        asset: toExecutorAsset(asset),
        amount,
      });

      const request: BuildPaymentTxInput = Object.freeze({
        network: context.network,
        sourceAccount: resolveSourceAccountForId(
          context,
          step,
          sourceAccountId,
          "payment sender",
          allocation,
        ),
        ...options,
        destination,
        asset,
        amount,
      });

      return withStepMetadata([
        {
          stepId: step.id,
          path: step.path,
          kind: "payment",
          actionKind: "payment",
          request,
          allowPayments: true,
          paymentIdentity,
        } satisfies ExecutionRequest,
      ]);
    }
  }
}

function freezeExecutionRequest(entry: ExecutionRequest): ExecutionRequest {
  const request = entry.request as unknown as Record<string, unknown>;
  for (const key of ["sourceAccount", "asset", "signer", "options"] as const) {
    const nested = request[key];
    if (nested !== null && typeof nested === "object") {
      Object.freeze(nested);
      if (key === "options") {
        const nestedSigners = (nested as { readonly signers?: unknown }).signers;
        if (Array.isArray(nestedSigners)) {
          for (const signer of nestedSigners) {
            if (signer !== null && typeof signer === "object") {
              Object.freeze(signer);
            }
          }
          Object.freeze(nestedSigners);
        }
      }
    }
  }
  Object.freeze(entry.request);
  if (entry.kind === "payment") {
    Object.freeze(entry.paymentIdentity);
  }
  return Object.freeze(entry);
}

/**
 * Finalizes a mapped set (one step, or a whole batch): marks every RPC request
 * in a repeated-source group for sequential fetching, stamps the global
 * application order, and freezes wrappers/DTOs so callers cannot mutate a
 * validated request after the fact. The embedded RPC provider reference
 * itself is intentionally not frozen or copied — it is an opaque caller-owned
 * object and must never be logged.
 */
function finalizeRequests(requests: readonly ExecutionRequest[]): readonly ExecutionRequest[] {
  const rpcSourceCounts = new Map<string, number>();
  for (const entry of requests) {
    const source = entry.request.sourceAccount;
    if (source.kind === "rpc") {
      rpcSourceCounts.set(source.accountId, (rpcSourceCounts.get(source.accountId) ?? 0) + 1);
    }
  }
  return Object.freeze(
    requests.map((entry, index) => {
      const source = entry.request.sourceAccount;
      const requiresSequential =
        source.kind === "rpc" && (rpcSourceCounts.get(source.accountId) ?? 0) >= 2;
      const finalized: ExecutionRequest = {
        ...entry,
        atomic: false as const,
        applicationOrder: index,
        ...(requiresSequential ? { requiresSequentialSourceFetch: true as const } : {}),
      };
      return freezeExecutionRequest(finalized);
    }),
  );
}

function networkMappingError(error: unknown, reconciled: ReconciledPlanStep): ExecutionRequestMappingError {
  return new ExecutionRequestMappingError(
    error instanceof MainnetRefusedError ? "MAINNET_REFUSED" : "UNSUPPORTED_NETWORK",
    error instanceof MainnetRefusedError
      ? "Mainnet networks are refused."
      : "Mapping network is not supported.",
    { stepId: reconciled.step.id, path: reconciled.step.path },
  );
}

function unexpectedMappingError(reconciled: ReconciledPlanStep): ExecutionRequestMappingError {
  // Deliberately generic: unexpected derivation/validation failures must not
  // echo raw addresses, aliases, or other caller-supplied values.
  return new ExecutionRequestMappingError(
    "INVALID_INPUT",
    "Mapping input is invalid for this step.",
    { stepId: reconciled.step.id, path: reconciled.step.path },
  );
}

/**
 * Maps one approved reconciler action to zero or more unsigned builder requests.
 * Never builds, signs, or submits a transaction. Expected mapping failures are
 * returned as `{ ok: false, error }` with a typed, sanitized diagnostic.
 *
 * Sequence allocation restarts for each call. When mapping multiple steps that
 * may share a source account, use {@link mapExecutionStepsToRequests} (or
 * refresh source sequence snapshots between calls) so sequences cannot repeat.
 */
export function mapExecutionStepToRequests(
  reconciled: ReconciledPlanStep,
  context: ExecutionRequestMappingContext,
): ExecutionRequestMappingResult {
  try {
    assertSupportedNetworkName(context.network);
    assertNotMainnetPassphrase(getExpectedPassphrase(context.network));
  } catch (error) {
    return { ok: false, error: networkMappingError(error, reconciled) };
  }
  if (context.plan !== undefined && context.plan.network !== context.network) {
    return {
      ok: false,
      error: new ExecutionRequestMappingError(
        "INVALID_INPUT",
        "Mapping network does not match plan network.",
        { stepId: reconciled.step.id, path: reconciled.step.path },
      ),
    };
  }

  try {
    const requests = mapStep(reconciled, context, createSequenceAllocationState());
    return { ok: true, stepId: reconciled.step.id, requests: finalizeRequests(requests) };
  } catch (error) {
    if (error instanceof ExecutionRequestMappingError) {
      return { ok: false, error };
    }
    return { ok: false, error: unexpectedMappingError(reconciled) };
  }
}

/**
 * Maps a list of reconciler steps in input order, collecting per-step errors
 * deterministically. Callers pass only steps approved for execution (for
 * example scheduler `execute` decisions); present/derived/actionless steps
 * produce typed errors rather than being silently skipped here.
 *
 * Sequence allocation is shared across the whole batch: requests for the same
 * source account receive unique, progressing snapshot sequences, and RPC-backed
 * requests in a repeated-source group are marked for sequential fetching.
 *
 * Fail-closed batch semantics: if any step fails, the result is
 * `{ ok: false, errors }` with **no** requests attached, so a partially
 * mapped set can never be executed by mistake.
 */
export function mapExecutionStepsToRequests(
  reconciledSteps: readonly ReconciledPlanStep[],
  context: ExecutionRequestMappingContext,
): ExecutionRequestBatchResult {
  const allocation = createSequenceAllocationState();
  const requests: ExecutionRequest[] = [];
  const errors: ExecutionRequestMappingError[] = [];

  for (const reconciled of reconciledSteps) {
    try {
      assertSupportedNetworkName(context.network);
      assertNotMainnetPassphrase(getExpectedPassphrase(context.network));
    } catch (error) {
      errors.push(networkMappingError(error, reconciled));
      continue;
    }
    if (context.plan !== undefined && context.plan.network !== context.network) {
      errors.push(
        new ExecutionRequestMappingError(
          "INVALID_INPUT",
          "Mapping network does not match plan network.",
          { stepId: reconciled.step.id, path: reconciled.step.path },
        ),
      );
      continue;
    }
    try {
      requests.push(...mapStep(reconciled, context, allocation));
    } catch (error) {
      // Continue collecting per-step errors in input order; never throw and
      // never surface a partially mapped batch.
      errors.push(
        error instanceof ExecutionRequestMappingError
          ? error
          : unexpectedMappingError(reconciled),
      );
      continue;
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, requests: finalizeRequests(requests) };
}
