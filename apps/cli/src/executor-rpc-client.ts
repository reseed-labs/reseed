/**
 * Neutral structural RPC client contract for executor composition
 * (P2-3). This leaf module exists to avoid a type-level dependency cycle:
 * `executor-composition.ts` imports the transaction adapter, so the
 * shared client type must live in neither of them. It imports only
 * public types from `@reseed-labs/stellar`.
 *
 * The shape is the exact intersection the adapter and composition need:
 * the adapter's `rpcClient` dependency (network/passphrase verification,
 * ledger authorization reads, exactly-once submission, read-only
 * observation) plus `RpcSourceAccountProvider`'s `getAccountSummary`
 * for live source-sequence resolution. `config` is narrowed to the one
 * field actually read (`name`); production `StellarRpcClient` satisfies
 * this interface structurally with no casts.
 */
import type {
  DecodedAccountEntry,
  DecodedDataEntry,
  DecodedOfferEntry,
  DecodedTrustlineEntry,
  DecodedPoolShareTrustlineEntry,
  DecodedClaimableBalanceEntry,
  IssuedAssetRef,
  RpcAccountSummary,
  RpcNetworkInfo,
  SubmitSignedTransactionInput,
  SupportedNetwork,
  TransactionExecutionResult,
  TransactionObservationResult,
} from "@reseed-labs/stellar";

export interface ExecutorRpcClient {
  readonly config: { readonly name: SupportedNetwork };
  getNetwork(): Promise<RpcNetworkInfo>;
  getAccountEntry(accountId: string): Promise<DecodedAccountEntry | null>;
  getAccountSummary(accountId: string): Promise<RpcAccountSummary | null>;
  getDataEntry?(accountId: string, name: string): Promise<DecodedDataEntry | null>;
  getPoolShareTrustlineEntry?(accountId: string, poolId: string): Promise<DecodedPoolShareTrustlineEntry | null>;
  getTrustlineEntry?(accountId: string, asset: IssuedAssetRef): Promise<DecodedTrustlineEntry | null>;
  getClaimableBalance?(id: string): Promise<DecodedClaimableBalanceEntry | null>;
  getOffer?(sellerId: string, offerId: string): Promise<DecodedOfferEntry | null>;
  sendSignedTransaction(
    input: SubmitSignedTransactionInput,
  ): Promise<TransactionExecutionResult>;
  getTransactionStatus(txHash: string): Promise<TransactionObservationResult>;
}
