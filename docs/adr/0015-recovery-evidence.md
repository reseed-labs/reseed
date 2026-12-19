# ADR-0015 — Recovery and evidence

**Status:** Phase 12 implementation, pending merge

## Decision

Keep the ledger authoritative for current state and retain an explicit local journal for transaction lineage. Recovery inspection is read-only by default. An explicit resolution may record matching terminal RPC observations and never submits a transaction. Missing or contradictory evidence remains unresolved.

The v2 evidence envelope adds a SHA-256 checksum and a Friendbot funding journal. The checksum detects accidental corruption and provides no authentication. Existing v1 stores remain readable. Explicit migration writes v2 atomically. Keep a protected backup and retain the same store across runs.

Claimable balance creation records its predicted ID and, when available, the confirmed ledger close time. Recovery binds the recorded source, sequence, intent and payload to the current declaration. A confirmed creation whose entry has disappeared is not recreated automatically. Consumption is not attributed to a particular claimant without separate evidence. Relative predicates are compared to their ledger-normalized absolute deadlines using the recorded creation time. Claims are evaluated against the latest observed ledger close time, which can advance before inclusion.

Friendbot requests are journaled before sending. An uncertain request is never automatically repeated. An observed funded account confirms account existence, and cannot establish who funded it.

See the [claimable balance guide](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances) and [RPC transaction lookup](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction).

## Consequences

RPC history is bounded. Operators must investigate unresolved attempts when the required evidence is unavailable. Evidence exports contain public account and transaction metadata and should be handled accordingly. Older tools may not read v2 stores.
