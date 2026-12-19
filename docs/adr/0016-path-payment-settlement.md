# ADR 0016 · Verify path payment settlement

Proposed for review with #257. This implements the payment-family rule of [ADR 0011](0011-classic-operation-coverage.md) and the checkpoint conditions in [ADR 0007](0007-ledger-as-source-of-truth.md).

## Decision

A path transfer is not observable from balances. Treat it as `unknown` in ordinary reconciliation and read-only verify. For live execution and checkpoint promotion, require a single matching success in the validated history, then read [getTransaction](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction). Match the network, hash, source, sequence and exact operation bytes to the current resolved intent. Require a successful matching operation result paying the destination in the specified asset. Strict send must meet the minimum. Strict receive must deliver the exact amount. The full ordered route and send limit are bound by the operation bytes.

Continue using the original position-based logical and occurrence IDs and normalized fingerprint. There is no journal migration. A changed limit, path, party or asset at a recorded position blocks execution. Preserve the journal and declaration order. Do not reuse a position for another transfer. Extra identical declarations are distinct requested occurrences.

Resolve outstanding attempts by hash before funding. Never resubmit on missing history or an unknown RPC result. A recorded path success blocks another send even if the transaction is no longer visible. If proof has expired, keep the prior checkpoint and investigate using the original evidence. Neither a reset flag nor a balance movement can replace the proof.

## Consequences

A live apply with verified delivery and all other gates satisfied can exit successfully and write a checkpoint. The verification report still shows `ledgerConverged: false` for path transfers. Unresolved histories require inspection. No pathfinding, automatic retry or new manifest field is introduced. The [live exercise](../../test/e2e/quickstart-path-payments.e2e.ts) checks both modes, repeated apply, changed bounds and checkpoint preservation. A second test drops a real disposable submission response, checks the ambiguous journal and missing checkpoint, then uses a fresh CLI process to recover the original hash and measure a single delivery.
