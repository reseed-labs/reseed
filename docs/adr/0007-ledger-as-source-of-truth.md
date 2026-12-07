# ADR-0007: Ledger as Source of Truth and Safe Execution

**Status:** Accepted
**Date:** 2026-12-04
**Scope:** Phase 2 (Classic Ledger Layer)
**Related:** [AGENTS.md](../../AGENTS.md), [ADR-0001: Phase 1 Plan](./0001-phase1-plan.md), [ADR-0006: Deterministic Identity and In-Memory Signing](./0006-deterministic-identity.md)

---

## 1. Context

Phase 1 delivered deterministic DAG planning, ledger-as-truth reconciliation against Stellar RPC (`packages/core`), atomic local checkpoint management (`apps/cli`), and Quickstart network reset detection—all without submitting transactions or trusting mutable local state as ledger truth.

As Reseed moves into Phase 2 (Classic Ledger Layer) to sign and submit classic Stellar ledger transactions (`createAccount`/funding checks, trustlines, account options/signers, and payments), execution introduces irreversible on-ledger effects, network timeouts, and partial failures across multi-step DAGs. Naive execution logic can double-pay recipients, silently discard reset evidence, or corrupt local checkpoint history.

This ADR defines Phase 2 governance for payment safety, execution CLI verbs, reset recovery, reconciliation classifications, and interrupted-run recovery.

## 2. Decisions

### D3: Payment Execution Requires Explicit Opt-In and Never Relies on Balance Inference or Auto-Retry

1. **Explicit opt-in flag (`--allow-payments`):** Classic XLM or issued-asset payments are non-idempotent state transitions. Without `--allow-payments`, Reseed MUST NOT sign or submit payment operations; planned payments remain blocked/previewed with clear diagnostics explaining the opt-in requirement.
2. **Never infer payment completion from balances:** Account XLM balances and trustline balances reflect cumulative net balance changes (including prior unrelated transfers, fees, or subsequent spending). Reconcilers MUST NEVER classify a manifest payment as `present` or `missing` from recipient balance snapshots alone.
3. **Never auto-retry ambiguous submissions or timeouts:** If Stellar RPC `sendTransaction` or `getTransaction` polling times out, returns an indeterminate/pending status after submission, or disconnects before a terminal ledger result is observed, Reseed MUST NOT automatically resubmit or repeat the transaction (whether with the same or bumped sequence number). An ambiguous payment remains unresolved until transaction-specific evidence establishes its terminal outcome on-ledger.
4. **Preserve transaction evidence:** Whenever a payment or mutation transaction is submitted, Reseed MUST capture and surface durable transaction evidence (transaction hash, source account, sequence number if built/submitted, target ledger/window, and observed RPC terminal or pending status) so operators can verify outcomes out-of-band on the ledger.
5. **Memo alone is NOT proof:** Transaction memos are non-unique, optional user-supplied payloads and can collide across independent transfers or fail to capture asset/amount/recipient semantics cleanly. Memo equality alone MUST NOT be treated as sufficient proof of idempotency or completed manifest payment attribution without verified on-ledger transaction evidence.
6. **Keep resource reconciliation and payment execution separate across resets and interruptions:** Resource reconciliation decisions (classifying accounts, trustlines, signers, or options) and payment execution decisions MUST remain strictly separate. Discovering `missing` or `drifted` non-payment resources MUST NOT authorize retrying or re-submitting a payment, and Reseed MUST NOT automatically repeat a payment after a timeout, `--accept-reset` recovery, or interrupted run.

### D4: `reseed apply` Is Canonical; `reseed seed` Is a Deprecated Alias

1. **`apply` is the canonical execution command:** Starting in Phase 2, `reseed apply` is the canonical CLI command for planning, reconciling, signing, and executing manifest mutations against live Stellar RPC.
2. **`seed` remains a deprecated alias:** `reseed seed` MUST remain supported throughout Phase 2 as a deprecated alias delegating to the exact same execution pipeline, flags, safety guards (including `--allow-payments`, `--accept-reset`, `--dry-run`, atomic checkpoints, and secret redaction), and exit codes as `apply`, while emitting a structured/non-secret deprecation notice steering users to `reseed apply`.

### D5: Network Reset Handling Uses Safe-Abort Default and Transactional Checkpoint Promotion

1. **Safe-abort default:** Reset detection MUST follow the existing invariant in `packages/core/src/reset-detector.ts` and MUST NOT weaken or modify existing reset-detection behavior: missing expected ledger entries, accounts, or contracts alone do **NOT** prove a network reset. Establishing a reset requires sufficient conflicting historical or network-generation evidence against the prior checkpoint (such as conflicting ledger IDs at the same sequence, ledger sequence regression, or other conflicting historical/network-generation indicators). When such reset detection triggers, execution MUST abort safely by default before submitting mutations or overwriting the checkpoint.
2. **Explicit recovery flag (`--accept-reset`):** Proceeding after a detected reset MUST require explicit `--accept-reset` opt-in.
3. **Preserve old checkpoint until convergence:** Passing `--accept-reset` MUST NOT delete or overwrite the existing checkpoint before live work succeeds. The existing checkpoint serves as audit evidence and rollback safety if recovery fails mid-run.
4. **Reconcile against live RPC state:** Under `--accept-reset`, Reseed MUST re-query live Stellar RPC ledger entries for all manifest resources rather than assuming a completely empty ledger (for example, partially pre-funded or partially seeded quickstart state).
5. **Stage and atomically promote replacement checkpoint ONLY after full convergence and verification:** Any new checkpoint produced after `--accept-reset` MUST be staged in memory or in a temporary file in the destination directory and atomically promoted (via atomic rename with restrictive `0600` permissions) **only after** all planned actions converge and post-execution live RPC verification passes with zero unresolved/blocking `missing`, `drifted`, or `unknown` required states.
6. **Failed or incomplete run preserves old checkpoint:** If an `--accept-reset` execution fails, aborts on a blocking diagnostic, or encounters incomplete/ambiguous RPC verification, the previously existing checkpoint file on disk MUST remain untouched.

### D6: Transaction Attempt Evidence, Intent Persistence, and Payment Re-authorization *(clarifies D3.4 and D5.5)*

This decision clarifies D3.4 and D5.5 only. It MUST NOT be interpreted as weakening any existing requirement in ADR-0006 or in D3–D5 above.

1. **Pre-submission intent persistence:** Before the first `sendTransaction` call for any executor-submitted transaction, Reseed MUST durably persist an intent record containing at minimum the transaction hash, source account, transaction sequence, operation types, and preparation timestamp. If intent persistence fails, Reseed MUST NOT submit the transaction.
2. **Blocking attempt stages:** An attempt in an intent-recorded, pending, or ambiguous/unknown stage, and any attempt with terminal success evidence, MUST block re-execution of the same payment or operation identity. Such attempts may only be advanced by read-only transaction-specific RPC resolution; they MUST NEVER be advanced by rebuilding or resubmitting a transaction. A `NOT_FOUND` observation MUST NEVER authorize resubmission, because it is not proof that the transaction was never submitted. An ambiguous attempt MUST halt subsequent mutations in the run. Payment identity MUST NOT be derived from the canonical payload alone. Every payment attempt MUST record three separately verified components: a stable logical payment intent identifier tied to the manifest payment operation/resource identity and independent of declaration order, account or asset alias spelling, and amount formatting; a canonical payload fingerprint covering the resolved source public key, destination public key, canonical asset, and stroop-normalized amount; and a deterministic occurrence identifier distinguishing intentionally identical payment operations in the same manifest. Attempt history MUST be keyed by the logical intent identifier and occurrence identifier, with the payload fingerprint recorded for comparison. If a previously recorded intent and occurrence are presented with a different payload fingerprint, execution MUST fail closed and MUST NOT silently classify the payment as new; proceeding requires an explicit, documented authorization path that preserves the prior attempt history. A change to the actual parties, asset, or amount under a previously recorded intent is therefore a blocking identity conflict, not a new payment.
3. **Terminal failure and deliberate re-authorization:** An attempt with terminal failure evidence MUST NOT be retried in the same run and MUST NEVER be retried automatically. A new attempt for the same payment MAY be created only by a later, deliberate invocation with `--allow-payments` after transaction-specific evidence proves the previous attempt reached terminal failure. All prior attempt history MUST be preserved, and the new attempt MUST increment the attempt number.
4. **Checkpoint promotion with payments:** A payment step's reconciliation status remains `unknown`. For checkpoint promotion only, that status is discharged if and only if every payment step in the plan has terminal success evidence for its current payment identity — from the current run or a prior recorded lineage — and all required non-payment steps verify as converged after execution. Otherwise, the previous checkpoint MUST be preserved unchanged.
5. **Evidence-store integrity and hygiene:** A corrupt, mismatched, or inaccessible transaction-evidence store MUST block mutation (fail closed) and MUST NEVER be silently reset or discarded. The store MUST NOT contain root seeds, secret keys, or signed or unsigned transaction XDR. Concurrent execution processes targeting the same evidence store MUST fail closed via an exclusive lock. Atomic rename alone MUST NOT be represented as a power-loss durability guarantee; implementations SHOULD use best-effort directory synchronization where available and MUST document the remaining durability limitations.

## 3. Reconciliation Status Definitions (Canonical)

Reseed classifies every manifest resource during planning, dry-run, apply, and verify into one of four canonical ledger-as-truth states:

| Status | Meaning | Permitted Action |
| :--- | :--- | :--- |
| **`present`** | Live RPC ledger observation confirms the resource exists on-ledger and matches the desired manifest configuration (within normalized invariants). | No mutation needed; idempotent no-op. |
| **`missing`** | Live RPC ledger observation confirms the resource does not yet exist on-ledger (and no RPC/observation gap occurred). | Eligible for creation/provisioning when execution and signer/flag constraints allow. |
| **`drifted`** | Live RPC ledger observation confirms the resource exists on-ledger, but one or more managed attributes differ from the desired manifest specification. | Surface drift details clearly; apply supported Phase 2 convergence or fail safely if remediation is unsupported/unsafe. |
| **`unknown`** | State cannot be established safely as `present`, `missing`, or `drifted` — e.g. incomplete RPC observation, unresolved resource dependencies, or unverified non-idempotent operations such as balance-only payment checks. | **Blocking for checkpoint baseline promotion and blind mutation:** emit structured diagnostic; do not silently mark converged. |

## 4. Interrupted Execution Recovery Procedure

If a Phase 2 `reseed apply` run is interrupted mid-execution (process crash, SIGINT, network drop, or RPC timeout):

1. **Inspect exit state and preserved evidence:** Review CLI diagnostics, preserved prior checkpoint (unchanged on failure), and any reported submitted transaction hashes (`txHash`) and sequence numbers.
2. **Resolve any ambiguous transaction (`txHash`) first:** An ambiguous payment stays unresolved (`unknown`) until transaction-specific evidence establishes its terminal outcome. If a transaction hash was emitted with an indeterminate/timeout status, inspect that exact transaction via Stellar RPC (`getTransaction` against base64 XDR results) until a terminal outcome (`SUCCESS`, `FAILED`, or expired `txBadSeq`/ledger bound exceeded) is confirmed. Do **not** blindly resubmit while pending.
3. **Re-run read-only verification (`reseed verify`):** Query live Stellar RPC ledger state against the manifest without mutating on-ledger state or overwriting checkpoints to establish which non-payment resources are `present`, `missing`, `drifted`, or `unknown`. Keep resource reconciliation strictly separate from payment decisions: missing or drifted non-payment resources do not authorize retrying a payment.
4. **Preview remaining convergence (`reseed plan` or `reseed apply --dry-run`):** Confirm the exact residual DAG actions required from the observed ledger state; idempotent `present` resources will be skipped automatically.
5. **Re-execute carefully (`reseed apply`):** Resume execution once ambiguous transactions are resolved. Reseed will never automatically repeat a payment after a timeout, network reset, or interrupted run; supply `--allow-payments` only for deliberately authorized payments after transaction-specific evidence proves any prior payment attempt failed or expired, and supply `--accept-reset` only if a concurrent network reset invalidated the prior checkpoint.
6. **Confirm clean final baseline:** Ensure post-run verification completes with full convergence so the new checkpoint is atomically promoted.

## 5. Architecture and Governance Invariants

- **Ledger is truth:** Local checkpoints assist with reset detection and operational verification; they MUST NEVER substitute for live Stellar RPC ledger queries during reconciliation.
- **RPC-only & SDK boundary:** Use Stellar RPC only (`packages/stellar`), decode base64 XDR using `@stellar/stellar-sdk` inside `packages/stellar`, never depend on Horizon, never rely on RPC JSON views, and never import `@stellar/stellar-sdk` outside `packages/stellar`.
- **Supported networks only:** Only `quickstart`, `testnet`, and `futurenet` are supported; the mainnet passphrase MUST be refused across all planning, reconciliation, signing, and execution paths.
- **Phase 2 scope discipline:** This ADR governs classic ledger execution within Phase 2 boundaries and does not assert Phase 1/Phase 2 support for custom WASM deployment or Soroban SAC execution.

## 6. Consequences

### Positive

- Protects operators against accidental double-payments on network timeouts or balance-based assumptions.
- Provides a predictable, zero-corruption path for recovering from Quickstart resets and interrupted multi-step runs.
- Clarifies command semantics (`apply` primary, `seed` alias) without breaking existing Phase 1 scripts or tests.

### Trade-offs

- Payments remain manual opt-in (`--allow-payments`) with non-automatic recovery on ambiguous timeouts, trading one-click convenience for strict financial safety.
- Strict atomic checkpoint promotion means partial runs leave the prior checkpoint on disk and intentionally trigger reconciliation/reset attention until a run fully converges.

## 7. Acceptance Criteria

Phase 2 execution governance is satisfied only when automated tests verify all 8 criteria:

1. **Payment opt-in enforcement:** Running `reseed apply` (or `seed`) on a manifest containing payments without `--allow-payments` refuses to sign or submit payments and exits non-zero (unless `--dry-run` is strictly previewing), never inferring payment completion from recipient balances.
2. **No auto-retry or cross-resource payment authorization:** Simulating an RPC `sendTransaction` or `getTransaction` timeout, indeterminate status, interrupted run, or `--accept-reset` recovery halts safely without automatically repeating payments, preserves transaction evidence (`txHash` / diagnostic context), keeps the ambiguous payment unresolved until transaction-specific evidence proves its terminal outcome, ensures missing/drifted non-payment resources never authorize a payment retry, and exits non-zero.
3. **Memo alone insufficient:** Reconciling or verifying a manifest payment where only an unverified memo exists (without verified transaction ledger evidence) does not classify the payment as `present` and does not suppress payment diagnostics.
4. **Canonical `apply` & deprecated `seed` parity:** `reseed apply` is documented and executed as canonical while `reseed seed` delegates identically with identical safety checks, exit codes, and a clean non-secret deprecation notice.
5. **Reset safe-abort default:** Detecting a network reset without `--accept-reset` aborts prior to mutation/signing and leaves the existing checkpoint unchanged.
6. **`--accept-reset` live reconciliation:** Running with `--accept-reset` re-reconciles all manifest resources against live Stellar RPC state rather than skipping existence checks.
7. **Atomic checkpoint promotion only on convergence:** During `--accept-reset`, the replacement checkpoint is staged and atomically promoted via directory-local temp write + rename **only after** execution converges and verification succeeds.
8. **Checkpoint preservation on failed recovery:** When an `--accept-reset` run fails mid-execution or finishes with incomplete RPC verification/`unknown` blocking state, the original pre-reset checkpoint file on disk remains byte-for-byte intact.
