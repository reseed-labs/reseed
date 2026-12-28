import { Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { requiresValueMovementOptIn } from "./transactions.js";
import { withDerivedEd25519KeypairInternal } from "./derivation.js";
import {
  ExternalSignerUnsupportedError,
  InvalidInputError,
  PaymentOptInRequiredError,
  StellarBoundaryError,
  UnsupportedNetworkError,
  sanitizeErrorMessage,
} from "./errors.js";
import {
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  type SupportedNetwork,
} from "./networks.js";
import {
  assertCanonicalBase64,
  assertRuntimeObject,
  assertValidPublicKey,
} from "./xdr.js";

/** Default interval between `getTransaction` polling attempts in milliseconds. */
export const DEFAULT_TX_POLL_INTERVAL_MS = 1_000;

/** Hard upper bound on polling interval in milliseconds. */
export const MAX_TX_POLL_INTERVAL_MS = 30_000;

/** Default maximum number of `getTransaction` polling attempts per submission. */
export const DEFAULT_TX_POLL_MAX_ATTEMPTS = 30;

/** Hard upper bound on `getTransaction` polling attempts per submission. */
export const MAX_TX_POLL_ATTEMPTS = 120;

/** Default total wall-clock polling timeout in milliseconds. */
export const DEFAULT_TX_POLL_TIMEOUT_MS = 30_000;

/** Hard upper bound on total polling wall-clock timeout in milliseconds. */
export const MAX_TX_POLL_TIMEOUT_MS = 300_000;

/** Phase 2 ADR-0007 D3 rule: zero automatic `sendTransaction` retries. */
export const MAX_SEND_TRANSACTION_RETRIES = 0;

export const TX_HASH_HEX_PATTERN = /^[0-9a-f]{64}$/i;

export interface DerivedTransactionSignerInput {
  readonly kind: "derived";
  readonly alias: string;
  readonly rootSeed: string;
  /** Optional explicit network confirmation; when provided, MUST match transaction `network`. */
  readonly network?: SupportedNetwork;
}

export interface ExternalTransactionSignerInput {
  readonly kind: "external";
  readonly publicKey: string;
  readonly alias?: string;
}

export type TransactionSignerInput =
  | DerivedTransactionSignerInput
  | ExternalTransactionSignerInput;

export interface SignTransactionInput {
  readonly network: SupportedNetwork;
  /** Base64-encoded classic `TransactionEnvelope` XDR string. */
  readonly transactionXdr: string;
  /** Non-empty signer list (`"external"` signers fail fast before signing). */
  readonly signers: readonly TransactionSignerInput[];
  /** Explicit opt-in required per ADR-0007 D3 when decoded operations include a payment or offer. */
  readonly allowPayments?: boolean;
}

/**
 * Plain, SDK-free DTO returned by {@link signTransactionInMemory}.
 *
 * IMPORTANT: Signing proves only that `signerPublicKeys` signed locally in memory;
 * current on-ledger signers and thresholds are authoritative on submission
 * (`authorizationVerified: false`).
 */
export interface SignedTransactionResult {
  readonly signed: true;
  readonly submitted: false;
  readonly authorizationVerified: false;
  readonly network: SupportedNetwork;
  readonly networkPassphrase: string;
  readonly txHash: string;
  readonly sourceAccount: string;
  readonly transactionSequence: string;
  readonly operationCount: number;
  readonly operationTypes: readonly string[];
  /** Deduplicated `G...` public keys that signed this transaction envelope in memory. */
  readonly signerPublicKeys: readonly string[];
  readonly signatureCount: number;
  /** Base64-encoded signed `TransactionEnvelope` XDR string. */
  readonly transactionXdr: string;
}

export type TransactionExecutionOutcome = "success" | "failed" | "pending" | "unknown";

export type RpcSendTransactionStatus = "PENDING" | "DUPLICATE" | "TRY_AGAIN_LATER" | "ERROR";

export type RpcGetTransactionStatus = "SUCCESS" | "FAILED" | "NOT_FOUND";

export interface SubmitSignedTransactionInput {
  /** Base64-encoded signed classic `TransactionEnvelope` XDR string. */
  readonly signedTransactionXdr: string;
  /**
   * Explicit opt-in required per ADR-0007 D3 when decoded operations include a payment or offer.
   * Independently enforced before `sendTransaction` even when signed externally.
   */
  readonly allowPayments?: boolean;
}

export interface SubmitAndPollTransactionInput extends SubmitSignedTransactionInput {
  /** Polling interval between `getTransaction` calls in milliseconds (`0..30000`, default `1000`). */
  readonly pollIntervalMs?: number;
  /** Maximum `getTransaction` poll attempts (`1..120`, default `30`). */
  readonly maxPollAttempts?: number;
  /** Maximum total polling timeout in milliseconds (`1..300000`, default `30000`). */
  readonly timeoutMs?: number;
}

/**
 * Safe, SDK-free DTO describing the result of `sendTransaction` + optional bounded
 * `getTransaction` polling.
 */
export interface TransactionExecutionResult {
  readonly outcome: TransactionExecutionOutcome;
  /** True when terminal settlement is not confirmed (`pending` or `unknown`). */
  readonly ambiguous: boolean;
  /** Always true: callers must reconcile on-ledger state rather than blindly resubmitting. */
  readonly resubmissionProhibited: true;
  readonly network: SupportedNetwork;
  readonly txHash: string;
  readonly sourceAccount: string;
  readonly transactionSequence: string;
  readonly operationCount: number;
  readonly sendAttempts: 1;
  readonly pollAttempts: number;
  readonly sendStatus?: RpcSendTransactionStatus;
  readonly getStatus?: RpcGetTransactionStatus;
  readonly latestLedger?: number;
  readonly ledger?: number;
  readonly createdAt?: number;
  readonly applicationOrder?: number;
  readonly feeBump?: boolean;
  /** Base64 XDR `TransactionResult` when reliable failure/success XDR evidence is present. */
  readonly resultXdr?: string;
  /** Top-level `TransactionResultResult` switch name (e.g. `txSuccess`, `txBadSeq`, `txFailed`). */
  readonly resultCode?: string;
  /** Base64 XDR `TransactionEnvelope` when returned by terminal `getTransaction`. */
  readonly envelopeXdr?: string;
  readonly diagnostic: string;
}

/**
 * Safe, SDK-free DTO returned by single-call `getTransactionStatus(txHash)`.
 */
export interface TransactionObservationResult {
  readonly outcome: TransactionExecutionOutcome;
  readonly ambiguous: boolean;
  readonly network: SupportedNetwork;
  readonly txHash: string;
  readonly getStatus?: RpcGetTransactionStatus;
  readonly latestLedger?: number;
  readonly ledger?: number;
  readonly createdAt?: number;
  readonly applicationOrder?: number;
  readonly feeBump?: boolean;
  readonly resultXdr?: string;
  readonly resultCode?: string;
  readonly envelopeXdr?: string;
  readonly diagnostic: string;
}

export interface DecodedClassicEnvelopeInternal {
  readonly network: SupportedNetwork;
  readonly passphrase: string;
  readonly transaction: Transaction;
  readonly txHash: string;
  readonly hasPayment: boolean;
  readonly operationTypes: readonly string[];
}

export interface ValidatedPollOptionsInternal {
  readonly pollIntervalMs: number;
  readonly maxPollAttempts: number;
  readonly timeoutMs: number;
}

export function resolveValidatedNetworkPassphraseInternal(network: SupportedNetwork): {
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

function scrubCauseChain(
  cause: unknown,
  candidateSecrets: readonly string[],
  depth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (cause === undefined || cause === null) {
    return cause;
  }
  if (depth >= 5) {
    return "[TRUNCATED_CAUSE]";
  }
  if (typeof cause === "string") {
    return scrubSensitiveText(cause, candidateSecrets);
  }
  if (typeof cause === "number" || typeof cause === "boolean") {
    return cause;
  }
  if (typeof cause !== "object") {
    return "[REDACTED_CAUSE]";
  }
  if (seen.has(cause)) {
    return "[CYCLIC_CAUSE]";
  }
  seen.add(cause);

  if (cause instanceof Error) {
    const rawNested = (cause as { cause?: unknown }).cause;
    const scrubbedNested =
      rawNested !== undefined
        ? scrubCauseChain(rawNested, candidateSecrets, depth + 1, seen)
        : undefined;
    const scrubbed = new Error(
      scrubSensitiveText(cause.message, candidateSecrets),
      scrubbedNested !== undefined ? { cause: scrubbedNested } : undefined,
    );
    scrubbed.name = scrubSensitiveText(cause.name, candidateSecrets);
    if (cause.stack !== undefined) {
      scrubbed.stack = scrubSensitiveText(cause.stack, candidateSecrets);
    }
    return scrubbed;
  }

  return "[REDACTED_OBJECT_CAUSE]";
}

function scrubStellarBoundaryErrorInPlace(
  error: StellarBoundaryError,
  candidateSecrets: readonly string[],
): StellarBoundaryError {
  const scrubbedMessage = scrubSensitiveText(error.message, candidateSecrets);
  if (scrubbedMessage !== error.message) {
    Object.defineProperty(error, "message", {
      value: scrubbedMessage,
      configurable: true,
      writable: true,
    });
  }
  if (error.stack !== undefined) {
    const scrubbedStack = scrubSensitiveText(error.stack, candidateSecrets);
    if (scrubbedStack !== error.stack) {
      Object.defineProperty(error, "stack", {
        value: scrubbedStack,
        configurable: true,
        writable: true,
      });
    }
  }
  if (error instanceof ExternalSignerUnsupportedError && error.alias !== undefined) {
    const scrubbedAlias = scrubSensitiveText(error.alias, candidateSecrets);
    if (scrubbedAlias !== error.alias) {
      Object.defineProperty(error, "alias", {
        value: scrubbedAlias,
        configurable: true,
        writable: true,
      });
    }
  }
  const rawCause = (error as { cause?: unknown }).cause;
  if (rawCause !== undefined) {
    Object.defineProperty(error, "cause", {
      value: scrubCauseChain(rawCause, candidateSecrets),
      configurable: true,
      writable: true,
    });
  }
  return error;
}
/**
 * Scrubs any explicitly supplied root seed values alongside default pattern
 * redaction so test/root seeds never appear in surfaced errors.
 */
export function scrubSensitiveText(text: string, secretValues: readonly string[] = []): string {
  let scrubbed = sanitizeErrorMessage(text);
  for (const secret of secretValues) {
    if (secret.length > 0) {
      scrubbed = scrubbed.split(secret).join("[REDACTED_SECRET]");
    }
  }
  return scrubbed;
}

function validateAllowPaymentsFlag(allowPayments: boolean | undefined): void {
  if (allowPayments !== undefined && typeof allowPayments !== "boolean") {
    throw new InvalidInputError("allowPayments must be a boolean when provided.");
  }
}

export function decodeClassicTransactionEnvelopeInternal(params: {
  network: SupportedNetwork;
  envelopeBase64: string;
  label: string;
  requireSigned: boolean;
  allowPayments: boolean | undefined;
  operationContext: "sign" | "submit";
}): DecodedClassicEnvelopeInternal {
  const { network, passphrase } = resolveValidatedNetworkPassphraseInternal(params.network);
  validateAllowPaymentsFlag(params.allowPayments);

  const canonicalXdr = assertCanonicalBase64(params.envelopeBase64, params.label);

  let decoded: ReturnType<typeof TransactionBuilder.fromXdr>;
  try {
    decoded = TransactionBuilder.fromXdr(canonicalXdr, passphrase);
  } catch (error) {
    const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
    throw new InvalidInputError(`Invalid ${params.label} transaction XDR: ${detail}`);
  }

  if (!(decoded instanceof Transaction)) {
    throw new InvalidInputError(
      `Unsupported transaction envelope type for ${params.label}: only classic Transaction envelopes are supported in Phase 2.`,
    );
  }

  if (decoded.operations.length === 0) {
    throw new InvalidInputError(
      `Invalid ${params.label}: transaction envelope must contain at least one operation.`,
    );
  }

  if (params.requireSigned && decoded.signatures.length === 0) {
    throw new InvalidInputError(
      `Refused to submit unsigned transaction: ${params.label} contains zero signatures.`,
    );
  }

  const operationTypes = decoded.operations.map((op) => op.type);
  const hasPayment = operationTypes.some(requiresValueMovementOptIn);
  if (hasPayment && params.allowPayments !== true) {
    throw new PaymentOptInRequiredError(params.operationContext);
  }

  const txHash = Buffer.from(decoded.hash()).toString("hex");
  return {
    network,
    passphrase,
    transaction: decoded,
    txHash,
    hasPayment,
    operationTypes,
  };
}

export function validatePollOptionsInternal(
  input: Pick<SubmitAndPollTransactionInput, "pollIntervalMs" | "maxPollAttempts" | "timeoutMs">,
): ValidatedPollOptionsInternal {
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_TX_POLL_INTERVAL_MS;
  const maxPollAttempts = input.maxPollAttempts ?? DEFAULT_TX_POLL_MAX_ATTEMPTS;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TX_POLL_TIMEOUT_MS;

  if (
    typeof pollIntervalMs !== "number" ||
    !Number.isInteger(pollIntervalMs) ||
    pollIntervalMs < 0 ||
    pollIntervalMs > MAX_TX_POLL_INTERVAL_MS
  ) {
    throw new InvalidInputError(
      `pollIntervalMs must be an integer between 0 and ${String(MAX_TX_POLL_INTERVAL_MS)}.`,
    );
  }
  if (
    typeof maxPollAttempts !== "number" ||
    !Number.isInteger(maxPollAttempts) ||
    maxPollAttempts < 1 ||
    maxPollAttempts > MAX_TX_POLL_ATTEMPTS
  ) {
    throw new InvalidInputError(
      `maxPollAttempts must be an integer between 1 and ${String(MAX_TX_POLL_ATTEMPTS)}.`,
    );
  }
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TX_POLL_TIMEOUT_MS
  ) {
    throw new InvalidInputError(
      `timeoutMs must be an integer between 1 and ${String(MAX_TX_POLL_TIMEOUT_MS)}.`,
    );
  }

  return { pollIntervalMs, maxPollAttempts, timeoutMs };
}

export function normalizeAndValidateTxHashInternal(txHash: string): string {
  if (typeof txHash !== "string" || !TX_HASH_HEX_PATTERN.test(txHash)) {
    throw new InvalidInputError(
      "Transaction hash must be a 64-character hexadecimal SHA-256 hash string.",
    );
  }
  return txHash.toLowerCase();
}

export function extractTransactionResultEvidenceInternal(
  result: unknown,
): { readonly resultXdr: string; readonly resultCode: string } | null {
  if (result === undefined || result === null || typeof result !== "object") {
    return null;
  }
  const candidate = result as {
    toXdr?: (format: "base64") => unknown;
    result?: { type?: unknown };
  };
  if (typeof candidate.toXdr !== "function") {
    return null;
  }
  try {
    const resultXdr = candidate.toXdr("base64");
    const resultCode = typeof candidate.result?.type === "string" ? candidate.result.type : "";
    if (typeof resultXdr !== "string" || resultXdr.length === 0 || resultCode.length === 0) {
      return null;
    }
    return { resultXdr, resultCode };
  } catch {
    return null;
  }
}

/**
 * Identifies Stellar's exact ChangeTrust reserve failure in a classic result.
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#change-trust
 */
export function isChangeTrustLowReserveResult(resultXdr: string): boolean {
  try {
    const result = xdr.TransactionResult.fromXdr(resultXdr, "base64").result;
    return result.type === "txFailed" && result.results.some((operation) =>
      operation.type === "opInner" && operation.value.type === "changeTrust" &&
      operation.value.value.type === "changeTrustLowReserve");
  } catch {
    return false;
  }
}

export function extractEnvelopeBase64Internal(envelope: unknown): string | undefined {
  if (envelope === undefined || envelope === null || typeof envelope !== "object") {
    return undefined;
  }
  const candidate = envelope as { toXdr?: (format: "base64") => unknown };
  if (typeof candidate.toXdr !== "function") {
    return undefined;
  }
  try {
    const encoded = candidate.toXdr("base64");
    return typeof encoded === "string" && encoded.length > 0 ? encoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Signs a classic Stellar `TransactionEnvelope` strictly in memory inside
 * `packages/stellar` using `reseed-kdf-v1` derived keys.
 *
 * Security & correctness invariants:
 * - Refuses mainnet and unsupported networks before key derivation or decoding.
 * - Requires `allowPayments: true` for payments, offers, path payments and clawbacks.
 * - Rejects `"external"` signers with {@link ExternalSignerUnsupportedError} (ADR-0006 D2).
 * - Zeroes mutable `ikm` and `derivedBytes` buffers via `.fill(0)` (best-effort only
 *   under JavaScript/V8 string & GC semantics; never claims full process memory erasure).
 * - Returns `authorizationVerified: false` and lists exact `signerPublicKeys` that signed;
 *   on-ledger threshold/signer sufficiency is validated by Stellar on submission.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-and-multisig
 */
export function signTransactionInMemory(input: SignTransactionInput): SignedTransactionResult {
  assertRuntimeObject(input, "Sign transaction input must be a non-null object.");

  const candidateSecrets: string[] = [];
  if (Array.isArray(input.signers)) {
    for (const rawSigner of input.signers) {
      if (
        typeof rawSigner === "object" &&
        rawSigner !== null &&
        "rootSeed" in rawSigner &&
        typeof (rawSigner as { rootSeed?: unknown }).rootSeed === "string"
      ) {
        candidateSecrets.push((rawSigner as { rootSeed: string }).rootSeed);
      }
    }
  }

  try {
    const decoded = decodeClassicTransactionEnvelopeInternal({
      network: input.network,
      envelopeBase64: input.transactionXdr,
      label: "transactionXdr",
      requireSigned: false,
      allowPayments: input.allowPayments,
      operationContext: "sign",
    });

    if (!Array.isArray(input.signers) || input.signers.length === 0) {
      throw new InvalidInputError("signTransactionInMemory requires at least one signer entry.");
    }
    const signers: readonly TransactionSignerInput[] = input.signers;

    const derivedSigners: DerivedTransactionSignerInput[] = [];
    for (const [index, signer] of signers.entries()) {
      assertRuntimeObject(signer, `Signer at index ${String(index)} must be a non-null object.`);
      switch (signer.kind) {
        case "external": {
          assertValidPublicKey(signer.publicKey, `External signer publicKey at index ${String(index)}`);
          if (signer.alias !== undefined && typeof signer.alias !== "string") {
            throw new InvalidInputError(`External signer alias at index ${String(index)} must be a string.`);
          }
          throw new ExternalSignerUnsupportedError(signer.publicKey, signer.alias);
        }
        case "derived": {
          if (signer.network !== undefined) {
            const signerNet = resolveValidatedNetworkPassphraseInternal(signer.network);
            if (signerNet.network !== decoded.network) {
              throw new InvalidInputError(
                `Derived signer network "${signerNet.network}" does not match transaction network "${decoded.network}".`,
              );
            }
          }
          derivedSigners.push(signer);
          break;
        }
        default:
          throw new InvalidInputError(
            `Signer at index ${String(index)} must have kind "derived" or "external".`,
          );
      }
    }

    const signedPublicKeys: string[] = [];
    const seenPublicKeys = new Set<string>();

    for (const signer of derivedSigners) {
      withDerivedEd25519KeypairInternal(
        {
          network: decoded.network,
          alias: signer.alias,
          rootSeed: signer.rootSeed,
        },
        (keypair, identity) => {
          if (!seenPublicKeys.has(identity.publicKey)) {
            seenPublicKeys.add(identity.publicKey);
            signedPublicKeys.push(identity.publicKey);
            decoded.transaction.sign(keypair);
          }
        },
      );
    }

    return {
      signed: true,
      submitted: false,
      authorizationVerified: false,
      network: decoded.network,
      networkPassphrase: decoded.passphrase,
      txHash: decoded.txHash,
      sourceAccount: decoded.transaction.source,
      transactionSequence: decoded.transaction.sequence,
      operationCount: decoded.operationTypes.length,
      operationTypes: decoded.operationTypes,
      signerPublicKeys: signedPublicKeys,
      signatureCount: decoded.transaction.signatures.length,
      transactionXdr: decoded.transaction.toXdr(),
    };
  } catch (error) {
    if (error instanceof StellarBoundaryError) {
      throw scrubStellarBoundaryErrorInPlace(error, candidateSecrets);
    }
    const rawDetail = error instanceof Error ? error.message : String(error);
    const wrapped = new InvalidInputError(
      `Failed to sign transaction in memory: ${scrubSensitiveText(rawDetail, candidateSecrets)}`,
    );
    if (wrapped.stack !== undefined) {
      wrapped.stack = scrubSensitiveText(wrapped.stack, candidateSecrets);
    }
    throw wrapped;
  }
}
