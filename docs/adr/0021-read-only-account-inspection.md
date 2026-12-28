# ADR 0021 · Read-only account inspection

## Decision

Expose `StellarRpcClient.inspectAccount(accountId, assets?)` for readers that need a native balance and declared classic trustlines. The network is selected when creating the client. Verify its identity with [getNetwork](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getNetwork) before querying ledger state.

Read the account and exact asset keys together with one [getLedgerEntries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries) request. Accept up to 199 distinct assets and preserve their first-occurrence order. The method returns one ledger sequence for the whole observation. An empty asset list reads just the account. Matching an asset requires both its code and issuer.

Return public account balance and sequence information plus an entry for each requested trustline. Return null for missing entries. Reject an inconsistent response, including a returned trustline with no account, a duplicate response key, or data that differs from the requested key. Transport and network errors retain the existing Stellar error types. The method uses no seed, optional signer, or executor dependency.

## Compatibility

This is an additive API. Existing single-entry readers keep their behavior. The result covers explicitly requested assets and does not enumerate trustlines or historical state.
