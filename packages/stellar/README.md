# `@reseed-labs/stellar`

Sole `@stellar/stellar-sdk` encapsulation package for **Reseed** (pinned to `@stellar/stellar-sdk` `17.5.0`).

## Governance Guarantees (`AGENTS.md`)

- **Supported networks only:** `quickstart`, `testnet`, and `futurenet`.
- **Mainnet refusal:** Rejects `mainnet` / `pubnet` network names, `Networks.PUBLIC` / mainnet network ID hash, and mainnet-like RPC URLs.
- **RPC only:** Wraps `@stellar/stellar-sdk` `rpc.Server` (`getHealth`, `getNetwork`, `getLatestLedger`, `getLedgerEntries`). Horizon endpoints and SDK imports are forbidden.
- **Base64 XDR only:** Uses base64 XDR decoding via `@stellar/stellar-sdk`; `xdrFormat: "json"` is forbidden.
- **Secret hygiene:** `StellarBoundaryError`, `sanitizeErrorMessage`, and `sanitizeErrorCause` strip `S...` secret seeds, Bearer tokens, URL userinfo, query strings, and raw HTTP client objects across both surfaced messages and nested `cause` chains.

## Public Surface

### Network & RPC Client (Task 2)

- `SUPPORTED_NETWORKS`, `resolveNetworkConfig`, `assertSupportedNetworkName`, `assertNotMainnetPassphrase`, `assertNetworkPassphraseMatches`, `getExpectedPassphrase`, `redactUrl`
- `StellarRpcClient` (`getHealth`, `getNetwork`, `getLatestLedger`, `getAccountSummary`, `getAccountEntry`, `getTrustlineEntry`, `getDataEntry`, `getClaimableBalanceEntry`, `getClaimableBalance`, `getContractDataEntry`, `getLedgerEntriesBase64`, `verifyReady`)
- `StellarRpcClient` accepts an optional request timeout from 1 through 2,147,483,647 whole milliseconds. Invalid values fail during construction.
- Typed errors: `StellarBoundaryError`, `MainnetRefusedError`, `UnsupportedNetworkError`, `NetworkMismatchError`, `InvalidRpcUrlError`, `InvalidInputError`, `UnsupportedLedgerEntryError`, `RpcRequestError`, `FriendbotRequestError`, `SourceAccountNotFoundError`, `ExternalSignerUnsupportedError`, `PaymentOptInRequiredError`

### Base64 XDR Builders & Decoders

- **LedgerKey builders (base64 XDR):** `buildAccountLedgerKeyBase64`, `buildTrustlineLedgerKeyBase64`, `buildDataLedgerKeyBase64`, `buildOfferLedgerKeyBase64`, `buildClaimableBalanceLedgerKeyBase64`, `buildContractDataLedgerKeyBase64`, `buildContractInstanceLedgerKeyBase64`
- **LedgerKey decoder:** `decodeLedgerKeyBase64` -> `DecodedLedgerKey`
- **LedgerEntryData decoders:** `decodeLedgerEntryDataBase64`, `decodeAccountEntryBase64`, `decodeTrustlineEntryBase64`, `decodeDataEntryBase64`, `decodeOfferEntryBase64`, `decodeClaimableBalanceEntryBase64`, `decodeContractDataEntryBase64`
- **Result XDR decoder:** `decodeClaimableBalanceResultIdHex` (extracts a v0 72-hex BalanceID only from a successful `TransactionResult` XDR)
- **Domain DTOs (zero `@stellar/stellar-sdk` type leakage):** `IssuedAssetRef`, `ClassicAssetRef`, `ContractDataDurability`, `ContractDataKeyInput`, `DecodedAccountEntry` (includes `inflationDest: string | null`), `DecodedTrustlineEntry`, `DecodedDataEntry`, `DecodedOfferEntry`, `DecodedOfferResult`, `DecodedClaimableBalanceEntry`, `DecodedClaimant`, `DecodedClaimPredicate`, `DecodedContractDataEntry`, `DecodedContractInstance`, `DecodedContractExecutable`, `DecodedLedgerEntryData`, `DecodedLedgerKey`
- Unsupported entry variants (`liquidityPool`, `contractCode`, `configSetting`, `ttl`, `trustline:assetTypePoolShare`) throw `UnsupportedLedgerEntryError`; non-canonical/malformed base64, invalid XDR, and invalid durability values throw sanitized `InvalidInputError`.

#### Offer identity (Phase 9 T3)

`decodeOfferResultBase64(resultXdr, operationIndex)` reads one zero-based operation from the [RPC transaction result](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction). It accepts successful classic buy, sell and passive sell results. A created or updated offer includes the standing entry. A deleted effect has no entry or ID. A failed transaction, wrong operation, missing index or malformed XDR raises `InvalidInputError`. The `operationType` field identifies the result arm. Quickstart can return `manageSellOffer` for a signed [passive creation](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-passive-sell-offer). Bind the transaction hash, signed operation at that position and seller to the intended attempt. For a standing passive creation also verify the passive flag in the result and the ledger entry.

Use `buildOfferLedgerKeyBase64(sellerId, offerId)` with `getLedgerEntriesBase64` and `decodeOfferEntryBase64` for an [exact ledger lookup](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries). Compare the returned seller and ID with the request. IDs are positive signed 64-bit decimal strings. Zero is reserved for creation. The ledger stores the remaining sell amount in stroops and the price as an exact ratio `{ n, d }` in buying units per unit sold. These codecs alone do not enable manifest or CLI offer execution.

`bindOfferEvidence` checks a successful [RPC transaction response](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction) against the recorded transaction hash, seller, operation index, kind and target ID. Supply the hash from the prepared attempt and the envelope and result from the same trusted RPC response. The result XDR has no independent transaction hash. A deleted effect has no standing ID and can indicate a full fill. The helper does not authorize execution or establish that a standing offer still exists.

`StellarRpcClient.getOffer(sellerId, offerId)` reads one exact ledger key and verifies the returned seller and ID. It returns `null` for an absent entry and propagates RPC or decoding errors.

### Deterministic Derivation (`reseed-kdf-v1`, Task 4)

- **Constants:** `RESEED_KDF_VERSION`, `RESEED_KDF_MIN_SEED_BYTES`, `RESEED_KDF_ALIAS_PATTERN`
- **Public derivation functions:** `deriveAccountPublicKey`, `deriveContractSalt`, `deriveContractId`, `deriveSacId`
- **Secret isolation:** Uses Node.js `crypto.hkdfSync` (`SHA-256`) with strict domain separation (`reseed:v1:account:<network>:<alias>` and `reseed:v1:salt:<network>:<alias>`). Raw seeds and `Keypair` instances exist strictly in memory inside `@reseed-labs/stellar` and are never exposed in public exports, DTOs, logs, or error messages.

### Friendbot Client (Task 5, test-only networks)

- **Public surface:** `FriendbotClient`, `validateFriendbotUrl`, `computeBackoffDelayMs`, `DEFAULT_FRIENDBOT_URLS`, `FriendbotRequestError`, and configuration/result DTOs (`FriendbotClientOptions`, `FriendbotFundingResult`, `FriendbotNetworkProvider`).
- **Supported networks only:** Exclusively `quickstart`, `testnet`, and `futurenet` (refuses `mainnet` / `pubnet` and Horizon hosts; forbids insecure remote HTTP).
- **Endpoint resolution order:** (1) explicit validated `friendbotUrl`, (2) `rpcClient.getNetwork().friendbotUrl` (with passphrase + mainnet validation), (3) documented defaults (`http://localhost:8000/friendbot`, `https://friendbot.stellar.org/`, `https://friendbot-futurenet.stellar.org/`) unless `allowDefaultFallback: false`.
- **Quickstart 502/503 warmup retry policy:** Bounded exponential backoff (`baseDelayMs=500`, `maxDelayMs=4000`, default `maxRetries=5`, hard max `10`) applies strictly to HTTP `502` and `503` on `quickstart`. Unrelated HTTP errors (`400`, `404`, `429`, `500`, `504`), timeouts (`timeoutMs` default `10_000`ms), transport failures, and `testnet`/`futurenet` requests never enter warmup retry loops.
- **Usability & security:** Uses `redirect: "error"` to block unvalidated HTTP redirects, validates `computeBackoffDelayMs` bounds (`0..MAX_FRIENDBOT_DELAY_MS`), and returns `FriendbotFundingResult` with `accountVerifiedOnLedger: false` (HTTP acceptance does not prove on-ledger account usability; verify via `StellarRpcClient.getAccountEntry`). Raw response bodies, account addresses, `S...` seeds, Bearer tokens, URL credentials, query strings, and raw HTTP request/response objects are never exposed in DTOs or errors.

### Classic Operations & SAC Deployer (unsigned only)

- **Single-operation builders:** `buildCreateAccountTransaction`, `buildSetOptionsTransaction`, `buildChangeTrustTransaction` (issued assets only, `"0"` limit removes zero-balance trustlines), `buildPaymentTransaction` (native XLM + issued assets), `buildManageDataTransaction` (UTF-8 / binary values `<= 64` bytes or deletion), `buildCreateClaimableBalanceTransaction` (returns predicted v0 `predictedBalanceIdHex`), and `buildClaimClaimableBalanceTransaction`.
- **Offer builder (Phase 9 T3)**. `buildOfferTransaction` accepts a `BuildOfferTxInput`. Use `kind: "manageBuyOffer"` with `buyAmount` or `kind: "manageSellOffer"` with `amount`. Pass `offerId: "0"` explicitly for creation or an existing positive ID for an update. Zero amount cancels an existing offer. `createPassiveSellOffer` takes `amount` and rejects an ID. Use distinct assets and a positive int32 ratio `price: { n, d }`. Buy prices are selling units per unit bought. Sell prices are buying units per unit sold. See the [official operation definitions](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations).
- **Claimable balances.** An unsigned single-create preview predicts the BalanceID. A classic batch containing a creation needs `allowPayments: true`. Signing and both RPC submission methods require independent authorization for creation. Claiming an existing balance remains a receipt.
- **Offer authorization**. Single-offer construction is unsigned. Batches containing any offer, signing and submission each require `allowPayments: true`, including cancellation. The builder cannot validate ownership, available liquidity or an evidence store. The [Quickstart test](../../test/e2e/quickstart-offers.e2e.ts) exercises the package directly using a disposable issuer and buyer. CLI and manifest offer execution remain unavailable.
- **Multi-operation classic builder (P2-1):** `buildClassicOperationsTransaction` builds an ordered unsigned classic transaction containing `1` to `MAX_OPERATIONS_PER_TRANSACTION` (`100`) classic operations from `ClassicOperationInput`, validates total `uint32` fee scaling (`feeStroopsPerOperation * operationCount <= 4294967295`), rejects Soroban operations (e.g. SAC deployment per Stellar's 1-op Soroban rule), and requires explicit `allowPayments: true` for batches with payments, path payments or offers. Returns `MultiOperationTransactionResult` (`signed: false`, `submitted: false`).
- **SAC deployment builder:** `buildDeploySacTransaction` wraps `Operation.createStellarAssetContract` for native XLM and issued assets, deriving `expectedSacId` via `deriveSacId` and returning `SacDeploymentTransactionResult`.
- **Unsigned-only lifecycle:** All builders output plain, SDK-free `UnsignedTransactionResult` or `MultiOperationTransactionResult` (`signed: false`, `submitted: false`) with base64 `TransactionEnvelope` XDR (`tx.toXdr()`), explicit transaction `sourceAccount` vs optional `operationSource`, exact decimal-string precision via `BigInt` stroop validation (`parseStellarAmountString`, max 7 decimals, never floating-point), `feeStroops` (`100..4294967295` per op, default `"100"`), and `timeoutSeconds` (`0` = infinite, default `300`).
- **Source account & sequence loading:** Accepts either an explicit `{ kind: "snapshot", accountId, sequence }` (`accountSequenceBefore`, incremented by `1` for `transactionSequence`) or `{ kind: "rpc", accountId, rpcClient }` loading via `StellarRpcClient.getAccountSummary` (RPC `getLedgerEntries`, never Horizon). Missing accounts throw `SourceAccountNotFoundError` and RPC errors propagate untouched.
- **Explicit exclusions:** Does not simulate (`simulateTransaction`), deploy custom WASM, invoke arbitrary contracts, or perform CLI `apply`/`export`.

### In-Memory Signing & Bounded RPC Submission (P2-2)

- **In-memory signing (`signTransactionInMemory`):** Decodes base64 classic `TransactionEnvelope` XDR, derives ephemeral Ed25519 keys strictly inside `@reseed-labs/stellar` via `reseed-kdf-v1`, wipes intermediate `ikm` and `derivedBytes` buffers with `.fill(0)` in `finally` blocks (best-effort only under JavaScript/V8 string and GC semantics; never claims process-wide heap erasure), and returns a plain `SignedTransactionResult` (`signed: true`, `submitted: false`, `authorizationVerified: false`, exact `signerPublicKeys`). Never exposes `Keypair`, `S...` seeds, raw private bytes, or `rootSeed`.
- **External signers (ADR-0006 D2):** `"external"` signer inputs abort before signing with typed `ExternalSignerUnsupportedError`. The error's `alias` is scrubbed in place with the same sanitizer as its message, stack, and cause chain (including candidate root-seed values) before `signTransactionInMemory` rethrows, so secret-shaped alias text never surfaces from the signing boundary.
- **RPC submission & bounded polling (`StellarRpcClient`):**
  - `sendSignedTransaction` calls Stellar RPC `sendTransaction` at most **once** (`MAX_SEND_TRANSACTION_RETRIES = 0` permanently).
  - `getTransactionStatus` queries `getTransaction` via base64 XDR responses (never RPC JSON views).
  - `submitAndPollTransaction` sends once and polls `getTransaction` strictly on `PENDING` or `DUPLICATE` within bounded `pollIntervalMs`, `maxPollAttempts`, and `timeoutMs`.
  - Outcomes distinguish `"success"`, `"failed"` (only when reliable `TransactionResult` evidence is present), `"pending"` (`PENDING`/`DUPLICATE` or bounded `NOT_FOUND` exhaustion — never treated as proof the transaction was never submitted), and `"unknown"` (`TRY_AGAIN_LATER`, incomplete `ERROR`/`FAILED`, hash mismatches, or RPC/transport errors). Blind resubmission is prohibited (`resubmissionProhibited: true`).
  - **Agreement-based classification:** `getTransactionStatus` reports `success` only when status `SUCCESS` agrees with a `txSuccess` `TransactionResult` code, and `failed` only when status `FAILED` carries a non-`txSuccess` code; missing or contradictory evidence resolves to `unknown` (`ambiguous: true`). `sendSignedTransaction` applies the same rule to `ERROR`: no reliable evidence, or a contradictory `txSuccess` code, is `unknown`; any other result code is `failed`.
- **Payment opt-in at every boundary (ADR-0007 D3):** Both `signTransactionInMemory` and submission (`sendSignedTransaction` / `submitAndPollTransaction`) decode envelope XDR independently and throw `PaymentOptInRequiredError` if any `payment` operation lacks explicit `allowPayments: true`.

## Detailed Documentation

- [CLI Usage Guide](../../docs/cli-usage.md)
- [Quickstart & CI Guide](../../docs/quickstart-ci.md)
