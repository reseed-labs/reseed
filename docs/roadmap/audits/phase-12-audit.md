# Phase 12 audit — Recovery and evidence

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Verdict** — Implemented on the feature branch, pending merge and CI.

| Requirement | Evidence |
|---|---|
| Durable checkpoints | Atomic replacement, file sync, best-effort directory sync and regular-file checks |
| Journal and transaction evidence | Validated locked store, explicit v2 checksum migration and public evidence export |
| Reset detection | Existing checkpoint continuity checks and explicit reset acceptance remain in force |
| Ambiguous submission | Matching terminal RPC evidence can resolve an attempt; uncertain outcomes never authorize replay |
| Partial execution and resume | Recorded intent lineage prevents duplicate value movement; claimable IDs and creation times survive restarts |
| Predicate evaluation | Compare ledger-normalized relative deadlines and evaluate claims at observed ledger time |
| Friendbot | Durable intent before request, no automatic retry and account-existence verification |

Tests include evidence migration and integrity, recovery commands, durable identity binding, predicate evaluation and disposable Quickstart create/claim/resume. A missing historical record or expired RPC retention can require manual investigation. The checksum does not authenticate evidence. Account existence does not establish the origin of funds. See [ADR-0015](../../adr/0015-recovery-evidence.md).
