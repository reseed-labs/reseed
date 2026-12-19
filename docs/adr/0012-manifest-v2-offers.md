# ADR-0012 · Versioned offer declarations

**Status** Proposed for Phase 9 T3

## Context

[The version policy](../manifest-specification.md#8-schema-evolution--changelog) freezes published contracts. Data entries, claimable balances, sequence bumps, trustline flags and path payments nevertheless shipped under v1. Older readers reject those additions. Another change to the same integer would leave users unable to tell which schema accepts an offer.

## Decision

Keep the current v1 reader and schema. Introduce integer version 2 for the optional `offers` collection. Publish the v2 schema beside v1 and reuse v1 property definitions by relative reference. Keep both files together for offline validation. Each version has its own strict list of root keys. Unknown versions and unknown fields fail validation.

Existing v1 files need no migration. To opt in, change only the version to 2 and validate before adding offers. A v2 file without offers uses the same resource rules and execution plan as v1. The reader preserves the declared version. Never drop offers to make a file work with a v1 reader. This decision leaves checkpoints, attempt history, addresses and seed derivation unchanged.

## Offer intent and safety

Each declaration requires a globally unique alias, a seller account and distinct selling and buying assets. The alias distinguishes independent create intents even for identical terms. For managed operations an explicit string ID of `"0"` requests creation. A positive ID pins the expected target for an update or cancellation. Reject multiple changes to one seller and positive ID within a manifest. Passive creation cannot name a target. Follow the [Stellar operation definitions](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations) for the amount field and price direction. Preserve the two decimal integer strings in a price without rounding or inversion.

Core planning includes offer dependencies and uses the unique offer alias for stable step identity. The CLI loads validated attempt history before reconciliation. A first create requires payment opt-in and no conflicting history. An update or cancellation requires a seller-bound historical transaction result and an exact live offer entry. The adapter rechecks the target and payment opt-in before submission, and rechecks attempt history under the evidence lock.

The [transaction result](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction) and signed envelope establish identity. The [exact ledger read](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries) establishes current standing terms. A confirmed cancellation with a deleted effect is complete. A deleted effect for a create or nonzero update can represent an immediate fill and cannot establish a standing offer. Missing evidence, partial fills and changed standing terms remain unknown and never trigger automatic replay.

Keep historical offer intents in the manifest when adding new creates for the same seller. A removed intent can represent an accidental rename and blocks creation. A new alias denotes a distinct intent. Use a new alias for a targeted change to a previously created offer. A target must have been created or updated in the same evidence store, and its historical RPC result must still be available. Terminal failures require explicit payment reauthorization before another attempt.
