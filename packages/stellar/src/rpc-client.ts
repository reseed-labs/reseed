import { rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import { InvalidInputError, RpcRequestError, StellarBoundaryError, sanitizeErrorMessage } from "./errors.js";
import {
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  redactUrl,
  resolveNetworkConfig,
  type NetworkConfig,
  type SupportedNetwork,
} from "./networks.js";
import {
  decodeClassicTransactionEnvelopeInternal,
  extractEnvelopeBase64Internal,
  extractTransactionResultEvidenceInternal,
  normalizeAndValidateTxHashInternal,
  validatePollOptionsInternal,
  type RpcGetTransactionStatus,
  type RpcSendTransactionStatus,
  type SubmitAndPollTransactionInput,
  type SubmitSignedTransactionInput,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "./signing.js";
import {
  assertRuntimeObject,
  buildAccountLedgerKeyXdr,
  buildClaimableBalanceLedgerKeyXdr,
  buildContractDataLedgerKeyXdr,
  buildDataLedgerKeyXdr,
  buildLiquidityPoolLedgerKeyXdr,
  buildPoolShareTrustlineLedgerKeyXdr,
  buildOfferLedgerKeyBase64,
  buildTrustlineLedgerKeyXdr,
  decodeAccountEntryXdr,
  decodeClaimableBalanceEntryXdr,
  decodeContractDataEntryXdr,
  decodeDataEntryXdr,
  decodeLiquidityPoolEntryXdr,
  decodePoolShareTrustlineEntryXdr,
  decodeOfferEntryBase64,
  decodeTrustlineEntryXdr,
  parseLedgerKeyBase64,
  type ContractDataKeyInput,
  type DecodedAccountEntry,
  type DecodedClaimableBalanceEntry,
  type DecodedContractDataEntry,
  type DecodedDataEntry,
  type DecodedLiquidityPoolEntry,
  type DecodedPoolShareTrustlineEntry,
  type DecodedOfferEntry,
  type DecodedTrustlineEntry,
  type IssuedAssetRef,
} from "./xdr.js";

/**
 * Maximum ledger keys permitted per Stellar RPC `getLedgerEntries` request.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export const MAX_LEDGER_ENTRIES_PER_REQUEST = 200;

export interface RpcHealth {
  readonly status: "healthy";
  readonly latestLedger: number;
  readonly oldestLedger: number;
  readonly ledgerRetentionWindow: number;
}

export interface RpcNetworkInfo {
  readonly network: SupportedNetwork;
  readonly passphrase: string;
  readonly protocolVersion: string;
  readonly friendbotUrl?: string;
}

export interface RpcLatestLedger {
  readonly id: string;
  readonly sequence: number;
  readonly protocolVersion: string;
  readonly closeTime: string;
}

export interface RpcAccountSummary {
  readonly accountId: string;
  readonly sequence: string;
  readonly balanceStroops: string;
  readonly numSubEntries: number;
}

export interface RpcAccountInspection {
  readonly network: SupportedNetwork;
  readonly latestLedger: number;
  readonly accountId: string;
  readonly account: RpcAccountSummary | null;
  readonly trustlines: readonly {
    readonly asset: IssuedAssetRef;
    readonly entry: DecodedTrustlineEntry | null;
  }[];
}

export interface RpcLedgerEntryBase64 {
  readonly keyXdr: string;
  readonly valXdr: string;
  readonly lastModifiedLedgerSeq?: number;
  readonly liveUntilLedgerSeq?: number;
}

export interface RpcLedgerEntriesResult {
  readonly latestLedger: number;
  readonly entries: readonly RpcLedgerEntryBase64[];
}

export interface StellarRpcClientOptions {
  /** Override the default RPC endpoint for the selected network. */
  readonly rpcUrl?: string;
  /** Request timeout in whole milliseconds (`> 0`, at most `2147483647`). */
  readonly timeoutMs?: number;
}

/**
 * Minimal structural subset of `@stellar/stellar-sdk` `rpc.Server` used by
 * {@link StellarRpcClient}, enabling dependency-injected unit tests without network calls.
 *
 * Kept out of the public `@reseed-labs/stellar` barrel export so `@stellar/stellar-sdk`
 * types never leak across the workspace boundary.
 */
export interface RpcServerAdapter {
  getHealth(): Promise<rpc.Api.GetHealthResponse>;
  getNetwork(): Promise<rpc.Api.GetNetworkResponse>;
  getLatestLedger(): Promise<rpc.Api.GetLatestLedgerResponse>;
  getLedgerEntries(...keys: xdr.LedgerKey[]): Promise<rpc.Api.GetLedgerEntriesResponse>;
  sendTransaction?(transaction: Transaction): Promise<rpc.Api.SendTransactionResponse>;
  getTransaction?(hash: string): Promise<rpc.Api.GetTransactionResponse>;
}

export interface RpcRuntimeHooks {
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

const MAX_RPC_TIMEOUT_MS = 2_147_483_647;
const INTERNAL_ADAPTER_SYMBOL = Symbol("reseed.stellar.internalAdapter");
const INTERNAL_RUNTIME_SYMBOL = Symbol("reseed.stellar.internalRuntime");

interface InternalClientOptions extends StellarRpcClientOptions {
  readonly [INTERNAL_ADAPTER_SYMBOL]?: RpcServerAdapter;
  readonly [INTERNAL_RUNTIME_SYMBOL]?: RpcRuntimeHooks;
}

/**
 * RPC-only client boundary wrapping `@stellar/stellar-sdk`'s `rpc.Server`.
 *
 * Enforces:
 * - Supported networks only (`quickstart`, `testnet`, `futurenet`).
 * - Mainnet passphrase refusal and runtime `getNetwork()` passphrase verification.
 * - Base64 XDR decoding via `@stellar/stellar-sdk` (never RPC JSON views).
 */
/**
 * Extracts the result-derived BalanceID (72-hex) from a base64-encoded
 * `TransactionResult` XDR whose transaction contains a successful
 * `createClaimableBalance` operation (ADR-0009 D5 double anchor). Returns
 * the first successful create result's BalanceID, or `undefined` when the
 * XDR is malformed or carries no successful create claimable balance
 * result. Never throws.
 */
export function decodeClaimableBalanceResultIdHex(
  resultXdrBase64: string,
): string | undefined {
  try {
    const txResult = xdr.TransactionResult.fromXdr(resultXdrBase64, "base64");
    const result = txResult.result;
    // Stellar applies operations atomically. A failed transaction creates no balance.
    // https://developers.stellar.org/docs/learn/fundamentals/transactions/operations-and-transactions
    if (result.type !== "txSuccess") {
      return undefined;
    }
    for (const opResult of result.results) {
      if (opResult.type !== "opInner") {
        continue;
      }
      const tr = opResult.value;
      if (tr.type !== "createClaimableBalance") {
        continue;
      }
      const inner = tr.value;
      if (inner.type === "createClaimableBalanceSuccess") {
        return inner.balanceId.toXdr("hex");
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export class StellarRpcClient {
  readonly config: NetworkConfig;
  readonly #server: RpcServerAdapter;
  readonly #sleepFn: (ms: number) => Promise<void>;
  readonly #nowFn: () => number;

  constructor(network: SupportedNetwork, options: StellarRpcClientOptions = {}) {
    this.config = resolveNetworkConfig(network, options.rpcUrl);
    const { timeoutMs } = options;
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_RPC_TIMEOUT_MS)) {
      throw new InvalidInputError(`timeoutMs must be an integer between 1 and ${String(MAX_RPC_TIMEOUT_MS)}.`);
    }
    const runtimeHooks = (options as InternalClientOptions)[INTERNAL_RUNTIME_SYMBOL];
    this.#sleepFn =
      runtimeHooks?.sleep ??
      ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.#nowFn = runtimeHooks?.now ?? (() => Date.now());

    const internalAdapter = (options as InternalClientOptions)[INTERNAL_ADAPTER_SYMBOL];
    if (internalAdapter !== undefined) {
      this.#server = internalAdapter;
      return;
    }

    const serverOpts: rpc.Server.Options = {
      allowHttp: this.config.allowHttp,
      ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}),
    };
    this.#server = new rpc.Server(this.config.rpcUrl, serverOpts);
  }

  /**
   * Calls Stellar RPC `getHealth`.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getHealth
   */
  async getHealth(): Promise<RpcHealth> {
    try {
      const res = await this.#server.getHealth();
      return {
        status: res.status,
        latestLedger: res.latestLedger,
        oldestLedger: res.oldestLedger,
        ledgerRetentionWindow: res.ledgerRetentionWindow,
      };
    } catch (error) {
      throw wrapRpcError("getHealth", error);
    }
  }

  /**
   * Calls Stellar RPC `getNetwork` and verifies the node is NOT mainnet and
   * matches the configured network passphrase.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getNetwork
   */
  async getNetwork(): Promise<RpcNetworkInfo> {
    let res: rpc.Api.GetNetworkResponse;
    try {
      res = await this.#server.getNetwork();
    } catch (error) {
      throw wrapRpcError("getNetwork", error);
    }

    assertNetworkPassphraseMatches(this.config.name, res.passphrase);

    return {
      network: this.config.name,
      passphrase: res.passphrase,
      protocolVersion: coerceRpcString(res.protocolVersion),
      ...(res.friendbotUrl !== undefined && res.friendbotUrl !== ""
        ? { friendbotUrl: redactUrl(res.friendbotUrl) }
        : {}),
    };
  }

  /**
   * Calls Stellar RPC `getLatestLedger`.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLatestLedger
   */
  async getLatestLedger(): Promise<RpcLatestLedger> {
    try {
      const res = await this.#server.getLatestLedger();
      return {
        id: res.id,
        sequence: res.sequence,
        protocolVersion: coerceRpcString(res.protocolVersion),
        closeTime: coerceRpcString(res.closeTime),
      };
    } catch (error) {
      throw wrapRpcError("getLatestLedger", error);
    }
  }

  /**
   * Fetches decoded `AccountEntry` state via `getLedgerEntries` (never swallows
   * RPC errors). Returns `null` when the account does not exist on the ledger.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getAccountEntry(accountId: string): Promise<DecodedAccountEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry(
      "getAccountEntry",
      buildAccountLedgerKeyXdr(accountId),
    );
    if (entry === null) {
      return null;
    }
    if (entry.val.type !== "account") {
      throw new RpcRequestError(
        "getAccountEntry",
        `Unexpected ledger entry type "${entry.val.type}".`,
      );
    }
    return decodeAccountEntryXdr(entry.val.value);
  }

  /**
   * Inspects an account and explicitly requested issued assets in one ledger read.
   * Missing entries are null. Invalid input and unverified RPC responses throw.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async inspectAccount(accountId: string, assets: readonly IssuedAssetRef[] = []): Promise<RpcAccountInspection> {
    const accountKey = buildAccountLedgerKeyXdr(accountId);
    const encodedAccountKey = accountKey.toXdr("base64");
    const byKey = new Map<string, { key: xdr.LedgerKey; asset: IssuedAssetRef }>();
    for (const asset of assets) {
      const supplied: unknown = asset;
      if (typeof supplied !== "object" || supplied === null || !("type" in supplied) || supplied.type !== "issued") {
        throw new InvalidInputError("Account inspection requires issued trustline assets.");
      }
      const key = buildTrustlineLedgerKeyXdr(accountId, asset);
      const encodedKey = key.toXdr("base64");
      if (byKey.has(encodedKey)) continue;
      if (byKey.size >= MAX_LEDGER_ENTRIES_PER_REQUEST - 1) {
        throw new InvalidInputError("Account inspection accepts at most 199 distinct issued assets.");
      }
      byKey.set(encodedKey, { key, asset: { type: "issued", code: asset.code, issuer: asset.issuer } });
    }

    await this.getNetwork();
    let result: rpc.Api.GetLedgerEntriesResponse;
    try {
      result = await this.#server.getLedgerEntries(accountKey, ...[...byKey.values()].map(({ key }) => key));
    } catch (error) {
      throw wrapRpcError("inspectAccount", error);
    }
    if (!Number.isSafeInteger(result.latestLedger) || result.latestLedger < 1) {
      throw new RpcRequestError("inspectAccount", "RPC did not provide a valid ledger sequence.");
    }
    const entries = new Map<string, xdr.LedgerEntryData>();
    for (const { key, val } of result.entries) {
      const encoded = key.toXdr("base64");
      if ((encoded !== encodedAccountKey && !byKey.has(encoded)) || entries.has(encoded)) {
        throw new RpcRequestError("inspectAccount", "Unexpected or duplicate ledger entry key.");
      }
      entries.set(encoded, val);
    }

    const account = entries.get(encodedAccountKey);
    const decodedAccount = account?.type === "account" ? decodeAccountEntryXdr(account.value) : null;
    if (account !== undefined && decodedAccount?.accountId !== accountId) {
      throw new RpcRequestError("inspectAccount", "Ledger account does not match the requested address.");
    }
    const trustlines = [...byKey].map(([key, { asset }]) => {
      const value = entries.get(key);
      if (value === undefined) return { asset, entry: null };
      if (decodedAccount === null || value.type !== "trustline") {
        throw new RpcRequestError("inspectAccount", "Unexpected trustline entry for the requested account.");
      }
      const entry = decodeTrustlineEntryXdr(value.value);
      if (entry.accountId !== accountId || entry.asset.type !== "issued" ||
          entry.asset.code !== asset.code || entry.asset.issuer !== asset.issuer) {
        throw new RpcRequestError("inspectAccount", "Ledger trustline does not match the requested account and asset.");
      }
      return { asset, entry };
    });
    return {
      network: this.config.name,
      latestLedger: result.latestLedger,
      accountId,
      account: decodedAccount === null ? null : {
        accountId, sequence: decodedAccount.sequence, balanceStroops: decodedAccount.balanceStroops,
        numSubEntries: decodedAccount.numSubEntries,
      },
      trustlines,
    };
  }

  /**
   * Fetches decoded `TrustLineEntry` state for an account and issued asset.
   * Returns `null` when the trustline does not exist on the ledger.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getTrustlineEntry(
    accountId: string,
    asset: IssuedAssetRef,
  ): Promise<DecodedTrustlineEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry(
      "getTrustlineEntry",
      buildTrustlineLedgerKeyXdr(accountId, asset),
    );
    if (entry === null) {
      return null;
    }
    if (entry.val.type !== "trustline") {
      throw new RpcRequestError(
        "getTrustlineEntry",
        `Unexpected ledger entry type "${entry.val.type}".`,
      );
    }
    return decodeTrustlineEntryXdr(entry.val.value);
  }

  /** Read a pool share trustline by its exact account and pool ID. */
  async getPoolShareTrustlineEntry(accountId: string, poolId: string): Promise<DecodedPoolShareTrustlineEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry("getPoolShareTrustlineEntry", buildPoolShareTrustlineLedgerKeyXdr(accountId, poolId));
    if (entry === null) return null;
    if (entry.val.type !== "trustline") throw new RpcRequestError("getPoolShareTrustlineEntry", "Unexpected ledger entry type.");
    const decoded = decodePoolShareTrustlineEntryXdr(entry.val.value);
    if (decoded.accountId !== accountId || decoded.poolId !== poolId.toLowerCase())
      throw new RpcRequestError("getPoolShareTrustlineEntry", "Ledger entry identity mismatch.");
    return decoded;
  }

  /** Read a liquidity pool by its exact ID. */
  async getLiquidityPoolEntry(poolId: string): Promise<DecodedLiquidityPoolEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry("getLiquidityPoolEntry", buildLiquidityPoolLedgerKeyXdr(poolId));
    if (entry === null) return null;
    if (entry.val.type !== "liquidityPool") throw new RpcRequestError("getLiquidityPoolEntry", "Unexpected ledger entry type.");
    const decoded = decodeLiquidityPoolEntryXdr(entry.val.value);
    if (decoded.poolId !== poolId.toLowerCase()) throw new RpcRequestError("getLiquidityPoolEntry", "Ledger entry identity mismatch.");
    return decoded;
  }

  /**
   * Fetches decoded `ContractDataEntry` state for a contract ID and key.
   * Returns `null` when the entry does not exist on the ledger.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getContractDataEntry(
    contractId: string,
    key: ContractDataKeyInput,
  ): Promise<DecodedContractDataEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry(
      "getContractDataEntry",
      buildContractDataLedgerKeyXdr(contractId, key),
    );
    if (entry === null) {
      return null;
    }
    if (entry.val.type !== "contractData") {
      throw new RpcRequestError(
        "getContractDataEntry",
        `Unexpected ledger entry type "${entry.val.type}".`,
      );
    }
    return decodeContractDataEntryXdr(entry.val.value);
  }

  /**
   * Fetches decoded `DataEntry` state for an account and data name
   * (ADR-0008 D2/D5). Returns `null` when the entry does not exist.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getDataEntry(accountId: string, name: string): Promise<DecodedDataEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry(
      "getDataEntry",
      buildDataLedgerKeyXdr(accountId, name),
    );
    if (entry === null) {
      return null;
    }
    if (entry.val.type !== "data") {
      throw new RpcRequestError(
        "getDataEntry",
        `Unexpected ledger entry type "${entry.val.type}".`,
      );
    }
    return decodeDataEntryXdr(entry.val.value);
  }

  /**
   * Fetches decoded `ClaimableBalanceEntry` state by exact BalanceID
   * (ADR-0009 D5). Inspection is by `LedgerKey.claimableBalance` only —
   * there is no listing/search. Returns `null` when the entry does not
   * exist on the ledger.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getClaimableBalanceEntry(
    balanceIdHex: string,
  ): Promise<DecodedClaimableBalanceEntry | null> {
    const entry = await this.#fetchSingleLedgerEntry(
      "getClaimableBalanceEntry",
      buildClaimableBalanceLedgerKeyXdr(balanceIdHex),
    );
    if (entry === null) {
      return null;
    }
    if (entry.val.type !== "claimableBalance") {
      throw new RpcRequestError(
        "getClaimableBalanceEntry",
        `Unexpected ledger entry type "${entry.val.type}".`,
      );
    }
    return decodeClaimableBalanceEntryXdr(entry.val.value);
  }

  /**
   * Structural alias matching the core reconciler's optional reader method
   * name (ADR-0009 D5). The decoded entry is structurally compatible with
   * the core-local observation DTO.
   */
  async getClaimableBalance(
    balanceIdHex: string,
  ): Promise<DecodedClaimableBalanceEntry | null> {
    return this.getClaimableBalanceEntry(balanceIdHex);
  }

  /** Read one standing offer by exact seller and ID.
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getOffer(sellerId: string, offerId: string): Promise<DecodedOfferEntry | null> {
    const key = buildOfferLedgerKeyBase64(sellerId, offerId);
    const response = await this.getLedgerEntriesBase64([key]);
    const entry = response.entries[0];
    if (entry === undefined) return null;
    if (entry.keyXdr !== key) {
      throw new RpcRequestError("getOffer", "RPC returned an unexpected offer key.");
    }
    const offer = decodeOfferEntryBase64(entry.valXdr);
    if (offer.sellerId !== sellerId || offer.offerId !== offerId) {
      throw new RpcRequestError("getOffer", "RPC returned a mismatched offer identity.");
    }
    return offer;
  }

  /**
   * Fetches account existence, sequence number, balance, and subentry count
   * via `getLedgerEntries` (never swallows RPC failures, unlike `server.getAccount`).
   *
   * Returns `null` when the account does not exist on the ledger.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getAccountSummary(accountId: string): Promise<RpcAccountSummary | null> {
    const entry = await this.getAccountEntry(accountId);
    if (entry === null) {
      return null;
    }
    return {
      accountId: entry.accountId,
      sequence: entry.sequence,
      balanceStroops: entry.balanceStroops,
      numSubEntries: entry.numSubEntries,
    };
  }

  async #fetchSingleLedgerEntry(
    operation: string,
    key: xdr.LedgerKey,
  ): Promise<rpc.Api.LedgerEntryResult | null> {
    let res: rpc.Api.GetLedgerEntriesResponse;
    try {
      res = await this.#server.getLedgerEntries(key);
    } catch (error) {
      throw wrapRpcError(operation, error);
    }
    return res.entries[0] ?? null;
  }

  /**
   * Queries raw base64 `LedgerKey` XDR strings via Stellar RPC `getLedgerEntries`,
   * chunking at {@link MAX_LEDGER_ENTRIES_PER_REQUEST} (200 keys) and decoding/re-encoding
   * via `@stellar/stellar-sdk` (never RPC JSON views).
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
   */
  async getLedgerEntriesBase64(
    keysBase64: readonly string[],
  ): Promise<RpcLedgerEntriesResult> {
    if (keysBase64.length === 0) {
      const latest = await this.getLatestLedger();
      return { latestLedger: latest.sequence, entries: [] };
    }

    const parsedKeys = keysBase64.map((rawKey, index) =>
      parseLedgerKeyBase64(rawKey, `LedgerKey at index ${String(index)}`),
    );

    let latestLedger = 0;
    const collected: RpcLedgerEntryBase64[] = [];

    for (let offset = 0; offset < parsedKeys.length; offset += MAX_LEDGER_ENTRIES_PER_REQUEST) {
      const batch = parsedKeys.slice(offset, offset + MAX_LEDGER_ENTRIES_PER_REQUEST);
      let res: rpc.Api.GetLedgerEntriesResponse;
      try {
        res = await this.#server.getLedgerEntries(...batch);
      } catch (error) {
        throw wrapRpcError("getLedgerEntries", error);
      }

      latestLedger = Math.max(latestLedger, res.latestLedger);
      for (const entry of res.entries) {
        collected.push({
          keyXdr: entry.key.toXdr("base64"),
          valXdr: entry.val.toXdr("base64"),
          ...(entry.lastModifiedLedgerSeq !== undefined
            ? { lastModifiedLedgerSeq: entry.lastModifiedLedgerSeq }
            : {}),
          ...(entry.liveUntilLedgerSeq !== undefined
            ? { liveUntilLedgerSeq: entry.liveUntilLedgerSeq }
            : {}),
        });
      }
    }

    return {
      latestLedger,
      entries: collected,
    };
  }

  /**
   * Performs a combined health + network passphrase verification preflight.
   */
  async verifyReady(): Promise<{ health: RpcHealth; network: RpcNetworkInfo }> {
    const [health, network] = await Promise.all([this.getHealth(), this.getNetwork()]);
    return { health, network };
  }

  /**
   * Submits a signed classic transaction **once** via Stellar RPC `sendTransaction`.
   *
   * Enforces:
   * - Mainnet passphrase refusal and independent ADR-0007 `allowPayments: true` guard.
   * - Permanent zero automatic resubmission (`MAX_SEND_TRANSACTION_RETRIES = 0`).
   * - Conservative `ERROR` classification: only `"failed"` when reliable `TransactionResult`
   *   evidence is present; incomplete errors, `TRY_AGAIN_LATER`, hash mismatches, and
   *   transport/timeout errors are classified conservatively as `"unknown"`.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/sendTransaction
   */
  async sendSignedTransaction(
    input: SubmitSignedTransactionInput,
  ): Promise<TransactionExecutionResult> {
    assertNotMainnetPassphrase(this.config.passphrase);
    assertRuntimeObject(input, "Submission input must be a non-null object.");

    const decoded = decodeClassicTransactionEnvelopeInternal({
      network: this.config.name,
      envelopeBase64: input.signedTransactionXdr,
      label: "signedTransactionXdr",
      requireSigned: true,
      allowPayments: input.allowPayments,
      operationContext: "submit",
    });

    if (this.#server.sendTransaction === undefined) {
      throw new RpcRequestError(
        "sendTransaction",
        "Configured RPC server adapter does not implement sendTransaction.",
      );
    }

    const baseMetadata = {
      network: this.config.name,
      txHash: decoded.txHash,
      sourceAccount: decoded.transaction.source,
      transactionSequence: decoded.transaction.sequence,
      operationCount: decoded.operationTypes.length,
      sendAttempts: 1 as const,
      pollAttempts: 0,
      resubmissionProhibited: true as const,
    };

    let response: rpc.Api.SendTransactionResponse;
    try {
      response = await this.#server.sendTransaction(decoded.transaction);
    } catch (error) {
      const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
      return {
        ...baseMetadata,
        outcome: "unknown",
        ambiguous: true,
        diagnostic: `sendTransaction transport/RPC error (${detail}); settlement on-ledger is ambiguous. Verify via getTransaction(${decoded.txHash}) and do not blindly resubmit.`,
      };
    }

    if (
      typeof response.hash !== "string" ||
      response.hash.toLowerCase() !== decoded.txHash.toLowerCase()
    ) {
      return {
        ...baseMetadata,
        outcome: "unknown",
        ambiguous: true,
        ...(typeof response.latestLedger === "number" ? { latestLedger: response.latestLedger } : {}),
        diagnostic: `sendTransaction returned unexpected or mismatched transaction hash; expected ${decoded.txHash}. Verify ledger state before taking further action.`,
      };
    }

    const latestLedgerField =
      typeof response.latestLedger === "number" ? { latestLedger: response.latestLedger } : {};

    switch (response.status) {
      case "PENDING":
      case "DUPLICATE":
        return {
          ...baseMetadata,
          ...latestLedgerField,
          outcome: "pending",
          ambiguous: true,
          sendStatus: response.status,
          diagnostic: `Transaction accepted/enqueued by RPC with status ${response.status}. Poll getTransaction(${decoded.txHash}) to observe ledger outcome; do not blindly resubmit.`,
        };
      case "TRY_AGAIN_LATER":
        return {
          ...baseMetadata,
          ...latestLedgerField,
          outcome: "unknown",
          ambiguous: true,
          sendStatus: "TRY_AGAIN_LATER",
          diagnostic: `RPC returned TRY_AGAIN_LATER; automatic retries are disabled (ADR-0007 D3). Reconcile ledger state or query getTransaction(${decoded.txHash}) before any explicit resubmission.`,
        };
      case "ERROR": {
        const evidence = extractTransactionResultEvidenceInternal(response.errorResult);
        if (evidence === null) {
          return {
            ...baseMetadata,
            ...latestLedgerField,
            outcome: "unknown",
            ambiguous: true,
            sendStatus: "ERROR",
            diagnostic: `RPC returned status ERROR without reliable TransactionResult XDR evidence; outcome is classified conservatively as unknown. Check getTransaction(${decoded.txHash}) or reconcile ledger before retrying.`,
          };
        }
        if (evidence.resultCode === "txSuccess") {
          return {
            ...baseMetadata,
            ...latestLedgerField,
            outcome: "unknown",
            ambiguous: true,
            sendStatus: "ERROR",
            resultXdr: evidence.resultXdr,
            resultCode: evidence.resultCode,
            diagnostic: `RPC returned status ERROR with contradictory TransactionResult code txSuccess; outcome is classified conservatively as unknown. Check getTransaction(${decoded.txHash}) or reconcile ledger before retrying.`,
          };
        }
        return {
          ...baseMetadata,
          ...latestLedgerField,
          outcome: "failed",
          ambiguous: false,
          sendStatus: "ERROR",
          resultXdr: evidence.resultXdr,
          resultCode: evidence.resultCode,
          diagnostic: `Transaction rejected by Stellar RPC (status ERROR, result ${evidence.resultCode}).`,
        };
      }
      default: {
        const unexpectedStatus: string = String((response as { status?: unknown }).status);
        return {
          ...baseMetadata,
          ...latestLedgerField,
          outcome: "unknown",
          ambiguous: true,
          diagnostic: `sendTransaction returned unrecognized status "${sanitizeErrorMessage(unexpectedStatus)}"; outcome classified conservatively as unknown.`,
        };
      }
    }
  }

  /**
   * Queries Stellar RPC `getTransaction` once for a canonical SHA-256 `txHash` and
   * classifies the observation into `success`, `failed`, `pending`, or `unknown`.
   *
   * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
   */
  async getTransactionStatus(txHash: string): Promise<TransactionObservationResult> {
    assertNotMainnetPassphrase(this.config.passphrase);
    const normalizedHash = normalizeAndValidateTxHashInternal(txHash);

    if (this.#server.getTransaction === undefined) {
      throw new RpcRequestError(
        "getTransaction",
        "Configured RPC server adapter does not implement getTransaction.",
      );
    }

    let response: rpc.Api.GetTransactionResponse;
    try {
      response = await this.#server.getTransaction(normalizedHash);
    } catch (error) {
      const detail = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
      return {
        outcome: "unknown",
        ambiguous: true,
        network: this.config.name,
        txHash: normalizedHash,
        diagnostic: `getTransaction RPC/transport error (${detail}); ledger outcome for ${normalizedHash} remains unknown.`,
      };
    }

    if (
      typeof response.txHash !== "string" ||
      response.txHash.toLowerCase() !== normalizedHash
    ) {
      return {
        outcome: "unknown",
        ambiguous: true,
        network: this.config.name,
        txHash: normalizedHash,
        ...(typeof response.latestLedger === "number" ? { latestLedger: response.latestLedger } : {}),
        diagnostic: `getTransaction returned mismatched transaction hash for ${normalizedHash}; outcome classified conservatively as unknown.`,
      };
    }

    const latestLedgerField =
      typeof response.latestLedger === "number" ? { latestLedger: response.latestLedger } : {};

    switch (response.status) {
      case rpc.Api.GetTransactionStatus.NOT_FOUND:
        return {
          outcome: "pending",
          ambiguous: true,
          network: this.config.name,
          txHash: normalizedHash,
          getStatus: "NOT_FOUND",
          ...latestLedgerField,
          diagnostic: `Transaction ${normalizedHash} returned NOT_FOUND; it may still be pending or outside RPC retention. NOT_FOUND is not proof it was never submitted.`,
        };
      case rpc.Api.GetTransactionStatus.SUCCESS:
        return classifyTerminalGetTransactionResponse(
          this.config.name,
          normalizedHash,
          "SUCCESS",
          response,
          latestLedgerField,
        );
      case rpc.Api.GetTransactionStatus.FAILED:
        return classifyTerminalGetTransactionResponse(
          this.config.name,
          normalizedHash,
          "FAILED",
          response,
          latestLedgerField,
        );
      default: {
        const unexpectedStatus: string = String((response as { status?: unknown }).status);
        return {
          outcome: "unknown",
          ambiguous: true,
          network: this.config.name,
          txHash: normalizedHash,
          ...latestLedgerField,
          diagnostic: `getTransaction returned unrecognized status "${sanitizeErrorMessage(unexpectedStatus)}"; outcome classified conservatively as unknown.`,
        };
      }
    }
  }

  /**
   * Submits a signed classic transaction **once** via `sendTransaction` and—only when
   * RPC returns `PENDING` or `DUPLICATE`—polls `getTransaction` within bounded
   * attempt, interval, and timeout limits.
   *
   * Never automatically resubmits on `TRY_AGAIN_LATER`, `NOT_FOUND`, timeouts, or errors.
   */
  async submitAndPollTransaction(
    input: SubmitAndPollTransactionInput,
  ): Promise<TransactionExecutionResult> {
    assertNotMainnetPassphrase(this.config.passphrase);
    assertRuntimeObject(input, "Submission input must be a non-null object.");
    const pollConfig = validatePollOptionsInternal(input);
    const sendResult = await this.sendSignedTransaction(input);

    if (sendResult.outcome !== "pending") {
      return sendResult;
    }

    const sendStatus: RpcSendTransactionStatus | undefined = sendResult.sendStatus;
    const startedAt = this.#nowFn();

    for (let attempt = 1; attempt <= pollConfig.maxPollAttempts; attempt++) {
      const observation = await this.getTransactionStatus(sendResult.txHash);
      const latestLedger = observation.latestLedger ?? sendResult.latestLedger;
      const latestLedgerField = latestLedger !== undefined ? { latestLedger } : {};

      if (
        observation.outcome === "success" ||
        observation.outcome === "failed" ||
        observation.outcome === "unknown"
      ) {
        return {
          outcome: observation.outcome,
          ambiguous: observation.ambiguous,
          resubmissionProhibited: true,
          network: this.config.name,
          txHash: sendResult.txHash,
          sourceAccount: sendResult.sourceAccount,
          transactionSequence: sendResult.transactionSequence,
          operationCount: sendResult.operationCount,
          sendAttempts: 1,
          pollAttempts: attempt,
          ...(sendStatus !== undefined ? { sendStatus } : {}),
          ...(observation.getStatus !== undefined ? { getStatus: observation.getStatus } : {}),
          ...latestLedgerField,
          ...(observation.ledger !== undefined ? { ledger: observation.ledger } : {}),
          ...(observation.createdAt !== undefined ? { createdAt: observation.createdAt } : {}),
          ...(observation.applicationOrder !== undefined
            ? { applicationOrder: observation.applicationOrder }
            : {}),
          ...(observation.feeBump !== undefined ? { feeBump: observation.feeBump } : {}),
          ...(observation.resultXdr !== undefined ? { resultXdr: observation.resultXdr } : {}),
          ...(observation.resultCode !== undefined ? { resultCode: observation.resultCode } : {}),
          ...(observation.envelopeXdr !== undefined ? { envelopeXdr: observation.envelopeXdr } : {}),
          diagnostic: observation.diagnostic,
        };
      }

      const elapsedMs = Math.max(0, this.#nowFn() - startedAt);
      if (attempt >= pollConfig.maxPollAttempts || elapsedMs >= pollConfig.timeoutMs) {
        const getStatus: RpcGetTransactionStatus | undefined = observation.getStatus;
        return {
          outcome: "pending",
          ambiguous: true,
          resubmissionProhibited: true,
          network: this.config.name,
          txHash: sendResult.txHash,
          sourceAccount: sendResult.sourceAccount,
          transactionSequence: sendResult.transactionSequence,
          operationCount: sendResult.operationCount,
          sendAttempts: 1,
          pollAttempts: attempt,
          ...(sendStatus !== undefined ? { sendStatus } : {}),
          ...(getStatus !== undefined ? { getStatus } : {}),
          ...latestLedgerField,
          diagnostic: `Transaction ${sendResult.txHash} remained NOT_FOUND after ${String(attempt)} poll attempt(s) (${String(elapsedMs)}ms). Bounded polling exhaustion is not proof the transaction was never submitted; do not blindly resubmit.`,
        };
      }

      const remainingMs = pollConfig.timeoutMs - elapsedMs;
      const delayMs = Math.min(pollConfig.pollIntervalMs, remainingMs);
      if (delayMs > 0) {
        await this.#sleepFn(delayMs);
      }
    }

    return sendResult;
  }
}

/**
 * Internal test factory allowing dependency-injected {@link RpcServerAdapter}
 * and optional clock/sleep hooks without exposing `@stellar/stellar-sdk` types
 * in {@link StellarRpcClient}'s public constructor signature.
 */
export function createRpcClientWithAdapter(
  network: SupportedNetwork,
  adapter: RpcServerAdapter,
  options: StellarRpcClientOptions = {},
  runtimeHooks?: RpcRuntimeHooks,
): StellarRpcClient {
  const internalOptions: InternalClientOptions = {
    ...options,
    [INTERNAL_ADAPTER_SYMBOL]: adapter,
    ...(runtimeHooks !== undefined ? { [INTERNAL_RUNTIME_SYMBOL]: runtimeHooks } : {}),
  };
  return new StellarRpcClient(network, internalOptions);
}

function classifyTerminalGetTransactionResponse(
  network: SupportedNetwork,
  txHash: string,
  expectedStatus: "SUCCESS" | "FAILED",
  response: rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse,
  latestLedgerField: { readonly latestLedger?: number },
): TransactionObservationResult {
  const evidence = extractTransactionResultEvidenceInternal(response.resultXdr);
  const envelopeXdr = extractEnvelopeBase64Internal(response.envelopeXdr);

  if (evidence === null) {
    return {
      outcome: "unknown",
      ambiguous: true,
      network,
      txHash,
      getStatus: expectedStatus,
      ...latestLedgerField,
      ...(envelopeXdr !== undefined ? { envelopeXdr } : {}),
      diagnostic: `getTransaction reported ${expectedStatus} without reliable TransactionResult XDR evidence; classified conservatively as unknown.`,
    };
  }

  const agrees =
    expectedStatus === "SUCCESS"
      ? evidence.resultCode === "txSuccess"
      : evidence.resultCode !== "txSuccess";

  if (!agrees) {
    return {
      outcome: "unknown",
      ambiguous: true,
      network,
      txHash,
      getStatus: expectedStatus,
      ...latestLedgerField,
      resultXdr: evidence.resultXdr,
      resultCode: evidence.resultCode,
      ...(envelopeXdr !== undefined ? { envelopeXdr } : {}),
      diagnostic: `getTransaction reported ${expectedStatus} with contradictory TransactionResult code ${evidence.resultCode}; classified conservatively as unknown.`,
    };
  }

  const outcome = expectedStatus === "SUCCESS" ? ("success" as const) : ("failed" as const);
  const verb = expectedStatus === "SUCCESS" ? "confirmed" : "failed";

  return {
    outcome,
    ambiguous: false,
    network,
    txHash,
    getStatus: expectedStatus,
    ...latestLedgerField,
    ...(typeof response.ledger === "number" ? { ledger: response.ledger } : {}),
    ...(typeof response.createdAt === "number" && Number.isSafeInteger(response.createdAt) && response.createdAt > 0
      ? { createdAt: response.createdAt }
      : typeof response.createdAt === "string" && /^\d+$/.test(response.createdAt) &&
          Number.isSafeInteger(Number(response.createdAt)) && Number(response.createdAt) > 0
        ? { createdAt: Number(response.createdAt) } : {}),
    ...(typeof response.applicationOrder === "number"
      ? { applicationOrder: response.applicationOrder }
      : {}),
    ...(typeof response.feeBump === "boolean" ? { feeBump: response.feeBump } : {}),
    resultXdr: evidence.resultXdr,
    resultCode: evidence.resultCode,
    ...(envelopeXdr !== undefined ? { envelopeXdr } : {}),
    diagnostic: `Transaction ${txHash} ${verb} on ledger ${String(response.ledger)} (${evidence.resultCode}).`,
  };
}

function coerceRpcString(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}

function wrapRpcError(operation: string, error: unknown): StellarBoundaryError {
  if (error instanceof StellarBoundaryError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new RpcRequestError(operation, message, { cause: error });
}
