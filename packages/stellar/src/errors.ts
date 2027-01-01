const SECRET_SEED_PATTERN = /(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/g;
const BEARER_TOKEN_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const BASIC_AUTHORIZATION_PATTERN = /(\b(?:proxy-)?authorization[\t ]*:[\t ]*basic[\t ]+)(?:"[A-Za-z0-9._~+/-]+=*"|'[A-Za-z0-9._~+/-]+=*'|[A-Za-z0-9._~+/-]+=*)/gi;
const URL_CREDENTIALS_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)[^/\s?#]*@/gi;
const URL_QUERY_OR_HASH_PATTERN = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s?#]+)[?#][^\s]*/g;

const MAX_CAUSE_DEPTH = 5;

/**
 * Redacts Stellar secret-seed-shaped tokens (`S...`), Bearer tokens, URL
 * userinfo, and URL query strings/fragments from untrusted error text before
 * surfacing messages, stacks, or causes.
 */
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(SECRET_SEED_PATTERN, "[REDACTED_SECRET]")
    .replace(BEARER_TOKEN_PATTERN, "$1[REDACTED_TOKEN]")
    .replace(BASIC_AUTHORIZATION_PATTERN, "$1[REDACTED_TOKEN]")
    .replace(URL_CREDENTIALS_PATTERN, "$1[REDACTED_USER]@")
    .replace(URL_QUERY_OR_HASH_PATTERN, "$1");
}

function sanitizeScalarCode(code: unknown): string | number | undefined {
  if (typeof code === "number" && Number.isFinite(code)) {
    return code;
  }
  if (typeof code === "string" && code.length > 0 && code.length <= 64) {
    return sanitizeErrorMessage(code);
  }
  return undefined;
}

/**
 * Recursively sanitizes an unknown `ErrorOptions.cause` value so debugging
 * metadata (error name, sanitized message, sanitized stack frames, safe error
 * code, and bounded nested causes) is preserved without leaking secrets, URL
 * credentials, or raw HTTP client objects (`config`, `request`, `response`).
 */
export function sanitizeErrorCause(
  cause: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (cause === undefined || cause === null) {
    return cause;
  }
  if (depth >= MAX_CAUSE_DEPTH) {
    return "[TRUNCATED_CAUSE]";
  }
  if (typeof cause === "string") {
    return sanitizeErrorMessage(cause);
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
    const rawNestedCause = (cause as { cause?: unknown }).cause;
    const sanitizedNested =
      rawNestedCause !== undefined
        ? sanitizeErrorCause(rawNestedCause, depth + 1, seen)
        : undefined;
    const sanitized = new Error(
      sanitizeErrorMessage(cause.message),
      sanitizedNested !== undefined ? { cause: sanitizedNested } : undefined,
    );
    sanitized.name = sanitizeErrorMessage(cause.name);
    if (cause.stack !== undefined) {
      sanitized.stack = sanitizeErrorMessage(cause.stack);
    }
    const rawCode = (cause as { code?: unknown }).code;
    const safeCode = sanitizeScalarCode(rawCode);
    if (safeCode !== undefined) {
      (sanitized as Error & { code?: string | number }).code = safeCode;
    }
    return sanitized;
  }

  const record = cause as Record<string, unknown>;
  if (typeof record["message"] === "string") {
    const nested =
      record["cause"] !== undefined
        ? sanitizeErrorCause(record["cause"], depth + 1, seen)
        : undefined;
    const sanitized = new Error(
      sanitizeErrorMessage(record["message"]),
      nested !== undefined ? { cause: nested } : undefined,
    );
    if (typeof record["name"] === "string") {
      sanitized.name = sanitizeErrorMessage(record["name"]);
    }
    const safeCode = sanitizeScalarCode(record["code"]);
    if (safeCode !== undefined) {
      (sanitized as Error & { code?: string | number }).code = safeCode;
    }
    return sanitized;
  }

  return "[REDACTED_OBJECT_CAUSE]";
}

function buildSanitizedErrorOptions(options?: ErrorOptions): ErrorOptions | undefined {
  if (options === undefined || !("cause" in options) || options.cause === undefined) {
    return undefined;
  }
  return { cause: sanitizeErrorCause(options.cause) };
}

/**
 * Base error class for all errors emitted by `@reseed-labs/stellar`.
 */
export class StellarBoundaryError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(sanitizeErrorMessage(message), buildSanitizedErrorOptions(options));
    this.name = new.target.name;
    this.code = code;
  }
}

/**
 * Thrown whenever a mainnet passphrase, mainnet network ID, or mainnet-like
 * endpoint is supplied.
 */
export class MainnetRefusedError extends StellarBoundaryError {
  constructor(message = "Mainnet is explicitly refused by Reseed governance (AGENTS.md).") {
    super("MAINNET_REFUSED", message);
  }
}

/**
 * Thrown when a requested network is outside `quickstart`, `testnet`, and `futurenet`.
 */
export class UnsupportedNetworkError extends StellarBoundaryError {
  constructor(network: string) {
    super(
      "UNSUPPORTED_NETWORK",
      `Unsupported network "${network}". Only quickstart, testnet, and futurenet are permitted.`,
    );
  }
}

/**
 * Thrown when an RPC endpoint reports a network passphrase that disagrees with
 * the configured target network.
 */
export class NetworkMismatchError extends StellarBoundaryError {
  readonly expectedNetwork: string;

  constructor(expectedNetwork: string, message: string) {
    super("NETWORK_MISMATCH", message);
    this.expectedNetwork = expectedNetwork;
  }
}

/**
 * Thrown when a configured RPC URL violates protocol, Horizon-ban, or credential
 * hygiene constraints.
 */
export class InvalidRpcUrlError extends StellarBoundaryError {
  constructor(message: string) {
    super("INVALID_RPC_URL", message);
  }
}

/**
 * Thrown when an invalid Stellar public key or XDR payload is supplied to `@reseed-labs/stellar`.
 */
export class InvalidInputError extends StellarBoundaryError {
  constructor(message: string) {
    super("INVALID_INPUT", message);
  }
}

/**
 * Thrown when decoding a Stellar `LedgerKey` or `LedgerEntryData` variant outside
 * the approved Phase 1 MVP scope (e.g. offers, liquidity pools, claimable balances).
 */
export class UnsupportedLedgerEntryError extends StellarBoundaryError {
  readonly entryType: string;

  constructor(entryType: string) {
    super(
      "UNSUPPORTED_LEDGER_ENTRY",
      `Unsupported ledger entry type "${entryType}" for Phase 1 MVP.`,
    );
    this.entryType = entryType;
  }
}

/**
 * Thrown when a Stellar RPC call fails or returns an invalid response.
 */
export class RpcRequestError extends StellarBoundaryError {
  readonly operation: string;

  constructor(operation: string, message: string, options?: ErrorOptions) {
    super("RPC_REQUEST_FAILED", `Stellar RPC ${operation} failed: ${message}`, options);
    this.operation = operation;
  }
}

export interface FriendbotErrorDetails {
  readonly statusCode?: number;
  readonly attempts: number;
  readonly retryable?: boolean;
}

/**
 * Thrown when a Friendbot funding request fails, times out, exhausts
 * Quickstart warmup retries, or returns an unexpected response.
 */
export class FriendbotRequestError extends StellarBoundaryError {
  readonly statusCode?: number;
  readonly attempts: number;
  readonly retryable: boolean;

  constructor(message: string, details: FriendbotErrorDetails, options?: ErrorOptions) {
    super("FRIENDBOT_REQUEST_FAILED", message, options);
    if (details.statusCode !== undefined) {
      this.statusCode = details.statusCode;
    }
    this.attempts = details.attempts;
    this.retryable = details.retryable ?? false;
  }
}

/**
 * Thrown when RPC source-account loading finds that the requested account does
 * not exist on the target network ledger.
 */
export class SourceAccountNotFoundError extends StellarBoundaryError {
  readonly network: string;

  constructor(network: string) {
    super(
      "SOURCE_ACCOUNT_NOT_FOUND",
      `Source account does not exist on ledger for network "${network}".`,
    );
    this.network = network;
  }
}

/**
 * Thrown when a transaction requires a signature from an `external` account
 * that holds no in-memory derived secret in Phase 2 (ADR-0006 D2).
 */
export class ExternalSignerUnsupportedError extends StellarBoundaryError {
  readonly publicKey: string;
  readonly alias?: string;

  constructor(publicKey: string, alias?: string) {
    const label = alias !== undefined ? `account "${alias}" (${publicKey})` : `account ${publicKey}`;
    super(
      "EXTERNAL_SIGNER_UNSUPPORTED",
      `External account signing is not supported in Phase 2 (ADR-0006 D2): cannot sign in memory for ${label}.`,
    );
    this.publicKey = publicKey;
    if (alias !== undefined) {
      this.alias = alias;
    }
  }
}

/**
 * Thrown when a transaction containing one or more `payment` operations is passed
 * to signing or RPC submission without explicit `allowPayments: true` opt-in (ADR-0007 D3).
 */
export class PaymentOptInRequiredError extends StellarBoundaryError {
  constructor(operationName: "sign" | "submit") {
    super(
      "PAYMENT_OPT_IN_REQUIRED",
      `Refused to ${operationName} transaction containing payment operations without explicit allowPayments: true opt-in (ADR-0007 D3).`,
    );
  }
}
