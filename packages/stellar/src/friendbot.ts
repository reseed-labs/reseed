import { FriendbotRequestError, InvalidInputError, MainnetRefusedError, UnsupportedNetworkError } from "./errors.js";
import {
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  redactUrl,
  type SupportedNetwork,
} from "./networks.js";
import type { RpcNetworkInfo } from "./rpc-client.js";
import { assertRuntimeObject, assertValidPublicKey } from "./xdr.js";

/**
 * Default Friendbot faucet endpoints documented for supported non-mainnet Stellar networks.
 *
 * - Quickstart (`--standalone` / Docker): `http://localhost:8000/friendbot`
 * - Testnet: `https://friendbot.stellar.org/`
 * - Futurenet: `https://friendbot-futurenet.stellar.org/`
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/networks#friendbot
 * @see https://developers.stellar.org/docs/tools/developer-tools/quickstart
 */
export const DEFAULT_FRIENDBOT_URLS: Readonly<Record<SupportedNetwork, string>> = {
  quickstart: "http://localhost:8000/friendbot",
  testnet: "https://friendbot.stellar.org/",
  futurenet: "https://friendbot-futurenet.stellar.org/",
};

/** Default HTTP timeout per Friendbot request attempt in milliseconds. */
export const DEFAULT_FRIENDBOT_TIMEOUT_MS = 10_000;

/** Maximum permitted Friendbot request timeout in milliseconds (matches 32-bit timer max). */
export const MAX_FRIENDBOT_TIMEOUT_MS = 2_147_483_647;

/** Default number of bounded warmup retries for Quickstart HTTP 502/503 responses. */
export const DEFAULT_QUICKSTART_FRIENDBOT_MAX_RETRIES = 5;

/** Hard upper bound on retries so Friendbot funding can never loop indefinitely. */
export const MAX_FRIENDBOT_RETRIES = 10;

/** Default initial exponential backoff delay in milliseconds for Quickstart warmup retries. */
export const DEFAULT_FRIENDBOT_BASE_DELAY_MS = 500;

/** Default capped exponential backoff delay in milliseconds per retry step. */
export const DEFAULT_FRIENDBOT_MAX_DELAY_MS = 4_000;

/** Hard upper bound on per-retry backoff delay in milliseconds. */
export const MAX_FRIENDBOT_DELAY_MS = 30_000;

const QUICKSTART_RETRYABLE_STATUS_CODES = new Set([502, 503]);
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const TX_HASH_HEX_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * Minimal structural dependency on an RPC network metadata source (e.g. `StellarRpcClient`),
 * allowing `FriendbotClient` to prefer the `friendbotUrl` reported by RPC `getNetwork()`.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getNetwork
 */
export interface FriendbotNetworkProvider {
  getNetwork(): Promise<RpcNetworkInfo>;
}

export interface FriendbotClientOptions {
  /** Explicit Friendbot base URL override (validated against network & governance rules). */
  readonly friendbotUrl?: string;
  /**
   * Optional RPC provider (e.g. `StellarRpcClient`) queried via `getNetwork()`
   * to prefer the node-advertised `friendbotUrl`.
   */
  readonly rpcClient?: FriendbotNetworkProvider;
  /**
   * Whether to fall back to {@link DEFAULT_FRIENDBOT_URLS} if `rpcClient.getNetwork()`
   * omits `friendbotUrl`. Defaults to `true`.
   */
  readonly allowDefaultFallback?: boolean;
  /** Per-attempt HTTP request timeout in whole milliseconds (`1..2147483647`). */
  readonly timeoutMs?: number;
  /**
   * Maximum retry count on documented Quickstart warmup status codes (`502`, `503`).
   * Defaults to `5` on `quickstart` and `0` on `testnet` / `futurenet`.
   * Bounded to `0..10`.
   */
  readonly maxRetries?: number;
  /** Initial retry delay in milliseconds (`0..30000`, default `500`). */
  readonly baseDelayMs?: number;
  /** Maximum capped retry delay in milliseconds (`>= baseDelayMs`, `0..30000`, default `4000`). */
  readonly maxDelayMs?: number;
}

/**
 * Safe domain DTO returned after Friendbot accepts an account-funding request.
 *
 * IMPORTANT: An HTTP 200 response from Friendbot confirms that the faucet accepted
 * and submitted its funding transaction, NOT that the account is already observed
 * usable on the ledger. Callers must still verify on-ledger account state via
 * Stellar RPC (`getAccountEntry`) when readiness guarantees are required.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/networks#friendbot
 */
export interface FriendbotFundingResult {
  readonly status: "funded";
  readonly network: SupportedNetwork;
  readonly accountId: string;
  /** Redacted base Friendbot endpoint URL (userinfo, query params, and fragments stripped). */
  readonly endpointUrl: string;
  /** Total HTTP attempts performed (`1` when initial attempt succeeded). */
  readonly attempts: number;
  /** Hex-encoded Stellar transaction hash if returned by Friendbot JSON response. */
  readonly transactionHash?: string;
  /** Ledger sequence in which Friendbot recorded the transaction, if returned. */
  readonly ledger?: number;
  /** `successful` flag from Friendbot JSON response, if present. */
  readonly successful?: boolean;
  /** Always `false`: HTTP Friendbot response alone does not prove ledger usability. */
  readonly accountVerifiedOnLedger: false;
}

/**
 * Internal HTTP response interface kept out of `@reseed-labs/stellar`'s public barrel
 * so `fetch` / `Response` implementation types never leak across workspace boundaries.
 */
export interface FriendbotHttpResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly redirected?: boolean;
  json(): Promise<unknown>;
}

/**
 * Internal dependency-injection transport hooks for deterministic Friendbot unit tests.
 */
export interface FriendbotTransportAdapter {
  readonly fetch?: (
    url: string,
    init: {
      readonly method: "GET";
      readonly redirect: "error";
      readonly signal: AbortSignal;
    },
  ) => Promise<FriendbotHttpResponse>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly scheduleTimeout?: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
}

const INTERNAL_TRANSPORT_SYMBOL = Symbol("reseed.stellar.friendbotTransport");

interface InternalFriendbotOptions extends FriendbotClientOptions {
  readonly [INTERNAL_TRANSPORT_SYMBOL]?: FriendbotTransportAdapter;
}

function validateIntegerInRange(
  value: number,
  min: number,
  max: number,
  label: string,
): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new InvalidInputError(
      `${label} must be an integer between ${String(min)} and ${String(max)}.`,
    );
  }
  return value;
}

/**
 * Validates and normalizes a Friendbot base URL for a supported network:
 * - Refuses empty/malformed URLs, embedded credentials, query/hash secrets,
 *   Horizon hosts (`AGENTS.md`), and mainnet-like hostnames.
 * - Requires HTTPS for `testnet`/`futurenet`, allowing HTTP only on loopback `quickstart`.
 */
export function validateFriendbotUrl(network: SupportedNetwork, rawUrl: string): string {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new InvalidInputError(`Missing or empty Friendbot URL for network "${network}".`);
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidInputError(
      `Invalid Friendbot URL "${redactUrl(trimmed)}" for network "${network}".`,
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new InvalidInputError(
      `Friendbot URL for "${network}" must not embed credentials in userinfo.`,
    );
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new InvalidInputError(
      `Friendbot URL "${redactUrl(trimmed)}" must not contain query parameters or hash fragments.`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host.includes("horizon")) {
    throw new InvalidInputError(
      `Horizon endpoints are forbidden by AGENTS.md ("${redactUrl(trimmed)}").`,
    );
  }
  if (host.includes("mainnet") || host.includes("pubnet")) {
    throw new MainnetRefusedError(
      `Mainnet-like Friendbot URL "${redactUrl(trimmed)}" is refused by Reseed.`,
    );
  }

  if (parsed.protocol === "http:") {
    if (network !== "quickstart" || !LOOPBACK_HOSTNAMES.has(host)) {
      throw new InvalidInputError(
        `Insecure HTTP Friendbot URL "${redactUrl(trimmed)}" is only permitted for loopback quickstart.`,
      );
    }
  } else if (parsed.protocol !== "https:") {
    throw new InvalidInputError(
      `Unsupported URL scheme "${parsed.protocol}" for Friendbot URL "${redactUrl(trimmed)}".`,
    );
  }

  return redactUrl(parsed.toString());
}

/**
 * Computes the deterministic exponential backoff delay in milliseconds for a given
 * zero-based retry attempt index (`retryIndex = 0` after the initial attempt fails).
 *
 * Rejects non-integer/negative `retryIndex`, non-integer/negative/non-finite delays,
 * delays exceeding {@link MAX_FRIENDBOT_DELAY_MS}, or `maxDelayMs < baseDelayMs`.
 */
export function computeBackoffDelayMs(
  retryIndex: number,
  baseDelayMs: number,
  maxDelayMs: number,
): number {
  if (!Number.isSafeInteger(retryIndex) || retryIndex < 0) {
    throw new InvalidInputError("Friendbot retryIndex must be a non-negative integer.");
  }
  const validBase = validateIntegerInRange(
    baseDelayMs,
    0,
    MAX_FRIENDBOT_DELAY_MS,
    "Friendbot baseDelayMs",
  );
  const validMax = validateIntegerInRange(
    maxDelayMs,
    0,
    MAX_FRIENDBOT_DELAY_MS,
    "Friendbot maxDelayMs",
  );
  if (validMax < validBase) {
    throw new InvalidInputError(
      "Friendbot maxDelayMs must be greater than or equal to baseDelayMs.",
    );
  }
  if (validBase === 0 || validMax === 0) {
    return 0;
  }
  // MAX_FRIENDBOT_DELAY_MS is 30_000 (< 2^15), so for validBase >= 1 any retryIndex >= 31
  // strictly saturates at validMax without floating-point overflow (2^1024 = Infinity).
  if (retryIndex >= 31) {
    return validMax;
  }
  return Math.min(validMax, validBase * 2 ** retryIndex);
}

function buildFundingRequestUrl(baseEndpointUrl: string, accountId: string): string {
  const url = new URL(baseEndpointUrl);
  url.searchParams.set("addr", accountId);
  return url.toString();
}

function parseFriendbotJsonPayload(
  payload: unknown,
  endpointUrl: string,
  attempts: number,
): { transactionHash?: string; ledger?: number; successful?: boolean } {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new FriendbotRequestError(
      `Friendbot endpoint "${endpointUrl}" returned an unexpected JSON response shape.`,
      { statusCode: 200, attempts },
    );
  }

  const record = payload as Record<string, unknown>;
  const successful = record["successful"];
  if (typeof successful === "boolean" && !successful) {
    throw new FriendbotRequestError(
      `Friendbot funding transaction reported unsuccessful on "${endpointUrl}".`,
      { statusCode: 200, attempts },
    );
  }

  const rawHash = record["hash"];
  const transactionHash =
    typeof rawHash === "string" && TX_HASH_HEX_PATTERN.test(rawHash)
      ? rawHash.toLowerCase()
      : undefined;

  const rawLedger = record["ledger"];
  const ledger =
    typeof rawLedger === "number" && Number.isInteger(rawLedger) && rawLedger >= 0
      ? rawLedger
      : undefined;

  return {
    ...(transactionHash !== undefined ? { transactionHash } : {}),
    ...(ledger !== undefined ? { ledger } : {}),
    ...(typeof successful === "boolean" ? { successful } : {}),
  };
}

function scrubAccountAndQueryText(text: string, accountId: string): string {
  return text
    .replaceAll(accountId, "[REDACTED_ACCOUNT]")
    .replace(/[?&][A-Za-z0-9_.-]+=[^\s&]*/g, "");
}

function scrubTransportError(
  error: unknown,
  accountId: string,
  depth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (depth >= 5 || error === null || error === undefined) {
    return error;
  }
  if (typeof error === "string") {
    return scrubAccountAndQueryText(error, accountId);
  }
  if (typeof error !== "object") {
    return error;
  }
  if (seen.has(error)) {
    return "[CYCLIC_CAUSE]";
  }
  seen.add(error);

  if (error instanceof Error) {
    const scrubbed = new Error(scrubAccountAndQueryText(error.message, accountId));
    scrubbed.name = error.name;
    if (error.stack !== undefined) {
      scrubbed.stack = scrubAccountAndQueryText(error.stack, accountId);
    }
    const rawCode = (error as { code?: unknown }).code;
    if (typeof rawCode === "string" || typeof rawCode === "number") {
      (scrubbed as Error & { code?: string | number }).code = rawCode;
    }
    if ("cause" in error && error.cause !== undefined) {
      scrubbed.cause = scrubTransportError(error.cause, accountId, depth + 1, seen);
    }
    return scrubbed;
  }
  return error;
}

function isRedirectError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.message.toLowerCase().includes("redirect");
  }
  return false;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === "AbortError" || error.name === "TimeoutError";
  }
  return false;
}

/**
 * Bounded, secret-sanitizing Stellar Friendbot client for `quickstart`,
 * `testnet`, and `futurenet` only.
 *
 * Resolution strategy:
 * 1. Explicit `options.friendbotUrl` if supplied (validated strictly).
 * 2. RPC `getNetwork().friendbotUrl` via `options.rpcClient` when present
 *    (verifying passphrase and mainnet guardrails via the RPC client).
 * 3. Documented network default (`DEFAULT_FRIENDBOT_URLS[network]`) unless
 *    `options.allowDefaultFallback === false`.
 *
 * Retry policy:
 * - Only `quickstart` HTTP `502` and `503` responses (documented Docker Quickstart
 *   container warmup failures) retry, using deterministic capped exponential backoff
 *   up to `maxRetries` (default `5`, max `10`).
 * - Unrelated HTTP statuses (e.g. `400`, `404`, `429`, `500`, `504`), timeouts, and
 *   network failures never retry unless explicitly supported by official documentation.
 *
 * @see https://developers.stellar.org/docs/learn/fundamentals/networks#friendbot
 * @see https://developers.stellar.org/docs/tools/developer-tools/quickstart
 */
export class FriendbotClient {
  readonly network: SupportedNetwork;
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly timeoutMs: number;
  readonly #explicitFriendbotUrl?: string;
  readonly #rpcClient?: FriendbotNetworkProvider;
  readonly #allowDefaultFallback: boolean;
  readonly #fetchFn: NonNullable<FriendbotTransportAdapter["fetch"]>;
  readonly #sleepFn: NonNullable<FriendbotTransportAdapter["sleep"]>;
  readonly #scheduleTimeoutFn: NonNullable<FriendbotTransportAdapter["scheduleTimeout"]>;
  readonly #clearTimeoutFn: NonNullable<FriendbotTransportAdapter["clearTimeout"]>;

  constructor(network: SupportedNetwork, options: FriendbotClientOptions = {}) {
    if (typeof network !== "string") {
      throw new UnsupportedNetworkError(String(network));
    }
    assertSupportedNetworkName(network);
    const expectedPassphrase = getExpectedPassphrase(network);
    assertNotMainnetPassphrase(expectedPassphrase);

    assertRuntimeObject(options, "FriendbotClient options must be a non-null object.");
    this.network = network;

    if (options.friendbotUrl !== undefined) {
      this.#explicitFriendbotUrl = validateFriendbotUrl(network, options.friendbotUrl);
    }
    if (options.rpcClient !== undefined) {
      this.#rpcClient = options.rpcClient;
    }
    this.#allowDefaultFallback = options.allowDefaultFallback ?? true;

    this.timeoutMs = validateIntegerInRange(
      options.timeoutMs ?? DEFAULT_FRIENDBOT_TIMEOUT_MS,
      1,
      MAX_FRIENDBOT_TIMEOUT_MS,
      "Friendbot timeoutMs",
    );

    const defaultRetries =
      network === "quickstart" ? DEFAULT_QUICKSTART_FRIENDBOT_MAX_RETRIES : 0;
    this.maxRetries = validateIntegerInRange(
      options.maxRetries ?? defaultRetries,
      0,
      MAX_FRIENDBOT_RETRIES,
      "Friendbot maxRetries",
    );
    if (network !== "quickstart" && this.maxRetries > 0) {
      throw new InvalidInputError(
        `Friendbot warmup retries are only supported on "quickstart", not "${network}".`,
      );
    }

    this.baseDelayMs = validateIntegerInRange(
      options.baseDelayMs ?? DEFAULT_FRIENDBOT_BASE_DELAY_MS,
      0,
      MAX_FRIENDBOT_DELAY_MS,
      "Friendbot baseDelayMs",
    );

    this.maxDelayMs = validateIntegerInRange(
      options.maxDelayMs ?? DEFAULT_FRIENDBOT_MAX_DELAY_MS,
      0,
      MAX_FRIENDBOT_DELAY_MS,
      "Friendbot maxDelayMs",
    );

    if (this.maxDelayMs < this.baseDelayMs) {
      throw new InvalidInputError(
        "Friendbot maxDelayMs must be greater than or equal to baseDelayMs.",
      );
    }

    const internal = options as InternalFriendbotOptions;
    const transport = internal[INTERNAL_TRANSPORT_SYMBOL];
    this.#fetchFn =
      transport?.fetch ??
      ((url, init) => globalThis.fetch(url, init));
    this.#sleepFn =
      transport?.sleep ??
      ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.#scheduleTimeoutFn =
      transport?.scheduleTimeout ??
      ((callback, ms) => setTimeout(callback, ms));
    this.#clearTimeoutFn =
      transport?.clearTimeout ??
      ((handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });
  }

  /**
   * Resolves and validates the redacted Friendbot base URL for this client.
   */
  async resolveEndpointUrl(): Promise<string> {
    if (this.#explicitFriendbotUrl !== undefined) {
      return this.#explicitFriendbotUrl;
    }

    if (this.#rpcClient !== undefined) {
      const networkInfo = await this.#rpcClient.getNetwork();
      assertNetworkPassphraseMatches(this.network, networkInfo.passphrase);
      if (networkInfo.network !== this.network) {
        throw new InvalidInputError(
          `RPC getNetwork() reported network "${networkInfo.network}", expected "${this.network}".`,
        );
      }
      if (networkInfo.friendbotUrl !== undefined && networkInfo.friendbotUrl.trim() !== "") {
        return validateFriendbotUrl(this.network, networkInfo.friendbotUrl);
      }
      if (!this.#allowDefaultFallback) {
        throw new InvalidInputError(
          `No Friendbot URL reported by RPC getNetwork() for network "${this.network}".`,
        );
      }
    }

    if (!this.#allowDefaultFallback) {
      throw new InvalidInputError(
        `No Friendbot URL configured for network "${this.network}".`,
      );
    }

    return validateFriendbotUrl(this.network, DEFAULT_FRIENDBOT_URLS[this.network]);
  }

  /**
   * Requests test XLM funding for a Stellar public key (`G...`).
   *
   * On `quickstart`, HTTP `502` and `503` warmup failures are retried using
   * bounded exponential backoff up to `maxRetries`.
   *
   * @see https://developers.stellar.org/docs/learn/fundamentals/networks#friendbot
   */
  async fundAccount(accountId: string): Promise<FriendbotFundingResult> {
    assertValidPublicKey(accountId, "Account identifier");

    const baseEndpointUrl = await this.resolveEndpointUrl();
    const requestUrl = buildFundingRequestUrl(baseEndpointUrl, accountId);

    const maxRetryAttempts = this.network === "quickstart" ? this.maxRetries : 0;
    const totalBudget = 1 + maxRetryAttempts;

    for (let attemptIndex = 0; attemptIndex < totalBudget; attemptIndex++) {
      const attemptNumber = attemptIndex + 1;
      const response = await this.#executeSingleAttempt(
        requestUrl,
        baseEndpointUrl,
        accountId,
        attemptNumber,
      );

      if (response.ok) {
        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          // Omit raw SyntaxError cause so V8 JSON snippets cannot leak response body fragments.
          throw new FriendbotRequestError(
            `Friendbot endpoint "${baseEndpointUrl}" returned invalid JSON (HTTP ${String(response.status)}).`,
            { statusCode: response.status, attempts: attemptNumber },
          );
        }

        const parsed = parseFriendbotJsonPayload(payload, baseEndpointUrl, attemptNumber);
        return {
          status: "funded",
          network: this.network,
          accountId,
          endpointUrl: baseEndpointUrl,
          attempts: attemptNumber,
          ...parsed,
          accountVerifiedOnLedger: false,
        };
      }

      const isQuickstartWarmup =
        this.network === "quickstart" &&
        QUICKSTART_RETRYABLE_STATUS_CODES.has(response.status);
      const hasRemainingRetries = attemptIndex < maxRetryAttempts;

      if (isQuickstartWarmup && hasRemainingRetries) {
        const delayMs = computeBackoffDelayMs(
          attemptIndex,
          this.baseDelayMs,
          this.maxDelayMs,
        );
        await this.#sleepFn(delayMs);
        continue;
      }

      if (isQuickstartWarmup) {
        throw new FriendbotRequestError(
          `Friendbot request failed after ${String(attemptNumber)} attempts on "${baseEndpointUrl}" with HTTP ${String(response.status)}.`,
          { statusCode: response.status, attempts: attemptNumber, retryable: true },
        );
      }

      throw new FriendbotRequestError(
        `Friendbot request failed on "${baseEndpointUrl}" with HTTP ${String(response.status)}.`,
        { statusCode: response.status, attempts: attemptNumber, retryable: false },
      );
    }

    throw new FriendbotRequestError(
      `Friendbot request exhausted retry budget on "${baseEndpointUrl}".`,
      { attempts: totalBudget, retryable: true },
    );
  }

  async #executeSingleAttempt(
    requestUrl: string,
    redactedEndpointUrl: string,
    accountId: string,
    attemptNumber: number,
  ): Promise<FriendbotHttpResponse> {
    const controller = new AbortController();
    const timeoutHandle = this.#scheduleTimeoutFn(() => {
      controller.abort();
    }, this.timeoutMs);

    try {
      const response = await this.#fetchFn(requestUrl, {
        method: "GET",
        redirect: "error",
        signal: controller.signal,
      });
      if (response.redirected === true || (response.status >= 300 && response.status < 400)) {
        const statusSuffix =
          response.status >= 300 && response.status < 400
            ? ` (HTTP ${String(response.status)})`
            : "";
        throw new FriendbotRequestError(
          `Friendbot endpoint "${redactedEndpointUrl}" returned a disallowed HTTP redirect${statusSuffix}.`,
          {
            ...(response.status >= 300 && response.status < 400
              ? { statusCode: response.status }
              : {}),
            attempts: attemptNumber,
            retryable: false,
          },
        );
      }
      return response;
    } catch (error) {
      if (error instanceof FriendbotRequestError) {
        throw error;
      }
      const scrubbedCause = scrubTransportError(error, accountId);
      if (controller.signal.aborted || isAbortOrTimeoutError(error)) {
        throw new FriendbotRequestError(
          `Friendbot request timed out after ${String(this.timeoutMs)}ms calling "${redactedEndpointUrl}".`,
          { attempts: attemptNumber, retryable: false },
          { cause: scrubbedCause },
        );
      }
      if (isRedirectError(error)) {
        throw new FriendbotRequestError(
          `Friendbot endpoint "${redactedEndpointUrl}" attempted a disallowed HTTP redirect.`,
          { attempts: attemptNumber, retryable: false },
          { cause: scrubbedCause },
        );
      }
      const rawDetail = error instanceof Error ? error.message : String(error);
      const detail = scrubAccountAndQueryText(rawDetail, accountId);
      throw new FriendbotRequestError(
        `Friendbot transport request failed calling "${redactedEndpointUrl}": ${detail}`,
        { attempts: attemptNumber, retryable: false },
        { cause: scrubbedCause },
      );
    } finally {
      this.#clearTimeoutFn(timeoutHandle);
    }
  }
}

/**
 * Internal test factory allowing dependency-injected HTTP/timer/sleep transport
 * without exposing HTTP implementation types in `@reseed-labs/stellar`'s public API.
 */
export function createFriendbotClientWithTransport(
  network: SupportedNetwork,
  transport: FriendbotTransportAdapter,
  options: FriendbotClientOptions = {},
): FriendbotClient {
  const internalOptions: InternalFriendbotOptions = {
    ...options,
    [INTERNAL_TRANSPORT_SYMBOL]: transport,
  };
  return new FriendbotClient(network, internalOptions);
}
