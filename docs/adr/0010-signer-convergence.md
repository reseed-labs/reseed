# ADR-0010: Account Signer, Threshold, and `inflationDest` Convergence

**Status:** Proposed — awaiting review
**Date:** 2026-12-15
**Scope:** Phase 8 (Account Signer and Threshold Convergence)
**Related:** [AGENTS.md](../../AGENTS.md), [ADR-0001: Phase 1 Plan](./0001-phase1-plan.md), [ADR-0006: Deterministic Identity and In-Memory Signing](./0006-deterministic-identity.md), [ADR-0007: Ledger as Source of Truth and Safe Execution](./0007-ledger-as-source-of-truth.md)

---

## 1. Context

Phases 1–7 (`main@e5ce91d`) established three-layer SDK encapsulation (`packages/stellar`), deterministic planning/reconciliation (`packages/core`), intent-first evidence persistence, `reseed apply`, data entries (`dataEntries[]`), and claimable balances (`claimableBalances[]` / `claimableClaims[]`). However, audit of `main@e5ce91d` identified four concrete gaps blocking safe multisig and `accounts[].options` convergence in Phase 8:

1. **`inflationDest` remains unobservable in reconciliation:** [packages/stellar/src/xdr.ts](../../packages/stellar/src/xdr.ts) already decodes `DecodedAccountEntry.inflationDest: string | null`, yet [packages/core/src/reconciler.ts](../../packages/core/src/reconciler.ts) (`compareAccountOptions`) skips comparison and unconditionally emits `UNOBSERVABLE_INFLATION_DEST` (`status: "unknown"`).
2. **Multi-signer `accountOptions` cannot execute live:** [apps/cli/src/execution-requests.ts](../../apps/cli/src/execution-requests.ts) emits `N` separate single-operation `BuildSetOptionsTxInput` requests for `N >= 2` signers, which [apps/cli/src/executor-transaction-adapter.ts](../../apps/cli/src/executor-transaction-adapter.ts) rejects with `MULTI_REQUEST_STEP` (exit `7`).
3. **Unsafe `setOptions` ordering and blind re-application:** `execution-requests.ts` places `thresholds`, `masterWeight`, `flags`, `homeDomain`, and `inflationDest` unconditionally on request index `0` before signers `[1..N-1]` and re-emits all declared fields even when only one field or signer drifted. Raising `highThreshold` or setting `masterWeight: 0` before adding replacement signers can lock out an account mid-execution.
4. **No lockout reachability check or sequential multi-op authorization simulation:** No pure check refuses impossible threshold targets (`totalReachableWeight < requiredThreshold`) or accounts where lowering `masterWeight` breaks downstream plan operations (`trustline`, `payment`, `data`, `claimableBalance`), and [apps/cli/src/ledger-authorization.ts](../../apps/cli/src/ledger-authorization.ts) currently signs/evaluates assuming a single operation per account rather than sequential `SetOptions` transitions or derived co-signer sets when master weight is already `0`.

### Official Stellar Protocol Constraints

Verified against [Stellar Signatures & Multisig](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-and-multisig) and [List of Operations (`SetOptions`)](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options):

- **Signer weights & limits:** Master key weight and additional signer weights range `0..255`; `weight: 0` deletes an additional signer or disables the master key. An account supports at most **20** additional signers.
- **Thresholds & cumulative weight:** `SetOptions` modifying `masterWeight`, thresholds, or any signer requires the account's **high** threshold; `SetOptions` modifying only `setFlags`, `clearFlags`, `homeDomain`, or `inflationDest` requires the **medium** threshold. Authorization passes when the sum of valid signature weights meets or exceeds the required threshold.
- **Sequential multi-operation evaluation:** A classic transaction supports **1 to 100 operations** executed atomically and sequentially in array order (`buildClassicOperationsTransaction` in `@reseed/stellar`). Because operations execute sequentially, an earlier `SetOptions` operation that alters thresholds, signer weights, or `masterWeight` modifies the active authorization requirements for all **subsequent** operations in the same transaction.
- **CAP-0026 (`inflationDest`):** Network-level inflation is deprecated/disabled since CAP-0026; the `inflationDest` account-entry field and `SetOptions.inflationDest` XDR field remain syntactically present on ledger entries and in `@stellar/stellar-sdk@17.5.0`.

---

## 2. Decisions

### D1: Reconcile `inflationDest` Against `DecodedAccountEntry.inflationDest`

- In [packages/core/src/reconciler.ts](../../packages/core/src/reconciler.ts), resolve `options.inflationDest` alias to its target `G...` address using `accountAddressByAlias` and compare strictly against `DecodedAccountEntry.inflationDest`:
  - Target address resolved and `entry.inflationDest === targetAddress`: converged for `inflationDest` (no drift, no `UNOBSERVABLE_INFLATION_DEST`).
  - Target address resolved and `entry.inflationDest !== targetAddress` (including `entry.inflationDest === null`): append drift detail (`inflationDest is "...", expected "..."`).
  - Target address unresolvable (e.g., `env` root seed missing during read-only inspection): classify step `unknown` with `UNOBSERVABLE_INFLATION_DEST` (diagnostic code retained in `ReconcilerDiagnosticCode` for backward compatibility).
- `schemas/reseed.manifest.v1.schema.json` and `accounts[].options.inflationDest` remain account-alias strings; synthetic CAP-0026 warning diagnostics may remain informational without blocking `present` convergence.

### D2: Additive Signer-Set Policy with Explicit `weight: 0` Removals

- Preserve backward-compatible additive convergence by default: `compareAccountOptions()` reconciles every signer listed in `accounts[].options.signers` (`present`, missing, weight mismatch, or `weight: 0` expected removed) **without** silently deleting pre-existing out-of-band co-signers unlisted in the manifest.
- Enforce Stellar's `<= 20` active signer cap during schema/planner validation (counting unique positive-weight declared signers and rejecting overflows deterministically).
- Surface informational/diagnostic notice when extra unlisted positive-weight on-ledger signers exist beyond manifest declarations so operators see full signer state clearly without unexpected destructive deletions.

### D3: Minimal Differential Plan and Lockout-Safe `SetOptions` Ordering

Instead of re-applying every declared `options` field unconditionally, a pure SDK-free helper in `packages/core` computes the **minimal differential `setOptions` operations** from `(observed: DecodedAccountEntry, desired: ManifestAccountOptions)`:

1. **Stage 1 — Add or increase positive-weight signers:** Emit one `setOptions` op per missing signer or signer whose weight needs to increase (`targetWeight > observedWeight`).
2. **Stage 2 — Flags, `homeDomain`, and `inflationDest`:** Bundle drifted `setFlags`, `clearFlags`, `homeDomain`, and `inflationDest` into one `setOptions` op (only fields that actually differ from `DecodedAccountEntry`). Note: clearing `homeDomain` uses `""` when explicitly declared `""`; `inflationDest` only runs when drifted.
3. **Stage 3 — Threshold updates and `weight: 0` signer deletions:**
   - Emit drifted threshold updates (`lowThreshold`, `medThreshold`, `highThreshold`) and signer reductions/deletions (`weight === 0` or `targetWeight < observedWeight`).
   - Raising `highThreshold` MUST run strictly **after** Stage 1 signer additions are applied so newly added signers already contribute weight on-ledger before higher thresholds take effect.
4. **Stage 4 — Reduce `masterWeight` last:** If `masterWeight` decreases (especially `masterWeight: 0`), apply that reduction in the final `setOptions` op of the sequence so all prior Stage 1–3 ops continue benefiting from the initial master-key weight.

When all options already match `DecodedAccountEntry`, emit **zero** operations (`present`).

### D4: Pre-Execution Self-Lockout and Reachability Guards

Before signing or submitting any `accountOptions` mutation, `packages/core` MUST fail closed on demonstrable account-lockout configurations:

1. **Threshold satisfiability check (static + ledger-aware):** Compute the resulting active signer set after applying desired `options.signers` (including pre-existing unlisted `ed25519` signers when observed) and desired `masterWeight`. Only `ed25519` signers + `masterWeight` count toward normal Stellar transaction signatures (`preAuthTx`, `sha256Hash`, and `signedPayload` cannot substitute for `ed25519` threshold weight under `ledger-authorization.ts`). Fail closed if `max(low, medium, high) > maxPossibleEd25519PlusMasterWeight`.
2. **Downstream plan executability guard:** When downstream steps in the same `ExecutionPlan` (`trustline`, `payment`, `dataEntries`, `claimableBalances`, `claimableClaims`) require `source` / operation signatures from account `A`, verify that account `A`'s target post-`accountOptions` weight from available **derived** signers + `masterWeight` can still authorize downstream operations (`medium` or `low`). Reject impossible mid-plan lockouts before execution starts (`SIGNER_LOCKOUT_RISK`).
3. **External-account boundary (ADR-0006 D2):** Never assume `external` signers are locally signable; if an operation requires weight only reachable via external signers, abort deterministically with typed error / `ExternalSignerUnsupportedError` (never forging or bypassing authorization).

### D5: Single Atomic Multi-Operation Execution & Sequential Authorization

- Update `apps/cli/src/execution-requests.ts` and `apps/cli/src/executor-transaction-adapter.ts` so a converged `accountOptions` step with `K >= 1` differential `setOptions` operations maps to **one** `classicOperations` execution request executed atomically via `@reseed/stellar`'s existing `buildClassicOperationsTransaction()` (up to `MAX_OPERATIONS_PER_TRANSACTION = 100`, easily holding all 20 max signers + options).
- Extend `evaluateLedgerAuthorization()` in `apps/cli/src/ledger-authorization.ts`:
  - Accept ordered multi-operation transactions cleanly.
  - Validate sequential threshold progression for `setOptions` operations (simulating in-tx updates to `thresholds`, `masterWeight`, and `ed25519` signers step by step across `operations[]` against a clone of `DecodedAccountEntry` without mutating the caller's entry map).
  - Resolve the **minimal sufficient set of derived signers** for `signTransactionInMemory()` (using derived `ed25519` co-signers registered on-ledger whenever `masterWeight === 0` or `masterWeight < requiredThreshold`, avoiding superfluous signatures that would trigger Stellar `txBadAuthExtra`).

### D6: Evidence, Failure Handling, and Recovery Safety

- **Single attempt per atomic convergence:** Wrapping differential `setOptions` ops in one `buildClassicOperationsTransaction()` envelope preserves the existing one-`ExecutorPreparedTransaction`-per-step evidence model (`TransactionAttemptEvidence` in [apps/cli/src/executor-evidence-store.ts](../../apps/cli/src/executor-evidence-store.ts)) and ensures partial signer mutations never commit halfway across separate transactions.
- **Ambiguous outcomes:** Retain ADR-0007 single-shot `sendTransaction` and fail-closed `unknown` handling; never resubmit automatically. Recovery re-queries `getAccountEntry` read-only (`Ledger as source of truth`), and differential computation automatically emits only remaining uncommitted deltas if an earlier attempt settled or failed.
- **Explicit exclusions:** Interactive/hardware/KMS external co-signing (`external` accounts remain unsupported per ADR-0006 D2), custom WASM auth handlers, and automated removal of unmanifested out-of-band co-signers remain out of scope for Phase 8.

---

## 3. PR Breakdown & Acceptance Criteria

Phase 8 implementation proceeds in small, reviewable PRs:

1. **PR 1 (`phase-8/adr-0010-signer-convergence` — this ADR):** Formalize D1–D6 with official Stellar references.
2. **PR 2 (`phase-8/inflation-dest-and-lockout-reconciliation`):** Implement `inflationDest` drift comparison in [packages/core/src/reconciler.ts](../../packages/core/src/reconciler.ts), 20-signer cap + impossible-threshold lockout validation, and targeted core tests.
3. **PR 3 (`phase-8/deterministic-set-options-planning`):** Implement pure SDK-free differential `setOptions` planner & safe operation ordering + downstream DAG lockout guard in `packages/core` with mutation/failure-path unit tests.
4. **PR 4 (`phase-8/cli-multi-op-set-options-execution`):** Wire multi-op `setOptions` into `execution-requests.ts`, sequential simulation + derived co-signer selection in `ledger-authorization.ts`, and `buildClassicOperationsTransaction` support in `executor-transaction-adapter.ts` (`apply` + `--dry-run`).
5. **PR 5 (`phase-8/e2e-and-completion-audit`):** Add Quickstart E2E signer rotation, threshold raise, `masterWeight: 0` co-signer execution, `weight: 0` removal, and `inflationDest` convergence coverage plus `docs/roadmap/audits/phase-8-audit.md` and `PROGRESS.md` completion update.

Every Phase 8 PR must preserve strict `@stellar/stellar-sdk` encapsulation inside `packages/stellar`, mainnet refusal across all boundaries, zero Horizon dependencies, and zero secret leakage.
