# ADR-0010: Account Signer, Threshold, and `inflationDest` Convergence

**Status:** Merged in [#157](https://github.com/reseed-labs/reseed/pull/157).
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

Verified against [Stellar Signatures & Multisig](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig) and [List of Operations (`SetOptions`)](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options):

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
   Apply both masks to the observed account flags for each operation before checking the result. [Stellar requires revocability when clawback is enabled](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options). If the operation would violate that rule, return `INVALID_RESULTING_ACCOUNT_FLAGS` and withhold the entire account options update. Never add undeclared flags, change trustline permissions or split a valid pair. Preview, preparation and submission use the same projection.
3. **Stage 3 — Threshold updates and `weight: 0` signer deletions:**
   - Emit drifted threshold updates (`lowThreshold`, `medThreshold`, `highThreshold`) and signer reductions/deletions (`weight === 0` or `targetWeight < observedWeight`).
   - Raising `highThreshold` MUST run strictly **after** Stage 1 signer additions are applied so newly added signers already contribute weight on-ledger before higher thresholds take effect.
4. **Stage 4 — Reduce `masterWeight` last:** If `masterWeight` decreases (especially `masterWeight: 0`), apply that reduction in the final `setOptions` op of the sequence so all prior Stage 1–3 ops continue benefiting from the initial master-key weight.

When all options already match `DecodedAccountEntry`, emit **zero** operations (`present`).

### D4: Pre-Execution Self-Lockout and Reachability Guards

1. **Ledger-aware reconciliation.** Project the declared changes onto the observed signer set. Count each positive signer once, preserve unlisted signers and add the resulting master weight once. Reject any intermediate state with more than 20 additional signers, an account already without signing weight or projected total weight below `max(1, low, medium, high)`. Report `SIGNER_LOCKOUT_RISK` with no update. A signer alias that cannot be resolved leaves the step `unknown` with no action.

   The minimum of one is a Reseed safety rule. [Stellar's multisignature guide](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig) explains why a zero-weight master cannot sign even when all thresholds are zero. Authorization of the current envelope alone cannot establish that the next transaction can succeed.

   All signer types count toward possible protocol weight. If Ed25519 weight alone is insufficient, report `NON_ED25519_AUTHORIZATION_REQUIRED` as information. Actual execution still requires sufficient locally available derived keys. The pure `assessSetOptionsSafety(observed, operations)` function projects ordered, resolved changes at reconciliation, preview, preparation and submission. Its `safe` result covers final signer count and reachable weight. The adapter separately checks who can authorize each operation.
2. **Downstream steps.** `downstreamAuthorizationRequirements(plan)` pairs each source's account options with subsequent steps in executor order (wave, then plan order). The [transaction source needs low authorization](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig). [Operation thresholds](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations) depend on the operation. Sequence bumps use the account, trustline flags use the issuer, and claims use the claimant, all at low. Both path payment modes use the sender at medium, as do ordinary payments. Account creation uses the funder, trustlines use the holder, data uses its account and balance creation uses the first account, all at medium. The planner retains its medium check for SAC declarations.

   When the master weight is explicit, the planner compares declared signer weight of all types against each applicable declared threshold. A shortfall produces `PLAN_INVALID_INPUT` citing `SIGNER_LOCKOUT_RISK`. This conservative check cannot credit unlisted signers without an observation.

   Preview and preparation also check local signing capability against the fresh account, projected thresholds and pending steps. Ordinary transactions currently use only the derived source master. Refuse the change if its weight would be below one, the low threshold or the operation threshold. A present step imposes no local signing requirement. Payment intents still count even when reconciliation returns no action. This check never grants permission to send a payment. SetOptions may use unlisted derived signers observed on the account. Above 12 derived candidates it checks a deterministic greedy selection and may conservatively refuse a signable combination.
3. **External accounts (ADR-0006 D2).** Never assume an external signer is available locally. If the required authorization depends on external keys, execution must stop.

### D5: Single Atomic Multi-Operation Execution & Sequential Authorization

- Update `apps/cli/src/execution-requests.ts` and `apps/cli/src/executor-transaction-adapter.ts` so a converged `accountOptions` step with `K >= 1` differential `setOptions` operations maps to **one** `classicOperations` execution request executed atomically via `@reseed/stellar`'s existing `buildClassicOperationsTransaction()` (up to `MAX_OPERATIONS_PER_TRANSACTION = 100`, easily holding all 20 max signers + options).
- Extend `evaluateLedgerAuthorization()` in `apps/cli/src/ledger-authorization.ts`:
  - Accept ordered multi-operation transactions cleanly.
  - Validate sequential threshold progression for `setOptions` operations (simulating in-tx updates to `thresholds`, `masterWeight`, and `ed25519` signers step by step across `operations[]` against a clone of `DecodedAccountEntry` without mutating the caller's entry map).
  - Resolve the **minimal sufficient set of derived signers** for `signTransactionInMemory()` (using derived `ed25519` co-signers registered on-ledger whenever `masterWeight === 0` or `masterWeight < requiredThreshold`, avoiding superfluous signatures that would trigger Stellar `txBadAuthExtra`).

### D6: Evidence, Failure Handling, and Recovery Safety

- **Fresh state at preparation and submission.** Preview and preparation compute the differential and take the source sequence from the same [ledger entry read](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries). An explicit sequence must match. Check every signer alias, including removals. Preserve the exact ordered operations and a private copy of the relevant account fields with the signed envelope. Before recording intent, evaluate that envelope against the fresh authorization read. Block any change in source identity, sequence, signers, thresholds, flags, domain or inflation destination. Reconciliation must run again to produce a different transaction. Concurrent ledger changes after this read remain possible.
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
