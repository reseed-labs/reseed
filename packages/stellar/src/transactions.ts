import {
  Account,
  Asset,
  AuthClawbackEnabledFlag,
  AuthImmutableFlag,
  AuthRequiredFlag,
  AuthRevocableFlag,
  BASE_FEE,
  Claimant,
  LiquidityPoolAsset,
  LiquidityPoolFeeV18,
  Operation,
  StrKey,
  TimeoutInfinite,
  TransactionBuilder,
  type Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import { deriveSacId } from "./derivation.js";
import {
  InvalidInputError,
  SourceAccountNotFoundError,
  UnsupportedNetworkError,
  sanitizeErrorMessage,
} from "./errors.js";
import {
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  type SupportedNetwork,
} from "./networks.js";
import type { RpcAccountSummary } from "./rpc-client.js";
import {
  assertCanonicalBase64,
  assertRuntimeObject,
  assertValidPublicKey,
  deriveLiquidityPoolIdentity,
  parseClaimableBalanceIdHex,
  standingOfferId,
  toSdkAsset,
  type ClassicAssetRef,
  type DecodedClaimPredicate,
  type IssuedAssetRef,
} from "./xdr.js";

/** Minimum Stellar protocol base fee per operation in stroops (`BASE_FEE = "100"`). */
export const DEFAULT_BASE_FEE_STROOPS = BASE_FEE;

/** Maximum total classic base fee supported by Stellar (`uint32` max in stroops). */
export const MAX_TRANSACTION_FEE_STROOPS = 4_294_967_295;

/**
 * Maximum number of operations permitted in a single classic Stellar transaction.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/operations-and-transactions
 */
export const MAX_OPERATIONS_PER_TRANSACTION = 100;

/** Default transaction timeout precondition in seconds (`300` = 5 minutes). */
export const DEFAULT_TRANSACTION_TIMEOUT_SECONDS = 300;

/** Upper bound for transaction timeout preconditions in seconds (365 days). */
export const MAX_TRANSACTION_TIMEOUT_SECONDS = 31_536_000;

/**
 * Stellar account authorization flag bitmasks (`AccountFlags`).
 *
 * @see https://developers.stellar.org/docs/learn/encyclopedia/security/control-access-to-an-asset#control-access-to-an-asset-with-authorization-flags
 */
export const STELLAR_ACCOUNT_FLAGS = {
  required: AuthRequiredFlag,
  revocable: AuthRevocableFlag,
  immutable: AuthImmutableFlag,
  clawbackEnabled: AuthClawbackEnabledFlag,
} as const;

const MAX_ACCOUNT_FLAGS_MASK =
  AuthRequiredFlag | AuthRevocableFlag | AuthImmutableFlag | AuthClawbackEnabledFlag;

const MIN_FEE_STROOPS = 100n;
const MAX_FEE_STROOPS = BigInt(MAX_TRANSACTION_FEE_STROOPS);
const STROOPS_PER_UNIT = 10_000_000n;
const MAX_INT64_STROOPS = 9_223_372_036_854_775_807n;
const MAX_SOURCE_SEQUENCE = MAX_INT64_STROOPS - 1n;
const MAX_HOME_DOMAIN_BYTES = 32;
const DECIMAL_AMOUNT_PATTERN = /^\d+(?:\.\d+)?$/;
const UNSIGNED_INTEGER_PATTERN = /^\d+$/;
const HASH_32_HEX_PATTERN = /^[0-9a-f]{64}$/i;
/** Maximum number of claimants on a claimable balance entry (ADR-0009 D3). */
const MAX_CLAIMABLE_CLAIMANTS = 10;
/** Maximum predicate nesting depth accepted by the builder (mirrors the decoder guard, ADR-0009 D2). */
const MAX_CLAIM_PREDICATE_DEPTH = 32;
const MAX_UINT64 = 18446744073709551615n;

/** Maximum UTF-8 byte length of a `manageData` entry name (ADR-0008 D3). */
const MAX_DATA_NAME_BYTES = 64;
/** Maximum decoded byte length of a `manageData` entry value (ADR-0008 D3). */
const MAX_DATA_VALUE_BYTES = 64;

const UTF8_ENCODER = new TextEncoder();

export type ClassicOperationType =
  | "beginSponsoringFutureReserves"
  | "endSponsoringFutureReserves"
  | "revokeAccountSponsorship"
  | "revokeTrustlineSponsorship"
  | "revokeOfferSponsorship"
  | "revokeDataSponsorship"
  | "revokeClaimableBalanceSponsorship"
  | "revokeLiquidityPoolSponsorship"
  | "revokeSignerSponsorship"
  | OfferOperationInput["kind"]
  | "clawback"
  | "clawbackClaimableBalance"
  | "liquidityPoolDeposit"
  | "liquidityPoolWithdraw"
  | "createAccount"
  | "setOptions"
  | "changeTrust"
  | "bumpSequence"
  | "setTrustLineFlags"
  | "pathPaymentStrictSend"
  | "pathPaymentStrictReceive"
  | "payment"
  | "createClaimableBalance"
  | "claimClaimableBalance"
  | "manageData";

export type SupportedTransactionOperationType =
  | ClassicOperationType
  | "createStellarAssetContract";

/**
 * Explicit source account snapshot carrying the current on-ledger sequence number.
 * Builders increment the snapshot sequence by `1` to form the unsigned transaction sequence.
 */
export interface SourceAccountSnapshot {
  readonly kind: "snapshot";
  readonly accountId: string;
  readonly sequence: string;
}

/**
 * Minimal structural dependency on an RPC account loader (e.g. `StellarRpcClient`),
 * fetching `getAccountSummary` via Stellar RPC `getLedgerEntries` (never Horizon).
 */
export interface RpcSourceAccountProvider {
  readonly config?: { readonly name: SupportedNetwork };
  getAccountSummary(accountId: string): Promise<RpcAccountSummary | null>;
}

/**
 * Source account resolved dynamically from Stellar RPC before building the unsigned transaction.
 */
export interface RpcSourceAccountRef {
  readonly kind: "rpc";
  readonly accountId: string;
  readonly rpcClient: RpcSourceAccountProvider;
}

export type TransactionSourceInput = SourceAccountSnapshot | RpcSourceAccountRef;

export interface BaseTransactionBuildOptions {
  readonly network: SupportedNetwork;
  readonly sourceAccount: TransactionSourceInput;
  /** Max fee per operation in stroops (`>= 100`, integer string or safe integer; defaults to `"100"`). */
  readonly feeStroops?: string | number;
  /** Transaction timeout precondition in seconds (`0` = `TimeoutInfinite`, default `300`). */
  readonly timeoutSeconds?: number;
}

export interface BuildCreateAccountTxInput extends BaseTransactionBuildOptions {
  readonly destination: string;
  /** Positive XLM decimal amount string (`> 0`, max 7 decimals, `<= 922337203685.4775807`). */
  readonly startingBalance: string;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export type SetOptionsSignerInput =
  | {
      readonly type: "ed25519PublicKey";
      readonly publicKey: string;
      readonly weight: number;
    }
  | {
      readonly type: "sha256Hash";
      readonly hashHex: string;
      readonly weight: number;
    }
  | {
      readonly type: "preAuthTx";
      readonly hashHex: string;
      readonly weight: number;
    }
  | {
      readonly type: "signedPayload";
      readonly payloadStrKey: string;
      readonly weight: number;
    };

export interface BuildSetOptionsTxInput extends BaseTransactionBuildOptions {
  readonly inflationDest?: string;
  readonly clearFlags?: number;
  readonly setFlags?: number;
  readonly masterWeight?: number;
  readonly lowThreshold?: number;
  readonly medThreshold?: number;
  readonly highThreshold?: number;
  readonly homeDomain?: string;
  readonly signer?: SetOptionsSignerInput;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface BuildChangeTrustTxInput extends BaseTransactionBuildOptions {
  /** Issued Stellar asset (`{ type: "issued", code, issuer }`); native trustlines are invalid. */
  readonly asset: IssuedAssetRef;
  /** Optional trust limit decimal string (`>= 0`, max 7 decimals; `"0"` deletes trustline; defaults to max int64). */
  readonly limit?: string;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface BuildBumpSequenceTxInput extends BaseTransactionBuildOptions {
  /** Absolute sequence number to bump to (unsigned decimal string, `0..9223372036854775807`). */
  readonly bumpTo: string;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface TrustLineFlagsInput {
  /** Authorize trustor to transact with the asset (flag 1). */
  readonly authorized?: boolean;
  /** Authorize trustor to maintain liabilities only (flag 2; mutually exclusive with `authorized`). */
  readonly authorizedToMaintainLiabilities?: boolean;
  /** Enable clawback on this trustline (flag 4). */
  readonly clawbackEnabled?: boolean;
}

export interface BuildSetTrustlineFlagsTxInput extends BaseTransactionBuildOptions {
  /** Trustor account (`G...`) whose trustline flags change; must differ from the effective source. */
  readonly trustor: string;
  /** Issued trustline asset (native and pool-share assets are rejected at this layer). */
  readonly asset: IssuedAssetRef;
  /** Non-empty flag map; each present flag sets (true) or clears (false) its bit. */
  readonly flags: TrustLineFlagsInput;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface BuildPaymentTxInput extends BaseTransactionBuildOptions {
  readonly destination: string;
  readonly asset: ClassicAssetRef;
  /** Positive decimal amount string (`> 0`, max 7 decimals, `<= 922337203685.4775807`). */
  readonly amount: string;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface PoolPriceInput { readonly n: number; readonly d: number }

export interface BuildPoolShareTrustTxInput extends BaseTransactionBuildOptions {
  readonly first: ClassicAssetRef;
  readonly second: ClassicAssetRef;
  readonly limit?: string;
  readonly operationSource?: string;
}

export type PoolOperationInput =
  | { readonly kind: "liquidityPoolDeposit"; readonly poolId: string; readonly maxAmountA: string;
      readonly maxAmountB: string; readonly minPrice: PoolPriceInput; readonly maxPrice: PoolPriceInput; readonly operationSource?: string }
  | { readonly kind: "liquidityPoolWithdraw"; readonly poolId: string; readonly amount: string;
      readonly minAmountA: string; readonly minAmountB: string; readonly operationSource?: string };

export interface BuildPoolOperationTxInput extends BaseTransactionBuildOptions {
  readonly operation: PoolOperationInput;
}

export interface ClaimantInput {
  /** Claimant account (`G...`). */
  readonly destination: string;
  readonly predicate: DecodedClaimPredicate;
}

export interface BuildCreateClaimableBalanceTxInput extends BaseTransactionBuildOptions {
  readonly asset: ClassicAssetRef;
  /** Positive decimal amount string (`> 0`, max 7 decimals, `<= 922337203685.4775807`). */
  readonly amount: string;
  /** Claimants (1..10 entries; ADR-0009 D3). */
  readonly claimants: readonly ClaimantInput[];
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface BuildClaimClaimableBalanceTxInput extends BaseTransactionBuildOptions {
  /** 72-hex v0 claimable balance ID to claim. */
  readonly balanceIdHex: string;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export type ClawbackOperationInput =
  | {
      readonly kind: "clawback";
      readonly asset: IssuedAssetRef;
      readonly from: string;
      readonly amount: string;
      readonly operationSource?: string;
    }
  | {
      readonly kind: "clawbackClaimableBalance";
      readonly balanceIdHex: string;
      readonly operationSource?: string;
    };

export type BuildClawbackTxInput = BaseTransactionBuildOptions & ClawbackOperationInput;

export interface BuildManageDataTxInput extends BaseTransactionBuildOptions {
  /** Data entry name (`0..64` UTF-8 bytes at this layer; ADR-0008 D3). */
  readonly name: string;
  /**
   * Canonical base64-encoded value bytes (decoded length `<= 64`).
   * Absent or `null` deletes the entry (protocol delete semantics).
   */
  readonly valueBase64?: string | null;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

/**
 * "0" explicitly creates a new managed offer. A positive ID updates it,
 * or cancels it when the corresponding amount is zero. Prices stay exact.
 */
export type OfferOperationInput = {
  readonly selling: ClassicAssetRef;
  readonly buying: ClassicAssetRef;
  readonly price: { readonly n: number; readonly d: number };
  readonly operationSource?: string;
} & (
  | { readonly kind: "manageSellOffer"; readonly offerId: string; readonly amount: string }
  | { readonly kind: "manageBuyOffer"; readonly offerId: string; readonly buyAmount: string }
  | { readonly kind: "createPassiveSellOffer"; readonly amount: string }
);

export type BuildOfferTxInput = BaseTransactionBuildOptions & OfferOperationInput;

export interface BuildPathPaymentStrictSendTxInput extends BaseTransactionBuildOptions {
  /** Asset deducted from the sender. */
  readonly sendAsset: ClassicAssetRef;
  /** Positive decimal amount of `sendAsset` to deduct (excluding fees). */
  readonly sendAmount: string;
  readonly destination: string;
  /** Asset the destination receives. */
  readonly destAsset: ClassicAssetRef;
  /** Non-negative minimum amount of `destAsset` the destination must receive. */
  readonly destMin: string;
  /** Explicit intermediate assets (0..5); Reseed performs no pathfinding. */
  readonly path?: readonly ClassicAssetRef[];
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface BuildPathPaymentStrictReceiveTxInput extends BaseTransactionBuildOptions {
  /** Asset deducted from the sender. */
  readonly sendAsset: ClassicAssetRef;
  /** Positive decimal maximum amount of `sendAsset` to deduct. */
  readonly sendMax: string;
  readonly destination: string;
  /** Asset the destination receives. */
  readonly destAsset: ClassicAssetRef;
  /** Positive decimal amount of `destAsset` the destination receives. */
  readonly destAmount: string;
  /** Explicit intermediate assets (0..5); Reseed performs no pathfinding. */
  readonly path?: readonly ClassicAssetRef[];
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

export interface BuildDeploySacTxInput extends BaseTransactionBuildOptions {
  readonly asset: ClassicAssetRef;
  /** Optional operation-level source account (`G...`); omitted when unset. */
  readonly operationSource?: string;
}

/**
 * Clean, SDK-free DTO describing an **unsigned** and **unsubmitted** Stellar transaction.
 */
export interface UnsignedTransactionResult {
  readonly signed: false;
  readonly submitted: false;
  readonly network: SupportedNetwork;
  readonly networkPassphrase: string;
  readonly operationType: SupportedTransactionOperationType;
  readonly sourceAccount: string;
  readonly operationSourceAccount?: string;
  readonly accountSequenceBefore: string;
  readonly transactionSequence: string;
  readonly feeStroops: string;
  readonly timeoutSeconds: number;
  /** Base64-encoded unsigned `TransactionEnvelope` XDR string. */
  readonly transactionXdr: string;
}

export interface CreateClaimableBalanceTransactionResult extends UnsignedTransactionResult {
  readonly operationType: "createClaimableBalance";
  /**
   * BalanceID predicted from the built unsigned transaction (ADR-0009 D3);
   * execution must cross-check it against the result-derived BalanceID.
   */
  readonly predictedBalanceIdHex: string;
}

/**
 * Classic operation union accepted by {@link buildClassicOperationsTransaction}.
 * Soroban operations (`createStellarAssetContract`) are excluded per Stellar's 1-op Soroban rule.
 */
export type ClassicOperationInput =
  | OfferOperationInput
  | ClawbackOperationInput
  | PoolOperationInput
  | ({ readonly kind: "createAccount" } & Omit<BuildCreateAccountTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "setOptions" } & Omit<BuildSetOptionsTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "changeTrust" } & Omit<BuildChangeTrustTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "payment" } & Omit<BuildPaymentTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "createClaimableBalance" } & Omit<BuildCreateClaimableBalanceTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "claimClaimableBalance" } & Omit<BuildClaimClaimableBalanceTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "manageData" } & Omit<BuildManageDataTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "bumpSequence" } & Omit<BuildBumpSequenceTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "setTrustLineFlags" } & Omit<BuildSetTrustlineFlagsTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "pathPaymentStrictSend" } & Omit<BuildPathPaymentStrictSendTxInput, keyof BaseTransactionBuildOptions>)
  | ({ readonly kind: "pathPaymentStrictReceive" } & Omit<BuildPathPaymentStrictReceiveTxInput, keyof BaseTransactionBuildOptions>);

export interface BuildMultiOperationTxInput extends BaseTransactionBuildOptions {
  /** Ordered list of 1..100 classic operations to include in a single unsigned transaction. */
  readonly operations: readonly ClassicOperationInput[];
  /**
   * Explicit opt-in required per ADR-0007 for batches containing payments, path payments or offers.
   * Building remains unsigned and unsubmitted.
   */
  readonly allowPayments?: boolean;
}

/**
 * Clean, SDK-free DTO describing an **unsigned** and **unsubmitted** multi-operation
 * classic Stellar transaction.
 */
export interface MultiOperationTransactionResult {
  readonly signed: false;
  readonly submitted: false;
  readonly network: SupportedNetwork;
  readonly networkPassphrase: string;
  readonly sourceAccount: string;
  readonly operationCount: number;
  readonly operationTypes: readonly ClassicOperationType[];
  readonly operationSources: readonly (string | null)[];
  /**
   * Predicted claimable balance IDs aligned by operation index: the derived
   * 72-hex BalanceID for each `createClaimableBalance` operation, else `null`
   * (ADR-0009 D3).
   */
  readonly predictedClaimableBalanceIds: readonly (string | null)[];
  readonly accountSequenceBefore: string;
  readonly transactionSequence: string;
  readonly feeStroopsPerOperation: string;
  readonly totalFeeStroops: string;
  readonly timeoutSeconds: number;
  /** Base64-encoded unsigned `TransactionEnvelope` XDR string. */
  readonly transactionXdr: string;
}

/**
 * Unsigned SAC deployment transaction DTO including the deterministically derived
 * Stellar Asset Contract ID (`C...`).
 */
export interface SacDeploymentTransactionResult extends UnsignedTransactionResult {
  readonly operationType: "createStellarAssetContract";
  readonly asset: ClassicAssetRef;
  readonly expectedSacId: string;
}

function resolveValidatedNetworkPassphrase(network: SupportedNetwork): {
  network: SupportedNetwork;
  passphrase: string;
} {
  if (typeof network !== "string") {
    throw new UnsupportedNetworkError(String(network));
  }
  assertSupportedNetworkName(network);
  const passphrase = getExpectedPassphrase(network);
  assertNotMainnetPassphrase(passphrase);
  return { network, passphrase };
}

function parseFeeStroops(rawFee: string | number | undefined): string {
  if (rawFee === undefined) {
    return DEFAULT_BASE_FEE_STROOPS;
  }

  let normalized: string;
  if (typeof rawFee === "number") {
    if (!Number.isSafeInteger(rawFee) || rawFee < 0) {
      throw new InvalidInputError(
        `Transaction feeStroops must be an integer between ${String(MIN_FEE_STROOPS)} and ${String(MAX_FEE_STROOPS)}.`,
      );
    }
    normalized = String(rawFee);
  } else if (typeof rawFee === "string") {
    if (!UNSIGNED_INTEGER_PATTERN.test(rawFee)) {
      throw new InvalidInputError(
        `Transaction feeStroops must be an integer string in stroops (${String(MIN_FEE_STROOPS)}..${String(MAX_FEE_STROOPS)}).`,
      );
    }
    normalized = rawFee;
  } else {
    throw new InvalidInputError(
      "Transaction feeStroops must be an integer string or whole number.",
    );
  }

  const feeBigInt = BigInt(normalized);
  if (feeBigInt < MIN_FEE_STROOPS || feeBigInt > MAX_FEE_STROOPS) {
    throw new InvalidInputError(
      `Transaction feeStroops must be between ${String(MIN_FEE_STROOPS)} and ${String(MAX_FEE_STROOPS)} stroops.`,
    );
  }
  return feeBigInt.toString();
}

function parseTimeoutSeconds(rawTimeout: number | undefined): number {
  if (rawTimeout === undefined) {
    return DEFAULT_TRANSACTION_TIMEOUT_SECONDS;
  }
  if (
    typeof rawTimeout !== "number" ||
    !Number.isInteger(rawTimeout) ||
    rawTimeout < TimeoutInfinite ||
    rawTimeout > MAX_TRANSACTION_TIMEOUT_SECONDS
  ) {
    throw new InvalidInputError(
      `Transaction timeoutSeconds must be an integer between 0 and ${String(MAX_TRANSACTION_TIMEOUT_SECONDS)}.`,
    );
  }
  return rawTimeout;
}

function parseSequenceNumber(rawSequence: string, label: string): string {
  if (typeof rawSequence !== "string" || !UNSIGNED_INTEGER_PATTERN.test(rawSequence)) {
    throw new InvalidInputError(`${label} must be a non-negative base-10 integer string.`);
  }
  const parsed = BigInt(rawSequence);
  if (parsed < 0n || parsed > MAX_SOURCE_SEQUENCE) {
    throw new InvalidInputError(
      `${label} must be between 0 and ${MAX_SOURCE_SEQUENCE.toString()}.`,
    );
  }
  return parsed.toString();
}

/**
 * Validates a Stellar decimal amount string strictly using integer stroop math
 * (never floating-point numbers) per Stellar's 7-decimal `int64` representation.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/assets#amount-precision
 */
export function parseStellarAmountString(
  rawAmount: string,
  options: { readonly allowZero: boolean; readonly label: string },
): string {
  if (typeof rawAmount !== "string" || !DECIMAL_AMOUNT_PATTERN.test(rawAmount)) {
    throw new InvalidInputError(
      `${options.label} must be a canonical non-negative decimal string (e.g. "10.5000000").`,
    );
  }

  const [wholePart = "0", fracPart = ""] = rawAmount.split(".");
  if (fracPart.length > 7) {
    throw new InvalidInputError(
      `${options.label} supports at most 7 decimal places (1 stroop = 0.0000001).`,
    );
  }

  const totalStroops =
    BigInt(wholePart) * STROOPS_PER_UNIT + BigInt(fracPart.padEnd(7, "0"));

  if (!options.allowZero && totalStroops <= 0n) {
    throw new InvalidInputError(`${options.label} must be greater than zero.`);
  }
  if (totalStroops > MAX_INT64_STROOPS) {
    throw new InvalidInputError(
      `${options.label} exceeds Stellar maximum int64 amount (922337203685.4775807).`,
    );
  }

  return rawAmount;
}

function validateWeightOrThreshold(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) {
    throw new InvalidInputError(`${label} must be an integer between 0 and 255.`);
  }
  return value;
}

function validateAccountFlagsMask(value: number, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_ACCOUNT_FLAGS_MASK
  ) {
    throw new InvalidInputError(
      `${label} must be an integer bitmask between 0 and ${String(MAX_ACCOUNT_FLAGS_MASK)}.`,
    );
  }
  return value;
}

function validateOptionalOperationSource(operationSource: string | undefined): string | undefined {
  if (operationSource === undefined) {
    return undefined;
  }
  assertValidPublicKey(operationSource, "Operation source account");
  return operationSource;
}

function toSdkClassicAsset(asset: ClassicAssetRef): { sdkAsset: Asset; normalizedAsset: ClassicAssetRef } {
  assertRuntimeObject(asset, "Asset must be a non-null object.");
  switch (asset.type) {
    case "native":
      return { sdkAsset: Asset.native(), normalizedAsset: { type: "native" } };
    case "issued": {
      const sdkAsset = toSdkAsset(asset);
      return {
        sdkAsset,
        normalizedAsset: {
          type: "issued",
          code: sdkAsset.getCode(),
          issuer: asset.issuer,
        },
      };
    }
    default:
      throw new InvalidInputError('Asset type must be "native" or "issued".');
  }
}

async function resolveSourceAccount(
  network: SupportedNetwork,
  sourceInput: TransactionSourceInput,
): Promise<{ accountId: string; sequence: string }> {
  assertRuntimeObject(sourceInput, "Transaction sourceAccount must be a non-null object.");
  assertValidPublicKey(sourceInput.accountId, "Transaction source account");

  switch (sourceInput.kind) {
    case "snapshot": {
      const sequence = parseSequenceNumber(
        sourceInput.sequence,
        "Source account snapshot sequence",
      );
      return { accountId: sourceInput.accountId, sequence };
    }
    case "rpc": {
      assertRuntimeObject(sourceInput.rpcClient, "RPC source provider must be a non-null object.");
      if (
        sourceInput.rpcClient.config !== undefined &&
        sourceInput.rpcClient.config.name !== network
      ) {
        throw new InvalidInputError(
          `RPC client network "${sourceInput.rpcClient.config.name}" does not match transaction network "${network}".`,
        );
      }

      const summary = await sourceInput.rpcClient.getAccountSummary(sourceInput.accountId);
      if (summary === null) {
        throw new SourceAccountNotFoundError(network);
      }
      assertValidPublicKey(summary.accountId, "Loaded source account");
      if (summary.accountId !== sourceInput.accountId) {
        throw new InvalidInputError(
          "Loaded source account identifier does not match requested sourceAccount.",
        );
      }
      const sequence = parseSequenceNumber(summary.sequence, "Loaded source account sequence");
      return { accountId: summary.accountId, sequence };
    }
    default:
      throw new InvalidInputError(
        'Transaction sourceAccount kind must be "snapshot" or "rpc".',
      );
  }
}

interface BuiltUnsignedEnvelope {
  readonly transaction: Transaction;
  readonly accountSequenceBefore: string;
  readonly transactionSequence: string;
  readonly totalFeeStroops: string;
  readonly transactionXdr: string;
}

function buildUnsignedEnvelope(params: {
  passphrase: string;
  sourceAccount: { accountId: string; sequence: string };
  operations: readonly xdr.Operation[];
  feeStroopsPerOperation: string;
  timeoutSeconds: number;
  errorLabel: string;
}): BuiltUnsignedEnvelope {
  const sdkAccount = new Account(params.sourceAccount.accountId, params.sourceAccount.sequence);
  const accountSequenceBefore = sdkAccount.sequenceNumber();

  try {
    const builder = new TransactionBuilder(sdkAccount, {
      fee: params.feeStroopsPerOperation,
      networkPassphrase: params.passphrase,
    });
    for (const operation of params.operations) {
      builder.addOperation(operation);
    }
    const tx = builder.setTimeout(params.timeoutSeconds).build();

    return {
      transaction: tx,
      accountSequenceBefore,
      transactionSequence: tx.sequence,
      totalFeeStroops: tx.fee,
      transactionXdr: tx.toXdr(),
    };
  } catch (error) {
    const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
    throw new InvalidInputError(
      `Failed to build unsigned ${params.errorLabel} transaction: ${detail}`,
    );
  }
}

function buildUnsignedSingleOpTransaction(params: {
  network: SupportedNetwork;
  passphrase: string;
  sourceAccount: { accountId: string; sequence: string };
  operationType: SupportedTransactionOperationType;
  operation: xdr.Operation;
  operationSourceAccount?: string;
  feeStroops: string;
  timeoutSeconds: number;
}): UnsignedTransactionResult {
  const envelope = buildUnsignedEnvelope({
    passphrase: params.passphrase,
    sourceAccount: params.sourceAccount,
    operations: [params.operation],
    feeStroopsPerOperation: params.feeStroops,
    timeoutSeconds: params.timeoutSeconds,
    errorLabel: `"${params.operationType}"`,
  });

  return {
    signed: false,
    submitted: false,
    network: params.network,
    networkPassphrase: params.passphrase,
    operationType: params.operationType,
    sourceAccount: params.sourceAccount.accountId,
    ...(params.operationSourceAccount !== undefined
      ? { operationSourceAccount: params.operationSourceAccount }
      : {}),
    accountSequenceBefore: envelope.accountSequenceBefore,
    transactionSequence: envelope.transactionSequence,
    feeStroops: params.feeStroops,
    timeoutSeconds: params.timeoutSeconds,
    transactionXdr: envelope.transactionXdr,
  };
}

interface PreparedOperation {
  readonly operation: xdr.Operation;
  readonly operationSourceAccount?: string;
}

function prepareCreateAccountOperation(
  input: Omit<BuildCreateAccountTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  assertValidPublicKey(input.destination, "Destination account");
  const startingBalance = parseStellarAmountString(input.startingBalance, {
    allowZero: false,
    label: "createAccount startingBalance",
  });
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const operation = Operation.createAccount({
    destination: input.destination,
    startingBalance,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

/**
 * Builds an unsigned Stellar `createAccount` transaction.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-account
 */
export async function buildCreateAccountTransaction(
  input: BuildCreateAccountTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "createAccount input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareCreateAccountOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "createAccount",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

function buildSdkSignerOption(signer: SetOptionsSignerInput): NonNullable<Parameters<typeof Operation.setOptions>[0]>["signer"] {
  assertRuntimeObject(signer, "setOptions signer must be a non-null object.");
  const weight = validateWeightOrThreshold(signer.weight, "signer.weight");

  switch (signer.type) {
    case "ed25519PublicKey":
      assertValidPublicKey(signer.publicKey, "signer.publicKey");
      return { ed25519PublicKey: signer.publicKey, weight };
    case "sha256Hash":
      if (typeof signer.hashHex !== "string" || !HASH_32_HEX_PATTERN.test(signer.hashHex)) {
        throw new InvalidInputError(
          "signer.hashHex for sha256Hash must be a 64-character hex string (32 bytes).",
        );
      }
      return { sha256Hash: Buffer.from(signer.hashHex, "hex"), weight };
    case "preAuthTx":
      if (typeof signer.hashHex !== "string" || !HASH_32_HEX_PATTERN.test(signer.hashHex)) {
        throw new InvalidInputError(
          "signer.hashHex for preAuthTx must be a 64-character hex string (32 bytes).",
        );
      }
      return { preAuthTx: Buffer.from(signer.hashHex, "hex"), weight };
    case "signedPayload":
      if (
        typeof signer.payloadStrKey !== "string" ||
        !StrKey.isValidSignedPayload(signer.payloadStrKey)
      ) {
        throw new InvalidInputError(
          "signer.payloadStrKey must be a valid Stellar signed payload strkey (P...).",
        );
      }
      return { ed25519SignedPayload: signer.payloadStrKey, weight };
    default:
      throw new InvalidInputError(
        'signer.type must be "ed25519PublicKey", "sha256Hash", "preAuthTx", or "signedPayload".',
      );
  }
}

function prepareSetOptionsOperation(
  input: Omit<BuildSetOptionsTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);

  const hasAnyOption =
    input.inflationDest !== undefined ||
    input.clearFlags !== undefined ||
    input.setFlags !== undefined ||
    input.masterWeight !== undefined ||
    input.lowThreshold !== undefined ||
    input.medThreshold !== undefined ||
    input.highThreshold !== undefined ||
    input.homeDomain !== undefined ||
    input.signer !== undefined;

  if (!hasAnyOption) {
    throw new InvalidInputError(
      "setOptions must specify at least one option (flags, thresholds, homeDomain, inflationDest, or signer).",
    );
  }

  if (input.inflationDest !== undefined) {
    assertValidPublicKey(input.inflationDest, "setOptions inflationDest");
  }
  const clearFlags =
    input.clearFlags !== undefined
      ? validateAccountFlagsMask(input.clearFlags, "setOptions clearFlags")
      : undefined;
  const setFlags =
    input.setFlags !== undefined
      ? validateAccountFlagsMask(input.setFlags, "setOptions setFlags")
      : undefined;
  if (clearFlags !== undefined && setFlags !== undefined && (clearFlags & setFlags) !== 0) {
    throw new InvalidInputError("setOptions clearFlags and setFlags must not overlap.");
  }

  const masterWeight =
    input.masterWeight !== undefined
      ? validateWeightOrThreshold(input.masterWeight, "setOptions masterWeight")
      : undefined;
  const lowThreshold =
    input.lowThreshold !== undefined
      ? validateWeightOrThreshold(input.lowThreshold, "setOptions lowThreshold")
      : undefined;
  const medThreshold =
    input.medThreshold !== undefined
      ? validateWeightOrThreshold(input.medThreshold, "setOptions medThreshold")
      : undefined;
  const highThreshold =
    input.highThreshold !== undefined
      ? validateWeightOrThreshold(input.highThreshold, "setOptions highThreshold")
      : undefined;

  if (input.homeDomain !== undefined) {
    if (typeof input.homeDomain !== "string") {
      throw new InvalidInputError("setOptions homeDomain must be a string.");
    }
    if (Buffer.byteLength(input.homeDomain, "utf8") > MAX_HOME_DOMAIN_BYTES) {
      throw new InvalidInputError(
        `setOptions homeDomain must not exceed ${String(MAX_HOME_DOMAIN_BYTES)} UTF-8 bytes.`,
      );
    }
  }

  const sdkSigner = input.signer !== undefined ? buildSdkSignerOption(input.signer) : undefined;
  const operation = Operation.setOptions({
    ...(input.inflationDest !== undefined ? { inflationDest: input.inflationDest } : {}),
    ...(clearFlags !== undefined ? { clearFlags } : {}),
    ...(setFlags !== undefined ? { setFlags } : {}),
    ...(masterWeight !== undefined ? { masterWeight } : {}),
    ...(lowThreshold !== undefined ? { lowThreshold } : {}),
    ...(medThreshold !== undefined ? { medThreshold } : {}),
    ...(highThreshold !== undefined ? { highThreshold } : {}),
    ...(input.homeDomain !== undefined ? { homeDomain: input.homeDomain } : {}),
    ...(sdkSigner !== undefined ? { signer: sdkSigner } : {}),
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });

  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

/**
 * Builds an unsigned Stellar `setOptions` transaction (account flags, thresholds,
 * master weight, home domain, inflation destination, or co-signers).
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options
 */
export async function buildSetOptionsTransaction(
  input: BuildSetOptionsTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "setOptions input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareSetOptionsOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "setOptions",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

function prepareChangeTrustOperation(
  input: Omit<BuildChangeTrustTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  const sdkAsset = toSdkAsset(input.asset);
  const limit =
    input.limit !== undefined
      ? parseStellarAmountString(input.limit, {
          allowZero: true,
          label: "changeTrust limit",
        })
      : undefined;
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);

  const operation = Operation.changeTrust({
    asset: sdkAsset,
    ...(limit !== undefined ? { limit } : {}),
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });

  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

function preparePoolOperation(input: PoolOperationInput): PreparedOperation {
  if (!["liquidityPoolDeposit", "liquidityPoolWithdraw"].includes(input.kind))
    throw new InvalidInputError("Expected a liquidity pool operation.");
  if (typeof input.poolId !== "string" || !HASH_32_HEX_PATTERN.test(input.poolId))
    throw new InvalidInputError("Pool ID must be 32 hexadecimal bytes.");
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const common = { liquidityPoolId: input.poolId.toLowerCase(),
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}) };
  let operation: xdr.Operation;
  if (input.kind === "liquidityPoolDeposit") {
    for (const price of [input.minPrice, input.maxPrice]) {
      assertRuntimeObject(price, "Pool price must be an exact rational.");
      if (![price.n, price.d].every((n) => Number.isInteger(n) && n > 0 && n <= 2_147_483_647))
        throw new InvalidInputError("Pool price components must be positive int32 integers.");
    }
    if (BigInt(input.minPrice.n) * BigInt(input.maxPrice.d) > BigInt(input.maxPrice.n) * BigInt(input.minPrice.d))
      throw new InvalidInputError("Pool minimum price must not exceed maximum price.");
    operation = Operation.liquidityPoolDeposit({ ...common,
      maxAmountA: parseStellarAmountString(input.maxAmountA, { allowZero: false, label: "Pool maximum amount A" }),
      maxAmountB: parseStellarAmountString(input.maxAmountB, { allowZero: false, label: "Pool maximum amount B" }),
      minPrice: input.minPrice, maxPrice: input.maxPrice });
  } else {
    operation = Operation.liquidityPoolWithdraw({ ...common,
      amount: parseStellarAmountString(input.amount, { allowZero: false, label: "Pool shares" }),
      minAmountA: parseStellarAmountString(input.minAmountA, { allowZero: true, label: "Pool minimum amount A" }),
      minAmountB: parseStellarAmountString(input.minAmountB, { allowZero: true, label: "Pool minimum amount B" }) });
  }
  return { operation, ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}) };
}

/** Build an unsigned pool share trustline change using protocol asset ordering.
 * @see https://developers.stellar.org/docs/learn/fundamentals/liquidity-on-stellar-sdex-liquidity-pools
 */
export async function buildPoolShareTrustTransaction(input: BuildPoolShareTrustTxInput): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "Pool share trust input is required.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const identity = deriveLiquidityPoolIdentity(input.first, input.second);
  const asset = new LiquidityPoolAsset(toSdkClassicAsset(identity.assetA).sdkAsset,
    toSdkClassicAsset(identity.assetB).sdkAsset, LiquidityPoolFeeV18);
  const source = validateOptionalOperationSource(input.operationSource);
  const limit = input.limit === undefined ? undefined : parseStellarAmountString(input.limit, { allowZero: true, label: "Pool share limit" });
  const operation = Operation.changeTrust({ asset, ...(limit !== undefined ? { limit } : {}), ...(source !== undefined ? { source } : {}) });
  return buildUnsignedSingleOpTransaction({ network, passphrase, sourceAccount: await resolveSourceAccount(network, input.sourceAccount),
    operationType: "changeTrust", operation, ...(source !== undefined ? { operationSourceAccount: source } : {}),
    feeStroops: parseFeeStroops(input.feeStroops), timeoutSeconds: parseTimeoutSeconds(input.timeoutSeconds) });
}

/** Build an unsigned liquidity pool deposit or withdrawal. */
export async function buildPoolOperationTransaction(input: BuildPoolOperationTxInput): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "Pool operation input is required.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  assertRuntimeObject(input.operation, "Pool operation is required.");
  const prepared = preparePoolOperation(input.operation);
  return buildUnsignedSingleOpTransaction({ network, passphrase, sourceAccount: await resolveSourceAccount(network, input.sourceAccount),
    operationType: input.operation.kind, operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined ? { operationSourceAccount: prepared.operationSourceAccount } : {}),
    feeStroops: parseFeeStroops(input.feeStroops), timeoutSeconds: parseTimeoutSeconds(input.timeoutSeconds) });
}

function prepareBumpSequenceOperation(
  input: Omit<BuildBumpSequenceTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  if (typeof input.bumpTo !== "string" || !UNSIGNED_INTEGER_PATTERN.test(input.bumpTo)) {
    throw new InvalidInputError(
      "bumpTo must be a non-negative integer decimal string.",
    );
  }
  const bumpTo = BigInt(input.bumpTo);
  if (bumpTo > MAX_INT64_STROOPS) {
    throw new InvalidInputError(
      `bumpTo must be between 0 and ${MAX_INT64_STROOPS.toString()}.`,
    );
  }
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const operation = Operation.bumpSequence({
    bumpTo: bumpTo.toString(),
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

const TRUSTLINE_FLAG_NAMES: readonly (keyof TrustLineFlagsInput)[] = [
  "authorized",
  "authorizedToMaintainLiabilities",
  "clawbackEnabled",
];

function prepareSetTrustlineFlagsOperation(
  input: Omit<BuildSetTrustlineFlagsTxInput, keyof BaseTransactionBuildOptions>,
  effectiveSourceAccountId?: string,
): PreparedOperation {
  assertValidPublicKey(input.trustor, "Trustor account");
  if ((input.asset as { readonly type?: unknown } | undefined)?.type !== "issued") {
    throw new InvalidInputError(
      "SetTrustlineFlags requires an issued asset; native and pool-share assets are not supported at this layer.",
    );
  }
  const { sdkAsset } = toSdkClassicAsset(input.asset);
  assertRuntimeObject(input.flags, "Trustline flags must be a non-null object.");
  const flagKeys = Object.keys(input.flags);
  if (flagKeys.length === 0) {
    throw new InvalidInputError(
      "Trustline flags must specify at least one flag to set or clear.",
    );
  }
  for (const key of flagKeys) {
    if (!(TRUSTLINE_FLAG_NAMES as readonly string[]).includes(key)) {
      throw new InvalidInputError(
        "Trustline flags may only include authorized, authorizedToMaintainLiabilities, or clawbackEnabled.",
      );
    }
    const value: unknown = input.flags[key as keyof TrustLineFlagsInput];
    if (value !== undefined && typeof value !== "boolean") {
      throw new InvalidInputError("Trustline flag values must be booleans.");
    }
  }
  if (
    input.flags.authorized === true &&
    input.flags.authorizedToMaintainLiabilities === true
  ) {
    throw new InvalidInputError(
      "Trustline flags authorized and authorizedToMaintainLiabilities are mutually exclusive.",
    );
  }
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const effectiveSource = operationSourceAccount ?? effectiveSourceAccountId;
  if (effectiveSource !== undefined && effectiveSource === input.trustor) {
    throw new InvalidInputError(
      "SetTrustlineFlags trustor must differ from the operation source.",
    );
  }
  // Protocol: only the asset issuer itself may set trustline flags
  // (SET_TRUST_LINE_FLAGS_MALFORMED otherwise).
  if (effectiveSource !== undefined && input.asset.issuer !== effectiveSource) {
    throw new InvalidInputError(
      "SetTrustlineFlags asset issuer must equal the operation source.",
    );
  }
  const operation = Operation.setTrustLineFlags({
    trustor: input.trustor,
    asset: sdkAsset,
    flags: {
      ...(input.flags.authorized !== undefined ? { authorized: input.flags.authorized } : {}),
      ...(input.flags.authorizedToMaintainLiabilities !== undefined
        ? { authorizedToMaintainLiabilities: input.flags.authorizedToMaintainLiabilities }
        : {}),
      ...(input.flags.clawbackEnabled !== undefined
        ? { clawbackEnabled: input.flags.clawbackEnabled }
        : {}),
    },
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

/**
 * Builds an unsigned Stellar `bumpSequence` transaction. Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#bump-sequence
 */
export async function buildBumpSequenceTransaction(
  input: BuildBumpSequenceTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "bumpSequence input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareBumpSequenceOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "bumpSequence",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

/**
 * Builds an unsigned Stellar `setTrustlineFlags` transaction for an issued
 * asset (issuer-only; supersedes deprecated `allowTrust`). Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-trustline-flags
 */
export async function buildSetTrustlineFlagsTransaction(
  input: BuildSetTrustlineFlagsTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "setTrustlineFlags input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareSetTrustlineFlagsOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);
  const effectiveSource = prepared.operationSourceAccount ?? resolvedSource.accountId;
  if (effectiveSource === input.trustor) {
    throw new InvalidInputError(
      "SetTrustlineFlags trustor must differ from the operation source.",
    );
  }
  if (effectiveSource !== input.asset.issuer) {
    throw new InvalidInputError(
      "SetTrustlineFlags asset issuer must equal the operation source.",
    );
  }

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "setTrustLineFlags",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

/**
 * Builds an unsigned Stellar `changeTrust` transaction for an issued asset.
 * Passing `limit: "0"` removes an existing trustline when the asset balance is zero.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#change-trust
 */
export async function buildChangeTrustTransaction(
  input: BuildChangeTrustTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "changeTrust input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareChangeTrustOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "changeTrust",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

function preparePaymentOperation(
  input: Omit<BuildPaymentTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  assertValidPublicKey(input.destination, "Destination account");
  const { sdkAsset } = toSdkClassicAsset(input.asset);
  const amount = parseStellarAmountString(input.amount, {
    allowZero: false,
    label: "payment amount",
  });
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);

  const operation = Operation.payment({
    destination: input.destination,
    asset: sdkAsset,
    amount,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });

  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

/**
 * Clawback burns an issued asset or an entire claimable balance.
 * https://developers.stellar.org/docs/build/guides/transactions/clawbacks
 */
function prepareClawbackOperation(
  input: ClawbackOperationInput,
  transactionSource: string,
): PreparedOperation {
  if (!["clawback", "clawbackClaimableBalance"].includes(input.kind)) {
    throw new InvalidInputError("Expected a clawback operation.");
  }
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const source = operationSourceAccount ?? transactionSource;
  const sourceOption = operationSourceAccount === undefined ? {} : { source: operationSourceAccount };
  let operation: xdr.Operation;
  if (input.kind === "clawback") {
    const asset = toSdkAsset(input.asset);
    if (input.asset.issuer !== source) {
      throw new InvalidInputError("Clawback source must be the asset issuer.");
    }
    assertValidPublicKey(input.from, "Clawback account");
    const amount = parseStellarAmountString(input.amount, { allowZero: false, label: "clawback amount" });
    operation = Operation.clawback({ asset, from: input.from, amount, ...sourceOption });
  } else {
    parseClaimableBalanceIdHex(input.balanceIdHex);
    operation = Operation.clawbackClaimableBalance({ balanceId: input.balanceIdHex, ...sourceOption });
  }
  return { operation, ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}) };
}

/** Build an unsigned clawback transaction without submitting it. */
export async function buildClawbackTransaction(input: BuildClawbackTxInput): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "Clawback input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareClawbackOperation(input, input.sourceAccount.accountId);
  const sourceAccount = await resolveSourceAccount(network, input.sourceAccount);
  return buildUnsignedSingleOpTransaction({
    network, passphrase, sourceAccount, operationType: input.kind, ...prepared, feeStroops, timeoutSeconds,
  });
}

/** Maximum intermediate assets in an explicit path (official docs: paths of length 5 or shorter). */
const MAX_PATH_ASSETS = 5;

function preparePath(
  path: readonly ClassicAssetRef[] | undefined,
): ReturnType<typeof toSdkClassicAsset>["sdkAsset"][] {
  if (path === undefined) {
    return [];
  }
  if (!Array.isArray(path)) {
    throw new InvalidInputError("Path must be an array of assets.");
  }
  // Re-annotate: Array.isArray narrowing widens readonly arrays to any[].
  const entries: readonly ClassicAssetRef[] = path;
  if (entries.length > MAX_PATH_ASSETS) {
    throw new InvalidInputError(
      `Path must contain at most ${String(MAX_PATH_ASSETS)} intermediate assets.`,
    );
  }
  return entries.map((asset) => toSdkClassicAsset(asset).sdkAsset);
}

/** Shared across batch preparation and decoded-envelope policy checks. */
export function isOfferOperationType(kind: string): kind is OfferOperationInput["kind"] {
  return kind === "manageSellOffer" || kind === "manageBuyOffer" || kind === "createPassiveSellOffer";
}

/** Operations that move or burn value require explicit authorization. */
export function requiresValueMovementOptIn(kind: string): boolean {
  // Creation debits the source. Claiming is a receipt under ADR-0009 D6.
  // https://developers.stellar.org/docs/build/guides/transactions/claimable-balances
  return kind === "createClaimableBalance" || kind === "beginSponsoringFutureReserves" || kind === "endSponsoringFutureReserves" ||
    ["revokeSponsorship", "revokeAccountSponsorship", "revokeTrustlineSponsorship", "revokeOfferSponsorship",
      "revokeDataSponsorship", "revokeClaimableBalanceSponsorship", "revokeLiquidityPoolSponsorship",
      "revokeSignerSponsorship"].includes(kind) || isOfferOperationType(kind) || kind === "payment" || kind === "pathPaymentStrictSend" ||
    kind === "pathPaymentStrictReceive" || kind === "clawback" || kind === "clawbackClaimableBalance" || kind === "liquidityPoolDeposit" || kind === "liquidityPoolWithdraw";
}

// Buy price is selling units per unit bought. Sell and passive price is
// buying units per unit sold. Neither side goes through floating point.
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-buy-offer
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-sell-offer
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-passive-sell-offer
function prepareOfferOperation(input: OfferOperationInput): PreparedOperation {
  if (!isOfferOperationType(input.kind)) throw new InvalidInputError("Expected an offer operation.");
  const selling = toSdkClassicAsset(input.selling).sdkAsset;
  const buying = toSdkClassicAsset(input.buying).sdkAsset;
  if (selling.equals(buying)) throw new InvalidInputError("Offer assets must differ.");
  assertRuntimeObject(input.price, "An offer requires an exact rational price.");
  const { n, d } = input.price;
  if (![n, d].every((value) => Number.isInteger(value) && value > 0 && value <= 2_147_483_647)) {
    throw new InvalidInputError("Offer price numerator and denominator must be positive int32 integers.");
  }
  if (input.kind === "manageBuyOffer" ? "amount" in input : "buyAmount" in input) {
    throw new InvalidInputError("Use buyAmount for buy offers and amount for sell offers.");
  }
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const common = {
    selling, buying, price: { n, d },
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  };
  let operation: xdr.Operation;
  if (input.kind === "createPassiveSellOffer") {
    if ("offerId" in input) throw new InvalidInputError("Passive offer creation cannot take an offer ID.");
    const amount = parseStellarAmountString(input.amount, { allowZero: false, label: "passive sell amount" });
    operation = Operation.createPassiveSellOffer({ ...common, amount });
  } else {
    const offerId = input.offerId === "0" ? 0n : standingOfferId(input.offerId);
    const amount = parseStellarAmountString(input.kind === "manageBuyOffer" ? input.buyAmount : input.amount, {
      allowZero: offerId > 0n, label: "managed offer amount",
    });
    operation = input.kind === "manageBuyOffer"
      ? Operation.manageBuyOffer({ ...common, offerId, buyAmount: amount })
      : Operation.manageSellOffer({ ...common, offerId, amount });
  }
  return { operation, ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}) };
}

/** Builds one unsigned offer transaction. No standing offer ID is predicted. */
export async function buildOfferTransaction(input: BuildOfferTxInput): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "Expected an offer transaction input.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareOfferOperation(input);
  const sourceAccount = await resolveSourceAccount(network, input.sourceAccount);
  return buildUnsignedSingleOpTransaction({
    network, passphrase, sourceAccount, operationType: input.kind, ...prepared, feeStroops, timeoutSeconds,
  });
}

function preparePathPaymentStrictSendOperation(
  input: Omit<BuildPathPaymentStrictSendTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  assertValidPublicKey(input.destination, "Destination account");
  const sendAsset = toSdkClassicAsset(input.sendAsset).sdkAsset;
  const destAsset = toSdkClassicAsset(input.destAsset).sdkAsset;
  const sendAmount = parseStellarAmountString(input.sendAmount, {
    allowZero: false,
    label: "path payment send amount",
  });
  const destMin = parseStellarAmountString(input.destMin, {
    allowZero: false,
    label: "path payment destination minimum",
  });
  const path = preparePath(input.path);
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);

  const operation = Operation.pathPaymentStrictSend({
    sendAsset,
    sendAmount,
    destination: input.destination,
    destAsset,
    destMin,
    path,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

function preparePathPaymentStrictReceiveOperation(
  input: Omit<BuildPathPaymentStrictReceiveTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  assertValidPublicKey(input.destination, "Destination account");
  const sendAsset = toSdkClassicAsset(input.sendAsset).sdkAsset;
  const destAsset = toSdkClassicAsset(input.destAsset).sdkAsset;
  const sendMax = parseStellarAmountString(input.sendMax, {
    allowZero: false,
    label: "path payment send maximum",
  });
  const destAmount = parseStellarAmountString(input.destAmount, {
    allowZero: false,
    label: "path payment destination amount",
  });
  const path = preparePath(input.path);
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);

  const operation = Operation.pathPaymentStrictReceive({
    sendAsset,
    sendMax,
    destination: input.destination,
    destAsset,
    destAmount,
    path,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

/**
 * Builds an unsigned Stellar `pathPaymentStrictSend` transaction (explicit
 * path, no pathfinding). Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#path-payment-strict-send
 */
export async function buildPathPaymentStrictSendTransaction(
  input: BuildPathPaymentStrictSendTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "pathPaymentStrictSend input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = preparePathPaymentStrictSendOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "pathPaymentStrictSend",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

/**
 * Builds an unsigned Stellar `pathPaymentStrictReceive` transaction
 * (explicit path, no pathfinding). Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#path-payment-strict-receive
 */
export async function buildPathPaymentStrictReceiveTransaction(
  input: BuildPathPaymentStrictReceiveTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "pathPaymentStrictReceive input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = preparePathPaymentStrictReceiveOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "pathPaymentStrictReceive",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

/**
 * Builds an unsigned Stellar `payment` transaction for native XLM or an issued asset.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#payment
 */
export async function buildPaymentTransaction(
  input: BuildPaymentTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "payment input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = preparePaymentOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "payment",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

function parseClaimPredicateUint64(value: string, label: string): bigint {
  if (typeof value !== "string" || !UNSIGNED_INTEGER_PATTERN.test(value)) {
    throw new InvalidInputError(
      `Claim predicate ${label} must be a non-negative integer decimal string.`,
    );
  }
  const parsed = BigInt(value);
  if (parsed > MAX_UINT64) {
    throw new InvalidInputError(`Claim predicate ${label} exceeds the uint64 maximum.`);
  }
  return parsed;
}

function encodeClaimPredicate(
  predicate: DecodedClaimPredicate,
  depth: number,
): xdr.ClaimPredicate {
  if (depth > MAX_CLAIM_PREDICATE_DEPTH) {
    throw new InvalidInputError(
      "Claimable balance predicate nesting exceeds the maximum supported depth.",
    );
  }
  switch (predicate.type) {
    case "unconditional":
      return xdr.ClaimPredicate.claimPredicateUnconditional();
    case "beforeAbsoluteTime":
      return xdr.ClaimPredicate.claimPredicateBeforeAbsoluteTime(
        parseClaimPredicateUint64(predicate.timeSeconds, "beforeAbsoluteTime"),
      );
    case "beforeRelativeTime":
      return xdr.ClaimPredicate.claimPredicateBeforeRelativeTime(
        parseClaimPredicateUint64(predicate.seconds, "beforeRelativeTime"),
      );
    case "and": {
      if (!Array.isArray(predicate.predicates) || predicate.predicates.length === 0) {
        throw new InvalidInputError(
          'Claim predicate "and" must contain at least one predicate.',
        );
      }
      return xdr.ClaimPredicate.claimPredicateAnd(
        predicate.predicates.map((nested: DecodedClaimPredicate) =>
          encodeClaimPredicate(nested, depth + 1),
        ),
      );
    }
    case "or": {
      if (!Array.isArray(predicate.predicates) || predicate.predicates.length === 0) {
        throw new InvalidInputError(
          'Claim predicate "or" must contain at least one predicate.',
        );
      }
      return xdr.ClaimPredicate.claimPredicateOr(
        predicate.predicates.map((nested: DecodedClaimPredicate) =>
          encodeClaimPredicate(nested, depth + 1),
        ),
      );
    }
    case "not":
      return xdr.ClaimPredicate.claimPredicateNot(
        encodeClaimPredicate(predicate.predicate, depth + 1),
      );
    default:
      throw new InvalidInputError("Invalid claim predicate.");
  }
}

function prepareCreateClaimableBalanceOperation(
  input: Omit<BuildCreateClaimableBalanceTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  const { sdkAsset } = toSdkClassicAsset(input.asset);
  const amount = parseStellarAmountString(input.amount, {
    allowZero: false,
    label: "createClaimableBalance amount",
  });
  if (
    !Array.isArray(input.claimants) ||
    input.claimants.length < 1 ||
    input.claimants.length > MAX_CLAIMABLE_CLAIMANTS
  ) {
    throw new InvalidInputError(
      `Claimable balance claimants must contain between 1 and ${String(MAX_CLAIMABLE_CLAIMANTS)} entries.`,
    );
  }
  const claimants = input.claimants.map((claimant: ClaimantInput, index: number) => {
    assertRuntimeObject(
      claimant,
      `Claimant at index ${String(index)} must be a non-null object.`,
    );
    assertValidPublicKey(claimant.destination, "Claimant destination");
    return new Claimant(
      claimant.destination,
      encodeClaimPredicate(claimant.predicate, 0),
    );
  });
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const operation = Operation.createClaimableBalance({
    asset: sdkAsset,
    amount,
    claimants,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

function prepareManageDataOperation(
  input: Omit<BuildManageDataTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  if (typeof input.name !== "string") {
    throw new InvalidInputError("Data entry name must be a string.");
  }
  if (UTF8_ENCODER.encode(input.name).length > MAX_DATA_NAME_BYTES) {
    throw new InvalidInputError("Data entry name must be at most 64 UTF-8 bytes.");
  }

  let value: Uint8Array | null = null;
  if (input.valueBase64 !== undefined && input.valueBase64 !== null) {
    if (typeof input.valueBase64 !== "string") {
      throw new InvalidInputError("Data entry valueBase64 must be a canonical base64 string.");
    }
    const canonical = assertCanonicalBase64(input.valueBase64, "DataEntry value");
    const bytes = Buffer.from(canonical, "base64");
    if (bytes.length > MAX_DATA_VALUE_BYTES) {
      throw new InvalidInputError("Data entry value must decode to at most 64 bytes.");
    }
    value = bytes;
  }

  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const operation = Operation.manageData({
    name: input.name,
    value,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });

  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

function prepareClaimClaimableBalanceOperation(
  input: Omit<BuildClaimClaimableBalanceTxInput, keyof BaseTransactionBuildOptions>,
): PreparedOperation {
  const balanceId = parseClaimableBalanceIdHex(input.balanceIdHex);
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const operation = Operation.claimClaimableBalance({
    balanceId: balanceId.toXdr("hex"),
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });
  return {
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
  };
}

function predictedBalanceIdHex(transaction: Transaction, opIndex: number): string {
  try {
    return transaction.getClaimableBalanceId(opIndex);
  } catch (error) {
    const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
    throw new InvalidInputError(`Failed to derive claimable balance ID: ${detail}`);
  }
}

/**
 * Builds an unsigned Stellar `createClaimableBalance` transaction and derives
 * its predicted BalanceID from the built transaction (ADR-0009 D3). Does not
 * sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-claimable-balance
 */
export async function buildCreateClaimableBalanceTransaction(
  input: BuildCreateClaimableBalanceTxInput,
): Promise<CreateClaimableBalanceTransactionResult> {
  assertRuntimeObject(input, "createClaimableBalance input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareCreateClaimableBalanceOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  const envelope = buildUnsignedEnvelope({
    passphrase,
    sourceAccount: resolvedSource,
    operations: [prepared.operation],
    feeStroopsPerOperation: feeStroops,
    timeoutSeconds,
    errorLabel: `"createClaimableBalance"`,
  });

  return {
    signed: false,
    submitted: false,
    network,
    networkPassphrase: passphrase,
    operationType: "createClaimableBalance",
    sourceAccount: resolvedSource.accountId,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    accountSequenceBefore: envelope.accountSequenceBefore,
    transactionSequence: envelope.transactionSequence,
    feeStroops,
    timeoutSeconds,
    transactionXdr: envelope.transactionXdr,
    predictedBalanceIdHex: predictedBalanceIdHex(envelope.transaction, 0),
  };
}

/**
 * Builds an unsigned Stellar `claimClaimableBalance` transaction for an
 * existing BalanceID. Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#claim-claimable-balance
 */
export async function buildClaimClaimableBalanceTransaction(
  input: BuildClaimClaimableBalanceTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "claimClaimableBalance input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareClaimClaimableBalanceOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "claimClaimableBalance",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

/**
 * Builds an unsigned Stellar `manageData` transaction (set/update/delete a
 * data entry; absent/`null` value deletes). Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-data
 */
export async function buildManageDataTransaction(
  input: BuildManageDataTxInput,
): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "manageData input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const prepared = prepareManageDataOperation(input);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  return buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "manageData",
    operation: prepared.operation,
    ...(prepared.operationSourceAccount !== undefined
      ? { operationSourceAccount: prepared.operationSourceAccount }
      : {}),
    feeStroops,
    timeoutSeconds,
  });
}

function prepareClassicOperation(
  op: ClassicOperationInput,
  index: number,
  txSourceAccountId?: string,
): {
  kind: ClassicOperationType;
  prepared: PreparedOperation;
} {
  assertRuntimeObject(op, `Operation at index ${String(index)} must be a non-null object.`);
  switch (op.kind) {
    case "liquidityPoolDeposit":
    case "liquidityPoolWithdraw":
      return { kind: op.kind, prepared: preparePoolOperation(op) };
    case "clawback":
    case "clawbackClaimableBalance":
      if (txSourceAccountId === undefined) throw new InvalidInputError("Transaction source is required.");
      return { kind: op.kind, prepared: prepareClawbackOperation(op, txSourceAccountId) };
    case "createAccount":
      return { kind: "createAccount", prepared: prepareCreateAccountOperation(op) };
    case "setOptions":
      return { kind: "setOptions", prepared: prepareSetOptionsOperation(op) };
    case "changeTrust":
      return { kind: "changeTrust", prepared: prepareChangeTrustOperation(op) };
    case "payment":
      return { kind: "payment", prepared: preparePaymentOperation(op) };
    case "createClaimableBalance":
      return {
        kind: "createClaimableBalance",
        prepared: prepareCreateClaimableBalanceOperation(op),
      };
    case "claimClaimableBalance":
      return {
        kind: "claimClaimableBalance",
        prepared: prepareClaimClaimableBalanceOperation(op),
      };
    case "manageData":
      return { kind: "manageData", prepared: prepareManageDataOperation(op) };
    case "bumpSequence":
      return { kind: "bumpSequence", prepared: prepareBumpSequenceOperation(op) };
    case "setTrustLineFlags":
      return {
        kind: "setTrustLineFlags",
        prepared: prepareSetTrustlineFlagsOperation(op, txSourceAccountId),
      };
    case "manageBuyOffer":
    case "manageSellOffer":
    case "createPassiveSellOffer":
      return { kind: op.kind, prepared: prepareOfferOperation(op) };
    case "pathPaymentStrictSend":
      return {
        kind: "pathPaymentStrictSend",
        prepared: preparePathPaymentStrictSendOperation(op),
      };
    case "pathPaymentStrictReceive":
      return {
        kind: "pathPaymentStrictReceive",
        prepared: preparePathPaymentStrictReceiveOperation(op),
      };
    default:
      throw new InvalidInputError(
        `Operation at index ${String(index)} must have kind "createAccount", "setOptions", "changeTrust", "payment", "manageData", "createClaimableBalance", "claimClaimableBalance", "bumpSequence", "setTrustLineFlags", "manageBuyOffer", "manageSellOffer", "createPassiveSellOffer", "pathPaymentStrictSend", or "pathPaymentStrictReceive".`,
      );
  }
}

/**
 * Builds an **unsigned** and **unsubmitted** classic Stellar transaction containing
 * 1 to {@link MAX_OPERATIONS_PER_TRANSACTION} ordered classic operations.
 *
 * Enforces ADR-0007 payment safety boundaries (`allowPayments: true` required when
 * any operation has `kind: "payment"`), total `uint32` transaction fee bounds, and
 * excludes Soroban operations (e.g. SAC deployment). Does not sign or submit.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/operations-and-transactions
 */
export async function buildClassicOperationsTransaction(
  input: BuildMultiOperationTxInput,
): Promise<MultiOperationTransactionResult> {
  assertRuntimeObject(input, "classicOperations input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroopsPerOperation = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);

  if (input.allowPayments !== undefined && typeof input.allowPayments !== "boolean") {
    throw new InvalidInputError("Transaction allowPayments must be a boolean when provided.");
  }
  if (!Array.isArray(input.operations)) {
    throw new InvalidInputError("Transaction operations must be a non-empty array.");
  }
  const operations: readonly ClassicOperationInput[] = input.operations;
  if (operations.length < 1 || operations.length > MAX_OPERATIONS_PER_TRANSACTION) {
    throw new InvalidInputError(
      `Classic transactions must contain between 1 and ${String(MAX_OPERATIONS_PER_TRANSACTION)} operations (received ${String(operations.length)}).`,
    );
  }

  const totalFee = BigInt(feeStroopsPerOperation) * BigInt(operations.length);
  if (totalFee > MAX_FEE_STROOPS) {
    throw new InvalidInputError(
      `Total transaction fee (${totalFee.toString()} stroops = ${feeStroopsPerOperation} * ${String(operations.length)}) exceeds uint32 maximum (${MAX_FEE_STROOPS.toString()}).`,
    );
  }

  const preparedOps: xdr.Operation[] = [];
  const operationTypes: ClassicOperationType[] = [];
  const operationSources: (string | null)[] = [];
  let hasPayment = false;

  for (const [index, rawOp] of operations.entries()) {
    const { kind, prepared } = prepareClassicOperation(
      rawOp,
      index,
      input.sourceAccount.accountId,
    );
    if (requiresValueMovementOptIn(kind)) {
      hasPayment = true;
    }
    operationTypes.push(kind);
    operationSources.push(prepared.operationSourceAccount ?? null);
    preparedOps.push(prepared.operation);
  }

  if (hasPayment && input.allowPayments !== true) {
    throw new InvalidInputError(
      "Multi-operation batches containing payment operations require explicit allowPayments: true (ADR-0007 D3).",
    );
  }

  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);
  const envelope = buildUnsignedEnvelope({
    passphrase,
    sourceAccount: resolvedSource,
    operations: preparedOps,
    feeStroopsPerOperation,
    timeoutSeconds,
    errorLabel: `classic multi-operation (${String(preparedOps.length)} ops)`,
  });

  const predictedClaimableBalanceIds = operationTypes.map((kind, opIndex) =>
    kind === "createClaimableBalance"
      ? predictedBalanceIdHex(envelope.transaction, opIndex)
      : null,
  );

  return {
    signed: false,
    submitted: false,
    network,
    networkPassphrase: passphrase,
    sourceAccount: resolvedSource.accountId,
    operationCount: preparedOps.length,
    operationTypes,
    operationSources,
    predictedClaimableBalanceIds,
    accountSequenceBefore: envelope.accountSequenceBefore,
    transactionSequence: envelope.transactionSequence,
    feeStroopsPerOperation,
    totalFeeStroops: envelope.totalFeeStroops,
    timeoutSeconds,
    transactionXdr: envelope.transactionXdr,
  };
}

/** One reserve-creating operation inside an atomic sponsorship window.
 * https://developers.stellar.org/docs/build/guides/transactions/sponsored-reserves
 */
export type SponsoredEntryOperation = Extract<ClassicOperationInput, {
  readonly kind: "createAccount" | "changeTrust" | "manageData" | "setOptions" |
    "createClaimableBalance" | "manageBuyOffer" | "manageSellOffer" | "createPassiveSellOffer";
}>;

export async function buildSponsoredTransaction(input: BaseTransactionBuildOptions & {
  readonly sponsoredAccount: string;
  readonly operation: SponsoredEntryOperation;
  readonly allowPayments?: boolean;
}): Promise<MultiOperationTransactionResult> {
  assertRuntimeObject(input, "Sponsorship input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  if (input.allowPayments !== true) throw new InvalidInputError("Sponsorship requires explicit payment authorization.");
  assertValidPublicKey(input.sponsoredAccount, "Sponsored account");
  const source = input.sourceAccount.accountId;
  assertValidPublicKey(source, "Sponsor account");
  if (source === input.sponsoredAccount) throw new InvalidInputError("Sponsor and sponsored accounts must differ.");
  assertRuntimeObject(input.operation, "A sponsored operation is required.");
  const op = input.operation;
  if (op.operationSource !== undefined && op.operationSource !== (op.kind === "createAccount" ? source : input.sponsoredAccount)) {
    throw new InvalidInputError("Sponsored operation source does not match the sponsorship window.");
  }
  const sponsored = input.sponsoredAccount;
  let prepared: PreparedOperation;
  if (op.kind === "createAccount") {
    if (op.destination !== sponsored) throw new InvalidInputError("Created account must be the sponsored account.");
    const startingBalance = parseStellarAmountString(op.startingBalance, { allowZero: true, label: "Starting balance" });
    prepared = { operation: Operation.createAccount({ destination: sponsored, startingBalance }) };
  } else {
    if (op.kind === "changeTrust" && op.limit !== undefined &&
        BigInt(parseStellarAmountString(op.limit, { allowZero: true, label: "Trust limit" }).replace(".", "")) === 0n) {
      throw new InvalidInputError("A sponsored trustline cannot be removed.");
    }
    if (op.kind === "manageData" && (op.valueBase64 === null || op.valueBase64 === undefined)) {
      throw new InvalidInputError("A sponsored data entry cannot be removed.");
    }
    if (op.kind === "setOptions" && (op.signer === undefined || op.signer.weight <= 0 ||
        Object.keys(op).some((key) => !["kind", "signer", "operationSource"].includes(key)))) {
      throw new InvalidInputError("Sponsored options must add a signer only.");
    }
    if ((op.kind === "manageSellOffer" || op.kind === "manageBuyOffer") && op.offerId !== "0") {
      throw new InvalidInputError("Sponsored offers must be newly created.");
    }
    if (op.kind === "manageSellOffer" || op.kind === "createPassiveSellOffer" || op.kind === "manageBuyOffer") {
      parseStellarAmountString(op.kind === "manageBuyOffer" ? op.buyAmount : op.amount, { allowZero: false, label: "Offer amount" });
    }
    if (!["changeTrust", "manageData", "setOptions", "createClaimableBalance",
      "manageBuyOffer", "manageSellOffer", "createPassiveSellOffer"].includes(op.kind)) {
      throw new InvalidInputError("Unsupported sponsored operation.");
    }
    prepared = prepareClassicOperation({ ...op, operationSource: sponsored }, 1, source).prepared;
  }
  const fee = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);
  const envelope = buildUnsignedEnvelope({ passphrase, sourceAccount: resolvedSource,
    operations: [Operation.beginSponsoringFutureReserves({ sponsoredId: sponsored }), prepared.operation,
      Operation.endSponsoringFutureReserves({ source: sponsored })],
    feeStroopsPerOperation: fee, timeoutSeconds, errorLabel: "sponsored reserves" });
  const operationTypes: ClassicOperationType[] = ["beginSponsoringFutureReserves", op.kind, "endSponsoringFutureReserves"];
  return { signed: false, submitted: false, network, networkPassphrase: passphrase, sourceAccount: source,
    operationCount: 3, operationTypes, operationSources: [null, op.kind === "createAccount" ? null : sponsored, sponsored],
    predictedClaimableBalanceIds: [null, op.kind === "createClaimableBalance" ? predictedBalanceIdHex(envelope.transaction, 1) : null, null],
    accountSequenceBefore: envelope.accountSequenceBefore, transactionSequence: envelope.transactionSequence,
    feeStroopsPerOperation: fee, totalFeeStroops: envelope.totalFeeStroops, timeoutSeconds, transactionXdr: envelope.transactionXdr };
}

type WithoutSignerWeight<T> = T extends unknown ? Omit<T, "weight"> : never;
export type SponsorshipSigner = WithoutSignerWeight<SetOptionsSignerInput>;

export type SponsorshipTarget =
  | { readonly type: "account"; readonly account: string }
  | { readonly type: "trustline"; readonly account: string; readonly asset: IssuedAssetRef }
  | { readonly type: "offer"; readonly seller: string; readonly offerId: string }
  | { readonly type: "data"; readonly account: string; readonly name: string }
  | { readonly type: "claimableBalance"; readonly balanceIdHex: string }
  | { readonly type: "liquidityPool"; readonly poolId: string }
  | { readonly type: "signer"; readonly account: string; readonly signer: SponsorshipSigner };

/** Build a revoke operation for an exact ledger target. The caller must verify its current sponsor.
 * https://developers.stellar.org/docs/build/guides/transactions/sponsored-reserves
 */
export async function buildRevokeSponsorshipTransaction(input: BaseTransactionBuildOptions & {
  readonly target: SponsorshipTarget;
  readonly allowPayments?: boolean;
}): Promise<UnsignedTransactionResult> {
  assertRuntimeObject(input, "Sponsorship input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  if (input.allowPayments !== true) throw new InvalidInputError("Sponsorship requires explicit payment authorization.");
  assertRuntimeObject(input.target, "A sponsorship target is required.");
  const target = input.target;
  let operation: xdr.Operation;
  let operationType: ClassicOperationType;
  switch (target.type) {
    case "account":
      assertValidPublicKey(target.account, "Sponsored account");
      operationType = "revokeAccountSponsorship";
      operation = Operation.revokeAccountSponsorship({ account: target.account });
      break;
    case "trustline":
      assertValidPublicKey(target.account, "Trustline account");
      operationType = "revokeTrustlineSponsorship";
      operation = Operation.revokeTrustlineSponsorship({ account: target.account, asset: toSdkAsset(target.asset) });
      break;
    case "offer":
      assertValidPublicKey(target.seller, "Offer seller");
      if (!/^[1-9][0-9]{0,18}$/.test(target.offerId) || BigInt(target.offerId) > MAX_INT64_STROOPS) {
        throw new InvalidInputError("Offer ID must be a positive int64.");
      }
      operationType = "revokeOfferSponsorship";
      operation = Operation.revokeOfferSponsorship({ seller: target.seller, offerId: target.offerId });
      break;
    case "data":
      assertValidPublicKey(target.account, "Data account");
      if (typeof target.name !== "string" || UTF8_ENCODER.encode(target.name).length > MAX_DATA_NAME_BYTES || target.name.length === 0) {
        throw new InvalidInputError("Data name must contain 1 to 64 UTF-8 bytes.");
      }
      operationType = "revokeDataSponsorship";
      operation = Operation.revokeDataSponsorship({ account: target.account, name: target.name });
      break;
    case "claimableBalance":
      if (!/^00000000[0-9a-f]{64}$/.test(target.balanceIdHex)) throw new InvalidInputError("Invalid claimable balance ID.");
      operationType = "revokeClaimableBalanceSponsorship";
      operation = Operation.revokeClaimableBalanceSponsorship({ balanceId: target.balanceIdHex });
      break;
    case "liquidityPool":
      if (!/^[0-9a-f]{64}$/.test(target.poolId)) throw new InvalidInputError("Invalid liquidity pool ID.");
      operationType = "revokeLiquidityPoolSponsorship";
      operation = Operation.revokeLiquidityPoolSponsorship({ liquidityPoolId: target.poolId });
      break;
    case "signer": {
      assertValidPublicKey(target.account, "Signer account");
      const key = buildSdkSignerOption({ ...target.signer, weight: 1 });
      if (key === undefined) throw new InvalidInputError("Invalid signer key.");
      operationType = "revokeSignerSponsorship";
      operation = Operation.revokeSignerSponsorship({ account: target.account, signer: key });
      break;
    }
    default: throw new InvalidInputError("Unsupported sponsorship target.");
  }
  const sourceAccount = await resolveSourceAccount(network, input.sourceAccount);
  return buildUnsignedSingleOpTransaction({ network, passphrase, sourceAccount, operationType, operation,
    feeStroops: parseFeeStroops(input.feeStroops), timeoutSeconds: parseTimeoutSeconds(input.timeoutSeconds) });
}

/**
 * Builds an unsigned Stellar Asset Contract (SAC) deployment transaction via
 * `Operation.createStellarAssetContract` and computes the deterministic `expectedSacId`
 * using {@link deriveSacId}. Does not deploy custom WASM, simulate, sign, or submit.
 *
 * @see https://developers.stellar.org/docs/tokens/stellar-asset-contract
 */
export async function buildDeploySacTransaction(
  input: BuildDeploySacTxInput,
): Promise<SacDeploymentTransactionResult> {
  assertRuntimeObject(input, "deploySac input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const feeStroops = parseFeeStroops(input.feeStroops);
  const timeoutSeconds = parseTimeoutSeconds(input.timeoutSeconds);
  const { sdkAsset, normalizedAsset } = toSdkClassicAsset(input.asset);
  const sacIdentity = deriveSacId({ network, asset: normalizedAsset });
  const operationSourceAccount = validateOptionalOperationSource(input.operationSource);
  const resolvedSource = await resolveSourceAccount(network, input.sourceAccount);

  const operation = Operation.createStellarAssetContract({
    asset: sdkAsset,
    ...(operationSourceAccount !== undefined ? { source: operationSourceAccount } : {}),
  });

  const baseTx = buildUnsignedSingleOpTransaction({
    network,
    passphrase,
    sourceAccount: resolvedSource,
    operationType: "createStellarAssetContract",
    operation,
    ...(operationSourceAccount !== undefined ? { operationSourceAccount } : {}),
    feeStroops,
    timeoutSeconds,
  });

  return {
    ...baseTx,
    operationType: "createStellarAssetContract",
    asset: normalizedAsset,
    expectedSacId: sacIdentity.contractId,
  };
}
