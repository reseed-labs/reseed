# ADR-0012 · Versioned offer declarations

**Status** Proposed for Phase 9 T3

## Context

[The version policy](../manifest-specification.md#8-schema-evolution--changelog) freezes published contracts. Data entries, claimable balances, sequence bumps, trustline flags and path payments nevertheless shipped under v1. Older readers reject those additions. Another change to the same integer would leave users unable to tell which schema accepts an offer.

## Decision

Keep the current v1 reader and schema. Introduce integer version 2 for the optional `offers` collection. Publish the v2 schema beside v1 and reuse v1 property definitions by relative reference. Keep both files together for offline validation. Each version has its own strict list of root keys. Unknown versions and unknown fields fail validation.

Existing v1 files need no migration. To opt in, change only the version to 2 and validate before adding offers. A v2 file without offers uses the same resource rules and execution plan as v1. The reader preserves the declared version. Never drop offers to make a file work with a v1 reader. This decision leaves checkpoints, attempt history, addresses and seed derivation unchanged.

## Offer intent and safety

Each declaration requires a globally unique alias, a seller account and distinct selling and buying assets. The alias distinguishes independent create intents even for identical terms. For managed operations an explicit string ID of `"0"` requests creation. A positive ID pins the expected target for an update or cancellation. Reject multiple changes to one seller and positive ID within a manifest. Passive creation cannot name a target. Follow the [Stellar operation definitions](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations) for the amount field and price direction. Preserve the two decimal integer strings in a price without rounding or inversion.

Core planning includes offer dependencies. Read-only reconciliation accepts caller-supplied results bound to recorded attempts and checks the exact standing entry. Missing or changed entries remain unknown. The CLI blocks manifests containing offers until [ADR-0011 D4](0011-classic-operation-coverage.md#d4-offer-identity-is-evidence-derived-never-predicted) is implemented end to end. A declared ID alone cannot authorize an update or cancellation.

The CLI evidence loader matches the recorded payload fingerprint, seller, operation and network, then checks the signed envelope against the declared assets, amount and price. RPC lookups occur after the evidence-store lock is released. The loader is connected to post-execution reconciliation for future offer execution. The execution gate remains closed.

The request mapper requires payment opt-in and either scheduler authorization for creation or verified standing identity for a targeted operation. The transaction adapter records the same intent fingerprint used by the evidence loader and checks payment opt-in again at submission. Scheduler integration and CLI enablement remain pending.

The core scheduler rejects caller-supplied offer actions until offer attempt-history scheduling is available. Verified present offers can be skipped.

Before live execution, require a matching recorded intent and confirmed result for the same network, seller and operation. Bind the signed envelope, hash and operation index to that evidence. A deleted effect may also indicate an immediate fill. Missing evidence, a changed payload or an absent ledger entry must never trigger blind creation or replay.
