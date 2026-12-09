# 019: Harden Transactional Checkpoint Staging, Promotion & Interrupted-State Recovery Edge Cases (Post-P2-3)

## Goal / why it matters
ADR-0007 D5 mandates that under `--accept-reset` (or multi-wave `reseed apply`), Reseed preserves the pre-reset checkpoint on disk until full ledger convergence and post-run RPC verification succeed, promoting the replacement checkpoint atomically only at the end. Any edge-case crash, mid-write error, stale temp file cleanup, cross-filesystem rename limitation, or incomplete RPC verification must leave the prior baseline byte-for-byte intact without losing durable transaction-evidence records.

**Re-scope (post-P2-3):** P2-3 has merged (PRs #54–#59), and the current implementation already satisfies the ADR-0007 D5.5 minimum (see "Already implemented" below). This issue is retained as **optional hardening beyond that minimum**, not as a blocker for Phase 2 completion. The original P2-3-blocked framing is obsolete.

## Context (links to ADRs, docs, source files)
- Execution governance: [ADR-0007 §2 D5, §4, §7 Criteria 5–8](../adr/0007-ledger-as-source-of-truth.md)
- Checkpoint I/O: [apps/cli/src/io.ts](../../apps/cli/src/io.ts) (`readCheckpointJsonFile`, `writeCheckpointJsonFile`)
- Reset detector: [packages/core/src/reset-detector.ts](../../packages/core/src/reset-detector.ts)
- P2-3 execution evidence and checkpoint promotion are merged on `main` (PRs #54–#59): durable intent-first evidence store (`apps/cli/src/executor-evidence-store.ts`), gated promotion in `apps/cli/src/cli.ts`, and atomic writer in `apps/cli/src/io.ts`.
- Behavior source: [Stellar RPC `getLatestLedger` & `getTransaction`](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLatestLedger)

## Acceptance criteria (testable, checkbox list)

Already implemented on `main` — the ADR-0007 D5.5 minimum, **not** remaining work:

- [x] In-memory checkpoint preparation from the fresh post-execution reconciliation report, held until all promotion-eligibility gates pass.
- [x] Eligibility gates before promotion (successful execution, converged non-payment resources, payment discharge where applicable, no unresolved attempts, reset not inconclusive/unaccepted).
- [x] Destination-directory temporary file with restrictive `0600` permissions, file `fsync`, and atomic rename in `apps/cli/src/io.ts` (`writeCheckpointJsonFile`), with temp cleanup on handled write failures.
- [x] Failure-path checkpoint preservation: mid-execution failures, incomplete RPC verification (`unknown` blocking states), and `--accept-reset` aborts leave the original checkpoint byte-for-byte unchanged (`sha256` equality), while successful convergence promotes atomically. Covered by the existing matrices in `apps/cli/test/cli.test.ts` and E2E Scenarios 3–6.
- [x] Secret sanitization (`sanitizeCliText`/`sanitizeCliOutput`) across CLI diagnostics, including recovery paths.
- [x] `npm run check` and `npm run build` pass completely offline.

Optional hardening — this issue's remaining scope; **not** mandatory ADR-0007 acceptance criteria:

- [ ] Parent-directory `fsync` after checkpoint rename (the evidence store already does best-effort directory sync; the checkpoint writer does not — documented limitation).
- [ ] Stronger parent-directory/symlink TOCTOU protections in the checkpoint writer, matching the evidence store's parent-dir verification, where justified.
- [ ] Crash-window tests around temporary-file creation and rename (e.g. kill during write: orphan temp + old bytes intact; kill after rename: promoted), plus stale `.tmp-*` cleanup/resilience coverage.
- [ ] Dedicated recovery test organization (e.g. `apps/cli/test/checkpoint-promotion-recovery.test.ts`) consolidating the promotion/recovery matrix, and explicit two-phase staged helpers in `apps/cli/src/io.ts` only if the added API complexity is justified by the above.
- [ ] ADR implementation notes appended to [docs/adr/0007-ledger-as-source-of-truth.md](../adr/0007-ledger-as-source-of-truth.md) documenting verified atomic-promotion behavior and remaining durability limitations (without weakening D1–D5).

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `apps/cli/src/io.ts`
- `apps/cli/test/checkpoint-promotion-recovery.test.ts`
- `docs/adr/0007-ledger-as-source-of-truth.md`

**Must NOT touch:**
- `apps/cli/src/paths.ts`, `apps/cli/src/cli.ts`, `apps/cli/test/checkpoint-io-edge-cases.test.ts`, `packages/core/src/reset-detector.ts`

## Independent? (yes/no; if no, name the dependency issue)
yes — optional hardening only; no blocking dependency. The former P2-3 block was resolved when PRs #54–#59 merged. This item is not required for ADR-0007 acceptance.

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run apps/cli/test/checkpoint-promotion-recovery.test.ts
npm run check
npm run build
```

## Out of scope
- Changing core reset-detection invariants in `packages/core/src/reset-detector.ts`
- Storing secret seeds or private keys inside checkpoint/state files

## Complexity: High, with a one-line rationale
Involves transactional filesystem recovery primitives, failure-injection integration tests, and ADR-0007 alignment notes across 3 files (~1–2 days).

## Suggested labels
`complexity: high`, `area: cli`, `area: testing`
